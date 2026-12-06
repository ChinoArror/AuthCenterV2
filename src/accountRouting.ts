import React from 'react';

// Client side of indexed account routing (/user/0, /user/1, ...).
//
// The index in the URL is only a routing hint for this tab. Pages under /user/N send it as X-Aryuki-Account on their
// own same-origin API requests; the server resolves it inside the browser's server-side session and authenticates the
// request as that account (or answers 401 account_index_invalid). Nothing here decides identity.

export const ACCOUNT_HEADER = 'X-Aryuki-Account';
export const ACCOUNT_INVALID_EVENT = 'aryuki:account-index-invalid';

export type SignedInAccount = {
  account_id: string;
  index: number;
  name: string;
  username: string;
  email: string | null;
  avatar_url: string | null;
  active: boolean;
  switch_token?: string;
  sign_out_token?: string;
};

export type AccountList = { accounts: SignedInAccount[]; active_index: number | null; max_accounts: number };

let tabIndex: number | null = null;
let installed = false;

export const currentAccountIndex = () => tabIndex;
export function setAccountIndex(index: number | null) { tabIndex = index; }

/** Must match accountScopedPath() on the server. */
function accountScoped(path: string) {
  if (path === '/api/accounts' || path.startsWith('/api/accounts/')) return false;
  return path.startsWith('/api/') || path.startsWith('/v2/mfa/');
}

function requestUrl(input: RequestInfo | URL) {
  return new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
}

/** Installs the fetch wrapper once (called from main.tsx). */
export function installAccountFetch() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const index = tabIndex;
    if (index === null) return original(input, init);
    const url = requestUrl(input);
    if (url.origin !== location.origin || !accountScoped(url.pathname)) return original(input, init);
    const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
    if (!headers.has(ACCOUNT_HEADER)) headers.set(ACCOUNT_HEADER, String(index));
    const response = input instanceof Request ? await original(new Request(input, { ...init, headers })) : await original(input, { ...init, headers });
    if (response.status === 401 && tabIndex === index) {
      response.clone().json().then((data) => {
        if (data?.code === 'account_index_invalid') window.dispatchEvent(new CustomEvent(ACCOUNT_INVALID_EVENT, { detail: { index } }));
      }).catch(() => null);
    }
    return response;
  };
}

/** Parses the index segment of /user/:index; only canonical non-negative integers are indices. */
export function parseAccountIndex(raw: string | undefined): number | null {
  return raw && /^(0|[1-9]\d{0,5})$/.test(raw) ? Number(raw) : null;
}

export async function fetchAccounts(): Promise<AccountList> {
  const res = await fetch('/api/accounts', { credentials: 'include', cache: 'no-store' });
  if (!res.ok) throw new Error('Your accounts could not be loaded.');
  const data = await res.json();
  return { accounts: Array.isArray(data.accounts) ? data.accounts : [], active_index: data.active_index ?? null, max_accounts: data.max_accounts || 5 };
}

export function useAccounts() {
  const [list, setList] = React.useState<AccountList | null>(null);
  const [error, setError] = React.useState('');
  const reload = React.useCallback(async () => {
    try { setList(await fetchAccounts()); setError(''); } catch (e: any) { setError(e.message); }
  }, []);
  React.useEffect(() => { void reload(); }, [reload]);
  return { list, error, reload };
}

async function postJson(path: string, body: unknown = {}) {
  const res = await fetch(path, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'The request could not be completed.'), { code: data.code });
  return data;
}

/** Makes an account the browser's active one (other Apps follow). No password: the session already exists. */
export const activateAccount = (index: number) => postJson('/api/accounts/switch', { index });

/** Signs out one account of this browser. Other accounts stay signed in; none is activated automatically. */
export const signOutAccount = (index?: number) => postJson('/api/accounts/sign-out', index === undefined ? {} : { index });

export const signOutAllAccounts = () => postJson('/api/accounts/sign-out-all');

/** Where to go after signing out: choose among the remaining accounts, or sign in. */
export function afterSignOut(remaining: number) {
  location.assign(remaining > 0 ? '/accounts/choose' : '/login');
}

/** Top-level navigation that relies on the browser-wide account (other Apps, OAuth linking): activate first. */
export async function openAsAccount(index: number, href: string) {
  await activateAccount(index);
  location.assign(href);
}

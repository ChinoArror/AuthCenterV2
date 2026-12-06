import type { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { verifyJWT } from './auth';
import { clearSessionCookies, findRefreshSession, hashRefresh, setAccessCookie, signDurableSession } from './durableSession';
import { createLoginIntent, validAuthorizeResume } from './v2/authRoutes';

// Multiple simultaneously signed-in accounts per browser, Google style.
//
// The browser holds one sealed, httpOnly cookie listing the central session IDs it signed in with.
// The cookie is AES-GCM encrypted with a server key, so a client can neither read it nor add a session it
// never authenticated. Every switch re-checks the session in D1 (not revoked, not expired, user active, owned by
// the recorded user). No client-supplied user ID is ever trusted: clients refer to accounts by an opaque
// per-session handle that only maps back through the sealed cookie.

const COOKIE = '__Host-aryuki_accounts';
const MAX_ACCOUNTS = 5;
const COOKIE_MAX_AGE = 30 * 86400;
const noStore = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const enc = new TextEncoder();
const dec = new TextDecoder();

type Slot = { s: string; u: string; t: number };
type Jar = { v: 1; slots: Slot[] };

type Deps = {
  tokenPayload(c: any, user: any): any;
  avatarUrl(c: any, user: any): string | null;
  revoke(c: any, sessionId: string): Promise<void>;
  appOrigins(c: any): Promise<string[]>;
};

const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));

async function keys(c: any) {
  const secret = String(c.env.ACCOUNTS_COOKIE_SECRET || c.env.JWT_SECRET || '');
  if (secret.length < 16) throw new Error('accounts cookie key unavailable');
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(`aryuki-accounts-v1:${secret}`));
  const mac = await crypto.subtle.digest('SHA-256', enc.encode(`aryuki-accounts-handle-v1:${secret}`));
  return {
    aes: await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']),
    hmac: await crypto.subtle.importKey('raw', mac, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
  };
}

async function sign(c: any, text: string, length = 22) {
  const { hmac } = await keys(c);
  return b64u(new Uint8Array(await crypto.subtle.sign('HMAC', hmac, enc.encode(text)))).slice(0, length);
}

export const accountHandle = (c: any, sessionId: string) => sign(c, `handle:${sessionId}`);

async function readJar(c: any): Promise<Jar> {
  const raw = getCookie(c, COOKIE);
  if (!raw || raw.length > 4096) return { v: 1, slots: [] };
  try {
    const [iv, data] = raw.split('.').map(unb64u);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, (await keys(c)).aes, data);
    const jar = JSON.parse(dec.decode(plain));
    if (jar?.v !== 1 || !Array.isArray(jar.slots)) return { v: 1, slots: [] };
    return { v: 1, slots: jar.slots.filter((x: any) => typeof x?.s === 'string' && typeof x?.u === 'string').slice(0, MAX_ACCOUNTS) };
  } catch {
    return { v: 1, slots: [] };
  }
}

async function writeJar(c: any, jar: Jar) {
  if (!jar.slots.length) {
    setCookie(c, COOKIE, '', { path: '/', secure: true, httpOnly: true, sameSite: 'Lax', maxAge: 0 });
    return;
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, (await keys(c)).aes, enc.encode(JSON.stringify(jar))));
  setCookie(c, COOKIE, `${b64u(iv)}.${b64u(data)}`, { path: '/', secure: true, httpOnly: true, sameSite: 'Lax', maxAge: COOKIE_MAX_AGE });
}

// The session currently carried by the standard cookies (end users only; the administrator console is separate).
async function currentUserSession(c: any): Promise<{ s: string; u: string } | null> {
  const token = getCookie(c, 'sso_session');
  if (token && c.env.JWT_SECRET) {
    const claims: any = await verifyJWT(token, c.env.JWT_SECRET).catch(() => null);
    if (claims?.session_kind === 'durable' && claims.sub && claims.sub !== 'admin' && claims.session_id && !claims.identity_type) {
      return { s: String(claims.session_id), u: String(claims.sub) };
    }
  }
  const refresh = await findRefreshSession(c).catch(() => null);
  return refresh && !refresh.admin ? { s: refresh.row.id, u: refresh.row.user_id } : null;
}

async function liveSession(c: any, slot: { s: string; u: string }) {
  return c.env.DB.prepare(`SELECT s.id, s.expires_at, u.uuid, u.id AS user_id, u.username, u.name, u.email, u.email_verified, u.role, u.status,
      u.auth_provider, u.avatar_key, u.avatar_data FROM auth_sessions s JOIN users u ON u.uuid = s.user_id
    JOIN user_sessions d ON d.session_id = s.id AND d.uuid = s.user_id AND d.revoked_at IS NULL
    WHERE s.id = ? AND s.user_id = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.status = 'active'`)
    .bind(slot.s, slot.u, new Date().toISOString()).first();
}

// Called whenever an end-user central session is issued: remembers the previous account and the new one.
export async function rememberSignedInAccount(c: any, sessionId: string, userId: string) {
  if (userId === 'admin') return;
  const jar = await readJar(c);
  const previous = await currentUserSession(c);
  const slots = jar.slots.filter((x) => x.u !== userId);
  if (previous && previous.u !== userId && !slots.some((x) => x.s === previous.s) && await liveSession(c, previous)) {
    slots.push({ ...previous, t: Math.floor(Date.now() / 1000) });
  }
  slots.unshift({ s: sessionId, u: userId, t: Math.floor(Date.now() / 1000) });
  await writeJar(c, { v: 1, slots: slots.slice(0, MAX_ACCOUNTS) });
}

// Validated list: drops revoked/expired sessions and folds in the current session if it predates the cookie.
async function accounts(c: any) {
  const jar = await readJar(c);
  const current = await currentUserSession(c);
  const slots = [...jar.slots];
  if (current && !slots.some((x) => x.s === current.s)) slots.unshift({ ...current, t: Math.floor(Date.now() / 1000) });
  const live: { slot: Slot; row: any }[] = [];
  for (const slot of slots) {
    if (live.some((x) => x.slot.u === slot.u)) continue;
    const row = await liveSession(c, slot);
    if (row) live.push({ slot, row });
  }
  const changed = live.length !== jar.slots.length || live.some((x, i) => jar.slots[i]?.s !== x.slot.s);
  if (changed) await writeJar(c, { v: 1, slots: live.map((x) => x.slot) });
  return { live, current: current && live.some((x) => x.slot.s === current.s) ? current : null };
}

// Makes a remembered session the active one: fresh refresh token, fresh access token, same D1 session.
async function activate(c: any, deps: Deps, slot: Slot, row: any) {
  const refresh = crypto.randomUUID() + crypto.randomUUID();
  const result = await c.env.DB.prepare(`UPDATE auth_sessions SET refresh_token_hash = ?, previous_refresh_token_hash = NULL, previous_refresh_until = NULL
    WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?`).bind(await hashRefresh(c, refresh), slot.s, slot.u, new Date().toISOString()).run();
  if (!Number(result.meta?.changes || 0)) return false;
  const remaining = Math.max(60, Math.floor((Date.parse(row.expires_at) - Date.now()) / 1000));
  setCookie(c, 'auth_refresh', refresh, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: remaining });
  setAccessCookie(c, await signDurableSession(c, deps.tokenPayload(c, row), slot.u, slot.s));
  await c.env.DB.prepare('UPDATE user_sessions SET last_seen_at = CURRENT_TIMESTAMP WHERE session_id = ?').bind(slot.s).run();
  const jar = await readJar(c);
  await writeJar(c, { v: 1, slots: [slot, ...jar.slots.filter((x) => x.s !== slot.s)].slice(0, MAX_ACCOUNTS) });
  return true;
}

async function findByHandle(c: any, handle: unknown) {
  if (typeof handle !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(handle)) return null;
  const { live, current } = await accounts(c);
  for (const item of live) if (await accountHandle(c, item.slot.s) === handle) return { ...item, current };
  return null;
}

// Pairwise, non-reversible account reference an App can compare with sha256(client_id + ':' + sub).
export async function accountHint(clientId: string, userId: string) {
  return b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${clientId}:${userId}`)))).slice(0, 22);
}

const switchBucket = () => Math.floor(Date.now() / 600_000);
const switchToken = (c: any, handle: string, bucket = switchBucket()) => sign(c, `switch:${handle}:${bucket}`, 32);
const signOutToken = (c: any, handle: string, bucket = switchBucket()) => sign(c, `signout:${handle}:${bucket}`, 32);
const signOutAllToken = (c: any, handles: string, bucket = switchBucket()) => sign(c, `signout-all:${handles}:${bucket}`, 32);
async function tokenValid(make: (bucket: number) => Promise<string>, token: string) {
  return token.length === 32 && (token === await make(switchBucket()) || token === await make(switchBucket() - 1));
}

async function originAllowed(c: any, deps: Deps, origin: string | undefined, systemOnly: boolean) {
  if (!origin) return false;
  const billing = String(c.env.BILLING_PUBLIC_ORIGIN || 'https://billing.aryuki.com');
  if (origin === billing) return true;
  return !systemOnly && (await deps.appOrigins(c)).includes(origin);
}

function corsHeaders(origin: string) {
  return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true', Vary: 'Origin' };
}

async function safeReturn(c: any, deps: Deps, target: unknown) {
  if (typeof target !== 'string' || target.length > 2048) return null;
  const self = new URL(c.req.url).origin;
  if (target.startsWith('/') && !target.startsWith('//') && !/[\\\u0000-\u001f]/u.test(target)) return target;
  if (!URL.canParse(target)) return null;
  const url = new URL(target);
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  if (url.origin === self || await originAllowed(c, deps, url.origin, false)) return url.href;
  return null;
}

export function registerMultiAccount(app: Hono<any>, deps: Deps) {
  const describe = async (c: any, item: { slot: Slot; row: any }, activeId: string | null) => {
    const handle = await accountHandle(c, item.slot.s);
    return {
      account_id: handle,
      name: item.row.name || item.row.username,
      username: item.row.username,
      email: item.row.email || null,
      avatar_url: deps.avatarUrl(c, item.row),
      active: item.slot.s === activeId,
      switch_token: await switchToken(c, handle),
      sign_out_token: await signOutToken(c, handle),
    };
  };

  // Full list: the Auth Center itself and system Apps (Billing). Other Apps get only the pairwise hint below.
  app.options('/api/accounts', async (c) => {
    const origin = c.req.header('Origin');
    if (!await originAllowed(c, deps, origin, true)) return c.body(null, 204);
    return c.body(null, 204, { ...corsHeaders(origin!), 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Max-Age': '600' });
  });
  app.get('/api/accounts', async (c) => {
    const origin = c.req.header('Origin');
    const cross = origin && origin !== new URL(c.req.url).origin;
    if (cross && !await originAllowed(c, deps, origin, true)) return c.json({ code: 'origin_not_allowed' }, 403, noStore);
    const { live, current } = await accounts(c);
    const list = await Promise.all(live.map((x) => describe(c, x, current?.s || null)));
    const allHandles = list.map((x) => x.account_id).sort().join('.');
    return c.json({ accounts: list, active_account_id: list.find((x) => x.active)?.account_id || null, max_accounts: MAX_ACCOUNTS,
      sign_out_all_token: list.length ? await signOutAllToken(c, allHandles) : null },
      200, { ...noStore, ...(cross ? corsHeaders(origin!) : {}) });
  });

  // Lets any registered App check, without learning identities, whether its signed-in user is still the active account.
  app.options('/api/accounts/active', async (c) => {
    const origin = c.req.header('Origin');
    if (!await originAllowed(c, deps, origin, false)) return c.body(null, 204);
    return c.body(null, 204, { ...corsHeaders(origin!), 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Max-Age': '600' });
  });
  app.get('/api/accounts/active', async (c) => {
    const origin = c.req.header('Origin');
    const cross = origin && origin !== new URL(c.req.url).origin;
    if (cross && !await originAllowed(c, deps, origin, false)) return c.json({ code: 'origin_not_allowed' }, 403, noStore);
    const clientId = String(c.req.query('client_id') || '');
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(clientId)) return c.json({ code: 'invalid_request' }, 400, noStore);
    const current = await currentUserSession(c);
    const live = current ? await liveSession(c, current) : null;
    return c.json({ signed_in: Boolean(live), account_hint: live ? await accountHint(clientId, current!.u) : null },
      200, { ...noStore, ...(cross ? corsHeaders(origin!) : {}) });
  });

  app.post('/api/accounts/switch', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const found = await findByHandle(c, body.account_id);
    if (!found) return c.json({ error: 'That account is no longer signed in on this device. Sign in again to add it.', code: 'account_not_available' }, 404, noStore);
    if (!await activate(c, deps, found.slot, found.row)) return c.json({ error: 'That account is no longer signed in on this device.', code: 'account_not_available' }, 404, noStore);
    return c.json({ ok: true, account_id: body.account_id, uuid: found.row.uuid }, 200, noStore);
  });

  // Cross-App switch by top-level navigation (for example from Billing). The token is only readable through the
  // origin-restricted list above, expires within 20 minutes, and is bound to the target account.
  app.get('/accounts/switch', async (c) => {
    const handle = c.req.query('account_id') || '';
    const token = c.req.query('token') || '';
    const back = await safeReturn(c, deps, c.req.query('return_to') || '/account/security');
    if (!back) return c.json({ code: 'invalid_return_to' }, 400, noStore);
    const valid = /^[A-Za-z0-9_-]{22}$/.test(handle) && await tokenValid((b) => switchToken(c, handle, b), token);
    const found = valid ? await findByHandle(c, handle) : null;
    if (!found || !await activate(c, deps, found.slot, found.row)) {
      return c.redirect('/accounts/choose?' + new URLSearchParams({ error: 'account_not_available' }), 303);
    }
    return c.redirect(back, 303);
  });

  // "Add another account": keeps current accounts and opens the sign-in page; an authorize request resumes afterwards.
  app.get('/accounts/add', async (c) => {
    const resume = c.req.query('continue');
    if (resume && validAuthorizeResume(resume)) await createLoginIntent(c, resume);
    const back = resume && !validAuthorizeResume(resume) ? await safeReturn(c, deps, resume) : null;
    return c.redirect('/login?' + new URLSearchParams({ add_account: '1', ...(back ? { return_to: back } : {}) }), 303);
  });

  // Signs out one account (default: the active one) and activates the next remaining account, if any.
  app.post('/api/accounts/sign-out', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const { live, current } = await accounts(c);
    let target = live.find((x) => x.slot.s === current?.s) || null;
    if (body.account_id) {
      target = null;
      for (const item of live) if (await accountHandle(c, item.slot.s) === body.account_id) target = item;
      if (!target) return c.json({ error: 'That account is not signed in on this device.', code: 'account_not_available' }, 404, noStore);
    }
    if (!target) return c.json({ ok: true, active_account_id: null }, 200, noStore);
    await deps.revoke(c, target.slot.s);
    const rest = live.filter((x) => x.slot.s !== target!.slot.s);
    await writeJar(c, { v: 1, slots: rest.map((x) => x.slot) });
    let active = current && current.s !== target.slot.s ? current.s : null;
    if (!active) {
      clearSessionCookies(c);
      const next = rest[0];
      if (next && await activate(c, deps, next.slot, next.row)) active = next.slot.s;
    }
    return c.json({ ok: true, active_account_id: active ? await accountHandle(c, active) : null, remaining: rest.length }, 200, noStore);
  });

  const signOutAll = async (c: any) => {
    const { live, current } = await accounts(c);
    for (const item of live) await deps.revoke(c, item.slot.s);
    if (current) await deps.revoke(c, current.s);
    await writeJar(c, { v: 1, slots: [] });
    clearSessionCookies(c);
    return live.length;
  };
  app.post('/api/accounts/sign-out-all', async (c) => c.json({ ok: true, signed_out: await signOutAll(c) }, 200, noStore));

  // Navigation variants for other Apps (Billing): the tokens come from the origin-restricted list and expire within 20 minutes.
  app.get('/accounts/sign-out', async (c) => {
    const handle = c.req.query('account_id') || '';
    const back = await safeReturn(c, deps, c.req.query('return_to') || '/login');
    if (!back) return c.json({ code: 'invalid_return_to' }, 400, noStore);
    if (!/^[A-Za-z0-9_-]{22}$/.test(handle) || !await tokenValid((b) => signOutToken(c, handle, b), c.req.query('token') || '')) {
      return c.redirect('/accounts/choose?' + new URLSearchParams({ error: 'sign_out_link_expired' }), 303);
    }
    const found = await findByHandle(c, handle);
    if (found) {
      await deps.revoke(c, found.slot.s);
      const { live } = await accounts(c);
      const rest = live.filter((x) => x.slot.s !== found.slot.s);
      await writeJar(c, { v: 1, slots: rest.map((x) => x.slot) });
      if (found.current?.s === found.slot.s || !found.current) {
        clearSessionCookies(c);
        if (rest[0]) await activate(c, deps, rest[0].slot, rest[0].row);
      }
    }
    return c.redirect(back, 303);
  });
  app.get('/accounts/sign-out-all', async (c) => {
    const back = await safeReturn(c, deps, c.req.query('return_to') || '/login');
    if (!back) return c.json({ code: 'invalid_return_to' }, 400, noStore);
    const { live } = await accounts(c);
    const handles = (await Promise.all(live.map((x) => accountHandle(c, x.slot.s)))).sort().join('.');
    if (!await tokenValid((b) => signOutAllToken(c, handles, b), c.req.query('token') || '')) {
      return c.redirect('/accounts/choose?' + new URLSearchParams({ error: 'sign_out_link_expired' }), 303);
    }
    await signOutAll(c);
    return c.redirect(back, 303);
  });
}

// Used by /api/logout so "Sign out" from an App or the legacy endpoint ends every account on this device.
export async function forgetAllAccounts(c: any, revoke: (c: any, id: string) => Promise<void>) {
  const jar = await readJar(c);
  for (const slot of jar.slots) await revoke(c, slot.s);
  await writeJar(c, { v: 1, slots: [] });
}

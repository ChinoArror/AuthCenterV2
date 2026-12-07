import type { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { verifyJWT } from './auth';
import { clearSessionCookies, findRefreshSession, hashRefresh, setAccessCookie, signDurableSession } from './durableSession';
import { createLoginIntent, validAuthorizeResume } from './v2/authRoutes';

// Multiple simultaneously signed-in accounts per browser, with session-scoped indexed routes (/user/0, /user/1, ...).
//
// Server-side state: the browser holds one random, HttpOnly cookie (__Host-aryuki_bs) that only identifies a row in
// account_browser_sessions. The index -> account mapping lives in account_browser_slots. Each slot references a
// central auth session the browser itself signed in with; the index is a routing aid, never a credential:
//  - an index is only meaningful inside the browser session found from the cookie;
//  - every use re-validates the referenced auth session in D1 (not revoked, not expired, user active, same owner);
//  - indices come from a monotonic counter, so a removed index is never reused within the same browser session;
//  - signing out of every account revokes the browser session, so the next sign-in starts again from 0.
// Clients refer to accounts by index (same-origin UI) or by an opaque per-session handle (cross-App flows).

const BS_COOKIE = '__Host-aryuki_bs';
const LEGACY_COOKIE = '__Host-aryuki_accounts';
export const ACCOUNT_HEADER = 'X-Aryuki-Account';
const MAX_ACCOUNTS = 5;
const BS_MAX_AGE = 30 * 86400;
const noStore = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const enc = new TextEncoder();
const dec = new TextDecoder();

export type Slot = { i: number; s: string; u: string };
type Live = { slot: Slot; row: any };

type Deps = {
  tokenPayload(c: any, user: any): any;
  hasAvatar(user: any): boolean;
  /** Serves the avatar of an account already resolved inside this browser session. */
  serveAvatar(c: any, uuid: string): Promise<Response>;
  revoke(c: any, sessionId: string): Promise<void>;
  appOrigins(c: any): Promise<string[]>;
};

let configured: Deps | null = null;

const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
const nowIso = () => new Date().toISOString();

async function sha256Hex(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function keys(c: any) {
  const secret = String(c.env.ACCOUNTS_COOKIE_SECRET || c.env.JWT_SECRET || '');
  if (secret.length < 16) throw new Error('accounts key unavailable');
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(`aryuki-accounts-v1:${secret}`));
  const mac = await crypto.subtle.digest('SHA-256', enc.encode(`aryuki-accounts-handle-v1:${secret}`));
  return {
    aes: await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']),
    hmac: await crypto.subtle.importKey('raw', mac, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
  };
}

async function sign(c: any, text: string, length = 22) {
  const { hmac } = await keys(c);
  return b64u(new Uint8Array(await crypto.subtle.sign('HMAC', hmac, enc.encode(text)))).slice(0, length);
}

export const accountHandle = (c: any, sessionId: string) => sign(c, `handle:${sessionId}`);

// ---------------------------------------------------------------------------------------------------------------
// Browser session (server-side)

function bsCookie(c: any, value: string, maxAge: number) {
  setCookie(c, BS_COOKIE, value, { path: '/', secure: true, httpOnly: true, sameSite: 'Lax', maxAge });
}

/** Returns the live browser session id for this request, optionally creating one. */
async function browserSession(c: any, create: boolean): Promise<string | null> {
  const cached = (c as any).__aryukiBs as string | null | undefined;
  if (cached || (cached === null && !create)) return cached;
  const token = getCookie(c, BS_COOKIE);
  if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) {
    const id = await sha256Hex(`bs:${token}`);
    const row = await c.env.DB.prepare('SELECT id FROM account_browser_sessions WHERE id = ? AND revoked_at IS NULL AND expires_at > ?')
      .bind(id, nowIso()).first();
    if (row) { (c as any).__aryukiBs = id; return id; }
  }
  if (!create) { (c as any).__aryukiBs = null; return null; }
  const fresh = b64u(crypto.getRandomValues(new Uint8Array(32)));
  const id = await sha256Hex(`bs:${fresh}`);
  const now = nowIso();
  await c.env.DB.prepare(`INSERT INTO account_browser_sessions (id, next_index, created_at, last_seen_at, expires_at) VALUES (?, 0, ?, ?, ?)`)
    .bind(id, now, now, new Date(Date.now() + BS_MAX_AGE * 1000).toISOString()).run();
  bsCookie(c, fresh, BS_MAX_AGE);
  (c as any).__aryukiBs = id;
  return id;
}

async function endBrowserSession(c: any, bs: string | null) {
  if (bs) {
    const now = nowIso();
    await c.env.DB.prepare("UPDATE account_browser_slots SET removed_at = ?, removed_reason = COALESCE(removed_reason, 'signed_out_all') WHERE browser_session_id = ? AND removed_at IS NULL").bind(now, bs).run();
    await c.env.DB.prepare('UPDATE account_browser_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').bind(now, bs).run();
  }
  bsCookie(c, '', 0);
  (c as any).__aryukiBs = null;
}

async function markRemoved(c: any, bs: string, index: number, reason: string) {
  await c.env.DB.prepare('UPDATE account_browser_slots SET removed_at = ?, removed_reason = ? WHERE browser_session_id = ? AND account_index = ? AND removed_at IS NULL')
    .bind(nowIso(), reason, bs, index).run();
}

async function liveSession(c: any, slot: { s: string; u: string }) {
  return c.env.DB.prepare(`SELECT s.id, s.expires_at, u.uuid, u.id AS user_id, u.username, u.name, u.email, u.email_verified, u.role, u.status,
      u.auth_provider, u.avatar_key, u.avatar_data FROM auth_sessions s JOIN users u ON u.uuid = s.user_id
    JOIN user_sessions d ON d.session_id = s.id AND d.uuid = s.user_id AND d.revoked_at IS NULL
    WHERE s.id = ? AND s.user_id = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.status = 'active'`)
    .bind(slot.s, slot.u, nowIso()).first();
}

async function liveSlots(c: any, bs: string): Promise<Live[]> {
  const { results } = await c.env.DB.prepare(`SELECT account_index AS i, session_id AS s, user_uuid AS u FROM account_browser_slots
    WHERE browser_session_id = ? AND removed_at IS NULL ORDER BY account_index`).bind(bs).all();
  const live: Live[] = [];
  for (const raw of results || []) {
    const slot = { i: Number(raw.i), s: String(raw.s), u: String(raw.u) };
    const row = await liveSession(c, slot);
    if (row) live.push({ slot, row });
    else await markRemoved(c, bs, slot.i, 'session_ended');
  }
  return live;
}

/** Adds (or refreshes) the slot for an account and returns its index. Existing indices never change. */
async function addSlot(c: any, bs: string, sessionId: string, userId: string): Promise<number> {
  const now = nowIso();
  const existing: any = await c.env.DB.prepare('SELECT account_index, session_id FROM account_browser_slots WHERE browser_session_id = ? AND user_uuid = ? AND removed_at IS NULL')
    .bind(bs, userId).first();
  if (existing) {
    if (existing.session_id !== sessionId) {
      await c.env.DB.prepare('UPDATE account_browser_slots SET session_id = ?, last_used_at = ? WHERE browser_session_id = ? AND account_index = ?')
        .bind(sessionId, now, bs, existing.account_index).run();
    }
    return Number(existing.account_index);
  }
  const live = await liveSlots(c, bs);
  if (live.length >= MAX_ACCOUNTS) {
    // Evict the least recently used account; its session is ended so it is not left signed in invisibly.
    const { results } = await c.env.DB.prepare(`SELECT account_index AS i, session_id AS s FROM account_browser_slots
      WHERE browser_session_id = ? AND removed_at IS NULL ORDER BY last_used_at ASC LIMIT ?`).bind(bs, live.length - MAX_ACCOUNTS + 1).all();
    for (const old of results || []) {
      await markRemoved(c, bs, Number(old.i), 'evicted');
      await configured?.revoke(c, String(old.s));
    }
  }
  const next: any = await c.env.DB.prepare('UPDATE account_browser_sessions SET next_index = next_index + 1, last_seen_at = ? WHERE id = ? RETURNING next_index - 1 AS idx')
    .bind(now, bs).first();
  const index = Number(next?.idx ?? 0);
  try {
    await c.env.DB.prepare(`INSERT INTO account_browser_slots (browser_session_id, account_index, session_id, user_uuid, added_at, last_used_at)
      VALUES (?, ?, ?, ?, ?, ?)`).bind(bs, index, sessionId, userId, now, now).run();
    return index;
  } catch {
    // A concurrent request added the same account first: use its index (the allocated one is simply skipped).
    const raced: any = await c.env.DB.prepare('SELECT account_index FROM account_browser_slots WHERE browser_session_id = ? AND user_uuid = ? AND removed_at IS NULL').bind(bs, userId).first();
    if (raced) return Number(raced.account_index);
    throw new Error('account slot unavailable');
  }
}

// One-time import of the earlier sealed-cookie list, then the old cookie is deleted.
async function importLegacy(c: any, bs: string) {
  const raw = getCookie(c, LEGACY_COOKIE);
  if (raw === undefined) return;
  setCookie(c, LEGACY_COOKIE, '', { path: '/', secure: true, httpOnly: true, sameSite: 'Lax', maxAge: 0 });
  if (!raw || raw.length > 4096) return;
  try {
    const [iv, data] = raw.split('.').map(unb64u);
    const jar = JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, (await keys(c)).aes, data)));
    if (jar?.v !== 1 || !Array.isArray(jar.slots)) return;
    for (const item of jar.slots.slice(0, MAX_ACCOUNTS)) {
      if (typeof item?.s !== 'string' || typeof item?.u !== 'string') continue;
      if (await liveSession(c, { s: item.s, u: item.u })) await addSlot(c, bs, item.s, item.u);
    }
  } catch { /* tampered or rotated key: ignore */ }
}

// The session carried by the standard cookies (end users only; the administrator console is separate).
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

// Called whenever an end-user central session is issued: keeps the previous account and adds the new one.
/** How many accounts are still signed in on this browser (used when the default account was signed out). */
export async function signedInAccountCount(c: any): Promise<number> {
  return (await accounts(c)).live.length;
}

export async function rememberSignedInAccount(c: any, sessionId: string, userId: string) {
  if (userId === 'admin') return;
  const bs = await browserSession(c, true);
  if (!bs) return;
  await importLegacy(c, bs);
  const previous = await currentUserSession(c);
  if (previous && previous.u !== userId && await liveSession(c, previous)) await addSlot(c, bs, previous.s, previous.u);
  await addSlot(c, bs, sessionId, userId);
}

/** Validated list in index order; folds in a cookie session that predates the browser session. */
async function accounts(c: any): Promise<{ live: Live[]; current: { s: string; u: string } | null; bs: string | null }> {
  let bs = await browserSession(c, false);
  const current = await currentUserSession(c);
  const legacy = getCookie(c, LEGACY_COOKIE) !== undefined;
  if (!bs && !legacy && !current) return { live: [], current: null, bs: null };
  const currentLive = current ? await liveSession(c, current) : null;
  if (!bs && !legacy && !currentLive) return { live: [], current: null, bs: null };
  bs = bs || await browserSession(c, true);
  if (!bs) return { live: [], current: null, bs: null };
  if (legacy) await importLegacy(c, bs);
  if (current && currentLive) await addSlot(c, bs, current.s, current.u);
  const live = await liveSlots(c, bs);
  return { live, current: current && live.some((x) => x.slot.s === current.s) ? current : null, bs };
}

/** Resolves an index inside this browser session to a validated live account, or null. */
export async function resolveAccountIndex(c: any, index: number): Promise<Live | null> {
  if (!Number.isSafeInteger(index) || index < 0) return null;
  const bs = await browserSession(c, false);
  if (!bs) return null;
  const raw: any = await c.env.DB.prepare('SELECT account_index AS i, session_id AS s, user_uuid AS u FROM account_browser_slots WHERE browser_session_id = ? AND account_index = ? AND removed_at IS NULL')
    .bind(bs, index).first();
  if (!raw) return null;
  const slot = { i: Number(raw.i), s: String(raw.s), u: String(raw.u) };
  const row = await liveSession(c, slot);
  if (!row) { await markRemoved(c, bs, slot.i, 'session_ended'); return null; }
  return { slot, row };
}

// Makes a signed-in account the cookie-active one: fresh refresh token, fresh access token, same D1 session.
async function activate(c: any, deps: Deps, slot: Slot, row: any) {
  const refresh = crypto.randomUUID() + crypto.randomUUID();
  const result = await c.env.DB.prepare(`UPDATE auth_sessions SET refresh_token_hash = ?, previous_refresh_token_hash = NULL, previous_refresh_until = NULL
    WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?`).bind(await hashRefresh(c, refresh), slot.s, slot.u, nowIso()).run();
  if (!Number(result.meta?.changes || 0)) return false;
  const remaining = Math.max(60, Math.floor((Date.parse(row.expires_at) - Date.now()) / 1000));
  setCookie(c, 'auth_refresh', refresh, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: remaining });
  setAccessCookie(c, await signDurableSession(c, deps.tokenPayload(c, row), slot.u, slot.s));
  await c.env.DB.prepare('UPDATE user_sessions SET last_seen_at = CURRENT_TIMESTAMP WHERE session_id = ?').bind(slot.s).run();
  const bs = await browserSession(c, false);
  if (bs) await c.env.DB.prepare('UPDATE account_browser_slots SET last_used_at = ? WHERE browser_session_id = ? AND account_index = ?').bind(nowIso(), bs, slot.i).run();
  return true;
}

/**
 * Signs out the given accounts of this browser: revokes their central sessions, invalidates their indices and, when
 * one of them was the cookie-active account, clears the session cookies. No other account is activated
 * automatically: the person picks the next account explicitly. When nothing remains, the browser session ends.
 */
async function signOutSlots(c: any, deps: Deps, bs: string | null, targets: Live[], current: { s: string } | null) {
  for (const t of targets) {
    await deps.revoke(c, t.slot.s);
    if (bs) await markRemoved(c, bs, t.slot.i, 'signed_out');
  }
  const wasActive = !current || targets.some((t) => t.slot.s === current.s);
  if (wasActive) clearSessionCookies(c);
  const rest = bs ? await liveSlots(c, bs) : [];
  if (!rest.length) await endBrowserSession(c, bs);
  return { rest, wasActive };
}

async function findByHandle(c: any, handle: unknown) {
  if (typeof handle !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(handle)) return null;
  const { live, current, bs } = await accounts(c);
  for (const item of live) if (await accountHandle(c, item.slot.s) === handle) return { ...item, current, bs };
  return null;
}

async function findTarget(c: any, body: any) {
  const all = await accounts(c);
  let target: Live | null = null;
  if (body.index !== undefined && body.index !== null) {
    const index = Number(body.index);
    target = Number.isSafeInteger(index) ? all.live.find((x) => x.slot.i === index) || null : null;
  } else if (body.account_id !== undefined) {
    for (const item of all.live) if (await accountHandle(c, item.slot.s) === body.account_id) target = item;
  } else {
    target = all.live.find((x) => x.slot.s === all.current?.s) || null;
  }
  return { ...all, target };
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

const SESSION_COOKIE_LINE = /^(sso_session|auth_refresh)=/i;

/** Account-scoped APIs of the Auth Center's own pages. Account management (/api/accounts) works on the browser session. */
export function accountScopedPath(path: string) {
  if (path === '/api/accounts' || path.startsWith('/api/accounts/')) return false;
  return path.startsWith('/api/') || path.startsWith('/v2/mfa/');
}

/**
 * Per-tab account selection for the Auth Center's own pages. A same-origin request may carry X-Aryuki-Account: N.
 * N is resolved only within this browser's server-side session to a validated live auth session; the request is
 * then authenticated as that account by presenting a freshly minted access token for it to the existing auth code.
 * Session-cookie changes made while acting for a non-active account are dropped, so the cookie-active account of the
 * browser (used by other Apps) is never replaced or cleared as a side effect. Unknown or stale indices get 401.
 */
export function accountIndexGuard(requestOrigin: (c: any) => string) {
  return async (c: any, next: () => Promise<void>) => {
    const raw = c.req.header(ACCOUNT_HEADER);
    if (raw === undefined) return next();
    const path = new URL(c.req.url).pathname;
    if (!accountScopedPath(path)) return next();
    const site = c.req.header('Sec-Fetch-Site');
    const origin = c.req.header('Origin');
    if ((site && site !== 'same-origin' && site !== 'none') || (origin && origin !== requestOrigin(c))) {
      return c.json({ code: 'account_index_invalid', error: 'Account selection is only accepted from this site.' }, 403, noStore);
    }
    const invalid = () => c.json({ code: 'account_index_invalid', error: 'This account is no longer signed in on this device.' }, 401, noStore);
    if (!/^(0|[1-9]\d{0,5})$/.test(raw) || !configured) return invalid();
    const target = await resolveAccountIndex(c, Number(raw));
    if (!target) return invalid();
    const current = await currentUserSession(c);
    if (current?.s === target.slot.s) return next();
    const token = await signDurableSession(c, configured.tokenPayload(c, target.row), target.slot.u, target.slot.s);
    const cookies = String(c.req.header('Cookie') || '').split(/;\s*/).filter((part) => part && !SESSION_COOKIE_LINE.test(part));
    cookies.push(`sso_session=${token}`);
    const headers = new Headers(c.req.raw.headers);
    headers.set('Cookie', cookies.join('; '));
    c.req.raw = new Request(c.req.raw, { headers });
    await next();
    const lines: string[] = c.res?.headers?.getSetCookie?.() || [];
    if (lines.some((line) => SESSION_COOKIE_LINE.test(line))) {
      const res = new Response(c.res.body, c.res);
      res.headers.delete('Set-Cookie');
      for (const line of lines) if (!SESSION_COOKIE_LINE.test(line)) res.headers.append('Set-Cookie', line);
      c.res = undefined;
      c.res = res;
    }
  };
}

export function registerMultiAccount(app: Hono<any>, deps: Deps) {
  configured = deps;
  const describe = async (c: any, item: Live, activeId: string | null) => {
    const handle = await accountHandle(c, item.slot.s);
    return {
      account_id: handle,
      index: item.slot.i,
      name: item.row.name || item.row.username,
      username: item.row.username,
      email: item.row.email || null,
      // Opaque, browser-session-scoped address: never carries the user UUID.
      avatar_url: deps.hasAvatar(item.row)
        ? `${c.get?.('ingressPublicOrigin') || c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin}/api/accounts/avatar/${handle}?v=${(await sha256Hex(String(item.row.avatar_key || 'legacy'))).slice(0, 12)}` : null,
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
    const active = list.find((x) => x.active) || null;
    return c.json({ accounts: list, active_account_id: active?.account_id || null, active_index: active ? active.index : null, max_accounts: MAX_ACCOUNTS,
      sign_out_all_token: list.length ? await signOutAllToken(c, allHandles) : null },
      200, { ...noStore, ...(cross ? corsHeaders(origin!) : {}) });
  });

  // Avatar of one of this browser's accounts, addressed by its opaque handle. 404 for anything else.
  app.get('/api/accounts/avatar/:id', async (c) => {
    const id = c.req.param('id');
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return c.json({ code: 'not_found' }, 404, noStore);
    const { target } = await findTarget(c, { account_id: id });
    if (!target) return c.json({ code: 'not_found' }, 404, noStore);
    const res = await deps.serveAvatar(c, target.row.uuid);
    const out = new Response(res.body, res);
    out.headers.set('Vary', 'Cookie');
    return out;
  });

  // Same-origin only: what /user/N shows. 404 when N is not a live account of this browser session.
  app.get('/api/accounts/resolve', async (c) => {
    const origin = c.req.header('Origin');
    if (origin && origin !== new URL(c.req.url).origin) return c.json({ code: 'origin_not_allowed' }, 403, noStore);
    const raw = String(c.req.query('index') || '');
    const found = /^(0|[1-9]\d{0,5})$/.test(raw) ? await resolveAccountIndex(c, Number(raw)) : null;
    if (!found) return c.json({ code: 'account_index_invalid', error: 'This account is no longer signed in on this device.' }, 404, noStore);
    const current = await currentUserSession(c);
    return c.json({ account: await describe(c, found, current?.s || null) }, 200, noStore);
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

  // Makes an account the browser's active one (other Apps follow). Accepts an index or an opaque handle.
  app.post('/api/accounts/switch', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    if (body.index === undefined && body.account_id === undefined) return c.json({ error: 'Choose an account.', code: 'invalid_request' }, 400, noStore);
    const { target } = await findTarget(c, body);
    if (!target || !await activate(c, deps, target.slot, target.row)) {
      return c.json({ error: 'That account is no longer signed in on this device. Sign in again to add it.', code: 'account_not_available' }, 404, noStore);
    }
    return c.json({ ok: true, account_id: await accountHandle(c, target.slot.s), index: target.slot.i }, 200, noStore);
  });

  // Cross-App switch by top-level navigation (for example from Billing). The token is only readable through the
  // origin-restricted list above, expires within 20 minutes, and is bound to the target account.
  app.get('/accounts/switch', async (c) => {
    const handle = c.req.query('account_id') || '';
    const token = c.req.query('token') || '';
    const back = await safeReturn(c, deps, c.req.query('return_to') || '/user');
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

  // Signs out one account (by index, handle, or the active one). Other accounts stay signed in; none is auto-activated.
  app.post('/api/accounts/sign-out', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const { target, current, bs } = await findTarget(c, body);
    if (!target) {
      if (body.index !== undefined || body.account_id !== undefined) return c.json({ error: 'That account is not signed in on this device.', code: 'account_not_available' }, 404, noStore);
      return c.json({ ok: true, active_account_id: null, active_index: null, remaining: 0 }, 200, noStore);
    }
    const { rest, wasActive } = await signOutSlots(c, deps, bs, [target], current);
    const still = !wasActive && current ? rest.find((x) => x.slot.s === current.s) : null;
    return c.json({ ok: true, signed_out_index: target.slot.i, active_account_id: still ? await accountHandle(c, still.slot.s) : null,
      active_index: still ? still.slot.i : null, remaining: rest.length, remaining_indices: rest.map((x) => x.slot.i) }, 200, noStore);
  });

  const signOutAll = async (c: any) => {
    const { live, current, bs } = await accounts(c);
    for (const item of live) await deps.revoke(c, item.slot.s);
    if (current) await deps.revoke(c, current.s);
    clearSessionCookies(c);
    await endBrowserSession(c, bs);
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
    if (found) await signOutSlots(c, deps, found.bs, [found], found.current);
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

/**
 * Used by /api/logout after it revoked the signed-in session(s): invalidates their indices. With all=true every
 * account of this browser is signed out and the browser session ends. Other accounts are kept otherwise.
 */
export async function forgetSignedOutAccounts(c: any, revoke: (c: any, id: string) => Promise<void>, sessionIds: string[], all: boolean) {
  if (getCookie(c, LEGACY_COOKIE) !== undefined) {
    const bsForLegacy = await browserSession(c, true);
    if (bsForLegacy) await importLegacy(c, bsForLegacy);
  }
  const bs = await browserSession(c, false);
  if (!bs) return;
  if (all) {
    const { results } = await c.env.DB.prepare('SELECT session_id FROM account_browser_slots WHERE browser_session_id = ? AND removed_at IS NULL').bind(bs).all();
    for (const row of results || []) await revoke(c, String(row.session_id));
    await endBrowserSession(c, bs);
    return;
  }
  for (const id of new Set(sessionIds)) {
    await c.env.DB.prepare("UPDATE account_browser_slots SET removed_at = ?, removed_reason = 'signed_out' WHERE browser_session_id = ? AND session_id = ? AND removed_at IS NULL")
      .bind(nowIso(), bs, id).run();
  }
  if (!(await liveSlots(c, bs)).length) await endBrowserSession(c, bs);
}

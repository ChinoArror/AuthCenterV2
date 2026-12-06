# Aryuki Account: indexed routing and multi-account sessions

> Updated: 2026-12-07 (V2.4). Applies to `accounts.aryuki.com`.

This document describes the signed-in user area (`/user/...`), how several accounts are signed in at once in one browser,
how the numeric account index in the URL is resolved, and how sign-out and OAuth behave. It is written for maintainers
and security reviewers.

## 1. UI architecture

The user area follows the Google Account pattern.

| Part | File | Notes |
| --- | --- | --- |
| Routing shell | `src/UserArea.tsx` | Route `/user/:index/*`. Top bar (brand, settings search, help, notifications, avatar menu), section rail (a tab strip under 900 px), page fade, skeleton loading, stale-account screen |
| Personal info, Linked sign-in | `src/UserHome.tsx` | Row cards; avatar editor (crop, delete, 30-minute restore), name and birthday, register code, Google/GitHub link and unlink |
| Security pages | `src/UserArea.tsx`, `src/EmailAuthPages.tsx`, `src/AccountSecurityPanels.tsx` | Overview, then subpages with a back arrow: Your devices, Recent security activity, 2-Step Verification (`MfaSettings`), Passkeys, Password (`PasswordCard`), Email (`EmailChangeCard`) |
| Avatar menu | `src/AppTopBar.tsx` (`AccountMenu`) | With `accountIndex` it describes that tab's account, switches by index, signs out that account only |
| Client routing helpers | `src/accountRouting.ts` | Fetch wrapper, index parsing, account list, switch and sign-out helpers |

Sections: **Home** (`/user/N`), **Personal info** (`/personal-info`, `/personal-info/email`), **Security & sign-in**
(`/security`, `/security/devices`, `/security/activity`, `/security/two-step`, `/security/passkeys`, `/security/password`),
**Connections** (`/connections`), **Notifications** (`/notifications`) and **Payments & subscriptions** (opens Billing
after making the tab's account the browser's active one).

Legacy addresses redirect without ever keeping a UUID in the URL: `/user/<uuid>`, `/<uuid>`, `/<uuid>/edit`,
`/<uuid>/change-password`, `/<uuid>/passkey`, `/account/security`, `/account/notifications` and `/session` go to
`/user?to=<section>`, which opens the browser's active account at that section. Sign-in, MFA and OAuth completion now
redirect to `/user` instead of `/user/<uuid>`.

## 2. Server-side browser session and index mapping

Migration `0014_account_browser_sessions.sql` (additive) adds:

- `account_browser_sessions(id, next_index, created_at, last_seen_at, expires_at, revoked_at)`
- `account_browser_slots(browser_session_id, account_index, session_id, user_uuid, added_at, last_used_at, removed_at, removed_reason)`,
  primary key `(browser_session_id, account_index)`, and a partial unique index allowing one live slot per account.

The browser holds one cookie, `__Host-aryuki_bs`: 32 random bytes, `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`,
30 days. Only `SHA-256("bs:" + token)` is stored. The cookie identifies the browser session; it is not a credential for
any account.

Rules (implemented in `src/multiAccount.ts`):

| Event | Effect |
| --- | --- |
| Sign-in of a new account | Slot added with index `next_index`, then `next_index + 1`. Existing indices never change |
| Sign-in of an account already listed | Same index; the slot points to the new central session |
| Sign-out of one account | Its central session is revoked and its slot marked removed. The index is never reused in this browser session |
| Central session ends elsewhere (revoked, expired, user disabled) | The slot is marked removed on next use |
| Sign-out of every account, or the last remaining one | The browser session is revoked and the cookie cleared. The next sign-in starts at index 0 |
| Sixth account | The least recently used account is signed out (session revoked) to keep at most five |
| Earlier sealed cookie `__Host-aryuki_accounts` | Imported once (live sessions only), then deleted |

## 3. Resolving `/user/N`

The index is a routing mechanism only. It never establishes identity on its own:

1. Pages under `/user/N` send `X-Aryuki-Account: N` on their own same-origin requests to account-scoped APIs
   (`/api/*` except `/api/accounts*`, and `/v2/mfa/*`). The wrapper is installed in `src/main.tsx`.
2. `accountIndexGuard` (registered before all other routes) accepts the header only from the same site
   (`Sec-Fetch-Site`, `Origin`), and only canonical integers.
3. N is looked up **only** inside the browser session found from the cookie. The referenced central session is
   re-validated in D1 (not revoked, not expired, device session live, user active, same owner).
4. If the tab's account is not the cookie-active account, the guard presents a freshly minted access token for that
   session to the existing auth code (every existing ownership and permission check runs unchanged). The other
   account's refresh token is not forwarded. Session-cookie changes made by the handler are dropped, so acting in one
   tab never replaces or clears the cookie-active account.
5. Unknown, removed or stale indices get `401 account_index_invalid`. The UI then shows **This account isn't signed
   in** with the remaining accounts, instead of falling back to another account.

`GET /api/accounts` lists the browser's accounts with `index`, opaque `account_id`, name, email and avatar (never user
UUIDs). Avatars use `/api/accounts/avatar/<account_id>`, which resolves only inside the caller's browser session. `GET /api/accounts/resolve?index=N` (same origin only) returns one account or 404.

**Per-tab vs browser-wide account.** Visiting `/user/2` only changes what that tab shows. The browser-wide account
(used by other Apps and labelled **Default**) changes only through an explicit choice: the avatar menu, the account
chooser, or actions that hand off to another App or provider (Billing, Google/GitHub linking), which activate the tab's
account first.

## 4. Switching, adding and signing out

- **Switch**: `POST /api/accounts/switch {index}` rotates a new refresh token for the chosen existing session and sets
  the session cookies. No password, because the session already exists. The page stays on the same section.
- **Add**: `/accounts/add?continue=/user` opens `/login?add_account=1`. The login page never auto-continues on this path.
- **Sign out of this account**: `POST /api/accounts/sign-out {index}` revokes that session and its refresh token,
  removes the index, clears the cookies if it was the cookie-active account, and **does not activate another account**.
  The UI then shows the account chooser (or the sign-in page if none remain).
- **Sign out of all accounts**: `POST /api/accounts/sign-out-all` (or `POST /api/logout?all=1`).
- **`POST /api/logout`** (used by Apps and the SDK) signs out the signed-in account only. Other accounts stay.

## 5. Re-authentication after sign-out and OAuth

After account A signs out:

- its central session, refresh token, cookies and index are gone, so `/api/auth/session/continue`, the landing page
  and the login page have nothing to continue with;
- the login page's App auto-continue runs only with the browser's active account and never on `add_account=1` or
  `prompt=login`;
- an old `/user/N` link or tab for A gets `account_index_invalid`;
- Google sign-in sends `prompt=select_account`, and GitHub sign-in sends `prompt=select_account`, so an existing
  provider session never silently signs A back in;
- signing out of Aryuki does not sign the person out of Google or GitHub.

Signing in to A again requires an explicit sign-in (password, code, passkey, or an explicit provider account choice).
A then receives a new index.

## 6. Security considerations

| Threat | Mitigation |
| --- | --- |
| IDOR or cross-account access through the index | The index maps only within the caller's own server-side browser session; every request is re-authorised by the existing checks for the resolved account |
| Forged header from another site | Custom header requires CORS preflight (not allowed); `Sec-Fetch-Site`/`Origin` checked; `403` otherwise |
| Session confusion between tabs | Per-request header; cookie changes for a non-active account are dropped; the active account's refresh token is never sent for another account |
| Stale state after sign-out | Revocation is server-side; indices are never reused; stale indices fail closed |
| Silent re-login | No auto-continue after sign-out or on add-account; provider account choosers are forced |
| Cookie theft | `__Host-` prefix, `Secure`, `HttpOnly`, `SameSite=Lax`; only a hash is stored; the cookie alone grants nothing without the live central sessions |
| Over-retention | Browser sessions expire after 30 days and end when the last account signs out |

Re-verification, 2-Step Verification, risk scoring and human checks are described in `docs/security-trust-risk.md`.

Unchanged: CSRF origin guard for non-GET requests, MFA step-up, session revocation, audit events, admin console
isolation (administrators are never part of the account list).

## 7. Tests

| Suite | What it covers |
| --- | --- |
| `test/multi-account.test.ts` (9) | Index allocation and stability, no UUIDs exposed, hashed cookie, index never reused, restart at 0, per-tab selection, cookie isolation, stale/invalid/foreign indices, MFA endpoints follow the tab, App endpoints ignore the header, switching, sign-out semantics, five-account limit, cross-App tokens |
| `test/account-logout.test.ts` (4) | Mandatory logout steps 1 to 8 against the full Worker: logout, refresh, reopen login, continue, old index, Google and GitHub `prompt=select_account`, explicit re-sign-in, logging out A keeps B and C, `?all=1`; per-tab logout; data isolation and IDOR |

Run with `npm run test:v2`. Owner acceptance with three real Beta accounts is recorded separately in the V2.4 acceptance
package.

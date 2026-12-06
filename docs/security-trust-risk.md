# Aryuki Account: re-verification, 2-Step Verification, risk and human checks

> Updated: 2026-12-07 (V2.4). Applies to `accounts.aryuki.com`. For maintainers and security reviewers.

## 1. "Verify it's you" (trust-based re-verification)

Sensitive actions no longer ask for a password or a Turnstile token on the same page. Each one calls
`requireTrust(c, identity, action)` (`src/trust.ts`), which:

1. records a risk assessment for `sensitive:<action>` (users only);
2. answers `423 action_restricted` if an administrator paused security changes (`sensitive` or `all`);
3. otherwise checks the session's latest proof in `auth_session_verifications` against the policy for the account's
   current risk level, and answers `403 reauth_required` when it is too old or too weak.

| Risk level | Proof valid for | Minimum strength |
| --- | --- | --- |
| low | 10 minutes | 1 (any) |
| elevated | 5 minutes | 2 (password or stronger) |
| high | 2 minutes | 3 (passkey or authenticator); 2 if the account has neither |

Strength: passkey, authenticator (TOTP) and a completed sign-in second step = 3; password and Google/GitHub sign-in =
2; email code = 1. Sign-in records its proof automatically, so a person who has just signed in (for example with a
passkey) is not asked again.

Gated actions: email change request, adding a password, every 2-Step Verification change, authenticator setup, change
and removal, passkey registration and deletion (users and the administrator), Google/GitHub linking and unlinking.

Endpoints (same shape under `/api/user/verify` for accounts and `/admin/verify` for the administrator):
`GET` (trusted, methods, `strong_required`, masked email; never the score), `POST /password`, `/totp`, `/email/send`,
`/email`, `/passkey/options`, `/passkey`. Limits: 8 attempts per 5 minutes per account; email codes last 10 minutes,
resend after 60 seconds, at most 5 per challenge and 10 per hour. Failures are audited as `reauth_failed`; three in an
hour trigger a risk assessment.

UI: `/user/N/verify?continue=<page>` (`src/SecurityVerify.tsx`). `continue` must be a page of the same account index;
anything else falls back to Security. The administrator dashboard shows the same panel in a dialog and repeats the
change afterwards.

## 2. 2-Step Verification

Migration `0015_trust_risk_mfa_methods.sql` moves the on/off state to `auth_mfa_state`. 2-Step Verification is turned
on with at least one configured second step: a registered passkey (unless switched off as a second step), an
authenticator app, or email codes (verified email). Backup codes are created when it is turned on. The database trigger
`enforce_auth_session_mfa` still refuses sessions without a second factor while it is on. The last configured method
cannot be removed while it is on (`409 last_method`). The legacy one-step enrollment endpoints remain as aliases.

Settings API (`/v2/mfa/*`, administrator under `/v2/mfa/admin/*`): `status`, `authenticator/start|confirm|remove`,
`methods`, `recovery-codes/regenerate`, `enable`, `disable`.

## 3. Risk assessment

`assessRisk` (`src/risk.ts`) scores sign-ins, failed sign-in bursts, failed re-verification and sensitive changes from
request signals: new country, new network (ASN), new device or browser, country change within two hours, Tor, automated
client, low Cloudflare bot score, failed sign-ins, failed re-verification, and bursts of security changes. Score ≥ 40 is
elevated, ≥ 70 high. The current level is the highest score of the last 24 hours after the last administrator review.

Optional AI review (Billing AI gateway, `POST /v1/internal/ai/risk-review` over the service binding, no user quota) runs
after the response for elevated events by default. It can only raise a score. Configure it under Risk & alerts → AI
review; the model alias must be mapped in Billing → AI models, otherwise reviews record `ai_status` with the error and
internal scoring continues.

Elevated or high risk creates an in-app alert and a `security_alert` email (orange warning, red critical; at most one
per 6 hours; never the score). High risk also emails `ADMIN_EMAIL`. Administrators see scores, signals and AI notes in
**Risk & alerts**, can mark an account reviewed, and can pause functions: `sensitive` (security changes), `apps` (App
sign-in) or `all` (sessions revoked, sign-in blocked). The user is notified of every restriction.

## 4. Conditional human verification

Turnstile is hidden by default. `humanCheck` (`src/humanCheck.ts`) asks for it only when: 5 failed sign-ins from the
network in an hour, more than 3 requests per hour for registration, code and reset endpoints, 3 failed sign-ins for the
account, an automated client, Tor, a bot score below 30, or a high-risk account. The response is
`400 {code: "human_verification_required", site_key}`; the auth pages show a separate **Confirm you're human** step and
repeat the request with the token.

## 5. Administrator sign-in methods

Dashboard → **My sign-in & security**: passkeys, an authenticator app (`admin_mfa_totp`; required after the password
when set), active administrator sessions and recent activity. The password stays the `ADMIN_PASSWORD` deployment secret.
Basic-auth API calls (password on every request) are not subject to the administrator second step.

## 6. Operations

- Recovery for migration 0015: D1 Time Travel bookmark taken immediately before applying
  (`wrangler d1 time-travel restore auth-center-v2-db --bookmark=<bookmark> --env cloud`).
- Administrator locked out of the authenticator app: sign in with a passkey, or remove it with
  `wrangler d1 execute auth-center-v2-db --remote --env cloud --command "DELETE FROM admin_mfa_totp"`.
- Lift a user restriction from the dashboard (Risk & alerts → account → Nothing paused).

## 7. Tests

`test/v2-mfa.test.ts`: trust gate on every change, enable with a passkey only, last-method protection, database
trigger, re-verification windows and strengths, single-use codes, the score never sent to users, alerts and email,
notification merge, administrator overview and restrictions. `test/account-security.test.ts`: administrator reset.

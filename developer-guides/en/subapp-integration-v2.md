# SubApp integration, start to finish (V2)

> Updated: 2026-12-13. This is the complete process for connecting a SubApp to Aryuki Account and Billing. New Apps are always V2. The last section explains Legacy Apps and how to convert one.

A SubApp signs people in with Aryuki Account (Authorization Code with PKCE), receives a short-lived access token that carries the person's profile, and asks Billing what the person may use. Prices, plans, gifts and refunds live in Billing, never in your App.

## New (V2) and old (Legacy) at a glance {#versions}

| | **V2 (new Apps)** | **Legacy (old Apps)** |
| --- | --- | --- |
| Registration | Administrator form **Register an App** (identity, callbacks, access model, meters, storage, service credential) | Older registration with a shared secret |
| Sign-in | `GET /v2/auth/authorize` with PKCE S256, then `POST /v2/auth/token` from your backend | Redirect with `?token=...` to your callback, verified with `/api/verify` |
| Token | ES256 JWT (`at+jwt`, 15 minutes), audience = your App ID, verifiable with the public JWKS | HS256 JWT issued for the App |
| Profile in the token | `sub` = `uuid`, `username`, `name`, `email`, `email_verified`, `avatar_url` | The same profile fields |
| Who may use the App | Billing: purchases, plans, gifts (access model chosen at registration) | Per-person permissions in Aryuki Account |
| Renewal | Refresh token rotation on your backend; `prompt=none` for silent re-authorization | Redirect to Aryuki Account when the JWT expires |
| Billing features | AI, meters, storage, checkout links, subscriptions | Not available |

**Use V2 for everything new.** Legacy Apps keep working unchanged until an administrator converts them; see [Legacy Apps](#legacy).

## Standards for every SubApp {#standards}

1. **Identify people by `uuid`** (the same value as `sub`). Usernames, names and emails can change; the UUID never does and survives App conversion.
2. **Show the profile from the token**: name, `@username`, email and photo (`avatar_url`, which can be null).
3. **Never trust the browser for identity.** Read the person only from a verified token on your backend, never from URL parameters, local storage or form fields.
4. **Keep secrets on the backend.** The service credential, access and refresh tokens never reach the browser; the browser holds only your own Secure, HttpOnly, host-only session cookie.
5. **Exact HTTPS callbacks.** Every callback URL is registered exactly; no wildcards or open redirects.
6. **PKCE S256 and `state` on every sign-in**, checked before exchanging the code. Codes are single-use and expire after 60 seconds.
7. **Idempotent writes.** Send an operation ID (letters, digits, `-`, `_`, up to 96 characters) with every Billing write and reuse it on retries.
8. **Errors by status**: 401 sign in again, 403 explain the missing access, 409 reconcile, 429 and 503 retry after the given delay. Never show raw error bodies to people.
9. **Recognise the platform administrator by `role: admin`** from introspection, never by username.
10. **No prices in your App.** Link to the Billing Store and workspace for purchases, plans and usage.
11. **Never log tokens, credentials or full emails.**
12. **Keep the App profile current** (icon, homepage, privacy policy, terms). A privacy policy is required for Apps that expose an MCP resource and recommended for every App; see [Privacy policy requirements](privacy-policy-requirements.md).

## Step 1: Register the App {#register}

An Aryuki Account administrator registers the App with the form under **Applications › Register an App** (see the administrator guide, *Register an App*): App ID, display name, exact callback URLs, access model (Free, Lifetime purchase, Subscription, Restricted), resource meters (AI, storage, agent runs, compute, items, custom), storage policy ID and a **service credential** unique to this App. When it shows **V2** and **In sync**, a Billing administrator sets its prices or plans.

You receive: the **App ID**, the **service credential** (store it as a Worker secret) and the registered **callback URLs**.

After registration, the administrator completes the **App profile** on the App's page: the App icon (PNG, shown when people approve AI agents and in the Billing store), the **privacy policy URL** (required for MCP-enabled Apps, [requirements](privacy-policy-requirements.md)) and the optional homepage and Terms of Service URLs. People reach these pages from the App description when they approve an agent.

## Step 2: Install the SDK {#install}

Install `@aryuki-dev/shared-types`, `@aryuki-dev/auth-sdk` and `@aryuki-dev/billing-sdk` (and the AI or storage SDKs if you use them). Versions, registry access and Workers Builds settings: [SDK packages and SubApp integration](sdk-packages-and-subapp-integration.md#install).

## Step 3: Sign people in {#sign-in}

1. Create a random `state` and a PKCE verifier; keep both server-side for this browser (or in a short-lived signed cookie).
2. Redirect to `AuthClient.authorizeUrl(origin, { redirectUri, state, challenge })`, which builds `GET https://accounts.aryuki.com/v2/auth/authorize?client_id=…&redirect_uri=…&state=…&code_challenge=…&code_challenge_method=S256&response_type=code`. Optional `prompt`: `select_account` (choose an account), `login` (add an account) or `none` (no page; `login_required` if nobody is signed in).
3. On your callback, check `state`, then exchange the code from your backend: `exchange({ code, verifier, redirectUri }, { serviceToken })`. This calls `POST /v2/auth/token` with `grant_type=authorization_code` and the header `x-aryuki-service-authorization: Bearer <service credential>`.
4. Store the returned grant (`access_token`, `refresh_token`, `expires_in`) server-side and set your session cookie.

If the person may not use your App, Aryuki Account does not send them back to you: it shows its own explanation page (buy, plan needed, gift on its way, invitation only, access on hold).

## Step 4: Read the person's profile {#profile}

The access token is a JWT with these claims:

| Claim | Meaning |
| --- | --- |
| `sub`, `uuid` | The person's permanent ID; key your users by it |
| `username` | Their username (can change) |
| `name` | Their full name (falls back to the username) |
| `email`, `email_verified` | Their email, or null, and whether it is verified |
| `avatar_url` | Their profile photo URL, or null |
| `client_id`, `aud` | Your App ID |
| `sid` | The App session (changes on each sign-in) |
| `acr`, `amr` | `aal2` and `['mfa', …]` when the person completed 2-Step Verification |
| `iat`, `exp`, `iss` | Issued at, expiry (15 minutes), issuer `https://accounts.aryuki.com` |

Verify it on your backend before use, either:

- **locally** with the public keys at `https://accounts.aryuki.com/.well-known/jwks.json` (ES256, `typ` `at+jwt`, issuer and audience = your App ID), or
- **with introspection**: `verifyUserToken({ serviceToken, accessToken })`, which also returns `role` (`admin` for the platform administrator, `user` otherwise) and the same profile fields.

```js
const identity = await auth.verifyUserToken({ serviceToken: env.SERVICE_CREDENTIAL, accessToken: grant.access_token });
const user = { id: identity.uuid ?? identity.sub, username: identity.username, name: identity.name, email: identity.email, avatar: identity.avatar_url };
```

The administrator signs in with `sub` and `uuid` = `admin`, name **Admin** and no email.

## Step 5: Keep the session and sign out {#session}

- **Refresh** before `exp` from your backend: `refresh(refreshToken, requestId, { serviceToken })` (`grant_type=refresh_token`; refresh tokens rotate, so store the new one; reuse the same request ID for concurrent retries).
- **Silent re-authorization:** if refreshing fails, redirect with `prompt=none`; you get a new code while the person's Aryuki session is valid, or `login_required`.
- **Sign out:** `revoke({ scope: 'app' }, options)` ends this App session; clear your cookie.
- **Multiple accounts:** people can switch accounts in Aryuki Account; treat a different `sub` as a different person. Details: [Unified sign-in and silent renewal](unified-login-and-silent-renewal.md).

## Step 6: Access and Billing {#billing}

- **Who may use the App** is decided by Billing at sign-in (Step 3). Your App does not need to check purchases itself.
- **Send people to Billing** for purchases, plans and usage: `https://billing.aryuki.com/store?app=<App ID>` and `https://billing.aryuki.com/user?view=usage|subscriptions|transactions|apps|storage`.
- The person's Billing data (usage, entitlements, subscriptions) belongs to their Billing session; show it by linking to Billing, not by reading it with your App token.

## Step 7: Optional features {#features}

| Feature | What to use | Guide |
| --- | --- | --- |
| AI | Billing AI aliases (`AiClient`), charged in US dollars of usage (1 AI credit = US$1); send `x-aryuki-app-id` | [Agent quota and rate limits](api-usage-limits.md) |
| Counting work | Billing meters: reserve, then commit or release (`meter:report`) | [Billing API](https://billing.aryuki.com/dev/docs/api.html) |
| Files | Storage policy and attachments (`storage:meter`); when a person's storage stays over the limit, delete the files from `storageRemovals()` and release them | [Storage and transfer SDKs](storage-and-transfer-sdks.md) |
| Test accounts | Test identities for developers and reviewers | [Test identity integration](test-identity-integration.md) |
| AI agents (MCP) | Expose an MCP server that AI apps use with the person's permission; list the agents connected to your App (name, icon, endpoints, permissions) with `POST /v2/auth/mcp-connections` | [MCP integration](mcp-integration-v2.md) |

## Step 8: Check and go live {#go-live}

1. An administrator opens the App and runs **Open integration check**; fix anything it reports.
2. Test: sign in, refresh, sign out, a second account, the access page when the person has no access, and each optional feature.
3. Confirm your production callbacks, secrets and that no token or credential reaches the browser or logs.
4. Ask a Billing administrator to put the App's products or plans on sale.

## Legacy Apps (old version) {#legacy}

Legacy Apps were registered before V2. They receive a JWT on their callback (`?token=...`), verify it with `/api/verify?app_id=...`, and Aryuki Account decides access with per-person permissions. The token carries the same profile fields (`uuid`, `username`, `name`, `email`, `avatar_url`). Legacy Apps keep working unchanged; their guides are marked **Legacy**: [SSO and analytics system](subapp-integration.md), [OAuth and external registration](oauth-and-external-registration.md) and [Integration troubleshooting](integration-troubleshooting.md).

**Convert a Legacy App to V2**

1. Implement Steps 2–6 in your App (V2 sign-in on your backend, key users by `uuid`, which keeps the same value).
2. An administrator opens the App, selects **Convert to V2**, reviews the impact (permissions, permanent grants, products, orders, storage) and confirms. The conversion can't be undone; existing paid access is preserved.
3. Run the integration check and test as in Step 8.

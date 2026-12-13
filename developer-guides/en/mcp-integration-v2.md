# MCP integration for SubApps (V2)

> Updated: 2026-12-13. How a V2 SubApp exposes an MCP server that AI apps (ChatGPT, Claude, Claude Code, Codex, VS Code and others) can use with the person's permission. Aryuki Account is the OAuth authorization server; your MCP endpoint is a protected resource.

## How it works {#overview}

1. An AI app calls your MCP endpoint without a token and receives **401** with a `WWW-Authenticate` header pointing to your protected resource metadata.
2. The AI app discovers Aryuki Account, registers (Client ID Metadata Document, or automatic registration), and sends the person to Aryuki Account.
3. The person signs in, sees your App (icon, description, homepage, privacy policy, terms), the AI app and the requested permissions, chooses a duration and approves.
4. The AI app receives a 10-minute access token whose audience is your MCP endpoint, and renews it with a rotating refresh token.
5. Your server verifies every request locally, checks the tool's permissions and runs it.

Each AI app gets its own authorization for your App; people manage them under **Connected agents** in their account.

## Requirements {#requirements}

- A **V2 App** with an App profile that includes a **privacy policy** ([requirements](privacy-policy-requirements.md)) and ideally an icon, homepage and terms.
- A public HTTPS MCP endpoint on port 443 (for example `https://app.example/mcp`), using Streamable HTTP.
- The App's existing service credential (kept on your backend).
- The unpublished `@aryuki-dev/mcp-auth` helper package (ask the platform team) or an equivalent implementation of the rules below.

## Step 1: Describe your permissions {#manifest}

Write a capability manifest: the permissions (scopes) your tools need and which tool needs which permission.

- Scope names are `<app_id>:<capability>:<action>`, for example `notes:documents:read`.
- Standard actions: `read`, `create`, `update`, `execute`, `share`, `delete`, `admin`. Other actions (for example `publish`, `redeem`) are custom actions and need a classification; they always need administrator approval.
- Every tool needs a `title`, `readOnlyHint` and `destructiveHint`. Destructive tools need a `delete`, `share` or `admin` permission and `status_check: "sync"`.
- At least one scope is `initial`: it is requested first.
- Changing a permission's meaning (higher risk, private data, more downstream use) requires a new `major` version; people then approve it again.
- Optional: `billing_tools: ["status", "usage_history"]` adds the standard read-only Billing tools (see Step 6).
- Optional: `identity_tools: ["profile", "email"]` (either or both) adds the standard account information tools (see Step 7).

Submit it with your service credential: `POST /v2/auth/mcp-manifest` with `{ client_id, resource, manifest }`. An administrator reviews the revision, then it becomes active. Unapproved tools are hidden and refused.

## Step 2: Register the resource {#register}

An administrator opens **AI agents (MCP)** in the console, picks your V2 App, enters the MCP endpoint URL, display name and privacy policy URL (plus optional homepage and terms), and, if you use them, enables personal tokens and enters your revocation events URL. After the first manifest is approved, the resource is activated.

## Step 3: Serve protected resource metadata {#metadata}

Serve `GET /.well-known/oauth-protected-resource/<path>` (and at the root) with:

```json
{ "resource": "https://app.example/mcp", "authorization_servers": ["https://accounts.aryuki.com"],
  "scopes_supported": ["notes:documents:read"], "bearer_methods_supported": ["header"], "resource_name": "Notes" }
```

Read the active scopes and tools from `POST /v2/auth/app-config` (field `mcp`). Never list `offline_access`.

## Step 4: Verify every request {#verify}

- Run the check **before** your MCP handler: a missing or invalid token gets **401** `WWW-Authenticate: Bearer resource_metadata="…", scope="<initial scopes>"`.
- Verify the JWT with `https://accounts.aryuki.com/.well-known/jwks.json`: `typ at+jwt`, ES256, `iss`, `aud` equal to your endpoint, `exp`, `token_use: mcp`. Key people by `sub` (the UUID).
- A tool without the needed permission gets **403** `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"` listing every scope it needs. When a permission ended, put the reauthorization guidance in `error_description` and in the tool error.
- Do not rely on MCP sessions or SSE resumption for security; close open streams when the token expires.
- Never forward the agent's token to other services.

## Step 5: Report activity and check status {#activity}

- **Activity (required):** after the first successful tool call of each hour for a grant, send `POST /v2/auth/mcp-activity` with `{ client_id, marks: [{ gid, hour, source: "tool" }] }`. Refreshes do not count, so without these reports connections end after the inactivity limit.
- **Status checks:** before `sync` tools (and `cached` tools at most every 30 seconds), call `POST /oauth/introspect` (HTTP Basic with App ID and service credential).
- **Revocation events (optional):** if you registered an events URL, Aryuki Account posts `{ event, grant_id, not_after }` signed with `x-mcp-auth-signature: sha256=<HMAC>`, keyed by the SHA-256 (base64url) of your service credential. Deny that grant until `not_after`.
- **Personal MCP tokens** (`mcp_pat_…`) are opaque; always introspect them.

## Step 6: Billing information and quota use {#billing}

- To use AI, meters or storage for the person, exchange the MCP token for a short-lived **delegated token** (RFC 8693) at `POST /oauth/token` with `grant_type=urn:ietf:params:oauth:grant-type:token-exchange`, and call Billing with it as you do today. It carries only capabilities the person approved.
- With `billing_tools`, the standard read-only tools return this App's access, subscription status (no prices), AI allowance percentages and reset times, AI Credits, meters, storage and usage history. They never buy, pay, redeem or change plans.

## Step 7: Profile and email {#identity}

Two reserved platform permissions let an agent read who the person is, each approved separately:

| Opt in with | Scope (defined by the platform) | Standard tool | Returns |
| --- | --- | --- | --- |
| `identity_tools: ["profile"]` | `<app_id>:profile:read` | `get_profile` | Account ID, username, full name, avatar URL |
| `identity_tools: ["email"]` | `<app_id>:email:read` | `get_email` | Current email address, verification status |

- You cannot declare these scopes yourself; their text and risk are fixed. Profile never includes the email address, and email never includes the profile.
- The consent page shows them under **Account information**. They are never preselected; the person ticks each one. Existing grants never gain them when you opt in later: people approve them on their next consent.
- Read the values from AuthCenter on every call: introspect the MCP token (`POST /oauth/introspect`). The response contains `profile` only while the profile permission is active, and `email` with `email_verified` only while the email permission is active. Removing a permission, ending a grant or revoking it takes effect on the next call. Do not store the values in your database.
- `identityTools()` in `@aryuki-dev/mcp-auth` provides both tools and does the introspection for you.
- The avatar URL is a public AuthCenter address that changes when the picture changes; it carries no credentials. It is `null` when the person has no picture.
- Personal MCP tokens can carry these permissions. Reviewer test identities can grant profile (their own test name, no picture) but never email.
- Keep your existing `whoami` tool as it is; it returns only the opaque account ID.

## See the agents connected to your App {#connections}

Your backend can list the agents the signed-in person connected to your App: `POST /v2/auth/mcp-connections` with your service credential and the person's App session token. Each item has the client name, vendor, verification tier, **icon URL**, redirect hosts, your resource endpoint, permissions, status, created and last-used times. Use it to show people which agents act in your App.

## Reference implementation {#sample}

`BillingCenter/examples/mcp-sample-app` is a complete, independent SubApp Worker (Sample Notes) that implements every step above with the SDKs: V2 sign-in, protected resource metadata, `createMcpServer` from `@aryuki-dev/mcp-auth` (verification, approved-manifest tool filtering, scope enforcement, status checks, activity reporting), a custom permission action, the profile and email tools, read-only Billing tools through delegated tokens, revocation events and an inspection page. Copy its structure for a new SubApp.

The account-wide Billing information (all Apps, transactions, Reset Cards) is a separate MCP resource, `https://billing.aryuki.com/mcp`, authorized independently of your App.

## Checklist {#checklist}

- [ ] Privacy policy published and entered; icon and homepage set.
- [ ] Manifest approved; destructive tools use `sync` status checks.
- [ ] 401 and 403 challenges as above; tokens verified on every request.
- [ ] Activity marks sent; Billing calls use delegated tokens only.
- [ ] Profile and email, if used, read through introspection on every call and not stored.
- [ ] Tested with an AI client in a test environment before release.

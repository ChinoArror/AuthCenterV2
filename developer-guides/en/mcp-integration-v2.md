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

## Who does what {#roles}

| Order | Who | What | Where |
| --- | --- | --- | --- |
| 1 | Administrator | Register the V2 App (if not yet) and complete its App profile: icon, privacy policy, homepage, terms | Console › Applications › the App |
| 2 | Developer | Build the MCP endpoint, protected resource metadata and manifest (Steps 1, 3–7) | Your SubApp |
| 3 | Administrator | Add the MCP resource for the App | Console › AI agents (MCP) › Add resource |
| 4 | Developer | Deploy; the App submits its manifest | `POST /v2/auth/mcp-manifest` |
| 5 | Administrator | Review the revision (scopes, risk, tools), approve it, then activate the resource | Console › AI agents (MCP) › Revisions |
| 6 | Developer | Test with real AI clients (see [Test your integration](#testing)) | Codex, ChatGPT, Claude Code, VS Code |

Repeat 4–5 whenever the manifest changes. Unchanged resubmissions are ignored, so submitting on every deploy or on a schedule is safe.

## Quick start with the SDK {#quickstart}

`@aryuki-dev/mcp-auth` implements Steps 3–7. A Cloudflare Worker needs roughly this (simplified from the reference implementation):

```js
import { createMcpServer, protectedResourceMetadata, resourceConfigLoader, submitManifest,
  verifyRevocationEvent, Denylist, identityTools } from '@aryuki-dev/mcp-auth';
import { manifest } from './manifest.js';

let state;
function mcp(env) {
  if (state) return state;
  const base = { issuer: env.AUTH_ISSUER, appId: env.APP_ID, serviceCredential: env.SERVICE_CREDENTIAL };
  const config = resourceConfigLoader({ ...base, resource: env.PUBLIC_ORIGIN + '/mcp', ttlSeconds: 30 });
  const denylist = new Denylist();
  const ident = identityTools(base);
  const tools = [
    { name: 'search_notes', description: 'Search your notes.', inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
      handler: async (args, ctx) => searchNotes(env, ctx.token.sub, args.q) },   // ctx.token.sub: the person's account ID
    ...ident.definitions.map(d => ({ name: d.name, description: d.title, inputSchema: { type: 'object', properties: {} },
      handler: (_args, ctx) => ident.call(d.name, ctx.rawToken) })),
  ];
  state = { config, denylist, server: createMcpServer({ ...base, name: 'Notes', version: '1.0.0', config, tools, denylist }) };
  return state;
}

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/.well-known/oauth-protected-resource'))
      return Response.json(protectedResourceMetadata({ config: await mcp(env).config(), issuer: env.AUTH_ISSUER, name: 'Notes' }));
    if (path === '/mcp') return mcp(env).server(request, p => ctx.waitUntil(p));
    if (path === '/.well-known/mcp-auth/events' && request.method === 'POST') {
      const body = await request.text();
      const event = await verifyRevocationEvent(env.SERVICE_CREDENTIAL, body, request.headers.get('x-mcp-auth-signature'));
      if (!event) return new Response(null, { status: 401 });
      if (event.event !== 'grant_narrowed') mcp(env).denylist.add(event.grant_id, event.not_after, event.grant_version);
      return new Response(null, { status: 204 });
    }
    return new Response('Not found', { status: 404 });
  },
  async scheduled(_event, env) {   // keeps the manifest in step with the code
    const result = await submitManifest({ issuer: env.AUTH_ISSUER, appId: env.APP_ID, serviceCredential: env.SERVICE_CREDENTIAL,
      manifest: manifest(env.APP_ID, env.PUBLIC_ORIGIN + '/mcp') });
    if (result.status >= 300) console.warn('manifest_submission_failed', result.status, result.body?.code);
  },
};
```

`createMcpServer` answers `initialize`, `ping`, `tools/list` and `tools/call`; returns the 401 and 403 challenges; lists only approved tools the token may call; enforces scopes; runs status checks; and reports activity. Keep a persistent copy of revoked grants (for example in D1) if your Worker has several instances; the reference implementation does.

## Step 1: Describe your permissions {#manifest}

Write a capability manifest: the permissions (scopes) your tools need and which tool needs which permission.

- Scope names are `<app_id>:<capability>:<action>`, for example `notes:documents:read`.
- Standard actions: `read`, `create`, `update`, `execute`, `share`, `delete`, `admin`. Other actions (for example `publish`, `redeem`) are custom actions and need a classification; they always need administrator approval.
- Every tool needs a `title`, `readOnlyHint` and `destructiveHint`. Destructive tools need a `delete`, `share` or `admin` permission and `status_check: "sync"`.
- At least one scope is `initial`: it is requested first.
- Changing a permission's meaning (higher risk, private data, more downstream use) requires a new `major` version; people then approve it again.
- Optional: `billing_tools: ["status", "usage_history"]` adds the standard read-only Billing tools (see Step 6).
- Optional: `identity_tools: ["profile", "email"]` (either or both) adds the standard account information tools (see Step 7).

Standard actions and their minimum classification, risk and sign-in level:

| Action | Classification | Minimum risk | Sign-in | Typical tool |
| --- | --- | --- | --- | --- |
| `read` | read | low (medium for private data) | normal | search, get |
| `create` | mutate | medium | normal | create |
| `update` | mutate | medium | normal | edit, rename |
| `execute` | consume | medium | normal | run a job that uses quota |
| `share` | external-effect | high | normal | publish, invite, send |
| `delete` | destructive | high | 2-step verification | delete |
| `admin` | administrative | critical | 2-step verification | settings, members |

High-risk permissions end after 14 days without use and 90 days at most, and are never offered to unverified clients (unknown local apps and automatically registered clients). Critical permissions are offered only to first-party and verified clients.

A complete manifest (two scopes, a custom action, Billing and profile):

```json
{
  "manifest_version": 1,
  "app_id": "notes",
  "resource": "https://notes.example/mcp",
  "billing_tools": ["status"],
  "identity_tools": ["profile"],
  "actions": [{ "name": "publish", "classification": "external-effect", "risk": "high",
    "text": { "en": { "verb": "Publish", "description": "Make a note visible to anyone with the link." },
              "ja": { "verb": "公開", "description": "ノートをリンクで公開します。" } } }],
  "scopes": [
    { "name": "notes:documents:read", "major": 1, "data_class": "private", "initial": true,
      "text": { "en": { "title": "View your notes", "description": "Read and search your notes." },
                "ja": { "title": "ノートを表示", "description": "ノートを読み取り、検索します。" } } },
    { "name": "notes:documents:publish", "major": 1, "data_class": "private",
      "text": { "en": { "title": "Publish your notes", "description": "Make selected notes public." },
                "ja": { "title": "ノートを公開", "description": "選んだノートを公開します。" } } }
  ],
  "tools": [
    { "name": "search_notes", "title": "Search notes", "required_scopes": { "all": ["notes:documents:read"] },
      "annotations": { "readOnlyHint": true, "destructiveHint": false } },
    { "name": "publish_note", "title": "Publish a note", "required_scopes": { "all": ["notes:documents:publish"] },
      "annotations": { "readOnlyHint": false, "destructiveHint": false, "openWorldHint": true }, "status_check": "cached" },
    { "name": "billing_status", "title": "Billing status", "required_scopes": { "all": ["notes:billing:read"] },
      "annotations": { "readOnlyHint": true, "destructiveHint": false } },
    { "name": "get_profile", "title": "Your profile", "required_scopes": { "all": ["notes:profile:read"] },
      "annotations": { "readOnlyHint": true, "destructiveHint": false } }
  ]
}
```

Scope and action texts are shown to people on the consent page: write them in plain language, in English and Japanese, without links or markup. Reserved scopes (`<app>:billing:read`, `<app>:profile:read` and so on) are generated by the platform; reference them in tools but do not declare them.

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

## Test your integration {#testing}

1. **Metadata:** `curl https://app.example/.well-known/oauth-protected-resource/mcp` lists your approved scopes. `curl -X POST https://app.example/mcp` returns 401 with `resource_metadata`.
2. **Codex CLI** (fastest end-to-end test):
   ```
   codex mcp add my-app --url https://app.example/mcp
   codex mcp login my-app
   codex exec "Use my-app: call each tool once and report the results."
   ```
3. **ChatGPT:** add your endpoint as a connector or app in developer mode, connect, approve, then ask it to use your tools.
4. **Claude Code:** `claude mcp add --transport http my-app https://app.example/mcp`, then `claude mcp login my-app` in a terminal.
5. **Lifecycle checks:** wait more than 10 minutes and call a tool (silent renewal); remove one permission under Connected agents (that tool is refused); use Remove access (calls stop at once with an events URL, otherwise within 10 minutes); create a personal token and call with it.
6. **Reviewers:** for directory review, give reviewers a test identity with AI agent review enabled rather than a real account (console › AI agents (MCP) › Reviewer test identities).

Use only synthetic data in tests. Never paste access tokens, refresh tokens, personal tokens or service credentials into chats, tickets or logs.

## Troubleshooting {#troubleshooting}

| Symptom | Cause | Fix |
| --- | --- | --- |
| Client reports `invalid_target` | The resource is not registered, not active, or the URL differs | Check the exact URL (scheme, host, path, no trailing slash); approve a manifest and activate the resource |
| Client cannot discover the server | No metadata, or the 401 lacks `resource_metadata` | Serve Step 3 at both metadata paths; return the 401 before your MCP handler |
| Tools are missing | Not in the approved revision, or the token lacks their scope | Approve the latest revision; check `list_permissions`-style output or introspection |
| `insufficient_scope` | The permission was not granted, was removed or ended | The person approves it again from the AI app |
| "access was removed" | The grant was revoked | The person reconnects from the AI app |
| Connection ends after weeks | No activity reports | Send activity marks (Step 5) or use the SDK |
| Manifest stays unchanged | Submission failed | Log the response of `POST /v2/auth/mcp-manifest`; fix the validation errors below |
| Consent shows "Unverified app" | The client is not in the known-client registry | Expected for unknown local apps; administrators add official clients under Known AI clients |

Common manifest validation errors:

| Error | Meaning |
| --- | --- |
| `scope_prefix_mismatch`, `invalid_scope_name` | Scope names must be `<app_id>:<capability>:<action>` with your App ID |
| `reserved_capability` | `billing`, `billing_history`, `profile` and `email` are platform-defined; use `billing_tools` or `identity_tools` |
| `unknown_action`, `custom_action_classification_required` | Declare custom actions in `actions` with a classification |
| `scope_risk_below_minimum`, `scope_aal_below_minimum` | A scope cannot be lower than its action's minimum (table in Step 1) |
| `scope_text_invalid`, `custom_action_text_invalid` | English and Japanese text are both required; no links or markup; length limits apply |
| `initial_scope_required` | Mark at least one active scope `"initial": true` |
| `tool_annotations_required`, `tool_title_required` | Every tool needs a title, `readOnlyHint` and `destructiveHint` |
| `read_only_tool_needs_read_scopes`, `mutating_tool_with_read_scope` | Annotations must match the scopes' classifications |
| `destructive_tool_needs_sync_check`, `high_risk_tool_needs_status_check` | Set `status_check` to `sync` (destructive) or at least `cached` (high risk) |
| `material_change_requires_major` | Raising risk, data class or downstream use needs a higher `major`; people approve again |
| `scope_removed_without_retire` | Mark a scope `"status": "retired"` instead of deleting it |
| `downstream_not_allowed` | The downstream capability is not enabled for the App's meters |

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
- [ ] Revocation events URL registered, or tools accept up to 10 minutes of delay after removal.
- [ ] Tested with an AI client in a test environment before release, including renewal, permission removal and revocation.

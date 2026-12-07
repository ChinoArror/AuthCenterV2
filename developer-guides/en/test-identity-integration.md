# Test Identity integration guide

> Updated: 2026-10-10

Test identities let agents, CLIs, browser automation, and people temporarily inspect a published subapp. They are not ordinary users: they do not appear in `users`, have no normal password, and are absent from the normal sign-in page.

## Sign-in flow

1. An admin creates an identity in Dashboard > Test Access.
2. The dashboard can copy the full secret at creation, after rotation, or from the identity details.
3. An agent sends `name + secret + target_subapp` to `/api/test-auth/exchange`.
4. Auth Center returns a one-time `login_url`, normally usable for 60 seconds.
5. Opening the URL creates a test session, signs a JWT, and redirects to the selected subapp.
6. The test session defaults to 30 minutes and can be changed in the identity configuration.

The 60-second limit applies only to consuming the one-time link, not the test session itself.

## Browser Preview

An admin can enable **Preview** for a test identity under Dashboard > Test Access. The dashboard then provides a link shaped like:

```text
https://accounts.aryuki.com/preview#name=<name>&secret=<secret>
```

Human testers can open it, press **START**, and choose from the identity's actual allowed apps. Preview does not replace the CLI: agents and CI should call `/api/test-auth/exchange` to obtain a one-time `login_url`.

- The secret is in the URL fragment, not the path or query. Preview removes the fragment from the address bar before making a server request.
- Preview creates a separate `test_preview_session` cookie with HttpOnly, Secure, SameSite=Strict, and Path=/preview. It does not overwrite a normal `sso_session`.
- Only active D1 apps in `allowed_subapps` are listed. Opening an app uses the existing JWT callback in a new tab; the card returns to idle after two seconds. Subapps need no Preview route.
- Disabling Preview or the identity, or deleting it, rejects Preview sessions immediately. Rotating the secret invalidates old links but not already established sessions before their configured expiry or admin revocation.
- Never commit or log Preview links, secrets, JWTs, or callback tokens, and never place them in public chats, frontend code, or issues.

## Dashboard controls

Dashboard > Test Access lists every identity with its apps, data scope and granted permissions, status, active sessions, API calls and expiry, with search and filters (active, disabled, expiring within a day). Create or edit an identity in the side sheet; choosing a scope shows the permissions it grants, and any scope that includes private data needs an explicit acknowledgement. Row actions are **Activity** (the `/dev/@name` page with allowed apps, data permissions, API calls per session, a secret-copy control and real activity), **Edit**, **Rotate secret**, **Sign out** (ends its active sessions), **Enable**/**Disable** and **Delete**; rotating and deleting ask for confirmation. The new secret is shown once after creation or rotation.

## JWT fields and legacy compatibility

Test JWTs use the existing Auth Center signing scheme, so the old verification entry point remains usable. For example:

```json
{
  "sub": "test_identity_id",
  "uuid": "test_identity_id",
  "username": "agent-ocr-checker",
  "role": "user",
  "identity_type": "test",
  "test_session": true,
  "allowed_subapps": ["ocr", "paste"],
  "data_scope": "public_read",
  "data_scope_permissions": ["public_read", "private_read"],
  "session_id": "test_session_id"
}
```

Ordinary JWTs do not have `test_session=true`. To let older subapps be tested, legacy subapps that verify JWTs with `/api/verify` can admit test identities even before they understand `data_scope`. New subapps **must** inspect `identity_type`, `test_session`, `allowed_subapps`, `data_scope`, `data_scope_permissions`, and `session_id`, and enforce them on backend APIs.

## Data-scope permissions

`data_scope_permissions` contains Auth Center's expanded permissions. A public permission includes its equivalent private permission: `public_read` includes `private_read`, but not `private_write`. New subapps should use the array; older subapps may still inspect `data_scope`.

| Scope | `data_scope_permissions` | Access |
| --- | --- | --- |
| `public_read` (default) | `public_read`, `private_read` | Read public data and real users' private data; write neither. |
| `public_write` | `public_read`, `public_write`, `private_read`, `private_write` | Read and write public and private data. Highest risk; use only briefly and audit sensitive actions. |
| `private_read` | `private_read` | Read real users' private data only. No public permission. |
| `private_write` | `private_read`, `private_write` | Read and write real users' private data. No public permission. |

> [!WARNING]
> The default scope, `public_read`, already includes `private_read`, so a default test identity can read real users' private data in any App that honours `private_read`. Choose the narrowest scope the test needs, keep expiry short, and enforce `data_scope_permissions` on every backend API.

Public data includes global and public-page settings, templates, resources, lists, statistics, public status, and non-user-private system information. Private data includes real user content, files, mail, paste or OCR records, API-key lists, personal settings, and usage details.

## Middleware example

```ts
function requireSubappAccess(payload, appId) {
  if (!payload) throw unauthorized();

  if (payload.identity_type === "test" || payload.test_session === true) {
    if (!payload.allowed_subapps?.includes(appId) && !payload.allowed_subapps?.includes("*")) {
      throw forbidden();
    }
    return {
      identityType: "test",
      subjectId: payload.sub,
      role: payload.role,
      dataScope: payload.data_scope || "public_read",
      dataScopePermissions: payload.data_scope_permissions || [payload.data_scope || "public_read"],
      sessionId: payload.session_id
    };
  }

  return { identityType: "user", subjectId: payload.sub || payload.uuid, role: payload.role || "user" };
}

function canReadPrivate(ctx) {
  if (ctx.identityType !== "test") return true;
  return (ctx.dataScopePermissions || []).includes("private_read");
}

function canWritePrivate(ctx) {
  if (ctx.identityType !== "test") return true;
  return (ctx.dataScopePermissions || []).includes("private_write");
}

function canWritePublic(ctx) {
  if (ctx.identityType !== "test") return true;
  return (ctx.dataScopePermissions || []).includes("public_write");
}
```

## API usage reporting

After a test request, a new subapp can report usage to Auth Center:

```http
POST /api/test-auth/usage
Authorization: Bearer <subapp_secret_key>
Content-Type: application/json
```

```json
{
  "test_identity_id": "test_identity_id",
  "session_id": "test_session_id",
  "subapp": "ocr",
  "api_path": "/api/ocr/jobs",
  "method": "POST",
  "amount": 1,
  "status_code": 200,
  "metadata": { "route_group": "ocr" }
}
```

Older subapps using `/api/quota/check` and `/api/quota/consume` receive compatible access for test identities and basic usage logging.

## Integration checklist

- [ ] Keep the established Auth Center JWT verification path.
- [ ] Detect `identity_type=test` and check `allowed_subapps` for this app.
- [ ] Enforce `data_scope` and `data_scope_permissions` for public/private APIs.
- [ ] Key user assets and business data by stable `uuid`/`sub`; names and email are display-only.
- [ ] Audit `private_write` operations.
- [ ] Report `/api/test-auth/usage` so the dashboard can show test activity.

## V2.4 compatibility note

The existing Test Access CLI exchange and Preview paths are compatibility interfaces. CLI returns login_url and remains available when Preview is off. Limits retain null / zero / positive values. Billing test usage and App-scoped V2 grants are separate rollout items. Use a synthetic identity and avoid putting credentials in examples or logs.

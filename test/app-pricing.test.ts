import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import { registerAppVersions } from '../src/v2/appVersions';

// The conversion wizard relays pricing to Billing over the service binding; Auth Center stores no amounts.
test('pricing relay: admin-only, protected Billing App, read forwarded with the registry token', async () => {
  const seen: any[] = [];
  const env = {
    ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'fixture-admin-pass', AUTH_REGISTRY_SYNC_TOKEN: 'isolated-fixture-registry-sync-token-0123456789',
    BILLING_SERVICE: { async fetch(request: Request) {
      seen.push({ url: request.url, auth: request.headers.get('authorization'), body: await request.json() });
      return Response.json({ app_id: 'notes', effective: { source: 'default', currency: 'hkd', unit_amount: 20000 } });
    } },
  };
  const app = new Hono<any>();
  registerAppVersions(app);
  const admin = { authorization: 'Basic ' + btoa('admin:fixture-admin-pass') };
  assert.equal((await app.request('/admin/registry/apps/notes/pricing', {}, env)).status, 401);
  assert.equal((await app.request('/admin/registry/apps/billing/pricing', { headers: admin }, env)).status, 403);
  const read = await app.request('/admin/registry/apps/notes/pricing', { headers: admin }, env);
  assert.equal(read.status, 200);
  assert.equal((await read.json()).effective.unit_amount, 20000);
  assert.deepEqual(seen[0], { url: 'https://billing-registry.internal/v1/internal/apps/pricing', auth: 'Bearer ' + env.AUTH_REGISTRY_SYNC_TOKEN, body: { app_id: 'notes', action: 'read' } });
  // Changes need an interactive admin session (Basic credentials have none) and a same-origin request.
  const change = await app.request('/admin/registry/apps/notes/pricing', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'provision', reason: 'Converted' }) }, env);
  assert.equal(change.status, 401);
  assert.equal(seen.length, 1);
  // Without the binding the wizard shows Billing as unavailable.
  assert.equal((await app.request('/admin/registry/apps/notes/pricing', { headers: admin }, { ...env, BILLING_SERVICE: undefined })).status, 503);
});

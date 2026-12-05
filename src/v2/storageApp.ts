import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

const identifier = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const semver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const headers = { 'Cache-Control':'no-store' };

async function registryRequest(env:any,path:string,body?:string):Promise<Response | null> {
  if (!env.BILLING_SERVICE || typeof env.AUTH_REGISTRY_SYNC_TOKEN!=='string' || env.AUTH_REGISTRY_SYNC_TOKEN.length<32) return null;
  return env.BILLING_SERVICE.fetch('https://billing-registry.internal/v1/internal/apps/'+path,{
    method:body?'POST':'GET',body,headers:{authorization:'Bearer '+env.AUTH_REGISTRY_SYNC_TOKEN,
      ...(body?{'content-type':'application/json'}:{})},redirect:'manual',signal:AbortSignal.timeout(5000),
  }).catch(()=>null);
}

export async function syncStorageAppRegistry(env:any) {
  if (!env.BILLING_SERVICE || !env.AUTH_REGISTRY_SYNC_TOKEN) return;
  const {results}=await env.DB.prepare(`SELECT app_id,registry_version,config_json FROM auth_app_storage_outbox
    WHERE delivered_at IS NULL AND next_attempt_at<=unixepoch() ORDER BY registry_version,app_id LIMIT 20`).all();
  for (const row of results) {
    const claimed=await env.DB.prepare(`UPDATE auth_app_storage_outbox SET next_attempt_at=unixepoch()+60
      WHERE app_id=? AND registry_version=? AND delivered_at IS NULL AND next_attempt_at<=unixepoch() RETURNING app_id`)
      .bind(row.app_id,row.registry_version).first();
    if (!claimed) continue;
    const result=await registryRequest(env,'sync',row.config_json);
    if (result?.ok) await env.DB.prepare(`UPDATE auth_app_storage_outbox SET delivered_at=unixepoch()
      WHERE app_id=? AND registry_version=?`).bind(row.app_id,row.registry_version).run();
  }
}

export function readStorageApp(c: Context, appId: string) {
  return c.env.DB.prepare(`SELECT policy_id,registry_version,protocol_version,sdk_version
    FROM auth_app_storage WHERE app_id=? AND enabled=1`).bind(appId).first();
}

export function registerStorageAppAdmin(app: Hono<any>, currentSession: (c: any, allowAdmin: boolean) => Promise<any>) {
  app.all('/admin/apps/:app_id/storage', bodyLimit({maxSize:4096}), async (c: any) => {
    if (c.req.method !== 'PUT') return c.json({ code:'method_not_allowed' },405,headers);
    const active = await currentSession(c,true);
    if (!active || active.payload.role !== 'admin' || active.payload.session_kind !== 'durable'
        || active.payload.identity_type === 'test') return c.json({ code:'admin_authentication_required' },401,headers);
    if (c.req.header('Origin') !== (c.get('ingressPublicOrigin') || new URL(c.req.url).origin)) {
      return c.json({ code:'invalid_origin' },403,headers);
    }
    const params = await c.req.json().catch(() => null);
    const appId = c.req.param('app_id');
    if (!params || !identifier.test(appId) || typeof params.policy_id !== 'string' || !identifier.test(params.policy_id)
        || !Number.isSafeInteger(params.registry_version) || params.registry_version < 0 || params.protocol_version !== 1
        || typeof params.enabled !== 'boolean' || !(params.sdk_version === null || typeof params.sdk_version === 'string'
          && params.sdk_version.length <= 64 && semver.test(params.sdk_version))) return c.json({ code:'invalid_config' },400,headers);
    const row = await c.env.DB.prepare(`INSERT INTO auth_app_storage
       (app_id,policy_id,registry_version,protocol_version,sdk_version,enabled)
       SELECT v.app_id,?,?,?,?,? FROM auth_v2_clients v WHERE v.app_id=?
         AND (?=0 OR EXISTS(SELECT 1 FROM auth_app_storage WHERE app_id=v.app_id))
       ON CONFLICT(app_id) DO UPDATE SET policy_id=excluded.policy_id,registry_version=excluded.registry_version,
       protocol_version=excluded.protocol_version,sdk_version=excluded.sdk_version,enabled=excluded.enabled
       WHERE auth_app_storage.registry_version=?
       RETURNING policy_id,registry_version,protocol_version,sdk_version,enabled`).bind(params.policy_id,params.registry_version+1,
      params.protocol_version,params.sdk_version,Number(params.enabled),appId,params.registry_version,params.registry_version).first();
    return row ? c.json(row,200,headers) : c.json({ code:'registry_version_conflict' },409,headers);
  });

  app.all('/admin/apps/:app_id/integration-check', async c => {
    const active = await currentSession(c,true);
    if (!active || active.payload.role !== 'admin' || active.payload.session_kind !== 'durable'
        || active.payload.identity_type === 'test') return c.json({ code:'admin_authentication_required' },401,headers);
    const appId = c.req.param('app_id');
    const db = c.env.DB;
    if (c.req.method === 'GET') {
      const row = await db.prepare('SELECT report_json FROM auth_app_integration_checks WHERE app_id=?').bind(appId).first();
      return row ? c.json(JSON.parse(row.report_json),200,headers) : c.json({ code:'check_not_run' },404,headers);
    }
    if (c.req.method !== 'POST') return c.json({ code:'method_not_allowed' },405,headers);
    if (c.req.header('Origin') !== (c.get('ingressPublicOrigin') || new URL(c.req.url).origin)) return c.json({ code:'invalid_origin' },403,headers);
    const record = await db.prepare(`SELECT a.status, v.app_id AS client, v.enabled, s.policy_id,
      s.enabled AS storage_enabled, s.registry_version, s.protocol_version, s.sdk_version
      FROM apps a LEFT JOIN auth_v2_clients v USING(app_id) LEFT JOIN auth_app_storage s USING(app_id)
      WHERE a.app_id=?`).bind(appId).first();
    if (!record) return c.json({ code:'app_not_found' },404,headers);
    // F04: read-only probe, at most once per App every 30 seconds.
    const last = await db.prepare('SELECT checked_at FROM auth_app_integration_checks WHERE app_id=?').bind(appId).first();
    if (last && last.checked_at > Math.floor(Date.now()/1000) - 30) {
      return c.json({ code:'check_rate_limited', retry_after: last.checked_at + 30 - Math.floor(Date.now()/1000) },429,{ ...headers, 'Retry-After':'30' });
    }
    const checkedAt = Math.floor(Date.now()/1000);
    const applicable = record.storage_enabled === 1;
    const response = applicable ? await registryRequest(c.env,encodeURIComponent(appId)+'/catalog-status') : null;
    const billing:any = response?.ok ? await response.json().catch(()=>null) : null;
    const billingStatus = !applicable ? 'not_applicable' : !billing ? response?.status===404?'fail':'unknown'
      : billing.registry_version!==record.registry_version || billing.storage_policy_id!==record.policy_id
        || billing.storage_enabled!==1 || !billing.policy_version ? 'fail' : 'pass';
    const item = (check_id: string, status: string, message: string, remediation: string, evidence_source = 'AuthCenter registry') =>
      ({ check_id,status,message,remediation,checked_at:checkedAt,evidence_source });
    const checks = [
      item('app_status',record.status === 'active' ? 'pass' : 'fail','App Registry status: ' + record.status,'Review the app status in App Registry.'),
      item('service_identity',record.enabled === 1 ? 'pass' : 'warn',record.client ? 'A V2 client is registered.' : 'This app has no V2 client.',
        'Verify the V2 client and service session flow.'),
      item('storage_protocol',applicable ? record.protocol_version === 1 ? 'pass' : 'fail' : 'not_applicable','Storage protocol declaration.',
        'Use protocol version 1 with a configured Billing policy.'),
      item('billing_policy',billingStatus,billing ? 'Billing applied version: '+billing.registry_version : 'Billing policy confirmation is unavailable.',
        'Check the applied registry version and policy in Billing.',billing || response?.status===404 ? 'Billing registry' : 'No Billing response'),
      item('sdk_usage',applicable ? 'unknown' : 'not_applicable','SDK declaration: ' + (record.sdk_version || 'absent'),
        'Verify the installed version in the SubApp build.'),
    ];
    const report = { app_id:appId,registry_version:record.registry_version ?? null,checked_at:checkedAt,checks };
    await db.prepare(`INSERT INTO auth_app_integration_checks(app_id,checked_at,checked_by,report_json) VALUES (?,?,?,?)
      ON CONFLICT(app_id) DO UPDATE SET checked_at=excluded.checked_at,checked_by=excluded.checked_by,report_json=excluded.report_json`)
      .bind(appId,checkedAt,active.payload.sub || active.payload.uuid,JSON.stringify(report)).run();
    return c.json(report,200,headers);
  });
}

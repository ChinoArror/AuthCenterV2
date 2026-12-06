import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { authenticateAdministrator } from '../durableSession';
import { alternateCnCallback } from '../appCallback';

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const credentialPattern = /^[A-Za-z0-9._~-]{32,160}$/;
const operationPattern = /^[0-9a-f-]{36}$/;
const models = ['free','lifetime','subscription','restricted'];
const meters = ['ai','storage','agent','compute','items','custom'];
const headers = { 'Cache-Control':'no-store' };
const error = (c: any, code: string, status: 400 | 401 | 403 | 404 | 409 | 503) => c.json({code},status,headers);
export const appVersionColumns = `app_version,converted_at,(SELECT revision FROM app_version_commands c
  WHERE c.app_id=apps.app_id AND state='applied') AS registry_revision,
  (SELECT state FROM app_version_commands c WHERE c.app_id=apps.app_id) AS billing_sync`;

type Command = { app_id:string; operation_id:string; action:'register'|'convert'|'update'; revision:number; config_json:string;
  service_hash:string|null; actor:string; state:'pending'|'applied' };

function readCommand(db: any, id: string): Promise<Command | null> {
  return db.prepare('SELECT * FROM app_version_commands WHERE app_id=?').bind(id).first();
}

function parseConfig(input: any) {
  if (typeof input?.app_name!=='string' || !input.app_name.trim() || input.app_name.length>120
      || !models.includes(input.access_model) || typeof input.has_custom_products!=='boolean'
      || !Array.isArray(input.resource_meters) || input.resource_meters.length>meters.length
      || input.resource_meters.some((value: unknown)=>typeof value!=='string' || !meters.includes(value))
      || !(input.policy_id===null || typeof input.policy_id==='string' && idPattern.test(input.policy_id))
      || Boolean(input.policy_id)!==input.resource_meters.includes('storage')
      || !Array.isArray(input.callbacks) || !input.callbacks.length || input.callbacks.length>8) return null;
  const callbacks: string[]=[];
  for (const candidate of input.callbacks) {
    if (typeof candidate!=='string' || candidate.length>1024 || candidate.includes('*') || !URL.canParse(candidate)) return null;
    const url=new URL(candidate);
    if (url.protocol!=='https:' || url.username || url.password || url.hash || url.href!==candidate
        || ['code','state','token','error'].some(name=>url.searchParams.has(name))) return null;
    if (callbacks.includes(url.href)) return null;
    callbacks.push(url.href);
  }
  const cnCallback=input.allow_cn_callback===true ? alternateCnCallback(callbacks[0]) : null;
  if (input.allow_cn_callback===true && !cnCallback) return null;
  if (input.allow_cn_callback!==undefined && typeof input.allow_cn_callback!=='boolean') return null;
  const sdkVersion=input.sdk_version ?? null;
  if (sdkVersion!==null && (typeof sdkVersion!=='string' || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(sdkVersion) || sdkVersion.length>64)) return null;
  return { app_name:input.app_name.trim(),access_model:input.access_model,
    resource_meters:meters.filter(value=>input.resource_meters.includes(value)), has_custom_products:input.has_custom_products,
    policy_id:input.policy_id, callbacks,allow_cn_callback:Boolean(cnCallback),sdk_version:sdkVersion };
}

async function hashService(value:string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

async function billing(env:any, action:string, payload:unknown, timeout=5000) {
  if (!env.BILLING_SERVICE || typeof env.AUTH_REGISTRY_SYNC_TOKEN!=='string' || env.AUTH_REGISTRY_SYNC_TOKEN.length<32) return null;
  return env.BILLING_SERVICE.fetch(new Request('https://billing-registry.internal/v1/internal/apps/'+action,{
    method:'POST', headers:{authorization:'Bearer '+env.AUTH_REGISTRY_SYNC_TOKEN,'content-type':'application/json'},
    body:JSON.stringify(payload),signal:AbortSignal.timeout(timeout),redirect:'manual',
  })).catch(()=>null);
}

export async function appCommercialAccess(env:any, appId:string, userUuid:string) {
  const row=await env.DB.prepare(`SELECT a.app_version,(SELECT max(revision) FROM app_version_audit WHERE app_id=a.app_id) AS revision
    FROM apps a WHERE a.app_id=?`).bind(appId).first();
  if (!row || row.app_version==='legacy' || appId==='billing') return Boolean(row);
  if (!row.revision) return false;
  const response=await billing(env,'access',{app_id:appId,user_uuid:userUuid,revision:row.revision});
  const result=response?.ok ? await response.json().catch(()=>null) : null;
  return result?.allowed===true;
}

async function applyCommand(env:any, command:Command) {
  const db=env.DB;
  const config=JSON.parse(command.config_json);
  const {action,operation_id:operation,app_id:appId,revision,service_hash:service,actor}=command;
  const {callbacks,allow_cn_callback:allowCn,sdk_version:sdkVersion,...commercial}=config;
  const alternate=allowCn ? alternateCnCallback(callbacks[0]) : null;
  const authorizedCallbacks=alternate && !callbacks.includes(alternate) ? [...callbacks,alternate] : callbacks;
  const response=await billing(env,'apply-version',{app_id:appId,operation_id:operation,revision,...commercial});
  const receipt=response?.ok ? await response.json().catch(()=>null) : null;
  if (receipt?.operation_id!==operation || receipt.applied_revision!==revision) return false;
  // A D1 batch serializes the local activation. Every mutation is tied to the
  // pending command so a second dispatcher cannot replay the authority switch.
  const pending="EXISTS(SELECT 1 FROM app_version_commands WHERE operation_id=? AND state='pending')";
  await db.batch([
    ...(action==='register' ? [db.prepare(`INSERT INTO apps(app_id,app_name,callback_url,secret_key,app_version,converted_at,allow_cn_callback)
      SELECT ?,?,?,'','v2',unixepoch(),? WHERE ${pending}`).bind(appId,config.app_name,callbacks[0],Number(Boolean(allowCn)),operation)]
      : [db.prepare(`UPDATE apps SET app_version='v2',converted_at=COALESCE(converted_at,unixepoch()),app_name=?,
          callback_url=?,allow_cn_callback=?,use_agent_limit=0,updated_at=CURRENT_TIMESTAMP
          WHERE app_id=? AND ${pending}`).bind(config.app_name,callbacks[0],Number(Boolean(allowCn)),appId,operation)]),
    ...(service ? [db.prepare(`INSERT INTO auth_v2_clients(app_id,service_hash,enabled)
      SELECT ?,?,1 WHERE ${pending} ON CONFLICT(app_id) DO UPDATE SET service_hash=excluded.service_hash,enabled=1`).bind(appId,service,operation)] : []),
    db.prepare(`DELETE FROM auth_v2_callbacks WHERE app_id=? AND ${pending}`).bind(appId,operation),
    ...authorizedCallbacks.map((value:string)=>db.prepare(`INSERT INTO auth_v2_callbacks(app_id,redirect_uri) SELECT ?,? WHERE ${pending}`).bind(appId,value,operation)),
    ...(config.policy_id ? [db.prepare(`INSERT INTO auth_app_storage(app_id,policy_id,registry_version,protocol_version,sdk_version,enabled)
      SELECT ?,?,?,1,?,1 WHERE ${pending} ON CONFLICT(app_id) DO UPDATE SET
        policy_id=excluded.policy_id,registry_version=excluded.registry_version,protocol_version=1,sdk_version=excluded.sdk_version,enabled=1`)
      .bind(appId,config.policy_id,revision,sdkVersion ?? null,operation)]
      : [db.prepare(`DELETE FROM auth_app_storage WHERE app_id=? AND ${pending}`).bind(appId,operation)]),
    db.prepare(`INSERT INTO app_version_audit(operation_id,app_id,actor,action,revision) SELECT ?,?,?,?,? WHERE ${pending}`)
      .bind(operation,appId,actor,action,revision,operation),
    db.prepare("UPDATE app_version_commands SET state='applied',applied_at=unixepoch(),service_hash=NULL WHERE operation_id=? AND state='pending'").bind(operation),
  ]);
  return true;
}

export async function retryAppVersionCommands(env:any) {
  const {results}=await env.DB.prepare("SELECT * FROM app_version_commands WHERE state='pending' ORDER BY created_at LIMIT 10").all();
  for (const command of results) await applyCommand(env,command).catch(()=>false);
}

export function registerAppVersions(app:Hono<{Bindings:any;Variables:{ingressPublicOrigin:string}}>) {
  app.get('/admin/registry/apps/:id/usage',async c=>{
    if (!await authenticateAdministrator(c)) return error(c,'admin_authentication_required',401);
    const id=c.req.param('id');
    const kind=c.req.query('kind');
    const db=c.env.DB;
    const active=await db.prepare(`SELECT c.config_json FROM apps a JOIN app_version_commands c USING(app_id)
      WHERE a.app_id=? AND a.app_version='v2' AND c.state='applied'`).bind(id).first();
    if (!active || !['ai','storage'].includes(kind || '') || !JSON.parse(active.config_json).resource_meters.includes(kind)) {
      return error(c,'app_usage_not_available',404);
    }
    const report=await billing(c.env,'usage-analytics',{app_id:id,kind,from:Number(c.req.query('from')),to:Number(c.req.query('to')),
      user:c.req.query('user') || null,model:c.req.query('model') || null});
    return report ?? error(c,'billing_unavailable',503);
  });
  // Pricing step of the conversion wizard. Billing owns prices: Auth Center only relays the admin's
  // decision (override with reason, or Stripe provisioning) and never stores amounts itself.
  app.get('/admin/registry/apps/:id/pricing',async c=>{
    if (!await authenticateAdministrator(c)) return error(c,'admin_authentication_required',401);
    const id=c.req.param('id');
    if (!idPattern.test(id) || id==='billing') return error(c,'protected_app',403);
    return await billing(c.env,'pricing',{app_id:id,action:'read'}) ?? error(c,'billing_unavailable',503);
  });
  app.post('/admin/registry/apps/:id/pricing',bodyLimit({maxSize:2048}),async c=>{
    const admin=await authenticateAdministrator(c);
    if (!admin || !admin.session_id) return error(c,'admin_authentication_required',401);
    const origin=c.get('ingressPublicOrigin') || new URL(c.req.url).origin;
    if (c.req.header('Origin')!==origin) return error(c,'invalid_origin',403);
    const id=c.req.param('id');
    if (!idPattern.test(id) || id==='billing') return error(c,'protected_app',403);
    const raw=await c.req.json().catch(()=>null);
    if (!raw || !['set_override','provision'].includes(raw.action) || typeof raw.reason!=='string') return error(c,'invalid_request',400);
    const payload=raw.action==='provision'
      ? {app_id:id,action:'provision',reason:raw.reason,actor:String(admin.sub)}
      : {app_id:id,action:'set_override',reason:raw.reason,actor:String(admin.sub),expected_version:raw.expected_version,
          unit_amount:raw.unit_amount,currency:raw.currency,tax_behavior:raw.tax_behavior};
    return await billing(c.env,'pricing',payload,raw.action==='provision' ? 20000 : 5000) ?? error(c,'billing_unavailable',503);
  });
  app.get('/admin/registry/apps/:id',async c=>{
    if (!await authenticateAdministrator(c)) return error(c,'admin_authentication_required',401);
    const appId=c.req.param('id');
    const db=c.env.DB;
    const record=await db.prepare(`SELECT app_id,app_name,callback_url,allow_cn_callback,app_version,status,converted_at FROM apps WHERE app_id=?`).bind(appId).first();
    const command=await readCommand(db,appId);
    if (!record && !command && c.req.query('new')!=='1') return error(c,'app_not_found',404);
    const {results:history}=await db.prepare('SELECT action,actor,revision,occurred_at FROM app_version_audit WHERE app_id=? ORDER BY revision DESC LIMIT 20').bind(appId).all();
    const {results:callbacks}=await db.prepare('SELECT redirect_uri FROM auth_v2_callbacks WHERE app_id=? ORDER BY redirect_uri').bind(appId).all();
    const client=await db.prepare('SELECT enabled FROM auth_v2_clients WHERE app_id=?').bind(appId).first();
    const storage=await db.prepare('SELECT policy_id,enabled,sdk_version FROM auth_app_storage WHERE app_id=?').bind(appId).first();
    const response=await billing(c.env,'impact',{app_id:appId});
    const commercial=response?.ok ? await response.json().catch(()=>null) : null;
    const permissions=await db.prepare(`SELECT count(*) AS total,coalesce(sum(enabled=1),0) AS enabled,
      coalesce(sum(used_requests_today),0) AS legacy_requests_today FROM user_apps WHERE app_id=?`).bind(appId).first();
    const config=command ? JSON.parse(command.config_json) : null;
    return c.json({app:record,config,callbacks:callbacks.length ? callbacks.map((row:any)=>row.redirect_uri) : record?.callback_url ? [record.callback_url] : [],
      service_identity:client?.enabled===1,storage,
      sdk_version:config?.sdk_version ?? storage?.sdk_version ?? null,
      pending:command?.state==='pending' ? {action:command.action,operation_id:command.operation_id} : null,
      state:command?.state || null,history,impact:{permissions,commercial}},200,headers);
  });

  app.post('/admin/registry/apps/:id/version',bodyLimit({maxSize:8192}),async c=>{
    const admin=await authenticateAdministrator(c);
    if (!admin || !admin.session_id) return error(c,'admin_authentication_required',401);
    const origin=c.get('ingressPublicOrigin') || new URL(c.req.url).origin;
    if (c.req.header('Origin')!==origin) return error(c,'invalid_origin',403);
    const id=c.req.param('id');
    if (!idPattern.test(id) || id==='billing') return error(c,'protected_app',403);
    const raw=await c.req.json().catch(()=>null);
    const { action, operation_id:operation }=raw || {};
    if (!['register','convert','update','retry'].includes(action) || typeof operation!=='string' || !operationPattern.test(operation)) return error(c,'invalid_request',400);
    const db=c.env.DB;
    try {
      const previous=await readCommand(db,id);
      if (action==='retry') {
        if (previous?.state!=='pending' || previous.operation_id!==operation) return error(c,'version_conflict',409);
        return await applyCommand(c.env,previous) ? c.json({state:'applied'},200,headers) : c.json({state:'pending'},202,headers);
      }
      if (previous?.state==='pending') return error(c,'operation_pending',409);
      if (previous?.operation_id===operation) return error(c,'operation_already_applied',409);
      const record=await db.prepare('SELECT app_version FROM apps WHERE app_id=?').bind(id).first();
      if ((action==='register' && record) || (action==='convert' && record?.app_version!=='legacy')
          || (action==='update' && record?.app_version!=='v2')) return error(c,'version_conflict',409);
      const config=parseConfig(raw);
      const supplied=raw.service_credential;
      if (!config || raw.confirm!==true || (action!=='update' && typeof supplied!=='string')
          || (supplied!==undefined && (typeof supplied!=='string' || !credentialPattern.test(supplied)))) return error(c,'invalid_config',400);
      const current=await billing(c.env,'impact',{app_id:id});
      const impact=current?.ok ? await current.json().catch(()=>null) : null;
      if (!impact || !Number.isSafeInteger(impact.registry_version)) return error(c,'billing_unavailable',503);
      if (raw.expected_revision!==impact.registry_version) return error(c,'version_conflict',409);
      const service=supplied ? await hashService(supplied) : null;
      if (service && await db.prepare(`SELECT 1 FROM auth_v2_clients WHERE service_hash=? AND app_id<>?
        UNION ALL SELECT 1 FROM app_version_commands WHERE service_hash=? AND app_id<>? AND state='pending'`)
        .bind(service,id,service,id).first()) return error(c,'credential_already_in_use',409);
      const revision=Math.max(previous?.revision || 0,impact.registry_version)+1;
      const command=await db.prepare(`INSERT INTO app_version_commands(app_id,operation_id,action,revision,config_json,service_hash,actor,state)
        VALUES (?,?,?,?,?,?,?,'pending') ON CONFLICT(app_id) DO UPDATE SET operation_id=excluded.operation_id,
        action=excluded.action,revision=excluded.revision,config_json=excluded.config_json,service_hash=excluded.service_hash,
        actor=excluded.actor,state='pending',created_at=unixepoch(),applied_at=NULL
        WHERE app_version_commands.state='applied' AND app_version_commands.revision=? RETURNING *`)
        .bind(id,operation,action,revision,JSON.stringify(config),service,admin.sub,previous?.revision || 0).first();
      if (!command) return error(c,'version_conflict',409);
      return await applyCommand(c.env,command).catch(()=>false) ? c.json({state:'applied'},200,headers) : c.json({state:'pending'},202,headers);
    } catch {
      return error(c,'registry_unavailable',503);
    }
  });
}

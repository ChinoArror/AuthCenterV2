import { generateSalt, hashPassword, verifyPassword } from '../src/auth';
import { createVersionedPasswordHash, verifyVersionedPassword } from '../src/passwordKdf';
import { importLegacyIdentity } from '../src/v2/legacyIdentityImport';

const freezeId = 'aryuki-v24-cutover-epoch-2';
const sessions = ['auth_sessions', 'admin_auth_sessions', 'user_sessions', 'test_sessions'];
const freezeTables = [
  'apps','users','user_credentials','user_apps','oauth_identities','passkeys','auth_settings','register_codes',
  'test_identities','test_identity_secrets','test_one_time_tokens','auth_tokens',...sessions,
];
const operations = ['INSERT','UPDATE','DELETE'];
const abort = (condition: unknown, code: string) => { if (!condition) throw new Error(code); };
const all = async (db: any, sql: string) => (await db.prepare(sql).all()).results;
const count = async (db: any, sql: string) => Number((await db.prepare(sql).first()).n);
const columnList = (str: string) => str.split(' ');
const apps = columnList('app_id app_name short_name app_group status callback_url allow_cn_callback secret_key use_agent_limit created_at updated_at');
const passkeys = columnList('id uuid credential_id public_key counter name created_at');
const testIdentities = columnList('id name display_name role status allowed_subapps target_default_subapp preview_enabled data_scope session_ttl_minutes one_time_token_ttl_seconds max_api_calls_per_session allowed_ip_ranges expires_at created_by created_at updated_at disabled_at deleted_at notes');
const testSecrets = columnList('id test_identity_id secret_hash secret_prefix version status created_at expires_at last_used_at rotated_at revoked_at');
const copyTables = { apps, passkeys, test_identities: testIdentities, test_identity_secrets: testSecrets };
const tableNames = ['users','user_apps','oauth_identities',...Object.keys(copyTables)];
const insert = (db: any, table: string, columns: string[], row: any) => db.prepare(
  `INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')}) ON CONFLICT DO NOTHING`
).bind(...columns.map(column => row[column] ?? null));
const digest = async (token: string) => {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
};

async function inspect({ LEGACY_DB: from, DB: to }: any) {
  const tables = await all(from, "SELECT name FROM sqlite_master WHERE type='table'");
  abort(freezeTables.every(name => tables.some((table: any) => table.name === name)), 'source_schema');
  const source = Object.fromEntries(await Promise.all(tableNames.map(async table => [table,await count(from,`SELECT count(*) n FROM ${table}`)])));
  const target = Object.fromEntries(await Promise.all(tableNames.map(async table => [table,await count(to,`SELECT count(*) n FROM ${table}`)])));
  const authority = await to.prepare('SELECT epoch,state,legacy_freeze_reference FROM auth_identity_authority WHERE singleton=1').first();
  const invalid = await count(from,`SELECT count(*) n FROM users WHERE uuid IS NULL OR uuid IN ('','admin') OR username IS NULL OR username=''`);
  const orphan = await count(from,`SELECT count(*) n FROM user_apps a LEFT JOIN users u USING(uuid) LEFT JOIN apps p USING(app_id) WHERE u.uuid IS NULL OR p.app_id IS NULL`);
  const invalidOAuth = await count(from,`SELECT count(*) n FROM oauth_identities o LEFT JOIN users u ON u.uuid=o.user_uuid WHERE (u.uuid IS NULL AND o.user_uuid <> 'admin') OR o.provider NOT IN ('google','github')`);
  const billing = await count(from,"SELECT count(*) n FROM apps WHERE app_id='billing'");
  const triggers = await count(from,"SELECT count(*) n FROM sqlite_master WHERE type='trigger' AND name GLOB 'aryuki_cutover_*'");
  const liveSessions = Object.fromEntries(await Promise.all(sessions.map(async table => [table,await count(from,`SELECT count(*) n FROM ${table} WHERE revoked_at IS NULL`)])));
  const recoverable = await count(from,`SELECT count(*) n FROM users WHERE length(coalesce(password_plain,''))>0`);
  return { source, target, authority, invalid, orphan, invalidOAuth, billing, triggers, liveSessions, recoverable };
}

async function freeze(env: any) {
  const result = await inspect(env);
  abort(result.invalid === 0 && result.orphan === 0 && result.invalidOAuth === 0 && result.billing === 0, 'source_preflight');
  if (result.triggers === freezeTables.length * operations.length) return result;
  abort(result.triggers === 0 && result.authority.state === 'shadow' && Object.values(result.target).every(n => n === 0), 'freeze_preflight');
  const db = env.LEGACY_DB;
  await db.batch([
    db.prepare('CREATE TABLE aryuki_cutover_metadata (id TEXT PRIMARY KEY, frozen_at TEXT NOT NULL)'),
    db.prepare('INSERT INTO aryuki_cutover_metadata VALUES (?, CURRENT_TIMESTAMP)').bind(freezeId),
    ...sessions.map(table => db.prepare(`UPDATE ${table} SET revoked_at=CURRENT_TIMESTAMP WHERE revoked_at IS NULL`)),
    db.prepare('UPDATE test_one_time_tokens SET consumed_at=CURRENT_TIMESTAMP WHERE consumed_at IS NULL'),
    db.prepare('UPDATE auth_tokens SET used_at=CURRENT_TIMESTAMP WHERE used_at IS NULL'),
    ...freezeTables.flatMap(table => operations.map(op => db.prepare(
      `CREATE TRIGGER aryuki_cutover_${table}_${op.toLowerCase()} BEFORE ${op} ON ${table}
       BEGIN SELECT RAISE(ABORT,'legacy identity authority retired'); END`
    ))),
  ]);
  return inspect(env);
}

async function assertFrozen(env: any) {
  const state = await inspect(env);
  abort(state.triggers === freezeTables.length * operations.length &&
    Object.values(state.liveSessions).every(n => n === 0) &&
    await count(env.LEGACY_DB,`SELECT count(*) n FROM aryuki_cutover_metadata WHERE id='${freezeId}'`) === 1, 'legacy_not_frozen');
  return state;
}

async function avatarCopies(env: any, write: boolean) {
  const keys = new Set<string>();
  const rows = await all(env.LEGACY_DB, 'SELECT avatar_key, avatar_original_key FROM users');
  for (const row of rows) {
    if (row.avatar_key) keys.add(row.avatar_key);
    if (row.avatar_original_key) keys.add(row.avatar_original_key);
  }
  for (const key of keys) {
    const source = await env.LEGACY_AVATARS.head(key);
    abort(source, 'source_avatar_missing');
    let target = await env.AVATARS.head(key);
    if (!target && write) {
      const object = await env.LEGACY_AVATARS.get(key);
      abort(object, 'source_avatar_disappeared');
      abort(object.size <= 10 * 1024 * 1024, 'avatar_size');
      await env.AVATARS.put(key, await object.arrayBuffer(), {httpMetadata: object.httpMetadata,customMetadata: object.customMetadata});
      target = await env.AVATARS.head(key);
    }
    abort(target && source.size === target.size && source.etag === target.etag, 'avatar_verification');
  }
  return keys.size;
}

async function copy(env: any) {
  const state = await assertFrozen(env);
  const { LEGACY_DB: from, DB: to } = env;
  abort(['shadow','importing'].includes(state.authority.state), 'already_authoritative');
  abort(env.PASSWORD_PEPPER?.length >= 32 && env.BILLING_AUTH_SERVICE_TOKEN?.length >= 32, 'target_secrets');
  const objects = await avatarCopies(env,true);
  await to.prepare(`UPDATE auth_identity_authority SET state='importing', epoch=2, legacy_freeze_reference=?, updated_at=CURRENT_TIMESTAMP
    WHERE singleton=1 AND state='shadow' AND epoch=1`).bind(freezeId).run();
  for (const [table, columns] of Object.entries(copyTables)) {
    const rows = await all(from,`SELECT ${columns.join(',')} FROM ${table}`);
    if (rows.length) await to.batch(rows.map((row: any) => insert(to,table,columns,row)));
  }
  const users = await all(from,`SELECT u.*, c.password_hash AS credential_hash, c.password_algo AS credential_algo
    FROM users u LEFT JOIN user_credentials c ON c.user_id=u.uuid ORDER BY u.uuid`);
  const oauth = await all(from,'SELECT * FROM oauth_identities');
  const adminLinks = oauth.filter((row: any) => row.user_uuid === 'admin');
  const oauthColumns = columnList('provider provider_subject user_uuid provider_email provider_username linked_at last_login_at');
  if (adminLinks.length) await to.batch(adminLinks.map((row: any) => insert(to,'oauth_identities',oauthColumns,row)));
  const access = await all(from,'SELECT * FROM user_apps');
  for (const user of users) {
    const identities = oauth.filter((row: any) => row.user_uuid === user.uuid);
    const links = access.filter((row: any) => row.uuid === user.uuid);
    const effective = user.credential_hash || user.password_hash;
    const raw = user.password_plain;
    const hashMatches = effective === user.password_hash;
    const verifiableLegacy = /^[0-9a-f]{64}$/.test(user.password_hash || '') && user.password_salt
      && (hashMatches || user.credential_algo === 'legacy-pbkdf2-sha256');
    const recoveryVerified = typeof raw === 'string' && raw.length > 0 &&
      (verifiableLegacy ? await verifyPassword(raw,user.password_salt,user.password_hash)
        : hashMatches && /^pbkdf2-sha256\$[0-9]+\$[0-9a-f]+\$[0-9a-f]{64}$/.test(effective || ''));
    const oauthOnly = !raw && !user.credential_hash && ['github','google'].includes(user.auth_provider);
    await importLegacyIdentity(to, {
      uuid:user.uuid,sourceRevision:freezeId,hasLocalCredential:!oauthOnly,
      recoveredPassword:raw,recoveryVerified,
      id:user.id,userId:user.user_id,username:user.username,displayName:user.name,email:user.email,
      emailVerified:user.email_verified,role:user.role,status:user.status,provider:user.auth_provider,
      cookieExpiryDays:user.cookie_expiry_days,githubId:user.github_id,birthday:user.birthday,
      avatarData:user.avatar_data,avatarKey:user.avatar_key,avatarOriginalKey:user.avatar_original_key,
      createdAt:user.created_at,updatedAt:user.updated_at,lastLoginAt:user.last_login_at,
      oauth:identities.map((o: any) => ({provider:o.provider,subject:o.provider_subject,email:o.provider_email,
        username:o.provider_username,linkedAt:o.linked_at,lastLoginAt:o.last_login_at})),
      apps:links.map((a: any) => ({appId:a.app_id,enabled:a.enabled,role:a.role_in_app,source:a.quota_source,
        overrideReason:a.override_reason,rpm:a.rpm_limit,rpd:a.rpd_limit,dailyTokens:a.daily_token_limit,
        usedRequests:a.used_requests_today,usedTokens:a.used_tokens_today,lastResetDate:a.last_reset_date})),
    },2,env.PASSWORD_PEPPER);
    if (links.length) await to.batch(links.map((link: any) =>
      to.prepare('UPDATE user_apps SET created_at=?,updated_at=? WHERE uuid=? AND app_id=?')
        .bind(link.created_at,link.updated_at,link.uuid,link.app_id)));
  }
  const serviceHash = await digest(env.BILLING_AUTH_SERVICE_TOKEN);
  await to.batch([
    to.prepare(`INSERT INTO apps(app_id,app_name,short_name,status,callback_url,allow_cn_callback,secret_key)
       VALUES ('billing','Aryuki Billing','Billing','active','https://billing.aryuki.com/auth/callback',1,?) ON CONFLICT DO NOTHING`)
      .bind(env.BILLING_LEGACY_APP_SECRET),
    to.prepare(`INSERT INTO auth_v2_clients(app_id,service_hash,access_mode) VALUES('billing',?,'system')
      ON CONFLICT(app_id) DO UPDATE SET service_hash=excluded.service_hash`).bind(serviceHash),
    ...['com','cn'].map(tld => to.prepare("INSERT INTO auth_v2_callbacks VALUES('billing',?) ON CONFLICT DO NOTHING")
      .bind(`https://billing.aryuki.${tld}/auth/callback`)),
  ]);
  return {objects,...await verify(env)};
}

async function verify(env: any) {
  const { source, target, authority } = await assertFrozen(env);
  for (const table of tableNames) abort(target[table] === source[table] + Number(table === 'apps'), 'count_'+table);
  for (const [table, columns] of Object.entries({
    ...copyTables,user_apps:columnList('uuid app_id created_at updated_at enabled role_in_app quota_source override_reason rpm_limit rpd_limit daily_token_limit used_tokens_today used_requests_today last_reset_date'),
    oauth_identities:columnList('provider provider_subject user_uuid provider_email provider_username linked_at last_login_at'),
    users:columnList('uuid user_id id username name email email_verified role status auth_provider cookie_expiry_days github_id birthday avatar_data avatar_key avatar_original_key created_at updated_at last_login_at')
  })) {
    const fields = columns.join(',');
    const read = (db: any, filter = '') => all(db,`SELECT ${fields} FROM ${table} ${filter} ORDER BY ${fields}`);
    abort(JSON.stringify(await read(env.LEGACY_DB)) === JSON.stringify(await read(env.DB,table==='apps'?"WHERE app_id<>'billing'":'')), 'fields_'+table);
  }
  abort(await count(env.DB,"SELECT count(*) n FROM users WHERE account_type<>'beta' OR password_plain IS NOT NULL") === 0, 'user_safety');
  const credentials = await all(env.DB,'SELECT credential_state, count(*) n FROM legacy_identity_imports GROUP BY credential_state');
  abort(credentials.reduce((sum: number,row: any) => sum+row.n,0) === source.users, 'credential_receipts');
  const rehashed = await all(env.DB,`SELECT i.user_uuid,c.password_hash FROM legacy_identity_imports i
    JOIN user_credentials c ON c.user_id=i.user_uuid JOIN users u ON u.uuid=i.user_uuid AND u.password_hash=c.password_hash
    WHERE i.credential_state='rehashed'`);
  abort(rehashed.length === (credentials.find((row: any) => row.credential_state === 'rehashed')?.n || 0), 'credential_rehash_count');
  for (const row of rehashed) {
    const legacy = await env.LEGACY_DB.prepare('SELECT password_plain FROM users WHERE uuid=?').bind(row.user_uuid).first();
    abort(legacy && await verifyVersionedPassword(legacy.password_plain,env.PASSWORD_PEPPER,row.password_hash), 'credential_verification');
  }
  const objects = await avatarCopies(env,false);
  return {source,target,authority,credentials,objects};
}

async function promote(env: any) {
  const proof = await verify(env);
  abort(proof.authority.state === 'importing' && proof.authority.epoch === 2, 'promote_state');
  const changed = await env.DB.prepare(`UPDATE auth_identity_authority SET state='v2_authoritative',epoch=3,
    updated_at=CURRENT_TIMESTAMP WHERE singleton=1 AND state='importing' AND epoch=2 AND legacy_freeze_reference=?`).bind(freezeId).run();
  abort(changed.meta.changes === 1, 'promote_conflict');
  return (await inspect(env)).authority;
}

async function fixture(env: any, action: string) {
  const uuid = env.FIXTURE_UUID;
  abort(/^cutover-fixture-[0-9a-f-]{36}$/.test(uuid || ''), 'fixture_scope');
  const db = env.DB;
  if (action === 'cleanup-email') {
    const candidates = await all(db,"SELECT id, to_email FROM email_jobs WHERE to_email LIKE 'cutover-fixture-%@example.invalid'");
    const rows = candidates.filter((row: any) => /^cutover-fixture-[0-9a-f-]{36}@example\.invalid$/.test(row.to_email));
    if (rows.length) await db.batch(rows.map((row: any) => db.prepare('DELETE FROM email_jobs WHERE id=? AND to_email=?').bind(row.id,row.to_email)));
    return { deleted:rows.length };
  }
  if (action === 'create') {
    if (env.FIXTURE_EXISTING_RELEASE === 'true') {
      const salt = generateSalt();
      const hash = await hashPassword(env.FIXTURE_PASSWORD,salt);
      await db.prepare(`INSERT INTO users(uuid,username,name,email_verified,status,password_hash,password_salt)
        VALUES (?,?,?,0,'active',?,?)`).bind(uuid,uuid,'Release verification',hash,salt).run();
      return { created:true };
    }
    const {hash, algorithm} = await createVersionedPasswordHash(env.FIXTURE_PASSWORD,env.PASSWORD_PEPPER);
    await db.batch([
      db.prepare(`INSERT INTO users(uuid,username,name,email_verified,status,password_hash)
        VALUES (?,?,?,0,'active',?)`).bind(uuid,uuid,'Release verification',hash),
      db.prepare(`INSERT INTO user_credentials(user_id,password_hash,password_algo,password_updated_at)
        VALUES (?,?,?,CURRENT_TIMESTAMP)`).bind(uuid,hash,algorithm),
    ]);
    return { created:true };
  }
  if (action === 'expire') {
    const changed = await env.BILLING_DB.prepare('UPDATE billing_web_sessions SET access_expires_at=0 WHERE user_uuid=?').bind(uuid).run();
    abort(changed.meta.changes===1,'fixture_session_count');
    return { expired:true };
  }
  if (action === 'receipt') {
    const row = await db.prepare(`SELECT count(*) n FROM auth_v2_refresh_uses r JOIN auth_v2_grants g ON g.id=r.grant_id
      JOIN auth_sessions s ON s.id=g.device_id WHERE s.user_id=?`).bind(uuid).first();
    return {refreshes:row.n};
  }
  await env.BILLING_DB.prepare('DELETE FROM billing_web_sessions WHERE user_uuid=?').bind(uuid).run();
  await db.batch([
    db.prepare('DELETE FROM auth_audit_logs WHERE user_id=?').bind(uuid),
    db.prepare('DELETE FROM session_app_activity WHERE user_id=?').bind(uuid),
    db.prepare('DELETE FROM users WHERE uuid=?').bind(uuid),
  ]);
  return { deleted:true };
}

export default {
  async fetch(request: Request, env: any) {
    if (request.method !== 'POST' || !env.CUTOVER_TOKEN || request.headers.get('authorization') !== 'Bearer '+env.CUTOVER_TOKEN) return new Response(null,{status:404});
    const phase = new URL(request.url).pathname.slice(1);
    try {
      switch (phase) {
        case 'inspect': return Response.json(await inspect(env));
        case 'avatars': return Response.json({objects:await avatarCopies(env,true)});
        case 'freeze': return Response.json(await freeze(env));
        case 'copy': return Response.json(await copy(env));
        case 'verify': return Response.json(await verify(env));
        case 'promote': return Response.json(await promote(env));
        case 'create': case 'expire': case 'receipt': case 'cleanup': case 'cleanup-email': return Response.json(await fixture(env,phase));
        default: return new Response(null,{status:404});
      }
    } catch (error) {
      const candidate = error instanceof Error ? error.message : '';
      return Response.json({phase,code:/^[a-z][a-z_]{2,40}$/.test(candidate) ? candidate : 'operation_rejected'},{status:409});
    }
  },
};

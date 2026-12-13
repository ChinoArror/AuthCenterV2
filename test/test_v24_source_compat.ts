import assert from 'node:assert/strict';
import { createHash, pbkdf2Sync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../src/index';
import { CORE_PUBLIC_PAGES } from '../src/seo';
import { enqueueEmail } from '../src/emailAuthFeature';

function fixture(releaseMode?: string) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.exec("ALTER TABLE users ADD COLUMN account_type TEXT NOT NULL DEFAULT 'standard'");
  db.exec(readFileSync(new URL('../migrations/0009_app_version.sql',import.meta.url),'utf8'));
  db.exec(readFileSync(new URL('../migrations/0012_account_creation_source.sql',import.meta.url),'utf8'));
  const binding = {
    prepare(sql: string) {
      let args: any[] = [];
      const query = {
        bind(...values: any[]) { args = values; return query; },
        async first() { return db.prepare(sql).get(...args) ?? null; },
        async all() { return {results:db.prepare(sql).all(...args)}; },
        execute() { return {meta:{changes:db.prepare(sql).run(...args).changes}}; },
        async run() { return query.execute(); }
      };
      return query;
    },
    async batch(queries: Array<{execute():unknown}>) {
      db.exec('BEGIN');
      try {
        const results = [];
        for (const query of queries) results.push(query.execute());
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
  };
  const env = {
    DB:binding, JWT_SECRET:'fixture-jwt-only', PASSWORD_PEPPER:'fixture-old-pepper', ENVIRONMENT:'test',
    PUBLIC_BASE_URL:'https://auth.example.invalid', RELEASE_MODE:releaseMode, ADMIN_USERNAME:'fixture-admin', ADMIN_PASSWORD_SECRET:'fixture-admin-only',
    ASSETS:{fetch: async (url: string) => new URL(url).pathname.endsWith('/manifest.json') ? Response.json(CORE_PUBLIC_PAGES) : new Response('<html><head></head><body>Fixture</body></html>')},
    ANALYTICS:{writeDataPoint() {}}
  };
  const fetch = (path:string, request?:RequestInit) => worker.fetch(new Request(new URL(path,env.PUBLIC_BASE_URL),request), env as any, {props:{}, waitUntil(promise: Promise<unknown>) { void promise.catch(() => {}); }, passThroughOnException() {}});
  const post = (path:string, input:unknown, headers:Record<string,string> = {}) => fetch(path, {
    method:'POST', body:JSON.stringify(input), headers:{'content-type':'application/json',...headers}
  });
  return {db,env,fetch,post,setSigningKey(value: string) { env.JWT_SECRET = value; }};
}

test('legacy shared Test Access flow: CLI wire, Preview on and off, scope, quota labels and expiry', async () => {
  const {db, fetch, post} = fixture();
  try {
    const name = 'fixture-demo';
    const secret = 'fixture-secret-only';
    const id = 'fixture-test-id';
    const fresh = new Date(Date.now() + 3600e3).toISOString();
    db.prepare("INSERT INTO apps (app_id,app_name,callback_url,secret_key,use_agent_limit) VALUES ('demo','Demo','https://app.example.invalid/callback','fixture-app-key',1)").run();
    db.prepare(`INSERT INTO test_identities (
      id,name,display_name,role,allowed_subapps,target_default_subapp,data_scope,
      preview_enabled,session_ttl_minutes,one_time_token_ttl_seconds,max_api_calls_per_session,expires_at,created_by
    ) VALUES (?,?,?,'user','["demo"]','demo','public_read',0,30,60,2,?,'fixture-admin')`).run(id,name,name,fresh);
    db.prepare('INSERT INTO test_identity_secrets (id,test_identity_id,secret_hash,secret_prefix,version) VALUES (?,?,?,?,1)')
      .run('fixture-key',id,createHash('sha256').update('test-auth:' + secret).digest('hex'),'fixture');
    const login = {name, secret, target_subapp:'demo'};
    const setPreview = (preview_enabled:boolean) => fetch('/api/admin/test-identities/' + id, {
      method:'PUT', headers:{'content-type':'application/json', authorization:'Basic ' + btoa('fixture-admin:fixture-admin-only')},
      body:JSON.stringify({preview_enabled, role:'admin', data_scope:'private_read'})
    });
    assert.equal((await post('/preview/api/session', login)).status,401);
    assert.equal((await post('/api/test-auth/exchange', {...login,target_subapp:'other'})).status,403);
    const exchange = await post('/api/test-auth/exchange', login);
    assert.equal(exchange.status,200);
    const reply = await exchange.json() as any;
    assert.equal(reply.one_time_token_expires_in,60);
    assert.equal(reply.test_session_ttl_minutes,30);
    const attempts = await Promise.all([fetch(reply.login_url), fetch(reply.login_url)]);
    assert.deepEqual(attempts.map(response => response.status).sort(), [302, 400]);
    const consume = attempts.find(response => response.status === 302)!;
    assert.equal((db.prepare("SELECT count(*) AS count FROM test_sessions WHERE target_subapp = 'demo'").get() as any).count, 1);
    assert.equal(consume.status,302);
    const callback = new URL(consume.headers.get('location')!);
    assert.equal(callback.origin,'https://app.example.invalid');
    assert.equal(callback.searchParams.get('identity_type'),'test');
    const auth = {authorization:'Bearer ' + callback.searchParams.get('token')};
    assert.equal((await fetch('/api/verify?app_id=demo', {headers:auth})).status,200);
    assert.equal((await fetch('/api/verify?app_id=other', {headers:auth})).status,403);
    const unbound = await fetch('/api/verify', {headers:auth});
    assert.equal(unbound.status,403, 'test session needs its target app');
    assert.equal((await unbound.json() as any).code,'target_subapp_mismatch');
    assert.equal((await fetch('/admin/auth/register-codes', {headers:auth})).status,403);   // old /admin/auth/users was removed
    assert.equal((await fetch('/admin/apps', {headers:auth})).status,401);
    assert.equal((await fetch(reply.login_url)).status,400);
    const quota = async () => {
      const response = await fetch('/api/quota/check?uuid=' + id + '&app_id=demo', {headers:{authorization:'Bearer fixture-app-key'}});
      assert.equal(response.status,200);
      return response.json() as Promise<any>;
    };
    assert.equal((await quota()).quota.max_api_calls_per_session,2);
    db.prepare('UPDATE test_identities SET max_api_calls_per_session=0 WHERE id=?').run(id);
    assert.equal((await quota()).unlimited,false);
    assert.equal((await quota()).remaining_requests,null);
    db.prepare('UPDATE test_identities SET max_api_calls_per_session=NULL WHERE id=?').run(id);
    assert.equal((await setPreview(true)).status,200);
    assert.equal((await quota()).unlimited,true);
    const preview = await post('/preview/api/session', login);
    assert.equal(preview.status,200);
    assert.match(preview.headers.get('cache-control') ?? '',/no-store/);
    const previewCookie = preview.headers.get('set-cookie')!;
    assert.match(previewCookie,/SameSite=Strict/i);
    assert.match(previewCookie,/Path=\/preview/i);
    const cookie = {cookie:previewCookie.split(';')[0]};
    const list = await fetch('/preview/api/session', {headers:cookie});
    assert.equal(list.status,200);
    assert.equal((await post('/preview/api/launch', {app_id:'other'}, cookie)).status,403);
    const launch = await post('/preview/api/launch', {app_id:'demo'}, cookie);
    assert.equal(launch.status,200);
    const redirect = new URL((await launch.json() as any).redirect_url);
    assert.equal(redirect.origin,'https://app.example.invalid');
    const launchedAuth = {authorization:'Bearer ' + redirect.searchParams.get('token')};
    const launched = await (await fetch('/api/verify?app_id=demo', {headers:launchedAuth})).json() as any;
    assert.equal(launched.user.role,'admin');
    assert.equal(launched.user.data_scope,'private_read');
    assert.equal((await fetch('/api/admin/test-identities', {headers:launchedAuth})).status,401);
    assert.equal((await setPreview(false)).status,200);
    assert.equal((await fetch('/api/verify?app_id=demo', {headers:launchedAuth})).status,200);
    assert.equal((await fetch('/preview/api/session',{headers:cookie})).status,401);
    assert.equal((await post('/api/test-auth/exchange', login)).status,200);
    db.prepare('UPDATE test_identities SET expires_at=? WHERE id=?').run(new Date(0).toISOString(),id);
    assert.equal((await post('/api/test-auth/exchange', login)).status,403);
    assert.equal((await fetch('/api/verify?app_id=demo', {headers:auth})).status,403);
    const page = await fetch('/preview');
    assert.equal(page.status,200);
    assert.match(page.headers.get('cache-control') ?? '',/no-store/);
    assert.equal(page.headers.get('referrer-policy'),'no-referrer');
  } finally { db.close(); }
});

test('synthetic legacy PBKDF2 needs the historical pepper and never changes the password hash on read', async () => {
  const {db, post} = fixture();
  try {
    const salt = 'dce099280ed2472dbc2825dd78d81db9';
    const password = 'Fixture-only-strong-password';
    const good = pbkdf2Sync(password + ':fixture-old-pepper', salt, 100000, 32, 'sha256').toString('hex');
    for (const [uuid, name, hash] of [['correct','fixture-match',good],['wrong','fixture-mismatch', '0'.repeat(64)]]) {
      db.prepare("INSERT INTO users (id,uuid,username,name,email,email_verified,status,password_hash) VALUES (?,?,?,?,?,1,'active','fixture-unused')")
        .run(uuid,uuid,name,name,name+'@example.invalid');
      db.prepare("INSERT INTO user_credentials (user_id,password_hash,password_algo,password_updated_at) VALUES (?,?,'pbkdf2-sha256',CURRENT_TIMESTAMP)")
        .run(uuid,'pbkdf2-sha256$100000$'+salt+'$'+hash);
    }
    assert.equal((await post('/api/auth/login/email', {identifier:'fixture-match',password})).status,200);
    assert.equal((await post('/api/auth/login/email', {identifier:'fixture-mismatch',password})).status,401);
    assert.equal((await post('/api/auth/login/email', {identifier:'fixture-match',password:'fixture-wrong-password'})).status,401);
    assert.equal((db.prepare('SELECT password_hash FROM user_credentials WHERE user_id=?').get('correct') as any).password_hash,'pbkdf2-sha256'+'$'+'100000'+'$'+salt+'$'+good);
  } finally { db.close(); }
});
test('a new signing key keeps the Test Access secret hash usable but cannot recover the old ciphertext', async () => {
  const {db, fetch, post, setSigningKey} = fixture();
  try {
    const admin = {authorization:'Basic ' + btoa('fixture-admin:fixture-admin-only')};
    db.prepare("INSERT INTO apps (app_id,app_name,callback_url,secret_key) VALUES ('demo','Demo','https://app.example.invalid/callback','fixture-app-key')").run();
    const created = await post('/api/admin/test-identities', {
      name:'fixture-rotation', allowed_subapps:['demo'], target_default_subapp:'demo',
      expires_at:new Date(Date.now() + 3600e3).toISOString(),
    }, admin);
    assert.equal(created.status,200);
    const {secret} = await created.json() as {secret:string};
    assert.equal(typeof secret,'string');
    const detail = async () => (await fetch('/api/admin/test-identities/by-name/fixture-rotation', {headers:admin})).json() as Promise<{secret:string|null; agent_command:string|null}>;
    assert((await detail()).secret === secret);
    const exchange = () => post('/api/test-auth/exchange', {name:'fixture-rotation', secret, target_subapp:'demo'});
    const oldLogin = await exchange();
    assert.equal(oldLogin.status,200);
    const {login_url} = await oldLogin.json() as {login_url:string};
    const oldCallback = new URL((await fetch(login_url)).headers.get('location')!);
    setSigningKey('fixture-independent-signing-key');
    const afterRotation = await detail();
    assert.equal(afterRotation.secret === null,true);
    assert.equal(afterRotation.agent_command === null,true);
    assert.equal((await exchange()).status,200);
    assert.equal((await fetch('/api/verify?app_id=demo', {
      headers:{authorization:'Bearer ' + oldCallback.searchParams.get('token')}
    })).status,401);
  } finally { db.close(); }
});
test('legacy admin user routes neither return an old plaintext value nor record a new one', async () => {
  const {db, fetch, post} = fixture();
  try {
    const admin = {authorization:'Basic ' + btoa('fixture-admin:fixture-admin-only')};
    const created = await post('/admin/users', {
      username:'sample-admin-user', name:'Synthetic User', password:'Synthetic-Strong-2026'
    }, admin);
    assert.equal(created.status,200);
    const {uuid} = await created.json() as {uuid:string};
    const raw = () => db.prepare('SELECT password_plain FROM users WHERE uuid=?').get(uuid) as {password_plain:string|null};
    assert.equal(raw().password_plain === null,true);
    assert.equal((db.prepare('SELECT creation_source, account_type FROM users WHERE uuid=?').get(uuid) as any).creation_source,'admin');
    for (const method of ['PUT','DELETE']) {
      const blocked = await fetch('/admin/apps/billing', {method, headers:{'content-type':'application/json', ...admin}, body: method === 'PUT' ? '{"app_name":"x"}' : undefined});
      assert.equal(blocked.status,409);
      assert.equal((await blocked.json() as any).code,'system_app_protected');
    }
    db.prepare('UPDATE users SET password_plain=? WHERE uuid=?').run('synthetic-legacy-stored-value',uuid);
    const users = await (await fetch('/admin/users', {headers:admin})).json() as Array<Record<string,unknown>>;
    assert.equal(users.some(user => Object.hasOwn(user,'password_plain')),false);
    const changed = await fetch('/admin/users/' + uuid + '/password', {
      method:'PUT', headers:{'content-type':'application/json', ...admin}, body:JSON.stringify({password:'Fixture-Replacement-2026'})
    });
    assert.equal(changed.status,200);
    assert.equal(raw().password_plain === null,true);
  } finally {db.close();}
});
test('password-binding and revoked administrator sessions are rejected outside their purpose', async () => {
  const {db,fetch,post} = fixture();
  try {
    const password = 'fixture-admin-only';
    const loggedIn=await post('/login',{username:'fixture-admin',password});
    assert.equal(loggedIn.status,200);
    const {token}=await loggedIn.json() as {token:string};
    const auth={authorization:'Bearer '+token};
    const cookie=loggedIn.headers.getSetCookie().find(value=>value.startsWith('sso_session='))!.split(';')[0];
    assert.equal((await fetch('/admin/apps',{headers:auth})).status,200);
    const bind=await post('/admin/bind-token',{},auth);
    assert.equal(bind.status,200);
    const {bind_token}=await bind.json() as {bind_token:string};
    assert.equal((await fetch('/api/verify',{headers:{authorization:'Bearer '+bind_token}})).status,401);
    assert.equal((await fetch('/api/session',{headers:{cookie:'sso_session='+bind_token}})).status,401);
    const logoutConfirmation = await fetch('/logout?redirect=%2Flogin',{headers:{cookie}});
    assert.equal(logoutConfirmation.status,200);
    assert.match(await logoutConfirmation.text(), /method="post"/);
    assert.equal((await fetch('/admin/apps',{headers:auth})).status,200);
    assert.equal((await post('/api/logout',{}, {cookie,origin:'https://foreign.example.invalid'})).status,403);
    assert.equal((await post('/api/logout',{}, {cookie,origin:'https://auth.example.invalid'})).status,200);
    assert.equal((await fetch('/admin/apps',{headers:auth})).status,401);
    assert.equal((await fetch('/admin/auth/register-codes',{headers:auth})).status,403);
    const cors=await fetch('/api/session',{headers:{origin:'https://foreign.example.invalid'}});
    assert.equal(cors.headers.get('access-control-allow-origin'),null);
  } finally {db.close();}
});

test('bootstrap gives visitors a public entry while sign-in stays closed', async () => {
  const {db, fetch} = fixture('bootstrap');
  try {
    const root = await fetch('/', {headers:{'accept-language':'en'}});
    assert.equal(root.status,200);
    assert.match(root.headers.get('content-type') ?? '', /text\/html/);
    assert.equal((await fetch('/auth-center-hero.webp')).status,200);
    const docs = await fetch('/user/docs', {headers:{'accept-language':'en'}});
    assert.equal(docs.status,308);
    assert.match(docs.headers.get('location') ?? '', /\/user\/docs\/en$/);
    assert.equal(docs.headers.get('vary'), null);
    assert.equal((await fetch('/login')).status,503);
    assert.equal((await fetch('/assets/index-public.css')).status,200);
    assert.equal((await fetch('/assets/private.json')).status,503);
    assert.equal((await fetch('/',{method:'POST'})).status,503);
  } finally {
    db.close();
  }
});

test('queued email secrets stay sealed, unknown sends cannot be retried, and completed jobs are scrubbed', async () => {
  const { db, env, fetch } = fixture();
  const pending: Array<Promise<unknown>> = [];
  const code = '283741';
  let sends = 0;
  let reject = true;
  const ctx = {
    env: { ...env, EMAIL_TEST_ADAPTER: { allowReservedRecipients: true, async send(message: { text: string }) {
      assert.match(message.text, new RegExp(code));
      sends++;
      if (reject) throw new Error(`ambiguous provider reply including ${code}`);
    } } },
    executionCtx: { waitUntil(promise: Promise<unknown>) { pending.push(promise); } },
  };
  const send = () => enqueueEmail(ctx, 'qa@example.invalid', 'login_otp', { code, expire_minutes: 10 });
  const row = (id: string) => db.prepare('SELECT payload, status, last_error, attempts FROM email_jobs WHERE id = ?').get(id);
  const headers = { authorization: 'Basic ' + btoa('fixture-admin:fixture-admin-only') };
  try {
    const unknown = await send();
    await pending.shift();
    assert.equal(row(unknown)?.status, 'delivery_unknown');
    assert.equal(row(unknown)?.last_error, 'EMAIL_DELIVERY_UNKNOWN');
    assert.match(String(row(unknown)?.payload), /^v1\./);
    assert.doesNotMatch(String(row(unknown)?.payload), new RegExp(code));
    assert.equal((await fetch(`/admin/auth/email-jobs/${unknown}/retry`, { method: 'POST', headers })).status, 409);

    reject = false;
    const sent = await send();
    await pending.shift();
    assert.equal(row(sent)?.status, 'sent');
    assert.equal(row(sent)?.payload, '{}');
    assert.equal(row(sent)?.attempts, 1);
    assert.equal(sends, 2);
    const listed = await fetch('/admin/auth/email-jobs', { headers });
    assert.equal(listed.status, 200);
    const { jobs } = await listed.json() as { jobs: Array<Record<string, unknown>> };
    assert.equal(jobs.length, 2);
    assert.ok(jobs.every(job => !('payload' in job)));
  } finally {
    db.close();
  }
});

test('conditional human check: required for automated clients when Turnstile is configured, never an unpassable gate when it is not', async () => {
  const {db, env, post} = fixture();
  try {
    db.prepare("INSERT INTO users (id,uuid,username,name,email,email_verified,status,password_hash) VALUES ('hc','hc','fixture-hc','fixture-hc','hc@example.invalid',1,'active','fixture-unused')").run();
    // No User-Agent counts as an automated client. Without Turnstile configured the request reaches the credential check.
    assert.equal((await post('/api/auth/login/email', {identifier:'fixture-hc',password:'fixture-wrong-password'})).status, 401);
    (env as any).TURNSTILE_SECRET_KEY = 'fixture-turnstile-secret';
    (env as any).TURNSTILE_SITE_KEY = 'fixture-turnstile-site';
    const challenged = await post('/api/auth/login/email', {identifier:'fixture-hc',password:'fixture-wrong-password'});
    assert.equal(challenged.status, 400);
    const body: any = await challenged.json();
    assert.equal(body.code, 'human_verification_required');
    assert.equal(body.site_key, 'fixture-turnstile-site');
  } finally { db.close(); }
});

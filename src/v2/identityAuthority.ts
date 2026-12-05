type AuthorityEnv = { ENVIRONMENT?: string; RELEASE_MODE?: string; AUTH_IDENTITY_EPOCH?: string; DB: any };

export async function identityAvailable(env: AuthorityEnv) {
  if (env.RELEASE_MODE === 'bootstrap') return false;
  if (env.ENVIRONMENT !== 'production') return true;
  if (!/^[1-9][0-9]{0,10}$/.test(env.AUTH_IDENTITY_EPOCH || '')) return false;
  try {
    const authority = await env.DB.prepare(`SELECT 1 AS ready FROM auth_identity_authority
      WHERE singleton = 1 AND state = 'v2_authoritative' AND epoch = ? AND legacy_freeze_reference IS NOT NULL`)
      .bind(Number(env.AUTH_IDENTITY_EPOCH)).first();
    return authority?.ready === 1;
  } catch { return false; }
}

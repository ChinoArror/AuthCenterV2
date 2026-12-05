import { createVersionedPasswordHash } from '../passwordKdf';
import { preparePasswordMigration, type LegacyPasswordSnapshot } from './passwordMigration';

type Statement = {
  bind(...values: unknown[]): Statement;
  first<T = unknown>(): Promise<T | null>;
};
type Target = {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<unknown>;
};

type LegacyAppAccess = {
  appId: string;
  enabled: 0 | 1;
  role: string;
  source: string;
  overrideReason: string | null;
  rpm: number | null;
  rpd: number | null;
  dailyTokens: number | null;
  usedRequests: number | null;
  usedTokens: number | null;
  lastResetDate: string | null;
};
type LegacyOAuth = {
  provider: 'github' | 'google';
  subject: string;
  email: string | null;
  username: string | null;
  linkedAt: string;
  lastLoginAt: string | null;
};
export type LegacyIdentitySnapshot = LegacyPasswordSnapshot & {
  id: string | null;
  userId: number | null;
  username: string;
  displayName: string;
  email: string | null;
  emailVerified: 0 | 1;
  status: string;
  provider: string;
  role: string;
  cookieExpiryDays: number;
  githubId: string | null;
  birthday: string | null;
  avatarKey: string | null;
  avatarData?: string | null;
  avatarOriginalKey: string | null;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  oauth: readonly LegacyOAuth[];
  apps: readonly LegacyAppAccess[];
};

type Receipt = { import_epoch: number; credential_state: 'rehashed' | 'oauth_only' | 'reset_required'; source_revision: string };

// Call only from the controlled import process after checking source revision and copied object keys.
// This module has no route, production database connector, credential exports, or authority transitions.
export async function importLegacyIdentity(db: Target, snapshot: LegacyIdentitySnapshot, epoch: number, pepper: string) {
  if (!Number.isSafeInteger(epoch) || epoch < 1 || pepper.length < 32) throw new Error('Invalid target import configuration');
  if (!snapshot.uuid || snapshot.uuid === 'admin' || !snapshot.username || !snapshot.sourceRevision) {
    throw new Error('Identity snapshot requires manual review');
  }
  const readReceipt = () => db.prepare('SELECT import_epoch, credential_state, source_revision FROM legacy_identity_imports WHERE user_uuid=?')
    .bind(snapshot.uuid).first<Receipt>();
  const replay = (receipt: Receipt) => {
    if (receipt.import_epoch !== epoch || receipt.source_revision !== snapshot.sourceRevision) throw new Error('Identity import revision conflict');
    return { applied: false, credentialState: receipt.credential_state };
  };
  const previous = await readReceipt();
  if (previous) return replay(previous);
  const credential = await preparePasswordMigration(snapshot, value => createVersionedPasswordHash(value, pepper));
  const hash = credential.state === 'rehashed' ? credential.hash : '';
  try {
    await db.batch([
      db.prepare(`INSERT INTO users(user_id,id,uuid,username,name,email,email_verified,role,status,auth_provider,
        password_hash,password_salt,password_plain,cookie_expiry_days,github_id,birthday,avatar_key,avatar_original_key,
        avatar_data,created_at,updated_at,last_login_at,account_type,creation_source) VALUES (?,?,?,?,?,?,?,?,?,?,?,'',NULL,?,?,?,?,?,?,?,?,?,'beta','legacy_import')`)
        .bind(snapshot.userId,snapshot.id,snapshot.uuid,snapshot.username,snapshot.displayName,snapshot.email,snapshot.emailVerified,
          snapshot.role,snapshot.status,snapshot.provider,hash,snapshot.cookieExpiryDays,snapshot.githubId,snapshot.birthday,
          snapshot.avatarKey,snapshot.avatarOriginalKey,snapshot.avatarData ?? null,snapshot.createdAt,snapshot.updatedAt,snapshot.lastLoginAt),
      db.prepare(`INSERT INTO legacy_identity_imports(user_uuid,source_revision,import_epoch,credential_state) VALUES (?,?,?,?)`)
        .bind(snapshot.uuid,snapshot.sourceRevision,epoch,credential.state),
      ...(credential.state === 'rehashed' ? [db.prepare(`INSERT INTO user_credentials(user_id,password_hash,password_algo,password_updated_at)
        VALUES (?,?,?,CURRENT_TIMESTAMP)`).bind(snapshot.uuid,credential.hash,credential.algorithm)] : []),
      ...snapshot.oauth.map(identity => db.prepare(`INSERT INTO oauth_identities(provider,provider_subject,user_uuid,
        provider_email,provider_username,linked_at,last_login_at) VALUES (?,?,?,?,?,?,?)`).bind(identity.provider,
        identity.subject,snapshot.uuid,identity.email,identity.username,identity.linkedAt,identity.lastLoginAt)),
      ...snapshot.apps.map(access => db.prepare(`INSERT INTO user_apps(uuid,app_id,enabled,role_in_app,quota_source,override_reason,
        rpm_limit,rpd_limit,daily_token_limit,used_requests_today,used_tokens_today,last_reset_date)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(snapshot.uuid,access.appId,access.enabled,access.role,access.source,access.overrideReason,
        access.rpm,access.rpd,access.dailyTokens,access.usedRequests,access.usedTokens,access.lastResetDate)),
    ]);
  } catch {
    const concurrent = await readReceipt();
    if (concurrent) return replay(concurrent);
    throw new Error('Identity import rejected by target');
  }
  return { applied: true, credentialState: credential.state };
}

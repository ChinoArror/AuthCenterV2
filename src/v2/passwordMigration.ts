export type LegacyPasswordSnapshot = Readonly<{
  uuid: string;
  sourceRevision: string;
  hasLocalCredential: boolean;
  recoveredPassword: string | null;
  // The guarded source reader sets this only when the row and credential describe
  // the same committed version and the recovered value is trustworthy.
  recoveryVerified: boolean;
}>;

type MigrationBase = Readonly<{
  uuid: string;
  sourceRevision: string;
  userType: 'beta';
}>;

export type PasswordMigrationResult =
  | (MigrationBase & Readonly<{ state: 'oauth_only' | 'reset_required' }>)
  | (MigrationBase & Readonly<{ state: 'rehashed'; hash: string; algorithm: string }>);

type HashPasswordForV2 = (password: string) => Promise<{ hash: string; algorithm: string }>;

// This function prepares a private import record. It does not read a legacy DB,
// approve credential recovery, write a target DB, or authorize a cutover.
export async function preparePasswordMigration(
  snapshot: LegacyPasswordSnapshot,
  hashPasswordForV2: HashPasswordForV2,
): Promise<PasswordMigrationResult> {
  const base = {
    uuid: snapshot.uuid,
    sourceRevision: snapshot.sourceRevision,
    userType: 'beta',
  } as const;
  if (!snapshot.hasLocalCredential) return { ...base, state: 'oauth_only' };
  if (!snapshot.recoveryVerified || !snapshot.recoveredPassword) {
    return { ...base, state: 'reset_required' };
  }
  let credential: Awaited<ReturnType<HashPasswordForV2>>;
  try {
    credential = await hashPasswordForV2(snapshot.recoveredPassword);
  } catch {
    throw new Error('V2 password derivation failed');
  }
  if (!credential.hash || !credential.algorithm) {
    throw new Error('V2 password derivation returned an incomplete record');
  }
  return { ...base, state: 'rehashed', hash: credential.hash, algorithm: credential.algorithm };
}

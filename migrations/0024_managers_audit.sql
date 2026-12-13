-- Time-limited dashboard managers, truncated IP addresses in the audit log, and indexes for audit filters.

-- A manager is an ordinary user (role 'user' everywhere outside the dashboard) with a time-limited delegation.
CREATE TABLE IF NOT EXISTS admin_delegations (
  user_id TEXT PRIMARY KEY REFERENCES users(uuid) ON DELETE CASCADE,
  granted_by TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoked_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_admin_delegations_active ON admin_delegations(expires_at) WHERE revoked_at IS NULL;

-- Truncated client IP (IPv4 /24 as a.b.c.x, IPv6 /48) for new audit entries; older entries keep only ip_hash.
ALTER TABLE auth_audit_logs ADD COLUMN ip_prefix TEXT;
CREATE INDEX IF NOT EXISTS idx_auth_audit_logs_created ON auth_audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_auth_audit_logs_user_created ON auth_audit_logs(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_auth_audit_logs_ip_prefix ON auth_audit_logs(ip_prefix, created_at);

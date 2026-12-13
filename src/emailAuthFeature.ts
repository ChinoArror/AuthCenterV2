import type { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { generateJWT, verifyJWT } from './auth';
import { authenticateAdministrator, durableSessionActive, issueDurableSession } from './durableSession';
import { resolveAppCallback } from './appCallback';
import { passwordProblem } from './passwordPolicy';
import { openEmailJob, sealEmailJob } from './emailJobPayload';
import { emailAdapter, isSuppressed, maxEmailAttempts, nextAttemptAt, permanentErrors, suppressRecipient, suppressingErrors, transientErrors } from './emailDelivery';
import { createVersionedPasswordHash, verifyVersionedPassword } from './passwordKdf';
import { humanCheck, recordFailure } from './humanCheck';
import { identityFromSession, markSignInProof, requireTrust } from './trust';
import { assessRisk } from './risk';

type Ctx = any;

type RegistrationMode = 'open' | 'closed' | 'time_window' | 'invite_only';

const EMAIL_DOMAIN = 'aryuki.com';
const ACCESS_TOKEN_TTL_DEFAULT = 3600;
const REFRESH_TOKEN_TTL_DEFAULT = 2592000;
const VERIFY_TOKEN_MINUTES = 24 * 60;
const RESET_TOKEN_MINUTES = 30;
const OTP_TOKEN_MINUTES = 10;

function nowIso() {
  return new Date().toISOString();
}

function addMinutes(minutes: number) {
  return new Date(Date.now() + minutes * 60 * 1000).toISOString();
}

export function registerInviteExpiry(nowMs = Date.now()) {
  const chinaNow = new Date(nowMs + 8 * 60 * 60 * 1000);
  return new Date(Date.UTC(
    chinaNow.getUTCFullYear(),
    chinaNow.getUTCMonth(),
    chinaNow.getUTCDate() + 7,
  ) - 8 * 60 * 60 * 1000).toISOString();
}

function envString(c: Ctx, key: string, fallback = '') {
  return String(c.env?.[key] ?? fallback);
}

function envInt(c: Ctx, key: string, fallback: number) {
  const value = Number(c.env?.[key]);
  return Number.isFinite(value) ? value : fallback;
}

function adminPassword(c: Ctx) {
  return envString(c, 'ADMIN_PASSWORD_SECRET') || (c.env.ENVIRONMENT !== 'production' ? envString(c, 'ADMIN_PASSWORD') : '');
}

function getPublicBaseUrl(c: Ctx) {
  return c.get('ingressPublicOrigin') || envString(c, 'PUBLIC_BASE_URL') || new URL(c.req.url).origin;
}

function buildAvatarUrl(c: Ctx, uuid?: string | null, avatarKey?: string | null, legacyAvatarData?: string | null) {
  if (!uuid || (!avatarKey && !legacyAvatarData)) return null;
  return `${getPublicBaseUrl(c)}/api/avatar/${encodeURIComponent(uuid)}`;
}

function getClientIp(c: Ctx) {
  return c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() || '0.0.0.0';
}

function getUserAgent(c: Ctx) {
  return c.req.header('User-Agent') || '';
}

async function sha256Hex(input: string) {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function hashSecret(c: Ctx, value: string) {
  return sha256Hex(`${envString(c, 'PASSWORD_PEPPER')}:${value}`);
}

async function ipHash(c: Ctx) {
  return hashSecret(c, getClientIp(c));
}

function countryCode(c: Ctx) {
  const value = String(c.req.header('CF-IPCountry') || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(value) ? value : null;
}

function safeJson(input: unknown) {
  try {
    return typeof input === 'string' ? JSON.parse(input) : input || {};
  } catch {
    return {};
  }
}

function normalizeEmail(input: unknown) {
  const email = String(input || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

function emailDomain(email: string) {
  return email.split('@').pop()?.trim().toLowerCase() || '';
}

function csvList(value: unknown) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function publicRegistrationRules(c: Ctx) {
  const mode = (envString(c, 'REGISTRATION_MODE', 'open') as RegistrationMode) || 'open';
  const start = envString(c, 'REGISTRATION_START_AT');
  const end = envString(c, 'REGISTRATION_END_AT');
  const allowed = csvList(envString(c, 'ALLOWED_EMAIL_DOMAINS', EMAIL_DOMAIN));
  const blocked = csvList(c.env?.BLOCKED_EMAIL_DOMAINS);
  const now = Date.now();
  const startMs = start ? Date.parse(start) : Number.NaN;
  const endMs = end ? Date.parse(end) : Number.NaN;
  const inWindow = (!start || (!Number.isNaN(startMs) && now >= startMs)) && (!end || (!Number.isNaN(endMs) && now <= endMs));
  const emailRegistrationAllowed = mode === 'open' || (mode === 'time_window' && inWindow);
  return {
    mode,
    start_at: start || null,
    end_at: end || null,
    email_registration_allowed: emailRegistrationAllowed,
    invite_registration_allowed: mode !== 'closed' || envString(c, 'ALLOW_REGISTER_CODE_WHEN_CLOSED', 'true') === 'true',
    allowed_email_domains_hint: allowed.length ? allowed.join(', ') : `${EMAIL_DOMAIN}`,
    blocked_email_domains_configured: blocked.length > 0,
    limits: {
      max_global_registrations_per_day: envInt(c, 'MAX_GLOBAL_REGISTRATIONS_PER_DAY', 100),
      max_registrations_per_ip_per_hour: envInt(c, 'MAX_REGISTRATIONS_PER_IP_PER_HOUR', 3),
      max_registrations_per_ip_per_day: envInt(c, 'MAX_REGISTRATIONS_PER_IP_PER_DAY', 5),
      max_verify_emails_per_email_per_day: envInt(c, 'MAX_VERIFY_EMAILS_PER_EMAIL_PER_DAY', 3),
    },
    turnstile_site_key: envString(c, 'TURNSTILE_SITE_KEY'),
  };
}

async function publicRegistrationRulesAsync(c: Ctx) {
  return {
    ...publicRegistrationRules(c),
    external_registration_enabled: await externalRegistrationEnabled(c),
  };
}

function assertEmailDomain(c: Ctx, email: string) {
  const domain = emailDomain(email);
  const allowed = csvList(envString(c, 'ALLOWED_EMAIL_DOMAINS', EMAIL_DOMAIN));
  const blocked = csvList(c.env?.BLOCKED_EMAIL_DOMAINS);
  if (blocked.includes(domain)) return 'Disposable email addresses are not accepted. Use a personal or work address.';
  if (allowed.length && !allowed.includes(domain)) return `Addresses at ${domain || 'this domain'} are not accepted. Use an address at ${allowed.join(', ')}.`;
  return '';
}

async function incrementCounter(c: Ctx, type: string, key: string, windowMs: number, max: number) {
  if (!max || max <= 0) return true;
  const now = new Date();
  const bucketStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const bucketEnd = new Date(bucketStart.getTime() + windowMs);
  const id = `${type}:${key}:${bucketStart.toISOString()}`;
  const current: any = await c.env.DB.prepare('SELECT count FROM registration_counters WHERE id = ?').bind(id).first();
  if (current && Number(current.count) >= max) return false;
  if (current) {
    await c.env.DB.prepare('UPDATE registration_counters SET count = count + 1 WHERE id = ?').bind(id).run();
  } else {
    await c.env.DB.prepare(`
      INSERT INTO registration_counters (id, counter_type, counter_key, count, window_start, window_end)
      VALUES (?, ?, ?, 1, ?, ?)
    `).bind(id, type, key, bucketStart.toISOString(), bucketEnd.toISOString()).run();
  }
  return true;
}

/** Read-only check of a counter (for limits counted only when an account is actually created). */
async function counterAllows(c: Ctx, type: string, key: string, windowMs: number, max: number) {
  if (!max || max <= 0) return true;
  const bucketStart = new Date(Math.floor(Date.now() / windowMs) * windowMs);
  const current: any = await c.env.DB.prepare('SELECT count FROM registration_counters WHERE id = ?').bind(`${type}:${key}:${bucketStart.toISOString()}`).first();
  return !current || Number(current.count) < max;
}

/** Counts one created account against the global and per-network limits (call once validation has passed). */
async function countAccountCreation(c: Ctx, ipKey: string) {
  await incrementCounter(c, 'global_registrations_day', 'global', 86400000, envInt(c, 'MAX_GLOBAL_REGISTRATIONS_PER_DAY', 100));
  await incrementCounter(c, 'ip_registrations_hour', ipKey, 3600000, envInt(c, 'MAX_REGISTRATIONS_PER_IP_PER_HOUR', 3));
  await incrementCounter(c, 'ip_registrations_day', ipKey, 86400000, envInt(c, 'MAX_REGISTRATIONS_PER_IP_PER_DAY', 5));
}

async function getSetting(c: Ctx, key: string, fallback: any) {
  try {
    const row: any = await c.env.DB.prepare('SELECT value FROM auth_settings WHERE key = ?').bind(key).first();
    return row ? safeJson(row.value) : fallback;
  } catch {
    return fallback;
  }
}

async function setSetting(c: Ctx, key: string, value: any) {
  const serialized = JSON.stringify(value);
  await c.env.DB.prepare(`
    INSERT INTO auth_settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).bind(key, serialized, nowIso()).run();
}

function normalizePermissionConfig(input: any) {
  const permissions = Array.isArray(input?.permissions)
    ? input.permissions.map((permission: any) => ({
      app_id: String(permission?.app_id || '').trim(),
      rpm_limit: permission?.rpm_limit == null || permission?.rpm_limit === '' ? null : Number(permission.rpm_limit),
      rpd_limit: permission?.rpd_limit == null || permission?.rpd_limit === '' ? null : Number(permission.rpd_limit),
      daily_token_limit: permission?.daily_token_limit == null || permission?.daily_token_limit === '' ? null : Number(permission.daily_token_limit),
    })).filter((permission: any) => permission.app_id)
    : [];
  return {
    cookie_expiry_days: Math.max(1, Number(input?.cookie_expiry_days || 7)),
    permissions,
  };
}

async function applyPermissionConfig(c: Ctx, uuid: string, config: any, replace = false) {
  const normalized = normalizePermissionConfig(config);
  const today = new Date().toISOString().split('T')[0];
  if (replace) {
    await c.env.DB.prepare('DELETE FROM user_apps WHERE uuid = ?').bind(uuid).run();
  }
  await c.env.DB.prepare('UPDATE users SET cookie_expiry_days = ?, updated_at = ? WHERE uuid = ? OR id = ?')
    .bind(normalized.cookie_expiry_days, nowIso(), uuid, uuid).run();
  for (const permission of normalized.permissions) {
    // V2 Apps take commercial access from Billing; the legacy matrix is never written for them.
    const legacy: any = await c.env.DB.prepare("SELECT 1 AS ok FROM apps WHERE app_id = ? AND COALESCE(app_version,'legacy') = 'legacy'")
      .bind(permission.app_id).first();
    if (!legacy) continue;
    await c.env.DB.prepare(`
      INSERT INTO user_apps (uuid, app_id, rpm_limit, rpd_limit, daily_token_limit, last_reset_date)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(uuid, app_id) DO UPDATE SET
        rpm_limit = excluded.rpm_limit,
        rpd_limit = excluded.rpd_limit,
        daily_token_limit = excluded.daily_token_limit,
        last_reset_date = excluded.last_reset_date
    `).bind(
      uuid,
      permission.app_id,
      permission.rpm_limit,
      permission.rpd_limit,
      permission.daily_token_limit,
      today
    ).run();
  }
}

// R01: Default Registration permissions are retired. Only the session lifetime setting remains;
// new accounts never receive App permissions automatically.
async function defaultRegistrationConfig(c: Ctx) {
  const config = normalizePermissionConfig(await getSetting(c, 'default_registration_config', { cookie_expiry_days: 7, permissions: [] }));
  return { ...config, permissions: [] };
}

function billingRegistrationGiftsUrl(c: Ctx) {
  return (c.env.BILLING_PUBLIC_ORIGIN || 'https://billing.aryuki.com') + '/dash/registration-gifts';
}

async function externalRegistrationEnabled(c: Ctx) {
  const value = await getSetting(c, 'external_registration_enabled', true);
  return value !== false;
}

async function recordExternalRegistration(c: Ctx, uuid: string) {
  await c.env.DB.prepare(`
    INSERT OR IGNORE INTO registration_events (id, user_uuid, channel, source, created_at)
    VALUES (?, ?, 'email', 'external', ?)
  `).bind(crypto.randomUUID(), uuid, nowIso()).run();
}

function containsAdmin(value: string) {
  return /admin/i.test(value || '');
}

export async function releaseExpiredRegisterInvites(env: any) {
  if (!env?.DB) return 0;
  const { results } = await env.DB.prepare(`
    SELECT code, invite_token_id
    FROM register_codes
    WHERE status = 'reserved'
      AND invite_expires_at IS NOT NULL
      AND datetime(invite_expires_at) <= datetime('now')
  `).all();
  if (!results?.length) return 0;
  const now = new Date().toISOString();
  const statements = results.flatMap((record: any) => [
    env.DB.prepare(`
      UPDATE register_codes
      SET status = 'unused', invited_email = NULL, invite_expires_at = NULL, invite_token_id = NULL
      WHERE code = ? AND status = 'reserved'
    `).bind(record.code),
    env.DB.prepare('UPDATE auth_tokens SET used_at = COALESCE(used_at, ?) WHERE id = ?')
      .bind(now, record.invite_token_id || ''),
  ]);
  await env.DB.batch(statements);
  return results.length;
}

async function findRegisterCode(c: Ctx, plainCode: string) {
  await releaseExpiredRegisterInvites(c.env);
  // New codes are stored as 8 upper-case characters and shown as XXXX-XXXX; accept them typed in any case, with or
  // without the dash. Older codes are matched exactly as before.
  const raw = String(plainCode || '').trim();
  const compact = raw.toUpperCase().replace(/[\s-]/g, '');
  const codeHash = await hashSecret(c, raw);
  return c.env.DB.prepare(`
    SELECT * FROM register_codes
    WHERE code_hash = ? OR code = ? OR (length(?) = 8 AND code = ?)
    LIMIT 1
  `).bind(codeHash, raw, compact, compact).first();
}

export function registerCodeUnavailable(record: any) {
  if (!record) return true;
  if (record.disabled_at || record.status !== 'unused') return true;
  if (record.expires_at && Date.parse(record.expires_at) <= Date.now()) return true;
  if (Number(record.used_count || 0) >= 1) return true;
  return false;
}

async function claimRegisterCode(c: Ctx, record: any, userId: string, username: string, inviteTokenId: string | null = null) {
  const useId = crypto.randomUUID();
  const [claimResult] = await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE register_codes
      SET used_count = 1,
          max_uses = 1,
          status = 'used',
          used_by_uuid = ?,
          used_by_username = ?,
          used_at = CURRENT_TIMESTAMP
      WHERE (id = ? OR code = ?)
        AND disabled_at IS NULL
        AND status = ?
        AND (? IS NULL OR invite_token_id = ?)
        AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))
        AND COALESCE(used_count, 0) = 0
    `).bind(userId, username, record.id, record.code, inviteTokenId ? 'reserved' : 'unused', inviteTokenId, inviteTokenId),
    c.env.DB.prepare(`
      INSERT INTO register_code_uses (id, code_id, user_id, used_at, ip_hash, country_code)
      VALUES (?, ?, ?, ?, ?, ?)
    `).bind(useId, record.id || record.code, userId, nowIso(), await ipHash(c), countryCode(c)),
  ]);
  if (!claimResult?.meta?.changes) {
    await c.env.DB.prepare('DELETE FROM register_code_uses WHERE id = ?').bind(useId).run();
    throw new Error('Register code is no longer available.');
  }
  return useId;
}

async function releaseRegisterCodeClaim(c: Ctx, record: any, userId: string, useId: string, inviteTokenId: string | null = null) {
  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE register_codes
      SET used_count = 0,
          status = ?,
          used_by_uuid = NULL,
          used_by_username = NULL,
          used_at = NULL
      WHERE (id = ? OR code = ?) AND used_by_uuid = ?
    `).bind(inviteTokenId ? 'reserved' : 'unused', record.id, record.code, userId),
    c.env.DB.prepare('DELETE FROM register_code_uses WHERE id = ? AND user_id = ?').bind(useId, userId),
  ]);
}

async function deletePendingRegistration(env: any, userId: string) {
  const user: any = await env.DB.prepare(`
    SELECT uuid, avatar_key, avatar_original_key, avatar_pending_delete_key, avatar_original_pending_delete_key
    FROM users
    WHERE uuid = ? AND status = 'pending' AND COALESCE(email_verified, 0) = 0
  `).bind(userId).first();
  if (!user) return false;


  const { results: codeUses } = await env.DB.prepare(
    'SELECT DISTINCT code_id FROM register_code_uses WHERE user_id = ?'
  ).bind(userId).all();
  const statements = (codeUses || []).map((use: any) => env.DB.prepare(`
    UPDATE register_codes
    SET used_count = 0,
        status = CASE WHEN status = 'used' THEN 'unused' ELSE status END,
        used_by_uuid = CASE WHEN used_by_uuid = ? THEN NULL ELSE used_by_uuid END,
        used_by_username = CASE WHEN used_by_uuid = ? THEN NULL ELSE used_by_username END,
        used_at = CASE WHEN used_by_uuid = ? THEN NULL ELSE used_at END
    WHERE id = ? OR code = ?
  `).bind(userId, userId, userId, use.code_id, use.code_id));

  statements.push(
    env.DB.prepare('DELETE FROM register_code_uses WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM auth_tokens WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM auth_sessions WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_sessions WHERE uuid = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_credentials WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_apps WHERE uuid = ?').bind(userId),
    env.DB.prepare('DELETE FROM passkeys WHERE uuid = ?').bind(userId),
    env.DB.prepare("DELETE FROM users WHERE uuid = ? AND status = 'pending' AND COALESCE(email_verified, 0) = 0").bind(userId),
  );
  await env.DB.batch(statements);

  if (env.AVATAR_BUCKET) {
    await Promise.all([
      user.avatar_key,
      user.avatar_original_key,
      user.avatar_pending_delete_key,
      user.avatar_original_pending_delete_key,
    ].filter(Boolean).map((key: string) => env.AVATAR_BUCKET.delete(key).catch(() => null)));
  }
  return true;
}

export async function cleanupExpiredPendingRegistrations(env: any) {
  if (!env?.DB) return 0;
  const { results } = await env.DB.prepare(`
    SELECT uuid
    FROM users
    WHERE status = 'pending'
      AND COALESCE(email_verified, 0) = 0
      AND datetime(created_at) <= datetime('now', '-24 hours')
  `).all();
  let deleted = 0;
  for (const user of results || []) {
    if (await deletePendingRegistration(env, String(user.uuid))) deleted += 1;
  }
  return deleted;
}

async function logAudit(c: Ctx, eventType: string, success: boolean, detail: Record<string, unknown> = {}, userId: string | null = null) {
  await c.env.DB.prepare(`
    INSERT INTO auth_audit_logs (id, user_id, event_type, ip_hash, user_agent, success, detail, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    crypto.randomUUID(),
    userId,
    eventType,
    await ipHash(c),
    getUserAgent(c),
    success ? 1 : 0,
    JSON.stringify(detail),
    nowIso()
  ).run();
}

async function verifyPasswordV2(c: Ctx, password: string, stored: string, legacySalt?: string | null, legacyHash?: string | null) {
  return verifyVersionedPassword(password, envString(c, 'PASSWORD_PEPPER'), stored, legacySalt, legacyHash);
}

async function createPasswordHash(c: Ctx, password: string) {
  return (await createVersionedPasswordHash(password, envString(c, 'PASSWORD_PEPPER'))).hash;
}

function buildEmailLayout(title: string, heading: string, intro: string, mainContent: string, actionUrl: string, actionText: string) {
  const safeUrl = escapeHtml(actionUrl);
  return `<!doctype html>
<html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#f6f7f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#111827;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f7f9;padding:24px 0;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e5e7eb;">
<tr><td style="padding:24px 28px;border-bottom:1px solid #eef0f3;"><div style="font-size:20px;font-weight:700;color:#111827;">Auth Center</div><div style="font-size:13px;color:#6b7280;margin-top:4px;">Secure sign-in and account verification</div></td></tr>
<tr><td style="padding:28px;"><h1 style="margin:0 0 16px;font-size:22px;line-height:1.35;color:#111827;">${escapeHtml(heading)}</h1>
<p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#374151;">${escapeHtml(intro)}</p>${mainContent}
${actionUrl ? `<div style="margin:28px 0;"><a href="${safeUrl}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:12px 18px;border-radius:10px;">${escapeHtml(actionText)}</a></div>
<p style="margin:0 0 12px;font-size:13px;line-height:1.7;color:#6b7280;">If the button does not work, copy this link into your browser:</p>
<p style="word-break:break-all;margin:0;font-size:12px;line-height:1.6;color:#4b5563;">${safeUrl}</p>` : ''}
</td></tr>
<tr><td style="padding:18px 28px;background:#f9fafb;border-top:1px solid #eef0f3;"><p style="margin:0;font-size:12px;line-height:1.6;color:#6b7280;">If you did not request this action, ignore this message or change your password and contact an administrator.</p><p style="margin:8px 0 0;font-size:12px;line-height:1.6;color:#9ca3af;">© ${new Date().getFullYear()} Auth Center. This is an automated security email.</p></td></tr>
</table></td></tr></table></body></html>`;
}

function escapeHtml(value: string) {
  return String(value || '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] || char));
}

function renderWelcomeEmail(payload: any) {
  const username = escapeHtml(String(payload.username || 'there'));
  const email = escapeHtml(String(payload.email || ''));
  const actionUrl = escapeHtml(String(payload.action_url || ''));
  const year = new Date().getFullYear();
  const subject = 'Welcome to Auth Center';
  const html = `<!doctype html>
<html>
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${subject}</title></head>
<body style="margin:0;padding:0;background:#f3f6fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#172033;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f6fa;padding:28px 12px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;overflow:hidden;border:1px solid #dce5f0;border-radius:18px;background:#ffffff;box-shadow:0 14px 40px rgba(34,74,120,.08);">
<tr><td style="padding:24px 28px;border-bottom:1px solid #e8eef5;">
<div style="font-size:20px;font-weight:750;color:#172033;">Auth Center</div>
<div style="margin-top:4px;font-size:13px;color:#748196;">Secure identity for every application</div>
</td></tr>
<tr><td style="padding:32px 28px;">
<div style="width:64px;height:64px;margin:0 auto 20px;border-radius:50%;background:#eaf8f0;color:#18a058;font-size:34px;font-weight:800;line-height:64px;text-align:center;">&#10003;</div>
<h1 style="margin:0;text-align:center;font-size:25px;line-height:1.35;color:#172033;">Your email is verified</h1>
<p style="margin:14px 0 22px;text-align:center;font-size:15px;line-height:1.7;color:#536176;">Welcome, ${username}. Your Auth Center account is active and ready to use.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;border:1px solid #e6edf5;border-radius:12px;background:#f8fafc;">
<tr><td style="padding:13px 16px;font-size:13px;color:#748196;">Account</td><td align="right" style="padding:13px 16px;font-size:14px;font-weight:650;color:#172033;">${username}</td></tr>
<tr><td style="padding:13px 16px;border-top:1px solid #e6edf5;font-size:13px;color:#748196;">Verified email</td><td align="right" style="padding:13px 16px;border-top:1px solid #e6edf5;font-size:14px;font-weight:650;color:#172033;word-break:break-all;">${email}</td></tr>
</table>
<div style="text-align:center;"><a href="${actionUrl}" style="display:inline-block;border-radius:10px;background:#1677ff;padding:12px 22px;color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;">Sign in to Auth Center</a></div>
<p style="margin:22px 0 0;text-align:center;font-size:12px;line-height:1.65;color:#8a96a8;">Keep your account secure and never share sign-in codes or recovery links.</p>
</td></tr>
<tr><td style="padding:18px 28px;border-top:1px solid #e8eef5;background:#f8fafc;font-size:12px;line-height:1.6;color:#8a96a8;">&copy; ${year} Auth Center. This is an automated account email.</td></tr>
</table>
</td></tr></table>
</body></html>`;
  return {
    subject,
    html,
    text: `Welcome, ${String(payload.username || 'there')}.\n\nYour email ${String(payload.email || '')} is verified and your Auth Center account is active.\n\nSign in: ${String(payload.action_url || '')}\n\nNever share sign-in codes or recovery links.`,
  };
}

function renderRegisterInviteEmail(payload: any) {
  const email = escapeHtml(String(payload.email || ''));
  const registerCode = escapeHtml(String(payload.register_code || ''));
  const actionUrl = escapeHtml(String(payload.action_url || ''));
  const expiresAt = escapeHtml(String(payload.expires_at_display || ''));
  const year = new Date().getFullYear();
  const subject = "You're invited to Auth Center";
  const html = `<!doctype html>
<html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>${subject}</title></head>
<body style="margin:0;padding:0;background:#eef4fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#152033;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef4fb;padding:28px 12px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;overflow:hidden;border:1px solid #d8e4f2;border-radius:20px;background:#ffffff;box-shadow:0 18px 50px rgba(31,78,133,.12);">
<tr><td style="padding:30px 32px;background:#1268e8;color:#ffffff;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td><div style="font-size:13px;font-weight:700;letter-spacing:1.8px;text-transform:uppercase;opacity:.78;">Auth Center Invitation</div><div style="margin-top:12px;font-size:30px;font-weight:800;line-height:1.18;">A place has been reserved for you.</div></td>
<td width="72" align="right"><div style="width:58px;height:58px;border:1px solid rgba(255,255,255,.45);border-radius:18px;background:rgba(255,255,255,.14);font-size:26px;font-weight:800;line-height:58px;text-align:center;">A</div></td>
</tr></table>
</td></tr>
<tr><td style="padding:32px;">
<p style="margin:0 0 22px;font-size:16px;line-height:1.75;color:#44546a;">You have been invited to create an Auth Center account. Your email and registration code are already secured for this invitation.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="overflow:hidden;border:1px solid #dce7f4;border-radius:14px;background:#f7faff;">
<tr><td style="padding:14px 16px;font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#7a899e;">Invited email</td><td align="right" style="padding:14px 16px;font-size:14px;font-weight:700;color:#152033;word-break:break-all;">${email}</td></tr>
<tr><td style="padding:14px 16px;border-top:1px solid #e2ebf5;font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#7a899e;">Register code</td><td align="right" style="padding:14px 16px;border-top:1px solid #e2ebf5;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:13px;font-weight:700;color:#1268e8;word-break:break-all;">${registerCode}</td></tr>
</table>
<div style="margin:24px 0;padding:14px 16px;border-left:4px solid #1268e8;border-radius:8px;background:#edf5ff;font-size:14px;line-height:1.65;color:#33455c;"><strong>Valid for 7 days.</strong><br />Expires at ${expiresAt}. If registration is not completed by then, the code is automatically released.</div>
<div style="text-align:center;"><a href="${actionUrl}" style="display:inline-block;border-radius:11px;background:#1268e8;padding:13px 24px;color:#ffffff;font-size:15px;font-weight:750;text-decoration:none;box-shadow:0 8px 20px rgba(18,104,232,.22);">Accept invitation</a></div>
<p style="margin:24px 0 8px;font-size:12px;line-height:1.65;color:#7a899e;">If the button does not open, use this private link:</p>
<p style="margin:0;word-break:break-all;font-size:12px;line-height:1.6;color:#53647b;">${actionUrl}</p>
</td></tr>
<tr><td style="padding:18px 32px;border-top:1px solid #e3ebf4;background:#f8fafc;font-size:12px;line-height:1.65;color:#8290a3;">This invitation is tied to ${email}. Do not forward it. &copy; ${year} Auth Center.</td></tr>
</table></td></tr></table>
</body></html>`;
  return {
    subject,
    html,
    text: `You're invited to Auth Center.\n\nThis invitation is reserved for ${String(payload.email || '')}.\nRegister code: ${String(payload.register_code || '')}\n\nValid for 7 days and expires at ${String(payload.expires_at_display || '')}. The code is released if registration is not completed by then.\n\nAccept invitation: ${String(payload.action_url || '')}\n\nDo not forward this private link.`,
  };
}

function renderEmail(templateName: string, payload: any) {
  if (templateName === 'register_invite') return renderRegisterInviteEmail(payload);
  if (templateName === 'welcome') return renderWelcomeEmail(payload);

  const appUrl = String(payload.action_url || '');
  const expire = String(payload.expire_minutes || VERIFY_TOKEN_MINUTES);
  const username = String(payload.username || payload.username_or_email || 'there');
  const security = '\n\nIf you did not request this action, ignore this message or change your password and contact an administrator.';

  if (templateName === 'mfa_email_otp') {
    const code = String(payload.code || '');
    const title = 'Your verification code - Auth Center';
    const intro = `Use this code to finish signing in. It expires in ${expire} minutes and can be used once.`;
    const html = buildEmailLayout(title, 'Your verification code', intro, `<div style="font-size:32px;font-weight:800;letter-spacing:6px;background:#f3f4f6;border-radius:12px;padding:16px;text-align:center;margin:20px 0;">${escapeHtml(code)}</div>`, '', '');
    return { subject: title, html, text: `Your verification code is: ${code}

It expires in ${expire} minutes and can be used once. Never share it.${security}` };
  }

  if (templateName === 'verify_code') {
    const code = String(payload.code || '');
    const title = 'Your verification code - Auth Center';
    const intro = `Use this code to confirm it's you before changing your security settings. It expires in ${expire} minutes and can be used once.`;
    const html = buildEmailLayout(title, 'Confirm it’s you', intro, `<div style="font-size:32px;font-weight:800;letter-spacing:6px;background:#f3f4f6;border-radius:12px;padding:16px;text-align:center;margin:20px 0;">${escapeHtml(code)}</div>`, '', '');
    return { subject: title, html, text: `Your verification code is: ${code}\n\nUse it to confirm it's you before changing your security settings. It expires in ${expire} minutes and can be used once. Never share it.${security}` };
  }

  if (templateName === 'security_alert' || templateName === 'admin_risk_alert') {
    // Red for critical, orange for warnings. The risk score itself is never included.
    const critical = templateName === 'admin_risk_alert' || payload.severity === 'critical';
    const tone = critical ? { bar: '#dc2626', bg: '#fef2f2', text: '#991b1b', label: 'Critical security alert' } : { bar: '#ea580c', bg: '#fff7ed', text: '#9a3412', label: 'Security warning' };
    const title = templateName === 'admin_risk_alert' ? `High-risk activity: ${String(payload.username || 'an account')}` : String(payload.title || 'Security alert').slice(0, 120);
    const body = templateName === 'admin_risk_alert'
      ? `The account ${String(payload.username || '')} had ${String(payload.event || 'activity')} assessed as high risk. Review it in the administrator console and decide whether to pause account functions.`
      : `Hello ${username}, ${String(payload.body || '')}`;
    const banner = `<div style="margin:0 0 20px;padding:12px 14px;border-left:4px solid ${tone.bar};background:${tone.bg};border-radius:8px;color:${tone.text};font-size:13px;font-weight:700;letter-spacing:.02em;text-transform:uppercase;">${tone.label}</div>`;
    const action = templateName === 'admin_risk_alert' ? 'Review in the console' : 'Review your account';
    const html = buildEmailLayout(`${title} - Auth Center`, title, body, '', appUrl, action).replace('<h1 ', banner + '<h1 ');
    return { subject: `${critical ? '[Critical] ' : '[Warning] '}${title} - Auth Center`, html, text: `${tone.label}\n\n${body}\n\n${appUrl ? `${action}: ${appUrl}` : ''}${security}` };
  }

  if (templateName === 'login_otp') {
    const code = String(payload.code || '');
    const title = 'Your sign-in code - Auth Center';
    const intro = `Hello ${username}, Your sign-in code expires in ${expire} minutes. Keep it private.`;
    const html = buildEmailLayout(title, 'Your sign-in code', intro, `<div style="font-size:32px;font-weight:800;letter-spacing:6px;background:#f3f4f6;border-radius:12px;padding:16px;text-align:center;margin:20px 0;">${escapeHtml(code)}</div>`, '', '');
    return { subject: title, html, text: `Hello ${username}, \n\nYour sign-in code is: ${code}\n\nThe code expires in ${expire} minutes. Keep it private.${security}` };
  }

  const templates: Record<string, { subject: string; heading: string; intro: string; action: string }> = {
    verify_email: {
      subject: 'Verify your email address - Auth Center',
      heading: 'Verify your email address',
      intro: `Hello ${username}, Verify the email address for your Auth Center account using the button below. This link expires in ${expire} minutes.`,
      action: 'Verify email',
    },
    password_reset: {
      subject: 'Reset your password - Auth Center',
      heading: 'Reset your password',
      intro: `Hello ${username}, We received a password reset request. Use the button below to set a new password. This link expires in ${expire} minutes.`,
      action: 'Reset password',
    },
    email_change: {
      subject: 'Confirm your new email address - Auth Center',
      heading: 'Confirm your new email address',
      intro: `Hello ${username}, Use the button below to confirm changing your email address to ${payload.new_email || ''}. This link expires in ${expire} minutes.`,
      action: 'Confirm email',
    },
    password_changed: {
      subject: 'Your password changed - Auth Center',
      heading: 'Password changed',
      intro: `Hello ${username}, Your Auth Center password has changed. If you did not make this change, contact an administrator immediately.`,
      action: 'Review account security',
    },
    email_changed: {
      subject: 'Your email address changed - Auth Center',
      heading: 'Email address changed',
      intro: `Hello ${username}, Your Auth Center email address is now ${payload.new_email || ''}.`,
      action: 'Review account security',
    },
    new_device_login: {
      subject: 'New device sign-in - Auth Center',
      heading: 'New device sign-in',
      intro: `Hello ${username}, Someone just signed in to your account. If it was not you, change your password immediately.`,
      action: 'Review signed-in devices',
    },
    login_failures: {
      subject: 'Repeated failed sign-ins - Auth Center',
      heading: 'Repeated failed sign-ins',
      intro: `Hello ${username}, There were several failed attempts to sign in to your account. Review your account security if you do not recognize them.`,
      action: 'Review account security',
    },
    account_disabled: {
      subject: 'An administrator disabled your account - Auth Center',
      heading: 'Account disabled',
      intro: `Hello ${username}, An administrator disabled your account. Contact an administrator if you have questions.`,
      action: 'Open Auth Center',
    },
    account_enabled: {
      subject: 'Account restored - Auth Center',
      heading: 'Account restored',
      intro: `Hello ${username}, An administrator restored your account. You can use Auth Center again.`,
      action: 'Open Auth Center',
    },
    oauth_linked: {
      subject: 'New sign-in method linked - Auth Center',
      heading: 'New sign-in method linked',
      intro: `Hello ${username}, Your account was linked to ${escapeHtml(String(payload.provider || 'OAuth'))} for sign-in. Review your account security immediately if you did not make this change.`,
      action: 'Review account security',
    },
    mfa_reset_by_admin: {
      subject: 'Two-step verification was reset - Auth Center',
      heading: 'Two-step verification reset',
      intro: `Hello ${username}, An administrator reset two-step verification on your account after verifying your identity, and signed out all of your sessions. Sign in again and set up two-step verification. Contact an administrator immediately if you did not ask for this.`,
      action: 'Set up two-step verification',
    },
    sessions_revoked_by_admin: {
      subject: 'You were signed out everywhere - Auth Center',
      heading: 'Signed out of all devices',
      intro: `Hello ${username}, An administrator signed your account out of every device. Sign in again to continue. Review your account security if you do not know why.`,
      action: 'Review account security',
    },
    signed_out_everywhere: {
      subject: 'You signed out of all devices - Auth Center',
      heading: 'Signed out of all devices',
      intro: `Hello ${username}, Your account was signed out of all other devices at your request. If you did not do this, change your password immediately.`,
      action: 'Review account security',
    },
    test_email: {
      subject: 'Test message - Auth Center',
      heading: 'Test message',
      intro: 'This is a Cloudflare Email Service test from Auth Center.',
      action: 'Open Auth Center',
    },
  };
  if (templateName === 'app_notice') {
    const title = String(payload.title || 'Account notice').slice(0, 120);
    templates.app_notice = { subject: `${title} - ${String(payload.product || 'Aryuki Billing')}`, heading: title,
      intro: `Hello ${username}, ${String(payload.body || '')}`, action: String(payload.action_label || 'Open Billing') };
  }
  // Purchase confirmation and receipt from Billing. The layout escapes heading and intro; the details table is built here
  // from escaped values. Amounts and dates arrive already formatted by Billing.
  let detailsHtml = '';
  let detailsText = '';
  if (templateName === 'billing_receipt') {
    const rows = [['Item', payload.item], ['Amount paid', payload.amount], ['Date paid', payload.paid_at], ['Order number', payload.reference]]
      .filter(([, value]) => value).map(([label, value]) => [String(label), String(value).slice(0, 200)]);
    detailsHtml = `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#111827;">`
      + rows.map(([label, value]) => `<tr><td style="padding:4px 20px 4px 0;color:#6b7280;">${escapeHtml(label)}</td><td style="padding:4px 0;font-weight:600;">${escapeHtml(value)}</td></tr>`).join('')
      + `</table><p style="margin:0 0 16px;font-size:14px;line-height:1.7;color:#6b7280;">Your purchase is listed in Billing under Transactions. Keep this email for your records.</p>`;
    detailsText = rows.map(([label, value]) => `${label}: ${value}`).join('\n') + '\n\nYour purchase is listed in Billing under Transactions. Keep this email for your records.';
    const item = String(payload.item || 'your purchase').slice(0, 80);
    templates.billing_receipt = { subject: `Receipt for ${item} - Aryuki Billing`,
      heading: payload.kind === 'subscription' ? 'Subscription payment received' : 'Purchase confirmed',
      intro: `Hello ${username}, thank you. Your payment was received.`, action: String(payload.action_label || 'View receipt') };
  }
  const item = templates[templateName] || templates.new_device_login;
  // Only verification, reset and confirmation links expire; notices must not claim an expiry.
  const expires = ['verify_email', 'password_reset', 'email_change'].includes(templateName);
  const expiryHtml = expires ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.7;color:#6b7280;">Expires in ${escapeHtml(expire)} minutes. Keep the link private.</p>` : '';
  const html = buildEmailLayout(item.subject, item.heading, item.intro, detailsHtml + expiryHtml, appUrl, item.action);
  return { subject: item.subject, html, text: `${item.intro}\n\n${detailsText ? detailsText + '\n\n' : ''}${appUrl ? `${item.action}: ${appUrl}\n\n` : ''}${expires ? `Expires in ${expire} minutes.` : ''}${['app_notice', 'billing_receipt'].includes(templateName) ? '' : security}` };
}

export type EnqueueOptions = { dedupeKey?: string; senderName?: string; senderEmail?: string };
/** Sender addresses other than EMAIL_FROM that jobs may use. Each must be on a domain set up for Cloudflare Email Sending
 * and listed in the send_email binding's allowed_sender_addresses. */
export const extraSenders = new Set(['payment@billing.aryuki.com']);

/**
 * Outbox: every email is first recorded in `email_jobs`, then dispatched through the delivery queue (or directly when
 * no queue is bound). Suppressed or undeliverable recipients are recorded as `suppressed` and never contacted.
 */
export async function enqueueEmail(c: Ctx, toEmail: string, templateName: string, payload: Record<string, unknown>, subjectOverride = '', options: EnqueueOptions = {}) {
  const rendered = renderEmail(templateName, payload);
  const id = crypto.randomUUID();
  const suppressed = await isSuppressed(c.env, toEmail);
  const sealed = suppressed ? '{}' : await sealEmailJob(emailJobSecret(c), id, payload);
  const result = await c.env.DB.prepare(`
    INSERT INTO email_jobs (id, to_email, subject, template_name, payload, status, attempts, created_at, last_error, dedupe_key, sender_name, sender_email)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
  `).bind(id, toEmail, subjectOverride || rendered.subject, templateName, sealed, suppressed ? 'suppressed' : 'pending', nowIso(),
    suppressed ? 'RECIPIENT_SUPPRESSED' : null, options.dedupeKey ?? null, options.senderName ?? null,
    options.senderEmail && extraSenders.has(options.senderEmail) ? options.senderEmail : null).run();
  if (!result.meta?.changes && options.dedupeKey) {
    const existing = await c.env.DB.prepare('SELECT id FROM email_jobs WHERE dedupe_key = ?').bind(options.dedupeKey).first();
    return String(existing?.id ?? id);
  }
  if (!suppressed) await dispatchEmailJob(c.env, id, c.executionCtx);
  return id;
}

/** Hand a pending job to the delivery queue; without a queue binding, send in the background of this request. */
export async function dispatchEmailJob(env: any, jobId: string, executionCtx?: any) {
  if (env.EMAIL_QUEUE?.send) {
    try {
      await env.EMAIL_QUEUE.send({ job_id: jobId });
      await env.DB.prepare('UPDATE email_jobs SET dispatched_at = ? WHERE id = ?').bind(nowIso(), jobId).run();
      return;
    } catch { /* The cron sweep dispatches it later. */ }
  }
  const run = sendEmailJob({ env } as unknown as Ctx, jobId);
  if (executionCtx?.waitUntil) executionCtx.waitUntil(run); else await run;
}

/** Queue consumer: one job per message. Thrown errors make the queue retry and finally dead-letter the message. */
export async function consumeEmailQueue(batch: any, env: any) {
  const deadLetter = String(batch.queue || '').endsWith('-dlq');
  for (const message of batch.messages) {
    const jobId = typeof message.body?.job_id === 'string' ? message.body.job_id : '';
    if (!jobId) { message.ack(); continue; }
    if (deadLetter) {
      await env.DB.prepare(`UPDATE email_jobs SET status = 'dead_letter', dead_lettered_at = ?, payload = '{}',
        last_error = COALESCE(last_error, 'EMAIL_QUEUE_EXHAUSTED') WHERE id = ? AND status IN ('pending','sending')`).bind(nowIso(), jobId).run();
      message.ack();
      continue;
    }
    await sendEmailJob({ env } as unknown as Ctx, jobId);
    message.ack();
  }
}

/**
 * Cron sweep: re-dispatches pending jobs that are due (first dispatch lost, or a rate-limit backoff elapsed), parks
 * jobs that used all attempts in the dead-letter state, and expires undelivered jobs after 24 hours. Jobs stuck in
 * 'sending' may already have been delivered, so they become delivery_unknown instead of being re-sent.
 */
export async function retryPendingEmailJobs(env: any, limit = 20) {
  const now = nowIso();
  await env.DB.prepare(`UPDATE email_jobs SET status = 'delivery_unknown', last_error = 'EMAIL_DELIVERY_UNKNOWN'
    WHERE status = 'sending' AND created_at < ?`).bind(new Date(Date.now() - 15 * 60_000).toISOString()).run();
  await env.DB.prepare(`UPDATE email_jobs SET status = 'dead_letter', dead_lettered_at = ?, payload = '{}'
    WHERE status = 'pending' AND attempts >= ?`).bind(now, maxEmailAttempts).run();
  await env.DB.prepare(`UPDATE email_jobs SET status = 'expired', payload = '{}', last_error = 'EMAIL_JOB_EXPIRED'
    WHERE status = 'pending' AND created_at < ?`).bind(new Date(Date.now() - 24 * 3600_000).toISOString()).run();
  await env.DB.prepare(`UPDATE email_jobs SET status = 'pending', next_attempt_at = ? WHERE status = 'failed'
    AND last_error = 'EMAIL_BINDING_UNAVAILABLE' AND attempts < ? AND created_at > ?`)
    .bind(now, maxEmailAttempts, new Date(Date.now() - 24 * 3600_000).toISOString()).run();
  const due = await env.DB.prepare(`SELECT id FROM email_jobs WHERE status = 'pending' AND attempts < ?
    AND COALESCE(next_attempt_at, created_at) <= ? AND created_at < ? ORDER BY created_at LIMIT ?`)
    .bind(maxEmailAttempts, now, new Date(Date.now() - 60_000).toISOString(), limit).all();
  for (const job of due.results || []) await dispatchEmailJob(env, String(job.id));
  return (due.results || []).length;
}

function emailJobSecret(c: Ctx) {
  return envString(c, 'EMAIL_JOB_KEY') || (c.env.ENVIRONMENT !== 'production' ? envString(c, 'JWT_SECRET') : '');
}

const knownEmailRejections = new Set([...suppressingErrors, ...transientErrors, ...permanentErrors]);
const emailJobErrors = new Set([...knownEmailRejections, 'EMAIL_BINDING_UNAVAILABLE', 'EMAIL_DELIVERY_UNKNOWN',
  'EMAIL_JOB_EXPIRED', 'EMAIL_JOB_PAYLOAD_UNAVAILABLE', 'RECIPIENT_SUPPRESSED', 'EMAIL_QUEUE_EXHAUSTED']);

async function sendEmailJob(c: Ctx, jobId: string) {
  const job = await c.env.DB.prepare(`
    UPDATE email_jobs SET status = 'sending', attempts = attempts + 1
    WHERE id = ? AND status = 'pending' AND attempts < ? AND COALESCE(next_attempt_at, created_at) <= ?
    RETURNING to_email, subject, template_name, payload, created_at, attempts, sender_name, sender_email
  `).bind(jobId, maxEmailAttempts, nowIso()).first();
  if (!job) return;
  if (await isSuppressed(c.env, String(job.to_email))) {
    await c.env.DB.prepare("UPDATE email_jobs SET status = 'suppressed', payload = '{}', last_error = 'RECIPIENT_SUPPRESSED' WHERE id = ?").bind(jobId).run();
    return;
  }
  let payload;
  try {
    payload = await openEmailJob(emailJobSecret(c), jobId, job.payload);
  } catch {
    await c.env.DB.prepare("UPDATE email_jobs SET status = 'expired', payload = '{}', last_error = 'EMAIL_JOB_PAYLOAD_UNAVAILABLE' WHERE id = ?").bind(jobId).run();
    return;
  }
  const adapter = emailAdapter(c.env);
  if (!adapter) {
    await c.env.DB.prepare("UPDATE email_jobs SET status = 'failed', last_error = 'EMAIL_BINDING_UNAVAILABLE' WHERE id = ?").bind(jobId).run();
    return;
  }
  const rendered = renderEmail(job.template_name, payload);
  try {
    const fromEmail = job.sender_email && extraSenders.has(String(job.sender_email)) ? String(job.sender_email) : envString(c, 'EMAIL_FROM', `noreply@${EMAIL_DOMAIN}`);
    await adapter.send({
      to: job.to_email,
      from: { email: fromEmail, name: String(job.sender_name || 'Auth Center') },
      subject: job.subject || rendered.subject,
      html: rendered.html,
      text: rendered.text,
    });
  } catch (error) {
    const code = String((error as { code?: string } | undefined)?.code || '');
    if (suppressingErrors.has(code)) {
      await suppressRecipient(c.env, String(job.to_email), code, 'provider');
      await c.env.DB.prepare("UPDATE email_jobs SET status = 'suppressed', payload = '{}', last_error = ? WHERE id = ?").bind(code, jobId).run();
    } else if (transientErrors.has(code) && Number(job.attempts) < maxEmailAttempts) {
      await c.env.DB.prepare("UPDATE email_jobs SET status = 'pending', last_error = ?, next_attempt_at = ? WHERE id = ?")
        .bind(code, nextAttemptAt(Number(job.attempts)), jobId).run();
    } else if (knownEmailRejections.has(code)) {
      await c.env.DB.prepare("UPDATE email_jobs SET status = 'failed', last_error = ? WHERE id = ?").bind(code, jobId).run();
    } else {
      // Unknown outcome: the message may have been accepted, so it is never re-sent automatically.
      await c.env.DB.prepare("UPDATE email_jobs SET status = 'delivery_unknown', last_error = 'EMAIL_DELIVERY_UNKNOWN' WHERE id = ?").bind(jobId).run();
    }
    return;
  }
  await c.env.DB.prepare("UPDATE email_jobs SET status = 'sent', sent_at = ?, payload = '{}', last_error = NULL WHERE id = ?").bind(nowIso(), jobId).run();
}

async function createToken(c: Ctx, type: string, userId: string | null, email: string | null, value: string, expiresAt: string, metadata: Record<string, unknown> = {}) {
  const id = crypto.randomUUID();
  await c.env.DB.prepare(`
    INSERT INTO auth_tokens (id, user_id, email, token_hash, type, expires_at, created_at, metadata)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(id, userId, email, await hashSecret(c, value), type, expiresAt, nowIso(), JSON.stringify(metadata)).run();
  return id;
}

async function findActiveToken(c: Ctx, type: string, value: string, email?: string | null) {
  const tokenHash = await hashSecret(c, value);
  const token: any = await c.env.DB.prepare(`
    SELECT * FROM auth_tokens
    WHERE token_hash = ? AND type = ? AND used_at IS NULL
    ORDER BY created_at DESC
    LIMIT 1
  `).bind(tokenHash, type).first();
  if (!token) return null;
  if (email && token.email && token.email.toLowerCase() !== email.toLowerCase()) return null;
  if (Date.parse(token.expires_at) <= Date.now()) return null;
  return token;
}

async function consumeToken(c: Ctx, type: string, value: string, email?: string | null) {
  const token = await findActiveToken(c, type, value, email);
  if (!token) return null;
  await c.env.DB.prepare('UPDATE auth_tokens SET used_at = ? WHERE id = ?').bind(nowIso(), token.id).run();
  return token;
}

async function findUserByEmail(c: Ctx, email: string) {
  return c.env.DB.prepare('SELECT * FROM users WHERE lower(email) = ?').bind(email.toLowerCase()).first();
}

async function findUserByUuid(c: Ctx, uuid: string) {
  return c.env.DB.prepare('SELECT * FROM users WHERE uuid = ? OR id = ?').bind(uuid, uuid).first();
}

async function getUserCredential(c: Ctx, uuid: string) {
  return c.env.DB.prepare('SELECT * FROM user_credentials WHERE user_id = ?').bind(uuid).first();
}

async function createSessionAndJwt(c: Ctx, user: any, appId = 'auth-center', callback?: string) {
  const account: any = user.cookie_expiry_days ? user : await findUserByUuid(c, user.uuid || user.id);
  const session = await issueDurableSession(c, { ...user, cookie_expiry_days: account?.cookie_expiry_days }, {
    sub: user.uuid || user.id,
    uuid: user.uuid || user.id,
    user_id: user.user_id || user.id || user.uuid,
    username: user.username,
    name: user.name || user.username,
    email: user.email || null,
    email_verified: !!user.email_verified,
    role: user.role || 'user',
    status: user.status || 'active',
    auth_provider: user.auth_provider || 'email',
    avatar_url: buildAvatarUrl(c, user.uuid || user.id, user.avatar_key, user.avatar_data),
  }, appId, callback);
  await c.env.DB.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE uuid = ? OR id = ?').bind(nowIso(), nowIso(), user.uuid || user.id, user.uuid || user.id).run();
  return session;
}

async function requireAuth(c: Ctx) {
  const authHeader = c.req.header('Authorization');
  const token = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : getCookie(c, 'sso_session');
  if (!token) return null;
  try {
    const payload = await verifyJWT(token, c.env.JWT_SECRET);
    if (!await durableSessionActive(c, payload)) return null;
    const user = await findUserByUuid(c, payload.sub || payload.uuid);
    if (!user || !['active', 'pending'].includes(user.status)) return null;
    return { payload, user };
  } catch {
    return null;
  }
}

async function requireAdmin(c: Ctx) {
  const payload = await authenticateAdministrator(c);
  if (!payload) return null;
  const user = payload.sub === 'admin'
    ? { uuid:'admin', id:'admin', username:c.env.ADMIN_USERNAME || 'admin', role:'admin', status:'active' }
    : await findUserByUuid(c, payload.sub);
  return user ? { payload, user } : null;
}

async function redirectOrJson(c: Ctx, redirectUri: string | undefined, token: string, fallbackPath = '', appId?: string) {
  if (redirectUri) {
    const app: any = appId ? await c.env.DB.prepare('SELECT callback_url, allow_cn_callback, status FROM apps WHERE app_id = ?').bind(appId).first() : null;
    const resolved = app?.status === 'active' ? resolveAppCallback(app, redirectUri) : null;
    if (!resolved) return c.json({ ok: false, message: 'Invalid callback' }, 400);
    const payload = await verifyJWT(token, c.env.JWT_SECRET);
    if (payload.role !== 'admin') {
      const permission = await c.env.DB.prepare('SELECT 1 FROM user_apps WHERE uuid = ? AND app_id = ? AND COALESCE(enabled, 1) = 1').bind(payload.sub, appId).first();
      if (!permission) return c.json({ ok: false, message: 'No permission for this application' }, 403);
    }
    const url = new URL(resolved.url);
    url.searchParams.set('token', token);
    return c.json({ ok: true, token, redirect_to: url.toString() });
  }
  return c.json({ ok: true, token, ...(fallbackPath ? { redirect_to: fallbackPath } : {}) });
}

function formatInviteExpiry(iso: string) {
  const local = new Date(Date.parse(iso) + 8 * 60 * 60 * 1000);
  const date = [local.getUTCFullYear(), String(local.getUTCMonth() + 1).padStart(2, '0'), String(local.getUTCDate()).padStart(2, '0')].join('-');
  return `${date} 00:00 (UTC+8)`;
}

async function resolveRegisterInvite(c: Ctx, value: string) {
  if (!value) return null;
  await releaseExpiredRegisterInvites(c.env);
  const token: any = await findActiveToken(c, 'register_invite', value);
  if (!token?.email) return null;
  const metadata: any = safeJson(token.metadata);
  const code = String(metadata.register_code || '');
  if (!code) return null;
  const record: any = await findRegisterCode(c, code);
  if (!record
    || record.status !== 'reserved'
    || record.invite_token_id !== token.id
    || normalizeEmail(record.invited_email) !== normalizeEmail(token.email)
    || !record.invite_expires_at
    || Date.parse(record.invite_expires_at) <= Date.now()) return null;
  return { token, record, email: normalizeEmail(token.email), code };
}

export function registerEmailAuthFeature(app: Hono<any>) {
  app.get('/api/auth/registration/rules', async (c) => c.json({ ok: true, rules: await publicRegistrationRulesAsync(c) }));

  app.post('/api/auth/register/preflight', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const ip = await ipHash(c);
    if (!(await incrementCounter(c, 'register_preflight_ip_hour', ip, 3600000, 30))) {
      return c.json({ ok: false, message: 'Too many attempts. Please try later.' }, 429);
    }
    const inviteValue = String(body.invite_token || '').trim();
    const invitation = inviteValue ? await resolveRegisterInvite(c, inviteValue) : null;
    if (inviteValue && !invitation) return c.json({ ok: false, message: 'This invitation is invalid or has expired.' }, 410);
    if (!invitation && !(await externalRegistrationEnabled(c))) return c.json({ ok: false, message: 'External registration is closed.' }, 403);
    if (!invitation && !publicRegistrationRules(c).email_registration_allowed) return c.json({ ok: false, message: 'Public registration is closed.' }, 403);
    const email = invitation?.email || normalizeEmail(body.email);
    const username = String(body.username || '').trim();
    const fullName = String(body.fullname || '').trim();
    const passError = passwordProblem(String(body.password || ''));
    if (!email || !username || !fullName) return c.json({ ok: false, message: 'Please complete the required fields.' }, 400);
    if (containsAdmin(username) || containsAdmin(fullName)) return c.json({ ok: false, message: 'Username and full name cannot contain admin.' }, 400);
    if (passError) return c.json({ ok: false, message: passError }, 400);
    const domainError = assertEmailDomain(c, email);
    if (domainError) return c.json({ ok: false, message: domainError }, 400);
    const existing: any = await c.env.DB.prepare('SELECT username, email FROM users WHERE lower(username) = lower(?) OR lower(email) = ? LIMIT 1').bind(username, email).first();
    if (existing?.email && normalizeEmail(existing.email) === email) return c.json({ ok: false, message: 'Email is already in use.' }, 409);
    if (existing) return c.json({ ok: false, message: 'Username is already in use.' }, 409);
    const registerCode = invitation?.code || String(body.register_code || '').trim();
    if (registerCode && !invitation && registerCodeUnavailable(await findRegisterCode(c, registerCode))) {
      return c.json({ ok: false, message: 'Register code is invalid.' }, 400);
    }
    return c.json({ ok: true });
  });

  app.get('/api/auth/register/invite', async (c) => {
    const invitation = await resolveRegisterInvite(c, String(c.req.query('token') || ''));
    if (!invitation) return c.json({ ok: false, message: 'This invitation is invalid or has expired.' }, 410);
    const existing = await findUserByEmail(c, invitation.email || '');
    if (existing) return c.json({ ok: false, message: 'This email is already registered.' }, 409);
    return c.json({
      ok: true,
      email: invitation.email,
      register_code: invitation.code,
      expires_at: invitation.record.invite_expires_at,
      expires_at_display: formatInviteExpiry(invitation.record.invite_expires_at),
    });
  });

  app.post('/api/auth/register', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const inviteValue = String(body.invite_token || '').trim();
    const invitation = inviteValue ? await resolveRegisterInvite(c, inviteValue) : null;
    if (inviteValue && !invitation) return c.json({ ok: false, message: 'This invitation is invalid or has expired.' }, 410);
    const email = invitation?.email || normalizeEmail(body.email);
    const username = String(body.username || '').trim();
    const fullName = String(body.fullname || body.name || '').trim();
    const password = String(body.password || '');
    const confirm = String(body.confirm_password || password);
    const registerCode = invitation?.code || String(body.register_code || '').trim();
    const generic = 'If the information is valid, a verification email will be sent.';
    await logAudit(c, 'register_email_attempt', true, { email_domain: email ? emailDomain(email) : null, has_register_code: !!registerCode, invited: !!invitation });

    if (!invitation && !(await externalRegistrationEnabled(c))) {
      return c.json({ ok: false, message: 'External registration is closed.' }, 403);
    }

    const rules = publicRegistrationRules(c);
    if (!invitation && !rules.email_registration_allowed) return c.json({ ok: false, message: 'Public registration is closed.' }, 403);
    if (!email || !username || !fullName || !password || password !== confirm) return c.json({ ok: false, message: 'Please complete the required fields.' }, 400);
    if (containsAdmin(username) || containsAdmin(fullName)) return c.json({ ok: false, message: 'Username and full name cannot contain admin.' }, 400);
    const domainError = assertEmailDomain(c, email);
    if (domainError) return c.json({ ok: false, message: domainError }, 400);
    const passError = passwordProblem(password);
    if (passError) return c.json({ ok: false, message: passError }, 400);
    const human = await humanCheck(c, 'register', { token: body.turnstile_token });
    if (human) return human;

    const ipKey = await ipHash(c);
    // Account limits count created accounts only (counted just before the account is inserted), so failed attempts
    // never use them up; repeated attempts are handled by the human check above.
    const okGlobal = await counterAllows(c, 'global_registrations_day', 'global', 86400000, envInt(c, 'MAX_GLOBAL_REGISTRATIONS_PER_DAY', 100));
    const okIpHour = await counterAllows(c, 'ip_registrations_hour', ipKey, 3600000, envInt(c, 'MAX_REGISTRATIONS_PER_IP_PER_HOUR', 3));
    const okIpDay = await counterAllows(c, 'ip_registrations_day', ipKey, 86400000, envInt(c, 'MAX_REGISTRATIONS_PER_IP_PER_DAY', 5));
    const okEmailAttempts = await incrementCounter(c, 'email_register_attempts_hour', email, 3600000, envInt(c, 'MAX_REGISTER_ATTEMPTS_PER_EMAIL_PER_HOUR', 5));
    const okUsernameAttempts = await incrementCounter(c, 'username_register_attempts_hour', username.toLowerCase(), 3600000, envInt(c, 'MAX_REGISTER_ATTEMPTS_PER_USERNAME_PER_HOUR', 5));
    if (!okGlobal || !okIpHour || !okIpDay) return c.json({ ok: false, code: 'registration_limit', message: 'Too many accounts were created from this network recently. Try again in an hour.' }, 429);
    if (!okEmailAttempts || !okUsernameAttempts) return c.json({ ok: false, code: 'registration_attempts', message: 'Too many attempts for this email address or username. Try again in an hour.' }, 429);

    const existing: any = await c.env.DB.prepare(
      'SELECT uuid, username, email FROM users WHERE lower(username) = lower(?) OR lower(email) = ? LIMIT 1'
    ).bind(username, email).first();
    if (existing?.email && normalizeEmail(existing.email) === email) {
      return c.json({ ok: false, message: 'Email is already in use.' }, 409);
    }
    if (existing) return c.json({ ok: false, message: 'Username is already in use.' }, 409);

    let config = await defaultRegistrationConfig(c);
    let role = 'user';
    let codeRecord: any = null;
    // Gift codes are redeemed in Billing after signing in; a register code only creates an account.
    if (registerCode) {
      codeRecord = invitation?.record || await findRegisterCode(c, registerCode);
      if (!invitation && registerCodeUnavailable(codeRecord)) return c.json({ ok: false, message: 'Register code is invalid.' }, 400);
      config = normalizePermissionConfig(safeJson(codeRecord.config_json));
      role = ['admin', 'moderator', 'user'].includes(codeRecord.role) ? codeRecord.role : 'user';
    }

    await countAccountCreation(c, ipKey);
    const uuid = crypto.randomUUID();
    let codeUseId = '';
    try {
      const passwordHash = await createPasswordHash(c, password);
      const createUser = c.env.DB.prepare(`
        INSERT INTO users (id, uuid, username, name, email, email_verified, role, status, auth_provider, password_hash, password_salt, password_plain, cookie_expiry_days, birthday, avatar_data, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', NULL, ?, ?, ?, ?, ?)
      `).bind(
        uuid,
        uuid,
        username,
        fullName,
        email,
        invitation ? 1 : 0,
        role,
        invitation ? 'active' : 'pending',
        codeRecord ? 'code' : 'email',
        passwordHash,
        config.cookie_expiry_days || 7,
        body.birthday || null,
        typeof body.avatar_data === 'string' && body.avatar_data.startsWith('data:image/') ? body.avatar_data : null,
        nowIso(),
        nowIso()
      );
      const createCredential = c.env.DB.prepare(`
        INSERT INTO user_credentials (user_id, password_hash, password_algo, password_updated_at)
        VALUES (?, ?, 'pbkdf2-sha256', ?)
      `).bind(uuid, passwordHash, nowIso());
      await c.env.DB.batch([createUser, createCredential]);
      await applyPermissionConfig(c, uuid, config, false);

      if (codeRecord) {
        codeUseId = await claimRegisterCode(c, codeRecord, uuid, username, invitation?.token.id || null);
        await logAudit(c, 'register_code_success', true, { code_id: codeRecord.id || codeRecord.code, role }, uuid);
      }

      if (invitation) {
        const session = await createSessionAndJwt(c, {
          uuid,
          id: uuid,
          username,
          name: fullName,
          email,
          email_verified: 1,
          role,
          status: 'active',
          auth_provider: 'code',
        }, 'auth-center');
        await enqueueEmail(c, email, 'welcome', {
          username,
          email,
          action_url: `${getPublicBaseUrl(c)}/login`,
        });
        await c.env.DB.batch([
          c.env.DB.prepare('UPDATE auth_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL').bind(nowIso(), invitation.token.id),
          c.env.DB.prepare('UPDATE register_codes SET invite_token_id = NULL WHERE (id = ? OR code = ?) AND used_by_uuid = ?')
            .bind(codeRecord.id, codeRecord.code, uuid),
        ]);
        await logAudit(c, 'email_verify_success', true, { method: 'register_invite' }, uuid);
        await logAudit(c, 'register_email_success', true, { email_domain: emailDomain(email), has_register_code: true, invited: true }, uuid);
        await recordExternalRegistration(c, uuid);
        return redirectOrJson(c, body.redirect_uri, session.token, role === 'admin' ? '/dash' : '/user', body.app_id);
      }

      const token = crypto.randomUUID() + crypto.randomUUID();
      await createToken(c, 'email_verify', uuid, email, token, addMinutes(VERIFY_TOKEN_MINUTES));
      await enqueueEmail(c, email, 'verify_email', {
        username,
        action_url: `${getPublicBaseUrl(c)}/api/auth/email/verify?token=${encodeURIComponent(token)}`,
        expire_minutes: VERIFY_TOKEN_MINUTES,
      });
      await logAudit(c, 'register_email_success', true, { email_domain: emailDomain(email), has_register_code: !!registerCode }, uuid);
      await recordExternalRegistration(c, uuid);
      await logAudit(c, 'email_verify_sent', true, { email }, uuid);
      return c.json({ ok: true, message: generic });
    } catch (error: any) {
      if (invitation) {
        if (codeUseId) await releaseRegisterCodeClaim(c, codeRecord, uuid, codeUseId, invitation.token.id).catch(() => null);
        await c.env.DB.batch([
          c.env.DB.prepare('DELETE FROM auth_sessions WHERE user_id = ?').bind(uuid),
          c.env.DB.prepare('DELETE FROM user_sessions WHERE uuid = ?').bind(uuid),
          c.env.DB.prepare('DELETE FROM user_credentials WHERE user_id = ?').bind(uuid),
          c.env.DB.prepare('DELETE FROM user_apps WHERE uuid = ?').bind(uuid),
          c.env.DB.prepare('DELETE FROM users WHERE uuid = ?').bind(uuid),
        ]).catch(() => null);
      } else {
        await deletePendingRegistration(c.env, uuid).catch(() => null);
      }
      const reason = String(error?.message || error);
      await logAudit(c, 'register_email_failed', false, { reason: reason.slice(0, 240), email_domain: emailDomain(email) });
      if (/UNIQUE constraint failed:\s*users\.email/i.test(reason)) {
        return c.json({ ok: false, message: 'Email is already in use.' }, 409);
      }
      if (/UNIQUE constraint failed:\s*users\.username/i.test(reason)) {
        return c.json({ ok: false, message: 'Username is already in use.' }, 409);
      }
      return c.json({ ok: false, message: 'Registration failed. Please try again later.' }, 500);
    }
  });

  app.post('/api/auth/register/email', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const email = normalizeEmail(body.email);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const confirm = String(body.confirm_password || '');
    const generic = 'If the details are valid, check your email for a verification link.';
    await logAudit(c, 'register_email_attempt', true, { email_domain: email ? emailDomain(email) : null });
    const rules = publicRegistrationRules(c);
    if (!rules.email_registration_allowed || !(await externalRegistrationEnabled(c))) return c.json({ ok: false, message: rules.mode === 'invite_only' ? 'Registration requires an invitation code.' : 'Public registration is currently closed.' }, 403);
    if (!email || !username || !password || password !== confirm) return c.json({ ok: true, message: generic });
    if (containsAdmin(username)) return c.json({ ok: false, message: 'Username cannot contain admin.' }, 400);
    const domainError = assertEmailDomain(c, email);
    if (domainError) return c.json({ ok: false, message: domainError }, 400);
    const passError = passwordProblem(password);
    if (passError) return c.json({ ok: false, message: passError }, 400);
    const human = await humanCheck(c, 'register_email', { token: body.turnstile_token });
    if (human) return human;
    const ipKey = await ipHash(c);
    // Account limits count created accounts only (counted just before the account is inserted), so failed attempts
    // never use them up; repeated attempts are handled by the human check above.
    const okGlobal = await counterAllows(c, 'global_registrations_day', 'global', 86400000, envInt(c, 'MAX_GLOBAL_REGISTRATIONS_PER_DAY', 100));
    const okIpHour = await counterAllows(c, 'ip_registrations_hour', ipKey, 3600000, envInt(c, 'MAX_REGISTRATIONS_PER_IP_PER_HOUR', 3));
    const okIpDay = await counterAllows(c, 'ip_registrations_day', ipKey, 86400000, envInt(c, 'MAX_REGISTRATIONS_PER_IP_PER_DAY', 5));
    const okEmailAttempts = await incrementCounter(c, 'email_register_attempts_hour', email, 3600000, envInt(c, 'MAX_REGISTER_ATTEMPTS_PER_EMAIL_PER_HOUR', 5));
    const okUsernameAttempts = await incrementCounter(c, 'username_register_attempts_hour', username.toLowerCase(), 3600000, envInt(c, 'MAX_REGISTER_ATTEMPTS_PER_USERNAME_PER_HOUR', 5));
    if (!okGlobal || !okIpHour || !okIpDay) return c.json({ ok: false, code: 'registration_limit', message: 'Too many accounts were created from this network recently. Try again in an hour.' }, 429);
    if (!okEmailAttempts || !okUsernameAttempts) return c.json({ ok: false, code: 'registration_attempts', message: 'Too many attempts for this email address or username. Try again in an hour.' }, 429);
    const existing: any = await c.env.DB.prepare('SELECT uuid FROM users WHERE username = ? OR lower(email) = ?').bind(username, email).first();
    if (existing) return c.json({ ok: true, message: generic });
    await countAccountCreation(c, ipKey);
    const uuid = crypto.randomUUID();
    const passwordHash = await createPasswordHash(c, password);
    await c.env.DB.prepare(`
      INSERT INTO users (id, uuid, username, name, email, email_verified, role, status, auth_provider, password_hash, password_salt, password_plain, cookie_expiry_days, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 0, 'user', 'pending', 'email', ?, '', NULL, 7, ?, ?)
    `).bind(uuid, uuid, username, username, email, passwordHash, nowIso(), nowIso()).run();
    await c.env.DB.prepare(`
      INSERT INTO user_credentials (user_id, password_hash, password_algo, password_updated_at)
      VALUES (?, ?, 'pbkdf2-sha256', ?)
    `).bind(uuid, passwordHash, nowIso()).run();
    await applyPermissionConfig(c, uuid, await defaultRegistrationConfig(c));
    const token = crypto.randomUUID() + crypto.randomUUID();
    await createToken(c, 'email_verify', uuid, email, token, addMinutes(VERIFY_TOKEN_MINUTES));
    await enqueueEmail(c, email, 'verify_email', {
      username,
      action_url: `${getPublicBaseUrl(c)}/api/auth/email/verify?token=${encodeURIComponent(token)}`,
      expire_minutes: VERIFY_TOKEN_MINUTES,
    });
    await logAudit(c, 'register_email_success', true, { email_domain: emailDomain(email) }, uuid);
    await recordExternalRegistration(c, uuid);
    await logAudit(c, 'email_verify_sent', true, { email }, uuid);
    return c.json({ ok: true, message: generic });
  });

  app.post('/api/auth/register/code', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const confirm = String(body.confirm_password || '');
    const registerCode = String(body.register_code || '').trim();
    await logAudit(c, 'register_code_attempt', true, { username });
    const rules = publicRegistrationRules(c);
    if (!rules.invite_registration_allowed) return c.json({ ok: false, message: 'Invitation-code registration is currently closed.' }, 403);
    if (!username || !password || password !== confirm || !registerCode) return c.json({ ok: false, message: 'Complete all registration fields.' }, 400);
    const passError = passwordProblem(password);
    if (passError) return c.json({ ok: false, message: passError }, 400);
    const human = await humanCheck(c, 'register_code', { token: body.turnstile_token });
    if (human) return human;
    const existing: any = await c.env.DB.prepare('SELECT uuid FROM users WHERE username = ?').bind(username).first();
    if (existing) return c.json({ ok: false, message: 'That username is unavailable.' }, 409);
    const record: any = await findRegisterCode(c, registerCode);
    if (registerCodeUnavailable(record)) return c.json({ ok: false, message: 'Register code is unavailable.' }, 403);
    const uuid = crypto.randomUUID();
    const passwordHash = await createPasswordHash(c, password);
    const role = ['admin', 'moderator', 'user'].includes(record.role) ? record.role : 'user';
    await c.env.DB.prepare(`
      INSERT INTO users (id, uuid, username, name, email, email_verified, role, status, auth_provider, password_hash, password_salt, password_plain, cookie_expiry_days, created_at, updated_at)
      VALUES (?, ?, ?, ?, NULL, 0, ?, 'active', 'code', ?, '', NULL, 7, ?, ?)
    `).bind(uuid, uuid, username, username, role, passwordHash, nowIso(), nowIso()).run();
    await c.env.DB.prepare(`
      INSERT INTO user_credentials (user_id, password_hash, password_algo, password_updated_at)
      VALUES (?, ?, 'pbkdf2-sha256', ?)
    `).bind(uuid, passwordHash, nowIso()).run();
    try {
      await claimRegisterCode(c, record, uuid, username);
    } catch {
      await c.env.DB.batch([
        c.env.DB.prepare('DELETE FROM user_credentials WHERE user_id = ?').bind(uuid),
        c.env.DB.prepare('DELETE FROM users WHERE uuid = ?').bind(uuid),
      ]);
      return c.json({ ok: false, message: 'Register code is unavailable.' }, 409);
    }
    await logAudit(c, 'register_code_success', true, { code_id: record.id || record.code, role }, uuid);
    const { token } = await createSessionAndJwt(c, { uuid, username, name: username, role, status: 'active', auth_provider: 'code', email: null, email_verified: 0 }, 'auth-center');
    return c.json({ ok: true, message: 'Registration successful.', token });
  });

  app.get('/api/auth/email/verify', async (c) => {
    const token = c.req.query('token') || '';
    const record = await consumeToken(c, 'email_verify', token);
    if (!record) {
      await logAudit(c, 'email_verify_failed', false, {});
      return c.redirect('/verify-email?status=failed');
    }
    const verified: any = await c.env.DB.prepare(`
      UPDATE users SET email_verified = 1, status = 'active', updated_at = ?
      WHERE (uuid = ? OR id = ?) AND COALESCE(email_verified, 0) = 0
    `).bind(nowIso(), record.user_id, record.user_id).run();
    const user: any = await findUserByUuid(c, record.user_id);
    if (verified?.meta?.changes && user?.email) {
      await enqueueEmail(c, user.email, 'welcome', {
        username: user.username,
        email: user.email,
        action_url: `${getPublicBaseUrl(c)}/login`,
      });
    }
    await logAudit(c, 'email_verify_success', true, {}, record.user_id);
    return c.redirect('/verify-email?status=success');
  });

  app.post('/api/auth/email/verify/resend', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const email = normalizeEmail(body.email);
    const message = 'If this address needs verification, we will send an email.';
    const human = await humanCheck(c, 'verify_resend', { token: body.turnstile_token });
    if (human) return human;
    if (email) {
      const ok = await incrementCounter(c, 'verify_email_day', email, 86400000, envInt(c, 'MAX_VERIFY_EMAILS_PER_EMAIL_PER_DAY', 3));
      if (!ok) return c.json({ ok: true, message });
      const user: any = await findUserByEmail(c, email);
      if (user && !user.email_verified) {
        const token = crypto.randomUUID() + crypto.randomUUID();
        await createToken(c, 'email_verify', user.uuid || user.id, email, token, addMinutes(VERIFY_TOKEN_MINUTES));
        await enqueueEmail(c, email, 'verify_email', {
          username: user.username,
          action_url: `${getPublicBaseUrl(c)}/api/auth/email/verify?token=${encodeURIComponent(token)}`,
          expire_minutes: VERIFY_TOKEN_MINUTES,
        });
        await logAudit(c, 'email_verify_sent', true, { resend: true }, user.uuid || user.id);
      }
    }
    return c.json({ ok: true, message });
  });

  app.post('/api/auth/login/email', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const identifier = String(body.email || body.identifier || body.username || '').trim();
    const email = normalizeEmail(identifier);
    const password = String(body.password || '');
    const generic = 'The email address or password is incorrect.';
    if (!identifier || !password) return c.json({ ok: false, code: 'invalid_credentials', message: generic }, 401);
    const adminEmail = normalizeEmail(c.env.ADMIN_EMAIL || '');
    const isAdminIdentifier =
      identifier.toLowerCase() === String(c.env.ADMIN_USERNAME || 'admin').toLowerCase()
      || (!!adminEmail && email === adminEmail);
    const user: any = isAdminIdentifier ? null : email
      ? await findUserByEmail(c, email)
      : await c.env.DB.prepare('SELECT * FROM users WHERE lower(username) = ? OR lower(name) = ? LIMIT 1').bind(identifier.toLowerCase(), identifier.toLowerCase()).first();
    const credential: any = user ? await getUserCredential(c, user.uuid || user.id) : null;
    // Human verification only when this network or account has failed too often, or the request looks automated.
    const human = await humanCheck(c, 'login', { token: body.turnstile_token, accountFailures: Number(credential?.failed_login_count || 0), userId: user?.uuid || null });
    if (human) return human;
    if (isAdminIdentifier && typeof password === 'string' && password.length > 0 && password === adminPassword(c)) {
      const admin = { uuid: 'admin', user_id: '0', username: c.env.ADMIN_USERNAME || 'admin', name: 'Admin', email: c.env.ADMIN_EMAIL || null,
        email_verified: !!c.env.ADMIN_EMAIL, role: 'admin', status: 'active', auth_provider: 'sso', cookie_expiry_days: Number(c.env.ADMIN_COOKIE_EXPIRY_DAYS || 7) };
      markSignInProof(c, 'password');
      const { token } = await issueDurableSession(c, admin, admin, body.app_id || 'auth-center');
      await logAudit(c, 'login_success', true, { method: 'admin_password' }, 'admin');
      return redirectOrJson(c, body.redirect_uri, token, '/dash', body.app_id);
    }
    const userId = user?.uuid || user?.id || null;
    if (!user) {
      await recordFailure(c, 'login');
      await logAudit(c, 'login_failed', false, { method: 'email' }, userId);
      return c.json({ ok: false, code: 'invalid_credentials', message: generic }, 401);
    }
    if (credential?.locked_until && Date.parse(credential.locked_until) > Date.now()) return c.json({ ok: false, code: 'account_locked', message: 'Too many failed sign-in attempts. For your security, sign-in is paused for this account for a while. Try again later or reset your password.', locked_until: credential.locked_until }, 423);
    const valid = await verifyPasswordV2(c, password, credential?.password_hash, user.password_salt, user.password_hash);
    if (!valid) {
      const failedCount = Number(credential?.failed_login_count || 0) + 1;
      const lockedUntil = failedCount >= 10 ? addMinutes(60) : failedCount >= 5 ? addMinutes(15) : null;
      await c.env.DB.prepare('UPDATE user_credentials SET failed_login_count = ?, locked_until = ? WHERE user_id = ?').bind(failedCount, lockedUntil, user.uuid || user.id).run();
      await logAudit(c, failedCount >= 5 ? 'account_locked' : 'login_failed', false, { method: 'email', failed_count: failedCount }, user.uuid || user.id);
      await recordFailure(c, 'login');
      if (failedCount >= 5) await assessRisk(c, user.uuid || user.id, null, 'signin_failed');
      return c.json({ ok: false, code: 'invalid_credentials', message: generic }, 401);
    }
    if (user.status !== 'active') {
      const message = user.status === 'paused' || user.status === 'disabled' ? 'This account is paused or disabled.' : user.status === 'pending' ? 'Please verify your email before signing in.' : 'This account is unavailable.';
      const code = user.status === 'paused' || user.status === 'disabled' ? 'account_paused' : user.status === 'pending' ? 'email_unverified' : 'account_unavailable';
      await logAudit(c, 'login_failed', false, { method: 'email', reason: user.status }, userId);
      return c.json({ ok: false, code, message }, 403);
    }
    if (email && !user.email_verified) return c.json({ ok: false, code: 'email_unverified', message: 'Please verify your email before signing in.' }, 403);
    if (body.app_id && body.app_id !== 'auth-center' && user.role !== 'admin') {
      const permission = await c.env.DB.prepare('SELECT 1 FROM user_apps WHERE uuid = ? AND app_id = ? AND COALESCE(enabled, 1) = 1').bind(user.uuid || user.id, body.app_id).first();
      if (!permission) return c.json({ ok: false, code: 'no_permission', message: 'You do not have permission to access this application.' }, 403);
    }
    await c.env.DB.prepare('UPDATE user_credentials SET failed_login_count = 0, locked_until = NULL WHERE user_id = ?').bind(user.uuid || user.id).run();
    markSignInProof(c, 'password');
    const { token } = await createSessionAndJwt(c, user, body.app_id || 'auth-center', body.redirect_uri);
    if (user.email) {
      await enqueueEmail(c, user.email, 'new_device_login', { username: user.username, action_url: `${getPublicBaseUrl(c)}/account/security`, expire_minutes: 0 });
    }
    await logAudit(c, 'login_success', true, { method: 'email' }, user.uuid || user.id);
    return redirectOrJson(c, body.redirect_uri, token, user.role === 'admin' ? '/dash' : '/user', body.app_id);
  });

  app.post('/api/auth/login/otp/send', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const email = normalizeEmail(body.email);
    const message = 'If this address can be used to sign in, we will send a code.';
    const human = await humanCheck(c, 'login_otp_send', { token: body.turnstile_token });
    if (human) return human;
    if (email) {
      const allowed = await incrementCounter(c, 'login_otp_email_minute', email, 60000, 1);
      if (!allowed) return c.json({ ok: true, message });
      const user: any = await findUserByEmail(c, email);
      if (user && user.email_verified && user.status === 'active') {
        const code = String(Math.floor(100000 + Math.random() * 900000));
        await createToken(c, 'login_otp', user.uuid || user.id, email, code, addMinutes(OTP_TOKEN_MINUTES));
        await enqueueEmail(c, email, 'login_otp', { username_or_email: user.username || email, code, expire_minutes: OTP_TOKEN_MINUTES });
        await logAudit(c, 'login_otp_sent', true, {}, user.uuid || user.id);
      }
    }
    return c.json({ ok: true, message });
  });

  app.post('/api/auth/login/otp/verify', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const email = normalizeEmail(body.email);
    const code = String(body.code || '').trim();
    const generic = 'The code is invalid or has expired.';
    if (!email || !/^\d{6}$/.test(code)) return c.json({ ok: false, message: generic }, 401);
    const token = await consumeToken(c, 'login_otp', code, email);
    if (!token) return c.json({ ok: false, message: generic }, 401);
    const user: any = await findUserByUuid(c, token.user_id);
    if (!user) return c.json({ ok: false, message: generic }, 401);
    if (user.status !== 'active') return c.json({ ok: false, message: user.status === 'paused' || user.status === 'disabled' ? 'This account is paused or disabled.' : 'This account is unavailable.' }, 403);
    if (!user.email_verified) return c.json({ ok: false, message: 'Please verify your email before signing in.' }, 403);
    if (body.app_id && body.app_id !== 'auth-center' && user.role !== 'admin') {
      const permission = await c.env.DB.prepare('SELECT 1 FROM user_apps WHERE uuid = ? AND app_id = ? AND COALESCE(enabled, 1) = 1').bind(user.uuid || user.id, body.app_id).first();
      if (!permission) return c.json({ ok: false, message: 'You do not have permission to access this application.' }, 403);
    }
    markSignInProof(c, 'email_code');
    const session = await createSessionAndJwt(c, user, body.app_id || 'auth-center', body.redirect_uri);
    await logAudit(c, 'login_otp_success', true, {}, user.uuid || user.id);
    return redirectOrJson(c, body.redirect_uri, session.token, user.role === 'admin' ? '/dash' : '/user', body.app_id);
  });

  app.post('/api/auth/password/forgot', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const email = normalizeEmail(body.email);
    const message = 'If an account uses this address, we will send a password reset email.';
    const human = await humanCheck(c, 'password_forgot', { token: body.turnstile_token });
    if (human) return human;
    await logAudit(c, 'password_reset_requested', true, { email_domain: email ? emailDomain(email) : null });
    if (email) {
      const user: any = await findUserByEmail(c, email);
      if (user) {
        const token = crypto.randomUUID() + crypto.randomUUID();
        await createToken(c, 'password_reset', user.uuid || user.id, email, token, addMinutes(RESET_TOKEN_MINUTES));
        await enqueueEmail(c, email, 'password_reset', {
          username: user.username,
          action_url: `${getPublicBaseUrl(c)}/reset-password?token=${encodeURIComponent(token)}`,
          expire_minutes: RESET_TOKEN_MINUTES,
        });
      }
    }
    return c.json({ ok: true, message });
  });

  app.post('/api/auth/password/reset', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const password = String(body.new_password || '');
    const confirm = String(body.confirm_password || '');
    const passError = passwordProblem(password);
    if (!body.token || password !== confirm || passError) return c.json({ ok: false, message: passError || 'Enter the same new password in both fields.' }, 400);
    const token = await consumeToken(c, 'password_reset', String(body.token));
    if (!token) return c.json({ ok: false, message: 'The password reset link is invalid or has expired.' }, 400);
    const hash = await createPasswordHash(c, password);
    await c.env.DB.prepare(`
      INSERT INTO user_credentials (user_id, password_hash, password_algo, password_updated_at, failed_login_count, locked_until)
      VALUES (?, ?, 'pbkdf2-sha256', ?, 0, NULL)
      ON CONFLICT(user_id) DO UPDATE SET
        password_hash = excluded.password_hash,
        password_algo = excluded.password_algo,
        password_updated_at = excluded.password_updated_at,
        failed_login_count = 0,
        locked_until = NULL
    `).bind(token.user_id, hash, nowIso()).run();
    await c.env.DB.prepare('UPDATE users SET password_hash = ?, password_salt = "", password_plain = NULL, updated_at = ? WHERE uuid = ? OR id = ?').bind(hash, nowIso(), token.user_id, token.user_id).run();
    await c.env.DB.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(nowIso(), token.user_id).run();
    const user: any = await findUserByUuid(c, token.user_id);
    if (user?.email) await enqueueEmail(c, user.email, 'password_changed', { username: user.username, action_url: `${getPublicBaseUrl(c)}/account/security`, expire_minutes: 0 });
    await logAudit(c, 'password_reset_success', true, {}, token.user_id);
    await import('./v2/mcp/extras').then(m => m.revokeUserMcpGrants(c.env, token.user_id, 'password_reset')).catch(() => 0);
    return c.json({ ok: true, message: 'Your password was reset. Sign in again.' });
  });

  app.get('/api/account/me', async (c) => {
    const active = await requireAuth(c);
    if (!active) return c.json({ error: 'Authentication required' }, 401);
    const user = active.user;
    const credential = await getUserCredential(c, user.uuid || user.id);
    return c.json({ ok: true, user: {
      id: user.uuid || user.id,
      username: user.username,
      name: user.name || user.username,
      email: user.email || null,
      email_verified: !!user.email_verified,
      role: user.role || 'user',
      status: user.status,
      auth_provider: user.auth_provider || 'email',
      has_password: !!credential || !['github', 'google'].includes(user.auth_provider),
      created_at: user.created_at,
      last_login_at: user.last_login_at || null,
    } });
  });

  app.post('/api/account/password/set', async (c) => {
    const active = await requireAuth(c);
    if (!active || active.user.status !== 'active') return c.json({ error: 'Authentication required' }, 401);
    const userId = active.user.uuid || active.user.id;
    if (!['github', 'google'].includes(active.user.auth_provider) || await getUserCredential(c, userId)) {
      return c.json({ ok: false, message: 'Use change password for this account.' }, 409);
    }
    const gate = await requireTrust(c, identityFromSession(active)!, 'password_add');
    if (gate) return gate;
    const body: any = await c.req.json().catch(() => ({}));
    const password = String(body.new_password || '');
    const problem = passwordProblem(password);
    if (problem || password !== body.confirm_password) return c.json({ ok: false, message: problem || 'Passwords do not match.' }, 400);
    const hash = await createPasswordHash(c, password);
    const now = nowIso();
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO user_credentials (user_id, password_hash, password_algo, password_updated_at) VALUES (?, ?, ?, ?)')
        .bind(userId, hash, 'pbkdf2-sha256', now),
      c.env.DB.prepare('UPDATE users SET password_hash = ?, password_salt = ?, password_plain = NULL, updated_at = ? WHERE uuid = ?')
        .bind(hash, '', now, userId),
    ]);
    if (active.user.email) await enqueueEmail(c, active.user.email, 'password_changed', { username: active.user.username, action_url: `${getPublicBaseUrl(c)}/account/security`, expire_minutes: 0 });
    await logAudit(c, 'password_changed', true, { method: 'oauth_password_set' }, userId);
    return c.json({ ok: true, message: 'Password added.' });
  });

  app.post('/api/account/password/change', async (c) => {
    const active = await requireAuth(c);
    if (!active) return c.json({ error: 'Authentication required' }, 401);
    const body: any = await c.req.json().catch(() => ({}));
    const oldPassword = String(body.old_password || '');
    const newPassword = String(body.new_password || '');
    const confirm = String(body.confirm_password || '');
    const passError = passwordProblem(newPassword);
    if (newPassword !== confirm || passError) return c.json({ ok: false, message: passError || 'Enter the same new password in both fields.' }, 400);
    const credential: any = await getUserCredential(c, active.user.uuid || active.user.id);
    const valid = await verifyPasswordV2(c, oldPassword, credential?.password_hash, active.user.password_salt, active.user.password_hash);
    if (!valid) return c.json({ ok: false, message: 'The current password is incorrect.' }, 403);
    const hash = await createPasswordHash(c, newPassword);
    await c.env.DB.prepare(`
      INSERT INTO user_credentials (user_id, password_hash, password_algo, password_updated_at, failed_login_count, locked_until)
      VALUES (?, ?, 'pbkdf2-sha256', ?, 0, NULL)
      ON CONFLICT(user_id) DO UPDATE SET
        password_hash = excluded.password_hash,
        password_algo = excluded.password_algo,
        password_updated_at = excluded.password_updated_at,
        failed_login_count = 0,
        locked_until = NULL
    `).bind(active.user.uuid || active.user.id, hash, nowIso()).run();
    await c.env.DB.prepare('UPDATE users SET password_hash = ?, password_salt = "", password_plain = NULL, updated_at = ? WHERE uuid = ? OR id = ?').bind(hash, nowIso(), active.user.uuid || active.user.id, active.user.uuid || active.user.id).run();
    await c.env.DB.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL').bind(nowIso(), active.user.uuid || active.user.id, active.payload.session_id || '').run();
    if (active.user.email) await enqueueEmail(c, active.user.email, 'password_changed', { username: active.user.username, action_url: `${getPublicBaseUrl(c)}/account/security`, expire_minutes: 0 });
    await logAudit(c, 'password_changed', true, {}, active.user.uuid || active.user.id);
    await import('./v2/mcp/extras').then(m => m.revokeUserMcpGrants(c.env, active.user.uuid || active.user.id, 'password_changed')).catch(() => 0);
    return c.json({ ok: true, message: 'Your password changed.' });
  });

  app.post('/api/account/email/change/request', async (c) => {
    const active = await requireAuth(c);
    if (!active) return c.json({ error: 'Authentication required' }, 401);
    const body: any = await c.req.json().catch(() => ({}));
    const newEmail = normalizeEmail(body.new_email);
    if (!newEmail) return c.json({ ok: false, message: 'Enter a valid email address.' }, 400);
    const domainError = assertEmailDomain(c, newEmail);
    if (domainError) return c.json({ ok: false, message: domainError }, 400);
    // A trusted session ("Verify it's you") replaces the password field and the Turnstile widget on this form.
    const gate = await requireTrust(c, identityFromSession(active)!, 'email_change');
    if (gate) return gate;
    const taken = await findUserByEmail(c, newEmail);
    if (taken) return c.json({ ok: false, message: 'That email address is unavailable.' }, 409);
    const token = crypto.randomUUID() + crypto.randomUUID();
    await createToken(c, 'email_change', active.user.uuid || active.user.id, newEmail, token, addMinutes(VERIFY_TOKEN_MINUTES), { old_email: active.user.email || null, new_email: newEmail });
    await enqueueEmail(c, newEmail, 'email_change', {
      username: active.user.username,
      new_email: newEmail,
      action_url: `${getPublicBaseUrl(c)}/api/account/email/change/confirm?token=${encodeURIComponent(token)}`,
      expire_minutes: VERIFY_TOKEN_MINUTES,
    });
    await logAudit(c, 'email_change_requested', true, { new_email_domain: emailDomain(newEmail) }, active.user.uuid || active.user.id);
    return c.json({ ok: true, message: 'Check your new email address for a confirmation link.' });
  });

  app.get('/api/account/email/change/confirm', async (c) => {
    const token = c.req.query('token') || '';
    const record = await consumeToken(c, 'email_change', token);
    if (!record) return c.redirect('/account/security?email_change=failed');
    const meta: any = safeJson(record.metadata);
    const newEmail = normalizeEmail(record.email || meta.new_email);
    if (!newEmail) return c.redirect('/account/security?email_change=failed');
    // The notice goes to the previous address: that owner is the one who must learn about the change (it may be a
    // takeover). Read the account before updating it; the new address has just proven control through this link.
    const user: any = await findUserByUuid(c, record.user_id);
    const previousEmail = normalizeEmail(user?.email || meta.old_email || '');
    await c.env.DB.prepare('UPDATE users SET email = ?, email_verified = 1, updated_at = ? WHERE uuid = ? OR id = ?').bind(newEmail, nowIso(), record.user_id, record.user_id).run();
    if (previousEmail && previousEmail !== newEmail) await enqueueEmail(c, previousEmail, 'email_changed', { username: user.username, new_email: newEmail, action_url: `${getPublicBaseUrl(c)}/account/security`, expire_minutes: 0 });
    await logAudit(c, 'email_change_success', true, { new_email_domain: emailDomain(newEmail) }, record.user_id);
    return c.redirect('/account/security?email_change=success');
  });

  app.get('/api/account/sessions', async (c) => {
    const active = await requireAuth(c);
    if (!active) return c.json({ error: 'Authentication required' }, 401);
    const { results } = await c.env.DB.prepare(`
      SELECT
        s.id,
        s.user_agent,
        s.ip_hash,
        s.created_at,
        s.expires_at,
        s.revoked_at,
        COALESCE(us.app_id, 'auth-center') AS app_id,
        (SELECT GROUP_CONCAT(DISTINCT activity.app_id) FROM session_app_activity activity WHERE activity.session_id = s.id) AS app_ids
      FROM auth_sessions s
      LEFT JOIN user_sessions us ON us.session_id = s.id AND us.uuid = s.user_id
      WHERE s.user_id = ?
      ORDER BY s.created_at DESC
      LIMIT 100
    `).bind(active.user.uuid || active.user.id).all();
    return c.json({ ok: true, current_session_id: active.payload.session_id || null, sessions: results || [] });
  });

  app.post('/api/account/sessions/revoke', async (c) => {
    const active = await requireAuth(c);
    if (!active) return c.json({ error: 'Authentication required' }, 401);
    const body: any = await c.req.json().catch(() => ({}));
    const sessionId = String(body.session_id || '');
    await c.env.DB.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').bind(nowIso(), sessionId, active.user.uuid || active.user.id).run();
    await c.env.DB.prepare('UPDATE user_sessions SET revoked_at = ? WHERE session_id = ? AND uuid = ? AND revoked_at IS NULL').bind(nowIso(), sessionId, active.user.uuid || active.user.id).run().catch(() => null);
    await logAudit(c, 'session_revoked', true, { session_id: sessionId }, active.user.uuid || active.user.id);
    return c.json({ ok: true });
  });

  app.post('/api/account/sessions/revoke-all', async (c) => {
    const active = await requireAuth(c);
    if (!active) return c.json({ error: 'Authentication required' }, 401);
    await c.env.DB.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(nowIso(), active.user.uuid || active.user.id).run();
    await c.env.DB.prepare('UPDATE user_sessions SET revoked_at = ? WHERE uuid = ? AND revoked_at IS NULL').bind(nowIso(), active.user.uuid || active.user.id).run().catch(() => null);
    await logAudit(c, 'all_sessions_revoked', true, {}, active.user.uuid || active.user.id);
    await import('./v2/mcp/extras').then(m => m.revokeUserMcpGrants(c.env, active.user.uuid || active.user.id, 'signed_out_everywhere')).catch(() => 0);
    setCookie(c, 'sso_session', '', { path: '/', maxAge: 0, secure: true, httpOnly: true, sameSite: 'Lax' });
    setCookie(c, 'auth_refresh', '', { path: '/', maxAge: 0, secure: true, httpOnly: true, sameSite: 'Lax' });
    return c.json({ ok: true });
  });

  app.post('/api/account/register-code/apply', async (c) => {
    // R02: codes can only be redeemed during first account creation (Billing Registration Gifts).
    if (c.env.LEGACY_CODE_REDEMPTION_ENABLED !== 'true') {
      return c.json({ ok: false, code: 'register_code_redemption_retired', message: 'Registration codes can only be used when creating an account.' }, 410);
    }
    const active = await requireAuth(c);
    if (!active) return c.json({ error: 'Authentication required' }, 401);
    const body: any = await c.req.json().catch(() => ({}));
    const plainCode = String(body.register_code || '').trim();
    if (!plainCode) return c.json({ ok: false, message: 'Register code is required.' }, 400);
    const record: any = await findRegisterCode(c, plainCode);
    if (registerCodeUnavailable(record)) {
      await logAudit(c, 'register_code_update_failed', false, {}, active.user.uuid || active.user.id);
      return c.json({ ok: false, message: 'Register code is invalid or unavailable.' }, 400);
    }
    const config = normalizePermissionConfig(safeJson(record.config_json) || { role: record.role || 'user' });
    const userId = active.user.uuid || active.user.id;
    let useId = '';
    try {
      useId = await claimRegisterCode(c, record, userId, active.user.username);
      await applyPermissionConfig(c, userId, config, true);
    } catch {
      if (useId) await releaseRegisterCodeClaim(c, record, userId, useId).catch(() => null);
      await logAudit(c, 'register_code_update_failed', false, { code_id: record.id || record.code }, userId);
      return c.json({ ok: false, message: 'Register code is invalid or unavailable.' }, 409);
    }
    await logAudit(c, 'register_code_update_success', true, { code_id: record.id || record.code }, userId);
    return c.json({ ok: true, message: 'Register code configuration applied.' });
  });

  app.get('/admin/auth/users', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const { results } = await c.env.DB.prepare(`
      SELECT uuid, id, username, name, email, email_verified, role, status, auth_provider, created_at, last_login_at
      FROM users
      ORDER BY created_at DESC
      LIMIT 200
    `).all();
    return c.json({ ok: true, users: results || [] });
  });

  app.get('/admin/auth/users/:uuid/detail', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const uuid = c.req.param('uuid');
    const user: any = await c.env.DB.prepare(`SELECT uuid, id, user_id, username, name, email, email_verified, role,
      status, auth_provider, cookie_expiry_days, birthday, avatar_key, created_at, updated_at, last_login_at, account_type
      FROM users WHERE uuid=? OR id=?`).bind(uuid,uuid).first();
    if (!user) return c.json({ error: 'User not found' }, 404);
    const userId = user.uuid || user.id;
    const [{ results: sessions }, { results: registerCodes }, { results: oauthBindings }] = await Promise.all([
      c.env.DB.prepare(`
        SELECT
          us.session_id AS id,
          COALESCE(us.user_agent, s.user_agent) AS user_agent,
          s.ip_hash,
          COALESCE(us.login_at, s.created_at) AS created_at,
          COALESCE(us.expires_at, s.expires_at) AS expires_at,
          COALESCE(us.revoked_at, s.revoked_at) AS revoked_at,
          COALESCE(us.ip_address, s.ip_hash) AS ip_address,
          COALESCE(us.browser, '') AS browser,
          COALESCE(us.device_type, '') AS device_type,
          COALESCE(us.app_id, 'auth-center') AS app_id
        FROM user_sessions us
        LEFT JOIN auth_sessions s ON s.id = us.session_id AND s.user_id = us.uuid
        WHERE us.uuid = ?
        ORDER BY COALESCE(us.login_at, s.created_at) DESC
        LIMIT 100
      `).bind(userId).all(),
      c.env.DB.prepare(`
        SELECT
          rc.code,
          rc.template_name,
          rc.config_json,
          rc.status,
          COALESCE(rc.used_by_uuid, code_user.uuid, code_user.id) AS used_by_uuid,
          COALESCE(rc.used_by_username, code_user.username) AS used_by_username,
          rc.created_at,
          uses.used_at,
          uses.country_code
        FROM register_code_uses uses
        INNER JOIN register_codes rc ON rc.id = uses.code_id OR rc.code = uses.code_id
        LEFT JOIN users code_user ON code_user.uuid = uses.user_id OR code_user.id = uses.user_id
        WHERE uses.user_id = ?
        ORDER BY uses.used_at DESC
        LIMIT 100
      `).bind(userId).all(),
      c.env.DB.prepare(`
        SELECT provider, provider_subject, provider_email, provider_username, linked_at, last_login_at
        FROM oauth_identities WHERE user_uuid = ? ORDER BY provider
      `).bind(userId).all(),
    ]);
    c.header('Cache-Control','no-store');
    return c.json({ ok: true, user, sessions: sessions || [], register_codes: registerCodes || [], oauth_bindings: oauthBindings || [] });
  });

  app.post('/admin/auth/users/:uuid/verify-email', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const uuid = c.req.param('uuid');
    const user: any = await findUserByUuid(c, uuid);
    if (!user) return c.json({ error: 'User not found' }, 404);
    if (!user.email) return c.json({ error: 'This user has no email to verify' }, 400);
    if (Number(user.email_verified || 0) === 1) return c.json({ ok: true, already_verified: true });
    const verifiedAt = nowIso();
    const result: any = await c.env.DB.prepare(`
      UPDATE users
      SET email_verified = 1, status = 'active', updated_at = ?
      WHERE (uuid = ? OR id = ?) AND COALESCE(email_verified, 0) = 0
    `).bind(verifiedAt, uuid, uuid).run();
    if (result?.meta?.changes) {
      await c.env.DB.prepare(`
        UPDATE auth_tokens SET used_at = ?
        WHERE user_id = ? AND type = 'email_verify' AND used_at IS NULL
      `).bind(verifiedAt, user.uuid || user.id).run();
      await enqueueEmail(c, user.email, 'welcome', {
        username: user.username,
        email: user.email,
        action_url: `${getPublicBaseUrl(c)}/login`,
      });
      await logAudit(c, 'admin_verify_email', true, { target_user: user.uuid || user.id }, admin.user.uuid || admin.user.id);
    }
    return c.json({ ok: true });
  });

  app.post('/admin/auth/users/:uuid/sessions/:sessionId/revoke', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const uuid = c.req.param('uuid');
    const sessionId = c.req.param('sessionId');
    const revokedAt = nowIso();
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').bind(revokedAt, sessionId, uuid),
      c.env.DB.prepare('UPDATE user_sessions SET revoked_at = ? WHERE session_id = ? AND uuid = ? AND revoked_at IS NULL').bind(revokedAt, sessionId, uuid),
    ]);
    await logAudit(c, 'session_revoked', true, { target_user: uuid, session_id: sessionId }, admin.user.uuid || admin.user.id);
    return c.json({ ok: true });
  });

  app.post('/admin/auth/users/:uuid/status', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const uuid = c.req.param('uuid');
    const body: any = await c.req.json().catch(() => ({}));
    const status = ['active', 'disabled', 'locked', 'pending'].includes(body.status) ? body.status : 'active';
    await c.env.DB.prepare('UPDATE users SET status = ?, updated_at = ? WHERE uuid = ? OR id = ?').bind(status, nowIso(), uuid, uuid).run();
    if (status !== 'active') await import('./v2/mcp/extras').then(m => m.revokeUserMcpGrants(c.env, uuid, 'account_' + status)).catch(() => 0);
    await logAudit(c, status === 'disabled' ? 'admin_disable_user' : 'admin_enable_user', true, { status, target_user: uuid }, admin.user.uuid || admin.user.id);
    const user: any = await findUserByUuid(c, uuid);
    if (user?.email) await enqueueEmail(c, user.email, status === 'disabled' ? 'account_disabled' : 'account_enabled', { username: user.username, action_url: `${getPublicBaseUrl(c)}/`, expire_minutes: 0 });
    return c.json({ ok: true });
  });

  app.post('/admin/auth/users/:uuid/role', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const uuid = c.req.param('uuid');
    const body: any = await c.req.json().catch(() => ({}));
    const role = ['admin', 'moderator', 'user', 'disabled'].includes(body.role) ? body.role : 'user';
    await c.env.DB.prepare('UPDATE users SET role = ?, updated_at = ? WHERE uuid = ? OR id = ?').bind(role, nowIso(), uuid, uuid).run();
    await logAudit(c, 'admin_update_user_role', true, { role, target_user: uuid }, admin.user.uuid || admin.user.id);
    return c.json({ ok: true });
  });

  app.post('/admin/auth/users/:uuid/revoke-sessions', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const uuid = c.req.param('uuid');
    await c.env.DB.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(nowIso(), uuid).run();
    await c.env.DB.prepare('UPDATE user_sessions SET revoked_at = ? WHERE uuid = ? AND revoked_at IS NULL').bind(nowIso(), uuid).run().catch(() => null);
    await logAudit(c, 'all_sessions_revoked', true, { target_user: uuid }, admin.user.uuid || admin.user.id);
    return c.json({ ok: true });
  });

  app.post('/admin/auth/users/:uuid/send-reset', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const uuid = c.req.param('uuid');
    const user: any = await findUserByUuid(c, uuid);
    if (user?.email) {
      const token = crypto.randomUUID() + crypto.randomUUID();
      await createToken(c, 'password_reset', uuid, user.email, token, addMinutes(RESET_TOKEN_MINUTES));
      await enqueueEmail(c, user.email, 'password_reset', { username: user.username, action_url: `${getPublicBaseUrl(c)}/reset-password?token=${encodeURIComponent(token)}`, expire_minutes: RESET_TOKEN_MINUTES });
    }
    await logAudit(c, 'password_reset_requested', true, { by_admin: true, target_user: uuid }, admin.user.uuid || admin.user.id);
    return c.json({ ok: true });
  });

  app.get('/admin/auth/register-codes', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    await releaseExpiredRegisterInvites(c.env);
    const { results } = await c.env.DB.prepare(`
      SELECT id, code, label, role, max_uses, used_count, expires_at, disabled_at, created_by, created_at, status, template_name, invited_email, invite_expires_at
      FROM register_codes
      ORDER BY created_at DESC
      LIMIT 200
    `).all();
    return c.json({ ok: true, codes: results || [] });
  });

  app.post('/admin/auth/register-codes/:id/invite', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const body: any = await c.req.json().catch(() => ({}));
    const email = normalizeEmail(body.email);
    if (!email) return c.json({ ok: false, message: 'Enter a valid email address.' }, 400);
    const domainError = assertEmailDomain(c, email);
    if (domainError) return c.json({ ok: false, message: domainError }, 400);
    if (await findUserByEmail(c, email)) return c.json({ ok: false, message: 'This email is already registered.' }, 409);

    const record: any = await findRegisterCode(c, c.req.param('id'));
    if (registerCodeUnavailable(record)) return c.json({ ok: false, message: 'This register code is unavailable.' }, 409);

    const token = crypto.randomUUID() + crypto.randomUUID();
    const expiresAt = registerInviteExpiry();
    if (record.expires_at && Date.parse(record.expires_at) < Date.parse(expiresAt)) {
      return c.json({ ok: false, message: 'This register code does not remain valid for the full 7-day invitation period.' }, 409);
    }
    const tokenId = await createToken(c, 'register_invite', null, email, token, expiresAt, { register_code: record.code });
    const reserved: any = await c.env.DB.prepare(`
      UPDATE register_codes
      SET status = 'reserved', invited_email = ?, invite_expires_at = ?, invite_token_id = ?
      WHERE (id = ? OR code = ?)
        AND status = 'unused'
        AND disabled_at IS NULL
        AND COALESCE(used_count, 0) = 0
        AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))
    `).bind(email, expiresAt, tokenId, record.id, record.code).run();
    if (!reserved?.meta?.changes) {
      await c.env.DB.prepare('UPDATE auth_tokens SET used_at = ? WHERE id = ?').bind(nowIso(), tokenId).run();
      return c.json({ ok: false, message: 'This register code is no longer available.' }, 409);
    }

    try {
      await enqueueEmail(c, email, 'register_invite', {
        email,
        register_code: record.code,
        action_url: `${getPublicBaseUrl(c)}/register?invite=${encodeURIComponent(token)}`,
        expires_at: expiresAt,
        expires_at_display: formatInviteExpiry(expiresAt),
      });
    } catch (error) {
      await c.env.DB.batch([
        c.env.DB.prepare("UPDATE register_codes SET status = 'unused', invited_email = NULL, invite_expires_at = NULL, invite_token_id = NULL WHERE (id = ? OR code = ?) AND invite_token_id = ?")
          .bind(record.id, record.code, tokenId),
        c.env.DB.prepare('UPDATE auth_tokens SET used_at = ? WHERE id = ?').bind(nowIso(), tokenId),
      ]);
      throw error;
    }

    await logAudit(c, 'admin_send_register_invite', true, { code_id: record.id || record.code, email_domain: emailDomain(email), expires_at: expiresAt }, admin.user.uuid || admin.user.id);
    return c.json({ ok: true, message: 'Invitation sent.', expires_at: expiresAt, expires_at_display: formatInviteExpiry(expiresAt) });
  });

  // Registration codes create accounts and nothing else (gifts are Billing gift codes). Short, unambiguous codes
  // (8 characters, shown as XXXX-XXXX); several at once; optional label and expiry.
  app.post('/admin/auth/register-codes', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const body: any = await c.req.json().catch(() => ({}));
    const count = Number(body.count ?? 1);
    if (!Number.isInteger(count) || count < 1 || count > 50) return c.json({ ok: false, field: 'count', message: 'Create between 1 and 50 codes at a time.' }, 400);
    const label = String(body.label || '').trim().slice(0, 80) || null;
    const expiresAt = body.expires_at ? String(body.expires_at) : null;
    if (expiresAt && (Number.isNaN(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now() + 7 * 86400_000)) {
      return c.json({ ok: false, field: 'expires_at', message: 'Choose an expiry at least 8 days away, so an invitation (valid 7 days) can be used in full.' }, 400);
    }
    const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const actor = admin.user.uuid || admin.user.id;
    const created: string[] = [];
    for (let attempt = 0; created.length < count && attempt < count * 5; attempt++) {
      const bytes = crypto.getRandomValues(new Uint8Array(8));
      const code = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
      const id = crypto.randomUUID();
      const inserted = await c.env.DB.prepare(`
        INSERT OR IGNORE INTO register_codes (id, code, code_hash, label, role, max_uses, used_count, expires_at, created_by, created_at, status, config_json)
        VALUES (?, ?, ?, ?, 'user', 1, 0, ?, ?, ?, 'unused', '{}')
      `).bind(id, code, await hashSecret(c, code), label, expiresAt, actor, nowIso()).run();
      if (inserted.meta?.changes) created.push(code);
    }
    await logAudit(c, 'admin_create_register_code', true, { count: created.length, label }, actor);
    return c.json({ ok: true, codes: created.map((code) => `${code.slice(0, 4)}-${code.slice(4)}`) });
  });

  app.post('/admin/auth/register-codes/:id/disable', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const id = c.req.param('id');
    await c.env.DB.prepare('UPDATE register_codes SET disabled_at = ?, status = "pause" WHERE id = ? OR code = ?').bind(nowIso(), id, id).run();
    await logAudit(c, 'admin_disable_register_code', true, { code_id: id }, admin.user.uuid || admin.user.id);
    return c.json({ ok: true });
  });

  app.get('/admin/auth/register-codes/:id/uses', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const id = c.req.param('id');
    const { results } = await c.env.DB.prepare('SELECT * FROM register_code_uses WHERE code_id = ? ORDER BY used_at DESC LIMIT 100').bind(id).all();
    return c.json({ ok: true, uses: results || [] });
  });

  app.get('/admin/auth/registration-rules', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    return c.json({
      ok: true,
      source: 'environment',
      read_only: true,
      rules: await publicRegistrationRulesAsync(c),
      default_registration_config: await defaultRegistrationConfig(c),
      note: 'To change registration timing, allowed domains, or request limits, update the Worker environment and redeploy. External registration and default app settings can be changed in the dashboard.',
    });
  });

  app.get('/admin/auth/default-registration-config', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    return c.json({
      ok: true,
      external_registration_enabled: await externalRegistrationEnabled(c),
      oauth_turnstile_threshold_per_ip_hour: await getSetting(c, 'oauth_turnstile_threshold_per_ip_hour', 3),
      config: await defaultRegistrationConfig(c),
    });
  });

  app.put('/admin/auth/default-registration-config', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const body: any = await c.req.json().catch(() => ({}));
    if (Array.isArray(body.permissions) && body.permissions.length) {
      return c.json({ ok: false, code: 'default_registration_retired', message: 'Default App permissions are retired. Use Billing Registration Gifts.' }, 410);
    }
    const config = { ...normalizePermissionConfig(body), permissions: [] };
    const threshold = body.oauth_turnstile_threshold_per_ip_hour === undefined
      ? Number(await getSetting(c, 'oauth_turnstile_threshold_per_ip_hour', 3))
      : Number(body.oauth_turnstile_threshold_per_ip_hour);
    if (!Number.isSafeInteger(threshold) || threshold < 0 || threshold > 1000) {
      return c.json({ ok: false, message: 'OAuth challenge threshold must be between 0 and 1000 per hour.' }, 400);
    }
    await setSetting(c, 'external_registration_enabled', body.external_registration_enabled !== false);
    await setSetting(c, 'default_registration_config', config);
    await setSetting(c, 'oauth_turnstile_threshold_per_ip_hour', threshold);
    await logAudit(c, 'admin_update_default_registration_config', true, {}, admin.user.uuid || admin.user.id);
    return c.json({ ok: true, external_registration_enabled: body.external_registration_enabled !== false, oauth_turnstile_threshold_per_ip_hour: threshold, config });
  });

  app.get('/admin/auth/audit-logs', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const user = c.req.query('user') || null;
    const event = c.req.query('event_type') || null;
    const success = c.req.query('success');
    const from = c.req.query('from') || null;
    const to = c.req.query('to') || null;
    const ip = c.req.query('ip_hash') || null;
    let sql = 'SELECT * FROM auth_audit_logs WHERE 1 = 1';
    const values: any[] = [];
    if (user) { sql += ' AND user_id = ?'; values.push(user); }
    if (event) { sql += ' AND event_type = ?'; values.push(event); }
    if (success === '0' || success === '1') { sql += ' AND success = ?'; values.push(Number(success)); }
    if (from) { sql += ' AND created_at >= ?'; values.push(from); }
    if (to) { sql += ' AND created_at <= ?'; values.push(to); }
    if (ip) { sql += ' AND ip_hash = ?'; values.push(ip); }
    sql += ' ORDER BY created_at DESC LIMIT 200';
    const { results } = await c.env.DB.prepare(sql).bind(...values).all();
    return c.json({ ok: true, logs: results || [] });
  });

  app.get('/admin/auth/email-jobs', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const { results } = await c.env.DB.prepare(`
      SELECT id, to_email, subject, template_name, status, attempts, last_error, created_at, sent_at
      FROM email_jobs ORDER BY created_at DESC LIMIT 200
    `).all();
    const jobs = (results || []).map((job: { last_error: string | null }) => ({
      ...job,
      last_error: job.last_error && emailJobErrors.has(job.last_error)
        ? job.last_error : job.last_error ? 'EMAIL_JOB_FAILED' : null,
    }));
    return c.json({ ok: true, jobs });
  });

  app.post('/admin/auth/email-jobs/:id/retry', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const id = c.req.param('id');
    const job: any = await c.env.DB.prepare('SELECT to_email, status FROM email_jobs WHERE id = ?').bind(id).first();
    if (!job) return c.json({ error: 'Email job not found' }, 404);
    if (await isSuppressed(c.env, String(job.to_email))) {
      return c.json({ code: 'recipient_suppressed', error: 'This recipient is suppressed. Release the address first if it has been corrected.' }, 409);
    }
    const result = await c.env.DB.prepare(`
      UPDATE email_jobs SET status = 'pending', last_error = NULL, next_attempt_at = NULL
      WHERE id = ? AND status IN ('failed','dead_letter') AND attempts < ? AND payload <> '{}'
    `).bind(id, maxEmailAttempts).run();
    if (!result.meta.changes) return c.json({ error: 'Email job cannot be safely retried' }, 409);
    await logAudit(c, 'admin_retry_email_job', true, { job_id: id }, admin.user.uuid || admin.user.id);
    await dispatchEmailJob(c.env, id, c.executionCtx);
    return c.json({ ok: true });
  });

  app.get('/admin/auth/email-suppressions', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const { results } = await c.env.DB.prepare(`SELECT email_hash AS id, email_hint, email_domain, reason, source, created_at, last_seen_at, hits
      FROM email_suppressions WHERE released_at IS NULL ORDER BY last_seen_at DESC LIMIT 200`).all();
    return c.json({ ok: true, suppressions: results || [] });
  });

  app.post('/admin/auth/email-suppressions/:id/release', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const body: any = await c.req.json().catch(() => ({}));
    const reason = String(body.reason || '').trim();
    if (reason.length < 4) return c.json({ code: 'reason_required', error: 'Explain why this address can receive mail again.' }, 400);
    const result = await c.env.DB.prepare('UPDATE email_suppressions SET released_at = ?, released_by = ? WHERE email_hash = ? AND released_at IS NULL')
      .bind(nowIso(), String(admin.user.uuid || admin.user.id), c.req.param('id')).run();
    if (!result.meta.changes) return c.json({ error: 'Suppression not found' }, 404);
    await logAudit(c, 'admin_release_email_suppression', true, { reason }, admin.user.uuid || admin.user.id);
    return c.json({ ok: true });
  });

  app.post('/admin/auth/email-test', async (c) => {
    const admin = await requireAdmin(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const body: any = await c.req.json().catch(() => ({}));
    const to = normalizeEmail(body.to_email || body.email);
    if (!to) return c.json({ error: 'Valid to_email is required' }, 400);
    const id = await enqueueEmail(c, to, 'test_email', {
      username: 'there',
      action_url: `${getPublicBaseUrl(c)}/login`,
      expire_minutes: 0,
    }, 'Test message - Auth Center');
    return c.json({ ok: true, job_id: id });
  });
}

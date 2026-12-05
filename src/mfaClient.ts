export type MfaMethod = 'totp' | 'recovery';

export type MfaChallengeInfo = {
  methods: MfaMethod[];
};

export type MfaChallengeVerifyResult = {
  ok: true;
  redirect_to?: string;
};

export type MfaStatusResult = {
  enabled: boolean;
};

export type MfaEnrollmentStartResult = {
  secret: string;
  otpauth_uri: string;
};

export type MfaEnrollmentConfirmResult = {
  ok: true;
  recovery_codes: string[];
};

export type MfaDisableResult = {
  ok: true;
};

export class MfaRequiredError extends Error {
  readonly redirectTo: string;

  constructor(redirectTo: string) {
    super('Multi-factor authentication required');
    this.name = 'MfaRequiredError';
    this.redirectTo = redirectTo;
  }
}

export class MfaApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly unavailable: boolean;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'MfaApiError';
    this.status = status;
    this.code = code;
    this.unavailable = status === 503 || code === 'mfa_unavailable';
  }
}

const SUPPORTED_MFA_METHODS: readonly MfaMethod[] = ['totp', 'recovery'];

export function filterSupportedMfaMethods(methods: unknown): MfaMethod[] {
  if (!Array.isArray(methods)) return [];
  const seen = new Set<MfaMethod>();
  const filtered: MfaMethod[] = [];
  for (const item of methods) {
    if (
      typeof item === 'string'
      && (SUPPORTED_MFA_METHODS as readonly string[]).includes(item)
      && !seen.has(item as MfaMethod)
    ) {
      const method = item as MfaMethod;
      seen.add(method);
      filtered.push(method);
    }
  }
  return filtered;
}

export function getMfaChallengeRedirect(status: number, data: unknown): string | null {
  if (status !== 428) return null;
  const payload = (data && typeof data === 'object' ? data : null) as {
    code?: unknown;
    redirect_to?: unknown;
  } | null;
  if (typeof payload?.code === 'string' && payload.code !== 'mfa_required') {
    return null;
  }
  const candidate = typeof payload?.redirect_to === 'string' ? payload.redirect_to.trim() : '';
  if (candidate === '/mfa/challenge') {
    return candidate;
  }
  return '/mfa/challenge';
}

export function resolveSafeMfaDestination(redirectTo: unknown, fallback = '/'): string {
  if (typeof redirectTo !== 'string') return fallback;
  const trimmed = redirectTo.trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
      return parsed.toString();
    }
  } catch {
    return fallback;
  }
  return fallback;
}

export function isSafeOtpAuthUri(uri: unknown): uri is string {
  return typeof uri === 'string' && uri.trim().toLowerCase().startsWith('otpauth://totp/');
}

export function formatTotpSecretForDisplay(secret: string): string {
  const cleaned = secret.replace(/\s+/g, '');
  return cleaned.replace(/(.{4})(?=.)/g, '$1 ');
}

export function normalizeTotpInput(value: string): string {
  return value.replace(/\D/g, '').slice(0, 6);
}

async function mfaRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => ({}));
  const record = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  if (!response.ok || record.ok === false) {
    const code = typeof record.code === 'string' ? record.code : undefined;
    const message =
      (typeof record.message === 'string' && record.message)
      || (typeof record.error === 'string' && record.error)
      || (response.status === 503
        ? 'Two-factor authentication is currently unavailable.'
        : 'Request failed.');
    throw new MfaApiError(message, response.status, code);
  }
  return record as T;
}

export async function fetchMfaChallenge(): Promise<MfaChallengeInfo> {
  const data = await mfaRequest<{ methods?: unknown }>('/v2/mfa/challenge', { method: 'GET' });
  return { methods: filterSupportedMfaMethods(data.methods) };
}

export async function verifyMfaChallenge(method: MfaMethod, code: string): Promise<MfaChallengeVerifyResult> {
  const normalizedCode = method === 'totp' ? normalizeTotpInput(code) : code.trim();
  const data = await mfaRequest<{ ok?: boolean; redirect_to?: unknown }>('/v2/mfa/challenge', {
    method: 'POST',
    body: JSON.stringify({ method, code: normalizedCode }),
  });
  return {
    ok: true,
    redirect_to: typeof data.redirect_to === 'string' ? data.redirect_to : undefined,
  };
}

export async function fetchMfaStatus(): Promise<MfaStatusResult> {
  const data = await mfaRequest<{ enabled?: unknown }>('/v2/mfa/status', { method: 'GET' });
  return { enabled: Boolean(data.enabled) };
}

export async function startMfaEnrollment(): Promise<MfaEnrollmentStartResult> {
  const data = await mfaRequest<{ secret?: unknown; otpauth_uri?: unknown }>('/v2/mfa/enrollment', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  const secret = typeof data.secret === 'string' ? data.secret.trim() : '';
  const otpauthUri = typeof data.otpauth_uri === 'string' ? data.otpauth_uri.trim() : '';
  if (!secret || !otpauthUri) {
    throw new MfaApiError('Invalid enrollment payload from server.', 500);
  }
  return { secret, otpauth_uri: otpauthUri };
}

export async function confirmMfaEnrollment(code: string): Promise<MfaEnrollmentConfirmResult> {
  const data = await mfaRequest<{ ok?: boolean; recovery_codes?: unknown }>('/v2/mfa/enrollment/confirm', {
    method: 'POST',
    body: JSON.stringify({ code: normalizeTotpInput(code) }),
  });
  const recoveryCodes = Array.isArray(data.recovery_codes)
    ? data.recovery_codes.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  return { ok: true, recovery_codes: recoveryCodes };
}

export async function disableMfa(method: MfaMethod, code: string): Promise<MfaDisableResult> {
  const normalizedCode = method === 'totp' ? normalizeTotpInput(code) : code.trim();
  await mfaRequest<{ ok?: boolean }>('/v2/mfa/disable', {
    method: 'POST',
    body: JSON.stringify({ method, code: normalizedCode }),
  });
  return { ok: true };
}

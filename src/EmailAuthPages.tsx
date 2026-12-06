import React from 'react';
import { adminRequest } from './adminSessionClient';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Fingerprint, Github, KeyRound, LogOut, Mail, Moon, RefreshCw, Shield, ShieldCheck, Smartphone, Sun, UserCog, ArrowRight, LoaderCircle } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { startAuthentication } from '@simplewebauthn/browser';
import { ThemeToggle, useThemeMode } from './theme';
import { AppTopBar } from './AppTopBar';
import { ImageFileInput } from './ImageFileInput';
import LegalFooter from './LegalFooter';
import PasswordStrength from './PasswordStrength';
import { passwordProblem } from './passwordPolicy';
import { getMfaChallengeRedirect, resolveSafeMfaDestination, verifyMfaChallenge, fetchMfaChallenge, fetchMfaStatus,
  startMfaEnrollment, confirmMfaEnrollment, disableMfa, formatTotpSecretForDisplay, isSafeOtpAuthUri,
  sendMfaEmailCode, verifyMfaPasskey, regenerateRecoveryCodes, updateMfaMethods } from './mfaClient';
import type { MfaMethod, MfaEnrollmentStartResult, MfaStatusResult } from './mfaClient';
import './landing.css';

import DatePicker, { DateTimePicker } from './DatePicker';
import { Avatar, enterToNext, FieldError, toast, askConfirm } from './ui';
import { AdminUserSecurity, OwnSecurityPanels } from './AccountSecurityPanels';
import { Drawer, Modal } from './ui';
const API_BASE = '';

type RegistrationDraft = { email: string; username: string; fullname: string; password: string; register_code: string; birthday: string; avatar_data: string; invite_token?: string };
let registrationDraft: RegistrationDraft | null = null;

type Rules = {
  mode: string;
  start_at: string | null;
  end_at: string | null;
  email_registration_allowed: boolean;
  invite_registration_allowed: boolean;
  allowed_email_domains_hint: string;
  turnstile_site_key?: string;
  external_registration_enabled?: boolean;
};

function routeForToken(token: string, fallback = '/account/security') {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (payload.role === 'admin' || payload.uuid === 'admin') return '/dash';
    return `/user/${payload.uuid || payload.sub}`;
  } catch {
    return fallback;
  }
}

function AuthFrame({ title, children, login = false }: { title: string; children: React.ReactNode; login?: boolean }) {
  const { theme, setTheme } = useThemeMode('dark');
  return (
    <div data-theme={theme} className="dashboard-theme fixed inset-0 flex flex-col overflow-y-auto">
      <div className="ui-auth-shell ui-auth-shell-with-footer items-start pb-8 pt-20 md:items-center md:py-8" style={{ flex: '1 0 auto' }}>
        <div className="absolute right-4 top-4 z-10 sm:right-6 sm:top-6">
          <ThemeToggle theme={theme} onChange={setTheme} />
        </div>
        <motion.main
          initial={{ opacity: 0, scale: 0.98, y: 18 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          className={`ui-auth-card relative ${login ? 'ui-auth-card-login' : ''}`}
        >
          <div className="mb-6 flex justify-center">
            <div className="ui-logo-badge">
              <Shield className="h-7 w-7" />
            </div>
          </div>
          <div className="mb-6 text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--text-tertiary)]">Auth Center</p>
            <h1 className="mt-3 text-[28px] font-bold leading-tight text-[var(--text-primary)]">{title}</h1>
          </div>
          {children}
        </motion.main>
      </div>
      <LegalFooter className="shrink-0" />
    </div>
  );
}

/** Signed-in page frame with the shared global header (notifications and account avatar in the top-right). */
function WideFrame({ title, admin = false, user, children }: { title: string; admin?: boolean; user?: any; children: React.ReactNode }) {
  const { theme, setTheme } = useThemeMode('dark');
  const signOut = async () => {
    await fetch(`${API_BASE}/api/logout`, { method: 'POST', credentials: 'include' }).catch(() => null);
    if (admin) { localStorage.removeItem('sso_admin_auth'); localStorage.removeItem('sso_admin_name'); }
    window.location.href = '/login';
  };
  const links = admin
    ? [{ label: 'Admin workspace', href: '/dash' }, { label: 'Passkeys', href: '/admin/passkey' }, { label: 'Billing administration', href: 'https://billing.aryuki.com/dash' }]
    : [...(user?.uuid ? [{ label: 'Your account', href: '/user/' + encodeURIComponent(user.uuid) }] : []),
      { label: 'Billing', href: 'https://billing.aryuki.com/user' }, { label: 'User guide', href: '/user/docs' }];
  return (
    <div data-theme={theme} className="dashboard-theme min-h-dvh bg-[var(--bg)]">
      <AppTopBar account={{
        name: admin ? (localStorage.getItem('sso_admin_name') || 'Admin') : (user?.name || user?.username || ''),
        subtitle: admin ? 'Administrator' : user?.username ? '@' + user.username : 'Personal account',
        avatarUrl: admin ? null : user?.avatar_url, theme, onTheme: setTheme, onSignOut: () => void signOut(), links,
        multiAccount: !admin, email: admin ? null : user?.email,
      }} />
      <main className="mx-auto w-full max-w-6xl px-4 py-5 md:px-8 md:py-8">
        <h1 className="mb-6 text-2xl font-bold text-[var(--text-primary)] md:text-3xl">{title}</h1>
        {children}
      </main>
    </div>
  );
}

// Session timestamps arrive as epoch seconds or ISO strings; show them as readable local times.
function formatSessionTime(value: unknown) {
  const date = typeof value === 'number' ? new Date(value * 1000) : new Date(String(value ?? ''));
  return Number.isNaN(date.getTime()) ? 'at an unknown time' : date.toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-2 text-sm font-medium text-[var(--text-primary)]">
      <span>{label}</span>
      {children}
    </label>
  );
}

function Notice({ children, tone = 'normal' }: { children: React.ReactNode; tone?: 'normal' | 'danger' | 'success' }) {
  const color = tone === 'danger' ? 'text-[var(--danger)]' : tone === 'success' ? 'text-[var(--success)]' : 'text-[var(--text-secondary)]';
  return <div className={`rounded-[12px] border border-[var(--border)] bg-[var(--surface-alt)] px-4 py-3 text-sm ${color}`}>{children}</div>;
}

function useRegistrationRules() {
  const [rules, setRules] = React.useState<Rules | null>(null);
  React.useEffect(() => {
    fetch(`${API_BASE}/api/auth/registration/rules`)
      .then((res) => res.json())
      .then((data) => setRules(data.rules))
      .catch(() => null);
  }, []);
  return rules;
}

function TurnstileBox({ siteKey, onToken, resetSignal = 0 }: { siteKey?: string; onToken: (token: string) => void; resetSignal?: number }) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const widgetId = React.useRef<string | null>(null);
  const onTokenRef = React.useRef(onToken);
  React.useEffect(() => {
    onTokenRef.current = onToken;
  }, [onToken]);
  React.useEffect(() => {
    if (!siteKey || !ref.current) return;
    const render = () => {
      const turnstile = (window as any).turnstile;
      if (!turnstile || !ref.current || ref.current.dataset.rendered) return;
      ref.current.dataset.rendered = '1';
      widgetId.current = turnstile.render(ref.current, {
        sitekey: siteKey,
        language: 'en',
        callback: (token: string) => onTokenRef.current(token),
        'expired-callback': () => onTokenRef.current(''),
      });
    };
    const existing = document.querySelector('script[data-turnstile-script="1"]') as HTMLScriptElement | null;
    if (existing) {
      render();
      existing.addEventListener('load', render);
      return () => existing.removeEventListener('load', render);
    }
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
    script.async = true;
    script.defer = true;
    script.dataset.turnstileScript = '1';
    script.onload = render;
    document.head.appendChild(script);
  }, [siteKey]);

  React.useEffect(() => {
    if (!resetSignal || !widgetId.current) return;
    const turnstile = (window as any).turnstile;
    if (turnstile?.reset) {
      turnstile.reset(widgetId.current);
      onTokenRef.current('');
    }
  }, [resetSignal]);

  if (!siteKey) return <Notice tone="danger">Turnstile is not configured.</Notice>;
  return <div className="flex min-h-[70px] justify-center rounded-[12px]"><div ref={ref} /></div>;
}

async function apiPost(path: string, body: Record<string, unknown>) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  const challenge = getMfaChallengeRedirect(res.status, data);
  if (challenge) {
    window.location.assign(challenge);
    throw new Error('Continue to multi-factor authentication.');
  }
  if (!res.ok || data.ok === false) throw new Error(data.message || data.error || 'Request failed');
  return data;
}

export function LandingPage() {
  const { theme, setTheme } = useThemeMode('dark');
  const navigate = useNavigate();

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const redirect = params.get('redirect') || params.get('redirect_uri');
    const appId = params.get('app_id') || params.get('client_id');
    if (redirect && appId) {
      navigate(`/login?${params.toString()}`, { replace: true });
      return;
    }
    fetch(`${API_BASE}/api/auth/session/continue`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then((res) => res.ok ? res.json() : null)
      .then((data) => {
        if (!data?.ok) return;
        const role = data.user?.role || data.role;
        const uuid = data.user?.uuid || data.user?.id || data.uuid;
        navigate(role === 'admin' ? '/dash' : `/user/${uuid}`, { replace: true });
      })
      .catch(() => null);
  }, [navigate]);

  return (
    <div data-theme={theme} className="ac-landing">
      <div className="ac-landing-shell">
        <header className="ac-landing-header">
          <Link className="ac-landing-brand" to="/" aria-label="Aryuki Auth Center home">
            <span className="ac-landing-mark"><ShieldCheck size={23} strokeWidth={2} /></span>
            <span>Aryuki <span className="ac-landing-brand-sub">/ Auth Center</span></span>
          </Link>
          <button className="ac-landing-theme" type="button" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')} aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`} title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}>
            {theme === 'light' ? <Moon size={19} aria-hidden="true" /> : <Sun size={19} aria-hidden="true" />}
          </button>
        </header>

        <main className="ac-landing-main">
          <motion.div className="ac-landing-content" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.42 }}>
            <div className="ac-landing-intro">
              <p className="ac-landing-eyebrow">Your secure starting point</p>
              <h1>Auth Center</h1>
              <p>One account for everything you do with Aryuki.</p>
            </div>

            <div className="ac-landing-panel">
              <a className="ac-landing-provider" href="/api/google/login"><span className="ac-landing-google" aria-hidden="true">G</span>Continue with Google</a>
              <a className="ac-landing-provider" href="/api/github/login"><Github size={19} aria-hidden="true" />Continue with GitHub</a>
              <div className="ac-landing-divider"><span>or</span></div>
              <Link className="ac-landing-email" to="/login"><Mail size={19} aria-hidden="true" />Continue with email</Link>
              <p className="ac-landing-fine">By continuing, you agree to the <Link to="/privacy">Privacy Policy</Link>.</p>
            </div>

            <p className="ac-landing-register">New here? <Link to="/register">Create an account <ArrowRight size={16} aria-hidden="true" /></Link></p>
          </motion.div>

          <motion.figure className="ac-landing-photo" initial={{ opacity: 0, scale: 0.985 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.6, delay: 0.08 }}>
            <img src="/auth-center-hero.webp" alt="A creative professional working at a desk" />
          </motion.figure>
        </main>
        <footer className="ac-landing-footer"><span>© {new Date().getFullYear()} Aryuki</span><Link to="/user/docs">User guide</Link><Link to="/dev/docs">Developer docs</Link><Link to="/privacy">Privacy</Link></footer>
      </div>
    </div>
  );
}

export function EmailLoginPage() {
  const rules = useRegistrationRules();
  const [searchParams] = useSearchParams();
  const [tab, setTab] = React.useState<'password' | 'code'>('password');
  const [identifier, setIdentifier] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [code, setCode] = React.useState('');
  const [codeSent, setCodeSent] = React.useState(false);
  const [resendCooldown, setResendCooldown] = React.useState(0);
  const [turnstile, setTurnstile] = React.useState('');
  const [turnstileReset, setTurnstileReset] = React.useState(0);
  const [message, setMessage] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const redirectUri = searchParams.get('redirect') || searchParams.get('redirect_uri') || '';
  const appId = searchParams.get('app_id') || searchParams.get('client_id') || 'auth-center';
  const addAccount = searchParams.get('add_account') === '1';
  // After adding an account, go back where the person came from (only Auth Center paths or Aryuki HTTPS origins).
  const addReturn = (() => {
    const raw = searchParams.get('return_to') || '';
    if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
    try { const u = new URL(raw); return u.protocol === 'https:' && (u.hostname === 'aryuki.com' || u.hostname.endsWith('.aryuki.com')) ? u.href : ''; } catch { return ''; }
  })();
  const returnTo = searchParams.get('return') === '/welcomenewuser' ? '/welcomenewuser' : addReturn;

  React.useEffect(() => {
    if (!redirectUri || !appId || returnTo) return;
    const controller = new AbortController();
    fetch(`${API_BASE}/api/auth/session/continue`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: appId, redirect_uri: redirectUri }), signal: controller.signal,
    }).then(async (res) => ({ ok: res.ok, data: await res.json().catch(() => ({})) })).then(({ ok, data }) => {
      if (controller.signal.aborted) return;
      if (ok && data?.redirect_to) window.location.replace(data.redirect_to);
      else if (!ok && typeof data?.error === 'string' && data.error.toLowerCase().includes('permission')) setMessage(data.error);
    }).catch(() => null);
    return () => controller.abort();
  }, [redirectUri, appId, returnTo]);

  React.useEffect(() => {
    const error = searchParams.get('error');
    if (error) setMessage(error === 'account_paused' ? 'This account is paused or disabled.' : error === 'no_permission' ? 'You do not have permission to access this application.' : error.replace(/_/g, ' '));
  }, [searchParams]);

  React.useEffect(() => {
    if (resendCooldown <= 0) return undefined;
    const timer = window.setInterval(() => {
      setResendCooldown((value) => Math.max(0, value - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown > 0]);

  const login = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setMessage('');
    try {
      const data = await apiPost('/api/auth/login/email', { identifier, email: identifier, password, turnstile_token: turnstile, redirect_uri: redirectUri, app_id: appId });
      const target = data.token ? routeForToken(data.token) : '/account/security';
      if (data.token && target === '/dash') localStorage.setItem('sso_admin_auth', `Bearer ${data.token}`);
      else localStorage.removeItem('sso_admin_auth');
      window.location.href = returnTo || data.redirect_to || target;
    } catch (error: any) {
      setMessage(error.message);
      if (turnstile) {
        setTurnstile('');
        setTurnstileReset((value) => value + 1);
      }
    } finally {
      setLoading(false);
    }
  };

  const sendOtp = async () => {
    setLoading(true);
    setMessage('');
    try {
      const data = await apiPost('/api/auth/login/otp/send', { email, turnstile_token: turnstile });
      setMessage(data.message);
      setCodeSent(true);
      setResendCooldown(60);
      setTurnstile('');
      setTurnstileReset((value) => value + 1);
    } catch (error: any) {
      setMessage(error.message);
      setTurnstile('');
      setTurnstileReset((value) => value + 1);
    } finally {
      setLoading(false);
    }
  };

  const verifyOtp = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setMessage('');
    try {
      const data = await apiPost('/api/auth/login/otp/verify', { email, code, redirect_uri: redirectUri, app_id: appId });
      const target = data.token ? routeForToken(data.token) : '/account/security';
      if (data.token && target === '/dash') localStorage.setItem('sso_admin_auth', `Bearer ${data.token}`);
      else localStorage.removeItem('sso_admin_auth');
      window.location.href = returnTo || data.redirect_to || target;
    } catch (error: any) {
      setMessage(error.message);
    } finally {
      setLoading(false);
    }
  };

  const passkeyLogin = async () => {
    setLoading(true);
    setMessage('');
    try {
      const optionsRes = await fetch(`${API_BASE}/api/passkey/generate-authentication-options`, { credentials: 'include' });
      const options = await optionsRes.json();
      const credential = await startAuthentication(options);
      const query = redirectUri ? `?app_id=${encodeURIComponent(appId)}&app_redirect=${encodeURIComponent(redirectUri)}` : '';
      const verifyRes = await fetch(`${API_BASE}/api/passkey/verify-authentication${query}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(credential),
      });
      const data = await verifyRes.json();
      const challenge = getMfaChallengeRedirect(verifyRes.status, data);
      if (challenge) return window.location.assign(challenge);
      if (!verifyRes.ok || !data.verified) throw new Error(data.error || 'Passkey login failed');
      const target = routeForToken(data.token);
      if (data.token && target === '/dash') localStorage.setItem('sso_admin_auth', `Bearer ${data.token}`);
      else localStorage.removeItem('sso_admin_auth');
      window.location.href = returnTo || (redirectUri
        ? `${redirectUri}${redirectUri.includes('?') ? '&' : '?'}token=${encodeURIComponent(data.token)}`
        : target);
    } catch (error: any) {
      setMessage(error.message || 'Passkey login failed');
    } finally {
      setLoading(false);
    }
  };

  const githubHref = redirectUri
    ? `${API_BASE}/api/github/login?app_redirect=${encodeURIComponent(redirectUri)}&app_id=${encodeURIComponent(appId)}`
    : `${API_BASE}/api/github/login`;
  const googleHref = redirectUri
    ? `${API_BASE}/api/google/login?app_redirect=${encodeURIComponent(redirectUri)}&app_id=${encodeURIComponent(appId)}`
    : `${API_BASE}/api/google/login`;

  return (
    <AuthFrame title={addAccount ? 'Add another account' : 'Sign in'} login>
      {addAccount && <p className="settings-card-foot" style={{ borderRadius: 12, border: '1px solid var(--divider)', marginBottom: 16 }}>
        Sign in with another account. Accounts you are already signed in to stay available in the account menu.</p>}
      <div className="ac-login-providers">
        <a className="ac-login-provider" href={googleHref}><span className="ac-landing-google" aria-hidden="true">G</span>Continue with Google</a>
        <a className="ac-login-provider" href={githubHref}><Github className="h-5 w-5" aria-hidden="true" />Continue with GitHub</a>
      </div>
      <div className="ac-login-divider"><span>or</span></div>

      {tab === 'password' ? (
        <form onSubmit={login} className="space-y-4">
          <Field label="Email or name"><input required value={identifier} onChange={(event) => setIdentifier(event.target.value)} autoComplete="username" /></Field>
          <AnimatePresence initial={false}>
            {identifier.trim() ? (
              <motion.div key="password-fields" className="overflow-hidden" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.24, ease: [0.2, 0.8, 0.2, 1] }}>
                <div className="space-y-4 pt-1">
                  <Field label="Password"><input type="password" required value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" /></Field>
                  {message.includes('Turnstile') || /human verification/i.test(message) ? <TurnstileBox siteKey={rules?.turnstile_site_key} onToken={setTurnstile} resetSignal={turnstileReset} /> : null}
                  <button className="ui-button-primary w-full" disabled={loading}>{loading ? 'Signing in...' : 'Sign in'}</button>
                  <button className="ac-login-switch" type="button" onClick={() => { setEmail(identifier.includes('@') ? identifier : ''); setTab('code'); }}>Use email code login</button>
                  <button className="ui-button-secondary flex w-full items-center justify-center gap-2" type="button" onClick={passkeyLogin} disabled={loading}>
                    <Fingerprint className="h-4 w-4" /> Passkey
                  </button>
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </form>
      ) : (
        <form onSubmit={verifyOtp} className="space-y-4">
          <Field label="Email"><input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" /></Field>
          {!codeSent ? <TurnstileBox siteKey={rules?.turnstile_site_key} onToken={setTurnstile} resetSignal={turnstileReset} /> : null}
          {!codeSent ? (
            <button className="ui-button-primary w-full" type="button" onClick={sendOtp} disabled={loading || !email || !turnstile}>Send code by email</button>
          ) : (
            <>
              <Field label="Six-digit code"><input inputMode="numeric" maxLength={6} required value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} /></Field>
              {resendCooldown === 0 ? <TurnstileBox siteKey={rules?.turnstile_site_key} onToken={setTurnstile} resetSignal={turnstileReset} /> : null}
              <button
                className="ui-button-secondary w-full"
                type="button"
                onClick={sendOtp}
                disabled={loading || resendCooldown > 0 || !turnstile}
              >
                {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend code'}
              </button>
              <button className="ui-button-primary w-full" disabled={loading || code.length !== 6}>{loading ? 'Signing in...' : 'Sign in'}</button>
            </>
          )}
          <button className="ac-login-switch" type="button" onClick={() => setTab('password')}>Use password login</button>
        </form>
      )}

      {message ? <div className="mt-4"><Notice>{message}</Notice></div> : null}
      <div className="mt-5 flex flex-wrap justify-center gap-x-4 gap-y-2 text-sm">
        <Link to="/forgot-password" className="font-semibold text-[var(--primary)] no-underline">Forgot password</Link>
        <Link to="/register" className="font-semibold text-[var(--primary)] no-underline">Create account</Link>
      </div>
    </AuthFrame>
  );
}

export function RegisterEmailPage() {
  const rules = useRegistrationRules();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const inviteToken = searchParams.get('invite') || '';
  const [form, setForm] = React.useState({ email: '', username: '', fullname: '', password: '', register_code: '', birthday: '', avatar_data: '' });
  const [message, setMessage] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [invitation, setInvitation] = React.useState<{ expires_at: string; expires_at_display: string } | null>(null);
  const [inviteLoading, setInviteLoading] = React.useState(Boolean(inviteToken));

  React.useEffect(() => {
    if (!inviteToken) return;
    setInviteLoading(true);
    fetch(`${API_BASE}/api/auth/register/invite?token=${encodeURIComponent(inviteToken)}`, { credentials: 'include' })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.ok === false) throw new Error(data.message || 'This invitation is invalid or has expired.');
        setForm((current) => ({ ...current, email: data.email, register_code: data.register_code }));
        setInvitation({ expires_at: data.expires_at, expires_at_display: data.expires_at_display });
      })
      .catch((error) => setMessage(error.message || 'This invitation is invalid or has expired.'))
      .finally(() => setInviteLoading(false));
  }, [inviteToken]);

  const readAvatar = (file?: File) => {
    if (!file) {
      setForm((current) => ({ ...current, avatar_data: '' }));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setForm((current) => ({ ...current, avatar_data: String(reader.result || '') }));
    reader.readAsDataURL(file);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const problem = passwordProblem(form.password);
    if (problem) { setMessage(problem); return; }
    if (/admin/i.test(form.username) || /admin/i.test(form.fullname)) { setMessage('Username and full name cannot contain admin.'); return; }
    setLoading(true);
    setMessage('');
    try {
      await apiPost('/api/auth/register/preflight', { ...form, invite_token: inviteToken || undefined });
      registrationDraft = { ...form, invite_token: inviteToken || undefined };
      navigate('/welcomenewuser?channel=email');
    } catch (error: any) {
      setMessage(error.message || 'Please check your registration details.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthFrame title="Create account">
      <div className="mb-5">
        {inviteToken ? (
          invitation ? <Notice tone="success">Invitation reserved until {invitation.expires_at_display}. Complete registration before day 7 at 00:00.</Notice> : <Notice tone={message ? 'danger' : 'normal'}>{inviteLoading ? 'Loading invitation...' : message || 'Invitation unavailable.'}</Notice>
        ) : (
          <Notice>{!rules ? 'Loading registration rules...' : rules.email_registration_allowed && rules.external_registration_enabled !== false ? 'Public registration is open.' : 'Public registration is closed.'}</Notice>
        )}
      </div>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Email"><input type="email" required readOnly={!!invitation} value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></Field>
        <Field label="Username"><input required value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} /></Field>
        <Field label="Full name"><input required value={form.fullname} onChange={(event) => setForm({ ...form, fullname: event.target.value })} /></Field>
        <Field label="Password"><input type="password" required value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} /><PasswordStrength password={form.password} /></Field>
        <Field label="Register code"><input readOnly={!!invitation} value={form.register_code} onChange={(event) => setForm({ ...form, register_code: event.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Birthday"><DatePicker value={form.birthday} onChange={(birthday) => setForm({ ...form, birthday })} label="Birthday" max={new Date().toISOString().slice(0, 10)} /></Field>
          <Field label="Avatar"><ImageFileInput onFile={(file) => readAvatar(file)} /></Field>
        </div>
        <button className="ui-button-primary w-full" disabled={loading || inviteLoading || (!!inviteToken && !invitation) || (!invitation && (!rules?.email_registration_allowed || rules.external_registration_enabled === false))}>{loading ? 'Creating...' : 'Continue'}</button>
      </form>
      {message && (!inviteToken || invitation) ? <div className="mt-4"><Notice tone="danger">{message}</Notice></div> : null}
      <Link to="/login" className="mt-5 block text-center font-semibold text-[var(--primary)] no-underline">Back to sign in</Link>
    </AuthFrame>
  );
}

type OAuthPendingView = {
  provider: 'github' | 'google';
  email: string;
  name: string;
  avatar_url: string | null;
  decision: 'new_account' | 'link_existing' | 'verify_existing_first' | 'closed' | 'unsupported_domain';
  require_turnstile: boolean;
  site_key: string;
  can_bind: boolean;
};

export function WelcomeNewUserPage() {
  const rules = useRegistrationRules();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const emailMode = params.get('channel') === 'email';
  const [pending, setPending] = React.useState<OAuthPendingView | null>(null);
  const [loading, setLoading] = React.useState(!emailMode);
  const [submitting, setSubmitting] = React.useState(false);
  const [turnstile, setTurnstile] = React.useState('');
  const [resetSignal, setResetSignal] = React.useState(0);
  const [message, setMessage] = React.useState('');
  const [progress, setProgress] = React.useState(18);
  const autoStarted = React.useRef(false);

  React.useEffect(() => {
    if (emailMode) return;
    fetch('/api/auth/oauth/pending', { credentials: 'include' })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok || !data.ok) throw new Error(data.message || 'This sign-in has expired.');
        setPending(data);
        setProgress(42);
      })
      .catch((error) => setMessage(error.message))
      .finally(() => setLoading(false));
  }, [emailMode]);

  const finish = (data: any) => {
    if (data.token) {
      const target = data.redirect_to || routeForToken(data.token);
      if (routeForToken(data.token) === '/dash') localStorage.setItem('sso_admin_auth', `Bearer ${data.token}`);
      else localStorage.removeItem('sso_admin_auth');
      window.location.assign(target);
      return;
    }
    navigate('/login');
  };

  const submit = async () => {
    if (submitting) return;
    if (emailMode && (!registrationDraft || !turnstile)) return;
    if (!emailMode && (!pending || (pending.require_turnstile && !turnstile))) return;
    setSubmitting(true);
    setMessage('');
    setProgress(70);
    try {
      const started = Date.now();
      const data = emailMode
        ? await apiPost('/api/auth/register', { ...registrationDraft!, confirm_password: registrationDraft!.password, turnstile_token: turnstile })
        : await apiPost('/api/auth/oauth/complete', { turnstile_token: turnstile });
      await new Promise((resolve) => window.setTimeout(resolve, Math.max(0, 2000 - (Date.now() - started))));
      setProgress(100);
      if (emailMode) {
        const email = registrationDraft!.email;
        registrationDraft = null;
        if (!data.token) {
          navigate(`/verify-email?email=${encodeURIComponent(email)}&message=${encodeURIComponent(data.message || 'Verification email sent.')}`);
          return;
        }
      }
      finish(data);
    } catch (error: any) {
      setMessage(error.message || 'Unable to continue.');
      setProgress(42);
      setTurnstile('');
      setResetSignal((value) => value + 1);
    } finally {
      setSubmitting(false);
    }
  };

  React.useEffect(() => {
    if (emailMode || !pending || pending.decision !== 'new_account' || pending.require_turnstile || autoStarted.current) return;
    autoStarted.current = true;
    void submit();
  }, [emailMode, pending]);

  const label = emailMode ? 'Email' : pending?.provider === 'github' ? 'GitHub' : 'Google';
  const draftMissing = emailMode && !registrationDraft;
  const canSubmit = emailMode ? !!registrationDraft && !!turnstile : pending?.decision === 'link_existing'
    ? !!pending.can_bind : !!pending && pending.decision === 'new_account' && (!pending.require_turnstile || !!turnstile);

  return (
    <AuthFrame title="Welcome">
      <div className="space-y-5">
        <div className="flex items-center gap-3 rounded-[12px] border border-[var(--border)] bg-[var(--surface-alt)] px-4 py-3">
          {pending?.avatar_url ? <img className="h-11 w-11 rounded-[10px] object-cover" src={pending.avatar_url} alt="" /> : <div className="ui-logo-badge h-11 w-11"><Shield className="h-5 w-5" /></div>}
          <div className="min-w-0"><p className="font-semibold text-[var(--text-primary)]">{pending?.name || registrationDraft?.fullname || 'Your account'}</p><p className="break-all text-sm text-[var(--text-secondary)]">{pending?.email || registrationDraft?.email || label}</p></div>
        </div>
        <div aria-label="Registration progress" className="h-2 overflow-hidden rounded-full bg-[var(--surface-alt)]"><div className="h-full rounded-full bg-[var(--primary)] transition-[width] duration-700" style={{ width: `${progress}%` }} /></div>
        {loading || submitting ? <p className="flex items-center gap-2 text-sm text-[var(--text-secondary)]"><LoaderCircle className="h-4 w-4 animate-spin" /> {submitting ? 'Creating your account...' : 'Checking your account...'}</p> : null}
        {draftMissing ? <Notice tone="danger">Registration details were cleared. Please complete the form again.</Notice> : null}
        {!emailMode && pending?.decision === 'link_existing' ? <Notice>This email belongs to an existing account. Sign in to link {label} to it.</Notice> : null}
        {!emailMode && pending?.decision === 'verify_existing_first' ? <Notice tone="danger">Please verify your existing email account before linking {label}.</Notice> : null}
        {!emailMode && pending?.decision === 'closed' ? <Notice tone="danger">External registration is currently closed.</Notice> : null}
        {!emailMode && pending?.decision === 'unsupported_domain' ? <Notice tone="danger">This email domain is not supported for registration.</Notice> : null}
        {!loading && (emailMode || pending?.decision === 'new_account') && (emailMode || pending?.require_turnstile)
          ? <TurnstileBox siteKey={emailMode ? rules?.turnstile_site_key : pending?.site_key} onToken={setTurnstile} resetSignal={resetSignal} /> : null}
        {message ? <Notice tone="danger">{message}</Notice> : null}
        {pending?.decision === 'link_existing' && !pending.can_bind ? <Link className="ui-button-primary block text-center no-underline" to="/login?return=%2Fwelcomenewuser">Sign in to link</Link> : null}
        {!loading && canSubmit && (emailMode || pending?.decision === 'link_existing' || pending?.require_turnstile) ? <button className="ui-button-primary w-full" type="button" onClick={() => void submit()} disabled={submitting}>{pending?.decision === 'link_existing' ? 'Link account' : 'Create account'}</button> : null}
        <Link className="block text-center text-sm font-semibold text-[var(--primary)] no-underline" to={emailMode ? '/register' : '/login'}>{emailMode ? 'Back to registration' : 'Back to sign in'}</Link>
      </div>
    </AuthFrame>
  );
}

export function RegisterCodePage() {
  const rules = useRegistrationRules();
  const [form, setForm] = React.useState({ username: '', password: '', confirm_password: '', register_code: '' });
  const [turnstile, setTurnstile] = React.useState('');
  const [turnstileReset, setTurnstileReset] = React.useState(0);
  const [message, setMessage] = React.useState('');
  const [loading, setLoading] = React.useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const problem = passwordProblem(form.password);
    if (problem) { setMessage(problem); return; }
    setLoading(true);
    setMessage('');
    try {
      await apiPost('/api/auth/register/code', { ...form, turnstile_token: turnstile });
      window.location.href = '/account/security';
    } catch (error: any) {
      setMessage(error.message);
      setTurnstile('');
      setTurnstileReset((value) => value + 1);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthFrame title="Register code">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Username"><input required value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} /></Field>
        <Field label="Password"><input type="password" required value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} /><PasswordStrength password={form.password} /></Field>
        <Field label="Confirm password"><input type="password" required value={form.confirm_password} onChange={(event) => setForm({ ...form, confirm_password: event.target.value })} /></Field>
        <Field label="Register code"><input required value={form.register_code} onChange={(event) => setForm({ ...form, register_code: event.target.value })} /></Field>
        <TurnstileBox siteKey={rules?.turnstile_site_key} onToken={setTurnstile} resetSignal={turnstileReset} />
        <button className="ui-button-primary w-full" disabled={loading || !turnstile || rules?.invite_registration_allowed === false}>{loading ? 'Creating...' : 'Create account'}</button>
      </form>
      {message ? <div className="mt-4"><Notice tone="danger">{message}</Notice></div> : null}
      <Link to="/login" className="mt-5 block text-center font-semibold text-[var(--primary)] no-underline">Back to sign in</Link>
    </AuthFrame>
  );
}

export function VerifyEmailNoticePage() {
  const rules = useRegistrationRules();
  const [searchParams] = useSearchParams();
  const [email, setEmail] = React.useState(searchParams.get('email') || '');
  const [turnstile, setTurnstile] = React.useState('');
  const [turnstileReset, setTurnstileReset] = React.useState(0);
  const [message, setMessage] = React.useState(searchParams.get('message') || (searchParams.get('status') === 'success' ? 'Email verified.' : 'Check your inbox.'));
  const [loading, setLoading] = React.useState(false);
  const status = searchParams.get('status');

  const resend = async () => {
    setLoading(true);
    try {
      const data = await apiPost('/api/auth/email/verify/resend', { email, turnstile_token: turnstile });
      setMessage(data.message);
    } catch (error: any) {
      setMessage(error.message);
      setTurnstile('');
      setTurnstileReset((value) => value + 1);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthFrame title="Verify email">
      {status === 'success' ? (
        <div className="space-y-6 text-center">
          <CheckCircle2 className="mx-auto h-24 w-24 text-[var(--success)]" strokeWidth={1.7} />
          <div>
            <h2 className="text-2xl font-bold text-[var(--text-primary)]">Email verified successfully</h2>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">Your account is ready to use.</p>
          </div>
          <Link to="/login" className="ui-button-primary flex w-full items-center justify-center no-underline">Back to sign in</Link>
        </div>
      ) : (
        <div className="space-y-4">
          <Notice tone="normal">{message}</Notice>
          <Field label="Email"><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} /></Field>
          <TurnstileBox siteKey={rules?.turnstile_site_key} onToken={setTurnstile} resetSignal={turnstileReset} />
          <button className="ui-button-primary flex w-full items-center justify-center gap-2" onClick={resend} disabled={loading || !email || !turnstile}>
            <RefreshCw className="h-4 w-4" /> Resend email
          </button>
          <Link to="/login" className="ui-button-secondary flex w-full items-center justify-center no-underline">Back to sign in</Link>
        </div>
      )}
    </AuthFrame>
  );
}

export function ForgotPasswordPage() {
  const rules = useRegistrationRules();
  const [email, setEmail] = React.useState('');
  const [turnstile, setTurnstile] = React.useState('');
  const [turnstileReset, setTurnstileReset] = React.useState(0);
  const [message, setMessage] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    try {
      const data = await apiPost('/api/auth/password/forgot', { email, turnstile_token: turnstile });
      setMessage(data.message);
    } catch (error: any) {
      setMessage(error.message);
      setTurnstile('');
      setTurnstileReset((value) => value + 1);
    } finally {
      setLoading(false);
    }
  };
  return (
    <AuthFrame title="Reset password">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Email"><input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></Field>
        <TurnstileBox siteKey={rules?.turnstile_site_key} onToken={setTurnstile} resetSignal={turnstileReset} />
        <button className="ui-button-primary w-full" disabled={loading || !turnstile}>{loading ? 'Sending...' : 'Send reset email'}</button>
      </form>
      {message ? <div className="mt-4"><Notice>{message}</Notice></div> : null}
    </AuthFrame>
  );
}

export function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const [newPassword, setNewPassword] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [message, setMessage] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    try {
      const problem = passwordProblem(newPassword);
      if (problem) throw new Error(problem);
      const data = await apiPost('/api/auth/password/reset', { token: searchParams.get('token'), new_password: newPassword, confirm_password: confirm });
      setMessage(data.message);
    } catch (error: any) {
      setMessage(error.message);
    } finally {
      setLoading(false);
    }
  };
  return (
    <AuthFrame title="New password">
      <form onSubmit={submit} className="space-y-4">
        <Field label="New password"><input type="password" required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /><PasswordStrength password={newPassword} /></Field>
        <Field label="Confirm password"><input type="password" required value={confirm} onChange={(event) => setConfirm(event.target.value)} /></Field>
        <button className="ui-button-primary w-full" disabled={loading}>{loading ? 'Saving...' : 'Save password'}</button>
      </form>
      {message ? <div className="mt-4"><Notice>{message}</Notice></div> : null}
    </AuthFrame>
  );
}

const mfaMethodLabels: Record<MfaMethod, string> = {
  totp: 'Authenticator app', passkey: 'Passkey', email: 'Email code', recovery: 'Recovery code',
};

export function MfaChallengePage() {
  const [methods, setMethods] = React.useState<MfaMethod[]>([]);
  const [method, setMethod] = React.useState<MfaMethod>('totp');
  const [emailHint, setEmailHint] = React.useState('');
  const [emailSent, setEmailSent] = React.useState(false);
  const [code, setCode] = React.useState('');
  const [message, setMessage] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    void fetchMfaChallenge().then(info => { setMethods(info.methods); setEmailHint(info.email_hint || ''); })
      .catch((error: Error) => setMessage(error.message));
  }, []);

  async function run(task: () => Promise<{ redirect_to?: string } | void>) {
    setBusy(true);
    setMessage('');
    try {
      const result = await task();
      if (result) window.location.assign(resolveSafeMfaDestination(result.redirect_to, '/account/security'));
    } catch (error) {
      setMessage((error as Error).name === 'NotAllowedError' ? 'Passkey verification was cancelled.' : (error as Error).message);
      setCode('');
    } finally { setBusy(false); }
  }

  const numeric = method === 'totp' || method === 'email';
  return <AuthFrame title="Verify your sign-in" login>
    {message && <p role="alert" className="mb-4 text-sm">{message}</p>}
    {methods.length > 1 && <fieldset className="mb-4">
      <legend className="mb-2 text-sm font-medium">Verification method</legend>
      <div className="grid gap-2 sm:grid-cols-2">{methods.map(item => <label key={item} className="ui-card-subtle flex items-center gap-2 p-3 text-sm">
        <input type="radio" name="mfa-method" checked={method === item} onChange={() => { setMethod(item); setCode(''); setMessage(''); }} />
        {mfaMethodLabels[item]}
      </label>)}</div>
    </fieldset>}
    {methods.length > 0 && method === 'passkey' && <button type="button" className="ui-button-primary w-full" disabled={busy}
      onClick={() => void run(() => verifyMfaPasskey())}>Verify with a passkey</button>}
    {methods.length > 0 && method === 'email' && !emailSent && <div className="space-y-3">
      <p className="text-sm">We'll send a one-time code to {emailHint || 'your verified email address'}.</p>
      <button type="button" className="ui-button-primary w-full" disabled={busy} onClick={() => void run(async () => {
        const sent = await sendMfaEmailCode(); setEmailHint(sent.email_hint || emailHint); setEmailSent(true);
      })}>Send code</button>
    </div>}
    {methods.length > 0 && method !== 'passkey' && (method !== 'email' || emailSent) && <form className="space-y-4" onSubmit={event => {
      event.preventDefault(); void run(() => verifyMfaChallenge(method, code));
    }}>
      {method === 'email' && <p className="text-sm">Enter the code sent to {emailHint}. It expires in 10 minutes.</p>}
      <Field label={mfaMethodLabels[method]}>
        <input value={code} onChange={event => setCode(event.target.value)} inputMode={numeric ? 'numeric' : 'text'}
          autoComplete={numeric ? 'one-time-code' : 'off'} required maxLength={numeric ? 6 : 22} />
      </Field>
      <button className="ui-button-primary w-full" disabled={busy}>Verify sign-in</button>
      {method === 'email' && <button type="button" className="ui-button-secondary w-full" disabled={busy}
        onClick={() => void run(async () => { await sendMfaEmailCode(); setMessage('A new code was sent.'); })}>Send a new code</button>}
    </form>}
    <Link className="mt-4 block text-center" to="/login">Back to sign in</Link>
  </AuthFrame>;
}

function MfaSettings() {
  const [status, setStatus] = React.useState<MfaStatusResult | null>(null);
  const [enrollment, setEnrollment] = React.useState<MfaEnrollmentStartResult | null>(null);
  const [codes, setCodes] = React.useState<string[]>([]);
  const [code, setCode] = React.useState('');
  const [disableMethod, setDisableMethod] = React.useState<MfaMethod>('totp');
  const [manageCode, setManageCode] = React.useState('');
  const [message, setMessage] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const enabled = status?.enabled ?? null;

  const refresh = React.useCallback(() => fetchMfaStatus().then(setStatus).catch(() => {}), []);
  React.useEffect(() => { void refresh(); }, [refresh]);

  async function action(run: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try { await run(); } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }

  if (enabled === null) return null;
  return <section className="settings-card" aria-labelledby="mfa-title">
    <div className="settings-card-head">
      <div><h2 id="mfa-title">Two-step verification</h2><p>A second check after your password, using an authenticator app, a passkey or an email code.</p></div>
      <span className="chip-soft" data-tone={enabled ? 'success' : undefined}>{enabled ? 'On' : 'Off'}</span>
    </div>
    <div className="settings-card-body">
    {message && <p role="alert" className="field-error">{message}</p>}
    {codes.length ? <div className="space-y-3">
      <p>Save these one-time recovery codes somewhere safe. They appear only once, and any earlier codes no longer work.</p>
      <ul className="grid gap-2 break-all font-mono sm:grid-cols-2" translate="no">{codes.map(value => <li key={value}>{value}</li>)}</ul>
      {enabled && status?.recovery_remaining !== undefined
        ? <button type="button" className="ui-button-primary" onClick={() => { setCodes([]); void refresh(); }}>I saved my codes</button>
        : <Link className="ui-button-primary inline-flex" to="/login">Continue to sign in</Link>}
    </div> : !enabled && !enrollment ? <button type="button" className="ui-button-primary" disabled={busy}
      onClick={() => void action(async () => setEnrollment(await startMfaEnrollment()))}>Set up an authenticator</button> : <>
      {enabled && <div className="space-y-3">
        <p className="text-sm">Your authenticator app is your main verification method. You can also allow these methods when you sign in:</p>
        <Field label="Current authenticator code (required to change settings)">
          <input value={manageCode} onChange={event => setManageCode(event.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={6} />
        </Field>
        <div className="grid gap-2">
          <label className="ui-card-subtle flex items-center justify-between gap-3 p-3 text-sm">
            <span>Email codes {status?.email_available ? '' : '(verify your email first)'}<br /><small className="text-[var(--text-secondary)]">Convenient but less secure than a passkey.</small></span>
            <input type="checkbox" role="switch" checked={Boolean(status?.email_otp)} disabled={busy || !status?.email_available || manageCode.length !== 6}
              onChange={event => void action(async () => { await updateMfaMethods(manageCode, { email_otp: event.target.checked }); setManageCode(''); await refresh(); })} />
          </label>
          <label className="ui-card-subtle flex items-center justify-between gap-3 p-3 text-sm">
            <span>Passkeys {status?.passkeys_registered ? `(${status.passkeys_registered} registered)` : '(register a passkey first)'}<br /><small className="text-[var(--text-secondary)]">Phishing-resistant. Recommended.</small></span>
            <input type="checkbox" role="switch" checked={Boolean(status?.passkey)} disabled={busy || !status?.passkeys_registered || manageCode.length !== 6}
              onChange={event => void action(async () => { await updateMfaMethods(manageCode, { passkey: event.target.checked }); setManageCode(''); await refresh(); })} />
          </label>
        </div>
        <p className="text-sm">Recovery codes left: <strong>{status?.recovery_remaining ?? 0}</strong></p>
        <button type="button" className="ui-button-secondary" disabled={busy || manageCode.length !== 6}
          onClick={() => void action(async () => {
            if (!await askConfirm('Your current recovery codes stop working. Save the new codes somewhere safe.', { title: 'Create new recovery codes?', confirmLabel: 'Create new codes' })) return;
            setCodes(await regenerateRecoveryCodes(manageCode)); setManageCode('');
          })}>Create new recovery codes</button>
      </div>}
      <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        void action(async () => {
          if (enabled) {
            await disableMfa(disableMethod, code);
            window.location.assign('/login');
          } else {
            const result = await confirmMfaEnrollment(code);
            setEnrollment(null); setCode(''); setCodes(result.recovery_codes); setStatus({ enabled: true });
          }
        });
      }}>
        {enrollment && <div className="space-y-2">
          <p>Enter this setup key in your authenticator app.</p>
          <p className="break-all font-mono" translate="no">{formatTotpSecretForDisplay(enrollment.secret)}</p>
          {isSafeOtpAuthUri(enrollment.otpauth_uri) && <a href={enrollment.otpauth_uri}>Open authenticator</a>}
        </div>}
        {enabled && <h3 className="text-base font-semibold">Turn off MFA</h3>}
        {enabled && <Field label="Verification method"><select value={disableMethod} onChange={event => { setDisableMethod(event.target.value as MfaMethod); setCode(''); }}>
          <option value="totp">Authenticator</option><option value="recovery">Recovery code</option>
        </select></Field>}
        <Field label={enabled && disableMethod === 'recovery' ? 'Recovery code' : 'Authenticator code'}><input value={code} required
          autoComplete={disableMethod === 'totp' ? 'one-time-code' : 'off'} inputMode={disableMethod === 'totp' ? 'numeric' : 'text'}
          onChange={event => setCode(event.target.value)} maxLength={disableMethod === 'totp' ? 6 : 22} /></Field>
        <button className={enabled ? 'ui-button-danger' : 'ui-button-primary'} disabled={busy} aria-busy={busy}>{enabled ? 'Turn off two-step verification' : 'Confirm and turn on'}</button>
      </form>
    </>}
    </div>
  </section>;
}

export function AccountSecurityPage() {
  const rules = useRegistrationRules();
  const [user, setUser] = React.useState<any>(null);
  const [sessions, setSessions] = React.useState<any[]>([]);
  const [currentSessionId, setCurrentSessionId] = React.useState('');
  const [message, setMessage] = React.useState('');
  const [emailForm, setEmailForm] = React.useState({ new_email: '', password: '', turnstile: '' });
  const [emailTurnstileReset, setEmailTurnstileReset] = React.useState(0);
  const [passwordForm, setPasswordForm] = React.useState({ old_password: '', new_password: '', confirm_password: '' });

  const load = React.useCallback(async () => {
    const me = await fetch(`${API_BASE}/api/account/me`, { credentials: 'include' });
    if (!me.ok) {
      window.location.href = '/login';
      return;
    }
    const meData = await me.json();
    setUser(meData.user);
    const sessionRes = await fetch(`${API_BASE}/api/account/sessions`, { credentials: 'include' });
    const sessionData = await sessionRes.json();
    setSessions(sessionData.sessions || []);
    setCurrentSessionId(sessionData.current_session_id || '');
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  const [saving, setSaving] = React.useState<'' | 'email' | 'password'>('');
  const [emailError, setEmailError] = React.useState('');
  const [passwordError, setPasswordError] = React.useState('');
  const changePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setPasswordError('');
    const problem = passwordProblem(passwordForm.new_password);
    if (problem) { setPasswordError(problem); return; }
    if (passwordForm.new_password !== passwordForm.confirm_password) { setPasswordError('The two new passwords do not match. Type the same password in both fields.'); return; }
    setSaving('password');
    try {
      const data = await apiPost(user?.has_password === false ? '/api/account/password/set' : '/api/account/password/change', passwordForm);
      toast(data.message || 'Password updated.');
      setPasswordForm({ old_password: '', new_password: '', confirm_password: '' });
      await load();
    } catch (error: any) {
      setPasswordError(error.message);
    } finally { setSaving(''); }
  };

  const changeEmail = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setEmailError('');
    setSaving('email');
    try {
      const data = await apiPost('/api/account/email/change/request', { new_email: emailForm.new_email, password: emailForm.password, turnstile_token: emailForm.turnstile });
      toast(data.message || 'Check your new inbox to confirm the change.');
      setEmailForm({ new_email: '', password: '', turnstile: '' });
    } catch (error: any) {
      setEmailError(error.message);
      setEmailForm((current) => ({ ...current, turnstile: '' }));
      setEmailTurnstileReset((value) => value + 1);
    } finally { setSaving(''); }
  };

  const revoke = async (session_id: string) => {
    await apiPost('/api/account/sessions/revoke', { session_id });
    await load();
  };

  const revokeAll = async () => {
    await apiPost('/api/account/sessions/revoke-all', {});
    window.location.href = '/login';
  };

  return (
    <WideFrame title="Account security" user={user}>
      {!user ? <section className="settings-card"><p className="notice-empty" role="status">Loading your account…</p></section> : (
        <div className="page-stack">
          <section className="settings-card">
            <div className="identity-hero">
              <Avatar src={user.avatar_url} label={user.name || user.username} size={56} />
              <div className="min-w-0">
                <h2>{user.name || user.username}</h2>
                <p>@{user.username}{user.email ? ` · ${user.email}` : ''}</p>
              </div>
              <span className="chip-soft" data-tone={user.email_verified ? 'success' : undefined} style={{ marginInlineStart: 'auto' }}>{user.email ? (user.email_verified ? 'Email verified' : 'Email not verified') : 'No email'}</span>
            </div>
            {!user.email && <div className="settings-card-foot">Add an email address so you can recover your account.</div>}
            {message && <div className="settings-card-foot" role="status">{message}</div>}
          </section>

          <div className="page-grid-2">
            <section className="settings-card" aria-labelledby="email-title">
              <div className="settings-card-head"><div><h2 id="email-title">Email address</h2><p>We send a confirmation link to the new address before changing it.</p></div></div>
              <form onSubmit={changeEmail} onKeyDown={enterToNext} className="settings-card-body" noValidate={false}>
                <Field label="New email"><input type="email" required autoComplete="email" placeholder="name@example.com" aria-invalid={!!emailError} aria-describedby="email-error"
                  value={emailForm.new_email} onChange={(event) => { setEmailForm({ ...emailForm, new_email: event.target.value }); setEmailError(''); }} /></Field>
                <Field label="Current password"><input type="password" required autoComplete="current-password" value={emailForm.password}
                  onChange={(event) => setEmailForm({ ...emailForm, password: event.target.value })} /></Field>
                <TurnstileBox siteKey={rules?.turnstile_site_key} onToken={(token) => setEmailForm((current) => ({ ...current, turnstile: token }))} resetSignal={emailTurnstileReset} />
                <FieldError id="email-error">{emailError}</FieldError>
                <button className="ui-button-primary" disabled={!emailForm.turnstile || saving === 'email'} aria-busy={saving === 'email'}>{saving === 'email' ? 'Sending…' : 'Send confirmation link'}</button>
              </form>
            </section>

            <section className="settings-card" aria-labelledby="password-title">
              <div className="settings-card-head"><div><h2 id="password-title">Password</h2><p>Use at least 8 characters that you do not use anywhere else.</p></div></div>
              <form onSubmit={changePassword} onKeyDown={enterToNext} className="settings-card-body">
                {user.has_password !== false ? <Field label="Current password"><input type="password" required autoComplete="current-password" value={passwordForm.old_password} onChange={(event) => setPasswordForm({ ...passwordForm, old_password: event.target.value })} /></Field> : null}
                <Field label="New password"><input type="password" required autoComplete="new-password" aria-invalid={!!passwordError} aria-describedby="password-error" value={passwordForm.new_password} onChange={(event) => { setPasswordForm({ ...passwordForm, new_password: event.target.value }); setPasswordError(''); }} /><PasswordStrength password={passwordForm.new_password} /></Field>
                <Field label="Confirm new password"><input type="password" required autoComplete="new-password" value={passwordForm.confirm_password} onChange={(event) => { setPasswordForm({ ...passwordForm, confirm_password: event.target.value }); setPasswordError(''); }} /></Field>
                <FieldError id="password-error">{passwordError}</FieldError>
                <button className="ui-button-primary" disabled={saving === 'password'} aria-busy={saving === 'password'}>{saving === 'password' ? 'Saving…' : user.has_password === false ? 'Add password' : 'Update password'}</button>
              </form>
            </section>
          </div>

          <MfaSettings />
          <section className="settings-card">
            <Link className="settings-row" to={`/user/${encodeURIComponent(user.uuid)}?panel=oauth`} style={{ textDecoration: 'none', color: 'inherit' }}>
              <span className="settings-row-copy"><span className="settings-row-title"><Github className="mr-2 inline h-4 w-4" aria-hidden="true" />Linked sign-in methods</span>
                <span className="settings-row-hint">Sign in with GitHub, Google and other providers.</span></span>
              <span aria-hidden="true">›</span>
            </Link>
          </section>
          <OwnSecurityPanels />
        </div>
      )}
    </WideFrame>
  );
}

// Suppressed recipients: delivery stops after a bounce, complaint or reserved address; release needs a reason.
function SuppressionList({ items, onRelease }: { items: any[]; onRelease: (id: string, reason: string) => Promise<unknown> }) {
  const [target, setTarget] = React.useState<any>(null);
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const release = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try { await onRelease(target.id, reason); setTarget(null); setReason(''); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  };
  return (
    <section className="settings-card">
      <div className="settings-card-head"><div><h2>Suppressed recipients</h2><p>Auth Center stops sending to these addresses so failed deliveries do not repeat. Addresses are masked.</p></div></div>
      {items.length === 0 ? <p className="notice-empty">No addresses are suppressed.</p> : items.map((item) => (
        <div key={item.id} className="settings-row">
          <span className="settings-row-copy">
            <span className="settings-row-title">{item.email_hint}</span>
            <span className="settings-row-hint">{humanize(item.reason)} · {humanize(item.source)} · {item.hits} attempt{item.hits === 1 ? '' : 's'} blocked · last {formatSessionTime(item.last_seen_at)}</span>
          </span>
          <button type="button" className="ui-button-secondary" onClick={() => { setTarget(item); setReason(''); setError(''); }}>Release</button>
        </div>
      ))}
      <Modal open={!!target} title={`Release ${target?.email_hint || ''}?`} onClose={() => setTarget(null)} footer={<>
        <button type="button" className="ui-button-secondary" onClick={() => setTarget(null)}>Cancel</button>
        <button type="submit" form="release-form" className="ui-button-primary" disabled={busy} aria-busy={busy}>{busy ? 'Releasing…' : 'Release address'}</button>
      </>}>
        <form id="release-form" className="grid gap-2" onSubmit={release}>
          <p>Only release an address after the owner has fixed it (for example a full mailbox or a typo that was corrected). Repeated bounces harm delivery for everyone.</p>
          <label className="grid gap-1 text-sm font-medium text-[var(--text-primary)]">Reason
            <input className="ui-input" required minLength={4} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Mailbox confirmed working by the user" /></label>
          {error && <p className="field-error" role="alert">{error}</p>}
        </form>
      </Modal>
    </section>
  );
}

// Readable admin views for registration rules, audit events and email delivery (no raw API payloads in the UI).
const humanize = (value: unknown) => {
  const text = String(value ?? '').replace(/[_-]+/g, ' ').trim();
  return text ? text[0].toUpperCase() + text.slice(1) : 'Unknown';
};
const yesNo = (value: unknown) => value ? 'Allowed' : 'Not allowed';

function SettingRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 border-t border-[var(--border)] py-3 first:border-t-0 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
      <dt className="text-sm text-[var(--text-secondary)]">{label}</dt>
      <dd className="min-w-0 break-words text-sm font-medium sm:text-right">{value}</dd>
    </div>
  );
}

function RegistrationRulesView({ data }: { data: any }) {
  const rules = data?.rules ?? {};
  const limits = rules.limits ?? {};
  const defaults = data?.default_registration_config ?? {};
  if (!data?.rules) return <p className="ui-card-subtle p-4 text-sm text-[var(--text-secondary)]">Loading registration rules…</p>;
  const period = rules.start_at || rules.end_at
    ? `${rules.start_at ? formatSessionTime(rules.start_at) : 'Now'} to ${rules.end_at ? formatSessionTime(rules.end_at) : 'no end date'}`
    : 'No time window';
  return (
    <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <div className="ui-card min-w-0 p-5">
        <h2 className="text-lg font-semibold">Who can register</h2>
        <dl className="mt-3">
          <SettingRow label="Registration mode" value={humanize(rules.mode)} />
          <SettingRow label="Registration window" value={period} />
          <SettingRow label="Email sign-up" value={yesNo(rules.email_registration_allowed)} />
          <SettingRow label="Sign-up with an invite code" value={yesNo(rules.invite_registration_allowed)} />
          <SettingRow label="Google and GitHub sign-up" value={yesNo(rules.external_registration_enabled)} />
          <SettingRow label="Allowed email domains" value={rules.allowed_email_domains_hint || 'Any domain'} />
          <SettingRow label="Blocked email domains" value={rules.blocked_email_domains_configured ? 'Configured' : 'None'} />
        </dl>
      </div>
      <div className="ui-card min-w-0 p-5">
        <h2 className="text-lg font-semibold">Limits and defaults</h2>
        <dl className="mt-3">
          <SettingRow label="New accounts per day (all visitors)" value={limits.max_global_registrations_per_day ?? '—'} />
          <SettingRow label="New accounts per network, per hour" value={limits.max_registrations_per_ip_per_hour ?? '—'} />
          <SettingRow label="New accounts per network, per day" value={limits.max_registrations_per_ip_per_day ?? '—'} />
          <SettingRow label="Verification emails per address, per day" value={limits.max_verify_emails_per_email_per_day ?? '—'} />
          <SettingRow label="Default session length" value={defaults.cookie_expiry_days ? `${defaults.cookie_expiry_days} days` : '—'} />
        </dl>
      </div>
      <p className="text-sm text-[var(--text-secondary)] lg:col-span-2">
        These rules come from the deployment configuration and are read-only here. Google and GitHub sign-up and default session length can be changed from the admin workspace.
      </p>
    </section>
  );
}

function AuditLogList({ logs }: { logs: any[] }) {
  if (!logs.length) return <p className="ui-card-subtle p-4 text-sm text-[var(--text-secondary)]">No security events recorded yet.</p>;
  return (
    <ul className="grid gap-2" aria-label="Security events">
      {logs.map((log: any) => (
        <li key={log.id} className="ui-card-subtle flex min-w-0 flex-col gap-1 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="min-w-0">
            <p className="font-medium">{humanize(log.event_type)}</p>
            <p className="text-xs text-[var(--text-secondary)]">{formatSessionTime(log.created_at)}{log.user_id ? ' · account event' : ' · system event'}</p>
          </div>
          <span className={`shrink-0 self-start rounded-full border border-[var(--border)] px-2.5 py-0.5 text-xs font-semibold sm:self-center ${log.success ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>{log.success ? 'Succeeded' : 'Failed'}</span>
        </li>
      ))}
    </ul>
  );
}

const emailErrorText: Record<string, string> = {
  EMAIL_JOB_FAILED: 'Delivery failed',
  E_VALIDATION_ERROR: 'Message was rejected as invalid',
  E_SENDER_NOT_VERIFIED: 'Sender address is not verified',
  E_RECIPIENT_NOT_ALLOWED: 'Recipient is not allowed',
  E_RECIPIENT_PLAN_RESTRICTED: 'Recipient is not allowed on the current email plan',
  E_RECIPIENT_SUPPRESSED: 'Recipient address is suppressed',
  E_RATE_LIMIT_EXCEEDED: 'Sending rate limit reached',
  E_DAILY_LIMIT_EXCEEDED: 'Daily sending limit reached',
  E_CONTENT_TOO_LARGE: 'Message is too large',
  EMAIL_BINDING_UNAVAILABLE: 'Email sending is not configured',
  EMAIL_DELIVERY_UNKNOWN: 'Delivery status unknown',
  EMAIL_JOB_EXPIRED: 'Expired before it could be sent',
  EMAIL_JOB_PAYLOAD_UNAVAILABLE: 'Message content is no longer available',
};

function EmailJobList({ jobs, onRetry }: { jobs: any[]; onRetry: (id: string) => void }) {
  if (!jobs.length) return <p className="ui-card-subtle p-4 text-sm text-[var(--text-secondary)]">No emails have been queued yet.</p>;
  return (
    <ul className="grid gap-2" aria-label="Email jobs">
      {jobs.map((job: any) => (
        <li key={job.id} className="ui-card-subtle flex min-w-0 flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="truncate font-medium">{job.subject || humanize(job.template_name)}</p>
            <p className="truncate text-xs text-[var(--text-secondary)]">{job.to_email || 'Unknown recipient'}</p>
            <p className="text-xs text-[var(--text-tertiary)]">
              {humanize(job.status)} · queued {formatSessionTime(job.created_at)}
              {job.sent_at ? ` · sent ${formatSessionTime(job.sent_at)}` : ''}
              {job.attempts ? ` · ${job.attempts} attempt${job.attempts === 1 ? '' : 's'}` : ''}
              {job.last_error ? ` · ${emailErrorText[job.last_error] ?? humanize(String(job.last_error).replace(/^E_/, '').toLowerCase())}` : ''}
            </p>
          </div>
          {job.status === 'failed' ? <button type="button" className="ui-button-secondary shrink-0" onClick={() => onRetry(job.id)}>Retry</button> : null}
        </li>
      ))}
    </ul>
  );
}

export function AdminSecurityPage() {
  const [section, setSection] = React.useState<'users' | 'codes' | 'rules' | 'logs' | 'emails' | 'suppressions'>('users');
  const [data, setData] = React.useState<any>({});
  const [message, setMessage] = React.useState('');
  const [securityUser, setSecurityUser] = React.useState<{ uuid: string; username: string } | null>(null);
  const adminFetch = React.useCallback(async (path: string, options?: RequestInit) => {
    const res = await adminRequest(`${API_BASE}${path}`, options);
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload.ok === false) throw new Error(payload.error || payload.message || 'Request failed');
    return payload;
  }, []);

  const load = React.useCallback(async () => {
    const paths = {
      users: '/admin/auth/users',
      codes: '/admin/auth/register-codes',
      rules: '/admin/auth/registration-rules',
      logs: '/admin/auth/audit-logs',
      emails: '/admin/auth/email-jobs',
      suppressions: '/admin/auth/email-suppressions',
    };
    try {
      setMessage('');
      setData(await adminFetch(paths[section]));
    } catch (error: any) {
      setMessage(error.message);
    }
  }, [adminFetch, section]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const createCode = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    const payload = await adminFetch('/admin/auth/register-codes', {
      method: 'POST',
      body: JSON.stringify({
        label: fd.get('label'),
        role: fd.get('role'),
        max_uses: fd.get('max_uses'),
        expires_at: fd.get('expires_at'),
      }),
    });
    setMessage(`Register code: ${payload.code}`);
    await load();
  };

  return (
    <WideFrame title="Security administration" admin>
      <div className="mb-5 grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {[
          ['users', 'Users'],
          ['codes', 'Codes'],
          ['rules', 'Rules'],
          ['logs', 'Logs'],
          ['emails', 'Email Jobs'],
          ['suppressions', 'Suppressed'],
        ].map(([id, label]) => (
          <button key={id} className="ui-nav-pill flex items-center justify-center gap-2 px-4 py-2.5" data-active={section === id} onClick={() => setSection(id as any)} type="button">
            {id === 'users' ? <UserCog className="h-4 w-4" /> : id === 'codes' ? <KeyRound className="h-4 w-4" /> : id === 'emails' ? <Mail className="h-4 w-4" /> : <Shield className="h-4 w-4" />}
            {label}
          </button>
        ))}
      </div>
      {message ? <div className="mb-4"><Notice>{message}</Notice></div> : null}

      {section === 'users' ? (
        <section className="ui-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-left text-sm">
              <thead>
                <tr><th className="p-3">ID</th><th className="p-3">User</th><th className="p-3">Email</th><th className="p-3">Verified</th><th className="p-3">Role</th><th className="p-3">Status</th><th className="p-3">Provider</th><th className="p-3">Created</th><th className="p-3">Actions</th></tr>
              </thead>
              <tbody>{(data.users || []).map((user: any) => (
                <tr key={user.uuid || user.id} className="border-t border-[var(--border)]">
                  <td className="max-w-[180px] truncate p-3 font-mono text-xs">{user.uuid || user.id}</td>
                  <td className="p-3 font-medium">{user.username}</td>
                  <td className="max-w-[180px] truncate p-3">{user.email || '-'}</td>
                  <td className="p-3">{user.email_verified ? <CheckCircle2 className="h-4 w-4 text-[var(--success)]" /> : '-'}</td>
                  <td className="p-3">{user.role}</td>
                  <td className="p-3">{user.status}</td>
                  <td className="p-3">{user.auth_provider}</td>
                  <td className="p-3 text-xs text-[var(--text-secondary)]">{user.created_at}</td>
                  <td className="p-3">
                    <div className="flex flex-wrap gap-2">
                      <button className="ui-button-secondary" onClick={() => adminFetch(`/admin/auth/users/${user.uuid || user.id}/status`, { method: 'POST', body: JSON.stringify({ status: user.status === 'disabled' ? 'active' : 'disabled' }) }).then(load)}>{user.status === 'disabled' ? 'Enable' : 'Disable'}</button>
                      <button className="ui-button-secondary" onClick={() => adminFetch(`/admin/auth/users/${user.uuid || user.id}/role`, { method: 'POST', body: JSON.stringify({ role: user.role === 'admin' ? 'user' : 'admin' }) }).then(load)}>Role</button>
                      <button className="ui-button-primary" onClick={() => setSecurityUser({ uuid: user.uuid || user.id, username: user.username })}>Security</button>
                      <button className="ui-button-secondary" onClick={() => adminFetch(`/admin/auth/users/${user.uuid || user.id}/send-reset`, { method: 'POST' }).then(load)}>Reset</button>
                    </div>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </section>
      ) : null}

      {section === 'codes' ? (
        <section className="space-y-5">
          <form onSubmit={createCode} className="ui-card grid gap-3 p-4 md:grid-cols-5">
            <input name="label" placeholder="Label" />
            <select name="role" defaultValue="user"><option value="user">User</option><option value="moderator">Moderator</option><option value="admin">Admin</option></select>
            <input name="max_uses" type="number" min="1" placeholder="Max uses" />
            <DateTimePicker name="expires_at" label="Expires" min={new Date().toISOString().slice(0, 10)} />
            <button className="ui-button-primary">Create</button>
          </form>
          {(data.codes || []).map((code: any) => (
            <div key={code.id || code.code} className="ui-card-subtle flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between">
              <div className="min-w-0">
                <p className="truncate font-semibold">{code.label || code.template_name || 'Untitled code'}</p>
                <p className="text-xs text-[var(--text-secondary)]">{humanize(code.role)} · used {code.used_count || 0} of {code.max_uses || 'unlimited'} · {code.expires_at ? `expires ${formatSessionTime(code.expires_at)}` : 'never expires'}</p>
              </div>
              <button className="ui-button-secondary" onClick={() => adminFetch(`/admin/auth/register-codes/${code.id || code.code}/disable`, { method: 'POST' }).then(load)} disabled={!!code.disabled_at}>Disable</button>
            </div>
          ))}
        </section>
      ) : null}

      {section === 'rules' ? <RegistrationRulesView data={data} /> : null}
      {section === 'logs' ? <AuditLogList logs={data.logs || []} /> : null}
      {section === 'suppressions' ? <SuppressionList items={data.suppressions || []} onRelease={(id, reason) => adminFetch(`/admin/auth/email-suppressions/${encodeURIComponent(id)}/release`, { method: 'POST', body: JSON.stringify({ reason }) }).then(() => { toast('Address released. Mail can be sent again.'); return load(); })} /> : null}
      <Drawer open={!!securityUser} title={securityUser ? `Security · ${securityUser.username}` : 'Security'} onClose={() => setSecurityUser(null)}>
        {securityUser && <AdminUserSecurity uuid={securityUser.uuid} username={securityUser.username} onDone={() => void load()} />}
      </Drawer>
      {section === 'emails' ? <EmailJobList jobs={data.jobs || []} onRetry={id => void adminFetch(`/admin/auth/email-jobs/${encodeURIComponent(id)}/retry`, { method: 'POST' }).then(load).catch((error: any) => setMessage(error.message))} /> : null}
    </WideFrame>
  );
}

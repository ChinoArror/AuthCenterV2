import React, { useState, useEffect, useLayoutEffect } from 'react';
import { askConfirm, toast } from './ui';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'motion/react';
import { Users, LayoutGrid, KeyRound, LogOut, CheckCircle2, XCircle, Plus, Trash2, Shield, Settings, Activity, BarChart3, PieChart, Clock, ExternalLink, Github, Zap, Globe, Database, Code2, Box, Layers, Cpu, Rocket, Star, Sparkles, Bot, Wifi, Lock, Palette, Ticket, Mail, X, ShieldAlert, ShieldCheck } from 'lucide-react';
import { AdminOwnSecurity, AdminRiskCenter } from './AdminSecurityCenter';
import { Routes, Route, useNavigate, Link, useLocation, Navigate } from 'react-router-dom';
import { AreaChart, Area, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer, PieChart as RePieChart, Pie, Cell, Legend } from 'recharts';
import UserProfile from './UserProfile';
import PasswordStrength from './PasswordStrength';
import { passwordProblem } from './passwordPolicy';
import AppDetails from './AppDetails';
import { AppTopBar } from './AppTopBar';
import { ImageFileInput } from './ImageFileInput';
import AppVersionForm from './AppVersionForm';
import { startAuthentication } from '@simplewebauthn/browser';
import { ThemeToggle, useThemeMode } from './theme';
import UserLogin from './UserLogin';
import { fetchCurrentUserSession } from './userSession';
import AccountChooser from './AccountChooser';
import UserArea, { LegacyAccountRedirect, UserIndexRedirect } from './UserArea';
import RegisterCodeManager from './RegisterCodeManager';
import PermissionMatrix from './PermissionMatrix';
import DatePicker from './DatePicker';
import { TestAccess, TestIdentityDevPage } from './TestAccess';
import { DocsLanguageRedirect, SubappDocsPage, UserDocsPage } from './DocsPages';
import { TestIdentityPreview } from './TestIdentityPreview';
import LegalFooter from './LegalFooter';
import PrivacyPolicy from './PrivacyPolicy';
import { trackGoogleAnalyticsPageView } from './googleAnalytics';
import {
  AdminSecurityPage,
  EmailLoginPage,
  MfaChallengePage,
  ForgotPasswordPage,
  LandingPage,
  RegisterEmailPage,
  ResetPasswordPage,
  VerifyEmailNoticePage,
  WelcomeNewUserPage,
} from './EmailAuthPages';

const API_BASE = ''; // Base URL for the worker (empty string to use the current origin)

// Consistent icon picker: same app_id always gets same icon
const APP_ICONS = [Zap, Globe, Database, Code2, Box, Layers, Cpu, Rocket, Star, Sparkles, Bot, Wifi, Lock, Palette, Shield, BarChart3] as const;
function getAppIcon(appId: string) {
  let hash = 0;
  for (let i = 0; i < appId.length; i++) hash = (hash * 31 + appId.charCodeAt(i)) >>> 0;
  return APP_ICONS[hash % APP_ICONS.length];
}

const NUMBER_UNITS = ['', 'K', 'M', 'G', 'T', 'P'];
const ACCESS_EVENT_TYPES = new Set(['page_view', 'login_success', 'sso_auto_login']);
const REGION_LABELS = typeof Intl !== 'undefined' && 'DisplayNames' in Intl
  ? new Intl.DisplayNames(['en'], { type: 'region' })
  : null;

function roundToTwo(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function formatCompactNumber(value: number | string | null | undefined) {
  const numericValue = typeof value === 'string' ? Number(value) : value ?? 0;
  if (!Number.isFinite(numericValue)) return '0';

  let scaledValue = numericValue;
  let unitIndex = 0;
  while (Math.abs(scaledValue) >= 1000 && unitIndex < NUMBER_UNITS.length - 1) {
    scaledValue /= 1000;
    unitIndex += 1;
  }

  let roundedValue = roundToTwo(scaledValue);
  while (Math.abs(roundedValue) >= 1000 && unitIndex < NUMBER_UNITS.length - 1) {
    scaledValue = roundedValue / 1000;
    unitIndex += 1;
    roundedValue = roundToTwo(scaledValue);
  }

  const text = unitIndex === 0 && Number.isInteger(roundedValue) ? String(roundedValue) : roundedValue.toFixed(2).replace(/\.?0+$/, '');
  return `${text}${NUMBER_UNITS[unitIndex]}`;
}

function formatPercent(value: number) {
  return `${roundToTwo(value).toFixed(2)}%`;
}

function ExternalRegistrationStats({ authFetch }: { authFetch: (path: string, options?: any) => Promise<Response> }) {
  const fetchRef = React.useRef(authFetch);
  fetchRef.current = authFetch;
  const [granularity, setGranularity] = React.useState<'day' | 'month'>('day');
  const [report, setReport] = React.useState<any>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    let mounted = true;
    setLoading(true);
    setError('');
    fetchRef.current(`/admin/stats/external-registrations?granularity=${granularity}`)
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok || !data.ok) throw new Error(data.message || 'Unable to load registration statistics.');
        if (mounted) setReport(data);
      })
      .catch((cause) => { if (mounted) setError(cause.message || 'Unable to load statistics.'); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [granularity]);
  const channels = [
    { key: 'email', label: 'Email', color: '#3b82f6' },
    { key: 'github', label: 'GitHub', color: '#22c55e' },
    { key: 'google', label: 'Google', color: '#f97316' },
  ];
  return <section className="ui-card p-4 sm:p-6">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-xl font-semibold text-[var(--text-primary)]">External registrations</h2><p className="mt-1 text-sm text-[var(--text-secondary)]">Successful account creations · UTC+08:00</p></div>
      <div className="flex rounded-[8px] border border-[var(--border)] bg-[var(--surface-alt)] p-1" role="group" aria-label="Registration interval">
        {(['day', 'month'] as const).map((value) => <button key={value} className="ui-nav-pill px-4 py-2 text-sm capitalize" data-active={granularity === value} type="button" onClick={() => setGranularity(value)}>{value}</button>)}
      </div>
    </div>
    {loading ? <div className="flex h-52 items-center justify-center text-[var(--text-secondary)]"><Activity className="mr-2 h-4 w-4 animate-spin" /> Loading</div> : error ? <p className="text-sm text-[var(--danger)]">{error}</p> : report ? <>
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="ui-card-subtle p-3"><p className="text-xs text-[var(--text-secondary)]">Lifetime</p><p className="mt-1 text-2xl font-semibold text-[var(--text-primary)]">{report.lifetime_total}</p></div>
        {channels.map((channel) => <div key={channel.key} className="ui-card-subtle p-3"><p className="text-xs text-[var(--text-secondary)]">{channel.label} · selected period</p><p className="mt-1 text-2xl font-semibold text-[var(--text-primary)]">{report.by_channel?.[channel.key] ?? 0}</p></div>)}
      </div>
      <div className="h-56 w-full sm:h-64"><ResponsiveContainer width="100%" height="100%"><BarChart data={report.series || []} margin={{ top: 5, right: 5, left: -18, bottom: 5 }}><CartesianGrid stroke="var(--border)" vertical={false} /><XAxis dataKey="period" tick={{ fill: 'var(--text-secondary)', fontSize: 10 }} minTickGap={20} /><YAxis allowDecimals={false} tick={{ fill: 'var(--text-secondary)', fontSize: 11 }} /><RechartsTooltip /><Legend />{channels.map((channel) => <Bar key={channel.key} dataKey={channel.key} name={channel.label} stackId="registrations" fill={channel.color} />)}</BarChart></ResponsiveContainer></div>
      <p className="mt-4 text-xs text-[var(--text-tertiary)]">{report.from} to {report.to} · {report.total} in range · {report.pending} pending verification · history traceable from {report.coverage_start ? new Date(report.coverage_start).toLocaleDateString() : 'first recorded registration'}</p>
    </> : null}
  </section>;
}

function normalizeAnalyticsPayload(payload: any) {
  return {
    ...payload,
    data: Array.isArray(payload?.data)
      ? payload.data.map((row: Record<string, unknown>) => Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, typeof value === 'number' ? roundToTwo(value) : value])
      ))
      : []
  };
}

function isSupportedRegionCode(code: string) {
  return /^[A-Z]{2}$/.test(code) || /^\d{3}$/.test(code);
}

function getRegionLabel(code: string) {
  const normalizedCode = (code || '').toUpperCase();
  if (!normalizedCode || normalizedCode === 'UNKNOWN') return 'Unknown Region';
  if (!isSupportedRegionCode(normalizedCode)) return normalizedCode;
  try {
    return REGION_LABELS?.of(normalizedCode) || normalizedCode;
  } catch {
    return normalizedCode;
  }
}

function readFileAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Unable to read image file'));
    reader.readAsDataURL(file);
  });
}

function CountrySharePanel({ countries, topCountry, totalEvents }: { countries: Array<{ name: string; value: number }>; topCountry: string; totalEvents: number }) {
  const countryRows = countries.map((country) => {
    const code = String(country.name || '').toUpperCase();
    const percent = totalEvents > 0 ? (country.value / totalEvents) * 100 : 0;
    return {
      ...country,
      code,
      label: getRegionLabel(code),
      percent,
    };
  });

  return (
    <div className="bg-white/5 border border-white/10 rounded-[2.5rem] p-8 backdrop-blur-sm">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3 mb-8">
        <div>
          <h3 className="text-xl font-bold text-white flex items-center gap-2">
            <Globe className="text-cyan-300 w-5 h-5" />
            Visitor Regions
          </h3>
          <p className="text-sm text-white/45 mt-2">
            Country-level request proportions for the last 7 days, led by {getRegionLabel(topCountry)}.
          </p>
        </div>
        <div className="text-sm text-white/35">
          Top {countryRows.length} countries by access-event share.
        </div>
      </div>

      {countryRows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/10 bg-white/5 px-4 py-6 text-sm text-white/40">
          No country-level visitor data is available yet.
        </div>
      ) : (
        <div className="space-y-4">
          {countryRows.map((country, index) => (
            <div key={`${country.code}-${index}`} className="rounded-2xl border border-white/10 bg-white/5 px-4 py-4">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className={`inline-flex w-2.5 h-2.5 rounded-full ${index === 0 ? 'bg-amber-400' : 'bg-cyan-400'}`}></span>
                    <span className="text-white font-medium truncate">{country.label}</span>
                    <span className="text-xs text-white/35">{country.code}</span>
                  </div>
                  <p className="text-xs text-white/35 mt-1">
                    {formatCompactNumber(country.value)} requests
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-sm font-mono text-white/85">{formatPercent(country.percent)}</p>
                  <p className="text-xs text-white/35">of total visits</p>
                </div>
              </div>
              <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-white/5">
                <div
                  className={`h-full rounded-full ${index === 0 ? 'bg-amber-400' : 'bg-cyan-400'}`}
                  style={{ width: `${Math.min(100, Math.max(country.percent, 2))}%` }}
                ></div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function useDashboardBodyScrollLock(active: boolean) {
  useLayoutEffect(() => {
    if (!active) return;
    const scrollY = window.scrollY;
    const previous = {
      bodyOverflow: document.body.style.overflow,
      bodyPosition: document.body.style.position,
      bodyTop: document.body.style.top,
      bodyWidth: document.body.style.width,
      bodyPaddingRight: document.body.style.paddingRight,
      htmlOverflow: document.documentElement.style.overflow,
    };
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = 'hidden';
    document.body.style.position = 'fixed';
    document.body.style.top = `-${scrollY}px`;
    document.body.style.width = '100%';
    if (scrollbarWidth > 0) document.body.style.paddingRight = `${scrollbarWidth}px`;
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous.bodyOverflow;
      document.body.style.position = previous.bodyPosition;
      document.body.style.top = previous.bodyTop;
      document.body.style.width = previous.bodyWidth;
      document.body.style.paddingRight = previous.bodyPaddingRight;
      document.documentElement.style.overflow = previous.htmlOverflow;
      window.scrollTo(0, scrollY);
    };
  }, [active]);
}

function DashboardModalLayer({
  modalKey,
  onClose,
  children,
}: {
  modalKey: 'quota' | 'password' | null;
  onClose: () => void;
  children: React.ReactNode;
}) {
  if (typeof document === 'undefined') return null;
  const modal = modalKey ? (
    <motion.div
      key={modalKey}
      className="fixed inset-0 z-[2147483647] flex items-end justify-center overscroll-none bg-black/60 p-0 text-white backdrop-blur-sm md:items-center md:p-4"
      initial={false}
      animate={{ opacity: 1 }}
      exit={{ opacity: 1 }}
      transition={{ duration: 0.18, ease: [0.2, 0.8, 0.2, 1] }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <motion.div
        initial={{ opacity: 0, y: 28, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 20, scale: 0.985 }}
        transition={{ duration: 0.2, ease: [0.2, 0.8, 0.2, 1] }}
        className="relative h-dvh w-full overflow-hidden border border-white/10 bg-[#0B0F19] shadow-2xl md:h-auto md:max-h-[92dvh] md:max-w-md md:rounded-3xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 z-20 inline-flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white/60 shadow-lg transition-colors hover:bg-white/15 hover:text-white"
          aria-label="Close"
        >
          <XCircle className="h-5 w-5" />
        </button>
        <div className="ui-modal-scroll h-dvh touch-pan-y overflow-y-auto overscroll-contain p-6 pt-16 md:h-auto md:max-h-[92dvh]">
          {children}
        </div>
      </motion.div>
    </motion.div>
  ) : null;

  return createPortal(<AnimatePresence mode="wait">{modal}</AnimatePresence>, document.body);
}

function Dashboard() {
  const [credentials, setCredentials] = useState({ username: '', password: '' });
  const { theme, setTheme } = useThemeMode('dark');
  const [isLogged, setIsLogged] = useState(false);
  const [checkingAdminSession, setCheckingAdminSession] = useState(true);
  const [authHeader, setAuthHeader] = useState('');
  const [adminName, setAdminName] = useState('');
  const navigate = useNavigate();

  const adminTabs = ['users', 'apps', 'permissions', 'register', 'test-access', 'statistics', 'risk', 'my-security'];
  const [activeTab, setActiveTabState] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get('tab') || '';
    return adminTabs.includes(requested) ? requested : 'users';
  });
  // Keeps ?tab= in the address so a reload or a link (for example from a risk alert email) opens the same section.
  const setActiveTab = (tab: string) => {
    setActiveTabState(tab);
    const url = new URL(window.location.href);
    if (tab === 'users') url.searchParams.delete('tab'); else url.searchParams.set('tab', tab);
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  };
  const [navOpen, setNavOpen] = useState(false);
  // Phone navigation drawer: Escape closes it from anywhere, and focus moves into it when it opens.
  useEffect(() => {
    if (!navOpen) return;
    document.querySelector<HTMLElement>('#admin-sidebar nav button')?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setNavOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navOpen]);
  const [users, setUsers] = useState<any[]>([]);
  const [apps, setApps] = useState<any[]>([]);
  const [appVersionFilter,setAppVersionFilter]=useState("all");
  const [permissions, setPermissions] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  // Quota Modal
  const [quotaModal, setQuotaModal] = useState<any>(null);
  const [passwordModal, setPasswordModal] = useState<any>(null);
  const [createPasswordInput, setCreatePasswordInput] = useState('');
  const [overwritePasswordInput, setOverwritePasswordInput] = useState('');

  // Stats state
  const [statsData, setStatsData] = useState<any>(null);
  const [statsProblem, setStatsProblem] = useState<'' | 'not_configured' | 'unavailable'>('');
  const [loadingStats, setLoadingStats] = useState(false);

  // SSO Session Flow State
  const [ssoMode, setSsoMode] = useState(false);
  const [ssoAppId, setSsoAppId] = useState('');
  const [ssoRedirect, setSsoRedirect] = useState('');
  const [ssoLoading, setSsoLoading] = useState(false);
  const [ssoError, setSsoError] = useState('');
  const dashboardModalKey = quotaModal ? 'quota' : passwordModal ? 'password' : null;
  useDashboardBodyScrollLock(Boolean(dashboardModalKey));

  // Check login state & Auto SSO Trigger
  useEffect(() => {
    const searchParams = new URLSearchParams(window.location.search);
    const redirect = searchParams.get('redirect');
    const appId = searchParams.get('app_id') || searchParams.get('client_id');

    if (redirect && appId) {
      setSsoMode(true);
      setSsoAppId(appId);
      setSsoLoading(true);
      checkSsoSession(appId, redirect);
    }

    const saved = localStorage.getItem('sso_admin_auth');
    if (saved?.startsWith('Basic ')) {
      localStorage.removeItem('sso_admin_auth');
      localStorage.removeItem('sso_admin_name');
    }

    {
      let redirected = false;
      fetch(`${API_BASE}/api/auth/session/continue`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        .then((res) => res.ok ? res.json() : null)
        .then((data) => {
          if (data?.ok && (data.user?.role === 'admin' || data.role === 'admin') && data.token) {
            const header = `Bearer ${data.token}`;
            localStorage.setItem('sso_admin_auth', header);
            localStorage.setItem('sso_admin_name', data.user?.name || data.user?.username || 'Admin');
            setAuthHeader(header);
            setAdminName(data.user?.name || data.user?.username || 'Admin');
            setIsLogged(true);
          } else {
            localStorage.removeItem('sso_admin_auth');
            localStorage.removeItem('sso_admin_name');
            // A signed-in ordinary user belongs on their own account home, not on the sign-in page.
            return fetchCurrentUserSession().catch(() => null).then((user) => {
              // Leave the loading state on: rendering the signed-out branch here would redirect to /login again.
              redirected = true;
              navigate(user?.uuid ? '/user' : '/login', { replace: true });
            });
          }
        })
        .catch(() => null)
        .finally(() => { if (!redirected) setCheckingAdminSession(false); });
    }

    // Check for github errors
    const errorParam = searchParams.get('error');
    if (errorParam === 'github_not_bound') {
      toast.error('This GitHub account is not linked to any user.');
    } else if (errorParam === 'account_paused') {
      toast.error('Your account is paused.');
    }
  }, []);

  const checkSsoSession = async (appId: string, redirect: string) => {
    try {
      const res = await fetch(`${API_BASE}/api/auth/session/continue`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app_id: appId, redirect_uri: redirect }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (data.ok) {
            await fetch(`${API_BASE}/api/track`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ app_id: appId, uuid: data.user.uuid, event_type: 'sso_auto_login', duration_seconds: 0 })
            });
            window.location.href = data.redirect_to;
            return;
        }
      }
      if (typeof data.callback_url === 'string' && data.callback_url.startsWith('https://')) {
        setSsoRedirect(data.callback_url);
      } else {
        setSsoError(data.error || 'This application callback is unavailable.');
      }
    } catch (err) {
      console.error(err);
      setSsoError('Unable to validate the application callback. Please retry.');
    }
    setSsoLoading(false);
  };

  useEffect(() => {
    if (isLogged) {
      fetchUsers();
      fetchApps();
      fetchPermissions();
    }
  }, [isLogged]);

  const handleLogin = (e: React.FormEvent) => {
    e.preventDefault();
    fetch(`${API_BASE}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ username: credentials.username, password: credentials.password, app_id: 'auth-center' }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Invalid credentials');
        if (data.role !== 'admin') throw new Error('Admin role required');
        const header = `Bearer ${data.token || data.jwt}`;
        localStorage.setItem('sso_admin_auth', header);
        localStorage.setItem('sso_admin_name', data.name || data.username || credentials.username);
        setAuthHeader(header);
        setAdminName(data.name || data.username || credentials.username);
        setIsLogged(true);
      })
      .catch((err) => toast.error(err.message || 'Network error'));
  };

  const handleSsoLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSsoError('');
    try {
      const res = await fetch(`${API_BASE}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials)
      });
      const data = await res.json();
      if (!res.ok) {
        setSsoError(data.error || 'Login failed');
        return;
      }

      const verifyRes = await fetch(`${API_BASE}/api/verify?app_id=${ssoAppId}`, {
        headers: { 'Authorization': `Bearer ${data.token}` }
      });
      if (verifyRes.ok) {
        await fetch(`${API_BASE}/api/track`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ app_id: ssoAppId, uuid: data.uuid, event_type: 'login_success', duration_seconds: 0 })
        });
        window.location.href = `${ssoRedirect}${ssoRedirect.includes('?') ? '&' : '?'}token=${data.token}`;
      } else {
        setSsoError('You do not have permission to access this app.');
      }
    } catch (err: any) {
      setSsoError(err.message);
    }
  };

  const handlePasskeyLogin = async (e: React.MouseEvent) => {
    e.preventDefault();
    setSsoError('');
    try {
      const resp = await fetch(`${API_BASE}/api/passkey/generate-authentication-options`);
      const options = await resp.json();
      if (!resp.ok) throw new Error(options.error || 'Failed to get options');

      const attResp = await startAuthentication({ optionsJSON: options });

      const verifyResp = await fetch(`${API_BASE}/api/passkey/verify-authentication?app_id=${ssoAppId}&app_redirect=${encodeURIComponent(ssoRedirect)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(attResp)
      });
      const data = await verifyResp.json();
      if (verifyResp.ok && data.verified) {
        // Automatically redirect via token in JSON similar to GitHub login but client-side redirect
        if (data.token) {
          window.location.href = `${ssoRedirect}${ssoRedirect.includes('?') ? '&' : '?'}token=${data.token}`;
        }
      } else {
        throw new Error(data.error || 'Login failed');
      }
    } catch (err: any) {
      console.error(err);
      setSsoError(err.message || err.toString() || 'Passkey verification failed');
    }
  };

  const handleLogout = async () => {
    await fetch(`${API_BASE}/api/logout`, { method: 'POST', credentials: 'include' }).catch(() => null);
    localStorage.removeItem('sso_admin_auth');
    localStorage.removeItem('sso_admin_name');
    setAuthHeader('');
    setIsLogged(false);
    navigate('/login', { replace: true });
  };

  const authFetch = async (path: string, options: any = {}) => {
    let res = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers: { ...options.headers, 'Authorization': authHeader, 'Content-Type': 'application/json' }
    });
    if (res.status === 401) {
      const continued = await fetch(`${API_BASE}/api/auth/session/continue`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = continued.ok ? await continued.json() : null;
      if (data?.ok && data.user?.role === 'admin') {
        const nextHeader = `Bearer ${data.token}`;
        localStorage.setItem('sso_admin_auth', nextHeader);
        setAuthHeader(nextHeader);
        res = await fetch(`${API_BASE}${path}`, { ...options, headers: { ...options.headers, 'Authorization': nextHeader, 'Content-Type': 'application/json' } });
      } else {
        localStorage.removeItem('sso_admin_auth');
        setIsLogged(false);
        navigate('/login', { replace: true });
      }
    }
    return res;
  };

  const fetchUsers = async () => {
    setLoading(true);
    try {
      const res = await authFetch('/admin/users');
      if (res.ok) setUsers(await res.json());
    } finally {
      setLoading(false);
    }
  };

  const fetchApps = async () => {
    setLoading(true);
    try {
      const res = await authFetch('/admin/apps');
      if (res.ok) setApps(await res.json());
    } finally {
      setLoading(false);
    }
  };

  const fetchPermissions = async () => {
    const res = await authFetch('/admin/permissions');
    if (res.ok) setPermissions(await res.json());
  };

  const fetchStats = async () => {
    setLoadingStats(true);
    try {
      const res = await authFetch('/admin/stats/usage');
      if (res.ok) {
        const data = normalizeAnalyticsPayload(await res.json());
        setStatsData(data);
        setStatsProblem('');
      } else {
        const body = await res.json().catch(() => ({}));
        setStatsProblem(body.error === 'analytics_not_configured' ? 'not_configured' : 'unavailable');
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingStats(false);
    }
  };

  useEffect(() => {
    if (isLogged && activeTab === 'statistics' && !statsData) {
      fetchStats();
    }
  }, [activeTab, isLogged]);

  /* ----- Users API Actions ----- */
  const toggleUserStatus = async (uuid: string, currentStatus: string) => {
    const action = currentStatus === 'active' ? 'pause' : 'continue';
    const res = await authFetch(`/admin/users/${uuid}/${action}`, { method: 'POST' });
    if (res.ok) fetchUsers();
  };

  const deleteUser = async (uuid: string) => {
    if (!await askConfirm('The user and their sessions are removed from Auth Center.', { title: 'Delete this user?', confirmLabel: 'Delete user', tone: 'danger' })) return;
    const res = await authFetch(`/admin/users/${uuid}`, { method: 'DELETE' });
    if (res.ok) fetchUsers();
  };

  const createUser = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const avatarFile = fd.get('avatar');
    const body: any = {
      username: String(fd.get('username') || ''),
      name: String(fd.get('name') || ''),
      password: String(fd.get('password') || ''),
      cookie_expiry_days: Number(fd.get('cookie_expiry_days') || 7),
      birthday: String(fd.get('birthday') || '') || null,
    };

    if (avatarFile instanceof File && avatarFile.size > 0) {
      body.avatar_data = await readFileAsDataUrl(avatarFile);
    }

    try {
      const res = await authFetch('/admin/users', {
        method: 'POST',
        body: JSON.stringify(body)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Unable to create user');
      await fetchUsers();
      form.reset();
      setCreatePasswordInput('');
    } catch (error: any) {
      toast.error(error.message || 'Unable to create user');
    }
  };

  const overwriteUserPassword = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const password = String(fd.get('password') || '');
    if (!passwordModal?.uuid || !password) return;
    const problem = passwordProblem(password);
    if (problem) { toast.error(problem); return; }
    const res = await authFetch(`/admin/users/${passwordModal.uuid}/password`, {
      method: 'PUT',
      body: JSON.stringify({ password })
    });
    if (res.ok) {
      setPasswordModal(null);
      fetchUsers();
    } else {
      const data = await res.json().catch(() => ({}));
      toast.error(data.error || 'Unable to update password');
    }
  };

  /* ----- Apps API Actions ----- */
  const deleteApp = async (appId: string) => {
    if (!await askConfirm('Users lose access through this Legacy App registration.', { title: 'Delete this App?', confirmLabel: 'Delete App', tone: 'danger' })) return;
    const res = await authFetch(`/admin/apps/${appId}`, { method: 'DELETE' });
    if (res.ok) fetchApps();
  };

  /* ----- Permissions API Actions ----- */
  const togglePermission = async (uuid: string, app_id: string, currentlyHasAccess: boolean) => {
    const res = await authFetch('/admin/permissions', {
      method: currentlyHasAccess ? 'DELETE' : 'POST',
      body: JSON.stringify({ uuid, app_id })
    });
    if (res.ok) fetchPermissions();
  };

  const parseLimit = (val: FormDataEntryValue | null): number | null => {
    if (!val || (val as string).trim() === '') return null;
    const n = parseInt(val as string, 10);
    return isNaN(n) ? null : n;
  };

  const updateQuota = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const rpm = parseLimit(fd.get('rpm_limit'));
    const rpd = parseLimit(fd.get('rpd_limit'));
    const dailyTokenLimit = parseLimit(fd.get('daily_token_limit'));

    const res = await authFetch('/admin/permissions/quota', {
      method: 'PUT',
      body: JSON.stringify({
        uuid: quotaModal.uuid,
        app_id: quotaModal.app_id,
        rpm_limit: rpm,
        rpd_limit: rpd,
        daily_token_limit: dailyTokenLimit
      })
    });
    if (res.ok) {
      setQuotaModal(null);
      fetchPermissions();
    } else {
      const errData = await res.json().catch(() => ({}));
      toast.error('Failed to update quota: ' + (errData.error || res.status));
    }
  };

  if (ssoMode) {
    return (
      <div data-theme={theme} className="dashboard-theme fixed inset-0 overflow-y-auto">
        <div className="ui-auth-shell">
          <div className="absolute top-4 right-4 sm:top-6 sm:right-6">
            <ThemeToggle theme={theme} onChange={setTheme} />
          </div>
          <motion.div
            initial={{ opacity: 0, scale: 0.98, y: 18 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            className="ui-auth-card relative"
          >
            <div className="flex justify-center mb-6">
              <div className="ui-logo-badge">
                <Shield className="w-7 h-7" />
              </div>
            </div>
            <div className="text-center mb-8">
              <h2 className="text-[28px] leading-tight font-bold text-[var(--text-primary)]">Single Sign-On</h2>
              <p className="text-sm text-[var(--text-secondary)] mt-2">Continue to {ssoAppId}</p>
            </div>

            {ssoLoading ? (
              <div className="flex justify-center py-8">
                <Activity className="w-7 h-7 text-[var(--primary)] animate-spin" />
              </div>
            ) : !ssoRedirect ? (
              <p role="alert" className="rounded-xl bg-red-500/10 p-4 text-center text-sm text-red-300">{ssoError || 'This application callback is unavailable.'}</p>
            ) : (
              <form onSubmit={handleSsoLogin} className="space-y-4">
                {ssoError && (
                  <div className="rounded-[12px] border px-4 py-3 text-sm text-center" style={{ borderColor: 'color-mix(in srgb, var(--danger) 40%, var(--border))', background: 'color-mix(in srgb, var(--danger) 10%, var(--surface))', color: 'var(--danger)' }}>
                    {ssoError}
                  </div>
                )}

                <div className="space-y-2">
                  <label className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--text-tertiary)]">Account</label>
                  <input
                    type="text"
                    required
                    placeholder="User account"
                    value={credentials.username}
                    onChange={e => setCredentials({ ...credentials, username: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--text-tertiary)]">Password</label>
                  <input
                    type="password"
                    required
                    placeholder="Password"
                    value={credentials.password}
                    onChange={e => setCredentials({ ...credentials, password: e.target.value })}
                  />
                </div>

                <motion.button whileHover={{ y: -1 }} whileTap={{ scale: 0.99 }} className="ui-button-primary w-full">
                  Log In & Continue
                </motion.button>
                <Link
                  to={`/login?redirect=${encodeURIComponent(ssoRedirect)}&app_id=${encodeURIComponent(ssoAppId)}`}
                  className="ui-button-secondary w-full flex items-center justify-center gap-3 no-underline"
                >
                  <Mail className="w-5 h-5 text-[var(--primary)]" />
                  Continue with Email
                </Link>

                <div className="flex items-center gap-3 py-2">
                  <div className="h-px flex-1 bg-[var(--divider)]"></div>
                  <span className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--text-tertiary)]">Other options</span>
                  <div className="h-px flex-1 bg-[var(--divider)]"></div>
                </div>

                <motion.a
                  href={`${API_BASE}/api/github/login?app_redirect=${encodeURIComponent(ssoRedirect)}&app_id=${ssoAppId}`}
                  whileHover={{ y: -1 }}
                  whileTap={{ scale: 0.99 }}
                  className="ui-button-secondary w-full flex items-center justify-center gap-3 no-underline"
                >
                  <Github className="w-5 h-5" />
                  Continue with GitHub
                </motion.a>
                <motion.button
                  type="button"
                  onClick={handlePasskeyLogin}
                  whileHover={{ y: -1 }}
                  whileTap={{ scale: 0.99 }}
                  className="ui-button-secondary w-full flex items-center justify-center gap-3"
                >
                  <KeyRound className="w-5 h-5 text-[var(--primary)]" />
                  Continue with Passkey
                </motion.button>
              </form>
            )}
          </motion.div>
        </div>
        <LegalFooter />
      </div>
    );
  }

  if (!isLogged) {
    if (checkingAdminSession) return (
      <div data-theme={theme} className="dashboard-theme admin-session-loading min-h-dvh bg-[var(--bg)] text-[var(--text-primary)]" role="status" aria-live="polite">
        <div className="admin-session-loading-content">
          <span className="ui-logo-badge"><Activity className="h-5 w-5" /></span>
          <span className="font-semibold">Auth Center</span>
          <span className="text-sm text-[var(--text-secondary)]">Restoring your session...</span>
        </div>
      </div>
    );
    return <Navigate to="/login" replace />;
  }

  return (
    <div data-theme={theme} className="dashboard-theme fixed inset-0 overflow-hidden flex flex-col md:flex-row">
      {navOpen && <button type="button" className="fixed inset-0 z-30 md:hidden" style={{ background: 'rgb(0 0 0 / 0.4)', border: 0 }} aria-label="Close navigation" onClick={() => setNavOpen(false)} />}
      <motion.aside
        id="admin-sidebar"
        initial={{ opacity: 0 }} animate={{ opacity: 1 }}
        className={`ui-shell-sidebar ac-drawer fixed inset-y-0 left-0 z-40 w-[min(320px,86vw)] border-r md:static md:z-10 md:w-[280px] flex flex-col flex-shrink-0 ${navOpen ? 'is-open' : ''}`}
      >
        <div className="p-4 md:p-6">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="ui-logo-badge">
                <Activity className="w-5 h-5" />
              </div>
              <div>
                <p className="text-sm font-semibold text-[var(--text-primary)]">Auth Center</p>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">Unified identity workspace</p>
              </div>
            </div>
            <button type="button" onClick={() => setNavOpen(false)} className="ui-icon-button md:hidden" aria-label="Close navigation">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <nav aria-label="Admin sections" className="ui-modal-scroll flex flex-col overflow-y-auto px-4 pb-3 space-y-1 w-full">
          {[
            { id: 'users', icon: Users, label: 'Users' },
            { id: 'apps', icon: LayoutGrid, label: 'Applications' },
            { id: 'permissions', icon: KeyRound, label: 'Permissions' },
            { id: 'register', icon: Ticket, label: 'Register' },
            { id: 'test-access', icon: Shield, label: 'Test Access' },
            { id: 'statistics', icon: BarChart3, label: 'Statistics' },
            { id: 'risk', icon: ShieldAlert, label: 'Risk & alerts' },
            { id: 'my-security', icon: ShieldCheck, label: 'My sign-in & security' }
          ].map(tab => (
            <motion.button
              key={tab.id}
              data-active={activeTab === tab.id}
              whileTap={{ scale: 0.98 }}
              aria-current={activeTab === tab.id ? 'page' : undefined}
              onClick={() => { setActiveTab(tab.id); setNavOpen(false); }}
              className="ui-nav-pill flex-shrink-0 flex items-center gap-2 md:gap-3 px-4 py-2.5 md:py-2.5 font-medium transition-all duration-300"
            >
              <tab.icon className="w-5 h-5" />
              <span className="whitespace-nowrap">{tab.label}</span>
            </motion.button>
          ))}
        </nav>

      </motion.aside>

      <main className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden z-10 relative bg-[var(--bg)]">
        <AppTopBar
          menu={{ open: navOpen, onToggle: () => setNavOpen(open => !open), controls: 'admin-sidebar' }}
          account={{
            name: adminName || 'Admin', subtitle: 'Administrator', theme, onTheme: setTheme, onSignOut: handleLogout,
            links: [
              { label: 'My sign-in & security', href: '/dash?tab=my-security' },
              { label: 'Account security', href: '/admin/security' },
              { label: 'Billing administration', href: 'https://billing.aryuki.com/dash' },
              { label: 'User guide', href: '/user/docs' },
            ],
          }}
        />
        <div className="mx-auto w-full max-w-7xl flex-1 p-4 md:p-8 lg:p-10">
        <AnimatePresence mode="wait">
          <motion.div
            key={activeTab}
            initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }}
            transition={{ duration: 0.3 }}
            className="max-w-6xl mx-auto space-y-8"
          >
            {activeTab === 'users' && (
              <div>
                <header className="mb-8 flex justify-between items-center bg-white/5 p-6 rounded-3xl border border-white/10 backdrop-blur-md">
                  <div>
                    <h1 className="text-3xl font-bold mb-2">User Management</h1>
                    <p className="text-blue-200/60">Configure SSO identities and access status.</p>
                  </div>
                </header>

                <div className="grid lg:grid-cols-3 gap-8">
                  {/* Create form */}
                  <div className="min-w-0 lg:col-span-1">
                    <div className="bg-white/5 backdrop-blur-lg border border-white/10 p-6 rounded-3xl shadow-xl hover:shadow-purple-500/10 transition-shadow">
                      <h3 className="text-xl font-semibold mb-6 flex items-center gap-2">
                        <Plus className="text-purple-400 w-5 h-5" /> New User
                      </h3>
                      <form onSubmit={createUser} className="space-y-4">
                        <input name="username" placeholder="Username" required className="w-full bg-black/30 border border-white/5 rounded-xl px-4 py-3 focus:ring-2 focus:ring-purple-500 outline-none transition-all placeholder-white/30" />
                        <input name="name" placeholder="Full Name" required className="w-full bg-black/30 border border-white/5 rounded-xl px-4 py-3 focus:ring-2 focus:ring-purple-500 outline-none transition-all placeholder-white/30" />
                        <input name="password" type="password" placeholder="Password" required value={createPasswordInput} onChange={(event) => setCreatePasswordInput(event.target.value)} className="w-full bg-black/30 border border-white/5 rounded-xl px-4 py-3 focus:ring-2 focus:ring-purple-500 outline-none transition-all placeholder-white/30" />
                        <PasswordStrength password={createPasswordInput} />
                        <DatePicker name="birthday" placeholder="Birthday" />
                        <label className="block rounded-xl border border-dashed border-white/10 bg-black/20 px-4 py-3 text-sm text-white/60">
                          Avatar (optional)
                          <ImageFileInput name="avatar" />
                        </label>
                        <label htmlFor="create-user-session-days" className="block text-sm text-[var(--text-secondary)]">Session length (days)</label>
                        <input id="create-user-session-days" name="cookie_expiry_days" type="number" min="1" placeholder="Session length (days)" defaultValue={7} className="w-full bg-black/30 border border-white/5 rounded-xl px-4 py-3 focus:ring-2 focus:ring-purple-500 outline-none transition-all placeholder-white/30 text-white" />
                        <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} className="w-full bg-purple-600 hover:bg-purple-500 text-white font-medium py-3 rounded-xl shadow-lg transition-colors mt-2">
                          Create User
                        </motion.button>
                      </form>
                    </div>
                  </div>

                  {/* Users list */}
                  <div className="min-w-0 lg:col-span-2 space-y-4">
                    {loading ? <div className="text-center py-10 text-white/50 animate-pulse">Loading users...</div> :
                      users.map((u: any) => (
                        <motion.div
                          key={u.uuid}
                          initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }}
                          className="bg-white/5 hover:bg-white/10 backdrop-blur-md border border-white/10 p-5 rounded-2xl flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between transition-all group"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                              <Link to={`/@${u.username}`} className="font-semibold text-lg hover:underline text-purple-300 transition-colors flex items-center gap-1">
                                {u.name} <ExternalLink className="w-4 h-4 opacity-50" />
                              </Link>
                              <span className={`px-3 py-1 text-xs rounded-full font-medium ${u.status === 'active' ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'}`}>
                                {u.status.toUpperCase()}
                              </span>
                              <span className="text-xs text-[var(--text-secondary)]">{u.account_type === 'beta' ? 'Beta User' : 'User'}{u.creation_source && u.creation_source !== 'unrecorded' ? ` · ${({ self_registration: 'Self sign-up', register_code: 'Register code', oauth_google: 'Google sign-up', oauth_github: 'GitHub sign-up', admin: 'Created by admin', legacy_import: 'Legacy import' } as Record<string, string>)[u.creation_source] || u.creation_source}` : ''}</span>
                            </div>
                            <div className="mt-3 flex max-w-full flex-col gap-2 sm:flex-row sm:items-center">

                              <button
                                type="button"
                                className="rounded-xl border border-blue-500/30 bg-blue-500/15 px-3 py-2 text-xs font-semibold text-blue-300 hover:bg-blue-500/25"
                                onClick={() => setPasswordModal({ uuid: u.uuid, name: u.name, username: u.username })}
                              >
                                Overwrite password
                              </button>
                            </div>
                            <Link to={`/@${u.username}`} className="text-sm text-white/40 mt-1 hover:text-purple-300 hover:underline transition-colors block">
                              @{u.username} • Exp: {u.cookie_expiry_days} days
                            </Link>
                          </div>

                          <div className="flex items-center gap-2 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 transition-opacity">
                            <motion.button
                              whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.9 }}
                              onClick={() => toggleUserStatus(u.uuid, u.status)}
                              className={`p-2.5 rounded-xl shadow-lg ${u.status === 'active' ? 'bg-amber-500/20 text-amber-400 hover:bg-amber-500/40' : 'bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/40'}`}
                              title={u.status === 'active' ? 'Pause User' : 'Activate User'}
                            >
                              {u.status === 'active' ? <XCircle className="w-5 h-5" /> : <CheckCircle2 className="w-5 h-5" />}
                            </motion.button>
                            <motion.button
                              whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.9 }}
                              onClick={() => deleteUser(u.uuid)}
                              className="p-2.5 rounded-xl bg-red-500/20 text-red-400 hover:bg-red-500/40 shadow-lg"
                            >
                              <Trash2 className="w-5 h-5" />
                            </motion.button>
                          </div>
                        </motion.div>
                      ))
                    }
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'apps' && (
              <div>
                <header className="mb-8 bg-white/5 p-6 rounded-3xl border border-white/10 backdrop-blur-md">
                  <h1 className="text-3xl font-bold mb-2 text-transparent bg-clip-text bg-gradient-to-r from-blue-300 to-emerald-300">Registered Applications</h1>
                  <p className="text-blue-200/60">Manage OAuth-like clients and verifying entities.</p>
                </header>

                <div className="grid lg:grid-cols-3 gap-8">
                  <div className="min-w-0 lg:col-span-1">
                    <AppVersionForm onChanged={()=>void fetchApps()} />
                  </div>

                  <div className="min-w-0 lg:col-span-2 grid gap-4 grid-cols-1 md:grid-cols-2">
                    <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-3">
                      <p>{apps.filter(a=>a.app_version==="legacy").length} Legacy · {apps.filter(a=>a.app_version==="v2" && a.status!=="pending").length} V2</p>
                      <label>Version <select className="ui-input" value={appVersionFilter} onChange={event=>setAppVersionFilter(event.target.value)}><option value="all">All</option><option value="legacy">Legacy</option><option value="v2">V2</option></select></label>
                    </div>
                    {loading ? <div className="text-center py-10 text-white/50 col-span-2 animate-pulse">Loading apps...</div> :
                      apps.filter(a=>appVersionFilter==="all" || a.app_version===appVersionFilter).map((a: any) => (
                        <motion.div
                          key={a.app_id}
                          initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }}
                          className="bg-white/5 hover:bg-white/10 backdrop-blur-md border border-white/10 p-6 rounded-3xl flex flex-col justify-between transition-all group hover:shadow-2xl hover:shadow-emerald-500/10"
                        >
                          <Link to={`/app/${a.app_id}`} className="block h-full">
                            <div className="flex justify-between items-start mb-4">
                              {(() => {
                                const Icon = getAppIcon(a.app_id); return (
                                  <div className="p-3 bg-gradient-to-br from-purple-500/20 to-blue-500/20 text-purple-300 rounded-xl">
                                    <Icon className="w-6 h-6" />
                                  </div>
                                );
                              })()}
                            </div>
                            <h4 className="font-bold text-xl mb-1 text-white flex items-center gap-2">
                              {a.app_name}
                              {a.use_agent_limit === 1 && <span className="text-[10px] bg-emerald-500/20 text-emerald-300 px-2 py-0.5 rounded uppercase font-bold tracking-wider">Limit On</span>}
                              <span className={`text-[10px] px-2 py-0.5 rounded uppercase font-bold tracking-wider ${a.allow_cn_callback === 1 ? 'bg-blue-500/20 text-blue-200' : 'bg-white/10 text-white/50'}`}>
                                Alternate callback {a.allow_cn_callback === 1 ? 'enabled' : 'disabled'}
                              </span>
                            </h4>
                            <p className="text-xs font-mono text-emerald-300/70 mb-4">{a.app_id}</p>
                            <p className="mb-2 text-sm">{a.status==="pending"?"V2 registration pending":a.app_version==="v2"?"V2":"Legacy"}{a.billing_sync==="pending" && a.status!=="pending" ? " · Billing sync pending":""}</p>
                            {a.callback_url && <p className="text-sm text-white/50 bg-black/20 p-2 rounded-lg truncate" title={a.callback_url}>{a.callback_url}</p>}
                          </Link>
                          {a.app_version === "legacy" && <div className="mt-2 flex flex-wrap items-center gap-2">
                            <Link className="ui-button-secondary inline-flex" to={`/app/${encodeURIComponent(a.app_id)}#app-version`}>Convert to V2</Link>
                            <button type="button" className="ui-icon-button text-[var(--danger)]"
                              aria-label={`Delete ${a.app_name}`}
                              onClick={() => void deleteApp(a.app_id)}>
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </div>}
                        </motion.div>
                      ))
                    }
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'permissions' && (
              <PermissionMatrix authFetch={authFetch} />
            )}

            {activeTab === 'register' && (
              <RegisterCodeManager authFetch={authFetch} apps={apps} />
            )}

            {activeTab === 'risk' && <AdminRiskCenter />}
            {activeTab === 'my-security' && <AdminOwnSecurity />}

            {activeTab === 'test-access' && (
              <TestAccess authFetch={authFetch} apps={apps} />
            )}

            {activeTab === 'statistics' && (() => {
              const rawData = statsData?.data || [];
              const data = rawData.filter((item: any) => ACCESS_EVENT_TYPES.has(String(item.event_type || '')));

              // 1. KPI Aggregations
              const totalEvents = data.reduce((acc: number, c: any) => acc + (c.events || 0), 0);
              const uniqueUsers = new Set(data.map((c: any) => c.uuid)).size;
              const totalVisitsDisplay = formatCompactNumber(totalEvents);

              const getTop = (key: string) => {
                const map: any = {};
                data.forEach((c: any) => {
                  const val = c[key] || 'Unknown';
                  map[val] = (map[val] || 0) + (c.events || 0);
                });
                return Object.entries(map).sort((a: any, b: any) => b[1] - a[1])[0]?.[0] || 'N/A';
              };

              const topAppId = getTop('app_id');
              const topApp = apps.find(a => a.app_id === topAppId)?.display_name || topAppId;
              const topBrowser = getTop('browser');
              const topCountry = getTop('country');

              // 2. Daily Trends for AreaChart
              const dailyMap: any = {};
              data.forEach((c: any) => {
                const day = c.day || 'N/A';
                if (!dailyMap[day]) dailyMap[day] = { day, visits: 0, users: new Set() };
                dailyMap[day].visits += c.events;
                dailyMap[day].users.add(c.uuid);
              });
              const dailyData = Object.values(dailyMap).map((d: any) => ({
                day: d.day,
                visits: d.visits,
                users: d.users.size
              })).sort((a: any, b: any) => a.day.localeCompare(b.day));

              // 3. Category Data for Pie/Bar Charts
              const getBreakdown = (key: string, limit = 5): Array<{ name: string; value: number }> => {
                const map: Record<string, number> = {};
                data.forEach((c: any) => {
                  const val = c[key] || 'Unknown';
                  map[val] = (map[val] || 0) + (c.events || 0);
                });
                return Object.entries(map)
                  .map(([name, value]) => ({ name, value: Number(value) || 0 }))
                  .sort((a, b) => b.value - a.value)
                  .slice(0, limit);
              };

              const browsersData = getBreakdown('browser');
              const countriesData = getBreakdown('country', 10);
              const appsData = getBreakdown('app_id').map(item => ({
                ...item,
                name: apps.find(a => a.app_id === item.name)?.display_name || item.name
              }));

              const COLORS = ['#A855F7', '#3B82F6', '#10B981', '#F59E0B', '#EF4444'];

              return (
                <div className="space-y-8 pb-12">
                  <ExternalRegistrationStats authFetch={authFetch} />
                  <header className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white/5 p-8 rounded-[2.5rem] border border-white/10 backdrop-blur-xl mb-4 relative overflow-hidden group">
                    <div className="absolute inset-0 bg-gradient-to-r from-purple-500/10 to-blue-500/10 opacity-0 group-hover:opacity-100 transition-opacity duration-700"></div>
                    <div className="relative">
                      <h1 className="text-4xl font-bold text-white tracking-tight mb-2 flex items-center gap-3">
                        <BarChart3 className="text-purple-400 w-8 h-8" />
                        System Analytics
                      </h1>
                      <p className="text-white/50 text-lg">Access analytics for the last 7 days across your Auth ecosystem.</p>
                      <p className="text-white/30 text-sm mt-3">Counts page visits and sign-ins only.</p>
                    </div>
                    <div className="flex items-center gap-3 relative">
                      <button type="button" onClick={fetchStats} aria-label="Refresh statistics" className={`p-4 rounded-2xl border border-white/10 bg-white/5 text-white/70 hover:bg-white/10 transition-all hover:scale-105 active:scale-95 ${loadingStats ? 'opacity-50 cursor-not-allowed' : ''}`}>
                        <Activity className={`w-6 h-6 ${loadingStats ? 'animate-spin' : ''}`} />
                      </button>
                    </div>
                  </header>

                  {statsProblem && (
                    <div role="status" className="ui-card-subtle p-4 text-sm text-[var(--text-secondary)]">
                      {statsProblem === 'not_configured'
                        ? 'Visitor analytics are not set up for this deployment yet, so the figures below are empty. Registration statistics above are recorded separately.'
                        : 'Visitor analytics are temporarily unavailable. Try refreshing in a few minutes.'}
                    </div>
                  )}

                  {/* KPI Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                    {[
                      { label: 'Total Visits', value: totalVisitsDisplay, sub: 'Page visits and sign-ins', icon: Activity, color: 'blue' },
                      { label: 'Unique Visitors', value: uniqueUsers, sub: 'Distinct user IDs', icon: Users, color: 'purple' },
                      { label: 'Top Browser', value: topBrowser, sub: 'Preferred environment', icon: Globe, color: 'emerald' },
                      { label: 'Hot Application', value: topApp, sub: 'Most active access source', icon: Zap, color: 'amber' },
                    ].map((kpi, idx) => (
                      <motion.div
                        initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: idx * 0.1 }}
                        key={kpi.label} className="bg-white/5 border border-white/10 p-6 rounded-[2rem] hover:bg-white/10 transition-all cursor-default group"
                      >
                        <div className={`p-3 rounded-2xl bg-${kpi.color}-500/10 text-${kpi.color}-400 w-fit mb-4 group-hover:scale-110 transition-transform`}>
                          <kpi.icon className="w-6 h-6" />
                        </div>
                        <p className="text-white/40 text-sm font-medium mb-1">{kpi.label}</p>
                        <p className="text-3xl font-bold text-white mb-1 truncate">
                          {loadingStats ? '...' : typeof kpi.value === 'number' ? formatCompactNumber(kpi.value) : kpi.value}
                        </p>
                        <p className="text-xs text-white/20">{kpi.sub}</p>
                      </motion.div>
                    ))}
                  </div>

                  {/* Trends Chart */}
                  <div className="bg-white/5 border border-white/10 rounded-[2.5rem] p-8 backdrop-blur-sm">
                    <div className="flex items-center justify-between mb-8">
                      <h3 className="text-xl font-bold text-white flex items-center gap-2"><Clock className="text-purple-400 w-5 h-5" /> Traffic Distribution</h3>
                      <div className="flex gap-4 text-xs">
                        <span className="flex items-center gap-1.5 text-purple-400"><div className="w-2 h-2 rounded-full bg-purple-500"></div> Visits</span>
                        <span className="flex items-center gap-1.5 text-blue-400"><div className="w-2 h-2 rounded-full bg-blue-500"></div> Unique Users</span>
                      </div>
                    </div>
                    <div className="h-[400px] w-full min-w-0 min-h-[400px]">
                      <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={320}>
                        <AreaChart data={dailyData}>
                          <defs>
                            <linearGradient id="colorVisits" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#A855F7" stopOpacity={0.3} /><stop offset="95%" stopColor="#A855F7" stopOpacity={0} /></linearGradient>
                            <linearGradient id="colorUsers" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#3B82F6" stopOpacity={0.3} /><stop offset="95%" stopColor="#3B82F6" stopOpacity={0} /></linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" vertical={false} />
                          <XAxis dataKey="day" axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.3)', fontSize: 12 }} dy={10} />
                          <YAxis axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.3)', fontSize: 12 }} tickFormatter={(value) => formatCompactNumber(value)} />
                          <RechartsTooltip
                            contentStyle={{ backgroundColor: '#0F172A', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '16px', color: '#fff' }}
                            itemStyle={{ color: '#fff' }}
                            formatter={(value: number | string) => formatCompactNumber(value)}
                          />
                          <Area type="monotone" dataKey="visits" stroke="#A855F7" fillOpacity={1} fill="url(#colorVisits)" strokeWidth={3} />
                          <Area type="monotone" dataKey="users" stroke="#3B82F6" fillOpacity={1} fill="url(#colorUsers)" strokeWidth={3} />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* Breakdowns */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                    {/* Top Apps */}
                    <div className="bg-white/5 border border-white/10 rounded-[2.5rem] p-8">
                      <h3 className="text-xl font-bold text-white mb-6 flex items-center gap-2"><Zap className="text-amber-400 w-5 h-5" /> Activity by Application</h3>
                      <div className="space-y-4">
                        {appsData.map((app: any, i) => (
                          <div key={app.name} className="flex items-center gap-4 group">
                            <div className="w-10 h-10 rounded-xl bg-white/5 flex items-center justify-center text-white/40 font-bold border border-white/5 group-hover:border-purple-500/50 transition-colors">{i + 1}</div>
                            <div className="flex-1">
                              <div className="flex justify-between items-end mb-2">
                                <span className="text-white font-medium">{app.name}</span>
                                <span className="text-white/40 text-sm">{formatCompactNumber(app.value)} events</span>
                              </div>
                              <div className="w-full bg-white/5 h-2 rounded-full overflow-hidden">
                                <motion.div
                                  initial={{ width: 0 }} animate={{ width: `${totalEvents > 0 ? (app.value / totalEvents) * 100 : 0}%` }}
                                  className="h-full bg-gradient-to-r from-purple-500 to-blue-500 rounded-full"
                                />
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Geo / Browser Mix */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-8">
                      <div className="bg-white/5 border border-white/10 rounded-[2.5rem] p-8 flex flex-col items-center min-w-0">
                        <h3 className="text-lg font-bold text-white mb-6 self-start flex items-center gap-2"><Globe className="text-emerald-400 w-4 h-4" /> Countries</h3>
                        <div className="h-48 w-full min-w-0 min-h-[12rem]">
                          <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={160}>
                            <RePieChart>
                              <Pie data={countriesData} innerRadius={60} outerRadius={80} paddingAngle={5} dataKey="value">
                                {countriesData.map((entry, index) => (
                                  <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} stroke="none" />
                                ))}
                              </Pie>
                              <RechartsTooltip formatter={(value: number | string) => formatCompactNumber(value)} />
                            </RePieChart>
                          </ResponsiveContainer>
                        </div>
                        <div className="mt-4 w-full space-y-2">
                          {countriesData.map((c, i) => (
                            <div key={c.name} className="flex justify-between text-xs items-center text-white/70">
                              <span className="flex items-center gap-2"><div className="w-2 h-2 rounded-full" style={{ backgroundColor: COLORS[i % COLORS.length] }}></div> {getRegionLabel(c.name)}</span>
                              <span className="text-white/30 font-mono">{formatPercent(totalEvents > 0 ? (c.value / totalEvents) * 100 : 0)}</span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="bg-white/5 border border-white/10 rounded-[2.5rem] p-8 flex flex-col items-center min-w-0">
                        <h3 className="text-lg font-bold text-white mb-6 self-start flex items-center gap-2"><PieChart className="text-blue-400 w-4 h-4" /> Browsers</h3>
                        <div className="h-48 w-full min-w-0 min-h-[12rem]">
                          <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={160}>
                            <RePieChart>
                              <Pie data={browsersData} innerRadius={60} outerRadius={80} paddingAngle={5} dataKey="value">
                                {browsersData.map((entry, index) => (
                                  <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} stroke="none" />
                                ))}
                              </Pie>
                              <RechartsTooltip formatter={(value: number | string) => formatCompactNumber(value)} />
                            </RePieChart>
                          </ResponsiveContainer>
                        </div>
                        <div className="mt-4 w-full space-y-2">
                          {browsersData.map((b, i) => (
                            <div key={b.name} className="flex justify-between text-xs items-center text-white/70">
                              <span className="flex items-center gap-2"><div className="w-2 h-2 rounded-full" style={{ backgroundColor: COLORS[i % COLORS.length] }}></div> {b.name}</span>
                              <span className="text-white/30 font-mono">{formatPercent(totalEvents > 0 ? (b.value / totalEvents) * 100 : 0)}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  <CountrySharePanel countries={countriesData} topCountry={topCountry} totalEvents={totalEvents} />

                </div>
              )
            })()}
          </motion.div>
        </AnimatePresence>
        </div>

        <DashboardModalLayer
          modalKey={dashboardModalKey}
          onClose={() => {
            setQuotaModal(null);
            setPasswordModal(null);
          }}
        >
          {quotaModal ? (
            <>
              <h2 className="mb-1 text-2xl font-bold text-blue-300">Usage Limits</h2>
              <p className="mb-6 border-b border-white/10 pb-4 text-sm text-white/50">Configure quota for {quotaModal.user_name} on {quotaModal.app_name}. Blank = unlimited; 0 = no usage.</p>
              <form onSubmit={updateQuota} className="space-y-4">
                <div>
                  <label className="mb-1 block text-sm font-medium text-white/70">Requests Per Minute (RPM)</label>
                  <input name="rpm_limit" type="number" min="0" step="1" defaultValue={quotaModal.rpm_limit ?? ''} placeholder="Unlimited" className="w-full rounded-xl border border-white/5 bg-black/30 px-4 py-3 outline-none transition-all placeholder-white/20 focus:ring-2 focus:ring-blue-500" />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-white/70">Requests Per Day (RPD)</label>
                  <input name="rpd_limit" type="number" min="0" step="1" defaultValue={quotaModal.rpd_limit ?? ''} placeholder="Unlimited" className="w-full rounded-xl border border-white/5 bg-black/30 px-4 py-3 outline-none transition-all placeholder-white/20 focus:ring-2 focus:ring-blue-500" />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-white/70">Tokens Per Day</label>
                  <input name="daily_token_limit" type="number" defaultValue={quotaModal.daily_token_limit ?? ''} placeholder="Unlimited" min="0" step="1" className="w-full rounded-xl border border-white/5 bg-black/30 px-4 py-3 outline-none transition-all placeholder-white/20 focus:ring-2 focus:ring-blue-500" />
                </div>
                <div className="flex justify-end gap-3 pt-4">
                  <button type="button" onClick={() => setQuotaModal(null)} className="rounded-xl border border-white/10 px-5 py-2.5 transition-colors hover:bg-white/5">Cancel</button>
                  <button type="submit" className="rounded-xl bg-blue-600 px-5 py-2.5 font-medium text-white shadow-lg transition-colors hover:bg-blue-500">Save Quota</button>
                </div>
              </form>
            </>
          ) : passwordModal ? (
            <>
              <h2 className="mb-1 text-2xl font-bold text-blue-300">Overwrite Password</h2>
              <p className="mb-6 border-b border-white/10 pb-4 text-sm text-white/50">Set a new password for {passwordModal.name || passwordModal.username}.</p>
              <form onSubmit={overwriteUserPassword} className="space-y-4">
                <div>
                  <label className="mb-1 block text-sm font-medium text-white/70">New Password</label>
                  <input name="password" type="text" required value={overwritePasswordInput} onChange={(event) => setOverwritePasswordInput(event.target.value)} className="w-full rounded-xl border border-white/5 bg-black/30 px-4 py-3 outline-none transition-all placeholder-white/20 focus:ring-2 focus:ring-blue-500" />
                  <PasswordStrength password={overwritePasswordInput} />
                </div>
                <div className="flex justify-end gap-3 pt-4">
                  <button type="button" onClick={() => setPasswordModal(null)} className="rounded-xl border border-white/10 px-5 py-2.5 transition-colors hover:bg-white/5">Cancel</button>
                  <button type="submit" className="rounded-xl bg-blue-600 px-5 py-2.5 font-medium text-white shadow-lg transition-colors hover:bg-blue-500">Save Password</button>
                </div>
              </form>
            </>
          ) : null}
        </DashboardModalLayer>
        <LegalFooter />
      </main>
    </div>
  );
}

// Pre-redesign "/:uuid" addresses; any other single segment is not an account page.
function LegacyUuidRoute() {
  const location = useLocation();
  return /^\/[0-9a-f-]{36}\/?$/i.test(location.pathname) ? <LegacyAccountRedirect /> : <LandingPage />;
}

export default function App() {
  const location = useLocation();
  useEffect(() => {
    if (location.pathname === '/privacy') window.scrollTo(0, 0);
  }, [location.pathname]);
  useEffect(() => {
    trackGoogleAnalyticsPageView(location.pathname);
  }, [location.pathname]);

  const isProfileMatch = location.pathname.match(/^\/@([^/]+)\/?$/);
  const footerIsRenderedByPage = location.pathname === '/' || location.pathname === '/dash'
    || ['/login', '/accounts/choose', '/register', '/register/code', '/register/email', '/welcomenewuser', '/verify-email', '/forgot-password', '/reset-password', '/mfa/challenge'].includes(location.pathname);

  if (isProfileMatch) {
    return (
      <div className="ac-page-shell">
        <Routes>
          <Route path={location.pathname} element={<UserProfile usernameOverride={decodeURIComponent(isProfileMatch[1])} />} />
        </Routes>
        <LegalFooter />
      </div>
    );
  }

  const routes = (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/dash" element={<Dashboard />} />
      <Route path="/dev/docs" element={<DocsLanguageRedirect />} />
      <Route path="/dev/docs/en" element={<SubappDocsPage />} />
      <Route path="/dev/docs/ja" element={<SubappDocsPage />} />
      <Route path="/dev/docs/:docSlug" element={<DocsLanguageRedirect />} />
      <Route path="/dev/docs/zh/:docSlug" element={<DocsLanguageRedirect />} />
      <Route path="/dev/docs/en/:docSlug" element={<SubappDocsPage />} />
      <Route path="/dev/docs/ja/:docSlug" element={<SubappDocsPage />} />
      <Route path="/dev/:name" element={<TestIdentityDevPage />} />
      <Route path="/preview" element={<TestIdentityPreview />} />
      <Route path="/admin/passkey" element={<Navigate to="/dash?tab=my-security" replace />} />
      <Route path="/admin/security" element={<AdminSecurityPage />} />
      <Route path="/privacy" element={<PrivacyPolicy />} />
      <Route path="/login" element={<EmailLoginPage />} />
      <Route path="/accounts/choose" element={<AccountChooser />} />
      <Route path="/mfa/challenge" element={<MfaChallengePage />} />
      <Route path="/register/email" element={<Navigate to="/register" replace />} />
      <Route path="/register/code" element={<Navigate to="/register" replace />} />
      <Route path="/register" element={<RegisterEmailPage />} />
      <Route path="/welcomenewuser" element={<WelcomeNewUserPage />} />
      <Route path="/verify-email" element={<VerifyEmailNoticePage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/account/security" element={<LegacyAccountRedirect to="security" />} />
      <Route path="/account/notifications" element={<LegacyAccountRedirect to="notifications" />} />
      <Route path="/user/docs" element={<DocsLanguageRedirect />} />
      <Route path="/user/docs/zh" element={<DocsLanguageRedirect />} />
      <Route path="/user/docs/en" element={<UserDocsPage />} />
      <Route path="/user/docs/ja" element={<UserDocsPage />} />
      <Route path="/user" element={<UserIndexRedirect />} />
      <Route path="/user/:index/*" element={<UserArea />} />
      <Route path="/users/*" element={<UserLogin />} />
      <Route path="/session" element={<LegacyAccountRedirect to="security/devices" />} />
      <Route path="/:uuid/edit" element={<LegacyAccountRedirect to="personal-info" />} />
      <Route path="/:uuid/change-password" element={<LegacyAccountRedirect to="security/password" />} />
      <Route path="/:uuid/passkey" element={<LegacyAccountRedirect to="security/passkeys" />} />
      <Route path="/:uuid" element={<LegacyUuidRoute />} />
      <Route path="/app/:appId" element={<AppDetails />} />
      <Route path="/*" element={<LandingPage />} />
    </Routes>
  );
  if (footerIsRenderedByPage) return routes;
  return <div className="ac-page-shell">{routes}<LegalFooter className={location.pathname.startsWith('/app/') ? 'ac-app-details-footer' : ''} /></div>;
}

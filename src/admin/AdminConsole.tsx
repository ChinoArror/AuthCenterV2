import React from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { startAuthentication } from '@simplewebauthn/browser';
import {
  Activity, BarChart3, BookOpen, ChevronDown, ChevronsLeft, ChevronsRight, Github, KeyRound, LayoutDashboard, LayoutGrid, Mail, Menu, Receipt,
  Bot, FileClock, HeartPulse, ScrollText, Shield, ShieldAlert, ShieldCheck, Ticket, Users,
} from 'lucide-react';
import { toast } from '../ui';
import { useThemeMode, ThemeToggle } from '../theme';
import { fetchCurrentUserSession } from '../userSession';
import { hasConsoleAccess } from '../adminSessionClient';
import { AccountMenu } from '../AppTopBar';
import { AccountNotices } from '../AccountNotices';
import LegalFooter from '../LegalFooter';
import PermissionMatrix from '../PermissionMatrix';
import Registration from './Registration';
import TestAccessAdmin from './TestAccessAdmin';
import { AdminOwnSecurity, AdminRiskCenter } from '../AdminSecurityCenter';
import { PageHeader } from './kit';
import { billingOrigin } from '../billingLink';
import AdminOverview from './Overview';
import AdminUsers from './Users';
import AdminApps from './Apps';
import AdminStatistics from './Statistics';
import { AdminMcp } from '../McpAgents';
import { EmailInsights, McpAudit, SystemAudit, SystemHealth } from './Insights';

export type AuthFetch = (path: string, options?: RequestInit & { headers?: Record<string, string> }) => Promise<Response>;
const API_BASE = '';

// Administration console for AuthCenter: wide, compact and grouped by task. Identity is established only by the
// server session (session/continue); this component never trusts URL parameters or stored state for identity.
const groups: Array<{ id: string; label: string; items: Array<{ id: string; label: string; icon: React.ComponentType<{ size?: number }> }> }> = [
  { id: 'identity', label: 'Identity', items: [{ id: 'users', label: 'Users', icon: Users }, { id: 'register', label: 'Registration', icon: Ticket }] },
  { id: 'apps', label: 'Applications', items: [{ id: 'apps', label: 'Applications', icon: LayoutGrid }, { id: 'permissions', label: 'Legacy App access', icon: KeyRound }, { id: 'test-access', label: 'Test access', icon: Shield }, { id: 'mcp', label: 'AI agents (MCP)', icon: Bot }] },
  { id: 'security', label: 'Security', items: [{ id: 'risk', label: 'Risk and alerts', icon: ShieldAlert }, { id: 'audit', label: 'System audit', icon: ScrollText }, { id: 'mcp-audit', label: 'MCP audit', icon: FileClock }, { id: 'my-security', label: 'My sign-in and security', icon: ShieldCheck }] },
  { id: 'insights', label: 'Insights', items: [{ id: 'statistics', label: 'Statistics', icon: BarChart3 }, { id: 'health', label: 'System health', icon: HeartPulse }, { id: 'email', label: 'Email', icon: Mail }] },
];
const tabs = ['overview', ...groups.flatMap(group => group.items.map(item => item.id))];

export default function AdminConsole() {
  const navigate = useNavigate();
  const { theme, setTheme } = useThemeMode('light');
  const params = new URLSearchParams(window.location.search);
  const ssoTarget = params.get('redirect') && (params.get('app_id') || params.get('client_id')) ? { redirect: params.get('redirect')!, appId: (params.get('app_id') || params.get('client_id'))! } : null;
  const [state, setState] = React.useState<'checking' | 'ready' | 'signed-out'>('checking');
  const [authHeader, setAuthHeader] = React.useState('');
  const [adminName, setAdminName] = React.useState('Admin');
  const [tab, setTabState] = React.useState(() => { const requested = params.get('tab') || 'overview'; return tabs.includes(requested) ? requested : 'overview'; });
  const [apps, setApps] = React.useState<any[]>([]);
  const [navOpen, setNavOpen] = React.useState(false);
  const stored = (() => { try { return JSON.parse(localStorage.getItem('auth-admin-nav') || '{}'); } catch { return {}; } })();
  const [collapsed, setCollapsed] = React.useState<boolean>(Boolean(stored.rail));
  const [closedGroups, setClosedGroups] = React.useState<Record<string, boolean>>(stored.groups || {});
  React.useEffect(() => { try { localStorage.setItem('auth-admin-nav', JSON.stringify({ rail: collapsed, groups: closedGroups })); } catch { /* storage unavailable */ } }, [collapsed, closedGroups]);
  React.useEffect(() => {
    if (!navOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setNavOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navOpen]);

  const setTab = (next: string) => {
    setTabState(next); setNavOpen(false);
    const url = new URL(window.location.href);
    if (next === 'overview') url.searchParams.delete('tab'); else url.searchParams.set('tab', next);
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    document.getElementById('main-content')?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  };
  React.useEffect(() => {
    const onPop = () => { const requested = new URLSearchParams(location.search).get('tab') || 'overview'; setTabState(tabs.includes(requested) ? requested : 'overview'); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  React.useEffect(() => {
    if (ssoTarget) return;
    let redirected = false;
    fetch(`${API_BASE}/api/auth/session/continue`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(res => res.ok ? res.json() : null)
      .then(async data => {
        if (await hasConsoleAccess(data)) {
          setAuthHeader(`Bearer ${data.token}`);
          // Existing admin panels (risk, own security) read the bearer through adminSessionClient.
          localStorage.setItem('sso_admin_auth', `Bearer ${data.token}`);
          localStorage.setItem('sso_admin_name', data.user?.name || data.user?.username || 'Admin');
          setAdminName(data.user?.name || data.user?.username || 'Admin');
          setState('ready');
        } else {
          localStorage.removeItem('sso_admin_auth'); localStorage.removeItem('sso_admin_name');
          return fetchCurrentUserSession().catch(() => null).then(user => { redirected = true; navigate(user?.uuid ? '/user' : '/login', { replace: true }); });
        }
      })
      .catch(() => setState('signed-out'))
      .finally(() => { if (!redirected) setState(current => current === 'checking' ? 'signed-out' : current); });
    const error = params.get('error');
    if (error === 'github_not_bound') toast.error('This GitHub account is not linked to any user.');
    else if (error === 'account_paused') toast.error('Your account is paused.');
  }, []);

  const authFetch: AuthFetch = React.useCallback(async (path, options = {}) => {
    const send = (header: string) => fetch(`${API_BASE}${path}`, { ...options, headers: { ...(options.headers || {}), Authorization: header, 'Content-Type': 'application/json' } });
    let res = await send(authHeader);
    if (res.status === 401) {
      const continued = await fetch(`${API_BASE}/api/auth/session/continue`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = continued.ok ? await continued.json() : null;
      if (await hasConsoleAccess(data)) { const next = `Bearer ${data.token}`; setAuthHeader(next); localStorage.setItem('sso_admin_auth', next); res = await send(next); }
      else { setState('signed-out'); navigate('/login', { replace: true }); }
    }
    return res;
  }, [authHeader, navigate]);

  const loadApps = React.useCallback(async () => {
    const res = await authFetch('/admin/apps');
    if (res.ok) setApps(await res.json());
  }, [authFetch]);
  React.useEffect(() => { if (state === 'ready') void loadApps(); }, [state]);

  const signOut = async () => {
    await fetch(`${API_BASE}/api/logout`, { method: 'POST', credentials: 'include' }).catch(() => null);
    localStorage.removeItem('sso_admin_auth'); localStorage.removeItem('sso_admin_name');
    setAuthHeader(''); setState('signed-out');
    navigate('/login', { replace: true });
  };

  if (ssoTarget) return <LegacySso appId={ssoTarget.appId} redirect={ssoTarget.redirect} theme={theme} setTheme={setTheme} />;
  if (state === 'checking') return <div className="loading-row" role="status" style={{ minHeight: '100dvh', justifyContent: 'center' }}><span className="spinner" aria-hidden="true" /> Restoring your administrator session…</div>;
  if (state === 'signed-out') return <Navigate to="/login" replace />;

  const current = groups.flatMap(group => group.items).find(item => item.id === tab);
  return <div className="admin-shell" data-density="compact" data-collapsed={collapsed} data-nav-open={navOpen} data-theme={theme}>
    {navOpen && <button type="button" className="nav-backdrop" aria-label="Close navigation" onClick={() => setNavOpen(false)} />}
    <aside id="admin-navigation" className="admin-side" aria-label="Administration">
      <div className="admin-side-head">
        <a className="brand" href="/dash"><span className="brand-mark" aria-hidden="true"><Shield size={17} /></span><span className="brand-name">Aryuki Account<small>Administration</small></span></a>
        <span className="tip collapse-button" data-place="bottom"><button type="button" className="btn btn-icon btn-sm" aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'} aria-pressed={collapsed} onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? <ChevronsRight size={16} aria-hidden="true" /> : <ChevronsLeft size={16} aria-hidden="true" />}</button><span className="tip-bubble" aria-hidden="true">{collapsed ? 'Expand' : 'Collapse'}</span></span>
      </div>
      <nav className="admin-nav" aria-label="Administration areas">
        <a className="nav-link" href="/dash" aria-current={tab === 'overview' ? 'page' : undefined} title={collapsed ? 'Overview' : undefined} onClick={event => { event.preventDefault(); setTab('overview'); }}><LayoutDashboard size={17} aria-hidden="true" /><span className="nav-label">Overview</span></a>
        {groups.map(group => <div key={group.id} className="nav-group">
          <button type="button" className="nav-group-toggle" aria-expanded={!closedGroups[group.id]} aria-controls={'group-' + group.id} onClick={() => setClosedGroups({ ...closedGroups, [group.id]: !closedGroups[group.id] })}><span>{group.label}</span><ChevronDown size={14} aria-hidden="true" /></button>
          <div id={'group-' + group.id} hidden={Boolean(closedGroups[group.id]) && !group.items.some(item => item.id === tab)}>
            {group.items.map(item => <a key={item.id} className="nav-link" href={'/dash?tab=' + item.id} aria-current={tab === item.id ? 'page' : undefined} title={collapsed ? item.label : undefined}
              onClick={event => { event.preventDefault(); setTab(item.id); }}><item.icon size={17} aria-hidden="true" /><span className="nav-label">{item.label}</span></a>)}
          </div>
        </div>)}
      </nav>
      <div className="admin-side-foot">
        <a className="nav-link" href="/user/docs/en/admin" title={collapsed ? 'Administrator guide' : undefined}><BookOpen size={17} aria-hidden="true" /><span className="nav-label">Administrator guide</span></a>
        <a className="nav-link" href={billingOrigin() + '/dash'} title={collapsed ? 'Billing administration' : undefined}><Receipt size={17} aria-hidden="true" /><span className="nav-label">Billing administration</span></a>
      </div>
    </aside>
    <div className="admin-main">
      <header className="topbar admin-topbar">
        <button type="button" className="btn btn-icon admin-menu-button" aria-controls="admin-navigation" aria-expanded={navOpen} aria-label="Open navigation" onClick={() => setNavOpen(!navOpen)}><Menu size={20} aria-hidden="true" /></button>
        <span className="subtle-text">{current ? current.label : 'Overview'}</span>
        <div className="topbar-actions">
          <AccountNotices />
          <AccountMenu name={adminName} subtitle="Platform Owner" theme={theme} onTheme={setTheme} onSignOut={signOut}
            links={[{ label: 'My sign-in and security', href: '/dash?tab=my-security' }, { label: 'Billing administration', href: billingOrigin() + '/dash' }, { label: 'Administrator guide', href: '/user/docs/en/admin' }]} />
        </div>
      </header>
      <main id="main-content" className="admin-content" tabIndex={-1}>
        {tab === 'overview' && <AdminOverview authFetch={authFetch} apps={apps} onOpen={setTab} />}
        {tab === 'users' && <AdminUsers authFetch={authFetch} />}
        {tab === 'apps' && <AdminApps authFetch={authFetch} apps={apps} reload={loadApps} />}
        {tab === 'permissions' && <PermissionMatrix authFetch={authFetch as any} />}
        {tab === 'register' && <Registration authFetch={authFetch as any} />}
        {tab === 'test-access' && <TestAccessAdmin authFetch={authFetch as any} apps={apps} />}
        {tab === 'risk' && <AdminRiskCenter />}
        {tab === 'my-security' && <AdminOwnSecurity />}
        {tab === 'statistics' && <AdminStatistics authFetch={authFetch} apps={apps} />}
        {tab === 'mcp' && <AdminMcp authFetch={authFetch as any} />}
        {tab === 'audit' && <SystemAudit authFetch={authFetch} />}
        {tab === 'mcp-audit' && <McpAudit authFetch={authFetch} />}
        {tab === 'health' && <SystemHealth authFetch={authFetch} />}
        {tab === 'email' && <EmailInsights authFetch={authFetch} />}
        <LegalFooter />
      </main>
    </div>
  </div>;
}

/** Legacy SSO entry (/dash?redirect=…&app_id=…) for Legacy Apps; behaviour unchanged, presentation updated. */
function LegacySso({ appId, redirect, theme, setTheme }: { appId: string; redirect: string; theme: 'light' | 'dark'; setTheme: (theme: 'light' | 'dark') => void }) {
  const [loading, setLoading] = React.useState(true);
  const [callback, setCallback] = React.useState('');
  const [error, setError] = React.useState('');
  const [credentials, setCredentials] = React.useState({ username: '', password: '' });
  React.useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/auth/session/continue`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app_id: appId, redirect_uri: redirect }) });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          await fetch(`${API_BASE}/api/track`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app_id: appId, uuid: data.user.uuid, event_type: 'sso_auto_login', duration_seconds: 0 }) });
          window.location.href = data.redirect_to; return;
        }
        if (typeof data.callback_url === 'string' && data.callback_url.startsWith('https://')) setCallback(data.callback_url);
        else setError(data.error || 'This application callback is unavailable.');
      } catch { setError('Unable to validate the application callback. Please retry.'); }
      setLoading(false);
    })();
  }, []);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setError('');
    try {
      const res = await fetch(`${API_BASE}/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(credentials) });
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Sign-in failed'); return; }
      const verify = await fetch(`${API_BASE}/api/verify?app_id=${encodeURIComponent(appId)}`, { headers: { Authorization: `Bearer ${data.token}` } });
      if (!verify.ok) { setError('You do not have permission to access this app.'); return; }
      await fetch(`${API_BASE}/api/track`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app_id: appId, uuid: data.uuid, event_type: 'login_success', duration_seconds: 0 }) });
      window.location.href = `${callback}${callback.includes('?') ? '&' : '?'}token=${data.token}`;
    } catch (cause: any) { setError(cause.message); }
  };
  const passkey = async () => {
    setError('');
    try {
      const resp = await fetch(`${API_BASE}/api/passkey/generate-authentication-options`);
      const options = await resp.json();
      if (!resp.ok) throw new Error(options.error || 'Failed to get options');
      const att = await startAuthentication({ optionsJSON: options });
      const verify = await fetch(`${API_BASE}/api/passkey/verify-authentication?app_id=${encodeURIComponent(appId)}&app_redirect=${encodeURIComponent(callback)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(att) });
      const data = await verify.json();
      if (verify.ok && data.verified && data.token) window.location.href = `${callback}${callback.includes('?') ? '&' : '?'}token=${data.token}`;
      else throw new Error(data.error || 'Sign-in failed');
    } catch (cause: any) { setError(cause.message || 'Passkey verification failed'); }
  };
  return <div data-theme={theme} className="ac-page-shell">
    <div className="ui-auth-shell">
      <div style={{ position: 'absolute', top: 16, right: 16 }}><ThemeToggle theme={theme} onChange={setTheme} /></div>
      <div className="ui-auth-card">
        <div className="stack-sm" style={{ justifyItems: 'center', textAlign: 'center', marginBottom: 20 }}>
          <span className="brand-mark" style={{ width: 44, height: 44 }} aria-hidden="true"><Shield size={22} /></span>
          <h1 style={{ fontSize: 'var(--text-2xl)' }}>Sign in to continue</h1>
          <p className="muted">to <strong>{appId}</strong></p>
        </div>
        {loading ? <div className="loading-row" style={{ justifyContent: 'center' }}><Activity size={18} aria-hidden="true" /> Checking your session…</div>
          : !callback ? <p role="alert" className="callout" data-tone="danger">{error || 'This application callback is unavailable.'}</p>
          : <form onSubmit={submit} className="stack">
            {error && <p role="alert" className="callout" data-tone="danger">{error}</p>}
            <label className="field"><span className="field-label">Username or email</span><input className="input" required autoComplete="username" value={credentials.username} onChange={e => setCredentials({ ...credentials, username: e.target.value })} /></label>
            <label className="field"><span className="field-label">Password</span><input className="input" type="password" required autoComplete="current-password" value={credentials.password} onChange={e => setCredentials({ ...credentials, password: e.target.value })} /></label>
            <button className="btn btn-primary btn-lg btn-block">Sign in and continue</button>
            <Link to={`/login?redirect=${encodeURIComponent(callback)}&app_id=${encodeURIComponent(appId)}`} className="btn btn-secondary btn-block"><Mail size={16} aria-hidden="true" />Use an email code</Link>
            <a href={`${API_BASE}/api/github/login?app_redirect=${encodeURIComponent(callback)}&app_id=${encodeURIComponent(appId)}`} className="btn btn-secondary btn-block"><Github size={16} aria-hidden="true" />Continue with GitHub</a>
            <button type="button" className="btn btn-secondary btn-block" onClick={passkey}><KeyRound size={16} aria-hidden="true" />Use a passkey</button>
          </form>}
      </div>
    </div>
    <LegalFooter />
  </div>;
}

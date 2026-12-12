import { billingOrigin, billingUrl } from './billingLink';
import React from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { startRegistration } from '@simplewebauthn/browser';
import {
  AppWindow, ArrowLeft, Bell, Bot, ChevronRight, CircleHelp, CreditCard, Edit2, Fingerprint, History, House, IdCard, Key, KeyRound,
  LaptopMinimal, Link2, LockKeyhole, Mail, Plus, Search, Shield, ShieldAlert, ShieldCheck, Smartphone, Tablet, Trash2, UserPlus,
} from 'lucide-react';
import { useThemeMode } from './theme';
import { AccountMenu } from './AppTopBar';
import { AccountNotices } from './AccountNotices';
import { Avatar, Modal, askConfirm, toast } from './ui';
import { API_BASE, type ActiveUserSession } from './userPortal';
import { EmailChangeCard, MfaSettings, PasswordCard } from './EmailAuthPages';
import { SessionOverview, SecurityTimeline, when, type SecurityDevice, type SecurityEvent, type SecuritySession } from './AccountSecurityPanels';
import { LinkedSignInSection, PersonalInfoSection } from './UserHome';
import {
  ACCOUNT_INVALID_EVENT, afterSignOut, currentAccountIndex, fetchAccounts, openAsAccount, parseAccountIndex, setAccountIndex, signOutAccount, type AccountList,
} from './accountRouting';
import { fetchMfaStatus, type MfaStatusResult } from './mfaClient';
import { VerifyPanel, goVerify, isReauthRequired, safeContinue, userRequester } from './SecurityVerify';
import { ConnectedAgents } from './McpAgents';

// The signed-in user area, Google Account style, addressed per account by a session-scoped index: /user/0, /user/1 ...
// The index is a routing hint only (see accountRouting.ts); every request is authorised by the server.

const BILLING_URL = billingUrl('/user');

/** Destinations that /user?to=... (legacy routes, sign-in redirects) may open. Anything else falls back to Home. */
const SECTIONS = ['', 'personal-info', 'personal-info/email', 'security', 'security/devices', 'security/activity', 'security/two-step',
  'security/passkeys', 'security/password', 'connections', 'agents', 'notifications'] as const;

type Me = { has_password: boolean; created_at?: string; last_login_at?: string | null };
type Overview = { current_session_id: string; sessions: SecuritySession[]; devices: SecurityDevice[]; mfa: { enabled: boolean; recovery_codes_left: number } };

const searchIndex = [
  { label: 'Name', to: 'personal-info', words: 'name profile personal info' },
  { label: 'Profile picture', to: 'personal-info', words: 'avatar photo picture image' },
  { label: 'Birthday', to: 'personal-info', words: 'birthday date of birth' },
  { label: 'Email', to: 'personal-info/email', words: 'email address contact recovery' },
  { label: 'Register code', to: 'personal-info', words: 'register code invite' },
  { label: 'Password', to: 'security/password', words: 'password change reset' },
  { label: '2-Step Verification', to: 'security/two-step', words: 'two step 2fa mfa authenticator totp verification otp' },
  { label: 'Recovery codes', to: 'security/two-step', words: 'recovery backup codes' },
  { label: 'Passkeys', to: 'security/passkeys', words: 'passkey webauthn security key fingerprint face' },
  { label: 'Your devices', to: 'security/devices', words: 'devices sessions signed in sign out phone computer' },
  { label: 'Security activity', to: 'security/activity', words: 'activity events history log alerts' },
  { label: 'Linked sign-in methods', to: 'connections', words: 'google github linked connected oauth' },
  { label: 'Apps you use', to: 'connections', words: 'apps applications third party access' },
  { label: 'Connected agents', to: 'agents', words: 'ai agents mcp chatgpt claude codex connected apps permissions authorizations' },
  { label: 'Notifications', to: 'notifications', words: 'notifications messages alerts inbox' },
];

/** /user and legacy addresses: open the browser's active account (or the chooser / sign-in). */
export function UserIndexRedirect() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const raw = params.get('to') || '';
  const to = (SECTIONS as readonly string[]).includes(raw) ? raw : '';
  // Linking Google or GitHub from an untrusted session comes back here: verify first, then return to Connections.
  const link = to === 'connections' && ['google', 'github'].includes(params.get('link') || '') ? params.get('link') : null;
  React.useEffect(() => {
    let cancelled = false;
    setAccountIndex(null);
    fetchAccounts().then((list) => {
      if (cancelled) return;
      if (list.active_index !== null && link) {
        const base = `/user/${list.active_index}`;
        navigate(`${base}/verify?` + new URLSearchParams({ continue: `${base}/connections?link=${link}` }), { replace: true });
      } else if (list.active_index !== null) navigate(`/user/${list.active_index}${to ? '/' + to : ''}`, { replace: true });
      else if (list.accounts.length) navigate('/accounts/choose', { replace: true });
      else navigate('/login', { replace: true });
    }).catch(() => { if (!cancelled) navigate('/login', { replace: true }); });
    return () => { cancelled = true; };
  }, [navigate, to, link]);
  return <div className="dashboard-theme ac-route-loading" role="status">Opening your account…</div>;
}

/** Old UUID-based or pre-redesign addresses. The UUID is never kept in the URL. */
export function LegacyAccountRedirect({ to = '' }: { to?: string }) {
  return <Navigate to={to ? `/user?to=${encodeURIComponent(to)}` : '/user'} replace />;
}

export default function UserArea() {
  const { index: raw } = useParams();
  const index = parseAccountIndex(raw);
  if (index === null) return <Navigate to="/user" replace />;
  // Set before children render so their first requests already carry this tab's account.
  setAccountIndex(index);
  return <AccountShell key={index} index={index} />;
}

function AccountShell({ index }: { index: number }) {
  const { theme, setTheme } = useThemeMode('light');
  const location = useLocation();
  const base = `/user/${index}`;
  const [list, setList] = React.useState<AccountList | null>(null);
  const [session, setSession] = React.useState<ActiveUserSession | null>(null);
  const [me, setMe] = React.useState<Me | null>(null);
  const [state, setState] = React.useState<'loading' | 'ready' | 'invalid' | 'error'>('loading');

  React.useEffect(() => () => { if (currentAccountIndex() === index) setAccountIndex(null); }, [index]);
  React.useEffect(() => {
    const onInvalid = (event: Event) => { if ((event as CustomEvent).detail?.index === index) setState('invalid'); };
    window.addEventListener(ACCOUNT_INVALID_EVENT, onInvalid);
    return () => window.removeEventListener(ACCOUNT_INVALID_EVENT, onInvalid);
  }, [index]);

  const load = React.useCallback(async () => {
    try {
      const accounts = await fetchAccounts();
      setList(accounts);
      if (!accounts.accounts.some((a) => a.index === index)) { setState('invalid'); return; }
      const [s, m] = await Promise.all([fetch(`${API_BASE}/api/user/session`, { credentials: 'include' }), fetch(`${API_BASE}/api/account/me`, { credentials: 'include' })]);
      if (s.status === 401 || s.status === 403) { setState('invalid'); return; }
      if (!s.ok) throw new Error();
      setSession(await s.json());
      if (m.ok) setMe((await m.json()).user);
      setState('ready');
    } catch { setState('error'); }
  }, [index]);
  React.useEffect(() => { void load(); }, [load]);

  // Browser history and other tabs: re-check when the tab becomes visible again.
  React.useEffect(() => {
    const onVisible = () => {
      if (document.hidden || state !== 'ready') return;
      fetchAccounts().then((accounts) => { setList(accounts); if (!accounts.accounts.some((a) => a.index === index)) setState('invalid'); }).catch(() => null);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [index, state]);

  const sub = location.pathname.slice(base.length).replace(/^\/|\/$/g, '');
  const isSubpage = sub.includes('/') || sub === 'verify';
  React.useEffect(() => {
    const titles: Record<string, string> = { verify: 'Verify it’s you', '': 'Home', 'personal-info': 'Personal info', security: 'Security & sign-in', connections: 'Connections', agents: 'Connected agents', notifications: 'Notifications' };
    document.title = `${titles[sub] ?? 'Aryuki Account'} · Aryuki Account`;
  }, [sub]);

  if (state === 'invalid') return <StaleAccount index={index} list={list} theme={theme} />;
  const self = list?.accounts.find((a) => a.index === index);
  const name = session?.name || session?.username || self?.name || '';

  return (
    <div data-theme={theme} className="dashboard-theme ua-root">
      <header className="ua-topbar">
        <Link to={base} className="ua-brand" aria-label="Aryuki Account home">
          <span className="ui-logo-badge h-9 w-9" aria-hidden="true"><Shield className="h-4 w-4" /></span>
          <span><strong>Aryuki</strong> Account</span>
        </Link>
        <div className="ua-topbar-search"><AccountSearch base={base} compact /></div>
        <div className="ua-topbar-actions">
          <a className="ui-icon-button" href="/user/docs" aria-label="Help"><CircleHelp size={20} aria-hidden="true" /></a>
          <AccountNotices />
          <AccountMenu name={name} subtitle={session?.username ? '@' + session.username : 'Personal account'} avatarUrl={session?.avatar_url || self?.avatar_url}
            email={session?.email || self?.email} theme={theme} onTheme={setTheme} multiAccount accountIndex={index}
            onSignOut={() => void signOutAccount(index).then((d) => afterSignOut(d.remaining))}
            links={[{ label: 'User guide', href: '/user/docs' }]} />
        </div>
      </header>

      <div className={`ua-body ${isSubpage ? 'ua-body--sub' : ''}`}>
        {!isSubpage && <Rail base={base} index={index} />}
        <main className="ua-main" id="main">
          {state === 'error' ? <section className="settings-card ua-card"><div className="ua-empty" role="alert">
            <p>Your account could not be loaded.</p><button type="button" className="ui-button-primary" onClick={() => { setState('loading'); void load(); }}>Try again</button></div></section>
            : state === 'loading' || !session ? <PageSkeleton />
            : <div className="ua-page" key={location.pathname}>
              <Routes>
                <Route index element={<Home session={session} base={base} index={index} list={list} />} />
                <Route path="personal-info" element={<PersonalInfoSection session={session} setSession={setSession} accountIndex={index} base={base} />} />
                <Route path="personal-info/email" element={<Subpage title="Email" back={`${base}/personal-info`}>
                  <section className="settings-card ua-card"><div className="ua-card-head"><h2>Your email</h2><p>Used to sign in, to recover your account and for important notices.</p></div>
                    <div className="ua-row ua-row--static"><span className="ua-row-icon" aria-hidden="true"><Mail size={20} /></span><span className="ua-row-label">{session.email || 'No email yet'}</span>
                      <span className="ua-row-value">{session.email ? (session.email_verified ? 'Verified' : 'Not verified') : 'Add an email so you can recover your account'}</span></div></section>
                  <EmailChangeCard />
                </Subpage>} />
                <Route path="security" element={<SecurityOverview base={base} me={me} />} />
                <Route path="security/devices" element={<Subpage title="Your devices" back={`${base}/security`}><DevicesPage /></Subpage>} />
                <Route path="security/activity" element={<Subpage title="Recent security activity" back={`${base}/security`}><ActivityPage /></Subpage>} />
                <Route path="security/two-step" element={<Subpage title="2-Step Verification" back={`${base}/security`}><MfaSettings /></Subpage>} />
                <Route path="security/passkeys" element={<Subpage title="Passkeys" back={`${base}/security`}><PasskeySection session={session} /></Subpage>} />
                <Route path="security/password" element={<Subpage title="Password" back={`${base}/security`}><PasswordCard hasPassword={me?.has_password !== false} onChanged={() => setMe((m) => m ? { ...m, has_password: true } : m)} /></Subpage>} />
                <Route path="connections" element={<Connections session={session} setSession={setSession} index={index} base={base} />} />
                <Route path="agents" element={<ConnectedAgents />} />
                <Route path="verify" element={<VerifyPage index={index} session={session} />} />
                <Route path="notifications" element={<div className="ua-stack"><header className="ua-page-head"><h1>Notifications</h1><p>Messages about your account, billing and Apps.</p></header><AccountNotices page embedded /></div>} />
                <Route path="*" element={<Navigate to={base} replace />} />
              </Routes>
            </div>}
        </main>
      </div>
    </div>
  );
}

function Rail({ base, index }: { base: string; index: number }) {
  const items = [
    { to: base, end: true, label: 'Home', icon: House, tone: 'blue' },
    { to: `${base}/personal-info`, label: 'Personal info', icon: IdCard, tone: 'green' },
    { to: `${base}/security`, label: 'Security & sign-in', icon: Shield, tone: 'violet' },
    { to: `${base}/connections`, label: 'Connections', icon: Link2, tone: 'amber' },
    { to: `${base}/agents`, label: 'Connected agents', icon: Bot, tone: 'teal' },
    { to: `${base}/notifications`, label: 'Notifications', icon: Bell, tone: 'rose' },
  ];
  const [busy, setBusy] = React.useState(false);
  return (
    <nav className="ua-rail" aria-label="Account sections">
      {items.map((item) => (
        <NavLink key={item.to} to={item.to} end={item.end} className="ua-rail-item" data-tone={item.tone}>
          <span className="ua-rail-icon" aria-hidden="true"><item.icon size={18} /></span>{item.label}
        </NavLink>
      ))}
      <button type="button" className="ua-rail-item" data-tone="teal" disabled={busy} onClick={() => {
        setBusy(true);
        openAsAccount(index, BILLING_URL).catch((e) => { toast(e.message, 'error'); setBusy(false); });
      }}>
        <span className="ua-rail-icon" aria-hidden="true"><CreditCard size={18} /></span>Payments & subscriptions
      </button>
    </nav>
  );
}

function AccountSearch({ base, compact = false }: { base: string; compact?: boolean }) {
  const navigate = useNavigate();
  const id = React.useId();
  const [query, setQuery] = React.useState('');
  const [focus, setFocus] = React.useState(false);
  const q = query.trim().toLowerCase();
  const results = q ? searchIndex.filter((item) => item.label.toLowerCase().includes(q) || item.words.includes(q)).slice(0, 6) : [];
  const go = (to: string) => { setQuery(''); navigate(`${base}/${to}`); };
  return (
    <div className={`ua-search ${compact ? 'ua-search--compact' : ''}`} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setFocus(false); }}>
      <Search size={compact ? 18 : 20} aria-hidden="true" />
      <input type="search" role="combobox" aria-autocomplete="list" value={query} placeholder="Search Aryuki Account" aria-label="Search Aryuki Account" aria-controls={id} aria-expanded={focus && !!q}
        onFocus={() => setFocus(true)} onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && results[0]) { e.preventDefault(); go(results[0].to); } if (e.key === 'Escape') setQuery(''); }} />
      {focus && q && (
        <ul id={id} className="ua-search-results" role="list">
          {results.length ? results.map((r) => <li key={r.label}><button type="button" onClick={() => go(r.to)}>{r.label}<ChevronRight size={16} aria-hidden="true" /></button></li>)
            : <li className="ua-search-empty">No settings match “{query}”.</li>}
        </ul>
      )}
    </div>
  );
}

function Subpage({ title, back, children }: { title: string; back: string; children: React.ReactNode }) {
  return (
    <div className="ua-stack ua-subpage">
      <header className="ua-subpage-head">
        <Link to={back} className="ui-icon-button" aria-label="Back"><ArrowLeft size={20} aria-hidden="true" /></Link>
        <h1>{title}</h1>
      </header>
      {children}
    </div>
  );
}

function PageSkeleton() {
  return <div className="ua-stack" role="status" aria-label="Loading your account">
    <div className="ua-skel ua-skel--avatar" /><div className="ua-skel ua-skel--title" /><div className="ua-skel ua-skel--card" /><div className="ua-skel ua-skel--card" />
  </div>;
}

/** Shown when /user/N no longer maps to a signed-in account of this browser (signed out, expired, or never existed). */
function StaleAccount({ index, list, theme }: { index: number; list: AccountList | null; theme: string }) {
  const others = list?.accounts || [];
  return (
    <div data-theme={theme} className="dashboard-theme grid min-h-dvh place-items-center bg-[var(--bg)] p-4 text-[var(--text-primary)]">
      <main className="settings-card w-full max-w-md" aria-labelledby="stale-title">
        <div className="grid justify-items-center gap-2 px-6 pb-4 pt-7 text-center">
          <span className="ui-logo-badge h-11 w-11" aria-hidden="true"><ShieldAlert className="h-5 w-5" /></span>
          <h1 id="stale-title" className="text-xl font-semibold">This account isn’t signed in</h1>
          <p className="text-sm text-[var(--text-secondary)]">Account {index} on this browser was signed out or its session ended. Choose an account to continue.</p>
        </div>
        <div className="menu-section" style={{ padding: 8 }}>
          {list === null && <p className="notice-empty" role="status">Loading accounts…</p>}
          {others.map((a) => (
            <a key={a.account_id} className="menu-item account-row" style={{ minHeight: 60 }} href={`/user/${a.index}`}>
              <Avatar src={a.avatar_url} label={a.name} size={40} />
              <span className="account-row-copy"><strong>{a.name}</strong><span>{a.email || '@' + a.username}</span></span>
              <ChevronRight size={18} aria-hidden="true" style={{ marginInlineStart: 'auto' }} />
            </a>
          ))}
          <a className="menu-item" href={'/accounts/add?' + new URLSearchParams({ continue: '/user' })} style={{ minHeight: 56 }}><UserPlus size={20} aria-hidden="true" /> Sign in to another account</a>
        </div>
      </main>
    </div>
  );
}

function useOverview() {
  const [overview, setOverview] = React.useState<Overview | null>(null);
  const [error, setError] = React.useState(false);
  const load = React.useCallback(async () => {
    try {
      const res = await fetch('/api/user/security/overview', { credentials: 'include' });
      if (!res.ok) throw new Error();
      setOverview(await res.json()); setError(false);
    } catch { setError(true); }
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  return { overview, error, load };
}

function useEvents(limit: number) {
  const [events, setEvents] = React.useState<SecurityEvent[] | null>(null);
  const [next, setNext] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  React.useEffect(() => {
    fetch(`/api/user/security/events?limit=${limit}`, { credentials: 'include' }).then((r) => r.ok ? r.json() : Promise.reject())
      .then((d) => { setEvents(d.events || []); setNext(d.next_before || null); }).catch(() => setEvents([]));
  }, [limit]);
  const more = async () => {
    if (!next || loading) return;
    setLoading(true);
    const data = await fetch(`/api/user/security/events?limit=${limit}&before=${encodeURIComponent(next)}`, { credentials: 'include' }).then((r) => r.ok ? r.json() : null).catch(() => null);
    if (data) { setEvents((cur) => [...(cur || []), ...data.events]); setNext(data.next_before); }
    setLoading(false);
  };
  return { events, next, more, loading };
}

const DeviceIcon = ({ type }: { type: string }) => type === 'Mobile' ? <Smartphone size={20} /> : type === 'Tablet' ? <Tablet size={20} /> : <LaptopMinimal size={20} />;

function Home({ session, base, index, list }: { session: ActiveUserSession; base: string; index: number; list: AccountList | null }) {
  const { overview } = useOverview();
  const [mfa, setMfa] = React.useState<MfaStatusResult | null>(null);
  React.useEffect(() => { fetchMfaStatus().then(setMfa).catch(() => null); }, []);
  const issues: { text: string; to: string }[] = [];
  if (overview && !overview.mfa.enabled) issues.push({ text: 'Turn on 2-Step Verification', to: 'security/two-step' });
  if (!session.email) issues.push({ text: 'Add an email address for account recovery', to: 'personal-info/email' });
  else if (!session.email_verified) issues.push({ text: 'Verify your email address', to: 'personal-info/email' });
  if (mfa && !mfa.passkeys_registered) issues.push({ text: 'Create a passkey for faster, phishing-resistant sign-in', to: 'security/passkeys' });
  if (overview?.mfa.enabled && overview.mfa.recovery_codes_left < 3) issues.push({ text: 'Create new recovery codes', to: 'security/two-step' });
  const active = overview?.sessions.filter((s) => s.status === 'active').length ?? 0;
  const others = (list?.accounts || []).filter((a) => a.index !== index);

  return (
    <div className="ua-stack ua-home">
      <section className="ua-hero">
        <Avatar src={session.avatar_url} label={session.name || session.username} size={96} />
        <h1>Welcome, {session.name || session.username}</h1>
        <p>Manage your info, privacy and security to make Aryuki work better for you.</p>
        <div className="ua-hero-search"><AccountSearch base={base} /></div>
        <div className="ua-chips" aria-label="Shortcuts">
          <Link className="ua-chip" to={`${base}/security/password`}><LockKeyhole size={16} aria-hidden="true" />My password</Link>
          <Link className="ua-chip" to={`${base}/security/devices`}><LaptopMinimal size={16} aria-hidden="true" />Devices</Link>
          <Link className="ua-chip" to={`${base}/security/two-step`}><ShieldCheck size={16} aria-hidden="true" />2-Step Verification</Link>
          <Link className="ua-chip" to={`${base}/security/passkeys`}><Fingerprint size={16} aria-hidden="true" />Passkeys</Link>
          <Link className="ua-chip" to={`${base}/personal-info/email`}><Mail size={16} aria-hidden="true" />Email</Link>
        </div>
      </section>

      <div className="ua-grid">
        <section className="settings-card ua-card ua-tile" aria-labelledby="home-checkup">
          <div className="ua-tile-body">
            <span className="ua-tile-icon" data-tone={issues.length ? 'warning' : 'success'} aria-hidden="true">{issues.length ? <ShieldAlert size={22} /> : <ShieldCheck size={22} />}</span>
            <div><h2 id="home-checkup">{!overview ? 'Checking your account…' : issues.length ? 'Security recommendations' : 'Your account is protected'}</h2>
              <p>{!overview ? 'Loading your security settings.' : issues.length ? `${issues.length} recommended action${issues.length > 1 ? 's' : ''} found in the Security Checkup.` : 'The Security Checkup found no recommended actions.'}</p></div>
          </div>
          {issues.length > 0 && <ul className="ua-tile-list">{issues.map((i) => <li key={i.text}><Link to={`${base}/${i.to}`}>{i.text}<ChevronRight size={16} aria-hidden="true" /></Link></li>)}</ul>}
          <div className="ua-tile-foot"><Link className="text-link" to={`${base}/security`}>Go to Security & sign-in</Link></div>
        </section>

        <section className="settings-card ua-card ua-tile" aria-labelledby="home-devices">
          <div className="ua-tile-body">
            <span className="ua-tile-icon" data-tone="primary" aria-hidden="true"><LaptopMinimal size={22} /></span>
            <div><h2 id="home-devices">Your devices</h2>
              <p>{overview ? `${active} active session${active === 1 ? '' : 's'} on ${overview.devices.filter((d) => d.active_sessions > 0).length} device${overview.devices.filter((d) => d.active_sessions > 0).length === 1 ? '' : 's'}.` : 'Loading…'}</p></div>
          </div>
          <div className="ua-tile-foot"><Link className="text-link" to={`${base}/security/devices`}>Manage all devices</Link></div>
        </section>

        <section className="settings-card ua-card ua-tile ua-tile--wide" aria-labelledby="home-accounts">
          <div className="ua-tile-body">
            <span className="ua-tile-icon" data-tone="primary" aria-hidden="true"><UserPlus size={22} /></span>
            <div><h2 id="home-accounts">Accounts on this browser</h2>
              <p>Switch between accounts without signing in again. Each account keeps its own address, such as /user/{index}.</p></div>
          </div>
          <ul className="ua-tile-list">
            {others.map((a) => <li key={a.account_id}><a href={`/user/${a.index}`}><Avatar src={a.avatar_url} label={a.name} size={28} />
              <span className="ua-acct"><strong>{a.name}</strong><span>{a.email || '@' + a.username}</span></span><ChevronRight size={16} aria-hidden="true" /></a></li>)}
            {(list?.accounts.length || 0) < (list?.max_accounts || 5) && <li><a href={'/accounts/add?' + new URLSearchParams({ continue: '/user' })}><Plus size={18} aria-hidden="true" />Add another account<ChevronRight size={16} aria-hidden="true" /></a></li>}
          </ul>
        </section>
      </div>
    </div>
  );
}

function SecurityOverview({ base, me }: { base: string; me: Me | null }) {
  const { overview, error } = useOverview();
  const { events } = useEvents(5);
  const [mfa, setMfa] = React.useState<MfaStatusResult | null>(null);
  React.useEffect(() => { fetchMfaStatus().then(setMfa).catch(() => null); }, []);
  const activeDevices = overview?.devices.filter((d) => d.active_sessions > 0) || [];
  const [restriction, setRestriction] = React.useState('none');
  React.useEffect(() => {
    userRequester('/api/user/verify').then((r) => r.ok ? r.json() : null).then((d) => { if (d?.restriction) setRestriction(d.restriction); }).catch(() => null);
  }, []);
  return (
    <div className="ua-stack">
      <header className="ua-page-head"><h1>Security & sign-in</h1><p>Settings and recommendations to help you keep your account secure.</p></header>
      {restriction !== 'none' && <p className="verify-alert" data-tone="danger" role="alert">
        {restriction === 'sensitive' ? 'Security changes are temporarily paused to protect your account.'
          : 'Some account functions are temporarily paused to protect your account.'} Contact support if you need help.</p>}
      {error && <section className="settings-card ua-card"><p className="ua-empty" role="alert">Your security settings could not be loaded. Refresh the page to try again.</p></section>}

      <section className="settings-card ua-card" aria-labelledby="sec-activity">
        <div className="ua-card-head"><h2 id="sec-activity">Recent security activity</h2></div>
        {events === null ? <div className="ua-skeleton-rows" role="status" aria-label="Loading activity"><span /><span /></div>
          : events.length === 0 ? <p className="ua-empty">No security activity or alerts in the last 28 days.</p>
          : events.slice(0, 3).map((e) => (
            <Link key={e.id} to={`${base}/security/activity`} className="ua-row">
              <span className="ua-row-icon" data-tone={e.severity === 'warning' || !e.success ? 'danger' : undefined} aria-hidden="true"><History size={20} /></span>
              <span className="ua-row-label">{e.label}{e.actor === 'administrator' ? ' (administrator)' : ''}</span>
              <span className="ua-row-value">{when(e.at)}{e.device_label ? ` · ${e.device_label}` : ''}</span>
              <ChevronRight className="ua-row-chevron" size={18} aria-hidden="true" />
            </Link>))}
        <div className="ua-card-foot"><Link className="text-link" to={`${base}/security/activity`}>Review security activity</Link></div>
      </section>

      <section className="settings-card ua-card" aria-labelledby="sec-signin">
        <div className="ua-card-head"><h2 id="sec-signin">How you sign in to Aryuki</h2><p>Make sure you can always access your account by keeping this information up to date.</p></div>
        <Link to={`${base}/security/two-step`} className="ua-row">
          <span className="ua-row-icon" aria-hidden="true"><ShieldCheck size={20} /></span><span className="ua-row-label">2-Step Verification</span>
          <span className="ua-row-value">{overview ? <span className="chip-soft" data-tone={overview.mfa.enabled ? 'success' : undefined}>{overview.mfa.enabled ? 'On' : 'Off'}</span> : '…'}</span>
          <ChevronRight className="ua-row-chevron" size={18} aria-hidden="true" />
        </Link>
        <Link to={`${base}/security/passkeys`} className="ua-row">
          <span className="ua-row-icon" aria-hidden="true"><Fingerprint size={20} /></span><span className="ua-row-label">Passkeys</span>
          <span className="ua-row-value">{mfa ? (mfa.passkeys_registered ? `${mfa.passkeys_registered} passkey${mfa.passkeys_registered === 1 ? '' : 's'}` : 'Start using passkeys') : '…'}</span>
          <ChevronRight className="ua-row-chevron" size={18} aria-hidden="true" />
        </Link>
        <Link to={`${base}/security/password`} className="ua-row">
          <span className="ua-row-icon" aria-hidden="true"><KeyRound size={20} /></span><span className="ua-row-label">Password</span>
          <span className="ua-row-value">{me ? (me.has_password ? 'Change your password' : 'No password yet (Google or GitHub sign-in)') : '…'}</span>
          <ChevronRight className="ua-row-chevron" size={18} aria-hidden="true" />
        </Link>
        {overview?.mfa.enabled && <Link to={`${base}/security/two-step`} className="ua-row">
          <span className="ua-row-icon" aria-hidden="true"><Key size={20} /></span><span className="ua-row-label">Recovery codes</span>
          <span className="ua-row-value">{overview.mfa.recovery_codes_left} code{overview.mfa.recovery_codes_left === 1 ? '' : 's'} left</span>
          <ChevronRight className="ua-row-chevron" size={18} aria-hidden="true" />
        </Link>}
        <Link to={`${base}/personal-info/email`} className="ua-row">
          <span className="ua-row-icon" aria-hidden="true"><Mail size={20} /></span><span className="ua-row-label">Recovery email</span>
          <span className="ua-row-value">Email used to recover your account</span>
          <ChevronRight className="ua-row-chevron" size={18} aria-hidden="true" />
        </Link>
        <Link to={`${base}/connections`} className="ua-row">
          <span className="ua-row-icon" aria-hidden="true"><Link2 size={20} /></span><span className="ua-row-label">Linked sign-in methods</span>
          <span className="ua-row-value">Google, GitHub</span>
          <ChevronRight className="ua-row-chevron" size={18} aria-hidden="true" />
        </Link>
      </section>

      <section className="settings-card ua-card" aria-labelledby="sec-devices">
        <div className="ua-card-head"><h2 id="sec-devices">Your devices</h2><p>Where you’re signed in.</p></div>
        {!overview ? <div className="ua-skeleton-rows" role="status" aria-label="Loading devices"><span /><span /></div>
          : activeDevices.slice(0, 3).map((d) => (
            <Link key={d.device_key} to={`${base}/security/devices`} className="ua-row">
              <span className="ua-row-icon" aria-hidden="true"><DeviceIcon type={d.device_type} /></span>
              <span className="ua-row-label">{d.label}</span>
              <span className="ua-row-value">{d.current ? <span className="chip-soft" data-tone="success">This device</span> : `${d.active_sessions} session${d.active_sessions === 1 ? '' : 's'} · ${when(d.last_activity_at)}`}</span>
              <ChevronRight className="ua-row-chevron" size={18} aria-hidden="true" />
            </Link>))}
        <div className="ua-card-foot"><Link className="text-link" to={`${base}/security/devices`}>Manage all devices</Link></div>
      </section>
    </div>
  );
}

function DevicesPage() {
  const { overview, error, load } = useOverview();
  if (error) return <section className="settings-card ua-card"><p className="ua-empty" role="alert">Your devices could not be loaded. Refresh the page to try again.</p></section>;
  if (!overview) return <PageSkeleton />;
  return <SessionOverview sessions={overview.sessions} devices={overview.devices} base="/api/user/security" onChanged={() => void load()} />;
}

function ActivityPage() {
  const { events, next, more, loading } = useEvents(20);
  if (!events) return <PageSkeleton />;
  return <SecurityTimeline events={events} nextBefore={next} onMore={() => void more()} loading={loading} />;
}

function Connections({ session, setSession, index, base }: { session: ActiveUserSession; setSession: React.Dispatch<React.SetStateAction<ActiveUserSession | null>>; index: number; base: string }) {
  const { overview } = useOverview();
  const apps = new Map<string, { name: string; last: string; connected: boolean }>();
  for (const s of overview?.sessions || []) for (const a of s.apps) {
    const prev = apps.get(a.app_id);
    if (!prev || (a.last_seen_at && a.last_seen_at > prev.last)) apps.set(a.app_id, { name: a.name, last: a.last_seen_at || prev?.last || '', connected: (prev?.connected || false) || (a.connected && s.status === 'active') });
    else if (a.connected && s.status === 'active') prev.connected = true;
  }
  return (
    <div className="ua-stack">
      <header className="ua-page-head"><h1>Connections</h1><p>Sign-in methods linked to your account, and the Apps you use with it.</p></header>
      <LinkedSignInSection session={session} setSession={setSession} accountIndex={index} base={base} />
      <section className="settings-card ua-card" aria-labelledby="apps-title">
        <div className="ua-card-head"><h2 id="apps-title">Apps you use with Aryuki</h2><p>Apps you signed in to with this account. Sign out of an App by ending its session in Your devices.</p></div>
        {!overview ? <div className="ua-skeleton-rows" role="status" aria-label="Loading Apps"><span /><span /></div>
          : apps.size === 0 ? <p className="ua-empty">No Apps yet.</p>
          : [...apps].map(([id, a]) => (
            <div key={id} className="ua-row ua-row--static">
              <span className="ua-row-icon" aria-hidden="true"><AppWindow size={20} /></span>
              <span className="ua-row-label">{a.name}</span>
              <span className="ua-row-value">{a.connected ? <span className="chip-soft" data-tone="success">Signed in</span> : 'Not signed in'}{a.last ? ` · ${when(a.last)}` : ''}</span>
            </div>))}
        <div className="ua-card-foot"><Link className="text-link" to={`${base}/security/devices`}>Manage sessions</Link></div>
      </section>
    </div>
  );
}

type PasskeyItem = { id: string; name: string; created_at: string };

/** Passkeys for this tab's account. Uses a short-lived bind token obtained with the account's session. */
function PasskeySection({ session }: { session: ActiveUserSession }) {
  const uuid = session.uuid;
  const token = React.useRef('');
  const [items, setItems] = React.useState<PasskeyItem[] | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [rename, setRename] = React.useState<{ id: string; name: string } | null>(null);
  const [error, setError] = React.useState('');

  const bind = React.useCallback(async () => {
    const res = await fetch(`${API_BASE}/api/user/bind-token`, { method: 'POST', credentials: 'include' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.bind_token) throw new Error(data.error || 'Passkey management is not available right now.');
    token.current = data.bind_token;
    return token.current;
  }, []);
  const call = React.useCallback(async (path: string, init: RequestInit = {}, retry = true): Promise<Response> => {
    const t = token.current || await bind();
    const res = await fetch(`${API_BASE}${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers || {}), Authorization: `Bearer ${t}` } });
    if (res.status === 401 && retry) { token.current = ''; return call(path, init, false); }
    return res;
  }, [bind]);
  const load = React.useCallback(async () => {
    try {
      const res = await call(`/api/passkey/${uuid}/list`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to load passkeys');
      setItems(data); setError('');
    } catch (e: any) { setError(e.message); setItems([]); }
  }, [call, uuid]);
  React.useEffect(() => { void load(); }, [load]);

  const add = async () => {
    if (busy) return;
    if ((items?.length || 0) >= 5) { toast('You can register up to 5 passkeys.', 'error'); return; }
    setBusy(true);
    try {
      const optionsRes = await call('/api/passkey/generate-registration-options', { method: 'POST' });
      const options = await optionsRes.json();
      if (isReauthRequired(optionsRes.status, options)) { goVerify(); return; }
      if (!optionsRes.ok) throw new Error(options.error || 'Unable to start registration');
      const attestation = await startRegistration({ optionsJSON: options });
      const verifyRes = await call('/api/passkey/verify-registration', { method: 'POST', body: JSON.stringify(attestation) });
      const verification = await verifyRes.json();
      if (isReauthRequired(verifyRes.status, verification)) { goVerify(); return; }
      if (!verifyRes.ok || !verification.verified) throw new Error(verification.error || 'Passkey registration failed');
      toast('Passkey created');
      await load();
    } catch (e: any) {
      if (e?.name !== 'NotAllowedError') toast(e.message || 'Unable to add passkey', 'error');
    } finally { setBusy(false); }
  };
  const saveName = async () => {
    if (!rename || busy) return;
    const name = rename.name.trim();
    if (!name) return;
    setBusy(true);
    try {
      const res = await call(`/api/passkey/${uuid}/${rename.id}`, { method: 'PUT', body: JSON.stringify({ name }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Unable to rename passkey');
      setRename(null); toast('Passkey renamed'); await load();
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  const remove = async (item: PasskeyItem) => {
    if (busy || !await askConfirm('You can no longer sign in with this passkey.', { title: `Delete “${item.name}”?`, confirmLabel: 'Delete passkey', tone: 'danger' })) return;
    setBusy(true);
    try {
      const res = await call(`/api/passkey/${uuid}/${item.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (isReauthRequired(res.status, data)) { goVerify(); return; }
      if (!res.ok) throw new Error(data.error || 'Unable to delete passkey');
      toast('Passkey deleted'); await load();
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };

  return <>
    <section className="settings-card ua-card" aria-labelledby="pk-title">
      <div className="ua-card-head ua-card-head--row">
        <div><h2 id="pk-title">Your passkeys</h2><p>Sign in with your fingerprint, face, screen lock or a security key. Up to 5 passkeys.</p></div>
        <button type="button" className="ui-button-primary inline-flex items-center gap-2" disabled={busy} aria-busy={busy} onClick={() => void add()}><Plus size={16} aria-hidden="true" />Create a passkey</button>
      </div>
      {error && <p className="ua-empty" role="alert">{error}</p>}
      {items === null ? <div className="ua-skeleton-rows" role="status" aria-label="Loading passkeys"><span /><span /></div>
        : items.length === 0 ? <p className="ua-empty">No passkeys yet.</p>
        : items.map((p) => (
          <div key={p.id} className="ua-row ua-row--static">
            <span className="ua-row-icon" aria-hidden="true"><Fingerprint size={20} /></span>
            <span className="ua-row-label">{p.name}</span>
            <span className="ua-row-value">Created {when(p.created_at).replace(/^Just now$/, "just now")}</span>
            <span className="ua-row-actions">
              <button type="button" className="ui-icon-button" aria-label={`Rename ${p.name}`} onClick={() => setRename({ id: p.id, name: p.name })}><Edit2 size={16} aria-hidden="true" /></button>
              <button type="button" className="ui-icon-button" aria-label={`Delete ${p.name}`} onClick={() => void remove(p)}><Trash2 size={16} aria-hidden="true" /></button>
            </span>
          </div>))}
      {!!items?.length && <div className="ua-card-foot">{items.length} of 5 passkeys used</div>}
    </section>
    <Modal open={!!rename} title="Rename passkey" onClose={() => setRename(null)}
      footer={<><button type="button" className="ui-button-secondary" onClick={() => setRename(null)}>Cancel</button>
        <button type="button" className="ui-button-primary" disabled={busy || !rename?.name.trim()} onClick={() => void saveName()}>Save</button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void saveName(); }}>
        <label className="block space-y-2 text-sm font-medium"><span>Name</span>
          <input autoFocus maxLength={64} value={rename?.name || ''} onChange={(e) => setRename((r) => r ? { ...r, name: e.target.value } : r)} /></label>
      </form>
    </Modal>
  </>;
}

/** "Verify it's you" before a sensitive change. Returns to the page that asked (same account only). */
function VerifyPage({ index, session }: { index: number; session: ActiveUserSession }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = safeContinue(params.get('continue'), index);
  return (
    <div className="ua-stack verify-page">
      <section className="settings-card ua-card verify-card" aria-labelledby="verify-title">
        <div className="verify-head">
          <span className="ui-logo-badge h-11 w-11" aria-hidden="true"><ShieldCheck className="h-5 w-5" /></span>
          <h1 id="verify-title">Verify it’s you</h1>
          <p>To continue, first verify it’s you. This helps keep your account safe when security settings change.</p>
          <span className="verify-account"><Avatar src={session.avatar_url} label={session.name || session.username} size={24} />{session.email || '@' + session.username}</span>
        </div>
        <VerifyPanel api="/api/user/verify" request={userRequester} onVerified={() => navigate(next, { replace: true })}
          onCancel={() => navigate(next.split('?')[0], { replace: true })} />
      </section>
    </div>
  );
}

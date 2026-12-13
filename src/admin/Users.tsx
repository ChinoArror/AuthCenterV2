import React from 'react';
import { ArrowDown, ArrowUp, Plus, Search, Users as UsersIcon } from 'lucide-react';
import type { AuthFetch } from './AdminConsole';
import { askConfirm, toast } from '../ui';
import { passwordProblem } from '../passwordPolicy';
import PasswordStrength from '../PasswordStrength';
import { AdminUserSecurity } from '../AccountSecurityPanels';
import { EmptyState, Field, PageHeader, Select, Sheet, Skeleton, StatusBadge, creationSources, formatDate, relativeTime } from './kit';

type User = { uuid: string; username: string; name: string; email: string | null; email_verified: boolean | number; role: string; status: string; account_type?: string;
  creation_source?: string; auth_provider?: string; cookie_expiry_days: number; created_at: string; last_login_at: string | null; avatar_url?: string | null };
const PAGE = 50;

export default function AdminUsers({ authFetch }: { authFetch: AuthFetch }) {
  const [users, setUsers] = React.useState<User[] | null>(null);
  const [error, setError] = React.useState('');
  const [query, setQuery] = React.useState(() => new URLSearchParams(location.search).get('q') || '');
  const [status, setStatus] = React.useState<'all' | 'active' | 'paused' | 'unverified'>('all');
  const [source, setSource] = React.useState('all');
  const [sort, setSort] = React.useState<{ key: 'name' | 'created_at' | 'last_login_at'; dir: 1 | -1 }>({ key: 'created_at', dir: -1 });
  const [page, setPage] = React.useState(0);
  const [selected, setSelected] = React.useState<User | null>(null);
  const [creating, setCreating] = React.useState(false);
  const load = React.useCallback(async () => {
    const res = await authFetch('/admin/users').catch(() => null);
    if (!res?.ok) { setError('Users could not be loaded. Try again.'); return; }
    const list: User[] = await res.json();
    setUsers(list); setError('');
    // ?user=<uuid> (links from other admin pages) opens that person's drawer once.
    const linked = new URLSearchParams(location.search).get('user');
    setSelected(current => current ? list.find(u => u.uuid === current.uuid) ?? null : linked ? list.find(u => u.uuid === linked) ?? null : null);
    if (linked) { const url = new URL(location.href); url.searchParams.delete('user'); history.replaceState(history.state, '', url.pathname + url.search); }
  }, [authFetch]);
  React.useEffect(() => { void load(); }, [load]);
  React.useEffect(() => { setPage(0); }, [query, status, source]);
  const rows = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return (users ?? []).filter(u => (status === 'all' || (status === 'unverified' ? u.email && !u.email_verified : status === 'active' ? u.status === 'active' : u.status !== 'active'))
      && (source === 'all' || (u.creation_source || 'unrecorded') === source)
      && (!q || [u.name, u.username, u.email, u.uuid].some(v => v?.toLowerCase().includes(q))))
      .sort((a, b) => String(a[sort.key] ?? '').localeCompare(String(b[sort.key] ?? '')) * sort.dir);
  }, [users, query, status, source, sort]);
  const visible = rows.slice(page * PAGE, page * PAGE + PAGE);
  const sources = [...new Set((users ?? []).map(u => u.creation_source || 'unrecorded'))];
  const header = (key: typeof sort.key, label: string) => <th aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
    <button type="button" className="link-button" style={{ color: 'inherit', fontWeight: 'inherit', display: 'inline-flex', gap: 4, alignItems: 'center' }}
      onClick={() => setSort({ key, dir: sort.key === key ? (sort.dir === 1 ? -1 : 1) : key === 'name' ? 1 : -1 })}>{label}{sort.key === key && (sort.dir === 1 ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />)}</button></th>;

  return <>
    <PageHeader title="Users" description="Everyone with an Aryuki account. Open a person to see their profile, devices and security, or to pause the account.">
      <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true" />Create user</button>
    </PageHeader>
    <div className="toolbar">
      <label className="search"><span className="sr-only">Search users</span><Search size={16} aria-hidden="true" /><input className="input" type="search" placeholder="Search name, username, email or user ID" value={query} onChange={e => setQuery(e.target.value)} /></label>
      <div className="segmented" role="group" aria-label="Filter by status">
        {([['all', 'All'], ['active', 'Active'], ['paused', 'Paused'], ['unverified', 'Email not verified']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={status === value} onClick={() => setStatus(value)}>{label}</button>)}
      </div>
      <div style={{ width: '13rem' }}><Select<string> label="How the account was created" value={source} onChange={value => setSource(value)} options={[{ value: 'all', label: 'Any origin' }, ...sources.map(value => ({ value, label: creationSources[value] ?? value }))]} /></div>
    </div>
    {error ? <p className="callout" data-tone="danger" role="alert">{error} <button type="button" className="link-button" onClick={() => void load()}>Try again</button></p>
      : !users ? <Skeleton rows={6} />
      : !users.length ? <EmptyState icon={UsersIcon} title="No accounts yet" description="Create the first account, or open registration with a code." />
      : !rows.length ? <EmptyState title="No users match" description="Clear the search or change the filters." />
      : <div className="table-wrap"><table className="table">
        <caption className="sr-only">Users</caption>
        <thead><tr>{header('name', 'Name')}<th>Email</th><th>Status</th><th>Origin</th>{header('created_at', 'Created')}{header('last_login_at', 'Last sign-in')}</tr></thead>
        <tbody>{visible.map(u => <tr key={u.uuid} className={selected?.uuid === u.uuid ? 'is-selected' : undefined}>
          <td><button type="button" className="row-button" onClick={() => setSelected(u)}><span>{u.name}</span><span className="subtle-text">@{u.username}{u.role === 'admin' ? ' · administrator' : ''}</span></button></td>
          <td><div className="cell-main"><span className="truncate" style={{ maxWidth: '18rem' }} title={u.email ?? ''}>{u.email || '—'}</span>{u.email && !u.email_verified && <span style={{ color: 'var(--warning)' }}>Not verified</span>}</div></td>
          <td><StatusBadge status={u.status} /></td>
          <td className="subtle-text">{creationSources[u.creation_source || 'unrecorded'] ?? u.creation_source}</td>
          <td className="nowrap subtle-text">{formatDate(u.created_at, false)}</td>
          <td className="nowrap subtle-text">{u.last_login_at ? relativeTime(u.last_login_at) : 'Never'}</td>
        </tr>)}</tbody></table>
        <div className="table-foot"><span>{page * PAGE + 1}–{Math.min(rows.length, page * PAGE + PAGE)} of {rows.length}{rows.length !== users.length ? ` (filtered from ${users.length})` : ''}</span>
          <span className="row"><button type="button" className="btn btn-secondary btn-sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button><button type="button" className="btn btn-secondary btn-sm" disabled={(page + 1) * PAGE >= rows.length} onClick={() => setPage(page + 1)}>Next</button></span></div>
      </div>}
    <UserSheet user={selected} authFetch={authFetch} onClose={() => setSelected(null)} onChanged={load} />
    <CreateUser open={creating} authFetch={authFetch} onClose={() => setCreating(false)} onCreated={async (uuid) => { setCreating(false); await load(); setQuery(''); toast('Account created.'); setSelected(prev => prev); const fresh = await authFetch('/admin/users').then(r => r.json()).catch(() => []); setSelected(fresh.find((u: User) => u.uuid === uuid) ?? null); }} />
  </>;
}

function UserSheet({ user, authFetch, onClose, onChanged }: { user: User | null; authFetch: AuthFetch; onClose: () => void; onChanged: () => Promise<void> }) {
  const [tab, setTab] = React.useState<'profile' | 'security'>('profile');
  const [busy, setBusy] = React.useState(false);
  const [password, setPassword] = React.useState<string | null>(null);
  const [passwordError, setPasswordError] = React.useState('');
  React.useEffect(() => { setTab('profile'); setPassword(null); setPasswordError(''); }, [user?.uuid]);
  if (!user) return <Sheet open={false} title="" onClose={onClose}>{null}</Sheet>;
  const act = async (label: string, request: () => Promise<Response>, done: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await request();
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || body.message || `${label} failed.`);
      toast(done); await onChanged();
    } catch (e: any) { toast(e.message || `${label} failed.`, 'error'); }
    finally { setBusy(false); }
  };
  const togglePause = async () => {
    const pausing = user.status === 'active';
    if (pausing && !await askConfirm(`${user.name} can’t sign in or use Apps until you continue the account. Existing sessions are signed out.`, { title: 'Pause this account?', confirmLabel: 'Pause account', tone: 'danger' })) return;
    await act(pausing ? 'Pause' : 'Continue', () => authFetch(`/admin/users/${user.uuid}/${pausing ? 'pause' : 'continue'}`, { method: 'POST' }), pausing ? 'Account paused.' : 'Account active again.');
  };
  const remove = async () => {
    if (!await askConfirm(`${user.name} (@${user.username}) and their sessions are removed from AuthCenter. Purchases recorded in Billing are not deleted. This can’t be undone.`, { title: 'Delete this account?', confirmLabel: 'Delete account', tone: 'danger', requireText: user.username, requireLabel: 'To confirm, type the username' })) return;
    await act('Delete', () => authFetch(`/admin/users/${user.uuid}`, { method: 'DELETE' }), 'Account deleted.');
    onClose();
  };
  const savePassword = async () => {
    const problem = passwordProblem(password ?? '');
    if (problem) { setPasswordError(problem); return; }
    await act('Set password', () => authFetch(`/admin/users/${user.uuid}/password`, { method: 'PUT', body: JSON.stringify({ password }) }), 'Password set. The person’s other sessions were signed out.');
    setPassword(null);
  };
  const resetEmail = () => act('Send reset email', () => authFetch(`/admin/auth/users/${user.uuid}/send-reset`, { method: 'POST' }), 'Password reset email sent.');
  return <Sheet open={!!user} size="lg" title={user.name} description={`@${user.username}${user.email ? ' · ' + user.email : ''}`} busy={busy} onClose={onClose}
    tabs={<nav className="tabs" role="tablist" style={{ padding: '0 24px' }} aria-label="User record">
      <button type="button" className="tab" role="tab" aria-selected={tab === 'profile'} onClick={() => setTab('profile')}>Profile and account</button>
      <button type="button" className="tab" role="tab" aria-selected={tab === 'security'} onClick={() => setTab('security')}>Devices and security</button></nav>}
    footer={tab === 'profile' ? <>
      <button type="button" className="btn btn-danger-ghost" disabled={busy || user.role === 'admin'} onClick={() => void remove()}>Delete account</button>
      <span style={{ marginRight: 'auto' }} />
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void togglePause()}>{user.status === 'active' ? 'Pause account' : 'Continue account'}</button>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setPassword('')}>Set a password</button>
    </> : undefined}>
    {tab === 'profile' ? <>
      <div className="row"><StatusBadge status={user.status} /><StatusBadge status={user.role} />{user.account_type === 'beta' && <StatusBadge status="beta" label="Beta account" />}</div>
      <div className="subtle-box">
        <div className="kv-row"><span>Email</span><span>{user.email || 'None'}{user.email ? (user.email_verified ? ' · verified' : ' · not verified') : ''}</span></div>
        <div className="kv-row"><span>Account created</span><span>{formatDate(user.created_at)}</span></div>
        <div className="kv-row"><span>How it was created</span><span>{creationSources[user.creation_source || 'unrecorded'] ?? user.creation_source}</span></div>
        <div className="kv-row"><span>Last sign-in</span><span>{user.last_login_at ? formatDate(user.last_login_at) : 'Never'}</span></div>
        <div className="kv-row"><span>Session length</span><span>{user.cookie_expiry_days} days</span></div>
        <div className="kv-row"><span>User ID</span><code className="code-inline">{user.uuid}</code></div>
      </div>
      {user.email && <p className="subtle-text">Forgot their password? <button type="button" className="link-button" disabled={busy} onClick={() => void resetEmail()}>Send a password reset email</button> instead of setting one for them.</p>}
      {password !== null && <section className="subtle-box stack" aria-label="Set a password">
        <Field label="New password" hint="At least 8 characters with letters and numbers. Share it securely; the person should change it after signing in." required error={passwordError}>
          {({ id, describedBy, invalid }) => <><input id={id} className="input" type="text" autoComplete="new-password" spellCheck={false} value={password} onChange={e => { setPassword(e.target.value); setPasswordError(''); }} aria-describedby={describedBy} aria-invalid={invalid} autoFocus /><PasswordStrength password={password} /></>}
        </Field>
        <div className="row"><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void savePassword()}>Save password</button><button type="button" className="btn btn-ghost" onClick={() => setPassword(null)}>Cancel</button></div>
      </section>}
    </> : <AdminUserSecurity uuid={user.uuid} username={user.username} onDone={() => void onChanged()} />}
  </Sheet>;
}

function CreateUser({ open, authFetch, onClose, onCreated }: { open: boolean; authFetch: AuthFetch; onClose: () => void; onCreated: (uuid: string) => void }) {
  const blank = { username: '', name: '', password: '', cookie_expiry_days: 7 };
  const [form, setForm] = React.useState(blank);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { if (open) { setForm(blank); setErrors({}); } }, [open]);
  const submit = async () => {
    const e: Record<string, string> = {};
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{1,31}$/.test(form.username)) e.username = '2–32 characters: letters, digits, dot, dash or underscore.';
    if (!form.name.trim()) e.name = 'Enter the person’s name.';
    const problem = passwordProblem(form.password); if (problem) e.password = problem;
    if (!(form.cookie_expiry_days >= 1 && form.cookie_expiry_days <= 365)) e.days = 'Enter 1–365 days.';
    setErrors(e); if (Object.keys(e).length) return;
    setBusy(true);
    try {
      const res = await authFetch('/admin/users', { method: 'POST', body: JSON.stringify({ ...form, name: form.name.trim(), birthday: null }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setErrors(res.status === 409 ? { username: 'This username is already taken.' } : { form: body.error || 'The account could not be created.' }); return; }
      onCreated(body.uuid || body.user?.uuid);
    } finally { setBusy(false); }
  };
  return <Sheet open={open} title="Create user" description="Creates an account that can sign in with a username and password. People can add an email address and passkeys later." busy={busy} dirty={open && JSON.stringify(form) !== JSON.stringify(blank)} onClose={onClose}
    footer={<><button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submit()}>{busy && <span className="spinner" aria-hidden="true" />}Create account</button></>}>
    <form className="stack" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {errors.form && <p className="callout" data-tone="danger" role="alert">{errors.form}</p>}
      <Field label="Full name" hint="Shown in the account menu and to Apps." required error={errors.name}>{({ id, describedBy, invalid }) => <input id={id} className="input" autoComplete="off" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} aria-describedby={describedBy} aria-invalid={invalid} autoFocus />}</Field>
      <Field label="Username" hint="Used to sign in, for example “riley”. 2–32 characters." required error={errors.username}>{({ id, describedBy, invalid }) => <input id={id} className="input mono" autoComplete="off" spellCheck={false} value={form.username} onChange={e => setForm({ ...form, username: e.target.value.trim() })} aria-describedby={describedBy} aria-invalid={invalid} />}</Field>
      <Field label="Initial password" hint="At least 8 characters with letters and numbers. Share it securely." required error={errors.password}>{({ id, describedBy, invalid }) => <><input id={id} className="input" type="text" autoComplete="new-password" spellCheck={false} value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} aria-describedby={describedBy} aria-invalid={invalid} /><PasswordStrength password={form.password} /></>}</Field>
      <Field label="Stay signed in for (days)" hint="How long a sign-in lasts on a browser before asking again. Default 7." required error={errors.days}>{({ id, describedBy, invalid }) => <input id={id} className="input" type="number" min={1} max={365} style={{ maxWidth: '8rem' }} value={form.cookie_expiry_days} onChange={e => setForm({ ...form, cookie_expiry_days: Number(e.target.value) })} aria-describedby={describedBy} aria-invalid={invalid} />}</Field>
      <button type="submit" hidden />
    </form>
  </Sheet>;
}

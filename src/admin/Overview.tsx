import React from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, RefreshCw } from 'lucide-react';
import type { AuthFetch } from './AdminConsole';
import { PageHeader, StatusBadge, relativeTime } from './kit';

// What needs attention in AuthCenter, from real data the administrator can read.
export default function AdminOverview({ authFetch, apps, onOpen }: { authFetch: AuthFetch; apps: any[]; onOpen: (tab: string) => void }) {
  const [users, setUsers] = React.useState<any[] | null>(null);
  const [risk, setRisk] = React.useState<any>(null);
  const [registrations, setRegistrations] = React.useState<any>(null);
  const [managers, setManagers] = React.useState<number>(0);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState<string[]>([]);
  const [fetchedAt, setFetchedAt] = React.useState<number | null>(null);
  const load = React.useCallback(async () => {
    setLoading(true); setFailed([]);
    const missing: string[] = [];
    await Promise.all([
      authFetch('/admin/users').then(async r => r.ok ? setUsers(await r.json()) : missing.push('users')).catch(() => missing.push('users')),
      authFetch('/admin/risk/overview?level=all').then(async r => r.ok ? setRisk(await r.json()) : missing.push('risk')).catch(() => missing.push('risk')),
      authFetch('/admin/managers').then(async r => { const body = r.ok ? await r.json().catch(() => null) : null; setManagers((body?.items ?? []).filter((m: any) => m.active === 1).length); }).catch(() => null),
      authFetch('/admin/stats/external-registrations?granularity=day').then(async r => { const body = await r.json().catch(() => null); if (r.ok && body?.ok) setRegistrations(body); else missing.push('registrations'); }).catch(() => missing.push('registrations')),
    ]);
    setFailed(missing); setFetchedAt(Date.now()); setLoading(false);
  }, [authFetch]);
  React.useEffect(() => { void load(); }, [load]);
  const active = users?.filter(u => u.status === 'active').length ?? null;
  const paused = users?.filter(u => u.status !== 'active').length ?? null;
  const unverified = users?.filter(u => u.email && !u.email_verified).length ?? null;
  const legacyApps = apps.filter(app => app.app_version === 'legacy').length;
  const pendingApps = apps.filter(app => app.status === 'pending').length;
  const recent = [...(users ?? [])].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 6);
  // Danger items first: active managers have elevated dashboard access until their delegation ends.
  const attention: Array<[string, number, string, ('danger' | 'warning')?]> = [
    ['Managers with dashboard access (high risk)', managers, 'users', 'danger'],
    ['High-risk accounts', risk?.counts?.high ?? 0, 'risk'], ['Unreviewed high-risk alerts', risk?.counts?.alerts ?? 0, 'risk'],
    ['Accounts with paused functions', risk?.counts?.restricted ?? 0, 'risk'], ['App registrations waiting to finish', pendingApps, 'apps'],
  ];
  const open = attention.filter(([, value]) => value > 0);
  const metric = (label: string, value: React.ReactNode, note: string, tab: string) => <a className="metric" href={'/dash?tab=' + tab} onClick={event => { event.preventDefault(); onOpen(tab); }}>
    <span className="metric-label">{label}</span>{loading && value === null ? <span className="skeleton" style={{ height: 28, width: 60 }} /> : <span className="metric-value">{value ?? '—'}</span>}<span className="metric-note">{note}</span></a>;
  return <>
    <PageHeader title="Overview" description="Accounts, Apps and security signals for Aryuki Account.">
      {fetchedAt && <span className="freshness">Updated {relativeTime(fetchedAt)}</span>}
      <button type="button" className="btn btn-secondary btn-sm" disabled={loading} onClick={() => void load()}><RefreshCw size={14} aria-hidden="true" />Refresh</button>
    </PageHeader>
    <section className="metrics-row" aria-label="Key figures">
      {metric('Active accounts', active, `${paused ?? '—'} paused or disabled`, 'users')}
      {metric('Email not verified', unverified, 'Can’t sign in with email until verified', 'users')}
      {metric('Applications', apps.length || (loading ? null : 0), `${legacyApps} Legacy · ${apps.length - legacyApps} V2`, 'apps')}
      {metric('Accounts created', registrations?.lifetime_total ?? null, `${registrations?.total ?? '—'} in the last 30 days`, 'statistics')}
      {metric('Elevated risk', risk?.counts?.elevated ?? null, 'Last 7 days', 'risk')}
    </section>
    {failed.length > 0 && <div className="callout" data-tone="warning"><AlertTriangle size={18} aria-hidden="true" /><div className="callout-body">Some figures couldn’t be loaded ({failed.join(', ')}). <button className="link-button" type="button" onClick={() => void load()}>Try again</button></div></div>}
    <section className="split">
      <div className="panel">
        <div className="panel-head"><div><h2>Newest accounts</h2><p>Most recently created</p></div><button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpen('users')}>All users <ArrowRight size={14} aria-hidden="true" /></button></div>
        {!users ? <div className="panel-body"><span className="skeleton" style={{ height: 120, display: 'block' }} /></div>
          : <div className="table-wrap flush"><table className="table"><thead><tr><th>Name</th><th>Email</th><th>Status</th><th>Created</th></tr></thead>
            <tbody>{recent.map(u => <tr key={u.uuid}><td><div className="cell-main"><span>{u.name}</span><span>@{u.username}</span></div></td><td className="truncate" style={{ maxWidth: '16rem' }}>{u.email || '—'}</td><td><StatusBadge status={u.status} /></td><td className="subtle-text nowrap">{relativeTime(u.created_at)}</td></tr>)}</tbody></table></div>}
      </div>
      <div className="panel">
        <div className="panel-head"><div><h2>Needs attention</h2><p>Security and setup items</p></div></div>
        {!risk && loading ? <div className="panel-body"><span className="skeleton" style={{ height: 80, display: 'block' }} /></div>
          : open.length === 0 ? <div className="panel-body row" style={{ color: 'var(--success)' }}><CheckCircle2 size={18} aria-hidden="true" />Nothing needs attention right now.</div>
          : <div className="attention-list">{open.map(([label, value, tab, tone]) => <a key={label} className="attention-item" href={'/dash?tab=' + tab} onClick={event => { event.preventDefault(); onOpen(tab); }}><AlertTriangle size={16} aria-hidden="true" style={{ color: tone === 'danger' ? 'var(--danger)' : 'var(--warning)' }} /><span>{label}</span><span className="count">{value}</span></a>)}</div>}
      </div>
    </section>
  </>;
}

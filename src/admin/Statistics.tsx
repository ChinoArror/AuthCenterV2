import React from 'react';
import { Info, RefreshCw } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { AuthFetch } from './AdminConsole';
import { EmptyState, PageHeader, Skeleton, formatDate } from './kit';

// Registration and access statistics from real records. Charts state their period, units and time zone and show an
// honest empty state when there is nothing to plot.
const ACCESS = new Set(['page_view', 'login_success', 'sso_auto_login']);
const channels = [{ key: 'email', label: 'Email', color: 'var(--chart-1)' }, { key: 'github', label: 'GitHub', color: 'var(--chart-2)' }, { key: 'google', label: 'Google', color: 'var(--chart-3)' }];
const region = typeof Intl !== 'undefined' && 'DisplayNames' in Intl ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;
const regionName = (code: string) => { try { return /^[A-Z]{2}$/.test(code) ? region?.of(code) ?? code : code || 'Unknown'; } catch { return code; } };

export default function AdminStatistics({ authFetch, apps }: { authFetch: AuthFetch; apps: any[] }) {
  const [granularity, setGranularity] = React.useState<'day' | 'month'>('day');
  const [registrations, setRegistrations] = React.useState<any>(null);
  const [regError, setRegError] = React.useState('');
  const [usage, setUsage] = React.useState<any[] | null>(null);
  const [usageProblem, setUsageProblem] = React.useState('');
  const loadRegistrations = React.useCallback(async () => {
    setRegistrations(null); setRegError('');
    const res = await authFetch(`/admin/stats/external-registrations?granularity=${granularity}`).catch(() => null);
    const body = await res?.json().catch(() => null);
    if (res?.ok && body?.ok) setRegistrations(body); else setRegError(body?.message || 'Registration statistics could not be loaded.');
  }, [authFetch, granularity]);
  const loadUsage = React.useCallback(async () => {
    setUsage(null); setUsageProblem('');
    const res = await authFetch('/admin/stats/usage').catch(() => null);
    const body = await res?.json().catch(() => ({}));
    if (res?.ok) setUsage((body?.data || []).filter((row: any) => ACCESS.has(String(row.event_type || ''))));
    else { setUsage([]); setUsageProblem(body?.error === 'analytics_not_configured' ? 'Visitor analytics are not set up for this deployment, so there is no access data. Registration statistics above are recorded separately.' : 'Visitor analytics are temporarily unavailable.'); }
  }, [authFetch]);
  React.useEffect(() => { void loadRegistrations(); }, [loadRegistrations]);
  React.useEffect(() => { void loadUsage(); }, [loadUsage]);
  const total = (usage ?? []).reduce((sum, row) => sum + (row.events || 0), 0);
  const breakdown = (key: string, limit = 6): Array<[string, number]> => {
    const map: Record<string, number> = {};
    for (const row of usage ?? []) { const k = String(row[key] || 'Unknown'); map[k] = (map[k] || 0) + Number(row.events || 0); }
    return Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, limit);
  };
  const appName = (id: string) => apps.find(app => app.app_id === id)?.app_name || id;
  return <>
    <PageHeader title="Statistics" description="New accounts by sign-up method, and access to AuthCenter and Apps over the last 7 days." />
    <section className="panel">
      <div className="panel-head"><div><h2>New accounts</h2><p>Successful account creations · Asia/Hong_Kong time (UTC+08:00)</p></div>
        <div className="segmented" role="group" aria-label="Interval">{(['day', 'month'] as const).map(value => <button key={value} type="button" aria-pressed={granularity === value} onClick={() => setGranularity(value)}>{value === 'day' ? 'Daily' : 'Monthly'}</button>)}</div></div>
      <div className="panel-body stack">
        {regError ? <p className="callout" data-tone="danger" role="alert">{regError} <button className="link-button" type="button" onClick={() => void loadRegistrations()}>Try again</button></p>
          : !registrations ? <Skeleton rows={3} height={60} />
          : <>
            <div className="metrics-row">
              <div className="metric"><span className="metric-label">All time</span><span className="metric-value">{registrations.lifetime_total}</span><span className="metric-note">Every recorded account</span></div>
              {channels.map(c => <div key={c.key} className="metric"><span className="metric-label">{c.label}</span><span className="metric-value">{registrations.by_channel?.[c.key] ?? 0}</span><span className="metric-note">In the selected period</span></div>)}
            </div>
            {(registrations.series || []).some((row: any) => channels.some(c => row[c.key])) ? <figure style={{ margin: 0 }}>
              <div style={{ height: 260 }}><ResponsiveContainer width="100%" height="100%"><BarChart data={registrations.series} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid stroke="var(--chart-grid)" vertical={false} /><XAxis dataKey="period" tick={{ fill: 'var(--text-3)', fontSize: 11 }} minTickGap={16} /><YAxis allowDecimals={false} tick={{ fill: 'var(--text-3)', fontSize: 11 }} />
                <Tooltip contentStyle={{ background: 'var(--surface-raised)', border: '1px solid var(--border)', borderRadius: 10, color: 'var(--text)' }} /><Legend formatter={(value) => <span style={{ color: 'var(--text-secondary)' }}>{value}</span>} />
                {channels.map(c => <Bar key={c.key} dataKey={c.key} name={c.label} stackId="a" fill={c.color} />)}</BarChart></ResponsiveContainer></div>
              <figcaption className="subtle-text">{registrations.from} to {registrations.to}: {registrations.total} accounts ({channels.map(c => `${c.label} ${registrations.by_channel?.[c.key] ?? 0}`).join(', ')}). {registrations.pending} waiting for email verification. History available from {registrations.coverage_start ? formatDate(registrations.coverage_start, false) : 'the first recorded registration'}.</figcaption>
            </figure> : <EmptyState title="No new accounts in this period" description="Bars appear when people create accounts." />}
          </>}
      </div>
    </section>
    <section className="panel">
      <div className="panel-head"><div><h2>Access in the last 7 days</h2><p>Page visits and sign-ins counted by the analytics dataset</p></div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadUsage()}><RefreshCw size={14} aria-hidden="true" />Reload</button></div>
      <div className="panel-body stack">
        {usage === null ? <Skeleton rows={3} height={48} />
          : usageProblem ? <div className="callout" data-tone="neutral"><Info size={18} aria-hidden="true" /><div className="callout-body">{usageProblem}</div></div>
          : !usage.length ? <EmptyState title="No access recorded in the last 7 days" />
          : <>
            <div className="metrics-row">
              <div className="metric"><span className="metric-label">Visits and sign-ins</span><span className="metric-value">{total.toLocaleString('en')}</span></div>
              <div className="metric"><span className="metric-label">Distinct people</span><span className="metric-value">{new Set(usage.map(row => row.uuid)).size}</span></div>
            </div>
            <div className="grid-3">
              {([['app_id', 'By App'], ['browser', 'By browser'], ['country', 'By country or region']] as const).map(([key, title]) => <div key={key} className="subtle-box stack-sm"><h3 style={{ fontSize: 'var(--text-md)' }}>{title}</h3>
                {breakdown(key).map(([name, value]) => <div key={name} className="stack-sm" style={{ gap: 4 }}><div className="row-between"><span className="truncate">{key === 'app_id' ? appName(name) : key === 'country' ? regionName(name) : name}</span><span className="subtle-text">{Math.round(value / total * 100)}%</span></div><div className="meter"><span style={{ width: `${Math.max(2, value / total * 100)}%` }} /></div></div>)}</div>)}
            </div>
          </>}
      </div>
    </section>
  </>;
}

import React from 'react';
import { Activity, Mail, RefreshCw, ScrollText, Search } from 'lucide-react';
import type { AuthFetch } from './AdminConsole';
import { EmptyState, Field, PageHeader, Select, Skeleton, StatusBadge, formatDate, relativeTime } from './kit';
import DatePicker from '../DatePicker';
import { emailErrorText } from '../EmailAuthPages';
import { toast } from '../ui';

// Administration insights: System audit and MCP audit (Security), System health and Email (Insights).

const COLLAPSED = 5;
const EVENT_TEXT: Record<string, string> = {
  admin_manager_granted: 'Manager access granted', admin_manager_revoked: 'Manager access ended', manager_action_refused: 'Manager action refused',
  admin_delete_register_code: 'Registration codes deleted', login_success: 'Signed in', login_failed: 'Failed sign-in attempt',
};
const humanize = (value: string) => EVENT_TEXT[value] ?? value.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
const userLink = (id: string | null, username: string | null) => !id ? <span className="subtle-text">—</span>
  : id === 'admin' ? <span>Platform administrator</span>
  : username ? <a className="link" href={'/dash?tab=users&user=' + encodeURIComponent(id)}>@{username}</a> : <code className="subtle-text">{id.slice(0, 8)}…</code>;

function ShowAll({ total, open, onToggle, noun }: { total: number; open: boolean; onToggle: () => void; noun: string }) {
  if (total <= COLLAPSED) return null;
  return <div className="table-foot" style={{ justifyContent: 'center' }}>
    <button type="button" className="btn btn-ghost btn-sm" aria-expanded={open} onClick={onToggle}>{open ? 'Show fewer' : `Show all ${total} ${noun}`}</button></div>;
}

function Details({ value, extra }: { value: string | null; extra?: React.ReactNode }) {
  let parsed: any = null; try { parsed = value ? JSON.parse(value) : null; } catch { parsed = value; }
  const empty = !parsed || (typeof parsed === 'object' && !Object.keys(parsed).length);
  if (empty && !extra) return <span className="subtle-text">—</span>;
  return <details className="audit-details"><summary>Details</summary>
    {!empty && <pre>{typeof parsed === 'string' ? parsed : JSON.stringify(parsed, null, 2)}</pre>}{extra}</details>;
}

type AuditFilters = { user: string; event: string; outcome: string; from: string; to: string; ip: string };
const emptyFilters: AuditFilters = { user: '', event: '', outcome: '', from: '', to: '', ip: '' };

/** System audit: every recorded account and administration event, with filters. */
export function SystemAudit({ authFetch }: { authFetch: AuthFetch }) {
  const [draft, setDraft] = React.useState<AuditFilters>(emptyFilters);
  const [filters, setFilters] = React.useState<AuditFilters>(emptyFilters);
  const [items, setItems] = React.useState<any[] | null>(null);
  const [events, setEvents] = React.useState<string[]>([]);
  const [next, setNext] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const fetchPage = React.useCallback(async (before: string | null) => {
    setBusy(true);
    const params = new URLSearchParams(Object.entries(filters).filter(([, v]) => v) as Array<[string, string]>);
    if (before) params.set('before', before);
    try {
      const res = await authFetch('/admin/audit?' + params.toString());
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'The audit log could not be loaded.');
      setItems(prev => before && prev ? [...prev, ...body.items] : body.items); setEvents(body.events ?? []); setNext(body.next_before);
    } catch (e: any) { toast(e.message, 'error'); if (!before) setItems([]); } finally { setBusy(false); }
  }, [authFetch, filters]);
  React.useEffect(() => { void fetchPage(null); }, [fetchPage]);
  const set = (key: keyof AuditFilters) => (value: string) => setDraft(prev => ({ ...prev, [key]: value }));
  return <>
    <PageHeader title="System audit" description="Sign-ins, account changes and administration actions. New entries show a truncated IP address (first three parts); older entries show a hashed address only.">
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void fetchPage(null)}><RefreshCw size={14} aria-hidden="true" />Refresh</button>
    </PageHeader>
    <form className="filter-grid" onSubmit={e => { e.preventDefault(); setFilters(draft); }}>
      <Field label="Person">{({ id }) => <input id={id} className="input" placeholder="Username, email or user ID" value={draft.user} onChange={e => set('user')(e.target.value)} />}</Field>
      <Field label="Event">{({ id }) => <Select<string> id={id} label="Event" value={draft.event} onChange={set('event')} options={[{ value: '', label: 'All events' }, ...events.map(e => ({ value: e, label: humanize(e), hint: e }))]} />}</Field>
      <Field label="Outcome">{({ id }) => <Select<string> id={id} label="Outcome" value={draft.outcome} onChange={set('outcome')} options={[{ value: '', label: 'Any outcome' }, { value: 'success', label: 'Succeeded' }, { value: 'failure', label: 'Failed' }]} />}</Field>
      <Field label="From">{({ id }) => <DatePicker id={id} label="From" value={draft.from} onChange={set('from')} max={draft.to || undefined} />}</Field>
      <Field label="To">{({ id }) => <DatePicker id={id} label="To" value={draft.to} onChange={set('to')} min={draft.from || undefined} />}</Field>
      <Field label="IP address">{({ id }) => <input id={id} className="input" placeholder="203.0.113 or a hash" value={draft.ip} onChange={e => set('ip')(e.target.value)} />}</Field>
      <div className="filter-actions"><button type="submit" className="btn btn-primary btn-sm"><Search size={14} aria-hidden="true" />Apply filters</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setDraft(emptyFilters); setFilters(emptyFilters); }}>Clear</button></div>
    </form>
    {!items ? <Skeleton rows={6} /> : !items.length ? <EmptyState icon={ScrollText} title="No matching entries" description="Change or clear the filters." />
      : <div className="table-wrap"><table className="table"><caption className="sr-only">System audit</caption>
        <thead><tr><th>Time</th><th>Person</th><th>Event</th><th>Outcome</th><th>IP address</th><th>Details</th></tr></thead>
        <tbody>{items.map(row => <tr key={row.id}>
          <td className="nowrap subtle-text" title={row.created_at}>{formatDate(row.created_at)}</td>
          <td>{userLink(row.user_id, row.username)}</td>
          <td><div className="cell-main"><span>{humanize(row.event_type)}</span><span className="subtle-text"><code>{row.event_type}</code></span></div></td>
          <td>{row.success ? <StatusBadge status="active" label="Succeeded" /> : <StatusBadge status="revoked" label="Failed" />}</td>
          <td className="nowrap">{row.ip_prefix ? <code>{row.ip_prefix}</code> : row.ip_hash_short ? <span className="subtle-text" title="Hashed address (older entry)"><code>#{row.ip_hash_short}</code></span> : <span className="subtle-text">—</span>}</td>
          <td><Details value={row.detail} extra={row.user_agent ? <p className="subtle-text">Browser: {row.user_agent}</p> : null} /></td>
        </tr>)}</tbody></table>
        <div className="table-foot"><span>{items.length} entries shown</span>
          {next && <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void fetchPage(next)}>Load older entries</button>}</div>
      </div>}
  </>;
}

type McpFilters = { event: string; user: string; client: string; from: string; to: string };
const emptyMcp: McpFilters = { event: '', user: '', client: '', from: '', to: '' };

/** MCP audit: AI-agent authorization events (resources, revisions, consents, grants, clients), with filters. */
export function McpAudit({ authFetch }: { authFetch: AuthFetch }) {
  const [draft, setDraft] = React.useState<McpFilters>(emptyMcp);
  const [filters, setFilters] = React.useState<McpFilters>(emptyMcp);
  const [items, setItems] = React.useState<any[] | null>(null);
  const [events, setEvents] = React.useState<string[]>([]);
  const [next, setNext] = React.useState<number | null>(null);
  const [busy, setBusy] = React.useState(false);
  const fetchPage = React.useCallback(async (before: number | null) => {
    setBusy(true);
    const params = new URLSearchParams(Object.entries(filters).filter(([, v]) => v) as Array<[string, string]>);
    if (before) params.set('before', String(before));
    try {
      const res = await authFetch('/admin/mcp/audit?' + params.toString());
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || body.code || 'The MCP audit could not be loaded.');
      setItems(prev => before && prev ? [...prev, ...body.items] : body.items); setEvents(body.events ?? []); setNext(body.next_before);
    } catch (e: any) { toast(e.message, 'error'); if (!before) setItems([]); } finally { setBusy(false); }
  }, [authFetch, filters]);
  React.useEffect(() => { void fetchPage(null); }, [fetchPage]);
  const set = (key: keyof McpFilters) => (value: string) => setDraft(prev => ({ ...prev, [key]: value }));
  return <>
    <PageHeader title="MCP audit" description="AI-agent authorization: resources, manifest revisions, consents, grants, revocations and client decisions.">
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void fetchPage(null)}><RefreshCw size={14} aria-hidden="true" />Refresh</button>
    </PageHeader>
    <form className="filter-grid" onSubmit={e => { e.preventDefault(); setFilters(draft); }}>
      <Field label="Event">{({ id }) => <Select<string> id={id} label="Event" value={draft.event} onChange={set('event')} options={[{ value: '', label: 'All events' }, ...events.map(e => ({ value: e, label: humanize(e), hint: e }))]} />}</Field>
      <Field label="Person">{({ id }) => <input id={id} className="input" placeholder="Username, email or user ID" value={draft.user} onChange={e => set('user')(e.target.value)} />}</Field>
      <Field label="Client">{({ id }) => <input id={id} className="input" placeholder="Part of the client ID" value={draft.client} onChange={e => set('client')(e.target.value)} />}</Field>
      <Field label="From">{({ id }) => <DatePicker id={id} label="From" value={draft.from} onChange={set('from')} max={draft.to || undefined} />}</Field>
      <Field label="To">{({ id }) => <DatePicker id={id} label="To" value={draft.to} onChange={set('to')} min={draft.from || undefined} />}</Field>
      <div className="filter-actions"><button type="submit" className="btn btn-primary btn-sm"><Search size={14} aria-hidden="true" />Apply filters</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setDraft(emptyMcp); setFilters(emptyMcp); }}>Clear</button></div>
    </form>
    {!items ? <Skeleton rows={6} /> : !items.length ? <EmptyState icon={ScrollText} title="No matching entries" description="Change or clear the filters." />
      : <div className="table-wrap"><table className="table"><caption className="sr-only">MCP audit</caption>
        <thead><tr><th>Time</th><th>Event</th><th>Person</th><th>Client</th><th>App</th><th>Actor</th><th>Details</th></tr></thead>
        <tbody>{items.map(row => <tr key={row.id}>
          <td className="nowrap subtle-text">{formatDate(row.occurred_at)}</td>
          <td><div className="cell-main"><span>{humanize(row.event)}</span><span className="subtle-text"><code>{row.event}</code></span></div></td>
          <td>{userLink(row.user_id, row.username)}</td>
          <td className="truncate" style={{ maxWidth: '16rem' }} title={row.client_id ?? ''}>{row.client_id ? <code>{row.client_id}</code> : <span className="subtle-text">—</span>}</td>
          <td>{row.app_id ?? <span className="subtle-text">—</span>}</td>
          <td className="subtle-text">{row.actor}</td>
          <td><Details value={row.detail_json} /></td>
        </tr>)}</tbody></table>
        <div className="table-foot"><span>{items.length} entries shown</span>
          {next && <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void fetchPage(next)}>Load older entries</button>}</div>
      </div>}
  </>;
}

const statusTone: Record<string, string> = { ok: 'active', warning: 'elevated', error: 'revoked' };
const statusText: Record<string, string> = { ok: 'Healthy', warning: 'Needs a look', error: 'Problem' };

/** System health: live figures, refreshed every minute while open. Registration rules come from the deployment. */
export function SystemHealth({ authFetch }: { authFetch: AuthFetch }) {
  const [data, setData] = React.useState<any>(null);
  const [busy, setBusy] = React.useState(false);
  const load = React.useCallback(async () => {
    setBusy(true);
    try { const res = await authFetch('/admin/health'); const body = await res.json(); if (!res.ok) throw new Error(body.error || 'System health could not be loaded.'); setData(body); }
    catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  }, [authFetch]);
  React.useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 60_000);
    return () => window.clearInterval(timer);
  }, [load]);
  const f = data?.figures ?? {};
  const figure = (label: string, value: unknown, note?: string) => <div className="metric"><span className="metric-label">{label}</span><span className="metric-value">{value === null || value === undefined ? '—' : String(value)}</span>{note && <span className="metric-note">{note}</span>}</div>;
  const rules = data?.registration?.rules ?? {};
  const config = data?.registration?.default_registration_config ?? {};
  return <>
    <PageHeader title="System health" description="Live status of Aryuki Account and the services it depends on, measured when you open this page and every minute after.">
      {data && <span className="freshness">Updated {relativeTime(data.generated_at)}</span>}
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void load()}><RefreshCw size={14} aria-hidden="true" />Refresh</button>
    </PageHeader>
    {!data ? <Skeleton rows={6} /> : <>
      <section className="panel"><div className="panel-head"><div><h2>Checks</h2><p>Environment: {data.environment}</p></div></div>
        <div className="table-wrap flush"><table className="table"><tbody>{data.checks.map((check: any) => <tr key={check.id}>
          <td><div className="cell-main"><span>{check.label}</span><span className="subtle-text">{check.detail}</span></div></td>
          <td style={{ textAlign: 'right' }}><StatusBadge status={statusTone[check.status]} label={statusText[check.status]} /></td></tr>)}</tbody></table></div></section>
      <section className="metrics-row" aria-label="Figures">
        {figure('Accounts', f.users, `${f.active_users ?? '—'} active`)}{figure('Active sessions', f.active_sessions)}{figure('V2 Apps', f.v2_apps)}
        {figure('AI agent grants', f.mcp_grants, `${f.mcp_resources ?? '—'} active MCP resources`)}{figure('Restricted accounts', f.restricted_accounts, `${f.high_risk_accounts_7d ?? '—'} high risk in 7 days`)}
        {figure('Suppressed email addresses', f.suppressed_addresses)}
      </section>
      <section className="panel"><div className="panel-head"><div><h2>Registration rules</h2><p>From the deployment configuration; change them by redeploying. Public sign-up is switched under Registration.</p></div></div>
        <div className="panel-body subtle-box">
          <div className="kv-row"><span>External registration</span><span>{data.registration.external_registration_enabled ? 'Allowed' : 'Off'}</span></div>
          {Object.entries(rules).filter(([, v]) => v !== null && typeof v !== 'object').map(([k, v]) => <div key={k} className="kv-row"><span>{humanize(k)}</span><span>{String(v)}</span></div>)}
          {Object.entries(rules).filter(([, v]) => Array.isArray(v)).map(([k, v]) => <div key={k} className="kv-row"><span>{humanize(k)}</span><span>{(v as unknown[]).join(', ') || '—'}</span></div>)}
          {Object.entries(config).filter(([, v]) => v !== null && typeof v !== 'object').map(([k, v]) => <div key={'c' + k} className="kv-row"><span>New accounts: {humanize(k).toLowerCase()}</span><span>{String(v)}</span></div>)}
        </div></section>
    </>}
  </>;
}

/** Email: delivery jobs and suppressed addresses; long lists show the first rows and expand on request. */
export function EmailInsights({ authFetch }: { authFetch: AuthFetch }) {
  const [jobs, setJobs] = React.useState<any[] | null>(null);
  const [suppressed, setSuppressed] = React.useState<any[] | null>(null);
  const [open, setOpen] = React.useState({ jobs: false, suppressed: false });
  const load = React.useCallback(async () => {
    const [a, b] = await Promise.all([authFetch('/admin/auth/email-jobs').then(r => r.json()).catch(() => ({})), authFetch('/admin/auth/email-suppressions').then(r => r.json()).catch(() => ({}))]);
    setJobs(a.jobs ?? []); setSuppressed(b.suppressions ?? []);
  }, [authFetch]);
  React.useEffect(() => { void load(); }, [load]);
  const act = async (path: string, done: string) => {
    const res = await authFetch(path, { method: 'POST' }); const body = await res.json().catch(() => ({}));
    if (!res.ok || body.ok === false) { toast(body.error || 'That did not work.', 'error'); return; }
    toast(done); void load();
  };
  const shownJobs = open.jobs ? jobs ?? [] : (jobs ?? []).slice(0, COLLAPSED);
  const shownSuppressed = open.suppressed ? suppressed ?? [] : (suppressed ?? []).slice(0, COLLAPSED);
  return <>
    <PageHeader title="Email" description="Messages Aryuki Account sent or tried to send, and addresses it no longer sends to." />
    <section className="panel"><div className="panel-head"><div><h2>Email jobs</h2><p>Newest first. Failed messages can be sent again.</p></div></div>
      {!jobs ? <div className="panel-body"><Skeleton rows={4} /></div> : !jobs.length ? <EmptyState icon={Mail} title="No emails yet" />
        : <div className="table-wrap flush"><table className="table"><thead><tr><th>Message</th><th>Recipient</th><th>Status</th><th>Queued</th><th>Sent</th><th /></tr></thead>
          <tbody>{shownJobs.map(job => <tr key={job.id}>
            <td><div className="cell-main"><span>{job.subject || humanize(job.template_name || 'message')}</span>{job.last_error && <span style={{ color: 'var(--danger)' }}>{emailErrorText[job.last_error] ?? humanize(String(job.last_error))}</span>}</div></td>
            <td className="truncate" style={{ maxWidth: '16rem' }}>{job.to_email || '—'}</td>
            <td><StatusBadge status={job.status === 'sent' ? 'active' : job.status === 'failed' ? 'revoked' : 'pending'} label={humanize(job.status)} />{job.attempts > 1 && <span className="subtle-text"> · {job.attempts} attempts</span>}</td>
            <td className="nowrap subtle-text">{formatDate(job.created_at)}</td><td className="nowrap subtle-text">{job.sent_at ? formatDate(job.sent_at) : '—'}</td>
            <td>{job.status === 'failed' && <button type="button" className="btn btn-ghost btn-sm" onClick={() => void act(`/admin/auth/email-jobs/${encodeURIComponent(job.id)}/retry`, 'Sent again.')}>Retry</button>}</td>
          </tr>)}</tbody></table>
          <ShowAll total={jobs.length} open={open.jobs} onToggle={() => setOpen(p => ({ ...p, jobs: !p.jobs }))} noun="email jobs" /></div>}
    </section>
    <section className="panel"><div className="panel-head"><div><h2>Suppressed addresses</h2><p>Addresses that bounced or complained. Release one to send to it again.</p></div></div>
      {!suppressed ? <div className="panel-body"><Skeleton rows={3} /></div> : !suppressed.length ? <EmptyState icon={Activity} title="No suppressed addresses" />
        : <div className="table-wrap flush"><table className="table"><thead><tr><th>Address</th><th>Reason</th><th>Source</th><th>Hits</th><th>Last seen</th><th /></tr></thead>
          <tbody>{shownSuppressed.map(s => <tr key={s.id}>
            <td>{s.email_hint || s.email_domain || '—'}</td><td>{humanize(String(s.reason || '—'))}</td><td className="subtle-text">{s.source || '—'}</td><td>{s.hits ?? 0}</td>
            <td className="nowrap subtle-text">{formatDate(s.last_seen_at)}</td>
            <td><button type="button" className="btn btn-ghost btn-sm" onClick={() => void act(`/admin/auth/email-suppressions/${encodeURIComponent(s.id)}/release`, 'Address released.')}>Release</button></td>
          </tr>)}</tbody></table>
          <ShowAll total={suppressed.length} open={open.suppressed} onToggle={() => setOpen(p => ({ ...p, suppressed: !p.suppressed }))} noun="addresses" /></div>}
    </section>
  </>;
}

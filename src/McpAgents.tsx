// MCP authorization UI: consent screen, "Connected agents" in the account area, and the administrator MCP tab.
// Design: design/mcp-authorization/11-ui-requirements.md.
import React from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, Bot, CheckCircle2, Info, ShieldCheck, Trash2 } from 'lucide-react';
import { askConfirm, toast } from './ui';
import { useThemeMode } from './theme';
import './mcp.css';

type ClientDisplay = { client_id: string; tier: string; title: string; vendor: string | null; claimed_name: string; domain: string | null;
  redirect_host: string; source_notice: boolean; distribution_url: string | null; reauth: string | null };
type ConsentScope = { name: string; title: string; description: string; risk: string; data_class: string; group: string; high_risk: boolean;
  critical: boolean; available: boolean; unavailable_reason: string | null; default_selected: boolean; already_granted: boolean; requested: boolean };
type ConsentDetails = { client: ClientDisplay; app: { app_id: string; name: string; resource: string; resource_uri: string; privacy_url: string | null; retiring: boolean };
  scopes: ConsentScope[]; durations: string[]; policy: { std_max_days: number; std_idle_days: number; high_max_days: number; high_idle_days: number };
  existing_grant: { authorized_expires_at: number; adds_scopes: boolean } | null };

const tierBadge: Record<string, string> = { first_party: 'Platform app', verified: 'Verified', known_local: 'Known app', domain: 'Domain', unverified: 'Unverified' };
const durationLabel = (value: string, policy: ConsentDetails['policy']) => ({
  default: `Until you remove it (up to ${Math.round(policy.std_max_days / 365 * 10) / 10 >= 1 ? Math.round(policy.std_max_days / 365 * 10) / 10 + ' year' : policy.std_max_days + ' days'}; ends after ${policy.std_idle_days} days without use)`,
  P1D: '1 day', P7D: '7 days', P30D: '30 days', P90D: '90 days', P365D: '1 year',
} as Record<string, string>)[value] ?? value;
const date = (seconds: number | null | undefined) => seconds ? new Date(seconds * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
const riskLabel = (risk: string) => ({ low: 'Low risk', medium: 'Moderate risk', high: 'High risk', critical: 'Critical' } as Record<string, string>)[risk] ?? risk;

function ClientIdentity({ client }: { client: ClientDisplay }) {
  return (
    <div className="mcp-client">
      <span className="mcp-client-icon" aria-hidden="true"><Bot size={22} /></span>
      <div>
        <div className="mcp-client-title">{client.title} <span className="mcp-badge" data-tier={client.tier}>{tierBadge[client.tier] ?? client.tier}</span></div>
        <div className="mcp-muted">
          {client.vendor ? `${client.vendor} · ` : ''}{client.tier === 'domain' || client.tier === 'unverified' ? `Calls itself “${client.claimed_name}” · ` : ''}
          Returns to {client.redirect_host}
        </div>
      </div>
    </div>
  );
}

function SourceNotice({ client }: { client: ClientDisplay }) {
  if (!client.source_notice) return null;
  return (
    <div className="mcp-notice" role="note">
      <Info size={18} aria-hidden="true" />
      <p>This app runs on your computer, so we can’t confirm this copy is genuine. Continue only if you installed it from its official source
        {client.distribution_url ? <>: <a href={client.distribution_url} target="_blank" rel="noreferrer noopener">{new URL(client.distribution_url).host}</a></> : ''}.</p>
    </div>
  );
}

/** /oauth/consent?request=... */
export function McpConsentPage() {
  const { theme } = useThemeMode('light');
  const [params] = useSearchParams();
  const request = params.get('request') || '';
  const [details, setDetails] = React.useState<ConsentDetails | null>(null);
  const [error, setError] = React.useState('');
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [duration, setDuration] = React.useState('default');
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    document.title = 'Allow access · Aryuki Account';
    fetch('/oauth/consent/request/' + encodeURIComponent(request), { credentials: 'include' })
      .then(async (r) => { if (!r.ok) throw new Error(r.status === 404 ? 'This request has expired. Start the connection again from your AI app.' : 'The request could not be loaded.'); return r.json(); })
      .then((d: ConsentDetails) => { setDetails(d); setSelected(new Set(d.scopes.filter(s => s.available && s.requested && s.default_selected || s.already_granted && s.available).map(s => s.name))); })
      .catch((e) => setError(e.message));
  }, [request]);

  const decide = async (decision: 'allow' | 'deny') => {
    if (!details) return;
    const critical = details.scopes.filter(s => s.critical && selected.has(s.name));
    if (decision === 'allow' && critical.length && !await askConfirm(`You are allowing ${details.client.title} to: ${critical.map(s => s.title).join(', ')}.`, { title: 'Allow administrative permissions?', confirmLabel: 'Allow', tone: 'danger' })) return;
    setBusy(true);
    try {
      const r = await fetch('/oauth/consent', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ request_id: request, decision, scopes: [...selected], duration }) });
      const body = await r.json();
      if (!r.ok || !body.redirect) throw new Error(body.code === 'no_scopes_selected' ? 'Choose at least one permission.' : 'The decision could not be saved. Start again from your AI app.');
      window.location.assign(body.redirect);
    } catch (e: any) { toast(e.message, 'error'); setBusy(false); }
  };

  const groups = React.useMemo(() => {
    const map = new Map<string, ConsentScope[]>();
    for (const scope of details?.scopes ?? []) map.set(scope.group, [...(map.get(scope.group) ?? []), scope]);
    return [...map.entries()].sort(([a], [b]) => (a === 'billing' ? 1 : 0) - (b === 'billing' ? 1 : 0));
  }, [details]);

  return (
    <div data-theme={theme} className="dashboard-theme mcp-page">
      <main className="mcp-consent settings-card ua-card" id="main">
        {error ? <div className="ua-empty" role="alert"><p>{error}</p></div> : !details ? <p role="status">Loading…</p> : <>
          <h1>Allow an AI app to use {details.app.name}?</h1>
          <ClientIdentity client={details.client} />
          <SourceNotice client={details.client} />
          {details.app.retiring && <div className="mcp-notice mcp-notice--warn" role="note"><AlertTriangle size={18} aria-hidden="true" /><p>{details.app.name} is retiring this connection.</p></div>}
          <section aria-labelledby="mcp-perms">
            <h2 id="mcp-perms">It will be able to</h2>
            {groups.map(([group, scopes]) => (
              <fieldset key={group} className="mcp-group">
                {group === 'billing' && <legend>Billing information (read-only) — cannot buy, pay, change plans or manage Billing</legend>}
                {scopes.map((scope) => (
                  <label key={scope.name} className="mcp-scope" data-disabled={!scope.available || undefined}>
                    <input type="checkbox" disabled={!scope.available || busy} checked={selected.has(scope.name)}
                      onChange={(e) => setSelected((prev) => { const next = new Set(prev); if (e.target.checked) next.add(scope.name); else next.delete(scope.name); return next; })} />
                    <span>
                      <span className="mcp-scope-title">{scope.title} <span className="mcp-risk" data-risk={scope.risk}>{riskLabel(scope.risk)}</span>
                        {scope.already_granted && <span className="mcp-muted"> · already allowed</span>}</span>
                      <span className="mcp-muted">{scope.description}</span>
                      {!scope.available && <span className="mcp-muted">{scope.unavailable_reason === 'requires_two_step_verification'
                        ? 'Sign in with 2-step verification to allow this.' : 'Not available to this app.'}</span>}
                    </span>
                  </label>
                ))}
              </fieldset>
            ))}
          </section>
          <section aria-labelledby="mcp-duration">
            <h2 id="mcp-duration">For how long</h2>
            {details.existing_grant?.adds_scopes
              ? <p className="mcp-muted">These permissions join your existing connection, which ends on {date(details.existing_grant.authorized_expires_at)}.</p>
              : <select value={duration} onChange={(e) => setDuration(e.target.value)} aria-label="Authorization duration" disabled={busy}>
                  {details.durations.map((value) => <option key={value} value={value}>{durationLabel(value, details.policy)}</option>)}
                </select>}
            {details.scopes.some(s => s.high_risk) && <p className="mcp-muted">Delete and share permissions end after {details.policy.high_max_days} days at most,
              or earlier if this connection is not used for {details.policy.high_idle_days} days.</p>}
          </section>
          <p className="mcp-muted">Requested resource: {details.app.resource_uri}{details.app.privacy_url && <> · <a href={details.app.privacy_url} target="_blank" rel="noreferrer noopener">Privacy policy</a></>}. You can remove access at any time in your account under Connected agents.</p>
          <div className="mcp-actions">
            <button type="button" className="ui-button-secondary" disabled={busy} onClick={() => void decide('deny')}>Cancel</button>
            <button type="button" className="ui-button-primary" disabled={busy || !selected.size} onClick={() => void decide('allow')}>Allow</button>
          </div>
        </>}
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------

type AgentScope = { scope: string; title: string; description: string; risk: string; state: string; expires_at: number; billing: boolean; high_risk: boolean };
type AgentGrant = { grant_id: string; client: ClientDisplay; kind: string; status: string; status_reason: string | null; created_at: number; last_used_at: number;
  selected_duration: string; authorized_expires_at: number; inactivity_deadline: number; high_risk_lapse_at: number | null; scopes: AgentScope[];
  activity_30d: { tool_calls: number; refreshes: number; denied_calls: number } };
type AgentGroup = { app: { app_id: string; name: string; resource: string; resource_status: string }; grants: AgentGrant[] };

const statusText = (grant: AgentGrant) => {
  if (grant.status === 'revoked') return 'Removed';
  if (grant.status === 'expired') return 'Needs reconnection';
  if (grant.status === 'suspended') return grant.status_reason === 'entitlement' ? 'Paused: plan or purchase ended (Billing status only)'
    : grant.status_reason === 'risk_hold' ? 'Paused: account hold' : 'Paused';
  if (grant.scopes.some(s => s.state === 'needs_reconsent')) return 'Needs re-approval';
  if (grant.authorized_expires_at - Date.now() / 1000 < 14 * 86400) return 'Expiring soon';
  return 'Active';
};
const scopeState = (scope: AgentScope) => ({ active: '', needs_reconsent: 'Changed — approve again', expired: 'Ended — approve again',
  lapsed_idle: 'Ended after 14 days without use — approve again', removed: 'Removed' } as Record<string, string>)[scope.state] ?? scope.state;

async function agentAction(action: string, body: object) {
  const r = await fetch('/api/account/agents/' + action, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('The change could not be saved.');
  return r.json();
}

/** Account area: authorizations grouped by SubApp (11 §3). */
export function ConnectedAgents() {
  const [groups, setGroups] = React.useState<AgentGroup[] | null>(null);
  const [error, setError] = React.useState(false);
  const load = React.useCallback(() => {
    fetch('/api/account/agents', { credentials: 'include' }).then(r => r.ok ? r.json() : Promise.reject()).then(d => setGroups(d.groups)).catch(() => setError(true));
  }, []);
  React.useEffect(load, [load]);
  const run = async (message: string, action: string, body: object, title = 'Remove access?') => {
    if (!await askConfirm(message, { title, confirmLabel: 'Remove', tone: 'danger' })) return;
    try { await agentAction(action, body); toast('Access removed. The AI app can no longer renew it; access it already has ends within 10 minutes.'); load(); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  if (error) return <section className="settings-card ua-card"><div className="ua-empty" role="alert"><p>Connected agents could not be loaded.</p></div></section>;
  if (!groups) return <p role="status">Loading…</p>;
  return (
    <div className="ua-stack">
      <header className="ua-page-head"><h1>Connected agents</h1><p>AI apps you allowed to use your Apps. Each App and each AI app has its own permission, and you can remove any of them.</p></header>
      {!groups.length && <section className="settings-card ua-card"><div className="ua-empty"><p>No AI apps are connected. When an AI app asks to use one of your Apps, you approve it here first.</p></div></section>}
      {groups.map((group) => (
        <section key={group.app.app_id} className="settings-card ua-card mcp-app-card" aria-labelledby={'mcp-app-' + group.app.app_id}>
          <div className="ua-card-head mcp-app-head">
            <div><h2 id={'mcp-app-' + group.app.app_id}>{group.app.name}</h2><p>{group.grants.length} connected {group.grants.length === 1 ? 'agent' : 'agents'}</p></div>
            {group.grants.some(g => g.status !== 'revoked') && <button type="button" className="ui-button-ghost" onClick={() => void run(`Remove every AI app’s access to ${group.app.name}?`, 'revoke-app', { app_id: group.app.app_id })}>Remove all for this App</button>}
          </div>
          {group.grants.map((grant) => (
            <article key={grant.grant_id} className="mcp-grant" data-status={grant.status}>
              <div className="mcp-grant-head">
                <ClientIdentity client={grant.client} />
                <span className="mcp-status">{statusText(grant)}</span>
              </div>
              {grant.client.source_notice && grant.status !== 'revoked' && <p className="mcp-muted"><Info size={14} aria-hidden="true" /> Make sure this app was installed from its official source.</p>}
              <dl className="mcp-facts">
                <div><dt>Connected</dt><dd>{date(grant.created_at)}</dd></div>
                <div><dt>Last used</dt><dd>{date(grant.last_used_at)}</dd></div>
                <div><dt>Duration</dt><dd>{grant.selected_duration === 'default' ? 'Default' : grant.selected_duration.replace(/^P(\d+)D$/, '$1 days')}</dd></div>
                <div><dt>Expires</dt><dd>{date(grant.authorized_expires_at)}</dd></div>
                <div><dt>Ends if unused after</dt><dd>{date(grant.inactivity_deadline)}</dd></div>
                {grant.high_risk_lapse_at && <div><dt>Delete/share end</dt><dd>{date(grant.high_risk_lapse_at)}</dd></div>}
                <div><dt>Last 30 days</dt><dd>{grant.activity_30d.tool_calls} actions · {grant.activity_30d.denied_calls} refused</dd></div>
              </dl>
              <ul className="mcp-scopes">
                {grant.scopes.map((scope) => (
                  <li key={scope.scope} data-state={scope.state}>
                    <span>{scope.billing && <span className="mcp-chip">Billing (read-only)</span>} {scope.title} <span className="mcp-risk" data-risk={scope.risk}>{riskLabel(scope.risk)}</span>
                      {scope.state !== 'active' && <span className="mcp-muted"> · {scopeState(scope)}</span>}</span>
                    {scope.state === 'active' && grant.status !== 'revoked' && <button type="button" className="ui-button-ghost" aria-label={'Remove permission ' + scope.title}
                      onClick={() => void run(`Remove “${scope.title}” from ${grant.client.title}?`, 'reduce', { grant_id: grant.grant_id, remove: [scope.scope] }, 'Remove permission?')}>Remove</button>}
                  </li>
                ))}
              </ul>
              {(grant.status === 'expired' || grant.scopes.some(s => s.state !== 'active' && s.state !== 'removed')) && grant.status !== 'revoked' &&
                <p className="mcp-muted">To approve again, reconnect {group.app.name} in {grant.client.title}. {grant.client.reauth ?? 'Open the app’s connection settings and sign in again.'}</p>}
              {grant.status !== 'revoked' && <div className="mcp-actions">
                <button type="button" className="ui-button-ghost" onClick={() => void run(`Remove ${grant.client.title} from every App?`, 'revoke-client', { client_id: grant.client.client_id }, 'Remove this agent everywhere?')}>Remove this agent everywhere</button>
                <button type="button" className="ui-button-danger" onClick={() => void run(`${grant.client.title} will no longer be able to use ${group.app.name}.`, 'revoke', { grant_id: grant.grant_id })}><Trash2 size={16} aria-hidden="true" /> Remove access</button>
              </div>}
            </article>
          ))}
        </section>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------

type AdminFetch = (input: string, init?: RequestInit) => Promise<Response>;
const days = (seconds: number) => Math.round(seconds / 86400);

/** Administrator console: MCP resources and manifests, known clients, clients, policies, grants (11 §4). */
export function AdminMcp({ authFetch }: { authFetch: AdminFetch }) {
  const [data, setData] = React.useState<any>(null);
  const [revisions, setRevisions] = React.useState<Record<string, any[]>>({});
  const load = React.useCallback(() => { authFetch('/admin/mcp/overview').then(r => r.json()).then(setData).catch(() => toast('MCP data could not be loaded.', 'error')); }, [authFetch]);
  React.useEffect(load, [load]);
  const post = async (path: string, body: object, method = 'POST') => {
    const r = await authFetch(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(out.code || 'request_failed');
    return out;
  };
  const showRevisions = async (id: string) => {
    const r = await authFetch(`/admin/mcp/resources/${id}/revisions`); const d = await r.json();
    setRevisions(prev => ({ ...prev, [id]: d.items }));
  };
  if (!data) return <p role="status">Loading…</p>;
  const policy = data.policy;
  return (
    <div className="mcp-admin">
      <section className="settings-card ua-card">
        <div className="ua-card-head"><h2>MCP resources</h2><p>Each SubApp MCP endpoint is a protected resource. Approve capability manifests before they take effect.</p></div>
        <AddResource onSave={async (body) => { await post('/admin/mcp/resources', body); toast('Resource saved.'); load(); }} />
        <table className="mcp-table"><thead><tr><th>App</th><th>Resource</th><th>Status</th><th>Revision</th><th>Active grants</th><th>Pending</th><th /></tr></thead>
          <tbody>{data.resources.map((r: any) => (
            <React.Fragment key={r.resource_id}>
              <tr><td>{r.app_name ?? r.app_id}</td><td><code>{r.resource_uri}</code></td><td>{r.status}</td><td>{r.active_revision ?? '—'}</td><td>{r.active_grants}</td><td>{r.pending_revisions}</td>
                <td className="mcp-row-actions">
                  <button type="button" className="ui-button-ghost" onClick={() => void showRevisions(r.resource_id)}>Revisions</button>
                  {['draft', 'suspended'].includes(r.status) && r.active_revision && <button type="button" className="ui-button-secondary" onClick={() => post('/admin/mcp/resources', { app_id: r.app_id, resource_uri: r.resource_uri, display_name: r.display_name, status: 'active' }).then(load).catch(e => toast(e.message, 'error'))}>Activate</button>}
                  {r.status === 'active' && <button type="button" className="ui-button-ghost" onClick={() => post('/admin/mcp/resources', { app_id: r.app_id, resource_uri: r.resource_uri, display_name: r.display_name, status: 'suspended' }).then(load).catch(e => toast(e.message, 'error'))}>Suspend</button>}
                </td></tr>
              {revisions[r.resource_id] && <tr><td colSpan={7}>
                {revisions[r.resource_id].map((rev: any) => (
                  <div key={rev.revision} className="mcp-revision">
                    <strong>Revision {rev.revision}</strong> · {rev.state} · submitted by {rev.submitted_by}
                    {rev.validation?.errors?.length > 0 && <ul className="mcp-errors">{rev.validation.errors.map((e: string) => <li key={e}>{e}</li>)}</ul>}
                    {rev.validation?.warnings?.length > 0 && <p className="mcp-muted">Warnings: {rev.validation.warnings.join(', ')}</p>}
                    <p className="mcp-muted">Added: {(rev.diff?.added ?? []).join(', ') || '—'} · Material (re-approval needed): {(rev.diff?.material ?? []).join(', ') || '—'} · New tools: {(rev.diff?.tools_added ?? []).join(', ') || '—'}</p>
                    {rev.state === 'submitted' && <div className="mcp-actions">
                      <button type="button" className="ui-button-secondary" onClick={() => post(`/admin/mcp/resources/${r.resource_id}/revisions/${rev.revision}/decision`, { decision: 'reject' }).then(() => { load(); void showRevisions(r.resource_id); })}>Reject</button>
                      <button type="button" className="ui-button-primary" onClick={() => post(`/admin/mcp/resources/${r.resource_id}/revisions/${rev.revision}/decision`, { decision: 'approve' }).then(() => { toast('Revision activated.'); load(); void showRevisions(r.resource_id); })}>Approve and activate</button>
                    </div>}
                  </div>
                ))}
              </td></tr>}
            </React.Fragment>
          ))}</tbody></table>
      </section>

      <section className="settings-card ua-card">
        <div className="ua-card-head"><h2>Authorization policy</h2><p>Defaults apply to new consents. Shorter limits also apply to existing grants; longer limits never apply retroactively.</p></div>
        <PolicyForm policy={policy} onSave={async (next) => { await post('/admin/mcp/policy', { ...next, expected_version: policy.version }, 'PUT'); toast('Policy saved.'); load(); }} />
      </section>

      <section className="settings-card ua-card">
        <div className="ua-card-head"><h2>Known AI clients</h2><p>Official vendor metadata. Only these entries show a vendor or product name; local apps always show the official-source notice.</p></div>
        <table className="mcp-table"><thead><tr><th>Product</th><th>Vendor</th><th>Kind</th><th>Client ID</th><th>Status</th></tr></thead>
          <tbody>{data.known_clients.map((k: any) => <tr key={k.client_id}><td>{k.product_name}</td><td>{k.vendor_name}</td><td>{k.client_kind}</td><td><code>{k.client_id}</code></td><td>{k.status}</td></tr>)}</tbody></table>
        <KnownClientForm onSave={async (body) => { await post('/admin/mcp/known-clients', body, 'PUT'); toast('Known client saved.'); load(); }} />
      </section>

      <section className="settings-card ua-card">
        <div className="ua-card-head"><h2>Clients</h2><p>Clients that asked for authorization. Blocking a client removes all of its grants.</p></div>
        <table className="mcp-table"><thead><tr><th>Client</th><th>Registration</th><th>Override</th><th>Active grants</th><th>Last used</th><th /></tr></thead>
          <tbody>{data.clients.map((cl: any) => <tr key={cl.client_id}><td>{cl.claimed_name}<div className="mcp-muted"><code>{cl.client_id}</code></div></td><td>{cl.registration}</td>
            <td>{cl.trust_override ?? '—'}</td><td>{cl.active_grants}</td><td>{date(cl.last_used_at)}</td>
            <td>{cl.trust_override === 'blocked'
              ? <button type="button" className="ui-button-ghost" onClick={() => post('/admin/mcp/clients/tier', { client_id: cl.client_id, override: null }).then(load)}>Unblock</button>
              : <button type="button" className="ui-button-danger" onClick={async () => { if (await askConfirm('Block this client and remove all of its grants?', { tone: 'danger', confirmLabel: 'Block' })) post('/admin/mcp/clients/tier', { client_id: cl.client_id, override: 'blocked', reason: 'admin' }).then(load); }}>Block</button>}</td></tr>)}</tbody></table>
      </section>

      <section className="settings-card ua-card">
        <div className="ua-card-head"><h2>Recent grants</h2></div>
        <table className="mcp-table"><thead><tr><th>App</th><th>Client</th><th>Status</th><th>Created</th><th>Last used</th><th>Expires</th><th /></tr></thead>
          <tbody>{data.grants.map((g: any) => <tr key={g.grant_id}><td>{g.app_id}</td><td><code>{g.client_id}</code></td><td>{g.status}{g.status_reason ? ` (${g.status_reason})` : ''}</td>
            <td>{date(g.created_at)}</td><td>{date(g.last_meaningful_activity_at)}</td><td>{date(g.authorized_expires_at)}</td>
            <td>{['active', 'suspended'].includes(g.status) && <button type="button" className="ui-button-ghost" onClick={async () => { if (await askConfirm('Revoke this grant?', { tone: 'danger', confirmLabel: 'Revoke' })) post('/admin/mcp/grants/revoke', { grant_id: g.grant_id }).then(load); }}>Revoke</button>}</td></tr>)}</tbody></table>
      </section>
      <p className="mcp-muted"><ShieldCheck size={14} aria-hidden="true" /> Every change here is recorded in the MCP audit log. <CheckCircle2 size={14} aria-hidden="true" /> Policy hard limits: access 5–15 minutes, standard 365 days, high-risk 90 days, personal tokens 90 days.</p>
    </div>
  );
}

function AddResource({ onSave }: { onSave: (body: object) => Promise<void> }) {
  const [form, setForm] = React.useState({ app_id: '', resource_uri: '', display_name: '', privacy_url: '' });
  const set = (key: string) => (e: React.ChangeEvent<HTMLInputElement>) => setForm(prev => ({ ...prev, [key]: e.target.value }));
  return (
    <form className="mcp-form" onSubmit={(e) => { e.preventDefault(); onSave(form).catch((err) => toast(err.message === 'v2_app_required' ? 'MCP is available for V2 Apps only.' : err.message, 'error')); }}>
      <label>App ID<input required value={form.app_id} onChange={set('app_id')} /></label>
      <label>Resource URL<input required type="url" placeholder="https://app.example/mcp" value={form.resource_uri} onChange={set('resource_uri')} /></label>
      <label>Display name<input required value={form.display_name} onChange={set('display_name')} /></label>
      <label>Privacy policy<input type="url" value={form.privacy_url} onChange={set('privacy_url')} /></label>
      <button type="submit" className="ui-button-secondary">Add or update resource</button>
    </form>
  );
}

function PolicyForm({ policy, onSave }: { policy: any; onSave: (next: any) => Promise<void> }) {
  const [form, setForm] = React.useState({ access_minutes: policy.access_ttl / 60, std_idle: days(policy.std_idle), std_max: days(policy.std_max),
    high_idle: days(policy.high_idle), high_max: days(policy.high_max), manual_max: days(policy.manual_max), replay_window: policy.replay_window });
  const field = (key: keyof typeof form, label: string) => <label>{label}<input type="number" min={0} value={form[key]} onChange={(e) => setForm(prev => ({ ...prev, [key]: Number(e.target.value) }))} /></label>;
  return (
    <form className="mcp-form" onSubmit={(e) => { e.preventDefault(); onSave({ access_ttl: form.access_minutes * 60, std_idle: form.std_idle * 86400, std_max: form.std_max * 86400,
      high_idle: form.high_idle * 86400, high_max: form.high_max * 86400, manual_max: form.manual_max * 86400, replay_window: form.replay_window,
      consent_reuse: policy.consent_reuse }).catch((err) => toast(err.message === 'invalid_policy' ? 'Values are outside the allowed limits.' : err.message, 'error')); }}>
      {field('access_minutes', 'Access token (minutes)')}{field('std_idle', 'Standard inactivity (days)')}{field('std_max', 'Standard maximum (days)')}
      {field('high_idle', 'High-risk inactivity (days)')}{field('high_max', 'High-risk maximum (days)')}{field('manual_max', 'Personal token maximum (days)')}
      {field('replay_window', 'Refresh retry window (seconds)')}
      <button type="submit" className="ui-button-primary">Save policy</button>
    </form>
  );
}

function KnownClientForm({ onSave }: { onSave: (body: object) => Promise<void> }) {
  const [form, setForm] = React.useState({ client_id: '', vendor_name: '', product_name: '', client_kind: 'local', official_redirect_hosts: '', distribution_url: '', documentation_url: '', reauth_en: '', expected_version: '' });
  const set = (key: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm(prev => ({ ...prev, [key]: e.target.value }));
  return (
    <form className="mcp-form" onSubmit={(e) => { e.preventDefault(); onSave({ client_id: form.client_id, vendor_name: form.vendor_name, product_name: form.product_name, client_kind: form.client_kind,
      official_redirect_hosts: form.official_redirect_hosts.split(',').map(s => s.trim()).filter(Boolean), distribution_url: form.distribution_url || null,
      documentation_url: form.documentation_url, reauth_text: { en: form.reauth_en, ja: '' }, expected_version: form.expected_version ? Number(form.expected_version) : undefined })
      .catch((err) => toast(err.message === 'version_conflict' ? 'Enter the current version to change an existing entry.' : err.message, 'error')); }}>
      <label>Client ID (metadata URL)<input required type="url" value={form.client_id} onChange={set('client_id')} /></label>
      <label>Vendor<input required value={form.vendor_name} onChange={set('vendor_name')} /></label>
      <label>Product<input required value={form.product_name} onChange={set('product_name')} /></label>
      <label>Kind<select value={form.client_kind} onChange={set('client_kind')}><option value="local">Local</option><option value="hosted">Hosted</option></select></label>
      <label>Official redirect hosts<input placeholder="host.example, other.example" value={form.official_redirect_hosts} onChange={set('official_redirect_hosts')} /></label>
      <label>Official distribution URL<input type="url" value={form.distribution_url} onChange={set('distribution_url')} /></label>
      <label>Official documentation URL<input required type="url" value={form.documentation_url} onChange={set('documentation_url')} /></label>
      <label>Reauthorization steps<input value={form.reauth_en} onChange={set('reauth_en')} /></label>
      <label>Current version (when editing)<input type="number" value={form.expected_version} onChange={set('expected_version')} /></label>
      <button type="submit" className="ui-button-secondary">Save known client</button>
    </form>
  );
}

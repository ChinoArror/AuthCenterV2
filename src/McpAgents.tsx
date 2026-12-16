// MCP authorization UI: consent screen, "Connected agents" in the account area, and the administrator MCP tab.
// Design: design/mcp-authorization/11-ui-requirements.md.
import React from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, Bot, CheckCircle2, ExternalLink, Info, KeyRound, Pencil, Plus, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { adminRequest } from './adminSessionClient';
import { Select, Sheet } from './admin/kit';
import { Modal } from './ui';
import { askConfirm, toast } from './ui';
import { useThemeMode } from './theme';
import { VerifyPanel, userRequester } from './SecurityVerify';
import { SuccessScreen } from './SuccessScreen';
import './mcp.css';

type ClientDisplay = { client_id: string; tier: string; title: string; vendor: string | null; claimed_name: string; domain: string | null;
  redirect_host: string; source_notice: boolean; distribution_url: string | null; reauth: string | null; icon_url?: string | null };
type ConsentScope = { name: string; title: string; description: string; risk: string; data_class: string; group: string; high_risk: boolean;
  critical: boolean; available: boolean; unavailable_reason: string | null; default_selected: boolean; already_granted: boolean; requested: boolean };
type ConsentDetails = { client: ClientDisplay; app: { app_id: string; name: string; resource: string; resource_uri: string; privacy_url: string | null; retiring: boolean;
    icon_url: string | null; homepage_url: string | null; terms_url: string | null; description: string | null };
  scopes: ConsentScope[]; durations: string[]; policy: { std_max_days: number; std_idle_days: number; high_max_days: number; high_idle_days: number };
  existing_grant: { authorized_expires_at: number; adds_scopes: boolean } | null;
  two_step?: { enabled: boolean; verified: boolean } | null;
  account?: { kind: 'user' | 'admin'; name: string; username: string | null; email: string | null; switch_url: string | null } | null };

const TWO_STEP_DONE = 'aryuki-two-step-done';
const TWO_STEP_SETUP_URL = '/user?to=' + encodeURIComponent('security/two-step');

/** Opens a small window next to this one; falls back to a new tab when pop-ups are blocked. Returns the window. */
function openSmallWindow(url: string, name: string) {
  const width = 520, height = 720;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
  return window.open(url, name, `popup=yes,width=${width},height=${height},left=${left},top=${top}`) ?? window.open(url, '_blank', 'noopener');
}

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
      <span className="mcp-client-icon" aria-hidden="true">{client.icon_url ? <img src={client.icon_url} alt="" width={28} height={28} /> : <Bot size={22} />}</span>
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

  const [allowed, setAllowed] = React.useState<string | null>(null);
  const [watching, setWatching] = React.useState<Window | null>(null);
  const loaded = React.useRef(false);
  // First load preselects as before; later loads (after 2-step setup or verification) keep the person's ticks and add none.
  const load = React.useCallback(() => {
    fetch('/oauth/consent/request/' + encodeURIComponent(request), { credentials: 'include' })
      .then(async (r) => { if (!r.ok) throw new Error(r.status === 404 ? 'This request has expired. Start the connection again from your AI app.' : 'The request could not be loaded.'); return r.json(); })
      .then((d: ConsentDetails) => {
        setDetails(d);
        if (!loaded.current) setSelected(new Set(d.scopes.filter(s => s.available && s.requested && s.default_selected || s.already_granted && s.available).map(s => s.name)));
        else setSelected(prev => new Set([...prev].filter(name => d.scopes.some(s => s.name === name && s.available))));
        loaded.current = true;
      })
      .catch((e) => { if (!loaded.current) setError(e.message); });
  }, [request]);
  React.useEffect(() => { document.title = 'Allow access · Aryuki Account'; load(); }, [load]);
  // Refresh when the pop-up reports success, when it closes, or when this window regains focus.
  React.useEffect(() => {
    const onMessage = (event: MessageEvent) => { if (event.origin === window.location.origin && event.data?.type === TWO_STEP_DONE) load(); };
    const onFocus = () => { if (watching) load(); };
    window.addEventListener('message', onMessage); window.addEventListener('focus', onFocus);
    const timer = watching ? window.setInterval(() => { if (watching.closed) { setWatching(null); load(); } }, 800) : 0;
    return () => { window.removeEventListener('message', onMessage); window.removeEventListener('focus', onFocus); if (timer) window.clearInterval(timer); };
  }, [watching, load]);
  const openTwoStep = (mode: 'setup' | 'verify') => setWatching(openSmallWindow(mode === 'setup' ? TWO_STEP_SETUP_URL : '/oauth/verify', 'aryuki-two-step'));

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
      if (decision === 'deny') { window.location.assign(body.redirect); return; }
      // Show Aryuki Account's success screen briefly, then hand the browser back to the AI app.
      setAllowed(body.redirect);
      window.setTimeout(() => window.location.assign(body.redirect), 1200);
    } catch (e: any) { toast(e.message, 'error'); setBusy(false); }
  };

  const groups = React.useMemo(() => {
    const map = new Map<string, ConsentScope[]>();
    for (const scope of details?.scopes ?? []) map.set(scope.group, [...(map.get(scope.group) ?? []), scope]);
    // App permissions first, then Account information, then Billing information.
    const rank = (group: string) => group === 'billing' ? 2 : group === 'account' ? 1 : 0;
    return [...map.entries()].sort(([a], [b]) => rank(a) - rank(b));
  }, [details]);

  if (allowed && details) {
    return <SuccessScreen
      message={<>You can now close this tab and return to {details.client.title}.</>}
      action={<>You should be redirected back to {details.client.title}. <a href={allowed}>Click here</a> if that does not happen.</>} />;
  }

  return (
    <div data-theme={theme} className="dashboard-theme mcp-page">
      <main className="mcp-consent settings-card ua-card" id="main">
        {error ? <div className="ua-empty" role="alert"><p>{error}</p></div> : !details ? <p role="status">Loading…</p> : <>
          <div className="mcp-app-summary">
            <span className="mcp-app-icon" aria-hidden="true">{details.app.icon_url ? <img src={details.app.icon_url} alt="" width={44} height={44} /> : details.app.name.slice(0, 1)}</span>
            <div>
              <h1>Allow an AI app to use {details.app.name}?</h1>
              {details.app.description && <p className="mcp-muted">{details.app.description}</p>}
              <p className="mcp-links">
                {details.app.homepage_url && <a href={details.app.homepage_url} target="_blank" rel="noreferrer noopener">Homepage <ExternalLink size={12} aria-hidden="true" /></a>}
                {details.app.privacy_url && <a href={details.app.privacy_url} target="_blank" rel="noreferrer noopener">Privacy policy <ExternalLink size={12} aria-hidden="true" /></a>}
                {details.app.terms_url && <a href={details.app.terms_url} target="_blank" rel="noreferrer noopener">Terms of Service <ExternalLink size={12} aria-hidden="true" /></a>}
              </p>
            </div>
          </div>
          {details.account && <div className="mcp-account" data-testid="consent-account">
            <span className="mcp-account-avatar" aria-hidden="true">{details.account.name.slice(0, 1).toUpperCase()}</span>
            <div><p className="mcp-muted">Connecting your account</p>
              <p><strong>{details.account.name}</strong>{details.account.username && <span className="mcp-muted"> @{details.account.username}</span>}</p>
              {details.account.email && <p className="mcp-muted">{details.account.email}</p>}</div>
            {details.account.switch_url && <a className="mcp-link" href={details.account.switch_url}>Use another account</a>}
          </div>}
          <ClientIdentity client={details.client} />
          <SourceNotice client={details.client} />
          {details.app.retiring && <div className="mcp-notice mcp-notice--warn" role="note"><AlertTriangle size={18} aria-hidden="true" /><p>{details.app.name} is retiring this connection.</p></div>}
          <section aria-labelledby="mcp-perms">
            <h2 id="mcp-perms">It will be able to</h2>
            {groups.map(([group, scopes]) => (
              <fieldset key={group} className="mcp-group">
                {group === 'account' && <legend>Account information (read-only) — each item needs its own permission</legend>}
                {group === 'billing' && <legend>Billing information (read-only) — cannot buy, pay, change plans or manage Billing</legend>}
                {scopes.map((scope) => (
                  <label key={scope.name} className="mcp-scope" data-disabled={!scope.available || undefined}>
                    <input type="checkbox" disabled={!scope.available || busy} checked={selected.has(scope.name)}
                      onChange={(e) => setSelected((prev) => { const next = new Set(prev); if (e.target.checked) next.add(scope.name); else next.delete(scope.name); return next; })} />
                    <span>
                      <span className="mcp-scope-title">{scope.title} <span className="mcp-risk" data-risk={scope.risk}>{riskLabel(scope.risk)}</span>
                        {scope.already_granted && <span className="mcp-muted"> · already allowed</span>}</span>
                      <span className="mcp-muted">{scope.description}</span>
                      {!scope.available && (scope.unavailable_reason === 'requires_two_step_verification'
                        ? <span className="mcp-muted mcp-two-step">{details.two_step && !details.two_step.enabled
                            ? <>Needs 2-step verification on your account. <button type="button" className="mcp-link" onClick={() => openTwoStep('setup')}>Set up 2-step verification <ExternalLink size={12} aria-hidden="true" /></button></>
                            : <>Needs a recent 2-step check. <button type="button" className="mcp-link" onClick={() => openTwoStep('verify')}>Need to verify it’s you <ExternalLink size={12} aria-hidden="true" /></button></>}</span>
                        : <span className="mcp-muted">Not available to this app.</span>)}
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
              : <div className="mcp-select"><Select<string> label="Authorization duration" value={duration} disabled={busy} onChange={setDuration}
                  options={details.durations.map((value) => ({ value, label: durationLabel(value, details.policy) }))} /></div>}
            {details.scopes.some(s => s.high_risk) && <p className="mcp-muted">Delete and share permissions end after {details.policy.high_max_days} days at most,
              or earlier if this connection is not used for {details.policy.high_idle_days} days.</p>}
          </section>
          <p className="mcp-muted">Requested resource: {details.app.resource_uri}. You can remove access at any time in your account under Connected agents.</p>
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

type AgentScope = { scope: string; title: string; description: string; risk: string; state: string; expires_at: number; billing: boolean; account?: boolean; high_risk: boolean };
type AgentGrant = { grant_id: string; client: ClientDisplay; kind: string; status: string; status_reason: string | null; created_at: number; last_used_at: number;
  selected_duration: string; authorized_expires_at: number; revoked_at?: number | null; inactivity_deadline: number; high_risk_lapse_at: number | null; scopes: AgentScope[];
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
/** Small window opened from the consent page: proves the second factor so 2-step-only permissions can be allowed. */
export function McpVerifyPage() {
  const { theme } = useThemeMode('light');
  const [done, setDone] = React.useState(false);
  React.useEffect(() => { document.title = 'Verify it’s you · Aryuki Account'; }, []);
  const finish = () => {
    window.opener?.postMessage({ type: TWO_STEP_DONE }, window.location.origin);
    setDone(true);
    window.setTimeout(() => window.close(), 1400);
  };
  return (
    <div data-theme={theme} className="dashboard-theme mcp-page">
      <main className="mcp-consent mcp-verify settings-card ua-card" id="main">
        <h1>Verify it’s you</h1>
        {done ? <SuccessScreen message="You can now close this window and return to the permission request."
          action={<button type="button" onClick={() => window.close()}>Close window</button>} /> : <>
          <p className="mcp-muted">Some permissions need 2-step verification. Confirm with your passkey, authenticator app or email code. Nothing else changes.</p>
          <VerifyPanel api="/api/user/verify" stateQuery="?purpose=second_factor" request={userRequester} onVerified={finish} onCancel={() => window.close()} />
        </>}
      </main>
    </div>
  );
}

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
      <PersonalTokens onCreated={load} />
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
                {grant.status === 'revoked' ? (grant.revoked_at ? <div><dt>Removed</dt><dd>{date(grant.revoked_at)}</dd></div> : null) : <>
                  <div><dt>Expires</dt><dd>{date(grant.authorized_expires_at)}</dd></div>
                  <div><dt>Ends if unused after</dt><dd>{date(grant.inactivity_deadline)}</dd></div>
                  {grant.high_risk_lapse_at && <div><dt>Delete/share end</dt><dd>{date(grant.high_risk_lapse_at)}</dd></div>}
                </>}
                <div><dt>Last 30 days</dt><dd>{grant.activity_30d.tool_calls} actions · {grant.activity_30d.denied_calls} refused</dd></div>
              </dl>
              <ul className="mcp-scopes">
                {grant.scopes.map((scope) => (
                  <li key={scope.scope} data-state={scope.state}>
                    <span>{scope.billing && <span className="mcp-chip">Billing (read-only)</span>}{scope.account && <span className="mcp-chip">Account information</span>} {scope.title} <span className="mcp-risk" data-risk={scope.risk}>{riskLabel(scope.risk)}</span>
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
  const [viewing, setViewing] = React.useState<{ src: string; title: string } | null>(null);
  const [sheet, setSheet] = React.useState<{ kind: 'resource'; initial?: any } | { kind: 'policy' } | { kind: 'client'; initial?: any } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [expanded, setExpanded] = React.useState<{ clients: boolean; grants: boolean }>({ clients: false, grants: false });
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
      {data.metrics && <section className="settings-card ua-card"><div className="ua-card-head"><h2>Last 30 days</h2></div>
        <dl className="mcp-facts mcp-pad">
          <div><dt>Active grants</dt><dd>{data.metrics.active_grants}</dd></div><div><dt>Agent actions</dt><dd>{data.metrics.tool_calls_30d}</dd></div>
          <div><dt>Refused actions</dt><dd>{data.metrics.denied_30d}</dd></div><div><dt>Token reuse detections</dt><dd>{data.metrics.reuse_30d}</dd></div>
          <div><dt>Automatic registrations</dt><dd>{data.metrics.dcr_30d}</dd></div><div><dt>Undelivered revocation events</dt><dd>{data.metrics.events_pending}</dd></div>
        </dl></section>}
      <section className="settings-card ua-card">
        <div className="ua-card-head mcp-app-head"><div><h2>MCP resources</h2><p>Each SubApp MCP endpoint is a protected resource. Approve capability manifests before they take effect.</p></div>
          <button type="button" className="btn btn-secondary" onClick={() => setSheet({ kind: 'resource' })}><Plus size={16} aria-hidden="true" /> Add resource</button></div>
        {!(data.v2_apps ?? []).length && <p className="mcp-muted mcp-pad">Register a V2 App first. MCP is available for V2 Apps only.</p>}
        <table className="mcp-table"><thead><tr><th>App</th><th>Resource</th><th>Status</th><th>Revision</th><th>Active grants</th><th>Pending</th><th /></tr></thead>
          <tbody>{data.resources.map((r: any) => (
            <React.Fragment key={r.resource_id}>
              <tr><td>{r.app_name ?? r.app_id}</td><td><code>{r.resource_uri}</code></td><td>{r.status}</td><td>{r.active_revision ?? '—'}</td><td>{r.active_grants}</td><td>{r.pending_revisions}</td>
                <td className="mcp-row-actions">
                  <button type="button" className="btn btn-ghost btn-sm" aria-label={'Edit ' + r.resource_uri} onClick={() => setSheet({ kind: 'resource', initial: r })}><Pencil size={14} aria-hidden="true" /> Edit</button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => void showRevisions(r.resource_id)}>Revisions</button>
                  {['draft', 'suspended'].includes(r.status) && r.active_revision && <button type="button" className="btn btn-secondary btn-sm" onClick={() => post('/admin/mcp/resources', { app_id: r.app_id, resource_uri: r.resource_uri, display_name: r.display_name, status: 'active' }).then(load).catch(e => toast(e.message === 'privacy_policy_required' ? 'Add the App’s privacy policy first.' : e.message, 'error'))}>Activate</button>}
                  {r.status === 'active' && <button type="button" className="btn btn-ghost btn-sm" onClick={() => post('/admin/mcp/resources', { app_id: r.app_id, resource_uri: r.resource_uri, display_name: r.display_name, status: 'suspended' }).then(load).catch(e => toast(e.message, 'error'))}>Suspend</button>}
                </td></tr>
              {revisions[r.resource_id] && <tr><td colSpan={7}>
                {revisions[r.resource_id].map((rev: any) => (
                  <div key={rev.revision} className="mcp-revision">
                    <strong>Revision {rev.revision}</strong> · {rev.state} · submitted by {rev.submitted_by}
                    {rev.validation?.errors?.length > 0 && <ul className="mcp-errors">{rev.validation.errors.map((e: string) => <li key={e}>{e}</li>)}</ul>}
                    {rev.validation?.warnings?.length > 0 && <p className="mcp-muted">Warnings: {rev.validation.warnings.join(', ')}</p>}
                    <p className="mcp-muted">Added: {(rev.diff?.added ?? []).join(', ') || '—'} · Material (re-approval needed): {(rev.diff?.material ?? []).join(', ') || '—'} · New tools: {(rev.diff?.tools_added ?? []).join(', ') || '—'}</p>
                    {rev.state === 'submitted' && <div className="mcp-actions">
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => post(`/admin/mcp/resources/${r.resource_id}/revisions/${rev.revision}/decision`, { decision: 'reject' }).then(() => { load(); void showRevisions(r.resource_id); })}>Reject</button>
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => post(`/admin/mcp/resources/${r.resource_id}/revisions/${rev.revision}/decision`, { decision: 'approve' }).then(() => { toast('Revision activated.'); load(); void showRevisions(r.resource_id); })}>Approve and activate</button>
                    </div>}
                  </div>
                ))}
              </td></tr>}
            </React.Fragment>
          ))}</tbody></table>
      </section>

      <section className="settings-card ua-card">
        <div className="ua-card-head mcp-app-head"><div><h2>Authorization policy</h2><p>Defaults apply to new consents. Shorter limits also apply to existing grants; longer limits never apply retroactively.</p></div>
          <button type="button" className="btn btn-secondary" onClick={() => setSheet({ kind: 'policy' })}><Pencil size={16} aria-hidden="true" /> Edit policy</button></div>
        <dl className="mcp-facts mcp-pad">
          <div><dt>Access token</dt><dd>{policy.access_ttl / 60} minutes</dd></div>
          <div><dt>Standard inactivity</dt><dd>{days(policy.std_idle)} days</dd></div><div><dt>Standard maximum</dt><dd>{days(policy.std_max)} days</dd></div>
          <div><dt>High-risk inactivity</dt><dd>{days(policy.high_idle)} days</dd></div><div><dt>High-risk maximum</dt><dd>{days(policy.high_max)} days</dd></div>
          <div><dt>Personal token maximum</dt><dd>{days(policy.manual_max)} days</dd></div><div><dt>Refresh retry window</dt><dd>{policy.replay_window} seconds</dd></div>
        </dl>
      </section>

      <section className="settings-card ua-card">
        <div className="ua-card-head mcp-app-head"><div><h2>Known AI clients</h2><p>Official vendor metadata. Only these entries show a vendor or product name; local apps always show the official-source notice.</p></div>
          <button type="button" className="btn btn-secondary" onClick={() => setSheet({ kind: 'client' })}><Plus size={16} aria-hidden="true" /> Add known client</button></div>
        <div className="mcp-actions mcp-pad"><button type="button" className="btn btn-ghost btn-sm" onClick={() => post('/admin/mcp/known-clients/import-icons', {}).then(() => { toast('Icons imported from official client metadata where published.'); load(); }).catch(e => toast(e.message, 'error'))}>Import icons from official metadata</button></div>
        <table className="mcp-table"><thead><tr><th>Icon</th><th>Product</th><th>Vendor</th><th>Kind</th><th>Client ID</th><th>Status</th><th /></tr></thead>
          <tbody>{data.known_clients.map((k: any) => <tr key={k.client_id}>
            <td>{k.icon_url ? <Thumb src={k.icon_url} label={k.product_name + ' icon'} onOpen={() => setViewing({ src: k.icon_url, title: k.product_name })} /> : <span className="mcp-thumb mcp-thumb--empty" title="No icon">{String(k.product_name || '?').slice(0, 1)}</span>}</td>
            <td>{k.product_name}</td><td>{k.vendor_name}</td><td>{k.client_kind}</td><td><code>{k.client_id}</code></td><td>{k.status}</td>
            <td className="mcp-row-actions"><button type="button" className="btn btn-ghost btn-sm" aria-label={'Edit ' + k.product_name} onClick={() => setSheet({ kind: 'client', initial: k })}><Pencil size={14} aria-hidden="true" /> Edit</button>
              <IconUpload label={'Upload icon for ' + k.product_name} onFile={async (dataUrl) => { await post('/admin/mcp/known-clients/icon', { client_id: k.client_id, icon_png: dataUrl }, 'PUT'); toast('Icon saved.'); load(); }} /></td></tr>)}</tbody></table>
        {viewing && <Modal open title={viewing.title + ' icon'} onClose={() => setViewing(null)}><div className="mcp-icon-preview"><img src={viewing.src} alt={viewing.title + ' icon'} /></div></Modal>}
      </section>

      <ReviewerIdentities authFetch={authFetch} />

      <section className="settings-card ua-card">
        <div className="ua-card-head"><h2>Clients</h2><p>Clients that asked for authorization. Blocking a client removes all of its grants.</p></div>
        <table className="mcp-table"><thead><tr><th>Client</th><th>User</th><th>Registration</th><th>Override</th><th>Active grants</th><th>Last used</th><th /></tr></thead>
          <tbody>{(expanded.clients ? data.clients : data.clients.slice(0, COLLAPSED_ROWS)).map((cl: any) => <tr key={cl.client_id}><td>{cl.claimed_name}<div className="mcp-muted"><code>{cl.client_id}</code></div></td>
            <td><UserLinks users={cl.users ?? []} /></td><td>{cl.registration}</td>
            <td>{cl.trust_override ?? '—'}</td><td>{cl.active_grants}</td><td>{date(cl.last_used_at)}</td>
            <td>{cl.trust_override === 'blocked'
              ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => post('/admin/mcp/clients/tier', { client_id: cl.client_id, override: null }).then(load)}>Unblock</button>
              : <button type="button" className="btn btn-danger-ghost btn-sm" onClick={async () => { if (await askConfirm('Block this client and remove all of its grants?', { tone: 'danger', confirmLabel: 'Block' })) post('/admin/mcp/clients/tier', { client_id: cl.client_id, override: 'blocked', reason: 'admin' }).then(load); }}>Block</button>}</td></tr>)}</tbody></table>
        <ShowMore total={data.clients.length} expanded={expanded.clients} onToggle={() => setExpanded(prev => ({ ...prev, clients: !prev.clients }))} noun="clients" />
      </section>

      <section className="settings-card ua-card">
        <div className="ua-card-head"><h2>Recent grants</h2></div>
        <table className="mcp-table"><thead><tr><th>App</th><th>User</th><th>Client</th><th>Status</th><th>Created</th><th>Last used</th><th>Expires</th><th /></tr></thead>
          <tbody>{(expanded.grants ? data.grants : data.grants.slice(0, COLLAPSED_ROWS)).map((g: any) => <tr key={g.grant_id}><td>{g.app_id}</td>
            <td><UserLinks users={[{ user_id: g.user_id, username: g.username, kind: g.identity_kind }]} /></td><td><code>{g.client_id}</code></td><td>{g.status}{g.status_reason ? ` (${g.status_reason})` : ''}</td>
            <td>{date(g.created_at)}</td><td>{date(g.last_meaningful_activity_at)}</td><td>{date(g.authorized_expires_at)}</td>
            <td>{['active', 'suspended'].includes(g.status) && <button type="button" className="btn btn-ghost btn-sm" onClick={async () => { if (await askConfirm('Revoke this grant?', { tone: 'danger', confirmLabel: 'Revoke' })) post('/admin/mcp/grants/revoke', { grant_id: g.grant_id }).then(load); }}>Revoke</button>}</td></tr>)}</tbody></table>
        <ShowMore total={data.grants.length} expanded={expanded.grants} onToggle={() => setExpanded(prev => ({ ...prev, grants: !prev.grants }))} noun="grants" />
      </section>
      <Sheet open={sheet?.kind === 'resource'} busy={busy} onClose={() => setSheet(null)}
        title={sheet?.kind === 'resource' && sheet.initial ? 'Edit MCP resource' : 'Add MCP resource'}
        description="The App's MCP endpoint. Its manifest is submitted by the App and approved in the Revisions list."
        footer={<><button type="button" className="btn btn-ghost" onClick={() => setSheet(null)}>Cancel</button><button type="submit" form="mcp-resource-form" className="btn btn-primary" disabled={busy}>Save resource</button></>}>
        {sheet?.kind === 'resource' && <AddResource formId="mcp-resource-form" apps={data.v2_apps ?? []} initial={sheet.initial}
          onSave={async (body) => { setBusy(true); try { await post('/admin/mcp/resources', body); toast('Resource saved.'); setSheet(null); load(); } finally { setBusy(false); } }} />}
      </Sheet>
      <Sheet open={sheet?.kind === 'policy'} busy={busy} onClose={() => setSheet(null)} title="Authorization policy"
        description="Hard limits: access 5–40 minutes, standard 365 days, high-risk 90 days, personal tokens 90 days, refresh retry window 3 hours."
        footer={<><button type="button" className="btn btn-ghost" onClick={() => setSheet(null)}>Cancel</button><button type="submit" form="mcp-policy-form" className="btn btn-primary" disabled={busy}>Save policy</button></>}>
        {sheet?.kind === 'policy' && <PolicyForm formId="mcp-policy-form" policy={policy}
          onSave={async (next) => { setBusy(true); try { await post('/admin/mcp/policy', { ...next, expected_version: policy.version }, 'PUT'); toast('Policy saved.'); setSheet(null); load(); } finally { setBusy(false); } }} />}
      </Sheet>
      <Sheet open={sheet?.kind === 'client'} busy={busy} onClose={() => setSheet(null)}
        title={sheet?.kind === 'client' && sheet.initial ? 'Edit known client' : 'Add known client'}
        description="Use only values published by the vendor: its Client ID Metadata Document, official download page and documentation."
        footer={<><button type="button" className="btn btn-ghost" onClick={() => setSheet(null)}>Cancel</button><button type="submit" form="mcp-client-form" className="btn btn-primary" disabled={busy}>Save known client</button></>}>
        {sheet?.kind === 'client' && <KnownClientForm formId="mcp-client-form" initial={sheet.initial}
          onSave={async (body) => { setBusy(true); try { await post('/admin/mcp/known-clients', body, 'PUT'); toast('Known client saved.'); setSheet(null); load(); } finally { setBusy(false); } }} />}
      </Sheet>
      <p className="mcp-muted"><ShieldCheck size={14} aria-hidden="true" /> Every change here is recorded in the MCP audit log. <CheckCircle2 size={14} aria-hidden="true" /> Policy hard limits: access 5–40 minutes, standard 365 days, high-risk 90 days, personal tokens 90 days, refresh retry window 3 hours.</p>
    </div>
  );
}

const COLLAPSED_ROWS = 5;

/** Usernames linked to the user's drawer in the admin console; administrator and reviewer identities are labelled. */
function UserLinks({ users }: { users: Array<{ user_id: string; username: string | null; kind: string }> }) {
  if (!users.length) return <span className="mcp-muted">—</span>;
  const shown = users.slice(0, 3);
  return <span className="mcp-users">{shown.map((u, i) => <React.Fragment key={u.user_id}>{i > 0 && ', '}
    {u.kind === 'user' && u.username ? <a href={'/dash?tab=users&user=' + encodeURIComponent(u.user_id)}>@{u.username}</a>
      : u.kind === 'admin' ? <span>Platform administrator</span> : u.kind === 'test' ? <span>Reviewer {u.username ? '@' + u.username : ''}</span> : <span className="mcp-muted">Unknown</span>}
  </React.Fragment>)}{users.length > shown.length && <span className="mcp-muted"> +{users.length - shown.length} more</span>}</span>;
}

/** Keeps long tables short: the first rows stay visible, the rest open on request. */
function ShowMore({ total, expanded, onToggle, noun }: { total: number; expanded: boolean; onToggle: () => void; noun: string }) {
  if (total <= COLLAPSED_ROWS) return null;
  return <div className="mcp-show-more"><button type="button" className="btn btn-ghost btn-sm" aria-expanded={expanded} onClick={onToggle}>
    {expanded ? 'Show fewer' : `Show all ${total} ${noun}`}</button></div>;
}

/** Test identities that directory reviewers may use to authorize AI agents (decision D22). */
function ReviewerIdentities({ authFetch }: { authFetch: AdminFetch }) {
  const [items, setItems] = React.useState<any[] | null>(null);
  const load = React.useCallback(() => { authFetch('/admin/mcp/test-identities').then(r => r.json()).then(d => setItems(d.items ?? [])).catch(() => setItems([])); }, [authFetch]);
  React.useEffect(load, [load]);
  if (!items) return null;
  const toggle = async (id: string, enabled: boolean) => {
    const r = await authFetch('/admin/mcp/test-identities/' + encodeURIComponent(id), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mcp_enabled: enabled }) });
    if (!r.ok) return toast('The change could not be saved.', 'error');
    toast(enabled ? 'AI agent review enabled.' : 'AI agent review disabled; its grants were removed.'); load();
  };
  return (
    <section className="settings-card ua-card">
      <div className="ua-card-head"><h2>Reviewer test identities</h2><p>Test identities enabled here can sign in from an AI app's authorization page, only for their permitted Apps, with permissions limited by their data scope and validity. They never see real account data.</p></div>
      <table className="mcp-table"><thead><tr><th>Name</th><th>Status</th><th>Permitted Apps</th><th>Data scope</th><th>Expires</th><th>AI agent review</th></tr></thead>
        <tbody>{items.map(i => <tr key={i.id}><td>{i.display_name || i.name}<div className="mcp-muted">@{i.name}</div></td><td>{i.status}</td>
          <td>{(() => { try { return JSON.parse(i.allowed_subapps).join(', '); } catch { return '—'; } })()}</td><td>{i.data_scope}</td><td>{date(Math.floor(Date.parse(i.expires_at) / 1000))}</td>
          <td><label className="mcp-check"><input type="checkbox" checked={i.mcp_enabled === 1} onChange={e => void toggle(i.id, e.target.checked)} /> {i.mcp_enabled === 1 ? 'Enabled' : 'Off'}</label></td></tr>)}
          {!items.length && <tr><td colSpan={6} className="mcp-muted">No test identities. Create one under Applications › Test access.</td></tr>}</tbody></table>
    </section>
  );
}

export const PRIVACY_REQUIREMENTS_URL = '/dev/docs/en/privacy-policy-requirements';

function AddResource({ apps, initial, formId, onSave }: { apps: any[]; initial?: any; formId: string; onSave: (body: object) => Promise<void> }) {
  const start = apps.find(a => a.app_id === initial?.app_id) ?? apps[0];
  const [form, setForm] = React.useState({ app_id: initial?.app_id ?? start?.app_id ?? '', resource_uri: initial?.resource_uri ?? '', display_name: initial?.display_name ?? '',
    privacy_url: start?.privacy_url ?? '', homepage_url: start?.homepage_url ?? '', terms_url: start?.terms_url ?? '', events_url: initial?.events_url ?? '',
    allow_manual_tokens: initial ? initial.allow_manual_tokens === 1 || initial.allow_manual_tokens === true : false });
  const set = (key: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm(prev => ({ ...prev, [key]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value }));
  const pick = (appId: string) => {
    const app = apps.find(a => a.app_id === appId);
    setForm(prev => ({ ...prev, app_id: appId, privacy_url: app?.privacy_url ?? '', homepage_url: app?.homepage_url ?? '', terms_url: app?.terms_url ?? '' }));
  };
  if (!apps.length) return <p className="mcp-muted mcp-pad">Register a V2 App first. MCP is available for V2 Apps only.</p>;
  return (
    <form id={formId} className="mcp-form mcp-form--stack" onSubmit={(e) => { e.preventDefault(); onSave({ ...form, events_url: form.events_url || undefined }).catch((err) => toast(
      err.message === 'v2_app_required' ? 'MCP is available for V2 Apps only.' : err.message === 'privacy_policy_required' ? 'A privacy policy URL is required.' : err.message === 'invalid_events_url' ? 'The events URL must be on the same origin as the resource.' : err.message, 'error')); }}>
      <div className="mcp-field"><span className="mcp-field-label">App</span>
        <Select<string> label="App" value={form.app_id || null} disabled={Boolean(initial)} onChange={pick}
          options={apps.map(a => ({ value: a.app_id, label: a.app_name, hint: a.app_id }))} /></div>
      <label>Resource URL<input required type="url" placeholder="https://app.example/mcp" value={form.resource_uri} onChange={set('resource_uri')} readOnly={Boolean(initial)} /></label>
      <label>Display name<input required value={form.display_name} onChange={set('display_name')} /></label>
      <label><span>Privacy policy URL <a href={PRIVACY_REQUIREMENTS_URL} target="_blank" rel="noopener" className="mcp-learn">Learn more</a></span>
        <input required type="url" placeholder="https://app.example/privacy" value={form.privacy_url} onChange={set('privacy_url')} /></label>
      <label>Homepage URL (optional)<input type="url" value={form.homepage_url} onChange={set('homepage_url')} /></label>
      <label>Terms of Service URL (optional)<input type="url" value={form.terms_url} onChange={set('terms_url')} /></label>
      <label>Revocation events URL (optional)<input type="url" placeholder="https://app.example/.well-known/mcp-auth/events" value={form.events_url} onChange={set('events_url')} /></label>
      <label className="mcp-check"><input type="checkbox" checked={form.allow_manual_tokens} onChange={set('allow_manual_tokens')} /> Allow personal MCP tokens</label>
      <p className="mcp-muted">Privacy, homepage and terms links are saved to the App profile and shown on the consent page.</p>
    </form>
  );
}

/** A configured image as a thumbnail; clicking opens it at full size. */
function Thumb({ src, label, size = 32, onOpen }: { src: string; label: string; size?: number; onOpen: () => void }) {
  return <button type="button" className="mcp-thumb" style={{ width: size, height: size }} onClick={onOpen} aria-label={'View ' + label + ' at full size'} title="View full size">
    <img src={src} alt="" width={size} height={size} /></button>;
}

function readPng(file: File) {
  return new Promise<string>((resolve, reject) => {
    if (file.type !== 'image/png') return reject(new Error('Choose a PNG image.'));
    if (file.size > 256 * 1024) return reject(new Error('The image must be 256 KB or smaller.'));
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('The image could not be read.'));
    reader.readAsDataURL(file);
  });
}

function IconUpload({ label, onFile }: { label: string; onFile: (dataUrl: string) => Promise<void> }) {
  const input = React.useRef<HTMLInputElement>(null);
  return <>
    <button type="button" className="btn btn-ghost btn-sm" aria-label={label} onClick={() => input.current?.click()}><Upload size={14} aria-hidden="true" /> Upload PNG</button>
    <input ref={input} type="file" accept="image/png" hidden onChange={async (e) => {
      const file = e.target.files?.[0]; e.target.value = '';
      if (!file) return;
      try { await onFile(await readPng(file)); } catch (err: any) { toast(err.message === 'invalid_icon' ? 'Use a PNG between 16 and 2048 pixels, up to 256 KB.' : err.message, 'error'); }
    }} />
  </>;
}

/** V2 App profile: icon (consent screen, Billing store), homepage, privacy policy and terms (11 §2). */
export function AppProfileCard({ appId }: { appId: string }) {
  const [profile, setProfile] = React.useState<any>(null);
  const [icon, setIcon] = React.useState<string | null | undefined>(undefined);
  const [busy, setBusy] = React.useState(false);
  const [viewing, setViewing] = React.useState(false);
  React.useEffect(() => {
    adminRequest('/admin/mcp/app-profiles/' + encodeURIComponent(appId)).then(r => r.json()).then(setProfile).catch(() => setProfile({}));
  }, [appId]);
  if (!profile) return null;
  const save = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const values = new FormData(e.currentTarget);
    setBusy(true);
    try {
      const r = await adminRequest('/admin/mcp/app-profiles/' + encodeURIComponent(appId), { method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ homepage_url: values.get('homepage_url') || null, privacy_url: values.get('privacy_url') || null, terms_url: values.get('terms_url') || null,
          description: values.get('description') || null, ...(icon !== undefined ? { icon_png: icon } : {}) }) });
      const body = await r.json();
      if (!r.ok) throw new Error(body.code === 'invalid_url' ? 'Use full https:// URLs.' : body.code === 'invalid_icon' ? 'Use a PNG between 16 and 2048 pixels, up to 256 KB.' : 'The profile could not be saved.');
      setProfile(body); setIcon(undefined); toast('App profile saved.');
    } catch (err: any) { toast(err.message, 'error'); } finally { setBusy(false); }
  };
  const shown = icon === undefined ? profile.icon_url : icon;
  return (
    <section className="settings-card text-[var(--text-primary)]">
      <div className="settings-card-head"><div><h2>App profile</h2><p>Shown to people when they approve an AI agent and in the Billing store. A privacy policy is required only for Apps that expose an MCP resource.</p></div></div>
      <form className="settings-card-body mcp-form" onSubmit={save}>
        <div className="mcp-profile-icon">
          {shown ? <Thumb src={shown} size={56} label="App icon" onOpen={() => setViewing(true)} /> : <span className="mcp-app-icon" aria-hidden="true">{appId.slice(0, 1).toUpperCase()}</span>}
          <IconUpload label="Upload App icon" onFile={async (dataUrl) => setIcon(dataUrl)} />
          {icon !== undefined && <span className="mcp-muted">{icon ? 'New icon selected; save to apply.' : 'Icon will be removed when you save.'}</span>}
          {shown && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setIcon(null)}>Remove</button>}
        </div>
        <label><span>Privacy policy URL <a href={PRIVACY_REQUIREMENTS_URL} target="_blank" rel="noopener" className="mcp-learn">Learn more</a></span>
          <input name="privacy_url" type="url" defaultValue={profile.privacy_url ?? ''} placeholder="https://app.example/privacy (required for MCP)" /></label>
        <label>Homepage URL (optional)<input name="homepage_url" type="url" defaultValue={profile.homepage_url ?? ''} /></label>
        <label>Terms of Service URL (optional)<input name="terms_url" type="url" defaultValue={profile.terms_url ?? ''} /></label>
        <label>Short description (optional)<input name="description" maxLength={300} defaultValue={profile.description ?? ''} /></label>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Save profile</button>
      </form>
      {viewing && shown && <Modal open title="App icon" onClose={() => setViewing(false)}><div className="mcp-icon-preview"><img src={shown} alt="App icon" /></div></Modal>}
    </section>
  );
}

/** Personal MCP tokens for clients without OAuth (APIs, cloud coding agents); shown once. */
function PersonalTokens({ onCreated }: { onCreated: () => void }) {
  const [options, setOptions] = React.useState<any>(null);
  const [open, setOpen] = React.useState(false);
  const [created, setCreated] = React.useState<string | null>(null);
  const [form, setForm] = React.useState({ resource_id: '', label: '', days: 30, scopes: new Set<string>() });
  React.useEffect(() => { fetch('/api/account/agents/token-resources', { credentials: 'include' }).then(r => r.ok ? r.json() : null).then(setOptions).catch(() => null); }, []);
  if (!options?.resources?.length) return null;
  const resource = options.resources.find((r: any) => r.resource_id === form.resource_id);
  const submit = async () => {
    const r = await fetch('/api/account/agents/tokens', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resource_id: form.resource_id, label: form.label, scopes: [...form.scopes], expires_in_days: form.days }) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return toast(body.code === 'two_step_verification_required' ? 'Sign in with 2-step verification to create a personal token.' : 'The token could not be created.', 'error');
    setCreated(body.token); setOpen(false); onCreated();
  };
  return (
    <section className="settings-card ua-card">
      <div className="ua-card-head mcp-app-head"><div><h2>Personal MCP tokens</h2><p>For tools that cannot sign in themselves. Treat a token like a password; never share it or put it in a repository.</p></div>
        {!open && <button type="button" className="ui-button-secondary" onClick={() => setOpen(true)}><KeyRound size={16} aria-hidden="true" /> Create token</button>}</div>
      {created && <div className="mcp-notice mcp-pad-block" role="status"><Info size={18} aria-hidden="true" /><div><p>Copy this token now. It will not be shown again.</p><code className="mcp-token">{created}</code>
        <div className="mcp-actions"><button type="button" className="ui-button-secondary" onClick={() => { void navigator.clipboard.writeText(created); toast('Copied.'); }}>Copy</button>
        <button type="button" className="ui-button-ghost" onClick={() => setCreated(null)}>Done</button></div></div></div>}
      {open && <div className="mcp-form mcp-pad">
        <div className="mcp-field"><span className="mcp-field-label">App</span>
          <Select<string> label="App" value={form.resource_id || null} placeholder="Choose…" onChange={value => setForm({ ...form, resource_id: value, scopes: new Set() })}
            options={options.resources.map((r: any) => ({ value: String(r.resource_id), label: String(r.name) }))} /></div>
        <label>Name<input value={form.label} maxLength={60} onChange={e => setForm({ ...form, label: e.target.value })} placeholder="e.g. Build server" /></label>
        <label>Expires after (days, up to {options.max_days})<input type="number" min={1} max={options.max_days} value={form.days} onChange={e => setForm({ ...form, days: Number(e.target.value) })} /></label>
        {resource && <fieldset className="mcp-group"><legend>Permissions</legend>{resource.scopes.map((sc: any) => <label key={sc.name} className="mcp-check">
          <input type="checkbox" checked={form.scopes.has(sc.name)} onChange={e => { const next = new Set(form.scopes); if (e.target.checked) next.add(sc.name); else next.delete(sc.name); setForm({ ...form, scopes: next }); }} />
          {sc.title} <span className="mcp-risk" data-risk={sc.risk}>{riskLabel(sc.risk)}</span></label>)}</fieldset>}
        <div className="mcp-actions"><button type="button" className="ui-button-ghost" onClick={() => setOpen(false)}>Cancel</button>
          <button type="button" className="ui-button-primary" disabled={!form.resource_id || !form.label || !form.scopes.size} onClick={() => void submit()}>Create token</button></div>
      </div>}
    </section>
  );
}

function PolicyForm({ policy, formId, onSave }: { policy: any; formId: string; onSave: (next: any) => Promise<void> }) {
  const [form, setForm] = React.useState({ access_minutes: policy.access_ttl / 60, std_idle: days(policy.std_idle), std_max: days(policy.std_max),
    high_idle: days(policy.high_idle), high_max: days(policy.high_max), manual_max: days(policy.manual_max), replay_window: policy.replay_window });
  const field = (key: keyof typeof form, label: string, range?: { min: number; max: number; hint: string }) => <label>{label}<input type="number" min={range?.min ?? 0} max={range?.max}
    value={form[key]} onChange={(e) => setForm(prev => ({ ...prev, [key]: Number(e.target.value) }))} />{range && <span className="mcp-muted">{range.hint}</span>}</label>;
  return (
    <form id={formId} className="mcp-form mcp-form--stack" onSubmit={(e) => { e.preventDefault(); onSave({ access_ttl: form.access_minutes * 60, std_idle: form.std_idle * 86400, std_max: form.std_max * 86400,
      high_idle: form.high_idle * 86400, high_max: form.high_max * 86400, manual_max: form.manual_max * 86400, replay_window: form.replay_window,
      consent_reuse: policy.consent_reuse }).catch((err) => toast(err.message === 'invalid_policy' ? 'Values are outside the allowed limits.' : err.message, 'error')); }}>
      {field('access_minutes', 'Access token (minutes)', { min: 5, max: 40, hint: '5 to 40 minutes.' })}{field('std_idle', 'Standard inactivity (days)')}{field('std_max', 'Standard maximum (days)')}
      {field('high_idle', 'High-risk inactivity (days)')}{field('high_max', 'High-risk maximum (days)')}{field('manual_max', 'Personal token maximum (days)')}
      {field('replay_window', 'Refresh retry window (seconds)', { min: 0, max: 10800, hint: '0 to 10,800 seconds (3 hours). Within this time a repeated refresh returns the same new tokens instead of being treated as token theft.' })}
    </form>
  );
}

function KnownClientForm({ initial, formId, onSave }: { initial?: any; formId: string; onSave: (body: object) => Promise<void> }) {
  const hosts = (() => { try { return (JSON.parse(initial?.official_redirect_hosts_json || '[]') as string[]).join(', '); } catch { return ''; } })();
  const reauth = (() => { try { return JSON.parse(initial?.reauth_text_json || '{}') as Record<string, string>; } catch { return {} as Record<string, string>; } })();
  const [form, setForm] = React.useState({ client_id: initial?.client_id ?? '', vendor_name: initial?.vendor_name ?? '', product_name: initial?.product_name ?? '',
    client_kind: initial?.client_kind ?? 'local', official_redirect_hosts: hosts, distribution_url: initial?.distribution_url ?? '', documentation_url: initial?.documentation_url ?? '',
    reauth_en: reauth.en ?? '', expected_version: initial?.version ? String(initial.version) : '' });
  const set = (key: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm(prev => ({ ...prev, [key]: e.target.value }));
  return (
    <form id={formId} className="mcp-form mcp-form--stack" onSubmit={(e) => { e.preventDefault(); onSave({ client_id: form.client_id.trim(), original_client_id: initial?.client_id, vendor_name: form.vendor_name, product_name: form.product_name, client_kind: form.client_kind,
      official_redirect_hosts: form.official_redirect_hosts.split(',').map(s => s.trim()).filter(Boolean), distribution_url: form.distribution_url || null,
      documentation_url: form.documentation_url, reauth_text: { ...reauth, en: form.reauth_en }, expected_version: form.expected_version ? Number(form.expected_version) : undefined })
      .catch((err) => toast(err.message === 'version_conflict' ? 'Someone else changed this entry first. Reopen it and try again.'
        : err.message === 'client_id_taken' ? 'Another known client already uses this metadata URL.' : err.message, 'error')); }}>
      <label>Client ID (metadata URL)<input required type="url" value={form.client_id} onChange={set('client_id')} /></label>
      {initial && form.client_id.trim() !== initial.client_id && <p className="mcp-muted" role="note">Clients that sign in with the old metadata URL ({initial.client_id}) will no longer be recognised as {initial.product_name || 'this client'}.</p>}
      <label>Vendor<input required value={form.vendor_name} onChange={set('vendor_name')} /></label>
      <label>Product<input required value={form.product_name} onChange={set('product_name')} /></label>
      <div className="mcp-field"><span className="mcp-field-label">Kind</span>
        <Select<string> label="Kind" value={form.client_kind} onChange={value => setForm(prev => ({ ...prev, client_kind: value }))}
          options={[{ value: 'local', label: 'Local', hint: 'Runs on the person’s computer (loopback redirect)' }, { value: 'hosted', label: 'Hosted', hint: 'Runs in the vendor’s cloud' }]} /></div>
      <label>Official redirect hosts<input placeholder="host.example, other.example" value={form.official_redirect_hosts} onChange={set('official_redirect_hosts')} /></label>
      <label>Official distribution URL<input type="url" value={form.distribution_url} onChange={set('distribution_url')} /></label>
      <label>Official documentation URL<input required type="url" value={form.documentation_url} onChange={set('documentation_url')} /></label>
      <label>Reauthorization steps<input value={form.reauth_en} onChange={set('reauth_en')} /></label>
      {initial && <p className="mcp-muted">Editing version {initial.version}. Saving fails if someone else changed this entry first.</p>}
    </form>
  );
}

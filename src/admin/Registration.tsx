import React from 'react';
import { ExternalLink, Mail, Search, Ticket } from 'lucide-react';
import type { AuthFetch } from './AdminConsole';
import { askConfirm, toast } from '../ui';
import { billingUrl } from '../billingLink';
import { EmptyState, Field, PageHeader, Sheet, Skeleton, StatusBadge, formatDate } from './kit';

// Registration: who may create an account, how long new accounts stay signed in, abuse protection, and the legacy
// registration codes. Each setting says where it lives: deployment values are read-only here, Billing decides what a
// new account receives (Registration gifts), and new codes are no longer created in Aryuki Account.
type Rules = {
  mode: 'open' | 'closed' | 'time_window' | string; start_at: string | null; end_at: string | null; email_registration_allowed: boolean;
  invite_registration_allowed: boolean; allowed_email_domains_hint: string; blocked_email_domains_configured: boolean; external_registration_enabled: boolean;
  limits: { max_global_registrations_per_day: number; max_registrations_per_ip_per_hour: number; max_registrations_per_ip_per_day: number; max_verify_emails_per_email_per_day: number };
  turnstile_site_key: string;
};
type Code = { code: string; template_name: string | null; status: string; used_by_username: string | null; used_at: string | null; created_at: string | null; invited_email: string | null; invite_expires_at: string | null };
const modeLabel: Record<string, string> = { open: 'Open to everyone', closed: 'Closed', time_window: 'Open during a set period' };
const codeStatus: Record<string, [string, string]> = { unused: ['active', 'Available'], used: ['complete', 'Used'], pause: ['paused', 'Paused'], reserved: ['pending', 'Invitation sent'], expired: ['expired', 'Expired'] };

export default function Registration({ authFetch }: { authFetch: AuthFetch }) {
  const [rules, setRules] = React.useState<Rules | null>(null);
  const [settings, setSettings] = React.useState<{ external: boolean; days: number; threshold: number } | null>(null);
  const [saved, setSaved] = React.useState<string>('');
  const [codes, setCodes] = React.useState<Code[] | null>(null);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>({});
  const [query, setQuery] = React.useState('');
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [invite, setInvite] = React.useState<{ code: string; email: string; error?: string } | null>(null);
  // Create codes: count, optional label and expiry; the new codes are shown once the request succeeds.
  const [create, setCreate] = React.useState<{ count: string; label: string; expires: string; errors: Record<string, string>; created?: string[] } | null>(null);

  const load = React.useCallback(async () => {
    setError('');
    const [rulesRes, configRes, codesRes] = await Promise.all([
      authFetch('/admin/auth/registration-rules').catch(() => null), authFetch('/admin/auth/default-registration-config').catch(() => null), authFetch('/admin/register-codes').catch(() => null)]);
    const rulesBody = await rulesRes?.json().catch(() => null);
    const configBody = await configRes?.json().catch(() => null);
    const codesBody = await codesRes?.json().catch(() => null);
    if (rulesRes?.ok) setRules(rulesBody.rules);
    if (configRes?.ok) {
      const next = { external: configBody.external_registration_enabled !== false, days: Number(configBody.config?.cookie_expiry_days ?? 7), threshold: Number(configBody.oauth_turnstile_threshold_per_ip_hour ?? 3) };
      setSettings(next); setSaved(JSON.stringify(next));
    }
    if (codesRes?.ok) setCodes(Array.isArray(codesBody) ? codesBody : codesBody?.items ?? []); else setCodes(current => current ?? []);
    if (!rulesRes?.ok || !configRes?.ok || !codesRes?.ok) setError('Some registration information could not be loaded.');
  }, [authFetch]);
  React.useEffect(() => { void load(); }, [load]);

  const saveSettings = async () => {
    if (!settings) return;
    const e: Record<string, string> = {};
    if (!(Number.isInteger(settings.days) && settings.days >= 1 && settings.days <= 7)) e.days = 'Enter 1–7 days.';
    if (!(Number.isInteger(settings.threshold) && settings.threshold >= 0 && settings.threshold <= 1000)) e.threshold = 'Enter 0–1000 sign-ups per hour.';
    setFieldErrors(e);
    if (Object.keys(e).length) return;
    if (!settings.external && JSON.parse(saved).external && !await askConfirm('People without a registration code or invitation can no longer create accounts. Existing accounts are not affected.', { title: 'Close public sign-up?', confirmLabel: 'Close sign-up' })) return;
    setBusy(true);
    const res = await authFetch('/admin/auth/default-registration-config', { method: 'PUT', body: JSON.stringify({ external_registration_enabled: settings.external, cookie_expiry_days: settings.days, oauth_turnstile_threshold_per_ip_hour: settings.threshold }) });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { toast(body.message || body.error || 'Registration settings could not be saved.', 'error'); return; }
    toast('Registration settings saved.');
    await load();
  };
  const bulk = async (action: 'pause' | 'continue' | 'delete', list: string[]) => {
    if (!list.length) return;
    if (action === 'delete' && !await askConfirm(`${list.length} code${list.length > 1 ? 's are' : ' is'} removed. Accounts already created with them are not affected. This can’t be undone.`, { title: 'Delete registration codes?', confirmLabel: 'Delete', tone: 'danger' })) return;
    setBusy(true);
    const res = await authFetch('/admin/register-codes/bulk-action', { method: 'POST', body: JSON.stringify({ codes: list, action }) });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { toast(body.error || 'The codes could not be updated.', 'error'); return; }
    toast({ pause: 'Codes paused. They can’t be used until you resume them.', continue: 'Codes available again.', delete: 'Codes deleted.' }[action]);
    setSelected(new Set()); await load();
  };
  const sendInvite = async () => {
    if (!invite) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(invite.email.trim())) { setInvite({ ...invite, error: 'Enter a valid email address.' }); return; }
    setBusy(true);
    const res = await authFetch(`/admin/auth/register-codes/${encodeURIComponent(invite.code)}/invite`, { method: 'POST', body: JSON.stringify({ email: invite.email.trim() }) });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setInvite({ ...invite, error: body.message || 'The invitation could not be sent.' }); return; }
    toast(`Invitation sent to ${invite.email.trim()}. The code is reserved for 7 days.`); setInvite(null); await load();
  };

  const createCodes = async () => {
    if (!create) return;
    const count = Number(create.count);
    const errors: Record<string, string> = {};
    if (!Number.isInteger(count) || count < 1 || count > 50) errors.count = 'Enter a number from 1 to 50.';
    if (create.expires && Date.parse(create.expires + 'T23:59:59Z') <= Date.now() + 7 * 86400_000) errors.expires = 'Choose a date at least 8 days away, so an invitation (valid 7 days) can be used in full.';
    if (Object.keys(errors).length) { setCreate({ ...create, errors }); return; }
    setBusy(true);
    const res = await authFetch('/admin/auth/register-codes', { method: 'POST', body: JSON.stringify({ count, label: create.label.trim() || undefined, expires_at: create.expires ? create.expires + 'T23:59:59Z' : undefined }) });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setCreate({ ...create, errors: { [body.field === 'expires_at' ? 'expires' : 'count']: body.message || 'The codes could not be created.' } }); return; }
    setCreate({ ...create, errors: {}, created: body.codes });
    toast(`${body.codes.length} registration code${body.codes.length === 1 ? '' : 's'} created.`);
    await load();
  };
  const display = (code: string) => /^[A-Z0-9]{8}$/.test(code) ? `${code.slice(0, 4)}-${code.slice(4)}` : code;

  const rows = (codes ?? []).filter(row => !query.trim() || [row.code, row.template_name, row.used_by_username, row.invited_email].some(v => v?.toLowerCase().includes(query.trim().toLowerCase())));
  const dirty = settings && JSON.stringify(settings) !== saved;
  return <>
    <PageHeader title="Registration" description="Who can create an account, how long new accounts stay signed in, and how sign-up is protected from abuse." />
    {error && <p className="callout" data-tone="warning" role="status">{error} <button type="button" className="link-button" onClick={() => void load()}>Try again</button></p>}
    <div className="reg-map" aria-label="Where registration is decided">
      <div><strong>Who can sign up</strong><span>Deployment rules, the public sign-up switch, and emailed invitations.</span></div>
      <div><strong>Session length</strong><span>How long a new account stays signed in by default.</span></div>
      <div><strong>Abuse protection</strong><span>Limits per network and the conditional “Confirm you’re human” step.</span></div>
      <div><strong>What new accounts receive</strong><span>Billing gifts: codes people redeem after signing in, and automatic gifts for new accounts. <a className="text-link" style={{ textDecoration: 'underline' }} href={billingUrl('/dash/gifts')}>Open in Billing <ExternalLink size={12} aria-hidden="true" /></a></span></div>
    </div>
    {!rules || !settings ? <Skeleton rows={4} height={56} /> : <>
      <section className="panel">
        <div className="panel-head"><div><h2>Who can sign up</h2><p>Deployment rules are read-only here; change them in the deployment configuration.</p></div></div>
        <div className="panel-body stack">
          <div className="kv-grid">
            <div className="kv-row"><span>Registration mode</span><span>{modeLabel[rules.mode] ?? rules.mode}{rules.mode === 'time_window' && <> · {rules.start_at ? formatDate(rules.start_at) : 'now'} – {rules.end_at ? formatDate(rules.end_at) : 'no end'}</>}</span></div>
            <div className="kv-row"><span>Allowed email domains</span><span className="mono">{rules.allowed_email_domains_hint || 'Any'}</span></div>
            <div className="kv-row"><span>Sign-up with an emailed invitation when closed</span><span>{rules.invite_registration_allowed ? 'Allowed' : 'Not allowed'}</span></div>
            <div className="kv-row"><span>Right now</span><StatusBadge status={rules.email_registration_allowed && settings.external ? 'active' : 'paused'} label={rules.email_registration_allowed && settings.external ? 'Anyone with an allowed email can sign up' : 'Only people you invite'} /></div>
          </div>
          <label className="switch-row"><span className="switch-row-copy"><strong>Public sign-up</strong><span>When off, only people you invite by email can create an account, even if the deployment allows open registration.{!rules.email_registration_allowed && settings.external ? ' The deployment currently keeps registration closed, so this switch has no effect until it opens.' : ''}</span></span>
            <input type="checkbox" role="switch" className="switch" checked={settings.external} onChange={e => setSettings({ ...settings, external: e.target.checked })} /></label>
        </div>
      </section>
      <div className="grid-2">
        <section className="panel">
          <div className="panel-head"><div><h2>Session length</h2><p>Applies to accounts created from now on.</p></div></div>
          <div className="panel-body">
            <Field label="New accounts stay signed in for (days)" hint="1–7. Counted from the last time the person proved who they are. Existing accounts keep their own setting; administrators can change it per person in Users." required error={fieldErrors.days}>{({ id, describedBy, invalid }) =>
              <input id={id} className="input" type="number" min={1} max={7} style={{ maxWidth: '8rem' }} value={settings.days} aria-describedby={describedBy} aria-invalid={invalid} onChange={e => { setSettings({ ...settings, days: Number(e.target.value) }); setFieldErrors(({ days: _days, ...rest }) => rest); }} />}</Field>
          </div>
        </section>
        <section className="panel">
          <div className="panel-head"><div><h2>Abuse protection</h2><p>{rules.turnstile_site_key ? 'Human verification is configured.' : 'Human verification is not configured for this deployment, so no human check can be asked for.'}</p></div></div>
          <div className="panel-body stack-sm">
            <Field label="Google and GitHub sign-ups before a human check (per network, per hour)" hint="0 asks every time. Email sign-up always allows a few attempts per network before asking." required error={fieldErrors.threshold}>{({ id, describedBy, invalid }) =>
              <input id={id} className="input" type="number" min={0} max={1000} style={{ maxWidth: '8rem' }} value={settings.threshold} aria-describedby={describedBy} aria-invalid={invalid} onChange={e => { setSettings({ ...settings, threshold: Number(e.target.value) }); setFieldErrors(({ threshold: _threshold, ...rest }) => rest); }} />}</Field>
            <p className="subtle-text">Deployment limits: {rules.limits.max_registrations_per_ip_per_hour} sign-ups per network per hour, {rules.limits.max_registrations_per_ip_per_day} per day, {rules.limits.max_global_registrations_per_day} in total per day, {rules.limits.max_verify_emails_per_email_per_day} verification emails per address per day.</p>
          </div>
        </section>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        {dirty && <span className="subtle-text">Unsaved changes</span>}
        <button type="button" className="btn btn-secondary" disabled={!dirty || busy} onClick={() => { setSettings(JSON.parse(saved)); setFieldErrors({}); }}>Discard</button>
        <button type="button" className="btn btn-primary" disabled={!dirty || busy} onClick={() => void saveSettings()}>{busy ? 'Saving…' : 'Save settings'}</button>
      </div>
    </>}
    <section className="panel">
      <div className="panel-head"><div><h2>Registration codes</h2><p>A code creates an account and nothing else (gifts are Billing gift codes). Send one with Invite: it is reserved for that email address for 7 days and released automatically if it isn’t used.</p></div>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => setCreate({ count: '5', label: '', expires: '', errors: {} })}>Create codes</button></div>
      <div className="panel-body stack-sm">
        <div className="toolbar">
          <label className="search"><span className="sr-only">Search codes</span><Search size={16} aria-hidden="true" /><input className="input" type="search" placeholder="Search code, label, person or email" value={query} onChange={e => setQuery(e.target.value)} /></label>
          {selected.size > 0 && <span className="row"><span className="subtle-text">{selected.size} selected</span>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void bulk('pause', [...selected])}>Pause</button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void bulk('continue', [...selected])}>Resume</button>
            <button type="button" className="btn btn-danger-ghost btn-sm" disabled={busy} onClick={() => void bulk('delete', [...selected])}>Delete</button></span>}
        </div>
        {codes === null ? <Skeleton rows={3} />
          : !codes.length ? <EmptyState icon={Ticket} title="No registration codes yet" description="Create codes to invite people while public sign-up is off." />
          : !rows.length ? <EmptyState title="No codes match" description="Clear the search." />
          : <div className="table-wrap flush"><table className="table">
            <thead><tr><th className="check-col"><input type="checkbox" aria-label="Select all shown codes" checked={rows.every(r => selected.has(r.code))} onChange={e => setSelected(e.target.checked ? new Set(rows.map(r => r.code)) : new Set())} /></th><th>Code</th><th>Status</th><th>Used by / invited</th><th>Created</th><th className="actions"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{rows.map(row => { const [tone, label] = codeStatus[row.status] ?? ['neutral', row.status]; return <tr key={row.code}>
              <td className="check-col"><input type="checkbox" aria-label={`Select code ${row.code}`} checked={selected.has(row.code)} onChange={e => { const next = new Set(selected); e.target.checked ? next.add(row.code) : next.delete(row.code); setSelected(next); }} /></td>
              <td><span className="mono">{display(row.code)}</span>{row.template_name && <span className="subtle-text" style={{ display: 'block', fontSize: 11 }}>{row.template_name}</span>}</td>
              <td><StatusBadge status={tone} label={label} /></td>
              <td>{row.used_by_username ? <>@{row.used_by_username}<span className="subtle-text" style={{ display: 'block', fontSize: 11 }}>{formatDate(row.used_at)}</span></> : row.invited_email ? <>{row.invited_email}<span className="subtle-text" style={{ display: 'block', fontSize: 11 }}>reserved until {formatDate(row.invite_expires_at)}; released automatically if unused</span></> : <span className="subtle-text">—</span>}</td>
              <td className="nowrap subtle-text">{formatDate(row.created_at, false)}</td>
              <td className="actions"><span className="row" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                {row.status === 'unused' && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setInvite({ code: row.code, email: '' })}><Mail size={14} aria-hidden="true" />Invite</button>}
                {row.status === 'unused' && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void bulk('pause', [row.code])}>Pause</button>}
                {row.status === 'pause' && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void bulk('continue', [row.code])}>Resume</button>}
                <button type="button" className="btn btn-danger-ghost btn-sm" disabled={busy} onClick={() => void bulk('delete', [row.code])}>Delete</button>
              </span></td></tr>; })}</tbody></table></div>}
      </div>
    </section>
    <Sheet open={Boolean(create)} title="Create registration codes" description="Codes create an account only. Share them yourself or send each one by email with Invite." busy={busy} dirty={Boolean(create && !create.created && (create.label || create.expires))} onClose={() => setCreate(null)}
      footer={create?.created ? <button type="button" className="btn btn-primary" onClick={() => setCreate(null)}>Done</button>
        : <><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setCreate(null)}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void createCodes()}>{busy ? 'Creating…' : 'Create codes'}</button></>}>
      {create && (create.created ? <div className="stack-sm">
          <p role="status">{create.created.length} new code{create.created.length === 1 ? '' : 's'}:</p>
          <pre className="mono" style={{ whiteSpace: 'pre-wrap' }}>{create.created.join(String.fromCharCode(10))}</pre>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => { void navigator.clipboard.writeText(create.created!.join(String.fromCharCode(10))).then(() => toast('Codes copied.'), () => toast('Copy failed. Select the codes and copy them.', 'error')); }}>Copy all</button>
        </div> : <>
        <Field label="How many" hint="1–50" required error={create.errors.count}>{({ id, describedBy, invalid }) =>
          <input id={id} className="input" type="number" min={1} max={50} value={create.count} aria-describedby={describedBy} aria-invalid={invalid} onChange={e => setCreate({ ...create, count: e.target.value, errors: {} })} />}</Field>
        <Field label="Label" hint="For your own reference, for example “Spring beta”." optional>{({ id }) =>
          <input id={id} className="input" maxLength={80} value={create.label} onChange={e => setCreate({ ...create, label: e.target.value })} />}</Field>
        <Field label="Expires on" hint="Leave empty for no expiry. At least 8 days away (an invitation is valid for 7 days)." optional error={create.errors.expires}>{({ id, describedBy, invalid }) =>
          <input id={id} className="input" type="date" value={create.expires} aria-describedby={describedBy} aria-invalid={invalid} onChange={e => setCreate({ ...create, expires: e.target.value, errors: {} })} />}</Field>
      </>)}
    </Sheet>
    <Sheet open={Boolean(invite)} title="Send an invitation" description="The person gets an email with a link that fills in this code. The code is reserved for them for 7 days." busy={busy} dirty={Boolean(invite?.email)} onClose={() => setInvite(null)}
      footer={<><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setInvite(null)}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void sendInvite()}>{busy ? 'Sending…' : 'Send invitation'}</button></>}>
      {invite && <>
        <div className="kv-row"><span>Code</span><span className="mono">{invite.code}</span></div>
        <Field label="Email address" hint={rules ? `Allowed domains: ${rules.allowed_email_domains_hint}.` : undefined} required error={invite.error}>{({ id, describedBy, invalid }) =>
          <input id={id} className="input" type="email" autoComplete="off" value={invite.email} aria-describedby={describedBy} aria-invalid={invalid} onChange={e => setInvite({ ...invite, email: e.target.value, error: undefined })} />}</Field>
      </>}
    </Sheet>
  </>;
}

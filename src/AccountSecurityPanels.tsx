import React from 'react';
import { Select } from './admin/kit';
import { Activity, AppWindow, ChevronDown, Globe, KeyRound, LaptopMinimal, LogOut, MonitorSmartphone, ShieldAlert, ShieldCheck, Smartphone, Tablet } from 'lucide-react';
import { Modal, toast } from './ui';

// Session overview and security timeline, used by the account owner (/api/user/security/*)
// and, read-mostly, by administrators (/admin/users/:uuid/security).

export type SecuritySession = {
  session_id: string; current: boolean; status: 'active' | 'expired' | 'revoked'; ip_address: string | null;
  browser: string; os: string; device_type: string; device_label: string; device_key: string;
  login_at: string; last_activity_at: string; expires_at: string; revoked_at: string | null;
  apps: { app_id: string; name: string; last_seen_at: string; connected: boolean }[];
};
export type SecurityDevice = { device_key: string; label: string; device_type: string; active_sessions: number; last_activity_at: string; current: boolean; last_ip: string | null };
export type SecurityEvent = { id: string; type: string; label: string; success: boolean; at: string; actor: 'you' | 'administrator'; device_label: string | null; severity: 'info' | 'notice' | 'warning'; detail: Record<string, string> };

export const when = (value?: string | null) => {
  if (!value) return 'Unknown';
  const date = new Date(value.includes('T') || value.endsWith('Z') ? value : value.replace(' ', 'T') + 'Z');
  if (Number.isNaN(date.getTime())) return value;
  const diff = (Date.now() - date.getTime()) / 1000;
  if (diff >= 0 && diff < 60) return 'Just now';
  if (diff >= 0 && diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff >= 0 && diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  return date.toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });
};
const absolute = (value?: string | null) => {
  if (!value) return '';
  const date = new Date(value.includes('T') || value.endsWith('Z') ? value : value.replace(' ', 'T') + 'Z');
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en', { dateStyle: 'full', timeStyle: 'long' });
};
const DeviceIcon = ({ type, size = 20 }: { type: string; size?: number }) =>
  type === 'Mobile' ? <Smartphone size={size} aria-hidden="true" /> : type === 'Tablet' ? <Tablet size={size} aria-hidden="true" /> : <LaptopMinimal size={size} aria-hidden="true" />;
const statusTone = { active: 'success', expired: undefined, revoked: 'danger' } as const;
const statusLabel = { active: 'Active', expired: 'Expired', revoked: 'Signed out' };

async function post(path: string, body: unknown = {}) {
  const res = await fetch(path, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'The request could not be completed. Try again.');
  return data;
}

type Confirm = { title: string; body: string; action: string; run: () => Promise<void>; option?: { label: string; value: boolean } } | null;

export function SessionOverview({ sessions, devices, base, onChanged, admin = false }: {
  sessions: SecuritySession[]; devices: SecurityDevice[]; base: string; onChanged: () => void; admin?: boolean;
}) {
  const [open, setOpen] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState<Confirm>(null);
  const [busy, setBusy] = React.useState(false);
  const [includeCurrent, setIncludeCurrent] = React.useState(false);
  const [showHistory, setShowHistory] = React.useState(false);
  const activeCount = sessions.filter((s) => s.status === 'active').length;

  const execute = async () => {
    if (!confirm || busy) return;
    setBusy(true);
    try { await confirm.run(); setConfirm(null); onChanged(); }
    catch (error: any) { toast(error.message, 'error'); }
    finally { setBusy(false); }
  };
  const revokeSession = (s: SecuritySession) => setConfirm({
    title: s.current ? 'Sign out of this device?' : 'Sign out this session?',
    body: `${s.device_label}${s.ip_address ? ` (${s.ip_address})` : ''} will need to sign in again. Apps opened from it lose access.`,
    action: 'Sign out',
    run: async () => {
      const data = await post(`${base}/sessions/${encodeURIComponent(s.session_id)}/revoke`);
      toast('Session signed out.');
      if (data.signed_out_current) location.assign('/login');
    },
  });
  const revokeDevice = (d: SecurityDevice) => setConfirm({
    title: `Sign out ${d.label}?`,
    body: `All ${d.active_sessions} active session${d.active_sessions === 1 ? '' : 's'} on this device will end${d.current ? ', including this one' : ''}.`,
    action: 'Sign out device',
    run: async () => {
      const data = await post(`${base}/devices/${encodeURIComponent(d.device_key)}/revoke`);
      toast(`${d.label} signed out.`);
      if (data.signed_out_current) location.assign('/login');
    },
  });
  const signOutEverywhere = () => { setIncludeCurrent(false); setConfirm({
    title: 'Sign out everywhere?',
    body: 'Every other device and App session for your account ends immediately. You stay signed in here unless you choose otherwise.',
    action: 'Sign out everywhere', option: { label: 'Also sign out this device', value: false },
    run: async () => {
      const data = await post(`${base}/sign-out-all`, { include_current: includeCurrentRef.current });
      toast(`Signed out ${data.revoked} session${data.revoked === 1 ? '' : 's'}.`);
      if (data.signed_out_current) location.assign('/login');
    },
  }); };
  const includeCurrentRef = React.useRef(includeCurrent);
  includeCurrentRef.current = includeCurrent;

  const history = sessions.filter((s) => s.status !== 'active');
  return (
    <section className="settings-card" aria-labelledby="where-signed-in">
      <div className="settings-card-head">
        <div>
          <h2 id="where-signed-in">{admin ? 'Where this account is signed in' : "Where you're signed in"}</h2>
          <p>{activeCount} active session{activeCount === 1 ? '' : 's'} on {devices.filter((d) => d.active_sessions).length} device{devices.filter((d) => d.active_sessions).length === 1 ? '' : 's'}.</p>
        </div>
        {!admin && activeCount > 1 && <button type="button" className="ui-button-secondary inline-flex items-center gap-2" onClick={signOutEverywhere}><LogOut size={16} aria-hidden="true" /> Sign out everywhere</button>}
      </div>
      {devices.filter((d) => d.active_sessions > 0).map((d) => {
        const items = sessions.filter((s) => s.device_key === d.device_key && s.status === 'active');
        const expanded = open === d.device_key;
        return (
          <div key={d.device_key} className="device-block">
            <div className="settings-row">
              <span className="device-icon"><DeviceIcon type={d.device_type} /></span>
              <button type="button" className="device-summary" aria-expanded={expanded} aria-controls={`dev-${d.device_key}`} onClick={() => setOpen(expanded ? null : d.device_key)}>
                <span className="settings-row-copy">
                  <span className="settings-row-title">{d.label} {d.current && <span className="chip-soft" data-tone="success">This device</span>}</span>
                  <span className="settings-row-hint">{d.active_sessions} session{d.active_sessions === 1 ? '' : 's'} · {d.last_ip || 'IP unknown'} · Active {when(d.last_activity_at).replace(/^Just now$/, 'just now')}</span>
                </span>
                <ChevronDown size={18} aria-hidden="true" className="device-chevron" data-open={expanded} />
              </button>
              {!admin && <button type="button" className="ui-button-ghost" onClick={() => revokeDevice(d)}>Sign out</button>}
            </div>
            {expanded && (
              <ul id={`dev-${d.device_key}`} className="session-list">
                {items.map((s) => <SessionItem key={s.session_id} s={s} onRevoke={() => revokeSession(s)} admin={admin} />)}
              </ul>
            )}
          </div>
        );
      })}
      {history.length > 0 && (
        <div className="settings-card-foot" style={{ justifyContent: 'space-between' }}>
          <span>{history.length} ended session{history.length === 1 ? '' : 's'} kept for your records.</span>
          <button type="button" className="ui-button-ghost" aria-expanded={showHistory} onClick={() => setShowHistory((v) => !v)}>{showHistory ? 'Hide' : 'Show'} history</button>
        </div>
      )}
      {showHistory && <ul className="session-list" aria-label="Ended sessions">{history.map((s) => <SessionItem key={s.session_id} s={s} admin={admin} />)}</ul>}

      <Modal open={!!confirm} title={confirm?.title || ''} tone="danger" onClose={() => setConfirm(null)} footer={<>
        <button type="button" className="ui-button-secondary" onClick={() => setConfirm(null)} disabled={busy}>Cancel</button>
        <button type="button" className="ui-button-danger" onClick={() => void execute()} disabled={busy} aria-busy={busy}>{busy ? 'Signing out…' : confirm?.action}</button>
      </>}>
        <p>{confirm?.body}</p>
        {confirm?.option && <label className="check-row" style={{ color: 'var(--text-primary)' }}>
          <input type="checkbox" checked={includeCurrent} onChange={(e) => setIncludeCurrent(e.target.checked)} /> {confirm.option.label}
        </label>}
      </Modal>
    </section>
  );
}

function SessionItem({ s, onRevoke, admin }: { s: SecuritySession; onRevoke?: () => void; admin?: boolean }) {
  return (
    <li className="session-item">
      <div className="session-grid">
        <span><Globe size={14} aria-hidden="true" /> <span className="visually-hidden">IP address </span>{s.ip_address || 'Unknown IP'}</span>
        <span><MonitorSmartphone size={14} aria-hidden="true" /> {s.browser} · {s.os} · {s.device_type}</span>
        <span title={absolute(s.login_at)}><KeyRound size={14} aria-hidden="true" /> Signed in {when(s.login_at)}</span>
        <span title={absolute(s.last_activity_at)}><Activity size={14} aria-hidden="true" /> Last active {when(s.last_activity_at)}</span>
      </div>
      <div className="chip-row" style={{ marginTop: 8 }}>
        <span className="chip-soft" data-tone={statusTone[s.status]}>{statusLabel[s.status]}</span>
        {s.current && <span className="chip-soft" data-tone="success">Current session</span>}
        {s.apps.length === 0 ? <span className="chip-soft">Auth Center only</span> : s.apps.map((a) => (
          <span key={a.app_id} className="chip-soft" data-tone={a.connected ? 'primary' : undefined} title={a.connected ? 'Connected now' : `Last used ${when(a.last_seen_at)}`}>
            <AppWindow size={12} aria-hidden="true" /> {a.name}
          </span>
        ))}
      </div>
      {onRevoke && !admin && s.status === 'active' && <button type="button" className="ui-button-ghost session-revoke" onClick={onRevoke}>{s.current ? 'Sign out here' : 'Sign out session'}</button>}
      {onRevoke && admin && s.status === 'active' && <button type="button" className="ui-button-ghost session-revoke" onClick={onRevoke}>End session</button>}
    </li>
  );
}

export function SecurityTimeline({ events, nextBefore, onMore, loading }: { events: SecurityEvent[]; nextBefore: string | null; onMore?: () => void; loading?: boolean }) {
  return (
    <section className="settings-card" aria-labelledby="security-activity">
      <div className="settings-card-head">
        <div><h2 id="security-activity">Security activity</h2><p>Sign-ins, security changes and actions taken by administrators.</p></div>
      </div>
      {events.length === 0 ? <p className="notice-empty">No security activity yet.</p> : (
        <ol className="timeline">
          {events.map((e) => (
            <li key={e.id}>
              <span className="timeline-dot" data-severity={e.severity}>
                {e.severity === 'warning' ? <ShieldAlert size={15} aria-hidden="true" /> : <ShieldCheck size={15} aria-hidden="true" />}
              </span>
              <span>
                <span className="timeline-title">{e.label}</span>
                <span className="timeline-meta" style={{ display: 'block' }}>
                  {[e.actor === 'administrator' ? 'By an administrator' : null, e.device_label, e.detail.app_id ? `App: ${e.detail.app_id}` : null,
                    e.detail.provider ? `Provider: ${e.detail.provider}` : null, e.detail.session_count ? `${e.detail.session_count} session(s)` : null,
                    e.detail.verification_method ? `Identity verified by ${e.detail.verification_method.replace(/_/g, ' ')}` : null].filter(Boolean).join(' · ')}
                </span>
              </span>
              <time dateTime={e.at} title={absolute(e.at)}>{when(e.at)}</time>
            </li>
          ))}
        </ol>
      )}
      {nextBefore && onMore && <div className="settings-card-foot"><button type="button" className="ui-button-ghost" onClick={onMore} disabled={loading}>{loading ? 'Loading…' : 'Show earlier activity'}</button></div>}
    </section>
  );
}

/** Owner view: loads the overview and timeline, refreshes after every change. */
export function OwnSecurityPanels() {
  const [overview, setOverview] = React.useState<{ sessions: SecuritySession[]; devices: SecurityDevice[] } | null>(null);
  const [events, setEvents] = React.useState<SecurityEvent[]>([]);
  const [next, setNext] = React.useState<string | null>(null);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [error, setError] = React.useState('');
  const load = React.useCallback(async () => {
    try {
      const [o, e] = await Promise.all([fetch('/api/user/security/overview', { credentials: 'include' }), fetch('/api/user/security/events?limit=20', { credentials: 'include' })]);
      if (!o.ok || !e.ok) throw new Error();
      setOverview(await o.json());
      const ev = await e.json();
      setEvents(ev.events); setNext(ev.next_before); setError('');
    } catch { setError('Your sessions could not be loaded. Refresh the page to try again.'); }
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  const more = async () => {
    if (!next) return;
    setLoadingMore(true);
    const res = await fetch(`/api/user/security/events?limit=20&before=${encodeURIComponent(next)}`, { credentials: 'include' }).catch(() => null);
    const data = res?.ok ? await res.json() : null;
    if (data) { setEvents((cur) => [...cur, ...data.events]); setNext(data.next_before); }
    setLoadingMore(false);
  };
  if (error) return <section className="settings-card"><p className="notice-empty" role="alert">{error}</p></section>;
  if (!overview) return <section className="settings-card"><p className="notice-empty" role="status">Loading your sessions…</p></section>;
  return <>
    <SessionOverview sessions={overview.sessions} devices={overview.devices} base="/api/user/security" onChanged={() => void load()} />
    <SecurityTimeline events={events} nextBefore={next} onMore={() => void more()} loading={loadingMore} />
  </>;
}

const verificationLabels: Record<string, string> = {
  government_id: 'Government ID checked', video_call: 'Video call', verified_email_reply: 'Reply from the verified email address',
  in_person: 'In person', support_ticket: 'Authenticated support ticket',
};

/** Administrator view of one user's security: sessions, activity, MFA reset and sign-out everywhere. */
export function AdminUserSecurity({ uuid, username, onDone }: { uuid: string; username: string; onDone?: () => void }) {
  const base = `/admin/users/${encodeURIComponent(uuid)}/security`;
  const [data, setData] = React.useState<any>(null);
  const [error, setError] = React.useState('');
  const [dialog, setDialog] = React.useState<'' | 'mfa' | 'signout'>('');
  const [form, setForm] = React.useState({ verification_method: '', reason: '', confirm_username: '' });
  const [fieldError, setFieldError] = React.useState<{ field?: string; message?: string }>({});
  const [busy, setBusy] = React.useState(false);
  const load = React.useCallback(async () => {
    const res = await fetch(base, { credentials: 'include' }).catch(() => null);
    if (!res?.ok) { setError('Security details could not be loaded.'); return; }
    setData(await res.json()); setError('');
  }, [base]);
  React.useEffect(() => { void load(); }, [load]);
  const open = (kind: 'mfa' | 'signout') => { setForm({ verification_method: '', reason: '', confirm_username: '' }); setFieldError({}); setDialog(kind); };
  const submit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    setBusy(true); setFieldError({});
    try {
      const res = await fetch(`${base}/${dialog === 'mfa' ? 'mfa-reset' : 'sign-out-all'}`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setFieldError({ field: body.field, message: body.error || 'The action could not be completed.' }); return; }
      toast(dialog === 'mfa' ? `Two-step verification reset for ${username}.` : `${username} was signed out of ${body.revoked} session(s).`);
      setDialog(''); await load(); onDone?.();
    } finally { setBusy(false); }
  };
  if (error) return <p className="field-error" role="alert">{error}</p>;
  if (!data) return <p role="status">Loading…</p>;
  const err = (field: string) => fieldError.field === field ? fieldError.message : undefined;
  return (
    <div className="page-stack">
      <section className="settings-card">
        <div className="settings-row">
          <span className="settings-row-copy"><span className="settings-row-title">Two-step verification</span>
            <span className="settings-row-hint">{data.mfa.enabled ? `On · ${[data.mfa.authenticator && 'authenticator', data.mfa.passkey && 'passkey', data.mfa.email_otp && 'email codes'].filter(Boolean).join(', ')} · ${data.mfa.recovery_codes_left} recovery codes left` : 'Off'}</span></span>
          <button type="button" className="ui-button-secondary" disabled={!data.mfa.enabled} onClick={() => open('mfa')}>Reset</button>
        </div>
        <div className="settings-row">
          <span className="settings-row-copy"><span className="settings-row-title">Sign out everywhere</span>
            <span className="settings-row-hint">Ends every session and App connection for this account.</span></span>
          <button type="button" className="ui-button-secondary" onClick={() => open('signout')}>Sign out</button>
        </div>
      </section>
      <SessionOverview sessions={data.sessions} devices={data.devices} base={base} onChanged={() => void load()} admin />
      <SecurityTimeline events={data.events} nextBefore={null} />

      <Modal open={dialog !== ''} tone="danger" title={dialog === 'mfa' ? `Reset two-step verification for ${username}?` : `Sign ${username} out everywhere?`} onClose={() => setDialog('')}
        footer={<>
          <button type="button" className="ui-button-secondary" onClick={() => setDialog('')} disabled={busy}>Cancel</button>
          <button type="submit" form="admin-security-form" className="ui-button-danger" disabled={busy} aria-busy={busy}>{busy ? 'Working…' : dialog === 'mfa' ? 'Reset two-step verification' : 'Sign out everywhere'}</button>
        </>}>
        <form id="admin-security-form" className="grid gap-3" onSubmit={submit}>
          {dialog === 'mfa' ? <p>This removes the authenticator, passkey and email-code factors and every recovery code, and signs the person out everywhere. Only do this after you have verified their identity outside Auth Center. The person is notified by email.</p>
            : <p>Every session and App connection for this account ends now. The person is notified by email.</p>}
          {dialog === 'mfa' && <label className="grid gap-1 text-sm font-medium text-[var(--text-primary)]">How did you verify their identity?
            <Select label="How did you verify their identity?" value={form.verification_method || null} invalid={!!err('verification_method')} describedBy="vm-error" placeholder="Choose a method"
              onChange={(value) => setForm({ ...form, verification_method: String(value) })}
              options={(data.verification_methods || []).map((m: string) => ({ value: m, label: verificationLabels[m] || m }))} />
            <FieldErrorInline id="vm-error" message={err('verification_method')} /></label>}
          <label className="grid gap-1 text-sm font-medium text-[var(--text-primary)]">Reason (kept in the audit log)
            <textarea className="ui-input" required minLength={10} maxLength={500} rows={3} value={form.reason} aria-invalid={!!err('reason')} aria-describedby="reason-error"
              placeholder="For example: lost phone, identity confirmed on a video call, ticket 1234" onChange={(e) => setForm({ ...form, reason: e.target.value })} />
            <FieldErrorInline id="reason-error" message={err('reason')} /></label>
          {dialog === 'mfa' && <label className="grid gap-1 text-sm font-medium text-[var(--text-primary)]">Type <code>{username}</code> to confirm
            <input className="ui-input" required autoComplete="off" value={form.confirm_username} aria-invalid={!!err('confirm_username')} aria-describedby="confirm-error"
              onChange={(e) => setForm({ ...form, confirm_username: e.target.value })} />
            <FieldErrorInline id="confirm-error" message={err('confirm_username')} /></label>}
          {fieldError.message && !fieldError.field && <p className="field-error" role="alert">{fieldError.message}</p>}
        </form>
      </Modal>
    </div>
  );
}

function FieldErrorInline({ id, message }: { id: string; message?: string }) {
  return message ? <span id={id} className="field-error" role="alert">{message}</span> : null;
}

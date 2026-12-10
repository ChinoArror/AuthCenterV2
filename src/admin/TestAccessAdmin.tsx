import React from 'react';
import { AnimatePresence } from 'motion/react';
import { FlaskConical, Plus, Search } from 'lucide-react';
import type { AuthFetch } from './AdminConsole';
import { askConfirm, toast } from '../ui';
import DatePicker from '../DatePicker';
import { EmptyState, Field, PageHeader, Select, Sheet, Skeleton, StatusBadge, formatDate, relativeTime } from './kit';
import {
  AppPicker, DATA_SCOPE_GRANTS, DATA_SCOPE_HINTS, DATA_SCOPE_LABELS, DATA_SCOPE_OPTIONS, ROLE_OPTIONS, SecretPanel,
  dateToEndOfDayIso, emptyForm, formFromIdentity, riskReasons, type TestIdentityForm,
} from '../TestAccess';

// Test access: temporary test identities that let App developers try an App without real accounts. List first;
// creating and editing happen in a side sheet. Name, expiry, session length and notes are fixed at creation (the
// update endpoint does not change them); everything else can be edited.
type Identity = {
  id: string; name: string; display_name: string | null; role: string; status: string; allowed_subapps: string[]; target_default_subapp: string | null;
  data_scope: string; expires_at: string; session_ttl_minutes: number; one_time_token_ttl_seconds: number; max_api_calls_per_session: number | null;
  preview_enabled: boolean; notes: string | null; active_session_count: number; api_call_count: number; recent_login: string | null; secret_prefix: string | null;
};
type Filter = 'all' | 'active' | 'disabled' | 'expiring';
const DAY = 86_400_000;
const sessionOptions = [5, 15, 30, 60, 120].map(value => ({ value, label: `${value} minutes`, hint: value > 60 ? 'Flagged as a risk' : undefined }));
const roleOptions = ROLE_OPTIONS.map(value => ({ value, label: value === 'admin' ? 'Administrator' : 'User', hint: value === 'admin' ? 'Apps treat it as an administrator' : 'Ordinary user' }));

function validate(form: TestIdentityForm, creating: boolean) {
  const e: Record<string, string> = {};
  if (creating) {
    if (!/^[a-z0-9][a-z0-9_-]{1,62}$/.test(form.name)) e.name = '2–63 lowercase letters, digits, - or _, for example demo-tester.';
    if (!form.expires_at) e.expires = 'Choose when the identity stops working.';
    else if (new Date(`${form.expires_at}T23:59:59`).getTime() <= Date.now()) e.expires = 'Choose a date in the future.';
    const ttl = Number(form.one_time_token_ttl_seconds);
    if (!(Number.isInteger(ttl) && ttl >= 15 && ttl <= 600)) e.url_ttl = 'Enter 15–600 seconds.';
  }
  if (!form.allowed_subapps.length) e.apps = 'Choose at least one App.';
  if (form.max_api_calls_per_session !== '' && !(Number.isInteger(Number(form.max_api_calls_per_session)) && Number(form.max_api_calls_per_session) > 0)) e.api = 'Enter a whole number greater than 0, or leave empty for no limit.';
  return e;
}

function ScopeChooser({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <div role="radiogroup" aria-label="Data scope" className="scope-options">
    {DATA_SCOPE_OPTIONS.map(scope => <label key={scope} className="scope-option" data-checked={value === scope}>
      <input type="radio" name="data-scope" value={scope} checked={value === scope} onChange={() => onChange(scope)} />
      <span className="scope-option-body"><strong>{DATA_SCOPE_LABELS[scope]}</strong><span>{DATA_SCOPE_HINTS[scope]}</span>
        <span className="scope-grants" aria-label="Granted permissions">{DATA_SCOPE_GRANTS[scope].map(g => <code key={g}>{g}</code>)}</span></span>
    </label>)}
  </div>;
}

function IdentityForm({ form, setForm, apps, errors, creating }: { form: TestIdentityForm; setForm: (f: TestIdentityForm) => void; apps: any[]; errors: Record<string, string>; creating: boolean }) {
  const targets = form.allowed_subapps.includes('*') ? apps : apps.filter(app => form.allowed_subapps.includes(app.app_id));
  return <>
    {creating ? <section className="form-section"><h3>Identity</h3>
          <div className="form-grid">
            <Field label="Name" hint={creating ? 'Used in the sign-in command; permanent. For example demo-tester.' : 'Permanent.'} required error={errors.name}>{({ id, describedBy, invalid }) =>
              <input id={id} className="input mono" value={form.name} readOnly={!creating} autoComplete="off" aria-describedby={describedBy} aria-invalid={invalid} onChange={e => setForm({ ...form, name: e.target.value.trim().toLowerCase() })} />}</Field>
            <Field label="Display name" hint="What Apps show, for example “Demo tester”." optional>{({ id }) =>
              <input id={id} className="input" value={form.display_name} readOnly={!creating} onChange={e => setForm({ ...form, display_name: e.target.value })} />}</Field>
          </div>
        </section> : <section className="form-section"><h3>Fixed at creation</h3>
      <p className="subtle-text" style={{ marginTop: -4 }}>These can’t change. To use different values, create a new test identity.</p>
      <div className="kv-grid">
        <div className="kv-row"><span>Name</span><span className="mono">{form.name}</span></div>
        <div className="kv-row"><span>Display name</span><span>{form.display_name || '—'}</span></div>
        <div className="kv-row"><span>Expires</span><span>{formatDate(dateToEndOfDayIso(form.expires_at), false)}</span></div>
        <div className="kv-row"><span>Session length</span><span>{form.session_ttl_minutes} minutes</span></div>
        <div className="kv-row"><span>Sign-in link lifetime</span><span>{form.one_time_token_ttl_seconds} seconds</span></div>
        <div className="kv-row"><span>Notes</span><span style={{ whiteSpace: 'pre-wrap', textAlign: 'right' }}>{form.notes || '—'}</span></div>
      </div>
    </section>}
    <section className="form-section"><h3>Access</h3>
      <Field label="Apps" hint="Apps this identity may sign in to." required error={errors.apps}>{() =>
        <AppPicker apps={apps} value={form.allowed_subapps} onChange={next => setForm({ ...form, allowed_subapps: next,
          target_default_subapp: next.includes('*') ? form.target_default_subapp : next.includes(form.target_default_subapp) ? form.target_default_subapp : next[0] || '' })} />}</Field>
      <div className="form-grid">
        <Field label="Default App" hint="Prefilled as target_subapp in the generated sign-in command." optional>{({ id }) =>
          <Select id={id} label="Default App" value={form.target_default_subapp || ''} onChange={value => setForm({ ...form, target_default_subapp: String(value) })}
            options={[{ value: '', label: 'No default' }, ...targets.map(app => ({ value: app.app_id, label: app.app_name || app.app_id, hint: app.app_id }))]} />}</Field>
        <Field label="Role" required>{({ id }) =>
          <Select id={id} label="Role" value={form.role} onChange={value => setForm({ ...form, role: String(value) })} options={roleOptions} />}</Field>
      </div>
      <Field label="Data scope" hint={<>Apps enforce these permissions on their own APIs. <a href="/dev/docs/en/test-identity-integration#data-scope-permissions">What each scope means</a></>} required>{() =>
        <ScopeChooser value={form.data_scope} onChange={value => setForm({ ...form, data_scope: value })} />}</Field>
    </section>
    <section className="form-section"><h3>Limits</h3>
      <div className="form-grid">
        {creating && <Field label="Expires" hint="The identity stops working at the end of this day (your time zone)." required error={errors.expires}>{({ id }) =>
          creating ? <DatePicker id={id} value={form.expires_at} onChange={value => setForm({ ...form, expires_at: value })} placeholder="Choose a date" />
            : null}</Field>}
        {creating && <Field label="Session length" hint="How long one test sign-in lasts." required>{({ id }) =>
          creating ? <Select id={id} label="Session length" value={form.session_ttl_minutes} onChange={value => setForm({ ...form, session_ttl_minutes: Number(value) })} options={sessionOptions} />
            : null}</Field>}
        {creating && <Field label="Sign-in link lifetime (seconds)" hint="How long a one-time sign-in link stays valid. 15–600." required error={errors.url_ttl}>{({ id, describedBy, invalid }) =>
          <input id={id} className="input" type="number" min={15} max={600} readOnly={!creating} value={form.one_time_token_ttl_seconds} aria-describedby={describedBy} aria-invalid={invalid} onChange={e => setForm({ ...form, one_time_token_ttl_seconds: e.target.value })} />}</Field>}
        <Field label="API calls per session" hint="Leave empty for no limit." optional error={errors.api}>{({ id, describedBy, invalid }) =>
          <input id={id} className="input" type="number" min={1} value={form.max_api_calls_per_session} aria-describedby={describedBy} aria-invalid={invalid} onChange={e => setForm({ ...form, max_api_calls_per_session: e.target.value })} />}</Field>
      </div>
      <label className="switch-row"><span className="switch-row-copy"><strong>Browser preview link</strong><span>Creates a link that starts a test browser session. The link contains a long-lived secret.</span></span>
        <input type="checkbox" role="switch" className="switch" checked={form.preview_enabled} onChange={e => setForm({ ...form, preview_enabled: e.target.checked })} /></label>
      {creating && <Field label="Notes" hint="For other administrators, for example the ticket this is for. Fixed after creation." optional>{({ id }) =>
        <textarea id={id} className="textarea" rows={2} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />}</Field>}
    </section>
  </>;
}

export default function TestAccessAdmin({ authFetch, apps }: { authFetch: AuthFetch; apps: any[] }) {
  const [items, setItems] = React.useState<Identity[] | null>(null);
  const [loadError, setLoadError] = React.useState('');
  const [query, setQuery] = React.useState('');
  const [filter, setFilter] = React.useState<Filter>('all');
  const [sheet, setSheet] = React.useState<{ mode: 'create' | 'edit'; target?: Identity } | null>(null);
  const [form, setForm] = React.useState<TestIdentityForm>(() => emptyForm(apps));
  const [initial, setInitial] = React.useState('');
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [acknowledged, setAcknowledged] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [rowBusy, setRowBusy] = React.useState<string | null>(null);
  const [secret, setSecret] = React.useState<any>(null);

  const load = React.useCallback(async () => {
    setLoadError('');
    const res = await authFetch('/api/admin/test-identities').catch(() => null);
    const body = await res?.json().catch(() => null);
    if (res?.ok) setItems(body.test_identities || []); else { setItems(current => current ?? []); setLoadError(body?.error || 'Test identities could not be loaded.'); }
  }, [authFetch]);
  React.useEffect(() => { void load(); }, [load]);

  const open = (mode: 'create' | 'edit', target?: Identity) => {
    const next = mode === 'create' ? emptyForm(apps) : formFromIdentity(target);
    setForm(next); setInitial(JSON.stringify(next)); setErrors({}); setAcknowledged(false); setSheet({ mode, target });
  };
  // Corrected fields lose their error at once; errors that still apply stay until the next save attempt.
  const updateForm = (next: TestIdentityForm) => {
    setForm(next);
    setErrors(prev => {
      const keys = Object.keys(prev).filter(k => k !== 'form' && k !== 'risk');
      if (!keys.length) return prev;
      const fresh = validate(next, sheet?.mode === 'create');
      return { ...Object.fromEntries(keys.filter(k => fresh[k]).map(k => [k, fresh[k]])), ...(prev.risk ? { risk: prev.risk } : {}) };
    });
  };
  const risks = riskReasons(form);
  const save = async () => {
    if (!sheet) return;
    const creating = sheet.mode === 'create';
    const e = validate(form, creating);
    if (risks.length && !acknowledged) e.risk = 'Confirm you understand the risks listed above.';
    setErrors(e);
    if (Object.keys(e).length) { document.querySelector<HTMLElement>('.drawer [aria-invalid="true"], .drawer .risk-ack input')?.focus(); return; }
    setBusy(true);
    const res = creating
      ? await authFetch('/api/admin/test-identities', { method: 'POST', body: JSON.stringify({ ...form, expires_at: dateToEndOfDayIso(form.expires_at),
          one_time_token_ttl_seconds: Number(form.one_time_token_ttl_seconds), max_api_calls_per_session: form.max_api_calls_per_session ? Number(form.max_api_calls_per_session) : null, allowed_ip_ranges: [] }) })
      : await authFetch(`/api/admin/test-identities/${sheet.target!.id}`, { method: 'PUT', body: JSON.stringify({ role: form.role, allowed_subapps: form.allowed_subapps,
          target_default_subapp: form.target_default_subapp, data_scope: form.data_scope, max_api_calls_per_session: form.max_api_calls_per_session ? Number(form.max_api_calls_per_session) : null, preview_enabled: form.preview_enabled }) });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setErrors({ form: body.error || 'The test identity could not be saved. Check the fields and try again.' }); return; }
    setSheet(null);
    if (creating) setSecret(body);
    toast(creating ? `Test identity ${form.name} created. Copy its secret now; it is shown once.` : `Test identity ${form.name} updated.`);
    await load();
  };
  const act = async (item: Identity, kind: 'rotate' | 'revoke' | 'toggle' | 'delete') => {
    const labels = { rotate: 'Rotate secret', revoke: 'Revoke sessions', toggle: item.status === 'disabled' ? 'Enable' : 'Disable', delete: 'Delete' };
    if (kind === 'delete' && !await askConfirm(`${item.name} and its sessions are removed. Apps can no longer sign in with it. This can’t be undone.`, { title: 'Delete this test identity?', confirmLabel: 'Delete', tone: 'danger', requireText: item.name, requireLabel: 'To confirm, type its name' })) return;
    if (kind === 'rotate' && !await askConfirm(`The current secret for ${item.name} stops working immediately. Anyone using it must be given the new one.`, { title: 'Rotate the secret?', confirmLabel: 'Rotate secret' })) return;
    const path = kind === 'rotate' ? 'rotate-secret' : kind === 'revoke' ? 'revoke-sessions' : kind === 'toggle' ? (item.status === 'disabled' ? 'enable' : 'disable') : '';
    setRowBusy(item.id);
    const res = await authFetch(`/api/admin/test-identities/${item.id}${path ? '/' + path : ''}`, { method: kind === 'delete' ? 'DELETE' : 'POST' });
    const body = await res.json().catch(() => ({}));
    setRowBusy(null);
    if (!res.ok) { toast(body.error || `${labels[kind]} failed.`, 'error'); return; }
    if (body.secret || body.agent_command) setSecret(body);
    toast({ rotate: 'New secret created. The old one no longer works.', revoke: 'All sessions of this identity were signed out.', toggle: item.status === 'disabled' ? 'Test identity enabled.' : 'Test identity disabled.', delete: 'Test identity deleted.' }[kind]);
    await load();
  };

  const now = Date.now();
  const expiringSoon = (item: Identity) => item.status !== 'disabled' && Date.parse(item.expires_at) - now < DAY;
  const counts = { all: items?.length ?? 0, active: items?.filter(i => i.status !== 'disabled').length ?? 0, disabled: items?.filter(i => i.status === 'disabled').length ?? 0, expiring: items?.filter(expiringSoon).length ?? 0 };
  const rows = (items ?? []).filter(item => (filter === 'all' || (filter === 'active' ? item.status !== 'disabled' : filter === 'disabled' ? item.status === 'disabled' : expiringSoon(item)))
    && (!query.trim() || [item.name, item.display_name, ...item.allowed_subapps].some(v => v?.toLowerCase().includes(query.trim().toLowerCase()))));
  const appLabel = (id: string) => id === '*' ? 'Every App' : apps.find(a => a.app_id === id)?.app_name || id;

  return <>
    <PageHeader title="Test access" description="Temporary test identities that let App developers try an App without a real account. They never mix with real accounts and can’t buy or own anything.">
      <a className="btn btn-ghost btn-sm" href="/dev/docs/en/test-identity-integration">Integration guide</a>
      <button type="button" className="btn btn-primary" onClick={() => open('create')}><Plus size={16} aria-hidden="true" />New test identity</button>
    </PageHeader>
    <div className="toolbar">
      <label className="search"><span className="sr-only">Search test identities</span><Search size={16} aria-hidden="true" /><input className="input" type="search" placeholder="Search name or App" value={query} onChange={e => setQuery(e.target.value)} /></label>
      <div className="segmented" role="group" aria-label="Filter test identities" style={{ maxWidth: '100%', overflowX: 'auto' }}>
        {([['all', 'All'], ['active', 'Active'], ['disabled', 'Disabled'], ['expiring', 'Expires within a day']] as const).map(([value, label]) =>
          <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>{label} ({counts[value]})</button>)}
      </div>
    </div>
    {loadError && <p className="callout" data-tone="danger" role="alert">{loadError} <button type="button" className="link-button" onClick={() => void load()}>Try again</button></p>}
    {items === null ? <Skeleton rows={4} />
      : !items.length ? <EmptyState icon={FlaskConical} title="No test identities" description="Create one to let a developer sign in to an App with a temporary identity."><button type="button" className="btn btn-primary" onClick={() => open('create')}>New test identity</button></EmptyState>
      : !rows.length ? <EmptyState title="No test identities match" description="Clear the search or choose another filter." />
      : <div className="table-wrap"><table className="table">
        <thead><tr><th>Identity</th><th>Apps</th><th>Data scope</th><th>Status</th><th className="num">Sessions</th><th className="num">API calls</th><th>Expires</th><th className="actions"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{rows.map(item => <tr key={item.id} aria-busy={rowBusy === item.id}>
          <td><button type="button" className="row-button" onClick={() => open('edit', item)}><span>{item.display_name || item.name}</span><span className="subtle-text mono" style={{ fontSize: 11 }}>@{item.name} · {item.role === 'admin' ? 'administrator' : 'user'}</span></button></td>
          <td><span className="chip-list">{item.allowed_subapps.slice(0, 2).map(id => <span key={id} className="badge">{appLabel(id)}</span>)}{item.allowed_subapps.length > 2 && <span className="badge" title={item.allowed_subapps.slice(2).map(appLabel).join(', ')}>+{item.allowed_subapps.length - 2}</span>}</span></td>
          <td><span>{DATA_SCOPE_LABELS[item.data_scope] ?? item.data_scope}</span><span className="subtle-text" style={{ display: 'block', fontSize: 11 }}>{(DATA_SCOPE_GRANTS[item.data_scope] ?? []).join(', ')}</span></td>
          <td><StatusBadge status={item.status === 'disabled' ? 'disabled' : expiringSoon(item) ? 'pending' : 'active'} label={item.status === 'disabled' ? 'Disabled' : expiringSoon(item) ? 'Expires soon' : 'Active'} /></td>
          <td className="num">{item.active_session_count || 0}</td>
          <td className="num">{item.api_call_count || 0}{item.max_api_calls_per_session ? <span className="subtle-text"> / {item.max_api_calls_per_session} per session</span> : null}</td>
          <td className="nowrap"><span title={formatDate(item.expires_at)}>{formatDate(item.expires_at, false)}</span><span className="subtle-text" style={{ display: 'block', fontSize: 11 }}>{relativeTime(item.expires_at)}</span></td>
          <td className="actions"><span className="row" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
            <a className="btn btn-ghost btn-sm" href={`/dev/@${encodeURIComponent(item.name)}`} aria-label={`Activity and secret for ${item.name}`}>Activity</a>
            <button type="button" className="btn btn-ghost btn-sm" disabled={rowBusy === item.id} onClick={() => open('edit', item)}>Edit</button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={rowBusy === item.id} onClick={() => void act(item, 'rotate')}>Rotate secret</button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={rowBusy === item.id || !item.active_session_count} title={item.active_session_count ? undefined : 'No active sessions'} onClick={() => void act(item, 'revoke')}>Sign out</button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={rowBusy === item.id} onClick={() => void act(item, 'toggle')}>{item.status === 'disabled' ? 'Enable' : 'Disable'}</button>
            <button type="button" className="btn btn-danger-ghost btn-sm" disabled={rowBusy === item.id} onClick={() => void act(item, 'delete')}>Delete</button>
          </span></td>
        </tr>)}</tbody></table></div>}
    <Sheet open={Boolean(sheet)} size="lg" busy={busy} dirty={Boolean(sheet) && JSON.stringify(form) !== initial}
      title={sheet?.mode === 'edit' ? `Edit ${sheet.target?.name}` : 'New test identity'}
      description={sheet?.mode === 'edit' ? 'Change which Apps it can use, its data scope, API limit and preview link. Changes apply to new test sign-ins.' : 'The secret is shown once after creation. Give it only to the developer who needs it.'}
      onClose={() => setSheet(null)}
      footer={<><span className="foot-note">{!risks.length ? 'No elevated risks' : acknowledged ? `${risks.length} risk${risks.length > 1 ? 's' : ''} confirmed` : `${risks.length} risk${risks.length > 1 ? 's' : ''} to confirm`}</span>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setSheet(null)}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : sheet?.mode === 'edit' ? 'Save changes' : 'Create test identity'}</button></>}>
      {errors.form && <p className="callout" data-tone="danger" role="alert">{errors.form}</p>}
      <IdentityForm form={form} setForm={updateForm} apps={apps} errors={errors} creating={sheet?.mode === 'create'} />
      {risks.length > 0 && <section className="callout" data-tone="warning" aria-labelledby="risk-title">
        <div className="callout-body"><strong id="risk-title">Review these risks</strong>
          <ul style={{ margin: '4px 0 8px', paddingLeft: 18 }}>{risks.map(reason => <li key={reason}>{reason}</li>)}</ul>
          <label className="check risk-ack"><input type="checkbox" checked={acknowledged} aria-invalid={Boolean(errors.risk)} onChange={e => { setAcknowledged(e.target.checked); setErrors(({ risk: _risk, ...rest }) => rest); }} /><span>I understand and this test needs these permissions.</span></label>
          {errors.risk && <span className="field-error" role="alert">{errors.risk}</span>}</div></section>}
    </Sheet>
    <AnimatePresence>{secret ? <SecretPanel result={secret} onClose={() => setSecret(null)} /> : null}</AnimatePresence>
  </>;
}

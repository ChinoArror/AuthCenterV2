import React from 'react';
import { Select } from './admin/kit';
import { startRegistration } from '@simplewebauthn/browser';
import { AlertTriangle, Bot, Fingerprint, KeyRound, LaptopMinimal, Plus, RefreshCw, Search, ShieldAlert, ShieldCheck, Smartphone, Trash2 } from 'lucide-react';
import { adminRequest } from './adminSessionClient';
import { billingOrigin } from './billingLink';
import { Drawer, Modal, askConfirm, toast } from './ui';
import { VerifyPanel, isReauthRequired, type Requester } from './SecurityVerify';
import { formatTotpSecretForDisplay, isSafeOtpAuthUri } from './mfaClient';

// Administrator dashboard: "Risk & alerts" (scores are visible only here) and "My sign-in & security" (the
// administrator's own passkeys, authenticator app and sessions). Both use the administrator session.

const adminRequester: Requester = (path, init = {}) => adminRequest(path, init);
type Level = 'low' | 'elevated' | 'high';
type Restriction = 'none' | 'sensitive' | 'apps' | 'all';

const fmt = (unix: number | string | null | undefined) => {
  if (!unix) return '—';
  const d = typeof unix === 'number' ? new Date(unix * 1000) : new Date(unix);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });
};
const restrictionLabels: Record<Restriction, string> = {
  none: 'Nothing paused', sensitive: 'Security changes paused', apps: 'App sign-in paused', all: 'All account functions paused',
};
const levelLabels: Record<Level, string> = { low: 'Low', elevated: 'Elevated', high: 'High' };

function LevelChip({ level }: { level: Level }) {
  return <span className="risk-level" data-level={level}>{level !== 'low' && <AlertTriangle size={12} aria-hidden="true" />}{levelLabels[level]}</span>;
}
function ScoreBar({ score }: { score: number }) {
  const color = score >= 70 ? 'var(--danger)' : score >= 40 ? 'var(--warning)' : 'var(--text-tertiary)';
  return <span className="inline-flex items-center gap-2"><span className="risk-score" style={{ color }}>{score}</span>
    <span className="risk-bar" aria-hidden="true"><span style={{ inlineSize: `${Math.max(3, score)}%`, background: color }} /></span></span>;
}

async function readJson(res: Response) { return res.json().catch(() => ({})); }

/* ------------------------------------------------------------------ Risk & alerts */

const aiErrors: Record<string, string> = {
  model_unavailable: 'Billing has no enabled alias with this name, or its upstream model has no shared limits.',
  model_not_priced: 'The alias has no token prices in Billing, so requests are refused.',
  ai_unavailable: 'Billing’s AI gateway is turned off or can’t be reached.',
  quota_exceeded: 'The administrator AI quota in Billing is used up.',
  rate_limited: 'The upstream model’s shared limits were reached. Try again shortly.',
  unparsed: 'The model answered, but not in the expected format. Try a different model.',
  invalid_ai_request: 'Billing refused the request.',
};
const billingAiModels = billingOrigin() + '/dash/models';
const aiError = (code: string) => aiErrors[code] ?? `Billing returned “${code}”.`;

export function AdminRiskCenter() {
  const [filter, setFilter] = React.useState<'all' | 'high' | 'elevated' | 'restricted'>('all');
  const [query, setQuery] = React.useState('');
  const [data, setData] = React.useState<any>(null);
  const [error, setError] = React.useState('');
  // Risk alert emails link to /dash?tab=risk&user=<id>.
  const [open, setOpen] = React.useState<string | null>(() => new URLSearchParams(window.location.search).get('user'));
  const [settings, setSettings] = React.useState({ ai_mode: 'elevated', ai_model: 'risk-review' });
  const [saving, setSaving] = React.useState(false);
  const [models, setModels] = React.useState<{ gateway_enabled: boolean; items: any[] } | null>(null);
  const [modelsError, setModelsError] = React.useState('');
  const [testing, setTesting] = React.useState(false);
  const [test, setTest] = React.useState<any>(null);
  React.useEffect(() => { void (async () => {
    const res = await adminRequest('/admin/risk/ai-models').catch(() => null);
    if (!res?.ok) { setModelsError('The list of Billing aliases could not be loaded.'); return; }
    setModels(await readJson(res));
  })(); }, []);
  const runTest = async () => {
    if (testing) return;
    setTesting(true); setTest(null);
    try {
      const res = await adminRequest('/admin/risk/ai-test', { method: 'POST' });
      setTest(res.ok ? await readJson(res) : { ok: false, code: 'ai_unavailable' });
    } catch { setTest({ ok: false, code: 'ai_unavailable' }); } finally { setTesting(false); }
  };

  const load = React.useCallback(async () => {
    const res = await adminRequest('/admin/risk/overview?' + new URLSearchParams({ level: filter, q: query.trim() })).catch(() => null);
    if (!res?.ok) { setError('Risk data could not be loaded.'); return; }
    const body = await readJson(res);
    setData(body); setError('');
    if (body.settings) setSettings({ ai_mode: body.settings.ai_mode, ai_model: body.settings.ai_model });
  }, [filter, query]);
  React.useEffect(() => { const t = window.setTimeout(() => void load(), query ? 250 : 0); return () => window.clearTimeout(t); }, [load, query]);

  const saveSettings = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const res = await adminRequest('/admin/risk/settings', { method: 'PUT', body: JSON.stringify(settings) });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error || 'Settings could not be saved.');
      toast('Risk review settings saved');
      setTest(null);
    } catch (e: any) { toast(e.message, 'error'); } finally { setSaving(false); }
  };

  const counts = data?.counts || { high: 0, elevated: 0, restricted: 0, alerts: 0 };
  return (
    <div className="space-y-6">
      <header className="page-head"><div className="page-head-copy">
        <h1>Risk and alerts</h1>
        <p>Risk scores from sign-ins and security changes in the last {data?.window_days ?? 7} days. Scores are shown only to administrators; people see a warning or critical alert without a score.</p>
      </div></header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {([['high', 'High risk', counts.high, 'danger'], ['elevated', 'Elevated', counts.elevated, 'warning'], ['restricted', 'Paused accounts', counts.restricted, 'primary'], ['all', 'Unreviewed high alerts', counts.alerts, 'danger']] as const).map(([key, label, n, tone]) => (
          <button key={label} type="button" className="settings-card p-4 text-start" aria-pressed={filter === key} onClick={() => setFilter(key as any)}
            style={filter === key && key !== 'all' ? { outline: '2px solid var(--primary)', outlineOffset: -2 } : undefined}>
            <span className="text-xs font-semibold uppercase text-[var(--text-tertiary)]">{label}</span>
            <span className="mt-1 block text-3xl font-bold" style={{ color: n && tone === 'danger' ? 'var(--danger)' : n && tone === 'warning' ? 'var(--warning)' : undefined }}>{n}</span>
          </button>
        ))}
      </div>

      <section className="settings-card" aria-labelledby="risk-users">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <h2 id="risk-users" className="text-lg font-semibold">Accounts</h2>
          <div className="toolbar risk-toolbar">
            <label className="search"><span className="sr-only">Search accounts</span><Search size={16} aria-hidden="true" />
              <input className="input" type="search" placeholder="Search name or email" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
            <div className="segmented" role="group" aria-label="Filter by level">
              {([['all', 'All'], ['high', 'High'], ['elevated', 'Elevated'], ['restricted', 'Paused']] as const).map(([value, label]) =>
                <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value as any)}>{label}</button>)}
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()}><RefreshCw size={14} aria-hidden="true" />Refresh</button>
          </div>
        </div>
        {error ? <p className="p-4 field-error" role="alert">{error}</p> : !data ? <p className="p-4" role="status">Loading…</p>
          : !data.users.length ? <p className="p-4 text-sm text-[var(--text-secondary)]">No accounts with recorded risk events{filter !== 'all' ? ' match this filter' : ''}.</p>
          : <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead><tr className="text-left text-xs uppercase text-[var(--text-tertiary)]"><th className="px-4 py-2">Account</th><th className="px-4 py-2">Level</th><th className="px-4 py-2">Score</th>
              <th className="px-4 py-2">Events</th><th className="px-4 py-2">Last event</th><th className="px-4 py-2">Restriction</th></tr></thead>
            <tbody>{data.users.map((u: any) => (
              <tr key={u.user_id} className="border-t border-[var(--divider)] hover:bg-[var(--surface-alt)]" style={{ cursor: 'pointer' }} onClick={() => setOpen(u.user_id)}>
                <td className="px-4 py-3"><button type="button" className="text-start font-semibold" onClick={(e) => { e.stopPropagation(); setOpen(u.user_id); }}>{u.username}</button>
                  <span className="block text-xs text-[var(--text-secondary)]">{u.email || 'No email'}{u.status !== 'active' ? ` · ${u.status}` : ''}</span></td>
                <td className="px-4 py-3"><LevelChip level={u.level} />{u.alert && <span className="ml-2 chip-soft" data-tone="danger">Alert</span>}</td>
                <td className="px-4 py-3"><ScoreBar score={u.score} /></td>
                <td className="px-4 py-3">{u.events}</td>
                <td className="px-4 py-3 whitespace-nowrap">{fmt(u.last_at)}</td>
                <td className="px-4 py-3">{u.restriction === 'none' ? <span className="text-[var(--text-tertiary)]">—</span> : <span className="chip-soft" data-tone="danger">{restrictionLabels[u.restriction as Restriction]}</span>}</td>
              </tr>))}</tbody>
          </table></div>}
      </section>

      <section className="settings-card p-5" aria-labelledby="risk-ai">
        <h2 id="risk-ai" className="flex items-center gap-2 text-lg font-semibold"><Bot size={18} aria-hidden="true" />AI review</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">An AI model can review risky events through the Billing AI gateway (administrator quota). It can only raise a score, never lower it. Choose an alias set up in <a href={billingAiModels}>Billing → AI models</a>.</p>
        <form className="mt-4 grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={saveSettings}>
          <div className="grid gap-1 text-sm font-medium"><span id="ai-mode-label">When to use AI review</span>
            <Select label="When to use AI review" value={settings.ai_mode} onChange={(value) => setSettings({ ...settings, ai_mode: String(value) })}
              options={[{ value: 'off', label: 'Off', hint: 'Internal scoring only' }, { value: 'elevated', label: 'Elevated and high-risk events' }, { value: 'all', label: 'Every scored event' }]} /></div>
          <div className="grid gap-1 text-sm font-medium"><span>Billing model alias</span>
            <Select label="Billing model alias" value={settings.ai_model} placeholder={models ? 'Choose an alias' : 'Loading…'} disabled={!models}
              onChange={(value) => setSettings({ ...settings, ai_model: String(value) })}
              options={[
                ...(models?.items ?? []).map((m: any) => ({ value: m.model_code, label: m.label && m.label !== m.model_code ? `${m.model_code} · ${m.label}` : m.model_code,
                  hint: m.ready ? m.provider_model : !m.enabled ? 'Turned off in Billing' : !m.limited ? 'Needs shared limits in Billing' : 'Needs token prices in Billing',
                  disabled: !m.ready && m.model_code !== settings.ai_model })),
                ...(models && !models.items.some((m: any) => m.model_code === settings.ai_model) ? [{ value: settings.ai_model, label: settings.ai_model, hint: 'Not found in Billing', disabled: true }] : []),
              ]} /></div>
          <button className="ui-button-primary" disabled={saving} aria-busy={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </form>
        {modelsError && <p className="field-error mt-3" role="alert">{modelsError}</p>}
        {models && !models.gateway_enabled && <p className="callout mt-3" data-tone="warning">Billing’s AI gateway is turned off, so no review can run.</p>}
        {models && !models.items.length && <p className="mt-3 text-sm text-[var(--text-secondary)]">No aliases yet. <a href={billingAiModels}>Create one in Billing → AI models</a>.</p>}
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-[var(--divider)] pt-4 text-sm">
          <button type="button" className="ui-button-secondary" onClick={() => void runTest()} disabled={testing || !models?.items.length} aria-busy={testing}>{testing ? 'Testing…' : 'Test AI review'}</button>
          <span className="text-[var(--text-secondary)]" aria-live="polite">{test ? (test.ok
            ? <span className="text-[var(--success-text,#15803d)]">Working: {test.model} scored a sample sign-in {test.score}/100{test.summary ? ` (“${test.summary}”)` : ''}.</span>
            : <span className="field-error">Not working: {aiError(test.code)}</span>)
            : <>Sends a made-up sign-in (no account data) through the saved alias. {settings.ai_mode === 'elevated' ? 'Reviews run only for new Elevated and High events; Low events are not sent.' : settings.ai_mode === 'all' ? 'Every new scored event is sent for review.' : 'AI review is off.'}</>}</span>
        </div>
      </section>

      <Drawer open={!!open} title="Account risk\" onClose={() => setOpen(null)}>
        {open && <RiskDetail uuid={open} onChanged={() => void load()} />}
      </Drawer>
    </div>
  );
}

function RiskDetail({ uuid, onChanged }: { uuid: string; onChanged: () => void }) {
  const [data, setData] = React.useState<any>(null);
  const [error, setError] = React.useState('');
  const [form, setForm] = React.useState<{ restriction: Restriction; reason: string }>({ restriction: 'none', reason: '' });
  const [fieldError, setFieldError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [rerunning, setRerunning] = React.useState<string | null>(null);
  const rerun = async (id: string) => {
    setRerunning(id);
    try {
      const res = await adminRequest(`/admin/risk/events/${encodeURIComponent(id)}/ai-review`, { method: 'POST' });
      const body = await readJson(res);
      if (body.ok) toast('AI review done'); else toast('AI review didn’t run: ' + aiError(body.status || body.code || 'ai_unavailable'), 'error');
      await load(); onChanged();
    } catch { toast('AI review didn’t run: ' + aiError('ai_unavailable'), 'error'); } finally { setRerunning(null); }
  };
  const load = React.useCallback(async () => {
    const res = await adminRequest(`/admin/risk/users/${encodeURIComponent(uuid)}`).catch(() => null);
    if (!res?.ok) { setError('Details could not be loaded.'); return; }
    const body = await readJson(res);
    setData(body); setError('');
    setForm({ restriction: body.current?.restriction || 'none', reason: body.state?.restriction_reason || '' });
  }, [uuid]);
  React.useEffect(() => { void load(); }, [load]);

  const apply = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const lifting = form.restriction === 'none';
    if (form.restriction === 'all' && !await askConfirm(`${data.user.username} is signed out everywhere and can’t sign in until you lift this.`, { title: 'Pause all account functions?', confirmLabel: 'Pause everything', tone: 'danger' })) return;
    setBusy(true); setFieldError('');
    try {
      const res = await adminRequest(`/admin/risk/users/${encodeURIComponent(uuid)}/restriction`, { method: 'POST', body: JSON.stringify(form) });
      const body = await readJson(res);
      if (!res.ok) { setFieldError(body.error || 'The change could not be saved.'); return; }
      toast(lifting ? 'Restriction lifted' : `Restriction applied${body.revoked ? `; ${body.revoked} session(s) signed out` : ''}. The user was notified.`);
      await load(); onChanged();
    } finally { setBusy(false); }
  };
  const review = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await adminRequest(`/admin/risk/users/${encodeURIComponent(uuid)}/review`, { method: 'POST', body: '{}' });
      if (!res.ok) throw new Error('Could not mark as reviewed.');
      toast('Marked as reviewed. Earlier events no longer count toward the current level.');
      await load(); onChanged();
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };

  if (error) return <p className="field-error" role="alert">{error}</p>;
  if (!data) return <p role="status">Loading…</p>;
  return (
    <div className="grid gap-5 text-sm">
      <div>
        <p className="text-lg font-semibold">{data.user.username}</p>
        <p className="text-[var(--text-secondary)]">{data.user.email || 'No email'} · {data.user.status}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <LevelChip level={data.current.level} /><ScoreBar score={data.current.score} />
        <span className="text-[var(--text-secondary)]">Current level (last 24 hours{data.state?.reviewed_at ? `, since review ${fmt(data.state.reviewed_at)}` : ''})</span>
      </div>
      <button type="button" className="ui-button-secondary justify-self-start" disabled={busy} onClick={() => void review()}>Mark as reviewed</button>

      <form className="grid gap-3 rounded-xl border border-[var(--border)] p-4" onSubmit={apply}>
        <h3 className="font-semibold">Pause account functions</h3>
        <fieldset className="grid gap-2">
          <legend className="sr-only">What to pause</legend>
          {(Object.keys(restrictionLabels) as Restriction[]).map((r) => <label key={r} className="flex items-start gap-2">
            <input type="radio" name="restriction" checked={form.restriction === r} onChange={() => setForm({ ...form, restriction: r })} />
            <span><strong className="font-medium">{restrictionLabels[r]}</strong>
              <span className="block text-xs text-[var(--text-secondary)]">{r === 'none' ? 'The account works normally.' : r === 'sensitive' ? 'Password, email, 2-Step Verification, passkeys and linked accounts can’t be changed.'
                : r === 'apps' ? 'Signing in to Apps is blocked; the account page still works.' : 'All sessions end and signing in is blocked.'}</span></span>
          </label>)}
        </fieldset>
        {form.restriction !== 'none' && <label className="grid gap-1 font-medium">Reason (kept in the audit log)
          <textarea rows={3} maxLength={500} value={form.reason} data-suggest={form.restriction === 'all' ? 'Account suspended after a security review' : form.restriction === 'apps' ? 'App access paused after a risk alert' : 'Sensitive changes paused after a risk alert'} onChange={(e) => setForm({ ...form, reason: e.target.value })} aria-invalid={!!fieldError} /></label>}
        {fieldError && <p className="field-error" role="alert">{fieldError}</p>}
        <button className={form.restriction === 'none' ? 'ui-button-primary justify-self-start' : 'ui-button-danger justify-self-start'} disabled={busy} aria-busy={busy}>
          {form.restriction === 'none' ? 'Lift restriction' : 'Apply and notify user'}</button>
      </form>

      <div>
        <h3 className="mb-2 font-semibold">Events</h3>
        {!data.events.length ? <p className="text-[var(--text-secondary)]">No events.</p> : <ul className="grid gap-2">
          {data.events.map((e: any) => <li key={e.id} className="rounded-xl border border-[var(--divider)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{e.label}</span><span className="flex items-center gap-2"><LevelChip level={e.level} /><ScoreBar score={Math.max(e.score, e.ai_score || 0)} /></span></div>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">{fmt(e.created_at)}{e.context.country ? ` · ${e.context.country}` : ''}{e.context.network ? ` · ${e.context.network}` : ''}{e.context.device ? ` · ${e.context.device}` : ''}</p>
            {e.signals.length > 0 && <ul className="mt-2 flex flex-wrap gap-1">{e.signals.map((s: string) => <li key={s} className="chip-soft">{s}</li>)}</ul>}
            {(e.ai_status || e.ai_summary) && <div className="mt-2 flex flex-wrap items-center gap-2 text-xs"><Bot size={12} aria-hidden="true" />
              <span>{e.ai_status === 'reviewed' ? `AI score ${e.ai_score ?? '—'}${e.ai_summary ? `: ${e.ai_summary}` : ''}` : `AI review didn’t run: ${aiError(e.ai_status)}`}</span>
              {e.ai_status !== 'reviewed' && <button type="button" className="link-button" disabled={rerunning === e.id} onClick={() => void rerun(e.id)}>{rerunning === e.id ? 'Reviewing…' : 'Review again'}</button>}</div>}
          </li>)}
        </ul>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ My sign-in & security */

export function AdminOwnSecurity() {
  const [data, setData] = React.useState<any>(null);
  const [error, setError] = React.useState('');
  const [verify, setVerify] = React.useState<null | { retry?: () => Promise<void> }>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [passkeys, setPasskeys] = React.useState<any[] | null>(null);
  const [setup, setSetup] = React.useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [code, setCode] = React.useState('');
  const [codeError, setCodeError] = React.useState('');
  const bind = React.useRef('');

  const load = React.useCallback(async () => {
    const res = await adminRequest('/admin/me/security').catch(() => null);
    const body = res ? await readJson(res) : {};
    if (!res?.ok) { setError(body.error || 'Your security settings could not be loaded.'); return; }
    setData(body); setError('');
  }, []);
  const passkeyCall = React.useCallback(async (path: string, init: RequestInit = {}, retry = true): Promise<Response> => {
    if (!bind.current) {
      const res = await adminRequest('/admin/bind-token', { method: 'POST' });
      const body = await readJson(res);
      if (!res.ok || !body.bind_token) throw new Error('Passkey management is not available right now.');
      bind.current = body.bind_token;
    }
    const res = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers || {}), Authorization: `Bearer ${bind.current}` } });
    if (res.status === 401 && retry) { bind.current = ''; return passkeyCall(path, init, false); }
    return res;
  }, []);
  const loadPasskeys = React.useCallback(async () => {
    try { const res = await passkeyCall('/api/passkey/admin/list'); setPasskeys(res.ok ? await res.json() : []); } catch { setPasskeys([]); }
  }, [passkeyCall]);
  React.useEffect(() => { void load(); void loadPasskeys(); }, [load, loadPasskeys]);

  /** Runs a change; when the session isn't trusted it opens "Verify it's you", then repeats the change. */
  const guarded = (key: string, task: () => Promise<Response | void>, done?: (res: Response, body: any) => Promise<void> | void) => {
    const run = async () => {
      setBusy(key);
      try {
        const res = await task();
        if (!res) return;
        const body = await readJson(res);
        if (isReauthRequired(res.status, body)) { setVerify({ retry: run }); return; }
        if (!res.ok) throw new Error(body.error || body.message || 'The change could not be saved.');
        await done?.(res, body);
      } catch (e: any) {
        if (e?.name !== 'NotAllowedError') toast(e.message || 'The change could not be saved.', 'error');
      } finally { setBusy(null); }
    };
    if (!busy) void run();
  };
  const mfa = (path: string, body: object = {}) => adminRequest('/v2/mfa/admin/' + path, { method: 'POST', body: JSON.stringify(body) });

  const addPasskey = () => guarded('passkey', async () => {
    const res = await passkeyCall('/api/passkey/generate-registration-options', { method: 'POST' });
    if (!res.ok) return res;
    const options = await res.json();
    const attestation = await startRegistration({ optionsJSON: options });
    return passkeyCall('/api/passkey/verify-registration', { method: 'POST', body: JSON.stringify(attestation) });
  }, async () => { toast('Passkey created'); await loadPasskeys(); await load(); });
  const removePasskey = async (item: any) => {
    if (!await askConfirm('You can no longer sign in with this passkey.', { title: `Delete “${item.name}”?`, confirmLabel: 'Delete passkey', tone: 'danger' })) return;
    guarded('passkey-' + item.id, () => passkeyCall(`/api/passkey/admin/${item.id}`, { method: 'DELETE' }), async () => { toast('Passkey deleted'); await loadPasskeys(); await load(); });
  };
  const startAuthenticator = () => guarded('authenticator', () => mfa('authenticator/start'), (_res, body) => { setSetup(body); setCode(''); setCodeError(''); });
  const confirmAuthenticator = async () => {
    if (busy) return;
    setBusy('confirm'); setCodeError('');
    try {
      const res = await mfa('authenticator/confirm', { code: code.replace(/\D/g, '') });
      const body = await readJson(res);
      if (!res.ok) { setCodeError(body.message || body.error || 'Enter the current code from your authenticator app.'); setCode(''); return; }
      setSetup(null); toast('Authenticator app saved. It is now required after your administrator password.'); await load();
    } finally { setBusy(null); }
  };
  const removeAuthenticator = async () => {
    if (!await askConfirm('Signing in with the administrator password will no longer ask for a code from this app.', { title: 'Remove authenticator app?', confirmLabel: 'Remove', tone: 'danger' })) return;
    guarded('remove', () => mfa('authenticator/remove'), async () => { toast('Authenticator app removed'); await load(); });
  };
  const signOutSession = (id: string) => guarded('s-' + id, () => adminRequest(`/admin/me/sessions/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: '{}' }), async () => { toast('Session signed out'); await load(); });
  const signOutOthers = () => guarded('others', () => adminRequest('/admin/me/sessions/revoke-others', { method: 'POST', body: '{}' }), async (_r, b) => { toast(`${b.revoked} other session(s) signed out`); await load(); });

  if (error) return <section className="settings-card p-6"><p className="field-error" role="alert">{error}</p>
    <p className="mt-2 text-sm text-[var(--text-secondary)]">Sign in to the dashboard with your administrator password or passkey to manage these settings.</p></section>;
  if (!data) return <p role="status">Loading…</p>;
  const trust = data.trust;
  return (
    <div className="space-y-6">
      <header className="settings-card p-6">
        <h1 className="text-2xl font-bold">My sign-in & security</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">How you sign in as the administrator. Changes ask you to verify it’s you first.</p>
        <p className="mt-3 inline-flex items-center gap-2 text-sm">{trust.trusted
          ? <><ShieldCheck size={16} className="text-[var(--success)]" aria-hidden="true" />Verified for about {Math.max(1, Math.round(trust.expires_in / 60))} more minute{Math.round(trust.expires_in / 60) === 1 ? '' : 's'}</>
          : <><ShieldAlert size={16} aria-hidden="true" />Not recently verified · <button type="button" className="text-link" onClick={() => setVerify({})}>Verify it’s you</button></>}</p>
      </header>

      <section className="settings-card" aria-labelledby="adm-steps">
        <div className="ua-card-head"><h2 id="adm-steps">Sign-in methods</h2><p>A passkey alone signs you in. With an authenticator app set up, the administrator password also needs a code.</p></div>
        <div className="ua-row ua-row--static">
          <span className="ua-row-icon" aria-hidden="true"><KeyRound size={20} /></span><span className="ua-row-label">Password</span>
          <span className="ua-row-value">Set by the deployment secret ADMIN_PASSWORD. Change it with Wrangler, not here.</span>
        </div>
        <div className="ua-row ua-row--static">
          <span className="ua-row-icon" aria-hidden="true"><Smartphone size={20} /></span><span className="ua-row-label">Authenticator app</span>
          <span className="ua-row-value">{!data.mfa_available ? 'Not available: 2-Step Verification is not configured on this deployment.'
            : data.authenticator.configured ? <><span className="chip-soft" data-tone="success">On</span>Added {fmt(data.authenticator.added_at)}</> : <span className="chip-soft">Not set up</span>}</span>
          {data.mfa_available && <span className="ua-row-actions">
            {data.authenticator.configured && <button type="button" className="ui-button-secondary" disabled={!!busy} onClick={() => void removeAuthenticator()}>Remove</button>}
            <button type="button" className="ui-button-secondary" disabled={!!busy} aria-busy={busy === 'authenticator'} onClick={startAuthenticator}>{data.authenticator.configured ? 'Change' : 'Set up'}</button>
          </span>}
        </div>
        <div className="ua-row ua-row--static">
          <span className="ua-row-icon" aria-hidden="true"><Fingerprint size={20} /></span><span className="ua-row-label">Passkeys</span>
          <span className="ua-row-value">{passkeys === null ? 'Loading…' : passkeys.length ? `${passkeys.length} passkey${passkeys.length === 1 ? '' : 's'}` : <span className="chip-soft">None yet</span>}</span>
          <span className="ua-row-actions"><button type="button" className="ui-button-primary inline-flex items-center gap-2" disabled={!!busy} aria-busy={busy === 'passkey'} onClick={addPasskey}><Plus size={16} aria-hidden="true" />Create a passkey</button></span>
        </div>
        {(passkeys || []).map((p) => <div key={p.id} className="ua-row ua-row--static" style={{ paddingInlineStart: 64 }}>
          <span className="ua-row-label">{p.name}</span><span className="ua-row-value">Created {fmt(p.created_at)}</span>
          <span className="ua-row-actions"><button type="button" className="ui-icon-button" aria-label={`Delete ${p.name}`} disabled={!!busy} onClick={() => void removePasskey(p)}><Trash2 size={16} aria-hidden="true" /></button></span>
        </div>)}
        {data.email && <div className="ua-card-foot">Security alerts go to {data.email}.</div>}
      </section>

      <section className="settings-card" aria-labelledby="adm-sessions">
        <div className="ua-card-head ua-card-head--row"><div><h2 id="adm-sessions">Administrator sessions</h2><p>Dashboard sign-ins that are still active.</p></div>
          {data.sessions.length > 1 && <button type="button" className="ui-button-secondary" disabled={!!busy} onClick={signOutOthers}>Sign out other sessions</button>}</div>
        {data.sessions.map((s: any) => <div key={s.id} className="ua-row ua-row--static">
          <span className="ua-row-icon" aria-hidden="true"><LaptopMinimal size={20} /></span><span className="ua-row-label">{s.device}</span>
          <span className="ua-row-value">{s.current ? <span className="chip-soft" data-tone="success">This session</span> : `Signed in ${fmt(s.created_at)}`}</span>
          {!s.current && <span className="ua-row-actions"><button type="button" className="ui-button-secondary" disabled={!!busy} onClick={() => signOutSession(s.id)}>Sign out</button></span>}
        </div>)}
      </section>

      <section className="settings-card" aria-labelledby="adm-activity">
        <div className="ua-card-head"><h2 id="adm-activity">Recent activity</h2></div>
        {!data.activity.length ? <p className="ua-empty">No recent sign-in activity.</p> : data.activity.map((a: any, i: number) => <div key={i} className="ua-row ua-row--static">
          <span className="ua-row-icon" data-tone={a.success ? undefined : 'danger'} aria-hidden="true">{a.success ? <ShieldCheck size={18} /> : <ShieldAlert size={18} />}</span>
          <span className="ua-row-label">{a.event.replaceAll('_', ' ')}</span><span className="ua-row-value">{fmt(a.at)}{a.device ? ` · ${a.device}` : ''}</span>
        </div>)}
      </section>

      <Modal open={!!verify} title="Verify it’s you" onClose={() => setVerify(null)}>
        {verify && <VerifyPanel api="/admin/verify" request={adminRequester} onCancel={() => setVerify(null)}
          intro={<p className="verify-copy">To change how you sign in as the administrator, first verify it’s you.</p>}
          onVerified={() => { const retry = verify.retry; setVerify(null); void load(); if (retry) void retry(); }} />}
      </Modal>

      <Modal open={!!setup} title={data.authenticator.configured ? 'Change authenticator app' : 'Set up authenticator app'} onClose={() => setSetup(null)}
        footer={<><button type="button" className="ui-button-secondary" onClick={() => setSetup(null)}>Cancel</button>
          <button type="button" className="ui-button-primary" disabled={code.replace(/\D/g, '').length !== 6 || busy === 'confirm'} onClick={() => void confirmAuthenticator()}>Verify</button></>}>
        {setup && <form className="tsv-setup" onSubmit={(e) => { e.preventDefault(); void confirmAuthenticator(); }}>
          <ol>
            <li>Add an account in your authenticator app.</li>
            <li>{isSafeOtpAuthUri(setup.otpauth_uri) ? <><a href={setup.otpauth_uri}>Open the setup link</a> or enter this key:</> : 'Enter this key:'}
              <span className="tsv-secret"><code translate="no">{formatTotpSecretForDisplay(setup.secret)}</code></span></li>
            <li>Enter the 6-digit code it shows.</li>
          </ol>
          <p className="verify-alert" data-tone="warning">Keep a passkey as a backup. If you lose the app, recovery needs direct database access.</p>
          <label className="verify-field"><span>Code</span><input autoFocus value={code} onChange={(e) => { setCode(e.target.value); setCodeError(''); }} inputMode="numeric"
            autoComplete="one-time-code" maxLength={6} required aria-invalid={!!codeError} /></label>
          {codeError && <p className="field-error" role="alert">{codeError}</p>}
        </form>}
      </Modal>
    </div>
  );
}

import React from 'react';
import { Link } from 'react-router-dom';
import { Check, Copy, Fingerprint, KeyRound, Mail, ShieldAlert, ShieldCheck, Smartphone } from 'lucide-react';
import { Modal, askConfirm, toast } from './ui';
import { goVerify, isReauthRequired, userRequester } from './SecurityVerify';
import { formatTotpSecretForDisplay, isSafeOtpAuthUri } from './mfaClient';

// 2-Step Verification, Google Account style: one list of second steps with their status, a recommendation to set
// up more than one, and an On/Off switch that needs at least one configured step. Every change needs a trusted
// session; when the server answers reauth_required the page opens "Verify it's you" and comes back here.

type Status = {
  enabled: boolean; enabled_at: number | null; authenticator: boolean; authenticator_added_at: number | null;
  email_otp: boolean; passkey: boolean; passkey_pref: boolean; email_available: boolean; passkeys_registered: number;
  recovery_remaining: number; configured: number;
};

class ActionError extends Error {}

async function call(path: string, body?: object) {
  const res = await userRequester('/v2/mfa/' + path, body === undefined ? { method: 'GET' } : { method: 'POST', body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (isReauthRequired(res.status, data)) { goVerify(); throw new ActionError(''); }
  if (!res.ok || data.ok === false) throw new ActionError(data.message || data.error || 'Something went wrong. Try again.');
  return data;
}

const dateOf = (s: number | null) => s ? new Date(s * 1000).toLocaleDateString('en', { dateStyle: 'medium' }) : null;

export function TwoStepSettings() {
  const [status, setStatus] = React.useState<Status | null>(null);
  const [loadError, setLoadError] = React.useState('');
  const [busy, setBusy] = React.useState<string | null>(null);
  const [codes, setCodes] = React.useState<string[] | null>(null);
  const [setup, setSetup] = React.useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [setupCode, setSetupCode] = React.useState('');
  const [setupError, setSetupError] = React.useState('');

  const load = React.useCallback(async () => {
    try { setStatus(await call('status')); setLoadError(''); }
    catch (e: any) { setLoadError(e.message || 'Your 2-Step Verification settings could not be loaded.'); }
  }, []);
  React.useEffect(() => { void load(); }, [load]);

  const act = async (key: string, task: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try { await task(); } catch (e: any) { if (e.message) toast(e.message, 'error'); } finally { setBusy(null); }
  };

  if (loadError) return <section className="settings-card ua-card"><p className="ua-empty" role="alert">{loadError}</p></section>;
  if (!status) return <div className="ua-stack" role="status" aria-label="Loading"><div className="ua-skel ua-skel--card" /><div className="ua-skel ua-skel--card" /></div>;

  const available = 2 + (status.email_available ? 1 : 0); // passkey, authenticator, email codes (with a verified email)
  const missing = [
    !status.passkey && 'a passkey',
    !status.authenticator && 'an authenticator app',
    status.email_available && !status.email_otp && 'email codes',
  ].filter(Boolean) as string[];

  const turnOn = () => act('enable', async () => {
    const data = await call('enable', {});
    await load();
    toast('2-Step Verification is on. Other devices were signed out.');
    if (data.recovery_codes?.length) setCodes(data.recovery_codes);
  });
  const turnOff = () => act('disable', async () => {
    if (!await askConfirm('Your account will be protected by your password or sign-in method only. Your second steps stay set up so you can turn it back on later. Backup codes are deleted.',
      { title: 'Turn off 2-Step Verification?', confirmLabel: 'Turn off', tone: 'danger' })) return;
    await call('disable', {});
    await load();
    toast('2-Step Verification is off.');
  });
  const startSetup = () => act('authenticator', async () => {
    const data = await call('authenticator/start', {});
    setSetup(data); setSetupCode(''); setSetupError('');
  });
  const confirmSetup = () => act('confirm', async () => {
    setSetupError('');
    try { await call('authenticator/confirm', { code: setupCode.replace(/\D/g, '') }); }
    catch (e: any) { setSetupError(e.message); setSetupCode(''); return; }
    const replaced = status.authenticator;
    setSetup(null);
    await load();
    toast(replaced ? 'Authenticator app changed. The old app no longer works.' : 'Authenticator app added.');
  });
  const removeAuthenticator = () => act('remove', async () => {
    if (!await askConfirm('Codes from this app will no longer work.', { title: 'Remove authenticator app?', confirmLabel: 'Remove', tone: 'danger' })) return;
    await call('authenticator/remove', {});
    await load();
    toast('Authenticator app removed.');
  });
  const setMethod = (changes: { email_otp?: boolean; passkey?: boolean }) => act(Object.keys(changes)[0], async () => {
    await call('methods', changes);
    await load();
  });
  const newCodes = () => act('codes', async () => {
    if (!await askConfirm('Your current backup codes stop working. Save the new codes somewhere safe.', { title: 'Get new backup codes?', confirmLabel: 'Get new codes' })) return;
    const data = await call('recovery-codes/regenerate', {});
    setCodes(data.recovery_codes || []);
    await load();
  });

  return <>
    <section className="settings-card ua-card tsv-hero" aria-labelledby="tsv-title">
      <div className="tsv-hero-body">
        <span className="ua-tile-icon" data-tone={status.enabled ? 'success' : 'warning'} aria-hidden="true">{status.enabled ? <ShieldCheck size={22} /> : <ShieldAlert size={22} />}</span>
        <div>
          <h2 id="tsv-title">{status.enabled ? '2-Step Verification is on' : 'Turn on 2-Step Verification'}</h2>
          <p>{status.enabled
            ? `Since ${dateOf(status.enabled_at) || 'recently'}. When you sign in on a new device you’ll be asked for a second step.`
            : 'Prevent hackers from accessing your account with an additional layer of security. Set up at least one second step below, then turn it on.'} <a href="/user/docs/en#two-step">Learn more</a></p>
        </div>
      </div>
      <div className="tsv-hero-actions">
        {status.enabled
          ? <button type="button" className="ui-button-secondary" disabled={!!busy} aria-busy={busy === 'disable'} onClick={() => void turnOff()}>Turn off 2-Step Verification</button>
          : <button type="button" className="ui-button-primary" disabled={!!busy || status.configured === 0} aria-busy={busy === 'enable'} onClick={() => void turnOn()}>Turn on 2-Step Verification</button>}
        {!status.enabled && status.configured === 0 && <span className="tsv-hint">Add a second step first.</span>}
      </div>
    </section>

    {missing.length > 0 && status.configured > 0 && (
      <p className="verify-alert" data-tone="warning" role="note">
        You have {status.configured} of {available} second steps. We recommend also adding {missing.join(' and ')}, so you can still sign in if you lose one.
      </p>
    )}

    <section className="settings-card ua-card" aria-labelledby="tsv-steps">
      <div className="ua-card-head"><h2 id="tsv-steps">Second steps</h2>
        <p>Make sure you can access your account by keeping this information up to date and adding more sign-in options.</p></div>

      <div className="ua-row ua-row--static">
        <span className="ua-row-icon" aria-hidden="true"><Fingerprint size={20} /></span>
        <span className="ua-row-label">Passkeys and security keys</span>
        <span className="ua-row-value">{status.passkeys_registered
          ? <><StepState on={status.passkey} />{status.passkeys_registered} passkey{status.passkeys_registered === 1 ? '' : 's'}{!status.passkey_pref ? ' · not used as a second step' : ''}</>
          : <StepState on={false} label="Not set up" />}</span>
        <span className="ua-row-actions">
          {status.passkeys_registered > 0 && <label className="tsv-switch">
            <span className="sr-only">Use passkeys as a second step</span>
            <input type="checkbox" role="switch" checked={status.passkey_pref} disabled={!!busy} aria-busy={busy === 'passkey'}
              onChange={(e) => void setMethod({ passkey: e.target.checked })} /></label>}
          <Link className="ui-button-secondary" to="../passkeys" relative="path">{status.passkeys_registered ? 'Manage' : 'Add passkey'}</Link>
        </span>
      </div>

      <div className="ua-row ua-row--static">
        <span className="ua-row-icon" aria-hidden="true"><Smartphone size={20} /></span>
        <span className="ua-row-label">Authenticator app</span>
        <span className="ua-row-value">{status.authenticator
          ? <><StepState on />{status.authenticator_added_at ? `Added ${dateOf(status.authenticator_added_at)}` : 'Set up'}</>
          : <StepState on={false} label="Not set up" />}</span>
        <span className="ua-row-actions">
          {status.authenticator && <button type="button" className="ui-button-secondary" disabled={!!busy} aria-busy={busy === 'remove'} onClick={() => void removeAuthenticator()}>Remove</button>}
          <button type="button" className="ui-button-secondary" disabled={!!busy} aria-busy={busy === 'authenticator'} onClick={() => void startSetup()}>{status.authenticator ? 'Change' : 'Set up'}</button>
        </span>
      </div>

      <div className="ua-row ua-row--static">
        <span className="ua-row-icon" aria-hidden="true"><Mail size={20} /></span>
        <span className="ua-row-label">Email codes</span>
        <span className="ua-row-value">{!status.email_available
          ? <StepState on={false} label="Verify your email first" />
          : <><StepState on={status.email_otp} label={status.email_otp ? 'On' : 'Off'} />Less secure than a passkey or app</>}</span>
        <span className="ua-row-actions">
          {status.email_available
            ? <label className="tsv-switch"><span className="sr-only">Use email codes as a second step</span>
              <input type="checkbox" role="switch" checked={status.email_otp} disabled={!!busy} aria-busy={busy === 'email_otp'}
                onChange={(e) => void setMethod({ email_otp: e.target.checked })} /></label>
            : <Link className="ui-button-secondary" to="../../personal-info/email" relative="path">Verify email</Link>}
        </span>
      </div>

      <div className="ua-row ua-row--static">
        <span className="ua-row-icon" aria-hidden="true"><KeyRound size={20} /></span>
        <span className="ua-row-label">Backup codes</span>
        <span className="ua-row-value">{status.recovery_remaining
          ? <><StepState on={status.recovery_remaining >= 3} label={`${status.recovery_remaining} left`} />One-time codes for when your other steps aren’t available</>
          : status.enabled ? <StepState on={false} label="None left" /> : 'Created when you turn on 2-Step Verification'}</span>
        <span className="ua-row-actions">
          {(status.enabled || status.recovery_remaining > 0) && <button type="button" className="ui-button-secondary" disabled={!!busy} aria-busy={busy === 'codes'} onClick={() => void newCodes()}>Get new codes</button>}
        </span>
      </div>
      <div className="ua-card-foot">Changes to these settings may ask you to verify it’s you. We email you about every change.</div>
    </section>

    <Modal open={!!setup} title={status.authenticator ? 'Change authenticator app' : 'Set up authenticator app'} onClose={() => setSetup(null)}
      footer={<><button type="button" className="ui-button-secondary" onClick={() => setSetup(null)}>Cancel</button>
        <button type="button" className="ui-button-primary" disabled={setupCode.replace(/\D/g, '').length !== 6 || busy === 'confirm'} aria-busy={busy === 'confirm'} onClick={() => void confirmSetup()}>Verify</button></>}>
      {setup && <form className="tsv-setup" onSubmit={(e) => { e.preventDefault(); void confirmSetup(); }}>
        <ol>
          <li>Open an authenticator app, such as Google Authenticator, Microsoft Authenticator or 1Password, and add an account.</li>
          <li>{isSafeOtpAuthUri(setup.otpauth_uri) ? <>On this device, <a href={setup.otpauth_uri}>open the setup link</a>, or enter this key:</> : 'Enter this key:'}
            <SecretKey value={formatTotpSecretForDisplay(setup.secret)} /></li>
          <li>Enter the 6-digit code the app shows.</li>
        </ol>
        {status.authenticator && <p className="verify-alert" data-tone="warning">Your current authenticator app stops working once the new one is verified.</p>}
        <label className="verify-field"><span>Code</span>
          <input autoFocus value={setupCode} onChange={(e) => { setSetupCode(e.target.value); setSetupError(''); }} inputMode="numeric" autoComplete="one-time-code"
            maxLength={6} pattern="\d{6}" required aria-invalid={!!setupError} aria-describedby="tsv-setup-error" /></label>
        <p id="tsv-setup-error" className="field-error" role="alert">{setupError}</p>
      </form>}
    </Modal>

    <Modal open={!!codes} title="Your backup codes" onClose={() => setCodes(null)}
      footer={<button type="button" className="ui-button-primary" onClick={() => setCodes(null)}>I saved my codes</button>}>
      {codes && <div className="tsv-codes">
        <p>Each code can be used once. Keep them somewhere safe, such as a password manager. They are shown only now, and any earlier codes no longer work.</p>
        <ul translate="no">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
        <button type="button" className="ui-button-secondary inline-flex items-center gap-2" onClick={() => {
          void navigator.clipboard?.writeText(codes.join('\n')).then(() => toast('Backup codes copied')).catch(() => toast('Copy failed. Select the codes instead.', 'error'));
        }}><Copy size={16} aria-hidden="true" />Copy codes</button>
      </div>}
    </Modal>
  </>;
}

function StepState({ on, label }: { on: boolean; label?: string }) {
  return <span className="chip-soft" data-tone={on ? 'success' : undefined}>{on && <Check size={12} aria-hidden="true" />}{label || (on ? 'On' : 'Off')}</span>;
}

function SecretKey({ value }: { value: string }) {
  return <span className="tsv-secret"><code translate="no">{value}</code>
    <button type="button" className="ui-icon-button" aria-label="Copy key" onClick={() => {
      void navigator.clipboard?.writeText(value.replace(/\s/g, '')).then(() => toast('Key copied')).catch(() => null);
    }}><Copy size={16} aria-hidden="true" /></button></span>;
}

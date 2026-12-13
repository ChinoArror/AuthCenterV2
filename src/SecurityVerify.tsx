import React from 'react';
import { startAuthentication } from '@simplewebauthn/browser';
import { ChevronRight, Fingerprint, KeyRound, Mail, ShieldCheck, Smartphone } from 'lucide-react';

// "Verify it's you": the re-verification step before sensitive changes, plus the conditional human check.
//
// The server decides whether the current session is trusted (a recent, strong enough sign-in or check for the
// account's current risk) and which methods it accepts. The risk level itself is never sent to the browser.

export type Requester = (path: string, init?: RequestInit) => Promise<Response>;

export const userRequester: Requester = (path, init = {}) => {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  return fetch(path, { ...init, headers, credentials: 'include', cache: 'no-store' });
};

export type TrustState = {
  trusted: boolean; expires_in: number; methods: string[]; strong_required: boolean;
  restriction?: string; email_hint?: string | null; name?: string;
};

export function isReauthRequired(status: number, data: any) {
  return status === 403 && data?.code === 'reauth_required';
}

/** /user/N/verify?continue=<current page> for the account shown in this tab. Null outside the user area. */
export function userVerifyPath(continueTo = window.location.pathname + window.location.search) {
  const match = /^\/user\/(\d{1,6})(?:\/|$)/.exec(window.location.pathname);
  if (!match) return null;
  return `/user/${match[1]}/verify?` + new URLSearchParams({ continue: continueTo });
}

/** Opens the verify page for this tab's account and returns true, or returns false when not in the user area. */
export function goVerify(continueTo?: string) {
  const path = userVerifyPath(continueTo);
  if (!path) return false;
  window.history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
  return true;
}

/** A continue target may only be a page of the same account in the user area. */
export function safeContinue(raw: string | null, index: number) {
  const base = `/user/${index}`;
  if (!raw || !raw.startsWith(base) || raw.startsWith('//') || /[\\\s]/.test(raw)) return base + '/security';
  const next = raw.slice(base.length);
  if (next && !next.startsWith('/') && !next.startsWith('?')) return base + '/security';
  if (next.startsWith('/verify')) return base + '/security';
  return raw;
}

const LABELS: Record<string, { title: string; hint: string; icon: React.ComponentType<{ size?: number }> }> = {
  passkey: { title: 'Use your passkey', hint: 'Fingerprint, face, screen lock or security key', icon: Fingerprint },
  totp: { title: 'Get a code from your authenticator app', hint: 'Enter the 6-digit code the app shows', icon: Smartphone },
  password: { title: 'Enter your password', hint: 'The password you use for this account', icon: KeyRound },
  email: { title: 'Get a code by email', hint: '', icon: Mail },
};

const errorText = (data: any, fallback: string) => (typeof data?.error === 'string' && data.error) || (typeof data?.message === 'string' && data.message) || fallback;

/**
 * Lets the person prove who they are with any method the server offers for this session.
 * `api` is '/api/user/verify' for accounts or '/admin/verify' for the administrator.
 */
export function VerifyPanel({ api, request, onVerified, onCancel, intro, stateQuery = '' }: {
  api: string; request: Requester; onVerified: () => void; onCancel?: () => void; intro?: React.ReactNode;
  /** Added to the status request only, for example '?purpose=second_factor'. */
  stateQuery?: string;
}) {
  const [state, setState] = React.useState<TrustState | null>(null);
  const [loadError, setLoadError] = React.useState('');
  const [method, setMethod] = React.useState<string | null>(null);
  const [value, setValue] = React.useState('');
  const [sent, setSent] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    request(api + stateQuery).then(async (res) => {
      const data = await res.json().catch(() => ({}));
      if (cancelled) return;
      if (!res.ok) { setLoadError(errorText(data, 'Your account could not be checked. Refresh the page to try again.')); return; }
      setState(data);
      const first = (data.methods || [])[0] || null;
      if ((data.methods || []).length === 1) setMethod(first);
    }).catch(() => { if (!cancelled) setLoadError('Your account could not be checked. Check your connection and try again.'); });
    return () => { cancelled = true; };
  }, [api, request, stateQuery]);

  React.useEffect(() => { if (method && method !== 'passkey') inputRef.current?.focus(); }, [method, sent]);

  const post = async (path: string, body: object) => {
    const res = await request(api + path, { method: 'POST', body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(errorText(data, 'That didn’t work. Try again.'));
    return data;
  };
  const run = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await task(); } catch (e: any) {
      setError(e?.name === 'NotAllowedError' ? 'The passkey request was cancelled or timed out.' : e?.message || 'That didn’t work. Try again.');
      setValue('');
    } finally { setBusy(false); }
  };
  const verify = () => run(async () => {
    if (method === 'passkey') {
      const options = await post('/passkey/options', {});
      const response = await startAuthentication({ optionsJSON: options });
      await post('/passkey', { response });
    } else if (method === 'password') await post('/password', { password: value });
    else await post('/' + method, { code: value.replace(/\D/g, '') });
    onVerified();
  });
  const sendCode = () => run(async () => {
    const data = await post('/email/send', {});
    setSent(true);
    if (data.email_hint) setState((s) => s ? { ...s, email_hint: data.email_hint } : s);
  });

  if (loadError) return <p className="field-error" role="alert">{loadError}</p>;
  if (!state) return <div className="ua-skeleton-rows" role="status" aria-label="Loading"><span /><span /></div>;
  if (state.restriction === 'sensitive' || state.restriction === 'all') {
    return <div className="verify-panel"><p className="verify-alert" data-tone="danger" role="alert">Security changes are paused to protect your account. Contact support if you need help.</p>
      {onCancel && <div className="verify-actions"><button type="button" className="ui-button-secondary" onClick={onCancel}>Back</button></div>}</div>;
  }
  if (state.trusted) {
    return <div className="verify-panel"><p className="verify-alert" data-tone="success"><ShieldCheck size={18} aria-hidden="true" /> You recently verified it’s you.</p>
      <div className="verify-actions"><button type="button" className="ui-button-primary" onClick={onVerified}>Continue</button></div></div>;
  }
  if (!state.methods.length) {
    return <div className="verify-panel"><p className="verify-alert" data-tone="danger" role="alert">
      {state.strong_required ? 'For your security, this change needs a passkey or an authenticator app, and none is set up. Contact support for help.'
        : 'There is no way to verify it’s you on this account yet. Add a password or verify your email first, or contact support.'}</p>
      {onCancel && <div className="verify-actions"><button type="button" className="ui-button-secondary" onClick={onCancel}>Back</button></div>}</div>;
  }

  const current = method ? LABELS[method] : null;
  return (
    <div className="verify-panel">
      {intro}
      {state.strong_required && <p className="verify-alert" data-tone="warning">For your security, use a passkey or your authenticator app this time.</p>}
      {!method ? (
        <ul className="verify-methods" aria-label="Choose how to verify">
          {state.methods.map((m) => {
            const item = LABELS[m];
            if (!item) return null;
            return <li key={m}><button type="button" onClick={() => { setMethod(m); setValue(''); setError(''); setSent(false); }}>
              <span className="verify-method-icon" aria-hidden="true"><item.icon size={20} /></span>
              <span className="verify-method-copy"><strong>{item.title}</strong><span>{m === 'email' ? `We’ll send it to ${state.email_hint || 'your verified email'}` : item.hint}</span></span>
              <ChevronRight size={18} aria-hidden="true" />
            </button></li>;
          })}
        </ul>
      ) : (
        <form className="verify-form" onSubmit={(e) => { e.preventDefault(); if (method === 'email' && !sent) void sendCode(); else void verify(); }}>
          <h3 className="verify-form-title">{current?.title}</h3>
          {method === 'passkey' && <p className="verify-copy">When you continue, your device asks for your fingerprint, face, screen lock or security key.</p>}
          {method === 'email' && !sent && <p className="verify-copy">We’ll send a 6-digit code to {state.email_hint || 'your verified email'}. It expires in 10 minutes.</p>}
          {method === 'email' && sent && <p className="verify-copy">Enter the code sent to {state.email_hint || 'your email'}.</p>}
          {(method === 'totp' || method === 'password' || (method === 'email' && sent)) && (
            <label className="verify-field"><span>{method === 'password' ? 'Password' : 'Enter code'}</span>
              <input ref={inputRef} value={value} onChange={(e) => { setValue(e.target.value); setError(''); }} required
                type={method === 'password' ? 'password' : 'text'} autoComplete={method === 'password' ? 'current-password' : 'one-time-code'}
                inputMode={method === 'password' ? undefined : 'numeric'} maxLength={method === 'password' ? 256 : 6}
                pattern={method === 'password' ? undefined : '\\d{6}'} aria-invalid={!!error} aria-describedby="verify-error" />
            </label>
          )}
          <p id="verify-error" className="field-error" role="alert" aria-live="polite">{error}</p>
          <div className="verify-actions">
            {state.methods.length > 1 && <button type="button" className="ui-button-ghost" onClick={() => { setMethod(null); setError(''); setValue(''); setSent(false); }}>Try another way</button>}
            {state.methods.length <= 1 && onCancel && <button type="button" className="ui-button-ghost" onClick={onCancel}>Cancel</button>}
            {method === 'email' && sent && <button type="button" className="ui-button-secondary" disabled={busy} onClick={() => void sendCode()}>Resend</button>}
            <button className="ui-button-primary" disabled={busy || ((method === 'totp' || (method === 'email' && sent)) && value.replace(/\D/g, '').length !== 6) || (method === 'password' && !value)} aria-busy={busy}>
              {busy ? 'Checking…' : method === 'email' && !sent ? 'Send code' : method === 'passkey' ? 'Continue' : 'Next'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

// ---- Conditional human verification ------------------------------------------------------------------------------
// Hidden by default. When the server answers human_verification_required, the auth frame swaps the form for a separate
// "Confirm you're human" step, then the request is repeated with the Turnstile token.

type HumanRequest = { siteKey: string; message: string; resolve: (token: string | null) => void };
let humanHost: ((request: HumanRequest | null) => void) | null = null;

export function askHuman(siteKey: string, message: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (!humanHost) { resolve(null); return; }
    humanHost({ siteKey, message, resolve });
  });
}

export function useHumanCheckHost() {
  const [request, setRequest] = React.useState<HumanRequest | null>(null);
  React.useEffect(() => {
    humanHost = setRequest;
    return () => { if (humanHost === setRequest) humanHost = null; };
  }, []);
  const finish = (token: string | null) => { request?.resolve(token); setRequest(null); };
  return { request, finish };
}

export function TurnstileWidget({ siteKey, onToken }: { siteKey: string; onToken: (token: string) => void }) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const onTokenRef = React.useRef(onToken);
  React.useEffect(() => { onTokenRef.current = onToken; }, [onToken]);
  React.useEffect(() => {
    if (!siteKey || !ref.current) return;
    let widget: string | null = null;
    const render = () => {
      const turnstile = (window as any).turnstile;
      if (!turnstile || !ref.current || widget) return;
      widget = turnstile.render(ref.current, {
        sitekey: siteKey, language: 'en', callback: (token: string) => onTokenRef.current(token), 'expired-callback': () => onTokenRef.current(''),
      });
    };
    let script = document.querySelector('script[data-turnstile-script="1"]') as HTMLScriptElement | null;
    if (!script) {
      script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true; script.defer = true; script.dataset.turnstileScript = '1';
      document.head.appendChild(script);
    }
    if ((window as any).turnstile) render();
    script.addEventListener('load', render);
    return () => {
      script?.removeEventListener('load', render);
      if (widget) (window as any).turnstile?.remove?.(widget);
    };
  }, [siteKey]);
  return <div className="flex min-h-[70px] justify-center"><div ref={ref} /></div>;
}

export function HumanCheckStep({ request, onDone }: { request: HumanRequest; onDone: (token: string | null) => void }) {
  return (
    <div className="human-step" role="group" aria-labelledby="human-title">
      <h2 id="human-title" className="human-step-title">Confirm you’re human</h2>
      <p className="human-step-copy">{request.message && !/^Confirm you/.test(request.message) ? request.message + ' ' : ''}
        We noticed unusual activity, such as many attempts from your network. Complete this quick check to continue.</p>
      {request.siteKey
        ? <TurnstileWidget siteKey={request.siteKey} onToken={(token) => { if (token) onDone(token); }} />
        : <div className="space-y-3"><p className="verify-alert" data-tone="warning">Human verification is not configured on this server.</p>
          <button type="button" className="ui-button-primary w-full" onClick={() => onDone('unconfigured')}>Continue</button></div>}
      <button type="button" className="ui-button-ghost w-full" onClick={() => onDone(null)}>Back</button>
    </div>
  );
}

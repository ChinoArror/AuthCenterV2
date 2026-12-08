import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { VerifyPanel, type Requester } from '../SecurityVerify';
import { adminRequest } from '../adminSessionClient';
import { billingOrigin } from '../billingLink';

const adminRequester: Requester = (path, init = {}) => adminRequest(path, init);

/**
 * Standalone "Verify it's you" for the administrator, opened by Billing (popup) when a change needs a recent sign-in.
 * On success it tells the opener and closes; opened directly it returns to the Billing page it was given (Billing or
 * Auth Center origins only) or to the console.
 */
export default function AdminVerifyPage() {
  const [done, setDone] = React.useState(false);
  const target = React.useMemo(() => {
    const value = new URLSearchParams(location.search).get('continue') || '';
    if (value === 'close') return 'close';
    try { const url = new URL(value); return [billingOrigin(), location.origin].includes(url.origin) ? url.href : '/dash'; } catch { return '/dash'; }
  }, []);
  const finish = () => {
    setDone(true);
    if (window.opener) {
      window.opener.postMessage({ type: 'aryuki-admin-verified' }, billingOrigin());
      window.setTimeout(() => window.close(), 600);
    } else if (target !== 'close') location.assign(target);
  };
  return (
    <main className="ua-stack verify-page" style={{ maxWidth: 520, margin: '48px auto', padding: '0 16px' }}>
      <section className="settings-card ua-card verify-card" aria-labelledby="verify-title">
        <div className="verify-head">
          <span className="ui-logo-badge h-11 w-11" aria-hidden="true"><ShieldCheck className="h-5 w-5" /></span>
          <h1 id="verify-title">Verify it’s you</h1>
          <p>A change in Aryuki Billing needs a recent sign-in. Verify with your password, passkey or authenticator; Billing continues the change afterwards.</p>
        </div>
        {done ? <p className="verify-alert" data-tone="success" role="status">Verified. You can return to Billing.</p>
          : <VerifyPanel api="/admin/verify" request={adminRequester} onVerified={finish} onCancel={() => (window.opener ? window.close() : location.assign('/dash'))} />}
      </section>
    </main>
  );
}

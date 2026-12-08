import React from 'react';
import { Link } from 'react-router-dom';
import { Lock, ShoppingBag } from 'lucide-react';
import { billingUrl } from './billingLink';
import { SupportContact } from './SupportContact';

const copy: Record<string, { title: string; body: (app: string) => string }> = {
  purchase_required: { title: 'Buy this App to open it', body: (app) => `${app} is sold as a one-time purchase. After you buy it, it opens with this account.` },
  subscription_required: { title: 'A plan is needed for this App', body: (app) => `${app} needs an active plan. Choose a plan, then open the App again.` },
  invitation_only: { title: 'This App is invitation only', body: (app) => `${app} is available to invited accounts. Ask the administrator for access.` },
  restricted: { title: 'App access is on hold for this account', body: () => 'An administrator has paused App access for this account while it is reviewed. You can still manage your account.' },
  not_allowed: { title: 'This account can’t open this App', body: (app) => `${app} isn’t available to this account.` },
};

/** Where Auth Center sends someone an App refused: why, what to do next, and who to contact. */
export default function AppAccessPage() {
  const params = new URLSearchParams(location.search);
  const reason = copy[params.get('reason') || ''] ? params.get('reason')! : 'not_allowed';
  const appId = (params.get('app') || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 100);
  const name = (params.get('name') || appId || 'This App').slice(0, 120);
  const buy = reason === 'purchase_required' || reason === 'subscription_required';
  return (
    <main className="ac-auth-page" style={{ maxWidth: 520, margin: '48px auto', padding: '0 16px' }}>
      <section className="settings-card ua-card" aria-labelledby="access-title" style={{ padding: 24 }}>
        <span className="ui-logo-badge h-11 w-11" aria-hidden="true">{buy ? <ShoppingBag className="h-5 w-5" /> : <Lock className="h-5 w-5" />}</span>
        <h1 id="access-title" style={{ fontSize: 22, margin: '12px 0 6px' }}>{copy[reason].title}</h1>
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{copy[reason].body(name)}</p>
        <div className="flex flex-wrap gap-2" style={{ marginTop: 16 }}>
          {buy && <a className="ui-button-primary" href={billingUrl('/store' + (appId ? '?app=' + encodeURIComponent(appId) : ''))}>{reason === 'purchase_required' ? `Buy ${name}` : 'See plans'}</a>}
          <Link className="ui-button-secondary" to="/accounts/choose">Use another account</Link>
          <Link className="ui-button-ghost" to="/user">Go to your account</Link>
        </div>
        {!buy && <SupportContact />}
      </section>
    </main>
  );
}

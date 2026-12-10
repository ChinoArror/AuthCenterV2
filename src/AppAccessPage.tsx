import React from 'react';
import { Link } from 'react-router-dom';
import { Lock, ShoppingBag } from 'lucide-react';
import { billingUrl } from './billingLink';
import { SupportContact } from './SupportContact';
import { AccessChecking, GiftCelebration, GiftWaiting, type WaitPhase } from './GiftArrival';
import { useThemeMode } from './theme';

/** The page frame: the person's theme and the shared button styles, with the card centred on the screen. */
function Frame({ children }: { children: React.ReactNode }) {
  const { theme } = useThemeMode();
  return <div data-theme={theme} className="dashboard-theme ga-frame bg-[var(--bg)] text-[var(--text-primary)]">{children}</div>;
}

const copy: Record<string, { title: string; body: (app: string) => string }> = {
  purchase_required: { title: 'Buy this App to open it', body: (app) => `${app} is sold as a one-time purchase. After you buy it, it opens with this account.` },
  subscription_required: { title: 'A plan is needed for this App', body: (app) => `${app} needs an active plan. Choose a plan, then open the App again.` },
  invitation_only: { title: 'This App is invitation only', body: (app) => `${app} is available to invited accounts. Ask the administrator for access.` },
  restricted: { title: 'App access is on hold for this account', body: () => 'An administrator has paused App access for this account while it is reviewed. You can still manage your account.' },
  not_allowed: { title: 'This account can’t open this App', body: (app) => `${app} isn’t available to this account.` },
};

// Asking again while a gift is on its way: soon at first, then every 15 seconds, for up to 10 minutes; paused while the
// tab is hidden. The server decides who is asking from the session; the page only says which App.
const delays = [1500, 2500, 3500, 5000, 7000, 10000];
const nextDelay = (attempt: number) => delays[attempt] ?? 15000;
const giveUpAfter = 10 * 60 * 1000;
type Status = 'checking' | 'none' | 'pending' | 'arrived' | 'celebrate' | 'slow';

/** Only the same authorize request may be continued (the server checks access again when it is opened). */
function safeContinue(value: string | null) {
  if (!value || value.length > 2048 || !value.startsWith('/v2/auth/authorize?') || /[\\\u0000-\u001f]/.test(value)) return null;
  return value;
}

async function fetchStatus(appId: string): Promise<{ state: string; gift?: boolean } | null> {
  const response = await fetch('/v2/auth/app-access-status?app=' + encodeURIComponent(appId), { credentials: 'include', cache: 'no-store' }).catch(() => null);
  return response?.ok ? response.json().catch(() => null) : null;
}

/** Where Auth Center sends someone an App refused: why, what to do next, and who to contact; or a gift on its way. */
export default function AppAccessPage() {
  const params = new URLSearchParams(location.search);
  const reason = copy[params.get('reason') || ''] ? params.get('reason')! : 'not_allowed';
  const appId = (params.get('app') || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 100);
  const name = (params.get('name') || appId || 'This App').slice(0, 120);
  const resume = safeContinue(params.get('continue'));
  const openHref = resume ?? '/user';
  const buyHref = billingUrl('/store' + (appId ? '?app=' + encodeURIComponent(appId) : ''));
  const watchGift = reason === 'purchase_required' && !!appId;
  const [status, setStatus] = React.useState<Status>(watchGift ? 'checking' : 'none');
  const [elapsed, setElapsed] = React.useState(0);
  const [round, setRound] = React.useState(0);

  React.useEffect(() => {
    if (!watchGift) return;
    let stopped = false;
    let timer = 0;
    let attempt = 0;
    let waiting = false;
    const started = Date.now();
    const tick = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    const check = async () => {
      if (stopped) return;
      if (document.hidden) return; // resumes on visibilitychange
      const result = await fetchStatus(appId);
      if (stopped) return;
      if (result?.state === 'ready') {
        if (waiting || result.gift) {
          // Finish the steps, then celebrate.
          setStatus('arrived');
          timer = window.setTimeout(() => !stopped && setStatus('celebrate'), 900);
        } else if (resume) {
          location.replace(resume); // Access without a gift (for example bought in another tab): just open the App.
        } else setStatus('none');
        return;
      }
      if (result?.state === 'pending' || (waiting && !result)) {
        waiting = true;
        setStatus('pending');
        if (Date.now() - started > giveUpAfter) { setStatus('slow'); return; }
        timer = window.setTimeout(check, nextDelay(attempt++));
        return;
      }
      setStatus('none');
    };
    const onVisible = () => { if (!document.hidden && !stopped) { clearTimeout(timer); void check(); } };
    document.addEventListener('visibilitychange', onVisible);
    void check();
    return () => { stopped = true; clearTimeout(timer); clearInterval(tick); document.removeEventListener('visibilitychange', onVisible); };
  }, [watchGift, appId, resume, round]);

  if (status === 'checking') return <Frame><main className="ga-page"><AccessChecking /></main></Frame>;
  if (status === 'celebrate') return <Frame><main className="ga-page"><GiftCelebration appName={name} openHref={openHref} /></main></Frame>;
  if (status === 'pending' || status === 'arrived' || status === 'slow') {
    const phase: WaitPhase = status === 'arrived' ? 'arrived' : status === 'slow' ? 'slow' : 'adding';
    return <Frame><main className="ga-page"><GiftWaiting appName={name} phase={phase} elapsed={elapsed} buyHref={buyHref} onRetry={() => { setStatus('pending'); setElapsed(0); setRound((value) => value + 1); }} /></main></Frame>;
  }

  const buy = reason === 'purchase_required' || reason === 'subscription_required';
  return (
    <Frame><main className="ac-auth-page ga-page" style={{ maxWidth: 520 }}>
      <section className="settings-card ua-card" aria-labelledby="access-title" style={{ padding: 24 }}>
        <span className="ui-logo-badge h-11 w-11" aria-hidden="true">{buy ? <ShoppingBag className="h-5 w-5" /> : <Lock className="h-5 w-5" />}</span>
        <h1 id="access-title" style={{ fontSize: 22, margin: '12px 0 6px' }}>{copy[reason].title}</h1>
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{copy[reason].body(name)} <a href={reason === 'subscription_required' ? 'https://billing.aryuki.com/user/docs/en/payments.html#subscribe' : reason === 'purchase_required' ? 'https://billing.aryuki.com/user/docs/en/payments.html#buy' : '/user/docs/en#app-access'}>Learn more</a></p>
        <div className="flex flex-wrap gap-2" style={{ marginTop: 16 }}>
          {buy && <a className="ui-button-primary" href={buyHref}>{reason === 'purchase_required' ? `Buy ${name}` : 'See plans'}</a>}
          <Link className="ui-button-secondary" to="/accounts/choose">Use another account</Link>
          <Link className="ui-button-ghost" to="/user">Go to your account</Link>
        </div>
        {!buy && <SupportContact />}
      </section>
    </main></Frame>
  );
}

import React from 'react';
import { ChevronRight, LogOut, Shield, UserPlus } from 'lucide-react';
import { useThemeMode } from './theme';
import { Avatar, toast } from './ui';

type Account = { account_id: string; index: number; name: string; username: string; email: string | null; avatar_url: string | null; active: boolean };

const errors: Record<string, string> = {
  account_not_available: 'That account is no longer signed in on this device. Choose another account or sign in again.',
  sign_out_link_expired: 'That sign-out link has expired. Choose what to do below.',
};

// The chooser resumes only an Auth Center authorize request; anything else falls back to the account page.
function continueTarget(raw: string | null) {
  return raw && (raw.startsWith('/v2/auth/authorize?') || raw.startsWith('/oauth/authorize?')) && !raw.includes('prompt=') ? raw : null;
}

/** Picking an account always takes an explicit click; signed-out accounts are not listed and nothing is pre-selected. */

/** "Choose an account" page used by prompt=select_account and the avatar menu. */
export default function AccountChooser() {
  const { theme } = useThemeMode();
  const params = new URLSearchParams(location.search);
  const next = continueTarget(params.get('continue'));
  const [accounts, setAccounts] = React.useState<Account[] | null>(null);
  const [busy, setBusy] = React.useState('');
  const problem = errors[params.get('error') || ''];

  React.useEffect(() => {
    fetch('/api/accounts', { credentials: 'include' }).then((r) => r.json()).then((d) => setAccounts(d.accounts || [])).catch(() => setAccounts([]));
  }, []);

  const choose = async (account: Account) => {
    if (busy) return;
    setBusy(account.account_id);
    try {
      const res = await fetch('/api/accounts/switch', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ index: account.index }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'This account could not be selected.');
      location.assign(next || `/user/${account.index}`);
    } catch (error: any) {
      toast(error.message, 'error');
      setBusy('');
    }
  };
  const addHref = '/accounts/add' + (next ? '?' + new URLSearchParams({ continue: next }) : '');

  return (
    <div data-theme={theme} className="dashboard-theme grid min-h-dvh place-items-center bg-[var(--bg)] p-4 text-[var(--text-primary)]">
      <main className="settings-card w-full max-w-md" aria-labelledby="chooser-title">
        <div className="grid justify-items-center gap-2 px-6 pb-4 pt-7 text-center">
          <span className="ui-logo-badge h-11 w-11" aria-hidden="true"><Shield className="h-5 w-5" /></span>
          <h1 id="chooser-title" className="text-xl font-semibold">Choose an account</h1>
          <p className="text-sm text-[var(--text-secondary)]">{next ? 'to continue to the App' : 'to use with Aryuki services'}</p>
        </div>
        {problem && <p className="field-error" role="alert" style={{ margin: '0 20px 12px' }}>{problem}</p>}
        <div className="menu-section" style={{ padding: 8 }}>
          {accounts === null && <p className="notice-empty" role="status">Loading accounts…</p>}
          {accounts?.length === 0 && <p className="notice-empty">No accounts are signed in on this device.</p>}
          {accounts?.map((account) => (
            <button key={account.account_id} type="button" className="menu-item account-row" style={{ minHeight: 60 }} disabled={!!busy} aria-busy={busy === account.account_id}
              onClick={() => void choose(account)}>
              <Avatar src={account.avatar_url} label={account.name} size={40} />
              <span className="account-row-copy"><strong>{account.name}</strong><span>{account.email || '@' + account.username}</span></span>
              {account.active ? <span className="active-badge">Default</span> : <ChevronRight size={18} aria-hidden="true" style={{ marginInlineStart: 'auto' }} />}
            </button>
          ))}
          <a className="menu-item" href={addHref} style={{ minHeight: 56 }}><UserPlus size={20} aria-hidden="true" /> Use another account</a>
        </div>
        {!!accounts?.length && (
          <div className="settings-card-foot" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="ui-button-ghost inline-flex items-center gap-2" onClick={async () => {
              await fetch('/api/accounts/sign-out-all', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' });
              location.assign('/login');
            }}><LogOut size={15} aria-hidden="true" /> Sign out of all accounts</button>
          </div>
        )}
      </main>
    </div>
  );
}

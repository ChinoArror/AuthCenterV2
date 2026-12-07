import React, { useId, useState } from 'react';
import { Check, LogOut, Menu, Plus, Shield, UserRound, Users, X } from 'lucide-react';
import { AccountNotices } from './AccountNotices';
import { ThemeToggle, type ThemeMode } from './theme';
import { Avatar, initialsOf, toast } from './ui';
import { activateAccount, afterSignOut, fetchAccounts, signOutAccount, signOutAllAccounts, type SignedInAccount } from './accountRouting';

export type AccountLink = { label: string; href: string };

// Keeps the section when moving between accounts (/user/0/security -> /user/2/security), like Google's /u/N/.
function accountPath(index: number) {
  const rest = location.pathname.match(/^\/user\/\d+(\/.*)?$/)?.[1] || '';
  return `/user/${index}${rest}`;
}

/**
 * Avatar button with the account popover. For end users it lists every account signed in on this browser
 * (validated by the server), lets them switch without a password, add another account, or sign out of one or all.
 * With accountIndex (pages under /user/N) the menu describes that tab's account and signs out that account only.
 */
export function AccountMenu({ name, subtitle, avatarUrl, links, theme, onTheme, onSignOut, email, multiAccount = false, accountIndex }: {
  name: string; subtitle: string; avatarUrl?: string | null; links: AccountLink[]; email?: string | null;
  theme: ThemeMode; onTheme: (theme: ThemeMode) => void; onSignOut: () => void; multiAccount?: boolean; accountIndex?: number;
}) {
  const id = useId();
  const [imageFailed, setImageFailed] = useState(false);
  const [accounts, setAccounts] = useState<SignedInAccount[]>([]);
  const [busy, setBusy] = useState(false);
  const initials = initialsOf(name);
  const self = accountIndex !== undefined ? accounts.find((a) => a.index === accountIndex) : accounts.find((a) => a.active);
  const others = accounts.filter((a) => a !== self);

  const load = React.useCallback(async () => {
    if (!multiAccount) return;
    const list = await fetchAccounts().catch(() => null);
    if (list) setAccounts(list.accounts);
  }, [multiAccount]);
  React.useEffect(() => { void load(); }, [load]);

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await work(); } catch (error: any) { toast(error.message || 'Something went wrong. Try again.', 'error'); setBusy(false); void load(); }
  };
  const switchTo = (account: SignedInAccount) => run(async () => {
    await activateAccount(account.index);
    toast(`Switched to ${account.name}`);
    if (accountIndex !== undefined || location.pathname.startsWith('/user')) location.assign(accountPath(account.index));
    else location.reload();
  });
  const signOutThis = () => run(async () => {
    if (!multiAccount || !self) { onSignOut(); return; }
    const data = await signOutAccount(self.index);
    afterSignOut(data.remaining);
  });
  const signOutAll = () => run(async () => {
    await signOutAllAccounts();
    location.assign('/login');
  });
  const manageHref = self ? `/user/${self.index}` : '/user';

  return <>
    <button type="button" className="ui-icon-button ac-avatar" popoverTarget={id} onClick={() => void load()}>
      <span className="sr-only">{name ? `Account menu, ${name}` : 'Account menu'}</span>
      {avatarUrl && !imageFailed
        ? <img src={avatarUrl} alt="" width={40} height={40} onError={() => setImageFailed(true)} />
        : initials ? <span aria-hidden="true">{initials}</span> : <UserRound size={20} aria-hidden="true" />}
    </button>
    <section popover="auto" id={id} className="menu-popover ac-account-popup" aria-label="Aryuki accounts">
      <div className="account-hero">
        <Avatar src={avatarUrl || self?.avatar_url} label={name} size={64} />
        <h2>{name || 'Aryuki account'}</h2>
        {(email || self?.email) && <p>{email || self?.email}</p>}
        <p>{subtitle}</p>
        {multiAccount && <a className="ui-button-secondary account-manage" href={manageHref}>Manage your Aryuki account</a>}
      </div>

      {multiAccount && (
        <div className="menu-section" aria-label="Accounts on this device">
          <p className="menu-label">Accounts</p>
          {self && (
            <div className="menu-item account-row" aria-current="true" style={{ cursor: 'default' }}>
              <Avatar src={self.avatar_url || avatarUrl} label={self.name} />
              <span className="account-row-copy"><strong>{self.name}</strong><span>{self.email || self.username}</span></span>
              <span className="active-badge"><Check size={12} aria-hidden="true" /> {accountIndex !== undefined ? 'Current' : 'Active'}</span>
            </div>
          )}
          {others.map((account) => (
            <button key={account.account_id} type="button" className="menu-item account-row" disabled={busy} onClick={() => void switchTo(account)}>
              <Avatar src={account.avatar_url} label={account.name} />
              <span className="account-row-copy"><strong>{account.name}</strong><span>{account.email || account.username}{account.active ? ' · Default' : ''}</span></span>
              <span className="sr-only">Switch to this account</span>
            </button>
          ))}
          {accounts.length < 5
            ? <a className="menu-item" href={'/accounts/add?' + new URLSearchParams({ continue: '/user' })}><Plus size={18} aria-hidden="true" /> Add another account</a>
            : <p className="menu-label">Up to 5 accounts can be signed in at once.</p>}
          {accounts.length > 1 && <a className="menu-item" href="/accounts/choose"><Users size={18} aria-hidden="true" /> Choose an account</a>}
        </div>
      )}

      <nav className="menu-section" aria-label="Account actions">
        {links.map((link) => <a key={link.href} href={link.href} className="menu-item">{link.label}</a>)}
      </nav>
      <div className="menu-section"><ThemeToggle theme={theme} onChange={onTheme} /></div>
      <div className="menu-section">
        <button type="button" className="menu-item" disabled={busy} onClick={() => void signOutThis()}>
          <LogOut size={18} aria-hidden="true" /> {others.length ? 'Sign out of this account' : 'Sign out'}
        </button>
        {others.length > 0 && (
          <button type="button" className="menu-item menu-item--danger" disabled={busy} onClick={() => void signOutAll()}>
            <LogOut size={18} aria-hidden="true" /> Sign out of all accounts
          </button>
        )}
      </div>
    </section>
  </>;
}

/**
 * Global top bar shared by the admin and user workspaces: notifications and the account avatar always sit in the
 * top-right corner. On small screens it also shows the product name and, when a sidebar exists, a menu button.
 */
export function AppTopBar({ menu, account }: {
  menu?: { open: boolean; onToggle: () => void; controls: string };
  account: React.ComponentProps<typeof AccountMenu>;
}) {
  return (
    <header className="ac-topbar">
      {menu && (
        <button type="button" className="ui-icon-button md:hidden" aria-controls={menu.controls} aria-expanded={menu.open}
          aria-label={menu.open ? 'Close navigation' : 'Open navigation'} onClick={menu.onToggle}>
          {menu.open ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
        </button>
      )}
      <a href="/" className={`ac-topbar-brand ${menu ? 'ac-mobile-only' : ''}`}>
        <span className="ui-logo-badge h-9 w-9" aria-hidden="true"><Shield className="h-4 w-4" /></span>
        <span className="truncate">Auth Center</span>
      </a>
      <div className="ac-topbar-actions">
        <AccountNotices />
        <AccountMenu {...account} />
      </div>
    </header>
  );
}

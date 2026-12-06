import React, { useId, useState } from 'react';
import { Check, LogOut, Menu, Plus, Shield, UserRound, Users, X } from 'lucide-react';
import { AccountNotices } from './AccountNotices';
import { ThemeToggle, type ThemeMode } from './theme';
import { Avatar, initialsOf, toast } from './ui';

export type AccountLink = { label: string; href: string };
type SignedInAccount = { account_id: string; name: string; username: string; email: string | null; avatar_url: string | null; active: boolean };

async function postJson(path: string, body: unknown = {}) {
  const res = await fetch(path, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'The request could not be completed.');
  return data;
}

// After the active account changes, a page addressed to the previous account (/user/<uuid>) must not keep showing it.
function reloadForAccount(uuid?: string) {
  if (uuid && /^\/(user\/|[0-9a-f-]{36})/i.test(location.pathname)) location.assign('/user/' + encodeURIComponent(uuid));
  else location.reload();
}

/**
 * Avatar button with the account popover. For end users it lists every account signed in on this device
 * (validated by the server), lets them switch without a password, add another account, or sign out of one or all.
 */
export function AccountMenu({ name, subtitle, avatarUrl, links, theme, onTheme, onSignOut, email, multiAccount = false }: {
  name: string; subtitle: string; avatarUrl?: string | null; links: AccountLink[]; email?: string | null;
  theme: ThemeMode; onTheme: (theme: ThemeMode) => void; onSignOut: () => void; multiAccount?: boolean;
}) {
  const id = useId();
  const [imageFailed, setImageFailed] = useState(false);
  const [accounts, setAccounts] = useState<SignedInAccount[]>([]);
  const [busy, setBusy] = useState(false);
  const initials = initialsOf(name);
  const others = accounts.filter((a) => !a.active);
  const active = accounts.find((a) => a.active);

  const load = React.useCallback(async () => {
    if (!multiAccount) return;
    const res = await fetch('/api/accounts', { credentials: 'include' }).catch(() => null);
    const data = res?.ok ? await res.json().catch(() => null) : null;
    if (Array.isArray(data?.accounts)) setAccounts(data.accounts);
  }, [multiAccount]);
  React.useEffect(() => { void load(); }, [load]);

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await work(); } catch (error: any) { toast(error.message || 'Something went wrong. Try again.', 'error'); setBusy(false); }
  };
  const switchTo = (account: SignedInAccount) => run(async () => {
    const data = await postJson('/api/accounts/switch', { account_id: account.account_id });
    toast(`Switched to ${account.name}`);
    reloadForAccount(data.uuid);
  });
  const signOutThis = () => run(async () => {
    if (!multiAccount || !active) { onSignOut(); return; }
    const data = await postJson('/api/accounts/sign-out');
    if (data.active_account_id) location.assign('/account/security'); else location.assign('/login');
  });
  const signOutAll = () => run(async () => {
    await postJson('/api/accounts/sign-out-all');
    location.assign('/login');
  });

  return <>
    <button type="button" className="ui-icon-button ac-avatar" popoverTarget={id} aria-label={name ? `Account menu, ${name}` : 'Account menu'} onClick={() => void load()}>
      {avatarUrl && !imageFailed
        ? <img src={avatarUrl} alt="" width={40} height={40} onError={() => setImageFailed(true)} />
        : initials ? <span aria-hidden="true">{initials}</span> : <UserRound size={20} aria-hidden="true" />}
    </button>
    <section popover="auto" id={id} className="menu-popover ac-account-popup" aria-label="Aryuki accounts">
      <div className="account-hero">
        <Avatar src={avatarUrl || active?.avatar_url} label={name} size={64} />
        <h2>{name || 'Aryuki account'}</h2>
        {(email || active?.email) && <p>{email || active?.email}</p>}
        <p>{subtitle}</p>
        {multiAccount && <a className="ui-button-secondary account-manage" href="/account/security">Manage your Aryuki account</a>}
      </div>

      {multiAccount && (
        <div className="menu-section" aria-label="Accounts on this device">
          <p className="menu-label">Accounts</p>
          {active && (
            <div className="menu-item account-row" aria-current="true" style={{ cursor: 'default' }}>
              <Avatar src={active.avatar_url || avatarUrl} label={active.name} />
              <span className="account-row-copy"><strong>{active.name}</strong><span>{active.email || active.username}</span></span>
              <span className="active-badge"><Check size={12} aria-hidden="true" /> Active</span>
            </div>
          )}
          {others.map((account) => (
            <button key={account.account_id} type="button" className="menu-item account-row" disabled={busy} onClick={() => void switchTo(account)}>
              <Avatar src={account.avatar_url} label={account.name} />
              <span className="account-row-copy"><strong>{account.name}</strong><span>{account.email || account.username}</span></span>
              <span className="visually-hidden">Switch to this account</span>
            </button>
          ))}
          <a className="menu-item" href="/accounts/add"><Plus size={18} aria-hidden="true" /> Add another account</a>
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

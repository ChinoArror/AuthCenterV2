import React, { useId, useState } from 'react';
import { LogOut, Menu, Shield, UserRound, X } from 'lucide-react';
import { AccountNotices } from './AccountNotices';
import { ThemeToggle, type ThemeMode } from './theme';

export type AccountLink = { label: string; href: string };

function initialsOf(label: string) {
  const words = label.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  return [words[0], words.length > 1 ? words.at(-1) : null].filter(Boolean)
    .map(word => Array.from(word!)[0].toLocaleUpperCase()).join('');
}

/** Avatar button with an account popover: identity, account links, theme and sign-out. */
export function AccountMenu({ name, subtitle, avatarUrl, links, theme, onTheme, onSignOut }: {
  name: string; subtitle: string; avatarUrl?: string | null; links: AccountLink[];
  theme: ThemeMode; onTheme: (theme: ThemeMode) => void; onSignOut: () => void;
}) {
  const id = useId();
  const [imageFailed, setImageFailed] = useState(false);
  const initials = initialsOf(name);
  return <>
    <button type="button" className="ui-icon-button ac-avatar" popoverTarget={id} aria-label={name ? `Account menu, ${name}` : 'Account menu'}>
      {avatarUrl && !imageFailed
        ? <img src={avatarUrl} alt="" width={40} height={40} onError={() => setImageFailed(true)} />
        : initials ? <span aria-hidden="true">{initials}</span> : <UserRound size={20} aria-hidden="true" />}
    </button>
    <section popover="auto" id={id} className="ac-notice-popup ac-account-popup" aria-label="Aryuki account">
      <div>
        <h2 className="text-lg font-semibold">{name || 'Aryuki account'}</h2>
        <p className="text-sm text-[var(--text-secondary)]">{subtitle}</p>
      </div>
      <nav aria-label="Account actions" className="grid">
        {links.map(link => <a key={link.href} href={link.href} className="ac-account-link">{link.label}</a>)}
      </nav>
      <ThemeToggle theme={theme} onChange={onTheme} />
      <button type="button" className="ui-button-secondary inline-flex items-center justify-center gap-2" onClick={onSignOut}>
        <LogOut className="h-4 w-4" aria-hidden="true" /> Sign out
      </button>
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

import React from 'react';
import { AlertCircle, Check, ChevronDown, X } from 'lucide-react';
import { askConfirm } from '../ui';

// AuthCenter admin console primitives. Same class vocabulary and behaviour as the Billing console
// (styles/aryuki-ui.css), so both administration surfaces look and work alike.

export function PageHeader({ title, description, children }: { title: string; description?: React.ReactNode; children?: React.ReactNode }) {
  return <header className="page-head">
    <div className="page-head-copy"><h1>{title}</h1>{description && <p>{description}</p>}</div>
    {children && <div className="page-head-actions">{children}</div>}
  </header>;
}

const statusMap: Record<string, [string, string]> = {
  active: ['Active', 'success'], paused: ['Paused', 'warning'], disabled: ['Disabled', 'neutral'], pending: ['Pending', 'warning'], deleted: ['Deleted', 'neutral'],
  v2: ['V2', 'accent'], legacy: ['Legacy', 'neutral'], enabled: ['Enabled', 'success'], verified: ['Verified', 'success'], unverified: ['Not verified', 'warning'],
  admin: ['Administrator', 'accent'], user: ['User', 'neutral'], beta: ['Beta', 'info'], low: ['Low', 'success'], elevated: ['Elevated', 'warning'], high: ['High', 'danger'],
  revoked: ['Revoked', 'danger'], expired: ['Expired', 'neutral'], used: ['Used', 'neutral'],
};
export function StatusBadge({ status, label }: { status?: string | null; label?: string }) {
  const key = String(status ?? '').toLowerCase();
  const [text, tone] = statusMap[key] ?? [key ? key.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()) : '—', 'neutral'];
  return <span className="badge badge-dot" data-tone={tone}>{label ?? text}</span>;
}

export function EmptyState({ icon: Icon, title, description, children }: { icon?: React.ComponentType<{ size?: number }>; title: string; description?: string; children?: React.ReactNode }) {
  return <div className="empty">
    {Icon && <span className="empty-icon" aria-hidden="true"><Icon size={22} /></span>}
    <h3>{title}</h3>{description && <p>{description}</p>}
    {children && <div className="row">{children}</div>}
  </div>;
}

export function Skeleton({ rows = 4, height = 40 }: { rows?: number; height?: number }) {
  return <div className="stack-sm" role="status" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <span key={i} className="skeleton" style={{ height, opacity: 1 - i * 0.15 }} />)}<span className="sr-only">Loading…</span></div>;
}

/** Label + control + guidance + inline error. The render prop receives ids for aria wiring. */
export function Field({ label, hint, error, required, optional, children }: {
  label: string; hint?: React.ReactNode; error?: string; required?: boolean; optional?: boolean;
  children: (ids: { id: string; describedBy?: string; invalid: boolean }) => React.ReactNode;
}) {
  const id = React.useId();
  const describedBy = [hint ? id + '-hint' : '', error ? id + '-error' : ''].filter(Boolean).join(' ') || undefined;
  return <div className="field">
    <label className="field-label" htmlFor={id + '-control'}><span>{label}</span>{required ? <span className="field-tag">Required</span> : optional ? <span className="field-tag">Optional</span> : null}</label>
    {children({ id: id + '-control', describedBy, invalid: Boolean(error) })}
    {hint && <span id={id + '-hint'} className="field-hint">{hint}</span>}
    {error && <span id={id + '-error'} className="field-error" role="alert"><AlertCircle size={14} aria-hidden="true" style={{ marginTop: 2, flex: 'none' }} />{error}</span>}
  </div>;
}

/** Side sheet for create/edit/detail tasks (modal dialog: focus trap, Escape, inert page, focus restore). */
export function Sheet({ open, title, description, size = 'md', dirty, busy, onClose, children, footer, tabs }: {
  open: boolean; title: string; description?: React.ReactNode; size?: 'md' | 'lg'; dirty?: boolean; busy?: boolean; onClose: () => void;
  children: React.ReactNode; footer?: React.ReactNode; tabs?: React.ReactNode;
}) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const opener = React.useRef<HTMLElement | null>(null);
  const titleId = React.useId();
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      opener.current = document.activeElement as HTMLElement | null;
      el.showModal();
      requestAnimationFrame(() => el.querySelector<HTMLElement>('[autofocus], .drawer-body input:not([type=hidden]):not([disabled]), .drawer-body select, .drawer-body textarea, .drawer-body button')?.focus());
    } else if (!open && el.open) el.close();
  }, [open]);
  const requestClose = async () => {
    if (busy) return;
    if (dirty && !await askConfirm('Your changes in this panel have not been saved.', { title: 'Discard changes?', confirmLabel: 'Discard', tone: 'danger' })) return;
    onClose();
  };
  return <dialog ref={ref} className="drawer" data-size={size} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); void requestClose(); }}
    onClose={() => { if (open) onClose(); opener.current?.focus?.(); opener.current = null; }}
    onClick={event => { if (event.target === ref.current) void requestClose(); }}>
    {open && <div className="drawer-card">
      <header className="drawer-head">
        <div style={{ minWidth: 0 }}><h2 id={titleId}>{title}</h2>{description && <p>{description}</p>}</div>
        <button type="button" className="btn btn-icon" aria-label="Close panel" disabled={busy} onClick={() => void requestClose()}><X size={18} aria-hidden="true" /></button>
      </header>
      <div>{tabs}</div>
      <div className="drawer-body">{children}</div>
      {footer ? <footer className="drawer-foot">{footer}</footer> : <div />}
    </div>}
  </dialog>;
}

/** Accessible custom select (button + listbox). Arrow keys, Home/End, Enter, Escape and type-ahead. */
export function Select<T extends string | number>({ value, onChange, options, label, id, invalid, describedBy, placeholder = 'Choose…', disabled }: {
  value: T | null; onChange: (value: T) => void; options: Array<{ value: T; label: string; hint?: string; disabled?: boolean }>;
  label: string; id?: string; invalid?: boolean; describedBy?: string; placeholder?: string; disabled?: boolean;
}) {
  const uid = React.useId();
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(-1);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const panel = React.useRef<HTMLDivElement>(null);
  const selected = options.find(option => option.value === value) ?? null;
  const place = React.useCallback(() => {
    const t = trigger.current, p = panel.current;
    if (!t || !p) return;
    const rect = t.getBoundingClientRect();
    p.style.width = Math.max(rect.width, 220) + 'px';
    const below = window.innerHeight - rect.bottom > Math.min(p.scrollHeight, 320) + 12;
    p.style.left = Math.min(Math.max(8, rect.left), document.documentElement.clientWidth - p.offsetWidth - 8) + 'px';
    p.style.top = (below ? rect.bottom + 6 : Math.max(8, rect.top - 6 - Math.min(p.scrollHeight, 320))) + 'px';
  }, []);
  const show = () => {
    if (disabled) return;
    setOpen(true);
    setActive(Math.max(0, options.findIndex(option => option.value === value)));
    requestAnimationFrame(() => { panel.current?.showPopover?.(); place(); });
  };
  const hide = (focus = true) => { setOpen(false); try { panel.current?.hidePopover?.(); } catch { /* hidden */ } if (focus) trigger.current?.focus(); };
  React.useEffect(() => {
    if (!open) return;
    window.addEventListener('scroll', place, true); window.addEventListener('resize', place);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  }, [open, place]);
  const move = (delta: number) => {
    let next = active;
    for (let i = 0; i < options.length; i++) { next = (next + delta + options.length) % options.length; if (!options[next].disabled) break; }
    setActive(next);
  };
  const choose = (index: number) => { const option = options[index]; if (!option || option.disabled) return; onChange(option.value); hide(); };
  const onKey = (event: React.KeyboardEvent) => {
    if (!open) { if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); show(); } return; }
    if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
    else if (event.key === 'Home') { event.preventDefault(); setActive(0); }
    else if (event.key === 'End') { event.preventDefault(); setActive(options.length - 1); }
    else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(active); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); hide(); }
    else if (event.key === 'Tab') hide(false);
    else if (event.key.length === 1) { const index = options.findIndex(option => option.label.toLowerCase().startsWith(event.key.toLowerCase())); if (index >= 0) setActive(index); }
  };
  return <div>
    <button id={id} ref={trigger} type="button" className="listbox-trigger" role="combobox" aria-expanded={open} aria-controls={uid} aria-haspopup="listbox"
      aria-activedescendant={open && active >= 0 ? `${uid}-${active}` : undefined} aria-invalid={invalid || undefined} aria-describedby={describedBy}
      aria-label={`${label}, ${selected?.label ?? placeholder}`} data-placeholder={!selected} disabled={disabled} onClick={() => open ? hide() : show()} onKeyDown={onKey}>
      <span className="listbox-value truncate">{selected?.label ?? placeholder}</span><ChevronDown size={16} aria-hidden="true" />
    </button>
    <div id={uid} ref={panel} popover="auto" className="popover listbox-panel" role="listbox" aria-label={label}
      onToggle={event => { if ((event as unknown as ToggleEvent).newState === 'closed') setOpen(false); }}>
      {options.map((option, index) => <div key={String(option.value)} id={`${uid}-${index}`} className="option" role="option" aria-selected={option.value === value}
        aria-disabled={option.disabled || undefined} data-active={index === active} onMouseDown={event => event.preventDefault()} onMouseMove={() => setActive(index)}
        // preventDefault: inside a <label>, the click would otherwise activate the label's control (for example a date field).
        onClick={event => { event.preventDefault(); choose(index); }}>
        <span className="option-copy"><span>{option.label}</span>{option.hint && <small>{option.hint}</small>}</span>
        {option.value === value && <Check className="option-check" size={16} aria-hidden="true" />}
      </div>)}
    </div>
  </div>;
}

export function formatDate(value?: string | number | null, withTime = true) {
  if (value === null || value === undefined || value === '') return '—';
  const date = typeof value === 'number' ? new Date(value > 1e12 ? value : value * 1000) : new Date(/[TZ]/.test(value) ? value : value.replace(' ', 'T') + 'Z');
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en', withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' }).format(date);
}

export function relativeTime(value?: string | number | null) {
  if (value === null || value === undefined || value === '') return '—';
  const date = typeof value === 'number' ? new Date(value > 1e12 ? value : value * 1000) : new Date(/[TZ]/.test(value) ? value : value.replace(' ', 'T') + 'Z');
  const seconds = Math.round((date.getTime() - Date.now()) / 1000);
  if (!Number.isFinite(seconds)) return '—';
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  const abs = Math.abs(seconds);
  if (abs < 60) return rtf.format(seconds, 'second');
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(seconds / 3600), 'hour');
  if (abs < 86400 * 45) return rtf.format(Math.round(seconds / 86400), 'day');
  return formatDate(value, false);
}

export const creationSources: Record<string, string> = { self_registration: 'Self sign-up', register_code: 'Registration code', oauth_google: 'Google sign-up', oauth_github: 'GitHub sign-up', admin: 'Created by an administrator', legacy_import: 'Imported from the legacy system', unrecorded: 'Not recorded' };

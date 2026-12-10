import React from 'react';
import { CheckCircle2, Info, TriangleAlert, X } from 'lucide-react';

// Shared interaction kit for Auth Center (mirrors the Billing kit). Styles live in uikit.css.

/* ---------- Toast: lightweight feedback, about three seconds, announced politely ---------- */
type ToastItem = { id: number; message: string; tone: 'success' | 'error' | 'info' };
let toastItems: ToastItem[] = [];
let toastSeq = 1;
const toastListeners = new Set<() => void>();
const emitToasts = () => toastListeners.forEach((fn) => fn());
export function toast(message: string, tone: ToastItem['tone'] = 'success', ms = 3000) {
  const id = toastSeq++;
  toastItems = [...toastItems, { id, message, tone }].slice(-3);
  emitToasts();
  window.setTimeout(() => dismissToast(id), tone === 'error' ? Math.max(ms, 5000) : ms);
}
/** Error toast, stays at least five seconds. */
toast.error = (message: string) => toast(message, 'error');
export function dismissToast(id: number) { toastItems = toastItems.filter((t) => t.id !== id); emitToasts(); }
export function Toaster() {
  const items = React.useSyncExternalStore((fn) => { toastListeners.add(fn); return () => toastListeners.delete(fn); }, () => toastItems);
  return (<>
    <ConfirmHost />
    <div className="ui-toaster" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className="ui-toast" data-tone={t.tone}>
          {t.tone === 'success' ? <CheckCircle2 size={18} aria-hidden="true" /> : t.tone === 'error' ? <TriangleAlert size={18} aria-hidden="true" /> : <Info size={18} aria-hidden="true" />}
          <span>{t.message}</span>
          <button type="button" className="ui-icon-button" style={{ width: 28, height: 28, color: 'inherit', background: 'transparent' }} aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  </>);
}

/* ---------- Confirm: promise-based replacement for window.confirm, rendered as a Modal ---------- */
// requireText: for the most destructive actions (deleting a user or an App) the confirm button stays disabled until this
// exact text (the username or App ID) is typed.
type ConfirmRequest = { message: string; title: string; confirmLabel: string; tone?: 'danger'; requireText?: string; requireLabel?: string; resolve: (ok: boolean) => void; done?: boolean };
let confirmQueue: ConfirmRequest[] = [];
const confirmListeners = new Set<() => void>();
export function askConfirm(message: string, options: { title?: string; confirmLabel?: string; tone?: 'danger'; requireText?: string; requireLabel?: string } = {}) {
  return new Promise<boolean>((resolve) => {
    confirmQueue = [...confirmQueue, { message, title: options.title || 'Are you sure?', confirmLabel: options.confirmLabel || 'Continue', tone: options.tone,
      requireText: options.requireText, requireLabel: options.requireLabel, resolve }];
    confirmListeners.forEach((fn) => fn());
  });
}
function ConfirmHost() {
  const queue = React.useSyncExternalStore((fn) => { confirmListeners.add(fn); return () => confirmListeners.delete(fn); }, () => confirmQueue);
  const current = queue[0];
  // The request on screen; kept while the dialog closes so Escape or backdrop resolves the right one.
  const shown = React.useRef<ConfirmRequest | undefined>(undefined);
  if (current) shown.current = current;
  const [typed, setTyped] = React.useState('');
  const typedId = React.useId();
  React.useEffect(() => { setTyped(''); }, [current]);
  const locked = Boolean(current?.requireText) && typed.trim() !== current?.requireText;
  const settle = (request: ConfirmRequest | undefined, ok: boolean) => {
    if (!request || request.done) return;
    request.done = true;
    confirmQueue = confirmQueue.filter((item) => item !== request);
    confirmListeners.forEach((fn) => fn());
    request.resolve(ok);
  };
  return (
    <Modal open={!!current} title={current?.title || ''} tone={current?.tone} onClose={() => settle(shown.current, false)} footer={current && <>
      <button type="button" className="ui-button-secondary" onClick={() => settle(current, false)}>Cancel</button>
      <button type="button" autoFocus={!current.requireText} disabled={locked} className={current.tone === 'danger' ? 'ui-button-danger' : 'ui-button-primary'} onClick={() => { if (!locked) settle(current, true); }}>{current.confirmLabel}</button>
    </>}>
      <p>{current?.message}</p>
      {current?.requireText && <div className="ui-typed-confirm" style={{ marginTop: 14 }}>
        <label htmlFor={typedId} style={{ display: 'block', fontSize: 14, marginBottom: 6 }}>{current.requireLabel || 'To confirm, type'} <strong style={{ userSelect: 'all' }}>{current.requireText}</strong></label>
        <input id={typedId} className="ui-input w-full" autoFocus autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !locked) settle(current, true); }} aria-describedby={typedId + '-hint'} />
        <p id={typedId + '-hint'} style={{ fontSize: 12, marginTop: 6, color: 'var(--text-secondary)' }}>The button turns on when the text matches exactly.</p>
      </div>}
    </Modal>
  );
}

/* ---------- Modal and Drawer: dialog.showModal() gives focus trap, Escape, inert background ---------- */
function useModalDialog(open: boolean, onClose: () => void) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const opener = React.useRef<HTMLElement | null>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) { opener.current = document.activeElement as HTMLElement | null; el.showModal(); }
    if (!open && el.open) el.close();
  }, [open]);
  const handlers = {
    onClose: () => { onClose(); opener.current?.focus?.(); opener.current = null; },
    onClick: (event: React.MouseEvent<HTMLDialogElement>) => { if (event.target === ref.current) ref.current?.close(); },
  };
  return { ref, handlers };
}

/** Modal for destructive and important confirmations. */
export function Modal({ open, title, onClose, children, footer, tone }: {
  open: boolean; title: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; tone?: 'danger';
}) {
  const { ref, handlers } = useModalDialog(open, onClose);
  const titleId = React.useId();
  return (
    <dialog ref={ref} className="ui-modal" aria-labelledby={titleId} data-tone={tone} {...handlers}>
      {open && <div className="ui-modal-inner">
        <header className="ui-modal-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="ui-icon-button" aria-label="Close" onClick={() => ref.current?.close()}><X size={18} aria-hidden="true" /></button>
        </header>
        <div className="ui-modal-body">{children}</div>
        {footer && <footer className="ui-modal-foot">{footer}</footer>}
      </div>}
    </dialog>
  );
}

/** Drawer (side sheet) for configuration and secondary workflows. */
export function Drawer({ open, title, onClose, children, footer }: {
  open: boolean; title: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode;
}) {
  const { ref, handlers } = useModalDialog(open, onClose);
  return (
    <dialog ref={ref} className="ui-drawer" aria-label={title} {...handlers}>
      {open && <div className="ui-drawer-inner">
        <header className="ui-drawer-head">
          <h2>{title}</h2>
          <button type="button" className="ui-icon-button" aria-label="Close" onClick={() => ref.current?.close()}><X size={18} aria-hidden="true" /></button>
        </header>
        <div className="ui-drawer-body">{children}</div>
        {footer && <footer className="ui-drawer-foot">{footer}</footer>}
      </div>}
    </dialog>
  );
}

/* ---------- Tooltip: supplementary text only ---------- */
export function Tooltip({ text, children }: { text: string; children: React.ReactNode }) {
  const id = React.useId();
  return <span className="ui-tooltip-anchor" aria-describedby={id}>{children}<span id={id} role="tooltip" className="ui-tooltip">{text}</span></span>;
}

/* ---------- Switch: native checkbox with role="switch" ---------- */
export function Switch({ checked, onChange, label, hint, disabled, busy }: {
  checked: boolean; onChange: (next: boolean) => void; label: string; hint?: string; disabled?: boolean; busy?: boolean;
}) {
  return (
    <label className="settings-row">
      <span className="settings-row-copy">
        <span className="settings-row-title">{label}</span>
        {hint && <span className="settings-row-hint">{hint}</span>}
      </span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled || busy} aria-busy={busy || undefined}
        onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/* ---------- Forms: Enter moves to the next field, the last one submits when valid ---------- */
const fieldSelector = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not(:disabled):not([readonly]):not([tabindex="-1"]), select:not(:disabled)';
export function enterToNext(event: React.KeyboardEvent<HTMLFormElement>) {
  const native = event.nativeEvent as KeyboardEvent;
  if (event.key !== 'Enter' || native.isComposing || native.keyCode === 229 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target as HTMLElement;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
  const form = event.currentTarget;
  const fields = Array.from(form.querySelectorAll<HTMLElement>(fieldSelector)).filter((el) => el.offsetParent !== null);
  const index = fields.indexOf(target);
  if (index < 0) return;
  event.preventDefault();
  if (index < fields.length - 1) fields[index + 1].focus();
  else if (form.reportValidity()) form.requestSubmit();
}

/** Inline validation message tied to a field via aria-describedby. */
export function FieldError({ id, children }: { id: string; children?: React.ReactNode }) {
  if (!children) return null;
  return <p id={id} className="field-error" role="alert"><TriangleAlert size={14} aria-hidden="true" style={{ marginTop: 2 }} />{children}</p>;
}

export function initialsOf(label: string) {
  const words = label.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  return [words[0], words.length > 1 ? words.at(-1) : null].filter(Boolean).map((w) => Array.from(w!)[0].toLocaleUpperCase()).join('');
}

export function Avatar({ src, label, size = 36 }: { src?: string | null; label: string; size?: number }) {
  const [failed, setFailed] = React.useState(false);
  return (
    <span className="avatar" style={{ ['--avatar' as string]: `${size}px` }} aria-hidden="true">
      {src && !failed ? <img src={src} alt="" onError={() => setFailed(true)} /> : initialsOf(label) || '?'}
    </span>
  );
}

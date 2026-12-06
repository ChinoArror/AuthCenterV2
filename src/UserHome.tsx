import React from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Cake, Camera, ChevronRight, Copy, Github, ImagePlus, Mail, Ticket, UserRound, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { API_BASE, formatDateTime, type ActiveUserSession } from './userPortal';
import { openAsAccount } from './accountRouting';
import { goVerify, isReauthRequired, userRequester } from './SecurityVerify';
import { askConfirm, toast } from './ui';
import DatePicker from './DatePicker';

type ModalKind = 'profile' | 'avatarCrop' | 'code' | null;
type OAuthBinding = { provider: 'github' | 'google'; provider_subject: string; provider_email?: string | null; provider_username?: string | null; linked_at: string };

type AvatarEditorState = {
  sourceUrl: string;
  sourceData: string;
  naturalWidth: number;
  naturalHeight: number;
  scale: number;
  offsetX: number;
  offsetY: number;
};

const AVATAR_PREVIEW_SIZE = 240;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-2.5 text-sm font-medium text-[var(--text-primary)]">
      <span className="block">{label}</span>
      {children}
    </label>
  );
}

function Notice({ children, tone = 'normal' }: { children: React.ReactNode; tone?: 'normal' | 'danger' | 'success' }) {
  const color = tone === 'danger' ? 'text-[var(--danger)]' : tone === 'success' ? 'text-[var(--success)]' : 'text-[var(--text-secondary)]';
  return <div className={`rounded-[12px] border border-[var(--border)] bg-[var(--surface-alt)] px-4 py-3 text-sm ${color}`}>{children}</div>;
}

function Modal({ title, children, onClose, wide = false }: { title: string; children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  return createPortal(
    <motion.div
      className="dashboard-theme fixed inset-0 z-[2147483647] flex overscroll-contain bg-[var(--overlay)] p-3 backdrop-blur-sm sm:items-center sm:justify-center sm:p-6"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onTouchMove={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <motion.div
        initial={{ opacity: 0, y: 24, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 18, scale: 0.98 }}
        className={`ui-auth-card ui-modal-scroll mt-auto max-h-[92dvh] w-full overflow-y-auto overflow-x-hidden overscroll-contain p-5 sm:mt-0 sm:p-6 ${wide ? 'max-w-[980px]' : 'max-w-[520px]'}`}
        onTouchMove={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
      >
        <div className="mb-6 flex items-center justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--text-tertiary)]">Account Center</p>
            <h2 className="mt-2 text-2xl font-bold text-[var(--text-primary)]">{title}</h2>
          </div>
          <button type="button" onClick={onClose} className="ui-icon-button shrink-0" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>
        {children}
      </motion.div>
    </motion.div>,
    document.body,
  );
}

function AvatarAdjustRow({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  const clamp = (next: number) => Math.min(max, Math.max(min, Number(next.toFixed(2))));

  return (
    <Field label={label}>
      <div className="flex items-center gap-2">
        <button type="button" className="ui-icon-button h-10 w-10 shrink-0" onClick={() => onChange(clamp(value - step))} aria-label={`Decrease ${label}`}>
          -
        </button>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
          className="min-w-0 flex-1"
        />
        <button type="button" className="ui-icon-button h-10 w-10 shrink-0" onClick={() => onChange(clamp(value + step))} aria-label={`Increase ${label}`}>
          +
        </button>
      </div>
    </Field>
  );
}

function readFileAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Unable to read image file'));
    reader.readAsDataURL(file);
  });
}

async function imageUrlToDataUrl(url: string) {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error('Unable to load avatar');
  const blob = await res.blob();
  return readFileAsDataUrl(new File([blob], 'avatar', { type: blob.type || 'image/png' }));
}

function loadImage(source: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Unable to read avatar image'));
    image.src = source;
  });
}

async function cropAvatarToDataUrl(editor: AvatarEditorState) {
  const image = await loadImage(editor.sourceData || editor.sourceUrl);
  const canvas = document.createElement('canvas');
  const size = 512;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to crop avatar');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, size, size);
  const previewSize = AVATAR_PREVIEW_SIZE;
  const baseScale = Math.max(size / image.naturalWidth, size / image.naturalHeight) * editor.scale;
  const width = image.naturalWidth * baseScale;
  const height = image.naturalHeight * baseScale;
  const x = (size - width) / 2 + editor.offsetX * (size / previewSize);
  const y = (size - height) / 2 + editor.offsetY * (size / previewSize);
  ctx.drawImage(image, x, y, width, height);
  return canvas.toDataURL('image/png', 0.95);
}

function getAvatarPreviewLayout(editor: AvatarEditorState) {
  const baseScale = Math.max(AVATAR_PREVIEW_SIZE / editor.naturalWidth, AVATAR_PREVIEW_SIZE / editor.naturalHeight) * editor.scale;
  const width = editor.naturalWidth * baseScale;
  const height = editor.naturalHeight * baseScale;
  const maxOffsetX = Math.max(0, (width - AVATAR_PREVIEW_SIZE) / 2);
  const maxOffsetY = Math.max(0, (height - AVATAR_PREVIEW_SIZE) / 2);
  return { width, height, maxOffsetX, maxOffsetY };
}

function clampAvatarEditor(editor: AvatarEditorState): AvatarEditorState {
  const scale = Math.max(1, Math.min(3, editor.scale));
  const next = { ...editor, scale };
  const { maxOffsetX, maxOffsetY } = getAvatarPreviewLayout(next);
  return {
    ...next,
    offsetX: Math.min(maxOffsetX, Math.max(-maxOffsetX, next.offsetX)),
    offsetY: Math.min(maxOffsetY, Math.max(-maxOffsetY, next.offsetY)),
  };
}

type Props = {
  session: ActiveUserSession;
  setSession: React.Dispatch<React.SetStateAction<ActiveUserSession | null>>;
  accountIndex: number;
  base: string;
};

const providers = [
  { id: 'google' as const, label: 'Google', hint: 'Sign in with your Google account. Google always asks which account to use.' },
  { id: 'github' as const, label: 'GitHub', hint: 'Sign in with your GitHub account. GitHub always asks which account to use.' },
];

function Row({ icon, label, value, onClick, to, trailing }: { icon?: React.ReactNode; label: string; value?: React.ReactNode; onClick?: () => void; to?: string; trailing?: React.ReactNode }) {
  const inner = <>
    <span className="ua-row-icon" aria-hidden="true">{icon}</span>
    <span className="ua-row-label">{label}</span>
    <span className="ua-row-value">{value}</span>
    {trailing ?? ((onClick || to) && <ChevronRight className="ua-row-chevron" size={18} aria-hidden="true" />)}
  </>;
  if (to) return <Link className="ua-row" to={to}>{inner}</Link>;
  if (onClick) return <button type="button" className="ua-row" onClick={onClick}>{inner}</button>;
  return <div className="ua-row ua-row--static">{inner}</div>;
}

/** Personal info: picture, name, birthday, contact email, register code and account details. */
export function PersonalInfoSection({ session, setSession, base }: Props) {
  const [modal, setModal] = React.useState<ModalKind>(null);
  const [message, setMessage] = React.useState('');
  const [profileForm, setProfileForm] = React.useState({
    name: '',
    birthday: '',
    avatar_data: undefined as string | undefined,
    avatar_original_data: undefined as string | undefined,
    avatar_cropped_data: undefined as string | undefined,
    avatar_delete: false,
  });
  const [avatarEditor, setAvatarEditor] = React.useState<AvatarEditorState | null>(null);
  const [avatarPreview, setAvatarPreview] = React.useState('');
  const [avatarRestore, setAvatarRestore] = React.useState<{ token: string; deadline: string } | null>(null);
  const [registerCode, setRegisterCode] = React.useState('');
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    setProfileForm({
      name: session.name || session.username,
      birthday: session.birthday || '',
      avatar_data: undefined,
      avatar_original_data: undefined,
      avatar_cropped_data: undefined,
      avatar_delete: false,
    });
    setAvatarPreview(session.avatar_url || '');
    setAvatarRestore(session.avatar_restore_token && session.avatar_delete_deadline ? { token: session.avatar_restore_token, deadline: session.avatar_delete_deadline } : null);
  }, [session]);

  React.useEffect(() => {
    if (!message) return;
    toast(message);
    setMessage('');
  }, [message]);

  const apiPost = async (path: string, body: Record<string, unknown>) => {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.error || data.message || 'Request failed');
    return data;
  };

  const fail = (error: any, fallback: string) => toast(error?.message || fallback, 'error');

  const updateProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE}/api/user/profile`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          name: profileForm.name,
          birthday: profileForm.birthday || null,
          avatar_data: profileForm.avatar_data,
          avatar_original_data: profileForm.avatar_original_data,
          avatar_cropped_data: profileForm.avatar_cropped_data,
          avatar_delete: profileForm.avatar_delete,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to update profile');
      setSession((current) => current ? { ...current, ...data.user } : current);
      setMessage('Profile updated.');
      setModal(null);
    } catch (error: any) {
      fail(error, 'Unable to update profile.');
    } finally {
      setSaving(false);
    }
  };

  const applyRegisterCode = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const data = await apiPost('/api/account/register-code/apply', { register_code: registerCode });
      setMessage(data.message || 'Register code applied.');
      setRegisterCode('');
      setModal(null);
    } catch (error: any) {
      fail(error, 'Unable to apply the code.');
    } finally {
      setSaving(false);
    }
  };

  const openAvatarEditor = async (source?: string) => {
    if (!source) return;
    try {
      const sourceData = source.startsWith('data:image/') ? source : await imageUrlToDataUrl(source);
      const image = await loadImage(sourceData);
      setAvatarEditor(clampAvatarEditor({
        sourceUrl: sourceData,
        sourceData,
        naturalWidth: image.naturalWidth,
        naturalHeight: image.naturalHeight,
        scale: 1,
        offsetX: 0,
        offsetY: 0,
      }));
      setModal('avatarCrop');
    } catch (error: any) {
      fail(error, 'Unable to open avatar editor.');
    }
  };

  const saveAvatarCrop = async () => {
    if (!avatarEditor || saving) return;
    setSaving(true);
    try {
      const safeEditor = clampAvatarEditor(avatarEditor);
      const cropped = await cropAvatarToDataUrl(safeEditor);
      const res = await fetch(`${API_BASE}/api/user/profile`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          name: profileForm.name,
          birthday: profileForm.birthday || null,
          avatar_original_data: safeEditor.sourceData,
          avatar_cropped_data: cropped,
          avatar_delete: false,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to save avatar');
      setSession((current) => current ? { ...current, ...data.user } : current);
      setMessage('Profile picture updated.');
      setModal(null);
    } catch (error: any) {
      fail(error, 'Unable to save avatar.');
    } finally {
      setSaving(false);
    }
  };

  const markAvatarDeleted = () => {
    setProfileForm((current) => ({
      ...current,
      avatar_data: undefined,
      avatar_original_data: undefined,
      avatar_cropped_data: undefined,
      avatar_delete: true,
    }));
    setAvatarPreview('');
  };

  const restoreAvatar = async () => {
    if (!avatarRestore?.token || saving) return;
    setSaving(true);
    try {
      const data = await apiPost('/api/user/avatar/restore', { restore_token: avatarRestore.token });
      setSession((current) => current ? { ...current, ...data.user } : current);
      setAvatarRestore(null);
      setProfileForm((current) => ({ ...current, avatar_delete: false }));
      setMessage('Profile picture restored.');
    } catch (error: any) {
      fail(error, 'Unable to restore the picture.');
    } finally {
      setSaving(false);
    }
  };

  const copyId = async () => {
    try { await navigator.clipboard.writeText(session.uuid); toast('Account ID copied'); } catch { toast('Copy is not available in this browser.', 'error'); }
  };

  return (
    <div className="ua-stack">
      <header className="ua-page-head">
        <h1>Personal info</h1>
        <p>Info about you and your preferences across Aryuki services.</p>
      </header>

      <section className="settings-card ua-card" aria-labelledby="pi-basic">
        <div className="ua-card-head"><h2 id="pi-basic">Basic info</h2><p>Some info may be visible to other people using Aryuki services.</p></div>
        <Row icon={<Camera size={20} />} label="Profile picture" value="A profile picture helps personalise your account"
          onClick={() => setModal('profile')}
          trailing={<span className="ua-row-avatar">{session.avatar_url
            ? <img src={session.avatar_url} alt="" width={48} height={48} />
            : <span aria-hidden="true">{(session.name || session.username || '?')[0].toUpperCase()}</span>}</span>} />
        <Row icon={<UserRound size={20} />} label="Name" value={session.name || session.username} onClick={() => setModal('profile')} />
        <Row icon={<Cake size={20} />} label="Birthday" value={session.birthday || 'Not set'} onClick={() => setModal('profile')} />
        <Row icon={<span className="ua-at">@</span>} label="Username" value={'@' + session.username} />
      </section>

      <section className="settings-card ua-card" aria-labelledby="pi-contact">
        <div className="ua-card-head"><h2 id="pi-contact">Contact info</h2></div>
        <Row icon={<Mail size={20} />} label="Email" to={`${base}/personal-info/email`}
          value={<>{session.email || 'Not added'} {session.email
            ? <span className="chip-soft" data-tone={session.email_verified ? 'success' : undefined}>{session.email_verified ? 'Verified' : 'Not verified'}</span>
            : <span className="chip-soft" data-tone="warning">Add one to recover your account</span>}</>} />
      </section>

      <section className="settings-card ua-card" aria-labelledby="pi-account">
        <div className="ua-card-head"><h2 id="pi-account">Account</h2></div>
        <Row icon={<Ticket size={20} />} label="Register code" value="Apply a code you received" onClick={() => setModal('code')} />
        <Row label="Signed up with" value={session.auth_provider === 'google' ? 'Google' : session.auth_provider === 'github' ? 'GitHub' : 'Email'} />
        <Row label="Account type" value={session.role === 'admin' ? 'Administrator' : 'Personal'} />
        <Row label="Account ID" value={<span className="ua-mono" translate="no">{session.uuid}</span>}
          trailing={<button type="button" className="ui-icon-button" onClick={() => void copyId()} aria-label="Copy account ID"><Copy size={16} aria-hidden="true" /></button>} />
      </section>

      <AnimatePresence>
        {modal === 'profile' && session ? (
          <Modal title="Name, birthday and picture" onClose={() => setModal(null)}>
            <form onSubmit={updateProfile} className="space-y-5">
              <Field label="Full name">
                <input value={profileForm.name} onChange={(event) => setProfileForm({ ...profileForm, name: event.target.value })} required />
              </Field>
              <Field label="Birthday">
                <DatePicker value={profileForm.birthday} onChange={(value) => setProfileForm({ ...profileForm, birthday: value })} />
              </Field>
              <Field label="Avatar">
                <div className="space-y-3">
                  <div className="ui-card-subtle flex items-center gap-4 p-4">
                    {avatarPreview ? (
                      <img src={avatarPreview} alt="Current avatar" className="h-16 w-16 shrink-0 rounded-[16px] object-cover shadow-md" />
                    ) : (
                      <div className="ui-logo-badge h-16 w-16 shrink-0 rounded-[16px] text-xl font-bold">
                        {(profileForm.name || session.username || '?')[0].toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-[var(--text-primary)]">{avatarPreview ? 'Custom avatar' : 'Name avatar'}</p>
                      {avatarRestore ? <p className="mt-1 text-xs text-[var(--text-secondary)]">Restore available until {formatDateTime(avatarRestore.deadline)}</p> : null}
                    </div>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="ui-button-secondary flex cursor-pointer items-center justify-center gap-2">
                      <ImagePlus className="h-4 w-4" /> Upload
                      <input className="hidden" type="file" accept="image/*" onChange={async (event) => {
                        const file = event.target.files?.[0];
                        if (!file) return;
                        const dataUrl = await readFileAsDataUrl(file);
                        await openAvatarEditor(dataUrl);
                      }} />
                    </label>
                    <button type="button" className="ui-button-secondary" onClick={() => openAvatarEditor(session.avatar_original_url || session.avatar_url || avatarPreview)} disabled={!avatarPreview && !session.avatar_url}>
                      Adjust
                    </button>
                    <button type="button" className="ui-button-secondary" onClick={markAvatarDeleted} disabled={!avatarPreview && !session.avatar_url}>
                      Delete
                    </button>
                    <button type="button" className="ui-button-secondary" onClick={restoreAvatar} disabled={!avatarRestore || saving}>
                      Restore
                    </button>
                  </div>
                </div>
              </Field>
              <button className="ui-button-primary w-full" disabled={saving}>{saving ? 'Saving...' : 'Save'}</button>
            </form>
          </Modal>
        ) : null}

        {modal === 'avatarCrop' && avatarEditor ? (
          <Modal title="Adjust Avatar" onClose={() => setModal('profile')} wide>
            <div className="grid gap-6 lg:grid-cols-[300px_minmax(360px,1fr)] lg:items-start">
              <div className="flex justify-center lg:justify-start">
                <div className="rounded-[24px] border border-[var(--border)] bg-[var(--surface-alt)] p-5 shadow-sm">
                  <div className="relative h-[240px] w-[240px] overflow-hidden rounded-[20px] bg-[var(--surface)] shadow-[0_18px_42px_rgba(22,119,255,0.14)] ring-2 ring-[var(--primary)]/35">
                    <img
                      src={avatarEditor.sourceUrl}
                      alt="Avatar crop preview"
                      className="absolute left-1/2 top-1/2 max-w-none select-none"
                      style={{
                        width: `${getAvatarPreviewLayout(avatarEditor).width}px`,
                        height: `${getAvatarPreviewLayout(avatarEditor).height}px`,
                        transform: `translate(-50%, -50%) translate(${avatarEditor.offsetX}px, ${avatarEditor.offsetY}px)`,
                      }}
                      draggable={false}
                    />
                  </div>
                </div>
              </div>
              <div className="space-y-5">
                <AvatarAdjustRow
                  label="Size"
                  min={1}
                  max={3}
                  step={0.01}
                  value={avatarEditor.scale}
                  onChange={(value) => setAvatarEditor((current) => current ? clampAvatarEditor({ ...current, scale: value }) : current)}
                />
                <AvatarAdjustRow
                  label="Horizontal"
                  min={-getAvatarPreviewLayout(avatarEditor).maxOffsetX}
                  max={getAvatarPreviewLayout(avatarEditor).maxOffsetX}
                  step={1}
                  value={avatarEditor.offsetX}
                  onChange={(value) => setAvatarEditor((current) => current ? clampAvatarEditor({ ...current, offsetX: value }) : current)}
                />
                <AvatarAdjustRow
                  label="Vertical"
                  min={-getAvatarPreviewLayout(avatarEditor).maxOffsetY}
                  max={getAvatarPreviewLayout(avatarEditor).maxOffsetY}
                  step={1}
                  value={avatarEditor.offsetY}
                  onChange={(value) => setAvatarEditor((current) => current ? clampAvatarEditor({ ...current, offsetY: value }) : current)}
                />
                <div className="grid gap-2 sm:grid-cols-2">
                  <button type="button" className="ui-button-secondary" onClick={() => setModal('profile')}>Cancel</button>
                  <button type="button" className="ui-button-primary" onClick={saveAvatarCrop} disabled={saving}>{saving ? 'Saving...' : 'Save Crop'}</button>
                </div>
              </div>
            </div>
          </Modal>
        ) : null}

        {modal === 'code' ? (
          <Modal title="Apply Register Code" onClose={() => setModal(null)}>
            <form onSubmit={applyRegisterCode} className="space-y-5">
              <Field label="Register code">
                <input value={registerCode} onChange={(event) => setRegisterCode(event.target.value)} required />
              </Field>
              <button className="ui-button-primary w-full" disabled={saving}>{saving ? 'Applying...' : 'Apply Code'}</button>
            </form>
          </Modal>
        ) : null}

      </AnimatePresence>
    </div>
  );
}

type OAuthState = { loading: boolean; error: boolean; bindings: OAuthBinding[] };

/** Linked sign-in methods (Google, GitHub). Linking happens with the browser-wide account, so it is activated first. */
export function LinkedSignInSection({ session, accountIndex }: Props) {
  const [state, setState] = React.useState<OAuthState>({ loading: true, error: false, bindings: [] });
  const [busy, setBusy] = React.useState('');
  const load = React.useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: false }));
    try {
      const response = await fetch(`${API_BASE}/api/account/oauth-bindings`, { credentials: 'include' });
      if (!response.ok) throw new Error();
      const data = await response.json();
      setState({ loading: false, error: false, bindings: data.bindings || [] });
    } catch {
      setState({ loading: false, error: true, bindings: [] });
    }
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  // Back from "Verify it's you" with ?link=google: offer to continue (never start a provider redirect unasked).
  const [resume, setResume] = React.useState<'github' | 'google' | null>(() => {
    const p = new URLSearchParams(window.location.search).get('link');
    return p === 'google' || p === 'github' ? p : null;
  });

  const link = async (provider: 'github' | 'google') => {
    if (busy) return;
    setBusy(provider);
    try {
      // Linking a sign-in method is a sensitive change: verify first when this session isn't trusted right now.
      const trust = await userRequester('/api/user/verify').then((r) => r.ok ? r.json() : null).catch(() => null);
      if (trust && !trust.trusted && goVerify(`${window.location.pathname}?link=${provider}`)) return;
      await openAsAccount(accountIndex, `/api/${provider}/login?bind=1`);
    } catch (error: any) { toast(error.message || 'This account is no longer signed in.', 'error'); setBusy(''); }
  };
  const unlink = async (provider: 'github' | 'google') => {
    const label = provider === 'google' ? 'Google' : 'GitHub';
    if (busy || !await askConfirm('This sign-in method will be removed. Your account email and other sign-in methods stay the same.', { title: `Unlink ${label}?`, confirmLabel: 'Unlink', tone: 'danger' })) return;
    setBusy(provider);
    try {
      const response = await fetch(`${API_BASE}/api/account/oauth-bindings/${provider}`, { method: 'DELETE', credentials: 'include' });
      const data = await response.json().catch(() => ({}));
      if (isReauthRequired(response.status, data)) { goVerify(); return; }
      if (!response.ok) throw new Error(data.error || 'Unable to unlink this account.');
      toast(`${label} unlinked`);
      await load();
    } catch (error: any) {
      toast(error.message, 'error');
    } finally { setBusy(''); }
  };

  return (
    <section className="settings-card ua-card" aria-labelledby="linked-title">
      {resume && !state.bindings.some((b) => b.provider === resume) && <div className="verify-alert" data-tone="success" role="status">
        <span>You verified it’s you. Continue linking {resume === 'google' ? 'Google' : 'GitHub'}?</span>
        <span className="verify-alert-actions"><button type="button" className="ui-button-secondary" onClick={() => setResume(null)}>Not now</button>
          <button type="button" className="ui-button-primary" disabled={!!busy} onClick={() => { const p = resume; setResume(null); void link(p); }}>Continue</button></span>
      </div>}
      <div className="ua-card-head"><h2 id="linked-title">Linked sign-in methods</h2><p>Use another account to sign in to {session.name || session.username}.</p></div>
      {state.loading ? <div className="ua-skeleton-rows" role="status" aria-label="Loading linked accounts"><span /><span /></div>
        : state.error ? <div className="ua-row ua-row--static"><span className="ua-row-label">Linked accounts could not be loaded.</span><button type="button" className="ui-button-secondary" onClick={() => void load()}>Retry</button></div>
        : providers.map((p) => {
          const linked = state.bindings.find((b) => b.provider === p.id);
          return (
            <div key={p.id} className="ua-row ua-row--static">
              <span className="ua-row-icon" aria-hidden="true">{p.id === 'github' ? <Github size={20} /> : <span className="ua-g">G</span>}</span>
              <span className="ua-row-label">{p.label}</span>
              <span className="ua-row-value">{linked
                ? (p.id === 'google' ? linked.provider_email || 'Linked' : linked.provider_username ? '@' + linked.provider_username : 'Linked')
                : p.hint}</span>
              {linked
                ? <button type="button" className="ui-button-secondary" disabled={!!busy} aria-busy={busy === p.id} onClick={() => void unlink(p.id)}>Unlink</button>
                : <button type="button" className="ui-button-secondary" disabled={!!busy} aria-busy={busy === p.id} onClick={() => void link(p.id)}>Link</button>}
            </div>
          );
        })}
    </section>
  );
}

import React from 'react';
import './success.css';

// Full-page success screen shown by Aryuki Account after a sign-in or permission step, before handing the browser back
// to the AI app. Behind the text, a full-screen field of short rounded dashes sits on rings around a focal point that
// follows the pointer; every dash points at the focal point, colours change with the angle and slowly rotate, and the
// rings ripple outwards. Themes follow the client's own icon colours; only clients whose vendor Aryuki Account has
// confirmed (known or verified) get a vendor theme.

export type SuccessTheme = 'default' | 'rainbow' | 'black';

/** Theme for a confirmed client; unknown or unverified clients always get the default theme. */
export function successThemeFor(client: { title?: string | null; vendor?: string | null } | null | undefined): SuccessTheme {
  if (!client?.vendor) return 'default';
  const name = `${client.vendor} ${client.title ?? ''}`.toLowerCase();
  if (/\b(openai|chatgpt|codex|xai|grok)\b/.test(name)) return 'black';
  if (/\b(google|gemini|antigravity)\b/.test(name)) return 'rainbow';
  return 'default';
}

/** Dash colour for an angle (radians) and time (seconds). */
function colourAt(theme: SuccessTheme, angle: number, time: number) {
  const turn = angle / (Math.PI * 2) + time * 0.03;
  if (theme === 'rainbow') return `hsl(${((turn * 360) % 360 + 360) % 360} 78% 56%)`;
  if (theme === 'black') return `hsl(0 0% ${70 + 22 * Math.sin(turn * Math.PI * 2)}%)`;
  return `hsl(${18 + 18 * Math.sin(turn * Math.PI * 2)} 62% ${50 + 6 * Math.cos(turn * Math.PI * 4)}%)`;
}

function useReducedMotion() {
  const [reduced, setReduced] = React.useState(() => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  React.useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!query) return;
    const onChange = () => setReduced(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

/** The dash field. With reduced motion it draws one still frame and does not follow the pointer. */
function DashField({ theme, origin, still }: { theme: SuccessTheme; origin: React.RefObject<HTMLElement | null>; still: boolean }) {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  React.useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = 0, h = 0;
    const resize = () => { w = window.innerWidth; h = window.innerHeight; el.width = w * dpr; el.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
    resize();
    const home = () => {
      const box = origin.current?.getBoundingClientRect();
      return box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : { x: w / 2, y: h / 2 };
    };
    const focus = home();
    let target = { ...focus };
    const onMove = (event: PointerEvent) => { target = { x: event.clientX, y: event.clientY }; };
    const onLeave = () => { target = home(); };
    if (!still) {
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerdown', onMove, { passive: true });
      document.documentElement.addEventListener('pointerleave', onLeave);
    }
    window.addEventListener('resize', resize);
    const RING = 48;           // distance between rings
    const GAP = 42;            // distance between dashes along a ring
    const start = performance.now();
    let raf = 0;
    const draw = (now: number) => {
      const time = (now - start) / 1000;
      focus.x += (target.x - focus.x) * 0.06;
      focus.y += (target.y - focus.y) * 0.06;
      ctx.clearRect(0, 0, w, h);
      const reach = Math.hypot(Math.max(focus.x, w - focus.x), Math.max(focus.y, h - focus.y)) + RING;
      const band = Math.min(w, h) * 0.42;                       // radius where dashes are strongest
      const phase = still ? 0 : (time * 14) % RING;             // rings ripple outwards
      ctx.lineCap = 'round';
      for (let r = RING * 2.2 + phase; r < reach; r += RING) {
        const strength = Math.exp(-Math.pow((r - band) / (band * 0.62), 2)); // 0..1, peaks in the band
        const count = Math.max(8, Math.round((2 * Math.PI * r) / GAP));
        const offset = (r / RING) * 0.37 + (still ? 0 : time * 0.02);      // stagger rings so dashes do not line up
        for (let i = 0; i < count; i++) {
          const a = (i / count) * Math.PI * 2 + offset;
          const x = focus.x + Math.cos(a) * r, y = focus.y + Math.sin(a) * r;
          if (x < -10 || y < -10 || x > w + 10 || y > h + 10) continue;
          if (strength < 0.12) {                                 // far away: faint dots
            ctx.globalAlpha = 0.22; ctx.fillStyle = theme === 'black' ? '#8a8a8a' : '#9a9a9a';
            ctx.fillRect(x - 0.6, y - 0.6, 1.2, 1.2);
            continue;
          }
          const len = 2 + 6 * strength, width = 1.2 + 2.2 * strength;
          ctx.globalAlpha = 0.25 + 0.75 * strength;
          ctx.strokeStyle = colourAt(theme, a, still ? 0 : time);
          ctx.lineWidth = width;
          const dx = Math.cos(a) * len / 2, dy = Math.sin(a) * len / 2; // radial: points at the focal point
          ctx.beginPath(); ctx.moveTo(x - dx, y - dy); ctx.lineTo(x + dx, y + dy); ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
      if (!still) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
    };
  }, [theme, origin, still]);
  return <canvas ref={canvas} className="success-particles" aria-hidden="true" />;
}

/** Aryuki Account's success mark: a rounded tick in a rounded frame. */
function SuccessMark({ theme }: { theme: SuccessTheme }) {
  const id = React.useId().replace(/:/g, '');
  return (
    <svg className="success-mark" viewBox="0 0 96 96" width="40" height="40" aria-hidden="true">
      {theme === 'rainbow' && <defs><linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#4285f4" /><stop offset=".35" stopColor="#a142f4" /><stop offset=".6" stopColor="#ea4335" />
        <stop offset=".8" stopColor="#fbbc05" /><stop offset="1" stopColor="#34a853" /></linearGradient></defs>}
      <rect className="success-mark-frame" x="10" y="14" width="64" height="68" rx="12" stroke={theme === 'rainbow' ? `url(#${id})` : undefined} />
      <path className="success-mark-tick" d="M30 46 L44 60 L84 18" stroke={theme === 'rainbow' ? `url(#${id})` : undefined} />
    </svg>
  );
}

export function SuccessScreen({ title, message, theme = 'default', action }: {
  title: string; message: React.ReactNode; theme?: SuccessTheme; action?: React.ReactNode;
}) {
  const reduced = useReducedMotion();
  const centre = React.useRef<HTMLDivElement>(null);
  return (
    <div className="success-screen" data-theme={theme} data-reduced={reduced || undefined} role="status" aria-live="polite">
      <DashField theme={theme} origin={centre} still={reduced} />
      <div ref={centre} className="success-content">
        <div className="success-brand"><SuccessMark theme={theme} /><span>Aryuki Account</span></div>
        <h1 className="success-title">{title}</h1>
        <p className="success-message">{message}</p>
        {action && <div className="success-action">{action}</div>}
      </div>
    </div>
  );
}

import React from 'react';
import './success.css';

// Full-page success screen shown by Aryuki Account after a sign-in or permission step, before handing the browser back
// to the AI app. A centred tick, a serif heading and particles that drift out from the tick. Themes follow the client's
// own icon colours; only clients whose vendor Aryuki Account has confirmed (known or verified) get a vendor theme.

export type SuccessTheme = 'default' | 'rainbow' | 'black';

/** Theme for a confirmed client; unknown or unverified clients always get the default theme. */
export function successThemeFor(client: { title?: string | null; vendor?: string | null } | null | undefined): SuccessTheme {
  if (!client?.vendor) return 'default';
  const name = `${client.vendor} ${client.title ?? ''}`.toLowerCase();
  if (/\b(openai|chatgpt|codex|xai|grok)\b/.test(name)) return 'black';
  if (/\b(google|gemini|antigravity)\b/.test(name)) return 'rainbow';
  return 'default';
}

const PALETTES: Record<SuccessTheme, string[]> = {
  default: ['#c96442', '#d97757', '#e0a37f', '#b85a3a'],
  black: ['#ffffff', '#d4d4d4', '#a3a3a3', '#737373'],
  rainbow: ['#4285f4', '#ea4335', '#fbbc05', '#34a853', '#a142f4', '#24c1e0'],
};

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

/** Particles that start at the tick and diffuse outwards, slowing and fading. Drawn on a canvas behind the content. */
function Particles({ theme, origin }: { theme: SuccessTheme; origin: React.RefObject<HTMLElement | null> }) {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  React.useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const resize = () => { el.width = window.innerWidth * dpr; el.height = window.innerHeight * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
    resize();
    window.addEventListener('resize', resize);
    const palette = PALETTES[theme];
    type P = { x: number; y: number; vx: number; vy: number; r: number; life: number; max: number; color: string; square: boolean };
    const particles: P[] = [];
    const centre = () => {
      const box = origin.current?.getBoundingClientRect();
      return box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : { x: window.innerWidth / 2, y: window.innerHeight / 2 - 60 };
    };
    const spawn = (count: number, speed: number) => {
      const c = centre();
      for (let i = 0; i < count; i++) {
        const angle = Math.random() * Math.PI * 2;
        const v = speed * (0.35 + Math.random() * 0.9);
        particles.push({ x: c.x + Math.cos(angle) * 30, y: c.y + Math.sin(angle) * 30, vx: Math.cos(angle) * v, vy: Math.sin(angle) * v,
          r: 1.5 + Math.random() * 2.8, life: 0, max: 70 + Math.random() * 80, color: palette[i % palette.length], square: Math.random() < 0.55 });
      }
    };
    spawn(140, 6);
    // Pointer trail: anywhere on the screen, particles follow the mouse (or a finger) and drift along its movement.
    const MAX = 900;
    let last: { x: number; y: number } | null = null;
    const onMove = (event: PointerEvent) => {
      const point = { x: event.clientX, y: event.clientY };
      const dx = last ? point.x - last.x : 0; const dy = last ? point.y - last.y : 0;
      const distance = Math.hypot(dx, dy);
      const count = Math.min(10, 2 + Math.round(distance / 6));
      for (let i = 0; i < count && particles.length < MAX; i++) {
        const along = Math.random();
        const angle = Math.random() * Math.PI * 2;
        const spread = 0.6 + Math.random() * 1.6;
        particles.push({ x: point.x - dx * along + Math.cos(angle) * 4, y: point.y - dy * along + Math.sin(angle) * 4,
          vx: Math.cos(angle) * spread + dx * 0.08, vy: Math.sin(angle) * spread + dy * 0.08,
          r: 1.2 + Math.random() * 2.4, life: 0, max: 45 + Math.random() * 55, color: palette[Math.floor(Math.random() * palette.length)], square: Math.random() < 0.55 });
      }
      last = point;
    };
    const onLeave = () => { last = null; };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    let frame = 0; let raf = 0;
    const tick = () => {
      frame++;
      if (frame % 6 === 0 && frame < 180) spawn(6, 2.2); // a gentle trickle after the first burst
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.life++; p.x += p.vx; p.y += p.vy; p.vx *= 0.965; p.vy *= 0.965; p.vy += 0.012;
        const t = p.life / p.max;
        if (t >= 1) { particles.splice(i, 1); continue; }
        ctx.globalAlpha = Math.max(0, 1 - t) * 0.9;
        ctx.fillStyle = p.color;
        const size = p.r * (1 - t * 0.4);
        if (p.square) ctx.fillRect(p.x - size, p.y - size, size * 2, size * 2);
        else { ctx.beginPath(); ctx.arc(p.x, p.y, size, 0, Math.PI * 2); ctx.fill(); }
      }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(tick); // keeps running while the screen is shown, so the pointer trail always works
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
    };
  }, [theme, origin]);
  return <canvas ref={canvas} className="success-particles" aria-hidden="true" />;
}

/** The tick in a rounded frame (Aryuki Account's own mark for success). */
function SuccessMark({ theme }: { theme: SuccessTheme }) {
  const id = React.useId().replace(/:/g, '');
  return (
    <svg className="success-mark" viewBox="0 0 96 96" width="96" height="96" aria-hidden="true">
      {theme === 'rainbow' && <defs><linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#4285f4" /><stop offset=".35" stopColor="#a142f4" /><stop offset=".6" stopColor="#ea4335" />
        <stop offset=".8" stopColor="#fbbc05" /><stop offset="1" stopColor="#34a853" /></linearGradient></defs>}
      <rect className="success-mark-frame" x="10" y="14" width="64" height="68" rx="10" stroke={theme === 'rainbow' ? `url(#${id})` : undefined} />
      <path className="success-mark-tick" d="M30 46 L44 60 L84 18" stroke={theme === 'rainbow' ? `url(#${id})` : undefined} />
    </svg>
  );
}

export function SuccessScreen({ title, message, theme = 'default', action }: {
  title: string; message: React.ReactNode; theme?: SuccessTheme; action?: React.ReactNode;
}) {
  const reduced = useReducedMotion();
  const mark = React.useRef<HTMLDivElement>(null);
  return (
    <div className="success-screen" data-theme={theme} data-reduced={reduced || undefined} role="status" aria-live="polite">
      {!reduced && <Particles theme={theme} origin={mark} />}
      <div className="success-content">
        <div ref={mark} className="success-mark-wrap"><SuccessMark theme={theme} /></div>
        <h1 className="success-title">{title}</h1>
        <p className="success-message">{message}</p>
        {action && <div className="success-action">{action}</div>}
      </div>
    </div>
  );
}

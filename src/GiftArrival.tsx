import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check } from 'lucide-react';
import './giftArrival.css';

// The App access page while a gift is giving someone a lifetime App: the App waits wrapped in frosted glass and a
// ribbon, then unwraps with a halo and confetti, and the way into the App appears. Motion stops for reduced motion.

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const initial = (name: string) => (name.trim()[0] || 'A').toUpperCase();
/** A steady hue per App (from its name), so each App's tile has its own colour. */
function appHue(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return 196 + (hash % 72); // sky → indigo → violet: stays within the product's cool range
}
const appStyle = (name: string) => ({ ['--app-h' as any]: String(appHue(name)) }) as React.CSSProperties;

/** The App tile: wrapped (frosted, ribbon and bow, orbit ring) while waiting; unwrapped with a halo on arrival. */
function WrappedApp({ opened, appName }: { opened: boolean; appName: string }) {
  return (
    <div className={'ga-stage' + (opened ? ' is-open' : '')} aria-hidden="true">
      <span className="ga-aurora"><i /><i /><i /></span>
      <div className="ga-object">
        <span className="ga-halo" />
        <span className="ga-track" />
        <span className="ga-orbit" />
        <span className="ga-tile">
          <span className="ga-face">{initial(appName)}</span>
          <span className="ga-frost" />
          <span className="ga-ribbon ga-ribbon-v" />
          <span className="ga-ribbon ga-ribbon-h" />
          <span className="ga-sheen" />
        </span>
        <svg className="ga-bow" viewBox="0 0 64 34" width="64" height="34">
          <defs><linearGradient id="ga-bow-fill" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#818cf8" /><stop offset="1" stopColor="#4f46e5" /></linearGradient></defs>
          <path d="M32 24C24 10 6 4 4 14c-1.6 8 12 12 28 10Z" fill="url(#ga-bow-fill)" />
          <path d="M32 24c8-14 26-20 28-10 1.6 8-12 12-28 10Z" fill="url(#ga-bow-fill)" />
          <path d="M32 24C26 15 13 11 11 16c-1 4 9 7 21 8Z" fill="#c7d2fe" opacity=".45" />
          <path d="M32 24c6-9 19-13 21-8 1 4-9 7-21 8Z" fill="#c7d2fe" opacity=".45" />
          <rect x="26" y="18" width="12" height="12" rx="4" fill="#4f46e5" />
        </svg>
        <span className="ga-glint g1" /><span className="ga-glint g2" /><span className="ga-glint g3" /><span className="ga-glint g4" />
      </div>
    </div>
  );
}

type Particle = { x: number; y: number; vx: number; vy: number; w: number; h: number; color: string; spin: number; angle: number; shape: 0 | 1 | 2; wobble: number };
const palette = ['#6366f1', '#818cf8', '#38bdf8', '#34d399', '#fbbf24', '#fb7185', '#c4b5fd', '#e2e8f0'];

/** Two bursts of fine confetti and ribbon from the App across the whole window, then gone (about four seconds). */
function Confetti({ origin }: { origin: React.RefObject<HTMLElement> }) {
  const canvas = React.useRef<HTMLCanvasElement | null>(null);
  React.useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context || reducedMotion()) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const resize = () => { element.width = innerWidth * ratio; element.height = innerHeight * ratio; context.setTransform(ratio, 0, 0, ratio, 0, 0); };
    resize();
    addEventListener('resize', resize);
    const particles: Particle[] = [];
    const burst = (count: number, power: number) => {
      const box = origin.current?.getBoundingClientRect();
      const x = box ? box.left + box.width / 2 : innerWidth / 2;
      const y = box ? box.top + box.height * 0.5 : innerHeight / 3;
      for (let i = 0; i < count; i++) {
        const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.5;
        const speed = power * (0.4 + Math.random() * 0.8);
        const shape = (i % 5 === 0 ? 2 : i % 3 === 0 ? 1 : 0) as 0 | 1 | 2;
        particles.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
          w: shape === 2 ? 3 : 5 + Math.random() * 4, h: shape === 2 ? 14 + Math.random() * 8 : 7 + Math.random() * 6,
          color: palette[i % palette.length], spin: (Math.random() - 0.5) * 0.35, angle: Math.random() * Math.PI, shape, wobble: Math.random() * 10 });
      }
    };
    burst(170, 16);
    const second = window.setTimeout(() => burst(80, 12), 360);
    let frame = 0;
    const started = performance.now();
    const draw = (now: number) => {
      context.clearRect(0, 0, innerWidth, innerHeight);
      const fade = Math.max(0, Math.min(1, (4200 - (now - started)) / 900));
      for (const p of particles) {
        p.vy += 0.24; p.vx *= 0.986; p.vy *= 0.986; p.wobble += 0.1;
        p.x += p.vx + Math.sin(p.wobble) * 0.7; p.y += p.vy; p.angle += p.spin;
        context.save();
        context.globalAlpha = fade;
        context.translate(p.x, p.y);
        context.rotate(p.angle);
        context.fillStyle = p.color;
        if (p.shape === 1) { context.beginPath(); context.arc(0, 0, p.w / 2.2, 0, Math.PI * 2); context.fill(); }
        else { context.scale(Math.cos(p.wobble), 1); context.beginPath(); if (context.roundRect) context.roundRect(-p.w / 2, -p.h / 2, p.w, p.h, 1.5); else context.rect(-p.w / 2, -p.h / 2, p.w, p.h); context.fill(); }
        context.restore();
      }
      if (now - started < 4200) frame = requestAnimationFrame(draw);
      else context.clearRect(0, 0, innerWidth, innerHeight);
    };
    frame = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(frame); clearTimeout(second); removeEventListener('resize', resize); };
  }, [origin]);
  return <canvas ref={canvas} className="ga-confetti" aria-hidden="true" />;
}

export type WaitPhase = 'adding' | 'arrived' | 'slow';
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** While the gift is being redeemed: what is happening, in three steps, and that the page continues by itself. */
export function GiftWaiting({ appName, phase, elapsed, onRetry, buyHref }: { appName: string; phase: WaitPhase; elapsed: number; onRetry: () => void; buyHref: string }) {
  const done = phase === 'arrived';
  const steps = [
    { label: 'Gift found', detail: `${appName} is included in a gift for this account`, state: 'done' },
    { label: 'Adding it to your account', detail: phase === 'slow' ? 'This is taking longer than usual' : 'Lifetime access, nothing to pay', state: done ? 'done' : 'active' },
    { label: 'Ready to open', detail: done ? 'All set' : 'Opens with this account', state: done ? 'done' : 'todo' },
  ];
  const note = phase === 'slow' ? null : elapsed >= 60 ? 'Still working. Gifts usually arrive within a few minutes.' : 'Usually takes a few seconds. Keep this page open; it continues by itself.';
  return (
    <section className="ga-card" style={appStyle(appName)} aria-labelledby="ga-title" aria-busy={!done}>
      <WrappedApp opened={false} appName={appName} />
      <div className="ga-body">
        <p className="ga-kicker"><span className="ga-dot" aria-hidden="true" />A gift for you</p>
        <h1 id="ga-title" className="ga-title" tabIndex={-1}>Your gift is being redeemed</h1>
        <p className="ga-copy">We’re adding <strong>{appName}</strong> to your account. Please wait a moment. <a href="https://billing.aryuki.com/user/docs/en/payments.html#gift-arrival">Learn more</a></p>
        <ol className="ga-steps">
          {steps.map((step) => (
            <li key={step.label} className="ga-step" data-state={step.state}>
              <span className="ga-step-icon" aria-hidden="true">{step.state === 'done' && <Check className="h-3 w-3" strokeWidth={3} />}</span>
              <span className="ga-step-text"><strong>{step.label}</strong><small>{step.detail}</small></span>
              <span className="sr-only">{step.state === 'done' ? 'done' : step.state === 'active' ? 'in progress' : 'waiting'}</span>
            </li>
          ))}
        </ol>
        {phase === 'slow' ? (
          <div className="ga-slow" role="status">
            <p>The gift hasn’t arrived yet. You can check again, or come back later: it stays in your account.</p>
            <div className="ga-actions">
              <button type="button" className="ui-button-primary" onClick={onRetry}>Check again</button>
              <a className="ui-button-secondary" href={buyHref}>See purchase options</a>
            </div>
          </div>
        ) : (
          <div className="ga-meta"><p className="ga-note" role="status">{note}</p><span className="ga-clock" aria-hidden="true">{clock(elapsed)}</span></div>
        )}
        <div className="ga-footer">
          <Link className="ui-button-ghost" to="/user">Go to your account</Link>
          <Link className="ui-button-ghost" to="/accounts/choose">Use another account</Link>
        </div>
      </div>
    </section>
  );
}

/** The gift has arrived: the App unwraps with a halo and confetti, then the way into the App. */
export function GiftCelebration({ appName, openHref }: { appName: string; openHref: string }) {
  const stageRef = React.useRef<HTMLDivElement | null>(null);
  const titleRef = React.useRef<HTMLHeadingElement | null>(null);
  React.useEffect(() => { titleRef.current?.focus({ preventScroll: true }); }, []);
  return (
    <section className="ga-card ga-celebrate" style={appStyle(appName)} aria-labelledby="ga-done-title">
      <Confetti origin={stageRef} />
      <div ref={stageRef}><WrappedApp opened appName={appName} /></div>
      <div className="ga-body">
        <p className="ga-kicker ga-kicker-done"><span className="ga-dot" aria-hidden="true" />Gift redeemed</p>
        <h1 id="ga-done-title" ref={titleRef} className="ga-title" tabIndex={-1}>{appName} is yours</h1>
        <p className="ga-copy">It came as a gift, so there’s nothing to pay. Thank you for being here. We hope you enjoy it.</p>
        <div className="ga-owned">
          <span className="ga-owned-tile" aria-hidden="true">{initial(appName)}</span>
          <span className="ga-owned-text"><strong>{appName}</strong><small>Lifetime access · added to this account</small></span>
          <span className="ga-owned-check"><Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />Yours</span>
        </div>
        <div className="ga-cta">
          <a className="ui-button-primary ga-explore" href={openHref}>Explore {appName}<ArrowRight className="h-4 w-4" aria-hidden="true" /></a>
          <Link className="ui-button-ghost" to="/user">Go to your account</Link>
        </div>
      </div>
    </section>
  );
}

/** A short neutral state while the page asks whether a gift is on the way (keeps the layout steady). */
export function AccessChecking() {
  return (
    <section className="ga-card ga-checking" aria-busy="true" aria-labelledby="ga-check-title">
      <div className="ga-body">
        <span className="ga-check-ring" aria-hidden="true" />
        <h1 id="ga-check-title" className="ga-title">Checking your access…</h1>
      </div>
    </section>
  );
}

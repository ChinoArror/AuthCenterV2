import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, Gift, Loader2, Sparkles } from 'lucide-react';
import './giftArrival.css';

// The App access page while a gift is giving someone a lifetime App: a waiting state, then a welcome with confetti and
// a button into the App. Motion stays calm and stops for people who ask for reduced motion.

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const initial = (name: string) => (name.trim()[0] || 'A').toUpperCase();

/** The gift box illustration: the lid bobs while waiting and flies open on arrival, with the App rising out. */
function GiftBox({ opened, appName }: { opened: boolean; appName: string }) {
  return (
    <div className={'ga-box' + (opened ? ' is-open' : '')} aria-hidden="true">
      <span className="ga-rays" />
      <span className="ga-ring" />
      <span className="ga-app-tile"><span>{initial(appName)}</span></span>
      <svg viewBox="0 0 160 150" className="ga-box-svg">
        <defs>
          <linearGradient id="ga-body" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#ffffff" /><stop offset="1" stopColor="#e0e7ff" /></linearGradient>
          <linearGradient id="ga-lid" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#ffffff" /><stop offset="1" stopColor="#eef2ff" /></linearGradient>
          <linearGradient id="ga-ribbon" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#f472b6" /><stop offset="1" stopColor="#db2777" /></linearGradient>
        </defs>
        <ellipse cx="80" cy="142" rx="54" ry="6" className="ga-shadow" />
        <g className="ga-box-body">
          <rect x="30" y="66" width="100" height="72" rx="8" fill="url(#ga-body)" />
          <rect x="72" y="66" width="16" height="72" fill="url(#ga-ribbon)" />
          <rect x="30" y="66" width="100" height="8" fill="#c7d2fe" opacity=".55" />
        </g>
        <g className="ga-lid">
          <rect x="22" y="46" width="116" height="24" rx="7" fill="url(#ga-lid)" />
          <rect x="71" y="46" width="18" height="24" fill="url(#ga-ribbon)" />
          <path d="M80 46c-8-20-36-24-36-8 0 10 20 10 36 8Z" fill="url(#ga-ribbon)" />
          <path d="M80 46c8-20 36-24 36-8 0 10-20 10-36 8Z" fill="url(#ga-ribbon)" />
          <circle cx="80" cy="45" r="6" fill="#be185d" />
        </g>
      </svg>
      <span className="ga-spark s1" /><span className="ga-spark s2" /><span className="ga-spark s3" /><span className="ga-spark s4" /><span className="ga-spark s5" />
    </div>
  );
}

type Particle = { x: number; y: number; vx: number; vy: number; size: number; color: string; spin: number; angle: number; shape: 0 | 1 | 2; wobble: number; life: number };
const palette = ['#6366f1', '#8b5cf6', '#ec4899', '#f43f5e', '#f59e0b', '#facc15', '#10b981', '#06b6d4'];

/** Two bursts of confetti from the gift box across the whole window, then gone (about four seconds). */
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
      const y = box ? box.top + box.height * 0.45 : innerHeight / 3;
      for (let i = 0; i < count; i++) {
        const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.35;
        const speed = power * (0.45 + Math.random() * 0.75);
        particles.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, size: 5 + Math.random() * 7,
          color: palette[i % palette.length], spin: (Math.random() - 0.5) * 0.4, angle: Math.random() * Math.PI,
          shape: (i % 3) as 0 | 1 | 2, wobble: Math.random() * 10, life: 0 });
      }
    };
    burst(150, 15);
    const second = window.setTimeout(() => burst(70, 11), 420);
    let frame = 0;
    const started = performance.now();
    const draw = (now: number) => {
      context.clearRect(0, 0, innerWidth, innerHeight);
      for (const p of particles) {
        p.life += 1; p.vy += 0.32; p.vx *= 0.985; p.vy *= 0.985; p.wobble += 0.12;
        p.x += p.vx + Math.sin(p.wobble) * 0.6; p.y += p.vy; p.angle += p.spin;
        const fade = Math.max(0, Math.min(1, (4200 - (now - started)) / 900));
        context.save();
        context.globalAlpha = fade;
        context.translate(p.x, p.y);
        context.rotate(p.angle);
        context.fillStyle = p.color;
        if (p.shape === 0) { context.scale(1, Math.cos(p.wobble)); context.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2); }
        else if (p.shape === 1) { context.beginPath(); context.arc(0, 0, p.size / 3, 0, Math.PI * 2); context.fill(); }
        else { context.beginPath(); context.moveTo(0, -p.size / 2); context.lineTo(p.size / 2, p.size / 2); context.lineTo(-p.size / 2, p.size / 2); context.closePath(); context.fill(); }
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
    <section className="ga-card" aria-labelledby="ga-title" aria-busy={!done}>
      <div className="ga-hero ga-hero-waiting"><GiftBox opened={false} appName={appName} /></div>
      <div className="ga-body">
        <p className="ga-eyebrow"><Gift className="h-3.5 w-3.5" aria-hidden="true" />A gift for you</p>
        <h1 id="ga-title" className="ga-title" tabIndex={-1}>Your gift is being redeemed</h1>
        <p className="ga-copy">We’re adding <strong>{appName}</strong> to your account. Please wait a moment.</p>
        <ol className="ga-steps">
          {steps.map((step, index) => (
            <li key={step.label} className="ga-step" data-state={step.state}>
              <span className="ga-step-icon" aria-hidden="true">
                {step.state === 'done' ? <Check className="h-3.5 w-3.5" /> : step.state === 'active' ? <Loader2 className="h-3.5 w-3.5 ga-spin" /> : index + 1}
              </span>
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
        ) : <p className="ga-note" role="status">{note}</p>}
        <div className="ga-footer">
          <Link className="ui-button-ghost" to="/user">Go to your account</Link>
          <Link className="ui-button-ghost" to="/accounts/choose">Use another account</Link>
        </div>
      </div>
    </section>
  );
}

/** The gift has arrived: the box opens with the App, confetti, then the way into the App. */
export function GiftCelebration({ appName, openHref }: { appName: string; openHref: string }) {
  const boxRef = React.useRef<HTMLDivElement | null>(null);
  const titleRef = React.useRef<HTMLHeadingElement | null>(null);
  React.useEffect(() => { titleRef.current?.focus({ preventScroll: true }); }, []);
  return (
    <section className="ga-card ga-celebrate" aria-labelledby="ga-done-title">
      <Confetti origin={boxRef} />
      <div className="ga-hero ga-hero-done" ref={boxRef}><GiftBox opened appName={appName} /></div>
      <div className="ga-body">
        <p className="ga-eyebrow ga-eyebrow-done"><Sparkles className="h-3.5 w-3.5" aria-hidden="true" />Gift redeemed</p>
        <h1 id="ga-done-title" ref={titleRef} className="ga-title ga-title-done" tabIndex={-1}>{appName} is yours</h1>
        <p className="ga-copy">It came as a gift, so there’s nothing to pay. Thank you for being here. We hope you enjoy it.</p>
        <div className="ga-owned">
          <span className="ga-owned-tile" aria-hidden="true">{initial(appName)}</span>
          <span className="ga-owned-text"><strong>{appName}</strong><small>Lifetime access · added to this account</small></span>
          <span className="ga-owned-check"><Check className="h-3.5 w-3.5" aria-hidden="true" />Yours</span>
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
        <span className="ga-check-icon" aria-hidden="true"><Loader2 className="h-5 w-5 ga-spin" /></span>
        <h1 id="ga-check-title" className="ga-title">Checking your access…</h1>
      </div>
    </section>
  );
}

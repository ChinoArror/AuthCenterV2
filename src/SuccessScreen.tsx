import React from 'react';
import { createField } from './successField.js';
import './success.css';

// Full-page success screen shown by Aryuki Account after a sign-in or permission step, before handing the browser back
// to the AI app. It is the same page for every client, and matches the MCP landing page served at /mcp/success
// (built from the separate LandingPage project): a white page, the Model Context Protocol wordmark, the message, Docs and
// GitHub links, and a particle ring behind them that follows the pointer.

const COLOURS = ['#365ff7', '#7854a0', '#ed3741', '#ffbd05'];
export const SUCCESS_DOCS_URL = 'https://accounts.aryuki.com/dev/docs/en/mcp-integration-v2';
export const SUCCESS_GITHUB_URL = 'https://github.com/ChinoArror';

function useReducedMotion() {
  const [reduced, setReduced] = React.useState(() => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  React.useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!query) return;
    const onChange = () => setReduced(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

/** The ring field. With reduced motion it draws one still frame and does not follow the pointer. */
function RingField({ paused }: { paused: boolean }) {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const field = React.useRef<{ pause(value: boolean): void; dispose(): void } | undefined>(undefined);
  React.useEffect(() => {
    if (!canvas.current) return;
    field.current = createField(canvas.current, COLOURS, paused);
    return () => field.current?.dispose();
    // The field is created once; pausing is passed on below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  React.useEffect(() => { field.current?.pause(paused); }, [paused]);
  return <canvas ref={canvas} className="success-field" aria-hidden="true" />;
}

export function SuccessScreen({ title = 'You have successfully authenticated.', message, action }: {
  title?: string; message: React.ReactNode; action?: React.ReactNode;
}) {
  const reduced = useReducedMotion();
  return (
    <div className="success-screen" role="status" aria-live="polite">
      <RingField paused={reduced} />
      <main className="success-content">
        <div className="success-brand"><span className="success-mark" aria-hidden="true" />Model Context Protocol</div>
        <h1 className="success-title">{title}</h1>
        <p className="success-message">{message}</p>
        <div className="success-more">
          <a href={SUCCESS_DOCS_URL} target="_blank" rel="noreferrer noopener">Docs</a>
          <a href={SUCCESS_GITHUB_URL} target="_blank" rel="noreferrer noopener">GitHub</a>
        </div>
        {action && <div className="success-action">{action}</div>}
      </main>
    </div>
  );
}

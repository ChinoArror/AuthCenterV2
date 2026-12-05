import { useEffect, useId, useState } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { adminRequest } from './adminSessionClient';

const labels = {
  pass: 'Passed',
  warn: 'Review',
  fail: 'Needs attention',
  unknown: 'Unverified',
  not_applicable: 'Not applicable',
};

type Report = {
  app_id: string;
  registry_version: number | null;
  checked_at: number;
  checks: Array<{
    check_id: string;
    status: keyof typeof labels;
    message: string;
    remediation: string;
    evidence_source: string;
  }>;
};

async function readReport(path: string, appId: string, method: 'GET' | 'POST', signal?: AbortSignal): Promise<Report | null> {
  const response = await adminRequest(path, { method, signal });
  if (method === 'GET' && response.status === 404) return null;
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new Error('Sign in as an administrator to check this app.');
    throw new Error('The check is unavailable. Try again.');
  }
  const report = await response.json() as Report;
  if (report?.app_id !== appId || !Number.isSafeInteger(report.checked_at) || !Array.isArray(report.checks)) {
    throw new Error('The report could not be read. Try again.');
  }
  return report;
}

export default function AppIntegrationCheck({ appId, savedRevision }: { appId: string; savedRevision: number }) {
  const heading = useId();
  const path = '/admin/apps/' + encodeURIComponent(appId) + '/integration-check';
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('Loading the latest report…');
  const [request, setRequest] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const method = savedRevision || request ? 'POST' : 'GET';
    setBusy(true);
    setNotice(method === 'POST' ? 'Checking app configuration…' : 'Loading the latest report…');
    void readReport(path, appId, method, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setReport(result);
      setNotice(result ? 'Report loaded.' : 'Run a check to review this app’s configuration.');
    }).catch(error => {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : 'The check failed. Try again.');
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [appId, path, request, savedRevision]);

  return <section aria-labelledby={heading} className="rounded-xl border border-white/10 bg-white/5 p-5 text-white md:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 id={heading} className="flex items-center gap-2 text-xl font-semibold">
        <ClipboardCheck aria-hidden="true" size={20} /> Integration check
      </h2>
      <button type="button" aria-disabled={busy} onClick={() => { if (!busy) setRequest(value => value + 1); }}
        className="min-h-11 rounded-lg border border-white/20 px-4 text-sm font-medium hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-300 aria-disabled:opacity-60">
        {busy ? 'Checking…' : report ? 'Run again' : 'Run check'}
      </button>
    </div>
    <p role="status" className={report && notice === 'Report loaded.' ? 'sr-only' : 'mt-3 text-sm text-white/75'}>{notice}</p>
    {report && <>
      <p className="mt-3 text-sm text-white/75">
        Checked {new Date(report.checked_at * 1000).toLocaleString('en')}
        {report.registry_version !== null && <> · Registry version {report.registry_version}</>}
      </p>
      <ul className="mt-3 divide-y divide-white/10 border-t border-white/10">
        {report.checks.map(check => <li key={check.check_id} className="grid gap-1 py-3 text-sm sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4">
          <span className="font-semibold">{labels[check.status] || labels.unknown}</span>
          <div>
            <p className="break-words">{check.message}</p>
            <p className="text-white/75">{check.evidence_source}{check.status !== 'pass' && check.status !== 'not_applicable' ? ' · ' + check.remediation : ''}</p>
          </div>
        </li>)}
      </ul>
    </>}
  </section>;
}

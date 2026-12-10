import React from 'react';
import { ExternalLink, LayoutGrid, Plus, Search } from 'lucide-react';
import type { AuthFetch } from './AdminConsole';
import { askConfirm, toast } from '../ui';
import AppVersionForm from '../AppVersionForm';
import { billingUrl } from '../billingLink';
import { EmptyState, PageHeader, Sheet, Skeleton, StatusBadge, formatDate } from './kit';

// Registered Apps. Registration and conversion to V2 use the existing reviewed wizard, opened from the list.
export default function AdminApps({ authFetch, apps, reload }: { authFetch: AuthFetch; apps: any[]; reload: () => Promise<void> }) {
  const [loaded, setLoaded] = React.useState(apps.length > 0);
  const [query, setQuery] = React.useState('');
  const [version, setVersion] = React.useState<'all' | 'v2' | 'legacy' | 'pending'>('all');
  const [registering, setRegistering] = React.useState(false);
  React.useEffect(() => { reload().finally(() => setLoaded(true)); }, []);
  const rows = apps.filter(app => (version === 'all' || (version === 'pending' ? app.status === 'pending' : app.app_version === version && app.status !== 'pending'))
    && (!query.trim() || [app.app_name, app.app_id, app.callback_url].some((v: string | null) => v?.toLowerCase().includes(query.trim().toLowerCase()))));
  const remove = async (app: any) => {
    if (!await askConfirm(`People lose access through the Legacy registration of ${app.app_name}. Its permissions and test usage records are removed. This can’t be undone.`, { title: 'Delete this Legacy App?', confirmLabel: 'Delete App', tone: 'danger', requireText: app.app_id, requireLabel: 'To confirm, type the App ID' })) return;
    const res = await authFetch(`/admin/apps/${encodeURIComponent(app.app_id)}`, { method: 'DELETE' });
    const body = await res.json().catch(() => ({}));
    if (res.ok) { toast('App deleted.'); await reload(); } else toast(body.code === 'operation_pending' ? 'A version change is still pending for this App.' : body.error || 'The App could not be deleted.', 'error');
  };
  const counts = { v2: apps.filter(a => a.app_version === 'v2' && a.status !== 'pending').length, legacy: apps.filter(a => a.app_version === 'legacy').length, pending: apps.filter(a => a.status === 'pending').length };
  return <>
    <PageHeader title="Applications" description="Apps that sign people in with Aryuki Account. V2 Apps get access rules and prices from Billing; Legacy Apps use per-person permissions.">
      <a className="btn btn-ghost btn-sm" href={billingUrl('/dash/apps')}>Commercial setup in Billing <ExternalLink size={13} aria-hidden="true" /></a>
      <a className="btn btn-ghost" href="/user/docs/en/admin#register-app">How to register</a><button type="button" className="btn btn-primary" onClick={() => setRegistering(true)}><Plus size={16} aria-hidden="true" />Register an App</button>
    </PageHeader>
    <div className="toolbar">
      <label className="search"><span className="sr-only">Search Apps</span><Search size={16} aria-hidden="true" /><input className="input" type="search" placeholder="Search name, App ID or callback" value={query} onChange={e => setQuery(e.target.value)} /></label>
      <div className="segmented" role="group" aria-label="Filter by version">
        {([['all', `All (${apps.length})`], ['v2', `V2 (${counts.v2})`], ['legacy', `Legacy (${counts.legacy})`], ['pending', `Pending (${counts.pending})`]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={version === value} onClick={() => setVersion(value)}>{label}</button>)}
      </div>
    </div>
    {!loaded ? <Skeleton rows={5} />
      : !apps.length ? <EmptyState icon={LayoutGrid} title="No Apps registered" description="Register an App to let it sign people in with Aryuki Account."><button type="button" className="btn btn-primary" onClick={() => setRegistering(true)}>Register an App</button></EmptyState>
      : !rows.length ? <EmptyState title="No Apps match" description="Clear the search or change the filter." />
      : <div className="table-wrap"><table className="table">
        <thead><tr><th>App</th><th>Version</th><th>Callback</th><th>Billing sync</th><th>Registered</th><th className="actions"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{rows.map(app => <tr key={app.app_id}>
          <td><a className="row-button" href={`/app/${encodeURIComponent(app.app_id)}`}><span>{app.app_name || app.app_id}</span><span className="subtle-text mono" style={{ fontSize: 11 }}>{app.app_id}</span></a></td>
          <td>{app.status === 'pending' ? <StatusBadge status="pending" label="Registration pending" /> : <StatusBadge status={app.app_version} />}</td>
          <td className="truncate subtle-text" style={{ maxWidth: '22rem' }} title={app.callback_url}>{app.callback_url || '—'}{app.allow_cn_callback === 1 && <span className="badge" style={{ marginLeft: 6 }}>.cn alternate</span>}</td>
          <td>{app.app_version === 'legacy' ? <span className="subtle-text">Not used</span> : app.billing_sync === 'pending' ? <StatusBadge status="pending" label="Waiting to sync" /> : <StatusBadge status="active" label="In sync" />}</td>
          <td className="nowrap subtle-text">{formatDate(app.created_at || app.converted_at, false)}</td>
          <td className="actions"><span className="row" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
            {app.app_version === 'legacy' && <a className="btn btn-secondary btn-sm" href={`/app/${encodeURIComponent(app.app_id)}#app-version`}>Convert to V2</a>}
            <a className="btn btn-ghost btn-sm" href={`/app/${encodeURIComponent(app.app_id)}`}>Details</a>
            {app.app_version === 'legacy' && app.app_id !== 'billing' && <button type="button" className="btn btn-danger-ghost btn-sm" onClick={() => void remove(app)}>Delete</button>}
          </span></td>
        </tr>)}</tbody></table></div>}
    <Sheet open={registering} size="lg" title="Register an App" description="Creates a V2 App: its service credential, callbacks and commercial model. Billing then sets prices and products." onClose={() => setRegistering(false)}>
      <AppVersionForm onChanged={() => { void reload(); setRegistering(false); toast('App registration submitted.'); }} />
    </Sheet>
  </>;
}

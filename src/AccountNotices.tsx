import { billingOrigin, billingUrl } from './billingLink';
import React, {useEffect,useId,useState} from 'react';
import { Bell, Check, ShieldAlert } from 'lucide-react';
import { ThemeToggle, useThemeMode } from './theme';

type Notice={id:string;title:string;body:string;created_at:string;category:string;important:boolean;read:boolean;severity?:'warning'|'critical'};
type Feed={unread_count:number;items:Notice[]};
const endpoint='/api/account/notifications';

export function AccountNotices({page=false,embedded=false}:{page?:boolean;embedded?:boolean}) {
  const id=useId();
  const [feed,setFeed]=useState<Feed|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const refresh=React.useCallback(async ()=>{
    try {
      const response=await fetch(endpoint+(page?'':'?summary=1'),{credentials:'same-origin',signal:AbortSignal.timeout(6000)});
      if (!response.ok) {setFeed(null);setError(response.status===401?'Sign in to view notifications.':'Notifications are unavailable.');return;}
      setFeed(await response.json());setError('');
    } catch { setError('Notifications could not be loaded.'); }
  },[page]);
  useEffect(()=>{
    const activate=()=>{ if (!document.hidden) void refresh(); };
    activate();
    document.addEventListener('visibilitychange',activate);
    const interval=window.setInterval(activate,60000);
    return ()=>{document.removeEventListener('visibilitychange',activate);window.clearInterval(interval);};
  },[refresh]);
  async function mark(notice?:string) {
    if (busy) return;
    setBusy(true);
    try {
      const response=await fetch(endpoint,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},
        body:JSON.stringify(notice?{id:notice}:{all:true})});
      if (!response.ok) throw new Error();
      await refresh();
    } catch {setError('Could not mark notifications as read.');}
    finally {setBusy(false);}
  }
  const unread=feed?.unread_count ?? 0;
  const content=<>
    <header className="notice-head">
      {page?(embedded?<h2 className="sr-only">Notification list</h2>:<h1>Notifications</h1>):<h2>Notifications</h2>}
      {unread>0 && <span className="chip-soft" data-tone="primary">{unread} unread</span>}
    </header>
    {error && <p className="notice-empty" role="status">{error}</p>}
    {!error && (!feed ? <p className="notice-empty" role="status">Loading…</p> : !feed.items.length ? <p className="notice-empty">No {page?'':'unread '}notifications.</p> : null)}
    {!!feed?.items.length && <ul className="notice-list">
      {feed.items.map(item=><li key={item.id} data-severity={item.severity}>
        <div className="flex items-start justify-between gap-2">
          {item.severity && <ShieldAlert className="notice-severity-icon" size={20} aria-hidden="true"/>}
          <div className="min-w-0 flex-1"><p className="font-semibold">{item.severity && <span className="sr-only">{item.severity==='critical'?'Critical security alert: ':'Security warning: '}</span>}{item.title}</p><p className="notice-meta">
            {item.category.replaceAll('_',' ')} · <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString('en',{dateStyle:'medium',timeStyle:'short'})}</time>{item.important?' · Important':''}
          </p></div>
          {!item.read && <button type="button" className="ui-icon-button shrink-0" disabled={busy} aria-label={'Mark '+item.title+' as read'} onClick={()=>void mark(item.id)}><Check size={18} aria-hidden="true"/></button>}
        </div>
        {item.body && <p className="notice-body">{item.body}</p>}
      </li>)}
    </ul>}
    <footer className="notice-foot">
      {unread>0 && <button type="button" className="ui-button-ghost inline-flex items-center gap-1" disabled={busy} onClick={()=>void mark()}><Check size={15} aria-hidden="true"/> Mark all as read</button>}
      <span className="notice-foot-links">
        <a className="text-link" href={billingUrl('/user?view=settings')}>Settings</a>
        {!page && <a className="text-link" href="/account/notifications">View all</a>}
      </span>
    </footer>
  </>;
  if (page) return <section className="settings-card notice-popover">{content}</section>;
  return <>
    <button type="button" className="ui-icon-button relative" popoverTarget={id} onClick={()=>void refresh()}
      aria-label={unread>0 ? `Notifications, ${unread} unread` : 'Notifications'}>
      <Bell size={20} aria-hidden="true"/>
      {unread>0 && <span className="ac-notice-count" aria-hidden="true">{unread>99?'99+':unread}</span>}
    </button>
    <div popover="auto" id={id} className="menu-popover notice-popover" aria-label="Notifications">{content}</div>
  </>;
}

export function AccountNoticesPage() {
  const {theme,setTheme}=useThemeMode();
  return <div className="dashboard-theme min-h-dvh" data-theme={theme}>
    <div className="ac-topbar">
      <a href="/" className="ac-topbar-brand">Auth Center</a>
      <div className="ac-topbar-actions"><ThemeToggle theme={theme} onChange={setTheme}/></div>
    </div>
    <main className="mx-auto grid max-w-3xl gap-4 p-4 md:p-8">
      <AccountNotices page />
    </main>
  </div>;
}

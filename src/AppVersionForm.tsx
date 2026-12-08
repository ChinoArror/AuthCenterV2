import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowRight, ClipboardCheck, Plus, Trash2 } from 'lucide-react';
import { adminRequest } from './adminSessionClient';
import { alternateCnCallback } from './appCallback';
import AppUsageAnalytics from './AppUsageAnalytics';
import AppPricingPanel, { formatMoney, type Pricing } from './AppPricingPanel';
import { enterToNext, toast } from './ui';
import { billingUrl } from './billingLink';

const models = ['free','lifetime','subscription','restricted'] as const;
const meters = ['ai','storage','agent','compute','items','custom'];
const modelInfo: Record<string,{label:string;hint:string}> = {
  free: {label:'Free', hint:'Every signed-in user can open the App.'},
  lifetime: {label:'Lifetime purchase', hint:'One payment unlocks the App permanently. Default price comes from Billing.'},
  subscription: {label:'Subscription', hint:'Monthly or yearly plans managed in Billing.'},
  restricted: {label:'Restricted', hint:'Only users granted access by an administrator or gift.'},
};
const meterInfo: Record<string,{label:string;hint:string}> = {
  ai: {label:'AI usage', hint:'Model tokens and requests are metered against the user balance.'},
  storage: {label:'Storage', hint:'Files are stored under a Billing storage policy with quotas.'},
  agent: {label:'Agent runs', hint:'Agent executions are counted per user.'},
  compute: {label:'Compute', hint:'Compute time is metered.'},
  items: {label:'Items', hint:'Created items are counted against plan limits.'},
  custom: {label:'Custom meter', hint:'An App-defined meter reported through the SDK.'},
};
const stepNames = ['Configure','Pricing','Review'] as const;

function Stepper({current}:{current:number}) {
  return <ol className="wizard-steps" aria-label="Steps">
    {stepNames.map((name,index)=><li key={name} data-state={index<current?'done':index===current?'current':'next'} aria-current={index===current?'step':undefined}>
      <span className="wizard-step-dot" aria-hidden="true">{index<current?'✓':index+1}</span>{name}
    </li>)}
  </ol>;
}
const inputClass = 'ui-input block w-full min-h-12 rounded-xl border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-[var(--primary)]';
const secondary = 'ui-button-secondary min-h-12';

type Config = {
  app_name: string; callbacks: string[]; access_model: typeof models[number];
  resource_meters: string[]; has_custom_products: boolean; policy_id: string | null;
  allow_cn_callback?: boolean; sdk_version?: string | null;
};
type Impact = {
  permissions: {total:number;enabled:number;legacy_requests_today:number};
  commercial: {registry_version:number;permanent_entitlements:number;products:number;orders:number;storage_bytes:number}|null;
};
type Details = {
  config:Config|null; pending:{operation_id:string}|null; state:string|null; impact:Impact;
  app:{status:string;allow_cn_callback:number}|null;
  callbacks:string[]; service_identity:boolean; storage:{enabled:number;policy_id:string}|null; sdk_version:string|null;
  history:Array<{action:string;revision:number;occurred_at:number}>;
};
type Props = { existing?:{app_id:string;app_name:string;callback_url:string;app_version:'legacy'|'v2';allow_cn_callback?:number}; onChanged:()=>void };

function callbackError(value:string,values:string[]) {
  if (!value) return 'Enter a callback URL.';
  if (!URL.canParse(value) || value.includes('*')) return 'Use an exact HTTPS URL without wildcards.';
  const url=new URL(value);
  if (url.protocol!=='https:' || url.username || url.password || url.hash || url.href!==value ||
      ['code','state','token','error'].some(name=>url.searchParams.has(name))) return 'Use a complete HTTPS URL without credentials, fragment or reserved OAuth parameters.';
  if (values.filter(item=>item===value).length>1) return 'This callback is already listed.';
  return '';
}

function CallbackInputs({initial,cnEnabled}:{initial:string[];cnEnabled:boolean}) {
  const [items,setItems]=useState(()=> (initial.length ? initial : ['']).map(value=>({id:crypto.randomUUID(),value,touched:false})));
  const [allowCn,setAllowCn]=useState(cnEnabled);
  const values=items.map(item=>item.value.trim());
  const alternate=alternateCnCallback(values[0]);
  return <fieldset className="grid gap-3">
    <legend className="mb-2 font-medium">Callback URLs</legend>
    {items.map(({id,value,touched},index)=>{
      const error=touched ? callbackError(value.trim(),values) : '';
      return <div key={id}>
        <label htmlFor={id}>Callback URL {index+1}</label>
        <div className="flex items-center gap-2">
          <input className={inputClass} id={id} name="callbacks" type="url" required maxLength={1024}
            value={value} aria-invalid={Boolean(error)} aria-describedby={error ? id+'-error' : undefined}
            onChange={event=>setItems(items.map(item=>item.id===id ? {...item,value:event.target.value} : item))}
            onBlur={()=>setItems(items.map(item=>item.id===id ? {...item,touched:true} : item))}/>
          <button className="ui-icon-button" type="button" aria-label={'Remove callback URL '+(index+1)}
            disabled={items.length===1} onClick={()=>setItems(items.filter(item=>item.id!==id))}><Trash2 size={18} aria-hidden="true"/></button>
        </div>
        {error && <p id={id+'-error'} className="mt-1 text-sm text-[var(--danger)]">{error}</p>}
      </div>;
    })}
    <button className={secondary+' inline-flex items-center gap-2 justify-self-start'} type="button" disabled={items.length>=8}
      onClick={()=>setItems([...items,{id:crypto.randomUUID(),value:'',touched:false}])}><Plus size={16} aria-hidden="true"/> Add Callback URL</button>
    <label className="check-row">
      <input name="allow_cn_callback" type="checkbox" checked={allowCn && Boolean(alternate)} disabled={!alternate}
        onChange={event=>setAllowCn(event.target.checked)}/>
      Allow the matching callback for the first URL on the configured alternate host
    </label>
  </fieldset>;
}

async function loadDetails(id:string, registration:boolean, signal?:AbortSignal):Promise<Details> {
  const response=await adminRequest('/admin/registry/apps/'+encodeURIComponent(id)+(registration?'?new=1':''),{signal});
  if (!response.ok) throw new Error('The App status could not be loaded. Sign in again or retry.');
  return response.json();
}

export default function AppVersionForm({existing,onChanged}:Props) {
  const [open,setOpen]=useState(!existing || existing.app_version==='v2' || window.location.hash==='#app-version');
  const [step,setStep]=useState<'configure'|'pricing'|'review'>('configure');
  const [pricing,setPricing]=useState<Pricing|null>(null);
  const [selectedMeters,setSelectedMeters]=useState<string[]|null>(null);
  const onPricing=useCallback((value:Pricing|null)=>setPricing(value),[]);
  const [details,setDetails]=useState<Details|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [state,setState]=useState('');
  const [draft,setDraft]=useState<{id:string;config:Config;service:string;operation:string}|null>(null);
  const heading=useRef<HTMLHeadingElement>(null);
  const action=!existing?'register':existing.app_version==='legacy'?'convert':'update';
  const existingId=existing?.app_id;

  useEffect(()=>{
    if (!open || !existingId) return;
    const controller=new AbortController();
    void loadDetails(existingId,false,controller.signal)
      .then(result=>{setDetails(result);if (result.pending) setState('Billing confirmation pending.');})
      .catch(()=>{if(!controller.signal.aborted)setError('Unable to read the App configuration.');});
    return ()=>controller.abort();
  },[open,existingId]);

  useEffect(()=>{ if (step!=='configure') heading.current?.focus(); },[step]);

  async function preview(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values=new FormData(event.currentTarget);
    const id=existingId || String(values.get('id') || '').trim();
    const config:Config={
      app_name:String(values.get('name') || '').trim(),
      callbacks:values.getAll('callbacks').map(value=>String(value).trim()),
      access_model: String(values.get('model')) as Config['access_model'],
      resource_meters:values.getAll('meters').map(String),
      has_custom_products:values.get('custom')==='on',
      policy_id:String(values.get('policy') || '').trim() || null,
      allow_cn_callback:values.get('allow_cn_callback')==='on',
      sdk_version:String(values.get('sdk_version') || '').trim() || null,
    };
    const invalidCallback=config.callbacks.findIndex(value=>callbackError(value,config.callbacks));
    if (invalidCallback>=0) {
      setError('Callback URL '+(invalidCallback+1)+': '+callbackError(config.callbacks[invalidCallback],config.callbacks));
      return;
    }
    if (config.resource_meters.includes('storage')!==Boolean(config.policy_id)) {
      setError('Select the storage meter and enter an existing Billing policy ID together.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const latest=await loadDetails(id,!existing);
      setDetails(latest);
      setDraft({id,config,service:String(values.get('service') || ''),operation:crypto.randomUUID()});
      if (!latest.impact.commercial) throw new Error('Billing did not provide a current impact preview. Try again.');
      setPricing(null);
      setStep('pricing');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The preview is unavailable.');
    } finally {setBusy(false);}
  }

  async function apply(retry=false) {
    const operation=retry ? details?.pending?.operation_id : draft?.operation;
    const id=draft?.id || existingId;
    if (!id || !operation || busy) return;
    setBusy(true);
    setError('');
    try {
      const payload=retry ? {action:'retry',operation_id:operation} : {
        ...draft!.config, action, operation_id:operation, expected_revision:details?.impact.commercial?.registry_version,
        confirm:true, ...(draft!.service ? {service_credential:draft!.service} : {}),
      };
      const response=await adminRequest('/admin/registry/apps/'+encodeURIComponent(id)+'/version',{method:'POST',body:JSON.stringify(payload)});
      if (!response.ok) {
        const result=await response.json().catch(()=>null);
        if (result?.code==='invalid_config') throw new Error('Check the HTTPS callbacks, storage configuration and service credential.');
        if (result?.code==='credential_already_in_use') throw new Error('Use a service credential unique to this App.');
        if (response.status===409) throw new Error('The registry changed since your preview. Review the latest configuration before submitting.');
        throw new Error('The registry did not confirm the request. Check its status before retrying.');
      }
      setDraft(null);
      setStep('configure');
      setSelectedMeters(null);
      setState(response.status===202?'Pending Billing confirmation. The current App version remains active.':'Configuration applied.');
      toast(response.status===202?'Waiting for Billing to confirm.':action==='convert'?'App converted to V2.':'Configuration applied.',response.status===202?'info':'success');
      setDetails(await loadDetails(id,false));
      if (response.status===200) onChanged();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The request failed.');
    } finally {setBusy(false);}
  }

  if (existingId==='billing') {
    return <section className="ui-card p-5">
      <h2 className="text-lg font-semibold">Billing system App</h2>
      <p className="mt-1 text-sm text-[var(--text-secondary)]">This protected integration is configured by the platform to preserve Billing SSO.</p>
      {error && <p role="alert">{error}</p>}
      <dl className="mt-4 grid gap-4 sm:grid-cols-2">
        <div><dt>Display Name</dt><dd className="font-semibold">{existing?.app_name}</dd></div>
        <div><dt>Version and status</dt><dd>V2 · {details?.app?.status || 'Checking…'}</dd></div>
        <div><dt>Commercial type</dt><dd>Free system App</dd></div>
        <div><dt>Service identity</dt><dd>{details ? details.service_identity ? 'Active · app:session' : 'Unavailable' : 'Checking…'}</dd></div>
        <div><dt>Storage capability</dt><dd>{details?.storage?.enabled ? details.storage.policy_id : 'Disabled'}</dd></div>
        <div><dt>SDK declaration</dt><dd>{details?.sdk_version || 'None declared'}</dd></div>
        <div><dt>Registry version</dt><dd>{details?.impact.commercial?.registry_version ?? 'Unavailable'}</dd></div>
        <div><dt>Billing sync</dt><dd>{details?.impact.commercial ? 'Registry reachable' : 'Unavailable'}</dd></div>
        <div><dt>Resource meters</dt><dd>None configured</dd></div>
        <div><dt>Custom products</dt><dd>Protected system App</dd></div>
        <div className="sm:col-span-2"><dt>Callback URLs</dt><dd><ul className="mt-1 space-y-1">{details?.callbacks.map(value=><li className="break-all" key={value}>{value}</li>)}</ul></dd></div>
      </dl>
    </section>;
  }
  const config=step==='configure' ? draft?.config || details?.config : draft?.config;
  const metersNow=selectedMeters ?? config?.resource_meters ?? [];
  const stepIndex=step==='configure'?0:step==='pricing'?1:2;
  const impact=details?.impact;
  return <div className="page-stack">
  <section className="settings-card text-[var(--text-primary)]">
    <div className="settings-card-head">
      <div>
        <h2>{!existing ? 'Register a V2 App' : action==='convert' ? 'Convert to V2' : 'V2 configuration'}</h2>
        <p>{action==='convert' ? 'Adapt the App to the V2 integration, choose how it is sold, review the commercial impact, then convert. Conversion cannot be undone.'
          : existing ? 'Change the access model, meters, storage and callbacks. Billing confirms every revision.' : 'Create a V2 App with PKCE sign-in and a Billing registry entry.'}</p>
      </div>
      {existing && details && <span className="chip-soft" data-tone={details.pending ? undefined : details.state==='applied' ? 'success' : undefined}>
        {details.pending ? 'Billing sync pending' : existing.app_version==='v2' ? 'V2 · revision '+(details.impact.commercial?.registry_version ?? '?') : 'Legacy'}
      </span>}
    </div>
    <div className="settings-card-body grid gap-4">
    {!open && <button type="button" className={secondary+' justify-self-start'} onClick={()=>setOpen(true)}>{action==='convert' ? 'Start conversion' : 'Edit V2 configuration'}</button>}
    {open && !details?.pending && <Stepper current={stepIndex}/>}
    {state && <p role="status" className="text-sm">{state}</p>}
    {error && <p role="alert" className="field-error">{error}</p>}
    {open && details?.pending ? <button className={secondary+' justify-self-start'} type="button" disabled={busy} onClick={()=>void apply(true)}>Retry Billing sync</button> : null}
    {open && details?.pending && details.config?.policy_id && existing ? <p className="settings-row-hint">This App waits for the Billing storage policy <code>{details.config.policy_id}</code>. <a className="text-link" style={{textDecoration:'underline'}} href={billingUrl('/dash/storage?app_id='+encodeURIComponent(existing.app_id))} target="_blank" rel="noopener">Create the storage policy in Billing</a>, then retry the sync.</p> : null}
    {open && !details?.pending && step==='configure' && <form key={existing ? (details?'loaded':'initial') : 'new'} onSubmit={preview} onKeyDown={enterToNext} className="grid gap-5">
      <fieldset className="grid gap-3">
        <legend className="mb-1 font-semibold">App identity</legend>
        {!existing && <label className="grid gap-1">App ID<input className={inputClass} name="id" required pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{0,99}" defaultValue={draft?.id}/></label>}
        <label className="grid gap-1">Display Name<input name="name" className={inputClass} required maxLength={120} defaultValue={config?.app_name || existing?.app_name}/></label>
        <CallbackInputs initial={config?.callbacks || details?.callbacks || (existing?.callback_url ? [existing.callback_url] : [])}
          cnEnabled={config?.allow_cn_callback ?? Boolean(existing?.allow_cn_callback)} />
      </fieldset>
      <fieldset className="grid gap-2">
        <legend className="mb-1 font-semibold">Access model</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {models.map(model=><label key={model} className="choice-card">
            <input type="radio" name="model" value={model} defaultChecked={(config?.access_model || 'free')===model}/>
            <span><strong>{modelInfo[model].label}</strong><span className="settings-row-hint">{modelInfo[model].hint}</span></span>
          </label>)}
        </div>
      </fieldset>
      <fieldset className="settings-card" style={{margin:0}}>
        <legend className="sr-only">Resource meters and storage</legend>
        <div className="settings-card-head"><div><h3>Resource meters and storage</h3><p>Choose what Billing meters for this App.</p></div></div>
        {meters.map(meter=><label className="settings-row" key={meter}>
          <span className="settings-row-copy"><span className="settings-row-title">{meterInfo[meter].label}</span><span className="settings-row-hint">{meterInfo[meter].hint}</span></span>
          <input type="checkbox" role="switch" name="meters" value={meter} checked={metersNow.includes(meter)}
            onChange={event=>setSelectedMeters(event.target.checked ? [...metersNow,meter] : metersNow.filter(item=>item!==meter))}/>
        </label>)}
        {metersNow.includes('storage') && <div className="settings-row"><label className="grid w-full gap-1">Billing storage policy ID
          <input className={inputClass} name="policy" required defaultValue={config?.policy_id || ''}/>
          <span className="settings-row-hint">Use a policy already enabled in Billing for this App. It sets quotas and the storage:meter scope.</span></label></div>}
        <label className="settings-row">
          <span className="settings-row-copy"><span className="settings-row-title">Custom products</span><span className="settings-row-hint">Billing creates a task to configure App-specific products.</span></span>
          <input type="checkbox" role="switch" name="custom" defaultChecked={config?.has_custom_products}/>
        </label>
      </fieldset>
      <fieldset className="grid gap-3">
        <legend className="mb-1 font-semibold">Integration</legend>
        <label className="grid gap-1">SDK version declaration<input className={inputClass} name="sdk_version" placeholder="0.1.0" maxLength={64}
          pattern="[0-9]+\.[0-9]+\.[0-9]+(\-[a-zA-Z0-9.\-]+)?" defaultValue={config?.sdk_version || details?.sdk_version || ''}/></label>
        <label className="grid gap-1">App service credential {action==='update' && '(optional replacement)'}
          <input className={inputClass} type="password" autoComplete="new-password" name="service" minLength={32} maxLength={160}
            required={action!=='update'} defaultValue={draft?.service}/>
          <span className="settings-row-hint">Use a unique credential from the SubApp Worker Secrets. V2 access uses the app:session scope.</span>
        </label>
      </fieldset>
      <button type="submit" disabled={busy || Boolean(existing && !details)} className="ui-button-primary inline-flex min-h-12 items-center gap-2 justify-self-start" aria-busy={busy}>
        {busy?'Checking with Billing…':'Continue to pricing'} <ArrowRight size={16} aria-hidden="true"/>
      </button>
    </form>}
    {open && !details?.pending && step==='pricing' && draft && <div className="grid gap-4">
      <h3 tabIndex={-1} ref={heading} className="text-base font-semibold">Pricing for {draft.config.app_name}</h3>
      <AppPricingPanel appId={draft.id} model={draft.config.access_model} onLoaded={onPricing}/>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary+' inline-flex items-center gap-2'} onClick={()=>setStep('configure')}><ArrowLeft size={16} aria-hidden="true"/> Back</button>
        <button type="button" className="ui-button-primary inline-flex min-h-12 items-center gap-2" disabled={!pricing} onClick={()=>setStep('review')}>Review impact <ArrowRight size={16} aria-hidden="true"/></button>
      </div>
    </div>}
    {open && !details?.pending && step==='review' && draft && <div className="grid gap-4">
      <h3 tabIndex={-1} ref={heading} className="text-base font-semibold">Review {draft.id}</h3>
      <div className="settings-card" style={{margin:0}}>
        <div className="settings-card-head"><div><h3>What changes</h3><p>Authorization Code with PKCE S256 · app:session{draft.config.policy_id ? ' · storage:meter' : ''}</p></div></div>
        <div className="settings-row"><span className="settings-row-copy"><span className="settings-row-title">Access model</span></span><span>{modelInfo[draft.config.access_model].label}</span></div>
        {draft.config.access_model==='lifetime' && <div className="settings-row"><span className="settings-row-copy"><span className="settings-row-title">Lifetime price</span>
          <span className="settings-row-hint">{pricing?.effective?.source==='override' ? 'App-specific price' : 'Platform default'} · published to Stripe after conversion</span></span><strong>{formatMoney(pricing?.effective)}</strong></div>}
        {draft.config.access_model==='subscription' && <div className="settings-row"><span className="settings-row-copy"><span className="settings-row-title">Subscription plans</span></span>
          <span>{pricing?.subscription_plans.filter(plan=>plan.state==='active').length ?? 0} active</span></div>}
        <div className="settings-row"><span className="settings-row-copy"><span className="settings-row-title">Resource meters</span></span><span>{draft.config.resource_meters.map(meter=>meterInfo[meter].label).join(', ') || 'None'}</span></div>
        <div className="settings-row"><span className="settings-row-copy"><span className="settings-row-title">Callbacks</span>
          <span className="settings-row-hint break-all">{draft.config.callbacks.join(' · ')}</span></span></div>
      </div>
      <div className="settings-card" style={{margin:0}}>
        <div className="settings-card-head"><div><h3>Commercial impact</h3><p>Current records in Auth Center and Billing.</p></div></div>
        <div className="settings-row"><span className="settings-row-copy"><span className="settings-row-title">Legacy permissions</span>
          <span className="settings-row-hint">Kept in history; V2 access follows the new model.</span></span><span>{impact?.permissions.enabled} enabled · {impact?.permissions.legacy_requests_today} requests today</span></div>
        <div className="settings-row"><span className="settings-row-copy"><span className="settings-row-title">Permanent grants</span>
          <span className="settings-row-hint">Existing paid access is preserved.</span></span><span>{impact?.commercial?.permanent_entitlements}</span></div>
        <div className="settings-row"><span className="settings-row-copy"><span className="settings-row-title">Products and orders</span></span><span>{impact?.commercial?.products} products · {impact?.commercial?.orders} orders</span></div>
        <div className="settings-row"><span className="settings-row-copy"><span className="settings-row-title">Recorded storage</span></span><span>{new Intl.NumberFormat('en',{style:'unit',unit:'megabyte',maximumFractionDigits:1}).format((impact?.commercial?.storage_bytes ?? 0)/1e6)}</span></div>
      </div>
      {action==='convert' && <p className="field-error" role="note">Conversion is permanent once Billing confirms. A recorded grant is required for permanent paid access.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary+' inline-flex items-center gap-2'} onClick={()=>setStep('pricing')} disabled={busy}><ArrowLeft size={16} aria-hidden="true"/> Back</button>
        <button type="button" className={(action==='convert'?'ui-button-danger':'ui-button-primary')+' inline-flex min-h-12 items-center gap-2'} disabled={busy} aria-busy={busy} onClick={()=>void apply()}>
          <ClipboardCheck size={16} aria-hidden="true"/> {busy?'Applying…':action==='convert'?'Convert permanently':'Confirm V2 configuration'}
        </button>
        {existingId && <a className={secondary} href="#app-integration-check">Open integration check</a>}
      </div>
    </div>}
    </div>
    {details?.history.length ? <ul className="settings-card-foot grid gap-1" style={{display:'grid'}} aria-label="Registry history">
      {details.history.map(entry=><li key={entry.revision}>{entry.action} · v{entry.revision} · {new Date(entry.occurred_at*1000).toLocaleString('en')}</li>)}
    </ul> : null}
  </section>
  {existing?.app_version==='v2' && details?.state==='applied' && step==='configure' && details.config
    && ['lifetime','subscription'].includes(details.config.access_model) && <AppPricingPanel appId={existing.app_id} model={details.config.access_model}/>}
  {existing?.app_version==='v2' && details?.state==='applied' && details.config?.resource_meters.includes('ai') && <AppUsageAnalytics appId={existing.app_id} kind="ai" />}
  {existing?.app_version==='v2' && details?.state==='applied' && details.config?.resource_meters.includes('storage') && <AppUsageAnalytics appId={existing.app_id} kind="storage" />}
  </div>;
}

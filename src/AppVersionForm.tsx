import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, ClipboardCheck } from 'lucide-react';
import { adminRequest } from './adminSessionClient';

const models = ['free','lifetime','subscription','restricted'] as const;
const meters = ['ai','storage','agent','compute','items','custom'];
const inputClass = 'ui-input block w-full min-h-12 rounded-xl border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-[var(--primary)]';
const secondary = 'ui-button-secondary min-h-12';

type Config = {
  app_name: string; callbacks: string[]; access_model: typeof models[number];
  resource_meters: string[]; has_custom_products: boolean; policy_id: string | null;
};
type Impact = {
  permissions: {total:number;enabled:number;legacy_requests_today:number};
  commercial: {registry_version:number;permanent_entitlements:number;products:number;orders:number;storage_bytes:number}|null;
};
type Details = {
  config:Config|null; pending:{operation_id:string}|null; state:string|null; impact:Impact;
  history:Array<{action:string;revision:number;occurred_at:number}>;
};
type Props = { existing?:{app_id:string;app_name:string;callback_url:string;app_version:'legacy'|'v2'}; onChanged:()=>void };

async function loadDetails(id:string, registration:boolean, signal?:AbortSignal):Promise<Details> {
  const response=await adminRequest('/admin/registry/apps/'+encodeURIComponent(id)+(registration?'?new=1':''),{signal});
  if (!response.ok) throw new Error('The App status could not be loaded. Sign in again or retry.');
  return response.json();
}

export default function AppVersionForm({existing,onChanged}:Props) {
  const [open,setOpen]=useState(!existing || window.location.hash==='#app-version');
  const [step,setStep]=useState<'configure'|'review'>('configure');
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

  useEffect(()=>{ if (step==='review') heading.current?.focus(); },[step]);

  async function preview(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values=new FormData(event.currentTarget);
    const id=existingId || String(values.get('id') || '').trim();
    const config:Config={
      app_name:String(values.get('name') || '').trim(),
      callbacks:String(values.get('callbacks') || '').split('\n').map(line=>line.trim()).filter(Boolean),
      access_model: String(values.get('model')) as Config['access_model'],
      resource_meters:values.getAll('meters').map(String),
      has_custom_products:values.get('custom')==='on',
      policy_id:String(values.get('policy') || '').trim() || null,
    };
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
      setStep('review');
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
      setState(response.status===202?'Pending Billing confirmation. The current App version remains active.':'Configuration applied.');
      setDetails(await loadDetails(id,false));
      if (response.status===200) onChanged();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The request failed.');
    } finally {setBusy(false);}
  }

  if (existingId==='billing') return null;
  const config=step==='configure' ? draft?.config || details?.config : draft?.config;
  return <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 text-[var(--text-primary)]">
    <h2 className="mb-2 text-lg font-semibold">{!existing ? 'Register a V2 App' : action==='convert' ? 'App version · Legacy' : 'App version · V2'}</h2>
    {!open && <button type="button" className={secondary} onClick={()=>setOpen(true)}>{action==='convert' ? 'Convert to V2' : 'Edit V2 configuration'}</button>}
    {state && <p role="status" className="my-3 text-sm">{state}</p>}
    {error && <p role="alert" className="my-3 text-sm font-medium">{error}</p>}
    {open && details?.pending ? <button className={secondary} type="button" disabled={busy} onClick={()=>void apply(true)}>Retry Billing sync</button> : null}
    {open && !details?.pending && step==='configure' && <form key={existing ? (details?'loaded':'initial') : 'new'} onSubmit={preview} className="grid gap-4">
      {!existing && <label>App ID<input className={inputClass} name="id" required pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{0,99}" defaultValue={draft?.id}/></label>}
      <label>App name<input name="name" className={inputClass} required maxLength={120} defaultValue={config?.app_name || existing?.app_name}/></label>
      <label>Exact HTTPS callbacks, one per line<textarea name="callbacks" className={inputClass} required rows={2} defaultValue={config?.callbacks.join('\n') || existing?.callback_url}/></label>
      <label>Commercial model<select className={inputClass} name="model" defaultValue={config?.access_model || 'free'}>
        {models.map(model=><option key={model} value={model}>{model[0].toUpperCase()+model.slice(1)}</option>)}
      </select></label>
      <fieldset className="grid gap-1 sm:grid-cols-2">
        <legend className="mb-2 font-medium">Resource meters</legend>
        {meters.map(meter=><label className="flex min-h-11 items-center gap-2" key={meter}><input type="checkbox" name="meters" value={meter} defaultChecked={config?.resource_meters.includes(meter)}/>{meter}</label>)}
      </fieldset>
      <label>Billing storage policy ID<input className={inputClass} name="policy" defaultValue={config?.policy_id || ''}/></label>
      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="custom" defaultChecked={config?.has_custom_products}/> Requires custom products</label>
      <label>App service credential {action==='update' && '(optional replacement)'}
        <input className={inputClass} type="password" autoComplete="new-password" name="service" minLength={32} maxLength={160}
          required={action!=='update'} defaultValue={draft?.service}/>
      </label>
      <p className="text-sm text-[var(--text-secondary)]">Use a unique credential from the SubApp Worker Secrets. V2 access uses the app:session scope. Selecting storage with an approved policy adds storage:meter for the verified service identity.</p>
      <button type="submit" disabled={busy || Boolean(existing && !details)} className="ui-button-primary inline-flex min-h-12 items-center gap-2 justify-self-start">
        <ArrowRight size={16} aria-hidden="true"/> {busy?'Loading impact…':'Preview configuration'}
      </button>
    </form>}
    {open && !details?.pending && step==='review' && draft && <div className="grid gap-3">
      <h3 tabIndex={-1} ref={heading} className="text-base font-semibold">Review {draft.id}</h3>
      <p>{draft.config.access_model} · {draft.config.resource_meters.join(', ') || 'No resource meters'}</p>
      <p className="text-sm">Authorization Code with PKCE S256 · app:session{draft.config.policy_id ? ' · storage:meter' : ''}</p>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        <li>{details?.impact.permissions.enabled} enabled legacy permissions and {details?.impact.permissions.legacy_requests_today} recorded requests today.</li>
        <li>{details?.impact.commercial?.permanent_entitlements} permanent grants, {details?.impact.commercial?.products} products and {details?.impact.commercial?.orders} orders.</li>
        <li>{details?.impact.commercial?.storage_bytes} bytes of recorded storage.</li>
        {draft.config.callbacks.map(callback=><li className="break-all" key={callback}>{callback}</li>)}
      </ul>
      {action==='convert' && <p>Conversion is irreversible after Billing confirms. Legacy permissions stay in history. A recorded grant is required for permanent paid access.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary} onClick={()=>setStep('configure')} disabled={busy}>Back</button>
        <button type="button" className="ui-button-primary inline-flex min-h-12 items-center gap-2" disabled={busy} onClick={()=>void apply()}>
          <ClipboardCheck size={16} aria-hidden="true"/> {busy?'Applying…':action==='convert'?'Confirm irreversible conversion':'Confirm V2 configuration'}
        </button>
        {existingId && <a className={secondary} href="#app-integration-check">Open integration check</a>}
      </div>
    </div>}
    {details?.history.length ? <ul className="mt-4 border-t border-[var(--border)] pt-3 text-sm text-[var(--text-secondary)]" aria-label="Registry history">
      {details.history.map(entry=><li key={entry.revision}>{entry.action} · v{entry.revision} · {new Date(entry.occurred_at*1000).toLocaleString()}</li>)}
    </ul> : null}
  </section>;
}

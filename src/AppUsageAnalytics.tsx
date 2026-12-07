import {useEffect,useState} from 'react';
import { Select } from './admin/kit';
import {Activity,HardDrive} from 'lucide-react';
import {CartesianGrid,Legend,Line,LineChart,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts';
import {adminRequest} from './adminSessionClient';


import DatePicker from './DatePicker';
type Row={ [key:string]: number|string|null };
type Report={started_at:number;period:number;stats:Row;points:Array<Row & {at:number}>;users:Array<Row & {id:string}>;models:Array<Row & {id:string}>};
type Window='24h'|'7d'|'30d'|'custom';
const aiFields={
  requests:'Requests',succeeded:'Succeeded',failed:'Failed',unknown:'Unconfirmed',input_tokens:'Input tokens',
  output_tokens:'Output tokens',cached_tokens:'Cached tokens',thinking_tokens:'Thinking tokens',total_tokens:'Total tokens',billed_units:'Billed units',
};
const storageFields={used:'Logical used',reserved:'Reserved',available:'Available',objects:'Objects',uploaded:'Uploaded',released:'Released'};
const number=new Intl.NumberFormat('en');
function files(bytes:number) {
  for (const [factor,label] of [[1024**3,'GiB'],[1024**2,'MiB'],[1024,'KiB']] as const) {
    if (bytes>=factor) return (bytes/factor).toLocaleString('en',{maximumFractionDigits:2})+' '+label;
  }
  return number.format(bytes)+' B';
}
const days={ '24h':1,'7d':7,'30d':30 };
const dateLabel=(time:number,hours:boolean)=>new Intl.DateTimeFormat('en',{month:'short',day:'numeric',...(hours?{hour:'numeric'}:{})}).format(time*1000);

export default function AppUsageAnalytics({appId,kind}:{appId:string;kind:'ai'|'storage'}) {
  const [range,setRange]=useState<Window>('7d');
  const [from,setFrom]=useState('');
  const [to,setTo]=useState('');
  const [user,setUser]=useState('');
  const [model,setModel]=useState('');
  const [users,setUsers]=useState<string[]>([]);
  const [models,setModels]=useState<string[]>([]);
  const [report,setReport]=useState<Report|null>(null);
  const [error,setError]=useState('');
  const ai=kind==='ai';
  useEffect(()=>{
    const now=Math.floor(Date.now()/1000);
    const start=range==='custom'?Math.floor(Date.parse(from)/1000):now-days[range]*86400;
    const end=range==='custom'?Math.min(now,Math.floor(Date.parse(to)/1000)+86400):now;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end<=start || end-start>93*86400) {
      setReport(null);setError('Choose a valid date range of up to 93 days.');return;
    }
    setReport(null);setError('');
    const params=new URLSearchParams({kind,from:String(start),to:String(end),...(user?{user}:{}),...(model?{model}:{})});
    const controller=new AbortController();
    void adminRequest('/admin/registry/apps/'+encodeURIComponent(appId)+'/usage?'+params,{signal:controller.signal})
      .then(async response=>{
        if (!response.ok) throw new Error();
        const value:Report=await response.json();
        if(controller.signal.aborted) return;
        setReport(value);
        if (!user) setUsers(value.users.map(row=>row.id));
        if (!model) setModels(value.models.map(row=>row.id));
      }).catch(()=>{if(!controller.signal.aborted)setError('Billing usage data is unavailable.');});
    return ()=>controller.abort();
  },[appId,kind,range,from,to,user,model]);
  const format=(field:string,value:number|string|null|undefined)=>typeof value!=='number'
    ? 'Unavailable' : !ai && field!=='objects' ? files(value) : number.format(value);
  const Icon=ai?Activity:HardDrive;
  const series=ai?[['total_tokens','Total tokens','var(--primary)'],['billed_units','Billed units','var(--success)']]
    : [['used','Logical storage','var(--primary)']];
  return <section className="ui-card p-5">
    <h2 className="flex items-center gap-2 text-lg font-semibold"><Icon size={19} aria-hidden="true" /> {ai?'AI Usage Analytics':'Storage Usage Analytics'}</h2>
    {!ai && <p className="mt-1 text-sm text-[var(--text-secondary)]">Values track logical allocations. Bucket bytes and temporary upload parts are outside this view.</p>}
    <div className="my-4 flex flex-wrap items-end gap-3">
      <div className="grid gap-1 text-sm"><span>Period</span><Select label="Period" value={range} onChange={value=>setRange(value as Window)}
        options={[{ value: '24h', label: 'Last 24 hours' }, { value: '7d', label: 'Last 7 days' }, { value: '30d', label: 'Last 30 days' }, { value: 'custom', label: 'Custom dates' }]} /></div>
      {range==='custom' && <>
        <span className="inline-flex items-center gap-2">From (UTC)<DatePicker value={from} onChange={setFrom} label="From (UTC)" max={to || undefined} /></span>
        <span className="inline-flex items-center gap-2">Through (UTC)<DatePicker value={to} onChange={setTo} label="Through (UTC)" min={from || undefined} /></span>
      </>}
      <div className="grid gap-1 text-sm"><span>User</span><Select label="User" value={user} onChange={value=>setUser(String(value))}
        options={[{ value: '', label: 'All users' }, ...[...new Set([...users,...(user?[user]:[])])].map(value=>({ value, label: value }))]} /></div>
      {ai && <div className="grid gap-1 text-sm"><span>Model</span><Select label="Model" value={model} onChange={value=>setModel(String(value))}
        options={[{ value: '', label: 'All models' }, ...[...new Set([...models,...(model?[model]:[])])].map(value=>({ value, label: value }))]} /></div>}
    </div>
    {!report && <p role="status">{error || 'Loading usage…'}</p>}
    {report && <>
      <p className="mb-3 text-sm text-[var(--text-secondary)]">Collection started <time dateTime={new Date(report.started_at*1000).toISOString()}>{new Date(report.started_at*1000).toLocaleString('en')}</time>. Chart buckets use UTC.</p>
      <dl className="grid grid-cols-2 gap-4 mb-5 sm:grid-cols-3 lg:grid-cols-5">
        {Object.entries(ai?aiFields:storageFields).map(([field,label])=><div key={field}>
          <dt className="text-sm text-[var(--text-secondary)]">{label}</dt><dd className="font-semibold tabular-nums">{format(field,report.stats[field])}</dd>
        </div>)}
      </dl>
      {report.points.length>0 ? <div className="h-72 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={report.points} accessibilityLayer>
            <CartesianGrid stroke="var(--border)" />
            <XAxis dataKey="at" type="number" domain={['dataMin','dataMax']} scale="time" tickFormatter={value=>dateLabel(value,report.period===3600)} stroke="var(--text-secondary)"/>
            <YAxis stroke="var(--text-secondary)" tickFormatter={value=>format(ai?'total_tokens':'used',value)}/>
            <Tooltip labelFormatter={value=>new Date(Number(value)*1000).toLocaleString('en')} formatter={value=>format(ai?'total_tokens':'used',Number(value))}
              contentStyle={{background:'var(--surface)',color:'var(--text-primary)',border:'1px solid var(--border)'}}/>
            <Legend formatter={(value) => <span style={{ color: 'var(--text-secondary)' }}>{value}</span>} />
            {series.map(([field,label,color])=><Line key={field} dataKey={field} name={label} stroke={color} strokeWidth={2} isAnimationActive={false}/>)}
          </LineChart>
        </ResponsiveContainer>
      </div> : <p>No usage recorded in this range.</p>}
      {[['Usage by user',report.users],['Usage by model',report.models]].map(([caption,rows])=>{
        const items=rows as Array<Row & {id:string}>;
        if (!items.length) return null;
        return <div className="mt-5 overflow-x-auto" key={caption as string}>
          <table className="w-full text-sm">
            <caption className="mb-2 text-left font-semibold">{caption as string}</caption>
            <thead><tr><th scope="col" className="text-left">Identity</th>{(ai?['requests','total_tokens','billed_units']:['used','objects']).map(field=>
              <th scope="col" className="p-2 text-right" key={field}>{(ai?aiFields:storageFields)[field as never]}</th>)}</tr></thead>
            <tbody>{items.map(row=><tr key={row.id} className="border-t border-[var(--border)]">
              <th scope="row" className="text-left text-xs break-all">{row.id}</th>
              {(ai?['requests','total_tokens','billed_units']:['used','objects']).map(field=><td className="p-2 text-right tabular-nums" key={field}>{format(field,row[field])}</td>)}
            </tr>)}</tbody>
          </table>
        </div>;
      })}
    </>}
  </section>;
}

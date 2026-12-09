import { billingOrigin, billingUrl } from './billingLink';
import { Select } from './admin/kit';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ExternalLink, RefreshCw, Rocket } from 'lucide-react';
import { adminRequest } from './adminSessionClient';
import { enterToNext, FieldError, Modal, toast } from './ui';

// Prices are owned by Billing. This panel only shows stored values (platform default, App
// override, subscription plans) and relays an administrator's change with a reason.
type Money = { currency: string; unit_amount: number; tax_behavior?: string };
export type Pricing = {
  app_id: string; checkout_currency: string; registered: boolean; access_model: string | null;
  default_price: (Money & { version: number }) | null;
  override: (Money & { version: number; reason: string }) | null;
  override_version: number;
  effective: (Money & { source: 'default' | 'override'; ref: string }) | null;
  lifetime_product: { product_id: string; state: string; in_stripe: boolean; active_price: (Money & { pricing_ref: string }) | null; provisioning_state: string | null } | null;
  subscription_plans: Array<{ plan_id: string; name: string; state: string; version: number; prices: Array<Money & { interval: 'month' | 'year' }> }>;
  stripe_configured: boolean; auto_provision: boolean;
};

const BILLING = billingOrigin();
const digits = (currency: string) => new Intl.NumberFormat('en', { style: 'currency', currency: currency.toUpperCase() }).resolvedOptions().maximumFractionDigits ?? 2;
export function formatMoney(value: Money | null | undefined) {
  if (!value) return 'Not set';
  return new Intl.NumberFormat('en', { style: 'currency', currency: value.currency.toUpperCase() }).format(value.unit_amount / 10 ** digits(value.currency));
}
const taxLabel: Record<string, string> = { unspecified: 'Tax not specified', inclusive: 'Tax included', exclusive: 'Tax added at checkout' };
const errorText: Record<string, string> = {
  lifetime_override_version_conflict: 'The price was changed by someone else. The latest values are shown; check them and try again.',
  invalid_lifetime_override: 'Enter an amount above zero (at most 1,000,000) and a reason of at least 3 characters.',
  reason_required: 'Enter a reason of at least 3 characters.',
  lifetime_product_not_found: 'Billing has no lifetime product for this App yet. Apply the conversion first.',
  app_not_lifetime: 'Only active lifetime Apps can be published to Stripe.',
  stripe_provisioning_pending: 'Stripe did not confirm yet. Billing keeps the request and retries; check again in a minute.',
  provisioning_reconciliation_required: 'Billing needs a manual reconciliation in Stripe before it can continue.',
  billing_unavailable: 'Billing is not reachable right now. Try again shortly.',
};

export async function loadPricing(appId: string, signal?: AbortSignal): Promise<Pricing> {
  const response = await adminRequest('/admin/registry/apps/' + encodeURIComponent(appId) + '/pricing', { signal });
  if (!response.ok) throw new Error('Billing pricing could not be loaded. Try again shortly.');
  return response.json();
}

async function send(appId: string, body: Record<string, unknown>) {
  const response = await adminRequest('/admin/registry/apps/' + encodeURIComponent(appId) + '/pricing', { method: 'POST', body: JSON.stringify(body) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(errorText[result.code || result.error] || 'Billing did not accept the change.');
  return result;
}

function productState(pricing: Pricing) {
  const product = pricing.lifetime_product;
  if (!product) return { label: 'Created when the conversion is applied', tone: undefined };
  if (product.provisioning_state === 'configuration_required') return { label: 'Needs Billing configuration', tone: 'warning' };
  if (product.state === 'live' && product.active_price?.pricing_ref === pricing.effective?.ref) return { label: 'Live in Stripe · ' + formatMoney(product.active_price), tone: 'success' };
  if (product.state === 'live') return { label: 'Live at ' + formatMoney(product.active_price) + ' · new price not published', tone: 'warning' };
  return { label: 'Draft · not on sale yet', tone: undefined };
}

/** Pricing card used in the conversion wizard and on converted Apps. */
export default function AppPricingPanel({ appId, model, onLoaded }: { appId: string; model: string; onLoaded?: (pricing: Pricing | null) => void }) {
  const [pricing, setPricing] = useState<Pricing | null>(null);
  const [loadError, setLoadError] = useState('');
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState('');
  const [tax, setTax] = useState('inclusive');
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishReason, setPublishReason] = useState('');

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await loadPricing(appId, signal);
      setPricing(next); setLoadError(''); onLoaded?.(next);
    } catch (error) {
      if (signal?.aborted) return;
      setLoadError(error instanceof Error ? error.message : 'Pricing is unavailable.'); onLoaded?.(null);
    }
  }, [appId, onLoaded]);

  useEffect(() => { const controller = new AbortController(); void refresh(controller.signal); return () => controller.abort(); }, [refresh]);

  const startEdit = () => {
    if (!pricing) return;
    const base = pricing.effective;
    setAmount(base ? (base.unit_amount / 10 ** digits(base.currency)).toFixed(digits(base.currency)) : '');
    setTax(base?.tax_behavior || 'inclusive'); setReason(''); setFieldError(''); setEditing(true);
  };

  const saveOverride = async (event: FormEvent<HTMLFormElement>, clear = false) => {
    event.preventDefault();
    if (!pricing || busy) return;
    const scale = 10 ** digits(pricing.checkout_currency);
    const value = Math.round(Number(amount) * scale);
    if (!clear && (!/^\d+(\.\d+)?$/.test(amount.trim()) || value <= 0 || value > 100_000_000)) { setFieldError('Enter a price above zero, for example 200 or 200.00.'); return; }
    if (reason.trim().length < 3) { setFieldError('Explain the change in at least 3 characters, for example "Launch pricing approved by the owner".'); return; }
    setBusy(true); setFieldError('');
    try {
      await send(appId, clear
        ? { action: 'set_override', unit_amount: null, expected_version: pricing.override_version, reason }
        : { action: 'set_override', unit_amount: value, currency: pricing.checkout_currency, tax_behavior: tax, expected_version: pricing.override_version, reason });
      toast(clear ? 'This App now uses the platform default price.' : 'Price override saved in Billing.');
      setEditing(false);
    } catch (error) {
      setFieldError(error instanceof Error ? error.message : 'Billing did not accept the change.');
    } finally { setBusy(false); await refresh(); }
  };

  const publish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (publishReason.trim().length < 3) { setFieldError('Enter a reason of at least 3 characters.'); return; }
    setBusy(true); setFieldError('');
    try {
      const result = await send(appId, { action: 'provision', reason: publishReason });
      toast(result.state === 'completed' ? 'Published to Stripe. The App can now be bought.' : 'Billing needs more configuration before it can publish.', result.state === 'completed' ? 'success' : 'error');
      setPublishing(false);
    } catch (error) {
      setFieldError(error instanceof Error ? error.message : 'Publishing failed.');
    } finally { setBusy(false); await refresh(); }
  };

  const head = (
    <div className="settings-card-head">
      <div><h3>Product type and price</h3><p>Prices are stored in Billing. Changes apply to new purchases only; existing grants never change.</p></div>
      <button type="button" className="ui-icon-button" aria-label="Reload prices" onClick={() => void refresh()}><RefreshCw size={16} aria-hidden="true" /></button>
    </div>
  );
  if (loadError) return <section className="settings-card">{head}<p className="field-error" role="alert" style={{ margin: 20 }}>{loadError}</p></section>;
  if (!pricing) return <section className="settings-card">{head}<p className="notice-empty" role="status">Loading prices from Billing…</p></section>;

  if (model === 'free' || model === 'restricted') return (
    <section className="settings-card">{head}
      <div className="settings-row"><span className="settings-row-copy">
        <span className="settings-row-title">{model === 'free' ? 'Free App' : 'Restricted App'}</span>
        <span className="settings-row-hint">{model === 'free' ? 'Every signed-in user can open it. No product or price is created.' : 'Only users with a grant can open it. Grants are issued by administrators or gifts; nothing is sold.'}</span>
      </span></div>
    </section>
  );

  if (model === 'subscription') return (
    <section className="settings-card">{head}
      {pricing.subscription_plans.length === 0
        ? <div className="settings-row"><span className="settings-row-copy"><span className="settings-row-title">No subscription plans yet</span>
            <span className="settings-row-hint">Users cannot subscribe until a plan with a monthly or yearly price is active in Billing.</span></span></div>
        : pricing.subscription_plans.map((plan) => (
          <div key={plan.plan_id} className="settings-row">
            <span className="settings-row-copy">
              <span className="settings-row-title">{plan.name}</span>
              <span className="settings-row-hint">{plan.prices.length ? plan.prices.map((price) => formatMoney(price) + ' / ' + price.interval).join(' · ') : 'No enabled price'}</span>
            </span>
            <span className="chip-soft" data-tone={plan.state === 'active' ? 'success' : undefined}>{plan.state}</span>
          </div>
        ))}
      <div className="settings-card-foot" style={{ justifyContent: 'flex-end' }}>
        <a className="text-link inline-flex items-center gap-1" href={BILLING + '/dash/subscriptions'} target="_blank" rel="noopener">Manage plans in Billing <ExternalLink size={14} aria-hidden="true" /></a>
      </div>
    </section>
  );

  const status = productState(pricing);
  const canPublish = !!pricing.lifetime_product && pricing.stripe_configured && pricing.registered
    && !(pricing.lifetime_product.state === 'live' && pricing.lifetime_product.active_price?.pricing_ref === pricing.effective?.ref);
  return (
    <section className="settings-card">{head}
      <div className="settings-row"><span className="settings-row-copy">
        <span className="settings-row-title">Lifetime access</span>
        <span className="settings-row-hint">One payment unlocks the App permanently for that account.</span>
      </span><strong>{formatMoney(pricing.effective)}</strong></div>
      <div className="settings-row"><span className="settings-row-copy">
        <span className="settings-row-title">Platform default</span>
        <span className="settings-row-hint">{pricing.default_price ? taxLabel[pricing.default_price.tax_behavior || 'unspecified'] : 'No default price is configured in Billing.'}</span>
      </span><span>{formatMoney(pricing.default_price)}</span></div>
      <div className="settings-row">
        <span className="settings-row-copy">
          <span className="settings-row-title">Price for this App</span>
          <span className="settings-row-hint">{pricing.override ? `Override v${pricing.override.version} · ${taxLabel[pricing.override.tax_behavior || 'unspecified']} · “${pricing.override.reason}”` : 'Uses the platform default.'}</span>
        </span>
        {!editing && <button type="button" className="ui-button-secondary" onClick={startEdit}>{pricing.override ? 'Change' : 'Set a different price'}</button>}
      </div>
      {editing && (
        <form className="grid gap-3 border-t border-[var(--divider)] px-5 py-4" onSubmit={(event) => void saveOverride(event)} onKeyDown={enterToNext} noValidate>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm font-medium">Price ({pricing.checkout_currency.toUpperCase()})
              <input className="ui-input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-describedby="price-error" required /></label>
            <div className="grid gap-1 text-sm font-medium"><span>Tax</span>
              <Select label="Tax" value={tax} onChange={(value) => setTax(String(value))}
                options={[{ value: 'inclusive', label: 'Tax included' }, { value: 'exclusive', label: 'Tax added at checkout' }, { value: 'unspecified', label: 'Not specified' }]} /></div>
          </div>
          <label className="grid gap-1 text-sm font-medium">Reason for the change
            <input className="ui-input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Owner-approved launch price" data-suggest="Owner-approved launch price" aria-describedby="price-error" required /></label>
          <FieldError id="price-error">{fieldError}</FieldError>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="ui-button-primary" disabled={busy} aria-busy={busy}>{busy ? 'Saving…' : 'Save price'}</button>
            {pricing.override && <button type="button" className="ui-button-secondary" disabled={busy} onClick={(event) => void saveOverride(event as unknown as FormEvent<HTMLFormElement>, true)}>Use platform default</button>}
            <button type="button" className="ui-button-ghost" disabled={busy} onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </form>
      )}
      <div className="settings-row">
        <span className="settings-row-copy">
          <span className="settings-row-title">Billing product</span>
          <span className="settings-row-hint">{status.label}{!pricing.stripe_configured ? ' · Stripe is not configured in Billing' : ''}</span>
        </span>
        {canPublish && <button type="button" className="ui-button-primary inline-flex items-center gap-2" onClick={() => { setPublishReason(''); setFieldError(''); setPublishing(true); }}>
          <Rocket size={15} aria-hidden="true" /> Publish to Stripe</button>}
      </div>
      <Modal open={publishing} title="Publish the lifetime product?" onClose={() => setPublishing(false)} footer={<>
        <button type="button" className="ui-button-secondary" onClick={() => setPublishing(false)}>Cancel</button>
        <button type="submit" form="publish-form" className="ui-button-primary" disabled={busy} aria-busy={busy}>{busy ? 'Publishing…' : 'Publish ' + formatMoney(pricing.effective)}</button>
      </>}>
        <form id="publish-form" className="grid gap-2" onSubmit={(event) => void publish(event)}>
          <p>Billing creates the Stripe Product and a one-time Price of <strong>{formatMoney(pricing.effective)}</strong> in the live account. No one is charged; users can buy the App afterwards.</p>
          <label className="grid gap-1 text-sm font-medium">Reason
            <input className="ui-input" value={publishReason} maxLength={300} onChange={(e) => setPublishReason(e.target.value)} placeholder="App converted to V2 and ready for sale" data-suggest="App converted to V2 and ready for sale" aria-describedby="publish-error" /></label>
          <FieldError id="publish-error">{fieldError}</FieldError>
        </form>
      </Modal>
    </section>
  );
}

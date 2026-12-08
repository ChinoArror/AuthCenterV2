import type { Hono } from 'hono';

// Administrator contact details for people whose account or App access is on hold. Billing owns them (the Owner edits
// and previews them there); Auth Center reads Billing's public endpoint through the service binding and caches it.
type Contact = { heading: string; message: string; email: string | null; url: string | null; hours: string | null };
const fallback: Contact = { heading: 'Contact the administrator', message: 'If you think this is a mistake, contact the administrator.', email: null, url: null, hours: null };
let cached: { at: number; value: Contact } | null = null;

export async function supportContact(env: any): Promise<Contact> {
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  try {
    if (!env.BILLING_SERVICE) return fallback;
    const response = await env.BILLING_SERVICE.fetch(new Request('https://billing-registry.internal/v1/public/support-contact', { signal: AbortSignal.timeout(3000) }));
    const body: any = response.ok ? await response.json() : null;
    const value: Contact = body && typeof body.heading === 'string' && typeof body.message === 'string'
      ? { heading: body.heading, message: body.message, email: body.email ?? null, url: typeof body.url === 'string' && body.url.startsWith('https://') ? body.url : null, hours: body.hours ?? null }
      : fallback;
    cached = { at: Date.now(), value };
    return value;
  } catch { return fallback; }
}

export function registerSupportContact(app: Hono<any>) {
  app.get('/api/support-contact', async (c) => c.json(await supportContact(c.env), 200, { 'Cache-Control': 'public, max-age=60' }));
}

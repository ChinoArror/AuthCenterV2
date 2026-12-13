// Truncated client IP for audit entries: enough to recognise a network, not to identify a single device.
// IPv4 keeps the first three parts (a.b.c.x, a /24); IPv6 keeps the first three groups (a /48).

export function clientIpAddress(c: any): string {
  return c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() || '';
}

export function truncateIp(ip: string): string | null {
  const value = (ip || '').trim();
  if (!value) return null;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.x`;
  const mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(value);
  if (mapped) return truncateIp(mapped[1]);
  if (!value.includes(':') || !/^[0-9a-f:]+$/i.test(value)) return null;
  const [head, tail = ''] = value.split('::');
  const left = head ? head.split(':') : [];
  const right = value.includes('::') ? (tail ? tail.split(':') : []) : [];
  const groups = value.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  if (groups.length !== 8) return null;
  return `${groups.slice(0, 3).map(g => (g || '0').toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/48`;
}

export function requestIpPrefix(c: any): string | null {
  try { return truncateIp(clientIpAddress(c)); } catch { return null; }
}

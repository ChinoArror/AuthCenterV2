// Billing origin that matches the AuthCenter host the person is using: accounts.aryuki.cn -> billing.aryuki.cn,
// accounts.aryuki.com (or the ESA origin) -> billing.aryuki.com, and the local audit hosts -> the local Billing Worker.
export function billingOrigin(host = typeof location !== 'undefined' ? location.host : 'accounts.aryuki.com') {
  const [name, port] = host.split(':');
  if (name.endsWith('.localhost')) return `https://${name.replace(/^accounts\./, 'billing.')}${port ? ':' + (Number(port) + 1) : ''}`;
  return name.endsWith('aryuki.cn') ? 'https://billing.aryuki.cn' : 'https://billing.aryuki.com';
}
export const billingUrl = (path = '') => billingOrigin() + path;

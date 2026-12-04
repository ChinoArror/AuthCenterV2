// The origin endpoint trusts a configured ESA token only for its matching public host.
const encoder = new TextEncoder();

async function equalToken(presented, configured) {
  if (!presented || !configured || presented.length > 512) return false;
  const [left, right] = await Promise.all([presented, configured].map(value =>
    crypto.subtle.digest('SHA-256', encoder.encode(value)).then(bytes => new Uint8Array(bytes))
  ));
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left[index] ^ right[index];
  return difference === 0;
}

export async function resolveIngress(request, env) {
  const url = new URL(request.url);
  if (!env.PUBLIC_HOST) return { kind: 'local', publicOrigin: url.origin };
  if (url.protocol !== 'https:') return null;
  if (url.hostname === env.PUBLIC_HOST) return { kind: 'international', publicOrigin: 'https://' + env.PUBLIC_HOST };
  if (url.hostname !== env.ESA_ORIGIN_HOST) return null;
  if (!env.CHINA_HOST || request.headers.get('x-aryuki-public-host') !== env.CHINA_HOST) return null;
  if (!await equalToken(request.headers.get('x-aryuki-origin-token'), env.ESA_ORIGIN_TOKEN)) return null;
  return { kind: 'china', publicOrigin: 'https://' + env.CHINA_HOST };
}

export function rejectIngress() {
  return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
}

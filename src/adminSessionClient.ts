/**
 * Whether a session token may use the administration console: administrators (role 'admin') and managers (ordinary
 * users with an active, time-limited delegation, which only the server can confirm).
 */
export async function hasConsoleAccess(data: any): Promise<boolean> {
  if (!data?.ok || !data.token) return false;
  if (data.user?.role === 'admin' || data.role === 'admin') return true;
  const res = await fetch('/admin/access', { headers: { Authorization: `Bearer ${data.token}` }, credentials: 'include' }).catch(() => null);
  return Boolean(res?.ok);
}

export async function renewAdminAccess() {
  const response = await fetch('/api/auth/session/continue', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  const data = response.ok ? await response.json().catch(() => null) : null;
  if (!await hasConsoleAccess(data)) return null;
  const header = `Bearer ${data.token}`;
  localStorage.setItem('sso_admin_auth', header);
  return header;
}

export async function adminRequest(path: string, options: RequestInit = {}) {
  let authorization = localStorage.getItem('sso_admin_auth') || await renewAdminAccess();
  const send = (header: string) => {
    const headers = new Headers(options.headers);
    headers.set('Authorization', header);
    if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    return fetch(path, { ...options, headers, credentials: 'include' });
  };
  if (!authorization) return new Response(JSON.stringify({ error: 'Admin session expired' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  let response = await send(authorization);
  if (response.status === 401) {
    authorization = await renewAdminAccess();
    if (authorization) response = await send(authorization);
  }
  return response;
}

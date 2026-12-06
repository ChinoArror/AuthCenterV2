// Coarse, display-only client description derived from the User-Agent header.
// Never used for authorization; it groups sessions into "devices" for the security overview.
export type ClientEnv = { browser: string; os: string; deviceType: 'Desktop' | 'Mobile' | 'Tablet' };

export function parseClientEnv(userAgent: string | null | undefined): ClientEnv {
  const ua = String(userAgent || '');
  const deviceType: ClientEnv['deviceType'] = /iPad|Tablet/i.test(ua) ? 'Tablet'
    : /Mobile|Android|iPhone|iPod/i.test(ua) ? 'Mobile' : 'Desktop';
  const browser = /Edg(e|A|iOS)?\//i.test(ua) ? 'Edge'
    : /OPR\/|Opera/i.test(ua) ? 'Opera'
    : /Firefox\/|FxiOS/i.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS/i.test(ua) ? 'Chrome'
    : /Safari\//i.test(ua) ? 'Safari'
    : ua ? 'Other browser' : 'Unknown browser';
  const os = /Windows/i.test(ua) ? 'Windows'
    : /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
    : /Mac OS X|Macintosh/i.test(ua) ? 'macOS'
    : /Android/i.test(ua) ? 'Android'
    : /CrOS/i.test(ua) ? 'ChromeOS'
    : /Linux/i.test(ua) ? 'Linux'
    : 'Unknown system';
  return { browser, os, deviceType };
}

export function deviceLabel(env: ClientEnv) {
  return `${env.browser} on ${env.os}`;
}

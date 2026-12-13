export const DEFAULT_SITE_URL = 'https://accounts.aryuki.com';
import { canonicalDocSlug } from './docsCatalog';

export type SeoPage = {
  path: string;
  title: string;
  description: string;
  lastmod?: string;
  kind?: 'website' | 'article';
  asset?: string;
  legacyFilename?: string;
  language?: 'en' | 'ja';
};

export type DocsLanguage = 'en' | 'ja';

export function docsAlias(path: string, query = new URLSearchParams()): string | null {
  if (path === '/user/docs' || path === '/user/docs/zh') return '/user/docs/en';
  if ((path === '/dev/docs' && !query.has('doc')) || path === '/dev/docs/zh') return '/dev/docs/en';
  const match = /^\/dev\/docs\/(?:(en|ja|zh)\/)?([^/]+)$/.exec(path);
  const legacyQuery = path === '/dev/docs' ? query.get('doc') : null;
  if (!match && !legacyQuery) return null;
  try {
    const raw = (legacyQuery ?? decodeURIComponent(match![2])).replace(/\.md$/i, '');
    const slug = canonicalDocSlug(raw);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || ['en', 'ja', 'zh'].includes(slug)) return null;
    const locale = match?.[1] === 'ja' ? 'ja' : 'en';
    const canonical = '/dev/docs/' + locale + '/' + slug;
    return canonical === path ? null : canonical;
  } catch {
    return null;
  }
}

export const CORE_PUBLIC_PAGES: SeoPage[] = [
  { path: '/', title: 'Auth Center | Aryuki', description: 'One secure Aryuki account for connected applications, with email, passkey, Google and GitHub sign-in.', kind: 'website', asset: 'home' },
  { path: '/privacy', title: 'Privacy Policy | Aryuki Auth Center', description: 'How Aryuki Auth Center collects, uses, protects and shares account and sign-in information.', lastmod: '2026-10-04', kind: 'article', asset: 'privacy' },
  { path: '/dev/docs/ja', title: 'サブアプリ連携ガイド | Aryuki Auth Center', description: 'シングルサインオン、権限、テスト用ID、API利用上限の設定方法を説明します。', kind: 'website', asset: 'dev-docs-ja', language: 'ja' },
  { path: '/dev/docs/en', title: 'Subapp integration docs | Aryuki Auth Center', description: 'Integrate SSO, permissions, test identities, and API quotas with Aryuki Auth Center.', kind: 'website', asset: 'dev-docs-en', language: 'en' },
  { path: '/user/docs/ja', title: 'ユーザーガイド | Aryuki Auth Center', description: 'ログイン、登録、プロフィール、アカウントのセキュリティの設定方法を説明します。', kind: 'article', asset: 'user-docs-ja', language: 'ja' },
  { path: '/user/docs/en', title: 'User guide | Aryuki Auth Center', description: 'Learn how to sign in, register, update your profile, and manage account security.', kind: 'article', asset: 'user-docs-en', language: 'en' },
];

export function normalizedPath(pathname: string): string {
  if (!pathname.startsWith('/') || pathname.startsWith('//')) return '/';
  const withoutTrailingSlash = pathname.replace(/\/+$/, '');
  return withoutTrailingSlash || '/';
}

export function buildCanonicalUrl(siteUrl: string, pathname: string, _query = ''): string {
  const site = new URL(siteUrl);
  if (site.protocol !== 'https:') throw new Error('SITE_URL must use HTTPS');
  return new URL(normalizedPath(pathname), `${site.origin}/`).toString();
}

export function classifyPublicPath(pathname: string, pages: SeoPage[] = CORE_PUBLIC_PAGES): SeoPage | null {
  return pages.find((page) => page.path === normalizedPath(pathname)) || null;
}

export function isKnownPrivatePath(pathname: string): boolean {
  const path = normalizedPath(pathname);
  if (path === '/mfa/challenge') return true;
  if (new Set([
    '/dash', '/dash/verify', '/app-access', '/login', '/register', '/register/code', '/register/email', '/welcomenewuser',
    '/verify-email', '/forgot-password', '/reset-password', '/account/security', '/account/notifications', '/user',
    '/session', '/preview', '/admin/passkey', '/admin/security', '/logout', '/accounts/choose', '/oauth/consent', '/oauth/verify',
  ]).has(path)) return true;
  return /^\/(?:user\/[^/]+(?:\/[^/]+){0,3}|users(?:\/.*)?|app\/[^/]+|dev\/@[^/]+|@[^/]+|[0-9a-f-]{36}(?:\/(?:edit|change-password|passkey))?)$/i.test(path);
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

export function buildSitemapXml(siteUrl: string, pages: SeoPage[]): string {
  const uniquePaths = new Set<string>();
  const entries = pages.filter((page) => {
    if (uniquePaths.has(page.path)) return false;
    uniquePaths.add(page.path);
    return true;
  }).map((page) => {
    const lastmod = page.lastmod && /^\d{4}-\d{2}-\d{2}(?:T[\d:.+-]+Z?)?$/.test(page.lastmod)
      ? `<lastmod>${escapeXml(page.lastmod)}</lastmod>` : '';
    return `<url><loc>${escapeXml(buildCanonicalUrl(siteUrl, page.path))}</loc>${lastmod}</url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries.join('')}</urlset>`;
}

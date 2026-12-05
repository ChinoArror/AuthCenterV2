import assert from 'node:assert/strict';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { DEFAULT_SITE_URL } from '../src/seo';

const base = (process.argv[2] || process.env.SEO_BASE_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const site = process.env.SITE_URL || DEFAULT_SITE_URL;
if (/^https:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(base)) {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
}

async function get(path: string, redirect: RequestRedirect = 'follow', language?: string) {
  return fetch(`${base}${path}`, { redirect, headers: { 'User-Agent': 'AuthCenterSeoCheck/1.0', ...(language ? { 'Accept-Language': language } : {}) } });
}

function checkHtml(html: string, path: string, title?: string) {
  assert.match(html, /<title>[^<]+<\/title>/i, `${path}: title`);
  assert.match(html, /<meta name="description" content="[^"]+"/i, `${path}: description`);
  assert.match(html, /<h1\b[^>]*>[^<]+<\/h1>/i, `${path}: H1 in first response`);
  assert.match(html, /<meta property="og:title"/i, `${path}: Open Graph`);
  assert.match(html, /<script type="application\/ld\+json">/i, `${path}: JSON-LD`);
  const canonical = html.match(/<link rel="canonical" href="([^"]+)"/i)?.[1];
  assert.equal(canonical, `${site}${path === '/' ? '/' : path}`, `${path}: canonical`);
  assert.doesNotMatch(html, /<meta name="robots" content="[^"]*noindex/i, `${path}: unexpected noindex`);
  if (title) assert.ok(html.includes(title), `${path}: expected page content`);
  if (/\/(?:dev|user)\/docs\/(?:en|ja)(?:\/|$)/.test(path)) {
    assert.match(html, /<link rel="alternate" hreflang="en"/);
    assert.match(html, /<link rel="alternate" hreflang="ja"/);
    assert.match(html, new RegExp(`<html lang="${path.includes('/docs/en') ? 'en' : 'ja'}">`));
  }
}

const home = await get('/');
assert.equal(home.status, 200, 'home status');
assert.doesNotMatch(home.headers.get('x-robots-tag') || '', /noindex/i, 'production homepage must be indexable');
checkHtml(await home.text(), '/', 'One account for everything');

const robots = await get('/robots.txt');
assert.equal(robots.status, 200, 'robots status');
assert.match(robots.headers.get('content-type') || '', /text\/plain/i);
assert.match(await robots.text(), new RegExp(`Sitemap: ${site.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/sitemap\\.xml`));

const sitemap = await get('/sitemap.xml');
assert.equal(sitemap.status, 200, 'sitemap status');
assert.match(sitemap.headers.get('content-type') || '', /application\/xml/i);
const xml = await sitemap.text();
assert.equal(XMLValidator.validate(xml), true, 'sitemap XML is valid');
const parsed = new XMLParser().parse(xml);
const entries = [parsed.urlset.url].flat();
const locs = entries.map((entry: any) => entry.loc as string);
assert.ok(locs.length >= 4, 'sitemap contains public pages');
assert.equal(new Set(locs).size, locs.length, 'sitemap contains no duplicate URLs');
for (const loc of locs) {
  assert.ok(loc.startsWith(`${site}/`), `non-canonical sitemap URL: ${loc}`);
  assert.doesNotMatch(loc, /localhost|workers\.dev|\?/i);
  if (loc !== `${site}/`) assert.ok(!loc.endsWith('/'), `trailing slash in ${loc}`);
}
assert.ok(locs.includes(`${site}/`), 'home listed');
assert.ok(locs.includes(`${site}/privacy`), 'privacy listed');
for (const path of ['/dev/docs/en', '/dev/docs/ja', '/user/docs/en', '/user/docs/ja']) {
  assert.ok(locs.includes(`${site}${path}`), `${path} listed`);
}
assert.ok(!locs.includes(`${site}/dev/docs`) && !locs.includes(`${site}/user/docs`), 'language-neutral aliases excluded');
const doc = locs.find((loc) => loc.includes('/dev/docs/en/'));
assert.ok(doc, 'generated document listed');

for (const loc of locs) {
  const path = new URL(loc).pathname;
  const response = await get(path);
  assert.equal(response.status, 200, `${path}: status`);
  assert.doesNotMatch(response.headers.get('x-robots-tag') || '', /noindex/i, `${path}: noindex header`);
  checkHtml(await response.text(), path);
}
const tracked = await get('/privacy?utm_source=seo-check&gclid=test');
checkHtml(await tracked.text(), '/privacy');

const missing = await get('/dev/docs/en/this-page-does-not-exist-seo-check');
assert.equal(missing.status, 404, 'unknown route must be real 404');
assert.match(missing.headers.get('x-robots-tag') || '', /noindex/i);
assert.match(await missing.text(), /<h1>Page not found<\/h1>/);

const privatePage = await get('/login');
const health = await get('/healthz');
assert.equal(health.status, 200, 'worker health');
const { mode } = await health.json();
assert.equal(privatePage.status, mode === 'bootstrap' ? 503 : 200, 'login respects the release mode');
assert.match(privatePage.headers.get('x-robots-tag') || '', /noindex/i);

const slash = await get('/privacy/', 'manual');
assert.equal(slash.status, 301, 'trailing slash redirects');
assert.equal(new URL(slash.headers.get('location')!).pathname, '/privacy');

const legacy = 'subapp\u63a5\u5165\u6587\u68631';
for (const path of ['/dev/docs?doc=' + encodeURIComponent(legacy + '.md'),
    '/dev/docs/' + encodeURIComponent(legacy), '/dev/docs/zh/' + encodeURIComponent(legacy)]) {
  const old = await get(path, 'manual');
  assert.equal(old.status, 308);
  assert.equal(new URL(old.headers.get('location')!,site).pathname,'/dev/docs/en/subapp-integration');
}
for (const language of ['en-US','ja-JP','zh-CN']) {
  for (const prefix of ['/dev/docs','/user/docs']) {
    const alias = await get(prefix,'manual',language);
    assert.equal(alias.status,308);
    assert.equal(new URL(alias.headers.get('location')!,site).pathname,prefix+'/en');
  }
}
const englishGuide = await get('/user/docs/en');
assert.match(await englishGuide.text(), /Recover your password/);
const japaneseGuide = await get('/user/docs/ja');
assert.match(await japaneseGuide.text(), /lang="ja"/);
assert.ok(locs.every(loc => !loc.includes('/docs/zh')));

console.log(`SEO checks passed against ${base}: ${locs.length} canonical sitemap URLs`);

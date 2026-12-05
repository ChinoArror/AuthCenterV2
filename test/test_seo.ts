import assert from 'node:assert/strict';
import { buildCanonicalUrl, buildSitemapXml, classifyPublicPath, isKnownPrivatePath, docsAlias } from '../src/seo';

const site = 'https://accounts.aryuki.com';
assert.equal(buildCanonicalUrl(site, '/privacy/', '?utm_source=mail&gclid=abc'), `${site}/privacy`);
assert.equal(buildCanonicalUrl(site, '/dev/docs/%E6%B5%8B%E8%AF%95', '?fbclid=abc'), `${site}/dev/docs/%E6%B5%8B%E8%AF%95`);
assert.equal(classifyPublicPath('/privacy')?.path, '/privacy');
assert.equal(classifyPublicPath('/dev/docs/en')?.path, '/dev/docs/en');
assert.equal(classifyPublicPath('/user/docs/ja')?.path, '/user/docs/ja');
assert.equal(classifyPublicPath('/user/docs/zh'), null);
assert.equal(docsAlias('/dev/docs'), '/dev/docs/en');
assert.equal(docsAlias('/user/docs'), '/user/docs/en');
assert.equal(docsAlias('/user/docs/zh'), '/user/docs/en');
assert.equal(docsAlias('/dev/docs/en/unified-login-and-silent-renewal'), null);
assert.equal(docsAlias('/dev/docs/ja/unified-login-and-silent-renewal'), null);
assert.equal(docsAlias('/dev/docs/zh/unified-login-and-silent-renewal'), '/dev/docs/en/unified-login-and-silent-renewal');
assert.equal(docsAlias('/dev/docs', new URLSearchParams({doc:'subapp\u63a5\u5165\u6587\u68631.md'})), '/dev/docs/en/subapp-integration');
assert.equal(docsAlias('/dev/docs', new URLSearchParams({doc:'//example.com'})), null);
assert.equal(docsAlias('/dev/docs/%ff'), null);
assert.equal(classifyPublicPath('/dev/docs/unknown'), null);
assert.equal(classifyPublicPath('/user/123'), null);
assert.equal(isKnownPrivatePath('/login'), true);
assert.equal(isKnownPrivatePath('/user/123'), true);
assert.equal(isKnownPrivatePath('/totally-unknown'), false);

const xml = buildSitemapXml(site, [
  { path: '/', title: 'Home', description: 'Home' },
  { path: '/privacy', title: 'Privacy', description: 'Privacy', lastmod: '2026-10-04' },
]);
assert.match(xml, /<loc>https:\/\/accounts\.aryuki\.com\/privacy<\/loc>/);
assert.match(xml, /<lastmod>2026-10-04<\/lastmod>/);
assert.doesNotMatch(xml, /localhost|workers\.dev|<loc>[^<]*\?/);

console.log('SEO URL, routing, and sitemap tests passed');

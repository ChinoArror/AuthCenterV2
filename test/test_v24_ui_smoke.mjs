import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const baseURL = 'http://127.0.0.1:8793';
const browser = await chromium.launch({channel:'chrome', headless:true});
try {
  const page = await browser.newPage({viewport:{width:390,height:844}, colorScheme:'dark'});
  await page.addInitScript(() => localStorage.setItem('auth_center_theme', 'dark'));
  await page.goto(baseURL + '/login?theme=light');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await page.goto(baseURL + '/login?theme=invalid');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await page.close();

  const recovery = await browser.newPage({viewport:{width:390,height:844}});
  await recovery.route(/\/assets\/index-[^/]+\.js(?:\?.*)?$/, route => route.abort());
  await recovery.goto(baseURL + '/login');
  const failure = recovery.locator('#auth-boot.auth-boot-failed');
  await failure.waitFor({state:'visible',timeout:12000});
  assert.equal(await recovery.locator('#auth-boot-detail').textContent(), 'The sign-in script could not be downloaded.');
  assert(await recovery.locator('#auth-boot-recovery').isVisible());
  await recovery.close();
  console.log('Local Auth UI verified embedded theme precedence and module-load recovery.');
} finally {
  await browser.close();
}

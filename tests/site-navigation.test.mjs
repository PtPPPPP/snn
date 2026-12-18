import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { browserLaunchOptions, withIsolatedBrowserServer } from './helpers/browser-test-env.mjs';

test('all public pages share navigation and mobile menu behavior', async () => {
  await withIsolatedBrowserServer(async (baseUrl) => {
    const browser = await chromium.launch(browserLaunchOptions());
    try {
      for (const width of [390, 820, 1366]) {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        await page.route('**/api/ai/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"online":false,"status":"offline"}' }));
        for (const route of ['/', '/learn', '/news', '/ai', '/learn/neural-networks', '/play/rocket', '/play/rocket/explain', '/play/rocket/train']) {
          await page.goto(baseUrl + route, { waitUntil: 'load' });
          await page.locator('main').waitFor();
          assert.equal(await page.locator('[data-site-shell]').count(), 1);
          assert.equal(await page.locator('nav[aria-label="主导航"]').count(), 1);
          const isLabRoute = route.startsWith('/learn/neural-networks') || route.startsWith('/play/rocket');
          assert.equal(await page.getByRole('navigation', { name: '学习实验导航', exact: true }).count(), isLabRoute ? 1 : 0);
          const menuSummary = page.locator('header[data-site-shell] details summary');
          if (await menuSummary.isVisible()) {
            await menuSummary.click();
            await page.getByRole('navigation', { name: '主导航', exact: true }).getByRole('link', { name: 'SNN AI', exact: true }).waitFor();
            await page.keyboard.press('Escape');
            assert.equal(await page.locator('header[data-site-shell] details').evaluate((el) => el.open), false);
          }
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${route} ${width} overflow`);
        }
        await page.close();
      }
    } finally {
      await browser.close();
    }
  });
});

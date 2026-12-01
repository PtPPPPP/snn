import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { existsSync } from 'node:fs';

const executablePath = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const baseUrl = process.env.SNN_BROWSER_BASE_URL || 'http://127.0.0.1:5173';

test('all public pages share navigation and mobile menu behavior', async () => {
  const browser = await chromium.launch({ headless: true, ...(existsSync(executablePath) ? { executablePath } : {}) });
  try {
    for (const width of [390, 820, 1366]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      await page.route('https://api.snnai.cn/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"online":false}' }));
      for (const route of ['/', '/news', '/ai', '/play/rocket', '/play/rocket/explain', '/play/rocket/train']) {
        await page.goto(baseUrl + route, { waitUntil: 'load' });
        await page.locator('main').waitFor();
        assert.equal(await page.locator('[data-site-shell]').count(), 1);
        assert.equal(await page.locator('nav[aria-label="主导航"]').count(), 1);
        assert.equal(await page.getByRole('navigation', { name: '火箭实验导航', exact: true }).count(), route.includes('/rocket') ? 1 : 0);
        const menuSummary = page.locator('header[data-site-shell] details summary');
        if (await menuSummary.isVisible()) {
          await menuSummary.click();
          await page.getByRole('navigation', { name: '主导航', exact: true }).getByRole('link', { name: '项目', exact: true }).waitFor();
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

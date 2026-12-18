import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { browserLaunchOptions, withIsolatedBrowserServer } from './helpers/browser-test-env.mjs';

const sizes = [[320, 568], [390, 844], [844, 390], [768, 1024], [820, 1180], [1024, 768], [1366, 768]];

test('all public pages remain usable across phone tablet desktop', async () => {
  await withIsolatedBrowserServer(async (baseUrl) => {
    const browser = await chromium.launch(browserLaunchOptions());
    try {
      for (const [width, height] of sizes) {
        const p = await browser.newPage({ viewport: { width, height } });
        await p.route('**/api/ai/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ online: false, status: 'offline' }) }));
        for (const route of ['/', '/learn', '/news', '/ai', '/play/rocket', '/play/rocket/explain', '/play/rocket/train']) {
          await p.goto(baseUrl + route, { waitUntil: 'networkidle' });
          await p.locator('main').waitFor();
          if (route === '/') {
            const menu = p.locator('header[data-site-shell] details summary');
            if (await menu.isVisible()) {
              await menu.click();
              await p.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: 'SNN AI', exact: true }).waitFor();
              await p.keyboard.press('Escape');
              assert.equal(await p.locator('header[data-site-shell] details').evaluate((el) => el.open), false);
            }
          }
          if (route === '/ai') {
            await p.locator('#ai-message').waitFor();
            await p.waitForFunction(() => typeof window.__VINEXT_HYDRATED_AT === 'number');
            await p.locator('#ai-message').fill('长消息测试 '.repeat(40));
            const rect = await p.locator('form').boundingBox();
            assert.ok(rect.y + rect.height <= height + 1);
            if (width <= 900) {
              await p.getByRole('button', { name: '打开历史对话' }).click();
              await p.getByRole('button', { name: '关闭历史', exact: true }).click();
            }
          }
          if (route === '/play/rocket') {
            await p.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === '开始回收' && !b.disabled));
            await p.getByRole('button', { name: '开始回收', exact: true }).click();
            await p.getByRole('button', { name: '暂停', exact: true }).click();
            await p.getByRole('button', { name: '继续飞行', exact: true }).waitFor();
          }
          if (route.endsWith('explain')) {
            await p.getByLabel('飞行进度').waitFor();
            await p.getByRole('button', { name: '第二组计算', exact: true }).click();
            await p.getByLabel('选择神经元编号').selectOption({ value: '47' });
            assert.equal(await p.getByLabel('选择神经元编号').inputValue(), '47');
          }
          assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${route} ${width} overflow`);
        }
        await p.close();
        console.log(`${width}x${height}: 6 pages passed`);
      }
    } finally {
      await browser.close();
    }
  });
});

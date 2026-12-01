import { test, expect } from "@playwright/test";

const viewports = [
  ["1440", { width: 1440, height: 900 }],
  ["1280", { width: 1280, height: 800 }],
  ["390", { width: 390, height: 844 }],
  ["320", { width: 320, height: 700 }],
];

async function assertNoOverflow(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

for (const [name, viewport] of viewports) {
  test(`homepage smoke ${name}px`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    await page.setViewportSize(viewport);
    await page.goto("/", { waitUntil: "load" });
    await expect(page.locator("[data-site-shell]")).toBeVisible();
    await expect(page.locator("[data-site-shell] img")).toBeVisible();
    await expect(page.getByRole("link", { name: /和 SNN AI 对话/ })).toBeVisible();
    await expect(page.locator("main h1")).toBeVisible();
    await expect(page.locator('#join a[href="/join/interview"]')).toBeVisible();
    await expect(page.locator('#learning-lab a[href="/ai"]')).toBeVisible();
    await expect(page.locator('#learning-lab a[href="/news"]')).toBeVisible();
    for (const section of ["about", "projects", "activities", "join"]) {
      await expect(page.locator(`#${section}`)).toBeVisible();
      await expect(page.locator(`#${section} h2`)).toBeVisible();
    }
    await expect(page.locator('#join img')).toHaveAttribute("alt", /二维码/);
    await expect(page.locator("footer")).toBeVisible();
    if (viewport.width > 860) {
      await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "项目", exact: true })).toBeVisible();
    }
    const project = page.locator("#projects a").first();
    const beforeHover = await project.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y + window.scrollY, width: rect.width, height: rect.height };
    });
    await project.hover();
    const afterHover = await project.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y + window.scrollY, width: rect.width, height: rect.height };
    });
    expect(afterHover).toEqual(beforeHover);
    await page.screenshot({ path: `.preview/frontend-smoke/homepage-${name}.png`, fullPage: true });
    await assertNoOverflow(page);
    expect(errors).toEqual([]);
  });
}

test("homepage reduced-motion smoke", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/", { waitUntil: "load" });
  await expect(page.locator("main h1")).toBeVisible();
  await assertNoOverflow(page);
});

test("homepage reuses inlined CSS with zero duplicate requests and loads styles on navigation", async ({ page, context }) => {
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });

  const requestedCss = [];
  page.on("request", (req) => {
    const url = req.url();
    if (url.endsWith(".css")) requestedCss.push(new URL(url).pathname);
  });

  await page.goto("/", { waitUntil: "load" });
  await page.waitForFunction(() => typeof window.__VINEXT_HYDRATED_AT === "number");
  await page.waitForTimeout(400);
  const inlinedCss = await page.evaluate(() =>
    [...document.querySelectorAll("style[data-snn-inline-css]")].map((el) => el.getAttribute("data-snn-inline-css")),
  );
  expect(inlinedCss.length).toBeGreaterThanOrEqual(3);
  const duplicates = requestedCss.filter((path) => inlinedCss.includes(path));
  expect(duplicates).toEqual([]);

  // Client-side Link navigation to /join/interview must still fetch target route CSS.
  const interviewCssPromise = page.waitForResponse((resp) => resp.url().includes(".css") && resp.status() === 200);
  await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "入社面试" }).click();
  await page.waitForURL("**/join/interview");
  const interviewCssResp = await interviewCssPromise;
  expect(interviewCssResp.ok()).toBe(true);
  await expect(page.locator("main")).toBeVisible();
  const hasStyledMain = await page.locator("main").evaluate((el) => getComputedStyle(el).maxWidth !== "none");
  expect(hasStyledMain).toBe(true);

  // Navigating back to / and then to /ai and /learn/neural-networks loads target styles.
  await page.goto("/", { waitUntil: "load" });
  await page.locator('#learning-lab a[href="/ai"]').click();
  await page.waitForURL("**/ai");
  await expect(page.locator("[data-chat-composer]")).toBeVisible();
  expect(await page.locator("[data-chat-composer]").evaluate((el) => getComputedStyle(el).borderRadius)).not.toBe("0px");

  await page.goto("/", { waitUntil: "load" });
  await page.locator('#learning-lab a[href="/learn/neural-networks"]').click();
  await page.waitForURL("**/learn/neural-networks");
  await expect(page.locator("main h1")).toBeVisible();
});

test("homepage neural network diagram renders static first frame with JavaScript disabled", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto("/", { waitUntil: "load" });
  const figure = page.locator('[data-snn-network-figure="true"]');
  const wideSvg = page.locator('svg[data-snn-network-svg="wide"]');
  const compactSvg = page.locator('svg[data-snn-network-svg="compact"]');
  await expect(figure).toBeVisible();
  await expect(wideSvg).toBeVisible();
  await expect(compactSvg).toBeHidden();
  const box = await wideSvg.boundingBox();
  expect(box).not.toBeNull();
  expect(box.width).toBeGreaterThan(300);
  expect(box.height).toBeGreaterThan(200);
  await expect(wideSvg).toContainText("x₁");
  await expect(wideSvg).toContainText("s");
  await expect(wideSvg).toContainText("[ReLU]");
  await context.close();
});

test("homepage neural network diagram hydrates without layout shift, supports selection, themes and mobile", async ({ page, context }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    window.__LAYOUT_SHIFTS = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) {
          const figure = document.querySelector('[data-snn-network-figure="true"]');
          const hitsFigure = (entry.sources || []).some(
            (src) => src.node && figure && (src.node === figure || figure.contains(src.node)),
          );
          window.__LAYOUT_SHIFTS.push({ value: entry.value, hitsFigure });
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  });

  await page.goto("/", { waitUntil: "domcontentloaded" });
  const figure = page.locator('[data-snn-network-figure="true"]');
  await expect(figure).toBeVisible();
  const preHydrationBox = await figure.boundingBox();
  await page.waitForFunction(() => typeof window.__VINEXT_HYDRATED_AT === "number");
  const postHydrationBox = await figure.boundingBox();

  expect(Math.abs(postHydrationBox.x - preHydrationBox.x)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(postHydrationBox.y - preHydrationBox.y)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(postHydrationBox.width - preHydrationBox.width)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(postHydrationBox.height - preHydrationBox.height)).toBeLessThanOrEqual(0.5);
  const shiftSummary = await page.evaluate(() => ({
    total: window.__LAYOUT_SHIFTS.reduce((sum, item) => sum + item.value, 0),
    figureShifted: window.__LAYOUT_SHIFTS.some((item) => item.hitsFigure),
  }));
  expect(shiftSummary.figureShifted).toBe(false);
  expect(shiftSummary.total).toBeLessThan(0.001);

  // Interactive click takeover on node and route
  await page.locator('svg[data-snn-network-svg="wide"] [data-node-name="x₁"]').click();
  await expect(page.locator('[class*="figureCaption"]')).toContainText("正在观察：第一路连接");
  await page.locator('svg[data-snn-network-svg="wide"] [data-route-key^="w₁"]').click();
  await expect(page.locator('[class*="figureCaption"]')).toContainText("正在观察：ReLU 的第一路连接");

  // Light -> dark theme toggle and reload persistence
  await page.getByRole("button", { name: "切换为黑夜模式" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const darkGlyphBg = await figure.evaluate((el) => getComputedStyle(el).getPropertyValue("--glyph-bg").trim());
  expect(darkGlyphBg).toBe("#1d1d1c");
  await page.screenshot({ path: ".preview/frontend-smoke/homepage-dark-1280.png" });

  await page.reload({ waitUntil: "load" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "切换为浅色模式" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  // Mobile layout check (390px and 320px)
  const mobileContext = await context.browser().newContext({ viewport: { width: 390, height: 844 } });
  const mobilePage = await mobileContext.newPage();
  mobilePage.on("pageerror", (error) => errors.push(error.message));
  mobilePage.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await mobilePage.goto("/", { waitUntil: "load" });
  await expect(mobilePage.locator('svg[data-snn-network-svg="compact"]')).toBeVisible();
  await expect(mobilePage.locator('svg[data-snn-network-svg="wide"]')).toBeHidden();
  await mobilePage.locator('svg[data-snn-network-svg="compact"] [data-node-name="x₁"]').click();
  await expect(mobilePage.locator('[class*="figureCaption"]')).toContainText("正在观察：第一路连接");
  await assertNoOverflow(mobilePage);
  await mobilePage.screenshot({ path: ".preview/frontend-smoke/homepage-network-390.png" });
  await mobilePage.setViewportSize({ width: 320, height: 700 });
  await assertNoOverflow(mobilePage);
  await mobileContext.close();

  expect(errors).toEqual([]);
});

for (const [name, viewport] of viewports) {
  test(`AI smoke ${name}px`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    await page.route("**/api/ai/status", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ online: false, model: null, status: "offline" }) }));
    await page.setViewportSize(viewport);
    await page.goto("/ai/", { waitUntil: "domcontentloaded" });
    await expect(page.locator('section[aria-label="SNN AI Chat"]')).toBeVisible();
    await expect(page.locator("#ai-message")).toBeVisible();
    await expect(page.getByRole("button", { name: /深度思考/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /发送/ })).toBeVisible();
    const composer = page.locator("form").filter({ has: page.locator("#ai-message") });
    const composerBox = await composer.boundingBox();
    expect(composerBox).not.toBeNull();
    expect(composerBox.x + composerBox.width).toBeLessThanOrEqual(viewport.width);
    if (viewport.width <= 900) {
      const trigger = page.locator('button[aria-label="打开历史对话"]');
      await expect(trigger).toBeVisible();
      await trigger.click();
      await expect(trigger).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator("#conversation-sidebar")).toBeVisible();
      await page.locator('[class*="backdrop"]').click({ position: { x: viewport.width - 2, y: 2 } });
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
    }
    await page.screenshot({ path: `.preview/frontend-smoke/ai-${name}.png`, fullPage: true });
    await assertNoOverflow(page);
    expect(errors).toEqual([]);
  });
}

async function mockAiStatusOffline(page) {
  await page.route("**/api/ai/status", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ online: false, model: null, status: "offline" }) }));
}

async function seedConversation(page, conversation) {
  await page.evaluate(async (conv) => {
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("snn-ai", 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("conversations")) request.result.createObjectStore("conversations", { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const db = await new Promise((resolve, reject) => { const request = indexedDB.open("snn-ai", 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    await new Promise((resolve, reject) => { const tx = db.transaction("conversations", "readwrite"); tx.objectStore("conversations").put(conv); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    localStorage.setItem("snn-ai-active-conversation-id", conv.id);
  }, conversation);
}

test("AI delete dialog keyboard smoke", async ({ page }) => {
  await mockAiStatusOffline(page);
  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await seedConversation(page, { id: "browser-smoke", title: "Browser smoke conversation", createdAt: Date.now(), updatedAt: Date.now(), messages: [{ role: "user", content: `https://example.com/${"unbroken-token-".repeat(90)}\n第一段消息。\n\n第二段消息。` }], version: 1 });
  await page.reload({ waitUntil: "domcontentloaded" });
  const messageBubble = page.locator('[class*="messageBubble"]').first();
  await expect(messageBubble).toBeVisible();
  expect(await messageBubble.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const deleteButton = page.locator('[aria-label="删除对话：Browser smoke conversation"]');
  await deleteButton.locator("xpath=..").hover();
  await deleteButton.click();
  const dialog = page.locator('[role="dialog"]');
  const cancel = dialog.getByRole("button", { name: "取消" });
  const confirm = dialog.getByRole("button", { name: "删除" });
  await expect(dialog).toBeVisible();
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(confirm).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(confirm).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  await expect(page.locator('[aria-label="删除对话：Browser smoke conversation"]')).toBeFocused();
});

// F-01: a persisted thinking preference must not diverge the first client
// render from the server render (React #418) and must still restore after mount.
test("AI thinking preference restores without hydration errors", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await mockAiStatusOffline(page);
  await page.addInitScript("localStorage.setItem('snn-ai-thinking-mode', 'true')");
  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  const toggle = page.getByRole("button", { name: /深度思考/ });
  // Persisted preference restored after hydration, without any hydration error.
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  expect(errors).toEqual([]);
  // Toggling off persists the preference (read back from storage, not the DOM).
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate(() => localStorage.getItem("snn-ai-thinking-mode"))).toBe("false");
  expect(errors).toEqual([]);
});

// F-02: the title generated for a new conversation's first message must
// survive response completion and reload (previously overwritten with
// "新对话" by a stale-state lookup in the request's finally block).
test("AI first-message title persists after response completion and reload", async ({ page }) => {
  await mockAiStatusOffline(page);
  await page.route("**/api/ai/chat/stream", (route) => route.fulfill({ status: 503, contentType: "text/plain", body: "offline" }));
  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await page.fill("#ai-message", "帮我分析一下这个项目");
  await page.keyboard.press("Enter");
  await expect(page.locator('[class*="streamNotice"]').first()).toBeVisible();
  const title = page.locator('[class*="historyItemTitle"]').first();
  await expect(title).toHaveText("帮我分析一下这个项目");
  await page.waitForTimeout(900);
  await expect(title).toHaveText("帮我分析一下这个项目");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator('[class*="historyItemTitle"]').first()).toHaveText("帮我分析一下这个项目");
});

// F-04: disabling the (empty) textarea during streaming must not change its
// geometry — previously it shrank 40px → 36px and made the composer jump.
test("AI composer textarea keeps geometry while disabled", async ({ page }) => {
  await mockAiStatusOffline(page);
  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  const textarea = page.locator("#ai-message");
  const enabledHeight = await textarea.evaluate((element) => element.getBoundingClientRect().height);
  await textarea.evaluate((element) => { element.disabled = true; });
  const disabledHeight = await textarea.evaluate((element) => element.getBoundingClientRect().height);
  expect(disabledHeight).toBe(enabledHeight);
});

// F-03: with the composer at its max multiline height, the last message must
// stop fully above the floating composer with a real safety gap.
for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
  test(`AI max multiline composer keeps last message clear ${viewport.width}px`, async ({ page }) => {
    await mockAiStatusOffline(page);
    const messages = [];
    for (let i = 0; i < 6; i++) {
      messages.push({ role: "user", content: `问题 ${i + 1}：` + "较长的中文提问内容".repeat(8) });
      messages.push({ role: "assistant", content: "这是用于验证保留空间的助手回复。".repeat(16) });
    }
    await page.setViewportSize(viewport);
    await page.goto("/ai/", { waitUntil: "domcontentloaded" });
    await seedConversation(page, { id: `audit-max-${viewport.width}`, title: `max multiline ${viewport.width}`, createdAt: Date.now(), updatedAt: Date.now(), messages, version: 1 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.fill("#ai-message", Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 行多行输入`).join("\n"));
    await page.locator('[class*="messages"]').evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const bubble = page.locator('[class*="messageBubble"]').last();
    const geometry = await page.evaluate(() => {
      const bubbleRect = document.querySelector('[class*="messageBubble"]').getBoundingClientRect();
      const composerRect = document.querySelector("form").getBoundingClientRect();
      return { bubbleBottom: bubbleRect.bottom, composerTop: composerRect.top };
    });
    expect(await bubble.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(geometry.bubbleBottom).toBeLessThan(geometry.composerTop);
    expect(geometry.composerTop - geometry.bubbleBottom).toBeGreaterThanOrEqual(8);
  });
}

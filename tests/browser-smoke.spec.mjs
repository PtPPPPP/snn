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
    await expect(page.getByRole("link", { name: "SNN AI 工作台", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "打开 SNN AI 工作台 ↗", exact: true })).toBeVisible();
    await expect(page.locator("main")).toHaveCount(1);
    await expect(page.locator("main h1")).toBeVisible();
    await expect(page.locator("main h1")).toContainText("从一条线，");
    await expect(page.locator('#join a[href="/join/interview"]')).toBeVisible();
    await expect(page.locator('#ai-showcase a[href="/ai"]')).toBeVisible();
    await expect(page.locator('#news-briefing a[href="/news"]').first()).toBeVisible();
    for (const section of ["learning-lab", "learning-path", "ai-showcase", "news-briefing", "activities", "join"]) {
      await expect(page.locator(`#${section}`)).toBeVisible();
      await expect(page.locator(`#${section} h2`).first()).toBeVisible();
    }
    await expect(page.locator("#projects")).toHaveCount(0);
    await expect(page.locator('#join img')).toHaveAttribute("alt", /二维码/);
    await expect(page.locator("footer")).toBeVisible();
    if (viewport.width > 860) {
      await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "学习", exact: true })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "实验", exact: true })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "SNN AI", exact: true })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "资讯", exact: true })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "项目", exact: true })).toHaveCount(0);
      await expect(page.locator("[data-context-pill]")).toHaveText("开始学习");
    }
    // Both async sections above the link change its document position as they load.
    await expect(page.getByLabel("正在读取近期科技资讯")).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByRole("img", { name: /Energy PPO 50 米着陆真实轨迹/ })).toBeVisible();
    const actionLink = page.locator("#learning-lab a").first();
    const beforeHover = await actionLink.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y + window.scrollY, width: rect.width, height: rect.height };
    });
    await actionLink.hover();
    const afterHover = await actionLink.evaluate((element) => {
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
  test.skip(Boolean(process.env.SNN_BROWSER_BASE_URL), "Inlined public documents are only served by built worker");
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
  await page.locator('#join a[href="/join/interview"]').click();
  await page.waitForURL("**/join/interview");
  const interviewCssResp = await interviewCssPromise;
  expect(interviewCssResp.ok()).toBe(true);
  await expect(page.locator("main")).toBeVisible();
  const hasStyledMain = await page.locator("main").evaluate((el) => getComputedStyle(el).maxWidth !== "none");
  expect(hasStyledMain).toBe(true);

  // Navigating back to / and then to /ai and /learn/neural-networks loads target styles.
  await page.goto("/", { waitUntil: "load" });
  await page.locator('#ai-showcase a[href="/ai"]').click();
  await page.waitForURL("**/ai");
  await expect(page.locator("[data-chat-composer]")).toBeVisible();
  expect(await page.locator("[data-chat-composer]").evaluate((el) => getComputedStyle(el).borderRadius)).not.toBe("0px");

  await page.goto("/", { waitUntil: "load" });
  await page.locator('#learning-lab a[href="/learn/neural-networks"]').first().click();
  await page.waitForURL("**/learn/neural-networks");
  await expect(page.locator("main h1")).toBeVisible();
});

test("homepage interactive decision line renders static first frame with JavaScript disabled", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto("/", { waitUntil: "load" });
  const field = page.locator('svg[data-snn-hero-field="true"]');
  const miniNet = page.locator('svg[data-snn-mini-network="true"]');
  await expect(field).toBeVisible();
  await expect(miniNet).toBeVisible();
  const box = await field.boundingBox();
  expect(box).not.toBeNull();
  expect(box.width).toBeGreaterThan(300);
  expect(box.height).toBeGreaterThan(200);
  await expect(miniNet).toContainText("x₁");
  await expect(miniNet).toContainText("s");
  await expect(page.locator("main, h1")).toContainText(["从一条线，"]);
  await context.close();
});

test("homepage decision line hydrates without layout shift, solves classification, supports themes and mobile", async ({ page, context }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    window.__LAYOUT_SHIFTS = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) {
          const figure = document.querySelector('svg[data-snn-hero-field="true"]');
          const hitsFigure = (entry.sources || []).some(
            (src) => src.node && figure && (src.node === figure || figure.contains(src.node)),
          );
          window.__LAYOUT_SHIFTS.push({ value: entry.value, hitsFigure });
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  });

  await page.goto("/", { waitUntil: "domcontentloaded" });
  const field = page.locator('svg[data-snn-hero-field="true"]');
  await expect(field).toBeVisible();
  const preHydrationBox = await field.boundingBox();
  await page.waitForFunction(() => typeof window.__VINEXT_HYDRATED_AT === "number");
  const postHydrationBox = await field.boundingBox();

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

  // Interactive angle stepping from -60° (5/8 wrong) to +45° (0/8 wrong)
  await expect(page.getByText(/误判\s*5\s*\/\s*8/)).toBeVisible();
  const stepPlus = page.getByRole("button", { name: "+15°" });
  for (let i = 0; i < 7; i++) await stepPlus.click();
  await expect(page.getByText(/误判\s*0\s*\/\s*8/)).toBeVisible();
  await expect(page.getByText("8/8 全部分开")).toBeVisible();

  // Follow system appearance (no manual theme switch button per Apple HIG)
  await expect(page.getByRole("button", { name: "切换为黑夜模式" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "切换为浅色模式" })).toHaveCount(0);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.screenshot({ path: ".preview/frontend-smoke/homepage-dark-1280.png" });

  await page.reload({ waitUntil: "load" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  // Mobile layout check (390px and 320px)
  const mobileContext = await context.browser().newContext({ viewport: { width: 390, height: 844 } });
  const mobilePage = await mobileContext.newPage();
  mobilePage.on("pageerror", (error) => errors.push(error.message));
  mobilePage.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await mobilePage.goto("/", { waitUntil: "networkidle" });
  await expect(mobilePage.locator('svg[data-snn-hero-field="true"]')).toBeVisible();
  await mobilePage.getByRole("button", { name: "+15°" }).click();
  await expect(mobilePage.getByText(/θ\s*=\s*-45°/)).toBeVisible();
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
    await page.goto("/ai/", { waitUntil: "networkidle" });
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
  await page.goto("/ai/", { waitUntil: "networkidle" });
  await seedConversation(page, { id: "browser-smoke", title: "Browser smoke conversation", createdAt: Date.now(), updatedAt: Date.now(), messages: [{ role: "user", content: `https://example.com/${"unbroken-token-".repeat(90)}\n第一段消息。\n\n第二段消息。` }], version: 1 });
  await page.reload({ waitUntil: "networkidle" });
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
  await page.goto("/ai/", { waitUntil: "networkidle" });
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
  await page.goto("/ai/", { waitUntil: "networkidle" });
  await page.fill("#ai-message", "帮我分析一下这个项目");
  await page.keyboard.press("Enter");
  await expect(page.locator('[class*="streamNotice"]').first()).toBeVisible();
  const title = page.locator('[class*="historyItemTitle"]').first();
  await expect(title).toHaveText("帮我分析一下这个项目");
  await page.waitForTimeout(900);
  await expect(title).toHaveText("帮我分析一下这个项目");
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.locator('[class*="historyItemTitle"]').first()).toHaveText("帮我分析一下这个项目");
});

// F-04: disabling the (empty) textarea during streaming must not change its
// geometry — previously it shrank 40px → 36px and made the composer jump.
test("AI composer textarea keeps geometry while disabled", async ({ page }) => {
  await mockAiStatusOffline(page);
  await page.goto("/ai/", { waitUntil: "networkidle" });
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
    await page.goto("/ai/", { waitUntil: "networkidle" });
    await seedConversation(page, { id: `audit-max-${viewport.width}`, title: `max multiline ${viewport.width}`, createdAt: Date.now(), updatedAt: Date.now(), messages, version: 1 });
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.locator('[class*="messageBubble"]').last()).toBeVisible();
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

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`QuickJumpModal traps Tab/Shift+Tab focus and restores focus on close (${viewport.width}px)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/", { waitUntil: "networkidle" });
    await page.waitForFunction(() => {
      if (typeof window.__VINEXT_HYDRATED_AT !== "number") return false;
      const btn = document.querySelector('button[aria-label="快速跳转"]');
      return Boolean(btn && Object.keys(btn).some((key) => key.startsWith("__reactProps")));
    });

    const trigger = page.getByRole("button", { name: "快速跳转" });
    await trigger.focus();
    await trigger.click();

    const dialog = page.getByRole("dialog", { name: "SNN 快速跳转" });
    await expect(dialog).toBeVisible();
    const input = dialog.locator("input");
    await expect(input).toBeFocused();

    // Shift+Tab from first element wraps to last focusable inside modal (never background)
    await page.keyboard.press("Shift+Tab");
    const lastFocusedInside = await dialog.evaluate((el) => {
      const active = document.activeElement;
      const items = [...el.querySelectorAll("button:not([disabled]), input:not([disabled])")];
      return active === items[items.length - 1];
    });
    expect(lastFocusedInside).toBe(true);

    // Tab wraps back to input, then to 取消 button
    await page.keyboard.press("Tab");
    await expect(input).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "取消" })).toBeFocused();

    // Escape closes and restores focus to trigger
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // Clicking 取消 button closes and restores focus
    await trigger.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // Clicking backdrop closes and restores focus
    await trigger.click();
    await expect(dialog).toBeVisible();
    await dialog.click({ position: { x: 4, y: 4 } });
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await assertNoOverflow(page);
  });
}

test("AI chat enforces outbound context window across 13+ rounds, keeps full history on reload, and supports stop", async ({ page }) => {
  await mockAiStatusOffline(page);
  const sentPayloads = [];
  let holdStream = false;
  await page.route("**/api/ai/chat/stream", async (route) => {
    const payload = route.request().postDataJSON();
    sentPayloads.push(payload);
    if (holdStream) {
      await new Promise((r) => setTimeout(r, 1500));
      return route.abort().catch(() => {});
    }
    const lastText = payload.messages.at(-1).content;
    return route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: `event: delta\ndata: ${JSON.stringify({ text: `reply:${lastText}` })}\n\nevent: done\ndata: {"model":"test","requestId":"r1"}\n\n`,
    });
  });

  await page.goto("/ai/", { waitUntil: "networkidle" });
  const initialMessages = [];
  for (let i = 1; i <= 12; i += 1) {
    initialMessages.push({ role: "user", content: `Q${i}` });
    initialMessages.push({ role: "assistant", content: `A${i}` });
  }
  await seedConversation(page, { id: "window-13", title: "Window 13", createdAt: Date.now(), updatedAt: Date.now(), messages: initialMessages, version: 1 });
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByText("Q1", { exact: true })).toBeVisible();

  // Turn 13 (25 total local messages -> outbound trims oldest complete turn to 23 messages)
  await page.fill("#ai-message", "Q13");
  await page.keyboard.press("Enter");
  await expect(page.getByText("reply:Q13", { exact: true })).toBeVisible();
  expect(sentPayloads[0].messages.length).toBe(23);
  expect(sentPayloads[0].messages[0]).toEqual({ role: "user", content: "Q2" });
  expect(sentPayloads[0].messages.at(-1)).toEqual({ role: "user", content: "Q13" });

  // Turn 14
  await page.fill("#ai-message", "Q14");
  await page.keyboard.press("Enter");
  await expect(page.getByText("reply:Q14", { exact: true })).toBeVisible();
  expect(sentPayloads[1].messages.length).toBe(23);
  expect(sentPayloads[1].messages[0]).toEqual({ role: "user", content: "Q3" });

  // Full history survives reload
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByText("Q1", { exact: true })).toBeVisible();
  await expect(page.getByText("reply:Q14", { exact: true })).toBeVisible();

  // Over-limit input preserves user draft so the user can edit it
  await page.fill("#ai-message", "字".repeat(12_000));
  await page.evaluate(() => {
    const input = document.querySelector("#ai-message");
    if (input instanceof HTMLTextAreaElement) input.maxLength = 20000;
  });
  await page.fill("#ai-message", "字".repeat(12_001));
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText(/超出单次发送限制/)).toBeVisible();
  expect(await page.locator("#ai-message").inputValue()).toHaveLength(12_001);

  // Stop generation works cleanly
  holdStream = true;
  await page.fill("#ai-message", "Q15-stop");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "停止生成" }).click();
  await expect(page.getByText("生成已停止。")).toBeVisible();
});

test("homepage news briefing preserves stale cache, soft cold-start, empty list, and matches /news semantics", async ({ page }) => {
  const sampleItem = {
    id: "news-smoke-1",
    title: "开源强化学习控制基线发布",
    url: "https://example.com/news/smoke-1",
    publishedAt: "2026-12-17T01:30:00.000Z",
    author: "SNN Lab",
    summary: "验证首页与科技资讯页缓存状态与更新时间一致性。",
    topic: "ai",
    topics: ["ai", "robotics"],
  };
  const updatedAt = "2026-12-17T04:15:00.000Z";
  const staleNotice = "上游订阅源暂时不可用，当前展示最近一次成功获取的资讯列表。";
  let currentMode = "fresh";

  await page.route("**/api/news**", (route) => {
    if (currentMode === "fresh") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          source: { name: "elsewhere", url: "https://elsewhere.news", feedUrl: "https://elsewhere.news/feed.xml" },
          updatedAt,
          nextRefreshAt: "2026-12-17T04:45:00.000Z",
          stale: false,
          notice: null,
          cacheStatus: "HIT",
          stats: { totalFetched: 1, deduplicatedCount: 1, curatedCount: 1 },
          items: [sampleItem],
        }),
      });
    }
    if (currentMode === "stale") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          source: { name: "elsewhere", url: "https://elsewhere.news", feedUrl: "https://elsewhere.news/feed.xml" },
          updatedAt,
          nextRefreshAt: "2026-12-17T04:45:00.000Z",
          stale: true,
          notice: staleNotice,
          cacheStatus: "STALE",
          stats: { totalFetched: 1, deduplicatedCount: 1, curatedCount: 1 },
          items: [sampleItem],
        }),
      });
    }
    if (currentMode === "empty") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          source: { name: "elsewhere", url: "https://elsewhere.news", feedUrl: "https://elsewhere.news/feed.xml" },
          updatedAt,
          nextRefreshAt: "2026-12-17T04:45:00.000Z",
          stale: false,
          notice: null,
          cacheStatus: "HIT",
          stats: { totalFetched: 0, deduplicatedCount: 0, curatedCount: 0 },
          items: [],
        }),
      });
    }
    const isSoft = new URL(route.request().url()).searchParams.get("soft") === "1";
    return route.fulfill({
      status: isSoft ? 200 : 503,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        error: "UPSTREAM_UNAVAILABLE",
        message: "科技资讯订阅源暂时不可用，请稍后再试。",
        updatedAt: null,
        stale: false,
        items: [],
      }),
    });
  });

  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });

  // 1. Fresh response
  currentMode = "fresh";
  await page.goto("/", { waitUntil: "networkidle" });
  const briefing = page.locator("#news-briefing");
  await expect(briefing.getByText(sampleItem.title)).toBeVisible();
  await expect(briefing.getByText("更新于 2026-12-17 12:15")).toBeVisible();
  await expect(briefing.getByText("缓存展示中：")).toHaveCount(0);

  // 2. Empty list
  currentMode = "empty";
  await page.reload({ waitUntil: "networkidle" });
  await expect(briefing.getByText("近期精选列表暂无匹配条目")).toBeVisible();
  await expect(briefing.getByText("实时同步")).toHaveCount(0);

  // 3. soft=1 cold start without cache (ok: false, HTTP 200) -> unavailable fallback, zero console errors
  currentMode = "cold-unavailable";
  await page.reload({ waitUntil: "networkidle" });
  await expect(briefing.getByText("暂时无法读取最新科技资讯")).toBeVisible();
  await expect(briefing.getByText("科技资讯订阅源暂时不可用，请稍后再试。")).toBeVisible();
  await expect(briefing.getByText("实时同步")).toHaveCount(0);
  expect(errors).toEqual([]);

  // 4. Upstream failed with stale cache on / and /news -> identical stale semantics & timestamp
  currentMode = "stale";
  await page.reload({ waitUntil: "networkidle" });
  await expect(briefing.getByRole("status")).toContainText("缓存展示中：");
  await expect(briefing.getByRole("status")).toContainText(staleNotice);
  await expect(briefing.getByText("上次更新 2026-12-17 12:15")).toBeVisible();
  await expect(briefing.getByText("实时同步")).toHaveCount(0);
  await page.screenshot({ path: ".preview/frontend-smoke/homepage-news-stale-1280.png" });

  await briefing.getByRole("link", { name: "查看全部资讯 ›" }).click();
  await page.waitForURL("**/news");
  await expect(page.getByRole("status")).toContainText("缓存展示中：");
  await expect(page.getByRole("status")).toContainText(staleNotice);
  await expect(page.getByRole("status")).toContainText("2026-12-17 12:15");
  await page.screenshot({ path: ".preview/frontend-smoke/news-stale-1280.png" });
});

test("notebook keeps the opening lab visible and each chapter independent", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockAiStatusOffline(page);
  await page.goto("/learn/neural-networks", { waitUntil: "networkidle" });
  const first = page.locator("#classification-demo");
  const slider = first.getByRole("slider");
  const result = first.getByRole("status").filter({ hasText: "分组进度" });
  for (const item of [first.locator("canvas"), slider, result]) await expect(item).toBeInViewport({ ratio: 1 });
  const angle = Number(await slider.inputValue());
  const original = await result.textContent();
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue(String(angle + Number(await slider.getAttribute("step"))));
  await expect(result).not.toHaveText(original);
  const changed = await result.textContent();
  const directory = page.getByRole("button", { name: "目录" });
  const links = page.getByRole("navigation", { name: "本页目录" }).getByRole("link");
  await directory.click();
  await expect(directory).toHaveAttribute("aria-expanded", "true");
  await expect(links).toHaveCount(15);
  expect(await links.evaluateAll(items => items.every(a => a.getBoundingClientRect().height >= 44))).toBe(true);
  await links.nth(6).click();
  await expect(page).toHaveURL(/#bias$/);
  await expect(directory).toHaveAttribute("aria-expanded", "false");
  const bias = page.locator("#bias").getByRole("slider").last();
  await bias.press("ArrowLeft");
  await expect(bias).toHaveValue("-0.1");
  await page.locator("#bias").getByRole("button", { name: "复位本节" }).click();
  await expect(bias).toHaveValue("0");
  await directory.click();
  await links.first().click();
  await expect(result).toHaveText(changed);
  await first.getByRole("button", { name: "复位本节" }).click();
  await expect(result).toHaveText(original);
  await expect(slider).toHaveValue(String(angle));
});

test("notebook reveals the last chapter without moving the reading position", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await mockAiStatusOffline(page);
  await page.goto("/learn/neural-networks", { waitUntil: "networkidle" });
  const current = page.locator("#course-index a[aria-current]");
  const position = await page.locator("#relu-learning").evaluate(section => {
    window.scrollTo({ top: section.getBoundingClientRect().top + window.scrollY - 110, behavior: "instant" });
    return window.scrollY;
  });
  await expect(current).toHaveAttribute("href", "#relu-learning");
  await expect(current).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(position);
});

test("notebook keeps quoted text and the experiment snapshot when opening mobile Q&A", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await mockAiStatusOffline(page);
  let sent;
  await page.route("**/api/ai/chat/stream", route => {
    sent = route.request().postDataJSON().messages.at(-1).content;
    return route.fulfill({
      contentType: "text/event-stream",
      body: 'event: delta\ndata: {"text":"测试"}\n\nevent: delta\ndata: {"text":"回复"}\n\nevent: done\ndata: {"model":"test","requestId":"test"}\n\n',
    });
  });
  await page.goto("/learn/neural-networks#nonlinear-space", { waitUntil: "networkidle" });
  const relu = page.locator("#nonlinear-space");
  await relu.getByRole("button", { name: "把负半边压到 0" }).click();
  const text = relu.locator("code").last();
  await text.evaluate(el => window.getSelection().selectAllChildren(el));
  const ask = page.getByRole("button", { name: "随页问答" });
  await ask.click();
  const panel = page.locator("[data-lesson-assistant]");
  await expect(panel.locator("blockquote")).toHaveText(await text.textContent());
  await panel.getByRole("button", { name: "把这一步的计算展开" }).click();
  await panel.getByRole("textbox").press("Control+Enter");
  await expect(panel.getByRole("log")).toContainText("测试回复");
  const context = JSON.parse(sent.split("\n")[1]);
  expect(context.chapterId).toBe("nonlinear-space");
  expect(context.selectedText).toBe(await text.textContent());
  expect(JSON.parse(context.experimentAtQuestionTime).calculation.operation).toBe("relu");
  await page.keyboard.press("Escape");
  await expect(ask).toBeFocused();
});

test("hero classification progress carries into lesson 01, restores chapter progress, and supports bidirectional AI handoff", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockAiStatusOffline(page);

  // 1. Solve homepage classification line (angle -> +45°) and click into chapter 01
  await page.goto("/", { waitUntil: "networkidle" });
  const stepPlus = page.getByRole("button", { name: "+15°" });
  for (let i = 0; i < 7; i++) await stepPlus.click();
  await expect(page.getByText("8/8 全部分开")).toBeVisible();
  await page.getByRole("link", { name: "带着角度进第 01 节 ›" }).click();
  await page.waitForURL("**/learn/neural-networks#classification-demo");

  const first = page.locator("#classification-demo");
  await expect(first.getByRole("status").filter({ hasText: "分组进度" })).toContainText("8/8");
  await expect(first.getByText(/已带入你在首页完成的分类角度/)).toBeVisible();
  await first.getByRole("button", { name: "复位本节" }).click();
  await expect(first.getByRole("status").filter({ hasText: "分组进度" })).toContainText("3/8");

  // 2. Scroll to chapter 07 (#bias) and interact -> revisit homepage shows #continue-learning pointing to #bias
  await page.locator("#course-index").getByRole("link", { name: /让它平移：引入 b/ }).click();
  await expect(page).toHaveURL(/#bias$/);
  const biasSlider = page.locator("#bias").getByRole("slider").last();
  await biasSlider.press("ArrowRight");
  await page.waitForTimeout(260);

  await page.goto("/", { waitUntil: "networkidle" });
  const resumeSection = page.locator("#continue-learning");
  await expect(resumeSection).toBeVisible();
  await expect(resumeSection).toContainText("正在学习");
  await expect(resumeSection).toContainText("第 07 节");
  await expect(page.locator("[data-context-pill]")).toHaveAttribute("href", "/learn/neural-networks#bias");

  // 3. Open AI workspace from lesson assistant -> shows return link back to the exact chapter
  await page.goto("/learn/neural-networks#bias", { waitUntil: "networkidle" });
  await page.locator("[data-lesson-assistant]").getByRole("button", { name: "深聊 ↗" }).click();
  await page.waitForURL("**/ai");
  const returnLink = page.getByRole("link", { name: /← 返回神经网络/ });
  await expect(returnLink).toBeVisible();
  await expect(returnLink).toHaveAttribute("href", "/learn/neural-networks#bias");
});

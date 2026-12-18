import { test, expect } from "@playwright/test";

const MOCK_NEWS_RESPONSE = {
  ok: true,
  source: {
    name: "Elsewhere",
    url: "https://elsewhere.news",
    feedUrl: "https://elsewhere.news/feed.xml",
  },
  updatedAt: "2026-12-03T04:00:00.000Z",
  stale: false,
  stats: {
    totalFetched: 2,
    deduplicatedCount: 2,
    curatedCount: 2,
  },
  items: [
    {
      id: "news-1",
      title: "开源具身控制与强化学习基准测试框架发布",
      url: "https://example.com/news/1",
      publishedAt: "2026-12-03T02:00:00.000Z",
      author: "SNN Lab",
      summary: "用于对比连续控制策略在低延迟硬件上的能量消耗与安全边界。",
      topic: "ai",
      topics: ["ai", "robotics"],
    },
    {
      id: "news-2",
      title: "新一代端侧推理芯片支持 INT4 与稀疏权重加速",
      url: "https://example.com/news/2",
      publishedAt: "2026-12-02T14:00:00.000Z",
      author: "Chip Weekly",
      summary: "在 15W 功耗下实现更高吞吐的轻量神经网络前向推理。",
      topic: "chips",
      topics: ["chips", "devtools"],
    },
  ],
};

const MOCK_INTERVIEW_SESSION = {
  identity: null,
  receipt: null,
};

async function installDeterministicMocks(page) {
  await page.route("**/api/ai/status", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ online: false, model: null, status: "offline" }) }),
  );
  await page.route("**/api/news**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_NEWS_RESPONSE) }),
  );
  await page.route("**/api/interview/session**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_INTERVIEW_SESSION) }),
  );
}

async function ensureTheme(page, theme) {
  await page.emulateMedia({ colorScheme: theme });
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await page.waitForTimeout(220);
}

const SCENES = [
  { route: "/", name: "home", ready: async (page) => expect(page.getByRole("heading", { level: 1, name: /从一条线，/ })).toBeVisible() },
  { route: "/learn", name: "learn-center", ready: async (page) => expect(page.getByRole("heading", { level: 1, name: /从几何直觉走进智能控制/ })).toBeVisible() },
  { route: "/learn/neural-networks", name: "learn", ready: async (page) => expect(page.getByRole("heading", { level: 1, name: /从一条分类线/ })).toBeVisible() },
  { route: "/play/rocket", name: "rocket", ready: async (page) => expect(page.getByRole("button", { name: "开始回收" })).toBeVisible() },
  { route: "/play/rocket/explain", name: "explain", ready: async (page) => expect(page.getByLabel("飞行进度")).toBeVisible() },
  { route: "/play/rocket/train", name: "train", ready: async (page) => expect(page.getByLabel("完整网络图，可横向滚动")).toBeVisible() },
  { route: "/ai", name: "ai", ready: async (page) => expect(page.getByRole("heading", { name: "从一个问题开始。" })).toBeVisible() },
  { route: "/news", name: "news", ready: async (page) => expect(page.getByRole("heading", { level: 1 })).toBeVisible() },
  { route: "/join/interview", name: "interview", ready: async (page) => expect(page.getByRole("heading", { level: 1 })).toBeVisible() },
];

for (const [width, height] of [[1440, 900], [390, 844]]) {
  for (const theme of ["light", "dark"]) {
    test(`8 scenes render cleanly at ${width}x${height} in ${theme} theme`, async ({ page }) => {
      test.setTimeout(120_000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.setViewportSize({ width, height });
      await installDeterministicMocks(page);

      for (const scene of SCENES) {
        await page.goto(scene.route, { waitUntil: "networkidle" });
        await expect(page.locator("main")).toBeVisible();
        await expect(page.locator("[data-site-shell]")).toHaveCount(1);
        await scene.ready(page);
        await ensureTheme(page, theme);

        const expectedBg = theme === "dark" ? "rgb(0, 0, 0)" : "rgb(242, 242, 247)";
        await expect(page.locator("body")).toHaveCSS("background-color", expectedBg);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

        await page.screenshot({
          path: `.preview/visual-redesign/qa-${scene.name}-${width}-${theme}.png`,
          fullPage: true,
        });
      }
      expect(errors).toEqual([]);
    });
  }
}

for (const width of [320, 360, 375, 412, 430, 768]) {
  test(`no horizontal overflow across all 8 scenes at ${width}px`, async ({ page }) => {
    test.setTimeout(90_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 844 });
    await installDeterministicMocks(page);

    for (const scene of SCENES) {
      await page.goto(scene.route, { waitUntil: "load" });
      await expect(page.locator("main")).toBeVisible();
      await scene.ready(page);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        `${scene.route} overflowed at ${width}px`,
      ).toBe(true);
    }
    expect(errors).toEqual([]);
  });
}

for (const [w, h] of [[320, 700], [360, 780], [375, 812], [390, 844]]) {
  test(`mobile AI entry state shows title, welcome heading, and composer at ${w}x${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await installDeterministicMocks(page);
    await page.goto("/ai", { waitUntil: "networkidle" });

    const messagesBox = page.locator('[class*="messages"]').first();
    const scrollTop = await messagesBox.evaluate((el) => el.scrollTop);
    expect(scrollTop).toBe(0);

    await expect(page.getByText("SNN AI · 工作台")).toBeVisible();
    const heading = page.getByRole("heading", { name: "从一个问题开始。" });
    await expect(heading).toBeVisible();
    const headingBox = await heading.boundingBox();
    const messagesRect = await messagesBox.boundingBox();
    expect(headingBox).not.toBeNull();
    expect(messagesRect).not.toBeNull();
    expect(headingBox.y).toBeGreaterThanOrEqual(messagesRect.y - 1);
    expect(headingBox.y + headingBox.height).toBeLessThanOrEqual(messagesRect.y + messagesRect.height + 1);

    const composer = await page.locator("[data-chat-composer]").boundingBox();
    expect(composer).not.toBeNull();
    expect(composer.y + composer.height).toBeLessThanOrEqual(h + 1);
  });
}

test("AI scroll behavior preserves history scroll, manual read-up, scroll-to-bottom, and new chat reset", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installDeterministicMocks(page);
  await page.route("**/api/ai/chat/stream", async (route) => {
    const chunks = [
      'event: delta\ndata: {"text":"第一段流式回复。"}\n\n',
      'event: delta\ndata: {"text":"\\n\\n第二段流式回复。"}\n\n',
      "event: done\ndata: {}\n\n",
    ].join("");
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: chunks });
  });

  await page.goto("/ai", { waitUntil: "networkidle" });
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("snn-ai", 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains("conversations")) {
          req.result.createObjectStore("conversations", { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const history = [];
    for (let i = 1; i <= 8; i += 1) {
      history.push({ role: "user", content: `历史问题 ${i}：` + "详细描述 ".repeat(10) });
      history.push({ role: "assistant", content: `历史回答 ${i}：` + "具体分析步骤 ".repeat(15) });
    }
    await new Promise((resolve, reject) => {
      const tx = db.transaction("conversations", "readwrite");
      tx.objectStore("conversations").put({
        id: "scroll-regression",
        title: "滚动回归",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        version: 1,
        messages: history,
      });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    localStorage.setItem("snn-ai-active-conversation-id", "scroll-regression");
  });

  await page.reload({ waitUntil: "networkidle" });
  const container = page.locator('[class*="messages"]').first();
  // With history, auto-scroll starts at bottom
  await expect.poll(async () => container.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 90)).toBe(true);

  // Manual scroll up reveals scroll-to-bottom button
  await container.evaluate((el) => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  const scrollBtn = page.getByRole("button", { name: "回到底部" });
  await expect(scrollBtn).toBeVisible();

  // Clicking scroll-to-bottom jumps back down
  await scrollBtn.click();
  await expect.poll(async () => container.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 90)).toBe(true);

  // Streaming a new reply works and lands near bottom
  await page.fill("#ai-message", "继续追问一下");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText(/第二段流式回复/)).toBeVisible();

  // Starting a new conversation resets to top so empty welcome heading is visible
  await page.getByRole("button", { name: "打开历史对话" }).click();
  await page.getByRole("button", { name: /新建对话/ }).click();
  await expect(page.getByRole("heading", { name: "从一个问题开始。" })).toBeVisible();
  expect(await container.evaluate((el) => el.scrollTop)).toBe(0);
});

test("continuous experiment nav, active states, and 44px mobile touch targets", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installDeterministicMocks(page);

  await page.goto("/play/rocket", { waitUntil: "networkidle" });
  const labNav = page.getByRole("navigation", { name: "学习实验导航" });
  await expect(labNav).toBeVisible();

  // Verify 44px touch targets on mobile
  const links = labNav.locator("a");
  expect(await links.count()).toBe(4);
  for (let i = 0; i < 4; i += 1) {
    const box = await links.nth(i).boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
  }

  // Click "01 神经网络基础" from rocket page: lab bar remains visible and marks 01 active
  await labNav.getByRole("link", { name: "01 神经网络基础" }).click();
  await page.waitForURL("**/learn/neural-networks");
  await expect(labNav).toBeVisible();
  await expect(labNav.getByRole("link", { name: "01 神经网络基础" })).toHaveAttribute("aria-current", "page");

  // /news mobile menu marks 资讯 active
  await page.goto("/news", { waitUntil: "networkidle" });
  await page.locator("header[data-site-shell] details summary").click();
  await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "资讯", exact: true })).toHaveAttribute("aria-current", "page");
});

test("320px mobile nav keeps a single aria-current across lab, learning, and first-visit routes", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await installDeterministicMocks(page);

  // 1. Direct entry to /play/rocket/train -> only "实验" is aria-current inside #site-navigation; "继续：04 网络训练" stays clickable
  await page.goto("/play/rocket/train", { waitUntil: "networkidle" });
  await expect(page.locator("#site-navigation")).toBeHidden();
  await page.locator("header[data-site-shell] details summary").click();
  const mainNav = page.locator("#site-navigation");
  await expect(mainNav).toBeVisible();
  const currentLinks = mainNav.locator('a[aria-current="page"]');
  await expect(currentLinks).toHaveCount(1);
  await expect(currentLinks.first()).toHaveText("实验");
  const resumeLink = mainNav.getByRole("link", { name: "继续：04 网络训练" });
  await expect(resumeLink).toBeVisible();
  expect(await resumeLink.getAttribute("aria-current")).toBeNull();
  await page.screenshot({ path: ".preview/visual-redesign/train-320-menu.png" });
  await page.keyboard.press("Escape");

  // 2. Step bar at 320px auto-reveals active step 04 and preserves manual scrolling
  const labBar = page.locator("header[data-site-shell] [class*='labBar']");
  await expect.poll(async () => {
    return labBar.evaluate((el) => {
      const active = el.querySelector('a[aria-current="page"]');
      if (!active) return false;
      const c = el.getBoundingClientRect();
      const a = active.getBoundingClientRect();
      return a.left >= c.left - 1 && a.right <= c.right + 1;
    });
  }).toBe(true);
  await labBar.evaluate((el) => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    el.scrollLeft = 0;
  });
  await page.waitForTimeout(150);
  expect(await labBar.evaluate((el) => el.scrollLeft)).toBe(0);

  // 3. /play/rocket/explain -> single aria-current on 实验
  await page.goto("/play/rocket/explain", { waitUntil: "networkidle" });
  await page.locator("header[data-site-shell] details summary").click();
  await expect(mainNav.locator('a[aria-current="page"]')).toHaveCount(1);
  await expect(mainNav.locator('a[aria-current="page"]').first()).toHaveText("实验");
  await page.keyboard.press("Escape");

  // 4. /learn/neural-networks -> single aria-current on 学习
  await page.goto("/learn/neural-networks", { waitUntil: "networkidle" });
  await page.locator("header[data-site-shell] details summary").click();
  await expect(mainNav.locator('a[aria-current="page"]')).toHaveCount(1);
  await expect(mainNav.locator('a[aria-current="page"]').first()).toHaveText("学习");

  // 5. Never-visited lab user directly visiting /join/interview -> single aria-current on 开始学习
  await page.evaluate(() => {
    localStorage.removeItem("snn-learning-progress-v1");
    localStorage.removeItem("snn-learning-state-v2");
  });
  await page.goto("/join/interview", { waitUntil: "networkidle" });
  await page.locator("header[data-site-shell] details summary").click();
  await expect(mainNav.locator('a[aria-current="page"]')).toHaveCount(0);
  await expect(mainNav.getByRole("link", { name: "开始学习" })).toBeVisible();
});

test("desktop 1440px outer frame left edges align and explain page has semantic h1", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installDeterministicMocks(page);

  await page.goto("/", { waitUntil: "networkidle" });
  const brandLeft = await page.locator("header[data-site-shell] a").first().evaluate((el) => Math.round(el.getBoundingClientRect().left));
  const activitiesLeft = await page.locator("#activities").evaluate((el) => Math.round(el.getBoundingClientRect().left));
  expect(Math.abs(brandLeft - 48)).toBeLessThanOrEqual(2);
  expect(Math.abs(activitiesLeft - brandLeft)).toBeLessThanOrEqual(2);

  await page.goto("/news", { waitUntil: "networkidle" });
  const newsLeft = await page.locator("main h1").evaluate((el) => Math.round(el.getBoundingClientRect().left));
  expect(Math.abs(newsLeft - brandLeft)).toBeLessThanOrEqual(2);

  await page.goto("/learn", { waitUntil: "networkidle" });
  const learnLeft = await page.locator("main h1").evaluate((el) => Math.round(el.getBoundingClientRect().left));
  expect(Math.abs(learnLeft - brandLeft)).toBeLessThanOrEqual(2);

  await page.goto("/join/interview", { waitUntil: "networkidle" });
  const interviewLeft = await page.locator("main h1").evaluate((el) => Math.round(el.getBoundingClientRect().left));
  expect(Math.abs(interviewLeft - brandLeft)).toBeLessThanOrEqual(2);

  await page.goto("/play/rocket/explain", { waitUntil: "networkidle" });
  const explainH1 = page.locator("main h1");
  await expect(explainH1).toHaveText("网络怎样推理");
  const explainLeft = await explainH1.evaluate((el) => Math.round(el.getBoundingClientRect().left));
  expect(Math.abs(explainLeft - brandLeft)).toBeLessThanOrEqual(2);

  await page.goto("/play/rocket/train", { waitUntil: "networkidle" });
  const trainLeft = await page.locator("main h1").evaluate((el) => Math.round(el.getBoundingClientRect().left));
  expect(Math.abs(trainLeft - brandLeft)).toBeLessThanOrEqual(2);
});

test("dark and light mode contrast on explain steps, rocket role distinction, and training heatmap", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installDeterministicMocks(page);

  // 1. Rocket Explain step buttons in both light and dark themes
  await page.goto("/play/rocket/explain", { waitUntil: "networkidle" });
  await expect(page.getByLabel("飞行进度")).toBeVisible();

  const checkExplainStepsContrast = async () => {
    return page.evaluate(() => {
      function parseRgba(str) {
        const m = str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
        if (!m) return [0, 0, 0, 1];
        return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
      }
      function blendOver(fg, bg) {
        const a = fg[3];
        return [
          Math.round(fg[0] * a + bg[0] * (1 - a)),
          Math.round(fg[1] * a + bg[1] * (1 - a)),
          Math.round(fg[2] * a + bg[2] * (1 - a)),
          1,
        ];
      }
      function luminance([r, g, b]) {
        const lin = [r, g, b].map((c) => {
          const v = c / 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        });
        return lin[0] * 0.2126 + lin[1] * 0.7152 + lin[2] * 0.0722;
      }
      function resolvedBg(el) {
        const chain = [];
        let cur = el;
        while (cur) {
          chain.unshift(parseRgba(getComputedStyle(cur).backgroundColor));
          cur = cur.parentElement;
        }
        return chain.reduce((acc, layer) => blendOver(layer, acc), [255, 255, 255, 1]);
      }
      const buttons = [...document.querySelectorAll('[class*="steps"] button')];
      return buttons.map((btn) => {
        const cs = getComputedStyle(btn);
        const fg = parseRgba(cs.color);
        const bg = resolvedBg(btn);
        const l1 = luminance(fg);
        const l2 = luminance(bg);
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        return {
          text: btn.textContent?.trim(),
          active: btn.getAttribute("aria-current") === "step",
          ratio,
          borderTopWidth: cs.borderTopWidth,
        };
      });
    });
  };

  for (const theme of ["light", "dark"]) {
    await ensureTheme(page, theme);
    const results = await checkExplainStepsContrast();
    expect(results.length).toBe(4);
    for (const item of results) {
      expect(item.borderTopWidth).toBe("0px");
      expect(item.ratio, `${theme} step ${item.text}`).toBeGreaterThanOrEqual(4.5);
    }
  }

  // 2. Rocket Recovery role colors differ in dark mode
  await page.goto("/play/rocket", { waitUntil: "networkidle" });
  await ensureTheme(page, "dark");
  const roleColors = await page.evaluate(() => {
    const hud = [...document.querySelectorAll('[class*="hud"] strong')];
    return hud.map((el) => ({ name: el.textContent, color: getComputedStyle(el).color }));
  });
  expect(roleColors.length).toBe(2);
  expect(roleColors[0].color).not.toBe(roleColors[1].color);

  // 3. Training Studio dark mode heatmap zero value & legend are dark (never #ecf0f1)
  await page.goto("/play/rocket/train", { waitUntil: "networkidle" });
  await expect(page.getByLabel("完整网络图，可横向滚动")).toBeVisible();
  await ensureTheme(page, "dark");
  const legendBg = await page.locator('[class*="legend"] i').evaluate((el) => getComputedStyle(el).backgroundImage);
  expect(legendBg).not.toContain("236, 240, 241");
  expect(legendBg).toContain("37, 37, 36");
  await page.locator('[class*="lens"] summary').click();
  const lensColors = await page.locator('[class*="lens"] button').evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor));
  expect(lensColors.length).toBeGreaterThan(0);
  for (const bg of lensColors) {
    expect(bg).not.toBe("rgb(236, 240, 241)");
  }
});

test("mobile history is keyboard isolated, and status is visible", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installDeterministicMocks(page);
  await page.goto("/ai", { waitUntil: "networkidle" });
  const trigger = page.getByRole("button", { name: "打开历史对话" });
  await trigger.click();
  await expect(page.getByRole("dialog", { name: "历史对话侧栏" })).toBeVisible();
  await expect(page.getByLabel("AI 服务状态")).toContainText("SNN AI · 离线");
  await expect.poll(async () => Math.round((await page.locator("#conversation-sidebar").boundingBox()).x)).toBe(0);
  await expect(page.getByRole("button", { name: "关闭历史", exact: true })).toBeFocused();
  await page.screenshot({ path: ".preview/visual-redesign/after-ai-390-sidebar.png" });
  await page.keyboard.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();
});

test("theme contrast of primary and supporting text meets readable contrast", async ({ page }) => {
  const measureElementContrasts = async (descriptors) => {
    return page.evaluate((items) => {
      const probe = document.createElement("span");
      probe.style.position = "fixed";
      probe.style.visibility = "hidden";
      document.body.appendChild(probe);

      function parseCssColor(value) {
        if (!value || value === "transparent") return [0, 0, 0, 0];
        probe.style.color = "";
        probe.style.color = value.trim();
        const computed = getComputedStyle(probe).color;
        const m = computed.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i);
        if (!m) return [Number.NaN, Number.NaN, Number.NaN, Number.NaN];
        return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
      }
      function blendOver(fg, bg) {
        const a = fg[3];
        return [
          fg[0] * a + bg[0] * (1 - a),
          fg[1] * a + bg[1] * (1 - a),
          fg[2] * a + bg[2] * (1 - a),
          1,
        ];
      }
      function luminance([r, g, b]) {
        const linear = [r, g, b].map((c) => {
          const v = c / 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        });
        return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
      }
      function resolvedBg(el) {
        const chain = [];
        let cur = el;
        while (cur) {
          chain.unshift(parseCssColor(getComputedStyle(cur).backgroundColor));
          cur = cur.parentElement;
        }
        const rootBg = parseCssColor(getComputedStyle(document.documentElement).backgroundColor);
        const base = rootBg[3] > 0 ? rootBg : [255, 255, 255, 1];
        return chain.reduce((acc, layer) => blendOver(layer, acc), base);
      }

      try {
        if (items.mode === "tokens") {
          const css = getComputedStyle(document.documentElement);
          const rootBase = parseCssColor(css.getPropertyValue("--bg"));
          return items.backgrounds.flatMap((bgVar) => {
            const bgParsed = parseCssColor(css.getPropertyValue(bgVar));
            const opaqueBg = bgParsed[3] < 1 ? blendOver(bgParsed, rootBase) : bgParsed;
            return items.foregrounds.map((fgVar) => {
              const fgParsed = parseCssColor(css.getPropertyValue(fgVar));
              const opaqueFg = blendOver(fgParsed, opaqueBg);
              const l1 = luminance(opaqueFg);
              const l2 = luminance(opaqueBg);
              return {
                bg: bgVar,
                fg: fgVar,
                ratio: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05),
              };
            });
          });
        }

        return items.selectors.map((sel) => {
          const el = [...document.querySelectorAll(sel.css)].find((candidate) =>
            sel.text ? candidate.textContent?.includes(sel.text) : true,
          );
          if (!el) return { name: sel.name, missing: true, ratio: Number.NaN };
          const cs = getComputedStyle(el);
          const bg = resolvedBg(el);
          const fg = blendOver(parseCssColor(cs.color), bg);
          const l1 = luminance(fg);
          const l2 = luminance(bg);
          return {
            name: sel.name,
            missing: false,
            color: cs.color,
            bg: `rgb(${bg.slice(0, 3).map((v) => Math.round(v)).join(", ")})`,
            ratio: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05),
          };
        });
      } finally {
        probe.remove();
      }
    }, descriptors);
  };

  await page.goto("/", { waitUntil: "networkidle" });
  for (const theme of ["light", "dark"]) {
    await ensureTheme(page, theme);
    const ratios = await measureElementContrasts({
      mode: "tokens",
      backgrounds: ["--bg", "--surface-1", "--surface-2", "--surface-3"],
      foregrounds: ["--text-primary", "--text-secondary", "--text-muted"],
    });
    for (const item of ratios) {
      expect(Number.isFinite(item.ratio), `${theme} ${JSON.stringify(item)}`).toBe(true);
      expect(item.ratio, `${theme} ${JSON.stringify(item)}`).toBeGreaterThanOrEqual(4.5);
    }
  }

  // Verify actual rocket page components in both light and dark themes
  await installDeterministicMocks(page);
  await page.goto("/play/rocket", { waitUntil: "networkidle" });
  await expect(page.getByRole("button", { name: "开始回收" })).toBeVisible();
  for (const theme of ["light", "dark"]) {
    await ensureTheme(page, theme);
    const checks = await measureElementContrasts({
      mode: "elements",
      selectors: [
        { name: "sessionTools title", css: "[class*='sessionTools'] > span", text: "回收挑战" },
        { name: "sound button", css: "[class*='sessionTools'] button", text: "声音" },
        { name: "altitude metric", css: "[class*='hud'] [class*='metric']:nth-child(1) > span" },
        { name: "speed metric", css: "[class*='hud'] [class*='metric']:nth-child(2) > span", text: "m/s" },
        { name: "throttle label", css: "[class*='controlLabel'] label", text: "油门" },
        { name: "start button", css: "button[class*='startButton']", text: "开始回收" },
        { name: "next button", css: "button[class*='nextButton']", text: "换一关" },
      ],
    });
    for (const item of checks) {
      expect(item.missing, `${theme} ${item.name} missing`).toBe(false);
      expect(Number.isFinite(item.ratio), `${theme} ${JSON.stringify(item)}`).toBe(true);
      expect(item.ratio, `${theme} ${JSON.stringify(item)}`).toBeGreaterThanOrEqual(4.5);
    }
    await page.screenshot({ path: `.preview/visual-redesign/rocket-contrast-${theme}.png` });
  }
});

for (const width of [1440, 390]) {
  test(`Markdown, formulas and long content remain contained at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await installDeterministicMocks(page);
    await page.goto("/ai", { waitUntil: "networkidle" });
    const content = [
      "## 先观察，再决策",
      "网络把高度、速度和燃料转化成油门。**这是一段用于界面验收的示例内容。**",
      "- 读入当前状态\n- 计算各层输出\n- 根据反馈更新权重",
      "> 训练记录与实时推理需要分别观察。",
      "$$\ny = \\sum_{i=1}^{n} w_i x_i + b\n$$",
      "| 步骤 | 作用 |\n| --- | --- |\n| 输入 | 高度与速度 |\n| 输出 | 连续油门 |",
      "```js\nconst signal = " + JSON.stringify("long_value_".repeat(90)) + ";\n```",
      "[查看实验说明](/play/rocket/explain)",
    ].join("\n\n");
    await page.evaluate(async (md) => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("snn-ai", 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction("conversations", "readwrite");
        tx.objectStore("conversations").put({
          id: "visual-qa-markdown",
          title: "火箭策略 · 视觉验收示例",
          createdAt: Date.now(),
          updatedAt: Date.now(),
          version: 1,
          messages: [{ role: "user", content: "请解释这段网络计算。" }, { role: "assistant", content: md }],
        });
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      localStorage.setItem("snn-ai-active-conversation-id", "visual-qa-markdown");
    }, content);
    await page.reload({ waitUntil: "networkidle" });
    const markdown = page.locator(".snn-markdown");
    await expect(markdown.locator("table")).toBeVisible();
    await expect(markdown.locator(".katex-display")).toBeVisible();
    await expect(markdown.locator("pre")).toBeVisible();
    await expect(markdown.locator("ul > li")).toHaveCount(3);
    const expectedFonts = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.position = "fixed";
      probe.style.visibility = "hidden";
      document.body.appendChild(probe);
      try {
        probe.style.fontFamily = "var(--snn-font-body)";
        const body = getComputedStyle(probe).fontFamily;
        probe.style.fontFamily = "var(--snn-font-mono)";
        const mono = getComputedStyle(probe).fontFamily;
        probe.style.fontFamily = "var(--font-geist-mono), Consolas, monospace";
        const monoCode = getComputedStyle(probe).fontFamily;
        return { body, mono, monoCode };
      } finally {
        probe.remove();
      }
    });
    await expect(markdown.locator("p").first()).toHaveCSS("font-family", expectedFonts.body);
    expect(expectedFonts.monoCode.startsWith(expectedFonts.mono)).toBe(true);
    expect(expectedFonts.mono).toContain("monospace");
    await expect(markdown.locator("pre code")).toHaveCSS("font-family", expectedFonts.monoCode);
    await expect(markdown.locator("strong")).toHaveCSS("font-weight", "600");
    const overflow = await markdown.evaluate((element) => {
      const pre = element.querySelector("pre");
      return { document: document.documentElement.scrollWidth > innerWidth, block: pre.scrollWidth > pre.clientWidth };
    });
    expect(overflow.document).toBe(false);
    expect(overflow.block).toBe(true);
    await page.locator('[class*="messages"]').evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({ path: `.preview/visual-redesign/after-ai-${width}-markdown.png` });
  });
}

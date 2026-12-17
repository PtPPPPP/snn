import { test, expect } from "@playwright/test";

async function mockAgentStatus(page, agent = true) {
  await page.route("**/api/agent/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/agent/sessions" && route.request().method() === "GET") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sessions: [] }) });
    }
    if (url.pathname === "/api/ai/status") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ online: true, model: "test", status: "ready", capabilities: { thinking: true, webSearch: false, agent } }) });
    }
    return route.continue();
  });
  // also mock ai status
  await page.route("**/api/ai/status", async (route) => {
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ online: true, model: "test", status: "ready", capabilities: { thinking: true, webSearch: false, agent } }) });
  });
}

for (const extension of ["docx", "xlsx"]) {
  for (const width of [390, 1280]) {
    test(`Office ${extension} preview stays read-only and contained at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const sessionId = "snn-agent-12345678-1234-4234-8234-123456789012";
      const file = { fileId: "snn-file-12345678-1234-4234-8234-123456789012", originalName: `项目资料.${extension}`, size: 120, kind: extension, updatedAt: 42 };
      let previewText = `正文预览 ${"long_path_".repeat(100)}`;
      let sessionCreated = false;
      await mockAgentStatus(page);
      await page.route("**/api/agent/sessions", (route) => {
        if (route.request().method() === "POST") {
          sessionCreated = true;
          return route.fulfill({ status: 201, json: { sessionId } });
        }
        return route.fulfill({ json: { sessions: sessionCreated ? [{ sessionId }] : [] } });
      });
      await page.route(`**/api/agent/sessions/${sessionId}/files`, (route) => route.fulfill({ status: route.request().method() === "POST" ? 201 : 200, json: route.request().method() === "POST" ? { file } : { files: [file] } }));
      await page.route(`**/api/agent/sessions/${sessionId}/files/${file.fileId}/preview`, (route) => route.fulfill({ json: { fileId: file.fileId, name: file.originalName, size: file.size, truncated: false, format: "extracted-text", content: previewText } }));
      await page.goto("/ai/", { waitUntil: "domcontentloaded" });
      await page.getByRole("tab", { name: /Agent/ }).click();
      await page.getByTestId("agent-file-input").setInputFiles({ name: file.originalName, mimeType: "application/octet-stream", buffer: Buffer.from("mock Office upload") });
      await expect(page.getByTestId("attachment-chip")).toContainText(file.originalName);
      const toggle = page.locator('button[aria-controls="agent-workspace-panel"]');
      if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
      await page.getByRole("button", { name: `预览 ${file.originalName}` }).click();
      const panel = page.getByTestId("workspace-panel");
      await expect(panel.locator("pre")).toContainText("正文预览");
      await expect(panel).toContainText("原始排版请下载查看");
      await expect(panel.getByTestId("editor-open")).toHaveCount(0);
      await expect(panel.getByRole("link", { name: `下载 ${file.originalName}` })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      if (extension === "docx" && width === 1280) {
        await page.route(`**/api/agent/sessions/${sessionId}/runs`, (route) => {
          file.updatedAt = 84;
          previewText = "已润色正文";
          return route.fulfill({ contentType: "text/event-stream", body: `event: tool.completed\ndata: ${JSON.stringify({ type: "tool.completed", toolCallId: "word-edit", payload: { name: "workspace.word.patch" } })}\n\nevent: run.completed\ndata: ${JSON.stringify({ type: "run.completed", sessionId })}\n\n` });
        });
        await page.getByTestId("agent-input").fill("润色正文并保留排版");
        await page.getByTestId("agent-send-button").click();
        await expect(panel).toContainText("文件已更新");
        await panel.getByRole("button", { name: "刷新预览" }).click();
        await expect(panel.locator("pre")).toHaveText("已润色正文");
        await expect(panel).not.toContainText("文件已更新");
      }
    });
  }
}

test("Agent mode switch is visible and preserves chat", async ({ page }) => {
  await mockAgentStatus(page, true);
  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  // ModeSwitch should be visible
  await expect(page.getByRole("tab", { name: "Chat" })).toBeVisible();
  await expect(page.getByRole("tab", { name: /Agent/ })).toBeVisible();
  // Default is Chat
  await expect(page.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
  // Switch to Agent
  await page.getByRole("tab", { name: /Agent/ }).click();
  await expect(page.getByRole("tab", { name: /Agent/ })).toHaveAttribute("aria-selected", "true");
  // Agent empty state should be visible
  await expect(page.getByTestId("agent-empty")).toBeVisible();
  await expect(page.getByTestId("agent-empty").getByRole("heading", { name: "SNN 通用全能助手" })).toBeVisible();
  // Chat input should be hidden, Agent composer visible
  await expect(page.getByTestId("agent-composer")).toBeVisible();
  await expect(page.locator("#ai-message")).toHaveCount(0);
  // Switch back to Chat
  await page.getByRole("tab", { name: "Chat" }).click();
  await expect(page.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#ai-message")).toBeVisible();
});

test("Agent upload and attachment flow", async ({ page }) => {
  const sessionId = "snn-agent-11111111-1111-4111-8111-111111111111";
  const fileId = "snn-file-22222222-2222-4222-8222-222222222222";
  await mockAgentStatus(page, true);
  await page.route("**/api/agent/sessions", async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ sessionId, status: "created" }) });
    if (route.request().method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sessions: [{ sessionId, createdAt: new Date().toISOString(), lastAccessAt: new Date().toISOString() }] }) });
    return route.continue();
  });
  await page.route(`**/api/agent/sessions/${sessionId}/files`, async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ file: { fileId, originalName: "notes.md", size: 12, kind: "text" } }) });
    if (route.request().method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: [{ fileId, originalName: "notes.md", size: 12, kind: "text" }] }) });
    return route.continue();
  });
  await page.route(`**/api/agent/sessions/${sessionId}/runs`, async (route) => {
    const body = `event: run.started\ndata: {"type":"run.started","runId":"snn-run-00000000-0000-4000-8000-000000000001","sessionId":"${sessionId}","timestamp":"2026-01-01T00:00:00.000Z"}\n\nevent: tool.started\ndata: {"type":"tool.started","runId":"snn-run-00000000-0000-4000-8000-000000000001","sessionId":"${sessionId}","toolCallId":"call1","payload":{"name":"workspace.open","displayName":"Open attached file","risk":"READ","policy":"allow"}}\n\nevent: tool.completed\ndata: {"type":"tool.completed","runId":"snn-run-00000000-0000-4000-8000-000000000001","sessionId":"${sessionId}","toolCallId":"call1","payload":{"name":"workspace.open"}}\n\nevent: message.delta\ndata: {"type":"message.delta","runId":"snn-run-00000000-0000-4000-8000-000000000001","sessionId":"${sessionId}","payload":{"text":"收到 SNN_PUBLIC_TEXT_SENTINEL"}}\n\nevent: run.completed\ndata: {"type":"run.completed","runId":"snn-run-00000000-0000-4000-8000-000000000001","sessionId":"${sessionId}","timestamp":"2026-01-01T00:00:01.000Z"}\n\n`;
    return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body });
  });

  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /Agent/ }).click();
  // Upload via file input
  const fileInput = page.getByTestId("agent-file-input");
  await expect(fileInput).toHaveCount(1);
  // Create a file and set input files
  await fileInput.setInputFiles({ name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("hello world") });
  // Wait for chip to appear
  await expect(page.getByTestId("attachment-chip")).toBeVisible();
  await expect(page.getByTestId("attachment-chip")).toContainText("notes.md");
  // Send
  await page.getByTestId("agent-input").fill("总结这个附件");
  await page.getByTestId("agent-send-button").click();
  // Tool activity should appear
  const activity = page.getByTestId("agent-assistant-message").getByRole("status", { name: "工具活动" });
  await activity.locator("summary").click();
  await expect(activity.getByText("workspace.open", { exact: true })).toBeVisible();
  // Message should appear
  await expect(page.getByText("SNN_PUBLIC_TEXT_SENTINEL")).toBeVisible({ timeout: 5000 });
  // Attachment should be shown in user message
  await expect(page.getByTestId("agent-user-message").last()).toContainText("notes.md");
});

test("Agent XSS-safe filename and model output", async ({ page }) => {
  const dialogs = [];
  page.on("dialog", async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  const sessionId = "snn-agent-33333333-3333-4333-8333-333333333333";
  const evilName = '<img src=x onerror=alert(1)>.pdf';
  const fileId = "snn-file-44444444-4444-4444-8444-444444444444";
  await mockAgentStatus(page, true);
  await page.route("**/api/agent/sessions", async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ sessionId, status: "created" }) });
    return route.continue();
  });
  await page.route(`**/api/agent/sessions/${sessionId}/files`, async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ file: { fileId, originalName: evilName, size: 10, kind: "pdf" } }) });
    return route.continue();
  });
  await page.route(`**/api/agent/sessions/${sessionId}/runs`, async (route) => {
    const unsafeOutput = "<script>alert(1)</script>\n\nsafe";
    const body = `event: message.delta\ndata: {"type":"message.delta","runId":"snn-run-1","sessionId":"${sessionId}","payload":{"text":${JSON.stringify(unsafeOutput)}}}\n\nevent: run.completed\ndata: {"type":"run.completed","runId":"snn-run-1","sessionId":"${sessionId}","timestamp":"2026-01-01T00:00:00.000Z"}\n\n`;
    return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body });
  });
  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /Agent/ }).click();
  const fileInput = page.getByTestId("agent-file-input");
  await fileInput.setInputFiles({ name: evilName, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
  await expect(page.getByTestId("attachment-chip")).toContainText(evilName);
  // Ensure no script execution: check that no alert and that text is escaped
  // The chip should render as plain text, not as HTML
  const chipHtml = await page.getByTestId("attachment-chip").innerHTML();
  expect(chipHtml).not.toContain("<img");
  expect(chipHtml).toContain("&lt;img");
  await page.getByTestId("agent-input").fill("test xss");
  await page.getByTestId("agent-send-button").click();
  // Markdown skips raw HTML; filenames remain escaped plain text.
  const assistantMsg = page.getByTestId("agent-assistant-message").last();
  await expect(assistantMsg).toBeVisible();
  await expect(assistantMsg.locator(".snn-markdown")).toHaveCount(1);
  await expect(assistantMsg).toContainText("safe");
  const msgHtml = await assistantMsg.innerHTML();
  expect(msgHtml).not.toContain("<script>alert");
  await expect(assistantMsg.locator("script, img")).toHaveCount(0);
  expect(dialogs).toEqual([]);
});

test("Agent cancel and reload resume", async ({ page }) => {
  const sessionId = "snn-agent-55555555-5555-4555-8555-555555555555";
  const fileId = "snn-file-66666666-6666-4666-8666-666666666666";
  await mockAgentStatus(page, true);
  await page.route("**/api/agent/sessions", async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ sessionId, status: "created" }) });
    if (route.request().method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sessions: [{ sessionId, createdAt: new Date().toISOString(), lastAccessAt: new Date().toISOString() }] }) });
    return route.continue();
  });
  await page.route(`**/api/agent/sessions/${sessionId}/files`, async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ file: { fileId, originalName: "a.txt", size: 5, kind: "text" } }) });
    if (route.request().method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: [{ fileId, originalName: "a.txt", size: 5, kind: "text" }] }) });
    return route.continue();
  });
  // Long run that will be cancelled - hang the request to keep UI in streaming
  await page.route(`**/api/agent/sessions/${sessionId}/runs`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await new Promise(() => {}); // hang forever
  });
  await page.route(`**/api/agent/sessions/${sessionId}/runs/snn-run-77777777-7777-4777-8777-777777777777/cancel`, async (route) => {
    return route.fulfill({ status: 202, contentType: "application/json", body: JSON.stringify({ status: "cancellation_requested" }) });
  });

  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /Agent/ }).click();
  await page.getByTestId("agent-file-input").setInputFiles({ name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("hi") });
  await expect(page.getByTestId("attachment-chip")).toBeVisible();
  await page.getByTestId("agent-input").fill("long task");
  await page.getByTestId("agent-send-button").click();
  // Should show streaming state and Stop button
  await expect(page.getByRole("button", { name: "停止生成" })).toBeVisible({ timeout: 3000 });
  await page.getByRole("button", { name: "停止生成" }).click();
  await expect(page.getByText("已停止生成")).toBeVisible({ timeout: 3000 });
  // Reload should retain session (title derived from first message or default Agent suffix)
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("tab", { name: /Agent/ })).toBeVisible();
  await page.getByRole("tab", { name: /Agent/ }).click();
  // Session list should still contain the session
  await expect(page.getByRole("navigation", { name: "历史对话" }).getByRole("button", { name: /^(long task|Agent 555555)/ })).toBeVisible();
});

test("Agent limits a multi-file selection to eight pending uploads", async ({ page }) => {
  const sessionId = "snn-agent-88888888-8888-4888-8888-888888888888";
  let uploads = 0;
  await mockAgentStatus(page, true);
  await page.route("**/api/agent/sessions", async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ sessionId, status: "created" }) });
    if (route.request().method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sessions: [{ sessionId }] }) });
    return route.continue();
  });
  await page.route(`**/api/agent/sessions/${sessionId}/files`, async (route) => {
    if (route.request().method() === "POST") {
      uploads += 1;
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ file: { fileId: `file-${uploads}`, originalName: `附件-${uploads}.txt`, size: uploads, kind: "text" } }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: [] }) });
  });

  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /Agent/ }).click();
  await page.getByTestId("agent-file-input").setInputFiles(
    Array.from({ length: 9 }, (_, index) => ({ name: `附件-${index + 1}.txt`, mimeType: "text/plain", buffer: Buffer.from(String(index)) })),
  );

  await expect(page.getByTestId("attachment-chip")).toHaveCount(8);
  expect(uploads).toBe(8);
  await expect(page.getByText("最多只能附加 8 个文件")).toBeVisible();
});

test("Removing a pending attachment preserves the workspace file; deleting it removes both", async ({ page }) => {
  const sessionId = "snn-agent-99999999-9999-4999-8999-999999999999";
  const file = { fileId: "remove-delete-file", originalName: "项目报告.pdf", size: 42, kind: "pdf" };
  let deletes = 0;
  await mockAgentStatus(page, true);
  await page.route("**/api/agent/sessions", async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ sessionId, status: "created" }) });
    return route.continue();
  });
  await page.route(`**/api/agent/sessions/${sessionId}/files/${file.fileId}`, async (route) => {
    if (route.request().method() === "DELETE") {
      deletes += 1;
      return route.fulfill({ status: 204 });
    }
    return route.continue();
  });
  await page.route(`**/api/agent/sessions/${sessionId}/files`, async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ file }) });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: [file] }) });
  });

  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /Agent/ }).click();
  await page.getByTestId("agent-file-input").setInputFiles({ name: file.originalName, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
  await expect(page.getByTestId("attachment-chip")).toBeVisible();
  await page.getByRole("button", { name: `移除附件 ${file.originalName}` }).click();
  await expect(page.getByTestId("attachment-chip")).toHaveCount(0);
  expect(deletes).toBe(0);
  await expect(page.getByTestId("files-panel")).toContainText(file.originalName);

  await page.getByRole("button", { name: `删除文件 ${file.originalName}` }).click();
  expect(deletes).toBe(1);
  await expect(page.getByTestId("files-panel")).toHaveCount(0);
});

test("Upload status stays visible and XHR uploads complete through the agent API", async ({ page }) => {
  // Regression for the progress-carrying upload path: uploads now go through
  // XMLHttpRequest (the only API with upload progress). Playwright route
  // interception suppresses xhr.upload.onprogress, so the percent bar itself
  // is exercised against real servers only; here we lock the visible contract:
  // hint while in flight, clean completion, no ghost state.
  const sessionId = "snn-agent-dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const fileId = "snn-file-eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  let finishUpload;
  const uploadFinished = new Promise((resolve) => { finishUpload = resolve; });
  await mockAgentStatus(page, true);
  await page.route("**/api/agent/sessions", async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ sessionId, status: "created" }) });
    if (route.request().method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sessions: [] }) });
    return route.continue();
  });
  await page.route(`**/api/agent/sessions/${sessionId}/files`, async (route) => {
    if (route.request().method() === "POST") {
      await uploadFinished;
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ file: { fileId, originalName: "large.log", size: 2 * 1024 * 1024, kind: "text" } }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: [] }) });
  });

  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /Agent/ }).click();
  const uploadRequest = page.waitForRequest((request) => request.url().includes(`/api/agent/sessions/${sessionId}/files`) && request.method() === "POST");
  await page.getByTestId("agent-file-input").setInputFiles({ name: "large.log", mimeType: "text/plain", buffer: Buffer.alloc(2 * 1024 * 1024, 97) });
  await expect(page.getByText("正在上传…")).toBeVisible();
  // The 2MB body must reach the endpoint through the XHR path.
  expect((await uploadRequest).postData()?.length ?? 0).toBeGreaterThan(2 * 1024 * 1024);
  finishUpload();
  await expect(page.getByTestId("attachment-chip")).toContainText("large.log");
  await expect(page.getByText("正在上传…")).toHaveCount(0);
});

test("A late upload result cannot leak into a newly selected session", async ({ page }) => {
  const sessionA = "snn-agent-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const sessionB = "snn-agent-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  let finishUpload;
  const uploadFinished = new Promise((resolve) => { finishUpload = resolve; });
  await mockAgentStatus(page, true);
  await page.route("**/api/agent/sessions", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sessions: [{ sessionId: sessionA }, { sessionId: sessionB }] }) });
    return route.continue();
  });
  await page.route(`**/api/agent/sessions/${sessionA}/files`, async (route) => {
    if (route.request().method() === "POST") {
      await uploadFinished;
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ file: { fileId: "late-file", originalName: "学校泳池项目合作意向书(1).docx", size: 12, kind: "docx" } }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: [] }) });
  });
  await page.route(`**/api/agent/sessions/${sessionB}/files`, async (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: [] }) }));

  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /Agent/ }).click();
  await page.getByRole("button", { name: new RegExp(`^Agent ${sessionA.slice(-6)}`) }).click();
  await page.getByTestId("agent-file-input").setInputFiles({ name: "学校泳池项目合作意向书(1).docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from("docx") });
  await expect(page.getByText("正在上传…")).toBeVisible();
  await page.getByRole("button", { name: new RegExp(`^Agent ${sessionB.slice(-6)}`) }).click();
  finishUpload();

  await expect(page.getByTestId("attachment-chip")).toHaveCount(0);
  await expect(page.getByTestId("files-panel")).toHaveCount(0);
});

test("Upload failure leaves no ghost chip and long Unicode names stay within a mobile viewport", async ({ page }) => {
  const sessionId = "snn-agent-cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const longName = "2026 年 SNN Agent 文档理解测试最终版本 FINAL (2).pdf";
  let attempts = 0;
  await page.setViewportSize({ width: 390, height: 844 });
  await mockAgentStatus(page, true);
  await page.route("**/api/agent/sessions", async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ sessionId, status: "created" }) });
    return route.continue();
  });
  await page.route(`**/api/agent/sessions/${sessionId}/files`, async (route) => {
    if (route.request().method() === "POST") {
      attempts += 1;
      if (attempts === 1) return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: { code: "AGENT_FILE_INVALID" } }) });
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ file: { fileId: "unicode-file", originalName: longName, size: 512, kind: "pdf" } }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: [] }) });
  });

  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /Agent/ }).click();
  const fileInput = page.getByTestId("agent-file-input");
  await fileInput.setInputFiles({ name: longName, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
  await expect(page.getByTestId("attachment-chip")).toHaveCount(0);
  await expect(page.getByText("文件名无效，请修改后重试。")).toBeVisible();
  await fileInput.setInputFiles({ name: longName, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
  const chip = page.getByTestId("attachment-chip");
  await expect(chip).toBeVisible();
  await expect(chip.locator("[title]").filter({ hasText: longName })).toHaveAttribute("title", longName);
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1024, height: 768 },
    { width: 900, height: 844 },
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    const hasHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(hasHorizontalOverflow).toBe(false);
  }
});

test("Files Panel refreshes the authoritative inventory after an Agent file mutation", async ({ page }) => {
  const sessionId = "snn-agent-dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const notes = { fileId: "notes-file", originalName: "notes.md", size: 11, kind: "text", downloadUrl: `/api/agent/sessions/${sessionId}/files/notes-file` };
  const summary = { fileId: "summary-file", originalName: "summary.md", size: 27, kind: "text", downloadUrl: `/api/agent/sessions/${sessionId}/files/summary-file` };
  let completed = false;
  await mockAgentStatus(page, true);
  await page.route("**/api/agent/sessions", async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ sessionId, status: "created" }) });
    return route.continue();
  });
  await page.route(`**/api/agent/sessions/${sessionId}/files`, async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ file: notes }) });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: completed ? [{ ...notes, size: 12 }, summary] : [notes] }) });
  });
  await page.route(`**/api/agent/sessions/${sessionId}/runs`, async (route) => {
    completed = true;
    const body = `event: run.started\ndata: {"runId":"run-refresh"}\n\nevent: tool.started\ndata: {"runId":"run-refresh","payload":{"name":"edit"}}\n\nevent: tool.completed\ndata: {"runId":"run-refresh","payload":{"name":"write"}}\n\nevent: run.completed\ndata: {"runId":"run-refresh"}\n\n`;
    return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body });
  });
  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /Agent/ }).click();
  await page.getByTestId("agent-file-input").setInputFiles({ name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("version one") });
  await page.getByTestId("agent-input").fill("edit notes and create summary");
  await page.getByTestId("agent-send-button").click();
  await expect(page.getByTestId("files-panel")).toContainText("summary.md");
  await expect(page.getByTestId("files-panel")).toContainText("12 B");
  const download = page.getByRole("link", { name: "下载 notes.md" });
  await expect(download).toHaveAttribute("href", `/api/agent/sessions/${sessionId}/files/${notes.fileId}`);
  await expect(download).toHaveAttribute("download", "notes.md");
});

test("Workspace panel previews text read-only, escapes payloads, and isolates sessions", async ({ page }) => {
  const sessionA = "snn-agent-abababab-abab-4aba-8aba-abababababab";
  const sessionB = "snn-agent-cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd";
  const fileId = "workspace-preview-file";
  const xssContent = "<script>window.__workspaceXss = 1;</script>hello preview";
  let previewRequests = 0;
  await mockAgentStatus(page, true);
  await page.route("**/api/agent/sessions", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sessions: [{ sessionId: sessionA }, { sessionId: sessionB }] }) });
    return route.continue();
  });
  await page.route(`**/api/agent/sessions/${sessionA}/files`, async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: [{ fileId, originalName: "notes.md", size: 42, kind: "text" }] }) });
    return route.continue();
  });
  await page.route(`**/api/agent/sessions/${sessionB}/files`, async (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: [] }) }));
  await page.route(`**/api/agent/sessions/${sessionA}/files/${fileId}/preview`, async (route) => {
    previewRequests += 1;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ fileId, name: "notes.md", mime: "text/markdown", size: 42, truncated: false, content: xssContent }) });
  });

  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /Agent/ }).click();

  // Desktop default: workspace panel opens automatically; toggle reflects state.
  const panel = page.getByTestId("workspace-panel");
  const toggle = page.locator('button[aria-controls="agent-workspace-panel"]');
  await expect(panel).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(panel).toContainText("WORKSPACE");

  await page.getByRole("button", { name: new RegExp(`^Agent ${sessionA.slice(-6)}`) }).click();
  await expect(page.getByTestId("files-panel")).toContainText("notes.md");

  // Open preview: content renders as inert text, never executed HTML.
  await page.getByRole("button", { name: "预览 notes.md" }).click();
  await expect(panel).toContainText("hello preview");
  const previewHtml = await panel.locator("pre").first().innerHTML();
  expect(previewHtml).toContain("&lt;script&gt;");
  expect(previewHtml).not.toContain("<script>");
  expect(await page.evaluate(() => window.__workspaceXss)).toBeUndefined();
  await expect(panel.getByRole("link", { name: "下载 notes.md" })).toBeVisible();
  expect(previewRequests).toBe(1);

  // Close and reopen: the presentation state is preserved, no duplicate fetch.
  await toggle.click();
  await expect(panel).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("hello preview");
  expect(previewRequests).toBe(1);

  // Session isolation: switching sessions clears files and hides the preview.
  await page.getByRole("button", { name: new RegExp(`^Agent ${sessionB.slice(-6)}`) }).click();
  await expect(page.getByTestId("files-panel")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "预览 notes.md" })).toHaveCount(0);
  await expect(panel).not.toContainText("hello preview");
});

test("Cross-origin Agent base URL overrides relative downloadUrl in file list and preview", async ({ page }) => {
  const sessionId = "snn-agent-eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const fileId = "snn-file-ffffffff-ffff-4fff-8fff-ffffffffffff";
  const crossOriginBase = "https://api.snnai.cn/api/agent";
  const expectedUrl = `${crossOriginBase}/sessions/${sessionId}/files/${fileId}`;
  const file = {
    fileId,
    originalName: "notes.md",
    size: 11,
    kind: "text",
    downloadUrl: `/api/agent/sessions/${sessionId}/files/${fileId}`,
  };

  await page.addInitScript((base) => {
    Object.defineProperty(window, "__SNN_AGENT_API_BASE_URL__", {
      value: base,
      writable: false,
      configurable: true,
    });
  }, crossOriginBase);

  await page.route("https://api.snnai.cn/api/ai/status", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        online: true,
        model: "test",
        status: "ready",
        capabilities: { thinking: true, webSearch: false, agent: true },
      }),
    }),
  );
  await page.route("https://api.snnai.cn/api/agent/catalog", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) }),
  );
  await page.route("https://api.snnai.cn/api/agent/sessions", (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ sessionId, status: "created" }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sessions: [{ sessionId }] }) });
  });
  await page.route(`https://api.snnai.cn/api/agent/sessions/${sessionId}/files`, (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ file }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: [file] }) });
  });
  await page.route(`https://api.snnai.cn/api/agent/sessions/${sessionId}/files/${fileId}/preview`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ fileId, name: "notes.md", mime: "text/markdown", size: 11, truncated: false, content: "hello cross" }),
    }),
  );

  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /Agent/ }).click();
  await page.getByTestId("agent-file-input").setInputFiles({
    name: "notes.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("hello cross"),
  });

  const panel = page.getByTestId("workspace-panel");
  const listDownload = panel.getByRole("link", { name: "下载 notes.md" });
  await expect(listDownload).toHaveAttribute("href", expectedUrl);
  await expect(listDownload).toHaveAttribute("download", "notes.md");

  await page.getByRole("button", { name: "预览 notes.md" }).click();
  await expect(panel.locator("pre")).toContainText("hello cross");
  const previewDownload = panel.getByRole("link", { name: "下载 notes.md" });
  await expect(previewDownload).toHaveAttribute("href", expectedUrl);
  await expect(previewDownload).toHaveAttribute("download", "notes.md");
});

test("Agent long streamed reply auto-follows incrementally at 390x844, pauses on manual scroll up, and resumes via button", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const sessionId = "snn-agent-77771111-1111-4111-8111-111111111111";
  await mockAgentStatus(page, true);
  await page.route("**/api/agent/catalog", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) }),
  );
  await page.route("**/api/agent/sessions", async (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ sessionId, status: "created" }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sessions: [{ sessionId }] }) });
  });
  await page.route(`**/api/agent/sessions/${sessionId}/files`, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: [] }) }),
  );

  // Intercept runs via window.fetch override in page so SSE chunks arrive in controlled batches
  await page.addInitScript(() => {
    const origFetch = window.fetch.bind(window);
    window.__pushAgentChunk = null;
    window.__finishAgentStream = null;
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/runs") && (init?.method || "GET").toUpperCase() === "POST") {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(`event: run.started\ndata: ${JSON.stringify({ type: "run.started", runId: "snn-run-scroll-1", sessionId: "snn-agent-77771111-1111-4111-8111-111111111111", timestamp: new Date().toISOString() })}\n\n`));
            window.__pushAgentChunk = (text) => {
              controller.enqueue(encoder.encode(`event: message.delta\ndata: ${JSON.stringify({ type: "message.delta", runId: "snn-run-scroll-1", sessionId: "snn-agent-77771111-1111-4111-8111-111111111111", payload: { text } })}\n\n`));
            };
            window.__finishAgentStream = () => {
              controller.enqueue(encoder.encode(`event: run.completed\ndata: ${JSON.stringify({ type: "run.completed", runId: "snn-run-scroll-1", sessionId: "snn-agent-77771111-1111-4111-8111-111111111111", timestamp: new Date().toISOString() })}\n\n`));
              controller.close();
            };
          },
        });
        return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return origFetch(input, init);
    };
  });

  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /Agent/ }).click();
  // Empty Agent state starts at scrollTop === 0
  const emptyScrollTop = await page.locator('[class*="messages"]').evaluate((el) => el.scrollTop);
  expect(emptyScrollTop).toBe(0);

  await page.getByTestId("agent-input").fill("请输出长回复测试滚动跟随");
  await page.getByTestId("agent-send-button").click();
  await page.waitForFunction(() => typeof window.__pushAgentChunk === "function");

  const distFromBottom = () => page.locator('[class*="messages"]').evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    scrollTop: el.scrollTop,
    clientHeight: el.clientHeight,
    distance: el.scrollHeight - el.scrollTop - el.clientHeight,
  }));

  // Stage 1: Push 25 paragraphs incrementally WITHOUT finishing the stream; assert distance stays ~0 mid-stream
  for (let i = 0; i < 25; i++) {
    await page.evaluate((idx) => window.__pushAgentChunk(`第 ${idx + 1} 段：长文本增量内容用于验证移动端长输出时容器自动跟随到底部。\n\n`), i);
    await page.waitForTimeout(15);
  }
  await expect(page.getByTestId("agent-assistant-message").last()).toContainText("第 25 段");
  const midFollow = await distFromBottom();
  expect(midFollow.scrollHeight).toBeGreaterThan(midFollow.clientHeight + 300);
  expect(midFollow.distance).toBeLessThanOrEqual(4);

  // Stage 2: User manually scrolls up mid-stream -> stays put while more chunks arrive, and button appears
  await page.locator('[class*="messages"]').evaluate((el) => {
    el.scrollTop = 100;
    el.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await page.waitForTimeout(30);
  const pausedTop = await page.locator('[class*="messages"]').evaluate((el) => el.scrollTop);
  expect(pausedTop).toBeLessThan(200);
  await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();

  for (let i = 25; i < 35; i++) {
    await page.evaluate((idx) => window.__pushAgentChunk(`第 ${idx + 1} 段：上翻暂停后继续到达的增量内容。\n\n`), i);
    await page.waitForTimeout(10);
  }
  const stillPausedTop = await page.locator('[class*="messages"]').evaluate((el) => el.scrollTop);
  expect(Math.abs(stillPausedTop - pausedTop)).toBeLessThanOrEqual(5);

  // Stage 3: Click "回到底部" -> resumes following subsequent chunks BEFORE run finishes
  await page.getByRole("button", { name: "回到底部" }).click();
  await page.waitForFunction(() => {
    const el = document.querySelector('[class*="messages"]');
    return el && (el.scrollHeight - el.scrollTop - el.clientHeight) < 80;
  });
  for (let i = 35; i < 45; i++) {
    await page.evaluate((idx) => window.__pushAgentChunk(`第 ${idx + 1} 段：恢复跟随后的新增输出内容。\n\n`), i);
    await page.waitForTimeout(15);
  }
  await expect(page.getByTestId("agent-assistant-message").last()).toContainText("第 45 段");
  const resumedFollow = await distFromBottom();
  expect(resumedFollow.distance).toBeLessThanOrEqual(4);

  // Complete stream
  await page.evaluate(() => window.__finishAgentStream());
  await expect(page.getByTestId("agent-send-button")).toBeVisible();

  // Stage 4: Reload history keeps clean scrollable container & shows SNN AI copy with zero Harness labels
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /Agent/ }).click();
  await expect(page.getByTestId("agent-assistant-message").last()).toContainText("第 45 段");
  const allVisibleText = await page.locator("#agent-panel").innerText();
  expect(allVisibleText).not.toMatch(/harness/i);
  const labelText = await page.getByTestId("agent-assistant-message").first().locator('[class*="messageLabel"]').innerText();
  expect(labelText).toContain("SNN AI");
  expect(labelText).not.toMatch(/harness/i);
});

test("Agent UI and local fallback catalog replace Harness labels with SNN AI across controls and replies", async ({ page }) => {
  const sessionId = "snn-agent-77772222-2222-4222-8222-222222222222";
  let sessionCreated = false;
  await mockAgentStatus(page, true);
  // Return 503 on catalog so client exercises local fallback catalog too
  await page.route("**/api/agent/catalog", (route) => route.fulfill({ status: 503, body: "{}" }));
  await page.route("**/api/agent/sessions", async (route) => {
    if (route.request().method() === "POST") {
      sessionCreated = true;
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ sessionId, status: "created" }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sessions: sessionCreated ? [{ sessionId }] : [] }) });
  });
  await page.route(`**/api/agent/sessions/${sessionId}/files`, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: [] }) }));
  await page.route(`**/api/agent/sessions/${sessionId}/runs`, (route) =>
    route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: `event: run.started\ndata: {"type":"run.started","runId":"snn-run-1","sessionId":"${sessionId}","timestamp":"2026-01-01T00:00:00.000Z"}\n\nevent: message.delta\ndata: {"type":"message.delta","runId":"snn-run-1","sessionId":"${sessionId}","payload":{"text":"已收到"}}\n\nevent: run.completed\ndata: {"type":"run.completed","runId":"snn-run-1","sessionId":"${sessionId}","timestamp":"2026-01-01T00:00:01.000Z"}\n\n`,
    }),
  );

  await page.goto("/ai/", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /Agent/ }).click();
  await expect(page.getByTestId("agent-empty")).toBeVisible();

  // Check toolbar accessible names, options, and empty state text have zero "Harness"
  const toolbar = page.getByRole("region", { name: "SNN AI 助手与技能选择器" });
  await expect(toolbar).toBeVisible();
  const optionTexts = await page.getByLabel("选择 SNN AI 技能").locator("option").allInnerTexts();
  expect(optionTexts.join("\n")).not.toMatch(/harness/i);
  expect(optionTexts.join("\n")).toContain("SNN 通用全能助手");
  expect((await page.getByTestId("agent-empty").innerText())).not.toMatch(/harness/i);

  await page.getByTestId("agent-input").fill("你好");
  await page.getByTestId("agent-send-button").click();
  const msg = page.getByTestId("agent-assistant-message").last();
  await expect(msg).toContainText("已收到");
  await expect(msg).toContainText("SNN AI");
  expect((await msg.innerText())).not.toMatch(/harness/i);
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAiNodeServer } from "../src/server.mjs";
import { AgentRuntimeManager, WorkspaceRuntimeRegistry } from "../src/agent/runtime.mjs";
import { AgentSessionController } from "../src/agent/session.mjs";
import { BUILT_IN_TOOL_METADATA, createDefaultCapabilityResolver } from "../src/agent/tools.mjs";
import { WorkspaceManager } from "../src/agent/workspace.mjs";
import { FileIngestionService } from "../src/agent/workspace.mjs";
import { SessionMetadataStore } from "../src/agent/session.mjs";
import { AttachmentContextResolver } from "../src/agent/session.mjs";
import { PublicAgentOwnershipStore } from "../src/agent/bff.mjs";
import { createPublicAgentBff } from "../src/agent/bff.mjs";
import { buildTestDocx, buildTestPdf, buildTestXlsx, docxDocumentXml } from "./helpers/document-fixtures.mjs";

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}
function event(type, runId, sessionId) {
  return { type, runId, sessionId, timestamp: "2026-08-24T00:00:00.000Z" };
}
/** Every `event:` name in a raw SSE body, in wire order. Comment beats carry no
 * `event:` line, so they can never appear here. */
function eventNames(body) {
  return [...body.matchAll(/^event: (.+)$/gm)].map((match) => match[1]);
}
function createFakeRuntime() {
  const calls = [];
  let n = 0;
  const holds = new Map();
  return {
    calls,
    async createSession(input) { calls.push(["create", input]); },
    async resumeSession(input) { calls.push(["resume", input]); },
    sendMessage({ sessionId, content }) {
      const runId = `snn-run-00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
      const d = deferred();
      holds.set(runId, d);
      const msg = Array.isArray(content) ? content.map((c) => c.text).join("|") : content;
      calls.push(["run", sessionId, msg, runId]);
      return {
        runId,
        events: (async function* () {
          yield event("run.started", runId, sessionId);
          if (msg.includes("wait")) await d.promise;
          yield event("message.delta", runId, sessionId);
          yield event("run.completed", runId, sessionId);
        })(),
      };
    },
    async abort({ sessionId, runId }) { calls.push(["abort", sessionId, runId]); holds.get(runId)?.resolve(); },
    async dispose() { calls.push(["dispose"]); },
  };
}

async function withPublic(options, run) {
  const workspaceBase = await mkdtemp(join(tmpdir(), "snn-public-wsbase-"));
  const ownershipRoot = await mkdtemp(join(tmpdir(), "snn-public-own-"));
  const metadataRoot = await mkdtemp(join(tmpdir(), "snn-public-meta-"));
  const runtimeCwd = await mkdtemp(join(tmpdir(), "snn-public-rt-"));
  // create a dummy cordis etc not needed for fake runtime
  const workspaceManager = new WorkspaceManager();
  const metadataStore = new SessionMetadataStore(metadataRoot);
  const ownershipStore = new PublicAgentOwnershipStore(ownershipRoot);
  const ingestion = new FileIngestionService({ workspaceManager });
  const attachmentResolver = new AttachmentContextResolver({ fileInventory: ingestion });
  const fakeRuntime = createFakeRuntime();
  const manager = new AgentRuntimeManager({ createRuntime: async () => fakeRuntime });
  // need a dummy workspace for internal fallback (not used for public per-session but required for controller)
  const defaultWs = await workspaceManager.register(runtimeCwd, { id: "snn-workspace-default" });
  const runtimeRegistry = new WorkspaceRuntimeRegistry({
    createManager: async (ws) => {
      if (ws.id === defaultWs.id) return manager;
      const m = new AgentRuntimeManager({ createRuntime: async () => fakeRuntime });
      return m;
    },
  });
  const controller = new AgentSessionController({
    manager,
    toolMetadata: BUILT_IN_TOOL_METADATA,
    capabilityResolver: createDefaultCapabilityResolver(),
    workspace: defaultWs,
    workspaceManager,
    metadataStore,
    runtimeRegistry,
    attachmentContextResolver: attachmentResolver,
  });

  const publicConfig = {
    enabled: true,
    workspaceBase,
    ownershipRoot,
    cookieName: "snn_agent_owner",
    cookieSecure: false,
    sessionTtlMs: 60 * 60 * 1000,
    limits: {
      maxSessionsGlobal: options?.limits?.maxSessionsGlobal ?? 100,
      maxSessionsPerOwner: options?.limits?.maxSessionsPerOwner ?? 10,
      maxActiveRunsGlobal: options?.limits?.maxActiveRunsGlobal ?? 20,
      maxActiveRunsPerOwner: options?.limits?.maxActiveRunsPerOwner ?? 3,
      maxActiveWorkspaces: options?.limits?.maxActiveWorkspaces ?? 100,
    },
  };
  const config = {
    host: "127.0.0.1",
    port: 0,
    allowedOrigins: options?.allowedOrigins ?? ["https://snnai.cn", "http://127.0.0.1:8765"],
    upstreamBaseUrl: "http://127.0.0.1:8000/v1",
    upstreamApiKey: "",
    model: "test-model",
    statusTimeoutMs: 40,
    chatConnectTimeoutMs: 40,
    streamIdleTimeoutMs: 40,
    maxOutputTokens: 128,
    maxBodyBytes: 65536,
    systemPrompt: "test",
    agent: {
      enabled: true,
      host: "127.0.0.1",
      port: 0,
      maxBodyBytes: 16384,
      messageMaxLength: 16384,
      // Left unset by default so every existing case keeps the production 15s
      // beat, which no test here lives long enough to observe.
      ...(options?.sseHeartbeatMs === undefined ? {} : { sseHeartbeatMs: options.sseHeartbeatMs }),
    },
    publicAgent: publicConfig,
    webSearch: null,
  };

  const bff = createPublicAgentBff({
    config,
    publicConfig,
    controller,
    workspaceManager,
    metadataStore,
    runtimeRegistry,
    ingestionService: ingestion,
    ownershipStore,
    workspaceBase,
  });

  const server = createAiNodeServer(config, { publicBff: bff, logger: { info() {}, error() {} }, fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: "test-model" }] })) });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const cleanup = async () => {
    await new Promise((r, rej) => server.close((e) => e ? rej(e) : r()));
    await runtimeRegistry.disposeAll().catch(() => {});
    await manager.dispose().catch(() => {});
    await rm(workspaceBase, { recursive: true, force: true }).catch(() => {});
    await rm(ownershipRoot, { recursive: true, force: true }).catch(() => {});
    await rm(metadataRoot, { recursive: true, force: true }).catch(() => {});
    await rm(runtimeCwd, { recursive: true, force: true }).catch(() => {});
  };
  try {
    await run({ baseUrl, workspaceBase, ownershipRoot, metadataRoot, workspaceManager, metadataStore, ownershipStore, controller, fakeRuntime, ingestion, bff, config });
  } finally {
    await cleanup();
  }
}

test("public feature flag disabled returns 404", async () => {
  const server = createAiNodeServer({
    host: "127.0.0.1", port: 0, allowedOrigins: ["https://snnai.cn"],
    upstreamBaseUrl: "http://127.0.0.1:8000/v1", upstreamApiKey: "", model: "x",
    statusTimeoutMs: 40, chatConnectTimeoutMs: 40, streamIdleTimeoutMs: 40, maxOutputTokens: 128, maxBodyBytes: 1024, systemPrompt: "x",
    agent: { enabled: false, host: "127.0.0.1", port: 0, maxBodyBytes: 16384, messageMaxLength: 16384 },
    publicAgent: { enabled: false, workspaceBase: "", ownershipRoot: "", cookieName: "snn_agent_owner", cookieSecure: false, sessionTtlMs: 86400000, limits: {} },
    webSearch: null,
  }, { fetchImpl: async () => new Response(JSON.stringify({ data: [] })), logger: { info() {}, error() {} } });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/agent/sessions`, { method: "POST", headers: { origin: "https://snnai.cn", "content-type": "application/json" }, body: "{}" });
    assert.equal(res.status, 404);
  } finally { await new Promise((r, rej) => server.close((e) => e ? rej(e) : r())); }
});

test("public session create issues HttpOnly cookie and isolates workspaces", async () => {
  await withPublic({}, async ({ baseUrl }) => {
    const origin = "https://snnai.cn";
    // owner A creates session
    const resA = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    assert.equal(resA.status, 201);
    const bodyA = await resA.json();
    assert.match(bodyA.sessionId, /^snn-agent-/);
    const setCookieA = resA.headers.get("set-cookie");
    assert.match(setCookieA, /HttpOnly/);
    assert.match(setCookieA, /SameSite=Strict/);
    assert.match(setCookieA, /Path=\/api\/agent/);
    assert.doesNotMatch(setCookieA, /Domain=/);
    assert.doesNotMatch(await resA.text().catch(() => ""), /snn_agent_owner/); // body must not contain token
    const cookieA = setCookieA.split(";")[0];

    // owner B creates session
    const resB = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    assert.equal(resB.status, 201);
    const bodyB = await resB.json();
    assert.notEqual(bodyA.sessionId, bodyB.sessionId);
    const cookieB = resB.headers.get("set-cookie").split(";")[0];
    assert.notEqual(cookieA, cookieB);

    // list own sessions
    const listA = await fetch(`${baseUrl}/api/agent/sessions`, { headers: { origin, cookie: cookieA } });
    assert.equal(listA.status, 200);
    const listABody = await listA.json();
    assert.equal(listABody.sessions.length, 1);
    assert.equal(listABody.sessions[0].sessionId, bodyA.sessionId);
    assert.equal("workspaceId" in listABody.sessions[0], false);

    // owner B cannot list A's session
    const listB = await fetch(`${baseUrl}/api/agent/sessions`, { headers: { origin, cookie: cookieB } });
    assert.equal((await listB.json()).sessions[0].sessionId, bodyB.sessionId);
  });
});

test("ownership isolation blocks cross-owner access", async () => {
  await withPublic({}, async ({ baseUrl }) => {
    const origin = "https://snnai.cn";
    const resA = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    const sidA = (await resA.json()).sessionId;
    const cookieA = resA.headers.get("set-cookie").split(";")[0];
    const resB = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    const cookieB = resB.headers.get("set-cookie").split(";")[0];
    const sidB = (await resB.json()).sessionId;

    // B tries to upload to A's session
    const upAwithB = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files`, { method: "POST", headers: { origin, cookie: cookieB, "content-type": "application/octet-stream", "x-snn-file-name": "evil.txt" }, body: "evil" });
    assert.equal(upAwithB.status, 404);
    assert.equal((await upAwithB.json()).error.code, "AGENT_SESSION_NOT_FOUND");

    // B tries to run A's session
    const runAwithB = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/runs`, { method: "POST", headers: { origin, cookie: cookieB, "content-type": "application/json" }, body: JSON.stringify({ message: "hi" }) });
    assert.equal(runAwithB.status, 404);

    // B tries to list A's files
    const listAwithB = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files`, { headers: { origin, cookie: cookieB } });
    assert.equal(listAwithB.status, 404);

    // leaked fileId from A cannot be used in B's session (needs attachment but B has no such file)
    // First upload a file to A
    const up = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files`, { method: "POST", headers: { origin, cookie: cookieA, "content-type": "application/octet-stream", "x-snn-file-name": "secret.txt" }, body: "SNN_SECRET_123" });
    const fileId = (await up.json()).file.fileId;
    const downloadAwithB = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files/${fileId}`, { headers: { origin, cookie: cookieB } });
    assert.equal(downloadAwithB.status, 404);
    const runBwithAfile = await fetch(`${baseUrl}/api/agent/sessions/${sidB}/runs`, { method: "POST", headers: { origin, cookie: cookieB, "content-type": "application/json" }, body: JSON.stringify({ message: "use leaked", attachments: [fileId] }) });
    assert.equal(runBwithAfile.status, 404);
    const leakedCode = (await runBwithAfile.json()).error.code;
    assert.ok(leakedCode === "AGENT_ATTACHMENT_NOT_FOUND" || leakedCode === "AGENT_SESSION_NOT_FOUND", `leaked file should not be usable, got ${leakedCode}`);

    // no cookie
    const noCookie = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files`, { headers: { origin } });
    assert.equal(noCookie.status, 404);
    // tampered cookie
    const tampered = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files`, { headers: { origin, cookie: "snn_agent_owner=0000000000000000000000000000000000000000000000000000000000000000" } });
    assert.equal(tampered.status, 404);
  });
});

test("public file upload/list/delete via BFF is bounded and safe", async () => {
  await withPublic({}, async ({ baseUrl }) => {
    const origin = "https://snnai.cn";
    const res = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    const sid = (await res.json()).sessionId;
    const cookie = res.headers.get("set-cookie").split(";")[0];

    // upload text
    const up = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, { method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "notes.md", "x-snn-file-content-type": "text/markdown" }, body: "hello world" });
    assert.equal(up.status, 201);
    const file = (await up.json()).file;
    assert.match(file.fileId, /^snn-file-/);
    assert.equal("storedName" in file, false);
    assert.equal("workspaceId" in file, false);
    assert.equal(file.downloadUrl, `/api/agent/sessions/${sid}/files/${file.fileId}`);

    // list
    const list = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, { headers: { origin, cookie } });
    assert.equal(list.status, 200);
    const listBody = await list.json();
    assert.equal(listBody.files.length, 1);
    assert.equal(listBody.files[0].fileId, file.fileId);
    assert.equal(listBody.files[0].downloadUrl, file.downloadUrl);

    // retrieve by server-assigned fileId, never by a filesystem path
    const download = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files/${file.fileId}`, { headers: { origin, cookie } });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("content-type"), "text/markdown");
    assert.match(download.headers.get("content-disposition"), /attachment/);
    assert.match(download.headers.get("content-disposition"), /filename\*=UTF-8''notes\.md/);
    assert.equal(await download.text(), "hello world");
    const unknownDownload = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files/snn-file-unknown-0000-4000-8000-000000000000`, { headers: { origin, cookie } });
    assert.equal(unknownDownload.status, 404);
    const pathLikeDownload = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files/${encodeURIComponent("C:\\Windows\\secret.txt")}`, { headers: { origin, cookie } });
    assert.equal(pathLikeDownload.status, 404);

    // second upload via octet-stream (multipart also supported, tested via raw path)
    const up2 = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, { method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "second.txt" }, body: "second file" });
    assert.equal(up2.status, 201);

    // delete
    const del = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files/${file.fileId}`, { method: "DELETE", headers: { origin, cookie } });
    assert.equal(del.status, 204);
    const list2 = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, { headers: { origin, cookie } });
    assert.equal((await list2.json()).files.length, 1); // one multipart file remains
  });
});

test("public DOCX and XLSX previews use bounded extraction, retain downloads and ownership", async () => {
  await withPublic({}, async ({ baseUrl }) => {
    const origin = "https://snnai.cn";
    const session = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    const sid = (await session.json()).sessionId;
    const cookie = session.headers.get("set-cookie").split(";")[0];
    for (const [name, bytes, marker] of [
      ["report.docx", buildTestDocx(docxDocumentXml([{ text: "正文预览标记" }])), "正文预览标记"],
      ["report.xlsx", buildTestXlsx({ sheets: [{ name: "表格", cells: [{ ref: "A1", kind: "s", value: "单元格预览标记" }] }] }), "单元格预览标记"],
    ]) {
      const upload = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, { method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": name }, body: bytes });
      assert.equal(upload.status, 201);
      const file = (await upload.json()).file;
      const url = `${baseUrl}/api/agent/sessions/${sid}/files/${file.fileId}`;
      const preview = await fetch(`${url}/preview`, { headers: { origin, cookie } });
      assert.equal(preview.status, 200);
      assert.equal(preview.headers.get("cache-control"), "no-store");
      const result = await preview.json();
      assert.equal(result.format, "extracted-text");
      assert.equal(result.sha256, undefined, "extracted document text must never activate the plain text editor");
      assert.ok(result.content.includes(marker));
      const download = await fetch(url, { headers: { origin, cookie } });
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes, "preview must not alter original bytes");
      assert.equal((await fetch(`${url}/preview`, { headers: { origin } })).status, 404);
    }
  });
});

test("public text preview endpoint is read-only, safe, and bounded", async () => {
  await withPublic({}, async ({ baseUrl }) => {
    const origin = "https://snnai.cn";
    const resA = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    const sidA = (await resA.json()).sessionId;
    const cookieA = resA.headers.get("set-cookie").split(";")[0];

    const textBody = "# Report\n\nhello <script>alert(1)</script>";
    const upText = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files`, { method: "POST", headers: { origin, cookie: cookieA, "content-type": "application/octet-stream", "x-snn-file-name": "report.md", "x-snn-file-content-type": "text/markdown" }, body: textBody });
    assert.equal(upText.status, 201);
    const textFile = (await upText.json()).file;

    // Happy path: JSON text payload, never an attachment download.
    const preview = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files/${textFile.fileId}/preview`, { headers: { origin, cookie: cookieA } });
    assert.equal(preview.status, 200);
    assert.match(preview.headers.get("content-type"), /application\/json/);
    assert.equal(preview.headers.get("content-disposition"), null);
    const body = await preview.json();
    assert.equal(body.fileId, textFile.fileId);
    assert.equal(body.name, "report.md");
    assert.equal(body.size, Buffer.byteLength(textBody));
    assert.equal(body.truncated, false);
    assert.equal(body.content, textBody);

    // Unknown fileId -> 404.
    const unknown = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files/snn-file-unknown-0000-4000-8000-000000000000/preview`, { headers: { origin, cookie: cookieA } });
    assert.equal(unknown.status, 404);

    // Path-like fileId is rejected, never treated as a filesystem path -> 404.
    const pathLike = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files/${encodeURIComponent("C:\\Windows\\secret.txt")}/preview`, { headers: { origin, cookie: cookieA } });
    assert.equal(pathLike.status, 404);

    // Binary (opaque) file -> 415 unsupported.
    const binBytes = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from([0, 1, 2, 3])]);
    const upBin = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files`, { method: "POST", headers: { origin, cookie: cookieA, "content-type": "application/octet-stream", "x-snn-file-name": "doc.pdf", "x-snn-file-content-type": "application/pdf" }, body: binBytes });
    assert.equal(upBin.status, 201);
    const binFile = (await upBin.json()).file;
    const binPreview = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files/${binFile.fileId}/preview`, { headers: { origin, cookie: cookieA } });
    assert.equal(binPreview.status, 415);

    // Oversized text (> 256 KiB) -> 413.
    const upBig = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files`, { method: "POST", headers: { origin, cookie: cookieA, "content-type": "application/octet-stream", "x-snn-file-name": "big.txt", "x-snn-file-content-type": "text/plain" }, body: "a".repeat(300 * 1024) });
    assert.equal(upBig.status, 201);
    const bigFile = (await upBig.json()).file;
    const bigPreview = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files/${bigFile.fileId}/preview`, { headers: { origin, cookie: cookieA } });
    assert.equal(bigPreview.status, 413);

    // Cross-workspace: owner B cannot preview owner A's file -> 404.
    const resB = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    const cookieB = resB.headers.get("set-cookie").split(";")[0];
    const cross = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files/${textFile.fileId}/preview`, { headers: { origin, cookie: cookieB } });
    assert.equal(cross.status, 404);

    // Missing owner cookie -> 404.
    const noCookie = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files/${textFile.fileId}/preview`, { headers: { origin } });
    assert.equal(noCookie.status, 404);

    // Non-GET on preview -> 405.
    const post = await fetch(`${baseUrl}/api/agent/sessions/${sidA}/files/${textFile.fileId}/preview`, { method: "POST", headers: { origin, cookie: cookieA, "content-type": "application/json" }, body: "{}" });
    assert.equal(post.status, 405);
  });
});

test("public BFF maps rejected file input to stable client errors", async () => {
  await withPublic({}, async ({ baseUrl }) => {
    const origin = "https://snnai.cn";
    const created = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    const { sessionId } = await created.json();
    const cookie = created.headers.get("set-cookie").split(";")[0];
    const invalid = await fetch(`${baseUrl}/api/agent/sessions/${sessionId}/files`, {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "con.pdf" },
      body: "not-a-document",
    });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: { code: "AGENT_FILE_INVALID", message: "Filename is invalid" } });
  });
});

test("public BFF preserves browser FormData binary bytes and Unicode filenames", async () => {
  await withPublic({}, async ({ baseUrl, metadataStore, workspaceManager }) => {
    const origin = "https://snnai.cn";
    const created = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    const { sessionId } = await created.json();
    const cookie = created.headers.get("set-cookie").split(";")[0];
    const uploads = [
      ["中文测试报告.pdf", "application/pdf", buildTestPdf({ pages: [["SNN_PUBLIC_UNICODE_PDF"]] })],
      ["学校泳池项目合作意向书(1).docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buildTestDocx(docxDocumentXml([{ text: "SNN_PUBLIC_UNICODE_DOCX" }]))],
      ["数据分析.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buildTestXlsx({ sheets: [{ name: "数据", cells: [{ ref: "A1", kind: "s", value: "SNN_PUBLIC_UNICODE_XLSX" }] }] })],
    ];
    const binding = await metadataStore.get(sessionId);
    const workspace = workspaceManager.resolve(binding.workspaceId);
    for (const [filename, contentType, bytes] of uploads) {
      const form = new FormData();
      form.append("file", new Blob([bytes], { type: contentType }), filename);
      const response = await fetch(`${baseUrl}/api/agent/sessions/${sessionId}/files`, { method: "POST", headers: { origin, cookie }, body: form });
      if (response.status !== 201) assert.fail(await response.text());
      const file = (await response.json()).file;
      assert.equal(file.originalName, filename);
      assert.equal(file.size, bytes.length);
      const download = await fetch(`${baseUrl}/api/agent/sessions/${sessionId}/files/${file.fileId}`, { headers: { origin, cookie } });
      assert.equal(download.status, 200);
      assert.match(download.headers.get("content-disposition"), /filename\*=UTF-8''/);
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
      const manifest = JSON.parse(await readFile(join(workspace.root, ".snn-workspace-files.json"), "utf8"));
      const entry = manifest.files.find((candidate) => candidate.fileId === file.fileId);
      assert.notEqual(entry.storedName, filename);
      assert.match(entry.storedName, /^\.snn-upload-/);
      const stored = await readFile(join(workspace.root, entry.storedName));
      assert.equal(createHash("sha256").update(stored).digest("hex"), createHash("sha256").update(bytes).digest("hex"));
    }
  });
});

test("CORS and CSRF boundaries", async () => {
  await withPublic({ allowedOrigins: ["https://snnai.cn"] }, async ({ baseUrl }) => {
    // allowed origin
    const ok = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin: "https://snnai.cn", "content-type": "application/json" }, body: "{}" });
    assert.equal(ok.status, 201);
    const cookie = ok.headers.get("set-cookie").split(";")[0];
    const sid = (await ok.json()).sessionId;
    // evil origin blocked
    const evil = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: "{}" });
    assert.equal(evil.status, 403);
    // mutating without origin blocked
    const noOrigin = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(noOrigin.status, 403);
    // preflight allowed
    const pre = await fetch(`${baseUrl}/api/agent/sessions`, { method: "OPTIONS", headers: { origin: "https://snnai.cn", "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), "https://snnai.cn");
    assert.equal(pre.headers.get("access-control-allow-credentials"), "true");
    // preflight evil blocked
    const preEvil = await fetch(`${baseUrl}/api/agent/sessions`, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
    assert.equal(preEvil.status, 403);
    // GET with evil origin blocked
    const getEvil = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, { headers: { origin: "https://evil.example", cookie } });
    assert.equal(getEvil.status, 403);
  });
});

test("resource limits fail closed without spawning extra workspace", async () => {
  await withPublic({ limits: { maxSessionsGlobal: 2, maxSessionsPerOwner: 1, maxActiveRunsGlobal: 1, maxActiveRunsPerOwner: 1, maxActiveWorkspaces: 2 } }, async ({ baseUrl, workspaceBase }) => {
    const origin = "https://snnai.cn";
    // per-owner cap 1
    const r1 = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    assert.equal(r1.status, 201);
    const cookie1 = r1.headers.get("set-cookie").split(";")[0];
    const r2 = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json", cookie: cookie1 }, body: "{}" });
    // same owner second session should be blocked per-owner 1
    assert.equal(r2.status, 429);
    assert.match((await r2.json()).error.code, /AGENT_PUBLIC_SESSION_LIMIT_PER_OWNER/);
    // different owner can still create up to global 2
    const r3 = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    assert.equal(r3.status, 201);
    // global cap 2 reached, next should block
    const r4 = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    assert.equal(r4.status, 429);
    // verify no extra workspace created beyond cap: count dirs
    const { readdir } = await import("node:fs/promises");
    const dirs = (await readdir(workspaceBase)).length;
    assert.equal(dirs, 2);
    // active run cap
    const sid1 = (await r1.json()).sessionId;
    const run1 = await fetch(`${baseUrl}/api/agent/sessions/${sid1}/runs`, { method: "POST", headers: { origin, cookie: cookie1, "content-type": "application/json" }, body: JSON.stringify({ message: "wait" }) });
    assert.equal(run1.status, 200);
    // second run same owner should be blocked
    const run2 = await fetch(`${baseUrl}/api/agent/sessions/${sid1}/runs`, { method: "POST", headers: { origin, cookie: cookie1, "content-type": "application/json" }, body: JSON.stringify({ message: "second" }) });
    assert.equal(run2.status, 429);
  });
});

test("explicit delete cleans ownership and workspace", async () => {
  await withPublic({}, async ({ baseUrl }) => {
    const origin = "https://snnai.cn";
    const res = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    const sid = (await res.json()).sessionId;
    const cookie = res.headers.get("set-cookie").split(";")[0];
    // upload
    await fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, { method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "a.txt" }, body: "data" });
    // delete session
    const del = await fetch(`${baseUrl}/api/agent/sessions/${sid}`, { method: "DELETE", headers: { origin, cookie } });
    assert.equal(del.status, 200);
    // subsequent operations 404
    const list = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, { headers: { origin, cookie } });
    assert.equal(list.status, 404);
    const run = await fetch(`${baseUrl}/api/agent/sessions/${sid}/runs`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify({ message: "hi" }) });
    assert.equal(run.status, 404);
    // other owner unaffected: create new session
    const res2 = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    assert.equal(res2.status, 201);
  });
});

test("TTL and sanitization", async () => {
  await withPublic({}, async ({ baseUrl, ownershipStore }) => {
    const origin = "https://snnai.cn";
    const res = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    const sid = (await res.json()).sessionId;
    const cookie = res.headers.get("set-cookie").split(";")[0];
    // sanitization: error must not leak internal paths
    const bad = await fetch(`${baseUrl}/api/agent/sessions/${sid}/runs`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify({ message: "hi", attachments: ["snn-file-bad"] }) });
    const badBody = await bad.text();
    assert.doesNotMatch(badBody, /127\.0\.0\.1/);
    assert.doesNotMatch(badBody, /workspaceId|storedName|\.snn-workspace/);
    // TTL: manipulate lastAccessAt to expired and sweep
    const rec = await ownershipStore.get(sid);
    await writeFile(join(ownershipStore.root, `${sid}.json`), JSON.stringify({ ...rec, lastAccessAt: new Date(Date.now() - 1000000).toISOString() }));
    const expired = await ownershipStore.sweepExpired(Date.now(), 50000);
    assert.ok(expired.includes(sid));
  });
});

test("existing chat unchanged when public disabled flag not set", async () => {
  // Use withPublic with enabled true but check that /api/ai/chat still works via same server
  await withPublic({}, async ({ baseUrl }) => {
    const chat = await fetch(`${baseUrl}/api/ai/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: "hello" }] }) });
    // Without upstream mock, it will try to fetch upstream and fail -> 503 or 502, but not 404. The point is route still exists.
    assert.equal([200, 502, 503, 504].includes(chat.status), true);
  });
});

test("public run keeps a queued SSE stream alive with comment beats", async () => {
  await withPublic({ sseHeartbeatMs: 10 }, async ({ baseUrl, fakeRuntime }) => {
    const origin = "https://snnai.cn";
    const created = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    const sid = (await created.json()).sessionId;
    const cookie = created.headers.get("set-cookie").split(";")[0];

    // The fake runtime parks on "wait", which is the exact production shape of a
    // run queued behind llama-server's single slot: headers are out, run.started
    // has been emitted, and nothing further arrives for a long time.
    const stream = await fetch(`${baseUrl}/api/agent/sessions/${sid}/runs`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify({ message: "wait" }) });
    assert.equal(stream.status, 200);
    assert.equal(stream.headers.get("content-type"), "text/event-stream; charset=utf-8");

    await new Promise((resolve) => setTimeout(resolve, 60));
    const runId = fakeRuntime.calls.find(([kind]) => kind === "run")[3];
    const cancel = await fetch(`${baseUrl}/api/agent/sessions/${sid}/runs/${runId}/cancel`, { method: "POST", headers: { origin, cookie } });
    assert.equal(cancel.status, 202);

    // Reaching the end of the body proves the finally block stopped the beat and
    // ended the response; a leaked interval would leave this read hanging.
    const body = await stream.text();
    const beats = (body.match(/: ping\n\n/g) ?? []).length;
    assert.ok(beats >= 3, `expected at least three beats while the run was queued, got ${beats}`);
    // A beat is a comment frame: it carries no data line and never surfaces as a
    // business event, so the wire sequence is exactly the run's own events.
    assert.deepEqual(eventNames(body), ["run.started", "message.delta", "run.completed"]);
    assert.equal([...body.matchAll(/^data: /gm)].length, 3);
  });
});

test("public catalog endpoint returns SNN Harness presets, skills, and tools and accepts presetId on session/run", async () => {
  await withPublic({}, async ({ baseUrl, fakeRuntime }) => {
    const origin = "https://snnai.cn";
    const catRes = await fetch(`${baseUrl}/api/agent/catalog`, { method: "GET", headers: { origin } });
    assert.equal(catRes.status, 200);
    const catalog = await catRes.json();
    assert.equal(Array.isArray(catalog.presets), true);
    assert.equal(catalog.presets.length, 5);
    assert.equal(Array.isArray(catalog.skills), true);
    assert.equal(Array.isArray(catalog.tools), true);
    assert.ok(catalog.tools.some((t) => t.id === "snn.sim.rocket"));

    const created = await fetch(`${baseUrl}/api/agent/sessions`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ presetId: "lab-simulator", skillId: "snn-lab-simulator" }),
    });
    assert.equal(created.status, 201);
    const sid = (await created.json()).sessionId;
    const cookie = created.headers.get("set-cookie").split(";")[0];

    const runRes = await fetch(`${baseUrl}/api/agent/sessions/${sid}/runs`, {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ message: "simulate landing", presetId: "lab-simulator" }),
    });
    assert.equal(runRes.status, 200);
    await runRes.text();
    const createCall = fakeRuntime.calls.find(([kind]) => kind === "create");
    assert.ok(createCall);
    assert.ok(createCall[1].toolPolicy.rules.some((r) => r.toolName === "snn.sim.rocket" && r.decision === "allow"));
  });
});

test("public agent restores persisted session and workspace across restart for both direct-run and list-then-run", async (t) => {
  const workspaceBase = await mkdtemp(join(tmpdir(), "snn-pub-restart-unit-ws-"));
  const ownershipRoot = await mkdtemp(join(tmpdir(), "snn-pub-restart-unit-own-"));
  const metadataRoot = await mkdtemp(join(tmpdir(), "snn-pub-restart-unit-meta-"));
  const runtimeCwd = await mkdtemp(join(tmpdir(), "snn-pub-restart-unit-rt-"));
  t.after(async () => {
    await rm(workspaceBase, { recursive: true, force: true });
    await rm(ownershipRoot, { recursive: true, force: true });
    await rm(metadataRoot, { recursive: true, force: true });
    await rm(runtimeCwd, { recursive: true, force: true });
  });

  const persistedSessions = new Set();
  async function bootServer(label) {
    const workspaceManager = new WorkspaceManager();
    const metadataStore = new SessionMetadataStore(metadataRoot);
    const ownershipStore = new PublicAgentOwnershipStore(ownershipRoot);
    const ingestion = new FileIngestionService({ workspaceManager });
    const attachmentResolver = new AttachmentContextResolver({ fileInventory: ingestion });
    const runtimeCalls = [];
    const openSessions = new Set();
    const fakeRuntime = {
      async createSession({ sessionId, toolPolicy }) {
        persistedSessions.add(sessionId);
        openSessions.add(sessionId);
        runtimeCalls.push(["create", sessionId, toolPolicy]);
      },
      async resumeSession({ sessionId, toolPolicy }) {
        if (!persistedSessions.has(sessionId)) {
          throw Object.assign(new Error(`session "${sessionId}" not found`), { code: "AGENT_SESSION_NOT_FOUND" });
        }
        openSessions.add(sessionId);
        runtimeCalls.push(["resume", sessionId, toolPolicy]);
      },
      sendMessage({ sessionId, content, toolPolicy }) {
        if (!openSessions.has(sessionId)) {
          throw Object.assign(new Error(`session "${sessionId}" not open`), { code: "AGENT_SESSION_NOT_FOUND" });
        }
        runtimeCalls.push(["run", sessionId, toolPolicy]);
        const runId = `snn-run-00000000-0000-4000-8000-${label === "1" ? "000000000001" : "000000000002"}`;
        return {
          runId,
          events: (async function* () {
            yield event("run.started", runId, sessionId);
            yield { type: "message.delta", runId, sessionId, timestamp: "2026-08-24T00:00:00.000Z", payload: { text: `ok-${label}:${Array.isArray(content) ? content.map((c) => c.text).join("|") : content}` } };
            yield event("run.completed", runId, sessionId);
          })(),
        };
      },
      async abort() {},
      async dispose() {},
    };
    const defaultWs = await workspaceManager.register(runtimeCwd, { id: "snn-workspace-default" });
    const manager = new AgentRuntimeManager({ createRuntime: async () => fakeRuntime });
    const runtimeRegistry = new WorkspaceRuntimeRegistry({
      createManager: async (ws) => (ws.id === defaultWs.id ? manager : new AgentRuntimeManager({ createRuntime: async () => fakeRuntime })),
    });
    const controller = new AgentSessionController({
      manager,
      toolMetadata: BUILT_IN_TOOL_METADATA,
      capabilityResolver: createDefaultCapabilityResolver(),
      workspace: defaultWs,
      workspaceManager,
      metadataStore,
      runtimeRegistry,
      attachmentContextResolver: attachmentResolver,
    });
    const publicConfig = {
      enabled: true,
      workspaceBase,
      ownershipRoot,
      cookieName: "snn_agent_owner",
      cookieSecure: false,
      sessionTtlMs: 60 * 60 * 1000,
      limits: { maxSessionsGlobal: 100, maxSessionsPerOwner: 10, maxActiveRunsGlobal: 20, maxActiveRunsPerOwner: 3, maxActiveWorkspaces: 100 },
    };
    const config = {
      host: "127.0.0.1", port: 0, allowedOrigins: ["https://snnai.cn"],
      upstreamBaseUrl: "http://127.0.0.1:8000/v1", upstreamApiKey: "", model: "test-model",
      statusTimeoutMs: 40, chatConnectTimeoutMs: 40, streamIdleTimeoutMs: 40, maxOutputTokens: 128, maxBodyBytes: 65536, systemPrompt: "test",
      agent: { enabled: true, host: "127.0.0.1", port: 0, maxBodyBytes: 16384, messageMaxLength: 16384 },
      publicAgent: publicConfig, webSearch: null,
    };
    const bff = createPublicAgentBff({ config, publicConfig, controller, workspaceManager, metadataStore, runtimeRegistry, ingestionService: ingestion, ownershipStore, workspaceBase });
    const server = createAiNodeServer(config, { publicBff: bff, logger: { info() {}, error() {} }, fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: "test-model" }] })) });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    return {
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      runtimeCalls,
      async close() {
        await new Promise((r, rej) => server.close((e) => (e ? rej(e) : r())));
        await runtimeRegistry.disposeAll().catch(() => {});
        await manager.dispose().catch(() => {});
      },
    };
  }

  const origin = "https://snnai.cn";
  const s1 = await bootServer("1");
  const createdA = await fetch(`${s1.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  const sidA = (await createdA.json()).sessionId;
  const cookie = createdA.headers.get("set-cookie").split(";")[0];
  const upA = await fetch(`${s1.baseUrl}/api/agent/sessions/${sidA}/files`, { method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "keep.txt" }, body: "KEEP_DATA" });
  const fidA = (await upA.json()).file.fileId;

  const createdB = await fetch(`${s1.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: "{}" });
  const sidB = (await createdB.json()).sessionId;
  await s1.close();

  // Restart into fresh server instance
  const s2 = await bootServer("2");
  t.after(() => s2.close());

  // Path 1: direct run after restart (without calling /files first)
  const runDirect = await fetch(`${s2.baseUrl}/api/agent/sessions/${sidA}/runs`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ message: "direct after restart", attachments: [fidA] }),
  });
  assert.equal(runDirect.status, 200);
  const bodyDirect = await runDirect.text();
  assert.ok(eventNames(bodyDirect).includes("run.completed"));
  assert.match(bodyDirect, /ok-2:/);
  assert.match(bodyDirect, /keep\.txt/);

  // Path 2: list files then run
  const listB = await fetch(`${s2.baseUrl}/api/agent/sessions/${sidB}/files`, { headers: { origin, cookie } });
  assert.equal(listB.status, 200);
  const runListed = await fetch(`${s2.baseUrl}/api/agent/sessions/${sidB}/runs`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ message: "list then run" }),
  });
  assert.equal(runListed.status, 200);
  const bodyListed = await runListed.text();
  assert.ok(eventNames(bodyListed).includes("run.completed"));
  assert.match(bodyListed, /ok-2:/);

  // Path 3: unrecoverable runtime session returns explicit 404 JSON before SSE
  persistedSessions.delete(sidB);
  const s3 = await bootServer("3");
  t.after(() => s3.close());
  const missingRun = await fetch(`${s3.baseUrl}/api/agent/sessions/${sidB}/runs`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ message: "cannot recover" }),
  });
  assert.equal(missingRun.status, 404);
  const errJson = await missingRun.json();
  assert.equal(errJson.error.code, "AGENT_SESSION_NOT_FOUND");
});

test("public BFF preserves EBUSY and corrupt sessions during sweepExpired, recovers after unlock, and deletes truly expired sessions", async (t) => {
  const workspaceBase = await mkdtemp(join(tmpdir(), "snn-pub-sweep-ws-"));
  const ownershipRoot = await mkdtemp(join(tmpdir(), "snn-pub-sweep-own-"));
  const metadataRoot = await mkdtemp(join(tmpdir(), "snn-pub-sweep-meta-"));
  const runtimeCwd = await mkdtemp(join(tmpdir(), "snn-pub-sweep-rt-"));
  t.after(async () => {
    await rm(workspaceBase, { recursive: true, force: true });
    await rm(ownershipRoot, { recursive: true, force: true });
    await rm(metadataRoot, { recursive: true, force: true });
    await rm(runtimeCwd, { recursive: true, force: true });
  });

  const workspaceManager = new WorkspaceManager();
  const defaultWs = await workspaceManager.register(runtimeCwd, { id: "snn-workspace-default" });
  const metadataStore = new SessionMetadataStore(metadataRoot);
  const { readFile: fsReadFile } = await import("node:fs/promises");
  let blockedSessionId = null;
  const ownershipStore = new PublicAgentOwnershipStore(ownershipRoot, {
    io: {
      readFile: async (path, encoding) => {
        if (blockedSessionId && String(path).endsWith(`${blockedSessionId}.json`)) {
          throw Object.assign(new Error("busy"), { code: "EBUSY" });
        }
        return fsReadFile(path, encoding);
      },
    },
  });
  const ingestion = new FileIngestionService({ workspaceManager, maxUploadBytes: 1_048_576, maxTotalBytes: 10_485_760 });
  const attachmentResolver = new AttachmentContextResolver({ fileInventory: ingestion });
  const fakeRuntime = {
    async createSession({ sessionId }) { return { sessionId }; },
    async resumeSession({ sessionId }) { return { sessionId }; },
    async sendMessage({ sessionId }) {
      const runId = `snn-run-${randomUUID()}`;
      return {
        runId,
        events: (async function* () {
          yield { type: "run.started", runId, sessionId, timestamp: new Date().toISOString() };
          yield { type: "run.completed", runId, sessionId, timestamp: new Date().toISOString() };
        })(),
      };
    },
    async abort() {},
    async dispose() {},
  };
  const manager = new AgentRuntimeManager({ createRuntime: () => fakeRuntime });
  const runtimeRegistry = new WorkspaceRuntimeRegistry({ createManager: async () => manager });
  const controller = new AgentSessionController({
    manager, toolMetadata: BUILT_IN_TOOL_METADATA, maxMessageLength: 1000,
    capabilityResolver: createDefaultCapabilityResolver(), workspace: defaultWs,
    workspaceManager, metadataStore, runtimeRegistry, attachmentContextResolver: attachmentResolver,
  });
  const warnings = [];
  const publicConfig = {
    enabled: true, workspaceBase, ownershipRoot, cookieName: "snn_agent_owner", cookieSecure: false,
    sessionTtlMs: 24 * 60 * 60 * 1000,
    limits: { maxSessionsGlobal: 100, maxSessionsPerOwner: 10, maxActiveRunsGlobal: 20, maxActiveRunsPerOwner: 3, maxActiveWorkspaces: 100 },
  };
  const config = {
    host: "127.0.0.1", port: 0, allowedOrigins: ["https://snnai.cn"],
    upstreamBaseUrl: "http://127.0.0.1:8000/v1", upstreamApiKey: "", model: "test-model",
    statusTimeoutMs: 40, chatConnectTimeoutMs: 40, streamIdleTimeoutMs: 40, maxOutputTokens: 128, maxBodyBytes: 65536, systemPrompt: "test",
    agent: { enabled: true, host: "127.0.0.1", port: 0, maxBodyBytes: 16384, messageMaxLength: 16384 },
    publicAgent: publicConfig, webSearch: null,
  };
  const bff = createPublicAgentBff({
    config, publicConfig, controller, workspaceManager, metadataStore, runtimeRegistry,
    ingestionService: ingestion, ownershipStore, workspaceBase,
    logger: { info() {}, error() {}, warn: (msg) => warnings.push(msg) },
  });
  const server = createAiNodeServer(config, { publicBff: bff, logger: { info() {}, error() {} }, fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: "test-model" }] })) });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r, rej) => server.close((e) => (e ? rej(e) : r()))));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const origin = "https://snnai.cn";

  const created = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  const sid = (await created.json()).sessionId;
  const cookie = created.headers.get("set-cookie").split(";")[0];
  const up = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, { method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "notes.md" }, body: "KEEP_MY_NOTE" });
  const fid = (await up.json()).file.fileId;

  const createdCorrupt = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  const sidCorrupt = (await createdCorrupt.json()).sessionId;
  const cookieCorrupt = createdCorrupt.headers.get("set-cookie").split(";")[0];
  await fetch(`${baseUrl}/api/agent/sessions/${sidCorrupt}/files`, { method: "POST", headers: { origin, cookie: cookieCorrupt, "content-type": "application/octet-stream", "x-snn-file-name": "corrupt-keep.md" }, body: "PRESERVE_CORRUPT" });
  const corruptMeta = await metadataStore.get(sidCorrupt);

  const createdExpired = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  const sidExpired = (await createdExpired.json()).sessionId;
  const expiredMeta = await metadataStore.get(sidExpired);

  await writeFile(join(ownershipRoot, `${sidCorrupt}.json`), "{broken-ownership-json");
  const expiredRec = await ownershipStore.get(sidExpired);
  await writeFile(join(ownershipRoot, `${sidExpired}.json`), JSON.stringify({ ...expiredRec, lastAccessAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() }));

  // Trigger sweep via maybeSweep while ownership file returns EBUSY, corrupt, and expired
  blockedSessionId = sid;
  await bff.maybeSweep({ force: true });
  assert.ok(warnings.some((w) => w.includes("EBUSY")), "should emit diagnostic warning for transient EBUSY");
  assert.ok(warnings.some((w) => w.includes("AGENT_OWNERSHIP_CORRUPT")), "should emit diagnostic warning for corrupt ownership");
  blockedSessionId = null;

  // 1. After unlock, EBUSY session notes and metadata are still intact and downloadable
  const listAfter = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, { headers: { origin, cookie } });
  assert.equal(listAfter.status, 200);
  const dlAfter = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files/${fid}`, { headers: { origin, cookie } });
  assert.equal(dlAfter.status, 200);
  assert.equal(await dlAfter.text(), "KEEP_MY_NOTE");

  // 2. Corrupt session fails closed on verify (404) yet retains its workspace & metadata for diagnosis
  const corruptRes = await fetch(`${baseUrl}/api/agent/sessions/${sidCorrupt}/files`, { headers: { origin, cookie: cookieCorrupt } });
  assert.equal(corruptRes.status, 404);
  assert.ok((await metadataStore.get(sidCorrupt)).workspaceId === corruptMeta.workspaceId);
  assert.ok((await ingestion.list(corruptMeta.workspaceId)).length === 1);

  // 3. Confirmed expired session has metadata, ownership, and workspace removed
  await assert.rejects(() => metadataStore.get(sidExpired), { code: "AGENT_SESSION_METADATA_NOT_FOUND" });
  await assert.rejects(() => ownershipStore.get(sidExpired), { code: "AGENT_SESSION_NOT_FOUND" });
  const { stat: fsStatCheck } = await import("node:fs/promises");
  await assert.rejects(() => fsStatCheck(join(workspaceBase, expiredMeta.workspaceId)), { code: "ENOENT" });
});

test("public file download and previews stay self-consistent under concurrent saves while preserving 404 and 409", async () => {
  const { buildTestDocx, docxDocumentXml } = await import("./helpers/document-fixtures.mjs");

  await withPublic({}, async ({ baseUrl, ingestion }) => {
    const origin = "https://snnai.cn";
    const created = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    const sid = (await created.json()).sessionId;
    const cookie = created.headers.get("set-cookie").split(";")[0];

    const up = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, {
      method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "concurrent.md" }, body: "alpha-v1",
    });
    const uploaded = (await up.json()).file;

    // Concurrent edit during download / preview via ingestion race hook
    const origReadFile = ingestion.readFile.bind(ingestion);
    let saveOnNextRead = true;
    ingestion.readFile = async (args) => {
      if (saveOnNextRead && args.fileId === uploaded.fileId) {
        saveOnNextRead = false;
        await ingestion.writeEditableText({
          workspaceId: args.workspaceId,
          virtualPath: "concurrent.md",
          content: "alpha-v2-consistent",
          expected: { kind: "replaceIfVersion", version: uploaded.sha256 },
        });
      }
      return origReadFile(args);
    };

    const dl = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files/${uploaded.fileId}`, { headers: { origin, cookie } });
    assert.equal(dl.status, 200);
    assert.equal(await dl.text(), "alpha-v2-consistent");

    // Text preview uses consistent post-read metadata (matching size/sha256/content)
    const up2 = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, {
      method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "preview-race.md" }, body: "v1-short",
    });
    const f2 = (await up2.json()).file;
    saveOnNextRead = false;
    ingestion.readFile = async (args) => {
      if (args.fileId === f2.fileId) {
        const res = await origReadFile(args);
        if (res.file.sha256 === f2.sha256) {
          await ingestion.writeEditableText({
            workspaceId: args.workspaceId,
            virtualPath: "preview-race.md",
            content: "v2-much-longer-body",
            expected: { kind: "replaceIfVersion", version: f2.sha256 },
          });
          return origReadFile(args);
        }
        return res;
      }
      return origReadFile(args);
    };
    const prevText = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files/${f2.fileId}/preview`, { headers: { origin, cookie } });
    assert.equal(prevText.status, 200);
    const prevJson = await prevText.json();
    assert.equal(prevJson.content, "v2-much-longer-body");
    assert.equal(prevJson.size, Buffer.byteLength("v2-much-longer-body", "utf8"));
    assert.equal(prevJson.sha256, createHash("sha256").update("v2-much-longer-body").digest("hex"));

    // Office DOCX preview stays self-consistent with updated bytes
    const docxV1 = buildTestDocx(docxDocumentXml([{ text: "合同旧版内容" }]));
    const docxV2 = buildTestDocx(docxDocumentXml([{ text: "合同新版一致内容" }]));
    const upDocx = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, {
      method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "contract.docx" }, body: docxV1,
    });
    const docxFile = (await upDocx.json()).file;
    let replaceDocxOnce = true;
    ingestion.readFile = async (args) => {
      if (replaceDocxOnce && args.fileId === docxFile.fileId) {
        replaceDocxOnce = false;
        await ingestion.replaceFileBytes({ workspaceId: args.workspaceId, fileId: docxFile.fileId, expectedVersion: docxFile.sha256, bytes: docxV2 });
      }
      return origReadFile(args);
    };
    const prevDocx = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files/${docxFile.fileId}/preview`, { headers: { origin, cookie } });
    assert.equal(prevDocx.status, 200);
    const prevDocxJson = await prevDocx.json();
    assert.match(prevDocxJson.content, /合同新版一致内容/);
    assert.equal(prevDocxJson.size, docxV2.length);
    assert.equal(prevDocxJson.sha256, undefined);
    ingestion.readFile = origReadFile;

    // Stale optimistic concurrency edit returns 409
    const staleEdit = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files/${uploaded.fileId}/content`, {
      method: "PUT", headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ content: "conflict", baseSha256: uploaded.sha256 }),
    });
    assert.equal(staleEdit.status, 409);

    // Truly deleted file returns 404
    const delRes = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files/${uploaded.fileId}`, { method: "DELETE", headers: { origin, cookie } });
    assert.equal(delRes.status, 204);
    assert.equal((await fetch(`${baseUrl}/api/agent/sessions/${sid}/files/${uploaded.fileId}`, { headers: { origin, cookie } })).status, 404);
  });
});

test("public agent catalog uses SNN AI user-facing names with zero Harness copy while keeping stable IDs", async () => {
  await withPublic({}, async ({ baseUrl }) => {
    const res = await fetch(`${baseUrl}/api/agent/catalog`, { headers: { origin: "https://snnai.cn" } });
    assert.equal(res.status, 200);
    const catalog = await res.json();
    for (const preset of catalog.presets) {
      assert.doesNotMatch(preset.name, /harness/i);
      assert.doesNotMatch(preset.title, /harness/i);
      assert.doesNotMatch(preset.badge, /harness/i);
      assert.doesNotMatch(preset.summary, /harness/i);
    }
    for (const skill of catalog.skills) {
      assert.doesNotMatch(skill.name, /harness/i);
      assert.doesNotMatch(skill.description, /harness/i);
    }
    assert.ok(catalog.presets.some((p) => p.id === "snn-general" && p.defaultSkillId === "snn-general-assistant"));
    assert.ok(catalog.presets.some((p) => p.id === "paper-research" && p.defaultSkillId === "snn-paper-research"));
  });
});

test("public BFF preserves renewed session when sweep paused on stale snapshot, and rejects once sweep claims expiry", async (t) => {
  const workspaceBase = await mkdtemp(join(tmpdir(), "snn-pub-race-ws-"));
  const ownershipRoot = await mkdtemp(join(tmpdir(), "snn-pub-race-own-"));
  const metadataRoot = await mkdtemp(join(tmpdir(), "snn-pub-race-meta-"));
  const runtimeCwd = await mkdtemp(join(tmpdir(), "snn-pub-race-rt-"));
  t.after(async () => {
    await rm(workspaceBase, { recursive: true, force: true });
    await rm(ownershipRoot, { recursive: true, force: true });
    await rm(metadataRoot, { recursive: true, force: true });
    await rm(runtimeCwd, { recursive: true, force: true });
  });

  const { readFile: fsReadFile } = await import("node:fs/promises");
  const workspaceManager = new WorkspaceManager();
  const defaultWs = await workspaceManager.register(runtimeCwd, { id: "snn-workspace-default" });
  const metadataStore = new SessionMetadataStore(metadataRoot);

  let pauseSweepOnSid = null;
  let signalSweepPaused;
  let releaseSweep;
  let pauseOnce = false;

  const sweepPaused = new Promise((resolve) => { signalSweepPaused = resolve; });
  const allowSweepResume = new Promise((resolve) => { releaseSweep = resolve; });
  let failNextRenewal = false;

  const ownershipStore = new PublicAgentOwnershipStore(ownershipRoot, {
    io: {
      async rename(from, to) {
        if (failNextRenewal && from.endsWith(".touch.tmp")) {
          failNextRenewal = false;
          throw Object.assign(new Error("busy"), { code: "EBUSY" });
        }
        return rename(from, to);
      },
      readFile: async (targetPath, encoding) => {
        const text = await fsReadFile(targetPath, encoding);
        if (pauseOnce && pauseSweepOnSid && String(targetPath).endsWith(`${pauseSweepOnSid}.json`)) {
          pauseOnce = false;
          signalSweepPaused();
          await allowSweepResume;
        }
        return text;
      },
    },
  });

  const ingestion = new FileIngestionService({ workspaceManager, maxUploadBytes: 1_048_576, maxTotalBytes: 10_485_760 });
  const attachmentResolver = new AttachmentContextResolver({ fileInventory: ingestion });
  const fakeRuntime = {
    async createSession({ sessionId }) { return { sessionId }; },
    async resumeSession({ sessionId }) { return { sessionId }; },
    async sendMessage({ sessionId }) {
      const runId = `snn-run-${randomUUID()}`;
      return {
        runId,
        events: (async function* () {
          yield { type: "run.started", runId, sessionId, timestamp: new Date().toISOString() };
          yield { type: "run.completed", runId, sessionId, timestamp: new Date().toISOString() };
        })(),
      };
    },
    async abort() {},
    async dispose() {},
  };
  const manager = new AgentRuntimeManager({ createRuntime: () => fakeRuntime });
  const runtimeRegistry = new WorkspaceRuntimeRegistry({ createManager: async () => manager });
  const controller = new AgentSessionController({
    manager, toolMetadata: BUILT_IN_TOOL_METADATA, maxMessageLength: 1000,
    capabilityResolver: createDefaultCapabilityResolver(), workspace: defaultWs,
    workspaceManager, metadataStore, runtimeRegistry, attachmentContextResolver: attachmentResolver,
  });
  const publicConfig = {
    enabled: true, workspaceBase, ownershipRoot, cookieName: "snn_agent_owner", cookieSecure: false,
    sessionTtlMs: 24 * 60 * 60 * 1000,
    limits: { maxSessionsGlobal: 100, maxSessionsPerOwner: 10, maxActiveRunsGlobal: 20, maxActiveRunsPerOwner: 3, maxActiveWorkspaces: 100 },
  };
  const config = {
    host: "127.0.0.1", port: 0, allowedOrigins: ["https://snnai.cn"],
    upstreamBaseUrl: "http://127.0.0.1:8000/v1", upstreamApiKey: "", model: "test-model",
    statusTimeoutMs: 40, chatConnectTimeoutMs: 40, streamIdleTimeoutMs: 40, maxOutputTokens: 128, maxBodyBytes: 65536, systemPrompt: "test",
    agent: { enabled: true, host: "127.0.0.1", port: 0, maxBodyBytes: 16384, messageMaxLength: 16384 },
    publicAgent: publicConfig, webSearch: null,
  };
  const bff = createPublicAgentBff({
    config, publicConfig, controller, workspaceManager, metadataStore, runtimeRegistry,
    ingestionService: ingestion, ownershipStore, workspaceBase,
    logger: { info() {}, error() {}, warn() {} },
  });
  const server = createAiNodeServer(config, { publicBff: bff, logger: { info() {}, error() {} }, fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: "test-model" }] })) });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r, rej) => server.close((e) => (e ? rej(e) : r()))));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const origin = "https://snnai.cn";

  // 1. Renewed before sweep confirms: file, metadata, and ownership must survive
  const created = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  const sid = (await created.json()).sessionId;
  const cookie = created.headers.get("set-cookie").split(";")[0];
  const up = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, {
    method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "renewed.txt" }, body: "RENEWED_CONTENT",
  });
  const fileId = (await up.json()).file.fileId;
  const oldIso = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
  const oldRec = await ownershipStore.get(sid);
  await writeFile(join(ownershipRoot, `${sid}.json`), JSON.stringify({ ...oldRec, lastAccessAt: oldIso }));

  pauseSweepOnSid = sid;
  pauseOnce = true;
  const sweepTask = bff.maybeSweep({ force: true });
  await sweepPaused;

  // An upload must not be acknowledged while the sweep can still claim its session.
  const uploadDuringSweep = () => fetch(`${baseUrl}/api/agent/sessions/${sid}/files`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "retry.txt" },
    body: "SAVED_ON_RETRY",
  });
  failNextRenewal = true;
  const rejected = await uploadDuringSweep();
  assert.equal(rejected.status, 503);
  assert.equal((await rejected.json()).error.code, "AGENT_SESSION_RENEWAL_FAILED");

  const dlDuringPause = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files/${fileId}`, { headers: { origin, cookie } });
  assert.equal(dlDuringPause.status, 200);
  assert.equal(await dlDuringPause.text(), "RENEWED_CONTENT");
  const diskAfterRenew = JSON.parse(await fsReadFile(join(ownershipRoot, `${sid}.json`), "utf8"));
  assert.ok(Date.parse(diskAfterRenew.lastAccessAt) > Date.parse(oldIso));

  const retried = await uploadDuringSweep();
  assert.equal(retried.status, 201);
  const retriedId = (await retried.json()).file.fileId;
  releaseSweep();
  await sweepTask;

  const saved = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files/${retriedId}`, { headers: { origin, cookie } });
  assert.equal(saved.status, 200);
  assert.equal(await saved.text(), "SAVED_ON_RETRY");
  const dlAfterSweep = await fetch(`${baseUrl}/api/agent/sessions/${sid}/files/${fileId}`, { headers: { origin, cookie } });
  assert.equal(dlAfterSweep.status, 200);
  assert.equal(await dlAfterSweep.text(), "RENEWED_CONTENT");
  assert.ok((await metadataStore.get(sid)).workspaceId);

  // 2. Sweep claims expiry first (paused right after ownership rm, before workspace cleanup) -> GET returns consistent 404
  const created2 = await fetch(`${baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  const sid2 = (await created2.json()).sessionId;
  const cookie2 = created2.headers.get("set-cookie").split(";")[0];
  const up2 = await fetch(`${baseUrl}/api/agent/sessions/${sid2}/files`, {
    method: "POST", headers: { origin, cookie: cookie2, "content-type": "application/octet-stream", "x-snn-file-name": "doomed.txt" }, body: "DOOMED",
  });
  const fileId2 = (await up2.json()).file.fileId;
  const meta2 = await metadataStore.get(sid2);
  const oldRec2 = await ownershipStore.get(sid2);
  await writeFile(join(ownershipRoot, `${sid2}.json`), JSON.stringify({ ...oldRec2, lastAccessAt: oldIso }));

  // First release lock from GET by pausing in sweepExpired after rm, while verifying GET fails outside lock wait
  const origDispose = runtimeRegistry.dispose.bind(runtimeRegistry);
  let releaseCleanupPause;
  let signalCleanupPaused;
  const cleanupPaused = new Promise((resolve) => { signalCleanupPaused = resolve; });
  const allowCleanupResume = new Promise((resolve) => { releaseCleanupPause = resolve; });
  runtimeRegistry.dispose = async (wsId) => {
    if (wsId === meta2.workspaceId) {
      signalCleanupPaused();
      await allowCleanupResume;
    }
    return origDispose(wsId);
  };

  const sweepTask2 = bff.maybeSweep({ force: true });
  await cleanupPaused;

  const dlAfterClaim = await fetch(`${baseUrl}/api/agent/sessions/${sid2}/files/${fileId2}`, { headers: { origin, cookie: cookie2 } });
  assert.equal(dlAfterClaim.status, 404);
  releaseCleanupPause();
  await sweepTask2;

  assert.equal((await fetch(`${baseUrl}/api/agent/sessions/${sid2}/files/${fileId2}`, { headers: { origin, cookie: cookie2 } })).status, 404);
  await assert.rejects(() => metadataStore.get(sid2), { code: "AGENT_SESSION_METADATA_NOT_FOUND" });
  const { stat: fsStatCheck } = await import("node:fs/promises");
  await assert.rejects(() => fsStatCheck(join(workspaceBase, meta2.workspaceId)), { code: "ENOENT" });
});

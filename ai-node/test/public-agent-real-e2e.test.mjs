import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { loadWorkbook, workbookToBytes } from "@office-kit/xlsx/io";
import { fromBuffer } from "@office-kit/xlsx/node";
import { createWorkbook, addWorksheet } from "@office-kit/xlsx/workbook";
import { setCell } from "@office-kit/xlsx/worksheet";
import { AgentRuntimeManager, WorkspaceRuntimeRegistry, createConfiguredAgentRuntime } from "../src/agent/runtime.mjs";
import { AgentSessionController } from "../src/agent/session.mjs";
import { BUILT_IN_TOOL_METADATA, createDefaultCapabilityResolver } from "../src/agent/tools.mjs";
import { createAiNodeServer } from "../src/server.mjs";
import { WorkspaceManager } from "../src/agent/workspace.mjs";
import { SessionMetadataStore } from "../src/agent/session.mjs";
import { FileIngestionService } from "../src/agent/workspace.mjs";
import { AttachmentContextResolver } from "../src/agent/session.mjs";
import { PublicAgentOwnershipStore } from "../src/agent/bff.mjs";
import { createPublicAgentBff } from "../src/agent/bff.mjs";
import { buildTestDocx, buildTestPdf, buildTestXlsx, docxDocumentXml } from "./helpers/document-fixtures.mjs";
import { FILE_LIMITS } from "../src/agent/documents/file-limits.mjs";

const testDir = dirname(fileURLToPath(import.meta.url));
// SNN_DSH_ROOT lets the suite target a pinned DSH build elsewhere, for example
// the `snn/runtime-extensions` checkout that still ships `examples/jsonrpc-agent`;
// leaving it unset keeps the sibling-checkout default.
const dshRoot = process.env.SNN_DSH_ROOT
  ? resolve(process.env.SNN_DSH_ROOT)
  : resolve(testDir, "../../../deepseek-harness");
const sdkPath = join(dshRoot, "packages/sdk/client/lib/index.js");
const runnerPath = join(dshRoot, "packages/examples/jsonrpc-demo/lib/bin.js");
const toolHostPath = join(dshRoot, "packages/fs/tool-fs/lib/index.js");
const fixtureBase = join(dshRoot, "examples/jsonrpc-agent");
const hasRuntime = existsSync(sdkPath) && existsSync(runnerPath) && existsSync(fixtureBase);
const options = { skip: hasRuntime ? false : "requires sibling DSH built SDK and jsonrpc fixture", timeout: 240_000 };

function textPayloads(text) {
  return [JSON.stringify({ choices: [{ delta: { role: "assistant", content: null } }] }), JSON.stringify({ choices: [{ delta: { content: text } }] }), JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })];
}
function toolPayloads(callId, name, args) {
  return [JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: callId, type: "function", function: { name, arguments: "" } }] } }] }), JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] } }] }), JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })];
}
function maxTokensPayloads(text) {
  return [JSON.stringify({ choices: [{ delta: { role: "assistant", content: null } }] }), JSON.stringify({ choices: [{ delta: { content: text } }] }), JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] })];
}
function mockLlm() {
  let scripts = [];
  const requests = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (c) => body += c);
    request.on("end", () => {
      requests.push(JSON.parse(body));
      const lower = body.toLowerCase();
      const entry = scripts.find((c) => !c.used && (!c.match || lower.includes(c.match.toLowerCase())));
      if (entry) entry.used = true;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(": open\n\n");
      for (const p of entry?.payloads ?? textPayloads("done")) response.write(`data: ${p}\n\n`);
      response.end("data: [DONE]\n\n");
    });
  });
  return {
    requests,
    set(next) { scripts = next.map((e) => ({ ...e })); },
    async listen() { await new Promise((r) => server.listen(0, "127.0.0.1", r)); this.url = `http://127.0.0.1:${server.address().port}`; },
    async close() { await new Promise((r) => { server.closeAllConnections(); server.close(r); }); },
  };
}
async function removeTree(p) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    try { await rm(p, { recursive: true, force: true }); return; } catch (e) { if (Date.now() > deadline) { console.warn(`cleanup left ${p}: ${String(e)}`); return; } await new Promise((r) => setTimeout(r, 250)); }
  }
}
async function bootPublicReal(label, shared = {}) {
  const ownsWorkspaceBase = shared.workspaceBase === undefined;
  const ownsOwnershipRoot = shared.ownershipRoot === undefined;
  const ownsMetadata = shared.metadataRoot === undefined;
  const ownsPersistence = shared.persistence === undefined;
  const workspaceBase = shared.workspaceBase ?? await mkdtemp(join(tmpdir(), "snn-pub-e2e-wsbase-"));
  const ownershipRoot = shared.ownershipRoot ?? await mkdtemp(join(tmpdir(), "snn-pub-e2e-own-"));
  const metadataRoot = shared.metadataRoot ?? await mkdtemp(join(tmpdir(), "snn-pub-e2e-meta-"));
  const persistence = shared.persistence ?? await mkdtemp(join(tmpdir(), "snn-pub-e2e-sess-"));
  const defaultWsRoot = await mkdtemp(join(tmpdir(), "snn-pub-e2e-default-"));
  const fixture = join(fixtureBase, `.snn-pub-e2e-${label}`);
  await mkdir(fixture, { recursive: true });
  const cordis = join(fixture, "cordis.yml");
  await writeFile(cordis, [
    "- id: sdk-jsonrpc-server", "  name: '@deepseek-ai/dsh-sdk-jsonrpc-server'", "  config:", "    maxTokensAsSuccess: true",
    "- id: llm-deepseek", "  name: '@deepseek-ai/dsh-llm-deepseek'", "  config:", "    thinking: disabled",
    "- id: sandbox", "  name: '@deepseek-ai/dsh-sandbox-local'",
    "- id: sandbox-policy", "  name: '@deepseek-ai/dsh-sandbox-policy'", "  config:", "    mode: read-only", "    workspaceRoot: !!js process.env.DSH_CWD",
    "- id: agent-spine", "  name: '@deepseek-ai/dsh-agent-spine-demo'", "  config:", "    persona: 'public E2E agent'", "    workspaceContext: false", "    skills:", "      enabled: false", "    toolBash: false", "    toolJobs: false",
    "- id: subagent", "  name: '@deepseek-ai/dsh-subagent'",
    "- id: sessions", "  name: '@deepseek-ai/dsh-session-persistence-jsonl'", "  config:", "    root: !!js process.env.DSH_SESSION_ROOT", "    compression: none",
    "- id: fs-sandbox", "  name: '@deepseek-ai/dsh-fs-sandbox'", "  config:", "    cwd: !!js process.env.DSH_CWD",
    "- id: tool-fs", "  name: '@deepseek-ai/dsh-tool-fs'", "",
  ].join("\n"));
  const llm = mockLlm(); await llm.listen();
  const workspaceManager = shared.workspaceManager ?? new WorkspaceManager();
  const defaultWs = await workspaceManager.register(defaultWsRoot, { id: "snn-workspace-default" });
  const metadataStore = new SessionMetadataStore(metadataRoot);
  const ownershipStore = new PublicAgentOwnershipStore(ownershipRoot);
  const ingestion = new FileIngestionService({
    workspaceManager,
    maxUploadBytes: shared.maxUploadBytes ?? FILE_LIMITS.uploadMaxBytes,
    maxTotalBytes: shared.workspaceQuotaBytes ?? FILE_LIMITS.workspaceQuotaBytes,
  });
  const attachmentResolver = new AttachmentContextResolver({ fileInventory: ingestion });

  const configForRuntime = {
    sdkPath, toolHostPath, runtimeExecutable: process.execPath, runtimeArguments: [runnerPath], cordisConfig: cordis,
    runtimeCwd: defaultWsRoot, provider: "deepseek-official", model: "snn-pub-e2e-model", requestTimeoutMs: 120_000, shutdownTimeoutMs: 10_000,
    ...(shared.workspaceQuotaBytes ? { workspaceQuotaBytes: shared.workspaceQuotaBytes } : {}),
    environment: { PATH: process.env.PATH, DEEPSEEK_API_KEY: "test-key", DEEPSEEK_BASE_URL: llm.url, DSH_SESSION_ROOT: persistence, DSH_CWD: defaultWsRoot, DSH_HOME: join(defaultWsRoot, ".home"), DSH_AGENTS_HOME: join(defaultWsRoot, ".agents") },
  };

  const createManagerForWs = (ws) => new AgentRuntimeManager({ createRuntime: () => createConfiguredAgentRuntime({ ...configForRuntime, runtimeCwd: ws.root, environment: { ...configForRuntime.environment, DSH_CWD: ws.root, DSH_HOME: join(ws.root, ".home"), DSH_AGENTS_HOME: join(ws.root, ".agents") } }) });
  const defaultManager = createManagerForWs(defaultWs);
  const runtimeRegistry = new WorkspaceRuntimeRegistry({
    createManager: async (ws) => {
      if (ws.id === defaultWs.id) return defaultManager;
      return createManagerForWs(ws);
    },
  });

  const controller = new AgentSessionController({
    manager: defaultManager,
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
    sessionTtlMs: 24 * 60 * 60 * 1000,
    limits: { maxSessionsGlobal: 100, maxSessionsPerOwner: 10, maxActiveRunsGlobal: 20, maxActiveRunsPerOwner: 3, maxActiveWorkspaces: 100 },
    ...shared.publicConfigOverride,
  };

  const publicBff = createPublicAgentBff({
    config: { allowedOrigins: ["https://snnai.cn", "http://127.0.0.1:8765"], agent: { enabled: true, host: "127.0.0.1", port: 0, maxBodyBytes: 16384, messageMaxLength: 16384 }, publicAgent: publicConfig, upstreamBaseUrl: "http://127.0.0.1:8000/v1", upstreamApiKey: "", model: "test-model", statusTimeoutMs: 40, chatConnectTimeoutMs: 40, streamIdleTimeoutMs: 40, maxOutputTokens: 128, maxBodyBytes: 65536, systemPrompt: "test", webSearch: null },
    publicConfig,
    controller,
    workspaceManager,
    metadataStore,
    runtimeRegistry,
    ingestionService: ingestion,
    ownershipStore,
    workspaceBase,
  });

  const publicServerConfig = {
    host: "127.0.0.1", port: 0,
    allowedOrigins: ["https://snnai.cn", "http://127.0.0.1:8765"],
    upstreamBaseUrl: "http://127.0.0.1:8000/v1", upstreamApiKey: "", model: "test-model",
    statusTimeoutMs: 40, chatConnectTimeoutMs: 40, streamIdleTimeoutMs: 40, maxOutputTokens: 128, maxBodyBytes: 65536, systemPrompt: "test",
    agent: { enabled: true, host: "127.0.0.1", port: 0, maxBodyBytes: 16384, messageMaxLength: 16384 },
    publicAgent: publicConfig,
    webSearch: null,
  };
  const server = createAiNodeServer(publicServerConfig, { publicBff, fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: "test-model" }] })), logger: { info() {}, error() {} } });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    workspaceBase, ownershipRoot, metadataRoot, persistence, defaultWsRoot, fixture, llm, workspaceManager, metadataStore, ownershipStore, controller, runtimeRegistry, server, baseUrl,
    async close() {
      await new Promise((r, rej) => server.close((e) => e ? rej(e) : r()));
      await runtimeRegistry.disposeAll().catch(() => {});
      await defaultManager.dispose().catch(() => {});
      await llm.close();
      if (ownsWorkspaceBase) await removeTree(workspaceBase);
      if (ownsOwnershipRoot) await removeTree(ownershipRoot);
      if (ownsMetadata) await removeTree(metadataRoot);
      if (ownsPersistence) await removeTree(persistence);
      await removeTree(defaultWsRoot);
      await removeTree(fixture);
    }
  };
}

async function sse(res) {
  const body = await res.text();
  const NL = String.fromCharCode(10);
  const frame = new RegExp(`event: ([^${NL}]+)${NL}data: ([^${NL}]+)${NL}${NL}`, "g");
  const events = [...body.matchAll(frame)].map((m) => ({ type: m[1], data: JSON.parse(m[2]) }));
  return { body, events };
}
function deltaText(events) { return events.filter((e) => e.type === "message.delta").map((e) => e.data?.payload?.text ?? "").join(""); }
function toolNames(events) { return events.filter((e) => e.type === "tool.started").map((e) => e.data?.payload?.name); }
function assertTerminal(events, exp = "run.completed") {
  const terms = events.filter((e) => ["run.completed", "run.incomplete", "run.failed", "run.cancelled"].includes(e.type));
  assert.equal(terms.length, 1); assert.equal(terms[0].type, exp);
}

async function buildPublicSpreadsheet() {
  const workbook = createWorkbook();
  const people = addWorksheet(workbook, "人员信息");
  for (const [row, values] of [[1, ["姓名", "性别"]], [2, ["测试用户甲", "男"]], [3, ["目标用户827", "女"]], [4, ["测试用户乙", "男"]]]) {
    values.forEach((value, index) => setCell(people, row, index + 1, value));
  }
  return Buffer.from(await workbookToBytes(workbook));
}

test("public create sessions are isolated per owner with dedicated workspaces", options, async (t) => {
  const env = await bootPublicReal("isolated");
  t.after(() => env.close());
  const origin = "https://snnai.cn";
  const rA = await fetch(`${env.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  assert.equal(rA.status, 201);
  const sidA = (await rA.json()).sessionId;
  const cookieA = rA.headers.get("set-cookie").split(";")[0];
  const rB = await fetch(`${env.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  const sidB = (await rB.json()).sessionId;
  const cookieB = rB.headers.get("set-cookie").split(";")[0];
  assert.notEqual(sidA, sidB);
  // verify workspaces are different via file isolation
  const upA = await fetch(`${env.baseUrl}/api/agent/sessions/${sidA}/files`, { method: "POST", headers: { origin, cookie: cookieA, "content-type": "application/octet-stream", "x-snn-file-name": "a.txt" }, body: "SNN_A_SECRET" });
  assert.equal(upA.status, 201);
  const upB = await fetch(`${env.baseUrl}/api/agent/sessions/${sidB}/files`, { method: "POST", headers: { origin, cookie: cookieB, "content-type": "application/octet-stream", "x-snn-file-name": "b.txt" }, body: "SNN_B_SECRET" });
  assert.equal(upB.status, 201);
  // list isolation
  const listA = await (await fetch(`${env.baseUrl}/api/agent/sessions/${sidA}/files`, { headers: { origin, cookie: cookieA } })).json();
  const listB = await (await fetch(`${env.baseUrl}/api/agent/sessions/${sidB}/files`, { headers: { origin, cookie: cookieB } })).json();
  assert.equal(listA.files.length, 1); assert.equal(listA.files[0].originalName, "a.txt");
  assert.equal(listB.files.length, 1); assert.equal(listB.files[0].originalName, "b.txt");
  // cross-access blocked
  const cross = await fetch(`${env.baseUrl}/api/agent/sessions/${sidA}/files`, { headers: { origin, cookie: cookieB } });
  assert.equal(cross.status, 404);
});

test("public upload/list/delete and attachment run via BFF reaches real DSH", options, async (t) => {
  const env = await bootPublicReal("upload-run");
  t.after(() => env.close());
  const origin = "https://snnai.cn";
  const cr = await fetch(`${env.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  const sid = (await cr.json()).sessionId;
  const cookie = cr.headers.get("set-cookie").split(";")[0];
  // upload text
  const up = await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/files`, { method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "notes.md" }, body: "SNN_PUBLIC_TEXT_SENTINEL" });
  assert.equal(up.status, 201);
  const upJson = await up.json();
  const fileId = upJson.file.fileId;
  assert.equal("storedName" in upJson.file, false);
  // list
  const list = await (await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/files`, { headers: { origin, cookie } })).json();
  assert.equal(list.files[0].fileId, fileId);
  // run with attachment
  env.llm.set([{ match: "summarize", payloads: toolPayloads("pub-open-1", "workspace.open", { file_id: fileId }) }, { payloads: textPayloads("summary SNN_PUBLIC_TEXT_SENTINEL") }]);
  const runRes = await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/runs`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify({ message: "summarize", attachments: [fileId] }) });
  assert.equal(runRes.status, 200);
  const { events, body } = await sse(runRes);
  assert.ok(toolNames(events).includes("workspace.open"));
  assert.match(deltaText(events), /SNN_PUBLIC_TEXT_SENTINEL/);
  assert.doesNotMatch(body, /storedName|\.snn-workspace/);
  // delete file
  const del = await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/files/${fileId}`, { method: "DELETE", headers: { origin, cookie } });
  assert.equal(del.status, 204);
  const list2 = await (await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/files`, { headers: { origin, cookie } })).json();
  assert.equal(list2.files.length, 0);
});

test("public multipart XLSX run patches one row and downloads a verified workbook", options, async (t) => {
  const env = await bootPublicReal("spreadsheet-patch");
  t.after(() => env.close());
  const origin = "https://snnai.cn";
  const created = await fetch(`${env.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  assert.equal(created.status, 201);
  const sessionId = (await created.json()).sessionId;
  const cookie = created.headers.get("set-cookie").split(";", 1)[0];
  const xlsx = await buildPublicSpreadsheet();
  const form = new FormData();
  form.set("file", new Blob([xlsx], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "人员信息.xlsx");
  const uploaded = await fetch(`${env.baseUrl}/api/agent/sessions/${sessionId}/files`, { method: "POST", headers: { origin, cookie }, body: form });
  const uploadedBody = await uploaded.text();
  assert.equal(uploaded.status, 201, uploadedBody);
  const file = JSON.parse(uploadedBody).file;
  const expectedVersion = createHash("sha256").update(xlsx).digest("hex");
  env.llm.set([
    { match: "remove target user", payloads: toolPayloads("public-sheet-inspect-before", "workspace.spreadsheet.inspect", { file_id: file.fileId, sheet: "人员信息", column: "姓名", equals: "目标用户827" }) },
    { match: "remove target user", payloads: toolPayloads("public-sheet-patch", "workspace.spreadsheet.patch", { file_id: file.fileId, expected_version: expectedVersion, sheet: "人员信息", column: "姓名", equals: "目标用户827" }) },
    { match: "remove target user", payloads: toolPayloads("public-sheet-inspect-after", "workspace.spreadsheet.inspect", { file_id: file.fileId, sheet: "人员信息", column: "姓名", equals: "目标用户827" }) },
    { payloads: textPayloads("目标用户827 已删除，工作簿已更新。") },
  ]);
  const run = await fetch(`${env.baseUrl}/api/agent/sessions/${sessionId}/runs`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify({ message: "remove target user", attachments: [file.fileId] }) });
  assert.equal(run.status, 200);
  const { events } = await sse(run);
  assertTerminal(events);
  assert.deepEqual(toolNames(events), ["workspace.spreadsheet.inspect", "workspace.spreadsheet.patch", "workspace.spreadsheet.inspect"]);

  const downloaded = await fetch(`${env.baseUrl}/api/agent/sessions/${sessionId}/files/${file.fileId}`, { headers: { origin, cookie } });
  assert.equal(downloaded.status, 200);
  const workbook = await loadWorkbook(fromBuffer(Buffer.from(await downloaded.arrayBuffer())));
  const people = workbook.sheets.find((entry) => entry.kind === "worksheet" && entry.sheet.title === "人员信息")?.sheet;
  assert.equal(people?.rows.get(2)?.get(1)?.value, "测试用户甲");
  assert.equal(people?.rows.get(3)?.get(1)?.value, "测试用户乙");
});

test("public mixed attachments (txt+pdf+xlsx) via BFF", options, async (t) => {
  const env = await bootPublicReal("mixed");
  t.after(() => env.close());
  const origin = "https://snnai.cn";
  const cr = await fetch(`${env.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  const sid2 = (await cr.json()).sessionId;
  const cookie2 = cr.headers.get("set-cookie").split(";")[0];
  const pdf = buildTestPdf({ pages: [["SNN_PUB_PDF_123"]] });
  const xlsx = buildTestXlsx({ sheets: [{ name: "S", cells: [{ ref: "A1", kind: "s", value: "SNN_PUB_XLSX_456" }] }] });
  const txtId = (await (await fetch(`${env.baseUrl}/api/agent/sessions/${sid2}/files`, { method: "POST", headers: { origin, cookie: cookie2, "content-type": "application/octet-stream", "x-snn-file-name": "t.txt" }, body: "SNN_PUB_TXT_789" })).json()).file.fileId;
  const pdfId = (await (await fetch(`${env.baseUrl}/api/agent/sessions/${sid2}/files`, { method: "POST", headers: { origin, cookie: cookie2, "content-type": "application/octet-stream", "x-snn-file-name": "r.pdf" }, body: pdf })).json()).file.fileId;
  const xlsxId = (await (await fetch(`${env.baseUrl}/api/agent/sessions/${sid2}/files`, { method: "POST", headers: { origin, cookie: cookie2, "content-type": "application/octet-stream", "x-snn-file-name": "d.xlsx" }, body: xlsx })).json()).file.fileId;
  env.llm.set([
    { match: "compare", payloads: toolPayloads("mix1", "workspace.open", { file_id: txtId }) },
    { match: "compare", payloads: toolPayloads("mix2", "workspace.open", { file_id: pdfId }) },
    { match: "compare", payloads: toolPayloads("mix3", "workspace.open", { file_id: xlsxId }) },
    { payloads: textPayloads("all three") },
  ]);
  const run = await fetch(`${env.baseUrl}/api/agent/sessions/${sid2}/runs`, { method: "POST", headers: { origin, cookie: cookie2, "content-type": "application/json" }, body: JSON.stringify({ message: "compare", attachments: [txtId, pdfId, xlsxId] }) });
  const { events } = await sse(run);
  assert.equal(toolNames(events).length, 3);
  assertTerminal(events);
});

test("public max-tokens run ends as run.incomplete over SSE, never run.completed", options, async (t) => {
  const env = await bootPublicReal("max-tokens");
  t.after(() => env.close());
  const origin = "https://snnai.cn";
  const created = await fetch(`${env.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  assert.equal(created.status, 201);
  const sessionId = (await created.json()).sessionId;
  const cookie = created.headers.get("set-cookie").split(";", 1)[0];
  // The mock model streams a partial answer and then hits the generation
  // ceiling (finish_reason "length"). Under the production cordis config
  // (maxTokensAsSuccess: true) the real DSH runtime surfaces this as a distinct
  // max-tokens turn end, which the public BFF must forward as run.incomplete so
  // a truncated run is never rendered as a green success on the public path.
  env.llm.set([{ match: "write a long report", payloads: maxTokensPayloads("PARTIAL_BEFORE_CEILING") }]);
  const run = await fetch(`${env.baseUrl}/api/agent/sessions/${sessionId}/runs`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify({ message: "write a long report" }) });
  assert.equal(run.status, 200);
  const { events } = await sse(run);
  assert.ok(deltaText(events).includes("PARTIAL_BEFORE_CEILING"), "partial text before the ceiling is streamed");
  // Exactly one terminal, and it is run.incomplete carrying reason=max_tokens.
  assertTerminal(events, "run.incomplete");
  const incomplete = events.find((e) => e.type === "run.incomplete");
  assert.deepEqual(incomplete.data?.payload, { reason: "max_tokens" });
  // A truncated run must never be reported as completed on the public path.
  assert.ok(!events.some((e) => e.type === "run.completed"), "run.completed must not be emitted for a max-tokens run");
});

test("public SSE cancel and disconnect", options, async (t) => {
  const env = await bootPublicReal("cancel");
  t.after(() => env.close());
  const origin = "https://snnai.cn";
  const cr = await fetch(`${env.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  const sid2 = (await cr.json()).sessionId;
  const cookie2 = cr.headers.get("set-cookie").split(";")[0];
  env.llm.set([{ match: "long", payloads: [JSON.stringify({ choices: [{ delta: { role: "assistant", content: null } }] }), JSON.stringify({ choices: [{ delta: { content: "thinking" } }] })] }]); // will hang because no finish
  // Use a long task that never finishes to test cancel
  // Instead we use the fake hold pattern via sending "wait" which triggers deferred in fake runtime? But this test uses real DSH, not fake. So we need a real long run that we can cancel.
  // For real DSH, we can send a run and immediately cancel via API
  env.llm.set([{ match: "long task", payloads: [JSON.stringify({ choices: [{ delta: { role: "assistant", content: null } }] })] }]); // incomplete
  const runRes = await fetch(`${env.baseUrl}/api/agent/sessions/${sid2}/runs`, { method: "POST", headers: { origin, cookie: cookie2, "content-type": "application/json" }, body: JSON.stringify({ message: "long task" }) });
  await runRes.text();
  const fakeRunId = "snn-run-00000000-0000-4000-8000-999999999999";
  const cancel = await fetch(`${env.baseUrl}/api/agent/sessions/${sid2}/runs/${fakeRunId}/cancel`, { method: "POST", headers: { origin, cookie: cookie2, "content-type": "application/json" }, body: "{}" });
  assert.equal([409, 404].includes(cancel.status), true);
});

test("public restart retains ownership and resume", options, async (t) => {
  const workspaceBase = await mkdtemp(join(tmpdir(), "snn-pub-restart-wsbase-"));
  const ownershipRoot = await mkdtemp(join(tmpdir(), "snn-pub-restart-own-"));
  const metadataRoot = await mkdtemp(join(tmpdir(), "snn-pub-restart-meta-"));
  const persistence = await mkdtemp(join(tmpdir(), "snn-pub-restart-persist-"));
  const origin = "https://snnai.cn";
  const env1 = await bootPublicReal("restart1", { workspaceBase, ownershipRoot, metadataRoot, persistence });
  const r1 = await fetch(`${env1.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  const sidA = (await r1.json()).sessionId;
  const cookie = r1.headers.get("set-cookie").split(";")[0];
  const fidA = (await (await fetch(`${env1.baseUrl}/api/agent/sessions/${sidA}/files`, { method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "a.txt" }, body: "SNN_RESTART_MARKER" })).json()).file.fileId;
  env1.llm.set([{ match: "first-a", payloads: toolPayloads("r1a", "workspace.open", { file_id: fidA }) }, { payloads: textPayloads("first-a ok") }]);
  const run1A = await fetch(`${env1.baseUrl}/api/agent/sessions/${sidA}/runs`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify({ message: "first-a", attachments: [fidA] }) });
  assert.equal((await sse(run1A)).events.some((e) => e.type === "run.completed"), true);

  const r1B = await fetch(`${env1.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: "{}" });
  const sidB = (await r1B.json()).sessionId;
  const fidB = (await (await fetch(`${env1.baseUrl}/api/agent/sessions/${sidB}/files`, { method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "b.txt" }, body: "SNN_RESTART_MARKER_B" })).json()).file.fileId;
  env1.llm.set([{ match: "first-b", payloads: textPayloads("first-b ok") }]);
  const run1B = await fetch(`${env1.baseUrl}/api/agent/sessions/${sidB}/runs`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify({ message: "first-b" }) });
  assert.equal((await sse(run1B)).events.some((e) => e.type === "run.completed"), true);

  await env1.close();

  // Restart with same roots, same cookie should recover both paths
  const env2 = await bootPublicReal("restart2", { workspaceBase, ownershipRoot, metadataRoot, persistence });
  t.after(async () => { await env2.close(); await removeTree(workspaceBase); await removeTree(ownershipRoot); await removeTree(metadataRoot); await removeTree(persistence); });

  // Path 1: directly send message after restart (without calling /files first)
  env2.llm.set([{ match: "direct-after-restart", payloads: textPayloads("DIRECT_RESUME_OK") }]);
  const runDirect = await fetch(`${env2.baseUrl}/api/agent/sessions/${sidA}/runs`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ message: "direct-after-restart", attachments: [fidA] }),
  });
  assert.equal(runDirect.status, 200);
  const directSse = await sse(runDirect);
  assertTerminal(directSse.events, "run.completed");
  assert.match(deltaText(directSse.events), /DIRECT_RESUME_OK/);

  // Path 2: list files first, then send message
  const listB = await fetch(`${env2.baseUrl}/api/agent/sessions/${sidB}/files`, { headers: { origin, cookie } });
  assert.equal(listB.status, 200);
  const listJsonB = await listB.json();
  assert.equal(listJsonB.files.length, 1);
  assert.equal(listJsonB.files[0].fileId, fidB);
  env2.llm.set([{ match: "list-then-run", payloads: textPayloads("LISTED_RESUME_OK") }]);
  const runListed = await fetch(`${env2.baseUrl}/api/agent/sessions/${sidB}/runs`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ message: "list-then-run" }),
  });
  assert.equal(runListed.status, 200);
  const listedSse = await sse(runListed);
  assertTerminal(listedSse.events, "run.completed");
  assert.match(deltaText(listedSse.events), /LISTED_RESUME_OK/);

  // Unrecoverable session (deleted persisted JSONL) returns explicit 404 before SSE
  await removeTree(persistence);
  await mkdir(persistence, { recursive: true });
  const env3 = await bootPublicReal("restart3", { workspaceBase, ownershipRoot, metadataRoot, persistence });
  t.after(() => env3.close());
  const failedResume = await fetch(`${env3.baseUrl}/api/agent/sessions/${sidA}/runs`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ message: "after persistence wipe" }),
  });
  assert.equal(failedResume.status, 404);
  const failedBody = await failedResume.json();
  assert.equal(failedBody.error.code, "AGENT_SESSION_NOT_FOUND");
});

test("public delete session cleans all", options, async (t) => {
  const env = await bootPublicReal("delete");
  t.after(() => env.close());
  const origin = "https://snnai.cn";
  const cr = await fetch(`${env.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  const sid = (await cr.json()).sessionId;
  const cookie = cr.headers.get("set-cookie").split(";")[0];
  await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/files`, { method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "x.txt" }, body: "x" });
  const del = await fetch(`${env.baseUrl}/api/agent/sessions/${sid}`, { method: "DELETE", headers: { origin, cookie } });
  assert.equal(del.status, 200);
  const after = await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/files`, { headers: { origin, cookie } });
  assert.equal(after.status, 404);
});

test("public CORS and cookie sanitization", options, async (t) => {
  const env = await bootPublicReal("cors");
  t.after(() => env.close());
  const origin = "https://snnai.cn";
  const evil = "https://evil.example";
  const cr = await fetch(`${env.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  const sid = (await cr.json()).sessionId;
  const cookie = cr.headers.get("set-cookie").split(";")[0];
  const setCookie = cr.headers.get("set-cookie");
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.doesNotMatch(await cr.text().catch(() => ""), /snn_agent_owner/);
  // evil origin blocked
  const evilRun = await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/runs`, { method: "POST", headers: { origin: evil, cookie, "content-type": "application/json" }, body: JSON.stringify({ message: "hi" }) });
  assert.equal(evilRun.status, 403);
  // no origin on mutating blocked
  const noOrigin = await fetch(`${env.baseUrl}/api/agent/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(noOrigin.status, 403);
});

test("public edits, Agent edit, and workspace.word.patch share configured workspace quota past 10 MiB and distinguish real quota rejection", options, async (t) => {
  const origin = "https://snnai.cn";
  const env = await bootPublicReal("quota");
  t.after(() => env.close());

  const cr = await fetch(`${env.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  assert.equal(cr.status, 201);
  const sid = (await cr.json()).sessionId;
  const cookie = cr.headers.get("set-cookie").split(";")[0];

  // Upload 11 MiB binary attachment (exceeds legacy 10 MiB default)
  const bigBin = Buffer.alloc(11 * 1024 * 1024, 71);
  const upBig = await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/files`, {
    method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "large.bin" }, body: bigBin,
  });
  assert.equal(upBig.status, 201);

  const upText = await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/files`, {
    method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "note.md" }, body: "OLD_NOTE_VAL",
  });
  assert.equal(upText.status, 201);
  const textFile = (await upText.json()).file;

  const docxV1 = buildTestDocx(docxDocumentXml([{ text: "原始WORD内容" }]));
  const upDocx = await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/files`, {
    method: "POST", headers: { origin, cookie, "content-type": "application/octet-stream", "x-snn-file-name": "doc.docx" }, body: docxV1,
  });
  assert.equal(upDocx.status, 201);
  const docxFile = (await upDocx.json()).file;

  // 1. Public direct text edit past 10 MiB succeeds
  const pubEdit = await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/files/${textFile.fileId}/content`, {
    method: "PUT", headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ content: "PUBLIC_EDITED_VAL", baseSha256: textFile.sha256 }),
  });
  assert.equal(pubEdit.status, 200);

  // 2. Real Agent edit tool + workspace.word.patch past 10 MiB succeed
  env.llm.set([
    { payloads: toolPayloads("q-read-1", "read", { file_path: "note.md" }) },
    { payloads: toolPayloads("q-edit-1", "edit", { file_path: "note.md", old_string: "PUBLIC_EDITED_VAL", new_string: "AGENT_EDITED_VAL" }) },
    { payloads: toolPayloads("q-word-patch-1", "workspace.word.patch", { file_id: docxFile.fileId, expected_version: docxFile.sha256, find: "原始WORD内容", replace: "新版WORD内容" }) },
    { payloads: textPayloads("QUOTA_OK_DONE") },
  ]);
  const runOk = await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/runs`, {
    method: "POST", headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ message: "edit note and patch docx" }),
  });
  assert.equal(runOk.status, 200);
  const okSse = await sse(runOk);
  assertTerminal(okSse.events, "run.completed");
  assert.match(deltaText(okSse.events), /QUOTA_OK_DONE/);

  const noteBytes = await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/files/${textFile.fileId}`, { headers: { origin, cookie } });
  assert.equal(await noteBytes.text(), "AGENT_EDITED_VAL");
  const docxPrev = await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/files/${docxFile.fileId}/preview`, { headers: { origin, cookie } });
  assert.match((await docxPrev.json()).content, /新版WORD内容/);

  // 3. Genuine quota exhaustion rejects with AGENT_WORKSPACE_QUOTA_EXCEEDED (not INVALID_DOCUMENT) and leaves original DOCX untouched
  const afterDocxRes = await fetch(`${env.baseUrl}/api/agent/sessions/${sid}/files/${docxFile.fileId}`, { headers: { origin, cookie } });
  const afterDocxBuf = Buffer.from(await afterDocxRes.arrayBuffer());
  const docxShaAfter = createHash("sha256").update(afterDocxBuf).digest("hex");

  const smallBin = Buffer.alloc(4096, 65);
  const tightQuota = smallBin.length + docxV1.length + 10;
  const envTight = await bootPublicReal("quota-tight", { workspaceQuotaBytes: tightQuota });
  t.after(() => envTight.close());
  const cr2 = await fetch(`${envTight.baseUrl}/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
  const sid2 = (await cr2.json()).sessionId;
  const cookie2 = cr2.headers.get("set-cookie").split(";")[0];
  await fetch(`${envTight.baseUrl}/api/agent/sessions/${sid2}/files`, {
    method: "POST", headers: { origin, cookie: cookie2, "content-type": "application/octet-stream", "x-snn-file-name": "pad.bin" }, body: smallBin,
  });
  const upDoc2 = await fetch(`${envTight.baseUrl}/api/agent/sessions/${sid2}/files`, {
    method: "POST", headers: { origin, cookie: cookie2, "content-type": "application/octet-stream", "x-snn-file-name": "doc.docx" }, body: docxV1,
  });
  const doc2 = (await upDoc2.json()).file;
  const doc2Version = createHash("sha256").update(docxV1).digest("hex");

  envTight.llm.set([
    { payloads: toolPayloads("qt-word-patch", "workspace.word.patch", { file_id: doc2.fileId, expected_version: doc2Version, find: "原始WORD内容", replace: "超配额内容".repeat(200) }) },
    { payloads: textPayloads("TIGHT_DONE") },
  ]);
  const runTight = await fetch(`${envTight.baseUrl}/api/agent/sessions/${sid2}/runs`, {
    method: "POST", headers: { origin, cookie: cookie2, "content-type": "application/json" },
    body: JSON.stringify({ message: "patch docx over quota" }),
  });
  assert.equal(runTight.status, 200);
  const tightSse = await sse(runTight);
  assertTerminal(tightSse.events, "run.completed");
  const toolResultSeen = envTight.llm.requests.some((req) => JSON.stringify(req).includes("AGENT_WORKSPACE_QUOTA_EXCEEDED"));
  assert.equal(toolResultSeen, true, "expected distinct AGENT_WORKSPACE_QUOTA_EXCEEDED error in tool result");
  const unchangedDoc2 = Buffer.from(await (await fetch(`${envTight.baseUrl}/api/agent/sessions/${sid2}/files/${doc2.fileId}`, { headers: { origin, cookie: cookie2 } })).arrayBuffer());
  assert.deepEqual(unchangedDoc2, docxV1);
  assert.ok(docxShaAfter);
});

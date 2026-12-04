import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SkillRegistry,
  ToolExecutionBridge,
  ToolRegistry,
  createDefaultCapabilityResolver,
  createDshToolPolicy,
  defineToolMetadata,
  projectDefaultToolPolicy,
  riskFromDshCallKind,
} from "../src/agent/tools.mjs";
import { WorkspaceManager } from "../src/agent/workspace/workspace-manager.mjs";
import {
  computeWorkspaceTextDiff,
  runNetworkLabSimulation,
  runRocketSimulation,
} from "../src/agent/workspace/snn-lab-tools.mjs";

const NOW = () => "2026-08-23T00:00:00.000Z";

function metadata(name, risk = "READ") {
  return {
    name,
    displayName: name === "read" ? "读取文件" : name,
    risk,
    approvalPolicy: risk === "READ" ? "none" : "required",
    category: "workspace",
  };
}

function notification(type, data, sessionId = "session-1") {
  return { method: "session.event", params: { sessionId, event: { type, data } } };
}

function requested(callId = "call-1", name = "read") {
  return notification("tool/call", { callId, name, arguments: '{"file_path":"secret.txt"}' });
}

function result(callId = "call-1", isError = false) {
  return notification("tool/result", {
    message: {
      content: [{ type: "tool-result", toolCallId: callId, content: [{ type: "text", text: "secret output" }], ...(isError ? { isError: true } : {}) }],
    },
    ...(isError ? { error: { name: "InternalToolError", code: "PRIVATE_CODE" } } : {}),
  });
}

function bridgeWithDiagnostics() {
  const diagnostics = [];
  const bridge = new ToolExecutionBridge({
    now: NOW,
    metadataFor: (name) => metadata(name),
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
  });
  bridge.beginRun({ runId: "run-1", sessionId: "session-1" });
  return { bridge, diagnostics };
}

test("tool and skill registries reject duplicates and unknown dependencies", () => {
  const tools = new ToolRegistry([{ id: "workspace.read", name: "Read", description: "Read", category: "read", risk: "safe-read", dshToolName: "read", handlerId: "read", available: () => true }]);
  assert.throws(() => tools.register({ id: "workspace.read", name: "Read", description: "Read", category: "read", risk: "safe-read", dshToolName: "read", handlerId: "read", available: () => true }), /Duplicate/);
  const skills = new SkillRegistry({ toolRegistry: tools });
  assert.throws(() => skills.register({ id: "bad", name: "Bad", description: "Bad", instructions: "Bad", requiredTools: ["missing"] }), /unknown tool/);
});

test("capability resolver grants only registered available safe reads", async () => {
  const root = await mkdtemp(join(tmpdir(), "snn-capability-ws-"));
  try {
    const manager = new WorkspaceManager();
    const workspace = await manager.register(root);
    const resolver = createDefaultCapabilityResolver();
    const capability = resolver.resolve({ workspace });
    assert.deepEqual(capability.allowedToolIds, ["workspace.list", "workspace.read", "workspace.extract", "workspace.open"]);
    assert.deepEqual(capability.dshToolPolicy, {
      default: "deny",
      rules: [
        { toolName: "workspace.list", decision: "allow" },
        { toolName: "workspace.read", decision: "allow" },
        { toolName: "workspace.extract", decision: "allow" },
        { toolName: "workspace.open", decision: "allow" },
      ],
    });
    for (const id of ["workspace.write", "workspace.execute", "workspace.fetch", "workspace.spreadsheet.inspect", "workspace.spreadsheet.patch", "workspace.word.inspect", "workspace.word.patch"]) {
      assert.equal(capability.allowedToolIds.includes(id), false);
    }
    const editor = resolver.resolve({ workspace, skillId: "workspace-editor" });
    assert.deepEqual(editor.allowedToolIds, ["workspace.list", "fs.read", "fs.write", "fs.edit", "workspace.open", "workspace.extract", "workspace.fetch", "workspace.spreadsheet.inspect", "workspace.spreadsheet.patch", "workspace.word.inspect", "workspace.word.patch"]);
    assert.ok(editor.dshToolPolicy.rules.some((rule) => rule.toolName === "workspace.list" && rule.decision === "allow"));
    assert.ok(editor.dshToolPolicy.rules.some((rule) => rule.toolName === "workspace.fetch" && rule.decision === "allow"));
    assert.ok(editor.dshToolPolicy.rules.some((rule) => rule.toolName === "workspace.spreadsheet.inspect" && rule.decision === "allow"));
    assert.ok(editor.dshToolPolicy.rules.some((rule) => rule.toolName === "workspace.spreadsheet.patch" && rule.decision === "allow"));
    assert.ok(editor.dshToolPolicy.rules.some((rule) => rule.toolName === "workspace.word.inspect" && rule.decision === "allow"));
    assert.ok(editor.dshToolPolicy.rules.some((rule) => rule.toolName === "workspace.word.patch" && rule.decision === "allow"));
    assert.equal(editor.allowedToolIds.includes("workspace.execute"), false);
    assert.throws(() => resolver.resolve({ workspace, skillId: "missing" }), (error) => error.code === "SNN_SKILL_NOT_FOUND");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("public agent capability surface exposes no shell-style execution tool", async () => {
  const root = await mkdtemp(join(tmpdir(), "snn-noshell-ws-"));
  try {
    const manager = new WorkspaceManager();
    const workspace = await manager.register(root);
    const resolver = createDefaultCapabilityResolver();
    for (const skillId of ["workspace-reader", "workspace-editor"]) {
      const capability = resolver.resolve({ workspace, skillId });
      assert.equal(capability.dshToolPolicy.default, "deny");
      for (const shellish of ["workspace.execute", "shell", "terminal", "exec", "bash", "spawn"]) {
        assert.equal(capability.allowedToolIds.includes(shellish), false, `${skillId} must not grant ${shellish}`);
        assert.ok(!capability.dshToolPolicy.rules.some((rule) => rule.toolName === shellish), `${skillId} policy must not allow ${shellish}`);
      }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("workspace manager enforces canonical read boundary and resource limits", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-workspace-root-"));
  const outside = await mkdtemp(join(tmpdir(), "snn-workspace-outside-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); });
  await writeFile(join(root, "note.txt"), "inside");
  await writeFile(join(root, "binary.bin"), Buffer.from([0, 1, 2]));
  await writeFile(join(outside, "secret.txt"), "outside-secret");
  const manager = new WorkspaceManager();
  const workspace = await manager.register(root);
  assert.equal(await manager.readText(workspace.id, "note.txt"), "inside");
  await assert.rejects(() => manager.readText(workspace.id, "../snn-workspace-outside-x/secret.txt"), (error) => error.code === "SNN_WORKSPACE_PATH_DENIED");
  await assert.rejects(() => manager.readText(workspace.id, "C:\\Windows\\win.ini"), (error) => error.code === "SNN_WORKSPACE_PATH_DENIED");
  await assert.rejects(() => manager.readText(workspace.id, "/etc/passwd"), (error) => error.code === "SNN_WORKSPACE_PATH_DENIED");
  await assert.rejects(() => manager.readText(workspace.id, "binary.bin"), (error) => error.code === "SNN_WORKSPACE_BINARY_FILE");
  try {
    await symlink(join(outside, "secret.txt"), join(root, "escape-link"));
    await assert.rejects(() => manager.readText(workspace.id, "escape-link"), (error) => error.code === "SNN_WORKSPACE_PATH_DENIED");
  } catch (error) {
    if (error?.code !== "EPERM") throw error;
  }
});

test("snn harness presets and skills resolve specialized tools while preserving NO-SHELL", async () => {
  const root = await mkdtemp(join(tmpdir(), "snn-harness-preset-ws-"));
  try {
    const manager = new WorkspaceManager();
    const workspace = await manager.register(root);
    const resolver = createDefaultCapabilityResolver();
    const catalog = resolver.catalog();
    assert.equal(catalog.presets.length, 5);
    assert.ok(catalog.skills.length >= 5);
    assert.ok(catalog.tools.some((t) => t.id === "snn.sim.rocket"));
    assert.ok(catalog.tools.some((t) => t.id === "snn.lab.network"));
    assert.ok(catalog.tools.some((t) => t.id === "workspace.diff"));

    const labCap = resolver.resolve({ workspace, presetId: "lab-simulator" });
    assert.equal(labCap.presetId, "lab-simulator");
    assert.equal(labCap.skillId, "snn-lab-simulator");
    assert.ok(labCap.allowedToolIds.includes("snn.sim.rocket"));
    assert.ok(labCap.allowedToolIds.includes("snn.lab.network"));
    assert.equal(labCap.allowedToolIds.includes("workspace.execute"), false);

    const codingCap = resolver.resolve({ workspace, presetId: "coding-auditor" });
    assert.equal(codingCap.skillId, "snn-coding-auditor");
    assert.ok(codingCap.allowedToolIds.includes("workspace.diff"));
    assert.equal(codingCap.allowedToolIds.includes("workspace.execute"), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("snn lab tools run deterministic rocket physics, neural network training, and unified diff", async () => {
  const rocketRes = await runRocketSimulation({ initial_height: 50, initial_fuel: 5, strategy: "energy_ppo" });
  assert.equal(rocketRes.outcome, "success");
  assert.equal(rocketRes.softLandingSuccess, true);
  assert.ok(typeof rocketRes.terminalVelocityMps === "number" && Math.abs(rocketRes.terminalVelocityMps) <= 2);
  assert.ok(Array.isArray(rocketRes.keyframes) && rocketRes.keyframes.length > 2);

  const netRes = runNetworkLabSimulation({ dataset: "xor", activation: "tanh", steps: 80, learning_rate: 0.45 });
  assert.equal(netRes.dataset, "xor");
  assert.ok(netRes.finalLoss < netRes.initialLoss);
  assert.equal(netRes.samplePredictions.length, 4);

  const diffRes = computeWorkspaceTextDiff("line1\nline2\nline3", "line1\nline2-mod\nline3\nline4");
  assert.equal(diffRes.identical, false);
  assert.equal(diffRes.addedLines, 2);
  assert.equal(diffRes.removedLines, 1);
});

test("tool metadata, risk mapping, and default policy", () => {
  const toolMeta = defineToolMetadata({
    name: "read_file",
    displayName: "读取文件",
    risk: "READ",
    approvalPolicy: "none",
    category: "workspace",
  });
  assert.equal(Object.isFrozen(toolMeta), true);
  assert.equal(toolMeta.risk, "READ");

  assert.equal(riskFromDshCallKind("read"), "READ");
  assert.equal(riskFromDshCallKind("edit"), "WRITE");
  assert.equal(riskFromDshCallKind("execute"), "EXEC");
  assert.equal(riskFromDshCallKind("fetch"), "EXTERNAL");
  assert.throws(() => riskFromDshCallKind("other"), /explicit SNN risk mapping/);

  assert.deepEqual(projectDefaultToolPolicy({ risk: "READ" }), { decision: "allow" });
  for (const risk of ["WRITE", "EXEC", "EXTERNAL"]) {
    assert.equal(projectDefaultToolPolicy({ risk }).decision, "deny");
  }
  assert.equal(projectDefaultToolPolicy(undefined).decision, "deny");

  assert.deepEqual(createDshToolPolicy([
    { name: "read", risk: "READ" },
    { name: "write", risk: "WRITE" },
  ]), {
    default: "deny",
    rules: [
      { toolName: "read", decision: "allow" },
    ],
  });
});

test("tool execution bridge lifecycle, error sanitization, and session isolation", () => {
  const { bridge, diagnostics } = bridgeWithDiagnostics();
  assert.deepEqual(bridge.observeDshNotification(requested(), { runId: "run-1", sessionId: "session-1" }), []);
  const started = bridge.observeToolExecutionStarted({ runId: "run-1", sessionId: "session-1", toolCallId: "call-1", toolName: "read" });
  const completed = bridge.observeDshNotification(result(), { runId: "run-1", sessionId: "session-1" });
  assert.deepEqual([...started, ...completed].map((event) => event.type), ["tool.started", "tool.completed"]);
  assert.deepEqual(started[0].payload, {
    name: "read",
    displayName: "读取文件",
    risk: "READ",
    approvalPolicy: "none",
    category: "workspace",
    policy: "allow",
  });
  assert.equal(JSON.stringify(completed[0]).includes("secret output"), false);
  assert.equal(JSON.stringify(started[0]).includes("file_path"), false);
  assert.deepEqual(diagnostics, []);

  // Typed execution-start notification
  const typed = bridgeWithDiagnostics().bridge;
  typed.observeDshNotification(requested(), { runId: "run-1", sessionId: "session-1" });
  const typedStarted = typed.observeDshNotification({
    method: "tool.execution.started",
    params: { sessionId: "session-1", callId: "call-1", toolName: "read" },
  }, { runId: "run-1", sessionId: "session-1" });
  const typedCompleted = typed.observeDshNotification(result(), { runId: "run-1", sessionId: "session-1" });
  assert.deepEqual([...typedStarted, ...typedCompleted].map((event) => event.type), ["tool.started", "tool.completed"]);

  // DSH error mapping sanitizes internal exceptions
  const errBridge = bridgeWithDiagnostics().bridge;
  errBridge.observeDshNotification(requested(), { runId: "run-1", sessionId: "session-1" });
  errBridge.observeToolExecutionStarted({ runId: "run-1", sessionId: "session-1", toolCallId: "call-1", toolName: "read" });
  const failed = errBridge.observeDshNotification(result("call-1", true), { runId: "run-1", sessionId: "session-1" });
  assert.equal(failed[0].type, "tool.failed");
  assert.deepEqual(failed[0].error, { code: "TOOL_EXECUTION_FAILED", message: "Tool execution failed" });
  assert.equal(JSON.stringify(failed[0]).includes("InternalToolError"), false);
  assert.equal(JSON.stringify(failed[0]).includes("secret output"), false);

  // Deduplicates repeated starts and terminal events
  const dup = bridgeWithDiagnostics();
  dup.bridge.observeDshNotification(requested(), { runId: "run-1", sessionId: "session-1" });
  const s1 = dup.bridge.observeToolExecutionStarted({ runId: "run-1", sessionId: "session-1", toolCallId: "call-1", toolName: "read" });
  const s2 = dup.bridge.observeToolExecutionStarted({ runId: "run-1", sessionId: "session-1", toolCallId: "call-1", toolName: "read" });
  const c1 = dup.bridge.observeDshNotification(result(), { runId: "run-1", sessionId: "session-1" });
  const c2 = dup.bridge.observeDshNotification(result(), { runId: "run-1", sessionId: "session-1" });
  const c3 = dup.bridge.observeDshNotification(result("call-1", true), { runId: "run-1", sessionId: "session-1" });
  assert.deepEqual([s1, s2, c1, c2, c3].map((events) => events.length), [1, 0, 1, 0, 0]);
  assert.deepEqual(dup.diagnostics.map((d) => d.code), [
    "TOOL_EXECUTION_START_DUPLICATE_OR_TERMINAL",
    "DSH_TOOL_RESULT_DUPLICATE_OR_CONFLICT",
    "DSH_TOOL_RESULT_DUPLICATE_OR_CONFLICT",
  ]);

  // Fails closed without verified start & diagnoses anomalies
  const closed = bridgeWithDiagnostics();
  closed.bridge.observeDshNotification(requested(), { runId: "run-1", sessionId: "session-1" });
  assert.deepEqual(closed.bridge.observeDshNotification(result(), { runId: "run-1", sessionId: "session-1" }), []);
  assert.equal(closed.diagnostics[0].code, "TOOL_RESULT_WITHOUT_EXECUTION_START");

  const diag = bridgeWithDiagnostics();
  diag.bridge.observeDshNotification(requested(), { runId: "run-1", sessionId: "session-1" });
  diag.bridge.observeDshNotification(requested(), { runId: "run-1", sessionId: "session-1" });
  diag.bridge.observeDshNotification(result("unknown"), { runId: "run-1", sessionId: "session-1" });
  diag.bridge.observeToolExecutionStarted({ runId: "run-1", sessionId: "session-1", toolCallId: "missing", toolName: "read" });
  assert.deepEqual(diag.diagnostics.map((d) => d.code), [
    "DSH_TOOL_REQUEST_DUPLICATE",
    "TOOL_RESULT_WITHOUT_REQUEST",
    "TOOL_EXECUTION_START_WITHOUT_REQUEST",
  ]);

  // Cleans incomplete state on run end
  for (const outcome of ["run.completed", "run.failed", "run.cancelled"]) {
    const endCheck = bridgeWithDiagnostics();
    endCheck.bridge.observeDshNotification(requested(), { runId: "run-1", sessionId: "session-1" });
    endCheck.bridge.endRun({ runId: "run-1", sessionId: "session-1", outcome });
    endCheck.bridge.beginRun({ runId: "run-1", sessionId: "session-1" });
    assert.equal(endCheck.diagnostics.at(-1).code, "TOOL_LIFECYCLE_INCOMPLETE_AT_RUN_END");
  }

  // Isolates sessions and handles diagnostic sink failures
  const isoDiags = [];
  const iso = new ToolExecutionBridge({ now: NOW, metadataFor: (name) => metadata(name), onDiagnostic: (event) => isoDiags.push(event) });
  iso.beginRun({ runId: "run-a", sessionId: "session-a" });
  iso.beginRun({ runId: "run-b", sessionId: "session-b" });
  iso.observeDshNotification(requested("call-a", "read"), { runId: "run-a", sessionId: "session-a" });
  iso.observeDshNotification(requested("call-b", "read"), { runId: "run-b", sessionId: "session-b" });
  assert.deepEqual(iso.observeDshNotification(result("call-a"), { runId: "run-b", sessionId: "session-b" }), []);
  assert.deepEqual(iso.observeToolExecutionStarted({ runId: "run-a", sessionId: "session-b", toolCallId: "call-a", toolName: "read" }), []);
  assert.equal(isoDiags.at(-1).code, "TOOL_EXECUTION_START_UNKNOWN_RUN");

  const faulty = new ToolExecutionBridge({
    now: NOW,
    metadataFor: () => undefined,
    onDiagnostic: () => { throw new Error("diagnostic sink failed"); },
  });
  faulty.beginRun({ runId: "run-1", sessionId: "session-1" });
  assert.doesNotThrow(() => {
    faulty.observeDshNotification(notification("future/event", {}), { runId: "run-1", sessionId: "session-1" });
    faulty.observeDshNotification(requested(), { runId: "run-1", sessionId: "session-1" });
    faulty.observeToolExecutionStarted({ runId: "run-1", sessionId: "session-1", toolCallId: "call-1", toolName: "read" });
  });
});

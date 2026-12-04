import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRuntimeReadiness, WorkspaceRuntimeRegistry } from "../src/agent/runtime.mjs";
import { AgentSessionController } from "../src/agent/session-controller.mjs";
import { SessionMetadataStore } from "../src/agent/session-metadata-store.mjs";
import { WorkspaceManager } from "../src/agent/workspace/workspace-manager.mjs";
import { createDefaultCapabilityResolver } from "../src/agent/tools.mjs";

test("workspace runtime registry single-flights per workspace and isolates keys", async () => {
  const created = [];
  const registry = new WorkspaceRuntimeRegistry({ createManager: async (workspace) => { const manager = { workspaceId: workspace.id, async ensureReady() {}, async dispose() {} }; created.push(manager); return manager; } });
  const a = { id: "snn-workspace-a" }; const b = { id: "snn-workspace-b" };
  const [a1, a2, b1] = await Promise.all([registry.getOrCreate(a), registry.getOrCreate(a), registry.getOrCreate(b)]);
  assert.equal(a1, a2); assert.notEqual(a1, b1); assert.equal(created.length, 2);
});

test("failed workspace creation is removed so a later call can recover", async () => {
  let attempts = 0;
  const registry = new WorkspaceRuntimeRegistry({ createManager: async () => { attempts += 1; if (attempts === 1) throw new Error("start failed"); return { async ensureReady() {}, async dispose() {} }; } });
  await assert.rejects(() => registry.getOrCreate({ id: "snn-workspace-a" }), /start failed/);
  await registry.getOrCreate({ id: "snn-workspace-a" });
  assert.equal(attempts, 2);
});

test("a failed workspace startup does not affect another workspace", async () => {
  const registry = new WorkspaceRuntimeRegistry({
    createManager: async (workspace) => {
      if (workspace.id === "snn-workspace-a") throw new Error("workspace A failed");
      return { workspaceId: workspace.id, async ensureReady() {}, async dispose() {} };
    },
  });
  const [failed, ready] = await Promise.allSettled([
    registry.getOrCreate({ id: "snn-workspace-a" }),
    registry.getOrCreate({ id: "snn-workspace-b" }),
  ]);
  assert.equal(failed.status, "rejected");
  assert.equal(ready.status, "fulfilled");
  assert.equal(ready.value.workspaceId, "snn-workspace-b");
  assert.equal(registry.get("snn-workspace-a"), undefined);
});

test("disposeAll attempts every workspace even when one disposal fails", async () => {
  const disposed = [];
  const registry = new WorkspaceRuntimeRegistry({
    createManager: async (workspace) => ({
      async ensureReady() {},
      async dispose() {
        disposed.push(workspace.id);
        if (workspace.id === "snn-workspace-a") throw new Error("A disposal failed");
      },
    }),
  });
  await Promise.all([
    registry.getOrCreate({ id: "snn-workspace-a" }),
    registry.getOrCreate({ id: "snn-workspace-b" }),
    registry.getOrCreate({ id: "snn-workspace-c" }),
  ]);
  await assert.rejects(() => registry.disposeAll(), /A disposal failed/);
  assert.deepEqual(disposed.sort(), ["snn-workspace-a", "snn-workspace-b", "snn-workspace-c"]);
  assert.equal(registry.get("snn-workspace-a"), undefined);
  assert.equal(registry.get("snn-workspace-b"), undefined);
  assert.equal(registry.get("snn-workspace-c"), undefined);
});

test("sessions route to their bound workspace manager and cancel through its owner", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-workspace-routing-"));
  const aRoot = await mkdtemp(join(tmpdir(), "snn-workspace-routing-a-"));
  const bRoot = await mkdtemp(join(tmpdir(), "snn-workspace-routing-b-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); await rm(aRoot, { recursive: true, force: true }); await rm(bRoot, { recursive: true, force: true }); });
  const workspaces = new WorkspaceManager();
  const workspaceA = await workspaces.register(aRoot, { id: "snn-workspace-routing-a" });
  const workspaceB = await workspaces.register(bRoot, { id: "snn-workspace-routing-b" });
  const created = [];
  const registry = new WorkspaceRuntimeRegistry({
    createManager: async (workspace) => {
      const calls = [];
      const runtime = {
        async createSession(input) { calls.push(["create", input]); },
        sendMessage({ sessionId }) {
          const runId = `snn-run-${workspace.id}-00000000`;
          calls.push(["run", sessionId, runId]);
          return { runId, events: (async function* () {})() };
        },
        async abort(input) { calls.push(["abort", input]); },
      };
      const manager = { workspaceId: workspace.id, calls, async ensureReady() { return runtime; }, async dispose() {} };
      created.push(manager);
      return manager;
    },
  });
  const controller = new AgentSessionController({
    manager: { async ensureReady() { throw new Error("global manager must not be used"); } },
    capabilityResolver: createDefaultCapabilityResolver(),
    workspace: workspaceA,
    workspaceManager: workspaces,
    metadataStore: new SessionMetadataStore(root),
    runtimeRegistry: registry,
  });

  const a1 = await controller.createSession({ workspaceId: workspaceA.id });
  const a2 = await controller.createSession({ workspaceId: workspaceA.id });
  const b1 = await controller.createSession({ workspaceId: workspaceB.id });
  assert.equal(created.length, 2, "one manager per workspace");
  const managerA = created.find((manager) => manager.workspaceId === workspaceA.id);
  const managerB = created.find((manager) => manager.workspaceId === workspaceB.id);
  assert.equal(managerA.calls.filter(([kind]) => kind === "create").length, 2);
  assert.equal(managerB.calls.filter(([kind]) => kind === "create").length, 1);

  const run = await controller.startRun(b1.sessionId, "read the workspace");
  await controller.cancel(b1.sessionId, run.runId);
  assert.equal(managerA.calls.some(([kind]) => kind === "abort"), false);
  assert.deepEqual(managerB.calls.find(([kind]) => kind === "abort"), ["abort", { sessionId: b1.sessionId, runId: run.runId }]);
  assert.equal(controller.activeRunId(a1.sessionId), undefined);
  assert.equal(controller.activeRunId(a2.sessionId), undefined);
});

test("runtime readiness lifecycle, fail-closed toolsReady, and verification records", async () => {
  const disabled = new AgentRuntimeReadiness({ configured: false });
  assert.deepEqual(disabled.snapshot(), {
    configured: false,
    state: "disabled",
    runtimeReady: false,
    toolsReady: false,
    toolsReadyReason: "agent not configured",
    modelToolCallingVerified: "unknown",
    modelToolCalling: null,
  });
  await disabled.warm();

  let state = "STOPPED";
  let resolveStartup;
  const readiness = new AgentRuntimeReadiness({
    configured: true,
    runtimeState: () => state,
    ensureRuntime: () => new Promise((resolve) => { resolveStartup = () => { state = "READY"; resolve(); }; }),
  });
  assert.equal(readiness.snapshot().state, "pending");
  const warm = readiness.warm();
  assert.equal(readiness.snapshot().state, "starting");
  await Promise.resolve();
  resolveStartup();
  await warm;
  assert.deepEqual(readiness.snapshot(), {
    configured: true,
    state: "ready",
    runtimeReady: true,
    toolsReady: "unknown",
    toolsReadyReason: "no capability resolver wired",
    modelToolCallingVerified: "unknown",
    modelToolCalling: null,
  });

  // Startup & runtime failure fail-closed
  let failState = "STOPPED";
  const startupFailure = new AgentRuntimeReadiness({
    configured: true,
    runtimeState: () => failState,
    ensureRuntime: async () => { throw Object.assign(new Error("startup failed"), { code: "DSH_START_FAILED" }); },
  });
  await assert.rejects(startupFailure.warm(), /startup failed/);
  assert.equal(startupFailure.snapshot().state, "failed");

  failState = "READY";
  const runtimeFailure = new AgentRuntimeReadiness({ configured: true, runtimeState: () => failState, ensureRuntime: async () => {} });
  assert.equal(runtimeFailure.snapshot().toolsReady, "unknown");
  failState = "FAILED";
  assert.equal(runtimeFailure.snapshot().runtimeReady, false);
  assert.equal(runtimeFailure.snapshot().state, "failed");
  assert.equal(runtimeFailure.snapshot().toolsReady, false);
  assert.equal(runtimeFailure.snapshot().toolsReadyReason, "runtime failed to start");

  // toolsReady true when READY and capability resolves, false with resolver error code on failure
  const readyTools = new AgentRuntimeReadiness({
    configured: true,
    runtimeState: () => "READY",
    ensureRuntime: async () => {},
    resolveTools: () => ["read", "edit", "workspace.list", "workspace.word.patch"],
  });
  assert.equal(readyTools.snapshot().toolsReady, true);
  assert.match(readyTools.snapshot().toolsReadyReason, /4 public tools available/);

  const badTools = new AgentRuntimeReadiness({
    configured: true,
    runtimeState: () => "READY",
    ensureRuntime: async () => {},
    resolveTools: () => { throw Object.assign(new Error("Skill capability is unavailable"), { code: "SNN_SKILL_CAPABILITY_UNAVAILABLE" }); },
  });
  assert.equal(badTools.snapshot().toolsReady, false);
  assert.equal(badTools.snapshot().toolsReadyReason, "SNN_SKILL_CAPABILITY_UNAVAILABLE");

  // modelToolCallingVerified
  assert.equal(readyTools.snapshot().modelToolCallingVerified, "unknown");
  assert.equal(readyTools.snapshot().modelToolCalling, null);
  assert.throws(() => readyTools.recordToolCallVerification({ model: "", tool: "read" }), /model is required/);
  assert.throws(() => readyTools.recordToolCallVerification({ model: "qwen", tool: "" }), /tool is required/);
  const verified = readyTools.recordToolCallVerification({ model: "Qwen3.8-27B", tool: "workspace.list", at: "2026-09-14T00:00:00.000Z" });
  assert.equal(verified.modelToolCallingVerified, "verified");
  assert.deepEqual(verified.modelToolCalling, { lastVerifiedAt: "2026-09-14T00:00:00.000Z", model: "Qwen3.8-27B", tool: "workspace.list" });
  assert.deepEqual(Object.keys(verified.modelToolCalling).sort(), ["lastVerifiedAt", "model", "tool"]);
});

import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DshClient } from "./dsh-client.mjs";
import { adaptDshNotification } from "./event-adapter.mjs";
import { createSnnAgentEvent, SnnAgentRuntime } from "./contract.mjs";
import { builtInToolMetadataFor, ToolExecutionBridge } from "./tools.mjs";
import { DEFAULT_DOCUMENT_LIMITS } from "./documents/limits.mjs";
import { FILE_LIMITS } from "./documents/file-limits.mjs";

/** SNN-owned Agent Runtime implementation over the private DSH client. */
export class DshRuntimeAdapter extends SnnAgentRuntime {
  #client;
  #now;
  #activeRuns = new Map();
  #activeSessionRuns = new Map();
  #toolBridge;
  #onDiagnostic;
  #disposed = false;
  #disposeTask;
  #failureListeners = new Set();

  /** @param {{ client: object, now?: () => string, metadataFor?: (toolName: string) => Record<string, unknown> | undefined, onDiagnostic?: (diagnostic: Readonly<Record<string, unknown>>) => void, toolBridge?: ToolExecutionBridge }} options */
  constructor({ client, now = () => new Date().toISOString(), metadataFor, onDiagnostic = () => {}, toolBridge } = {}) {
    super();
    if (!client) throw new TypeError("client is required");
    if (typeof onDiagnostic !== "function") throw new TypeError("onDiagnostic must be a function");
    this.#client = client;
    this.#now = now;
    this.#onDiagnostic = onDiagnostic;
    this.#toolBridge = toolBridge ?? new ToolExecutionBridge({ metadataFor, now, onDiagnostic });
  }

  createSession(options) {
    this.#assertActive();
    return this.#client.createSession(options);
  }

  hasSession(sessionId) {
    return typeof this.#client.hasSession === "function" ? this.#client.hasSession(sessionId) : false;
  }

  resumeSession(options) {
    this.#assertActive();
    return this.#client.resumeSession(options);
  }

  /**
   * Start one message and return its identity plus an async SNN event stream.
   * @param {{ sessionId: string, content: string | unknown[], toolPolicy?: Record<string, unknown> }} input
   */
  sendMessage({ sessionId, content, toolPolicy }) {
    this.#assertActive();
    if (typeof sessionId !== "string" || sessionId.length === 0) throw new TypeError("sessionId must be a non-empty string");
    if (typeof content !== "string" && !Array.isArray(content)) {
      throw new TypeError("content must be text or content blocks");
    }
    const existingRunId = this.#activeSessionRuns.get(sessionId);
    if (existingRunId) throw new Error(`Agent session already has an active run: ${existingRunId}`);
    const runId = `snn-run-${randomUUID()}`;
    const stream = new AsyncEventStream();
    this.#activeRuns.set(runId, { sessionId, stream, terminal: undefined, cancelRequested: false });
    this.#activeSessionRuns.set(sessionId, runId);
    this.#toolBridge.beginRun({ runId, sessionId });
    stream.push(createSnnAgentEvent({
      type: "run.started",
      runId,
      sessionId,
      timestamp: this.#now(),
    }));

    const contentBlocks = typeof content === "string" ? [{ type: "text", text: content }] : content;
    void Promise.resolve().then(() => this.#client.sendMessage({
      sessionId,
      contentBlocks,
      toolPolicy,
      onNotification: (notification) => {
        for (const toolEvent of this.#toolBridge.observeDshNotification(notification, { runId, sessionId })) {
          stream.push(toolEvent);
        }
        const event = adaptDshNotification(notification, { runId, sessionId, now: this.#now }, { onDiagnostic: this.#onDiagnostic });
        if (event) this.#publishRunEvent(runId, sessionId, stream, event);
      },
    })).then(
      () => {
        this.#publishTerminalFallback(runId, sessionId, stream);
        stream.close();
      },
      (error) => {
        if (isRuntimeTransportFailure(error)) this.#notifyFailure(error);
        this.#publishRunEvent(runId, sessionId, stream, createSnnAgentEvent({
          type: "run.failed",
          runId,
          sessionId,
          timestamp: this.#now(),
          error: normalizeRuntimeError(error),
        }));
        stream.fail(error instanceof Error ? error : new Error(String(error)));
      },
    ).finally(() => {
      this.#toolBridge.endRun({ runId, sessionId, outcome: "run.closed" });
      this.#activeRuns.delete(runId);
      this.#activeSessionRuns.delete(sessionId);
    });

    return { runId, events: stream };
  }

  /** Request cancellation through the client capability. */
  abort({ sessionId, runId }) {
    this.#assertActive();
    const active = this.#activeRuns.get(runId);
    if (!active || active.sessionId !== sessionId) throw new Error(`Agent run is not active: ${runId}`);
    active.cancelRequested = true;
    return this.#client.abort({ sessionId, runId });
  }

  onFailure(listener) {
    if (typeof listener !== "function") throw new TypeError("failure listener must be a function");
    this.#failureListeners.add(listener);
    return () => this.#failureListeners.delete(listener);
  }

  /** Dispose the complete internal runtime. */
  dispose() {
    this.#disposeTask ??= (() => {
      this.#disposed = true;
      this.#toolBridge.dispose();
      return Promise.resolve(this.#client.dispose());
    })();
    return this.#disposeTask;
  }

  #assertActive() {
    if (this.#disposed) throw new Error("SNN Agent Runtime is disposed");
  }

  #notifyFailure(error) {
    for (const listener of this.#failureListeners) {
      try { listener(error); } catch { /* Failure observers must not alter a run. */ }
    }
  }

  #publishRunEvent(runId, sessionId, stream, event) {
    if (!isRunTerminal(event.type)) {
      stream.push(event);
      return;
    }
    const active = this.#activeRuns.get(runId);
    if (!active || active.terminal !== undefined) {
      try {
        this.#onDiagnostic(Object.freeze({ code: "SNN_RUN_DUPLICATE_TERMINAL", runId, sessionId, terminal: event.type }));
      } catch {
        // Diagnostics are observational and must not alter the run outcome.
      }
      return;
    }
    active.terminal = event.type;
    stream.push(event);
    this.#toolBridge.endRun({ runId, sessionId, outcome: event.type });
  }

  #publishTerminalFallback(runId, sessionId, stream) {
    const active = this.#activeRuns.get(runId);
    if (!active || active.terminal !== undefined) return;
    const type = active.cancelRequested ? "run.cancelled" : "run.completed";
    try {
      this.#onDiagnostic(Object.freeze({ code: "SNN_RUN_TERMINAL_FALLBACK", runId, sessionId, terminal: type }));
    } catch {
      // Diagnostics are observational and must not alter the run outcome.
    }
    this.#publishRunEvent(runId, sessionId, stream, createSnnAgentEvent({
      type,
      runId,
      sessionId,
      timestamp: this.#now(),
    }));
  }
}

/** @param {unknown} type */
function isRunTerminal(type) {
  return type === "run.completed" || type === "run.incomplete" || type === "run.failed" || type === "run.cancelled";
}

class AsyncEventStream {
  #queue = [];
  #waiters = [];
  #closed = false;
  #error;

  push(event) {
    if (this.#closed) return;
    const waiter = this.#waiters.shift();
    if (waiter) waiter.resolve({ value: event, done: false });
    else this.#queue.push(event);
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) waiter.resolve({ value: undefined, done: true });
  }

  fail(error) {
    if (this.#closed) return;
    this.#closed = true;
    this.#error = error;
    for (const waiter of this.#waiters.splice(0)) waiter.reject(error);
  }

  next() {
    const event = this.#queue.shift();
    if (event) return Promise.resolve({ value: event, done: false });
    if (this.#error) return Promise.reject(this.#error);
    if (this.#closed) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve, reject) => this.#waiters.push({ resolve, reject }));
  }

  [Symbol.asyncIterator]() {
    return this;
  }
}

/** @param {unknown} error */
function normalizeRuntimeError(error) {
  return {
    code: typeof error?.code === "string" ? error.code : "DSH_RUNTIME_ERROR",
    message: error instanceof Error ? error.message : String(error),
  };
}

function isRuntimeTransportFailure(error) {
  return ["TRANSPORT_CLOSED", "ECONNRESET", "EPIPE", "DSH_RUNTIME_CLOSED"].includes(error?.code);
}

/** Owns one shared SNN Agent runtime instance. */
export class AgentRuntimeManager {
  #createRuntime;
  #runtime;
  #state = "STOPPED";
  #startTask;
  #disposeTask;
  #error;

  constructor({ createRuntime }) {
    if (typeof createRuntime !== "function") throw new TypeError("createRuntime must be a function");
    this.#createRuntime = createRuntime;
  }

  get state() { return this.#state; }
  get error() { return this.#error; }

  async ensureReady() {
    if (this.#state === "READY") return this.#runtime;
    if (this.#state === "STARTING") return this.#startTask;
    if (this.#state === "STOPPING") throw new Error("Agent runtime is stopping");
    if (this.#state === "STOPPED") this.#disposeTask = undefined;
    if (this.#state === "FAILED") {
      if (this.#runtime) await this.#runtime.dispose().catch(() => {});
      this.#runtime = undefined;
    }
    this.#state = "STARTING";
    this.#error = undefined;
    this.#startTask = Promise.resolve().then(async () => {
      const runtime = await this.#createRuntime();
      if (!runtime || typeof runtime.createSession !== "function" || typeof runtime.sendMessage !== "function"
        || typeof runtime.abort !== "function" || typeof runtime.resumeSession !== "function" || typeof runtime.dispose !== "function") {
        throw Object.assign(new Error("Agent runtime is incompatible"), { code: "AGENT_RUNTIME_INCOMPATIBLE" });
      }
      this.#runtime = runtime;
      if (typeof runtime.onFailure === "function") {
        runtime.onFailure((error) => this.#markFailed(error));
      }
      this.#state = "READY";
      return runtime;
    }).catch((error) => {
      this.#error = error;
      this.#state = "FAILED";
      throw error;
    });
    return this.#startTask;
  }

  dispose() {
    this.#disposeTask ??= (async () => {
      this.#state = "STOPPING";
      try { await this.#startTask?.catch(() => {}); await this.#runtime?.dispose(); }
      finally { this.#runtime = undefined; this.#state = "STOPPED"; }
    })();
    return this.#disposeTask;
  }

  #markFailed(error) {
    if (this.#state === "STOPPING" || this.#state === "STOPPED") return;
    this.#error = error instanceof Error ? error : new Error("Agent runtime failed");
    this.#state = "FAILED";
  }
}

/** Owns one AgentRuntimeManager per server-resolved workspace identity. */
export class WorkspaceRuntimeRegistry {
  #createManager;
  #entries = new Map();

  constructor({ createManager }) {
    if (typeof createManager !== "function") throw new TypeError("createManager must be a function");
    this.#createManager = createManager;
  }

  get(workspaceId) { return this.#entries.get(workspaceId)?.manager; }

  async getOrCreate(workspace) {
    if (!workspace?.id) throw new TypeError("workspace is required");
    const current = this.#entries.get(workspace.id);
    if (current) return current.promise;
    const entry = {};
    entry.promise = Promise.resolve().then(async () => {
      const manager = await this.#createManager(workspace);
      if (!manager || typeof manager.ensureReady !== "function" || typeof manager.dispose !== "function") throw new TypeError("workspace runtime manager is incompatible");
      entry.manager = manager;
      return manager;
    }).catch((error) => {
      if (this.#entries.get(workspace.id) === entry) this.#entries.delete(workspace.id);
      throw error;
    });
    this.#entries.set(workspace.id, entry);
    return entry.promise;
  }

  async dispose(workspaceId) {
    const entry = this.#entries.get(workspaceId);
    if (!entry) return;
    this.#entries.delete(workspaceId);
    const manager = await entry.promise;
    await manager.dispose();
  }

  async disposeAll() {
    const ids = [...this.#entries.keys()];
    const results = await Promise.allSettled(ids.map((id) => this.dispose(id)));
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  }

  get size() { return this.#entries.size; }
  listIds() { return [...this.#entries.keys()]; }
}

/**
 * Reports whether the configured public Agent has completed one real DSH
 * startup, whether its public tool capability actually resolves, and whether a
 * real model tool-call has ever been verified.
 */
export class AgentRuntimeReadiness {
  #configured;
  #ensureRuntime;
  #runtimeState;
  #resolveTools;
  #startupState = "pending";
  #startupTask;
  #toolCallVerification = null;

  constructor({ configured, ensureRuntime, runtimeState, resolveTools }) {
    if (typeof configured !== "boolean") throw new TypeError("configured must be a boolean");
    if (configured && typeof ensureRuntime !== "function") throw new TypeError("ensureRuntime is required when configured");
    if (configured && typeof runtimeState !== "function") throw new TypeError("runtimeState is required when configured");
    if (resolveTools !== undefined && typeof resolveTools !== "function") throw new TypeError("resolveTools must be a function when provided");
    this.#configured = configured;
    this.#ensureRuntime = ensureRuntime;
    this.#runtimeState = runtimeState;
    this.#resolveTools = resolveTools;
  }

  snapshot() {
    if (!this.#configured) return this.#snapshot("disabled", false, { ready: false, reason: "agent not configured" }, false);
    const runtimeState = this.#runtimeState();
    if (runtimeState === "READY") return this.#snapshot("ready", true, this.#deriveToolsReady());
    if (runtimeState === "FAILED" || this.#startupState === "failed") return this.#snapshot("failed", false, { ready: false, reason: "runtime failed to start" });
    return this.#snapshot(this.#startupTask ? "starting" : "pending", false, { ready: "unknown", reason: "runtime not started yet" });
  }

  #deriveToolsReady() {
    if (typeof this.#resolveTools !== "function") return { ready: "unknown", reason: "no capability resolver wired" };
    try {
      const toolIds = this.#resolveTools();
      const count = Array.isArray(toolIds) ? toolIds.length : 0;
      if (count === 0) return { ready: false, reason: "capability resolved zero tools" };
      return { ready: true, reason: `capability resolution ok; ${count} public tools available` };
    } catch (error) {
      return { ready: false, reason: error?.code ?? "capability resolution failed" };
    }
  }

  #snapshot(state, runtimeReady, tools, configured = true) {
    return Object.freeze({
      configured,
      state,
      runtimeReady,
      toolsReady: tools.ready,
      toolsReadyReason: tools.reason,
      modelToolCallingVerified: this.#toolCallVerification ? "verified" : "unknown",
      modelToolCalling: this.#toolCallVerification,
    });
  }

  recordToolCallVerification({ model, tool, at } = {}) {
    if (typeof model !== "string" || model.length === 0) throw new TypeError("model is required");
    if (typeof tool !== "string" || tool.length === 0) throw new TypeError("tool is required");
    const lastVerifiedAt = typeof at === "string" && at.length > 0 ? at : new Date().toISOString();
    this.#toolCallVerification = Object.freeze({ lastVerifiedAt, model, tool });
    return this.snapshot();
  }

  warm() {
    if (!this.#configured) return Promise.resolve(this.snapshot());
    this.#startupTask ??= Promise.resolve()
      .then(() => this.#ensureRuntime())
      .then(() => {
        this.#startupState = "ready";
        return this.snapshot();
      })
      .catch((error) => {
        this.#startupState = "failed";
        throw error;
      });
    return this.#startupTask;
  }
}

/** Build the server-owned bridge from configured values to the official SDK. */
export async function createConfiguredAgentRuntime(agentConfig) {
  const sdk = await import(pathToFileURL(agentConfig.sdkPath).href);
  if (typeof sdk.DeepSeekHarness !== "function") {
    throw Object.assign(new Error("Configured DSH SDK does not export DeepSeekHarness"), { code: "AGENT_RUNTIME_INCOMPATIBLE" });
  }
  const bridge = await createWorkspaceBridgeConfig(agentConfig);
  const client = new DshClient({
    createHarness: (options) => new sdk.DeepSeekHarness(options),
    harnessOptions: {
      launch: {
        command: agentConfig.runtimeExecutable,
        args: [...agentConfig.runtimeArguments, bridge.configPath],
        cwd: agentConfig.runtimeCwd,
        env: { ...agentConfig.environment, SNN_DSH_PLUGIN_RESOLVE_FROM: agentConfig.toolHostPath, DSH_CORDIS_CONFIG: bridge.configPath },
        requestTimeoutMs: agentConfig.requestTimeoutMs,
        shutdownTimeoutMs: agentConfig.shutdownTimeoutMs,
      },
      cwd: agentConfig.runtimeCwd,
      provider: agentConfig.provider,
      model: agentConfig.model,
    },
    onInternalDiagnostic: agentConfig.onInternalDiagnostic,
    onDispose: bridge.dispose,
  });
  return new DshRuntimeAdapter({ client, metadataFor: builtInToolMetadataFor });
}

async function createWorkspaceBridgeConfig(agentConfig) {
  const directory = await mkdtemp(join(tmpdir(), "snn-agent-cordis-"));
  const pluginPath = fileURLToPath(new URL("./workspace/dsh-workspace-read-plugin.mjs", import.meta.url));
  const filesystemPluginPath = fileURLToPath(new URL("./workspace/dsh-workspace-fs-plugin.mjs", import.meta.url));
  const spreadsheetPluginPath = fileURLToPath(new URL("./workspace/dsh-workspace-spreadsheet-plugin.mjs", import.meta.url));
  const wordPluginPath = fileURLToPath(new URL("./workspace/dsh-workspace-word-plugin.mjs", import.meta.url));
  const labPluginPath = fileURLToPath(new URL("./workspace/dsh-snn-lab-plugin.mjs", import.meta.url));
  const configPath = join(directory, "cordis.yml");
  const quoted = (value) => JSON.stringify(value);
  const documentLimits = JSON.stringify(agentConfig.documentLimits ?? DEFAULT_DOCUMENT_LIMITS);
  await writeFile(configPath, [
    "- id: base",
    "  name: cordis:include",
    "  config:",
    `    path: ${quoted(pathToFileURL(agentConfig.cordisConfig).href)}`,
    "    patches:",
    "      - id: fs-local",
    "        disabled: true",
    "      - id: fs-sandbox",
    "        disabled: true",
    "      - id: tool-fs",
    "        disabled: false",
    "      - id: sandbox-policy",
    "        config:",
    "          mode: read-only",
    "      - insert:",
    "          - id: fs-observation-policy",
    "            name: '@deepseek-ai/dsh-fs-observation-policy'",
    "          - id: snn-workspace-fs",
    `            name: ${quoted(pathToFileURL(filesystemPluginPath).href)}`,
    "            config:",
    `              workspaceRoot: ${quoted(agentConfig.runtimeCwd)}`,
    `              maxEditableBytes: ${FILE_LIMITS.agentTextEditableBytes}`,
    "          - id: snn-workspace-read",
    `            name: ${quoted(pathToFileURL(pluginPath).href)}`,
    "            config:",
    `              workspaceRoot: ${quoted(agentConfig.runtimeCwd)}`,
    `              documentLimits: ${documentLimits}`,
    `              fetchAllowPrivate: ${agentConfig.fetchAllowPrivateNetworks === true}`,
    "          - id: snn-workspace-spreadsheet",
    `            name: ${quoted(pathToFileURL(spreadsheetPluginPath).href)}`,
    "            config:",
    `              workspaceRoot: ${quoted(agentConfig.runtimeCwd)}`,
    "          - id: snn-workspace-word",
    `            name: ${quoted(pathToFileURL(wordPluginPath).href)}`,
    "            config:",
    `              workspaceRoot: ${quoted(agentConfig.runtimeCwd)}`,
    "          - id: snn-workspace-lab",
    `            name: ${quoted(pathToFileURL(labPluginPath).href)}`,
    "            config:",
    `              workspaceRoot: ${quoted(agentConfig.runtimeCwd)}`,
    "",
  ].join("\n"), "utf8");
  return { configPath, dispose: () => rm(directory, { recursive: true, force: true }).catch(() => {}) };
}

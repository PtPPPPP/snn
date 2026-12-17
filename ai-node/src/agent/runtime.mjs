import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  builtInToolMetadataFor,
  defineToolMetadata,
  projectDefaultToolPolicy,
} from "./tools.mjs";
import { DEFAULT_DOCUMENT_LIMITS } from "./documents/limits.mjs";
import { FILE_LIMITS } from "./documents/file-limits.mjs";

/** Stable event names owned by SNN AI. */
export const SNN_AGENT_EVENT_TYPES = Object.freeze([
  "run.started",
  "reasoning.started",
  "reasoning.delta",
  "reasoning.completed",
  "message.started",
  "message.delta",
  "message.completed",
  "tool.started",
  "tool.completed",
  "tool.failed",
  "approval.required",
  "run.completed",
  "run.incomplete",
  "run.failed",
  "run.cancelled",
]);

const EVENT_TYPE_SET = new Set(SNN_AGENT_EVENT_TYPES);
const KNOWN_NOTIFICATION_METHODS = new Set([
  "session.status",
  "subagent.started",
  "subagent.finished",
  "tool.execution.started",
]);
const IGNORED_SESSION_EVENTS = new Set([
  "approval/decided",
  "agent/inbox/spliced",
  "request/context",
  "request/header",
  "session/end-seed",
  "step/end",
  "step/start",
  "tool/call",
  "tool/result",
  "turn/start",
  "user/message",
]);

/** A requested session is not owned by the current DSH runtime process. */
export class AgentSessionNotFoundError extends Error {
  constructor(sessionId) {
    super(`Agent session is not available in the current runtime: ${sessionId}`);
    this.name = "AgentSessionNotFoundError";
    this.code = "AGENT_SESSION_NOT_FOUND";
  }
}

export function createSnnAgentEvent(input) {
  if (!EVENT_TYPE_SET.has(input.type)) {
    throw new TypeError(`Unknown SNN Agent event type: ${String(input.type)}`);
  }
  requireNonEmptyString(input.runId, "runId");
  requireNonEmptyString(input.sessionId, "sessionId");
  requireNonEmptyString(input.timestamp, "timestamp");
  if (input.toolCallId !== undefined) requireNonEmptyString(input.toolCallId, "toolCallId");
  if (input.error !== undefined) {
    requireNonEmptyString(input.error.code, "error.code");
    requireNonEmptyString(input.error.message, "error.message");
  }
  return Object.freeze({
    type: input.type,
    runId: input.runId,
    sessionId: input.sessionId,
    timestamp: input.timestamp,
    ...(input.toolCallId === undefined ? {} : { toolCallId: input.toolCallId }),
    ...(input.payload === undefined ? {} : { payload: Object.freeze({ ...input.payload }) }),
    ...(input.error === undefined ? {} : { error: Object.freeze({ ...input.error }) }),
  });
}

function requireNonEmptyString(value, name) {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${name} must be a non-empty string`);
  }
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emitDiagnostic(sink, payload) {
  try {
    sink(Object.freeze(payload));
  } catch {
    // Diagnostics are observational and must not alter runtime execution.
  }
}

/** Private wrapper around the official `@deepseek-ai/dsh-sdk-client` API. */
export class DshClient {
  #createHarness;
  #harnessOptions;
  #harness;
  #startTask;
  #sessions = new Map();
  #disposeTask;
  #onInternalDiagnostic;
  #onDispose;

  constructor({ createHarness, harnessOptions, onInternalDiagnostic = () => {}, onDispose = () => {} }) {
    if (typeof createHarness !== "function") throw new TypeError("createHarness must be a function");
    if (typeof onInternalDiagnostic !== "function") throw new TypeError("onInternalDiagnostic must be a function");
    if (typeof onDispose !== "function") throw new TypeError("onDispose must be a function");
    this.#createHarness = createHarness;
    this.#harnessOptions = { ...harnessOptions };
    this.#onInternalDiagnostic = onInternalDiagnostic;
    this.#onDispose = onDispose;
  }

  start() {
    if (this.#disposeTask) throw new Error("DSH client is disposed");
    this.#startTask ??= (async () => {
      this.#harness = this.#createHarness(this.#harnessOptions);
      if (typeof this.#harness?.start !== "function") throw new TypeError("Official DSH harness must provide start()");
      await this.#harness.start();
    })().catch((error) => { this.#diagnose("DSH_START_FAILED", error); throw error; });
    return this.#startTask;
  }

  async createSession({ sessionId = `snn-session-${randomUUID()}`, toolPolicy } = {}) {
    await this.start();
    requireNonEmptyString(sessionId, "sessionId");
    if (this.#sessions.has(sessionId)) throw new Error(`Agent session already exists: ${sessionId}`);
    this.#sessions.set(sessionId, toolPolicy);
    return { sessionId };
  }

  hasSession(sessionId) {
    return typeof sessionId === "string" && this.#sessions.has(sessionId);
  }

  async resumeSession({ sessionId, toolPolicy }) {
    await this.start();
    requireNonEmptyString(sessionId, "sessionId");
    if (!this.#sessions.has(sessionId)) {
      try {
        await this.#harness.resumeSession(sessionId, toolPolicy);
      } catch (error) {
        this.#diagnose("DSH_RESUME_FAILED", error);
        if (error?.code === "SESSION_NOT_FOUND" || error?.code === "session-not-found" ||
          (error?.name === "JsonRpcResponseError" && error.code === -32603 && error.message === `session "${sessionId}" not found`)) {
          throw new AgentSessionNotFoundError(sessionId);
        }
        throw error;
      }
      this.#sessions.set(sessionId, toolPolicy);
    }
    return { sessionId };
  }

  async sendMessage({ sessionId, contentBlocks, toolPolicy, onNotification }) {
    await this.start();
    requireNonEmptyString(sessionId, "sessionId");
    if (!Array.isArray(contentBlocks)) throw new TypeError("contentBlocks must be an array");
    if (!this.#sessions.has(sessionId)) throw new AgentSessionNotFoundError(sessionId);
    const session = this.#harness.session(sessionId);
    const effectiveToolPolicy = toolPolicy ?? this.#sessions.get(sessionId);
    return session.run(contentBlocks, { onNotification, toolPolicy: effectiveToolPolicy });
  }

  async abort({ sessionId }) {
    requireNonEmptyString(sessionId, "sessionId");
    if (!this.#sessions.has(sessionId)) throw new AgentSessionNotFoundError(sessionId);
    return this.#harness.session(sessionId).cancel();
  }

  dispose() {
    this.#disposeTask ??= (async () => {
      if (this.#startTask) await this.#startTask.catch(() => {});
      try { if (this.#harness?.close) await this.#harness.close(); }
      finally { this.#sessions.clear(); await this.#onDispose(); }
    })();
    return this.#disposeTask;
  }

  #diagnose(stage, error) {
    emitDiagnostic(this.#onInternalDiagnostic, {
      stage,
      name: typeof error?.name === "string" ? error.name : typeof error,
      ...(typeof error?.code === "string" || typeof error?.code === "number" ? { code: error.code } : {}),
      ...(isRecord(error?.data) ? { dataKeys: Object.freeze(Object.keys(error.data).sort()) } : {}),
      ...(typeof error?.message === "string" ? { message: error.message } : {}),
    });
  }
}

/** Translate one official DSH notification into zero or one stable SNN event. */
export function adaptDshNotification(notification, context, { onDiagnostic = () => {} } = {}) {
  if (notification?.method !== "session.event" || !isRecord(notification.params)) {
    if (typeof notification?.method === "string" && !KNOWN_NOTIFICATION_METHODS.has(notification.method)) {
      emitDiagnostic(onDiagnostic, { code: "DSH_NOTIFICATION_UNKNOWN", ...context });
    }
    return null;
  }
  if (notification.params.sessionId !== context.sessionId) return null;
  return adaptSessionEvent(notification.params.event, context, onDiagnostic);
}

function adaptSessionEvent(nativeEvent, context, onDiagnostic) {
  if (!isRecord(nativeEvent) || typeof nativeEvent.type !== "string" || !isRecord(nativeEvent.data)) {
    emitDiagnostic(onDiagnostic, { code: "DSH_SESSION_EVENT_INVALID", ...context });
    return null;
  }
  const base = {
    runId: context.runId,
    sessionId: context.sessionId,
    timestamp: (context.now ?? (() => new Date().toISOString()))(),
  };
  const data = nativeEvent.data;

  switch (nativeEvent.type) {
    case "assistant/chunk":
      return adaptAssistantChunk(data.chunk, base);
    case "assistant/message":
      return createSnnAgentEvent({
        ...base,
        type: "message.completed",
        payload: { content: isRecord(data.message) && Array.isArray(data.message.content) ? data.message.content : [] },
      });
    case "approval/asked":
      if (typeof data.toolName !== "string") return null;
      return createSnnAgentEvent({
        ...base,
        type: "approval.required",
        ...(typeof data.callId === "string" ? { toolCallId: data.callId } : {}),
        payload: {
          toolName: data.toolName,
          ...(typeof data.reason === "string" ? { reason: data.reason } : {}),
        },
      });
    case "turn/end":
      return adaptTurnEnd(data.reason, base);
    default:
      if (!IGNORED_SESSION_EVENTS.has(nativeEvent.type)) {
        emitDiagnostic(onDiagnostic, { code: "DSH_SESSION_EVENT_UNKNOWN", ...context, dshEventType: nativeEvent.type });
      }
      return null;
  }
}

function adaptAssistantChunk(chunk, base) {
  if (!isRecord(chunk) || typeof chunk.type !== "string") return null;
  switch (chunk.type) {
    case "block-start":
      if (chunk.blockType === "reasoning") return createSnnAgentEvent({ ...base, type: "reasoning.started" });
      if (chunk.blockType === "text") return createSnnAgentEvent({ ...base, type: "message.started" });
      return null;
    case "reasoning-delta":
      return typeof chunk.text === "string"
        ? createSnnAgentEvent({ ...base, type: "reasoning.delta", payload: { text: chunk.text } })
        : null;
    case "text-delta":
      return typeof chunk.text === "string"
        ? createSnnAgentEvent({ ...base, type: "message.delta", payload: { text: chunk.text } })
        : null;
    case "block-end":
      return isRecord(chunk.block) && chunk.block.type === "reasoning"
        ? createSnnAgentEvent({ ...base, type: "reasoning.completed" })
        : null;
    default:
      return null;
  }
}

function adaptTurnEnd(reason, base) {
  if (!isRecord(reason) || typeof reason.kind !== "string") {
    return createSnnAgentEvent({ ...base, type: "run.failed", error: { code: "DSH_INVALID_TURN_END", message: "DSH turn ended without a valid reason" } });
  }
  if (reason.kind === "completed") {
    return createSnnAgentEvent({ ...base, type: "run.completed", payload: { outcome: reason.kind } });
  }
  if (reason.kind === "max-tokens") {
    // Generation ceiling is partial work, never green completion or infra failure.
    return createSnnAgentEvent({ ...base, type: "run.incomplete", payload: { reason: "max_tokens" } });
  }
  if (reason.kind === "aborted") {
    return createSnnAgentEvent({ ...base, type: "run.cancelled" });
  }
  const fallbackCode = `DSH_TURN_${reason.kind.toUpperCase().replaceAll("-", "_")}`;
  const err = isRecord(reason.error)
    ? {
        code: typeof reason.error.code === "string" ? reason.error.code : fallbackCode,
        message: typeof reason.error.message === "string"
          ? reason.error.message
          : typeof reason.error.name === "string" ? reason.error.name : fallbackCode,
      }
    : { code: fallbackCode, message: fallbackCode };
  return createSnnAgentEvent({ ...base, type: "run.failed", error: err });
}

/** Correlates DSH tool facts to a single SNN run without owning tool execution. */
export class ToolExecutionBridge {
  #runs = new Map();
  #metadataFor;
  #now;
  #onDiagnostic;

  constructor({ metadataFor = () => undefined, now = () => new Date().toISOString(), onDiagnostic = () => {} } = {}) {
    if (typeof metadataFor !== "function") throw new TypeError("metadataFor must be a function");
    if (typeof onDiagnostic !== "function") throw new TypeError("onDiagnostic must be a function");
    this.#metadataFor = metadataFor;
    this.#now = now;
    this.#onDiagnostic = onDiagnostic;
  }

  beginRun({ runId, sessionId }) {
    if (this.#runs.has(runId)) throw new Error(`Tool bridge run already exists: ${runId}`);
    this.#runs.set(runId, { sessionId, calls: new Map() });
  }

  observeDshNotification(notification, context) {
    if (notification?.method === "tool.execution.started" && isRecord(notification.params)) {
      const params = notification.params;
      if (params.sessionId !== context.sessionId || typeof params.callId !== "string" || typeof params.toolName !== "string") return [];
      return this.observeToolExecutionStarted({
        runId: context.runId,
        sessionId: context.sessionId,
        toolCallId: params.callId,
        toolName: params.toolName,
      });
    }
    if (notification?.method !== "session.event" || !isRecord(notification.params)) return [];
    if (notification.params.sessionId !== context.sessionId || !isRecord(notification.params.event)) return [];
    const event = notification.params.event;
    if (event.type === "tool/call") return this.#observeToolRequested(event.data, context);
    if (event.type === "tool/result") return this.#observeToolResult(event.data, context);
    return [];
  }

  observeToolExecutionStarted({ runId, sessionId, toolCallId, toolName }) {
    const run = this.#runFor(runId, sessionId, toolCallId, "TOOL_EXECUTION_START_UNKNOWN_RUN");
    if (!run) return [];
    const call = run.calls.get(toolCallId);
    if (!call) {
      emitDiagnostic(this.#onDiagnostic, { code: "TOOL_EXECUTION_START_WITHOUT_REQUEST", runId, sessionId, toolCallId });
      return [];
    }
    if (call.name !== toolName) {
      emitDiagnostic(this.#onDiagnostic, { code: "TOOL_EXECUTION_START_NAME_MISMATCH", runId, sessionId, toolCallId });
      return [];
    }
    if (call.state !== "requested") {
      emitDiagnostic(this.#onDiagnostic, { code: "TOOL_EXECUTION_START_DUPLICATE_OR_TERMINAL", runId, sessionId, toolCallId });
      return [];
    }
    call.state = "started";
    return [this.#event("tool.started", runId, sessionId, toolCallId, call)];
  }

  endRun({ runId, sessionId, outcome }) {
    const run = this.#runs.get(runId);
    if (!run) return;
    if (run.sessionId !== sessionId) {
      emitDiagnostic(this.#onDiagnostic, { code: "TOOL_RUN_SESSION_MISMATCH", runId, sessionId });
      return;
    }
    for (const [toolCallId, call] of run.calls) {
      if (call.state !== "completed" && call.state !== "failed") {
        emitDiagnostic(this.#onDiagnostic, { code: "TOOL_LIFECYCLE_INCOMPLETE_AT_RUN_END", runId, sessionId, toolCallId, outcome });
      }
    }
    this.#runs.delete(runId);
  }

  dispose() {
    this.#runs.clear();
  }

  #observeToolRequested(data, { runId, sessionId }) {
    if (!isRecord(data) || typeof data.callId !== "string" || typeof data.name !== "string") {
      emitDiagnostic(this.#onDiagnostic, { code: "DSH_TOOL_REQUEST_INVALID", runId, sessionId });
      return [];
    }
    const run = this.#runFor(runId, sessionId, data.callId, "TOOL_REQUEST_UNKNOWN_RUN");
    if (!run) return [];
    if (run.calls.has(data.callId)) {
      emitDiagnostic(this.#onDiagnostic, { code: "DSH_TOOL_REQUEST_DUPLICATE", runId, sessionId, toolCallId: data.callId });
      return [];
    }
    const metadata = this.#metadata(data.name, runId, sessionId, data.callId);
    run.calls.set(data.callId, { name: data.name, metadata, state: "requested" });
    return [];
  }

  #observeToolResult(data, { runId, sessionId }) {
    const result = readToolResult(data);
    if (!result) {
      emitDiagnostic(this.#onDiagnostic, { code: "DSH_TOOL_RESULT_INVALID", runId, sessionId });
      return [];
    }
    const run = this.#runFor(runId, sessionId, result.toolCallId, "TOOL_RESULT_UNKNOWN_RUN");
    if (!run) return [];
    const call = run.calls.get(result.toolCallId);
    if (!call) {
      emitDiagnostic(this.#onDiagnostic, { code: "TOOL_RESULT_WITHOUT_REQUEST", runId, sessionId, toolCallId: result.toolCallId });
      return [];
    }
    if (call.state === "requested") {
      emitDiagnostic(this.#onDiagnostic, { code: "TOOL_RESULT_WITHOUT_EXECUTION_START", runId, sessionId, toolCallId: result.toolCallId });
      return [];
    }
    if (call.state === "completed" || call.state === "failed") {
      emitDiagnostic(this.#onDiagnostic, { code: "DSH_TOOL_RESULT_DUPLICATE_OR_CONFLICT", runId, sessionId, toolCallId: result.toolCallId });
      return [];
    }
    call.state = result.isError ? "failed" : "completed";
    return [this.#event(
      result.isError ? "tool.failed" : "tool.completed",
      runId,
      sessionId,
      result.toolCallId,
      call,
      result.isError ? result.error : undefined,
    )];
  }

  #event(type, runId, sessionId, toolCallId, call, error) {
    const metadata = call.metadata;
    const policy = projectDefaultToolPolicy(metadata);
    return createSnnAgentEvent({
      type,
      runId,
      sessionId,
      toolCallId,
      timestamp: this.#now(),
      payload: {
        name: call.name,
        ...(metadata === undefined
          ? {}
          : {
              displayName: metadata.displayName,
              risk: metadata.risk,
              approvalPolicy: metadata.approvalPolicy,
              category: metadata.category,
            }),
        policy: policy.decision,
      },
      ...(error === undefined ? {} : { error }),
    });
  }

  #runFor(runId, sessionId, toolCallId, code) {
    const run = this.#runs.get(runId);
    if (!run || run.sessionId !== sessionId) {
      emitDiagnostic(this.#onDiagnostic, { code, runId, sessionId, ...(toolCallId === undefined ? {} : { toolCallId }) });
      return undefined;
    }
    return run;
  }

  #metadata(toolName, runId, sessionId, toolCallId) {
    try {
      const candidate = this.#metadataFor(toolName);
      if (candidate === undefined) {
        emitDiagnostic(this.#onDiagnostic, { code: "TOOL_METADATA_NOT_FOUND", runId, sessionId, toolCallId });
        return undefined;
      }
      return defineToolMetadata(candidate);
    } catch {
      emitDiagnostic(this.#onDiagnostic, { code: "TOOL_METADATA_INVALID", runId, sessionId, toolCallId });
      return undefined;
    }
  }
}

function readToolResult(data) {
  if (!isRecord(data) || !isRecord(data.message) || !Array.isArray(data.message.content)) return undefined;
  const block = data.message.content.find((item) => isRecord(item) && item.type === "tool-result");
  if (!isRecord(block) || typeof block.toolCallId !== "string") return undefined;
  const isError = block.isError === true;
  return {
    toolCallId: block.toolCallId,
    isError,
    ...(isError ? { error: { code: "TOOL_EXECUTION_FAILED", message: "Tool execution failed" } } : {}),
  };
}

/** SNN-owned Agent Runtime implementation over the private DSH client. */
export class DshRuntimeAdapter {
  #client;
  #now;
  #activeRuns = new Map();
  #activeSessionRuns = new Map();
  #toolBridge;
  #onDiagnostic;
  #disposed = false;
  #disposeTask;
  #failureListeners = new Set();

  constructor({ client, now = () => new Date().toISOString(), metadataFor, onDiagnostic = () => {}, toolBridge } = {}) {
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
          error: {
            code: typeof error?.code === "string" ? error.code : "DSH_RUNTIME_ERROR",
            message: error instanceof Error ? error.message : String(error),
          },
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
      emitDiagnostic(this.#onDiagnostic, { code: "SNN_RUN_DUPLICATE_TERMINAL", runId, sessionId, terminal: event.type });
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
    emitDiagnostic(this.#onDiagnostic, { code: "SNN_RUN_TERMINAL_FALLBACK", runId, sessionId, terminal: type });
    this.#publishRunEvent(runId, sessionId, stream, createSnnAgentEvent({
      type,
      runId,
      sessionId,
      timestamp: this.#now(),
    }));
  }
}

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

/** Reports public Agent startup and capability readiness without touching the model. */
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
  const filesystemPluginPath = fileURLToPath(new URL("./workspace/dsh-workspace-fs-plugin.mjs", import.meta.url));
  const toolsPluginPath = fileURLToPath(new URL("./dsh-tools-plugin.mjs", import.meta.url));
  const configPath = join(directory, "cordis.yml");
  const quoted = (value) => JSON.stringify(value);
  const documentLimits = JSON.stringify(agentConfig.documentLimits ?? DEFAULT_DOCUMENT_LIMITS);
  const workspaceQuotaBytes = Number.isSafeInteger(agentConfig.workspaceQuotaBytes) && agentConfig.workspaceQuotaBytes > 0
    ? agentConfig.workspaceQuotaBytes
    : FILE_LIMITS.workspaceQuotaBytes;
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
    `              maxTotalBytes: ${workspaceQuotaBytes}`,
    "          - id: snn-workspace-tools",
    `            name: ${quoted(pathToFileURL(toolsPluginPath).href)}`,
    "            config:",
    `              workspaceRoot: ${quoted(agentConfig.runtimeCwd)}`,
    `              maxTotalBytes: ${workspaceQuotaBytes}`,
    `              documentLimits: ${documentLimits}`,
    `              fetchAllowPrivate: ${agentConfig.fetchAllowPrivateNetworks === true}`,
    "",
  ].join("\n"), "utf8");
  return { configPath, dispose: () => rm(directory, { recursive: true, force: true }).catch(() => {}) };
}

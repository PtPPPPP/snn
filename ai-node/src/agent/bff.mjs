import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { link, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TEXT_EXTENSIONS, createDefaultDocumentParserRegistry } from "./documents/file-access.mjs";
import { DOCUMENT_PREVIEW_EXTENSIONS } from "../../../shared/agent-files.mjs";
import { DEFAULT_DOCUMENT_LIMITS } from "./documents/limits.mjs";
import { FILE_LIMITS } from "./documents/file-limits.mjs";
import { isEditableTextFile } from "./workspace.mjs";

const SESSION_ID_RE = /^snn-agent-[a-z0-9-]{8,80}$/;
const RUN_ID_RE = /^snn-run-[a-z0-9-]{8,80}$/;
const OWNERSHIP_VERSION = 1;

const PREVIEW_EXTENSIONS = TEXT_EXTENSIONS;
const MAX_PREVIEW_BYTES = FILE_LIMITS.previewMaxBytes;
const MAX_DIRECT_EDIT_BYTES = FILE_LIMITS.directTextEditMaxBytes;
const documentParsers = createDefaultDocumentParserRegistry();

export const PUBLIC_UPLOAD_MAX_BYTES = FILE_LIMITS.uploadMaxBytes;
export const DEFAULT_COOKIE_NAME = "snn_agent_owner";
export const DEFAULT_SSE_HEARTBEAT_MS = 15_000;
const HEARTBEAT_FRAME = ": ping\n\n";

export const PUBLIC_SSE_EVENTS = new Set([
  "run.started", "reasoning.started", "reasoning.delta", "reasoning.completed",
  "message.started", "message.delta", "message.completed", "tool.started",
  "tool.completed", "tool.failed", "approval.required", "run.completed", "run.incomplete", "run.failed", "run.cancelled",
]);

/* -------------------- SSE Heartbeat & Shared Stream Helpers -------------------- */

export function startSseHeartbeat(response, { intervalMs = DEFAULT_SSE_HEARTBEAT_MS } = {}) {
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    return { stop() {}, isRunning: () => false };
  }
  let timer = setInterval(() => {
    if (response.writableEnded || response.destroyed) {
      stop();
      return;
    }
    response.write(HEARTBEAT_FRAME);
  }, intervalMs);
  timer.unref?.();
  response.once("close", stop);

  function stop() {
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
    response.removeListener("close", stop);
  }

  return { stop, isRunning: () => timer !== null };
}

export function publicSseEvent(event) {
  const out = {
    type: event.type,
    runId: event.runId,
    sessionId: event.sessionId,
    timestamp: event.timestamp,
    ...(typeof event.toolCallId === "string" ? { toolCallId: event.toolCallId } : {}),
  };
  if (event.type === "run.incomplete") return { ...out, payload: { reason: typeof event.payload?.reason === "string" ? event.payload.reason : "max_tokens" } };
  if (event.type === "run.failed") return { ...out, error: { code: "AGENT_RUN_FAILED", message: "Agent run failed" } };
  if (event.type === "tool.failed") {
    const p = event.payload;
    return {
      ...out,
      ...(p && typeof p === "object"
        ? {
            payload: {
              ...(typeof p.name === "string" ? { name: p.name } : {}),
              ...(typeof p.displayName === "string" ? { displayName: p.displayName } : {}),
              ...(typeof p.risk === "string" ? { risk: p.risk } : {}),
              ...(typeof p.category === "string" ? { category: p.category } : {}),
              ...(typeof p.policy === "string" ? { policy: p.policy } : {}),
            },
          }
        : {}),
      error: { code: "TOOL_EXECUTION_FAILED", message: "Tool execution failed" },
    };
  }
  if (event.type === "message.delta" || event.type === "reasoning.delta") {
    return typeof event.payload?.text === "string" ? { ...out, payload: { text: event.payload.text } } : out;
  }
  if (event.type === "tool.started" || event.type === "tool.completed") {
    const p = event.payload;
    return p && typeof p === "object"
      ? {
          ...out,
          payload: {
            ...(typeof p.name === "string" ? { name: p.name } : {}),
            ...(typeof p.displayName === "string" ? { displayName: p.displayName } : {}),
            ...(typeof p.risk === "string" ? { risk: p.risk } : {}),
            ...(typeof p.category === "string" ? { category: p.category } : {}),
            ...(typeof p.policy === "string" ? { policy: p.policy } : {}),
          },
        }
      : out;
  }
  return out;
}

export async function streamAgentSse({
  request,
  response,
  controller,
  sessionId,
  run,
  heartbeatMs,
  extraHeaders = {},
  failureError = { code: "AGENT_RUN_FAILED", message: "Agent run failed" },
}) {
  let disconnected = false;
  let terminalSeen = false;
  const onClose = () => {
    if (!response.writableEnded) {
      disconnected = true;
      void controller.cancel(sessionId, run.runId).catch(() => {});
    }
  };
  request.once("aborted", onClose);
  response.once("close", onClose);
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
    ...extraHeaders,
  });
  response.flushHeaders?.();
  const heartbeat = startSseHeartbeat(response, { intervalMs: heartbeatMs });
  try {
    for await (const event of run.events) {
      if (!PUBLIC_SSE_EVENTS.has(event.type)) continue;
      if (event.type === "run.completed" || event.type === "run.incomplete" || event.type === "run.failed" || event.type === "run.cancelled") terminalSeen = true;
      if (!disconnected && !response.writableEnded) {
        response.write(`event: ${event.type}\ndata: ${JSON.stringify(publicSseEvent(event))}\n\n`);
      }
      if (terminalSeen) break;
    }
  } catch {
    if (!terminalSeen && !disconnected && !response.writableEnded) {
      response.write(`event: run.failed\ndata: ${JSON.stringify({ type: "run.failed", runId: run.runId, sessionId, timestamp: new Date().toISOString(), error: failureError })}\n\n`);
    }
  } finally {
    heartbeat.stop();
    request.removeListener("aborted", onClose);
    response.removeListener("close", onClose);
    controller.finish(sessionId, run.runId);
    if (!response.writableEnded) response.end();
  }
}

export async function readBoundedJson(request, maxBytes) {
  if (request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    throw Object.assign(new Error("content-type must be application/json"), { status: 400, code: "INVALID_CONTENT_TYPE" });
  }
  const chunks = [];
  let len = 0;
  for await (const chunk of request) {
    len += chunk.length;
    if (len > maxBytes) throw Object.assign(new Error("Request too large"), { status: 413, code: "REQUEST_TOO_LARGE" });
    chunks.push(chunk);
  }
  if (len === 0) return undefined;
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("Invalid JSON"), { status: 400, code: "MALFORMED_JSON" }); }
}

/* -------------------- Ownership Cookies & Store -------------------- */

export function generateOwnerToken() {
  return randomBytes(32).toString("hex");
}

export function parseCookies(cookieHeader) {
  const out = new Map();
  if (typeof cookieHeader !== "string" || cookieHeader.length === 0) return out;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    const unquoted = value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
    try { out.set(name, decodeURIComponent(unquoted)); } catch { out.set(name, unquoted); }
  }
  return out;
}

export function getOwnerTokenFromRequest(request, cookieName = DEFAULT_COOKIE_NAME) {
  const cookies = parseCookies(request.headers.cookie);
  const raw = cookies.get(cookieName) ?? cookies.get(`__Host-${cookieName}`);
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  if (!/^[a-f0-9]{64}$/i.test(raw)) return undefined;
  return raw.toLowerCase();
}

export function buildOwnerCookie(token, { cookieName = DEFAULT_COOKIE_NAME, secure = false, sameSite = "Strict", path = "/api/agent", maxAgeSeconds } = {}) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) throw new TypeError("owner token must be 64 hex");
  const name = secure ? `__Host-${cookieName}` : cookieName;
  const effectivePath = secure ? "/" : path;
  const parts = [`${name}=${encodeURIComponent(token)}`, `Path=${effectivePath}`, "HttpOnly", `SameSite=${sameSite}`];
  if (secure) parts.push("Secure");
  if (Number.isInteger(maxAgeSeconds) && maxAgeSeconds > 0) parts.push(`Max-Age=${maxAgeSeconds}`);
  return parts.join("; ");
}

export function clearOwnerCookie({ cookieName = DEFAULT_COOKIE_NAME, secure = false } = {}) {
  const name = secure ? `__Host-${cookieName}` : cookieName;
  const effectivePath = secure ? "/" : "/api/agent";
  const parts = [`${name}=`, `Path=${effectivePath}`, "HttpOnly", "SameSite=Strict", "Max-Age=0"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function hashOwnerToken(token) {
  if (typeof token !== "string" || token.length === 0) throw new TypeError("owner token is required");
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function equalHashes(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  try {
    const ba = Buffer.from(a, "hex");
    const bb = Buffer.from(b, "hex");
    return ba.length === bb.length && timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

/** Server-owned browser ownership bindings with a write-through in-memory index. */
export class PublicAgentOwnershipStore {
  #cache = new Map();
  #issues = new Map();
  #sessionLocks = new Map();
  #seeded = false;
  #io;
  #now;
  #onDiagnostic;

  constructor(root, { io = {}, now = Date.now, onDiagnostic } = {}) {
    if (typeof root !== "string" || root.length === 0) throw new TypeError("ownership root is required");
    this.root = root;
    this.#io = { link, mkdir, readdir, readFile, rename, rm, writeFile, ...io };
    this.#now = typeof now === "function" ? now : Date.now;
    this.#onDiagnostic = typeof onDiagnostic === "function" ? onDiagnostic : null;
  }

  async #withSessionLock(sessionId, fn) {
    const prev = this.#sessionLocks.get(sessionId) ?? Promise.resolve();
    const tail = prev.catch(() => {}).then(fn);
    this.#sessionLocks.set(sessionId, tail);
    try {
      return await tail;
    } finally {
      if (this.#sessionLocks.get(sessionId) === tail) {
        this.#sessionLocks.delete(sessionId);
      }
    }
  }

  #setCacheIfNewer(sessionId, record) {
    const existing = this.#cache.get(sessionId);
    if (existing) {
      const nextMs = Date.parse(record.lastAccessAt);
      const existingMs = Date.parse(existing.lastAccessAt);
      if (Number.isFinite(nextMs) && Number.isFinite(existingMs) && nextMs < existingMs) {
        return existing;
      }
    }
    this.#cache.set(sessionId, record);
    return record;
  }

  listIssues() {
    return Object.freeze([...this.#issues.values()]);
  }

  #recordIssue(sessionId, kind, code, observedAt = this.#now()) {
    const issue = Object.freeze({ sessionId, kind, code, observedAt });
    this.#issues.set(sessionId, issue);
    try { this.#onDiagnostic?.(issue); } catch {}
    return issue;
  }

  async #ensureSeeded() {
    if (this.#seeded) return;
    let hadTransientError = false;
    try {
      const files = await this.#io.readdir(this.root);
      for (const file of files) {
        if (!file.endsWith(".json")) continue;
        const sessionId = file.replace(/\.json$/, "");
        if (!SESSION_ID_RE.test(sessionId) || this.#cache.has(sessionId)) continue;
        let text;
        try {
          text = await this.#io.readFile(join(this.root, file), "utf8");
        } catch (error) {
          if (error?.code === "ENOENT") {
            this.#issues.delete(sessionId);
            continue;
          }
          hadTransientError = true;
          this.#recordIssue(sessionId, "transient_read_error", typeof error?.code === "string" ? error.code : "READ_ERROR");
          continue;
        }
        try {
          const rec = normalizeOwnership(JSON.parse(text));
          this.#setCacheIfNewer(rec.sessionId, rec);
          this.#issues.delete(rec.sessionId);
        } catch (error) {
          this.#recordIssue(sessionId, "corrupt_record", typeof error?.code === "string" ? error.code : "AGENT_OWNERSHIP_CORRUPT");
        }
      }
      if (!hadTransientError) this.#seeded = true;
    } catch (error) {
      if (error?.code === "ENOENT") {
        this.#seeded = true;
        return;
      }
      throw error;
    }
  }

  async #readRecordUnlocked(sessionId) {
    let text;
    try { text = await this.#io.readFile(this.#path(sessionId), "utf8"); }
    catch (error) {
      if (error?.code === "ENOENT") {
        this.#cache.delete(sessionId);
        this.#issues.delete(sessionId);
        throw Object.assign(new Error("Ownership not found"), { code: "AGENT_SESSION_NOT_FOUND" });
      }
      this.#recordIssue(sessionId, "transient_read_error", typeof error?.code === "string" ? error.code : "READ_ERROR");
      throw error;
    }
    try {
      const record = normalizeOwnership(JSON.parse(text));
      if (record.sessionId !== sessionId) throw invalidOwnership();
      this.#setCacheIfNewer(sessionId, record);
      this.#issues.delete(sessionId);
      return record;
    } catch (error) {
      this.#cache.delete(sessionId);
      this.#recordIssue(sessionId, "corrupt_record", typeof error?.code === "string" ? error.code : "AGENT_OWNERSHIP_CORRUPT");
      if (error?.code?.startsWith("AGENT_")) throw error;
      throw invalidOwnership();
    }
  }

  async #writeTouchUnlocked(sessionId, record) {
    const updated = normalizeOwnership({ ...record, lastAccessAt: new Date(this.#now()).toISOString() });
    const target = this.#path(sessionId);
    const tmp = `${target}.${process.pid}.${randomUUID()}.touch.tmp`;
    try {
      await this.#io.writeFile(tmp, JSON.stringify(updated), { encoding: "utf8" });
      await this.#io.rename(tmp, target);
      this.#setCacheIfNewer(sessionId, updated);
      this.#issues.delete(sessionId);
      return updated;
    } catch (error) {
      await this.#io.rm(tmp, { force: true }).catch(() => {});
      if (error?.code === "ENOENT") {
        this.#cache.delete(sessionId);
        this.#issues.delete(sessionId);
      }
      throw error;
    }
  }

  async create(sessionId, ownerTokenHash) {
    assertOwnershipSessionId(sessionId);
    if (typeof ownerTokenHash !== "string" || !/^[a-f0-9]{64}$/.test(ownerTokenHash)) throw new TypeError("ownerTokenHash must be SHA-256 hex");
    return this.#withSessionLock(sessionId, async () => {
      const nowIso = new Date(this.#now()).toISOString();
      const record = Object.freeze({
        schemaVersion: OWNERSHIP_VERSION,
        sessionId,
        ownerTokenHash,
        createdAt: nowIso,
        lastAccessAt: nowIso,
      });
      await this.#io.mkdir(this.root, { recursive: true });
      const target = this.#path(sessionId);
      const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
      try {
        await this.#io.writeFile(tmp, JSON.stringify(record), { encoding: "utf8", flag: "wx" });
        try {
          await this.#io.link(tmp, target);
        } catch (error) {
          await this.#io.rm(tmp, { force: true }).catch(() => {});
          if (error?.code === "EEXIST") throw Object.assign(new Error("Ownership already exists"), { code: "AGENT_OWNERSHIP_EXISTS" });
          throw error;
        }
        await this.#io.rm(tmp, { force: true });
      } catch (error) {
        await this.#io.rm(tmp, { force: true }).catch(() => {});
        throw error;
      }
      this.#cache.set(sessionId, record);
      this.#issues.delete(sessionId);
      return record;
    });
  }

  async get(sessionId) {
    assertOwnershipSessionId(sessionId);
    return this.#readRecordUnlocked(sessionId);
  }

  async verify(sessionId, presentedToken, { touch = false } = {}) {
    if (typeof sessionId !== "string" || !SESSION_ID_RE.test(sessionId)) {
      throw Object.assign(new Error("Agent session is not available"), { code: "AGENT_SESSION_NOT_FOUND" });
    }
    if (typeof presentedToken !== "string" || presentedToken.length === 0) {
      throw Object.assign(new Error("Agent session is not available"), { code: "AGENT_SESSION_NOT_FOUND" });
    }
    let presentedHash;
    try { presentedHash = hashOwnerToken(presentedToken); } catch {
      throw Object.assign(new Error("Agent session is not available"), { code: "AGENT_SESSION_NOT_FOUND" });
    }
    return this.#withSessionLock(sessionId, async () => {
      let record;
      try { record = await this.#readRecordUnlocked(sessionId); }
      catch (error) {
        if (error?.code === "AGENT_SESSION_NOT_FOUND" || error?.code === "AGENT_OWNERSHIP_CORRUPT") {
          throw Object.assign(new Error("Agent session is not available"), { code: "AGENT_SESSION_NOT_FOUND" });
        }
        throw error;
      }
      if (!equalHashes(record.ownerTokenHash, presentedHash)) {
        throw Object.assign(new Error("Agent session is not available"), { code: "AGENT_SESSION_NOT_FOUND" });
      }
      if (!touch) return record;
      try {
        return await this.#writeTouchUnlocked(sessionId, record);
      } catch (error) {
        if (error?.code === "ENOENT") {
          throw Object.assign(new Error("Agent session is not available"), { code: "AGENT_SESSION_NOT_FOUND" });
        }
        // A failed renewal leaves the session eligible for deletion by a concurrent sweep.
        throw Object.assign(new Error("Session renewal failed", { cause: error }), {
          status: 503,
          code: "AGENT_SESSION_RENEWAL_FAILED",
        });
      }
    });
  }

  async touch(sessionId) {
    assertOwnershipSessionId(sessionId);
    return this.#withSessionLock(sessionId, async () => {
      let record;
      try { record = await this.#readRecordUnlocked(sessionId); }
      catch { return; }
      try { await this.#writeTouchUnlocked(sessionId, record); }
      catch {}
    });
  }

  async delete(sessionId) {
    assertOwnershipSessionId(sessionId);
    return this.#withSessionLock(sessionId, async () => {
      this.#cache.delete(sessionId);
      this.#issues.delete(sessionId);
      await this.#io.rm(this.#path(sessionId), { force: true });
    });
  }

  async countAll() {
    await this.#ensureSeeded();
    return this.#cache.size;
  }

  async listAllIds() {
    await this.#ensureSeeded();
    return [...this.#cache.keys()];
  }

  async countByOwner(ownerTokenHash) {
    if (typeof ownerTokenHash !== "string" || !/^[a-f0-9]{64}$/.test(ownerTokenHash)) return 0;
    await this.#ensureSeeded();
    let count = 0;
    for (const rec of this.#cache.values()) {
      if (equalHashes(rec.ownerTokenHash, ownerTokenHash)) count += 1;
    }
    return count;
  }

  async listByOwner(ownerTokenHash) {
    if (typeof ownerTokenHash !== "string" || !/^[a-f0-9]{64}$/.test(ownerTokenHash)) return [];
    await this.#ensureSeeded();
    const out = [];
    for (const rec of this.#cache.values()) {
      if (equalHashes(rec.ownerTokenHash, ownerTokenHash)) out.push(rec);
    }
    return out;
  }

  async sweepExpired(nowMs, ttlMs, { claim = false } = {}) {
    const expired = [];
    try {
      const files = await this.#io.readdir(this.root);
      for (const file of files) {
        if (!file.endsWith(".json")) continue;
        const full = join(this.root, file);
        const sessionId = file.replace(/\.json$/, "");
        if (!SESSION_ID_RE.test(sessionId)) continue;
        let text;
        try {
          text = await this.#io.readFile(full, "utf8");
        } catch (error) {
          if (error?.code === "ENOENT") {
            this.#cache.delete(sessionId);
            this.#issues.delete(sessionId);
            continue;
          }
          // Preserve session files on transient I/O errors (e.g. EBUSY); later sweeps can recover.
          this.#recordIssue(sessionId, "transient_read_error", typeof error?.code === "string" ? error.code : "READ_ERROR", nowMs);
          continue;
        }
        let rec;
        let last;
        try {
          rec = normalizeOwnership(JSON.parse(text));
          if (rec.sessionId !== sessionId) throw invalidOwnership();
          last = Date.parse(rec.lastAccessAt);
          if (!Number.isFinite(last)) throw invalidOwnership();
        } catch (error) {
          // Never auto-delete unconfirmed/corrupt records: fail closed in cache & preserve on-disk diagnostics.
          this.#cache.delete(sessionId);
          this.#recordIssue(sessionId, "corrupt_record", typeof error?.code === "string" ? error.code : "AGENT_OWNERSHIP_CORRUPT", nowMs);
          continue;
        }
        if (Number.isFinite(ttlMs) && ttlMs > 0 && nowMs - last > ttlMs) {
          const claimed = await this.#withSessionLock(sessionId, async () => {
            let freshText;
            try {
              freshText = await this.#io.readFile(full, "utf8");
            } catch (error) {
              if (error?.code === "ENOENT") {
                this.#cache.delete(sessionId);
                this.#issues.delete(sessionId);
                return false;
              }
              this.#recordIssue(sessionId, "transient_read_error", typeof error?.code === "string" ? error.code : "READ_ERROR", nowMs);
              return false;
            }
            let freshRec;
            let freshLast;
            try {
              freshRec = normalizeOwnership(JSON.parse(freshText));
              if (freshRec.sessionId !== sessionId) throw invalidOwnership();
              freshLast = Date.parse(freshRec.lastAccessAt);
              if (!Number.isFinite(freshLast)) throw invalidOwnership();
            } catch (error) {
              this.#cache.delete(sessionId);
              this.#recordIssue(sessionId, "corrupt_record", typeof error?.code === "string" ? error.code : "AGENT_OWNERSHIP_CORRUPT", nowMs);
              return false;
            }
            if (nowMs - freshLast <= ttlMs) {
              this.#issues.delete(sessionId);
              this.#setCacheIfNewer(sessionId, freshRec);
              return false;
            }
            if (claim) {
              try {
                await this.#io.rm(full, { force: true });
              } catch (error) {
                this.#recordIssue(sessionId, "transient_delete_error", typeof error?.code === "string" ? error.code : "DELETE_ERROR", nowMs);
                return false;
              }
            }
            this.#issues.delete(sessionId);
            this.#cache.delete(sessionId);
            return true;
          });
          if (claimed) expired.push(sessionId);
        } else {
          this.#issues.delete(rec.sessionId);
          this.#setCacheIfNewer(rec.sessionId, rec);
        }
      }
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    return expired;
  }

  #path(sessionId) { return join(this.root, `${sessionId}.json`); }
}

function normalizeOwnership(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidOwnership();
  if (value.schemaVersion !== OWNERSHIP_VERSION) throw invalidOwnership();
  if (typeof value.sessionId !== "string" || !SESSION_ID_RE.test(value.sessionId)) throw invalidOwnership();
  if (typeof value.ownerTokenHash !== "string" || !/^[a-f0-9]{64}$/.test(value.ownerTokenHash)) throw invalidOwnership();
  if (typeof value.createdAt !== "string" || typeof value.lastAccessAt !== "string") throw invalidOwnership();
  return Object.freeze({ schemaVersion: OWNERSHIP_VERSION, sessionId: value.sessionId, ownerTokenHash: value.ownerTokenHash, createdAt: value.createdAt, lastAccessAt: value.lastAccessAt });
}

function invalidOwnership() { return Object.assign(new Error("Ownership record is invalid"), { code: "AGENT_OWNERSHIP_CORRUPT" }); }
function assertOwnershipSessionId(sessionId) { if (!SESSION_ID_RE.test(sessionId)) throw Object.assign(new Error("Ownership sessionId is invalid"), { code: "AGENT_OWNERSHIP_CORRUPT" }); }

/* -------------------- Public Agent BFF -------------------- */

function tooMany(code, message) {
  return Object.assign(new Error(message), { status: 429, code });
}

export function createPublicAgentBff({
  config,
  publicConfig,
  controller,
  workspaceManager,
  metadataStore,
  runtimeRegistry,
  ingestionService,
  ownershipStore,
  workspaceBase,
  logger = console,
  chunkedUploads = null,
}) {
  if (!publicConfig) throw new TypeError("publicConfig is required");
  const rawLimits = publicConfig.limits ?? {};
  const limits = {
    maxSessionsGlobal: rawLimits.maxSessionsGlobal ?? 100,
    maxSessionsPerOwner: rawLimits.maxSessionsPerOwner ?? 10,
    maxActiveRunsGlobal: rawLimits.maxActiveRunsGlobal ?? 20,
    maxActiveRunsPerOwner: rawLimits.maxActiveRunsPerOwner ?? 3,
    maxActiveWorkspaces: rawLimits.maxActiveWorkspaces ?? 100,
  };
  const cookieName = publicConfig.cookieName ?? DEFAULT_COOKIE_NAME;
  const cookieSecure = publicConfig.cookieSecure ?? false;
  const ttlMs = publicConfig.sessionTtlMs ?? 24 * 60 * 60 * 1000;

  let lastSweepMs = 0;
  const SWEEP_INTERVAL_MS = 60_000;

  async function maybeSweep({ force = false } = {}) {
    const now = Date.now();
    if (!force && now - lastSweepMs < SWEEP_INTERVAL_MS) return;
    lastSweepMs = now;
    try {
      const expired = await ownershipStore.sweepExpired(now, ttlMs, { claim: true });
      for (const sessionId of expired) {
        try { await cleanupSession(sessionId, { silent: true }); } catch {}
      }
      const issues = typeof ownershipStore.listIssues === "function" ? ownershipStore.listIssues() : [];
      if (issues.length > 0) {
        logger.warn?.(JSON.stringify({ component: "public-agent-bff", event: "ownership_sweep_issues", issues }));
      }
    } catch {}
    try { await chunkedUploads?.sweepExpired(now); } catch {}
  }

  function isPublicAgentPath(path) {
    return path === "/api/agent/catalog" || path === "/api/agent/sessions" || path.startsWith("/api/agent/sessions/");
  }

  function corsHeaders(origin, allowed) {
    if (!origin || !allowed) return {};
    return {
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "true",
      vary: "Origin",
    };
  }

  function isOriginAllowed(request) {
    const origin = request.headers.origin;
    if (!origin) return { allowed: false, origin: undefined, missing: true };
    return { allowed: config.allowedOrigins.includes(origin), origin, missing: false };
  }

  function sendJson(response, status, body, originInfo) {
    response.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...(originInfo ? corsHeaders(originInfo.origin, originInfo.allowed) : {}),
    });
    response.end(JSON.stringify(body));
  }

  function sendError(response, error, originInfo, pathForLog) {
    const status = Number.isInteger(error?.status) ? error.status : publicErrorStatus(error?.code);
    const code = typeof error?.code === "string" ? error.code : status === 404 ? "NOT_FOUND" : "INTERNAL_ERROR";
    const message = status >= 500 ? "Agent service is unavailable" : status === 429 ? error.message : error?.message || "Request failed";
    logger.error?.(JSON.stringify({ component: "public-agent-bff", path: pathForLog, status, code }));
    if (!response.headersSent) {
      sendJson(response, status, { error: { code, message } }, originInfo);
    } else if (!response.writableEnded) {
      response.end();
    }
  }

  function publicErrorStatus(code) {
    if (["AGENT_SESSION_NOT_FOUND", "AGENT_SESSION_METADATA_NOT_FOUND", "AGENT_WORKSPACE_NOT_FOUND", "AGENT_ATTACHMENT_NOT_FOUND", "AGENT_FILE_NOT_FOUND", "AGENT_UPLOAD_NOT_FOUND"].includes(code)) return 404;
    if (["AGENT_FILE_MUTATED", "AGENT_FILE_STALE", "AGENT_FILE_EDIT_CONFLICT", "AGENT_UPLOAD_INCOMPLETE", "AGENT_UPLOAD_ALREADY_FINALIZED", "AGENT_CHUNK_CONFLICT"].includes(code)) return 409;
    if (["AGENT_FILE_INVALID", "AGENT_FILE_REQUIRED", "AGENT_FILE_CONFLICT", "AGENT_ATTACHMENT_UNSUPPORTED", "AGENT_CHUNK_INVALID", "AGENT_SKILL_NOT_FOUND"].includes(code)) return 400;
    if (["AGENT_FILE_TOO_LARGE", "AGENT_WORKSPACE_QUOTA_EXCEEDED", "REQUEST_TOO_LARGE", "AGENT_PREVIEW_TOO_LARGE", "AGENT_CHUNK_TOO_LARGE"].includes(code)) return 413;
    if (code === "AGENT_UPLOAD_LIMIT") return 429;
    if (code === "AGENT_FILE_BUSY") return 503;
    if (code === "AGENT_PREVIEW_UNSUPPORTED") return 415;
    if (code === "AGENT_RUNTIME_INCOMPATIBLE") return 503;
    if (typeof code === "string" && code.startsWith("AGENT_PUBLIC_")) return 429;
    return 500;
  }

  function getOwnerToken(request) {
    return getOwnerTokenFromRequest(request, cookieName);
  }

  function publicFileForSession(sessionId, file) {
    return {
      ...file,
      downloadUrl: `/api/agent/sessions/${encodeURIComponent(sessionId)}/files/${encodeURIComponent(file.fileId)}`,
    };
  }

  function issueOwnerToken(response) {
    const token = generateOwnerToken();
    const cookie = buildOwnerCookie(token, { cookieName, secure: cookieSecure, path: "/api/agent", maxAgeSeconds: Math.floor(ttlMs / 1000) });
    response.setHeader("set-cookie", cookie);
    return token;
  }

  async function ensureOwnerToken(request, response) {
    let token = getOwnerToken(request);
    if (!token) {
      token = issueOwnerToken(response);
      return { token, issued: true };
    }
    const cookie = buildOwnerCookie(token, { cookieName, secure: cookieSecure, path: "/api/agent", maxAgeSeconds: Math.floor(ttlMs / 1000) });
    const existing = response.getHeader("set-cookie");
    if (existing) {
      response.setHeader("set-cookie", Array.isArray(existing) ? [...existing, cookie] : [existing, cookie]);
    } else {
      response.setHeader("set-cookie", cookie);
    }
    return { token, issued: false };
  }

  async function resolveWorkspaceForSession(sessionId) {
    let binding;
    try {
      binding = await metadataStore.get(sessionId);
    } catch (error) {
      if (error?.code === "AGENT_SESSION_METADATA_NOT_FOUND") {
        throw Object.assign(new Error("Agent session is not available"), { status: 404, code: "AGENT_SESSION_NOT_FOUND" });
      }
      throw error;
    }
    const workspaceId = binding.workspaceId;
    let workspace = workspaceManager.get(workspaceId);
    if (!workspace) {
      const candidateRoot = join(workspaceBase, workspaceId);
      try {
        workspace = await workspaceManager.register(candidateRoot, { id: workspaceId });
      } catch (e) {
        workspace = workspaceManager.get(workspaceId);
        if (!workspace) {
          if (e?.code === "ENOENT" || e?.code === "ENOTDIR") {
            throw Object.assign(new Error("Agent session is not available"), { status: 404, code: "AGENT_SESSION_NOT_FOUND" });
          }
          throw e;
        }
      }
    }
    return { workspace, binding };
  }

  async function countActiveRuns(ownerHash) {
    try {
      if (ownerHash) {
        const owned = await ownershipStore.listByOwner(ownerHash);
        let count = 0;
        for (const rec of owned) if (controller.activeRunId(rec.sessionId)) count += 1;
        return count;
      }
      const allIds = await ownershipStore.listAllIds();
      let count = 0;
      for (const sid of allIds) if (controller.activeRunId(sid)) count += 1;
      return count;
    } catch { return 0; }
  }

  async function cleanupSession(sessionId, { silent = false } = {}) {
    let binding;
    try { binding = await metadataStore.get(sessionId); } catch {}
    if (binding) {
      const workspaceId = binding.workspaceId;
      try {
        const runId = controller.activeRunId(sessionId);
        if (runId) await controller.cancel(sessionId, runId).catch(() => {});
      } catch {}
      try {
        if (runtimeRegistry) await runtimeRegistry.dispose(workspaceId).catch(() => {});
      } catch {}
      try {
        const workspace = workspaceManager.get(workspaceId);
        const root = workspace ? workspace.root : join(workspaceBase, workspaceId);
        await rm(root, { recursive: true, force: true });
        try { workspaceManager.delete(workspaceId); } catch {}
      } catch {}
      try { await metadataStore.delete(sessionId); } catch {}
    } else {
      try { await metadataStore.delete(sessionId); } catch {}
      try { await rm(join(workspaceBase, sessionId.replace("snn-agent-", "snn-workspace-")), { recursive: true, force: true }); } catch {}
    }
    try { await ownershipStore.delete(sessionId); } catch {}
    if (!silent) logger.info?.(JSON.stringify({ component: "public-agent-bff", event: "session_deleted", sessionId }));
  }

  async function handlePublicRequest(request, response) {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    const path = url.pathname;
    const originInfo = isOriginAllowed(request);
    const method = request.method;

    if (!publicConfig.enabled) {
      sendJson(response, 404, { error: { code: "NOT_FOUND", message: "Not found" } }, originInfo);
      return true;
    }

    if (!isPublicAgentPath(path)) return false;

    if (method === "OPTIONS") {
      if (!originInfo.allowed) {
        sendJson(response, 403, { error: { code: "FORBIDDEN_ORIGIN", message: "Origin is not allowed" } }, originInfo);
        return true;
      }
      response.writeHead(204, {
        "access-control-allow-origin": originInfo.origin,
        "access-control-allow-credentials": "true",
        "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
        "access-control-allow-headers": "content-type, x-snn-file-name, x-snn-file-content-type, cookie, origin",
        vary: "Origin",
      });
      response.end();
      return true;
    }

    if (path === "/api/agent/catalog" && method === "GET") {
      if (!originInfo.missing && !originInfo.allowed) {
        sendJson(response, 403, { error: { code: "FORBIDDEN_ORIGIN", message: "Origin is not allowed" } }, originInfo);
        return true;
      }
      const catalog = typeof controller.catalog === "function" ? controller.catalog() : { presets: [], skills: [], tools: [] };
      sendJson(response, 200, catalog, originInfo);
      return true;
    }

    if (path === "/api/agent/sessions" && method === "POST") {
      if (!originInfo.allowed) { sendJson(response, 403, { error: { code: "FORBIDDEN_ORIGIN", message: "Origin is not allowed" } }, originInfo); return true; }
      await maybeSweep();
      const { token } = await ensureOwnerToken(request, response);
      const ownerHash = hashOwnerToken(token);
      const globalCount = await ownershipStore.countAll();
      const perOwnerCount = await ownershipStore.countByOwner(ownerHash);
      if (perOwnerCount >= limits.maxSessionsPerOwner) { sendError(response, tooMany("AGENT_PUBLIC_SESSION_LIMIT_PER_OWNER", "Too many agent sessions for this browser"), originInfo, path); return true; }
      if (globalCount >= limits.maxSessionsGlobal) { sendError(response, tooMany("AGENT_PUBLIC_SESSION_LIMIT_GLOBAL", "Too many agent sessions"), originInfo, path); return true; }
      if (globalCount >= limits.maxActiveWorkspaces) { sendError(response, tooMany("AGENT_PUBLIC_WORKSPACE_LIMIT_GLOBAL", "Too many active workspaces"), originInfo, path); return true; }

      let body;
      try { body = await readBoundedJson(request, config.agent.maxBodyBytes); } catch (e) { sendError(response, e, originInfo, path); return true; }
      if (body !== undefined) {
        if (typeof body !== "object" || body === null || Array.isArray(body)) {
          sendError(response, Object.assign(new Error("Invalid request"), { status: 400, code: "INVALID_REQUEST" }), originInfo, path);
          return true;
        }
        const allowedKeys = new Set(["presetId", "skillId"]);
        if (
          Object.keys(body).some((k) => !allowedKeys.has(k)) ||
          (body.presetId !== undefined && (typeof body.presetId !== "string" || body.presetId.length === 0)) ||
          (body.skillId !== undefined && (typeof body.skillId !== "string" || body.skillId.length === 0))
        ) {
          sendError(response, Object.assign(new Error("Invalid request"), { status: 400, code: "INVALID_REQUEST" }), originInfo, path);
          return true;
        }
      }

      let newWorkspaceId;
      let createdSessionId;
      try {
        const workspaceId = `snn-workspace-${randomUUID()}`;
        const workspaceRoot = join(workspaceBase, workspaceId);
        await mkdir(workspaceRoot, { recursive: true });
        await workspaceManager.register(workspaceRoot, { id: workspaceId });
        newWorkspaceId = workspaceId;
        const requestedPresetId = body?.presetId;
        const requestedSkillId = body?.skillId ?? (requestedPresetId ? undefined : "workspace-editor");
        const result = await controller.createSession({ workspaceId, skillId: requestedSkillId, presetId: requestedPresetId });
        createdSessionId = result.sessionId;
        await ownershipStore.create(createdSessionId, ownerHash);
        await ownershipStore.touch(createdSessionId);
        if (!response.headersSent) {
          response.writeHead(201, {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            ...corsHeaders(originInfo.origin, originInfo.allowed),
          });
          response.end(JSON.stringify({
            sessionId: createdSessionId,
            status: "created",
            ...(result.presetId ? { presetId: result.presetId } : {}),
            ...(result.skillId ? { skillId: result.skillId } : {}),
          }));
        }
      } catch (error) {
        if (createdSessionId) {
          try { await cleanupSession(createdSessionId, { silent: true }); } catch {}
        } else if (newWorkspaceId) {
          try {
            const wk = workspaceManager.get(newWorkspaceId);
            const root = wk ? wk.root : join(workspaceBase, newWorkspaceId);
            await rm(root, { recursive: true, force: true });
            try { workspaceManager.delete(newWorkspaceId); } catch {}
            if (runtimeRegistry) await runtimeRegistry.dispose(newWorkspaceId).catch(() => {});
          } catch {}
        }
        sendError(response, error, originInfo, path);
      }
      return true;
    }

    if (path === "/api/agent/sessions" && method === "GET") {
      if (!originInfo.missing && !originInfo.allowed) { sendJson(response, 403, { error: { code: "FORBIDDEN_ORIGIN", message: "Origin is not allowed" } }, originInfo); return true; }
      const token = getOwnerToken(request);
      if (!token) { sendJson(response, 401, { error: { code: "UNAUTHORIZED", message: "Ownership required" } }, originInfo); return true; }
      const ownerHash = hashOwnerToken(token);
      try {
        const list = await ownershipStore.listByOwner(ownerHash);
        const safe = list.map((r) => ({ sessionId: r.sessionId, createdAt: r.createdAt, lastAccessAt: r.lastAccessAt }));
        sendJson(response, 200, { sessions: safe }, originInfo);
      } catch (e) { sendError(response, e, originInfo, path); }
      return true;
    }

    const cancelMatch = /^\/api\/agent\/sessions\/([^/]+)\/runs\/([^/]+)\/cancel$/.exec(path);
    if (cancelMatch && method === "POST") {
      const [, sessionId, runId] = cancelMatch;
      if (!SESSION_ID_RE.test(sessionId) || !RUN_ID_RE.test(runId)) {
        sendError(response, Object.assign(new Error("Invalid id"), { status: 400, code: sessionId.match(SESSION_ID_RE) ? "INVALID_RUN_ID" : "INVALID_SESSION_ID" }), originInfo, path);
        return true;
      }
      if (!originInfo.allowed) { sendJson(response, 403, { error: { code: "FORBIDDEN_ORIGIN", message: "Origin is not allowed" } }, originInfo); return true; }
      const token = getOwnerToken(request);
      if (!token) { sendError(response, Object.assign(new Error("Agent session is not available"), { status: 404, code: "AGENT_SESSION_NOT_FOUND" }), originInfo, path); return true; }
      // A storage failure must not prevent the owner from stopping a running task.
      try { await ownershipStore.verify(sessionId, token); } catch (e) { sendError(response, e, originInfo, path); return true; }
      try {
        await controller.cancel(sessionId, runId);
        await ownershipStore.touch(sessionId);
        sendJson(response, 202, { sessionId, runId, status: "cancellation_requested" }, originInfo);
      } catch (e) { sendError(response, e, originInfo, path); }
      return true;
    }

    const deleteSessionMatch = /^\/api\/agent\/sessions\/([^/]+)$/.exec(path);
    if (deleteSessionMatch && method === "DELETE") {
      const sessionId = deleteSessionMatch[1];
      if (!SESSION_ID_RE.test(sessionId)) { sendError(response, Object.assign(new Error("Invalid session"), { status: 400, code: "INVALID_SESSION_ID" }), originInfo, path); return true; }
      if (!originInfo.allowed) { sendJson(response, 403, { error: { code: "FORBIDDEN_ORIGIN", message: "Origin is not allowed" } }, originInfo); return true; }
      const token = getOwnerToken(request);
      if (!token) { sendError(response, Object.assign(new Error("Agent session is not available"), { status: 404, code: "AGENT_SESSION_NOT_FOUND" }), originInfo, path); return true; }
      try { await ownershipStore.verify(sessionId, token); } catch (e) { sendError(response, e, originInfo, path); return true; }
      try {
        await cleanupSession(sessionId);
        sendJson(response, 200, { sessionId, status: "deleted" }, originInfo);
      } catch (e) { sendError(response, e, originInfo, path); }
      return true;
    }

    const uploadMatch = /^\/api\/agent\/sessions\/([^/]+)\/uploads(?:\/([^/]+))?(?:\/(chunks|complete))?(?:\/([0-9]+))?$/.exec(path);
    if (uploadMatch && (method === "POST" || method === "PUT" || method === "DELETE")) {
      const [, sessionId, uploadId, uploadAction, chunkIndexRaw] = uploadMatch;
      if (!SESSION_ID_RE.test(sessionId)) {
        sendError(response, Object.assign(new Error("Invalid session"), { status: 400, code: "INVALID_SESSION_ID" }), originInfo, path);
        return true;
      }
      const isCreate = method === "POST" && !uploadId;
      const isChunk = method === "PUT" && uploadId && uploadAction === "chunks" && chunkIndexRaw !== undefined;
      const isComplete = method === "POST" && uploadId && uploadAction === "complete";
      const isCancel = method === "DELETE" && uploadId && !uploadAction;
      if (!isCreate && !isChunk && !isComplete && !isCancel) return false;
      if (!originInfo.allowed) { sendJson(response, 403, { error: { code: "FORBIDDEN_ORIGIN", message: "Origin is not allowed" } }, originInfo); return true; }
      const uploadToken = getOwnerToken(request);
      if (!uploadToken) {
        sendError(response, Object.assign(new Error("Agent session is not available"), { status: 404, code: "AGENT_SESSION_NOT_FOUND" }), originInfo, path);
        return true;
      }
      try { await ownershipStore.verify(sessionId, uploadToken, { touch: true }); } catch (e) { sendError(response, e, originInfo, path); return true; }
      await maybeSweep();
      if (!chunkedUploads) {
        sendError(response, Object.assign(new Error("Upload was not found"), { status: 404, code: "AGENT_UPLOAD_NOT_FOUND" }), originInfo, path);
        return true;
      }
      try {
        if (isCreate) {
          let body;
          try { body = await readBoundedJson(request, 4096); } catch { throw Object.assign(new Error("Invalid request"), { status: 400, code: "INVALID_REQUEST" }); }
          const upload = await chunkedUploads.create({
            sessionId,
            originalName: body?.originalName,
            contentType: body?.contentType,
            totalSize: body?.totalSize,
          });
          sendJson(response, 201, { upload }, originInfo);
        } else if (isChunk) {
          const bytes = await readBoundedRaw(request, chunkedUploads.chunkSize);
          const result = await chunkedUploads.putChunk({ sessionId, uploadId, index: Number(chunkIndexRaw), bytes });
          sendJson(response, 200, { ...result }, originInfo);
        } else if (isComplete) {
          const file = await chunkedUploads.complete({
            sessionId,
            uploadId,
            ingest: async ({ originalName, contentType, stream }) => {
              const { workspace } = await resolveWorkspaceForSession(sessionId);
              return ingestionService.ingest({ workspaceId: workspace.id, originalName, contentType, body: stream });
            },
          });
          sendJson(response, 201, { file: publicFileForSession(sessionId, file) }, originInfo);
        } else {
          sendJson(response, 200, await chunkedUploads.cancel({ sessionId, uploadId }), originInfo);
        }
      } catch (e) { sendError(response, e, originInfo, path); }
      return true;
    }

    const sessionSubMatch = /^\/api\/agent\/sessions\/([^/]+)\/(files|runs)(?:\/([^/]+)(?:\/(preview|content))?)?$/.exec(path);
    if (!sessionSubMatch) return false;
    const [, sessionId, sub, subId, action] = sessionSubMatch;
    if (!SESSION_ID_RE.test(sessionId)) {
      sendError(response, Object.assign(new Error("Invalid session"), { status: 400, code: "INVALID_SESSION_ID" }), originInfo, path);
      return true;
    }

    if (sub === "files" || sub === "runs") {
      if (method === "POST" || method === "DELETE") {
        if (!originInfo.allowed) { sendJson(response, 403, { error: { code: "FORBIDDEN_ORIGIN", message: "Origin is not allowed" } }, originInfo); return true; }
      } else if (method === "GET") {
        if (!originInfo.missing && !originInfo.allowed) { sendJson(response, 403, { error: { code: "FORBIDDEN_ORIGIN", message: "Origin is not allowed" } }, originInfo); return true; }
      }
      const token = getOwnerToken(request);
      if (!token) {
        sendError(response, Object.assign(new Error("Agent session is not available"), { status: 404, code: "AGENT_SESSION_NOT_FOUND" }), originInfo, path);
        return true;
      }
      try { await ownershipStore.verify(sessionId, token, { touch: true }); } catch (e) { sendError(response, e, originInfo, path); return true; }
      await maybeSweep();

      if (sub === "files") {
        if (method === "GET" && !subId) {
          try {
            const { workspace } = await resolveWorkspaceForSession(sessionId);
            const files = await ingestionService.list(workspace.id);
            sendJson(response, 200, { files: files.map((file) => publicFileForSession(sessionId, file)) }, originInfo);
          } catch (e) { sendError(response, e, originInfo, path); }
          return true;
        }
        if (method === "GET" && subId && action === "preview") {
          try {
            const { workspace } = await resolveWorkspaceForSession(sessionId);
            const files = await ingestionService.list(workspace.id);
            const file = files.find((item) => item.fileId === subId);
            if (!file) throw Object.assign(new Error("File was not found"), { status: 404, code: "AGENT_FILE_NOT_FOUND" });
            const initialExtension = /\.([a-z0-9]+)$/i.exec(file.originalName)?.[1]?.toLowerCase();
            if (DOCUMENT_PREVIEW_EXTENSIONS.has(initialExtension)) {
              if (file.size > DEFAULT_DOCUMENT_LIMITS.maxDocumentBytes) throw Object.assign(new Error("File is too large to preview"), { status: 413, code: "AGENT_PREVIEW_TOO_LARGE" });
            } else {
              if (!isPreviewableFile(file)) throw Object.assign(new Error("This file type cannot be previewed"), { status: 415, code: "AGENT_PREVIEW_UNSUPPORTED" });
              if (file.size > MAX_PREVIEW_BYTES) throw Object.assign(new Error("File is too large to preview"), { status: 413, code: "AGENT_PREVIEW_TOO_LARGE" });
            }
            const { file: current, bytes } = await ingestionService.readFile({ workspaceId: workspace.id, fileId: subId });
            const extension = /\.([a-z0-9]+)$/i.exec(current.originalName)?.[1]?.toLowerCase();
            if (DOCUMENT_PREVIEW_EXTENSIONS.has(extension)) {
              if (current.size > DEFAULT_DOCUMENT_LIMITS.maxDocumentBytes) throw Object.assign(new Error("File is too large to preview"), { status: 413, code: "AGENT_PREVIEW_TOO_LARGE" });
              let parsed;
              try { parsed = await documentParsers.get(extension).parse(bytes, DEFAULT_DOCUMENT_LIMITS); }
              catch { throw Object.assign(new Error("Document cannot be previewed"), { status: 415, code: "AGENT_PREVIEW_UNSUPPORTED" }); }
              const text = parsed.render(current.originalName);
              sendJson(response, 200, { fileId: current.fileId, name: current.originalName, mime: current.contentType, size: current.size, truncated: parsed.truncated || text.length > 120_000, content: text.slice(0, 120_000), format: "extracted-text" }, originInfo);
              return true;
            }
            if (!isPreviewableFile(current)) throw Object.assign(new Error("This file type cannot be previewed"), { status: 415, code: "AGENT_PREVIEW_UNSUPPORTED" });
            if (current.size > MAX_PREVIEW_BYTES) throw Object.assign(new Error("File is too large to preview"), { status: 413, code: "AGENT_PREVIEW_TOO_LARGE" });
            let content;
            try { content = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
            catch { throw Object.assign(new Error("This file type cannot be previewed"), { status: 415, code: "AGENT_PREVIEW_UNSUPPORTED" }); }
            sendJson(response, 200, { fileId: current.fileId, name: current.originalName, mime: current.contentType, size: current.size, truncated: false, content, sha256: current.sha256 }, originInfo);
          } catch (e) { sendError(response, e, originInfo, path); }
          return true;
        }
        if (action === "preview") {
          sendError(response, Object.assign(new Error("Method not allowed"), { status: 405, code: "METHOD_NOT_ALLOWED" }), originInfo, path);
          return true;
        }
        if (method === "GET" && subId) {
          try {
            const { workspace } = await resolveWorkspaceForSession(sessionId);
            const { file, bytes } = await ingestionService.readFile({ workspaceId: workspace.id, fileId: subId });
            const fallbackName = file.originalName.replace(/[^\x20-\x7e]/g, "_").replace(/[\\\"]+/g, "_") || "download";
            const disposition = `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodeURIComponent(file.originalName)}`;
            response.writeHead(200, {
              "content-type": file.contentType || "application/octet-stream",
              "content-length": String(bytes.length),
              "content-disposition": disposition,
              "cache-control": "no-store",
              ...corsHeaders(originInfo.origin, originInfo.allowed),
            });
            response.end(bytes);
          } catch (e) { sendError(response, e, originInfo, path); }
          return true;
        }
        if (method === "DELETE" && subId) {
          try {
            const { workspace } = await resolveWorkspaceForSession(sessionId);
            await ingestionService.remove({ workspaceId: workspace.id, fileId: subId });
            response.writeHead(204, corsHeaders(originInfo.origin, originInfo.allowed));
            response.end();
          } catch (e) { sendError(response, e, originInfo, path); }
          return true;
        }
        if (method === "PUT" && subId && action === "content") {
          try {
            const { workspace } = await resolveWorkspaceForSession(sessionId);
            const body = await readBoundedJson(request, MAX_DIRECT_EDIT_BYTES + 4096);
            if (!body || typeof body.content !== "string" || typeof body.baseSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(body.baseSha256)) {
              throw Object.assign(new Error("Invalid request"), { status: 400, code: "INVALID_REQUEST" });
            }
            if (Buffer.byteLength(body.content, "utf8") > MAX_DIRECT_EDIT_BYTES) {
              throw Object.assign(new Error("File exceeds direct edit size limit"), { status: 413, code: "AGENT_FILE_TOO_LARGE" });
            }
            const current = await ingestionService.readFile({ workspaceId: workspace.id, fileId: subId });
            if (!isEditableTextFile(current.file)) throw Object.assign(new Error("File is not editable"), { status: 415, code: "AGENT_FILE_NOT_EDITABLE" });
            try { new TextDecoder("utf-8", { fatal: true }).decode(current.bytes); }
            catch { throw Object.assign(new Error("File is not valid UTF-8"), { status: 415, code: "AGENT_FILE_NOT_EDITABLE" }); }
            if (current.file.sha256 !== body.baseSha256) {
              throw Object.assign(new Error("File was modified by another operation"), { status: 409, code: "AGENT_FILE_EDIT_CONFLICT" });
            }
            const result = await ingestionService.writeEditableText({
              workspaceId: workspace.id,
              virtualPath: current.file.virtualPath,
              content: body.content,
              expected: { kind: "replaceIfVersion", version: body.baseSha256 },
            });
            const safeFile = {
              fileId: result.file.fileId,
              originalName: result.file.originalName,
              virtualPath: result.file.virtualPath,
              size: result.file.size,
              kind: result.file.kind,
              contentType: result.file.contentType,
              updatedAt: result.file.updatedAt,
              sha256: result.file.sha256,
            };
            sendJson(response, 200, { file: publicFileForSession(sessionId, safeFile), sha256: result.version }, originInfo);
          } catch (e) { sendError(response, e, originInfo, path); }
          return true;
        }
        if (method === "POST" && !subId) {
          const contentType = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
          try {
            const { workspace } = await resolveWorkspaceForSession(sessionId);
            if (contentType === "application/octet-stream") {
              const originalName = request.headers["x-snn-file-name"];
              if (typeof originalName !== "string" || originalName.length === 0) throw Object.assign(new Error("Filename is required"), { status: 400, code: "AGENT_FILE_INVALID" });
              const result = await ingestionService.ingest({ workspaceId: workspace.id, originalName, contentType: request.headers["x-snn-file-content-type"], body: request });
              sendJson(response, 201, { file: publicFileForSession(sessionId, result) }, originInfo);
            } else if (contentType?.startsWith("multipart/form-data")) {
              const boundaryMatch = request.headers["content-type"].match(/boundary=([^;]+)/);
              if (!boundaryMatch) throw Object.assign(new Error("Invalid multipart"), { status: 400, code: "INVALID_REQUEST" });
              const boundary = boundaryMatch[1].replace(/^"|"$/g, "");
              const fileData = await parseMultipartFile(request, boundary, PUBLIC_UPLOAD_MAX_BYTES);
              if (!fileData) throw Object.assign(new Error("File is required"), { status: 400, code: "AGENT_FILE_REQUIRED" });
              const result = await ingestionService.ingest({ workspaceId: workspace.id, originalName: fileData.filename, contentType: fileData.contentType, body: (async function*(){ yield fileData.data; })() });
              sendJson(response, 201, { file: publicFileForSession(sessionId, result) }, originInfo);
            } else {
              throw Object.assign(new Error("Invalid content type"), { status: 400, code: "INVALID_CONTENT_TYPE" });
            }
          } catch (e) { sendError(response, e, originInfo, path); }
          return true;
        }
        sendError(response, Object.assign(new Error("Method not allowed"), { status: 405, code: "METHOD_NOT_ALLOWED" }), originInfo, path);
        return true;
      }

      if (sub === "runs") {
        if (method === "POST" && !subId) {
          let body;
          try { body = await readBoundedJson(request, config.agent.maxBodyBytes); } catch (e) { sendError(response, e, originInfo, path); return true; }
          if (!body || typeof body.message !== "string") {
            sendError(response, Object.assign(new Error("Invalid request"), { status: 400, code: "INVALID_REQUEST" }), originInfo, path);
            return true;
          }
          const keys = Object.keys(body);
          const allowedRunKeys = new Set(["message", "attachments", "presetId", "skillId"]);
          if (
            keys.some(k => !allowedRunKeys.has(k)) ||
            (body.presetId !== undefined && (typeof body.presetId !== "string" || body.presetId.length === 0)) ||
            (body.skillId !== undefined && (typeof body.skillId !== "string" || body.skillId.length === 0))
          ) {
            sendError(response, Object.assign(new Error("Invalid request"), { status: 400, code: "INVALID_REQUEST" }), originInfo, path);
            return true;
          }
          const ownerHash = hashOwnerToken(token);
          const [globalActiveRuns, perOwnerActiveRuns] = await Promise.all([countActiveRuns(), countActiveRuns(ownerHash)]);
          if (perOwnerActiveRuns >= limits.maxActiveRunsPerOwner) { sendError(response, tooMany("AGENT_PUBLIC_RUN_LIMIT_PER_OWNER", "Too many active runs for this browser"), originInfo, path); return true; }
          if (globalActiveRuns >= limits.maxActiveRunsGlobal) { sendError(response, tooMany("AGENT_PUBLIC_RUN_LIMIT_GLOBAL", "Too many active runs"), originInfo, path); return true; }

          try {
            await resolveWorkspaceForSession(sessionId);
            const run = await controller.startRun(sessionId, {
              message: body.message,
              attachments: body.attachments,
              ...(body.presetId ? { presetId: body.presetId } : {}),
              ...(body.skillId ? { skillId: body.skillId } : {}),
            });
            await streamAgentSse({
              request,
              response,
              controller,
              sessionId,
              run,
              heartbeatMs: config.agent?.sseHeartbeatMs,
              extraHeaders: corsHeaders(originInfo.origin, originInfo.allowed),
            });
          } catch (e) { sendError(response, e, originInfo, path); }
          return true;
        }
        sendError(response, Object.assign(new Error("Method not allowed"), { status: 405, code: "METHOD_NOT_ALLOWED" }), originInfo, path);
        return true;
      }
    }

    return false;
  }

  function isPreviewableFile(file) {
    if (file.kind !== "text") return false;
    const extension = /\.([a-z0-9]+)$/i.exec(file.originalName)?.[1]?.toLowerCase();
    return extension === undefined || PREVIEW_EXTENSIONS.has(extension);
  }

  async function readBoundedRaw(request, maxBytes) {
    const chunks = [];
    let len = 0;
    for await (const chunk of request) {
      len += chunk.length;
      if (len > maxBytes) throw Object.assign(new Error("Chunk exceeds the negotiated chunk size"), { status: 413, code: "AGENT_CHUNK_TOO_LARGE" });
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async function parseMultipartFile(request, boundary, maxBytes) {
    const chunks = [];
    let len = 0;
    for await (const chunk of request) {
      len += chunk.length;
      if (len > maxBytes) throw Object.assign(new Error("Request too large"), { status: 413, code: "REQUEST_TOO_LARGE" });
      chunks.push(chunk);
    }
    const buffer = Buffer.concat(chunks);
    const delimiter = Buffer.from(`--${boundary}`, "ascii");
    const separator = Buffer.from("\r\n\r\n", "ascii");
    let position = 0;
    for (;;) {
      const boundaryIndex = buffer.indexOf(delimiter, position);
      if (boundaryIndex === -1) return null;
      let partStart = boundaryIndex + delimiter.length;
      if (buffer.subarray(partStart, partStart + 2).equals(Buffer.from("--", "ascii"))) return null;
      if (!buffer.subarray(partStart, partStart + 2).equals(Buffer.from("\r\n", "ascii"))) return null;
      partStart += 2;
      const nextBoundary = buffer.indexOf(delimiter, partStart);
      if (nextBoundary === -1) return null;
      let partEnd = nextBoundary;
      if (buffer.subarray(partEnd - 2, partEnd).equals(Buffer.from("\r\n", "ascii"))) partEnd -= 2;
      const part = buffer.subarray(partStart, partEnd);
      const headerEnd = part.indexOf(separator);
      if (headerEnd !== -1) {
        const headers = part.subarray(0, headerEnd).toString("utf8");
        const disposition = parseContentDisposition(headers);
        if (disposition?.name === "file" && disposition.filename) {
          const contentType = /^content-type:\s*([^\r\n]+)/im.exec(headers)?.[1].trim() ?? "application/octet-stream";
          return { filename: disposition.filename, contentType, data: part.subarray(headerEnd + separator.length) };
        }
      }
      position = nextBoundary;
    }
  }

  function parseContentDisposition(headers) {
    const value = /^content-disposition:\s*([^\r\n]+)/im.exec(headers)?.[1];
    if (!value || !/^form-data(?:;|$)/i.test(value)) return null;
    const parameters = new Map();
    for (const match of value.matchAll(/;\s*([^=;\s]+)=(?:"([^"]*)"|([^;\s]*))/g)) {
      parameters.set(match[1].toLowerCase(), match[2] ?? match[3]);
    }
    const encodedFilename = parameters.get("filename*");
    let filename = parameters.get("filename");
    if (encodedFilename?.toLowerCase().startsWith("utf-8''")) {
      try { filename = decodeURIComponent(encodedFilename.slice(7)); } catch { return null; }
    }
    return { name: parameters.get("name"), filename };
  }

  return { handlePublicRequest, isPublicAgentPath, maybeSweep, cleanupSession };
}

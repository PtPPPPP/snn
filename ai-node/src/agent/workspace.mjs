import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, posix, relative, resolve, sep, win32 } from "node:path";
import { ACCESS_MODES, classifyFileAccess, TEXT_EXTENSIONS } from "./documents/file-access.mjs";
import { readWorkspaceFileEntry } from "./documents/document-extraction-service.mjs";
import { documentError } from "./documents/limits.mjs";

/** Server-owned ceiling for UTF-8 text reads; shared with the attachment open path. */
export const MAX_WORKSPACE_TEXT_BYTES = 256 * 1024;
const MAX_DIRECTORY_ENTRIES = 512;

const MANIFEST = ".snn-workspace-files.json";
const LOCK_NAME = ".snn-workspace-manifest.lock";
const LOCK_OWNER = "owner.json";
const VERSION = 2;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const FILE_ID = /^snn-file-[a-z0-9-]{8,80}$/;
const STORED_NAME = /^\.snn-upload-[a-z0-9-]{8,80}$/;
const MAX_FILENAME_BYTES = 240;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_STALE_LOCK_MS = 30_000;
const DEFAULT_LEGACY_LOCK_GRACE_MS = 500;
const DEFAULT_LOCK_RETRY_MS = 10;
const DEFAULT_LOCK_RELEASE_RETRIES = 3;
const MAX_RELEASED_TOKENS = 1000;
const LIVE_LOCK_TOKENS = new Set();
const RELEASED_LOCK_TOKENS = new Set();

function rememberReleasedToken(token) {
  if (typeof token !== "string" || token.length === 0) return;
  if (RELEASED_LOCK_TOKENS.size >= MAX_RELEASED_TOKENS) {
    const oldest = RELEASED_LOCK_TOKENS.values().next().value;
    if (oldest !== undefined) RELEASED_LOCK_TOKENS.delete(oldest);
  }
  RELEASED_LOCK_TOKENS.add(token);
}

/** Server-owned workspace identities and canonical read-only filesystem boundary. */
export class WorkspaceManager {
  #workspaces = new Map();

  async register(root, { id = `snn-workspace-${randomUUID()}` } = {}) {
    const canonicalRoot = await realpath(root);
    const rootStat = await stat(canonicalRoot);
    if (!rootStat.isDirectory()) throw new TypeError("Workspace root must be a directory");
    if (typeof id !== "string" || !/^snn-workspace-[a-z0-9-]{3,80}$/.test(id)) throw new TypeError("Workspace id is invalid");
    if (this.#workspaces.has(id)) throw new Error("Workspace id already exists");
    const workspace = Object.freeze({ id, root: canonicalRoot });
    this.#workspaces.set(workspace.id, workspace);
    return workspace;
  }

  get(id) { return this.#workspaces.get(id); }

  resolve(id) {
    const workspace = this.get(id);
    if (!workspace) throw Object.assign(new Error("Unknown workspace"), { code: "SNN_WORKSPACE_NOT_FOUND" });
    return workspace;
  }

  async resolvePath(workspaceId, requestedPath) {
    const workspace = this.resolve(workspaceId);
    if (typeof requestedPath !== "string" || requestedPath.length === 0) throw invalidPath();
    if (requestedPath.startsWith(".snn-")) throw invalidPath();
    if (isAbsolute(requestedPath) || win32.isAbsolute(requestedPath) || /^[a-z]:/i.test(requestedPath) || requestedPath.startsWith("\\\\")) throw invalidPath();
    const candidate = resolve(workspace.root, requestedPath);
    if (!contains(workspace.root, candidate)) throw invalidPath();
    const canonical = await realpath(candidate);
    if (!contains(workspace.root, canonical)) throw invalidPath();
    return canonical;
  }

  async readText(workspaceId, requestedPath) {
    const path = await this.resolvePath(workspaceId, requestedPath);
    const entry = await lstat(path);
    if (!entry.isFile()) throw Object.assign(new Error("Workspace path is not a file"), { code: "SNN_WORKSPACE_NOT_FILE" });
    if (entry.size > MAX_WORKSPACE_TEXT_BYTES) throw Object.assign(new Error("Workspace file exceeds read limit"), { code: "SNN_WORKSPACE_FILE_TOO_LARGE" });
    const bytes = await readFile(path);
    if (bytes.includes(0)) throw Object.assign(new Error("Workspace file is binary"), { code: "SNN_WORKSPACE_BINARY_FILE" });
    return bytes.toString("utf8");
  }

  async list(workspaceId, requestedPath = ".") {
    const path = await this.resolvePath(workspaceId, requestedPath);
    const entries = await readdir(path, { withFileTypes: true });
    if (entries.length > MAX_DIRECTORY_ENTRIES) throw Object.assign(new Error("Workspace directory exceeds list limit"), { code: "SNN_WORKSPACE_DIRECTORY_TOO_LARGE" });
    return Object.freeze(entries.map((entry) => Object.freeze({ name: entry.name, type: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other" })));
  }

  delete(workspaceId) {
    this.#workspaces.delete(workspaceId);
  }

  get size() { return this.#workspaces.size; }
}

function contains(root, path) {
  const relation = relative(root, path);
  return relation === "" || (!relation.startsWith(`..${sep}`) && relation !== ".." && !isAbsolute(relation));
}

function invalidPath() {
  return Object.assign(new Error("Workspace path is outside the allowed boundary"), { code: "SNN_WORKSPACE_PATH_DENIED" });
}

/** Trusted server ingestion path. It is deliberately not an Agent tool. */
export class FileIngestionService {
  constructor({
    workspaceManager,
    maxUploadBytes = 1_048_576,
    maxFiles = 100,
    maxTotalBytes = 10_485_760,
    lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
    staleLockMs = DEFAULT_STALE_LOCK_MS,
    legacyLockGraceMs = DEFAULT_LEGACY_LOCK_GRACE_MS,
    lockRetryMs = DEFAULT_LOCK_RETRY_MS,
    lockReleaseRetries = DEFAULT_LOCK_RELEASE_RETRIES,
    lockRenewMs,
    now = Date.now,
    isPidAlive = isProcessAlive,
    onDiagnostic = null,
    logger = null,
    io = {},
  }) {
    this.workspaceManager = workspaceManager;
    this.maxUploadBytes = maxUploadBytes;
    this.maxFiles = maxFiles;
    this.maxTotalBytes = maxTotalBytes;
    this.lockTimeoutMs = lockTimeoutMs;
    this.staleLockMs = staleLockMs;
    this.legacyLockGraceMs = legacyLockGraceMs;
    this.lockRetryMs = lockRetryMs;
    this.lockReleaseRetries = Math.max(0, lockReleaseRetries);
    this.lockRenewMs = lockRenewMs ?? Math.max(10, Math.min(5_000, Math.floor(staleLockMs / 3)));
    this.now = now;
    this.isPidAlive = isPidAlive;
    this.onDiagnostic = typeof onDiagnostic === "function" ? onDiagnostic : null;
    this.logger = logger;
    this.io = { mkdir, writeFile, rename, rm, readFile, stat, readdir, ...io };
  }

  async ingest({ workspaceId, originalName, contentType = "application/octet-stream", body }) {
    const workspace = this.workspaceManager.resolve(workspaceId);
    const safeName = normalizeOriginalName(originalName);
    const bytes = await readBounded(body, this.maxUploadBytes);
    return this.#withWorkspaceLock(workspace, async (lockCtx) => {
      const manifest = await this.#load(workspace);
      if (manifest.files.length >= this.maxFiles || totalBytes(manifest.files) + bytes.length > this.maxTotalBytes) {
        throw code("AGENT_WORKSPACE_QUOTA_EXCEEDED", "Workspace quota exceeded");
      }
      if (manifest.files.some((file) => file.originalName === safeName || file.virtualPath === safeName)) {
        throw code("AGENT_FILE_CONFLICT", "A file with this name already exists");
      }
      const fileId = `snn-file-${randomUUID()}`;
      const storedName = `.snn-upload-${fileId.slice("snn-file-".length)}`;
      const stage = join(workspace.root, `.${fileId}.${randomUUID()}.stage`);
      const target = join(workspace.root, storedName);
      const kind = bytes.includes(0) ? "opaque" : "text";
      const file = Object.freeze({
        fileId,
        originalName: safeName,
        virtualPath: safeName,
        storedName,
        size: bytes.length,
        contentType: normalizeType(contentType),
        kind,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        updatedAt: this.now(),
      });
      try {
        await this.io.writeFile(stage, bytes, { flag: "wx" });
        await this.io.rename(stage, target);
        await this.#save(workspace, { schemaVersion: VERSION, files: [...manifest.files, file] }, { ...lockCtx, expectedFingerprint: manifest.fingerprint });
      } catch (error) {
        await this.io.rm(stage, { force: true }).catch(() => {});
        await this.io.rm(target, { force: true }).catch(() => {});
        throw error;
      }
      return publicFile(file);
    });
  }

  async list(workspaceId) {
    const workspace = this.workspaceManager.resolve(workspaceId);
    return (await this.#load(workspace)).files.map(publicFile);
  }

  async readFile({ workspaceId, fileId }) {
    if (!FILE_ID.test(fileId)) throw code("AGENT_FILE_NOT_FOUND", "File was not found");
    const workspace = this.workspaceManager.resolve(workspaceId);
    return this.#readConsistent(
      workspace,
      (manifest) => manifest.files.find((item) => item.fileId === fileId),
      async (file) => ({ file: publicFile(file), bytes: await this.#readValidatedBytes(workspace, file) }),
    );
  }

  async replaceFileBytes({ workspaceId, fileId, expectedVersion, bytes }) {
    if (!FILE_ID.test(fileId)) throw code("AGENT_FILE_NOT_FOUND", "File was not found");
    if (typeof expectedVersion !== "string" || !/^[a-f0-9]{64}$/i.test(expectedVersion)) throw code("AGENT_FILE_STALE", "File changed since it was read");
    if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) throw code("AGENT_FILE_INVALID", "Replacement file bytes are invalid");
    const replacement = Buffer.from(bytes);
    if (replacement.length === 0 || replacement.length > this.maxUploadBytes) throw code("AGENT_FILE_TOO_LARGE", "File exceeds upload limit");
    const workspace = this.workspaceManager.resolve(workspaceId);
    return this.#withWorkspaceLock(workspace, async (lockCtx) => {
      const manifest = await this.#load(workspace);
      const current = manifest.files.find((item) => item.fileId === fileId);
      if (!current) throw code("AGENT_FILE_NOT_FOUND", "File was not found");
      if (current.sha256 !== expectedVersion) throw code("AGENT_FILE_STALE", "File changed since it was read");
      await this.#readValidatedBytes(workspace, current);
      if (totalBytes(manifest.files) - current.size + replacement.length > this.maxTotalBytes) {
        throw code("AGENT_WORKSPACE_QUOTA_EXCEEDED", "Workspace quota exceeded");
      }

      const storedName = `.snn-upload-${randomUUID()}`;
      const stage = join(workspace.root, `.${fileId}.${randomUUID()}.stage`);
      const target = join(workspace.root, storedName);
      const next = Object.freeze({
        ...current,
        storedName,
        size: replacement.length,
        kind: "opaque",
        sha256: createHash("sha256").update(replacement).digest("hex"),
        updatedAt: this.now(),
      });
      try {
        await this.io.writeFile(stage, replacement, { flag: "wx" });
        await this.io.rename(stage, target);
        await this.#save(
          workspace,
          { schemaVersion: VERSION, files: manifest.files.map((item) => item.fileId === fileId ? next : item) },
          { ...lockCtx, expectedFingerprint: manifest.fingerprint },
        );
      } catch (error) {
        await this.io.rm(stage, { force: true }).catch(() => {});
        await this.io.rm(target, { force: true }).catch(() => {});
        throw error;
      }
      await this.io.rm(join(workspace.root, current.storedName), { force: true }).catch(() => {});
      return { operation: "update", previous: publicFile(current), file: publicFile(next), previousVersion: current.sha256, version: next.sha256 };
    });
  }

  async resolveVirtualPath({ workspaceId, virtualPath }) {
    const workspace = this.workspaceManager.resolve(workspaceId);
    const path = validateVirtualPath(virtualPath);
    const manifest = await this.#load(workspace);
    return { workspace, virtualPath: path, file: manifest.files.find((item) => item.virtualPath === path) };
  }

  async readEditableText({ workspaceId, virtualPath }) {
    const workspace = this.workspaceManager.resolve(workspaceId);
    const path = validateVirtualPath(virtualPath);
    return this.#readConsistent(
      workspace,
      (manifest) => manifest.files.find((item) => item.virtualPath === path),
      async (file) => ({ workspace, virtualPath: path, file, content: await this.#readEditableContent(workspace, file), version: file.sha256 }),
    );
  }

  async writeEditableText({ workspaceId, virtualPath, content, expected }) {
    if (typeof content !== "string") throw code("AGENT_FILE_NOT_EDITABLE", "File content must be text");
    const bytes = Buffer.from(content, "utf8");
    if (bytes.length > this.maxUploadBytes) throw code("AGENT_FILE_TOO_LARGE", "File exceeds editable size limit");
    const workspace = this.workspaceManager.resolve(workspaceId);
    const normalizedPath = validateVirtualPath(virtualPath);
    return this.#withWorkspaceLock(workspace, async (lockCtx) => {
      const manifest = await this.#load(workspace);
      const current = manifest.files.find((item) => item.virtualPath === normalizedPath);
      if (current?.kind !== undefined && !isEditableTextFile(current)) throw code("AGENT_FILE_NOT_EDITABLE", "File is not editable");
      if (!current && !isEditableTextPath(normalizedPath)) throw code("AGENT_FILE_NOT_EDITABLE", "File type is not editable");
      if (expected?.kind === "createIfAbsent" && current) throw code("AGENT_FILE_EXISTS", "File already exists");
      if (expected?.kind === "replaceIfVersion" && (!current || current.sha256 !== expected.version)) throw code("AGENT_FILE_STALE", "File changed since it was read");
      if (current) {
        if (totalBytes(manifest.files) - current.size + bytes.length > this.maxTotalBytes) {
          throw code("AGENT_WORKSPACE_QUOTA_EXCEEDED", "Workspace quota exceeded");
        }
      } else if (manifest.files.length >= this.maxFiles || totalBytes(manifest.files) + bytes.length > this.maxTotalBytes) {
        throw code("AGENT_WORKSPACE_QUOTA_EXCEEDED", "Workspace quota exceeded");
      }
      const before = current ? await this.#readEditableContent(workspace, current) : null;
      const fileId = current?.fileId ?? `snn-file-${randomUUID()}`;
      const storedName = `.snn-upload-${randomUUID()}`;
      const nextName = current?.originalName ?? normalizeOriginalName(posix.basename(normalizedPath));
      const next = Object.freeze({
        fileId,
        originalName: nextName,
        virtualPath: normalizedPath,
        storedName,
        size: bytes.length,
        contentType: current?.contentType ?? "text/plain",
        kind: "text",
        sha256: createHash("sha256").update(bytes).digest("hex"),
        updatedAt: this.now(),
      });
      const stage = join(workspace.root, `.${fileId}.${randomUUID()}.stage`);
      const target = join(workspace.root, storedName);
      try {
        await this.io.writeFile(stage, bytes, { flag: "wx" });
        await this.io.rename(stage, target);
        await this.#save(
          workspace,
          { schemaVersion: VERSION, files: [...manifest.files.filter((item) => item.fileId !== fileId), next] },
          { ...lockCtx, expectedFingerprint: manifest.fingerprint },
        );
      } catch (error) {
        await this.io.rm(stage, { force: true }).catch(() => {});
        await this.io.rm(target, { force: true }).catch(() => {});
        throw error;
      }
      if (current) await this.io.rm(join(workspace.root, current.storedName), { force: true }).catch(() => {});
      return { operation: current ? "update" : "create", file: next, before, after: content, version: next.sha256 };
    });
  }

  async remove({ workspaceId, fileId }) {
    if (!FILE_ID.test(fileId)) throw code("AGENT_FILE_NOT_FOUND", "File was not found");
    const workspace = this.workspaceManager.resolve(workspaceId);
    return this.#withWorkspaceLock(workspace, async (lockCtx) => {
      const manifest = await this.#load(workspace);
      const file = manifest.files.find((item) => item.fileId === fileId);
      if (!file) throw code("AGENT_FILE_NOT_FOUND", "File was not found");
      await this.#save(workspace, {
        schemaVersion: VERSION,
        files: manifest.files.filter((item) => item.fileId !== fileId),
      }, { ...lockCtx, expectedFingerprint: manifest.fingerprint });
      await this.io.rm(join(workspace.root, file.storedName), { force: true }).catch(() => {});
    });
  }

  async #readConsistent(workspace, findEntry, readEntry) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const manifest = await this.#load(workspace);
      const entry = findEntry(manifest);
      if (!entry) throw code("AGENT_FILE_NOT_FOUND", "File was not found");
      try {
        return await readEntry(entry);
      } catch (error) {
        if (error?.code === "ENOENT" && attempt < 3) {
          const latestManifest = await this.#load(workspace);
          const latest = findEntry(latestManifest);
          if (!latest) throw code("AGENT_FILE_NOT_FOUND", "File was not found");
          if (latest.storedName !== entry.storedName || latest.sha256 !== entry.sha256) continue;
        }
        throw error;
      }
    }
    throw code("AGENT_FILE_NOT_FOUND", "File was not found");
  }

  async #readValidatedBytes(workspace, file) {
    const target = join(workspace.root, file.storedName);
    const metadata = await this.io.stat(target);
    if (!metadata.isFile() || metadata.size !== file.size || metadata.size > this.maxUploadBytes) throw code("AGENT_FILE_MUTATED", "File integrity check failed");
    const bytes = await this.io.readFile(target);
    if (bytes.length !== file.size || createHash("sha256").update(bytes).digest("hex") !== file.sha256) throw code("AGENT_FILE_MUTATED", "File integrity check failed");
    return bytes;
  }

  async #readEditableContent(workspace, file) {
    if (!isEditableTextFile(file)) throw code("AGENT_FILE_NOT_EDITABLE", "File is not editable");
    const bytes = await this.io.readFile(join(workspace.root, file.storedName));
    if (bytes.length !== file.size || createHash("sha256").update(bytes).digest("hex") !== file.sha256 || bytes.includes(0)) {
      throw code("AGENT_FILE_MUTATED", "File integrity check failed");
    }
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { throw code("AGENT_FILE_NOT_EDITABLE", "File is not valid UTF-8"); }
  }

  async #load(workspace) {
    try {
      const raw = await this.io.readFile(join(workspace.root, MANIFEST), "utf8");
      const fingerprint = createHash("sha256").update(raw, "utf8").digest("hex");
      return { ...normalize(JSON.parse(raw)), fingerprint };
    } catch (error) {
      if (error?.code === "ENOENT") return { schemaVersion: VERSION, files: [], fingerprint: null };
      if (error?.code?.startsWith("AGENT_")) throw error;
      throw code("AGENT_FILE_MANIFEST_INVALID", "Workspace file inventory is invalid");
    }
  }

  async #readManifestFingerprint(workspace) {
    try {
      const raw = await this.io.readFile(join(workspace.root, MANIFEST), "utf8");
      return createHash("sha256").update(raw, "utf8").digest("hex");
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      throw error;
    }
  }

  async #withWorkspaceLock(workspace, operation) {
    const lock = join(workspace.root, LOCK_NAME);
    const ownerFile = join(lock, LOCK_OWNER);
    const token = randomUUID();
    const deadline = this.now() + this.lockTimeoutMs;

    for (;;) {
      try {
        await this.io.mkdir(lock);
        try {
          const startedAt = this.now();
          await this.io.writeFile(ownerFile, JSON.stringify({ token, pid: process.pid, createdAt: startedAt, heartbeatAt: startedAt }), { flag: "wx" });
        } catch (error) {
          await this.io.rm(lock, { recursive: true, force: true }).catch(() => {});
          throw error;
        }
        break;
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
        const reclaimed = await this.#tryReclaimStaleLock(workspace, lock, ownerFile);
        if (reclaimed) continue;
        if (this.now() >= deadline) throw code("AGENT_FILE_BUSY", "Workspace is busy");
        const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(this.lockRetryMs / 2)));
        await delay(this.lockRetryMs + jitter);
      }
    }

    LIVE_LOCK_TOKENS.add(token);
    let released = false;
    let renewTask = Promise.resolve();
    const renewLease = () => {
      if (released) return;
      renewTask = renewTask.then(async () => {
        if (released) return;
        const current = await this.#readLockOwner(ownerFile);
        if (!current || current.token !== token) return;
        const tmp = join(lock, `${LOCK_OWNER}.${randomUUID()}.tmp`);
        try {
          await this.io.writeFile(tmp, JSON.stringify({ token, pid: process.pid, createdAt: current.createdAt ?? this.now(), heartbeatAt: this.now() }), { flag: "wx" });
          if (released) {
            await this.io.rm(tmp, { force: true }).catch(() => {});
            return;
          }
          await this.io.rename(tmp, ownerFile);
        } catch {
          await this.io.rm(tmp, { force: true }).catch(() => {});
        }
      }).catch(() => {});
    };
    const renewTimer = this.lockRenewMs > 0 ? setInterval(renewLease, this.lockRenewMs) : null;
    renewTimer?.unref?.();

    let result;
    let operationError;
    let failed = false;
    try {
      result = await operation({ lock, ownerFile, token });
    } catch (error) {
      failed = true;
      operationError = error;
    }

    released = true;
    if (renewTimer) clearInterval(renewTimer);
    await renewTask.catch(() => {});

    let releaseError = null;
    let lastCheckedOwner = null;
    const maxAttempts = 1 + this.lockReleaseRetries;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const currentOwner = await this.#readLockOwner(ownerFile);
      lastCheckedOwner = currentOwner;
      if (currentOwner === null || currentOwner.token !== token) {
        releaseError = null;
        break;
      }
      try {
        await this.io.rm(lock, { recursive: true, force: true });
        releaseError = null;
        break;
      } catch (error) {
        releaseError = error;
        if (attempt + 1 < maxAttempts && this.lockRetryMs > 0) {
          await delay(this.lockRetryMs);
        }
      }
    }

    if (releaseError) {
      const currentOwner = await this.#readLockOwner(ownerFile);
      if (currentOwner !== null && currentOwner.token === token) {
        const tmp = join(lock, `${LOCK_OWNER}.${randomUUID()}.rel.tmp`);
        try {
          await this.io.writeFile(
            tmp,
            JSON.stringify({
              token,
              pid: process.pid,
              createdAt: currentOwner.createdAt ?? lastCheckedOwner?.createdAt ?? this.now(),
              heartbeatAt: currentOwner.heartbeatAt ?? this.now(),
              releasedAt: this.now(),
            }),
            { flag: "wx" },
          );
          const verifyOwner = await this.#readLockOwner(ownerFile);
          if (verifyOwner !== null && verifyOwner.token === token) {
            await this.io.rename(tmp, ownerFile);
          } else {
            await this.io.rm(tmp, { force: true }).catch(() => {});
          }
        } catch {
          await this.io.rm(tmp, { force: true }).catch(() => {});
        }
        rememberReleasedToken(token);
      }
      LIVE_LOCK_TOKENS.delete(token);
      const diagnostic = Object.freeze({
        kind: "lock_release_failed",
        workspaceId: workspace.id,
        token,
        code: typeof releaseError?.code === "string" ? releaseError.code : "LOCK_RELEASE_ERROR",
        message: releaseError?.message || String(releaseError),
        committed: !failed,
        at: this.now(),
      });
      try { this.onDiagnostic?.(diagnostic); } catch {}
      try { this.logger?.warn?.(JSON.stringify({ component: "workspace-lock", ...diagnostic })); } catch {}
    } else {
      LIVE_LOCK_TOKENS.delete(token);
    }

    if (failed) throw operationError;
    return result;
  }

  async #readLockOwner(ownerFile) {
    try {
      const parsed = JSON.parse(await this.io.readFile(ownerFile, "utf8"));
      if (parsed && typeof parsed.token === "string") return parsed;
      return { token: "", pid: null, createdAt: 0 };
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      return { malformed: true, pid: null, createdAt: 0 };
    }
  }

  async #tryReclaimStaleLock(workspace, lock, ownerFile) {
    let lockStats;
    try {
      lockStats = await this.io.stat(lock);
    } catch (error) {
      if (error?.code === "ENOENT") return true;
      return false;
    }
    if (!lockStats.isDirectory()) return false;

    const owner = await this.#readLockOwner(ownerFile);
    const now = this.now();
    let stale = false;
    if (owner === null) {
      const entries = await this.io.readdir(lock).catch(() => []);
      if (entries.length === 0 && now - lockStats.mtimeMs >= this.legacyLockGraceMs) {
        stale = true;
      }
    } else if (owner.malformed) {
      stale = now - lockStats.mtimeMs >= this.legacyLockGraceMs;
    } else if (LIVE_LOCK_TOKENS.has(owner.token)) {
      return false;
    } else if (RELEASED_LOCK_TOKENS.has(owner.token) || typeof owner.releasedAt === "number") {
      stale = true;
    } else if (Number.isInteger(owner.pid) && owner.pid > 0) {
      if (owner.pid === process.pid) {
        const lastBeat = typeof owner.heartbeatAt === "number" ? owner.heartbeatAt : owner.createdAt;
        stale = typeof lastBeat === "number" && now - lastBeat >= this.staleLockMs;
      } else {
        // Only crash-reclaim a PID-backed lock when that holder process has genuinely exited.
        if (this.isPidAlive(owner.pid)) return false;
        stale = true;
      }
    } else {
      const lastBeat = typeof owner.heartbeatAt === "number" ? owner.heartbeatAt : owner.createdAt;
      stale = typeof lastBeat === "number" && now - lastBeat >= this.staleLockMs;
    }

    if (!stale) return false;
    const reclaimTarget = join(workspace.root, `${LOCK_NAME}.reclaim-${randomUUID()}`);
    try {
      await this.io.rename(lock, reclaimTarget);
    } catch {
      return false;
    }
    if (owner?.token) RELEASED_LOCK_TOKENS.delete(owner.token);
    await this.io.rm(reclaimTarget, { recursive: true, force: true }).catch(() => {});
    return true;
  }

  async #save(workspace, manifest, lockCtx) {
    const temp = join(workspace.root, `${MANIFEST}.${process.pid}.${randomUUID()}.tmp`);
    try {
      await this.io.writeFile(temp, JSON.stringify(manifest), { flag: "wx" });
      if (lockCtx) {
        const currentOwner = await this.#readLockOwner(lockCtx.ownerFile);
        if (!currentOwner || currentOwner.token !== lockCtx.token) {
          throw code("AGENT_FILE_BUSY", "Workspace lock ownership was lost before commit");
        }
        const currentFingerprint = await this.#readManifestFingerprint(workspace);
        if (currentFingerprint !== lockCtx.expectedFingerprint) {
          throw code("AGENT_FILE_BUSY", "Workspace inventory changed before commit");
        }
      }
      await this.io.rename(temp, join(workspace.root, MANIFEST));
    } finally {
      await this.io.rm(temp, { force: true }).catch(() => {});
    }
  }
}

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}
function totalBytes(files) { return files.reduce((sum, file) => sum + file.size, 0); }
async function readBounded(body, max) { const chunks = []; let size = 0; for await (const chunk of body) { size += chunk.length; if (size > max) throw code("AGENT_FILE_TOO_LARGE", "File exceeds upload limit"); chunks.push(chunk); } return Buffer.concat(chunks); }

export function normalizeOriginalName(name) {
  if (typeof name !== "string") throw code("AGENT_FILE_INVALID", "Filename is invalid");
  const normalized = name.normalize("NFC");
  if (!isSafeOriginalName(normalized)) throw code("AGENT_FILE_INVALID", "Filename is invalid");
  return normalized;
}

function normalizeType(type) { return typeof type === "string" && type.length <= 128 ? type.toLowerCase() : "application/octet-stream"; }
export function isSafeOriginalName(name) { return typeof name === "string" && name.length > 0 && name === name.normalize("NFC") && Buffer.byteLength(name, "utf8") <= MAX_FILENAME_BYTES && name === basename(name) && !/[\\/\0-\x1f]/.test(name) && !/^[a-z]:/i.test(name) && !RESERVED.test(name) && !/[. ]$/.test(name); }

function normalize(value) {
  if (!value || (value.schemaVersion !== 1 && value.schemaVersion !== VERSION) || !Array.isArray(value.files)) {
    throw code("AGENT_FILE_MANIFEST_INVALID", "Workspace file inventory is invalid");
  }
  const ids = new Set();
  const paths = new Set();
  const files = [];
  for (const rawFile of value.files) {
    if (!rawFile || typeof rawFile !== "object" || Array.isArray(rawFile)) {
      throw code("AGENT_FILE_MANIFEST_INVALID", "Workspace file inventory is invalid");
    }
    if (!FILE_ID.test(rawFile.fileId) || ids.has(rawFile.fileId)) {
      throw code("AGENT_FILE_MANIFEST_INVALID", "Workspace file inventory is invalid");
    }
    if (typeof rawFile.originalName !== "string") {
      throw code("AGENT_FILE_MANIFEST_INVALID", "Workspace file inventory is invalid");
    }
    const rawOriginalName = rawFile.originalName.normalize("NFC");
    const rawVirtual = typeof rawFile.virtualPath === "string" ? rawFile.virtualPath.normalize("NFC") : rawOriginalName;
    if (!isSafeOriginalName(rawOriginalName) || !isSafeVirtualPath(rawVirtual)) {
      throw code("AGENT_FILE_MANIFEST_INVALID", "Workspace file inventory is invalid");
    }
    if (
      typeof rawFile.storedName !== "string" ||
      (!STORED_NAME.test(rawFile.storedName) && !isSafeOriginalName(rawFile.storedName.normalize("NFC"))) ||
      !Number.isSafeInteger(rawFile.size) ||
      rawFile.size < 0 ||
      typeof rawFile.contentType !== "string" ||
      (rawFile.kind !== "text" && rawFile.kind !== "opaque") ||
      typeof rawFile.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/i.test(rawFile.sha256)
    ) {
      throw code("AGENT_FILE_MANIFEST_INVALID", "Workspace file inventory is invalid");
    }

    let virtualPath = rawVirtual;
    let originalName = rawOriginalName;
    if (paths.has(virtualPath)) {
      virtualPath = disambiguateLegacyPath(rawVirtual, rawFile.fileId, paths);
      if (rawVirtual === rawOriginalName) {
        originalName = posix.basename(virtualPath);
      }
    }

    ids.add(rawFile.fileId);
    paths.add(virtualPath);
    files.push({
      ...rawFile,
      originalName,
      virtualPath,
      updatedAt: Number.isSafeInteger(rawFile.updatedAt) ? rawFile.updatedAt : 0,
    });
  }
  return { schemaVersion: VERSION, files };
}

function disambiguateLegacyPath(virtualPath, fileId, existingPaths) {
  const dir = posix.dirname(virtualPath);
  const base = posix.basename(virtualPath);
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : "";
  const shortId = fileId.slice(-8);

  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const suffix = attempt === 0 ? ` (${shortId})` : ` (${shortId}-${attempt})`;
    const candidateBase = truncateUtf8Stem(stem, MAX_FILENAME_BYTES - Buffer.byteLength(`${suffix}${ext}`, "utf8")) + suffix + ext;
    const candidatePath = dir === "." ? candidateBase : `${dir}/${candidateBase}`;
    if (!existingPaths.has(candidatePath) && isSafeOriginalName(candidateBase) && isSafeVirtualPath(candidatePath)) {
      return candidatePath;
    }
  }
  throw code("AGENT_FILE_MANIFEST_INVALID", "Workspace file inventory is invalid");
}

function truncateUtf8Stem(stem, maxBytes) {
  if (maxBytes <= 0) return "file";
  if (Buffer.byteLength(stem, "utf8") <= maxBytes) return stem;
  let out = "";
  for (const ch of stem) {
    if (Buffer.byteLength(out + ch, "utf8") > maxBytes) break;
    out += ch;
  }
  return out.replace(/[. ]+$/, "") || "file";
}

function publicFile(file) { return Object.freeze({ fileId: file.fileId, originalName: file.originalName, virtualPath: file.virtualPath, size: file.size, kind: file.kind, contentType: file.contentType, updatedAt: file.updatedAt ?? 0, sha256: file.sha256 }); }
function validateVirtualPath(value) {
  if (typeof value !== "string") throw code("AGENT_FILE_PATH_INVALID", "Workspace path is invalid");
  const normalized = value.normalize("NFC");
  if (!isSafeVirtualPath(normalized)) throw code("AGENT_FILE_PATH_INVALID", "Workspace path is invalid");
  return normalized;
}
function isSafeVirtualPath(value) { if (typeof value !== "string" || value.length === 0 || value !== value.normalize("NFC") || value.includes("\\") || /[\0-\x1f]/.test(value) || value.startsWith("/") || /^[a-z]:/i.test(value) || value.startsWith("//")) return false; const normalized = posix.normalize(value); return normalized === value && normalized !== "." && !normalized.split("/").some((segment) => segment.length === 0 || segment === "." || segment === ".."); }
export function isEditableTextFile(file) { return file.kind === "text" && isEditableTextPath(file.virtualPath ?? file.originalName); }
function isEditableTextPath(path) { const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase(); return extension === undefined || TEXT_EXTENSIONS.has(extension); }
function code(code, message) { return Object.assign(new Error(message), { code }); }

/** Unified fileId-based read path behind the workspace.open tool. */
export class WorkspaceFileOpener {
  #root;
  #documents;

  constructor({ root, documents }) {
    if (typeof root !== "string" || root.length === 0) throw new TypeError("root is required");
    if (!documents || typeof documents.extract !== "function") throw new TypeError("documents service is required");
    this.#root = root;
    this.#documents = documents;
  }

  async open(fileId) {
    try {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const entry = await readWorkspaceFileEntry(this.#root, fileId);
        const accessMode = classifyFileAccess(entry);
        if (accessMode === ACCESS_MODES.documentExtract) return await this.#documents.extract(fileId);
        if (accessMode !== ACCESS_MODES.textRead) throw documentError("AGENT_DOCUMENT_UNSUPPORTED");
        try {
          return await this.#openText(entry);
        } catch (error) {
          if (error?.code === "AGENT_DOCUMENT_NOT_FOUND" && attempt < 3) {
            const latest = await readWorkspaceFileEntry(this.#root, fileId);
            if (latest.storedName !== entry.storedName || latest.sha256 !== entry.sha256) continue;
          }
          throw error;
        }
      }
      throw documentError("AGENT_DOCUMENT_NOT_FOUND");
    } catch (error) {
      throw typeof error?.code === "string" && error.code.startsWith("AGENT_DOCUMENT_") ? error : documentError("AGENT_DOCUMENT_INVALID");
    }
  }

  async #openText(entry) {
    const path = join(this.#root, entry.storedName);
    let stats;
    try { stats = await lstat(path); }
    catch { throw documentError("AGENT_DOCUMENT_NOT_FOUND"); }
    if (!stats.isFile()) throw documentError("AGENT_DOCUMENT_NOT_FOUND");
    if (stats.size > MAX_WORKSPACE_TEXT_BYTES || entry.size > MAX_WORKSPACE_TEXT_BYTES) throw documentError("AGENT_DOCUMENT_TOO_LARGE");
    const bytes = await readFile(path);
    if (bytes.length !== entry.size) throw documentError("AGENT_DOCUMENT_INVALID");
    if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) throw documentError("AGENT_DOCUMENT_INVALID");
    if (bytes.includes(0)) throw documentError("AGENT_DOCUMENT_INVALID");
    return bytes.toString("utf8");
  }
}

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, posix } from "node:path";
import { TEXT_EXTENSIONS } from "../documents/file-access.mjs";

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
    this.io = { mkdir, writeFile, rename, rm, readFile, stat, readdir, ...io };
  }

  async ingest({ workspaceId, originalName, contentType = "application/octet-stream", body }) {
    const workspace = this.workspaceManager.resolve(workspaceId);
    const safeName = normalizeOriginalName(originalName);
    const bytes = await readBounded(body, this.maxUploadBytes);
    return this.#withWorkspaceLock(workspace, async () => {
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
        updatedAt: Date.now(),
      });
      try {
        await this.io.writeFile(stage, bytes, { flag: "wx" });
        await this.io.rename(stage, target);
        await this.#save(workspace, { schemaVersion: VERSION, files: [...manifest.files, file] });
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
    const manifest = await this.#load(workspace);
    const file = manifest.files.find((item) => item.fileId === fileId);
    if (!file) throw code("AGENT_FILE_NOT_FOUND", "File was not found");
    const bytes = await this.#readValidatedBytes(workspace, file);
    return { file: publicFile(file), bytes };
  }

  /**
   * Atomically replaces a manifest-managed binary file while keeping its
   * server-assigned file id and virtual path. This is intentionally a
   * server-owned primitive; generic DSH filesystem tools remain text-only.
   */
  async replaceFileBytes({ workspaceId, fileId, expectedVersion, bytes }) {
    if (!FILE_ID.test(fileId)) throw code("AGENT_FILE_NOT_FOUND", "File was not found");
    if (typeof expectedVersion !== "string" || !/^[a-f0-9]{64}$/i.test(expectedVersion)) throw code("AGENT_FILE_STALE", "File changed since it was read");
    if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) throw code("AGENT_FILE_INVALID", "Replacement file bytes are invalid");
    const replacement = Buffer.from(bytes);
    if (replacement.length === 0 || replacement.length > this.maxUploadBytes) throw code("AGENT_FILE_TOO_LARGE", "File exceeds upload limit");
    const workspace = this.workspaceManager.resolve(workspaceId);
    return this.#withWorkspaceLock(workspace, async () => {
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
        updatedAt: Date.now(),
      });
      try {
        await this.io.writeFile(stage, replacement, { flag: "wx" });
        await this.io.rename(stage, target);
        await this.#save(workspace, { schemaVersion: VERSION, files: manifest.files.map((item) => item.fileId === fileId ? next : item) });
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
    const resolved = await this.resolveVirtualPath({ workspaceId, virtualPath });
    if (!resolved.file) throw code("AGENT_FILE_NOT_FOUND", "File was not found");
    const content = await this.#readEditableContent(resolved.workspace, resolved.file);
    return { ...resolved, content, version: resolved.file.sha256 };
  }

  async writeEditableText({ workspaceId, virtualPath, content, expected }) {
    if (typeof content !== "string") throw code("AGENT_FILE_NOT_EDITABLE", "File content must be text");
    const bytes = Buffer.from(content, "utf8");
    if (bytes.length > this.maxUploadBytes) throw code("AGENT_FILE_TOO_LARGE", "File exceeds editable size limit");
    const workspace = this.workspaceManager.resolve(workspaceId);
    const normalizedPath = validateVirtualPath(virtualPath);
    return this.#withWorkspaceLock(workspace, async () => {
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
        updatedAt: Date.now(),
      });
      const stage = join(workspace.root, `.${fileId}.${randomUUID()}.stage`);
      const target = join(workspace.root, storedName);
      try {
        await this.io.writeFile(stage, bytes, { flag: "wx" });
        await this.io.rename(stage, target);
        await this.#save(workspace, { schemaVersion: VERSION, files: [...manifest.files.filter((item) => item.fileId !== fileId), next] });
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
    return this.#withWorkspaceLock(workspace, async () => {
      const manifest = await this.#load(workspace);
      const file = manifest.files.find((item) => item.fileId === fileId);
      if (!file) throw code("AGENT_FILE_NOT_FOUND", "File was not found");
      // Publish the updated manifest first so a failed write leaves the old
      // content intact and retryable instead of leaving a dangling entry.
      await this.#save(workspace, {
        schemaVersion: VERSION,
        files: manifest.files.filter((item) => item.fileId !== fileId),
      });
      await this.io.rm(join(workspace.root, file.storedName), { force: true }).catch(() => {});
    });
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
      return normalize(JSON.parse(await this.io.readFile(join(workspace.root, MANIFEST), "utf8")));
    } catch (error) {
      if (error?.code === "ENOENT") return { schemaVersion: VERSION, files: [] };
      if (error?.code?.startsWith("AGENT_")) throw error;
      throw code("AGENT_FILE_MANIFEST_INVALID", "Workspace file inventory is invalid");
    }
  }

  async #withWorkspaceLock(workspace, operation) {
    const lock = join(workspace.root, LOCK_NAME);
    const ownerFile = join(lock, LOCK_OWNER);
    const token = randomUUID();
    const deadline = Date.now() + this.lockTimeoutMs;

    for (;;) {
      try {
        await this.io.mkdir(lock);
        try {
          await this.io.writeFile(ownerFile, JSON.stringify({ token, pid: process.pid, createdAt: Date.now() }), { flag: "wx" });
        } catch (error) {
          await this.io.rm(lock, { recursive: true, force: true }).catch(() => {});
          throw error;
        }
        break;
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
        const reclaimed = await this.#tryReclaimStaleLock(workspace, lock, ownerFile);
        if (reclaimed) continue;
        if (Date.now() >= deadline) throw code("AGENT_FILE_BUSY", "Workspace is busy");
        const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(this.lockRetryMs / 2)));
        await delay(this.lockRetryMs + jitter);
      }
    }

    let result;
    let operationError;
    let failed = false;
    try {
      result = await operation();
    } catch (error) {
      failed = true;
      operationError = error;
    }

    try {
      const currentOwner = await this.#readLockOwner(ownerFile);
      if (currentOwner === null || currentOwner.token === token) {
        await this.io.rm(lock, { recursive: true, force: true });
      }
    } catch (releaseError) {
      if (!failed) throw releaseError;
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
    const now = Date.now();
    let stale = false;
    if (owner === null) {
      // A lock directory without owner.json is either a brand-new writer about to
      // write owner.json or an empty lock dir left behind by an older release.
      const entries = await this.io.readdir(lock).catch(() => []);
      if (entries.length === 0 && now - lockStats.mtimeMs >= this.legacyLockGraceMs) {
        stale = true;
      }
    } else if (owner.malformed) {
      stale = now - lockStats.mtimeMs >= this.legacyLockGraceMs;
    } else {
      const deadOwner = Number.isInteger(owner.pid) && owner.pid > 0 && owner.pid !== process.pid && !isProcessAlive(owner.pid);
      const expired = typeof owner.createdAt === "number" && now - owner.createdAt >= this.staleLockMs;
      stale = deadOwner || expired;
    }

    if (!stale) return false;
    const reclaimTarget = join(workspace.root, `${LOCK_NAME}.reclaim-${randomUUID()}`);
    try {
      await this.io.rename(lock, reclaimTarget);
    } catch {
      return false;
    }
    await this.io.rm(reclaimTarget, { recursive: true, force: true }).catch(() => {});
    return true;
  }

  async #save(workspace, manifest) {
    const temp = join(workspace.root, `${MANIFEST}.${process.pid}.${randomUUID()}.tmp`);
    try {
      await this.io.writeFile(temp, JSON.stringify(manifest), { flag: "wx" });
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

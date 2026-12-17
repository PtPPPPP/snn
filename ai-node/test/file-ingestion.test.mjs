import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceManager } from "../src/agent/workspace.mjs";
import { FileIngestionService } from "../src/agent/workspace.mjs";
import { PUBLIC_UPLOAD_MAX_BYTES } from "../src/agent/bff.mjs";

function body(bytes) { return (async function* () { yield Buffer.from(bytes); })(); }

test("ingestion stores safe inventory with bounded filenames and opaque binaries", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-ingest-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new WorkspaceManager();
  const workspace = await manager.register(root, { id: "snn-workspace-ingest" });
  const service = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 8, maxFiles: 2, maxTotalBytes: 12 });
  const first = await service.ingest({ workspaceId: workspace.id, originalName: "report.txt", contentType: "text/plain", body: body("hello") });
  await assert.rejects(() => service.ingest({ workspaceId: workspace.id, originalName: "report.txt", body: body(Buffer.from([0, 1])) }), (error) => error.code === "AGENT_FILE_CONFLICT");
  const second = await service.ingest({ workspaceId: workspace.id, originalName: "opaque.bin", body: body(Buffer.from([0, 1])) });
  assert.equal(second.kind, "opaque");
  assert.deepEqual(await service.list(workspace.id), [first, second]);
  await assert.rejects(() => service.ingest({ workspaceId: workspace.id, originalName: "../evil.txt", body: body("x") }), (error) => error.code === "AGENT_FILE_INVALID");
  await assert.rejects(() => service.ingest({ workspaceId: workspace.id, originalName: "big.txt", body: body("123456789") }), (error) => error.code === "AGENT_FILE_TOO_LARGE");
  await service.remove({ workspaceId: workspace.id, fileId: first.fileId });
  assert.deepEqual(await service.list(workspace.id), [second]);
});

test("file retrieval returns verified bytes and rejects mutation or unknown ids", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-retrieve-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new WorkspaceManager();
  const workspace = await manager.register(root, { id: "snn-workspace-retrieve" });
  const service = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 64 });
  const uploaded = await service.ingest({ workspaceId: workspace.id, originalName: "result.md", contentType: "text/markdown", body: body("before") });
  const result = await service.readFile({ workspaceId: workspace.id, fileId: uploaded.fileId });
  assert.deepEqual(result.file, uploaded);
  assert.equal(result.bytes.toString("utf8"), "before");
  await assert.rejects(() => service.readFile({ workspaceId: workspace.id, fileId: "snn-file-unknown-0000-4000-8000-000000000000" }), (error) => error.code === "AGENT_FILE_NOT_FOUND");
  const manifest = JSON.parse(await readFile(join(root, ".snn-workspace-files.json"), "utf8"));
  await writeFile(join(root, manifest.files[0].storedName), "tampered");
  await assert.rejects(() => service.readFile({ workspaceId: workspace.id, fileId: uploaded.fileId }), (error) => error.code === "AGENT_FILE_MUTATED");
});

test("manifest-managed text mutation preserves fileId and rejects stale or escaping paths", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-edit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new WorkspaceManager();
  const workspace = await manager.register(root, { id: "snn-workspace-edit" });
  const service = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 64 });
  const uploaded = await service.ingest({ workspaceId: workspace.id, originalName: "notes.md", contentType: "text/markdown", body: body("version one") });
  const initial = await service.readEditableText({ workspaceId: workspace.id, virtualPath: "notes.md" });
  const edited = await service.writeEditableText({ workspaceId: workspace.id, virtualPath: "notes.md", content: "version two", expected: { kind: "replaceIfVersion", version: initial.version } });
  assert.equal(edited.file.fileId, uploaded.fileId);
  assert.notEqual(edited.file.sha256, initial.version);
  assert.equal((await service.readEditableText({ workspaceId: workspace.id, virtualPath: "notes.md" })).content, "version two");
  assert.equal((await service.readFile({ workspaceId: workspace.id, fileId: uploaded.fileId })).bytes.toString("utf8"), "version two");
  await assert.rejects(() => service.writeEditableText({ workspaceId: workspace.id, virtualPath: "notes.md", content: "stale", expected: { kind: "replaceIfVersion", version: initial.version } }), (error) => error.code === "AGENT_FILE_STALE");
  const created = await service.writeEditableText({ workspaceId: workspace.id, virtualPath: "docs/summary.md", content: "created", expected: { kind: "createIfAbsent" } });
  assert.equal(created.operation, "create");
  assert.equal((await service.resolveVirtualPath({ workspaceId: workspace.id, virtualPath: "docs/summary.md" })).file.fileId, created.file.fileId);
  await assert.rejects(() => service.resolveVirtualPath({ workspaceId: workspace.id, virtualPath: "../outside.txt" }), (error) => error.code === "AGENT_FILE_PATH_INVALID");
  await assert.rejects(() => service.writeEditableText({ workspaceId: workspace.id, virtualPath: "notes.md", content: "new", expected: { kind: "createIfAbsent" } }), (error) => error.code === "AGENT_FILE_EXISTS");
  await service.ingest({ workspaceId: workspace.id, originalName: "report.pdf", contentType: "application/pdf", body: body("%PDF-1.4") });
  await assert.rejects(() => service.writeEditableText({ workspaceId: workspace.id, virtualPath: "report.pdf", content: "corrupt", expected: undefined }), (error) => error.code === "AGENT_FILE_NOT_EDITABLE");
});

test("a v1 manifest upgrades to v2 on mutation and survives a fresh service reload", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-v1-migrate-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new WorkspaceManager();
  const workspace = await manager.register(root, { id: "snn-workspace-v1-migrate" });
  const fileId = "snn-file-11111111-1111-4111-8111-111111111111";
  const storedName = ".snn-upload-11111111-1111-4111-8111-111111111111";
  const original = Buffer.from("legacy version", "utf8");
  await writeFile(join(root, storedName), original);
  await writeFile(join(root, ".snn-workspace-files.json"), JSON.stringify({ schemaVersion: 1, files: [{ fileId, originalName: "legacy.md", storedName, size: original.length, contentType: "text/markdown", kind: "text", sha256: createHash("sha256").update(original).digest("hex") }] }));
  const service = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 64 });
  const before = await service.readEditableText({ workspaceId: workspace.id, virtualPath: "legacy.md" });
  await service.writeEditableText({ workspaceId: workspace.id, virtualPath: "legacy.md", content: "migrated version", expected: { kind: "replaceIfVersion", version: before.version } });
  const manifest = JSON.parse(await readFile(join(root, ".snn-workspace-files.json"), "utf8"));
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(manifest.files[0].fileId, fileId);
  assert.equal(manifest.files[0].virtualPath, "legacy.md");
  const reloaded = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 64 });
  assert.equal((await reloaded.readEditableText({ workspaceId: workspace.id, virtualPath: "legacy.md" })).content, "migrated version");
});

test("copy-on-write keeps the prior manifest authoritative across storage failure windows", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-cow-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new WorkspaceManager();
  const workspace = await manager.register(root, { id: "snn-workspace-cow-test" });
  const base = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 64 });
  await base.ingest({ workspaceId: workspace.id, originalName: "notes.md", contentType: "text/markdown", body: body("old") });
  const old = await base.readEditableText({ workspaceId: workspace.id, virtualPath: "notes.md" });
  const failBlob = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 64, io: { writeFile: async (path, ...args) => { if (String(path).endsWith(".stage")) throw new Error("blob write failed"); return writeFile(path, ...args); } } });
  await assert.rejects(() => failBlob.writeEditableText({ workspaceId: workspace.id, virtualPath: "notes.md", content: "new", expected: { kind: "replaceIfVersion", version: old.version } }));
  assert.equal((await base.readEditableText({ workspaceId: workspace.id, virtualPath: "notes.md" })).content, "old");
  const failManifest = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 64, io: { rename: async (from, to) => { if (String(to).endsWith(".snn-workspace-files.json")) throw new Error("manifest publish failed"); return rename(from, to); } } });
  await assert.rejects(() => failManifest.writeEditableText({ workspaceId: workspace.id, virtualPath: "notes.md", content: "new", expected: { kind: "replaceIfVersion", version: old.version } }));
  assert.equal((await base.readEditableText({ workspaceId: workspace.id, virtualPath: "notes.md" })).content, "old");
  const oldStored = (await base.resolveVirtualPath({ workspaceId: workspace.id, virtualPath: "notes.md" })).file.storedName;
  const cleanupFailure = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 64, io: { rm: async (path, options) => { if (String(path).endsWith(oldStored)) throw new Error("old cleanup failed"); return rm(path, options); } } });
  await cleanupFailure.writeEditableText({ workspaceId: workspace.id, virtualPath: "notes.md", content: "new", expected: { kind: "replaceIfVersion", version: old.version } });
  assert.equal((await base.readEditableText({ workspaceId: workspace.id, virtualPath: "notes.md" })).content, "new");
});

test("production upload ceiling accepts large files and stays aligned across layers", async (t) => {
  // Regression for the 50MB upload limit: files well above the old 10MB
  // boundary must ingest cleanly, and the public BFF request cap must
  // never undercut the production ingestion cap.
  const root = await mkdtemp(join(tmpdir(), "snn-ingest-big-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new WorkspaceManager();
  const workspace = await manager.register(root, { id: "snn-workspace-big" });
  const service = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 52_428_800, maxTotalBytes: 524_288_000 });

  const elevenMiB = Buffer.alloc(11 * 1024 * 1024, 97);
  const uploaded = await service.ingest({ workspaceId: workspace.id, originalName: "big.log", contentType: "text/plain", body: body(elevenMiB) });
  assert.equal(uploaded.size, elevenMiB.length);

  const overLimit = Buffer.alloc(52_428_801, 98);
  await assert.rejects(() => service.ingest({ workspaceId: workspace.id, originalName: "huge.log", body: body(overLimit) }), (error) => error.code === "AGENT_FILE_TOO_LARGE");

  assert.ok(PUBLIC_UPLOAD_MAX_BYTES >= 52_428_800, "public BFF upload cap must cover the 50MB production limit");
});

test("deterministic concurrent uploads, edits, version conflicts, quota enforcement, and failed-delete recovery", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-ingest-conc-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new WorkspaceManager();
  const workspace = await manager.register(root, { id: "snn-workspace-conc" });

  // 1. Interleave two concurrent valid uploads deterministically inside manifest load
  let releaseFirst;
  const firstEntered = new Promise((resolve) => { releaseFirst = resolve; });
  let pauseFirst;
  const firstCanProceed = new Promise((resolve) => { pauseFirst = resolve; });
  let manifestReads = 0;
  const interleaved = new FileIngestionService({
    workspaceManager: manager,
    maxUploadBytes: 1024,
    maxFiles: 10,
    maxTotalBytes: 4096,
    io: {
      readFile: async (path, encoding) => {
        if (String(path).endsWith(".snn-workspace-files.json") && manifestReads === 0) {
          manifestReads += 1;
          releaseFirst();
          await firstCanProceed;
        }
        return readFile(path, encoding);
      },
    },
  });
  const uploadA = interleaved.ingest({ workspaceId: workspace.id, originalName: "alpha.txt", body: body("ALPHA_BODY") });
  await firstEntered;
  const uploadB = interleaved.ingest({ workspaceId: workspace.id, originalName: "beta.txt", body: body("BETA_BODY") });
  await new Promise((r) => setTimeout(r, 30));
  pauseFirst();
  const [resA, resB] = await Promise.all([uploadA, uploadB]);
  const listed = await interleaved.list(workspace.id);
  assert.equal(listed.length, 2);
  assert.equal((await interleaved.readFile({ workspaceId: workspace.id, fileId: resA.fileId })).bytes.toString("utf8"), "ALPHA_BODY");
  assert.equal((await interleaved.readFile({ workspaceId: workspace.id, fileId: resB.fileId })).bytes.toString("utf8"), "BETA_BODY");

  // 2. Concurrent text edits to different files both survive; same-file same-version conflicts
  await interleaved.writeEditableText({ workspaceId: workspace.id, virtualPath: "doc1.md", content: "v1-one", expected: { kind: "createIfAbsent" } });
  await interleaved.writeEditableText({ workspaceId: workspace.id, virtualPath: "doc2.md", content: "v1-two", expected: { kind: "createIfAbsent" } });
  const d1 = await interleaved.readEditableText({ workspaceId: workspace.id, virtualPath: "doc1.md" });
  const d2 = await interleaved.readEditableText({ workspaceId: workspace.id, virtualPath: "doc2.md" });
  await Promise.all([
    interleaved.writeEditableText({ workspaceId: workspace.id, virtualPath: "doc1.md", content: "v2-one", expected: { kind: "replaceIfVersion", version: d1.version } }),
    interleaved.writeEditableText({ workspaceId: workspace.id, virtualPath: "doc2.md", content: "v2-two", expected: { kind: "replaceIfVersion", version: d2.version } }),
  ]);
  assert.equal((await interleaved.readEditableText({ workspaceId: workspace.id, virtualPath: "doc1.md" })).content, "v2-one");
  assert.equal((await interleaved.readEditableText({ workspaceId: workspace.id, virtualPath: "doc2.md" })).content, "v2-two");

  const d1Latest = await interleaved.readEditableText({ workspaceId: workspace.id, virtualPath: "doc1.md" });
  const sameVerResults = await Promise.allSettled([
    interleaved.writeEditableText({ workspaceId: workspace.id, virtualPath: "doc1.md", content: "winner", expected: { kind: "replaceIfVersion", version: d1Latest.version } }),
    interleaved.writeEditableText({ workspaceId: workspace.id, virtualPath: "doc1.md", content: "loser", expected: { kind: "replaceIfVersion", version: d1Latest.version } }),
  ]);
  assert.equal(sameVerResults.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(sameVerResults.filter((r) => r.status === "rejected" && r.reason?.code === "AGENT_FILE_STALE").length, 1);

  // 3. Quota enforcement on file count and total bytes (ingest, writeEditableText, replaceFileBytes)
  const quotaRoot = await mkdtemp(join(tmpdir(), "snn-ingest-quota-"));
  t.after(() => rm(quotaRoot, { recursive: true, force: true }));
  const qWs = await manager.register(quotaRoot, { id: "snn-workspace-quota" });
  const quotaSvc = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 100, maxFiles: 2, maxTotalBytes: 12 });
  const q1 = await quotaSvc.ingest({ workspaceId: qWs.id, originalName: "q1.txt", body: body("123456") });
  await assert.rejects(() => quotaSvc.writeEditableText({ workspaceId: qWs.id, virtualPath: "q2.txt", content: "1234567", expected: { kind: "createIfAbsent" } }), (e) => e.code === "AGENT_WORKSPACE_QUOTA_EXCEEDED");
  await quotaSvc.writeEditableText({ workspaceId: qWs.id, virtualPath: "q2.txt", content: "12345", expected: { kind: "createIfAbsent" } });
  await assert.rejects(() => quotaSvc.writeEditableText({ workspaceId: qWs.id, virtualPath: "q3.txt", content: "a", expected: { kind: "createIfAbsent" } }), (e) => e.code === "AGENT_WORKSPACE_QUOTA_EXCEEDED");
  await assert.rejects(() => quotaSvc.replaceFileBytes({ workspaceId: qWs.id, fileId: q1.fileId, expectedVersion: q1.sha256, bytes: Buffer.from("12345678") }), (e) => e.code === "AGENT_WORKSPACE_QUOTA_EXCEEDED");

  // 4. Delete failure preserves readable old content and remains retryable
  const failDeleteSave = new FileIngestionService({
    workspaceManager: manager,
    maxUploadBytes: 1024,
    io: {
      rename: async (from, to) => {
        if (String(to).endsWith(".snn-workspace-files.json")) throw new Error("disk full on manifest");
        return rename(from, to);
      },
    },
  });
  await assert.rejects(() => failDeleteSave.remove({ workspaceId: workspace.id, fileId: resA.fileId }), /disk full/);
  assert.equal((await interleaved.readFile({ workspaceId: workspace.id, fileId: resA.fileId })).bytes.toString("utf8"), "ALPHA_BODY");
  await interleaved.remove({ workspaceId: workspace.id, fileId: resA.fileId });
  await assert.rejects(() => interleaved.readFile({ workspaceId: workspace.id, fileId: resA.fileId }), (e) => e.code === "AGENT_FILE_NOT_FOUND");
});

test("workspace lock recovers legacy/stale locks without clobbering active writers", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-lock-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new WorkspaceManager();
  const workspace = await manager.register(root, { id: "snn-workspace-lock" });

  // Legacy empty lock dir left by older version
  const lockDir = join(root, ".snn-workspace-manifest.lock");
  await mkdir(lockDir);
  const past = new Date(Date.now() - 5_000);
  await utimes(lockDir, past, past);

  const service = new FileIngestionService({
    workspaceManager: manager,
    maxUploadBytes: 1024,
    legacyLockGraceMs: 50,
    staleLockMs: 500,
    lockTimeoutMs: 1_000,
  });
  const uploaded = await service.ingest({ workspaceId: workspace.id, originalName: "after-legacy.txt", body: body("ok") });
  assert.equal(uploaded.originalName, "after-legacy.txt");

  // Exception during operation must still release the lock cleanly
  await assert.rejects(() => service.ingest({ workspaceId: workspace.id, originalName: "after-legacy.txt", body: body("dup") }), (e) => e.code === "AGENT_FILE_CONFLICT");
  await assert.rejects(() => stat(lockDir), (e) => e.code === "ENOENT");

  // Active writer's live lock must never be deleted by a competing short-timeout caller
  await mkdir(lockDir);
  await writeFile(join(lockDir, "owner.json"), JSON.stringify({ token: "live-writer", pid: process.pid, createdAt: Date.now() }));
  const impatient = new FileIngestionService({
    workspaceManager: manager,
    maxUploadBytes: 1024,
    staleLockMs: 30_000,
    lockTimeoutMs: 60,
    lockRetryMs: 10,
  });
  await assert.rejects(() => impatient.ingest({ workspaceId: workspace.id, originalName: "blocked.txt", body: body("x") }), (e) => e.code === "AGENT_FILE_BUSY");
  const ownerStillThere = JSON.parse(await readFile(join(lockDir, "owner.json"), "utf8"));
  assert.equal(ownerStillThere.token, "live-writer");
  await rm(lockDir, { recursive: true, force: true });
});

test("unicode filenames normalize to NFC on upload, survive legacy NFD manifests, and preserve conflicting legacy entries", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-unicode-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new WorkspaceManager();
  const workspace = await manager.register(root, { id: "snn-workspace-unicode" });
  const service = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 4096 });

  const plain = await service.ingest({ workspaceId: workspace.id, originalName: "plain.txt", contentType: "text/plain", body: body("plain") });
  const nfdName = "re\u0301sume\u0301.txt";
  const nfcName = nfdName.normalize("NFC");
  assert.notEqual(nfdName, nfcName);

  const uploaded = await service.ingest({ workspaceId: workspace.id, originalName: nfdName, contentType: "text/plain", body: body("accented-body") });
  assert.equal(uploaded.originalName, nfcName);
  assert.equal(uploaded.virtualPath, nfcName);

  const listed = await service.list(workspace.id);
  assert.equal(listed.length, 2);
  assert.deepEqual(listed.map((f) => f.originalName), ["plain.txt", nfcName]);
  assert.equal((await service.readFile({ workspaceId: workspace.id, fileId: uploaded.fileId })).bytes.toString("utf8"), "accented-body");
  assert.equal((await service.readEditableText({ workspaceId: workspace.id, virtualPath: nfdName })).content, "accented-body");
  await assert.rejects(() => service.ingest({ workspaceId: workspace.id, originalName: nfcName, body: body("dup") }), (e) => e.code === "AGENT_FILE_CONFLICT");
  const more = await service.ingest({ workspaceId: workspace.id, originalName: "another.txt", body: body("more") });
  assert.equal((await service.list(workspace.id)).length, 3);
  await service.remove({ workspaceId: workspace.id, fileId: more.fileId });
  await service.remove({ workspaceId: workspace.id, fileId: plain.fileId });

  // Legacy manifest already on disk containing both NFC and NFD versions of the same filename
  const legacyRoot = await mkdtemp(join(tmpdir(), "snn-unicode-legacy-"));
  t.after(() => rm(legacyRoot, { recursive: true, force: true }));
  const legacyWs = await manager.register(legacyRoot, { id: "snn-workspace-unicode-legacy" });
  const id1 = "snn-file-11111111-1111-4111-8111-111111111111";
  const id2 = "snn-file-22222222-2222-4222-8222-222222222222";
  const s1 = ".snn-upload-11111111-1111-4111-8111-111111111111";
  const s2 = ".snn-upload-22222222-2222-4222-8222-222222222222";
  const b1 = Buffer.from("nfc-copy", "utf8");
  const b2 = Buffer.from("nfd-copy", "utf8");
  await writeFile(join(legacyRoot, s1), b1);
  await writeFile(join(legacyRoot, s2), b2);
  await writeFile(join(legacyRoot, ".snn-workspace-files.json"), JSON.stringify({
    schemaVersion: 2,
    files: [
      { fileId: id1, originalName: "cafe\u0301.txt".normalize("NFC"), virtualPath: "cafe\u0301.txt".normalize("NFC"), storedName: s1, size: b1.length, contentType: "text/plain", kind: "text", sha256: createHash("sha256").update(b1).digest("hex"), updatedAt: 1 },
      { fileId: id2, originalName: "cafe\u0301.txt", virtualPath: "cafe\u0301.txt", storedName: s2, size: b2.length, contentType: "text/plain", kind: "text", sha256: createHash("sha256").update(b2).digest("hex"), updatedAt: 2 },
    ],
  }));
  const legacyList = await service.list(legacyWs.id);
  assert.equal(legacyList.length, 2);
  assert.equal(legacyList[0].fileId, id1);
  assert.equal(legacyList[1].fileId, id2);
  assert.notEqual(legacyList[0].virtualPath, legacyList[1].virtualPath);
  assert.equal((await service.readFile({ workspaceId: legacyWs.id, fileId: id1 })).bytes.toString("utf8"), "nfc-copy");
  assert.equal((await service.readFile({ workspaceId: legacyWs.id, fileId: id2 })).bytes.toString("utf8"), "nfd-copy");
});

test("live writer exceeding staleLockMs is never stolen, dead-PID lock recovers, and lost-ownership fence blocks stale commit", async (t) => {
  // 1. Live writer running past staleLockMs (> 30s) must NOT be displaced by a second writer
  const rootLive = await mkdtemp(join(tmpdir(), "snn-lock-live-"));
  t.after(() => rm(rootLive, { recursive: true, force: true }));
  const manager = new WorkspaceManager();
  const wsLive = await manager.register(rootLive, { id: "snn-workspace-lock-live" });

  let offsetMs = 0;
  const clock = () => Date.now() + offsetMs;
  let releaseWriter1;
  let signalWriter1Entered;
  const writer1Entered = new Promise((resolve) => { signalWriter1Entered = resolve; });
  const writer1CanFinish = new Promise((resolve) => { releaseWriter1 = resolve; });
  let slowRenameStarted = false;

  const svc1 = new FileIngestionService({
    workspaceManager: manager,
    maxUploadBytes: 4096,
    staleLockMs: 30_000,
    lockTimeoutMs: 400,
    lockRetryMs: 10,
    now: clock,
    io: {
      rename: async (from, to) => {
        if (String(to).endsWith(".snn-workspace-files.json") && !slowRenameStarted) {
          slowRenameStarted = true;
          signalWriter1Entered();
          await writer1CanFinish;
        }
        return rename(from, to);
      },
    },
  });
  const svc2 = new FileIngestionService({
    workspaceManager: manager,
    maxUploadBytes: 4096,
    staleLockMs: 30_000,
    lockTimeoutMs: 80,
    lockRetryMs: 10,
    now: clock,
  });

  const p1 = svc1.ingest({ workspaceId: wsLive.id, originalName: "first.txt", body: body("FIRST_OK") });
  await writer1Entered;
  offsetMs += 35_000; // Advance simulated clock past staleLockMs while writer 1 is alive
  await assert.rejects(() => svc2.ingest({ workspaceId: wsLive.id, originalName: "second.txt", body: body("SECOND_OK") }), (e) => e.code === "AGENT_FILE_BUSY");
  releaseWriter1();
  const f1 = await p1;
  // Now svc2 succeeds normally and BOTH files exist and download intact
  const f2 = await svc2.ingest({ workspaceId: wsLive.id, originalName: "second.txt", body: body("SECOND_OK") });
  const list = await svc2.list(wsLive.id);
  assert.deepEqual(list.map((f) => f.originalName), ["first.txt", "second.txt"]);
  assert.equal((await svc2.readFile({ workspaceId: wsLive.id, fileId: f1.fileId })).bytes.toString("utf8"), "FIRST_OK");
  assert.equal((await svc2.readFile({ workspaceId: wsLive.id, fileId: f2.fileId })).bytes.toString("utf8"), "SECOND_OK");

  // 2. Ownership fence prevents a stale writer whose lock was externally replaced from publishing an old manifest
  const rootFence = await mkdtemp(join(tmpdir(), "snn-lock-fence-"));
  t.after(() => rm(rootFence, { recursive: true, force: true }));
  const wsFence = await manager.register(rootFence, { id: "snn-workspace-lock-fence" });

  let pauseBeforeManifest;
  let signalPaused;
  const pausedBeforeManifest = new Promise((resolve) => { signalPaused = resolve; });
  const resumeStaleWriter = new Promise((resolve) => { pauseBeforeManifest = resolve; });
  let stallFirstManifest = true;

  const writerStale = new FileIngestionService({
    workspaceManager: manager,
    maxUploadBytes: 4096,
    io: {
      writeFile: async (targetPath, data, opts) => {
        if (String(targetPath).includes(".snn-workspace-files.json.") && stallFirstManifest) {
          stallFirstManifest = false;
          signalPaused();
          await resumeStaleWriter;
        }
        return writeFile(targetPath, data, opts);
      },
    },
  });
  const writerClean = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 4096 });
  const stalePromise = writerStale.ingest({ workspaceId: wsFence.id, originalName: "stale.txt", body: body("STALE_RETRY") });
  await pausedBeforeManifest;

  // Forcefully simulate lock replacement by an external controller, then commit clean.txt
  const lockDir = join(rootFence, ".snn-workspace-manifest.lock");
  await rm(lockDir, { recursive: true, force: true });
  const cleanFile = await writerClean.ingest({ workspaceId: wsFence.id, originalName: "clean.txt", body: body("CLEAN_KEEP") });
  pauseBeforeManifest();

  await assert.rejects(() => stalePromise, (e) => e.code === "AGENT_FILE_BUSY");
  // clean.txt survives intact; retrying stale.txt succeeds and preserves both files
  const retried = await writerStale.ingest({ workspaceId: wsFence.id, originalName: "stale.txt", body: body("STALE_RETRY") });
  assert.deepEqual((await writerClean.list(wsFence.id)).map((f) => f.originalName), ["clean.txt", "stale.txt"]);
  assert.equal((await writerClean.readFile({ workspaceId: wsFence.id, fileId: cleanFile.fileId })).bytes.toString("utf8"), "CLEAN_KEEP");
  assert.equal((await writerClean.readFile({ workspaceId: wsFence.id, fileId: retried.fileId })).bytes.toString("utf8"), "STALE_RETRY");

  // 3. Dead PID crash recovery reclaims orphaned lock cleanly
  await mkdir(lockDir);
  await writeFile(join(lockDir, "owner.json"), JSON.stringify({ token: "crashed-holder", pid: 999999, createdAt: 100 }));
  const recoverySvc = new FileIngestionService({
    workspaceManager: manager,
    maxUploadBytes: 4096,
    lockTimeoutMs: 200,
    lockRetryMs: 10,
    isPidAlive: () => false,
  });
  const afterCrash = await recoverySvc.ingest({ workspaceId: wsFence.id, originalName: "recovered.txt", body: body("AFTER_CRASH") });
  assert.equal((await recoverySvc.readFile({ workspaceId: wsFence.id, fileId: afterCrash.fileId })).bytes.toString("utf8"), "AFTER_CRASH");
});

test("readFile retries transparently when concurrent save replaces the backing blob mid-read", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-read-race-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new WorkspaceManager();
  const ws = await manager.register(root, { id: "snn-workspace-read-race" });

  let injectWriter;
  const writer = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 4096 });
  const created = await writer.ingest({ workspaceId: ws.id, originalName: "notes.md", contentType: "text/markdown", body: body("version-one") });

  let triggerConcurrentWrite = true;
  const racingReader = new FileIngestionService({
    workspaceManager: manager,
    maxUploadBytes: 4096,
    io: {
      stat: async (targetPath) => {
        if (triggerConcurrentWrite && String(targetPath).includes(".snn-upload-")) {
          triggerConcurrentWrite = false;
          await injectWriter();
        }
        return stat(targetPath);
      },
    },
  });
  injectWriter = () => writer.writeEditableText({
    workspaceId: ws.id,
    virtualPath: "notes.md",
    content: "version-two-consistent",
    expected: { kind: "replaceIfVersion", version: created.sha256 },
  });

  const result = await racingReader.readFile({ workspaceId: ws.id, fileId: created.fileId });
  assert.equal(result.bytes.toString("utf8"), "version-two-consistent");
  assert.equal(result.file.size, Buffer.byteLength("version-two-consistent", "utf8"));
  assert.equal(result.file.sha256, createHash("sha256").update("version-two-consistent").digest("hex"));
});

test("committed write returns success when lock cleanup hits transient or persistent EBUSY, recovers across instances, and protects live locks", async (t) => {
  const manager = new WorkspaceManager();

  // 1. Transient EBUSY on first lock rm: finite retry cleans up and same-process uploads continue
  const rootTransient = await mkdtemp(join(tmpdir(), "snn-lock-retry-"));
  t.after(() => rm(rootTransient, { recursive: true, force: true }));
  const wsTransient = await manager.register(rootTransient, { id: "snn-workspace-lock-retry" });
  let failFirstLockRm = true;
  const svcRetry = new FileIngestionService({
    workspaceManager: manager,
    maxUploadBytes: 4096,
    lockRetryMs: 5,
    lockReleaseRetries: 3,
    io: {
      rm: async (targetPath, opts) => {
        if (failFirstLockRm && String(targetPath).endsWith(".snn-workspace-manifest.lock")) {
          failFirstLockRm = false;
          throw Object.assign(new Error("resource busy"), { code: "EBUSY" });
        }
        return rm(targetPath, opts);
      },
    },
  });
  const transientFile = await svcRetry.ingest({ workspaceId: wsTransient.id, originalName: "retry.txt", body: body("RETRY_OK") });
  assert.equal(transientFile.originalName, "retry.txt");
  await assert.rejects(() => stat(join(rootTransient, ".snn-workspace-manifest.lock")), { code: "ENOENT" });
  const followUp = await svcRetry.ingest({ workspaceId: wsTransient.id, originalName: "next.txt", body: body("NEXT_OK") });
  assert.equal((await svcRetry.list(wsTransient.id)).length, 2);
  assert.equal((await svcRetry.readFile({ workspaceId: wsTransient.id, fileId: followUp.fileId })).bytes.toString("utf8"), "NEXT_OK");

  // 2. Persistent EBUSY on lock rm after commit: upload succeeds with diagnostic, same & second instance recover (even after +1h)
  const rootPersist = await mkdtemp(join(tmpdir(), "snn-lock-persist-"));
  t.after(() => rm(rootPersist, { recursive: true, force: true }));
  const wsPersist = await manager.register(rootPersist, { id: "snn-workspace-lock-persist" });
  let blockLockRm = true;
  let offsetMs = 0;
  const clock = () => Date.now() + offsetMs;
  const diagnostics = [];
  const svcPersist = new FileIngestionService({
    workspaceManager: manager,
    maxUploadBytes: 4096,
    lockRetryMs: 5,
    lockReleaseRetries: 2,
    now: clock,
    onDiagnostic: (d) => diagnostics.push(d),
    io: {
      rm: async (targetPath, opts) => {
        if (blockLockRm && String(targetPath).endsWith(".snn-workspace-manifest.lock")) {
          throw Object.assign(new Error("resource busy"), { code: "EBUSY" });
        }
        return rm(targetPath, opts);
      },
    },
  });

  const committed = await svcPersist.ingest({ workspaceId: wsPersist.id, originalName: "committed.txt", body: body("COMMITTED_BODY") });
  assert.equal(committed.originalName, "committed.txt");
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].kind, "lock_release_failed");
  assert.equal(diagnostics[0].committed, true);
  assert.equal(diagnostics[0].code, "EBUSY");
  assert.deepEqual((await svcPersist.list(wsPersist.id)).map((f) => f.originalName), ["committed.txt"]);

  // Lock dir and owner.json still exist with releasedAt marker; second instance recovers immediately & after +1 hour
  const persistOwner = JSON.parse(await readFile(join(rootPersist, ".snn-workspace-manifest.lock", "owner.json"), "utf8"));
  assert.equal(typeof persistOwner.releasedAt, "number");

  blockLockRm = false;
  const sameInstanceNext = await svcPersist.ingest({ workspaceId: wsPersist.id, originalName: "same-proc.txt", body: body("SAME_PROC") });
  assert.equal(sameInstanceNext.originalName, "same-proc.txt");

  // Re-create released-but-stuck scenario and advance clock 1 hour for a second service instance
  blockLockRm = true;
  await svcPersist.ingest({ workspaceId: wsPersist.id, originalName: "stuck-again.txt", body: body("STUCK_AGAIN") });
  blockLockRm = false;
  offsetMs += 60 * 60 * 1000;
  const secondInstance = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: 4096, now: clock, lockTimeoutMs: 200, lockRetryMs: 10 });
  const recovered = await secondInstance.ingest({ workspaceId: wsPersist.id, originalName: "second-inst.txt", body: body("SECOND_INST") });
  assert.equal(recovered.originalName, "second-inst.txt");
  assert.equal((await secondInstance.list(wsPersist.id)).length, 4);

  // 3. Other live process lock (pid != process.pid, isPidAlive=true, no releasedAt) stays protected even after +1 hour
  const rootOtherPid = await mkdtemp(join(tmpdir(), "snn-lock-other-pid-"));
  t.after(() => rm(rootOtherPid, { recursive: true, force: true }));
  const wsOtherPid = await manager.register(rootOtherPid, { id: "snn-workspace-lock-other-pid" });
  const otherLockDir = join(rootOtherPid, ".snn-workspace-manifest.lock");
  await mkdir(otherLockDir);
  const createdAt = clock();
  await writeFile(join(otherLockDir, "owner.json"), JSON.stringify({ token: "other-proc-live", pid: process.pid + 10_000, createdAt, heartbeatAt: createdAt }));
  offsetMs += 60 * 60 * 1000;
  const svcOther = new FileIngestionService({
    workspaceManager: manager,
    maxUploadBytes: 4096,
    now: clock,
    lockTimeoutMs: 60,
    lockRetryMs: 10,
    isPidAlive: () => true,
  });
  await assert.rejects(() => svcOther.ingest({ workspaceId: wsOtherPid.id, originalName: "blocked.txt", body: body("NO") }), (e) => e.code === "AGENT_FILE_BUSY");
  const untouchedOwner = JSON.parse(await readFile(join(otherLockDir, "owner.json"), "utf8"));
  assert.equal(untouchedOwner.token, "other-proc-live");

  // 4. Old holder whose lock was replaced during release must never delete the new holder's lock
  const rootOldHolder = await mkdtemp(join(tmpdir(), "snn-lock-old-holder-"));
  t.after(() => rm(rootOldHolder, { recursive: true, force: true }));
  const wsOldHolder = await manager.register(rootOldHolder, { id: "snn-workspace-lock-old-holder" });
  const oldLockDir = join(rootOldHolder, ".snn-workspace-manifest.lock");
  let stealOnFirstReleaseRm = true;
  const svcOld = new FileIngestionService({
    workspaceManager: manager,
    maxUploadBytes: 4096,
    lockRetryMs: 5,
    lockReleaseRetries: 2,
    io: {
      rm: async (targetPath, opts) => {
        if (stealOnFirstReleaseRm && String(targetPath).endsWith(".snn-workspace-manifest.lock")) {
          stealOnFirstReleaseRm = false;
          // Simulate external replacement with a new holder's lock right as rm runs
          await rm(oldLockDir, { recursive: true, force: true });
          await mkdir(oldLockDir);
          await writeFile(join(oldLockDir, "owner.json"), JSON.stringify({ token: "new-holder-token", pid: process.pid + 20_000, createdAt: Date.now() }));
          throw Object.assign(new Error("busy"), { code: "EBUSY" });
        }
        return rm(targetPath, opts);
      },
    },
  });
  const oldRes = await svcOld.ingest({ workspaceId: wsOldHolder.id, originalName: "old.txt", body: body("OLD_OK") });
  assert.equal(oldRes.originalName, "old.txt");
  const newOwnerPreserved = JSON.parse(await readFile(join(oldLockDir, "owner.json"), "utf8"));
  assert.equal(newOwnerPreserved.token, "new-holder-token");
});

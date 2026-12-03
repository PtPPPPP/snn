import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { scanClientArtifact, validateProductionConfig } from "../scripts/check-production-readiness.mjs";
import { validateProductionArtifact, verifyArtifactDirectory } from "../scripts/check-production-artifact.mjs";

const valid = {
  publicOrigin: "https://snn.example.org",
  gatewayUrl: "https://api.snn.example.org",
  originUrl: "https://private-tunnel.snn.internal",
  allowedOrigins: ["https://snn.example.org"],
  chatNamespace: "123456789",
  statusNamespace: "987654321",
};

test("production preflight rejects placeholder public and origin config", () => {
  const errors = validateProductionConfig({ ...valid, publicOrigin: "http://localhost:3000", gatewayUrl: "https://ai-gateway.example.com", originUrl: "https://ai-origin.example.com" });
  assert.ok(errors.length >= 3);
});

test("production preflight rejects insecure public HTTP", () => {
  const errors = validateProductionConfig({ ...valid, gatewayUrl: "http://api.snn.example.org" });
  assert.ok(errors.some((error) => error.includes("HTTPS")));
});

test("production preflight accepts real HTTPS public endpoints and private origin", () => {
  assert.deepEqual(validateProductionConfig(valid), []);
});

test("strict production preflight requires secrets without printing them", () => {
  const errors = validateProductionConfig({ ...valid, requireSecrets: true });
  assert.ok(errors.some((error) => error.includes("secrets are missing")));
  assert.doesNotMatch(errors.join(" "), /secret-value|sk-[A-Za-z0-9]/);
});

test("production client artifact contains no internal origin or credential markers", async () => {
  const findings = await scanClientArtifact(path.resolve("dist/client"), ["CF-Access-Client-Secret", "QWEN_UPSTREAM_API_KEY", "AI_ORIGIN_URL", "Bearer "]);
  assert.deepEqual(findings, []);
});

test("production Worker deploys the React client artifact and never ftp-upload", () => {
  const workerConfig = { main: "index.js", assets: { directory: "../client" } };
  const manifest = { "app/ai/page.tsx": { file: "assets/ai-chat-current.js", css: ["assets/ai-chat-current.css"] } };
  const aiSource = 'const webSearch = true; const label = "联网搜索";';
  assert.deepEqual(validateProductionArtifact({ workerConfig, manifest, aiSource }), []);
  assert.ok(validateProductionArtifact({ workerConfig: { ...workerConfig, assets: { directory: "../../ftp-upload" } }, manifest, aiSource }).some((error) => error.includes("ftp-upload")));
  assert.ok(validateProductionArtifact({ workerConfig, manifest, aiSource: "" }).some((error) => error.includes("web-search")));
});

test("Cloudflare production artifact check validates Worker name, real D1 binding, and reviewer auth mode", async (t) => {
  const validWorkerConfig = {
    name: "snn",
    main: "index.js",
    assets: { directory: "../client" },
    d1_databases: [{ binding: "DB", database_name: "snn-interview", database_id: "b66287e5-e89f-4c47-a37d-c5d56245542d" }],
    vars: {
      SNN_INTERVIEW_SITE_ORIGIN: "https://snnai.cn",
      SNN_INTERVIEW_AUTH_PROVIDER: "cloudflare",
      SNN_INTERVIEW_ACCESS_AUD: "0d8db2a0bb44636fa4c905203b838a97523c22c02d890f656878b8a7e147d516",
    },
  };
  const manifest = { "app/ai/page.tsx": { file: "assets/ai-chat-current.js", css: [] } };
  const aiSource = 'const webSearch = true; const label = "联网搜索";';

  // Temp artifact fixture covering valid, placeholder D1, missing Worker name, and missing auth mode
  const tempRoot = await mkdtemp(path.join(tmpdir(), "snn-artifact-target-"));
  t.after(() => rm(tempRoot, { recursive: true, force: true }));
  await mkdir(path.join(tempRoot, "dist", "server"), { recursive: true });
  await mkdir(path.join(tempRoot, "dist", "client", ".vite"), { recursive: true });
  await mkdir(path.join(tempRoot, "dist", "client", "assets"), { recursive: true });
  await writeFile(path.join(tempRoot, "dist", "server", "index.js"), "export default {};");
  await writeFile(path.join(tempRoot, "dist", "client", ".vite", "manifest.json"), JSON.stringify(manifest));
  await writeFile(path.join(tempRoot, "dist", "client", "assets", "ai-chat-current.js"), aiSource);

  const writeConfig = (cfg) => writeFile(path.join(tempRoot, "dist", "server", "wrangler.json"), JSON.stringify(cfg));

  await writeConfig(validWorkerConfig);
  assert.deepEqual(await verifyArtifactDirectory(tempRoot, { target: "cloudflare" }), { target: "cloudflare" });

  // Placeholder preview D1 passes preview target, fails cloudflare target
  const previewConfig = {
    ...validWorkerConfig,
    name: "preview-worker",
    d1_databases: [{ binding: "DB", database_name: "site-creator-d1", database_id: "00000000-0000-4000-8000-000000000000" }],
    vars: {},
  };
  await writeConfig(previewConfig);
  assert.deepEqual(await verifyArtifactDirectory(tempRoot, { target: "preview" }), { target: "preview" });
  await assert.rejects(() => verifyArtifactDirectory(tempRoot, { target: "cloudflare" }), /Worker name/);

  // Missing/wrong Worker name
  await writeConfig({ ...validWorkerConfig, name: "snn-preview" });
  await assert.rejects(() => verifyArtifactDirectory(tempRoot, { target: "cloudflare" }), /Worker name/);

  // Placeholder D1 database
  await writeConfig({
    ...validWorkerConfig,
    d1_databases: [{ binding: "DB", database_name: "site-creator-d1", database_id: "00000000-0000-4000-8000-000000000000" }],
  });
  await assert.rejects(() => verifyArtifactDirectory(tempRoot, { target: "cloudflare" }), /D1/);

  // Missing reviewer auth provider
  await writeConfig({
    ...validWorkerConfig,
    vars: { ...validWorkerConfig.vars, SNN_INTERVIEW_AUTH_PROVIDER: undefined },
  });
  await assert.rejects(() => verifyArtifactDirectory(tempRoot, { target: "cloudflare" }), /SNN_INTERVIEW_AUTH_PROVIDER/);
});

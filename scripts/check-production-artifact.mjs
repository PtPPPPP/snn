import { readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const PLACEHOLDER_D1_ID = "00000000-0000-4000-8000-000000000000";
const PLACEHOLDER_D1_NAME = "site-creator-d1";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLACEHOLDER_MARKER_RE = /example\.com|localhost|127\.0\.0\.1|YOUR_|CHANGE_ME|placeholder|dummy|xxxx|000000/i;

async function exists(file) {
  return stat(file).then(() => true).catch(() => false);
}

export function resolveArtifactTarget(argv = process.argv.slice(2), env = process.env) {
  const flag = argv.find((arg) => arg.startsWith("--target="));
  if (flag) return flag.slice("--target=".length);
  if (env.SNN_DEPLOY_TARGET === "cloudflare" || env.WORKERS_CI === "1") return "cloudflare";
  return "preview";
}

export function validateProductionArtifact({ workerConfig, manifest, aiSource, clientDir, target = "preview" }) {
  const errors = [];
  if (JSON.stringify(workerConfig).includes("ftp-upload")) {
    errors.push("production Worker configuration must not reference ftp-upload");
  }
  if (workerConfig.main !== "index.js") {
    errors.push("production Worker entry must be dist/server/index.js");
  }
  if (workerConfig.assets?.directory !== "../client") {
    errors.push("production Worker assets must point to dist/client");
  }
  if (target === "cloudflare") {
    if (workerConfig.name !== "snn") {
      errors.push('Cloudflare production Worker name must be "snn"');
    }
    const db = Array.isArray(workerConfig.d1_databases)
      ? workerConfig.d1_databases.find((entry) => entry?.binding === "DB")
      : null;
    if (!db) {
      errors.push('Cloudflare production Worker must define D1 binding "DB"');
    } else {
      if (!db.database_name || db.database_name === PLACEHOLDER_D1_NAME) {
        errors.push("Cloudflare production D1 database_name must not be the preview placeholder");
      }
      if (!UUID_RE.test(String(db.database_id || "")) || String(db.database_id).toLowerCase() === PLACEHOLDER_D1_ID) {
        errors.push("Cloudflare production D1 database_id must be a real D1 UUID, not the preview placeholder");
      }
    }
    const vars = workerConfig.vars && typeof workerConfig.vars === "object" ? workerConfig.vars : {};
    if (vars.SNN_INTERVIEW_AUTH_PROVIDER !== "cloudflare") {
      errors.push('Cloudflare production Worker must set SNN_INTERVIEW_AUTH_PROVIDER="cloudflare"');
    }
    if (typeof vars.SNN_INTERVIEW_ACCESS_AUD !== "string" || !vars.SNN_INTERVIEW_ACCESS_AUD.trim() || PLACEHOLDER_MARKER_RE.test(vars.SNN_INTERVIEW_ACCESS_AUD)) {
      errors.push("Cloudflare production Worker must configure a valid SNN_INTERVIEW_ACCESS_AUD");
    }
    if (typeof vars.SNN_INTERVIEW_SITE_ORIGIN !== "string" || !/^https:\/\//i.test(vars.SNN_INTERVIEW_SITE_ORIGIN) || PLACEHOLDER_MARKER_RE.test(vars.SNN_INTERVIEW_SITE_ORIGIN)) {
      errors.push("Cloudflare production Worker must configure an HTTPS production SNN_INTERVIEW_SITE_ORIGIN");
    }
  }
  const assetNames = Object.values(manifest)
    .flatMap((entry) => [entry.file, ...(entry.css || [])])
    .filter((value) => typeof value === "string");
  const aiAsset = assetNames.find((asset) => asset.includes("ai-chat") && asset.endsWith(".js"));
  if (!aiAsset) {
    errors.push("production client manifest is missing the React AI route asset");
  } else if (!aiSource?.includes("webSearch") || !aiSource.includes("联网搜索")) {
    errors.push("production React AI asset is missing the current web-search feature contract");
  }
  // The legacy FTP static template (public/ai or copied ftp-upload/ai) must
  // never shadow the React /ai route: a stale ai/index.html in the client
  // output takes precedence over SSR and breaks the deployed chat page.
  if (clientDir) {
    const legacyFiles = ["ai/index.html", "ai.html", "index.html"];
    for (const rel of legacyFiles) {
      const p = path.join(clientDir, rel);
      if (existsSync(p)) errors.push(`stale file in dist/client shadows the /ai route: ${rel}`);
    }
  }
  return errors;
}

export async function verifyArtifactDirectory(root = process.cwd(), { target = resolveArtifactTarget() } = {}) {
  const workerPath = path.join(root, "dist", "server", "index.js");
  const workerConfigPath = path.join(root, "dist", "server", "wrangler.json");
  const clientPath = path.join(root, "dist", "client");
  const manifestPath = path.join(clientPath, ".vite", "manifest.json");

  const required = [workerPath, workerConfigPath, clientPath, manifestPath];
  const missing = [];
  for (const file of required) if (!await exists(file)) missing.push(path.relative(root, file));
  if (missing.length) throw new Error(`production React artifact is missing: ${missing.join(", ")}`);

  const workerConfig = JSON.parse(await readFile(workerConfigPath, "utf8"));
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const assetNames = Object.values(manifest).flatMap((entry) => [entry.file, ...(entry.css || [])]);
  const aiAsset = assetNames.find((asset) => typeof asset === "string" && asset.includes("ai-chat") && asset.endsWith(".js"));
  const aiSource = aiAsset ? await readFile(path.join(clientPath, aiAsset), "utf8") : "";
  const errors = validateProductionArtifact({ workerConfig, manifest, aiSource, clientDir: clientPath, target });
  if (errors.length) throw new Error(errors.join("\n"));

  return { target };
}

async function main() {
  const target = resolveArtifactTarget();
  await verifyArtifactDirectory(process.cwd(), { target });

  console.log(`Production React artifact verified (target: ${target}):`);
  console.log("- runtime: Cloudflare Worker dist/server/index.js");
  console.log("- client assets: dist/client");
  console.log("- AI route: React client asset present");
  console.log("- compatibility artifact: ftp-upload is not a production target");
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href) {
  main().catch((error) => { console.error(`Production artifact check failed: ${error.message}`); process.exitCode = 1; });
}

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import process from "node:process";

function resolveBashExecutable() {
  if (process.platform === "win32") {
    const candidates = [
      "C:\\Program Files\\Git\\bin\\bash.exe",
      "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return "bash";
}

const child = spawn(resolveBashExecutable(), ["scripts/build-verified.sh"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    SNN_DEPLOY_TARGET: "cloudflare",
  },
  stdio: "inherit",
});

child.on("error", (error) => {
  console.error(`Failed to start Cloudflare production build: ${error.message}`);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});

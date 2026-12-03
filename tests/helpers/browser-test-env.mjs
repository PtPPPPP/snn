import { existsSync } from "node:fs";
import { startBrowserServer } from "../browser-server.mjs";

export function browserLaunchOptions() {
  const candidates = process.platform === "win32"
    ? [
        "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
        "C:/Program Files/Google/Chrome/Application/chrome.exe",
      ]
    : [];
  const executablePath = candidates.find(existsSync);
  return {
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  };
}

export async function withIsolatedBrowserServer(run) {
  if (process.env.SNN_BROWSER_BASE_URL) {
    return run(process.env.SNN_BROWSER_BASE_URL);
  }
  const server = await startBrowserServer({ port: 0 });
  try {
    return await run(server.baseUrl);
  } finally {
    await server.close();
  }
}

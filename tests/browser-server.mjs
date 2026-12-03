import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { startBuiltWorker } from "../scripts/built-worker.mjs";

const mime = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

export async function startBrowserServer({ root = process.cwd(), host = "127.0.0.1", port = 0 } = {}) {
  const clientRoot = path.join(root, "dist", "client");
  const fontRoot = path.join(root, ".vinext", "fonts");
  const worker = await startBuiltWorker({ root });

  function assetResponse(url) {
    const relative = decodeURIComponent(new URL(url).pathname).replace(/^\/+/, "");
    const isFont = relative.startsWith("__fonts/");
    const file = isFont
      ? path.resolve(fontRoot, relative.slice("__fonts/".length))
      : path.resolve(clientRoot, relative.replace(/^assets[\\/]/, "assets/"));
    const base = isFont ? fontRoot : clientRoot;
    if (!file.startsWith(base)) return new Response("forbidden", { status: 403 });
    return readFile(file)
      .then((body) => new Response(body, { headers: { "content-type": mime[path.extname(file)] || "application/octet-stream" } }))
      .catch(() => new Response("Not found", { status: 404 }));
  }

  let server;
  let baseUrl = "";
  server = createServer(async (request, response) => {
    const url = new URL(request.url, baseUrl || `http://${host}:${port || 3000}`);
    try {
      const result = url.pathname.startsWith("/assets/") || url.pathname.startsWith("/__fonts/")
        ? await assetResponse(url)
        : await worker.fetch(new Request(`${baseUrl}${url.pathname}${url.search}`, { method: request.method, headers: request.headers }));
      let body = Buffer.from(await result.arrayBuffer());
      const contentType = result.headers.get("content-type") || "";
      if (contentType.includes("text/html")) {
        body = Buffer.from(body.toString("utf8").replace(/url\((?:file:\/\/\/)?[A-Za-z]:[^)]*?\.vinext[\\/]fonts[\\/]/g, "url(/__fonts/"));
      }
      response.writeHead(result.status, { ...Object.fromEntries(result.headers), "content-length": body.length });
      response.end(body);
    } catch (error) {
      response.writeHead(500, { "content-type": "text/plain" });
      response.end(String(error));
    }
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  const address = server.address();
  baseUrl = `http://${host}:${address.port}`;

  return {
    baseUrl,
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
      await worker.close();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const running = await startBrowserServer({ port: 3000 });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, async () => {
      await running.close();
      process.exit(0);
    });
  }
  console.log(`browser smoke server listening on ${running.baseUrl}`);
}

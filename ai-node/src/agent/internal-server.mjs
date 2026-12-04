import { createServer } from "node:http";
import { readBoundedJson, streamAgentSse } from "./bff.mjs";
import { httpError } from "./session.mjs";

export function createAgentInternalServer({ config, controller, manager, ingestionService, logger = console }) {
  if (config.host !== "127.0.0.1") throw new Error("Agent Internal API must listen on 127.0.0.1 only");
  const server = createServer((request, response) => {
    void handleRequest(request, response, { config, controller, manager, ingestionService, logger });
  });
  return {
    listen() { return new Promise((resolve) => server.listen(config.port, config.host, resolve)); },
    async close() {
      await controller.cancelAll();
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
    address() { return server.address(); },
  };
}

async function handleRequest(request, response, { config, controller, manager, ingestionService, logger }) {
  const path = new URL(request.url || "/", "http://127.0.0.1").pathname;
  try {
    if (request.method === "GET" && path === "/internal/agent/status") {
      sendJson(response, 200, {
        enabled: config.enabled,
        runtimeState: manager.state,
        capabilities: { streaming: true, tools: true, toolPolicy: true, cancel: true, resume: true, persistence: true, attachments: true },
      });
      return;
    }
    if (request.method === "POST" && path === "/internal/agent/sessions") {
      sendJson(response, 201, await controller.createSession(await readSessionCreateBody(request, config.maxBodyBytes)));
      return;
    }
    const fileRoute = /^\/internal\/agent\/workspaces\/([^/]+)\/files(?:\/([^/]+))?$/.exec(path);
    if (fileRoute) {
      if (!ingestionService) throw httpError(404, "NOT_FOUND", "route was not found");
      const [, workspaceId, fileId] = fileRoute;
      if (request.method === "GET" && !fileId) { sendJson(response, 200, { files: await ingestionService.list(workspaceId) }); return; }
      if (request.method === "DELETE" && fileId) { await ingestionService.remove({ workspaceId, fileId }); response.writeHead(204); response.end(); return; }
      if (request.method === "POST" && !fileId) {
        if (request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/octet-stream") throw httpError(400, "INVALID_CONTENT_TYPE", "content-type must be application/octet-stream");
        const originalName = request.headers["x-snn-file-name"];
        if (typeof originalName !== "string") throw httpError(400, "AGENT_FILE_INVALID", "x-snn-file-name is required");
        sendJson(response, 201, { file: await ingestionService.ingest({ workspaceId, originalName, contentType: request.headers["x-snn-file-content-type"], body: request }) });
        return;
      }
      throw httpError(405, "METHOD_NOT_ALLOWED", "method is not allowed");
    }
    if (path === "/internal/agent/status" || path === "/internal/agent/sessions") {
      throw httpError(405, "METHOD_NOT_ALLOWED", "method is not allowed");
    }
    const match = /^\/internal\/agent\/sessions\/([^/]+)(?:\/(resume|runs)(?:\/([^/]+)\/cancel)?)?$/.exec(path);
    if (!match) throw httpError(404, "NOT_FOUND", "route was not found");
    const [, sessionId, action, runId] = match;
    if (request.method !== "POST") throw httpError(405, "METHOD_NOT_ALLOWED", "method is not allowed");
    if (action === "resume") {
      await requireEmptyJsonBody(request, config.maxBodyBytes);
      sendJson(response, 200, await controller.resumeSession(sessionId));
      return;
    }
    if (action === "runs" && runId) {
      await requireEmptyJsonBody(request, config.maxBodyBytes);
      await controller.cancel(sessionId, runId);
      sendJson(response, 202, { sessionId, runId, status: "cancellation_requested" });
      return;
    }
    if (action !== "runs" || runId) throw httpError(404, "NOT_FOUND", "route was not found");
    const body = await readBoundedJson(request, config.maxBodyBytes);
    if (!isExactMessageBody(body)) throw httpError(400, "INVALID_REQUEST", "request body must contain only message and an optional attachments array of file ids");
    const run = await controller.startRun(sessionId, { message: body.message, attachments: body.attachments });
    void streamAgentSse({
      request,
      response,
      controller,
      sessionId,
      run,
      heartbeatMs: config.sseHeartbeatMs,
      failureError: { code: "AGENT_RUNTIME_UNAVAILABLE", message: "Agent runtime failed" },
    });
  } catch (error) {
    sendError(response, error, logger, path);
  }
}

async function requireEmptyJsonBody(request, maxBodyBytes) {
  const body = await readBoundedJson(request, maxBodyBytes);
  if (body === undefined) return;
  if (!isRecord(body) || Object.keys(body).length !== 0) throw httpError(400, "INVALID_REQUEST", "request body must be empty");
}

function readSessionCreateBody(request, maxBodyBytes) {
  return readBoundedJson(request, maxBodyBytes).then((body) => {
    if (body === undefined) return {};
    if (!isRecord(body)) throw httpError(400, "INVALID_REQUEST", "request body is invalid");
    const keys = Object.keys(body);
    if (keys.length === 0) return {};
    if (keys.length === 1 && keys[0] === "workspaceId" && typeof body.workspaceId === "string") return { workspaceId: body.workspaceId };
    throw httpError(400, "INVALID_REQUEST", "request body must contain only workspaceId");
  });
}

function isExactMessageBody(body) {
  if (!isRecord(body)) return false;
  const keys = Object.keys(body);
  if (keys.length < 1 || keys.length > 2) return false;
  if (keys.some((key) => key !== "message" && key !== "attachments")) return false;
  if (typeof body.message !== "string") return false;
  if (body.attachments !== undefined && !Array.isArray(body.attachments)) return false;
  return true;
}

function sendJson(response, status, body) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

function sendError(response, error, logger, path) {
  const status = Number.isInteger(error?.status) ? error.status : error?.code === "AGENT_SESSION_NOT_FOUND" ? 404 : error?.code === "AGENT_RUNTIME_INCOMPATIBLE" ? 503 : 500;
  const code = typeof error?.code === "string" ? error.code : "INTERNAL_ERROR";
  const message = status >= 500 ? "Agent runtime is unavailable" : error?.message || "Request failed";
  logger.error?.(JSON.stringify({ component: "agent-internal", path, status, code }));
  if (!response.headersSent) sendJson(response, status, { error: { code, message } });
  else if (!response.writableEnded) response.end();
}

function isRecord(value) { return typeof value === "object" && value !== null && !Array.isArray(value); }

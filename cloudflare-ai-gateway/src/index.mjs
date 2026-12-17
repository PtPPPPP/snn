import { normalizeThinking, normalizeWebSearch, validateMessages } from "../../shared/ai-validation.mjs";
import { FILE_LIMITS } from "../../ai-node/src/agent/documents/file-limits.mjs";

const SESSION_ID_SEG = "snn-agent-[a-z0-9-]{8,80}";
const RUN_ID_SEG = "snn-run-[a-z0-9-]{8,80}";
const FILE_ID_SEG = "snn-file-[a-z0-9-]{8,80}";
const UPLOAD_ID_SEG = "snn-upload-[a-z0-9-]{8,120}";

const AGENT_ROUTE_PATTERNS = [
  { pattern: new RegExp(`^/api/agent/catalog$`), methods: { GET: "read" } },
  { pattern: new RegExp(`^/api/agent/sessions$`), methods: { GET: "read", POST: "mutate" } },
  { pattern: new RegExp(`^/api/agent/sessions/${SESSION_ID_SEG}$`), methods: { DELETE: "mutate" } },
  { pattern: new RegExp(`^/api/agent/sessions/${SESSION_ID_SEG}/runs$`), methods: { POST: "stream" } },
  { pattern: new RegExp(`^/api/agent/sessions/${SESSION_ID_SEG}/runs/${RUN_ID_SEG}/cancel$`), methods: { POST: "mutate" } },
  { pattern: new RegExp(`^/api/agent/sessions/${SESSION_ID_SEG}/files$`), methods: { GET: "read", POST: "upload" } },
  { pattern: new RegExp(`^/api/agent/sessions/${SESSION_ID_SEG}/files/${FILE_ID_SEG}$`), methods: { GET: "download", DELETE: "mutate" } },
  { pattern: new RegExp(`^/api/agent/sessions/${SESSION_ID_SEG}/files/${FILE_ID_SEG}/preview$`), methods: { GET: "read" } },
  { pattern: new RegExp(`^/api/agent/sessions/${SESSION_ID_SEG}/files/${FILE_ID_SEG}/content$`), methods: { PUT: "edit" } },
  { pattern: new RegExp(`^/api/agent/sessions/${SESSION_ID_SEG}/uploads$`), methods: { POST: "mutate" } },
  { pattern: new RegExp(`^/api/agent/sessions/${SESSION_ID_SEG}/uploads/${UPLOAD_ID_SEG}/chunks/[0-9]+$`), methods: { PUT: "chunk" } },
  { pattern: new RegExp(`^/api/agent/sessions/${SESSION_ID_SEG}/uploads/${UPLOAD_ID_SEG}/complete$`), methods: { POST: "mutate" } },
  { pattern: new RegExp(`^/api/agent/sessions/${SESSION_ID_SEG}/uploads/${UPLOAD_ID_SEG}$`), methods: { DELETE: "mutate" } },
];

class OriginError extends Error {
  constructor(kind, status = null) {
    super(kind);
    this.kind = kind;
    this.status = status;
  }
}

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function allowedOrigins(environment) {
  return (environment.ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function isAllowedOrigin(request, environment) {
  const origin = request.headers.get("origin");
  if (!origin) {
    return { allowed: true, origin: null, missing: true };
  }

  return { allowed: allowedOrigins(environment).includes(origin), origin, missing: false };
}

function corsHeaders(origin, { agent = false, credentials = agent } = {}) {
  if (!origin) {
    return {};
  }

  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": agent ? "GET, POST, PUT, DELETE, OPTIONS" : "GET, POST, OPTIONS",
    "access-control-allow-headers": agent
      ? "content-type, x-snn-file-name, x-snn-file-content-type"
      : "content-type",
    ...(credentials ? { "access-control-allow-credentials": "true" } : {}),
    vary: "Origin",
  };
}

function jsonResponse(status, body, origin, { agent = false, credentials = agent, extraHeaders } = {}) {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...corsHeaders(origin, { agent, credentials }),
  });
  appendExtraHeaders(headers, extraHeaders);
  return new Response(JSON.stringify(body), { status, headers });
}

function sseResponse(body, origin, { agent = false, extraHeaders } = {}) {
  const headers = new Headers({
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    "x-accel-buffering": "no",
    ...corsHeaders(origin, { agent }),
  });
  appendExtraHeaders(headers, extraHeaders);
  return new Response(body, { status: 200, headers });
}

function appendExtraHeaders(headers, extraHeaders) {
  if (!extraHeaders) return;
  for (const [key, value] of extraHeaders) {
    headers.append(key, value);
  }
}

function requestId() {
  return crypto.randomUUID();
}

function clientRateLimitKey(request) {
  return request.headers.get("cf-connecting-ip") || "unknown-client";
}

async function enforceRateLimit(binding, request, prefix = "") {
  if (!binding || typeof binding.limit !== "function") {
    throw new Error("Rate limiting binding is not configured");
  }

  const { success } = await binding.limit({ key: prefix + clientRateLimitKey(request) });
  return success;
}

function originUrl(environment, path) {
  const origin = new URL(environment.AI_ORIGIN_URL);
  if (origin.protocol !== "https:") {
    throw new Error("AI_ORIGIN_URL must use HTTPS");
  }
  return new URL(path.replace(/^\//, ""), `${origin.toString().replace(/\/+$/, "")}/`).toString();
}

function originHeaders(environment) {
  if (!environment.CF_ACCESS_CLIENT_ID || !environment.CF_ACCESS_CLIENT_SECRET) {
    throw new Error("Cloudflare Access service token is not configured");
  }

  return {
    "CF-Access-Client-Id": environment.CF_ACCESS_CLIENT_ID,
    "CF-Access-Client-Secret": environment.CF_ACCESS_CLIENT_SECRET,
  };
}

async function fetchOrigin(fetchImpl, environment, path, init, externalSignal, { throwOnHttpError = true } = {}) {
  const controller = new AbortController();
  const timeoutMs = parsePositiveInteger(environment.AI_ORIGIN_CONNECT_TIMEOUT_MS, 45_000);
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const abortFromExternalSignal = () => controller.abort();
  externalSignal?.addEventListener("abort", abortFromExternalSignal, { once: true });

  function cleanup() {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener("abort", abortFromExternalSignal);
  }

  try {
    const response = await fetchImpl(originUrl(environment, path), {
      ...init,
      redirect: "manual",
      headers: {
        ...originHeaders(environment),
        ...init.headers,
      },
      signal: controller.signal,
    });

    if ((response.status >= 300 && response.status < 400) || (throwOnHttpError && !response.ok)) {
      await response.body?.cancel();
      throw new OriginError("http", response.status);
    }

    clearTimeout(timeoutId);
    return { response, controller, cleanup, externalSignal };
  } catch (error) {
    cleanup();
    if (error instanceof OriginError) {
      throw error;
    }
    if (externalSignal?.aborted) {
      throw new OriginError("aborted");
    }
    if (error?.name === "AbortError") {
      throw new OriginError("timeout");
    }
    throw new OriginError("network");
  }
}

function bodyReadTimeoutMs(environment) {
  return parsePositiveInteger(
    environment.AI_ORIGIN_BODY_TIMEOUT_MS,
    parsePositiveInteger(environment.AI_ORIGIN_STREAM_IDLE_TIMEOUT_MS, 60_000),
  );
}

async function readOriginBytes(origin, timeoutMs) {
  if (!origin.response.body) {
    origin.cleanup();
    return new Uint8Array(0);
  }

  const reader = origin.response.body.getReader();
  const chunks = [];
  let totalLength = 0;
  let timedOut = false;
  let abortedExternally = false;
  let timeoutId;
  let onExternalAbort;

  const timeoutPromise = new Promise((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      timedOut = true;
      origin.controller.abort();
      void reader.cancel().catch(() => {});
      reject(new OriginError("timeout"));
    }, timeoutMs);
  });

  const externalPromise = origin.externalSignal
    ? new Promise((_resolve, reject) => {
        if (origin.externalSignal.aborted) {
          abortedExternally = true;
          reject(new OriginError("aborted"));
          return;
        }
        onExternalAbort = () => {
          abortedExternally = true;
          origin.controller.abort();
          void reader.cancel().catch(() => {});
          reject(new OriginError("aborted"));
        };
        origin.externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      })
    : null;

  const readAll = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          chunks.push(value);
          totalLength += value.byteLength;
        }
      }
      const out = new Uint8Array(totalLength);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return out;
    } catch (error) {
      if (abortedExternally || origin.externalSignal?.aborted) throw new OriginError("aborted");
      if (timedOut || error?.name === "AbortError") throw new OriginError("timeout");
      throw new OriginError("network");
    }
  })();

  try {
    return await Promise.race(externalPromise ? [readAll, timeoutPromise, externalPromise] : [readAll, timeoutPromise]);
  } finally {
    clearTimeout(timeoutId);
    if (origin.externalSignal && onExternalAbort) {
      origin.externalSignal.removeEventListener("abort", onExternalAbort);
    }
    try { reader.releaseLock(); } catch {}
    origin.cleanup();
  }
}

async function readOriginJson(origin, timeoutMs) {
  const bytes = await readOriginBytes(origin, timeoutMs);
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new OriginError("response");
  }
}

function streamBinaryWithIdleTimeout(origin, timeoutMs) {
  if (!origin.response.body) {
    origin.cleanup();
    throw new OriginError("response");
  }

  const reader = origin.response.body.getReader();
  let settled = false;
  let idleTimeoutId;
  let resetIdleTimeout;

  function cleanup() {
    clearTimeout(idleTimeoutId);
    origin.cleanup();
    try { reader.releaseLock(); } catch {}
  }

  return new ReadableStream({
    start(controller) {
      const failIdle = () => {
        if (settled) return;
        settled = true;
        origin.controller.abort();
        void reader.cancel().catch(() => {});
        cleanup();
        controller.error(new OriginError("timeout"));
      };
      resetIdleTimeout = () => {
        clearTimeout(idleTimeoutId);
        idleTimeoutId = setTimeout(failIdle, timeoutMs);
      };
      resetIdleTimeout();
    },
    async pull(controller) {
      if (settled) return;
      try {
        const { done, value } = await reader.read();
        if (settled) return;
        if (done) {
          settled = true;
          controller.close();
          cleanup();
          return;
        }
        resetIdleTimeout();
        if (value && value.byteLength > 0) {
          controller.enqueue(value);
        }
      } catch (error) {
        if (!settled) {
          settled = true;
          cleanup();
          if (origin.externalSignal?.aborted) {
            controller.error(new OriginError("aborted"));
          } else if (error?.name === "AbortError") {
            controller.error(new OriginError("timeout"));
          } else {
            controller.error(new OriginError("network"));
          }
        }
      }
    },
    async cancel() {
      if (settled) return;
      settled = true;
      origin.controller.abort();
      try {
        await reader.cancel();
      } finally {
        cleanup();
      }
    },
  });
}

function streamWithIdleTimeout(origin, timeoutMs, requestId) {
  if (!origin.response.body) {
    origin.cleanup();
    throw new OriginError("response");
  }

  const reader = origin.response.body.getReader();
  const encoder = new TextEncoder();
  let settled = false;
  let idleTimeoutId;
  let resetIdleTimeout;

  function cleanup() {
    clearTimeout(idleTimeoutId);
    origin.cleanup();
    reader.releaseLock();
  }

  return new ReadableStream({
    start(controller) {
      const failIdle = () => {
        if (settled) return;
        settled = true;
        origin.controller.abort();
        controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({ error: "SNN AI service stream timed out", code: "stream_timeout", requestId })}\n\n`));
        controller.close();
        cleanup();
      };
      resetIdleTimeout = () => {
        clearTimeout(idleTimeoutId);
        idleTimeoutId = setTimeout(failIdle, timeoutMs);
      };
      resetIdleTimeout();
    },
    async pull(controller) {
      if (settled) return;
      try {
        const { done, value } = await reader.read();
        if (settled) return;
        if (done) {
          settled = true;
          controller.close();
          cleanup();
          return;
        }
        resetIdleTimeout();
        controller.enqueue(value);
      } catch {
        if (!settled) {
          settled = true;
          if (!origin.externalSignal?.aborted) {
            controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({ error: "SNN AI service stream failed", code: "upstream_unavailable", requestId })}\n\n`));
          }
          controller.close();
          cleanup();
        }
      }
    },
    async cancel() {
      if (settled) return;
      settled = true;
      origin.controller.abort();
      try {
        await reader.cancel();
      } finally {
        cleanup();
      }
    },
  });
}

function matchAgentRoute(pathname, method) {
  if (pathname !== "/api/agent" && !pathname.startsWith("/api/agent/")) {
    return null;
  }
  for (const route of AGENT_ROUTE_PATTERNS) {
    if (route.pattern.test(pathname)) {
      if (method === "OPTIONS") return { matched: true, methodAllowed: true, kind: "options" };
      const kind = route.methods[method];
      return kind ? { matched: true, methodAllowed: true, kind } : { matched: true, methodAllowed: false, kind: null };
    }
  }
  return { matched: false, methodAllowed: false, kind: null };
}

function projectCapabilities(rawCapabilities) {
  const out = {
    thinking: rawCapabilities?.thinking === true,
    webSearch: rawCapabilities?.webSearch === true,
  };
  if (typeof rawCapabilities?.agent === "boolean") {
    out.agent = rawCapabilities.agent;
  }
  if (typeof rawCapabilities?.attachments === "boolean") {
    out.attachments = rawCapabilities.attachments;
  }
  const readiness = rawCapabilities?.agentReadiness;
  if (readiness && typeof readiness === "object" && !Array.isArray(readiness)) {
    out.agentReadiness = {
      ...(typeof readiness.configured === "boolean" ? { configured: readiness.configured } : {}),
      ...(typeof readiness.state === "string" ? { state: readiness.state } : {}),
      ...(typeof readiness.runtimeReady === "boolean" ? { runtimeReady: readiness.runtimeReady } : {}),
      ...(typeof readiness.toolsReady === "string" ? { toolsReady: readiness.toolsReady } : {}),
      ...(typeof readiness.modelToolCallingVerified === "string"
        ? { modelToolCallingVerified: readiness.modelToolCallingVerified }
        : {}),
    };
  }
  return out;
}

function isOwnerCookie(cookie, name) {
  return cookie.startsWith(name + "=") || cookie.startsWith("__Host-" + name + "=");
}

function agentSetCookies(headers, name) {
  const values = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : headers.getAll("Set-Cookie");
  return values.filter(cookie => isOwnerCookie(cookie, name)).map(cookie => ["set-cookie", cookie]);
}

function collectAgentResponseHeaders(originResponse, origin, cookies) {
  const headers = new Headers({
    "cache-control": "no-store",
    ...corsHeaders(origin, { agent: true }),
  });
  for (const name of ["content-type", "content-disposition", "content-length"]) {
    const val = originResponse.headers.get(name);
    if (val) headers.set(name, val);
  }
  appendExtraHeaders(headers, cookies);
  return headers;
}

function forwardAgentRequestHeaders(request, cookieName) {
  const headers = {};
  for (const name of ["origin", "content-type", "x-snn-file-name", "x-snn-file-content-type"]) {
    const val = request.headers.get(name);
    if (val !== null) headers[name] = val;
  }
  const owners = (request.headers.get("cookie") || "").split(";").map(part => part.trim()).filter(part => isOwnerCookie(part, cookieName));
  if (owners.length) headers.cookie = owners.join("; ");
  return headers;
}

function safeLog(logger, data) {
  logger.log(JSON.stringify(data));
}

export async function handleRequest(request, environment, { fetchImpl = fetch, logger = console } = {}) {
  const url = new URL(request.url);
  // Worker route wildcards also match sibling names, e.g. /api/aircraft.
  // Keep those on the shared host's original Tunnel, without private-origin credentials.
  if (url.hostname === "api.snnai.cn" && /^\/(?:api\/(?:ai|agent)|internal)[A-Za-z0-9._~-]/.test(url.pathname)) {
    return fetchImpl(request, { redirect: "manual" });
  }

  const startedAt = Date.now();
  const id = requestId();
  const { allowed, origin, missing: originMissing } = isAllowedOrigin(request, environment);
  let responseStatus = 500;
  let originStatus = null;
  let rateLimited = false;

  try {
    const agentRoute = matchAgentRoute(url.pathname, request.method);
    if (!allowed) {
      responseStatus = 403;
      return jsonResponse(responseStatus, { error: "Origin is not allowed", requestId: id }, null);
    }

    if (agentRoute) {
      if (!agentRoute.matched) {
        responseStatus = 404;
        return jsonResponse(responseStatus, { error: "Not found", requestId: id }, origin, { agent: true });
      }
      if (request.method === "OPTIONS") {
        if (originMissing || !allowed) {
          responseStatus = 403;
          return jsonResponse(responseStatus, { error: "Origin is not allowed", requestId: id }, null, { agent: true });
        }
        responseStatus = 204;
        return new Response(null, { status: responseStatus, headers: corsHeaders(origin, { agent: true }) });
      }
      if (!agentRoute.methodAllowed) {
        responseStatus = 405;
        return jsonResponse(responseStatus, { error: "Method not allowed", requestId: id }, origin, { agent: true });
      }
      if (request.method !== "GET" && (originMissing || !allowed)) {
        responseStatus = 403;
        return jsonResponse(responseStatus, { error: "Origin is not allowed", requestId: id }, null, { agent: true });
      }

      const isChunk = agentRoute.kind === "chunk";
      const limiter = agentRoute.kind === "read" || agentRoute.kind === "download" || isChunk
        ? environment.AI_STATUS_RATE_LIMIT
        : environment.AI_CHAT_RATE_LIMIT;
      // A 50 MiB upload needs 13 chunks. Keep their counter separate from chat and reads.
      const withinLimit = await enforceRateLimit(limiter, request, isChunk ? "chunk:" : "");
      if (!withinLimit) {
        rateLimited = true;
        responseStatus = 429;
        return jsonResponse(responseStatus, { error: "Too many requests", requestId: id }, origin, { agent: true });
      }

      let maxAgentBytes = agentRoute.kind === "upload" || isChunk
        ? parsePositiveInteger(environment.MAX_AGENT_UPLOAD_BODY_BYTES, 55_000_000)
        : parsePositiveInteger(environment.MAX_CHAT_BODY_BYTES, 65_536);
      if (agentRoute.kind === "edit") maxAgentBytes = FILE_LIMITS.directTextEditMaxBytes + 4096;

      let bodyPayload;
      if (request.method !== "GET" && request.method !== "HEAD") {
        const contentLength = Number.parseInt(request.headers.get("content-length") || "0", 10);
        if (contentLength > maxAgentBytes) {
          responseStatus = 413;
          return jsonResponse(responseStatus, { error: "Request is too large", requestId: id }, origin, { agent: true });
        }
        const bytes = await request.arrayBuffer();
        if (bytes.byteLength > maxAgentBytes) {
          responseStatus = 413;
          return jsonResponse(responseStatus, { error: "Request is too large", requestId: id }, origin, { agent: true });
        }
        bodyPayload = bytes.byteLength > 0 ? bytes : undefined;
      }

      try {
        const cookieName = environment.SNN_AGENT_PUBLIC_COOKIE_NAME || "snn_agent_owner";
        const originRequest = await fetchOrigin(
          fetchImpl,
          environment,
          url.pathname + url.search,
          {
            method: request.method,
            headers: forwardAgentRequestHeaders(request, cookieName),
            ...(bodyPayload !== undefined ? { body: bodyPayload } : {}),
          },
          request.signal,
          { throwOnHttpError: false },
        );
        originStatus = originRequest.response.status;
        const cookies = agentSetCookies(originRequest.response.headers, cookieName);

        if (agentRoute.kind === "stream" && originRequest.response.ok) {
          responseStatus = 200;
          return sseResponse(
            streamWithIdleTimeout(
              originRequest,
              parsePositiveInteger(environment.AI_ORIGIN_STREAM_IDLE_TIMEOUT_MS, 60_000),
              id,
            ),
            origin,
            { agent: true, extraHeaders: cookies },
          );
        }

        const headers = collectAgentResponseHeaders(originRequest.response, origin, cookies);
        if (agentRoute.kind === "download" && originRequest.response.ok) {
          responseStatus = originStatus;
          return new Response(
            streamBinaryWithIdleTimeout(
              originRequest,
              parsePositiveInteger(environment.AI_ORIGIN_STREAM_IDLE_TIMEOUT_MS, 60_000),
            ),
            { status: originStatus, headers },
          );
        }

        let responseBody = null;
        if (originStatus === 204) {
          originRequest.cleanup();
        } else {
          responseBody = await readOriginBytes(originRequest, bodyReadTimeoutMs(environment));
        }
        responseStatus = originStatus;
        return new Response(responseBody, { status: originStatus, headers });
      } catch (error) {
        originStatus = error.status ?? null;
        responseStatus = error.kind === "timeout" ? 504 : 503;
        return jsonResponse(responseStatus, { error: "SNN AI service is unavailable", requestId: id }, origin, { agent: true });
      }
    }

    const isStatus = url.pathname === "/api/ai/status";
    const isChat = url.pathname === "/api/ai/chat";
    const isChatStream = url.pathname === "/api/ai/chat/stream";
    if (!isStatus && !isChat && !isChatStream) {
      responseStatus = 404;
      return jsonResponse(responseStatus, { error: "Not found", requestId: id }, origin);
    }

    if (request.method === "OPTIONS") {
      responseStatus = 204;
      return new Response(null, { status: responseStatus, headers: corsHeaders(origin, { credentials: isStatus }) });
    }

    if (isStatus && request.method === "GET") {
      const withinLimit = await enforceRateLimit(environment.AI_STATUS_RATE_LIMIT, request);
      if (!withinLimit) {
        rateLimited = true;
        responseStatus = 429;
        return jsonResponse(responseStatus, { error: "Too many requests", requestId: id }, origin, { credentials: true });
      }

      try {
        const originRequest = await fetchOrigin(fetchImpl, environment, "/api/ai/status", {
          method: "GET",
        }, request.signal);
        originStatus = originRequest.response.status;
        const body = await readOriginJson(originRequest, bodyReadTimeoutMs(environment));
        const validStatus =
          typeof body?.online === "boolean" && typeof body?.status === "string";
        responseStatus = 200;
        return jsonResponse(
          responseStatus,
          validStatus
            ? {
                online: body.online,
                model: typeof body.model === "string" ? body.model : null,
                status: body.status,
                capabilities: projectCapabilities(body.capabilities),
                ...(typeof body.releaseId === "string" ? { releaseId: body.releaseId } : {}),
              }
            : { online: false, model: null, status: "offline", capabilities: { thinking: false, webSearch: false } },
          origin,
          { credentials: true },
        );
      } catch (error) {
        originStatus = error.status ?? null;
        responseStatus = 200;
        return jsonResponse(
          responseStatus,
          { online: false, model: null, status: "offline" },
          origin,
          { credentials: true },
        );
      }
    }

    if ((isChat || isChatStream) && request.method === "POST") {
      const contentLength = Number.parseInt(request.headers.get("content-length") || "0", 10);
      const maxBytes = parsePositiveInteger(environment.MAX_CHAT_BODY_BYTES, 65_536);
      if (contentLength > maxBytes) {
        responseStatus = 413;
        return jsonResponse(responseStatus, { error: "Request is too large", requestId: id }, origin);
      }

      const bodyBytes = await request.arrayBuffer();
      if (bodyBytes.byteLength > maxBytes) {
        responseStatus = 413;
        return jsonResponse(responseStatus, { error: "Request is too large", requestId: id }, origin);
      }

      let body;
      try {
        body = JSON.parse(new TextDecoder().decode(bodyBytes));
      } catch {
        responseStatus = 400;
        return jsonResponse(responseStatus, { error: "Invalid chat request", requestId: id }, origin);
      }

      const messages = validateMessages(body?.messages);
      if (!messages) {
        responseStatus = 400;
        return jsonResponse(responseStatus, { error: "Invalid chat request", requestId: id }, origin);
      }
      const thinking = normalizeThinking(body?.thinking);
      const webSearch = normalizeWebSearch(body?.webSearch);

      const withinLimit = await enforceRateLimit(environment.AI_CHAT_RATE_LIMIT, request);
      if (!withinLimit) {
        rateLimited = true;
        responseStatus = 429;
        return jsonResponse(responseStatus, { error: "Too many requests", requestId: id }, origin);
      }

      if (isChatStream) {
        try {
          const originRequest = await fetchOrigin(fetchImpl, environment, "/api/ai/chat/stream", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ messages, thinking, webSearch }),
          }, request.signal);
          originStatus = originRequest.response.status;
          responseStatus = 200;
          return sseResponse(
            streamWithIdleTimeout(
              originRequest,
              parsePositiveInteger(environment.AI_ORIGIN_STREAM_IDLE_TIMEOUT_MS, 60_000),
              id,
            ),
            origin,
          );
        } catch (error) {
          originStatus = error.status ?? null;
          responseStatus = error.kind === "timeout" ? 504 : 503;
          return jsonResponse(
            responseStatus,
            { error: "SNN AI service is unavailable", requestId: id },
            origin,
          );
        }
      }

      try {
        const originRequest = await fetchOrigin(fetchImpl, environment, "/api/ai/chat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ messages, thinking, webSearch }),
        }, request.signal);
        originStatus = originRequest.response.status;
        const responseBody = await readOriginJson(originRequest, bodyReadTimeoutMs(environment));
        if (typeof responseBody?.reply !== "string" || !responseBody.reply.trim()) {
          responseStatus = 503;
          return jsonResponse(
            responseStatus,
            { error: "SNN AI service is unavailable", requestId: id },
            origin,
          );
        }

        responseStatus = 200;
        return jsonResponse(
          responseStatus,
          {
            reply: responseBody.reply,
            ...(typeof responseBody.model === "string" ? { model: responseBody.model } : {}),
            ...(typeof responseBody.requestId === "string"
              ? { requestId: responseBody.requestId }
              : { requestId: id }),
          },
          origin,
        );
      } catch (error) {
        originStatus = error.status ?? null;
        responseStatus = error.kind === "timeout" ? 504 : 503;
        return jsonResponse(
          responseStatus,
          { error: "SNN AI service is unavailable", requestId: id },
          origin,
        );
      }
    }

    responseStatus = 405;
    return jsonResponse(responseStatus, { error: "Method not allowed", requestId: id }, origin);
  } catch {
    responseStatus = 503;
    return jsonResponse(responseStatus, { error: "SNN AI gateway is unavailable", requestId: id }, origin);
  } finally {
    safeLog(logger, {
      requestId: id,
      method: request.method,
      endpoint: url.pathname,
      status: responseStatus,
      durationMs: Date.now() - startedAt,
      rateLimited,
      originStatus,
    });
  }
}

const gateway = {
  fetch(request, environment) {
    return handleRequest(request, environment);
  },
};

export default gateway;

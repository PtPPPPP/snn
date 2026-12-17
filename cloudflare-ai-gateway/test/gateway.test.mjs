import assert from "node:assert/strict";
import test from "node:test";
import { handleRequest } from "../src/index.mjs";

function rateLimiter(success = true) {
  return { async limit() { return { success }; } };
}

function environment(overrides = {}) {
  return {
    AI_ORIGIN_URL: "https://ai-origin.example.com",
    ALLOWED_ORIGINS: "https://www.example.com,http://localhost:5173",
    MAX_CHAT_BODY_BYTES: "1024",
    AI_ORIGIN_CONNECT_TIMEOUT_MS: "20",
    AI_ORIGIN_STREAM_IDLE_TIMEOUT_MS: "20",
    CF_ACCESS_CLIENT_ID: "test-client-id",
    CF_ACCESS_CLIENT_SECRET: "test-client-secret",
    AI_CHAT_RATE_LIMIT: rateLimiter(),
    AI_STATUS_RATE_LIMIT: rateLimiter(),
    ...overrides,
  };
}

function logger() {
  return { log() {} };
}

function chatRequest(body, headers = {}) {
  return new Request("https://gateway.example.com/api/ai/chat", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function sseResponse(chunks) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function delayedSseResponse(chunks, intervalMs) {
  const encoder = new TextEncoder();
  let timer;
  return new Response(new ReadableStream({
    start(controller) {
      let index = 0;
      timer = setInterval(() => {
        if (index === chunks.length) {
          clearInterval(timer);
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(chunks[index++]));
      }, intervalMs);
    },
    cancel() { clearInterval(timer); },
  }), { headers: { "content-type": "text/event-stream" } });
}

test("shared-host wildcard routes preserve sibling services and own the namespace roots with queries", async () => {
  const deps = { logger: logger(), fetchImpl: async (request, init) => {
    assert.equal(request.headers.has("CF-Access-Client-Secret"), false);
    assert.equal(request.headers.has("CF-Access-Client-Id"), false);
    assert.equal(init.redirect, "manual");
    return new Response(null, { status: 302, headers: { location: "/login" } });
  } };
  for (const path of ["/api/aircraft", "/api/agent-tools", "/internalization"]) {
    const res = await handleRequest(new Request(`https://api.snnai.cn${path}`), environment(), deps);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "/login");
  }
  for (const path of ["/api/ai?view=summary", "/api/agent?view=summary", "/internal?view=summary", "/internal/agent/health"]) {
    const res = await handleRequest(new Request(`https://api.snnai.cn${path}`), environment(), deps);
    assert.equal(res.status, 404);
  }
  const staging = await handleRequest(new Request("https://gateway.example.com/api/aircraft"), environment(), deps);
  assert.equal(staging.status, 404);
});

test("status forwards a valid online contract", async () => {
  const response = await handleRequest(
    new Request("https://gateway.example.com/api/ai/status"),
    environment(),
    {
      fetchImpl: async () =>
        new Response(JSON.stringify({ online: true, model: "Qwen3-test", status: "ready" })),
      logger: logger(),
    },
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    online: true,
    model: "Qwen3-test",
    status: "ready",
    capabilities: { thinking: false, webSearch: false },
  });
});

test("status becomes offline when the origin is unavailable", async () => {
  const response = await handleRequest(
    new Request("https://gateway.example.com/api/ai/status"),
    environment(),
    { fetchImpl: async () => { throw new TypeError("network"); }, logger: logger() },
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    online: false,
    model: null,
    status: "offline",
  });
});

test("chat forwards only messages and adds Access service token headers", async () => {
  let requestHeaders;
  let requestBody;
  const response = await handleRequest(
    chatRequest({
      messages: [{ role: "user", content: "你好" }],
      model: "browser-choice",
      thinking: true,
    }),
    environment(),
    {
      fetchImpl: async (_url, init) => {
        assert.equal(init.redirect, "manual");
        requestHeaders = new Headers(init.headers);
        requestBody = JSON.parse(init.body);
        return new Response(
          JSON.stringify({ reply: "你好，我是 SNN AI。", model: "Qwen3-test", requestId: "node-1" }),
        );
      },
      logger: logger(),
    },
  );

  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.reply, "你好，我是 SNN AI。");
  assert.equal(requestHeaders.get("CF-Access-Client-Id"), "test-client-id");
  assert.equal(requestHeaders.get("CF-Access-Client-Secret"), "test-client-secret");
  assert.deepEqual(requestBody, { messages: [{ role: "user", content: "你好" }], thinking: true, webSearch: false });
  assert.equal(JSON.stringify(body).includes("test-client-secret"), false);
});

test("gateway defaults invalid thinking values to false", async () => {
  let requestBody;
  await handleRequest(
    chatRequest({ messages: [{ role: "user", content: "你好" }], thinking: "true" }),
    environment(),
    {
      fetchImpl: async (_url, init) => {
        requestBody = JSON.parse(init.body);
        return new Response(JSON.stringify({ reply: "回答" }));
      },
      logger: logger(),
    },
  );

  assert.equal(requestBody.thinking, false);
});

test("chat rejects invalid JSON and oversized payloads", async () => {
  const invalid = await handleRequest(
    new Request("https://gateway.example.com/api/ai/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "not-json",
    }),
    environment(),
    { logger: logger() },
  );
  assert.equal(invalid.status, 400);

  const oversized = await handleRequest(
    chatRequest({ messages: [{ role: "user", content: "x".repeat(2_000) }] }),
    environment({ MAX_CHAT_BODY_BYTES: "100" }),
    { logger: logger() },
  );
  assert.equal(oversized.status, 413);
});

test("chat maps origin timeout and origin errors without leaking details", async () => {
  const timeout = await handleRequest(
    chatRequest({ messages: [{ role: "user", content: "测试" }] }),
    environment({ AI_ORIGIN_CONNECT_TIMEOUT_MS: "1" }),
    {
      fetchImpl: async (_url, init) =>
        new Promise((_resolve, reject) =>
          init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))),
        ),
      logger: logger(),
    },
  );
  assert.equal(timeout.status, 504);
  assert.equal((await timeout.json()).error, "SNN AI service is unavailable");

  const unavailable = await handleRequest(
    chatRequest({ messages: [{ role: "user", content: "测试" }] }),
    environment(),
    { fetchImpl: async () => new Response("origin failure", { status: 503 }), logger: logger() },
  );
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).error, "SNN AI service is unavailable");
});

test("gateway applies CORS allow list and chat rate limit", async () => {
  const allowed = await handleRequest(
    new Request("https://gateway.example.com/api/ai/status", {
      headers: { origin: "https://www.example.com" },
    }),
    environment(),
    { fetchImpl: async () => new Response(JSON.stringify({ online: false, model: null, status: "offline" })), logger: logger() },
  );
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("access-control-allow-origin"), "https://www.example.com");

  const blocked = await handleRequest(
    new Request("https://gateway.example.com/api/ai/status", {
      headers: { origin: "https://untrusted.example.com" },
    }),
    environment(),
    { logger: logger() },
  );
  assert.equal(blocked.status, 403);

  const limited = await handleRequest(
    chatRequest({ messages: [{ role: "user", content: "测试" }] }),
    environment({ AI_CHAT_RATE_LIMIT: rateLimiter(false) }),
    { logger: logger() },
  );
  assert.equal(limited.status, 429);

  const statusLimited = await handleRequest(
    new Request("https://gateway.example.com/api/ai/status"),
    environment({ AI_STATUS_RATE_LIMIT: rateLimiter(false) }),
    { logger: logger() },
  );
  assert.equal(statusLimited.status, 429);
});

test("gateway forwards SSE without buffering and preserves Access headers", async () => {
  let headers;
  const request = new Request("https://gateway.example.com/api/ai/chat/stream", {
    method: "POST",
    headers: {
      origin: "https://www.example.com",
      "content-type": "application/json",
    },
    body: JSON.stringify({ messages: [{ role: "user", content: "你好" }] }),
  });
  const response = await handleRequest(request, environment(), {
    fetchImpl: async (_url, init) => {
      headers = new Headers(init.headers);
      return sseResponse([
        'event: delta\ndata: {"text":"你"}\n\n',
        'event: done\ndata: {"model":"Qwen3-test","requestId":"node-1"}\n\n',
      ]);
    },
    logger: logger(),
  });

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://www.example.com");
  assert.equal(headers.get("CF-Access-Client-Id"), "test-client-id");
  assert.equal(headers.get("CF-Access-Client-Secret"), "test-client-secret");
  assert.match(await response.text(), /event: delta/);
});

test("gateway aborts an idle origin stream and emits one error without done", async () => {
  let originSignal;
  const response = await handleRequest(
    new Request("https://gateway.example.com/api/ai/chat/stream", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "测试" }] }),
    }),
    environment({ AI_ORIGIN_STREAM_IDLE_TIMEOUT_MS: "5" }),
    { fetchImpl: async (_url, init) => {
      originSignal = init.signal;
      return new Response(new ReadableStream({ start() {} }), { headers: { "content-type": "text/event-stream" } });
    }, logger: logger() },
  );
  const body = await response.text();
  assert.equal(originSignal.aborted, true);
  assert.equal((body.match(/event: error/g) ?? []).length, 1);
  assert.equal((body.match(/event: done/g) ?? []).length, 0);
  assert.match(body, /"code":"stream_timeout"/);
});

test("gateway resets idle timeout for active origin chunks", async () => {
  const response = await handleRequest(
    new Request("https://gateway.example.com/api/ai/chat/stream", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "测试" }] }),
    }),
    environment({ AI_ORIGIN_STREAM_IDLE_TIMEOUT_MS: "20" }),
    { fetchImpl: async () => delayedSseResponse(["data: A\\n\\n", "data: B\\n\\n", "data: [DONE]\\n\\n"], 5), logger: logger() },
  );
  const body = await response.text();
  assert.match(body, /data: A/);
  assert.match(body, /data: B/);
  assert.match(body, /data: \[DONE\]/);
  assert.doesNotMatch(body, /event: error/);
});

test("gateway propagates browser cancellation to the origin request", async () => {
  const abortController = new AbortController();
  let originSignal;
  const response = await handleRequest(
    new Request("https://gateway.example.com/api/ai/chat/stream", {
      method: "POST", signal: abortController.signal, headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "测试" }] }),
    }),
    environment(),
    { fetchImpl: async (_url, init) => {
      originSignal = init.signal;
      return new Response(new ReadableStream({ start() {} }), { headers: { "content-type": "text/event-stream" } });
    }, logger: logger() },
  );
  abortController.abort();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(originSignal.aborted, true);
  await response.body.cancel();
});

test("status preserves agent capability fields and releaseId when provided by AI Node", async () => {
  const readiness = { configured: true, state: "ready", runtimeReady: true, toolsReady: "verified", modelToolCallingVerified: "verified" };
  const response = await handleRequest(
    new Request("https://gateway.example.com/api/ai/status", { headers: { origin: "https://www.example.com" } }),
    environment(),
    {
      fetchImpl: async () => new Response(JSON.stringify({
        online: true,
        model: "Qwen3-test",
        status: "ready",
        releaseId: "bf0b44f",
        capabilities: { thinking: true, webSearch: true, agent: true, attachments: true, agentReadiness: readiness },
      })),
      logger: logger(),
    },
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-credentials"), "true");
  assert.deepEqual(await response.json(), {
    online: true,
    model: "Qwen3-test",
    status: "ready",
    releaseId: "bf0b44f",
    capabilities: { thinking: true, webSearch: true, agent: true, attachments: true, agentReadiness: readiness },
  });
});

test("agent rejects origin redirects and keeps Access credentials on the private host", async () => {
  const response = await handleRequest(new Request("https://gateway.example.com/api/agent/catalog"), environment(), {
    fetchImpl: async (_url, init) => {
      assert.equal(init.redirect, "manual");
      return Response.redirect("https://login.example.test/");
    },
    logger: logger(),
  });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("location"), null);
});

test("upload chunks use a separate per-IP counter and enforce its limit", async () => {
  const url = "https://gateway.example.com/api/agent/sessions/snn-agent-12345678/uploads/snn-upload-12345678/chunks/12";
  const request = new Request(url, { method: "PUT", headers: { origin: "https://www.example.com", "cf-connecting-ip": "192.0.2.1" }, body: "chunk" });
  const keys = [];
  const env = environment({
    AI_CHAT_RATE_LIMIT: rateLimiter(false),
    AI_STATUS_RATE_LIMIT: { async limit({ key }) { keys.push(key); return { success: keys.length === 1 }; } },
  });
  const dependencies = { fetchImpl: async () => new Response(null, { status: 204 }), logger: logger() };
  assert.equal((await handleRequest(request.clone(), env, dependencies)).status, 204);
  assert.equal((await handleRequest(request, env, dependencies)).status, 429);
  assert.deepEqual(keys, ["chunk:192.0.2.1", "chunk:192.0.2.1"]);
});

test("gateway forwards allowlisted Agent routes with ownership cookies, restricted file ops, streaming, cancel, and rate limits while rejecting arbitrary paths", async () => {
  const origin = "https://www.example.com";
  const sessionId = "snn-agent-11111111-1111-4111-8111-111111111111";
  const fileId = "snn-file-11111111-1111-4111-8111-111111111111";
  const runId = "snn-run-11111111-1111-4111-8111-111111111111";

  // 1. Arbitrary or internal paths must never be forwarded
  let touchedOrigin = false;
  for (const badPath of ["/internal/agent/status", "/api/agent/admin", `/api/agent/sessions/${sessionId}/exec`, `/api/agent/sessions/${sessionId}/files/../secret`]) {
    const blocked = await handleRequest(
      new Request(`https://gateway.example.com${badPath}`, { method: "GET", headers: { origin } }),
      environment(),
      { fetchImpl: async () => { touchedOrigin = true; return new Response("no"); }, logger: logger() },
    );
    assert.equal(blocked.status, 404, `expected 404 for ${badPath}`);
  }
  assert.equal(touchedOrigin, false);

  // 2. Session creation preserves Set-Cookie and credentials CORS
  const created = await handleRequest(
    new Request("https://gateway.example.com/api/agent/sessions", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: "{}",
    }),
    environment(),
    {
      fetchImpl: async (url, init) => {
        assert.equal(url, "https://ai-origin.example.com/api/agent/sessions");
        assert.equal(init.headers["CF-Access-Client-Id"], "test-client-id");
        return new Response(JSON.stringify({ sessionId, status: "created" }), {
          status: 201,
          headers: [
            ["content-type", "application/json"],
            ["set-cookie", "snn_agent_owner=tok123; Path=/api/agent; HttpOnly; SameSite=Strict"],
            ["set-cookie", "CF_Authorization=private; Secure; HttpOnly"],
          ],
        });
      },
      logger: logger(),
    },
  );
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("access-control-allow-credentials"), "true");
  assert.match(created.headers.get("set-cookie") ?? "", /snn_agent_owner=tok123/);
  assert.equal(created.headers.getSetCookie().length, 1);

  // 3. Restricted file operations forward Cookie & headers and preserve binary download headers
  const uploaded = await handleRequest(
    new Request(`https://gateway.example.com/api/agent/sessions/${sessionId}/files`, {
      method: "POST",
      headers: { origin, cookie: "CF_Authorization=browser; snn_agent_owner=tok123", "content-type": "application/octet-stream", "x-snn-file-name": "notes.md" },
      body: "hello",
    }),
    environment(),
    {
      fetchImpl: async (_url, init) => {
        assert.equal(init.headers.cookie, "snn_agent_owner=tok123");
        assert.equal(init.headers["x-snn-file-name"], "notes.md");
        return new Response(JSON.stringify({ file: { fileId } }), { status: 201, headers: { "content-type": "application/json" } });
      },
      logger: logger(),
    },
  );
  assert.equal(uploaded.status, 201);

  const edited = await handleRequest(
    new Request(`https://gateway.example.com/api/agent/sessions/${sessionId}/files/${fileId}/content`, {
      method: "PUT",
      headers: { origin, cookie: "snn_agent_owner=tok123", "content-type": "application/json" },
      body: JSON.stringify({ content: "a".repeat(70_000), baseSha256: "a".repeat(64) }),
    }),
    environment(),
    {
      fetchImpl: async (_url, init) => {
        assert.equal(init.method, "PUT");
        return new Response(JSON.stringify({ sha256: "b".repeat(64) }), { status: 200, headers: { "content-type": "application/json" } });
      },
      logger: logger(),
    },
  );
  assert.equal(edited.status, 200);

  const downloaded = await handleRequest(
    new Request(`https://gateway.example.com/api/agent/sessions/${sessionId}/files/${fileId}`, {
      method: "GET",
      headers: { origin, cookie: "snn_agent_owner=tok123" },
    }),
    environment(),
    {
      fetchImpl: async () => new Response("updated", { status: 200, headers: { "content-type": "text/markdown", "content-disposition": 'attachment; filename="notes.md"' } }),
      logger: logger(),
    },
  );
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers.get("content-disposition"), 'attachment; filename="notes.md"');
  assert.equal(await downloaded.text(), "updated");

  // 4. Streaming Agent run & cancel propagation + upstream 404 JSON passthrough
  const abortController = new AbortController();
  let streamOriginSignal;
  const runStream = await handleRequest(
    new Request(`https://gateway.example.com/api/agent/sessions/${sessionId}/runs`, {
      method: "POST",
      signal: abortController.signal,
      headers: { origin, cookie: "snn_agent_owner=tok123", "content-type": "application/json" },
      body: JSON.stringify({ message: "inspect" }),
    }),
    environment(),
    {
      fetchImpl: async (_url, init) => {
        streamOriginSignal = init.signal;
        return sseResponse(['event: run.started\ndata: {"type":"run.started"}\n\n', 'event: run.completed\ndata: {"type":"run.completed"}\n\n']);
      },
      logger: logger(),
    },
  );
  assert.equal(runStream.status, 200);
  assert.match(await runStream.text(), /event: run\.completed/);
  assert.equal(streamOriginSignal.aborted, false);

  const cancelled = await handleRequest(
    new Request(`https://gateway.example.com/api/agent/sessions/${sessionId}/runs/${runId}/cancel`, {
      method: "POST",
      headers: { origin, cookie: "snn_agent_owner=tok123", "content-type": "application/json" },
      body: "{}",
    }),
    environment(),
    {
      fetchImpl: async () => new Response(JSON.stringify({ sessionId, runId, status: "cancellation_requested" }), { status: 202, headers: { "content-type": "application/json" } }),
      logger: logger(),
    },
  );
  assert.equal(cancelled.status, 202);

  // 5. Rate limiting applies to Agent routes
  const limited = await handleRequest(
    new Request(`https://gateway.example.com/api/agent/sessions`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" }),
    environment({ AI_CHAT_RATE_LIMIT: rateLimiter(false) }),
    { logger: logger() },
  );
  assert.equal(limited.status, 429);
});

test("gateway enforces body read timeout on status, non-streaming chat, and agent JSON responses", async () => {
  const stalledBody = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"partial":'));
    },
  });
  let statusSignal;
  const statusRes = await handleRequest(
    new Request("https://gateway.example.com/api/ai/status"),
    environment({ AI_ORIGIN_CONNECT_TIMEOUT_MS: "30", AI_ORIGIN_STREAM_IDLE_TIMEOUT_MS: "60" }),
    {
      fetchImpl: async (_url, init) => {
        statusSignal = init.signal;
        return new Response(stalledBody.tee()[0], { status: 200, headers: { "content-type": "application/json" } });
      },
      logger: logger(),
    },
  );
  assert.equal(statusRes.status, 200);
  assert.deepEqual(await statusRes.json(), { online: false, model: null, status: "offline" });
  assert.equal(statusSignal.aborted, true);

  let chatSignal;
  const chatRes = await handleRequest(
    chatRequest({ messages: [{ role: "user", content: "测试正文超时" }] }),
    environment({ AI_ORIGIN_CONNECT_TIMEOUT_MS: "30", AI_ORIGIN_STREAM_IDLE_TIMEOUT_MS: "60" }),
    {
      fetchImpl: async (_url, init) => {
        chatSignal = init.signal;
        return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"reply":')); } }), { status: 200 });
      },
      logger: logger(),
    },
  );
  assert.equal(chatRes.status, 504);
  assert.equal(chatSignal.aborted, true);

  let agentSignal;
  const agentRes = await handleRequest(
    new Request("https://gateway.example.com/api/agent/catalog"),
    environment({ AI_ORIGIN_CONNECT_TIMEOUT_MS: "30", AI_ORIGIN_STREAM_IDLE_TIMEOUT_MS: "60" }),
    {
      fetchImpl: async (_url, init) => {
        agentSignal = init.signal;
        return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"presets":')); } }), { status: 200 });
      },
      logger: logger(),
    },
  );
  assert.equal(agentRes.status, 504);
  assert.equal(agentSignal.aborted, true);
});

test("gateway streams agent downloads chunk-by-chunk without full buffering, forwards headers, propagates cancellation, and enforces idle timeouts", async () => {
  const origin = "https://www.example.com";
  const sessionId = "snn-agent-11111111-1111-4111-8111-111111111111";
  const fileId = "snn-file-11111111-1111-4111-8111-111111111111";
  const downloadUrl = `https://gateway.example.com/api/agent/sessions/${sessionId}/files/${fileId}`;

  // 1. Client receives chunk 1 immediately BEFORE chunk 2 is released
  let releaseChunk2;
  const chunk2Gate = new Promise((resolve) => { releaseChunk2 = resolve; });
  const streamingResp = await handleRequest(
    new Request(downloadUrl, { method: "GET", headers: { origin, cookie: "snn_agent_owner=tok123" } }),
    environment({ AI_ORIGIN_CONNECT_TIMEOUT_MS: "30", AI_ORIGIN_STREAM_IDLE_TIMEOUT_MS: "150" }),
    {
      fetchImpl: async () => new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(new TextEncoder().encode("CHUNK_ONE:"));
            await chunk2Gate;
            controller.enqueue(new TextEncoder().encode("CHUNK_TWO"));
            controller.close();
          },
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-disposition": 'attachment; filename="streamed.bin"',
            "content-length": "20",
          },
        },
      ),
      logger: logger(),
    },
  );
  assert.equal(streamingResp.status, 200);
  assert.equal(streamingResp.headers.get("content-disposition"), 'attachment; filename="streamed.bin"');
  assert.equal(streamingResp.headers.get("cache-control"), "no-store");
  const reader = streamingResp.body.getReader();
  const first = await reader.read();
  assert.equal(first.done, false);
  assert.equal(new TextDecoder().decode(first.value), "CHUNK_ONE:");
  releaseChunk2();
  const second = await reader.read();
  assert.equal(new TextDecoder().decode(second.value), "CHUNK_TWO");
  assert.equal((await reader.read()).done, true);

  // 2. Client cancellation aborts upstream download cleanly
  let cancelOriginSignal;
  let cancelUpstreamCalled = false;
  const abortController = new AbortController();
  const cancelledResp = await handleRequest(
    new Request(downloadUrl, { method: "GET", headers: { origin }, signal: abortController.signal }),
    environment({ AI_ORIGIN_CONNECT_TIMEOUT_MS: "30", AI_ORIGIN_STREAM_IDLE_TIMEOUT_MS: "500" }),
    {
      fetchImpl: async (_url, init) => {
        cancelOriginSignal = init.signal;
        return new Response(new ReadableStream({
          start(c) { c.enqueue(new TextEncoder().encode("PARTIAL")); },
          cancel() { cancelUpstreamCalled = true; },
        }), { status: 200 });
      },
      logger: logger(),
    },
  );
  const cancelReader = cancelledResp.body.getReader();
  await cancelReader.read();
  abortController.abort();
  await cancelReader.cancel();
  assert.equal(cancelOriginSignal.aborted, true);
  assert.equal(cancelUpstreamCalled, true);

  // 3. Stalled chunk 2 triggers idle timeout and aborts upstream
  let stalledOriginSignal;
  const stalledResp = await handleRequest(
    new Request(downloadUrl, { method: "GET", headers: { origin } }),
    environment({ AI_ORIGIN_CONNECT_TIMEOUT_MS: "30", AI_ORIGIN_STREAM_IDLE_TIMEOUT_MS: "35" }),
    {
      fetchImpl: async (_url, init) => {
        stalledOriginSignal = init.signal;
        return new Response(new ReadableStream({
          start(c) { c.enqueue(new TextEncoder().encode("HEAD")); },
        }), { status: 200 });
      },
      logger: logger(),
    },
  );
  const stalledReader = stalledResp.body.getReader();
  const head = await stalledReader.read();
  assert.equal(new TextDecoder().decode(head.value), "HEAD");
  await assert.rejects(() => stalledReader.read());
  assert.equal(stalledOriginSignal.aborted, true);
});

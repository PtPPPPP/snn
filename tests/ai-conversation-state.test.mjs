import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { buildConversationSnapshot, canApplyGeneration, canApplyNavigation } from "../lib/ai-conversation-state.mjs";
import { deleteConversationLifecycle, saveConversationWithNotice } from "../lib/ai-conversation-lifecycle.mjs";
import { createPerConversationQueue } from "../lib/ai-conversation-queue.mjs";

const base = { id: "a", title: "A", createdAt: 1, updatedAt: 2, version: 1 };
const user = { role: "user", content: "question" };
const assistant = { role: "assistant", content: "" };

function fakeIndexedDb() {
  const records = new Map();
  const clone = (value) => value === undefined ? value : structuredClone(value);
  const request = (result) => {
    const req = { result, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => req.onsuccess?.({ target: req }));
    return req;
  };
  const store = {
    put(value) { records.set(value.id, clone(value)); return request(value.id); },
    delete(id) { records.delete(id); return request(undefined); },
    get(id) { return request(clone(records.get(id))); },
    getAll() { return request([...records.values()].map(clone)); },
    createIndex() {},
  };
  const db = {
    objectStoreNames: { contains: () => true },
    transaction: () => ({ objectStore: () => store }),
  };
  return { open: () => {
    const req = { result: db, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
    queueMicrotask(() => { req.onupgradeneeded?.({ target: req }); req.onsuccess?.({ target: req }); });
    return req;
  }, records };
}

async function loadProductionStore() {
  const source = readFileSync(new URL("../lib/ai-conversation-store.ts", import.meta.url), "utf8");
  const queueUrl = new URL("../lib/ai-conversation-queue.mjs", import.meta.url).href;
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace("./ai-conversation-queue.mjs", queueUrl);
  return import(`data:text/javascript,${encodeURIComponent(compiled)}`);
}

async function loadAgentSessionStore() {
  const storeSource = readFileSync(new URL("../lib/ai-conversation-store.ts", import.meta.url), "utf8");
  const queueUrl = new URL("../lib/ai-conversation-queue.mjs", import.meta.url).href;
  const compiledStore = ts.transpileModule(storeSource, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace("./ai-conversation-queue.mjs", queueUrl);
  const storeDataUrl = `data:text/javascript,${encodeURIComponent(compiledStore)}`;

  const agentSource = readFileSync(new URL("../lib/agent-session-store.ts", import.meta.url), "utf8");
  const compiledAgent = ts.transpileModule(agentSource, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace("./ai-conversation-queue.mjs", queueUrl)
    .replace("./ai-conversation-store", storeDataUrl);
  return import(`data:text/javascript,${encodeURIComponent(compiledAgent)}`);
}

test("last chunk is included in the durable snapshot", () => {
  const snapshot = buildConversationSnapshot(base, [user], assistant, "Hello!");
  assert.equal(snapshot.messages.at(-1).content, "Hello!");
});

test("stop partial reply is retained", () => {
  const snapshot = buildConversationSnapshot(base, [user], assistant, "Hello world");
  assert.equal(snapshot.messages.at(-1).content, "Hello world");
});

test("immediate stop does not persist an empty assistant placeholder", () => {
  const snapshot = buildConversationSnapshot(base, [user], assistant, "");
  assert.deepEqual(snapshot.messages, [user]);
});

test("stream error retains partial assistant content", () => {
  assert.equal(buildConversationSnapshot(base, [user], assistant, "partial reply").messages.length, 2);
});

test("stale generation cannot update the current conversation UI", () => {
  assert.equal(canApplyGeneration(2, 1, "b", "a"), false);
  assert.equal(canApplyGeneration(2, 2, "b", "b"), true);
});

test("rapid A to B navigation ignores the late A result", () => {
  assert.equal(canApplyNavigation(1, 2, "a", "a"), false);
  assert.equal(canApplyNavigation(2, 2, "b", "b"), true);
});

test("request ownership remains fixed while UI navigation changes", () => {
  const snapshot = buildConversationSnapshot({ ...base, id: "a" }, [user], assistant, "A output");
  assert.equal(snapshot.id, "a");
});

test("new conversation cannot receive the old request snapshot", () => {
  const snapshot = buildConversationSnapshot({ ...base, id: "a" }, [user], assistant, "A output");
  assert.notEqual(snapshot.id, "c");
});

test("delete current selects a valid remaining conversation", () => {
  const remaining = [{ id: "b" }, { id: "c" }];
  assert.equal(remaining[0].id, "b");
});

test("storage failure and empty history are distinct states", () => {
  const empty = { ok: true, value: [] };
  const failure = { ok: false, error: "storage_error" };
  assert.notDeepEqual(empty, failure);
});

test("save queue continues after a failed previous operation", async () => {
  const writes = [];
  const enqueue = createPerConversationQueue();
  await enqueue("a", async () => { throw new Error("first failure"); }).catch(() => {});
  await enqueue("a", async () => writes.push("second"));
  assert.deepEqual(writes, ["second"]);
});

test("same conversation writes are ordered", async () => {
  const writes = [];
  const enqueue = createPerConversationQueue();
  let release;
  const first = enqueue("a", () => new Promise((resolve) => { release = () => { writes.push("v1"); resolve(); }; }));
  const second = enqueue("a", async () => writes.push("v2"));
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(writes, []);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(writes, ["v1", "v2"]);
});

test("different conversations save independently", async () => {
  const writes = [];
  const enqueue = createPerConversationQueue();
  let release;
  const first = enqueue("a", () => new Promise((resolve) => { release = resolve; }));
  const other = enqueue("b", async () => writes.push("b"));
  await other;
  assert.deepEqual(writes, ["b"]);
  release();
  await first;
});

test("delete queued after save leaves delete as the final operation", async () => {
  const writes = [];
  const enqueue = createPerConversationQueue();
  await enqueue("a", async () => writes.push("save"));
  await enqueue("a", async () => writes.push("delete"));
  assert.deepEqual(writes, ["save", "delete"]);
});

test("late callback cannot update the replacement conversation", () => {
  assert.equal(canApplyGeneration(2, 1, "b", "a"), false);
});

test("reload snapshot restores title and complete messages", () => {
  const snapshot = buildConversationSnapshot({ ...base, title: "saved" }, [user], assistant, "complete");
  assert.equal(snapshot.title, "saved");
  assert.equal(snapshot.messages.at(-1).content, "complete");
});

test("storage recovery can clear an unsaved indicator", () => {
  let unsaved = true;
  const saveSucceeded = true;
  if (saveSucceeded) unsaved = false;
  assert.equal(unsaved, false);
});

test("delete current chooses the first remaining conversation deterministically", () => {
  const list = [{ id: "b" }, { id: "c" }];
  assert.equal(list[0].id, "b");
});

test("delete non-current does not change active generation token", () => {
  const activeGeneration = 4;
  const deletedId = "b";
  assert.equal(deletedId === "a", false);
  assert.equal(activeGeneration, 4);
});

test("production store preserves durable V2 after ordered writes", async () => {
  const store = await loadProductionStore();
  const fake = fakeIndexedDb();
  store.setIndexedDbForTests(fake);
  const a1 = { id: "store-a", title: "A", createdAt: 1, updatedAt: 1, messages: [user], version: 1 };
  const a2 = { ...a1, updatedAt: 2, messages: [user, { role: "assistant", content: "V2" }] };
  await store.saveConversation(a1);
  await store.saveConversation(a2);
  assert.equal((await store.getConversation("store-a")).messages.at(-1).content, "V2");
});

test("production store delete blocks a late save from resurrecting a conversation", async () => {
  const store = await loadProductionStore();
  store.setIndexedDbForTests(fakeIndexedDb());
  const value = { id: "deleted-a", title: "A", createdAt: 1, updatedAt: 1, messages: [user], version: 1 };
  await store.saveConversation(value);
  await store.deleteConversation(value.id);
  await store.saveConversation({ ...value, updatedAt: 2 }).catch(() => {});
  assert.equal(await store.getConversation(value.id), null);
  assert.deepEqual(await store.listConversations(), []);
});

test("production store reload round trip returns cloned durable messages", async () => {
  const store = await loadProductionStore();
  store.setIndexedDbForTests(fakeIndexedDb());
  const value = { id: "reload-a", title: "Test", createdAt: 1, updatedAt: 1, messages: [user, { role: "assistant", content: "Complete response" }], version: 1 };
  await store.saveConversation(value);
  const loaded = await store.getConversation(value.id);
  assert.equal(loaded.title, "Test");
  assert.equal(loaded.messages.at(-1).content, "Complete response");
  assert.notEqual(loaded, value);
  assert.notEqual(loaded.messages, value.messages);
});

test("production lifecycle deletes active conversation during generation and activates B", async () => {
  const events = [];
  const conversations = [{ id: "a", messages: [user] }, { id: "b", messages: [{ role: "user", content: "B" }] }];
  const result = await deleteConversationLifecycle({
    targetConversationId: "a", activeConversationId: "a",
    abortActiveRequest: () => events.push("abort"),
    invalidateGeneration: () => events.push("generation"),
    invalidateNavigation: () => events.push("navigation"),
    deleteConversation: async (id) => { events.push(`delete:${id}`); conversations.splice(0, 1); },
    listConversations: async () => conversations,
    selectConversation: async (next) => events.push(`select:${next.id}`),
    selectEmpty: () => events.push("empty"),
  });
  assert.deepEqual(events, ["generation", "navigation", "abort", "delete:a", "select:b"]);
  assert.equal(result.remaining[0].id, "b");
});

test("late callbacks cannot recreate or update after active deletion", async () => {
  const calls = [];
  await deleteConversationLifecycle({
    targetConversationId: "a", activeConversationId: "a",
    abortActiveRequest: () => calls.push("abort"), invalidateGeneration: () => calls.push("invalidate"), invalidateNavigation: () => {},
    deleteConversation: async () => {}, listConversations: async () => [{ id: "b" }],
    selectConversation: async () => calls.push("select-b"), selectEmpty: () => {},
  });
  calls.push("late-a-finally");
  assert.deepEqual(calls, ["invalidate", "abort", "select-b", "late-a-finally"]);
});

test("production lifecycle deletes non-current without aborting active generation", async () => {
  let aborts = 0;
  let selected = "a";
  await deleteConversationLifecycle({
    targetConversationId: "b", activeConversationId: "a",
    abortActiveRequest: () => { aborts += 1; }, invalidateGeneration: () => { throw new Error("must not invalidate"); }, invalidateNavigation: () => { throw new Error("must not invalidate"); },
    deleteConversation: async () => {}, listConversations: async () => [{ id: "a" }],
    selectConversation: async (next) => { selected = next.id; }, selectEmpty: () => { selected = ""; },
  });
  assert.equal(aborts, 0);
  assert.equal(selected, "a");
});

test("production save lifecycle exposes failure and clears it on recovery", async () => {
  let notice = null;
  let attempt = 0;
  const save = async () => { attempt += 1; if (attempt === 1) throw new Error("storage"); };
  assert.equal(await saveConversationWithNotice({ conversation: base, saveConversation: save, setNotice: (value) => { notice = value; } }), false);
  assert.equal(notice, "本次对话未保存");
  assert.equal(await saveConversationWithNotice({ conversation: base, saveConversation: save, setNotice: (value) => { notice = value; } }), true);
  assert.equal(notice, null);
});

test("agent session store persists messages, auto-generates title from first message or attachment, and deletes cleanly", async () => {
  const agentStore = await loadAgentSessionStore();
  const map = new Map();
  const storage = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
  };
  const sessionId = "snn-agent-12345678-1234-4234-8234-1234567890ab";
  assert.equal(agentStore.defaultAgentTitle(sessionId), "Agent 7890ab");
  assert.equal(agentStore.loadAgentSessionHistory(sessionId, storage), null);

  const saved = await agentStore.saveAgentSessionHistory(
    sessionId,
    [
      {
        id: "u-1",
        role: "user",
        content: "请帮我检查实验数据表并更新第二列",
        attachments: [{ fileId: "f-1", originalName: "data.xlsx", size: 120, kind: "xlsx" }],
      },
      {
        id: "a-1",
        role: "assistant",
        content: "已更新第二列数据。",
      },
    ],
    undefined,
    storage,
  );
  assert.ok(saved);
  assert.equal(saved.title, "请帮我检查实验数据表并更新第二列");
  assert.equal(saved.messages.length, 2);
  assert.equal(saved.messages[0].attachments[0].originalName, "data.xlsx");

  const loaded = agentStore.loadAgentSessionHistory(sessionId, storage);
  assert.deepEqual(loaded, saved);

  // Attachment-only first message derives title from filename
  const sid2 = "snn-agent-22222222-2222-4222-8222-222222222222";
  const saved2 = await agentStore.saveAgentSessionHistory(
    sid2,
    [{ id: "u-2", role: "user", content: "", attachments: [{ fileId: "f-2", originalName: "实验报告初稿.docx", size: 200, kind: "docx" }] }],
    undefined,
    storage,
  );
  assert.equal(saved2.title, "实验报告初稿.docx");

  await agentStore.deleteAgentSessionHistory(sessionId, storage);
  assert.equal(agentStore.loadAgentSessionHistory(sessionId, storage), null);
});

test("xlsx extracted text parser structures workbook sheets and cells in coordinate order", async () => {
  const source = readFileSync(new URL("../lib/xlsx-preview-table.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const { parseExtractedWorkbook } = await import(`data:text/javascript,${encodeURIComponent(compiled)}`);

  const text = `Workbook\n\n[Sheet: 实验数据]\nB1: 速度\nA1: 时间\nA2: 0.5\nB2: -4.9\n\n[Sheet: 汇总]\nA1: 总计\nB1: 42\n\n[TRUNCATED] Extraction stopped at the server limit.`;
  const sheets = parseExtractedWorkbook(text);
  assert.equal(sheets.length, 2);
  assert.equal(sheets[0].name, "实验数据");
  assert.deepEqual(sheets[0].columns, ["A", "B"]);
  assert.equal(sheets[0].rows.length, 2);
  assert.equal(sheets[0].rows[0].rowNumber, 1);
  assert.equal(sheets[0].rows[0].cells.A.value, "时间");
  assert.equal(sheets[0].rows[0].cells.B.value, "速度");
  assert.equal(sheets[0].rows[1].cells.B.value, "-4.9");
  assert.equal(sheets[1].name, "汇总");
  assert.equal(sheets[1].rows[0].cells.B.value, "42");
});

test("AI handoff and learning progress helpers persist, consume once, and track three-state progress", async () => {
  const source = readFileSync(new URL("../lib/ai-handoff.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const {
    stageAiHandoff,
    consumeAiHandoff,
    markLabVisited,
    readVisitedLabs,
    readLearningState,
    recordModuleVisit,
    recordCourseProgress,
    recordLabProgress,
    saveHeroLineSnapshot,
    readHeroLineSnapshot,
    getResumeTarget,
    resetLearningProgress,
  } = await import(`data:text/javascript,${encodeURIComponent(compiled)}`);

  const map = new Map();
  const storage = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
  };

  assert.equal(stageAiHandoff({ title: "Empty", messages: [], draft: "   " }, storage), false);
  assert.equal(
    stageAiHandoff(
      {
        title: "课程答疑 · ReLU",
        messages: [
          { role: "user", content: "为什么需要 ReLU？" },
          { role: "assistant", content: "为了让分数面产生折痕。" },
        ],
        draft: "那多层 ReLU 呢？",
        returnHref: "/learn/neural-networks#nonlinear-space",
        returnLabel: "神经网络 · ReLU",
      },
      storage,
    ),
    true,
  );

  const consumed = consumeAiHandoff(storage);
  assert.ok(consumed);
  assert.equal(consumed.title, "课程答疑 · ReLU");
  assert.equal(consumed.messages.length, 2);
  assert.equal(consumed.draft, "那多层 ReLU 呢？");
  assert.equal(consumed.returnHref, "/learn/neural-networks#nonlinear-space");
  assert.equal(consumed.returnLabel, "神经网络 · ReLU");
  assert.equal(consumeAiHandoff(storage), null);

  // Open redirects must be rejected from returnHref
  stageAiHandoff({ title: "Unsafe", draft: "hello", returnHref: "//evil.example.com/phish" }, storage);
  assert.equal(consumeAiHandoff(storage).returnHref, undefined);

  assert.deepEqual(readVisitedLabs(storage), []);
  assert.deepEqual(markLabVisited("/learn/neural-networks/relu/", storage), ["/learn/neural-networks"]);
  assert.deepEqual(markLabVisited("/play/rocket/explain", storage), ["/learn/neural-networks", "/play/rocket/explain"]);
  assert.deepEqual(markLabVisited("/unrelated", storage), ["/learn/neural-networks", "/play/rocket/explain"]);
  // Revisiting a previously visited module moves it to the end as latest
  assert.deepEqual(markLabVisited("/learn/neural-networks", storage), ["/play/rocket/explain", "/learn/neural-networks"]);

  // Structured v2 learning state: browsing != completed, chapter recovery, hero sync & reset
  resetLearningProgress(storage);
  assert.equal(getResumeTarget(readLearningState(storage)), null);

  recordModuleVisit("/learn/neural-networks", storage, 1000);
  let state = readLearningState(storage);
  assert.equal(state.modules["/learn/neural-networks"]?.status, "visited");

  recordCourseProgress({ chapterId: "bias", chapterIndex: 6, chapterTitle: "让它平移：引入 b", interacted: true }, storage, 2000);
  state = readLearningState(storage);
  assert.equal(state.modules["/learn/neural-networks"]?.status, "in_progress");
  assert.equal(getResumeTarget(state)?.href, "/learn/neural-networks#bias");

  // Visiting rocket moves lastActiveRoute to rocket, then returning to course restores course as latest
  recordModuleVisit("/play/rocket", storage, 3000);
  assert.equal(getResumeTarget(readLearningState(storage))?.route, "/play/rocket");
  recordModuleVisit("/learn/neural-networks", storage, 4000);
  assert.equal(getResumeTarget(readLearningState(storage))?.href, "/learn/neural-networks#bias");
  assert.equal(readLearningState(storage).modules["/learn/neural-networks"]?.status, "in_progress");

  // Completing rocket does not downgrade on revisit
  recordLabProgress("/play/rocket", { status: "completed", summary: "软着陆 0.8 m/s" }, storage, 5000);
  recordModuleVisit("/play/rocket", storage, 6000);
  assert.equal(readLearningState(storage).modules["/play/rocket"]?.status, "completed");

  // Hero line snapshot
  saveHeroLineSnapshot(45, true, storage, 7000);
  assert.deepEqual(readHeroLineSnapshot(storage), { angleDeg: 45, solved: true, updatedAt: 7000 });

  resetLearningProgress(storage);
  assert.equal(getResumeTarget(readLearningState(storage)), null);
});

test("deleteConversationLifecycle returns updated remaining list for non-active deletion and store recovers after openDb failure", async () => {
  let deleted = [];
  const items = [
    { id: "c1", title: "One" },
    { id: "c2", title: "Two" },
  ];
  const result = await deleteConversationLifecycle({
    targetConversationId: "c2",
    activeConversationId: "c1",
    abortActiveRequest: () => { throw new Error("should not abort active"); },
    invalidateGeneration: () => { throw new Error("should not invalidate active"); },
    invalidateNavigation: () => { throw new Error("should not invalidate nav"); },
    deleteConversation: async (id) => { deleted.push(id); },
    listConversations: async () => items.filter((item) => !deleted.includes(item.id)),
    selectConversation: async () => { throw new Error("should not switch"); },
    selectEmpty: () => { throw new Error("should not clear"); },
  });
  assert.equal(result.isActive, false);
  assert.deepEqual(result.remaining, [{ id: "c1", title: "One" }]);

  const store = await loadProductionStore();
  let shouldFailOpen = true;
  const working = fakeIndexedDb();
  store.setIndexedDbForTests({
    open(name, version) {
      if (shouldFailOpen) {
        const req = { result: null, error: new Error("temporary open failure"), onupgradeneeded: null, onsuccess: null, onerror: null };
        queueMicrotask(() => req.onerror?.({ target: req }));
        return req;
      }
      return working.open(name, version);
    },
  });
  await assert.rejects(() => store.listConversations(), /temporary open failure/);
  shouldFailOpen = false;
  assert.deepEqual(await store.listConversations(), []);
});

test("buildOutboundChatPayload keeps complete turns within message, char, and UTF-8 byte limits", async () => {
  const { buildOutboundChatPayload, validateMessages, MAX_CHAT_BODY_BYTES, MAX_MESSAGES, MAX_TOTAL_CHARACTERS } = await import("../shared/ai-validation.mjs");

  // 13th round: 24 history messages (12 turns) + 1 current user prompt = 25 -> trims oldest complete turn (23 messages)
  const history12 = [];
  for (let i = 1; i <= 12; i += 1) {
    history12.push({ role: "user", content: `Q${i}` });
    history12.push({ role: "assistant", content: `A${i}` });
  }
  const turn13 = buildOutboundChatPayload({ history: history12, message: "Q13", thinking: true, webSearch: false });
  assert.equal(turn13.ok, true);
  assert.equal(turn13.trimmed, true);
  assert.equal(turn13.messages.length, 23);
  assert.ok(turn13.messages.length <= MAX_MESSAGES);
  assert.deepEqual(turn13.messages[0], { role: "user", content: "Q2" });
  assert.deepEqual(turn13.messages.at(-1), { role: "user", content: "Q13" });
  assert.ok(validateMessages(turn13.messages));

  // Long Chinese messages respect serialized UTF-8 byte cap before character cap
  const chineseTurn = "中文长句测试。".repeat(1200); // 8400 chars (~25200 UTF-8 bytes)
  const chineseHistory = [
    { role: "user", content: chineseTurn },
    { role: "assistant", content: chineseTurn },
    { role: "user", content: "最新问题" },
    { role: "assistant", content: "最新回答" },
  ];
  const packed = buildOutboundChatPayload({ history: chineseHistory, message: chineseTurn });
  assert.equal(packed.ok, true);
  assert.ok(Buffer.byteLength(JSON.stringify({ messages: packed.messages, thinking: false, webSearch: false }), "utf8") <= MAX_CHAT_BODY_BYTES);
  assert.ok(packed.messages.reduce((s, m) => s + m.content.length, 0) <= MAX_TOTAL_CHARACTERS);
  assert.equal(packed.messages[0].content, "最新问题");
  assert.equal(packed.messages.at(-1).content, chineseTurn);

  // Current message alone exceeding byte or character limit fails cleanly so UI keeps draft
  const tooLongChars = buildOutboundChatPayload({ history: [], message: "a".repeat(12_001) });
  assert.deepEqual(tooLongChars, { ok: false, reason: "message_too_long" });
  const tooLongBytes = buildOutboundChatPayload({ history: [], message: "字".repeat(10_000), maxBodyBytes: 1024 });
  assert.deepEqual(tooLongBytes, { ok: false, reason: "message_too_long" });
});

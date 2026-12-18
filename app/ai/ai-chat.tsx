"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "../_sections/IntentLink";
import { AiClientError, getAiStatus, streamChatMessage } from "../../lib/ai-client";
import type { AiChatMessage } from "../../lib/ai-client";
import {
  createConversation,
  deleteConversation as deleteConv,
  generateTitle,
  getActiveConversationId,
  getConversation,
  listConversations,
  saveConversation,
  setActiveConversationId,
  type Conversation,
} from "../../lib/ai-conversation-store";
import {
  CLUB_PRESETS,
  EMPTY_STATE,
  NODE_STATES,
  STATUS_DETAILS,
  STATUS_LABELS,
  THINKING_MODE,
  UNAVAILABLE_REPLY,
} from "../../lib/ai-copy";
import {
  clearAiReturnContext,
  consumeAiHandoff,
  readAiReturnContext,
  saveAiReturnContext,
  type AiReturnContext,
} from "../../lib/ai-handoff";
import ChatInput from "./chat-input";
import ChatMessage, { type ChatMessageModel } from "./chat-message";
import ConversationSidebar from "./conversation-sidebar";
import DeleteConversationDialog from "./delete-conversation-dialog";
import styles from "./ai-chat.module.css";
import { buildConversationSnapshot, canApplyGeneration, canApplyNavigation } from "../../lib/ai-conversation-state.mjs";
import { deleteConversationLifecycle, saveConversationWithNotice } from "../../lib/ai-conversation-lifecycle.mjs";
import { buildOutboundChatPayload } from "../../shared/ai-validation.mjs";
import ModeSwitch, { type ChatMode } from "./mode-switch";
import { useAgent } from "./use-agent";
import AgentComposer from "./agent-composer";
import AgentWorkspacePanel from "./agent-files-panel";
import AgentMessage from "./agent-message";
import AgentToolActivity from "./agent-tool-activity";
import { defaultAgentTitle } from "../../lib/agent-session-store";

type AiNodeState = "checking" | "offline" | "online";
const THINKING_STORAGE_KEY = "snn-ai-thinking-mode";
const WEB_SEARCH_STORAGE_KEY = "snn-ai-web-search-mode";

// Thinking preference as a hydration-safe external store (F-01).
// During SSR and the hydration render React uses the server snapshot (false),
// then switches to the live localStorage snapshot after mount — so the first
// client render always matches the server output (no React #418) while the
// persisted preference still restores without user interaction.
function readPreference(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

const preferenceListeners = new Set<() => void>();

function subscribePreference(listener: () => void): () => void {
  preferenceListeners.add(listener);
  return () => preferenceListeners.delete(listener);
}

function preferenceStore(key: string) {
  return {
    subscribe: subscribePreference,
    getSnapshot: () => readPreference(key),
    getServerSnapshot: () => false,
    write(enabled: boolean) {
      try { window.localStorage.setItem(key, String(enabled)); } catch {}
      for (const listener of preferenceListeners) listener();
    },
  };
}
const thinkingPreference = preferenceStore(THINKING_STORAGE_KEY);
const webSearchPreference = preferenceStore(WEB_SEARCH_STORAGE_KEY);

// Workspace panel open/closed is a hydration-safe preference. The server
// snapshot is always false (panel closed during SSR/first render); after
// hydration React switches to the live snapshot, which defaults to open on
// desktop and closed on mobile so the drawer never covers a fresh mobile view.
const WORKSPACE_OPEN_KEY = "snn-agent-workspace-open";
function readWorkspaceOpen(): boolean {
  try {
    const stored = window.localStorage.getItem(WORKSPACE_OPEN_KEY);
    if (stored === "true") return true;
    if (stored === "false") return false;
    return window.matchMedia("(min-width: 901px)").matches;
  } catch {
    return false;
  }
}
const workspaceOpenPreference = {
  subscribe: subscribePreference,
  getSnapshot: readWorkspaceOpen,
  getServerSnapshot: () => false,
  write(open: boolean) {
    try { window.localStorage.setItem(WORKSPACE_OPEN_KEY, String(open)); } catch {}
    for (const listener of preferenceListeners) listener();
  },
};

function toUiMessages(messages: AiChatMessage[]): ChatMessageModel[] {
  return messages.map((m, i) => ({
    id: `${m.role}-${i}-${m.content.length}`,
    role: m.role,
    content: m.content,
  }));
}

function toStoredMessages(messages: ChatMessageModel[]): AiChatMessage[] {
  return messages.map((m) => ({ role: m.role, content: m.content }));
}

// Module-level wrapper so the timestamp is not flagged by react-hooks/purity
// when read inside component-body event handlers. Behavior is unchanged.
function now(): number {
  return Date.now();
}

function createUiMessage(role: ChatMessageModel["role"], content: string): ChatMessageModel {
  return {
    id: `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    role,
    content,
  };
}

export default function AiChat() {
  const [messages, setMessages] = useState<ChatMessageModel[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [isResponding, setIsResponding] = useState(false);
  const [aiNodeState, setAiNodeState] = useState<AiNodeState>("checking");
  const [modelName, setModelName] = useState<string | null>(null);
  const [streamNotice, setStreamNotice] = useState<string | null>(null);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [externalDraft, setExternalDraft] = useState<{ text: string; seq: number } | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [returnContext, setReturnContext] = useState<AiReturnContext | null>(null);
  // Hydration-safe: server snapshot is always false; the persisted value is
  // applied by React right after hydration via the external store.
  const thinkingMode = useSyncExternalStore(
    thinkingPreference.subscribe,
    thinkingPreference.getSnapshot,
    thinkingPreference.getServerSnapshot,
  );
  const webSearchMode = useSyncExternalStore(webSearchPreference.subscribe, webSearchPreference.getSnapshot, webSearchPreference.getServerSnapshot);
  const [webSearchAvailable, setWebSearchAvailable] = useState(false);
  const [isThinkingRequest, setIsThinkingRequest] = useState(false);
  const [mode, setMode] = useState<ChatMode>("chat");
  const [requestedPreview, setRequestedPreview] = useState<{ fileId: string; seq: number } | null>(null);
  const agent = useAgent();
  const activeHarnessPreset =
    agent.catalog.presets.find((p) => p.id === agent.selectedPresetId) ?? agent.catalog.presets[0];
  const activeHarnessSkill =
    agent.catalog.skills.find((s) => s.id === agent.selectedSkillId) ?? agent.catalog.skills[0];
  const workspaceOpen = useSyncExternalStore(
    workspaceOpenPreference.subscribe,
    workspaceOpenPreference.getSnapshot,
    workspaceOpenPreference.getServerSnapshot,
  );

  useEffect(() => {
    try {
      const v = localStorage.getItem("snn-chat-mode");
      if (v === "chat" || v === "agent") {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate persisted mode once on mount
        setMode(v);
      }
    } catch {}
  }, []);
  useEffect(() => {
    try { localStorage.setItem("snn-chat-mode", mode); } catch {}
  }, [mode]);

  const messagesRef = useRef<HTMLDivElement>(null);
  const chatPanelRef = useRef<HTMLDivElement>(null);
  const shouldFollowStreamRef = useRef(true);
  const activeIdRef = useRef<string | null>(null);
  const requestConversationIdRef = useRef<string | null>(null);
  const streamControllerRef = useRef<AbortController | null>(null);
  const thinkingStartedAtRef = useRef<number | null>(null);
  const messagesRefLatest = useRef<ChatMessageModel[]>([]);
  const conversationsRefLatest = useRef<Conversation[]>([]);
  const generationSequenceRef = useRef(0);
  const activeGenerationRef = useRef(0);
  const navigationSequenceRef = useRef(0);
  const deleteFocusReturnIdRef = useRef<string | null>(null);

  useEffect(() => {
    messagesRefLatest.current = messages;
  }, [messages]);

  useEffect(() => {
    conversationsRefLatest.current = conversations;
  }, [conversations]);

  // Floating composer content reservation (F-03/F-05): the messages canvas
  // reserves bottom space from the composer's LIVE geometry instead of static
  // magic paddings. The extent (composer height + clearance below it) is
  // synced into --snn-composer-extent on the chat panel; CSS derives the
  // reserved padding from that single variable.
  useEffect(() => {
    const panel = chatPanelRef.current;
    const composerForm = panel?.querySelector("[data-chat-composer]");
    if (!panel || !composerForm) return;
    const sync = () => {
      const extent = Math.ceil(
        panel.getBoundingClientRect().bottom - composerForm.getBoundingClientRect().top,
      );
      panel.style.setProperty("--snn-composer-extent", `${extent}px`);
    };
    sync();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    observer?.observe(composerForm);
    observer?.observe(panel);
    return () => {
      observer?.disconnect();
      panel.style.removeProperty("--snn-composer-extent");
    };
  }, [mode, agent.isAgentAvailable]);

  // Load conversations on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let list: Conversation[];
      try {
        list = await listConversations();
      } catch {
        list = [];
        setStorageNotice("本次对话未保存");
      }
      if (cancelled) return;
      const handoff = consumeAiHandoff();
      if (handoff) {
        const handoffConv: Conversation = {
          ...createConversation(),
          title: handoff.title,
          messages: handoff.messages,
        };
        if (handoff.messages.length > 0) {
          try {
            await saveConversation(handoffConv);
          } catch {
            setStorageNotice("本次对话未保存");
          }
          if (cancelled) return;
          const nextList = [handoffConv, ...list.filter((c) => c.id !== handoffConv.id)];
          setConversations(nextList);
        } else {
          setConversations(list);
        }
        setActiveId(handoffConv.id);
        activeIdRef.current = handoffConv.id;
        setActiveConversationId(handoffConv.id);
        setMessages(toUiMessages(handoff.messages));
        if (handoff.draft) {
          setExternalDraft({ text: handoff.draft, seq: now() });
        }
        if (handoff.returnHref) {
          const savedReturn = saveAiReturnContext({
            conversationId: handoffConv.id,
            href: handoff.returnHref,
            label: handoff.returnLabel || "原学习页面",
            title: handoff.title,
          });
          setReturnContext(savedReturn);
        } else {
          clearAiReturnContext();
          setReturnContext(null);
        }
        setLoaded(true);
        return;
      }
      const existingReturn = readAiReturnContext();
      if (existingReturn) {
        setReturnContext(existingReturn);
      }
      setConversations(list);
      const storedActiveId = getActiveConversationId();
      const target =
        (storedActiveId && list.find((c) => c.id === storedActiveId)) ||
        list[0] ||
        null;
      if (target) {
        setActiveId(target.id);
        activeIdRef.current = target.id;
        setActiveConversationId(target.id);
        setMessages(toUiMessages(target.messages));
      } else {
        const fresh = createConversation();
        setActiveId(fresh.id);
        activeIdRef.current = fresh.id;
        setMessages([]);
      }
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Auto-follow streaming output in both Chat and Agent modes while respecting
  // manual scroll-up ("回到底部"). Tracking agent.messages/toolActivity directly
  // ensures incremental text/reasoning/tool deltas trigger scroll updates.
  useEffect(() => {
    const container = messagesRef.current;
    if (!container) return;
    if (mode === "chat" && messages.length === 0) {
      container.scrollTop = 0;
      shouldFollowStreamRef.current = true;
      return;
    }
    if (mode === "agent" && agent.messages.length === 0 && agent.runState === "idle") {
      container.scrollTop = 0;
      shouldFollowStreamRef.current = true;
      return;
    }
    if (shouldFollowStreamRef.current) {
      container.scrollTop = container.scrollHeight;
    }
  }, [
    messages,
    isResponding,
    mode,
    activeId,
    agent.messages,
    agent.toolActivity,
    agent.runState,
    agent.error,
    agent.activeSessionId,
  ]);

  useEffect(() => {
    return () => streamControllerRef.current?.abort();
  }, []);

  useEffect(() => {
    if (confirmDeleteId !== null || !deleteFocusReturnIdRef.current) return;
    const targetId = deleteFocusReturnIdRef.current;
    deleteFocusReturnIdRef.current = null;
    requestAnimationFrame(() => document.getElementById(targetId)?.focus());
  }, [confirmDeleteId]);

  useEffect(() => {
    let isCurrent = true;
    void getAiStatus().then((status) => {
      if (!isCurrent) return;
      setAiNodeState(status.online ? "online" : "offline");
      setModelName(status.model);
      setWebSearchAvailable(status.capabilities?.webSearch === true);
    });
    return () => {
      isCurrent = false;
    };
  }, []);

  // Persistence always receives an authoritative Conversation snapshot.
  // Titles must never be re-derived from render-time UI state: a stale
  // conversations closure previously overwrote freshly generated titles
  // back to "新对话" when the stream finished (F-02).
  function persistConversationSnapshot(conversation: Conversation) {
    void saveConversationWithNotice({ conversation, saveConversation, setNotice: setStorageNotice }).then((saved) => { if (saved) refreshConversationList(); });
  }

  function persistCurrentMessages(convId: string, uiMessages: ChatMessageModel[]) {
    const existing = conversationsRefLatest.current.find((c) => c.id === convId);
    persistConversationSnapshot({
      id: convId,
      title: existing?.title ?? "新对话",
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
      messages: toStoredMessages(uiMessages.filter((m) => m.content.trim() !== "")),
      version: 1,
    });
  }

  function refreshConversationList() {
    void listConversations().then(setConversations).catch(() => setStorageNotice("本次对话未保存"));
  }

  function switchConversation(id: string) {
    if (id === activeIdRef.current) return;
    // Abort current stream and save partial
    streamControllerRef.current?.abort();
    streamControllerRef.current = null;
    activeGenerationRef.current = ++generationSequenceRef.current;
    const navigationToken = ++navigationSequenceRef.current;
    const currentId = activeIdRef.current;
    if (currentId) {
      persistCurrentMessages(currentId, messagesRefLatest.current);
    }
    getConversation(id).then((conv) => {
      if (!conv || !canApplyNavigation(navigationToken, navigationSequenceRef.current, id, conv.id)) return;
      setActiveId(id);
      activeIdRef.current = id;
      setActiveConversationId(id);
      setMessages(toUiMessages(conv.messages));
      setIsResponding(false);
      setIsThinkingRequest(false);
      setStreamNotice(null);
      thinkingStartedAtRef.current = null;
      shouldFollowStreamRef.current = true;
      setShowScrollToBottom(false);
      setSidebarOpen(false);
    });
  }

  function startNewConversation() {
    streamControllerRef.current?.abort();
    streamControllerRef.current = null;
    activeGenerationRef.current = ++generationSequenceRef.current;
    ++navigationSequenceRef.current;
    const currentId = activeIdRef.current;
    if (currentId) {
      persistCurrentMessages(currentId, messagesRefLatest.current);
    }
    const fresh = createConversation();
    setActiveId(fresh.id);
    activeIdRef.current = fresh.id;
    setActiveConversationId(fresh.id);
    setMessages([]);
    setIsResponding(false);
    setIsThinkingRequest(false);
    setStreamNotice(null);
    thinkingStartedAtRef.current = null;
    shouldFollowStreamRef.current = true;
    setShowScrollToBottom(false);
    if (messagesRef.current) {
      messagesRef.current.scrollTop = 0;
    }
    setSidebarOpen(false);
  }

  function stopGeneration() {
    streamControllerRef.current?.abort();
  }

  function handleMessagesScroll() {
    const container = messagesRef.current;
    if (!container) return;
    const isNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 80;
    const hasMessages = mode === "agent" ? agent.messages.length > 0 : messages.length > 0;
    shouldFollowStreamRef.current = isNearBottom;
    setShowScrollToBottom(!isNearBottom && hasMessages);
  }

  function scrollToBottom() {
    const container = messagesRef.current;
    if (container) {
      const isStreaming =
        mode === "agent"
          ? agent.runState === "streaming" || agent.runState === "starting"
          : isResponding;
      shouldFollowStreamRef.current = true;
      setShowScrollToBottom(false);
      if (isStreaming) {
        container.scrollTop = container.scrollHeight;
      } else {
        container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
      }
    }
  }

  function handleThinkingChange(enabled: boolean) {
    thinkingPreference.write(enabled);
  }

  function handleWebSearchChange(enabled: boolean) {
    webSearchPreference.write(enabled);
  }

  function sendMessage(content: string): boolean {
    const activeThinking = thinkingMode;
    const activeWebSearch = webSearchMode && webSearchAvailable;
    const cleanHistory = messages.filter((m) => m.content.trim() !== "");
    const outbound = buildOutboundChatPayload({
      history: cleanHistory.map(({ role, content: mc }) => ({ role, content: mc })),
      message: content,
      thinking: activeThinking,
      webSearch: activeWebSearch,
    });
    if (!outbound.ok) {
      setStreamNotice("当前输入超出单次发送限制，请精简后再试。");
      return false;
    }

    let convId = activeIdRef.current;
    if (!convId) {
      const fresh = createConversation();
      convId = fresh.id;
      setActiveId(convId);
      activeIdRef.current = convId;
      setActiveConversationId(convId);
    }

    const userMessage = createUiMessage("user", content);
    const assistantMessage = createUiMessage("assistant", "");
    const requestMessages = [...cleanHistory, userMessage];
    const nextMessages = [...requestMessages, assistantMessage];
    const controller = new AbortController();
    let assistantContent = "";
    const generationToken = ++generationSequenceRef.current;

    requestConversationIdRef.current = convId;
    activeGenerationRef.current = generationToken;
    streamControllerRef.current = controller;
    thinkingStartedAtRef.current = null;
    shouldFollowStreamRef.current = true;
    setMessages(nextMessages);
    setIsResponding(true);
    setIsThinkingRequest(activeThinking);
    setStreamNotice(null);

    // Save user message immediately + auto title on first message.
    // This snapshot (with its derived title) is the authoritative record for
    // the whole request lifecycle; the finally block persists the completed
    // version of the SAME snapshot instead of re-deriving the title.
    const isFirstMessage = cleanHistory.length === 0;
    const conv = conversationsRefLatest.current.find((c) => c.id === convId);
    const updatedConv: Conversation = {
      id: convId,
      title: isFirstMessage ? generateTitle(content) : conv?.title ?? "新对话",
      createdAt: conv?.createdAt ?? now(),
      updatedAt: now(),
      messages: toStoredMessages(requestMessages),
      version: 1,
    };
    persistConversationSnapshot(updatedConv);

    const sentConvId = convId;

    void streamChatMessage({
      messages: outbound.messages,
      thinking: activeThinking,
      webSearch: activeWebSearch,
      signal: controller.signal,
      onReasoningStart: () => {
        if (!canApplyGeneration(activeGenerationRef.current, generationToken, activeIdRef.current, sentConvId) || !activeThinking) return;
        thinkingStartedAtRef.current = performance.now();
        setMessages((cur) =>
          cur.map((m) =>
            m.id === assistantMessage.id ? { ...m, isThinking: true } : m,
          ),
        );
      },
      onDelta: (text) => {
        if (!canApplyGeneration(activeGenerationRef.current, generationToken, activeIdRef.current, sentConvId)) return;
        assistantContent += text;
        const startedAt = thinkingStartedAtRef.current;
        const thinkingSeconds =
          startedAt === null ? undefined : (performance.now() - startedAt) / 1000;
        thinkingStartedAtRef.current = null;
        setMessages((cur) =>
          cur.map((m) =>
            m.id === assistantMessage.id
              ? {
                  ...m,
                  content: assistantContent,
                  isThinking: false,
                  ...(thinkingSeconds === undefined ? {} : { thinkingSeconds }),
                }
              : m,
          ),
        );
      },
      onDone: (metadata) => {
        if (!canApplyGeneration(activeGenerationRef.current, generationToken, activeIdRef.current, sentConvId)) return;
        const thinkingSeconds =
          metadata.reasoningObserved && typeof metadata.thinkingMs === "number"
            ? metadata.thinkingMs / 1000
            : undefined;
        thinkingStartedAtRef.current = null;
        setMessages((cur) =>
          cur.map((m) =>
            m.id === assistantMessage.id
              ? { ...m, isThinking: false, ...(thinkingSeconds === undefined ? {} : { thinkingSeconds }) }
              : m,
          ),
        );
      },
      onError: (message) => {
        if (activeGenerationRef.current === generationToken && activeIdRef.current === sentConvId) {
          setStreamNotice(message);
        }
      },
    })
      .catch((error) => {
        if (activeGenerationRef.current !== generationToken) return;
        if (error instanceof AiClientError && error.code === "aborted") {
          setStreamNotice(activeThinking ? THINKING_MODE.stopped : "生成已停止。");
          return;
        }
        if (
          error instanceof AiClientError &&
          error.code === "http" &&
          typeof error.status === "number" &&
          error.status >= 400 &&
          error.status < 500
        ) {
          setStreamNotice((cur) => cur ?? "本次请求格式异常，请重试或新建对话。");
          return;
        }
        setAiNodeState("offline");
        setModelName(null);
        setStreamNotice((cur) => cur ?? UNAVAILABLE_REPLY);
      })
      .finally(() => {
        // Persist the completed snapshot built from updatedConv, so the title
        // generated at send time survives response completion (F-02).
        persistConversationSnapshot(
          buildConversationSnapshot({ ...updatedConv, updatedAt: now() }, requestMessages, assistantMessage, assistantContent),
        );
        if (activeGenerationRef.current === generationToken) {
          setIsResponding(false);
          setIsThinkingRequest(false);
          streamControllerRef.current = null;
          thinkingStartedAtRef.current = null;
          setMessages((cur) =>
            assistantContent.trim()
              ? cur.map((m) =>
                  m.id === assistantMessage.id ? { ...m, isThinking: false } : m,
                )
              : cur.filter((m) => m.id !== assistantMessage.id),
          );
          requestConversationIdRef.current = null;
        }
      });
    return true;
  }

  function handleDelete(id: string) {
    deleteFocusReturnIdRef.current = `conversation-delete-${id}`;
    setConfirmDeleteId(id);
  }

  function confirmDelete() {
    const id = confirmDeleteId;
    if (!id) return;
    setConfirmDeleteId(null);
    // Agent sessions use BFF ownership; Chat uses IndexedDB
    if (id.startsWith("snn-agent-")) {
      void agent.deleteSession(id).catch(() => setStorageNotice("本次对话未保存"));
      return;
    }
    void deleteConversationLifecycle({
      targetConversationId: id,
      activeConversationId: activeIdRef.current,
      abortActiveRequest: () => { streamControllerRef.current?.abort(); streamControllerRef.current = null; },
      invalidateGeneration: () => { activeGenerationRef.current = ++generationSequenceRef.current; },
      invalidateNavigation: () => { ++navigationSequenceRef.current; },
      deleteConversation: deleteConv,
      listConversations,
      selectConversation: async (next: Conversation) => { setConversations(await listConversations()); await switchConversation(next.id); },
      selectEmpty: () => {
        const fresh = createConversation();
        setConversations([]);
        setActiveId(fresh.id);
        activeIdRef.current = fresh.id;
        setActiveConversationId(fresh.id);
        setMessages([]);
        setIsResponding(false);
        setIsThinkingRequest(false);
        setStreamNotice(null);
        thinkingStartedAtRef.current = null;
      },
    })
      .then((result) => {
        if (!result.isActive) {
          setConversations(result.remaining);
        }
      })
      .catch(() => setStorageNotice("本次对话未保存"));
  }

  const statusLabel =
    aiNodeState === "checking" ? STATUS_LABELS.checking
      : aiNodeState === "online" ? STATUS_LABELS.online : STATUS_LABELS.offline;
  const statusDetail =
    aiNodeState === "checking" ? STATUS_DETAILS.checking
      : aiNodeState === "online" ? modelName ?? STATUS_DETAILS.ready : STATUS_DETAILS.offline;

  // Agent mode derived sidebar data (mapped to Conversation shape for reuse)
  const agentConversations: Conversation[] = agent.sessions.map((s) => ({
    id: s.sessionId,
    title: agent.sessionTitles[s.sessionId] ?? defaultAgentTitle(s.sessionId),
    createdAt: s.createdAt ? Date.parse(s.createdAt) : 0,
    updatedAt: s.lastAccessAt ? Date.parse(s.lastAccessAt) : 0,
    messages: [],
    version: 1,
  }));
  const effectiveConversations = mode === "agent" ? agentConversations : conversations;
  const effectiveActiveId = mode === "agent" ? agent.activeSessionId : activeId;
  function handleAgentSend(content: string) {
    shouldFollowStreamRef.current = true;
    setShowScrollToBottom(false);
    void agent.sendMessage(content);
  }
  function handleModeChange(nextMode: ChatMode) {
    shouldFollowStreamRef.current = true;
    setShowScrollToBottom(false);
    setMode(nextMode);
  }
  const handleNew = mode === "agent"
    ? () => {
        shouldFollowStreamRef.current = true;
        setShowScrollToBottom(false);
        void agent.startNewSession();
      }
    : startNewConversation;
  const handleSelect = mode === "agent"
    ? (id: string) => {
        shouldFollowStreamRef.current = true;
        setShowScrollToBottom(false);
        void agent.selectSession(id);
      }
    : switchConversation;
  const handleDeleteForMode = handleDelete;

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerLeft}>
          <span className={styles.workspaceTitle}>SNN AI · 工作台</span>
          {returnContext && (!returnContext.conversationId || returnContext.conversationId === activeId) ? (
            <Link href={returnContext.href} className={styles.returnPill}>
              ← 返回{returnContext.label}
            </Link>
          ) : null}
        </div>
        <div className={styles.headerRight}>
          <ModeSwitch mode={mode} onChange={handleModeChange} agentAvailable={agent.isAgentAvailable} />
          {mode === "agent" ? (
            <button
              className={styles.workspaceToggle}
              type="button"
              aria-label={workspaceOpen ? "关闭工作区" : "打开工作区"}
              aria-expanded={workspaceOpen}
              aria-controls="agent-workspace-panel"
              onClick={() => workspaceOpenPreference.write(!workspaceOpen)}
            >
              工作区
            </button>
          ) : null}
          <button
            className={styles.sidebarToggle}
            type="button"
            aria-label="打开历史对话"
            aria-expanded={sidebarOpen}
            aria-controls="conversation-sidebar"
            onClick={() => setSidebarOpen(true)}
          >
            ☰
          </button>
        </div>
      </header>

      <section
        className={`${styles.chatShell} ${sidebarOpen ? styles.chatShellShifted : ""} ${mode === "agent" && workspaceOpen ? styles.chatShellWithWorkspace : ""}`}
        aria-label="SNN AI Chat"
      >
        <ConversationSidebar
          id="conversation-sidebar"
          open={sidebarOpen}
          conversations={effectiveConversations}
          activeId={effectiveActiveId}
          statusLabel={mode === "agent" ? (agent.isAgentAvailable ? "AGENT · READY" : agent.isAgentAvailable === false ? "AGENT · UNAVAILABLE" : statusLabel) : statusLabel}
          statusDetail={mode === "agent" ? (agent.isAgentAvailable === false ? "Agent 暂不可用，普通对话仍可使用" : agent.isAgentAvailable ? "Agent 已就绪，可上传文件" : statusDetail) : statusDetail}
          nodeState={aiNodeState}
          onOpenChange={setSidebarOpen}
          onNew={handleNew}
          onSelect={handleSelect}
          onDelete={handleDeleteForMode}
        />

        {sidebarOpen ? <div className={styles.backdrop} onClick={() => setSidebarOpen(false)} aria-hidden="true" /> : null}

        <div className={styles.chatPanel} ref={chatPanelRef} id={mode === "agent" ? "agent-panel" : "chat-panel"}>
          <div className={styles.panelHeader}>
            <span>{mode === "agent" ? "AGENT / WORKSPACE READY" : "CHAT / HTTP READY"}</span>
            <span>{aiNodeState === "online" ? NODE_STATES.ready : NODE_STATES.offline}</span>
          </div>
          {mode === "agent" ? (
            <>
              <div className={styles.harnessToolbar} role="region" aria-label="SNN AI 助手与技能选择器">
                <div className={styles.harnessPresetPills} role="group" aria-label="SNN AI 助手预设">
                  {agent.catalog.presets.map((preset) => {
                    const active = preset.id === agent.selectedPresetId;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-pressed={active}
                        className={`${styles.harnessPresetPill} ${active ? styles.harnessPresetPillActive : ""}`}
                        onClick={() => agent.setSelectedPresetId(preset.id)}
                      >
                        <span className={styles.harnessPresetBadge}>{preset.badge}</span>
                        <span>{preset.title}</span>
                      </button>
                    );
                  })}
                </div>
                <div className={styles.harnessSkillBar}>
                  <label className={styles.harnessSkillLabel}>
                    <span>SKILL</span>
                    <select
                      className={styles.harnessSkillSelect}
                      value={agent.selectedSkillId}
                      onChange={(e) => agent.setSelectedSkillId(e.target.value)}
                      aria-label="选择 SNN AI 技能"
                    >
                      {agent.catalog.skills.map((skill) => (
                        <option key={skill.id} value={skill.id}>
                          {skill.name}（{skill.requiredTools.length} 项工具）
                        </option>
                      ))}
                    </select>
                  </label>
                  {activeHarnessSkill ? (
                    <span className={styles.harnessToolSummary} title={activeHarnessSkill.requiredTools.join(", ")}>
                      已挂载 {activeHarnessSkill.requiredTools.length} 个受控工具 · NO-SHELL
                    </span>
                  ) : null}
                </div>
              </div>
              <div className={styles.messages} ref={messagesRef} onScroll={handleMessagesScroll} aria-live="off">
                <div className={styles.conversationRail}>
                  {!agent.loaded ? <div className={styles.loadingState} role="status" aria-label="正在加载工作区"><span /><span /><span /></div> : agent.messages.length === 0 ? (
                    <div className={styles.emptyState} data-testid="agent-empty">
                      <span className={styles.emptyMark}>
                        AGENT / WORKSPACE · {activeHarnessPreset ? activeHarnessPreset.badge : "SNN AI"}
                      </span>
                      <h2>{activeHarnessPreset ? activeHarnessPreset.title : "让文件，成为思考的起点。"}</h2>
                      <p>
                        {activeHarnessPreset
                          ? activeHarnessPreset.summary
                          : "上传文本、PDF、DOCX 或 XLSX，让 Agent 帮你阅读资料、整理内容。"}
                      </p>
                      <p>支持工作区文本/Office/PDF 读写、结构化 Diff 对比、火箭回收物理仿真与神经网络实验，所有产出可直接在右侧工作区预览和下载。</p>
                      {activeHarnessPreset && activeHarnessPreset.starterPrompts.length > 0 ? (
                        <div className={styles.presetGrid} role="group" aria-label="当前助手推荐指令">
                          {activeHarnessPreset.starterPrompts.map((prompt, idx) => (
                            <button
                              key={`${activeHarnessPreset.id}-prompt-${idx}`}
                              type="button"
                              className={styles.presetCard}
                              onClick={() => handleAgentSend(prompt)}
                            >
                              <span className={styles.presetCode}>
                                {activeHarnessPreset.badge} · 0{idx + 1}
                              </span>
                              <span>{prompt}</span>
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    agent.messages.map((m) => (
                      <AgentMessage
                        key={m.id}
                        message={m}
                        toolActivity={
                          m.role === "assistant" &&
                          agent.toolActivity.length > 0 &&
                          m.id === agent.messages[agent.messages.length - 1].id
                            ? agent.toolActivity
                            : undefined
                        }
                        onOpenArtifact={(fileId) => {
                          workspaceOpenPreference.write(true);
                          setRequestedPreview({ fileId, seq: now() });
                        }}
                      />
                    ))
                  )}
                  {(agent.runState === "streaming" || agent.runState === "starting") ? (
                    <div className={styles.typing}><span>Agent 正在处理</span><i /><i /><i /></div>
                  ) : null}
                  {agent.toolActivity.length > 0 && agent.runState !== "idle" && agent.messages.length > 0 && agent.messages[agent.messages.length - 1].role === "assistant" ? null : agent.toolActivity.length > 0 ? <AgentToolActivity items={agent.toolActivity} /> : null}
                  {agent.error ? <p className={styles.streamNotice} role="alert">{agent.error}</p> : null}
                  {agent.runState === "failed" && !agent.error ? <p className={styles.streamNotice}>Agent 运行失败，请重试。</p> : null}
                  {agent.runState === "cancelled" ? <p className={styles.streamNotice}>已停止生成。</p> : null}
                  {agent.runState === "incomplete" ? (
                    <p className={styles.streamNotice} role="status">
                      本次输出达到长度上限，任务可能尚未完成。
                      <button type="button" onClick={() => handleAgentSend("请从中断处继续完成上面的任务。")}>继续完成任务</button>
                    </p>
                  ) : null}
                </div>
              </div>
              <div className={styles.composerDock}>
                {showScrollToBottom && agent.messages.length > 0 ? (
                  <button className={styles.scrollToBottom} type="button" onClick={scrollToBottom} aria-label="回到底部" title="回到底部">
                    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                      <path d="M12 4v15M6 13l6 6 6-6" />
                    </svg>
                  </button>
                ) : null}
                {agent.isAgentAvailable === false ? (
                  <p className={styles.streamNotice}>Agent 暂不可用，普通对话仍可使用。</p>
                ) : (
                  <AgentComposer
                    isStreaming={agent.runState === "streaming" || agent.runState === "starting" || agent.runState === "cancelling"}
                    pendingAttachments={agent.pendingAttachments}
                    uploadState={agent.uploadState}
                    uploadProgress={agent.uploadProgress}
                    onSend={(content) => handleAgentSend(content)}
                    onStop={() => void agent.cancelRun()}
                    onUpload={(file) => agent.uploadFile(file)}
                    onRemovePending={agent.removePending}
                    onAttachmentLimit={() => agent.setError("最多只能附加 8 个文件")}
                  />
                )}
              </div>
            </>
          ) : (
            <>
              <div className={styles.messages} ref={messagesRef} onScroll={handleMessagesScroll} aria-live="polite">
                <div className={styles.conversationRail}>
                  {!loaded ? <div className={styles.loadingState} role="status" aria-label="正在加载对话"><span /><span /><span /></div> : messages.length === 0 ? (
                    <div className={styles.emptyState}>
                      <span className={styles.emptyMark}>{EMPTY_STATE.mark}</span>
                      <h2>{EMPTY_STATE.title}</h2>
                      <p>{EMPTY_STATE.description}</p>
                      <div className={styles.presetGrid} role="group" aria-label="SNN 场景预设">
                        {CLUB_PRESETS.map((preset) => (
                          <button
                            key={preset.code}
                            type="button"
                            className={styles.presetCard}
                            onClick={() => {
                              if (preset.thinking && !thinkingMode) {
                                handleThinkingChange(true);
                              }
                              setExternalDraft({ text: preset.prompt, seq: now() });
                            }}
                          >
                            <span className={styles.presetCode}>{preset.code}</span>
                            <strong>{preset.title}</strong>
                            <span>{preset.summary}</span>
                          </button>
                        ))}
                      </div>
                      <nav className={styles.emptyLinks} aria-label="探索 SNN">
                        <Link href="/learn">学习中心 <span aria-hidden="true">↗</span></Link>
                        <Link href="/learn/neural-networks">神经网络笔记 <span aria-hidden="true">↗</span></Link>
                        <Link href="/play/rocket">火箭控制实验 <span aria-hidden="true">↗</span></Link>
                      </nav>
                    </div>
                  ) : (
                    messages.map((message) => <ChatMessage key={message.id} message={message} />)
                  )}
                  {isResponding && !isThinkingRequest ? (
                    <div className={styles.typing}><span>SNN AI 正在准备回复</span><i /><i /><i /></div>
                  ) : null}
                  {streamNotice ? <p className={styles.streamNotice}>{streamNotice}</p> : null}
                  {storageNotice ? <p className={styles.streamNotice}>{storageNotice}</p> : null}
                </div>
              </div>
              <div className={styles.composerDock}>
                {showScrollToBottom && messages.length > 0 ? (
                  <button className={styles.scrollToBottom} type="button" onClick={scrollToBottom} aria-label="回到底部" title="回到底部">
                    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                      <path d="M12 4v15M6 13l6 6 6-6" />
                    </svg>
                  </button>
                ) : null}
                <ChatInput
                  isStreaming={isResponding}
                  thinking={thinkingMode}
                  webSearch={webSearchMode}
                  webSearchAvailable={webSearchAvailable}
                  externalDraft={externalDraft}
                  onSend={sendMessage}
                  onStop={stopGeneration}
                  onThinkingChange={handleThinkingChange}
                  onWebSearchChange={handleWebSearchChange}
                />
              </div>
            </>
          )}
        </div>

        {mode === "agent" && workspaceOpen ? (
          <div className={styles.workspaceBackdrop} onClick={() => workspaceOpenPreference.write(false)} aria-hidden="true" />
        ) : null}

        {mode === "agent" ? (
          <AgentWorkspacePanel
            id="agent-workspace-panel"
            open={workspaceOpen}
            files={agent.files}
            filesLoading={agent.filesLoading}
            filesError={agent.filesError}
            sessionId={agent.activeSessionId}
            onAttach={agent.attachExisting}
            onDelete={agent.deleteFile}
            onRetryLoad={() => {
              if (agent.activeSessionId) void agent.refreshFiles(agent.activeSessionId);
            }}
            pendingIds={new Set(agent.pendingAttachments.map((file) => file.fileId))}
            recentChanges={agent.recentChanges}
            activity={agent.workspaceActivity}
            requestedPreview={requestedPreview}
            onClose={() => workspaceOpenPreference.write(false)}
          />
        ) : null}
      </section>

      {confirmDeleteId ? <DeleteConversationDialog returnFocusId={`conversation-delete-${confirmDeleteId}`} onCancel={() => setConfirmDeleteId(null)} onConfirm={confirmDelete} /> : null}
    </main>
  );
}

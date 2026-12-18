import type { AiChatMessage } from "./ai-client";

export const AI_HANDOFF_KEY = "snn-ai-handoff-v1";
export const AI_RETURN_CONTEXT_KEY = "snn-ai-return-v1";
export const LEARNING_PROGRESS_KEY = "snn-learning-progress-v1";
export const LEARNING_STATE_KEY = "snn-learning-state-v2";
export const LEARNING_PROGRESS_EVENT = "snn-learning-progress-change";
const MAX_AGE_MS = 30 * 60 * 1000;

export interface AiHandoffPayload {
  title: string;
  messages: AiChatMessage[];
  draft?: string;
  returnHref?: string;
  returnLabel?: string;
  contextBadge?: string;
  createdAt: number;
}

export interface AiReturnContext {
  conversationId?: string;
  href: string;
  label: string;
  title?: string;
  updatedAt: number;
}

export type LearningRoute =
  | "/learn/neural-networks"
  | "/play/rocket"
  | "/play/rocket/explain"
  | "/play/rocket/train";

export type LearningModuleStatus = "unstarted" | "visited" | "in_progress" | "completed";

export interface HeroLineSnapshot {
  angleDeg: number;
  solved: boolean;
  updatedAt: number;
}

export interface ModuleLearningRecord {
  route: LearningRoute;
  status: Exclude<LearningModuleStatus, "unstarted">;
  updatedAt: number;
  lastVisitedAt: number;
  chapterId?: string;
  chapterIndex?: number;
  chapterTitle?: string;
  maxChapterIndex?: number;
  interacted?: boolean;
  summary?: string;
  snapshot?: Record<string, string | number | boolean>;
}

export interface LearningState {
  version: 2;
  lastActiveRoute: LearningRoute | null;
  lastActiveAt: number | null;
  heroLine?: HeroLineSnapshot;
  modules: Partial<Record<LearningRoute, ModuleLearningRecord>>;
}

export interface ResumeTarget {
  route: LearningRoute;
  href: string;
  navLabel: string;
  title: string;
  detail: string;
  status: Exclude<LearningModuleStatus, "unstarted">;
  updatedAt: number;
}

function defaultStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function defaultLocalStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function notifyLearningChange(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new Event(LEARNING_PROGRESS_EVENT));
  } catch {
    // ignore dispatch failure
  }
}

function sanitizeInternalHref(href?: string): string | undefined {
  if (typeof href !== "string") return undefined;
  const trimmed = href.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return undefined;
  if (/[\r\n\0]/.test(trimmed)) return undefined;
  return trimmed.slice(0, 240);
}

export function stageAiHandoff(
  payload: {
    title: string;
    messages?: AiChatMessage[];
    draft?: string;
    returnHref?: string;
    returnLabel?: string;
    contextBadge?: string;
  },
  storage: Pick<Storage, "setItem"> | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  const cleanTitle = (payload.title || "学习答疑").trim().slice(0, 80) || "学习答疑";
  const cleanMessages = Array.isArray(payload.messages)
    ? payload.messages
        .filter(
          (m): m is AiChatMessage =>
            Boolean(m) &&
            (m.role === "user" || m.role === "assistant") &&
            typeof m.content === "string" &&
            m.content.trim().length > 0,
        )
        .map((m) => ({ role: m.role, content: m.content.trim().slice(0, 12000) }))
    : [];
  const cleanDraft = typeof payload.draft === "string" ? payload.draft.trim().slice(0, 4000) : "";
  const cleanReturnHref = sanitizeInternalHref(payload.returnHref);
  const cleanReturnLabel =
    typeof payload.returnLabel === "string" && payload.returnLabel.trim()
      ? payload.returnLabel.trim().slice(0, 48)
      : undefined;
  const cleanBadge =
    typeof payload.contextBadge === "string" && payload.contextBadge.trim()
      ? payload.contextBadge.trim().slice(0, 48)
      : undefined;
  if (cleanMessages.length === 0 && !cleanDraft) return false;
  try {
    const record: AiHandoffPayload = {
      title: cleanTitle,
      messages: cleanMessages,
      ...(cleanDraft ? { draft: cleanDraft } : {}),
      ...(cleanReturnHref ? { returnHref: cleanReturnHref } : {}),
      ...(cleanReturnLabel ? { returnLabel: cleanReturnLabel } : {}),
      ...(cleanBadge ? { contextBadge: cleanBadge } : {}),
      createdAt: Date.now(),
    };
    storage.setItem(AI_HANDOFF_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

export function consumeAiHandoff(
  storage: Pick<Storage, "getItem" | "removeItem"> | null = defaultStorage(),
  now = Date.now(),
): AiHandoffPayload | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(AI_HANDOFF_KEY);
    if (!raw) return null;
    storage.removeItem(AI_HANDOFF_KEY);
    const parsed = JSON.parse(raw) as Partial<AiHandoffPayload>;
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.createdAt === "number" && Math.abs(now - parsed.createdAt) > MAX_AGE_MS) {
      return null;
    }
    const title = typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim().slice(0, 80) : "学习答疑";
    const messages = Array.isArray(parsed.messages)
      ? parsed.messages.filter(
          (m): m is AiChatMessage =>
            Boolean(m) &&
            (m.role === "user" || m.role === "assistant") &&
            typeof m.content === "string" &&
            m.content.trim().length > 0,
        )
      : [];
    const draft = typeof parsed.draft === "string" && parsed.draft.trim() ? parsed.draft.trim().slice(0, 4000) : undefined;
    const returnHref = sanitizeInternalHref(parsed.returnHref);
    const returnLabel =
      typeof parsed.returnLabel === "string" && parsed.returnLabel.trim()
        ? parsed.returnLabel.trim().slice(0, 48)
        : undefined;
    const contextBadge =
      typeof parsed.contextBadge === "string" && parsed.contextBadge.trim()
        ? parsed.contextBadge.trim().slice(0, 48)
        : undefined;
    if (messages.length === 0 && !draft) return null;
    return {
      title,
      messages,
      ...(draft ? { draft } : {}),
      ...(returnHref ? { returnHref } : {}),
      ...(returnLabel ? { returnLabel } : {}),
      ...(contextBadge ? { contextBadge } : {}),
      createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : now,
    };
  } catch {
    return null;
  }
}

export function saveAiReturnContext(
  ctx: { conversationId?: string; href: string; label: string; title?: string },
  storage: Pick<Storage, "setItem"> | null = defaultStorage(),
): AiReturnContext | null {
  const cleanHref = sanitizeInternalHref(ctx.href);
  const cleanLabel = typeof ctx.label === "string" ? ctx.label.trim().slice(0, 48) : "";
  if (!cleanHref || !cleanLabel) return null;
  const record: AiReturnContext = {
    ...(typeof ctx.conversationId === "string" && ctx.conversationId.trim()
      ? { conversationId: ctx.conversationId.trim().slice(0, 120) }
      : {}),
    href: cleanHref,
    label: cleanLabel,
    ...(typeof ctx.title === "string" && ctx.title.trim() ? { title: ctx.title.trim().slice(0, 80) } : {}),
    updatedAt: Date.now(),
  };
  if (storage) {
    try {
      storage.setItem(AI_RETURN_CONTEXT_KEY, JSON.stringify(record));
    } catch {
      // ignore storage errors
    }
  }
  return record;
}

export function readAiReturnContext(
  storage: Pick<Storage, "getItem"> | null = defaultStorage(),
): AiReturnContext | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(AI_RETURN_CONTEXT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AiReturnContext>;
    if (!parsed || typeof parsed !== "object") return null;
    const href = sanitizeInternalHref(parsed.href);
    const label = typeof parsed.label === "string" ? parsed.label.trim().slice(0, 48) : "";
    if (!href || !label) return null;
    return {
      ...(typeof parsed.conversationId === "string" && parsed.conversationId.trim()
        ? { conversationId: parsed.conversationId.trim().slice(0, 120) }
        : {}),
      href,
      label,
      ...(typeof parsed.title === "string" && parsed.title.trim() ? { title: parsed.title.trim().slice(0, 80) } : {}),
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function clearAiReturnContext(
  storage: Pick<Storage, "removeItem"> | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(AI_RETURN_CONTEXT_KEY);
  } catch {
    // ignore
  }
}

const VALID_LABS = new Set<LearningRoute>([
  "/learn/neural-networks",
  "/play/rocket",
  "/play/rocket/explain",
  "/play/rocket/train",
]);

const MODULE_TITLES: Record<LearningRoute, string> = {
  "/learn/neural-networks": "神经网络基础",
  "/play/rocket": "火箭回收挑战",
  "/play/rocket/explain": "策略网络推理",
  "/play/rocket/train": "PPO 训练回放",
};

const MODULE_NAV_LABELS: Record<LearningRoute, string> = {
  "/learn/neural-networks": "01 神经网络笔记",
  "/play/rocket": "02 火箭回收",
  "/play/rocket/explain": "03 火箭推理",
  "/play/rocket/train": "04 网络训练",
};

export function normalizeLearningRoute(path: string): LearningRoute | null {
  const normalized = path.replace(/\/$/, "") || "/";
  if (normalized.startsWith("/learn/neural-networks")) {
    return "/learn/neural-networks";
  }
  return VALID_LABS.has(normalized as LearningRoute) ? (normalized as LearningRoute) : null;
}

export function readVisitedLabs(
  storage: Pick<Storage, "getItem"> | null = defaultLocalStorage(),
): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(LEARNING_PROGRESS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && VALID_LABS.has(item as LearningRoute));
  } catch {
    return [];
  }
}

export function markLabVisited(
  path: string,
  storage: Pick<Storage, "getItem" | "setItem"> | null = defaultLocalStorage(),
): string[] {
  const matched = normalizeLearningRoute(path);
  const current = readVisitedLabs(storage);
  if (!matched) return current;
  const next = [...current.filter((item) => item !== matched), matched];
  if (storage && JSON.stringify(current) !== JSON.stringify(next)) {
    try {
      storage.setItem(LEARNING_PROGRESS_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  return next;
}

function emptyLearningState(): LearningState {
  return {
    version: 2,
    lastActiveRoute: null,
    lastActiveAt: null,
    modules: {},
  };
}

function isValidStatus(value: unknown): value is Exclude<LearningModuleStatus, "unstarted"> {
  return value === "visited" || value === "in_progress" || value === "completed";
}

function sanitizeSnapshot(raw: unknown): Record<string, string | number | boolean> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (typeof val === "string") out[key.slice(0, 40)] = val.slice(0, 120);
    else if (typeof val === "number" && Number.isFinite(val)) out[key.slice(0, 40)] = val;
    else if (typeof val === "boolean") out[key.slice(0, 40)] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function readLearningState(
  storage: Pick<Storage, "getItem"> | null = defaultLocalStorage(),
): LearningState {
  if (!storage) return emptyLearningState();
  try {
    const raw = storage.getItem(LEARNING_STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LearningState>;
      if (parsed && typeof parsed === "object" && parsed.version === 2) {
        const modules: Partial<Record<LearningRoute, ModuleLearningRecord>> = {};
        if (parsed.modules && typeof parsed.modules === "object") {
          for (const route of VALID_LABS) {
            const entry = parsed.modules[route];
            if (!entry || typeof entry !== "object") continue;
            if (!isValidStatus(entry.status)) continue;
            modules[route] = {
              route,
              status: entry.status,
              updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : Date.now(),
              lastVisitedAt: typeof entry.lastVisitedAt === "number" ? entry.lastVisitedAt : Date.now(),
              ...(typeof entry.chapterId === "string" && entry.chapterId.trim()
                ? { chapterId: entry.chapterId.trim().slice(0, 80) }
                : {}),
              ...(typeof entry.chapterIndex === "number" && Number.isFinite(entry.chapterIndex)
                ? { chapterIndex: Math.max(0, Math.floor(entry.chapterIndex)) }
                : {}),
              ...(typeof entry.chapterTitle === "string" && entry.chapterTitle.trim()
                ? { chapterTitle: entry.chapterTitle.trim().slice(0, 80) }
                : {}),
              ...(typeof entry.maxChapterIndex === "number" && Number.isFinite(entry.maxChapterIndex)
                ? { maxChapterIndex: Math.max(0, Math.floor(entry.maxChapterIndex)) }
                : {}),
              ...(typeof entry.interacted === "boolean" ? { interacted: entry.interacted } : {}),
              ...(typeof entry.summary === "string" && entry.summary.trim()
                ? { summary: entry.summary.trim().slice(0, 120) }
                : {}),
              ...(sanitizeSnapshot(entry.snapshot) ? { snapshot: sanitizeSnapshot(entry.snapshot) } : {}),
            };
          }
        }
        const heroLine =
          parsed.heroLine &&
          typeof parsed.heroLine === "object" &&
          typeof parsed.heroLine.angleDeg === "number" &&
          Number.isFinite(parsed.heroLine.angleDeg)
            ? {
                angleDeg: parsed.heroLine.angleDeg,
                solved: Boolean(parsed.heroLine.solved),
                updatedAt: typeof parsed.heroLine.updatedAt === "number" ? parsed.heroLine.updatedAt : Date.now(),
              }
            : undefined;
        const lastActiveRoute =
          typeof parsed.lastActiveRoute === "string" && VALID_LABS.has(parsed.lastActiveRoute as LearningRoute)
            ? (parsed.lastActiveRoute as LearningRoute)
            : null;
        return {
          version: 2,
          lastActiveRoute,
          lastActiveAt: typeof parsed.lastActiveAt === "number" ? parsed.lastActiveAt : null,
          ...(heroLine ? { heroLine } : {}),
          modules,
        };
      }
    }
  } catch {
    // fall through to legacy migration
  }

  const visited = readVisitedLabs(storage);
  if (visited.length === 0) return emptyLearningState();
  const base = emptyLearningState();
  const now = Date.now();
  visited.forEach((route, idx) => {
    const typed = route as LearningRoute;
    base.modules[typed] = {
      route: typed,
      status: "visited",
      updatedAt: now + idx,
      lastVisitedAt: now + idx,
    };
    base.lastActiveRoute = typed;
    base.lastActiveAt = now + idx;
  });
  return base;
}

function writeLearningState(
  state: LearningState,
  storage: Pick<Storage, "setItem"> | null = defaultLocalStorage(),
): LearningState {
  if (storage) {
    try {
      storage.setItem(LEARNING_STATE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage errors
    }
  }
  notifyLearningChange();
  return state;
}

function statusRank(status: LearningModuleStatus): number {
  if (status === "completed") return 3;
  if (status === "in_progress") return 2;
  if (status === "visited") return 1;
  return 0;
}

export function recordModuleVisit(
  path: string,
  storage: Pick<Storage, "getItem" | "setItem"> | null = defaultLocalStorage(),
  now = Date.now(),
): LearningState {
  const matched = normalizeLearningRoute(path);
  const state = readLearningState(storage);
  if (!matched) return state;
  markLabVisited(matched, storage);
  const existing = state.modules[matched];
  const nextRecord: ModuleLearningRecord = {
    ...(existing ?? { route: matched, status: "visited", updatedAt: now, lastVisitedAt: now }),
    route: matched,
    status: existing?.status ?? "visited",
    lastVisitedAt: now,
    updatedAt: existing?.updatedAt ?? now,
  };
  const next: LearningState = {
    ...state,
    lastActiveRoute: matched,
    lastActiveAt: now,
    modules: { ...state.modules, [matched]: nextRecord },
  };
  return writeLearningState(next, storage);
}

export function recordCourseProgress(
  input: {
    chapterId: string;
    chapterIndex: number;
    chapterTitle: string;
    interacted?: boolean;
    completed?: boolean;
    snapshot?: Record<string, string | number | boolean>;
  },
  storage: Pick<Storage, "getItem" | "setItem"> | null = defaultLocalStorage(),
  now = Date.now(),
): LearningState {
  const route: LearningRoute = "/learn/neural-networks";
  const state = readLearningState(storage);
  markLabVisited(route, storage);
  const existing = state.modules[route];
  const chapterIndex = Math.max(0, Math.floor(input.chapterIndex));
  const interacted = Boolean(existing?.interacted || input.interacted);
  const maxChapterIndex = Math.max(existing?.maxChapterIndex ?? 0, chapterIndex);

  let nextStatus: Exclude<LearningModuleStatus, "unstarted"> = existing?.status ?? "visited";
  if (input.completed) {
    nextStatus = "completed";
  } else if ((interacted || chapterIndex >= 1) && statusRank(nextStatus) < statusRank("in_progress")) {
    nextStatus = "in_progress";
  }

  const chapterLabel = `第 ${String(chapterIndex + 1).padStart(2, "0")} 节 · ${input.chapterTitle}`;
  const cleanSnapshot = sanitizeSnapshot(input.snapshot);

  const nextRecord: ModuleLearningRecord = {
    ...existing,
    route,
    status: nextStatus,
    updatedAt: now,
    lastVisitedAt: existing?.lastVisitedAt ?? now,
    chapterId: input.chapterId.trim().slice(0, 80),
    chapterIndex,
    chapterTitle: input.chapterTitle.trim().slice(0, 80),
    maxChapterIndex,
    interacted,
    summary: chapterLabel.slice(0, 120),
    ...(cleanSnapshot ? { snapshot: cleanSnapshot } : {}),
  };

  return writeLearningState(
    {
      ...state,
      lastActiveRoute: route,
      lastActiveAt: now,
      modules: { ...state.modules, [route]: nextRecord },
    },
    storage,
  );
}

export function recordLabProgress(
  route: LearningRoute,
  input: {
    status: "visited" | "in_progress" | "completed";
    summary?: string;
    snapshot?: Record<string, string | number | boolean>;
  },
  storage: Pick<Storage, "getItem" | "setItem"> | null = defaultLocalStorage(),
  now = Date.now(),
): LearningState {
  const state = readLearningState(storage);
  markLabVisited(route, storage);
  const existing = state.modules[route];
  const nextStatus =
    existing && statusRank(existing.status) > statusRank(input.status) ? existing.status : input.status;
  const cleanSnapshot = sanitizeSnapshot(input.snapshot);
  const nextRecord: ModuleLearningRecord = {
    ...existing,
    route,
    status: nextStatus,
    updatedAt: now,
    lastVisitedAt: existing?.lastVisitedAt ?? now,
    interacted: Boolean(existing?.interacted || input.status !== "visited"),
    ...(typeof input.summary === "string" && input.summary.trim()
      ? { summary: input.summary.trim().slice(0, 120) }
      : {}),
    ...(cleanSnapshot ? { snapshot: cleanSnapshot } : {}),
  };
  return writeLearningState(
    {
      ...state,
      lastActiveRoute: route,
      lastActiveAt: now,
      modules: { ...state.modules, [route]: nextRecord },
    },
    storage,
  );
}

export function saveHeroLineSnapshot(
  angleDeg: number,
  solved: boolean,
  storage: Pick<Storage, "getItem" | "setItem"> | null = defaultLocalStorage(),
  now = Date.now(),
): LearningState {
  const state = readLearningState(storage);
  const next: LearningState = {
    ...state,
    heroLine: { angleDeg: Math.round(angleDeg), solved: Boolean(solved), updatedAt: now },
  };
  return writeLearningState(next, storage);
}

export function readHeroLineSnapshot(
  storage: Pick<Storage, "getItem"> | null = defaultLocalStorage(),
): HeroLineSnapshot | null {
  return readLearningState(storage).heroLine ?? null;
}

export function resetLearningProgress(
  storage: Pick<Storage, "removeItem"> | null = defaultLocalStorage(),
): void {
  if (storage) {
    try {
      storage.removeItem(LEARNING_STATE_KEY);
      storage.removeItem(LEARNING_PROGRESS_KEY);
    } catch {
      // ignore storage errors
    }
  }
  notifyLearningChange();
}

export function formatLearningStatusLabel(status: LearningModuleStatus): string {
  if (status === "completed") return "已完成";
  if (status === "in_progress") return "正在学习";
  if (status === "visited") return "已访问";
  return "未开始";
}

export function getResumeTarget(state: LearningState): ResumeTarget | null {
  const route = state.lastActiveRoute;
  if (!route) return null;
  const record = state.modules[route];
  if (!record) return null;

  if (route === "/learn/neural-networks") {
    const idx = record.chapterIndex ?? 0;
    const chapterNum = String(idx + 1).padStart(2, "0");
    const hasSection = Boolean(record.chapterId && idx > 0);
    return {
      route,
      href: hasSection ? `/learn/neural-networks#${record.chapterId}` : "/learn/neural-networks",
      navLabel: hasSection ? `继续：神经网络 · 第 ${chapterNum} 节` : `继续：${MODULE_NAV_LABELS[route]}`,
      title: MODULE_TITLES[route],
      detail: record.summary ?? (record.chapterTitle ? `第 ${chapterNum} 节 · ${record.chapterTitle}` : "15 节交互式课程"),
      status: record.status,
      updatedAt: record.updatedAt,
    };
  }

  return {
    route,
    href: route,
    navLabel: `继续：${MODULE_NAV_LABELS[route]}`,
    title: MODULE_TITLES[route],
    detail: record.summary ?? MODULE_NAV_LABELS[route],
    status: record.status,
    updatedAt: record.updatedAt,
  };
}


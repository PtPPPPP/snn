// 共享的消息校验逻辑，供 ai-node 与 cloudflare-ai-gateway 复用。
// 两边必须保持一致，避免一处改动另一处遗漏。

export const VALID_ROLES = new Set(["assistant", "system", "user"]);
export const MAX_MESSAGES = 24;
export const MAX_MESSAGE_CHARACTERS = 12_000;
export const MAX_TOTAL_CHARACTERS = 48_000;
export const MAX_CHAT_BODY_BYTES = 65_536;

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value) {
  return utf8Encoder.encode(value).byteLength;
}

/**
 * Select the most recent complete conversation turns that fit within message count,
 * per-message character, total character, and serialized UTF-8 request body limits.
 *
 * @param {{
 *   history?: Array<{ role: "assistant" | "user", content: string }>,
 *   message: string,
 *   thinking?: boolean,
 *   webSearch?: boolean,
 *   maxMessages?: number,
 *   maxMessageCharacters?: number,
 *   maxTotalCharacters?: number,
 *   maxBodyBytes?: number,
 * }} input
 * @returns {{ ok: true, messages: Array<{ role: "assistant" | "user", content: string }>, trimmed: boolean } | { ok: false, reason: "empty" | "message_too_long" }}
 */
export function buildOutboundChatPayload({
  history = [],
  message,
  thinking = false,
  webSearch = false,
  maxMessages = MAX_MESSAGES,
  maxMessageCharacters = MAX_MESSAGE_CHARACTERS,
  maxTotalCharacters = MAX_TOTAL_CHARACTERS,
  maxBodyBytes = MAX_CHAT_BODY_BYTES,
}) {
  const normalizedThinking = normalizeThinking(thinking);
  const normalizedWebSearch = normalizeWebSearch(webSearch);
  const currentContent = typeof message === "string" ? message.trim() : "";
  if (!currentContent) {
    return { ok: false, reason: "empty" };
  }
  /** @type {{ role: "assistant" | "user", content: string }} */
  const currentEntry = { role: "user", content: currentContent };
  if (
    currentContent.length > maxMessageCharacters ||
    currentContent.length > maxTotalCharacters ||
    utf8ByteLength(JSON.stringify({ messages: [currentEntry], thinking: normalizedThinking, webSearch: normalizedWebSearch })) > maxBodyBytes
  ) {
    return { ok: false, reason: "message_too_long" };
  }

  /** @type {Array<{ role: "assistant" | "user", content: string }>} */
  const cleanHistory = [];
  for (const item of Array.isArray(history) ? history : []) {
    if (!item || (item.role !== "user" && item.role !== "assistant") || typeof item.content !== "string") continue;
    const content = item.content.trim();
    if (!content) continue;
    cleanHistory.push({ role: item.role, content });
  }

  // Group history into atomic turns: [user, assistant] pairs when possible.
  /** @type {Array<Array<{ role: "assistant" | "user", content: string }>>} */
  const turns = [];
  for (let i = 0; i < cleanHistory.length; i += 1) {
    const item = cleanHistory[i];
    if (item.role === "user" && cleanHistory[i + 1]?.role === "assistant") {
      turns.push([item, cleanHistory[i + 1]]);
      i += 1;
    } else {
      turns.push([item]);
    }
  }

  /** @type {Array<{ role: "assistant" | "user", content: string }>} */
  let selected = [];
  let totalChars = currentContent.length;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i];
    if (turn.some((entry) => entry.content.length > maxMessageCharacters)) {
      break;
    }
    const turnChars = turn.reduce((sum, entry) => sum + entry.content.length, 0);
    if (selected.length + turn.length + 1 > maxMessages) {
      break;
    }
    if (totalChars + turnChars > maxTotalCharacters) {
      break;
    }
    const candidate = [...turn, ...selected, currentEntry];
    const serialized = JSON.stringify({
      messages: candidate,
      thinking: normalizedThinking,
      webSearch: normalizedWebSearch,
    });
    if (utf8ByteLength(serialized) > maxBodyBytes) {
      break;
    }
    selected = [...turn, ...selected];
    totalChars += turnChars;
  }

  const outbound = [...selected, currentEntry];
  return {
    ok: true,
    messages: outbound,
    trimmed: outbound.length < cleanHistory.length + 1,
  };
}

export function validateMessages(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MESSAGES) {
    return null;
  }

  let totalCharacters = 0;
  const messages = [];

  for (const message of value) {
    if (
      !message ||
      typeof message !== "object" ||
      !VALID_ROLES.has(message.role) ||
      typeof message.content !== "string"
    ) {
      return null;
    }

    const content = message.content.trim();
    if (!content || content.length > MAX_MESSAGE_CHARACTERS) {
      return null;
    }

    totalCharacters += content.length;
    if (totalCharacters > MAX_TOTAL_CHARACTERS) {
      return null;
    }

    messages.push({ role: message.role, content });
  }

  return messages;
}

export function normalizeThinking(value) {
  return value === true;
}

export function normalizeWebSearch(value) {
  return value === true;
}

export const CHAT_SCROLL_POSITIONS_KEY = 'tacitus.chat-scroll-positions';

const MAX_TRACKED_CHATS = 100;

export type ChatScrollPosition = {
  atBottom: boolean;
  scrollTop: number;
  lastSeenMessageId?: string;
};

type StoredPositions = Record<string, ChatScrollPosition>;

const memoryPositions = new Map<string, ChatScrollPosition>();
let hydrated = false;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parsePosition = (value: unknown): ChatScrollPosition | undefined => {
  if (!isRecord(value)) return undefined;
  if (typeof value.atBottom !== 'boolean') return undefined;
  if (
    typeof value.scrollTop !== 'number' ||
    !Number.isFinite(value.scrollTop) ||
    value.scrollTop < 0
  ) {
    return undefined;
  }
  if (
    value.lastSeenMessageId !== undefined &&
    (typeof value.lastSeenMessageId !== 'string' ||
      value.lastSeenMessageId.length === 0 ||
      value.lastSeenMessageId.length > 64)
  ) {
    return undefined;
  }
  return {
    atBottom: value.atBottom,
    scrollTop: value.scrollTop,
    ...(value.lastSeenMessageId !== undefined
      ? { lastSeenMessageId: value.lastSeenMessageId }
      : {}),
  };
};

const hydrate = (): void => {
  if (hydrated) return;
  hydrated = true;
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(CHAT_SCROLL_POSITIONS_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return;
    for (const [key, value] of Object.entries(parsed)) {
      if (!key || key.length > 64) continue;
      const position = parsePosition(value);
      if (position) {
        memoryPositions.set(key, position);
      }
    }
  } catch {
    return;
  }
};

const persist = (): void => {
  if (typeof localStorage === 'undefined') return;
  const serialized: StoredPositions = Object.create(null) as StoredPositions;
  memoryPositions.forEach((value, key) => {
    serialized[key] = value;
  });
  try {
    localStorage.setItem(CHAT_SCROLL_POSITIONS_KEY, JSON.stringify(serialized));
  } catch {
    return;
  }
};

export const loadChatScrollPosition = (
  scopeKey: string,
): ChatScrollPosition | undefined => {
  hydrate();
  return memoryPositions.get(scopeKey);
};

export const saveChatScrollPosition = (
  scopeKey: string,
  position: ChatScrollPosition,
): void => {
  hydrate();
  if (!scopeKey || scopeKey.length > 64) return;
  const normalized: ChatScrollPosition = {
    atBottom: position.atBottom,
    scrollTop: Math.max(0, Math.round(position.scrollTop)),
    ...(position.lastSeenMessageId
      ? { lastSeenMessageId: position.lastSeenMessageId }
      : {}),
  };
  if (memoryPositions.has(scopeKey)) {
    memoryPositions.delete(scopeKey);
  }
  memoryPositions.set(scopeKey, normalized);
  while (memoryPositions.size > MAX_TRACKED_CHATS) {
    const oldest = memoryPositions.keys().next().value;
    if (oldest === undefined) break;
    memoryPositions.delete(oldest);
  }
  persist();
};

export const clearChatScrollPositions = (): void => {
  memoryPositions.clear();
  hydrated = false;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(CHAT_SCROLL_POSITIONS_KEY);
    } catch {
      return;
    }
  }
};

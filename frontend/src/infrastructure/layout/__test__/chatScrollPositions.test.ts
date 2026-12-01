import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_SCROLL_POSITIONS_KEY,
  clearChatScrollPositions,
  loadChatScrollPosition,
  saveChatScrollPosition,
} from '../chatScrollPositions';

describe('chatScrollPositions', () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    });
    clearChatScrollPositions();
  });

  afterEach(() => {
    clearChatScrollPositions();
    vi.unstubAllGlobals();
  });

  it('salva e ripristina la posizione di scroll per ciascuna chat', () => {
    // Given / When
    saveChatScrollPosition('chat-a', {
      atBottom: false,
      scrollTop: 342.4,
      lastSeenMessageId: 'm-10',
    });
    saveChatScrollPosition('chat-b', {
      atBottom: true,
      scrollTop: 900,
      lastSeenMessageId: 'm-20',
    });

    // Then
    expect(loadChatScrollPosition('chat-a')).toEqual({
      atBottom: false,
      scrollTop: 342,
      lastSeenMessageId: 'm-10',
    });
    expect(loadChatScrollPosition('chat-b')).toEqual({
      atBottom: true,
      scrollTop: 900,
      lastSeenMessageId: 'm-20',
    });
    expect(localStorage.getItem(CHAT_SCROLL_POSITIONS_KEY)).toContain('chat-a');
  });

  it('ignora dati corrotti in localStorage senza lanciare errori', () => {
    // Given
    localStorage.setItem(CHAT_SCROLL_POSITIONS_KEY, '{corrotto');

    // When / Then
    expect(loadChatScrollPosition('chat-a')).toBeUndefined();
  });

  it('svuota tutte le posizioni salvate su clearChatScrollPositions', () => {
    // Given
    saveChatScrollPosition('chat-a', { atBottom: false, scrollTop: 150 });

    // When
    clearChatScrollPositions();

    // Then
    expect(loadChatScrollPosition('chat-a')).toBeUndefined();
    expect(localStorage.getItem(CHAT_SCROLL_POSITIONS_KEY)).toBeNull();
  });

  it('salva e ripristina l’ancora al messaggio visibile (anche con offset negativo) da localStorage', () => {
    // Given / When
    saveChatScrollPosition('chat-anchor', {
      atBottom: false,
      scrollTop: 520,
      lastSeenMessageId: 'm-9',
      anchorMessageId: 'm-4',
      anchorOffset: -18.4,
    });
    const raw = localStorage.getItem(CHAT_SCROLL_POSITIONS_KEY);
    clearChatScrollPositions();
    localStorage.setItem(CHAT_SCROLL_POSITIONS_KEY, raw!);

    // Then
    expect(loadChatScrollPosition('chat-anchor')).toEqual({
      atBottom: false,
      scrollTop: 520,
      lastSeenMessageId: 'm-9',
      anchorMessageId: 'm-4',
      anchorOffset: -18,
    });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllBrowserPreferences } from '../../persistence/browserPreferences';
import {
  DEFAULT_QUICK_REACTIONS,
  leggiEmojiRapide,
  registraEmojiReazione,
} from '../reactionFrequency';
import {
  EMOJI_USAGE_FREQUENCY_KEY,
  normalizeEmojiKey,
  readCombinedEmojiUsageCounts,
  readEmojiUsageCounts,
  recordEmojiUsage,
} from '../emojiFrequency';

describe('frequenza emoji del compositore', () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('normalizza tonalità pelle e variation selector preservando i modificatori isolati', () => {
    // Given / When / Then
    expect(normalizeEmojiKey('🌚')).toBe('🌚');
    expect(normalizeEmojiKey('👍🏽')).toBe('👍');
    expect(normalizeEmojiKey('❤️')).toBe('❤');
    expect(normalizeEmojiKey('❤')).toBe('❤');
    expect(normalizeEmojiKey('🏻')).toBe('🏻');
  });

  it('persiste e aggiorna i conteggi normalizzati in localStorage e si pulisce con clearAllBrowserPreferences', () => {
    // Given
    expect(EMOJI_USAGE_FREQUENCY_KEY).toBe('tacitus.emoji-usage-frequency');
    expect(readEmojiUsageCounts()).toEqual({});

    // When
    recordEmojiUsage('🌚');
    recordEmojiUsage('👍🏽');
    recordEmojiUsage('👍');
    recordEmojiUsage('❤️');
    const counts = readEmojiUsageCounts();

    // Then
    expect(counts).toEqual({ '🌚': 1, '👍': 2, '❤': 1 });

    // When: pulizia preferenze browser
    clearAllBrowserPreferences();

    // Then
    expect(localStorage.getItem(EMOJI_USAGE_FREQUENCY_KEY)).toBeNull();
    expect(readEmojiUsageCounts()).toEqual({});
  });

  it('ignora storage corrotto o non disponibile, input non validi e chiavi di Object.prototype', () => {
    // Given
    localStorage.setItem(EMOJI_USAGE_FREQUENCY_KEY, '{corrotto');
    expect(readEmojiUsageCounts()).toEqual({});

    localStorage.setItem(
      EMOJI_USAGE_FREQUENCY_KEY,
      JSON.stringify({ '🌚': -1, '': 3, '   ': 2, '👍': 'two' }),
    );
    expect(readEmojiUsageCounts()).toEqual({});

    // When: chiavi simili a Object.prototype e input non validi
    localStorage.setItem(
      EMOJI_USAGE_FREQUENCY_KEY,
      '{"toString":2,"constructor":1,"__proto__":1,"🌚":4}',
    );
    recordEmojiUsage('');
    recordEmojiUsage('🌚\n');
    const afterProto = recordEmojiUsage('toString');

    // Then
    expect(afterProto['🌚']).toBe(4);
    expect(afterProto['toString']).toBe(3);
    expect(afterProto['constructor']).toBe(1);
    expect(
      Object.getOwnPropertyDescriptor(afterProto, '__proto__')?.value,
    ).toBe(1);

    // When: localStorage lancia eccezione
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });

    // Then: nessuna eccezione e conteggio locale comunque restituito
    expect(readEmojiUsageCounts()).toEqual({});
    expect(recordEmojiUsage('🌚')).toEqual({ '🌚': 1 });
  });

  it('combina frequenza compositore, reazioni e preferiti IndexedDB senza alterare le reazioni rapide', () => {
    // Given: una emoji usata nel compositore, una usata come reazione e preferiti legacy in IndexedDB
    recordEmojiUsage('🌚');
    recordEmojiUsage('❤️');
    registraEmojiReazione('🔥');
    registraEmojiReazione('❤');

    // When
    const combined = readCombinedEmojiUsageCounts(['🌕', '🌘']);

    // Then: compositore + reazioni sono sommati e normalizzati
    expect(combined['🌚']).toBe(1);
    expect(combined['🔥']).toBe(1);
    expect(combined['❤']).toBe(2);
    // And: i preferiti IndexedDB mantengono ordine decrescente, > 0 e < 1
    expect(combined['🌕']).toBeGreaterThan(combined['🌘']);
    expect(combined['🌘']).toBeGreaterThan(0);
    expect(combined['🌕']).toBeLessThan(1);
    // And: le reazioni rapide non sono state inquinate dal compositore
    expect(leggiEmojiRapide()).toEqual([
      '❤',
      '🔥',
      ...DEFAULT_QUICK_REACTIONS.slice(0, 4),
    ]);
  });

  it('limita la mappa del compositore a 200 emoji eliminando le meno usate', () => {
    // Given / When
    recordEmojiUsage('🌚');
    recordEmojiUsage('🌚');
    for (let index = 0; index < 205; index++) {
      recordEmojiUsage(String.fromCodePoint(0x1f600 + index));
    }
    const counts = readEmojiUsageCounts();

    // Then
    expect(Object.keys(counts).length).toBe(200);
    expect(counts['🌚']).toBe(2);
  });
});

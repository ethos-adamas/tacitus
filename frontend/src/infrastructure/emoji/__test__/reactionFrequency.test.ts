import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_QUICK_REACTIONS,
  REACTION_FREQUENCY_KEY,
  leggiEmojiRapide,
  registraEmojiReazione,
} from '../reactionFrequency';

describe('frequenza emoji rapide per reazioni', () => {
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

  it('restituisce le 6 emoji predefinite quando lo storage è vuoto o corrotto', () => {
    // Given
    expect(localStorage.getItem(REACTION_FREQUENCY_KEY)).toBeNull();

    // When
    const emptyResult = leggiEmojiRapide();
    localStorage.setItem(REACTION_FREQUENCY_KEY, '{corrotto');
    const badJsonResult = leggiEmojiRapide();
    localStorage.setItem(REACTION_FREQUENCY_KEY, '["👍"]');
    const arrayResult = leggiEmojiRapide();
    localStorage.setItem(
      REACTION_FREQUENCY_KEY,
      JSON.stringify({ '👍': -1, '': 5, '   ': 2, '❤️': 'two' }),
    );
    const invalidEntriesResult = leggiEmojiRapide();

    // Then
    expect(REACTION_FREQUENCY_KEY).toBe('tacitus.reaction-emoji-frequency');
    expect(DEFAULT_QUICK_REACTIONS).toEqual([
      '👍',
      '❤️',
      '😂',
      '😮',
      '😢',
      '🙏',
    ]);
    expect(emptyResult).toEqual(DEFAULT_QUICK_REACTIONS);
    expect(badJsonResult).toEqual(DEFAULT_QUICK_REACTIONS);
    expect(arrayResult).toEqual(DEFAULT_QUICK_REACTIONS);
    expect(invalidEntriesResult).toEqual(DEFAULT_QUICK_REACTIONS);
  });

  it('promuove le emoji più usate mantenendo sempre 6 voci uniche', () => {
    // Given / When
    registraEmojiReazione('🔥');
    registraEmojiReazione('🔥');
    registraEmojiReazione('🔥');
    registraEmojiReazione('🎉');
    const afterCustom = registraEmojiReazione('🎉');

    // Then
    expect(afterCustom).toEqual(['🔥', '🎉', '👍', '❤️', '😂', '😮']);
    expect(leggiEmojiRapide()).toEqual(['🔥', '🎉', '👍', '❤️', '😂', '😮']);
    expect(new Set(afterCustom).size).toBe(6);
  });

  it('riordina una emoji già presente nei default senza duplicarla e rispetta il tie-breaker recente', () => {
    // Given
    registraEmojiReazione('🙏');

    // When
    const promotedDefault = leggiEmojiRapide();

    // Then
    expect(promotedDefault).toEqual(['🙏', '👍', '❤️', '😂', '😮', '😢']);
    expect(new Set(promotedDefault).size).toBe(6);

    // When: seconda emoji con uguale frequenza (1) diventa la più recente
    const tied = registraEmojiReazione('🤩');

    // Then
    expect(tied[0]).toBe('🤩');
    expect(tied[1]).toBe('🙏');
    expect(tied).toHaveLength(6);
  });

  it('limita la mappa salvata a 100 emoji e ignora input non validi o errori storage', () => {
    // Given
    for (let index = 0; index < 105; index++) {
      registraEmojiReazione(
        String.fromCodePoint(0x1f600 + (index % 80), 0xfe0f),
      );
      if (index >= 80) {
        registraEmojiReazione(String.fromCodePoint(0x1f900 + index));
      }
    }
    const stored = JSON.parse(
      localStorage.getItem(REACTION_FREQUENCY_KEY) ?? '{}',
    ) as Record<string, number>;

    // When
    const beforeInvalid = leggiEmojiRapide();
    const afterEmpty = registraEmojiReazione('');
    const afterControl = registraEmojiReazione('👍\n');
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    const fallbackResult = leggiEmojiRapide();
    const saveFallback = registraEmojiReazione('🚀');

    // Then
    expect(Object.keys(stored).length).toBe(100);
    expect(afterEmpty).toEqual(beforeInvalid);
    expect(afterControl).toEqual(beforeInvalid);
    expect(fallbackResult).toEqual(DEFAULT_QUICK_REACTIONS);
    expect(saveFallback).toEqual(['🚀', '👍', '❤️', '😂', '😮', '😢']);
  });

  it('gestisce in modo sicuro chiavi coincidenti con Object.prototype senza produrre NaN o collisioni', () => {
    // Given
    localStorage.setItem(
      REACTION_FREQUENCY_KEY,
      '{"toString":2,"constructor":1,"__proto__":1,"👍":3}',
    );

    // When
    const fromStorage = leggiEmojiRapide();
    const afterProtoKeys = registraEmojiReazione('toString');
    registraEmojiReazione('constructor');
    const afterProtoProperty = registraEmojiReazione('__proto__');

    // Then
    expect(fromStorage).toContain('toString');
    expect(afterProtoKeys[0]).toBe('toString');
    expect(afterProtoKeys[1]).toBe('👍');
    expect(afterProtoProperty).toHaveLength(6);
    const saved = JSON.parse(
      localStorage.getItem(REACTION_FREQUENCY_KEY) ?? '{}',
    ) as Record<string, number>;
    expect(saved['toString']).toBe(3);
    expect(saved['constructor']).toBe(2);
    expect(Object.getOwnPropertyDescriptor(saved, '__proto__')?.value).toBe(2);
  });
});

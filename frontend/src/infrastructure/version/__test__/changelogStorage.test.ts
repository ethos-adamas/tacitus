import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHANGELOG_LAST_READ_VERSION_KEY,
  loadLastReadChangelogVersion,
  saveLastReadChangelogVersion,
} from '../changelogStorage';

describe('changelogStorage', () => {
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

  it('restituisce undefined quando non è salvata alcuna versione', () => {
    // Given (storage vuoto)

    // When
    const loaded = loadLastReadChangelogVersion();

    // Then
    expect(loaded).toBeUndefined();
  });

  it('salva e ricarica una versione normalizzata in localStorage', () => {
    // Given
    const rawVersion = ' v3.4.0 ';

    // When
    saveLastReadChangelogVersion(rawVersion);
    const storedRaw = localStorage.getItem(CHANGELOG_LAST_READ_VERSION_KEY);
    const loaded = loadLastReadChangelogVersion();

    // Then
    expect(storedRaw).toBe('3.4.0');
    expect(loaded).toBe('3.4.0');
  });

  it('scarta valori corrotti o non validi letti da localStorage', () => {
    // Given
    localStorage.setItem(CHANGELOG_LAST_READ_VERSION_KEY, 'corrupted-value');

    // When
    const loaded = loadLastReadChangelogVersion();

    // Then
    expect(loaded).toBeUndefined();
  });

  it('non scrive nulla in localStorage quando la versione da salvare non è valida', () => {
    // Given
    const invalidVersion = '3.4';

    // When
    saveLastReadChangelogVersion(invalidVersion);

    // Then
    expect(localStorage.getItem(CHANGELOG_LAST_READ_VERSION_KEY)).toBeNull();
  });

  it('gestisce silenziosamente eventuali errori di accesso a localStorage', () => {
    // Given
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('storage blocked');
      },
      setItem: () => {
        throw new Error('quota exceeded');
      },
    });

    // When / Then
    expect(loadLastReadChangelogVersion()).toBeUndefined();
    expect(() => saveLastReadChangelogVersion('3.4.0')).not.toThrow();
  });
});

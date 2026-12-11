import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearAllBrowserPreferences,
  registerPreferenceKey,
} from '../browserPreferences';

describe('browserPreferences registry', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rimuove le chiavi registrate e invoca i callback onClear durante clearAllBrowserPreferences', () => {
    // Given
    const customKey = 'tacitus.test.custom-pref';
    const onClear = vi.fn();
    registerPreferenceKey(customKey, onClear);

    const storage = new Map<string, string>([
      [customKey, 'active'],
      ['tacitus.v3.notifications.sound', 'true'],
      ['tacitus.v3.sidebar.width', '360'],
    ]);
    const removeItem = vi.fn((key: string) => storage.delete(key));
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem,
      clear: () => storage.clear(),
    });

    // When
    clearAllBrowserPreferences();

    // Then
    expect(removeItem).toHaveBeenCalledWith(customKey);
    expect(removeItem).toHaveBeenCalledWith('tacitus.v3.notifications.sound');
    expect(removeItem).toHaveBeenCalledWith('tacitus.v3.sidebar.width');
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(storage.has(customKey)).toBe(false);
  });

  it('tollera errori di localStorage o callback senza interrompere la pulizia delle altre preferenze', () => {
    // Given
    const failingCallback = vi.fn(() => {
      throw new Error('cleanup error');
    });
    const survivingCallback = vi.fn();
    registerPreferenceKey('tacitus.test.failing-pref', failingCallback);
    registerPreferenceKey('tacitus.test.surviving-pref', survivingCallback);
    vi.stubGlobal('localStorage', {
      removeItem: vi.fn(() => {
        throw new Error('storage blocked');
      }),
    });

    // When
    clearAllBrowserPreferences();

    // Then
    expect(failingCallback).toHaveBeenCalledTimes(1);
    expect(survivingCallback).toHaveBeenCalledTimes(1);
  });
});

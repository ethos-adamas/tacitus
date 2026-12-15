import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllBrowserPreferences } from '../../persistence/browserPreferences';
import {
  CALL_STAGE_HEIGHT_KEY,
  clampCallStageHeight,
  DEFAULT_CALL_STAGE_HEIGHT,
  DEFAULT_MOBILE_CALL_STAGE_HEIGHT,
  MAX_CALL_STAGE_HEIGHT,
  MIN_CALL_STAGE_HEIGHT,
  readCallStageHeight,
  writeCallStageHeight,
} from '../callStageHeight';

describe('altezza ridimensionabile dello stage chiamata', () => {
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

  it('limita altezza tra 140px e min(620px, maxAvailableHeight)', () => {
    // Given / When / Then
    expect(CALL_STAGE_HEIGHT_KEY).toBe('tacitus.v3.call-stage.height');
    expect(MIN_CALL_STAGE_HEIGHT).toBe(140);
    expect(DEFAULT_CALL_STAGE_HEIGHT).toBe(260);
    expect(DEFAULT_MOBILE_CALL_STAGE_HEIGHT).toBe(220);
    expect(MAX_CALL_STAGE_HEIGHT).toBe(620);

    expect(clampCallStageHeight(80)).toBe(140);
    expect(clampCallStageHeight(900)).toBe(620);
    expect(clampCallStageHeight(420, 350)).toBe(350);
    expect(clampCallStageHeight(300, 100)).toBe(140);
    expect(clampCallStageHeight(Number.NaN)).toBe(260);
    expect(clampCallStageHeight(Number.POSITIVE_INFINITY, 500)).toBe(260);
  });

  it('valida i valori letti da localStorage al confine di persistenza e supporta il default mobile', () => {
    // Given: storage vuoto -> usa il default desktop o mobile passato
    expect(readCallStageHeight()).toBe(260);
    expect(readCallStageHeight(DEFAULT_MOBILE_CALL_STAGE_HEIGHT)).toBe(220);

    // When: valori corrotti o non numerici in localStorage
    localStorage.setItem(CALL_STAGE_HEIGHT_KEY, 'not-a-number');
    // Then
    expect(readCallStageHeight()).toBe(260);

    // When
    localStorage.setItem(CALL_STAGE_HEIGHT_KEY, '-100');
    // Then
    expect(readCallStageHeight()).toBe(260);

    // When
    localStorage.setItem(CALL_STAGE_HEIGHT_KEY, '320px');
    // Then
    expect(readCallStageHeight()).toBe(260);

    // When: scriviamo un valore valido e poi uno fuori limite
    writeCallStageHeight(410.4);
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBe('410');
    expect(readCallStageHeight()).toBe(410);

    writeCallStageHeight(999);
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBe('620');
    expect(readCallStageHeight()).toBe(620);

    // When: scriviamo valori invalidi -> vengono ignorati
    writeCallStageHeight(0);
    writeCallStageHeight(-10);
    writeCallStageHeight(Number.NaN);
    expect(readCallStageHeight()).toBe(620);

    // When: clearAllBrowserPreferences viene invocato -> rimuove la chiave registrata
    clearAllBrowserPreferences();
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBeNull();
    expect(readCallStageHeight()).toBe(260);
  });

  it('gestisce errori di accesso a localStorage senza lanciare eccezioni', () => {
    // Given: localStorage bloccato
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('storage blocked');
      },
      setItem: () => {
        throw new Error('storage blocked');
      },
    });

    // When / Then
    expect(readCallStageHeight()).toBe(260);
    expect(readCallStageHeight(DEFAULT_MOBILE_CALL_STAGE_HEIGHT)).toBe(220);
    expect(() => writeCallStageHeight(360)).not.toThrow();
  });
});

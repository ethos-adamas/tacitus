import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clampSidebarWidth,
  DEFAULT_SIDEBAR_WIDTH,
  loadPreferredSidebarWidth,
  loadSidebarWidth,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  saveSidebarWidth,
  SIDEBAR_WIDTH_KEY,
} from '../sidebarWidth';

describe('larghezza della sidebar desktop', () => {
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

  it('limita la larghezza tra 240px e min(520px, 45vw)', () => {
    // Given / When / Then
    expect(DEFAULT_SIDEBAR_WIDTH).toBe(340);
    expect(MIN_SIDEBAR_WIDTH).toBe(240);
    expect(MAX_SIDEBAR_WIDTH).toBe(520);
    expect(clampSidebarWidth(180, 1440)).toBe(240);
    expect(clampSidebarWidth(600, 1440)).toBe(520);
    expect(clampSidebarWidth(500, 1000)).toBe(450);
    expect(clampSidebarWidth(340, 721)).toBe(324);
    expect(clampSidebarWidth(340, 480)).toBe(240);
  });

  it('valida i dati letti da localStorage al confine di persistenza', () => {
    // Given
    expect(loadSidebarWidth(1440)).toBe(340);

    // When
    localStorage.setItem(SIDEBAR_WIDTH_KEY, 'not-a-number');
    // Then
    expect(loadSidebarWidth(1440)).toBe(340);

    // When
    localStorage.setItem(SIDEBAR_WIDTH_KEY, '-40');
    // Then
    expect(loadSidebarWidth(1440)).toBe(340);

    // When
    localStorage.setItem(SIDEBAR_WIDTH_KEY, '420px');
    // Then
    expect(loadSidebarWidth(1440)).toBe(340);

    // When
    saveSidebarWidth(480);
    // Then
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe('480');
    expect(loadPreferredSidebarWidth()).toBe(480);
    expect(loadSidebarWidth(1440)).toBe(480);
    expect(loadSidebarWidth(900)).toBe(405);
  });

  it('gestisce errori di accesso a localStorage senza lanciare eccezioni', () => {
    // Given
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('storage blocked');
      },
      setItem: () => {
        throw new Error('storage blocked');
      },
    });

    // When / Then
    expect(loadSidebarWidth(1440)).toBe(340);
    expect(() => saveSidebarWidth(400)).not.toThrow();
  });
});

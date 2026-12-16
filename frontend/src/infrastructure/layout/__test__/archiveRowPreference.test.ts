import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllBrowserPreferences } from '../../persistence/browserPreferences';
import {
  ARCHIVE_ROW_COLLAPSED_KEY,
  readArchiveRowCollapsed,
  writeArchiveRowCollapsed,
} from '../archiveRowPreference';

describe('preferenza locale riga archivio compressa', () => {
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

  it('usa default false, salva true/false sotto chiave registrata e si azzera su clearAllBrowserPreferences', () => {
    // Given
    expect(ARCHIVE_ROW_COLLAPSED_KEY).toBe('tacitus.v3.archive.collapsed');
    expect(readArchiveRowCollapsed()).toBe(false);

    // When: imposta true e poi false
    writeArchiveRowCollapsed(true);
    expect(localStorage.getItem(ARCHIVE_ROW_COLLAPSED_KEY)).toBe('true');
    expect(readArchiveRowCollapsed()).toBe(true);

    writeArchiveRowCollapsed(false);
    expect(localStorage.getItem(ARCHIVE_ROW_COLLAPSED_KEY)).toBe('false');
    expect(readArchiveRowCollapsed()).toBe(false);

    // When: valore inatteso in localStorage -> fallback sicuro a false
    localStorage.setItem(ARCHIVE_ROW_COLLAPSED_KEY, 'invalid');
    expect(readArchiveRowCollapsed()).toBe(false);

    // When: ripristina true e invoca clearAllBrowserPreferences
    writeArchiveRowCollapsed(true);
    clearAllBrowserPreferences();

    // Then: chiave rimossa e torna a false
    expect(localStorage.getItem(ARCHIVE_ROW_COLLAPSED_KEY)).toBeNull();
    expect(readArchiveRowCollapsed()).toBe(false);
  });

  it('gestisce errori di accesso a localStorage senza lanciare eccezioni', () => {
    // Given
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });

    // When / Then
    expect(readArchiveRowCollapsed()).toBe(false);
    expect(() => writeArchiveRowCollapsed(true)).not.toThrow();
  });
});

import { createElement, type ReactNode } from 'react';
import { Provider, type ProviderProps } from 'react-redux';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { version as currentAppVersion } from '../../../../package.json';
import {
  CHANGELOG_LAST_READ_VERSION_KEY,
  saveLastReadChangelogVersion,
} from '../../../infrastructure/version/changelogStorage';
import { useChangelog } from '../../hooks/useChangelog';
import {
  changelogReducer,
  changelogSegnatoComeLetto,
  changelogStatoSincronizzato,
} from '../changelogSlice';
import { statoApplicazioneBloccato } from '../eventi';
import { createTestStore } from '../store';

describe('stato del changelog', () => {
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

  it('inizializza ultimaVersioneLetta leggendo da localStorage', () => {
    // Given
    saveLastReadChangelogVersion('3.3.0');

    // When
    const store = createTestStore();

    // Then
    expect(store.getState().changelog.ultimaVersioneLetta).toBe('3.3.0');
  });

  it('avanza ultimaVersioneLetta solo per versioni più recenti e normalizzate', () => {
    // Given
    const initial = { ultimaVersioneLetta: undefined };

    // When
    const firstRead = changelogReducer(
      initial,
      changelogSegnatoComeLetto('v3.3.0'),
    );
    const olderIgnored = changelogReducer(
      firstRead,
      changelogSegnatoComeLetto('3.2.0'),
    );
    const sameIgnored = changelogReducer(
      olderIgnored,
      changelogSegnatoComeLetto('3.3.0'),
    );
    const invalidIgnored = changelogReducer(
      sameIgnored,
      changelogSegnatoComeLetto('invalid'),
    );
    const newerApplied = changelogReducer(
      invalidIgnored,
      changelogSegnatoComeLetto('3.10.0'),
    );

    // Then
    expect(firstRead.ultimaVersioneLetta).toBe('3.3.0');
    expect(olderIgnored.ultimaVersioneLetta).toBe('3.3.0');
    expect(sameIgnored.ultimaVersioneLetta).toBe('3.3.0');
    expect(invalidIgnored.ultimaVersioneLetta).toBe('3.3.0');
    expect(newerApplied.ultimaVersioneLetta).toBe('3.10.0');
  });

  it('permette la sincronizzazione esplicita dello stato tramite changelogStatoSincronizzato', () => {
    // Given
    const initial = { ultimaVersioneLetta: '3.4.0' };

    // When
    const reset = changelogReducer(
      initial,
      changelogStatoSincronizzato(undefined),
    );
    const synced = changelogReducer(
      reset,
      changelogStatoSincronizzato('3.3.0'),
    );

    // Then
    expect(reset.ultimaVersioneLetta).toBeUndefined();
    expect(synced.ultimaVersioneLetta).toBe('3.3.0');
  });

  it('preserva lo stato del changelog quando scatta statoApplicazioneBloccato', () => {
    // Given
    localStorage.setItem(CHANGELOG_LAST_READ_VERSION_KEY, '3.3.0');
    const store = createTestStore();
    store.dispatch(changelogSegnatoComeLetto('3.4.0'));

    // When
    store.dispatch(statoApplicazioneBloccato());

    // Then
    expect(store.getState().changelog.ultimaVersioneLetta).toBe('3.4.0');
  });

  it('espone tramite useChangelog le versioni parsate e azzera nonLetto salvando su localStorage', () => {
    // Given
    const store = createTestStore();
    const wrapper = ({ children }: { children: ReactNode }) => {
      const props: ProviderProps = { store, children };
      return createElement(Provider, props);
    };

    // When
    const { result } = renderHook(() => useChangelog(), { wrapper });

    // Then
    expect(result.current.versioni[0]?.versione).toBe(currentAppVersion);
    expect(result.current.nonLetto).toBe(true);
    expect(result.current.ultimaVersioneLetta).toBeUndefined();

    // When
    act(() => {
      result.current.segnaComeLetto();
    });

    // Then
    expect(result.current.nonLetto).toBe(false);
    expect(result.current.ultimaVersioneLetta).toBe(
      result.current.versioneCorrente,
    );
    expect(localStorage.getItem(CHANGELOG_LAST_READ_VERSION_KEY)).toBe(
      result.current.versioneCorrente,
    );
  });
});

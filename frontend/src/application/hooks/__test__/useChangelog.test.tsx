import { createElement, type ReactNode } from 'react';
import { Provider, type ProviderProps } from 'react-redux';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { version as currentAppVersion } from '../../../../package.json';
import { createTestStore } from '../../store/store';
import { useChangelog } from '../useChangelog';

const { parseChangelogSpy } = vi.hoisted(() => ({
  parseChangelogSpy: vi.fn(),
}));

vi.mock('../../../domain/changelog', async () => {
  const actual = await vi.importActual<
    typeof import('../../../domain/changelog')
  >('../../../domain/changelog');
  return {
    ...actual,
    parseChangelog: (markdown: string) => {
      parseChangelogSpy(markdown);
      return actual.parseChangelog(markdown);
    },
  };
});

const readSource = async (relativePath: string): Promise<string> => {
  const fsSpecifier = 'node:fs';
  const pathSpecifier = 'node:path';
  const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
    existsSync: (filePath: string) => boolean;
    readFileSync: (filePath: string, encoding: 'utf8') => string;
  };
  const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
    resolve: (...segments: string[]) => string;
  };
  const cwd = (
    globalThis as unknown as { process: { cwd: () => string } }
  ).process.cwd();
  const candidates = [
    path.resolve(cwd, relativePath),
    path.resolve(cwd, 'frontend', relativePath),
  ];
  const filePath = candidates.find(candidate => fs.existsSync(candidate));
  if (!filePath) {
    throw new Error(`Could not locate ${relativePath} from ${cwd}`);
  }
  return fs.readFileSync(filePath, 'utf8');
};

describe('useChangelog lazy loading', () => {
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
    parseChangelogSpy.mockClear();
  });

  it('non importa staticamente @changelog?raw e non esegue parseChangelog all avvio senza richiesta esplicita', async () => {
    // Given: sorgente di useChangelog.ts e store iniziale
    const source = await readSource('src/application/hooks/useChangelog.ts');
    const store = createTestStore();
    const wrapper = ({ children }: { children: ReactNode }) => {
      const props: ProviderProps = { store, children };
      return createElement(Provider, props);
    };

    // When: un componente header legge lo stato unread senza aprire ChangelogDialog
    const { result } = renderHook(() => useChangelog(), { wrapper });

    // Then: nessun import statico di @changelog?raw e zero chiamate a parseChangelog a freddo
    expect(source).not.toMatch(
      /^\s*import\s+[^;]*from\s+['"]@changelog\?raw['"]/m,
    );
    expect(source).toMatch(/import\(\s*['"]@changelog\?raw['"]\s*\)/);
    expect(parseChangelogSpy).not.toHaveBeenCalled();
    expect(result.current.versioneCorrente).toBe(currentAppVersion);
    expect(result.current.nonLetto).toBe(true);
  });

  it('carica e memorizza in cache le versioni da CHANGELOG.md solo quando caricaVersioni è attivo', async () => {
    // Given
    const store = createTestStore();
    const wrapper = ({ children }: { children: ReactNode }) => {
      const props: ProviderProps = { store, children };
      return createElement(Provider, props);
    };

    // When: ChangelogDialog richiede esplicitamente le versioni complete
    const { result } = renderHook(
      () => useChangelog({ caricaVersioni: true }),
      { wrapper },
    );

    // Then: carica tutte le release dal CHANGELOG.md reale una sola volta
    await waitFor(() => {
      expect(result.current.versioni.length).toBeGreaterThan(5);
    });
    expect(result.current.versioni[0]?.versione).toBe(currentAppVersion);
    expect(result.current.versioni.at(-1)?.versione).toBe('0.1.0');
    expect(parseChangelogSpy).toHaveBeenCalledTimes(1);

    // When: una seconda apertura richiede di nuovo le versioni
    const second = renderHook(() => useChangelog({ caricaVersioni: true }), {
      wrapper,
    });

    // Then: riutilizza la cache senza ri-parsare il markdown
    expect(second.result.current.versioni.length).toBeGreaterThan(5);
    expect(parseChangelogSpy).toHaveBeenCalledTimes(1);
  });
});

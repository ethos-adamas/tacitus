import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  forceCacheBustingReload,
  RELOAD_TARGET_BUILD_KEY,
  startAppVersionCheck,
} from '../appVersionCheck';

const createStorageStub = () => {
  const values = new Map<string, string>();
  return {
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => Array.from(values.keys())[index] ?? null,
    get length() {
      return values.size;
    },
    removeItem: (key: string) => values.delete(key),
    setItem: (key: string, value: string) => values.set(key, value),
  } as Storage;
};

const jsonResponse = (body: unknown, ok = true, status = 200): Response =>
  ({
    ok,
    status,
    json: async () => body,
  }) as Response;

const flushAsync = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe('appVersionCheck', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('sessionStorage', createStorageStub());
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('non fa nulla quando /version.json restituisce lo stesso buildId', async () => {
    // Given
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse({ version: '2.1.0', buildId: '2.1.0-100' }),
      );
    const reload = vi.fn();
    const onFallbackRequired = vi.fn();

    // When
    const stop = startAppVersionCheck({
      currentBuildId: '2.1.0-100',
      fetchImpl,
      onFallbackRequired,
      reload,
    });
    await flushAsync();
    stop();

    // Then
    expect(fetchImpl).toHaveBeenCalledWith('/version.json', {
      cache: 'no-store',
    });
    expect(reload).not.toHaveBeenCalled();
    expect(onFallbackRequired).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(RELOAD_TARGET_BUILD_KEY)).toBeNull();
  });

  it('salva il target in sessionStorage e ricarica automaticamente al primo nuovo buildId', async () => {
    // Given
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse({ version: '2.1.0', buildId: '2.1.0-200' }),
      );
    const reload = vi.fn();
    const onFallbackRequired = vi.fn();

    // When
    const stop = startAppVersionCheck({
      currentBuildId: '2.1.0-100',
      fetchImpl,
      onFallbackRequired,
      reload,
    });
    await flushAsync();
    stop();

    // Then
    expect(sessionStorage.getItem(RELOAD_TARGET_BUILD_KEY)).toBe('2.1.0-200');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(onFallbackRequired).not.toHaveBeenCalled();
  });

  it('non entra in loop se sessionStorage ha già tentato lo stesso buildId e invoca onFallbackRequired', async () => {
    // Given
    sessionStorage.setItem(RELOAD_TARGET_BUILD_KEY, '2.1.0-200');
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse({ version: '2.1.0', buildId: '2.1.0-200' }),
      );
    const reload = vi.fn();
    const onFallbackRequired = vi.fn();

    // When
    const stop = startAppVersionCheck({
      currentBuildId: '2.1.0-100',
      fetchImpl,
      onFallbackRequired,
      reload,
    });
    await flushAsync();
    stop();

    // Then
    expect(reload).not.toHaveBeenCalled();
    expect(onFallbackRequired).toHaveBeenCalledTimes(1);
  });

  it('ricontrolla su visibilitychange visible, su evento online e su intervallo periodico solo a pagina visibile', async () => {
    // Given
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ version: '2.1.0', buildId: '2.1.0-100' }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ version: '2.1.0', buildId: '2.1.0-100' }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ version: '2.1.0', buildId: '2.1.0-100' }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ version: '2.1.0', buildId: '2.1.0-300' }),
      );
    const reload = vi.fn();
    const onFallbackRequired = vi.fn();
    const stop = startAppVersionCheck({
      currentBuildId: '2.1.0-100',
      fetchImpl,
      intervalMs: 60_000,
      onFallbackRequired,
      reload,
    });
    await flushAsync();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // When: pagina torna visibile
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await flushAsync();
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    // When: evento online
    window.dispatchEvent(new Event('online'));
    await flushAsync();
    expect(fetchImpl).toHaveBeenCalledTimes(3);

    // When: scatta il timer periodico a pagina visibile
    await vi.advanceTimersByTimeAsync(60_000);
    await flushAsync();
    stop();

    // Then
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(RELOAD_TARGET_BUILD_KEY)).toBe('2.1.0-300');
  });

  it('ignora silenziosamente errori di rete, HTTP non-200 e JSON non valido o malformato', async () => {
    // Given
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce(jsonResponse({}, false, 503))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('invalid json');
        },
      } as unknown as Response)
      .mockResolvedValueOnce(
        jsonResponse({ version: '', buildId: '2.1.0-200' }),
      )
      .mockResolvedValueOnce(jsonResponse('not-an-object'));
    const reload = vi.fn();
    const onFallbackRequired = vi.fn();

    // When
    const stop = startAppVersionCheck({
      currentBuildId: '2.1.0-100',
      fetchImpl,
      onFallbackRequired,
      reload,
    });
    for (let i = 0; i < 4; i++) {
      await flushAsync();
      window.dispatchEvent(new Event('online'));
    }
    await flushAsync();
    stop();

    // Then
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    expect(reload).not.toHaveBeenCalled();
    expect(onFallbackRequired).not.toHaveBeenCalled();
  });

  it('pulisce la guardia in sessionStorage quando il buildId remoto coincide dopo il reload', async () => {
    // Given
    sessionStorage.setItem(RELOAD_TARGET_BUILD_KEY, '2.1.0-200');
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse({ version: '2.1.0', buildId: '2.1.0-200' }),
      );
    const reload = vi.fn();
    const onFallbackRequired = vi.fn();

    // When
    const stop = startAppVersionCheck({
      currentBuildId: '2.1.0-200',
      fetchImpl,
      onFallbackRequired,
      reload,
    });
    await flushAsync();
    stop();

    // Then
    expect(sessionStorage.getItem(RELOAD_TARGET_BUILD_KEY)).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    expect(onFallbackRequired).not.toHaveBeenCalled();
  });

  it('forza un ricaricamento cache-busting tramite window.location.replace', () => {
    // Given
    const replace = vi.fn();
    vi.stubGlobal('location', {
      href: 'https://tacitus.example/chat?foo=1#bottom',
      replace,
    });
    vi.setSystemTime(new Date('2026-11-30T12:00:00Z'));

    // When
    forceCacheBustingReload();

    // Then
    expect(replace).toHaveBeenCalledTimes(1);
    const targetUrl = new URL(replace.mock.calls[0][0] as string);
    expect(targetUrl.origin).toBe('https://tacitus.example');
    expect(targetUrl.pathname).toBe('/chat');
    expect(targetUrl.searchParams.get('foo')).toBe('1');
    expect(targetUrl.searchParams.get('v')).toBe(
      String(new Date('2026-11-30T12:00:00Z').getTime()),
    );
    expect(targetUrl.hash).toBe('#bottom');
  });
});

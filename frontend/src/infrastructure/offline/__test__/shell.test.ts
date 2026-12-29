import { describe, expect, it, vi } from 'vitest';
import worker from '../../../../public/sw.js?raw';

const installWorker = () => {
  const handlers = new Map<string, (event: unknown) => void>();
  const cache = { addAll: vi.fn(), match: vi.fn(async () => 'offline') };
  const caches = {
    open: vi.fn(async () => cache),
    keys: vi.fn(async () => [
      'other-site',
      'tacitus-shell-v1',
      'tacitus-shell-v2',
    ]),
    delete: vi.fn(),
  };
  const self = {
    location: new URL('https://app.test/sw.js'),
    appShell: {
      buildId: 'v2',
      assets: ['/index.html', '/assets/main.js', '/assets/protocol.wasm'],
    },
    addEventListener: (name: string, handler: (event: unknown) => void) =>
      handlers.set(name, handler),
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn() },
  };
  const fetch = vi.fn(async () => {
    throw new Error('offline');
  });
  new Function('self', 'caches', 'fetch', worker)(self, caches, fetch);
  const lifecycle = async (name: string) => {
    const work: Promise<unknown>[] = [];
    handlers.get(name)?.({
      waitUntil: (promise: Promise<unknown>) => work.push(promise),
    });
    await Promise.all(work);
  };
  const request = (path: string, mode = 'cors', method = 'GET') => {
    let response: Promise<unknown> | undefined;
    handlers.get('fetch')?.({
      request: { url: new URL(path, self.location).href, mode, method },
      respondWith: (value: Promise<unknown>) => {
        response = value;
      },
    });
    return response;
  };
  return { cache, caches, lifecycle, request, fetch, self };
};

describe('Avvio offline della PWA', () => {
  it('prepara solo risorse pubbliche prima di rimuovere le versioni superate', async () => {
    // Given
    const { cache, caches, lifecycle, self } = installWorker();
    // When
    await lifecycle('install');
    await lifecycle('activate');
    // Then
    expect(cache.addAll).toHaveBeenCalledWith(self.appShell.assets);
    expect(caches.delete).toHaveBeenCalledExactlyOnceWith('tacitus-shell-v1');
  });
  it('riapre la pagina e il modulo WASM senza rete, senza conservare query o dati privati', async () => {
    // Given
    const { request, cache } = installWorker();
    // When
    const page = await request('/?openUnread=1', 'navigate');
    const wasm = await request('/assets/protocol.wasm');
    // Then
    expect([page, wasm]).toEqual(['offline', 'offline']);
    expect(cache.match.mock.calls).toEqual([
      ['/index.html'],
      ['/assets/protocol.wasm'],
    ]);
    for (const path of [
      '/version.json',
      '/api/v5/media/abc',
      '/ws/media/voice/a',
      '/assets/unknown.js',
      'https://outside.test/assets/main.js',
    ])
      expect(request(path)).toBeUndefined();
    expect(request('/assets/main.js', 'cors', 'POST')).toBeUndefined();
  });
});

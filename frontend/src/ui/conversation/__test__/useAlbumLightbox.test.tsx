import { Profiler } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import PhotoViewer from '../../kit/PhotoViewer';
import { useAlbumLightbox } from '../useAlbumLightbox';

const { loadAlbum } = vi.hoisted(() => ({ loadAlbum: vi.fn() }));

vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  loadAlbum,
}));
vi.mock('../../../infrastructure/identity/identitaLocaleCorrente', () => ({
  leggiIdentitaLocale: vi.fn(() => ({ provider: 'browser' })),
}));

const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const carolId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');

const openLastOfFiveAlbums = async () => {
  const messages = Array.from({ length: 5 }, (_, index) => ({
    album: { id: `album-${index + 1}`, count: 1 },
  }));
  const visible = messages.slice(-1);
  const { result } = renderHook(() =>
    useAlbumLightbox(messages, visible, bobId),
  );
  await act(async () => {
    result.current.rememberAlbum('album-5', ['data:image/webp;base64,LATEST']);
    result.current.openPhoto('album-5', 0);
  });
  return result;
};

const Harness = ({
  allMessages,
  visibleMessages,
}: {
  allMessages: readonly { album?: { id: string; count: number } }[];
  visibleMessages: readonly { album?: { id: string; count: number } }[];
}) => {
  const {
    albums,
    closePhoto,
    openPhoto,
    photos,
    rememberAlbum,
    selectedIndex,
    showPhoto,
  } = useAlbumLightbox(allMessages, visibleMessages, bobId);

  const preloadLatest = () =>
    rememberAlbum('album-3', ['data:image/webp;base64,LATEST']);
  const openLatest = () => openPhoto('album-3', 0);

  return (
    <div>
      <span data-testid="loaded-count">{Object.keys(albums).length}</span>
      <button type="button" onClick={preloadLatest}>
        Carica visibile
      </button>
      <button type="button" onClick={openLatest}>
        Apri ultima foto
      </button>
      <PhotoViewer
        photos={photos}
        index={selectedIndex === -1 ? undefined : selectedIndex}
        onIndexChange={showPhoto}
        onClose={closePhoto}
      />
    </div>
  );
};

describe('useAlbumLightbox full-chat photo browsing', () => {
  afterEach(() => {
    cleanup();
    loadAlbum.mockReset();
  });

  it('permette di navigare tra tutte le foto della chat anche fuori finestra e libera memoria alla chiusura', async () => {
    // Given: 3 album nella cronologia completa, ma solo l'ultimo è nella finestra visibile
    const allMessages = [
      { album: { id: 'album-1', count: 1 } },
      { album: { id: 'album-2', count: 1 } },
      { album: { id: 'album-3', count: 1 } },
    ];
    const visibleMessages = [{ album: { id: 'album-3', count: 1 } }];
    loadAlbum.mockImplementation(
      async (_identity: unknown, _scope: unknown, id: string) => [
        `data:image/webp;base64,${id.toUpperCase()}`,
      ],
    );

    render(
      <Harness allMessages={allMessages} visibleMessages={visibleMessages} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Carica visibile' }));
    expect(screen.getByTestId('loaded-count').textContent).toBe('1');
    expect(loadAlbum).not.toHaveBeenCalled();

    // When: apre l'ultima foto della chat
    fireEvent.click(screen.getByRole('button', { name: 'Apri ultima foto' }));

    // Then: PhotoViewer mostra il totale reale di tutta la chat (3 / 3) e precarica gli album vicini
    expect(screen.getByText('3 / 3')).toBeDefined();
    await waitFor(() => {
      expect(loadAlbum).toHaveBeenCalledWith(
        expect.anything(),
        bobId,
        'album-2',
      );
      expect(loadAlbum).toHaveBeenCalledWith(
        expect.anything(),
        bobId,
        'album-1',
      );
    });

    // When: preme Freccia Sinistra per spostarsi alla foto precedente fuori finestra
    const dialog = screen.getByRole('dialog');
    fireEvent.keyDown(dialog, { key: 'ArrowLeft' });
    expect(screen.getByText('2 / 3')).toBeDefined();
    fireEvent.keyDown(dialog, { key: 'ArrowLeft' });
    expect(screen.getByText('1 / 3')).toBeDefined();

    // When: chiude PhotoViewer -> rilascia dalla memoria gli album fuori finestra
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi' }));
    expect(screen.getByTestId('loaded-count').textContent).toBe('1');
  });

  it('sfogliando le foto conserva solo gli Album visibili e quelli vicini alla selezione', async () => {
    // Given l'ultimo Album è visibile nella Conversazione e già caricato
    loadAlbum.mockImplementation(
      async (_identity: unknown, _scope: unknown, id: string) => [
        `data:image/webp;base64,${id}`,
      ],
    );
    const result = await openLastOfFiveAlbums();
    expect(result.current.albums['album-4']).toBeDefined();

    // When si risale fino alla prima foto senza chiudere il visualizzatore
    for (let index = 3; index >= 0; index -= 1) {
      await act(async () => result.current.showPhoto(index));
    }

    // Then restano la prima foto, le due vicine e quella in chat
    expect(Object.keys(result.current.albums).sort()).toEqual([
      'album-1',
      'album-2',
      'album-3',
      'album-5',
    ]);
    expect(result.current.photos).toHaveLength(5);
    expect(result.current.photos[3].src).toBe('');
    expect(result.current.photos[4].src).toBe('data:image/webp;base64,LATEST');

    // When si torna alla quarta foto
    await act(async () => result.current.showPhoto(3));

    // Then la foto liberata torna disponibile alla posizione originale
    expect(result.current.selectedIndex).toBe(3);
    expect(result.current.photos[3].src).toBe('data:image/webp;base64,album-4');
  });

  it('riprova a caricare un Album se la lettura termina senza foto fuori dalla finestra', async () => {
    // Given il quarto Album è ancora in caricamento quando si apre il quinto
    let finishLoad!: (images: string[]) => void;
    const pending = new Promise<string[]>(resolve => {
      finishLoad = resolve;
    });
    loadAlbum.mockImplementation(
      async (_identity: unknown, _scope: unknown, id: string) =>
        id === 'album-4' ? pending : [`data:image/webp;base64,${id}`],
    );
    const result = await openLastOfFiveAlbums();
    expect(loadAlbum).toHaveBeenCalledWith(expect.anything(), bobId, 'album-4');

    // When la lettura termina dopo il passaggio alla prima foto
    await act(async () => result.current.showPhoto(0));
    await act(async () => finishLoad([]));
    loadAlbum.mockResolvedValue(['data:image/webp;base64,AVAILABLE']);
    await act(async () => result.current.showPhoto(3));

    // Then si può vedere la quarta foto senza riaprire il visualizzatore
    expect(result.current.photos[3].src).toBe(
      'data:image/webp;base64,AVAILABLE',
    );
  });

  it('non provoca doppio render all arrivo di nuovi messaggi senza album in cache e non alloca nuovi array photos a lightbox chiuso', async () => {
    // Given: un harness tracciato da React Profiler per verificare l assenza di doppi render
    const onRender = vi.fn();
    const onPhotos = vi.fn();

    const RenderCountHarness = ({
      allMessages,
      visibleMessages,
    }: {
      allMessages: readonly { album?: { id: string; count: number } }[];
      visibleMessages: readonly { album?: { id: string; count: number } }[];
    }) => {
      const { albums, photos, rememberAlbum } = useAlbumLightbox(
        allMessages,
        visibleMessages,
        bobId,
      );
      onPhotos(photos);
      const cacheAlbum = () =>
        rememberAlbum('album-old', ['data:image/webp;base64,OLD']);
      return (
        <div>
          <span data-testid="cached-albums">{Object.keys(albums).length}</span>
          <button type="button" onClick={cacheAlbum}>
            Cache album
          </button>
        </div>
      );
    };

    const msg1 = { album: { id: 'album-old', count: 1 } };
    const msg2 = {};
    const msg3 = {};
    const msg4 = {};

    const { rerender } = render(
      <Profiler id="lightbox-test" onRender={onRender}>
        <RenderCountHarness
          allMessages={[msg1, msg2]}
          visibleMessages={[msg1, msg2]}
        />
      </Profiler>,
    );
    const firstPhotosRef = onPhotos.mock.calls.at(-1)?.[0];
    onRender.mockClear();

    // When: arrivano due nuovi messaggi testuali (nuovo array visibleMessages) senza album in cache
    rerender(
      <Profiler id="lightbox-test" onRender={onRender}>
        <RenderCountHarness
          allMessages={[msg1, msg2, msg3]}
          visibleMessages={[msg1, msg2, msg3]}
        />
      </Profiler>,
    );
    rerender(
      <Profiler id="lightbox-test" onRender={onRender}>
        <RenderCountHarness
          allMessages={[msg1, msg2, msg3, msg4]}
          visibleMessages={[msg1, msg2, msg3, msg4]}
        />
      </Profiler>,
    );

    // Then: esattamente 1 render per ciascun rerender (nessun doppio render da setTrackedVisibleMessages) e stesso riferimento photos vuoto
    expect(onRender).toHaveBeenCalledTimes(2);
    expect(onPhotos.mock.calls.at(-1)?.[0]).toBe(firstPhotosRef);
    expect(onPhotos.mock.calls.at(-1)?.[0]).toEqual([]);

    // When: un album viene caricato in cache e poi esce dalla finestra visibile a lightbox chiuso
    fireEvent.click(screen.getByRole('button', { name: 'Cache album' }));
    expect(screen.getByTestId('cached-albums').textContent).toBe('1');
    rerender(
      <Profiler id="lightbox-test" onRender={onRender}>
        <RenderCountHarness
          allMessages={[msg1, msg2, msg3, msg4]}
          visibleMessages={[msg2, msg3, msg4]}
        />
      </Profiler>,
    );

    // Then: l'album uscito dalla finestra viene comunque rimosso dalla cache
    await waitFor(() => {
      expect(screen.getByTestId('cached-albums').textContent).toBe('0');
    });
  });

  it('non annulla il caricamento dell album target quando un album vicino precaricato si risolve prima', async () => {
    // Given: due album non ancora in cache (album-1 vicino veloce, album-2 target lento)
    const allMessages = [
      { album: { id: 'album-1', count: 1 } },
      { album: { id: 'album-2', count: 1 } },
    ];
    const resolvers = new Map<string, (images: string[]) => void>();
    loadAlbum.mockImplementation(
      (_identity: unknown, _scope: unknown, id: string) =>
        new Promise<string[]>(resolve => {
          resolvers.set(id, resolve);
        }),
    );

    const TargetHarness = () => {
      const {
        albums,
        closePhoto,
        openPhoto,
        photos,
        selectedIndex,
        showPhoto,
      } = useAlbumLightbox(allMessages, [], bobId);
      const openTarget = () => openPhoto('album-2', 0);
      return (
        <div>
          <span data-testid="has-target">
            {albums['album-2'] ? 'loaded' : 'pending'}
          </span>
          <span data-testid="has-neighbor">
            {albums['album-1'] ? 'loaded' : 'pending'}
          </span>
          <button type="button" onClick={openTarget}>
            Apri target
          </button>
          <PhotoViewer
            photos={photos}
            index={selectedIndex === -1 ? undefined : selectedIndex}
            onIndexChange={showPhoto}
            onClose={closePhoto}
          />
        </div>
      );
    };

    render(<TargetHarness />);

    // When: apre il lightbox su album-2 (avvia il caricamento di album-1 e album-2 in parallelo)
    fireEvent.click(screen.getByRole('button', { name: 'Apri target' }));
    await waitFor(() => {
      expect(resolvers.has('album-1')).toBe(true);
      expect(resolvers.has('album-2')).toBe(true);
    });

    // When: il vicino album-1 risolve per PRIMO (aggiorna albums e rilancia useEffect)
    resolvers.get('album-1')?.(['data:image/webp;base64,NEIGHBOR']);
    await waitFor(() => {
      expect(screen.getByTestId('has-neighbor').textContent).toBe('loaded');
    });

    // When: il target album-2 risolve per SECONDO
    resolvers.get('album-2')?.(['data:image/webp;base64,TARGET']);

    // Then: album-2 committa correttamente senza essere stato cancellato dal rerender di albums e senza duplicare loadAlbum
    await waitFor(() => {
      expect(screen.getByTestId('has-target').textContent).toBe('loaded');
    });
    expect(loadAlbum).toHaveBeenCalledTimes(2);
  });

  it('scarta caricamenti risolti nello stesso tick di closePhoto e resetta selezione/stato al cambio scopeId', async () => {
    // Given: un harness parametrizzato su scopeId con un loadAlbum pendente controllato manualmente
    const resolvers = new Map<string, (images: string[]) => void>();
    loadAlbum.mockImplementation(
      (_identity: unknown, scope: unknown, id: string) =>
        new Promise<string[]>(resolve => {
          resolvers.set(`${String(scope)}:${id}`, resolve);
        }),
    );

    const ScopeHarness = ({
      scopeId,
      allMessages,
      visibleMessages,
    }: {
      scopeId: typeof bobId;
      allMessages: readonly { album?: { id: string; count: number } }[];
      visibleMessages: readonly { album?: { id: string; count: number } }[];
    }) => {
      const {
        albums,
        closePhoto,
        openPhoto,
        photos,
        selectedIndex,
        showPhoto,
      } = useAlbumLightbox(allMessages, visibleMessages, scopeId);
      const openOffWindow = () => openPhoto('album-old', 0);
      return (
        <div>
          <span data-testid="loaded-keys">{Object.keys(albums).join(',')}</span>
          <span data-testid="selected-index">{selectedIndex}</span>
          <button type="button" onClick={openOffWindow}>
            Apri fuori finestra
          </button>
          <PhotoViewer
            photos={photos}
            index={selectedIndex === -1 ? undefined : selectedIndex}
            onIndexChange={showPhoto}
            onClose={closePhoto}
          />
        </div>
      );
    };

    const bobMessages = [{ album: { id: 'album-old', count: 1 } }];
    const { rerender } = render(
      <ScopeHarness
        scopeId={bobId}
        allMessages={bobMessages}
        visibleMessages={[]}
      />,
    );

    // When: apre il lightbox su album-old, poi chiama closePhoto e risolve subito loadAlbum prima che gli effect girino
    fireEvent.click(
      screen.getByRole('button', { name: 'Apri fuori finestra' }),
    );
    await waitFor(() => {
      expect(resolvers.has(`${bobId}:album-old`)).toBe(true);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi' }));
    resolvers.get(`${bobId}:album-old`)?.(['data:image/webp;base64,STALE']);
    await Promise.resolve();
    await Promise.resolve();

    // Then la chiusura impedisce di salvare in cache l'Album fuori finestra
    expect(screen.getByTestId('loaded-keys').textContent).toBe('');
    expect(screen.getByTestId('selected-index').textContent).toBe('-1');

    // When: riapre il lightbox su Bob e cambia scopeId verso Carol prima che loadAlbum risolva
    resolvers.clear();
    fireEvent.click(
      screen.getByRole('button', { name: 'Apri fuori finestra' }),
    );
    await waitFor(() => {
      expect(resolvers.has(`${bobId}:album-old`)).toBe(true);
    });
    expect(screen.getByTestId('selected-index').textContent).toBe('0');

    rerender(
      <ScopeHarness
        scopeId={carolId}
        allMessages={[{ album: { id: 'album-carol', count: 1 } }]}
        visibleMessages={[]}
      />,
    );
    resolvers.get(`${bobId}:album-old`)?.(['data:image/webp;base64,OLD_SCOPE']);
    await Promise.resolve();
    await Promise.resolve();

    // Then: la selezione viene resettata al cambio chat e l'album del vecchio scope non contamina la nuova chat
    expect(screen.getByTestId('selected-index').textContent).toBe('-1');
    expect(screen.getByTestId('loaded-keys').textContent).toBe('');
  });
});

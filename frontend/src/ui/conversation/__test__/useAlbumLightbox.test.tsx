import { Profiler } from 'react';
import {
  cleanup,
  fireEvent,
  render,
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
});

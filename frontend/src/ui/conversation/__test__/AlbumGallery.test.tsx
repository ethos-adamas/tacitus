import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, expect, it, vi } from 'vitest';
import { dispositivoCollegatoAggiunto } from '../../../application/store/dispositiviSlice';
import { assetSincronizzato } from '../../../application/store/eventi';
import { createTestStore } from '../../../application/store/store';
import { parseTacitusId } from '../../../domain/tacitusId';
import { registerAssetSyncRequester } from '../../../infrastructure/media/assetSyncBridge';
import { AlbumGallery } from '../Album';

const { loadAlbum } = vi.hoisted(() => ({ loadAlbum: vi.fn() }));
vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  loadAlbum,
}));
vi.mock('../../../infrastructure/identity/identitaLocaleCorrente', () => ({
  leggiIdentitaLocale: vi.fn(() => ({ provider: 'browser' })),
}));

afterEach(() => {
  cleanup();
  loadAlbum.mockReset();
  registerAssetSyncRequester(undefined);
});

const tacitusId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const onLoaded = vi.fn();
const onOpen = vi.fn();

afterEach(() => {
  onLoaded.mockReset();
  onOpen.mockReset();
});

it('apre la foto scelta senza un link di download implicito', async () => {
  // Given
  loadAlbum.mockResolvedValue([
    'data:image/webp;base64,AAAA',
    'data:image/webp;base64,BBBB',
  ]);
  render(
    <AlbumGallery
      tacitusId={tacitusId}
      id="album-1"
      onLoaded={onLoaded}
      onOpen={onOpen}
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Apri foto 2' })).toBeDefined(),
  );

  // When
  fireEvent.click(screen.getByRole('button', { name: 'Apri foto 2' }));

  // Then
  expect(screen.queryByRole('link')).toBeNull();
  expect(onLoaded).toHaveBeenCalledWith('album-1', [
    'data:image/webp;base64,AAAA',
    'data:image/webp;base64,BBBB',
  ]);
  expect(onOpen).toHaveBeenCalledWith('album-1', 1);
});

it('ignora il risultato di un Album precedente quando cambia Contatto', async () => {
  // Given
  let resolveFirst: ((value: string[]) => void) | undefined;
  let resolveSecond: ((value: string[]) => void) | undefined;
  loadAlbum
    .mockImplementationOnce(
      () => new Promise(resolve => (resolveFirst = resolve)),
    )
    .mockImplementationOnce(
      () => new Promise(resolve => (resolveSecond = resolve)),
    );
  const { rerender } = render(
    <AlbumGallery
      tacitusId={tacitusId}
      id="album-1"
      onLoaded={onLoaded}
      onOpen={onOpen}
    />,
  );

  // When
  rerender(
    <AlbumGallery
      tacitusId={tacitusId}
      id="album-2"
      onLoaded={onLoaded}
      onOpen={onOpen}
    />,
  );
  await waitFor(() => expect(loadAlbum).toHaveBeenCalledTimes(2));
  resolveFirst?.(['data:image/webp;base64,old']);
  resolveSecond?.(['data:image/webp;base64,new']);

  // Then
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Apri foto 1' })).toBeDefined(),
  );
  expect(onLoaded).toHaveBeenCalledTimes(1);
  expect(onLoaded).toHaveBeenCalledWith('album-2', [
    'data:image/webp;base64,new',
  ]);
  expect(screen.queryByText('Foto non disponibili.')).toBeNull();
});

it('mostra un errore esplicito se il contenuto non è disponibile', async () => {
  // Given
  loadAlbum.mockRejectedValue(new Error('offline'));
  render(
    <AlbumGallery
      tacitusId={tacitusId}
      id="album-1"
      onLoaded={onLoaded}
      onOpen={onOpen}
    />,
  );

  // When / Then
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Foto non disponibili.',
  );
});

it('richiede l album mancante ai dispositivi collegati, mostra Sincronizzazione foto… e ricarica automaticamente su assetSincronizzato', async () => {
  // Given: 2 dispositivi collegati, requester registrato e album inizialmente mancante su questo dispositivo
  const store = createTestStore();
  store.dispatch(
    dispositivoCollegatoAggiunto({
      deviceId: 'dev-1',
      label: 'Principale',
      devicePublicKey: 'pk-1',
      epoch: 1,
      online: true,
    }),
  );
  store.dispatch(
    dispositivoCollegatoAggiunto({
      deviceId: 'dev-2',
      label: 'Secondario',
      devicePublicKey: 'pk-2',
      epoch: 1,
      online: true,
    }),
  );
  const requestAsset = vi.fn(async () => true);
  let inFlight = true;
  registerAssetSyncRequester({
    requestAsset,
    announceLocalAsset: vi.fn(async () => undefined),
    isAssetSyncInFlight: () => inFlight,
  });
  loadAlbum
    .mockRejectedValueOnce(
      new Error('Foto non disponibili su questo dispositivo.'),
    )
    .mockResolvedValueOnce(['data:image/webp;base64,SYNCED']);

  // When: renderizza AlbumGallery dentro Provider
  render(
    <Provider store={store}>
      <AlbumGallery
        tacitusId={tacitusId}
        id="album-sync-1"
        onLoaded={onLoaded}
        onOpen={onOpen}
      />
    </Provider>,
  );

  // Then: richiede l'asset una volta e mostra lo stato Sincronizzazione foto…
  expect((await screen.findByRole('status')).textContent).toBe(
    'Sincronizzazione foto…',
  );
  expect(requestAsset).toHaveBeenCalledTimes(1);
  expect(requestAsset).toHaveBeenCalledWith('album', tacitusId, 'album-sync-1');
  expect(screen.queryByRole('alert')).toBeNull();

  // When: arriva l'evento assetSincronizzato che incrementa assetSyncRevision
  inFlight = false;
  act(() => {
    store.dispatch(
      assetSincronizzato({
        assetKind: 'album',
        scopeId: tacitusId,
        assetId: 'album-sync-1',
      }),
    );
  });

  // Then: ricarica automaticamente l'album e renderizza la foto reale
  expect(
    await screen.findByRole('button', { name: 'Apri foto 1' }),
  ).toBeDefined();
  expect(screen.queryByRole('status')).toBeNull();
  expect(onLoaded).toHaveBeenCalledWith('album-sync-1', [
    'data:image/webp;base64,SYNCED',
  ]);
});

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dispositivoCollegatoAggiunto } from '../../../application/store/dispositiviSlice';
import { assetSincronizzato } from '../../../application/store/eventi';
import { createTestStore } from '../../../application/store/store';
import type { AllegatoFile } from '../../../domain/messaggi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { registerAssetSyncRequester } from '../../../infrastructure/media/assetSyncBridge';
import { FileAttachmentCard } from '../FileAttachment';

const { loadFile } = vi.hoisted(() => ({ loadFile: vi.fn() }));
vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  loadFile,
}));
vi.mock('../../../infrastructure/identity/identitaLocaleCorrente', () => ({
  leggiIdentitaLocale: vi.fn(() => ({ provider: 'browser' })),
}));

const tacitusId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const sampleFile: AllegatoFile = {
  id: 'file-sync-1',
  name: 'report.pdf',
  mimeType: 'application/pdf',
  size: 2048,
};

describe('FileAttachmentCard', () => {
  afterEach(() => {
    cleanup();
    loadFile.mockReset();
    registerAssetSyncRequester(undefined);
    vi.restoreAllMocks();
  });

  it('mostra il video nella bolla e rilascia la sorgente uscendo dalla finestra', async () => {
    // Given
    const video = { ...sampleFile, name: 'clip.mp4', mimeType: 'video/mp4' };
    const create = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:clip');
    const revoke = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {});
    loadFile.mockResolvedValueOnce({ ...video, bytes: new Uint8Array([1, 2]) });
    const { container, unmount } = render(
      <FileAttachmentCard file={video} scopeId={tacitusId} />,
    );
    // When
    expect(
      await screen.findByRole('button', { name: 'Riproduci video' }),
    ).toBeDefined();
    await waitFor(() =>
      expect(container.querySelector('video')?.src).toBe('blob:clip#t=0.001'),
    );
    expect(container.querySelector('video')?.playsInline).toBe(true);
    expect(loadFile).toHaveBeenCalledTimes(1);
    unmount();
    // Then
    expect(create).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith('blob:clip');
  });
  it('riconosce adesivi e GIF senza caricare anteprime da URL esterni', async () => {
    // Given
    // GIF animata di 2×2 pixel, due fotogrammi.
    const bytes = Uint8Array.from(
      atob(
        'R0lGODlhAgACAPAAAAAAAP///yH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAgACAAAIBgABCAQQEAAh+QQACgAAACwAAAAAAgACAIAAAAD///8IBgADCAwQEAA7',
      ),
      c => c.charCodeAt(0),
    );
    const gif = {
      ...sampleFile,
      name: 'ciao.gif',
      mimeType: 'image/gif',
      size: bytes.length,
    };
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:gif');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    loadFile.mockResolvedValueOnce({ ...gif, bytes });
    // When
    render(<FileAttachmentCard file={gif} scopeId={tacitusId} />);
    // Then
    expect(
      (await screen.findByRole('img', { name: 'GIF' })).getAttribute('src'),
    ).toBe('blob:gif');
    expect(screen.queryByRole('button', { name: /Scarica/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Scarica/ })).toBeNull();
  });

  it('mostra errore esplicito se il file non è disponibile su dispositivo singolo', async () => {
    // Given
    loadFile.mockRejectedValueOnce(new Error('missing'));
    render(<FileAttachmentCard scopeId={tacitusId} file={sampleFile} />);

    // When
    fireEvent.click(screen.getByRole('button', { name: 'Scarica report.pdf' }));

    // Then
    expect((await screen.findByRole('alert')).textContent).toBe(
      'File non disponibile.',
    );
  });

  it('richiede il file mancante ai dispositivi collegati, mostra Sincronizzazione file… e scarica automaticamente su assetSincronizzato', async () => {
    // Given: 2 dispositivi collegati, file assente al primo tentativo poi disponibile dopo sync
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

    let inFlight = false;
    const requestAsset = vi.fn(async () => {
      inFlight = true;
      return true;
    });
    registerAssetSyncRequester({
      requestAsset,
      announceLocalAsset: vi.fn(async () => true),
      isAssetSyncInFlight: () => inFlight,
    });

    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:file-synced');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    loadFile
      .mockRejectedValueOnce(
        new Error('File non disponibile su questo dispositivo.'),
      )
      .mockResolvedValueOnce({
        name: 'report.pdf',
        mimeType: 'application/pdf',
        bytes: new Uint8Array([1, 2, 3]),
      });

    render(
      <Provider store={store}>
        <FileAttachmentCard scopeId={tacitusId} file={sampleFile} />
      </Provider>,
    );

    // When: l'utente clicca Scarica
    fireEvent.click(screen.getByRole('button', { name: 'Scarica report.pdf' }));

    // Then: richiede l'asset una volta e mostra Sincronizzazione file…
    expect((await screen.findByRole('status')).textContent).toBe(
      'Sincronizzazione file…',
    );
    expect(requestAsset).toHaveBeenCalledTimes(1);
    expect(requestAsset).toHaveBeenCalledWith('file', tacitusId, 'file-sync-1');
    expect(screen.queryByRole('alert')).toBeNull();

    // When: arriva assetSincronizzato dal dispositivo gemello
    inFlight = false;
    act(() => {
      store.dispatch(
        assetSincronizzato({
          assetKind: 'file',
          scopeId: tacitusId,
          assetId: 'file-sync-1',
        }),
      );
    });

    // Then: ricarica automaticamente il file e avvia il download senza errori
    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

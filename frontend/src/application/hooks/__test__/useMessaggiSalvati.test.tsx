import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import type { BrowserIdentity } from '../../../infrastructure/identity/identityProvider';
import { registerAssetSyncRequester } from '../../../infrastructure/media/assetSyncBridge';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import { createTestStore } from '../../store/store';
import { useMessaggiSalvati } from '../useMessaggiSalvati';

const {
  prepareImagesMock,
  prepareSavedVoiceMessageMock,
  salvaFileLocaleMock,
  saveAlbumMock,
} = vi.hoisted(() => ({
  prepareImagesMock: vi.fn(async () => ['data:image/webp;base64,AAA']),
  prepareSavedVoiceMessageMock: vi.fn(async () => ({
    blobId: 'saved_voice_blob_0123456789abcde',
    key: 'A'.repeat(43),
    iv: 'B'.repeat(16),
    sha256: 'C'.repeat(43),
    mimeType: 'audio/webm;codecs=opus',
    durationMs: 1_900,
    sizeBytes: 2_048,
    waveform: [20, 60, 90, 40],
  })),
  salvaFileLocaleMock: vi.fn(async () => ({
    id: 'file-1',
    name: 'note.pdf',
    mimeType: 'application/pdf',
    size: 128,
  })),
  saveAlbumMock: vi.fn(async () => undefined),
}));

vi.mock('../../../infrastructure/album/album', async () => {
  const actual = await vi.importActual<
    typeof import('../../../infrastructure/album/album')
  >('../../../infrastructure/album/album');
  return { ...actual, prepareImages: prepareImagesMock };
});

vi.mock('../../../infrastructure/persistence/localPersistence', async () => {
  const actual = await vi.importActual<
    typeof import('../../../infrastructure/persistence/localPersistence')
  >('../../../infrastructure/persistence/localPersistence');
  return { ...actual, saveAlbum: saveAlbumMock };
});

vi.mock('../../files/trasferimentiFile', async () => {
  const actual = await vi.importActual<
    typeof import('../../files/trasferimentiFile')
  >('../../files/trasferimentiFile');
  return { ...actual, salvaFileLocale: salvaFileLocaleMock };
});

vi.mock('../../media/voiceMessaging', async () => {
  const actual = await vi.importActual<
    typeof import('../../media/voiceMessaging')
  >('../../media/voiceMessaging');
  return { ...actual, prepareSavedVoiceMessage: prepareSavedVoiceMessageMock };
});

const ALICE_ID = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');

vi.mock('../../../infrastructure/identity/identitaLocaleCorrente', () => ({
  leggiIdentitaLocale: () =>
    ({ tacitusId: ALICE_ID, nickname: 'alice' }) as BrowserIdentity,
}));

const setup = () => {
  const store = createTestStore();
  store.dispatch(
    identitaLocaleDisponibile({ nickname: 'alice', tacitusId: ALICE_ID }),
  );
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
  return { store, wrapper };
};

describe('useMessaggiSalvati', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    registerAssetSyncRequester(undefined);
    vi.restoreAllMocks();
  });

  it('invia testo con risposta, applica/rimuove reazioni e salva album e file localmente', async () => {
    // Given
    const { store, wrapper } = setup();
    const { result } = renderHook(() => useMessaggiSalvati(), { wrapper });

    // When: aggiorna bozza, imposta risposta e invia testo
    act(() => {
      result.current.aggiornaBozza('  Appunto importante  ');
      result.current.impostaRisposta({
        messageId: 'm0',
        senderId: ALICE_ID,
        excerpt: 'Precedente',
      });
    });
    act(() => {
      result.current.inviaTesto();
    });

    // Then: messaggio salvato con testo trimmato, risposta allegata e bozza azzerata
    expect(result.current.messaggi).toHaveLength(1);
    const savedText = result.current.messaggi[0];
    expect(savedText.testo).toBe('Appunto importante');
    expect(savedText.rispostaA?.messageId).toBe('m0');
    expect(store.getState().messaggiSalvati.dati.bozza).toBe('');

    // When: aggiunge e poi rimuove una reazione
    act(() => {
      result.current.reagisci(savedText.id, '🔥');
    });
    expect(result.current.messaggi[0].reazioni?.[ALICE_ID]).toBe('🔥');
    act(() => {
      result.current.reagisci(savedText.id, null);
    });
    expect(result.current.messaggi[0].reazioni?.[ALICE_ID]).toBeUndefined();

    // When: salva foto e file
    const photo = new File(['img'], 'foto.png', { type: 'image/png' });
    const doc = new File(['pdf'], 'note.pdf', { type: 'application/pdf' });
    act(() => {
      result.current.salvaFoto([photo]);
      result.current.salvaFile(doc);
    });

    // Then: salva album e file nello store
    await waitFor(() => {
      expect(result.current.messaggi).toHaveLength(3);
    });
    expect(prepareImagesMock).toHaveBeenCalledWith([photo]);
    expect(saveAlbumMock).toHaveBeenCalledTimes(1);
    expect(salvaFileLocaleMock).toHaveBeenCalledWith(ALICE_ID, doc);
    expect(result.current.messaggi.some(m => m.album?.count === 1)).toBe(true);
    expect(result.current.messaggi.some(m => m.file?.id === 'file-1')).toBe(
      true,
    );
  });

  it('espone gli errori allegato nello slice feedback', async () => {
    // Given
    prepareImagesMock.mockRejectedValueOnce(new Error('Formato non valido'));
    const { store, wrapper } = setup();
    const { result } = renderHook(() => useMessaggiSalvati(), { wrapper });

    // When
    act(() => {
      result.current.salvaFoto([
        new File(['bad'], 'bad.gif', { type: 'image/gif' }),
      ]);
    });

    // Then
    await waitFor(() => {
      expect(store.getState().feedback.errore).toBe('Formato non valido');
    });
  });

  it('aggiungiMessaggioVocale prepara il vocale (anche offline) e lo aggiunge a Messaggi salvati', async () => {
    // Given
    const { wrapper } = setup();
    const { result } = renderHook(() => useMessaggiSalvati(), { wrapper });
    const clip = {
      bytes: new Uint8Array([5, 6, 7, 8]),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 1_900,
      waveform: [20, 60, 90, 40],
    };

    // When
    await act(async () => {
      await result.current.aggiungiMessaggioVocale(clip);
    });

    // Then
    expect(prepareSavedVoiceMessageMock).toHaveBeenCalledTimes(1);
    expect(result.current.messaggi).toHaveLength(1);
    expect(result.current.messaggi[0]).toMatchObject({
      direzione: 'inviato',
      testo: '',
      vocale: expect.objectContaining({
        blobId: 'saved_voice_blob_0123456789abcde',
        durationMs: 1_900,
      }),
    });
  });

  it('annuncia album, file e vocali salvati al ponte assetSyncBridge per la sincronizzazione multi-dispositivo', async () => {
    // Given
    const announceLocalAsset = vi.fn(async () => undefined);
    registerAssetSyncRequester({
      requestAsset: vi.fn(async () => false),
      announceLocalAsset,
      isAssetSyncInFlight: () => false,
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => useMessaggiSalvati(), { wrapper });

    // When
    act(() => {
      result.current.salvaFoto([
        new File(['img'], 'foto.png', { type: 'image/png' }),
      ]);
      result.current.salvaFile(
        new File(['pdf'], 'note.pdf', { type: 'application/pdf' }),
      );
    });
    await act(async () => {
      await result.current.aggiungiMessaggioVocale({
        bytes: new Uint8Array([1, 2, 3, 4]),
        mimeType: 'audio/webm;codecs=opus',
        durationMs: 1_200,
        waveform: [10, 50, 90],
      });
    });

    // Then
    await waitFor(() => {
      expect(announceLocalAsset).toHaveBeenCalledTimes(3);
    });
    expect(announceLocalAsset).toHaveBeenCalledWith(
      'album',
      ALICE_ID,
      expect.any(String),
    );
    expect(announceLocalAsset).toHaveBeenCalledWith('file', ALICE_ID, 'file-1');
    expect(announceLocalAsset).toHaveBeenCalledWith(
      'voice',
      ALICE_ID,
      'saved_voice_blob_0123456789abcde',
    );
  });
});

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dispositivoCollegatoAggiunto } from '../../../application/store/dispositiviSlice';
import ApplicationView from '../../ApplicationView';
import * as voiceMessaging from '../../../application/media/voiceMessaging';
import * as currentIdentity from '../../../infrastructure/identity/identitaLocaleCorrente';
import { conversazioneSelezionata } from '../../../application/store/conversazioniSlice';
import { contattoAssociato } from '../../../application/store/eventi';
import {
  identitaLocaleDisponibile,
  identitaLocaleBloccata,
} from '../../../application/store/identitaLocaleSlice';
import { parseTacitusId } from '../../../domain/tacitusId';
import { parsePersistedState } from '../../../infrastructure/persistence/snapshotCodec';
import { buildPersistedState } from '../../../application/listeners/persistenzaListeners';
import {
  assetSincronizzato,
  messaggioRicevuto,
} from '../../../application/store/eventi';
import { createTestStore } from '../../../application/store/store';
import type { MessaggioVocale } from '../../../domain/messaggi';
import { registerAssetSyncRequester } from '../../../infrastructure/media/assetSyncBridge';
import { pauseAllVoicePlayers } from '../../../infrastructure/media/voicePlaybackCoordinator';
import { VoiceMessagePlayer, VoicePlaybackHost } from '../VoiceMessagePlayer';

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;

  constructor(
    type: string,
    init: MouseEventInit & {
      pointerId?: number;
      pointerType?: string;
      isPrimary?: boolean;
    } = {},
  ) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? 'mouse';
    this.isPrimary = init.isPrimary ?? true;
  }
}

const createSampleVocale = (
  blobId = 'voice_blob_id_00000000000001',
): MessaggioVocale => ({
  blobId,
  key: 'a'.repeat(43),
  iv: 'b'.repeat(16),
  sha256: 'c'.repeat(43),
  mimeType: 'audio/webm;codecs=opus',
  durationMs: 20_000,
  sizeBytes: 4_096,
  waveform: [10, 30, 50, 70, 90, 60, 40, 20],
});

const stubAudioPlayback = (
  audio: HTMLAudioElement,
  options?: { readyOnPlay?: boolean },
) => {
  const readyOnPlay = options?.readyOnPlay ?? true;
  let paused = true;
  let ended = false;
  let readyState = 0;
  let duration = Number.NaN;
  let currentTime = 0;
  let playbackRate = 1;
  let mediaError: MediaError | null = null;
  const currentTimeSetterSpy = vi.fn((value: number) => {
    currentTime = value;
  });

  Object.defineProperty(audio, 'paused', {
    configurable: true,
    get: () => paused,
  });
  Object.defineProperty(audio, 'ended', {
    configurable: true,
    get: () => ended,
  });
  Object.defineProperty(audio, 'readyState', {
    configurable: true,
    get: () => readyState,
  });
  Object.defineProperty(audio, 'duration', {
    configurable: true,
    get: () => duration,
  });
  Object.defineProperty(audio, 'error', {
    configurable: true,
    get: () => mediaError,
  });
  Object.defineProperty(audio, 'currentTime', {
    configurable: true,
    get: () => currentTime,
    set: (value: number) => {
      currentTimeSetterSpy(value);
    },
  });
  Object.defineProperty(audio, 'playbackRate', {
    configurable: true,
    get: () => playbackRate,
    set: (value: number) => {
      playbackRate = value;
    },
  });
  const loadSpy = vi.spyOn(audio, 'load').mockImplementation(() => {
    paused = true;
    ended = false;
    mediaError = null;
    readyState = 0;
    currentTime = 0;
    playbackRate = 1;
  });
  const playSpy = vi.spyOn(audio, 'play').mockImplementation(async () => {
    paused = false;
    ended = false;
    if (readyOnPlay) {
      readyState = 4;
    }
  });
  const pauseSpy = vi.spyOn(audio, 'pause').mockImplementation(() => {
    if (!paused) {
      paused = true;
      fireEvent(audio, new Event('pause'));
    }
  });
  return {
    playSpy,
    pauseSpy,
    loadSpy,
    currentTimeSetterSpy,
    getCurrentTime: () => currentTime,
    getPlaybackRate: () => playbackRate,
    setDuration: (value: number) => {
      duration = value;
    },
    setReadyState: (value: number) => {
      readyState = value;
    },
    setMediaError: (error: MediaError | null) => {
      mediaError = error;
    },
    triggerEnded: () => {
      paused = true;
      ended = true;
      fireEvent(audio, new Event('ended'));
    },
  };
};

describe('VoiceMessagePlayer', () => {
  beforeEach(() => {
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    vi.spyOn(URL, 'createObjectURL').mockImplementation(
      () => `blob:tacitus-voice-${Math.random().toString(36).slice(2)}`,
    );
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });

  afterEach(() => {
    pauseAllVoicePlayers();
    registerAssetSyncRequester(undefined);
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rilascia il lettore globale quando si blocca l’app e non avvia il vocale della nuova conversazione', async () => {
    // Given
    const store = createTestStore();
    const identita = {
      tacitusId: parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB'),
      nickname: 'Ada',
    };
    const first = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const second = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(
      () => undefined,
    );
    vi.spyOn(currentIdentity, 'leggiIdentitaLocale').mockReturnValue(
      identita as ReturnType<typeof currentIdentity.leggiIdentitaLocale>,
    );
    const loader = vi
      .spyOn(voiceMessaging, 'loadAndDecryptVoiceMessage')
      .mockResolvedValue(new Uint8Array([5, 6, 7]));
    store.dispatch(
      identitaLocaleDisponibile({ ...identita, appLockAttivo: true }),
    );
    for (const id of [first, second]) {
      store.dispatch(
        contattoAssociato({
          tacitusId: id,
          nickname: id === first ? 'Bob' : 'Eva',
          online: false,
        }),
      );
      store.dispatch(
        messaggioRicevuto({
          tacitusId: id,
          messaggio: {
            id: 'voce-' + id,
            creatoIl: 1000,
            direzione: 'ricevuto',
            testo: '',
            vocale: createSampleVocale('blob-' + id),
          },
        }),
      );
    }
    store.dispatch(conversazioneSelezionata(first));
    const { container } = render(
      <Provider store={store}>
        <ApplicationView />
      </Provider>,
    );

    // When
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });
    act(() => {
      store.dispatch(conversazioneSelezionata(second));
    });

    // Then
    const audio = container.querySelector('audio[src]')!;
    const src = audio.getAttribute('src');
    expect(play).toHaveBeenCalledOnce();
    expect(loader).toHaveBeenCalledOnce();
    expect(
      screen.getByRole('region', { name: 'Lettore vocale' }),
    ).toBeDefined();
    expect(screen.getByLabelText('Vocale non ascoltato')).toBeDefined();
    expect(
      store.getState().conversazioni.perContatto[first].messaggi[0]
        .vocaleAscoltato,
    ).toBe(true);
    expect(
      store.getState().conversazioni.perContatto[second].messaggi[0]
        .vocaleAscoltato,
    ).toBeUndefined();

    // When
    act(() => {
      store.dispatch(identitaLocaleBloccata({ identita, autoLockMinutes: 0 }));
    });

    // Then
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(src);
    expect(audio.hasAttribute('src')).toBe(false);
    expect(screen.queryByRole('region', { name: 'Lettore vocale' })).toBeNull();
  });

  it('mantiene lo stesso audio passando a un’altra chat e libera il blob alla chiusura del lettore', async () => {
    // Given
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(
      () => undefined,
    );
    const loadAudioBytes = vi.fn().mockResolvedValue(new Uint8Array([5, 6, 7]));
    const chat = (id: string) => (
      <VoicePlaybackHost>
        <VoiceMessagePlayer
          key={id}
          scopeId={id}
          messageId={id}
          direction="ricevuto"
          vocale={createSampleVocale(id)}
          loadAudioBytes={loadAudioBytes}
        />
      </VoicePlaybackHost>
    );
    const { container, rerender } = render(chat('uno'));
    expect(play).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });
    const first = container.querySelector('audio[src]')!;
    const source = first.getAttribute('src');
    const miniPlayer = screen.getByRole('region', { name: 'Lettore vocale' });

    // When
    rerender(chat('due'));

    // Then
    expect(screen.getByRole('region', { name: 'Lettore vocale' })).toBe(
      miniPlayer,
    );
    expect(container.querySelector('audio[src]')).toBe(first);
    expect(play).toHaveBeenCalledTimes(1);
    expect(loadAudioBytes).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();

    // When
    fireEvent.click(
      screen.getByRole('button', { name: 'Chiudi lettore vocale' }),
    );

    // Then
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(source);
    expect(container.querySelector('audio[src]')).toBeNull();
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('segna un vocale ricevuto come ascoltato soltanto quando parte e mantiene il dato nello snapshot', async () => {
    // Given
    const store = createTestStore();
    const scopeId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const vocale = createSampleVocale();
    const message = {
      id: 'voice-1',
      creatoIl: 1000,
      testo: '',
      direzione: 'ricevuto' as const,
      vocale,
    };
    store.dispatch(
      messaggioRicevuto({ tacitusId: scopeId, messaggio: message }),
    );
    const loadAudioBytes = vi
      .fn()
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValue(new Uint8Array([5, 6, 7]));
    const { container } = render(
      <Provider store={store}>
        <VoiceMessagePlayer
          scopeId={scopeId}
          messageId={message.id}
          vocale={vocale}
          direction="ricevuto"
          unheard
          loadAudioBytes={loadAudioBytes}
        />
      </Provider>,
    );
    stubAudioPlayback(container.querySelector('audio')!);

    // When
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    // Then
    expect(screen.getByLabelText('Vocale non ascoltato')).toBeDefined();
    expect(
      store.getState().conversazioni.perContatto[scopeId].messaggi[0]
        .vocaleAscoltato,
    ).toBeUndefined();

    // When
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Riprova a riprodurre il messaggio vocale',
        }),
      );
    });

    // Then
    expect(screen.queryByLabelText('Vocale non ascoltato')).toBeNull();
    const recovered = parsePersistedState(
      buildPersistedState(store.getState()),
    );
    expect(
      recovered.conversazioni.perContatto[scopeId].messaggi[0].vocaleAscoltato,
    ).toBe(true);
  });

  it('carica in modo lazy i byte audio al primo Play, crea ObjectURL e lo revoca allo smontaggio', async () => {
    // Given
    const vocale = createSampleVocale();
    const loadAudioBytes = vi
      .fn<(v: MessaggioVocale) => Promise<Uint8Array>>()
      .mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    const { container, unmount } = render(
      <VoiceMessagePlayer
        vocale={vocale}
        direction="ricevuto"
        loadAudioBytes={loadAudioBytes}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const { playSpy } = stubAudioPlayback(audio);

    // Then: nessun caricamento prima del clic su Play
    expect(loadAudioBytes).not.toHaveBeenCalled();
    expect(
      screen.getByRole('slider', { name: 'Posizione messaggio vocale' })
        .children,
    ).toHaveLength(vocale.waveform.length);
    expect(screen.getByText('0:00 / 0:20')).toBeDefined();

    // When: clicca Play
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    // Then
    expect(loadAudioBytes).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('button', { name: 'Metti in pausa messaggio vocale' }),
    ).toBeDefined();

    // When: smonta il componente
    const createdUrl = vi.mocked(URL.createObjectURL).mock.results[0]
      .value as string;
    unmount();

    // Then
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(createdUrl);
  });

  it('usa localBlobUrl senza invocare loadAudioBytes e cicla la velocità 1x -> 1.5x -> 2x -> 1x', async () => {
    // Given
    const vocale = createSampleVocale();
    const loadAudioBytes = vi.fn();
    const { container, unmount } = render(
      <VoiceMessagePlayer
        vocale={vocale}
        direction="inviato"
        localBlobUrl="blob:local-optimistic"
        loadAudioBytes={loadAudioBytes}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const { getPlaybackRate } = stubAudioPlayback(audio);
    const speedButton = screen.getByRole('button', {
      name: 'Velocità di riproduzione',
    });

    // When / Then: ciclo velocità
    expect(speedButton.textContent).toBe('1x');
    fireEvent.click(speedButton);
    expect(speedButton.textContent).toBe('1.5x');
    expect(getPlaybackRate()).toBe(1.5);
    fireEvent.click(speedButton);
    expect(speedButton.textContent).toBe('2x');
    expect(getPlaybackRate()).toBe(2);
    fireEvent.click(speedButton);
    expect(speedButton.textContent).toBe('1x');

    // When: avvia riproduzione con localBlobUrl
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    // Then
    expect(loadAudioBytes).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    unmount();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });

  it('supporta il seek sulla waveform sia da tastiera (±5s) sia via puntatore', async () => {
    // Given
    const vocale = createSampleVocale();
    const loadAudioBytes = vi
      .fn()
      .mockResolvedValue(new Uint8Array([9, 8, 7, 6]));
    const { container } = render(
      <VoiceMessagePlayer
        vocale={vocale}
        direction="ricevuto"
        loadAudioBytes={loadAudioBytes}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const { getCurrentTime } = stubAudioPlayback(audio);
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    const slider = screen.getByRole('slider', {
      name: 'Posizione messaggio vocale',
    });

    // When: ArrowRight +5s e ArrowLeft -5s
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(slider.getAttribute('aria-valuenow')).toBe('5000');
    expect(getCurrentTime()).toBe(5);

    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(slider.getAttribute('aria-valuenow')).toBe('10000');
    expect(getCurrentTime()).toBe(10);

    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(slider.getAttribute('aria-valuenow')).toBe('5000');

    // When: clic a metà waveform (50% di 20s = 10s)
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      width: 200,
      top: 0,
      bottom: 30,
      right: 300,
      height: 30,
      x: 100,
      y: 0,
      toJSON: () => undefined,
    });
    fireEvent.pointerDown(slider, { pointerId: 1, clientX: 200, button: 0 });
    fireEvent.pointerUp(slider, { pointerId: 1, clientX: 200, button: 0 });

    // Then
    expect(slider.getAttribute('aria-valuenow')).toBe('10000');
    expect(getCurrentTime()).toBe(10);
    expect(slider.querySelectorAll('[data-played="true"]').length).toBe(4);
  });

  it('mette in pausa automaticamente il primo player quando se ne avvia un secondo', async () => {
    // Given
    const loadAudioBytes = vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3]));
    const { container } = render(
      <div>
        <VoiceMessagePlayer
          vocale={createSampleVocale('voice_blob_id_00000000000001')}
          direction="ricevuto"
          loadAudioBytes={loadAudioBytes}
        />
        <VoiceMessagePlayer
          vocale={createSampleVocale('voice_blob_id_00000000000002')}
          direction="inviato"
          loadAudioBytes={loadAudioBytes}
        />
      </div>,
    );
    const audios = container.querySelectorAll('audio');
    const firstAudio = stubAudioPlayback(audios[0]);
    const secondAudio = stubAudioPlayback(audios[1]);
    const playButtons = screen.getAllByRole('button', {
      name: 'Riproduci messaggio vocale',
    });

    // When: avvia il primo, poi il secondo
    await act(async () => {
      fireEvent.click(playButtons[0]);
    });
    await act(async () => {
      fireEvent.click(playButtons[1]);
    });

    // Then
    expect(firstAudio.playSpy).toHaveBeenCalledTimes(1);
    expect(firstAudio.pauseSpy).toHaveBeenCalledTimes(1);
    expect(secondAudio.playSpy).toHaveBeenCalledTimes(1);
    expect(
      screen.getAllByRole('button', {
        name: 'Metti in pausa messaggio vocale',
      }),
    ).toHaveLength(1);
  });

  it('mostra un errore accessibile quando il vocale è scaduto o corrotto e permette il ritentativo', async () => {
    // Given
    const loadAudioBytes = vi
      .fn()
      .mockRejectedValueOnce(
        new Error('Messaggio vocale scaduto o non più disponibile.'),
      )
      .mockResolvedValueOnce(new Uint8Array([4, 5, 6]));
    const { container } = render(
      <VoiceMessagePlayer
        vocale={createSampleVocale()}
        direction="ricevuto"
        loadAudioBytes={loadAudioBytes}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    stubAudioPlayback(audio);

    // When: primo tentativo fallisce
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    // Then
    expect(screen.getByRole('alert').textContent).toBe(
      'Messaggio vocale scaduto o non più disponibile.',
    );

    // When: secondo tentativo riesce cliccando il pulsante di riprova
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Riprova a riprodurre il messaggio vocale',
        }),
      );
    });

    // Then
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Metti in pausa messaggio vocale' }),
    ).toBeDefined();

    // When: avanzamento timeupdate e fine riproduzione (ended)
    act(() => {
      audio.currentTime = 12;
      fireEvent(audio, new Event('timeupdate'));
    });
    expect(screen.getByText('0:12 / 0:20')).toBeDefined();

    act(() => {
      fireEvent(audio, new Event('ended'));
    });

    // Then: ritorna a stato iniziale pronto per riascolto
    expect(screen.getByText('0:00 / 0:20')).toBeDefined();
    expect(
      screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
    ).toBeDefined();
  });

  const linkedStore = () => {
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

    return store;
  };

  it('richiede il vocale mancante ai dispositivi collegati, mostra Sincronizzazione vocale… e avvia automaticamente la riproduzione su assetSincronizzato', async () => {
    // Given: 2 dispositivi collegati, vocale inizialmente 404/non disponibile poi disponibile dopo sync
    const store = linkedStore();
    const requestAsset = vi.fn(async () => true);
    let inFlight = true;
    registerAssetSyncRequester({
      requestAsset,
      announceLocalAsset: vi.fn(async () => true),
      isAssetSyncInFlight: () => inFlight,
    });

    const vocale = createSampleVocale('voice_blob_sync_00000001');
    const loadAudioBytes = vi.fn(async () => {
      if (inFlight) throw new Error('Messaggio vocale non trovato (404).');
      return new Uint8Array([10, 20, 30]);
    });

    const { container } = render(
      <Provider store={store}>
        <VoiceMessagePlayer
          vocale={vocale}
          direction="ricevuto"
          loadAudioBytes={loadAudioBytes}
        />
      </Provider>,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const { playSpy } = stubAudioPlayback(audio);

    // When: clicca Play mentre il vocale manca su questo dispositivo
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    // Then: richiede l'asset vocale una volta e mostra Sincronizzazione vocale…
    expect((await screen.findByRole('status')).textContent).toBe(
      'Sincronizzazione vocale…',
    );
    expect(playSpy).not.toHaveBeenCalled();
    expect(requestAsset).toHaveBeenCalledTimes(1);
    expect(requestAsset).toHaveBeenCalledWith(
      'voice',
      'voice',
      'voice_blob_sync_00000001',
    );
    expect(screen.queryByRole('alert')).toBeNull();

    // When: arriva assetSincronizzato dal dispositivo gemello
    inFlight = false;
    await act(async () => {
      store.dispatch(
        assetSincronizzato({
          assetKind: 'voice',
          scopeId: 'voice',
          assetId: 'voice_blob_sync_00000001',
        }),
      );
    });

    // Then: ricarica automaticamente i byte audio e avvia la riproduzione
    await waitFor(() => expect(playSpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('status')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Metti in pausa messaggio vocale' }),
    ).toBeDefined();
  });

  it.each([true, false])(
    'gestisce la fine del recupero concorrente durante la richiesta del vocale (ricevuto = %s)',
    async received => {
      // Given la notifica può arrivare prima della risposta alla richiesta.
      const store = linkedStore();
      let available = false;
      const requestAsset = vi.fn(async () => {
        if (received) {
          available = true;
          store.dispatch(
            assetSincronizzato({
              assetKind: 'voice',
              scopeId: 'voice',
              assetId: 'voice_blob_sync_00000001',
            }),
          );
        }
        return true;
      });
      registerAssetSyncRequester({
        requestAsset,
        announceLocalAsset: vi.fn(async () => true),
        isAssetSyncInFlight: () => false,
      });
      const vocale = createSampleVocale('voice_blob_sync_00000001');
      const loadAudioBytes = vi.fn(async () => {
        if (!available) throw new Error('Messaggio vocale non trovato (404).');
        return new Uint8Array([10, 20, 30]);
      });

      const { container } = render(
        <Provider store={store}>
          <VoiceMessagePlayer
            vocale={vocale}
            direction="ricevuto"
            loadAudioBytes={loadAudioBytes}
          />
        </Provider>,
      );
      const audio = container.querySelector('audio') as HTMLAudioElement;
      const { playSpy } = stubAudioPlayback(audio);

      vi.useFakeTimers();
      try {
        // When: clicca Play mentre il vocale manca su questo dispositivo
        await act(async () => {
          fireEvent.click(
            screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
          );
        });

        if (!received) {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(60_000);
          });
        }
      } finally {
        vi.useRealTimers();
      }
      // Then una copia già disponibile parte senza aspettare una seconda notifica.
      expect(requestAsset).toHaveBeenCalledTimes(1);
      if (!received) {
        expect(screen.queryByRole('status')).toBeNull();
        expect(screen.getByRole('alert')).toBeDefined();
        expect(playSpy).not.toHaveBeenCalled();
        const retry = screen.getByRole('button', {
          name: 'Riprova a riprodurre il messaggio vocale',
        });
        expect(retry.hasAttribute('disabled')).toBe(false);
        available = true;
        fireEvent.click(retry);
      }
      await waitFor(() => expect(playSpy).toHaveBeenCalledTimes(1));
      expect(loadAudioBytes).toHaveBeenCalledTimes(received ? 2 : 3);
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Metti in pausa messaggio vocale' }),
      ).toBeDefined();
    },
  );

  it('consente riproduzioni ripetute (Play -> ended -> 2° Play -> ended -> 3° Play) senza seek sincrono in ended, ricaricando con load() e preservando playbackRate', async () => {
    // Given
    const vocale = createSampleVocale();
    const loadAudioBytes = vi
      .fn()
      .mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    const { container } = render(
      <VoiceMessagePlayer
        vocale={vocale}
        direction="ricevuto"
        loadAudioBytes={loadAudioBytes}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const {
      currentTimeSetterSpy,
      getPlaybackRate,
      loadSpy,
      playSpy,
      triggerEnded,
    } = stubAudioPlayback(audio);

    // Imposta velocità 1.5x prima della riproduzione
    fireEvent.click(
      screen.getByRole('button', { name: 'Velocità di riproduzione' }),
    );
    expect(getPlaybackRate()).toBe(1.5);

    // When: 1° Play -> ended
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(loadSpy).not.toHaveBeenCalled();

    currentTimeSetterSpy.mockClear();
    act(() => {
      triggerEnded();
    });

    // Then: handleAudioEnded non esegue audio.currentTime = 0 sincrono
    expect(currentTimeSetterSpy).not.toHaveBeenCalled();
    expect(screen.getByText('0:00 / 0:20')).toBeDefined();

    // When: 2° Play -> ended
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    // Then: audio.load() è chiamato per resettare la pipeline e playbackRate 1.5x è ripristinato
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(playSpy).toHaveBeenCalledTimes(2);
    expect(getPlaybackRate()).toBe(1.5);
    expect(loadAudioBytes).toHaveBeenCalledTimes(1);

    currentTimeSetterSpy.mockClear();
    act(() => {
      triggerEnded();
    });
    expect(currentTimeSetterSpy).not.toHaveBeenCalled();

    // When: 3° Play
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    // Then: 3° riascolto riesce senza errori e mantiene velocità 1.5x
    expect(loadSpy).toHaveBeenCalledTimes(2);
    expect(playSpy).toHaveBeenCalledTimes(3);
    expect(getPlaybackRate()).toBe(1.5);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Metti in pausa messaggio vocale' }),
    ).toBeDefined();
  });

  it('su onError invalida la sorgente, resetta <audio>, revoca ObjectURL e consente un retry pulito', async () => {
    // Given
    const vocale = createSampleVocale();
    const loadAudioBytes = vi
      .fn()
      .mockResolvedValue(new Uint8Array([11, 22, 33, 44]));
    const { container } = render(
      <VoiceMessagePlayer
        vocale={vocale}
        direction="ricevuto"
        loadAudioBytes={loadAudioBytes}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const { loadSpy, playSpy, setMediaError } = stubAudioPlayback(audio);

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });
    const firstUrl = vi.mocked(URL.createObjectURL).mock.results[0]
      .value as string;
    expect(loadAudioBytes).toHaveBeenCalledTimes(1);

    // When: l'elemento <audio> emette un evento error (es. MEDIA_ERR_NETWORK)
    act(() => {
      setMediaError({
        code: 2,
        message: 'FFmpegDemuxer: demuxer seek failed',
      } as MediaError);
      fireEvent(audio, new Event('error'));
    });

    // Then: revoca l'URL, stacca src, chiama load() per resettare e passa allo stato error in italiano
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(firstUrl);
    expect(audio.hasAttribute('src')).toBe(false);
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector('.voice-player')?.getAttribute('data-state'),
    ).toBe('error');
    const alertText = screen.getByRole('alert').textContent ?? '';
    expect(alertText).toBe(
      'Impossibile riprodurre il messaggio vocale. Tocca per riprovare.',
    );
    expect(alertText).not.toMatch(/FFmpeg|demuxer|seek failed/i);

    // When: l'utente clicca Riprova
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Riprova a riprodurre il messaggio vocale',
        }),
      );
    });

    // Then: ricarica i byte, crea un nuovo ObjectURL e riproduce senza errori
    expect(loadAudioBytes).toHaveBeenCalledTimes(2);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(2);
    expect(playSpy).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Metti in pausa messaggio vocale' }),
    ).toBeDefined();
  });

  it('tenta automaticamente il fallback PCM WAV una volta tramite AudioContext.decodeAudioData su onError', async () => {
    // Given: AudioContext disponibile con decodeAudioData valido
    const closeSpy = vi.fn().mockResolvedValue(undefined);
    const decodeAudioDataSpy = vi.fn().mockResolvedValue({
      numberOfChannels: 1,
      sampleRate: 16_000,
      length: 4,
      getChannelData: () => new Float32Array([0, 0.5, -0.5, 0.25]),
    });
    const FakeAudioContext = vi.fn(function (this: unknown) {
      return {
        state: 'running',
        decodeAudioData: decodeAudioDataSpy,
        close: closeSpy,
      };
    });
    vi.stubGlobal('AudioContext', FakeAudioContext);

    const createdBlobs: Blob[] = [];
    vi.mocked(URL.createObjectURL).mockImplementation(blob => {
      createdBlobs.push(blob as Blob);
      return `blob:tacitus-fallback-${createdBlobs.length}`;
    });

    const vocale = createSampleVocale();
    const loadAudioBytes = vi
      .fn()
      .mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    const { container } = render(
      <VoiceMessagePlayer
        vocale={vocale}
        direction="ricevuto"
        loadAudioBytes={loadAudioBytes}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const { playSpy } = stubAudioPlayback(audio);

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });
    expect(playSpy).toHaveBeenCalledTimes(1);

    // When: <audio> emette error durante la riproduzione
    await act(async () => {
      fireEvent(audio, new Event('error'));
    });

    // Then: decodifica via Web Audio, genera un Blob audio/wav valido RIFF/WAVE e riprende la riproduzione
    await waitFor(() => expect(playSpy).toHaveBeenCalledTimes(2));
    expect(decodeAudioDataSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(createdBlobs[1].type).toBe('audio/wav');
    const wavHeader = new TextDecoder().decode(
      new Uint8Array(await createdBlobs[1].arrayBuffer()).slice(0, 12),
    );
    expect(wavHeader.slice(0, 4)).toBe('RIFF');
    expect(wavHeader.slice(8, 12)).toBe('WAVE');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Metti in pausa messaggio vocale' }),
    ).toBeDefined();
  });

  it('localizza i DOMException in italiano senza mai esporre messaggi inglesi e mostra il pulsante Riprova con icona RotateCcw', async () => {
    // Given
    const loadAudioBytes = vi
      .fn()
      .mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    const { container } = render(
      <VoiceMessagePlayer
        vocale={createSampleVocale()}
        direction="ricevuto"
        loadAudioBytes={loadAudioBytes}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const { playSpy } = stubAudioPlayback(audio);

    // When: NotAllowedError con messaggio inglese del browser
    playSpy.mockRejectedValueOnce(
      new DOMException(
        'play() failed because the user did not interact with the document first.',
        'NotAllowedError',
      ),
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    // Then: messaggio italiano naturale, nessuna parola inglese, aria-label/title Riprova e icona RotateCcw
    expect(screen.getByRole('alert').textContent).toBe(
      'Riproduzione bloccata dal browser. Tocca per riprovare.',
    );
    const retryButton = screen.getByRole('button', {
      name: 'Riprova a riprodurre il messaggio vocale',
    });
    expect(retryButton.getAttribute('title')).toBe('Riprova');
    expect(retryButton.querySelector('svg.lucide-rotate-ccw')).not.toBeNull();

    // When: NotSupportedError con messaggio inglese del browser
    playSpy.mockRejectedValueOnce(
      new DOMException(
        'Failed to load because no supported source was found.',
        'NotSupportedError',
      ),
    );
    await act(async () => {
      fireEvent.click(retryButton);
    });

    // Then
    expect(screen.getByRole('alert').textContent).toBe(
      'Formato audio non supportato su questo dispositivo.',
    );

    // When: AbortError mentre il componente è montato sul token corrente (non va ignorato silenziosamente)
    playSpy.mockRejectedValueOnce(
      new DOMException(
        'The play() request was interrupted by a call to pause().',
        'AbortError',
      ),
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Riprova a riprodurre il messaggio vocale',
        }),
      );
    });

    // Then: mostra errore italiano pulito senza esporre il testo inglese del DOMException
    expect(screen.getByRole('alert').textContent).toBe(
      'Impossibile riprodurre il messaggio vocale. Tocca per riprovare.',
    );
  });

  it('differisce il seek sulla waveform prima del caricamento e lo applica su loadedmetadata (azzerando lo stato error allo scrub)', async () => {
    // Given: audio non ancora caricato (readyState = 0)
    const vocale = createSampleVocale();
    const loadAudioBytes = vi
      .fn()
      .mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    const { container } = render(
      <VoiceMessagePlayer
        vocale={vocale}
        direction="ricevuto"
        loadAudioBytes={loadAudioBytes}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const { currentTimeSetterSpy, getCurrentTime, setDuration, setReadyState } =
      stubAudioPlayback(audio, { readyOnPlay: false });
    const slider = screen.getByRole('slider', {
      name: 'Posizione messaggio vocale',
    });

    // When: seek a 10s (2x ArrowRight) prima di aver mai premuto Play
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    fireEvent.keyDown(slider, { key: 'ArrowRight' });

    // Then: UI aggiornata a 10s, ma audio.currentTime non è toccato con readyState === 0
    expect(slider.getAttribute('aria-valuenow')).toBe('10000');
    expect(currentTimeSetterSpy).not.toHaveBeenCalled();

    // When: clicca Play (ancora prima di loadedmetadata)
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });
    expect(currentTimeSetterSpy).not.toHaveBeenCalled();

    // When: il browser emette loadedmetadata con durata reale 8s (inferiore al target 10s)
    act(() => {
      setDuration(8);
      setReadyState(1);
      fireEvent(audio, new Event('loadedmetadata'));
    });

    // Then: pendingSeek viene applicato e clamped alla durata reale (8s)
    expect(currentTimeSetterSpy).toHaveBeenCalledWith(8);
    expect(getCurrentTime()).toBe(8);
    expect(screen.getByText('0:08 / 0:08')).toBeDefined();

    // When: entra in stato error e l'utente fa scrub sulla waveform
    act(() => {
      fireEvent(audio, new Event('error'));
    });
    expect(screen.getByRole('alert')).toBeDefined();

    fireEvent.keyDown(slider, { key: 'Home' });

    // Then: lo scrub azzera l'errore e riporta il player a idle pronto al Play
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      container.querySelector('.voice-player')?.getAttribute('data-state'),
    ).toBe('idle');
    expect(
      screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
    ).toBeDefined();
  });

  it('ripara in modo trasparente un vocale WebM Firefox già salvato prima di creare il Blob di riproduzione', async () => {
    // Given: byte Firefox WebM con flags=0x00 e Duration=0.0 restituiti da loadAudioBytes
    const firefoxWebm = new Uint8Array([
      0x1a, 0x45, 0xdf, 0xa3, 0x87, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d,
      0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
      0x15, 0x49, 0xa9, 0x66, 0x87, 0x44, 0x89, 0x84, 0x00, 0x00, 0x00, 0x00,
      0x16, 0x54, 0xae, 0x6b, 0x88, 0xae, 0x86, 0xd7, 0x81, 0x01, 0x83, 0x81,
      0x02, 0x1f, 0x43, 0xb6, 0x75, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
      0xff, 0xa3, 0x86, 0x81, 0x00, 0x00, 0x00, 0xfc, 0x01,
    ]);
    const flagsOffset = firefoxWebm.length - 3;
    let capturedBlob: Blob | undefined;
    vi.mocked(URL.createObjectURL).mockImplementation(blob => {
      capturedBlob = blob as Blob;
      return 'blob:repaired-firefox-voice';
    });

    const vocale = createSampleVocale();
    const loadAudioBytes = vi.fn().mockResolvedValue(firefoxWebm);
    const { container } = render(
      <VoiceMessagePlayer
        vocale={vocale}
        direction="ricevuto"
        loadAudioBytes={loadAudioBytes}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    stubAudioPlayback(audio);

    // When
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    // Then: il Blob passato al player ha il flag keyframe 0x80 riparato
    expect(capturedBlob).toBeDefined();
    const blobBytes = new Uint8Array(await capturedBlob!.arrayBuffer());
    expect(blobBytes[flagsOffset]).toBe(0x80);
  });
});

import { configureStore } from '@reduxjs/toolkit';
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
import { CallManagerContext } from '../../../application/hooks/useChiamate';
import {
  chiamataAvviata,
  chiamataTerminata,
  chiamateReducer,
  volumePartecipanteImpostato,
} from '../../../application/store/chiamateSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../../../application/store/identitaLocaleSlice';
import {
  chiavePartecipanteChiamata,
  type ChiamataAttiva,
} from '../../../domain/chiamate';
import { parseTacitusId } from '../../../domain/tacitusId';
import { disposeSharedCallAudioMixer } from '../../../infrastructure/calls/callAudioMixer';
import type { CallCoordinator } from '../../../infrastructure/calls/callCoordinator';
import CallAudioHost from '../CallAudioHost';

const ALICE_ID = parseTacitusId('01234-56789-ABCDE-FGHJK-MNPQR0');
const BOB_ID = parseTacitusId('11234-56789-ABCDE-FGHJK-MNPQR1');
const CAROL_ID = parseTacitusId('21234-56789-ABCDE-FGHJK-MNPQR2');
const ALICE_SIBLING_KEY = chiavePartecipanteChiamata(ALICE_ID, 'dev-laptop');
const BOB_KEY = chiavePartecipanteChiamata(BOB_ID, 'dev-bob');
const BOB_SECOND_KEY = chiavePartecipanteChiamata(BOB_ID, 'dev-bob-2');
const CAROL_KEY = chiavePartecipanteChiamata(CAROL_ID, 'dev-carol');

const makeFakeAudioStream = (id: string): MediaStream =>
  ({
    id,
    active: true,
    getTracks: () => [
      { id: `${id}-a1`, kind: 'audio', readyState: 'live', enabled: true },
    ],
    getAudioTracks: () => [
      { id: `${id}-a1`, kind: 'audio', readyState: 'live', enabled: true },
    ],
    getVideoTracks: () => [],
  }) as unknown as MediaStream;

const buildActiveCall = (
  overrides: Partial<ChiamataAttiva> = {},
): ChiamataAttiva => ({
  callId: 'call-audio-host-1',
  scopeKind: 'contatto',
  scopeId: BOB_ID,
  stato: 'attiva',
  videoLocale: false,
  audioMuto: false,
  parlandoLocale: false,
  modalitaE2ee: 'sframe-dtls',
  epocaChiave: 0,
  iniziataIl: 1_000,
  connessaIl: 1_000,
  partecipanti: {
    [BOB_KEY]: {
      chiave: BOB_KEY,
      tacitusId: BOB_ID,
      deviceId: 'dev-bob',
      video: false,
      audioMuto: false,
      parlando: false,
      connesso: true,
    },
  },
  vistaEspansaMobile: false,
  ...overrides,
});

describe('CallAudioHost', () => {
  afterEach(() => {
    cleanup();
    disposeSharedCallAudioMixer();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('mantiene montati gli elementi <audio> remoti anche senza CallStage e collega srcObject e play() in sicurezza', () => {
    // Given: uno store con chiamata attiva senza alcun CallStage montato e un CallManager con stream remoto
    const store = configureStore({
      reducer: { chiamate: chiamateReducer },
    });
    store.dispatch(chiamataAvviata(buildActiveCall()));

    const bobStream = makeFakeAudioStream('stream-bob');
    const carolStream = makeFakeAudioStream('stream-carol');
    const streams = new Map<string, MediaStream>([[BOB_KEY, bobStream]]);
    let version = 1;
    const listeners = new Set<() => void>();
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockRejectedValue(new Error('Autoplay blocked'));

    const mockManager = {
      subscribeStreams: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      getStreamsVersion: () => version,
      getLocalStream: () => undefined,
      getRemoteStream: (key: string) => streams.get(key),
    } as unknown as CallCoordinator;

    // When: monta solo CallAudioHost (nessun CallStage presente nel DOM)
    const { container } = render(
      <Provider store={store}>
        <CallManagerContext.Provider value={mockManager}>
          <CallAudioHost />
        </CallManagerContext.Provider>
      </Provider>,
    );

    // Then: esiste l'audio remoto non mutato legato allo stream di Bob e nessun CallStage è necessario
    expect(container.querySelector('.call-stage')).toBeNull();
    const audios = container.querySelectorAll('audio.call-remote-audio');
    expect(audios).toHaveLength(1);
    const bobAudio = audios[0] as HTMLAudioElement;
    expect(bobAudio.muted).toBe(false);
    expect(bobAudio.getAttribute('aria-hidden')).toBe('true');
    expect(bobAudio.srcObject).toBe(bobStream);
    expect(playSpy).toHaveBeenCalled();

    // When: si aggiunge un secondo partecipante remoto e il suo stream arriva successivamente
    act(() => {
      store.dispatch(
        chiamataAvviata(
          buildActiveCall({
            partecipanti: {
              [BOB_KEY]: {
                chiave: BOB_KEY,
                tacitusId: BOB_ID,
                deviceId: 'dev-bob',
                video: false,
                audioMuto: false,
                parlando: false,
                connesso: true,
              },
              [CAROL_KEY]: {
                chiave: CAROL_KEY,
                tacitusId: CAROL_ID,
                deviceId: 'dev-carol',
                video: false,
                audioMuto: false,
                parlando: false,
                connesso: true,
              },
            },
          }),
        ),
      );
    });
    expect(container.querySelectorAll('audio.call-remote-audio')).toHaveLength(
      2,
    );

    act(() => {
      streams.set(CAROL_KEY, carolStream);
      version += 1;
      for (const listener of listeners) listener();
    });

    // Then: entrambi gli elementi audio sono collegati ai rispettivi MediaStream
    const updatedAudios = Array.from(
      container.querySelectorAll('audio.call-remote-audio'),
    ) as HTMLAudioElement[];
    expect(updatedAudios.map(el => el.srcObject)).toEqual([
      bobStream,
      carolStream,
    ]);

    // When: la chiamata termina -> tutti gli elementi audio vengono smontati e ripuliti
    act(() => {
      store.dispatch(chiamataTerminata());
    });
    expect(container.querySelectorAll('audio.call-remote-audio')).toHaveLength(
      0,
    );
    expect(bobAudio.srcObject).toBeNull();
  });

  it('isola uno stream solo-audio dedicato su MediaStream e collega il GainNode 0%-200% sicuro per crbug.com/933677', async () => {
    // Given: ambiente browser con MediaStream e AudioContext (inizialmente suspended, poi running su gesto)
    const stateListeners = new Set<() => void>();
    let gainConnectedToDestination = false;
    let currentGainValue = 1;
    const setTargetAtTime = vi.fn((value: number) => {
      currentGainValue = value;
    });
    const fakeDestination = { kind: 'destination' };

    class FakeMediaStream {
      private tracks: MediaStreamTrack[];
      constructor(tracks: MediaStreamTrack[] = []) {
        this.tracks = [...tracks];
      }
      getTracks() {
        return [...this.tracks];
      }
      getAudioTracks() {
        return this.tracks.filter(t => t.kind === 'audio');
      }
      getVideoTracks() {
        return this.tracks.filter(t => t.kind === 'video');
      }
    }

    class FakeAudioContext {
      state: AudioContextState = 'suspended';
      currentTime = 0;
      destination = fakeDestination;
      addEventListener(type: string, listener: () => void) {
        if (type === 'statechange') stateListeners.add(listener);
      }
      removeEventListener(type: string, listener: () => void) {
        if (type === 'statechange') stateListeners.delete(listener);
      }
      resume = vi.fn(async () => {
        // Resta sospeso finché non arriva un gesto utente esplicito.
      });
      close = vi.fn(async () => {
        this.state = 'closed';
      });
      createMediaStreamSource = vi.fn(() => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      createGain = vi.fn(() => ({
        gain: {
          get value() {
            return currentGainValue;
          },
          set value(v: number) {
            currentGainValue = v;
          },
          setTargetAtTime,
        },
        connect: vi.fn((dest: unknown) => {
          if (dest === fakeDestination) gainConnectedToDestination = true;
        }),
        disconnect: vi.fn((dest?: unknown) => {
          if (dest === undefined || dest === fakeDestination) {
            gainConnectedToDestination = false;
          }
        }),
      }));
    }

    let createdContext: FakeAudioContext | undefined;
    const AudioContextSpy = vi.fn(function FakeAudioContextCtor() {
      createdContext = new FakeAudioContext();
      return createdContext;
    });
    vi.stubGlobal('MediaStream', FakeMediaStream);
    vi.stubGlobal('AudioContext', AudioContextSpy);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);

    const mixedStream = new FakeMediaStream([
      {
        id: 'bob-audio-track',
        kind: 'audio',
        readyState: 'live',
        enabled: true,
        muted: false,
      } as unknown as MediaStreamTrack,
      {
        id: 'bob-video-track',
        kind: 'video',
        readyState: 'live',
        enabled: true,
        muted: false,
      } as unknown as MediaStreamTrack,
    ]) as unknown as MediaStream;

    const store = configureStore({
      reducer: { chiamate: chiamateReducer },
    });
    store.dispatch(chiamataAvviata(buildActiveCall()));
    store.dispatch(
      volumePartecipanteImpostato({ chiave: BOB_KEY, volume: 60 }),
    );

    const mockManager = {
      subscribeStreams: () => () => {},
      getStreamsVersion: () => 1,
      getLocalStream: () => undefined,
      getRemoteStream: (key: string) =>
        key === BOB_KEY ? mixedStream : undefined,
    } as unknown as CallCoordinator;

    // When: monta CallAudioHost mentre AudioContext è sospeso
    const { container } = render(
      <Provider store={store}>
        <CallManagerContext.Provider value={mockManager}>
          <CallAudioHost />
        </CallManagerContext.Provider>
      </Provider>,
    );

    // Then: srcObject contiene SOLO la traccia audio; in stato suspended usa <audio> senza GainNode connesso
    const audioEl = container.querySelector(
      'audio.call-remote-audio',
    ) as HTMLAudioElement;
    const boundStream = audioEl.srcObject as unknown as FakeMediaStream;
    expect(boundStream).toBeInstanceOf(FakeMediaStream);
    expect(boundStream.getAudioTracks()).toHaveLength(1);
    expect(boundStream.getVideoTracks()).toHaveLength(0);
    expect(gainConnectedToDestination).toBe(false);
    expect(audioEl.muted).toBe(false);
    expect(audioEl.volume).toBeCloseTo(0.6);

    // When: AudioContext passa a running e il volume sale a 180% (boost)
    act(() => {
      if (createdContext) {
        createdContext.state = 'running';
      }
      for (const listener of stateListeners) listener();
    });
    act(() => {
      store.dispatch(
        volumePartecipanteImpostato({ chiave: BOB_KEY, volume: 180 }),
      );
    });

    // Then: <audio> resta mutato (anti doppio-audio) e GainNode è connesso a 1.8x (boost reale)
    expect(audioEl.muted).toBe(true);
    expect(gainConnectedToDestination).toBe(true);
    expect(currentGainValue).toBeCloseTo(1.8);
  });

  it('mostra il pulsante compatto Attiva audio chiamata su NotAllowedError e lo rimuove dopo lo sblocco', async () => {
    // Given: chiamata attiva in cui HTMLAudioElement.play() viene bloccato da NotAllowedError
    const store = configureStore({
      reducer: { chiamate: chiamateReducer },
    });
    store.dispatch(chiamataAvviata(buildActiveCall()));

    const bobStream = makeFakeAudioStream('stream-bob-blocked');
    const notAllowed = Object.assign(new Error('Autoplay blocked'), {
      name: 'NotAllowedError',
    });
    let allowPlayback = false;
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(() =>
        allowPlayback ? Promise.resolve() : Promise.reject(notAllowed),
      );

    const mockManager = {
      subscribeStreams: () => () => {},
      getStreamsVersion: () => 1,
      getLocalStream: () => undefined,
      getRemoteStream: (key: string) =>
        key === BOB_KEY ? bobStream : undefined,
    } as unknown as CallCoordinator;

    // When: monta CallAudioHost
    render(
      <Provider store={store}>
        <CallManagerContext.Provider value={mockManager}>
          <CallAudioHost />
        </CallManagerContext.Provider>
      </Provider>,
    );

    // Then: appare il pulsante di sblocco compatto
    const unlockBtn = await screen.findByRole('button', {
      name: 'Attiva audio chiamata',
    });
    expect(unlockBtn).toBeTruthy();

    // When: l'utente clicca Attiva audio chiamata -> play() riesce e il pulsante scompare
    allowPlayback = true;
    fireEvent.click(unlockBtn);

    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: 'Attiva audio chiamata' }),
      ).toBeNull();
    });
    expect(playSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('non lega uno stream vuoto privo di tracce audio, si collega all arrivo tardivo di addtrack e sblocca su gesto globale pointerdown', async () => {
    // Given: uno stream remoto inizialmente senza tracce audio e autoplay bloccato fino al gesto globale
    const store = configureStore({
      reducer: { chiamate: chiamateReducer },
    });
    store.dispatch(chiamataAvviata(buildActiveCall()));

    const listeners = new Map<string, Set<() => void>>();
    const audioTracks: MediaStreamTrack[] = [];
    const lateStream = {
      id: 'late-audio-stream',
      active: true,
      getTracks: () => [...audioTracks],
      getAudioTracks: () => [...audioTracks],
      getVideoTracks: () => [],
      addEventListener: (type: string, listener: () => void) => {
        const set = listeners.get(type) ?? new Set();
        set.add(listener);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, listener: () => void) => {
        listeners.get(type)?.delete(listener);
      },
    } as unknown as MediaStream;

    const notAllowed = Object.assign(new Error('Autoplay blocked'), {
      name: 'NotAllowedError',
    });
    let allowPlayback = false;
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() =>
      allowPlayback ? Promise.resolve() : Promise.reject(notAllowed),
    );

    const mockManager = {
      subscribeStreams: () => () => {},
      getStreamsVersion: () => 1,
      getLocalStream: () => undefined,
      getRemoteStream: (key: string) =>
        key === BOB_KEY ? lateStream : undefined,
    } as unknown as CallCoordinator;

    // When: monta CallAudioHost con stream ancora vuoto
    const { container } = render(
      <Provider store={store}>
        <CallManagerContext.Provider value={mockManager}>
          <CallAudioHost />
        </CallManagerContext.Provider>
      </Provider>,
    );

    // Then: srcObject resta null finché non arriva una traccia audio viva
    const audioEl = container.querySelector(
      'audio.call-remote-audio',
    ) as HTMLAudioElement;
    expect(audioEl.srcObject).toBeNull();

    // When: arriva la traccia audio tramite evento addtrack
    act(() => {
      audioTracks.push({
        id: 'late-a1',
        kind: 'audio',
        readyState: 'live',
        enabled: true,
        muted: false,
      } as unknown as MediaStreamTrack);
      for (const listener of Array.from(listeners.get('addtrack') ?? [])) {
        listener();
      }
    });

    // Then: si collega allo stream e mostra il pulsante di sblocco perché play() era bloccato
    expect(audioEl.srcObject).toBe(lateStream);
    expect(
      await screen.findByRole('button', { name: 'Attiva audio chiamata' }),
    ).toBeTruthy();

    // When: l'utente esegue un qualsiasi gesto pointerdown sulla finestra
    allowPlayback = true;
    fireEvent.pointerDown(window);

    // Then: il gestore globale di sblocco riprova play() e il banner scompare
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: 'Attiva audio chiamata' }),
      ).toBeNull();
    });
  });

  it('filtra i propri dispositivi gemelli (zero feedback acustico) e risolve il volume unificato per tacitusId su più dispositivi remoti', () => {
    // Given: identità locale Alice con dispositivo gemello + due dispositivi di Bob in chiamata e volume unificato per BOB_ID
    const store = configureStore({
      reducer: {
        chiamate: chiamateReducer,
        identitaLocale: identitaLocaleReducer,
      },
    });
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'Alice', tacitusId: ALICE_ID }),
    );
    store.dispatch(
      chiamataAvviata(
        buildActiveCall({
          partecipanti: {
            [ALICE_SIBLING_KEY]: {
              chiave: ALICE_SIBLING_KEY,
              tacitusId: ALICE_ID,
              deviceId: 'dev-laptop',
              video: true,
              audioMuto: false,
              parlando: true,
              connesso: true,
            },
            [BOB_KEY]: {
              chiave: BOB_KEY,
              tacitusId: BOB_ID,
              deviceId: 'dev-bob',
              video: false,
              audioMuto: false,
              parlando: false,
              connesso: true,
            },
            [BOB_SECOND_KEY]: {
              chiave: BOB_SECOND_KEY,
              tacitusId: BOB_ID,
              deviceId: 'dev-bob-2',
              video: false,
              audioMuto: false,
              parlando: false,
              connesso: true,
            },
          },
        }),
      ),
    );
    store.dispatch(volumePartecipanteImpostato({ chiave: BOB_ID, volume: 40 }));

    const aliceSiblingStream = makeFakeAudioStream('stream-alice-sibling');
    const bobStream1 = makeFakeAudioStream('stream-bob-1');
    const bobStream2 = makeFakeAudioStream('stream-bob-2');
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);

    const mockManager = {
      subscribeStreams: () => () => {},
      getStreamsVersion: () => 1,
      getLocalStream: () => undefined,
      getRemoteStream: (key: string) => {
        if (key === ALICE_SIBLING_KEY) return aliceSiblingStream;
        if (key === BOB_KEY) return bobStream1;
        if (key === BOB_SECOND_KEY) return bobStream2;
        return undefined;
      },
    } as unknown as CallCoordinator;

    // When: monta CallAudioHost
    const { container } = render(
      <Provider store={store}>
        <CallManagerContext.Provider value={mockManager}>
          <CallAudioHost />
        </CallManagerContext.Provider>
      </Provider>,
    );

    // Then: monta solo gli <audio> di Bob (mai il gemello di Alice) e applica il volume 40% (0.4) a entrambi i suoi dispositivi
    const audios = Array.from(
      container.querySelectorAll('audio.call-remote-audio'),
    ) as HTMLAudioElement[];
    expect(audios).toHaveLength(2);
    expect(audios.map(el => el.srcObject)).toEqual([bobStream1, bobStream2]);
    expect(audios[0].volume).toBeCloseTo(0.4);
    expect(audios[1].volume).toBeCloseTo(0.4);
  });
});

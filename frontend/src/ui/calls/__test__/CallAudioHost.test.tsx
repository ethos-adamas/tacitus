import { configureStore } from '@reduxjs/toolkit';
import { act, cleanup, render } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CallManagerContext } from '../../../application/hooks/useChiamate';
import {
  chiamataAvviata,
  chiamataTerminata,
  chiamateReducer,
} from '../../../application/store/chiamateSlice';
import {
  chiavePartecipanteChiamata,
  type ChiamataAttiva,
} from '../../../domain/chiamate';
import { parseTacitusId } from '../../../domain/tacitusId';
import type { CallManager } from '../../../infrastructure/calls/callManager';
import CallAudioHost from '../CallAudioHost';

const BOB_ID = parseTacitusId('11234-56789-ABCDE-FGHJK-MNPQR1');
const CAROL_ID = parseTacitusId('21234-56789-ABCDE-FGHJK-MNPQR2');
const BOB_KEY = chiavePartecipanteChiamata(BOB_ID, 'dev-bob');
const CAROL_KEY = chiavePartecipanteChiamata(CAROL_ID, 'dev-carol');

const makeFakeAudioStream = (id: string): MediaStream =>
  ({
    id,
    active: true,
    getTracks: () => [{ kind: 'audio', readyState: 'live', enabled: true }],
    getAudioTracks: () => [
      { kind: 'audio', readyState: 'live', enabled: true },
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
    } as unknown as CallManager;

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
});

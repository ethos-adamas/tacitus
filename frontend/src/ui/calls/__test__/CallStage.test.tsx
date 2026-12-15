import { configureStore } from '@reduxjs/toolkit';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CallManagerContext,
  useChiamate,
} from '../../../application/hooks/useChiamate';
import {
  chiamataAvviata,
  chiamateReducer,
} from '../../../application/store/chiamateSlice';
import {
  chiavePartecipanteChiamata,
  type ChiamataAttiva,
} from '../../../domain/chiamate';
import { parseTacitusId } from '../../../domain/tacitusId';
import type { CallManager } from '../../../infrastructure/calls/callManager';
import CallStage from '../CallStage';

const ALICE_ID = parseTacitusId('01234-56789-ABCDE-FGHJK-MNPQR0');
const BOB_ID = parseTacitusId('11234-56789-ABCDE-FGHJK-MNPQR1');
const BOB_KEY = chiavePartecipanteChiamata(BOB_ID, 'dev-bob');

const makeFakeStream = (withVideo: boolean): MediaStream =>
  ({
    id: withVideo ? 'stream-video' : 'stream-audio',
    active: true,
    getTracks: () =>
      withVideo
        ? [
            { kind: 'audio', readyState: 'live', enabled: true },
            { kind: 'video', readyState: 'live', enabled: true },
          ]
        : [{ kind: 'audio', readyState: 'live', enabled: true }],
    getAudioTracks: () => [
      { kind: 'audio', readyState: 'live', enabled: true },
    ],
    getVideoTracks: () =>
      withVideo ? [{ kind: 'video', readyState: 'live', enabled: true }] : [],
  }) as unknown as MediaStream;

const buildCall = (
  overrides: Partial<ChiamataAttiva> = {},
): ChiamataAttiva => ({
  callId: 'call-stage-1',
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
      audioMuto: true,
      parlando: true,
      connesso: true,
    },
  },
  vistaEspansaMobile: false,
  ...overrides,
});

describe('CallStage & useChiamate', () => {
  afterEach(() => {
    cleanup();
  });

  it('mostra badge E2EE, durata, conteggio partecipanti, avatar audio, anello speaking e icona muto', () => {
    // Given: una chiamata vocale attiva con Bob che parla ma ha audioMuto segnalato
    const chiamata = buildCall();
    const remoteAudioStream = makeFakeStream(false);
    const onToggleMute = vi.fn();
    const onToggleVideo = vi.fn();
    const onHangUp = vi.fn();
    const onToggleExpand = vi.fn();

    // When: renderizza CallStage 84 secondi dopo la connessione
    const { container } = render(
      <CallStage
        chiamata={chiamata}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        localStream={makeFakeStream(false)}
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={key =>
          key === BOB_KEY ? remoteAudioStream : undefined
        }
        onToggleMute={onToggleMute}
        onToggleVideo={onToggleVideo}
        onHangUp={onHangUp}
        onToggleExpand={onToggleExpand}
        nowMs={85_000}
      />,
    );

    // Then: badge E2EE, durata 01:24, 2 partecipanti, audio remoto non mutato e controlli collegati
    expect(screen.getByText('Crittografata E2E')).toBeTruthy();
    expect(screen.getByText('01:24')).toBeTruthy();
    expect(screen.getByLabelText('2 partecipanti')).toBeTruthy();
    expect(screen.getByText('Alice (Tu)')).toBeTruthy();
    expect(screen.getByText('Bob')).toBeTruthy();

    const bobTile = screen.getByRole('button', {
      name: 'Metti in evidenza Bob',
    });
    expect(bobTile.className).toContain('speaking');
    expect(
      within(bobTile).getByLabelText('Microfono disattivato'),
    ).toBeTruthy();

    // Then: nessun <audio> remoto duplicato dentro CallStage (gestito da CallAudioHost) e griglia racchiusa in .call-grid-scroll
    expect(container.querySelector('audio.call-remote-audio')).toBeNull();
    expect(
      container.querySelector('.call-grid-scroll > .call-grid'),
    ).not.toBeNull();

    // When: clicca su Mute, Webcam, Espandi e Termina
    fireEvent.click(
      screen.getByRole('button', { name: 'Disattiva microfono' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Attiva fotocamera' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Espandi schermata chiamata' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Termina chiamata' }));

    // Then: tutti i callback vengono invocati
    expect(onToggleMute).toHaveBeenCalledTimes(1);
    expect(onToggleVideo).toHaveBeenCalledTimes(1);
    expect(onToggleExpand).toHaveBeenCalledTimes(1);
    expect(onHangUp).toHaveBeenCalledTimes(1);
  });

  it('mostra video specchiato per il feed locale, video remoto e consente di attivare/disattivare lo spotlight', () => {
    // Given: chiamata video con stream locale e remoto attivi
    const localVideoStream = makeFakeStream(true);
    const remoteVideoStream = makeFakeStream(true);
    const chiamata = buildCall({
      videoLocale: true,
      partecipanti: {
        [BOB_KEY]: {
          chiave: BOB_KEY,
          tacitusId: BOB_ID,
          deviceId: 'dev-bob',
          video: true,
          audioMuto: false,
          parlando: false,
          connesso: true,
        },
      },
    });

    // When: renderizza CallStage
    const { container } = render(
      <CallStage
        chiamata={chiamata}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        localStream={localVideoStream}
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={key =>
          key === BOB_KEY ? remoteVideoStream : undefined
        }
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={11_000}
      />,
    );

    // Then: il video locale ha la classe local-mirror ed è mutato, quello remoto è presente
    const videos = container.querySelectorAll('video.call-video');
    expect(videos).toHaveLength(2);
    expect(videos[0].className).toContain('local-mirror');
    expect((videos[0] as HTMLVideoElement).muted).toBe(true);
    expect(videos[1].className).not.toContain('local-mirror');

    // When: clicca sul riquadro di Bob per metterlo in evidenza (spotlight)
    const bobTile = screen.getByRole('button', {
      name: 'Metti in evidenza Bob',
    });
    fireEvent.click(bobTile);

    // Then: il riquadro diventa spotlight e il secondo clic lo riporta normale
    expect(bobTile.className).toContain('spotlight');
    expect(bobTile.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(bobTile);
    expect(bobTile.className).not.toContain('spotlight');
  });

  it('apre il selettore dispositivi e applica il cambio microfono e fotocamera', () => {
    // Given: CallStage con lista dispositivi audio e video disponibili
    const onRequestDevices = vi.fn();
    const onSelectAudioDevice = vi.fn();
    const onSelectVideoDevice = vi.fn();

    render(
      <CallStage
        chiamata={buildCall()}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={() => undefined}
        availableDevices={{
          audioInputs: [
            { deviceId: 'mic-1', label: 'Mic Integrato', kind: 'audioinput' },
            { deviceId: 'mic-2', label: 'Cuffie USB', kind: 'audioinput' },
          ],
          videoInputs: [
            { deviceId: 'cam-1', label: 'Webcam HD', kind: 'videoinput' },
          ],
        }}
        selectedAudioDeviceId="mic-1"
        onRequestDevices={onRequestDevices}
        onSelectAudioDevice={onSelectAudioDevice}
        onSelectVideoDevice={onSelectVideoDevice}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={2_000}
      />,
    );

    // When: apre il popover dispositivi e sceglie le cuffie USB
    fireEvent.click(
      screen.getByRole('button', { name: 'Dispositivi audio e video' }),
    );
    expect(onRequestDevices).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cuffie USB' }));

    // Then: onSelectAudioDevice viene chiamato con 'mic-2'
    expect(onSelectAudioDevice).toHaveBeenCalledWith('mic-2');
  });

  it('monta .call-stage.expanded tramite portal su document.body per superare lo stacking context Liquid Glass', () => {
    // Given: chiamata attiva con vista espansa attiva dentro un contenitore .messages-area
    const chiamata = buildCall({ vistaEspansaMobile: true });

    // When: renderizza CallStage dentro un wrapper isolato
    const { container } = render(
      <div className="messages-area">
        <CallStage
          chiamata={chiamata}
          titolo="Bob"
          localTacitusId={ALICE_ID}
          localNome="Alice"
          resolveParticipantName={() => 'Bob'}
          getRemoteStream={() => undefined}
          onToggleMute={vi.fn()}
          onToggleVideo={vi.fn()}
          onHangUp={vi.fn()}
          onToggleExpand={vi.fn()}
          nowMs={5_000}
        />
      </div>,
    );

    // Then: la vista espansa è portaled in document.body (fuori da .messages-area) e non dentro container
    expect(container.querySelector('.call-stage.expanded')).toBeNull();
    const portaledStage = document.body.querySelector(
      'body > section.call-stage.expanded',
    );
    expect(portaledStage).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'Riduci schermata chiamata' }),
    ).toBeTruthy();
  });

  it('collega useChiamate allo store Redux e al CallManager iniettato via context', () => {
    // Given: uno store con chiamata attiva e un CallManager mock
    const store = configureStore({
      reducer: { chiamate: chiamateReducer },
    });
    store.dispatch(chiamataAvviata(buildCall()));

    const alternaMicrofono = vi.fn(async () => {});
    const terminaChiamata = vi.fn();
    const mockManager = {
      alternaMicrofono,
      terminaChiamata,
      subscribeStreams: () => () => {},
      getStreamsVersion: () => 1,
      getLocalStream: () => undefined,
      getRemoteStream: () => undefined,
    } as unknown as CallManager;

    const Probe = () => {
      const {
        chiamataAttiva,
        alternaMicrofono: toggleMic,
        terminaChiamata: end,
      } = useChiamate();
      const handleEnd = () => {
        end('hangup');
      };
      return (
        <div>
          <span data-testid="call-id">{chiamataAttiva?.callId}</span>
          <button type="button" onClick={toggleMic}>
            MuteProbe
          </button>
          <button type="button" onClick={handleEnd}>
            EndProbe
          </button>
        </div>
      );
    };

    // When: monta il componente con Provider + CallManagerContext
    render(
      <Provider store={store}>
        <CallManagerContext.Provider value={mockManager}>
          <Probe />
        </CallManagerContext.Provider>
      </Provider>,
    );

    // Then: legge lo stato da Redux e delega le azioni al CallManager
    expect(screen.getByTestId('call-id').textContent).toBe('call-stage-1');
    fireEvent.click(screen.getByRole('button', { name: 'MuteProbe' }));
    fireEvent.click(screen.getByRole('button', { name: 'EndProbe' }));
    expect(alternaMicrofono).toHaveBeenCalledTimes(1);
    expect(terminaChiamata).toHaveBeenCalledWith('hangup');
  });
});

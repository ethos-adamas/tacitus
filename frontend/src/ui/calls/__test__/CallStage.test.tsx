import { configureStore } from '@reduxjs/toolkit';
import {
  act,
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
import type { CallCoordinator } from '../../../infrastructure/calls/callCoordinator';
import CallStage from '../CallStage';

const ALICE_ID = parseTacitusId('01234-56789-ABCDE-FGHJK-MNPQR0');
const BOB_ID = parseTacitusId('11234-56789-ABCDE-FGHJK-MNPQR1');
const CAROL_ID = parseTacitusId('21234-56789-ABCDE-FGHJK-MNPQR2');
const DAVE_ID = parseTacitusId('31234-56789-ABCDE-FGHJK-MNPQR3');
const EVE_ID = parseTacitusId('41234-56789-ABCDE-FGHJK-MNPQR4');
const BOB_KEY = chiavePartecipanteChiamata(BOB_ID, 'dev-bob');
const CAROL_KEY = chiavePartecipanteChiamata(CAROL_ID, 'dev-carol');
const DAVE_KEY = chiavePartecipanteChiamata(DAVE_ID, 'dev-dave');
const EVE_KEY = chiavePartecipanteChiamata(EVE_ID, 'dev-eve');

type FakeTrack = {
  id: string;
  kind: 'audio' | 'video';
  readyState: 'live' | 'ended';
  enabled: boolean;
  muted: boolean;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  emit: (type: string) => void;
};

const makeFakeTrack = (
  kind: 'audio' | 'video',
  id: string,
  overrides: Partial<Pick<FakeTrack, 'readyState' | 'enabled' | 'muted'>> = {},
): FakeTrack => {
  const listeners = new Map<string, Set<() => void>>();
  return {
    id,
    kind,
    readyState: overrides.readyState ?? 'live',
    enabled: overrides.enabled ?? true,
    muted: overrides.muted ?? false,
    addEventListener: (type, listener) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type, listener) => {
      listeners.get(type)?.delete(listener);
    },
    emit: type => {
      for (const listener of Array.from(listeners.get(type) ?? [])) {
        listener();
      }
    },
  };
};

type FakeStreamController = {
  stream: MediaStream;
  audioTrack: FakeTrack;
  videoTrack?: FakeTrack;
  addVideoTrack: (track: FakeTrack) => void;
};

const makeFakeStreamController = (
  withVideo: boolean,
  idPrefix = 'stream',
): FakeStreamController => {
  const listeners = new Map<string, Set<() => void>>();
  const audioTrack = makeFakeTrack('audio', `${idPrefix}-audio`);
  const videoTracks: FakeTrack[] = withVideo
    ? [makeFakeTrack('video', `${idPrefix}-video`)]
    : [];

  const stream = {
    id: withVideo ? `${idPrefix}-video` : `${idPrefix}-audio`,
    active: true,
    getTracks: () => [audioTrack, ...videoTracks],
    getAudioTracks: () => [audioTrack],
    getVideoTracks: () => [...videoTracks],
    addEventListener: (type: string, listener: () => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, listener: () => void) => {
      listeners.get(type)?.delete(listener);
    },
  } as unknown as MediaStream;

  return {
    stream,
    audioTrack,
    get videoTrack() {
      return videoTracks.at(-1);
    },
    addVideoTrack: track => {
      videoTracks.push(track);
      for (const listener of Array.from(listeners.get('addtrack') ?? [])) {
        listener();
      }
    },
  };
};

const makeFakeStream = (withVideo: boolean): MediaStream =>
  makeFakeStreamController(withVideo).stream;

const buildCall = (
  overrides: Partial<ChiamataAttiva> = {},
): ChiamataAttiva => ({
  callId: 'call-stage-1',
  scopeKind: 'contatto',
  scopeId: BOB_ID,
  stato: 'attiva',
  videoLocale: false,
  condivisioneSchermoLocale: false,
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
      condivisioneSchermo: false,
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
    vi.restoreAllMocks();
  });

  it('rimuove il badge Crittografata E2E e mostra durata, conteggio, avatar, speaking, muto, resizer e controlli', () => {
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

    // Then: il badge E2EE è completamente assente; durata 01:24, 2 partecipanti e controlli restano puliti
    expect(container.querySelector('.call-e2ee-badge')).toBeNull();
    expect(screen.queryByText(/Crittografata E2E/i)).toBeNull();
    expect(screen.getByText('01:24')).toBeTruthy();
    expect(screen.getByLabelText('2 partecipanti')).toBeTruthy();
    expect(screen.getByText('Alice (Tu)')).toBeTruthy();
    expect(screen.getByText('Bob')).toBeTruthy();

    const bobTrigger = screen.getByRole('button', {
      name: 'Metti in evidenza Bob',
    });
    const bobTile = bobTrigger.closest('.call-tile') as HTMLElement;
    expect(bobTile.tagName).toBe('DIV');
    expect(bobTile.className).toContain('speaking');
    expect(
      within(bobTile).getByLabelText('Microfono disattivato'),
    ).toBeTruthy();

    // Then: nessun <audio> remoto duplicato dentro CallStage, griglia in .call-grid-scroll e resizer presente in modalità docked
    expect(container.querySelector('audio.call-remote-audio')).toBeNull();
    expect(
      container.querySelector('.call-grid-scroll > .call-grid'),
    ).not.toBeNull();
    const resizer = screen.getByRole('separator', {
      name: 'Ridimensiona finestra video',
    });
    expect(resizer.getAttribute('aria-orientation')).toBe('horizontal');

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

  it('usa layout spotlight a 2 zone (.call-spotlight-main + .call-spotlight-strip) con tutti i partecipanti visibili e commutabili', () => {
    // Given: chiamata di gruppo con 5 partecipanti (Alice locale + Bob, Carol, Dave, Eve)
    const names: Record<string, string> = {
      [BOB_ID]: 'Bob',
      [CAROL_ID]: 'Carol',
      [DAVE_ID]: 'Dave',
      [EVE_ID]: 'Eve',
    };
    const chiamata = buildCall({
      scopeKind: 'gruppo',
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
        [DAVE_KEY]: {
          chiave: DAVE_KEY,
          tacitusId: DAVE_ID,
          deviceId: 'dev-dave',
          video: false,
          audioMuto: false,
          parlando: false,
          connesso: true,
        },
        [EVE_KEY]: {
          chiave: EVE_KEY,
          tacitusId: EVE_ID,
          deviceId: 'dev-eve',
          video: false,
          audioMuto: false,
          parlando: false,
          connesso: true,
        },
      },
    });

    // When: renderizza CallStage e clicca su Bob per metterlo in evidenza
    const { container } = render(
      <CallStage
        chiamata={chiamata}
        titolo="Gruppo Test"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        resolveParticipantName={id => names[id] ?? id}
        getRemoteStream={() => undefined}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={11_000}
      />,
    );

    const grid = container.querySelector('.call-grid');
    expect(grid?.getAttribute('data-count')).toBe('5');

    fireEvent.click(
      screen.getByRole('button', { name: 'Metti in evidenza Bob' }),
    );

    // Then: entra in .call-spotlight-layout con Bob in .call-spotlight-main e tutti gli altri 4 nella strip
    const main = container.querySelector('.call-spotlight-main') as HTMLElement;
    const strip = container.querySelector(
      '.call-spotlight-strip',
    ) as HTMLElement;
    expect(main).not.toBeNull();
    expect(strip).not.toBeNull();
    expect(main.querySelectorAll('.call-tile')).toHaveLength(1);
    expect(strip.querySelectorAll('.call-tile')).toHaveLength(4);
    expect(
      within(main).getByRole('button', { name: 'Riduci riquadro di Bob' }),
    ).toBeTruthy();
    expect(
      within(strip).getByRole('button', { name: 'Metti in evidenza Eve' }),
    ).toBeTruthy();

    // When: clicca su Eve nella strip -> Eve passa nel riquadro principale e Bob nella strip
    fireEvent.click(
      within(strip).getByRole('button', { name: 'Metti in evidenza Eve' }),
    );
    expect(
      within(main).getByRole('button', { name: 'Riduci riquadro di Eve' }),
    ).toBeTruthy();
    expect(
      within(strip).getByRole('button', { name: 'Metti in evidenza Bob' }),
    ).toBeTruthy();

    // When: clicca nuovamente sul riquadro principale -> esce dallo spotlight e torna a .call-grid
    fireEvent.click(
      within(main).getByRole('button', { name: 'Riduci riquadro di Eve' }),
    );
    expect(container.querySelector('.call-spotlight-layout')).toBeNull();
    expect(container.querySelector('.call-grid')).not.toBeNull();
  });

  it('mostra avatar fallback sotto <video> finché il primo frame non è pronto, gestisce mute/streamsVersion e indica Connessione…', () => {
    // Given: chiamata video con stream locale e remoto (inizialmente senza videoWidth né connesso)
    const localCtrl = makeFakeStreamController(true, 'local');
    const remoteCtrl = makeFakeStreamController(false, 'remote');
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
          connesso: false,
        },
      },
    });

    const { container, rerender } = render(
      <CallStage
        chiamata={chiamata}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        localStream={localCtrl.stream}
        streamsVersion={1}
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={key =>
          key === BOB_KEY ? remoteCtrl.stream : undefined
        }
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={11_000}
      />,
    );

    // Then: solo il video locale è montato (con local-mirror, muted e .is-loading) mentre Bob mostra "Connessione…"
    expect(screen.getByText('Connessione…')).toBeTruthy();
    const initialVideos = container.querySelectorAll('video.call-video');
    expect(initialVideos).toHaveLength(1);
    expect(initialVideos[0].className).toContain('local-mirror');
    expect(initialVideos[0].className).toContain('is-loading');
    expect((initialVideos[0] as HTMLVideoElement).muted).toBe(true);
    expect(
      container.querySelectorAll('.call-tile-avatar-fallback'),
    ).toHaveLength(2);

    // When: arriva la traccia video remota e streamsVersion avanza
    const remoteVideoTrack = makeFakeTrack('video', 'remote-video-1');
    act(() => {
      remoteCtrl.addVideoTrack(remoteVideoTrack);
    });
    rerender(
      <CallStage
        chiamata={buildCall({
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
        })}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        localStream={localCtrl.stream}
        streamsVersion={2}
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={key =>
          key === BOB_KEY ? remoteCtrl.stream : undefined
        }
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={12_000}
      />,
    );

    // Then: ora ci sono 2 <video>, Bob non mostra più "Connessione…" e il video remoto è in caricamento
    expect(screen.queryByText('Connessione…')).toBeNull();
    const videos = container.querySelectorAll('video.call-video');
    expect(videos).toHaveLength(2);
    const remoteVideo = videos[1] as HTMLVideoElement;
    expect(remoteVideo.className).not.toContain('local-mirror');
    expect(remoteVideo.className).toContain('is-loading');

    // When: il decoder produce un frame valido (videoWidth/Height > 0 + loadeddata)
    Object.defineProperty(remoteVideo, 'videoWidth', {
      configurable: true,
      value: 1280,
    });
    Object.defineProperty(remoteVideo, 'videoHeight', {
      configurable: true,
      value: 720,
    });
    fireEvent(remoteVideo, new Event('loadeddata'));

    // Then: la classe is-loading viene rimossa
    expect(remoteVideo.className).not.toContain('is-loading');

    // When: la traccia video remota va in mute (stallo rete) -> ripristina is-loading mostrando l'avatar
    act(() => {
      remoteVideoTrack.muted = true;
      remoteVideoTrack.emit('mute');
    });
    expect(remoteVideo.className).toContain('is-loading');
  });

  it('esce dallo schermo intero con Escape (rispettando i popover aperti) e non attiva Escape in modalità docked', () => {
    // Given: chiamata espansa con menu dispositivi e controllo volume disponibili
    const onToggleExpand = vi.fn();
    const { rerender } = render(
      <CallStage
        chiamata={buildCall({ vistaEspansaMobile: false })}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={() => undefined}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={onToggleExpand}
        nowMs={5_000}
      />,
    );

    // When: preme Escape mentre è docked -> nessuna azione
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onToggleExpand).not.toHaveBeenCalled();

    // When: espande la chiamata e apre il popover dispositivi
    rerender(
      <CallStage
        chiamata={buildCall({ vistaEspansaMobile: true })}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={() => undefined}
        availableDevices={{
          audioInputs: [
            { deviceId: 'mic-1', label: 'Mic Integrato', kind: 'audioinput' },
          ],
          videoInputs: [],
        }}
        onRequestDevices={vi.fn()}
        onSelectAudioDevice={vi.fn()}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={onToggleExpand}
        nowMs={5_000}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Dispositivi audio e video' }),
    );
    expect(screen.getByText('Dispositivi')).toBeTruthy();

    // When: 1° Escape con popover aperto -> Radix chiude il popover senza ridurre la schermata
    fireEvent.keyDown(document.activeElement ?? window, { key: 'Escape' });
    expect(onToggleExpand).not.toHaveBeenCalled();

    // When: 2° Escape a popover chiuso -> chiude lo schermo intero
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onToggleExpand).toHaveBeenCalledTimes(1);

    // When: apre il popover volume in fullscreen -> 1° Escape chiude il popover, 2° Escape riduce
    rerender(
      <CallStage
        chiamata={buildCall({ vistaEspansaMobile: true })}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={() => undefined}
        volumiPartecipanti={{ [BOB_ID]: 100 }}
        onChangeParticipantVolume={vi.fn()}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={onToggleExpand}
        nowMs={5_000}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Regola volume di Bob (100%)' }),
    );
    expect(screen.getByRole('slider', { name: 'Volume di Bob' })).toBeTruthy();

    fireEvent.keyDown(document.activeElement ?? window, { key: 'Escape' });
    expect(onToggleExpand).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onToggleExpand).toHaveBeenCalledTimes(2);
  });

  it('ridimensiona la finestra video docked tramite maniglia separatore con frecce tastiera e doppio clic', () => {
    // Given: CallStage docked dentro un contenitore .messages-area
    const { container } = render(
      <div className="messages-area">
        <CallStage
          chiamata={buildCall({ vistaEspansaMobile: false })}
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
    const stage = container.querySelector('.call-stage') as HTMLElement;
    const resizer = screen.getByRole('separator', {
      name: 'Ridimensiona finestra video',
    });
    const initialHeight = Number(resizer.getAttribute('aria-valuenow'));

    // When: preme ArrowDown sulla maniglia
    fireEvent.keyDown(resizer, { key: 'ArrowDown' });

    // Then: --call-grid-height e aria-valuenow aumentano di 16px
    expect(Number(resizer.getAttribute('aria-valuenow'))).toBe(
      initialHeight + 16,
    );
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe(
      `${initialHeight + 16}px`,
    );

    // When: doppio clic ripristina l'altezza predefinita
    fireEvent.doubleClick(resizer);
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe(
      `${initialHeight}px`,
    );
  });

  it('garantisce le invarianti CSS di calls.css e glass.css (assenza E2EE badge, z-index 75 popover, spotlight 2-zone, video assoluto e screen-share contain)', async () => {
    // Given: i fogli di stile calls.css e glass.css
    const fsSpecifier = 'node:fs';
    const pathSpecifier = 'node:path';
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      existsSync: (filePath: string) => boolean;
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
      resolve: (...segments: string[]) => string;
    };
    const cwd = (
      globalThis as unknown as { process: { cwd: () => string } }
    ).process.cwd();
    const readCss = (rel: string) => {
      const candidate = [
        path.resolve(cwd, rel),
        path.resolve(cwd, 'frontend', rel),
      ].find(p => fs.existsSync(p));
      if (!candidate) throw new Error(`Missing ${rel}`);
      return fs.readFileSync(candidate, 'utf8');
    };

    const callsCss = readCss('src/styles/calls.css');
    const glassCss = readCss('src/styles/glass.css');

    // Then: nessuna regola .call-e2ee-badge, popover a z-index 75 su entrambi i fogli
    expect(callsCss).not.toContain('.call-e2ee-badge');
    expect(callsCss).toMatch(
      /\.call-device-popover,\s*\.call-volume-popover\s*\{[^}]*z-index:\s*75\s*;/,
    );
    expect(glassCss).toMatch(
      /:root\[data-surface='glass'\]\s+\.call-device-popover,\s*:root\[data-surface='glass'\]\s+\.call-volume-popover\s*\{[^}]*z-index:\s*75\s*;/,
    );

    // Then: spotlight a 2 zone, video assoluto anti-esplosione, screen-share contain e griglia deterministica 1..8
    expect(callsCss).toMatch(/\.call-spotlight-layout\s*\{/);
    expect(callsCss).toMatch(/\.call-spotlight-main\s*\{/);
    expect(callsCss).toMatch(/\.call-spotlight-strip\s*\{/);
    expect(callsCss).toMatch(
      /\.call-video\s*\{[^}]*position:\s*absolute\s*;[^}]*inset:\s*0\s*;/,
    );
    expect(callsCss).toMatch(
      /\.call-video\.screen-share\s*\{[^}]*object-fit:\s*contain\s*;/,
    );
    expect(callsCss).toMatch(
      /\.call-grid\[data-count='7'\],\s*\.call-grid\[data-count='8'\]/,
    );
  });

  it('controlla il volume per partecipante remoto (0%-200%), silenzia/riattiva e ripristina al 100% senza attivare lo spotlight', () => {
    // Given: chiamata attiva con volume iniziale al 100% e callback onChangeParticipantVolume
    const onChangeVolume = vi.fn();
    const { container, rerender } = render(
      <CallStage
        chiamata={buildCall()}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={() => undefined}
        volumiPartecipanti={{ [BOB_ID]: 100 }}
        onChangeParticipantVolume={onChangeVolume}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={5_000}
      />,
    );

    // Then: il trigger volume esiste solo su Bob (non sul riquadro locale) e non ha pulsanti annidati
    const volumeTrigger = screen.getByRole('button', {
      name: 'Regola volume di Bob (100%)',
    });
    expect(volumeTrigger.closest('button')).toBe(volumeTrigger);
    expect(
      screen.queryByRole('button', { name: /Regola volume di Alice/ }),
    ).toBeNull();

    // When: apre il popover volume di Bob -> non attiva lo spotlight
    fireEvent.click(volumeTrigger);
    expect(container.querySelector('.call-spotlight-layout')).toBeNull();

    const slider = screen.getByRole('slider', {
      name: 'Volume di Bob',
    }) as HTMLInputElement;
    expect(slider.min).toBe('0');
    expect(slider.max).toBe('200');
    expect(slider.value).toBe('100');

    // When: porta lo slider a 150%
    fireEvent.change(slider, { target: { value: '150' } });
    expect(onChangeVolume).toHaveBeenCalledWith(BOB_ID, 150);

    // Rerender con volume aggiornato a 150% -> mostra badge % e clicca Silenzia
    rerender(
      <CallStage
        chiamata={buildCall()}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={() => undefined}
        volumiPartecipanti={{ [BOB_ID]: 150 }}
        onChangeParticipantVolume={onChangeVolume}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={5_000}
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Regola volume di Bob (150%)' })
        .textContent,
    ).toContain('150%');

    fireEvent.click(screen.getByRole('button', { name: 'Silenzia' }));
    expect(onChangeVolume).toHaveBeenCalledWith(BOB_ID, 0);

    // Rerender a 0% -> Riattiva audio ripristina 150% e Ripristina 100% porta a 100%
    rerender(
      <CallStage
        chiamata={buildCall()}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={() => undefined}
        volumiPartecipanti={{ [BOB_ID]: 0 }}
        onChangeParticipantVolume={onChangeVolume}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={5_000}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Riattiva audio' }));
    expect(onChangeVolume).toHaveBeenCalledWith(BOB_ID, 150);

    fireEvent.click(screen.getByRole('button', { name: 'Ripristina 100%' }));
    expect(onChangeVolume).toHaveBeenCalledWith(BOB_ID, 100);
  });

  it('supporta il pulsante condivisione schermo, non specchia lo schermo locale e auto-evidenzia una volta chi condivide da remoto', () => {
    // Given: chiamata con supportsScreenShare abilitato e condivisione schermo locale attiva
    const onToggleScreenShare = vi.fn();
    const localVideoStream = makeFakeStream(true);
    const remoteVideoStream = makeFakeStream(true);

    const { container, rerender } = render(
      <CallStage
        chiamata={buildCall({
          videoLocale: true,
          condivisioneSchermoLocale: true,
          partecipanti: {
            [BOB_KEY]: {
              chiave: BOB_KEY,
              tacitusId: BOB_ID,
              deviceId: 'dev-bob',
              video: true,
              condivisioneSchermo: false,
              audioMuto: false,
              parlando: false,
              connesso: true,
            },
          },
        })}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        localStream={localVideoStream}
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={key =>
          key === BOB_KEY ? remoteVideoStream : undefined
        }
        supportsScreenShare
        onToggleScreenShare={onToggleScreenShare}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={11_000}
      />,
    );

    // Then: il pulsante è attivo e il video locale in screen-share NON è specchiato
    const screenBtn = screen.getByRole('button', {
      name: 'Interrompi condivisione schermo',
    });
    expect(screenBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screenBtn);
    expect(onToggleScreenShare).toHaveBeenCalledTimes(1);

    const videos = container.querySelectorAll('video.call-video');
    expect(videos[0].className).toContain('screen-share');
    expect(videos[0].className).not.toContain('local-mirror');

    // When: Bob avvia la condivisione schermo (transizione false -> true)
    rerender(
      <CallStage
        chiamata={buildCall({
          videoLocale: false,
          condivisioneSchermoLocale: false,
          partecipanti: {
            [BOB_KEY]: {
              chiave: BOB_KEY,
              tacitusId: BOB_ID,
              deviceId: 'dev-bob',
              video: true,
              condivisioneSchermo: true,
              audioMuto: false,
              parlando: false,
              connesso: true,
            },
          },
        })}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        localStream={localVideoStream}
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={key =>
          key === BOB_KEY ? remoteVideoStream : undefined
        }
        supportsScreenShare
        onToggleScreenShare={onToggleScreenShare}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={12_000}
      />,
    );

    // Then: Bob viene messo automaticamente in spotlight con classe screen-share e l'utente può comunque uscire dallo spotlight
    const main = container.querySelector('.call-spotlight-main') as HTMLElement;
    expect(main).not.toBeNull();
    const mainVideo = main.querySelector(
      'video.call-video',
    ) as HTMLVideoElement;
    expect(mainVideo.className).toContain('screen-share');
    expect(mainVideo.className).not.toContain('local-mirror');

    fireEvent.click(
      within(main).getByRole('button', { name: 'Riduci riquadro di Bob' }),
    );
    expect(container.querySelector('.call-spotlight-layout')).toBeNull();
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

  it('monta .call-stage.expanded tramite portal su document.body senza resizer docked', () => {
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

    // Then: la vista espansa è portaled in document.body senza il separatore di resize
    expect(container.querySelector('.call-stage.expanded')).toBeNull();
    const portaledStage = document.body.querySelector(
      'body > section.call-stage.expanded',
    );
    expect(portaledStage).not.toBeNull();
    expect(
      screen.queryByRole('separator', { name: 'Ridimensiona finestra video' }),
    ).toBeNull();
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
    } as unknown as CallCoordinator;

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

  it('risolve Bug A2: aggancia i listener prima di srcObject, usa requestVideoFrameCallback e mostra subito l anteprima locale con readyState >= 2 anche se track.muted è true', async () => {
    // Given: anteprima locale con traccia webcam temporaneamente muted (driver Linux/PipeWire) e requestVideoFrameCallback
    const localCtrl = makeFakeStreamController(false, 'local-a2');
    const mutedLocalTrack = makeFakeTrack('video', 'local-a2-v1', {
      muted: true,
      readyState: 'live',
    });
    localCtrl.addVideoTrack(mutedLocalTrack);

    const eventsOrder: string[] = [];
    const origAddEventListener = HTMLMediaElement.prototype.addEventListener;
    vi.spyOn(HTMLMediaElement.prototype, 'addEventListener').mockImplementation(
      function (
        this: HTMLMediaElement,
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ) {
        if (type === 'loadedmetadata' || type === 'timeupdate') {
          eventsOrder.push(`listen:${type}`);
        }
        return origAddEventListener.call(this, type, listener, options);
      },
    );

    const origSrcObjectDesc = Object.getOwnPropertyDescriptor(
      HTMLMediaElement.prototype,
      'srcObject',
    );
    let storedSrcObject: MediaProvider | null = null;
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
      configurable: true,
      get() {
        return storedSrcObject;
      },
      set(val: MediaProvider | null) {
        if (val !== null) eventsOrder.push('set:srcObject');
        storedSrcObject = val;
      },
    });

    let frameCallback: (() => void) | undefined;
    const cancelVideoFrameCallback = vi.fn();
    Object.defineProperty(
      HTMLVideoElement.prototype,
      'requestVideoFrameCallback',
      {
        configurable: true,
        value: vi.fn((cb: () => void) => {
          frameCallback = cb;
          return 42;
        }),
      },
    );
    Object.defineProperty(
      HTMLVideoElement.prototype,
      'cancelVideoFrameCallback',
      {
        configurable: true,
        value: cancelVideoFrameCallback,
      },
    );
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);

    try {
      // When: monta CallStage con videoLocale attivo
      const { container, unmount } = render(
        <CallStage
          chiamata={buildCall({ videoLocale: true })}
          titolo="Bob"
          localTacitusId={ALICE_ID}
          localNome="Alice"
          localStream={localCtrl.stream}
          resolveParticipantName={() => 'Bob'}
          getRemoteStream={() => undefined}
          onToggleMute={vi.fn()}
          onToggleVideo={vi.fn()}
          onHangUp={vi.fn()}
          onToggleExpand={vi.fn()}
          nowMs={5_000}
        />,
      );

      // Then: i listener media (incluso timeupdate) vengono agganciati PRIMA di assegnare srcObject
      const listenIdx = eventsOrder.indexOf('listen:loadedmetadata');
      const timeupdateIdx = eventsOrder.indexOf('listen:timeupdate');
      const srcObjIdx = eventsOrder.indexOf('set:srcObject');
      expect(listenIdx).toBeGreaterThanOrEqual(0);
      expect(timeupdateIdx).toBeGreaterThanOrEqual(0);
      expect(srcObjIdx).toBeGreaterThan(listenIdx);
      expect(srcObjIdx).toBeGreaterThan(timeupdateIdx);

      const localVideo = container.querySelector(
        'video.call-video',
      ) as HTMLVideoElement;
      expect(localVideo.className).toContain('is-loading');

      // When: il driver webcam decodifica il primo frame (readyState >= 2) via requestVideoFrameCallback anche se track.muted è ancora true
      Object.defineProperty(localVideo, 'readyState', {
        configurable: true,
        value: 2,
      });
      act(() => {
        frameCallback?.();
      });

      // Then: il video locale rimuove subito .is-loading senza restare bloccato a opacity: 0
      expect(localVideo.className).not.toContain('is-loading');

      // When: smonta prima di un nuovo frame -> verifica cleanup
      unmount();
    } finally {
      if (origSrcObjectDesc) {
        Object.defineProperty(
          HTMLMediaElement.prototype,
          'srcObject',
          origSrcObjectDesc,
        );
      } else {
        delete (
          HTMLMediaElement.prototype as unknown as Record<string, unknown>
        ).srcObject;
      }
      delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>)
        .requestVideoFrameCallback;
      delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>)
        .cancelVideoFrameCallback;
    }
  });

  it('fonde i propri dispositivi gemelli nel riquadro locale (video non specchiato, stato aggregato) e collassa più dispositivi remoti in un unico riquadro per persona', () => {
    // Given: chiamata con Alice locale (cam OFF, mic muto) + dispositivo gemello di Alice (cam ON, mic attivo, sta parlando) + 2 dispositivi di Bob (dev-1 solo audio, dev-2 screen share)
    const aliceSiblingKey = chiavePartecipanteChiamata(ALICE_ID, 'dev-laptop');
    const bobSecondKey = chiavePartecipanteChiamata(BOB_ID, 'dev-bob-2');
    const aliceSiblingStream = makeFakeStream(true);
    const bobAudioStream = makeFakeStream(false);
    const bobScreenStream = makeFakeStream(true);

    const chiamata = buildCall({
      audioMuto: true,
      videoLocale: false,
      condivisioneSchermoLocale: false,
      parlandoLocale: false,
      partecipanti: {
        [aliceSiblingKey]: {
          chiave: aliceSiblingKey,
          tacitusId: ALICE_ID,
          deviceId: 'dev-laptop',
          video: true,
          condivisioneSchermo: false,
          audioMuto: false,
          parlando: true,
          connesso: true,
        },
        [BOB_KEY]: {
          chiave: BOB_KEY,
          tacitusId: BOB_ID,
          deviceId: 'dev-bob',
          video: false,
          condivisioneSchermo: false,
          audioMuto: true,
          parlando: false,
          connesso: true,
        },
        [bobSecondKey]: {
          chiave: bobSecondKey,
          tacitusId: BOB_ID,
          deviceId: 'dev-bob-2',
          video: true,
          condivisioneSchermo: true,
          audioMuto: false,
          parlando: true,
          connesso: true,
        },
      },
    });

    const onChangeVolume = vi.fn();

    // When: renderizza CallStage
    const { container } = render(
      <CallStage
        chiamata={chiamata}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        localStream={makeFakeStream(false)}
        resolveParticipantName={id => (id === BOB_ID ? 'Bob' : id)}
        getRemoteStream={key => {
          if (key === aliceSiblingKey) return aliceSiblingStream;
          if (key === BOB_KEY) return bobAudioStream;
          if (key === bobSecondKey) return bobScreenStream;
          return undefined;
        }}
        onChangeParticipantVolume={onChangeVolume}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={10_000}
      />,
    );

    // Then: conteggio deduplicato = 2 partecipanti, esattamente 2 riquadri (nessun doppio self tile né doppio Bob)
    expect(screen.getByLabelText('2 partecipanti')).toBeTruthy();
    const tiles = container.querySelectorAll('.call-tile');
    expect(tiles).toHaveLength(2);
    expect(screen.getAllByText('Alice (Tu)')).toHaveLength(1);
    expect(screen.getAllByText('Bob')).toHaveLength(1);

    // Then: riquadro locale mostra il video del gemello NON specchiato, stato parlando=true, microfono non muto sul pill
    const localTile = tiles[0] as HTMLElement;
    expect(localTile.className).toContain('speaking');
    expect(
      within(localTile).queryByLabelText('Microfono disattivato'),
    ).toBeNull();
    const localVideo = localTile.querySelector('video.call-video');
    expect(localVideo).not.toBeNull();
    expect(localVideo?.className).not.toContain('local-mirror');

    // Then: i controlli del footer riflettono SEMPRE lo stato locale di QUESTO dispositivo (mic muto, cam spenta)
    expect(
      screen
        .getByRole('button', { name: 'Attiva microfono' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      screen
        .getByRole('button', { name: 'Attiva fotocamera' })
        .getAttribute('aria-pressed'),
    ).toBe('false');

    // Then: riquadro unificato di Bob seleziona lo stream di condivisione schermo e usa BOB_ID per volume
    const bobTile = tiles[1] as HTMLElement;
    expect(bobTile.className).toContain('is-screen-share');
    expect(bobTile.className).toContain('speaking');
    expect(
      bobTile.querySelector('video.call-video.screen-share'),
    ).not.toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'Regola volume di Bob (100%)' }),
    );
    fireEvent.change(screen.getByRole('slider', { name: 'Volume di Bob' }), {
      target: { value: '125' },
    });
    expect(onChangeVolume).toHaveBeenCalledWith(BOB_ID, 125);
  });

  it('mostra riquadri separati per webcam e condivisione schermo simultanei, mantiene il conteggio identità, ordina il presentatore per primo nello strip e auto-evidenzia lo schermo remoto (#33)', () => {
    // Given: chiamata di gruppo a 3 persone (Alice locale con webcam + schermo, Bob con webcam, Carol con webcam)
    const localCamStream = makeFakeStream(true);
    const localScreenStream = makeFakeStream(true);
    const bobCamStream = makeFakeStream(true);
    const bobScreenStream = makeFakeStream(true);
    const carolCamStream = makeFakeStream(true);
    const names: Record<string, string> = {
      [BOB_ID]: 'Bob',
      [CAROL_ID]: 'Carol',
    };

    const baseCall = buildCall({
      scopeKind: 'gruppo',
      videoLocale: true,
      condivisioneSchermoLocale: true,
      partecipanti: {
        [BOB_KEY]: {
          chiave: BOB_KEY,
          tacitusId: BOB_ID,
          deviceId: 'dev-bob',
          video: true,
          condivisioneSchermo: false,
          audioMuto: false,
          parlando: false,
          connesso: true,
        },
        [CAROL_KEY]: {
          chiave: CAROL_KEY,
          tacitusId: CAROL_ID,
          deviceId: 'dev-carol',
          video: true,
          condivisioneSchermo: false,
          audioMuto: false,
          parlando: false,
          connesso: true,
        },
      },
    });

    const getRemoteStream = (key: string) => {
      if (key === BOB_KEY) return bobCamStream;
      if (key === CAROL_KEY) return carolCamStream;
      return undefined;
    };
    const getRemoteScreenStream = (key: string) =>
      key === BOB_KEY ? bobScreenStream : undefined;

    // When: monta CallStage con webcam + schermo locali attivi contemporaneamente
    const { container, rerender } = render(
      <CallStage
        chiamata={baseCall}
        titolo="Team"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        localStream={localCamStream}
        localScreenStream={localScreenStream}
        resolveParticipantName={id => names[id] ?? id}
        getRemoteStream={getRemoteStream}
        getRemoteScreenStream={getRemoteScreenStream}
        supportsScreenShare
        onToggleScreenShare={vi.fn()}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={10_000}
      />,
    );

    // Then: 4 riquadri (Alice cam + Il tuo schermo + Bob cam + Carol cam), NON auto-spotlight su schermo locale, conteggio = 3 partecipanti unici
    expect(screen.getByLabelText('3 partecipanti')).toBeTruthy();
    expect(container.querySelector('.call-spotlight-layout')).toBeNull();
    expect(container.querySelectorAll('.call-tile')).toHaveLength(4);
    expect(screen.getByText('Alice (Tu)')).toBeTruthy();
    expect(screen.getByText('Il tuo schermo')).toBeTruthy();
    expect(screen.getByText('Bob')).toBeTruthy();
    expect(screen.getByText('Carol')).toBeTruthy();

    // Then: entrambi i pulsanti Fotocamera e Condividi schermo sono attivi contemporaneamente
    const camBtn = screen.getByRole('button', { name: 'Disattiva fotocamera' });
    const screenBtn = screen.getByRole('button', {
      name: 'Interrompi condivisione schermo',
    });
    expect(camBtn.className).toContain('is-active');
    expect(camBtn.getAttribute('aria-pressed')).toBe('true');
    expect(screenBtn.className).toContain('is-active');
    expect(screenBtn.getAttribute('aria-pressed')).toBe('true');

    // Then: anteprima camera locale è specchiata (fit-cover) mentre lo schermo locale NON è specchiato (fit-contain)
    const localCamTile = container.querySelector(
      '[data-tile-key="local"]',
    ) as HTMLElement;
    const localScreenTile = container.querySelector(
      '[data-tile-key="local::screen"]',
    ) as HTMLElement;
    expect(localCamTile.querySelector('video.call-video')?.className).toContain(
      'local-mirror',
    );
    expect(localCamTile.querySelector('video.call-video')?.className).toContain(
      'fit-cover',
    );
    expect(
      localScreenTile.querySelector('video.call-video')?.className,
    ).not.toContain('local-mirror');
    expect(
      localScreenTile.querySelector('video.call-video')?.className,
    ).toContain('fit-contain');

    // When: Bob avvia la condivisione schermo (false -> true) mentre la sua webcam resta accesa
    rerender(
      <CallStage
        chiamata={{
          ...baseCall,
          partecipanti: {
            ...baseCall.partecipanti,
            [BOB_KEY]: {
              ...baseCall.partecipanti[BOB_KEY],
              condivisioneSchermo: true,
            },
          },
        }}
        titolo="Team"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        localStream={localCamStream}
        localScreenStream={localScreenStream}
        resolveParticipantName={id => names[id] ?? id}
        getRemoteStream={getRemoteStream}
        getRemoteScreenStream={getRemoteScreenStream}
        supportsScreenShare
        onToggleScreenShare={vi.fn()}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={11_000}
      />,
    );

    // Then: Schermo di Bob entra automaticamente in spotlight e la webcam di Bob appare per PRIMA nello strip (presenter-first)
    const main = container.querySelector('.call-spotlight-main') as HTMLElement;
    const strip = container.querySelector(
      '.call-spotlight-strip',
    ) as HTMLElement;
    expect(main).not.toBeNull();
    expect(strip).not.toBeNull();
    expect(
      main.querySelector('[data-tile-key]')?.getAttribute('data-tile-key'),
    ).toBe(`${BOB_ID}::screen`);
    expect(within(main).getByText('Schermo di Bob')).toBeTruthy();
    const stripTiles = strip.querySelectorAll('.call-tile');
    expect(stripTiles).toHaveLength(4);
    expect(stripTiles[0].getAttribute('data-tile-key')).toBe(BOB_ID);
  });

  it('apre il menu contestuale su riquadri locali e remoti via tasto destro, pulsante 3 puntini, Shift+F10 e long-press mobile, alterna fit-contain/fit-cover e persiste in fullscreen/spotlight (#34)', () => {
    vi.useFakeTimers();
    try {
      // Given: chiamata video con Alice locale, Bob webcam e Bob schermo
      const localCamStream = makeFakeStream(true);
      const bobCamStream = makeFakeStream(true);
      const bobScreenStream = makeFakeStream(true);
      const onToggleExpand = vi.fn();
      const call = buildCall({
        videoLocale: true,
        partecipanti: {
          [BOB_KEY]: {
            chiave: BOB_KEY,
            tacitusId: BOB_ID,
            deviceId: 'dev-bob',
            video: true,
            condivisioneSchermo: true,
            audioMuto: false,
            parlando: false,
            connesso: true,
          },
        },
      });

      const renderStage = (expanded: boolean) => (
        <CallStage
          chiamata={{ ...call, vistaEspansaMobile: expanded }}
          titolo="Bob"
          localTacitusId={ALICE_ID}
          localNome="Alice"
          localStream={localCamStream}
          resolveParticipantName={() => 'Bob'}
          getRemoteStream={key => (key === BOB_KEY ? bobCamStream : undefined)}
          getRemoteScreenStream={key =>
            key === BOB_KEY ? bobScreenStream : undefined
          }
          volumiPartecipanti={{ [BOB_ID]: 100 }}
          onChangeParticipantVolume={vi.fn()}
          onToggleMute={vi.fn()}
          onToggleVideo={vi.fn()}
          onHangUp={vi.fn()}
          onToggleExpand={onToggleExpand}
          nowMs={10_000}
        />
      );

      const { container, rerender } = render(renderStage(false));
      const stage = container.querySelector('.call-stage') as HTMLElement;
      const localTile = container.querySelector(
        '[data-tile-key="local"]',
      ) as HTMLElement;
      const bobTile = container.querySelector(
        `[data-tile-key="${BOB_ID}"]`,
      ) as HTMLElement;
      const bobScreenTile = container.querySelector(
        `[data-tile-key="${BOB_ID}::screen"]`,
      ) as HTMLElement;

      // Then: default cover per camera, contain per schermo
      expect(localTile.querySelector('video.call-video')?.className).toContain(
        'fit-cover',
      );
      expect(bobTile.querySelector('video.call-video')?.className).toContain(
        'fit-cover',
      );
      expect(
        bobScreenTile.querySelector('video.call-video')?.className,
      ).toContain('fit-contain');
      expect(bobScreenTile.className).toContain('video-fit-contain');

      // When: tasto destro sul riquadro remoto di Bob -> apre il menu DENTRO .call-stage (compatibile Fullscreen API & Glass)
      fireEvent.contextMenu(bobTile, { clientX: 120, clientY: 80 });
      const menu = screen.getByRole('menu', {
        name: 'Opzioni riquadro di Bob',
      });
      expect(stage.contains(menu)).toBe(true);
      // A theme change can restore the scroll position of the sibling history.
      const history = document.createElement('div');
      stage.after(history);
      fireEvent.scroll(history);
      history.remove();
      expect(menu.isConnected).toBe(true);
      const adaptItem = within(menu).getByRole('menuitem', {
        name: 'Adatta al riquadro',
      });
      fireEvent.click(adaptItem);

      // Then: Bob passa a fit-contain (con bande nere .video-fit-contain) e il menu si chiude
      expect(
        screen.queryByRole('menu', { name: 'Opzioni riquadro di Bob' }),
      ).toBeNull();
      expect(bobTile.querySelector('video.call-video')?.className).toContain(
        'fit-contain',
      );
      expect(bobTile.className).toContain('video-fit-contain');

      // When: tasto destro sul riquadro locale e poi verifica persistenza su spotlight ed expanded fullscreen
      fireEvent.contextMenu(localTile, { clientX: 60, clientY: 60 });
      fireEvent.click(
        screen.getByRole('menuitem', { name: 'Adatta al riquadro' }),
      );
      expect(localTile.querySelector('video.call-video')?.className).toContain(
        'fit-contain',
      );

      // Spotlight su Bob: la scelta fit-contain persiste
      fireEvent.click(
        screen.getByRole('button', { name: 'Metti in evidenza Bob' }),
      );
      const spotlightMain = container.querySelector(
        '.call-spotlight-main',
      ) as HTMLElement;
      expect(
        spotlightMain.querySelector('video.call-video')?.className,
      ).toContain('fit-contain');

      // Expanded fullscreen: la scelta fit-contain persiste e 1° Escape chiude il menu, 2° Escape chiude fullscreen
      rerender(renderStage(true));
      const expandedStage = document.body.querySelector(
        'body > section.call-stage.expanded',
      ) as HTMLElement;
      expect(
        expandedStage.querySelector(
          `[data-tile-key="${BOB_ID}"] video.call-video`,
        )?.className,
      ).toContain('fit-contain');

      // Apri il menu tramite pulsante top-right .call-tile-menu-trigger sullo schermo di Bob (default contain -> propone "Riempi riquadro")
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Opzioni riquadro di Schermo di Bob',
        }),
      );
      const screenMenu = screen.getByRole('menu', {
        name: 'Opzioni riquadro di Schermo di Bob',
      });
      expect(expandedStage.contains(screenMenu)).toBe(true);
      expect(
        within(screenMenu).getByRole('menuitem', { name: 'Riempi riquadro' }),
      ).toBeTruthy();

      // 1° Escape chiude il menu contestuale senza collassare expanded
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(
        screen.queryByRole('menu', {
          name: 'Opzioni riquadro di Schermo di Bob',
        }),
      ).toBeNull();
      expect(onToggleExpand).not.toHaveBeenCalled();

      // 2° Escape collassa expanded
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onToggleExpand).toHaveBeenCalledTimes(1);

      // Torna in docked e testa Shift+F10 su trigger + cambio schermo da contain a cover
      rerender(renderStage(false));
      const screenTrigger = screen.getByRole('button', {
        name: 'Metti in evidenza Schermo di Bob',
      });
      fireEvent.keyDown(screenTrigger, { key: 'F10', shiftKey: true });
      fireEvent.click(
        screen.getByRole('menuitem', { name: 'Riempi riquadro' }),
      );
      expect(
        container.querySelector(
          `[data-tile-key="${BOB_ID}::screen"] video.call-video`,
        )?.className,
      ).toContain('fit-cover');

      // Esci dallo spotlight per testare long-press mobile (450ms) senza ghost-click che attiva lo spotlight
      fireEvent.click(
        screen.getByRole('button', { name: 'Riduci riquadro di Bob' }),
      );
      expect(container.querySelector('.call-spotlight-layout')).toBeNull();

      const freshBobTile = container.querySelector(
        `[data-tile-key="${BOB_ID}"]`,
      ) as HTMLElement;
      fireEvent.pointerDown(freshBobTile, {
        pointerType: 'touch',
        pointerId: 7,
        isPrimary: true,
        clientX: 100,
        clientY: 100,
      });
      act(() => {
        vi.advanceTimersByTime(460);
      });
      expect(
        screen.getByRole('menu', { name: 'Opzioni riquadro di Bob' }),
      ).toBeTruthy();

      // Rilascio dito + ghost click sintetico sul trigger sottostante NON deve attivare lo spotlight
      fireEvent.pointerUp(document, { pointerType: 'touch', pointerId: 7 });
      fireEvent.click(
        screen.getByRole('button', { name: 'Metti in evidenza Bob' }),
      );
      expect(container.querySelector('.call-spotlight-layout')).toBeNull();

      // Riempi riquadro riporta Bob da contain a cover
      fireEvent.click(
        screen.getByRole('menuitem', { name: 'Riempi riquadro' }),
      );
      expect(
        freshBobTile.querySelector('video.call-video')?.className,
      ).toContain('fit-cover');
    } finally {
      vi.useRealTimers();
    }
  });

  it('verifica le nuove regole CSS di #33 e #34 in calls.css (position relative, griglia 3-tile, fit-contain/fit-cover dopo screen-share e menu assoluto z-index 30)', async () => {
    // Given: calls.css
    const fsSpecifier = 'node:fs';
    const pathSpecifier = 'node:path';
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      existsSync: (filePath: string) => boolean;
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
      resolve: (...segments: string[]) => string;
    };
    const cwd = (
      globalThis as unknown as { process: { cwd: () => string } }
    ).process.cwd();
    const candidate = [
      path.resolve(cwd, 'src/styles/calls.css'),
      path.resolve(cwd, 'frontend/src/styles/calls.css'),
    ].find(p => fs.existsSync(p));
    if (!candidate) throw new Error('Missing calls.css');
    const callsCss = fs.readFileSync(candidate, 'utf8');

    // Then: fit-contain e fit-cover vengono dichiarati DOPO .call-video.screen-share, .call-stage è relative, menu è absolute z-index 30, griglia 3-tile bilanciata
    const screenShareIdx = callsCss.indexOf('.call-video.screen-share');
    const fitContainIdx = callsCss.indexOf('.call-video.fit-contain');
    const fitCoverIdx = callsCss.indexOf('.call-video.fit-cover');
    expect(screenShareIdx).toBeGreaterThan(-1);
    expect(fitContainIdx).toBeGreaterThan(screenShareIdx);
    expect(fitCoverIdx).toBeGreaterThan(screenShareIdx);
    expect(callsCss).toMatch(/\.call-stage\s*\{[^}]*position:\s*relative\s*;/);
    expect(callsCss).toMatch(
      /\.call-tile-context-menu\s*\{[^}]*position:\s*absolute\s*;[^}]*z-index:\s*30\s*;/,
    );
    expect(callsCss).toMatch(
      /\.call-grid\[data-count='3'\]\s*>\s*\.call-tile\.is-screen-share:first-of-type\s*\{[^}]*grid-column:\s*1\s*\/\s*-1\s*;/,
    );
  });

  it('applica automaticamente fit-contain entrando in spotlight su un partecipante predefinito (fit-cover) e ripristina fit-cover all uscita', () => {
    // Given: chiamata video con Bob in modalità predefinita (fit-cover) e fotocamera attiva
    const localCamStream = makeFakeStream(true);
    const bobCamStream = makeFakeStream(true);
    const onChangeVideoFit = vi.fn();

    const { container } = render(
      <CallStage
        chiamata={buildCall({
          videoLocale: true,
          partecipanti: {
            [BOB_KEY]: {
              chiave: BOB_KEY,
              tacitusId: BOB_ID,
              deviceId: 'dev-bob',
              video: true,
              condivisioneSchermo: false,
              audioMuto: false,
              parlando: false,
              connesso: true,
            },
          },
        })}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        localStream={localCamStream}
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={key => (key === BOB_KEY ? bobCamStream : undefined)}
        onChangeParticipantVideoFit={onChangeVideoFit}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={10_000}
      />,
    );

    const bobTileInGrid = container.querySelector(
      `[data-tile-key="${BOB_ID}"]`,
    ) as HTMLElement;
    expect(
      bobTileInGrid.querySelector('video.call-video')?.className,
    ).toContain('fit-cover');
    expect(bobTileInGrid.className).not.toContain('video-fit-contain');

    // When: l'utente clicca su Bob per metterlo in evidenza (spotlight)
    fireEvent.click(
      screen.getByRole('button', { name: 'Metti in evidenza Bob' }),
    );

    // Then: Bob in spotlight passa automaticamente a fit-contain senza modificare la preferenza persistita
    const spotlightMain = container.querySelector(
      '.call-spotlight-main',
    ) as HTMLElement;
    expect(spotlightMain).not.toBeNull();
    const spotlightBobTile = spotlightMain.querySelector(
      `[data-tile-key="${BOB_ID}"]`,
    ) as HTMLElement;
    expect(spotlightBobTile.className).toContain('video-fit-contain');
    expect(
      spotlightBobTile.querySelector('video.call-video')?.className,
    ).toContain('fit-contain');
    expect(onChangeVideoFit).not.toHaveBeenCalled();

    // Then: il menu contestuale in spotlight riflette lo stato effettivo contain e propone "Riempi riquadro"
    fireEvent.contextMenu(spotlightBobTile, { clientX: 100, clientY: 100 });
    expect(
      screen.getByRole('menuitem', { name: 'Riempi riquadro' }),
    ).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });

    // When: l'utente clicca di nuovo su Bob per uscire dallo spotlight
    fireEvent.click(
      within(spotlightMain).getByRole('button', {
        name: 'Riduci riquadro di Bob',
      }),
    );

    // Then: Bob torna in griglia ripristinando automaticamente fit-cover
    expect(container.querySelector('.call-spotlight-layout')).toBeNull();
    const restoredBobTile = container.querySelector(
      `[data-tile-key="${BOB_ID}"]`,
    ) as HTMLElement;
    expect(
      restoredBobTile.querySelector('video.call-video')?.className,
    ).toContain('fit-cover');
    expect(restoredBobTile.className).not.toContain('video-fit-contain');
  });

  it('mantiene fit-contain in spotlight per un partecipante già impostato a contain in griglia, consente l override effimero a cover e ripristina contain all uscita', () => {
    // Given: chiamata video in cui Bob viene impostato manualmente su fit-contain in griglia
    const localCamStream = makeFakeStream(true);
    const bobCamStream = makeFakeStream(true);

    const { container } = render(
      <CallStage
        chiamata={buildCall({
          videoLocale: true,
          partecipanti: {
            [BOB_KEY]: {
              chiave: BOB_KEY,
              tacitusId: BOB_ID,
              deviceId: 'dev-bob',
              video: true,
              condivisioneSchermo: false,
              audioMuto: false,
              parlando: false,
              connesso: true,
            },
          },
        })}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        localStream={localCamStream}
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={key => (key === BOB_KEY ? bobCamStream : undefined)}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={10_000}
      />,
    );

    const gridBobTile = container.querySelector(
      `[data-tile-key="${BOB_ID}"]`,
    ) as HTMLElement;
    fireEvent.contextMenu(gridBobTile, { clientX: 80, clientY: 80 });
    fireEvent.click(
      screen.getByRole('menuitem', { name: 'Adatta al riquadro' }),
    );
    expect(gridBobTile.querySelector('video.call-video')?.className).toContain(
      'fit-contain',
    );

    // When: entra in spotlight su Bob -> è contain -> l'utente commuta temporaneamente a "Riempi riquadro" (cover)
    fireEvent.click(
      screen.getByRole('button', { name: 'Metti in evidenza Bob' }),
    );
    const spotlightMain = container.querySelector(
      '.call-spotlight-main',
    ) as HTMLElement;
    const spotlightBobTile = spotlightMain.querySelector(
      `[data-tile-key="${BOB_ID}"]`,
    ) as HTMLElement;
    expect(
      spotlightBobTile.querySelector('video.call-video')?.className,
    ).toContain('fit-contain');

    fireEvent.contextMenu(spotlightBobTile, { clientX: 120, clientY: 90 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Riempi riquadro' }));
    expect(
      spotlightBobTile.querySelector('video.call-video')?.className,
    ).toContain('fit-cover');

    // When: esce dallo spotlight
    fireEvent.click(
      within(spotlightMain).getByRole('button', {
        name: 'Riduci riquadro di Bob',
      }),
    );

    // Then: Bob torna in griglia con la sua impostazione precedente fit-contain intatta
    const restoredBobTile = container.querySelector(
      `[data-tile-key="${BOB_ID}"]`,
    ) as HTMLElement;
    expect(
      restoredBobTile.querySelector('video.call-video')?.className,
    ).toContain('fit-contain');
    expect(restoredBobTile.className).toContain('video-fit-contain');

    // When: rientra di nuovo in spotlight su Bob -> l'override effimero precedente è azzerato e torna fit-contain
    fireEvent.click(
      screen.getByRole('button', { name: 'Metti in evidenza Bob' }),
    );
    const freshSpotlightMain = container.querySelector(
      '.call-spotlight-main',
    ) as HTMLElement;
    expect(
      freshSpotlightMain.querySelector('video.call-video')?.className,
    ).toContain('fit-contain');
  });

  it('mostra feedback inequivocabile sul pulsante condivisione schermo (MonitorUp -> MonitorOff, data-active e .is-active) e sui controlli audio/video', () => {
    // Given: chiamata attiva con supportsScreenShare abilitato e condivisione schermo inizialmente spenta
    const renderCall = (overrides: Partial<ChiamataAttiva>) => (
      <CallStage
        chiamata={buildCall(overrides)}
        titolo="Bob"
        localTacitusId={ALICE_ID}
        localNome="Alice"
        resolveParticipantName={() => 'Bob'}
        getRemoteStream={() => undefined}
        supportsScreenShare
        onToggleScreenShare={vi.fn()}
        onToggleMute={vi.fn()}
        onToggleVideo={vi.fn()}
        onHangUp={vi.fn()}
        onToggleExpand={vi.fn()}
        nowMs={10_000}
      />
    );

    const { rerender } = render(
      renderCall({
        audioMuto: false,
        videoLocale: false,
        condivisioneSchermoLocale: false,
      }),
    );

    // Then: a riposo espone MonitorUp, data-active="false" e nessuna classe is-active (e data-off="false" sul mic)
    const micBtnOff = screen.getByRole('button', {
      name: 'Disattiva microfono',
    });
    const camBtnOff = screen.getByRole('button', { name: 'Attiva fotocamera' });
    const screenBtnIdle = screen.getByRole('button', {
      name: 'Condividi schermo',
    });
    expect(micBtnOff.getAttribute('data-off')).toBe('false');
    expect(camBtnOff.getAttribute('data-active')).toBe('false');
    expect(screenBtnIdle.getAttribute('data-active')).toBe('false');
    expect(screenBtnIdle.getAttribute('aria-pressed')).toBe('false');
    expect(screenBtnIdle.className).not.toContain('is-active');
    const idleIconSvg = screenBtnIdle.querySelector('svg');
    expect(idleIconSvg).not.toBeNull();
    expect(idleIconSvg?.className.baseVal).toContain('lucide-monitor-up');

    // When: attiva condivisione schermo, webcam e muto microfono
    rerender(
      renderCall({
        audioMuto: true,
        videoLocale: true,
        condivisioneSchermoLocale: true,
      }),
    );

    // Then: condivisione schermo usa MonitorOff + data-active="true" + .is-active; mic usa data-off="true"; cam usa data-active="true"
    const micBtnMuted = screen.getByRole('button', {
      name: 'Attiva microfono',
    });
    const camBtnActive = screen.getByRole('button', {
      name: 'Disattiva fotocamera',
    });
    const screenBtnActive = screen.getByRole('button', {
      name: 'Interrompi condivisione schermo',
    });
    expect(micBtnMuted.getAttribute('data-off')).toBe('true');
    expect(micBtnMuted.className).toContain('is-off');
    expect(camBtnActive.getAttribute('data-active')).toBe('true');
    expect(camBtnActive.className).toContain('is-active');
    expect(screenBtnActive.getAttribute('data-active')).toBe('true');
    expect(screenBtnActive.getAttribute('aria-pressed')).toBe('true');
    expect(screenBtnActive.className).toContain('is-active');
    const activeIconSvg = screenBtnActive.querySelector('svg');
    expect(activeIconSvg).not.toBeNull();
    expect(activeIconSvg?.className.baseVal).toContain('lucide-monitor-off');
  });
});

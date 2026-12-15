import { configureStore } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chiamateReducer } from '../../../application/store/chiamateSlice';
import {
  dispositiviReducer,
  dispositivoCollegatoAggiunto,
  dispositivoLocaleImpostato,
  presenzaDispositivoAggiornata,
} from '../../../application/store/dispositiviSlice';
import { chiavePartecipanteChiamata } from '../../../domain/chiamate';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId, type TacitusId } from '../../../domain/tacitusId';
import { fromBase64Url, toBase64Url } from '../../encoding/base64Url';
import type { RelayCommands } from '../../relay/relayConnection';
import type { CallRingtoneController } from '../callRingtone';
import { createCallManager, type CallCryptoPort } from '../callManager';
import { derivePerPeerEpochSecret } from '../sframeCodec';
import {
  canonicalSdpDtlsFingerprint,
  createBrowserWebRtcAdapter,
  extractSdpDtlsFingerprints,
  verifySdpDtlsFingerprint,
  type SFrameTransformHandle,
  type WebRtcAdapter,
  type WebRtcPeerConnectionPort,
} from '../webrtcAdapter';

const ALICE_ID = parseTacitusId('01234-56789-ABCDE-FGHJK-MNPQR0');
const BOB_ID = parseTacitusId('11234-56789-ABCDE-FGHJK-MNPQR1');
const CAROL_ID = parseTacitusId('21234-56789-ABCDE-FGHJK-MNPQR2');
const GROUP_ID = parseGroupId('31234-56789-ABCDE-FGHJK-MNPQR3');

const ALICE_FP = 'sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
const BOB_FP = 'sha-256 11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00';
const ROGUE_FP = 'sha-256 FF:FF:FF:FF:FF:FF:FF:FF:FF:FF:FF:FF:FF:FF:FF:FF';

const makeSdp = (fingerprint: string, type: 'offer' | 'answer'): string =>
  `v=0\r\no=- 123 1 IN IP4 127.0.0.1\r\ns=${type}\r\na=fingerprint:${fingerprint}\r\n`;

type FakeTrack = MediaStreamTrack & { stopped: boolean };

const createFakeTrack = (
  kind: 'audio' | 'video',
  id = `${kind}-${Math.random().toString(36).slice(2, 8)}`,
): FakeTrack => {
  const track = {
    id,
    kind,
    enabled: true,
    readyState: 'live',
    stopped: false,
    stop: vi.fn(() => {
      track.stopped = true;
      track.readyState = 'ended';
    }),
  };
  return track as unknown as FakeTrack;
};

const createFakeStream = (initialTracks: FakeTrack[]): MediaStream => {
  const tracks = [...initialTracks];
  return {
    id: `fake-stream-${Math.random().toString(36).slice(2, 8)}`,
    active: true,
    getTracks: () => [...tracks],
    getAudioTracks: () => tracks.filter(t => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter(t => t.kind === 'video'),
    addTrack: (track: MediaStreamTrack) => {
      if (!tracks.includes(track as FakeTrack)) {
        tracks.push(track as FakeTrack);
      }
    },
    removeTrack: (track: MediaStreamTrack) => {
      const idx = tracks.indexOf(track as FakeTrack);
      if (idx >= 0) tracks.splice(idx, 1);
    },
  } as unknown as MediaStream;
};

type FakeSender = RTCRtpSender & {
  track: MediaStreamTrack | null;
  replaceTrack: ReturnType<typeof vi.fn>;
};

type FakePeerConnectionHarness = {
  port: WebRtcPeerConnectionPort;
  senders: FakeSender[];
  closed: boolean;
  localDescriptions: RTCSessionDescriptionInit[];
  remoteDescriptions: RTCSessionDescriptionInit[];
  iceCandidatesAdded: RTCIceCandidateInit[];
  emitIceCandidate: (candidate: RTCIceCandidateInit) => void;
  emitRemoteTrack: (track: MediaStreamTrack, receiver?: RTCRtpReceiver) => void;
  emitConnectionState: (state: RTCPeerConnectionState) => void;
};

const createFakePeerConnection = (
  localFingerprint: string,
): FakePeerConnectionHarness => {
  const senders: FakeSender[] = [];
  let closed = false;
  let connectionState: RTCPeerConnectionState = 'new';
  let signalingState: RTCSignalingState = 'stable';
  let iceCb: ((c: RTCIceCandidateInit) => void) | undefined;
  let trackCb:
    | ((
        t: MediaStreamTrack,
        s: readonly MediaStream[],
        r?: RTCRtpReceiver,
      ) => void)
    | undefined;
  let connCb: ((s: RTCPeerConnectionState) => void) | undefined;

  const harness: FakePeerConnectionHarness = {
    senders,
    closed: false,
    localDescriptions: [],
    remoteDescriptions: [],
    iceCandidatesAdded: [],
    emitIceCandidate: candidate => iceCb?.(candidate),
    emitRemoteTrack: (track, receiver) => {
      trackCb?.(
        track,
        [],
        receiver ?? ({ track } as unknown as RTCRtpReceiver),
      );
    },
    emitConnectionState: next => {
      connectionState = next;
      connCb?.(next);
    },
    port: {
      createOffer: vi.fn(async () => ({
        type: 'offer' as const,
        sdp: makeSdp(localFingerprint, 'offer'),
      })),
      createAnswer: vi.fn(async () => ({
        type: 'answer' as const,
        sdp: makeSdp(localFingerprint, 'answer'),
      })),
      setLocalDescription: vi.fn(async desc => {
        if (desc) {
          harness.localDescriptions.push(desc);
          signalingState =
            desc.type === 'offer' ? 'have-local-offer' : 'stable';
        }
      }),
      setRemoteDescription: vi.fn(async desc => {
        harness.remoteDescriptions.push(desc);
        signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable';
      }),
      addIceCandidate: vi.fn(async candidate => {
        harness.iceCandidatesAdded.push(candidate);
      }),
      addTrack: vi.fn((track: MediaStreamTrack) => {
        const sender: FakeSender = {
          track,
          replaceTrack: vi.fn(async (next: MediaStreamTrack | null) => {
            sender.track = next;
          }),
        } as unknown as FakeSender;
        senders.push(sender);
        return sender;
      }),
      removeTrack: vi.fn((sender: RTCRtpSender) => {
        const idx = senders.indexOf(sender as FakeSender);
        if (idx >= 0) senders.splice(idx, 1);
      }),
      getSenders: () => [...senders],
      getReceivers: () => [],
      getConnectionState: () => connectionState,
      getSignalingState: () => signalingState,
      onIceCandidate: cb => {
        iceCb = cb;
      },
      onTrack: cb => {
        trackCb = cb;
      },
      onConnectionStateChange: cb => {
        connCb = cb;
      },
      onNegotiationNeeded: () => {},
      close: vi.fn(() => {
        closed = true;
        harness.closed = closed;
      }),
    },
  };
  return harness;
};

type FakeSFrameRecord = {
  senderKeys: Array<{ secret: Uint8Array; keyId: number }>;
  receiverKeys: Array<{ secret: Uint8Array; keyId: number }>;
  rawReceiverKeyRefs: Uint8Array[];
  passthroughCalls: boolean[];
  videoCodecs: string[];
  attachedSenders: number;
  attachedReceivers: number;
  closed: boolean;
};

const createFakeWebRtcEnvironment = (
  localFingerprint: string,
  supportsSFrame = true,
  options?: {
    failCreateSFrameTransform?: boolean;
    failAttachToSender?: boolean;
    failSecondAttachToReceiver?: boolean;
    sdpExtraLines?: string;
    supportsDisplayMedia?: boolean;
    statsReport?: Map<string, Record<string, unknown>>;
  },
) => {
  const peerConnections: FakePeerConnectionHarness[] = [];
  const sframeRecords: FakeSFrameRecord[] = [];
  const createdStreams: MediaStream[] = [];
  const speakingCallbacks: Array<(speaking: boolean) => void> = [];

  const adapter: WebRtcAdapter = {
    supportsSFrame: () => supportsSFrame,
    supportsDisplayMedia: () => options?.supportsDisplayMedia ?? true,
    createPeerConnection: vi.fn(() => {
      const pc = createFakePeerConnection(localFingerprint);
      if (options?.sdpExtraLines) {
        const extra = options.sdpExtraLines;
        pc.port.createOffer = vi.fn(async () => ({
          type: 'offer' as const,
          sdp: `${makeSdp(localFingerprint, 'offer')}${extra}`,
        }));
        pc.port.createAnswer = vi.fn(async () => ({
          type: 'answer' as const,
          sdp: `${makeSdp(localFingerprint, 'answer')}${extra}`,
        }));
      }
      if (options?.statsReport) {
        const report = options.statsReport as unknown as RTCStatsReport;
        pc.port.getStats = vi.fn(async () => report);
      }
      peerConnections.push(pc);
      return pc.port;
    }),
    createSFrameTransform: () => {
      if (!supportsSFrame || options?.failCreateSFrameTransform)
        return undefined;
      const record: FakeSFrameRecord = {
        senderKeys: [],
        receiverKeys: [],
        rawReceiverKeyRefs: [],
        passthroughCalls: [],
        videoCodecs: [],
        attachedSenders: 0,
        attachedReceivers: 0,
        closed: false,
      };
      sframeRecords.push(record);
      const handle: SFrameTransformHandle = {
        setSenderKey: (secret, keyId) => {
          record.senderKeys.push({ secret: new Uint8Array(secret), keyId });
        },
        setReceiverKey: (secret, keyId) => {
          record.rawReceiverKeyRefs.push(secret);
          record.receiverKeys.push({ secret: new Uint8Array(secret), keyId });
        },
        setPassthrough: enabled => {
          record.passthroughCalls.push(enabled);
        },
        setVideoCodec: codec => {
          record.videoCodecs.push(codec);
        },
        attachToSender: () => {
          if (options?.failAttachToSender) return false;
          record.attachedSenders += 1;
          return true;
        },
        attachToReceiver: () => {
          if (
            options?.failSecondAttachToReceiver &&
            record.attachedReceivers >= 1
          ) {
            return false;
          }
          record.attachedReceivers += 1;
          return true;
        },
        close: () => {
          record.closed = true;
        },
      };
      return handle;
    },
    getUserMedia: vi.fn(async constraints => {
      const tracks: FakeTrack[] = [];
      if (constraints.audio) tracks.push(createFakeTrack('audio'));
      if (constraints.video) tracks.push(createFakeTrack('video'));
      const stream = createFakeStream(tracks);
      createdStreams.push(stream);
      return stream;
    }),
    getDisplayMedia: vi.fn(async () => {
      const stream = createFakeStream([createFakeTrack('video', 'screen-1')]);
      createdStreams.push(stream);
      return stream;
    }),
    enumerateDevices: vi.fn(async () => ({
      audioInputs: [
        { deviceId: 'mic-1', label: 'Mic 1', kind: 'audioinput' as const },
        { deviceId: 'mic-2', label: 'Mic 2', kind: 'audioinput' as const },
      ],
      videoInputs: [
        { deviceId: 'cam-1', label: 'Cam 1', kind: 'videoinput' as const },
        { deviceId: 'cam-2', label: 'Cam 2', kind: 'videoinput' as const },
      ],
    })),
    createSpeakingMonitor: (_stream, onSpeakingChange) => {
      speakingCallbacks.push(onSpeakingChange);
      return () => {};
    },
  };

  return {
    adapter,
    peerConnections,
    sframeRecords,
    createdStreams,
    speakingCallbacks,
  };
};

const createFakeCrypto = (): CallCryptoPort => ({
  encrypt1to1: vi.fn((_peerId, payload) => `enc1:${payload}`),
  decrypt1to1: vi.fn((_peerId, body) => {
    if (!body.startsWith('enc1:')) throw new Error('Invalid ciphertext');
    return body.slice(5);
  }),
  encryptGroupSignal: vi.fn(
    (_groupId, _peerId, _devId, payload) => `encg:${payload}`,
  ),
  decryptGroupSignal: vi.fn((_groupId, _peerId, _devId, body) => {
    if (!body.startsWith('encg:')) throw new Error('Invalid group ciphertext');
    return body.slice(5);
  }),
});

const createFakeRelay = () => {
  const calls = {
    inviaInvitoChiamata: vi.fn(),
    accettaChiamata: vi.fn(),
    inviaIceChiamata: vi.fn(),
    terminaChiamata: vi.fn(),
    inviaStatoMediaChiamata: vi.fn(),
    entraChiamataGruppo: vi.fn(),
    esciChiamataGruppo: vi.fn(),
    inviaSegnaleChiamataGruppo: vi.fn(),
  };
  return {
    calls,
    relay: calls as unknown as RelayCommands,
  };
};

const createFakeRingtone = () => {
  const startIncoming = vi.fn<() => void>();
  const startOutgoing = vi.fn<() => void>();
  const stop = vi.fn<() => void>();
  const controller: CallRingtoneController = {
    startIncoming,
    startOutgoing,
    stop,
  };
  return {
    ...controller,
    startIncoming,
    startOutgoing,
    stop,
  };
};

const createTestHarness = (params: {
  tacitusId: TacitusId;
  deviceId?: string;
  fingerprint: string;
  supportsSFrame?: boolean;
  failCreateSFrameTransform?: boolean;
  failAttachToSender?: boolean;
  failSecondAttachToReceiver?: boolean;
  sdpExtraLines?: string;
  supportsDisplayMedia?: boolean;
  statsReport?: Map<string, Record<string, unknown>>;
  ringTimeoutMs?: number;
}) => {
  const store = configureStore({
    reducer: {
      chiamate: chiamateReducer,
      dispositivi: dispositiviReducer,
    },
  });
  if (params.deviceId) {
    store.dispatch(dispositivoLocaleImpostato(params.deviceId));
  }
  const webrtc = createFakeWebRtcEnvironment(
    params.fingerprint,
    params.supportsSFrame ?? true,
    {
      failCreateSFrameTransform: params.failCreateSFrameTransform,
      failAttachToSender: params.failAttachToSender,
      failSecondAttachToReceiver: params.failSecondAttachToReceiver,
      sdpExtraLines: params.sdpExtraLines,
      supportsDisplayMedia: params.supportsDisplayMedia,
      statsReport: params.statsReport,
    },
  );
  const crypto = createFakeCrypto();
  const relayHarness = createFakeRelay();
  const ringtone = createFakeRingtone();
  let nextSeed = 0x10;
  let now = 10_000;

  const manager = createCallManager({
    dispatch: store.dispatch,
    getState: store.getState,
    getIdentity: () => ({
      tacitusId: params.tacitusId,
      ...(params.deviceId ? { deviceId: params.deviceId } : {}),
    }),
    getRelay: () => relayHarness.relay,
    crypto,
    webrtc: webrtc.adapter,
    ringtone,
    clock: () => now,
    generateCallId: () => 'call-test-1',
    generateRandomBytes: len => {
      nextSeed += 1;
      return new Uint8Array(len).fill(nextSeed);
    },
    ringTimeoutMs: params.ringTimeoutMs,
  });

  return {
    store,
    webrtc,
    crypto,
    relay: relayHarness.calls,
    ringtone,
    manager,
    advanceClock: (ms: number) => {
      now += ms;
    },
  };
};

describe('callManager & webrtcAdapter', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('estrae e verifica le impronte DTLS SDP in modo case-insensitive e rileva impronte manomesse', () => {
    // Given: un SDP con impronta DTLS valida
    const sdp = makeSdp(ALICE_FP, 'offer');

    // When / Then: estrazione e verifica funzionano e rifiutano impronte diverse
    expect(extractSdpDtlsFingerprints(sdp)).toEqual([ALICE_FP]);
    expect(canonicalSdpDtlsFingerprint(sdp)).toBe(ALICE_FP);
    expect(verifySdpDtlsFingerprint(sdp, ALICE_FP.toLowerCase())).toBe(true);
    expect(verifySdpDtlsFingerprint(sdp, ROGUE_FP)).toBe(false);
    expect(verifySdpDtlsFingerprint('v=0\r\n', ALICE_FP)).toBe(false);
  });

  it('completa il flusso chiamata 1:1 E2EE (invite -> accept -> media -> mute/webcam/dispositivo -> hangup)', async () => {
    // Given: Alice e Bob pronti con adattatori WebRTC e cifratura 1:1
    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-alice',
      fingerprint: ALICE_FP,
    });
    const bob = createTestHarness({
      tacitusId: BOB_ID,
      deviceId: 'dev-bob',
      fingerprint: BOB_FP,
    });

    // When: Alice avvia una chiamata vocale verso Bob
    const started = await alice.manager.avviaChiamataContatto(BOB_ID, {
      video: false,
    });
    expect(started).toBe(true);
    expect(alice.ringtone.startOutgoing).toHaveBeenCalledTimes(1);
    expect(alice.store.getState().chiamate.chiamataAttiva).toMatchObject({
      callId: 'call-test-1',
      scopeKind: 'contatto',
      scopeId: BOB_ID,
      stato: 'in-uscita',
      modalitaE2ee: 'sframe-dtls',
    });

    // When: Bob riceve l'invito e accetta con video
    const inviteArg = alice.relay.inviaInvitoChiamata.mock.calls[0][0];
    expect(inviteArg.body.startsWith('enc1:')).toBe(true);

    bob.manager.gestisciChiamataRicevuta({
      fromId: ALICE_ID,
      fromDeviceId: 'dev-alice',
      callId: inviteArg.callId,
      video: inviteArg.video,
      body: inviteArg.body,
    });
    expect(bob.ringtone.startIncoming).toHaveBeenCalledTimes(1);
    expect(bob.store.getState().chiamate.chiamataInArrivo?.callId).toBe(
      'call-test-1',
    );

    const accepted = await bob.manager.accettaChiamataInArrivo({ video: true });
    expect(accepted).toBe(true);
    expect(bob.ringtone.stop).toHaveBeenCalled();
    expect(bob.webrtc.sframeRecords[0].receiverKeys).toHaveLength(1);
    expect(bob.webrtc.sframeRecords[0].senderKeys).toHaveLength(1);

    // When: Alice riceve l'accettazione da Bob
    const acceptArg = bob.relay.accettaChiamata.mock.calls[0][0];
    await alice.manager.gestisciChiamataAccettata({
      fromId: BOB_ID,
      fromDeviceId: 'dev-bob',
      callId: acceptArg.callId,
      video: acceptArg.video,
      body: acceptArg.body,
    });

    // Then: entrambi sono nello stato 'attiva' con chiavi SFrame mittente/ricevitore configurate
    expect(alice.ringtone.stop).toHaveBeenCalled();
    expect(alice.store.getState().chiamate.chiamataAttiva?.stato).toBe(
      'attiva',
    );
    expect(alice.webrtc.sframeRecords[0].receiverKeys).toHaveLength(1);

    const bobKey = chiavePartecipanteChiamata(BOB_ID, 'dev-bob');
    expect(
      alice.store.getState().chiamate.chiamataAttiva?.partecipanti[bobKey]
        ?.video,
    ).toBe(true);

    // When: Alice attiva mute e poi attiva la webcam (aggiungendo track video + rinegoziazione)
    await alice.manager.alternaMicrofono();
    expect(alice.store.getState().chiamate.chiamataAttiva?.audioMuto).toBe(
      true,
    );
    expect(alice.manager.getLocalStream()?.getAudioTracks()[0].enabled).toBe(
      false,
    );

    await alice.manager.alternaWebcam();
    expect(alice.store.getState().chiamate.chiamataAttiva?.videoLocale).toBe(
      true,
    );
    expect(alice.relay.inviaStatoMediaChiamata).toHaveBeenCalled();

    // When: Alice cambia microfono con replaceTrack senza interrompere la chiamata
    await alice.manager.cambiaDispositivoAudio('mic-2');
    expect(
      alice.webrtc.peerConnections[0].senders[0].replaceTrack,
    ).toHaveBeenCalledTimes(1);

    // When: Alice termina la chiamata
    alice.manager.terminaChiamata('hangup');

    // Then: risorse chiuse, SFrame worker chiuso, Redux pulito e hangup inviato
    expect(alice.relay.terminaChiamata).toHaveBeenCalledWith(
      expect.objectContaining({
        toId: BOB_ID,
        toDeviceId: 'dev-bob',
        callId: 'call-test-1',
        reason: 'hangup',
      }),
    );
    expect(alice.webrtc.peerConnections[0].closed).toBe(true);
    expect(alice.webrtc.sframeRecords[0].closed).toBe(true);
    expect(alice.store.getState().chiamate.chiamataAttiva).toBeUndefined();
    expect(alice.manager.getLocalStream()).toBeUndefined();

    bob.manager.dispose();
  });

  it('rifiuta offerte/risposte con impronta DTLS manomessa e auto-risponde busy se già in chiamata', async () => {
    // Given: Bob riceve una chiamata con SDP manomesso rispetto al campo firmato dtlsFingerprint
    const bob = createTestHarness({
      tacitusId: BOB_ID,
      deviceId: 'dev-bob',
      fingerprint: BOB_FP,
    });
    const tamperedOffer = JSON.stringify({
      kind: 'call.offer',
      sdp: makeSdp(ROGUE_FP, 'offer'),
      dtlsFingerprint: ALICE_FP,
      sframeKey: toBase64Url(new Uint8Array(32).fill(0x55)),
      keyId: 0,
      video: false,
    });

    bob.manager.gestisciChiamataRicevuta({
      fromId: ALICE_ID,
      callId: 'call-tampered',
      video: false,
      body: `enc1:${tamperedOffer}`,
    });

    // When: Bob prova ad accettare
    const accepted = await bob.manager.accettaChiamataInArrivo({
      video: false,
    });

    // Then: la chiamata è bloccata, decline inviato ed errore segnalato
    expect(accepted).toBe(false);
    expect(bob.store.getState().chiamate.chiamataAttiva).toBeUndefined();
    expect(bob.store.getState().chiamate.erroreChiamata).toContain(
      'Impronta crittografica',
    );
    expect(bob.relay.terminaChiamata).toHaveBeenCalledWith(
      expect.objectContaining({ callId: 'call-tampered', reason: 'decline' }),
    );

    // Given: Bob entra in una chiamata attiva e arriva un secondo invito
    await bob.manager.avviaChiamataContatto(ALICE_ID, { video: false });
    bob.relay.terminaChiamata.mockClear();

    // When: Carol chiama Bob mentre è già occupato
    bob.manager.gestisciChiamataRicevuta({
      fromId: CAROL_ID,
      callId: 'call-second',
      video: false,
      body: 'enc1:{}',
    });

    // Then: risponde automaticamente busy senza disturbare la chiamata attiva
    expect(bob.relay.terminaChiamata).toHaveBeenCalledWith(
      expect.objectContaining({
        toId: CAROL_ID,
        callId: 'call-second',
        reason: 'busy',
      }),
    );
    expect(bob.store.getState().chiamate.chiamataInArrivo).toBeUndefined();
    bob.manager.dispose();
  });

  it('scatta il timeout squillo dopo 45s se la chiamata 1:1 in uscita non riceve risposta', async () => {
    // Given: timer finti e chiamata in uscita
    vi.useFakeTimers();
    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      fingerprint: ALICE_FP,
      ringTimeoutMs: 45_000,
    });
    await alice.manager.avviaChiamataContatto(BOB_ID, { video: false });
    expect(alice.store.getState().chiamate.chiamataAttiva?.stato).toBe(
      'in-uscita',
    );

    // When: trascorrono 45 secondi
    vi.advanceTimersByTime(45_000);

    // Then: la chiamata viene terminata con reason 'timeout'
    expect(alice.relay.terminaChiamata).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: 'call-test-1',
        reason: 'timeout',
      }),
    );
    expect(alice.store.getState().chiamate.chiamataAttiva).toBeUndefined();
    expect(alice.store.getState().chiamate.erroreChiamata).toContain(
      'Nessuna risposta',
    );
    alice.manager.dispose();
  });

  it('gestisce chiamate di gruppo P2P con glare deterministico e rotazione chiave SFrame su join e leave (post-compromise security)', async () => {
    // Given: Alice e Bob entrano nella chiamata del gruppo
    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: ALICE_FP,
    });
    const bob = createTestHarness({
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: BOB_FP,
    });

    await alice.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await bob.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    expect(alice.relay.entraChiamataGruppo).toHaveBeenCalledWith(
      GROUP_ID,
      false,
    );

    // When: Alice riceve lo stato gruppo con Bob; poiché ALICE_ID < BOB_ID, Alice avvia l'offerta
    await alice.manager.gestisciStatoChiamataGruppo({
      groupId: GROUP_ID,
      participants: [
        { tacitusId: ALICE_ID, deviceId: 'dev-a', video: false },
        { tacitusId: BOB_ID, deviceId: 'dev-b', video: false },
      ],
    });
    await bob.manager.gestisciStatoChiamataGruppo({
      groupId: GROUP_ID,
      participants: [
        { tacitusId: ALICE_ID, deviceId: 'dev-a', video: false },
        { tacitusId: BOB_ID, deviceId: 'dev-b', video: false },
      ],
    });

    // Then: solo Alice invia l'offerta (zero glare!)
    expect(alice.relay.inviaSegnaleChiamataGruppo).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: GROUP_ID,
        toId: BOB_ID,
        signalKind: 'offer',
      }),
    );
    expect(bob.relay.inviaSegnaleChiamataGruppo).not.toHaveBeenCalled();

    // When: Bob riceve l'offerta di Alice e risponde con answer, e Alice riceve l'answer
    const offerCall = alice.relay.inviaSegnaleChiamataGruppo.mock.calls[0][0];
    await bob.manager.gestisciSegnaleChiamataGruppo({
      groupId: GROUP_ID,
      fromId: ALICE_ID,
      fromDeviceId: 'dev-a',
      signalKind: 'offer',
      body: offerCall.body,
    });
    const answerCall = bob.relay.inviaSegnaleChiamataGruppo.mock.calls[0][0];
    expect(answerCall.signalKind).toBe('answer');
    await alice.manager.gestisciSegnaleChiamataGruppo({
      groupId: GROUP_ID,
      fromId: BOB_ID,
      fromDeviceId: 'dev-b',
      signalKind: 'answer',
      body: answerCall.body,
    });

    // When: Carol entra nel gruppo -> Alice deve ruotare la chiave SFrame (epoca 0 -> 1) e distribuire media_key a Bob!
    alice.relay.inviaSegnaleChiamataGruppo.mockClear();
    await alice.manager.gestisciPartecipanteGruppoEntrato({
      groupId: GROUP_ID,
      tacitusId: CAROL_ID,
      deviceId: 'dev-c',
      video: true,
    });

    expect(alice.store.getState().chiamate.chiamataAttiva?.epocaChiave).toBe(1);
    const mediaKeyToBobOnJoin =
      alice.relay.inviaSegnaleChiamataGruppo.mock.calls.find(
        call => call[0].toId === BOB_ID && call[0].signalKind === 'media_key',
      );
    expect(mediaKeyToBobOnJoin).toBeDefined();

    // When: Bob applica la nuova chiave SFrame
    await bob.manager.gestisciSegnaleChiamataGruppo({
      groupId: GROUP_ID,
      fromId: ALICE_ID,
      fromDeviceId: 'dev-a',
      signalKind: 'media_key',
      body: mediaKeyToBobOnJoin![0].body,
    });
    expect(bob.webrtc.sframeRecords[0].receiverKeys.at(-1)?.keyId).toBe(1);

    // When: Carol esce dal gruppo -> Alice chiude PC di Carol, ruota epoca (1 -> 2), invia media_key SOLO a Bob (mai a Carol!)
    alice.relay.inviaSegnaleChiamataGruppo.mockClear();
    await alice.manager.gestisciPartecipanteGruppoUscito({
      groupId: GROUP_ID,
      tacitusId: CAROL_ID,
      deviceId: 'dev-c',
    });

    // Then: Carol rimossa, PC chiuso, epoca avanzata a 2, media_key distribuito solo a Bob
    const carolKey = chiavePartecipanteChiamata(CAROL_ID, 'dev-c');
    expect(
      alice.store.getState().chiamate.chiamataAttiva?.partecipanti[carolKey],
    ).toBeUndefined();
    expect(alice.store.getState().chiamate.chiamataAttiva?.epocaChiave).toBe(2);
    const sentSignalsAfterLeave =
      alice.relay.inviaSegnaleChiamataGruppo.mock.calls.map(c => c[0]);
    expect(
      sentSignalsAfterLeave.some(
        s => s.toId === BOB_ID && s.signalKind === 'media_key',
      ),
    ).toBe(true);
    expect(sentSignalsAfterLeave.some(s => s.toId === CAROL_ID)).toBe(false);

    alice.manager.dispose();
    bob.manager.dispose();
  });

  it('usa fallback dtls-verified senza SFrame, propaga speaking monitor e mappa errori permesso microfono', async () => {
    // Given: browser senza RTCRtpScriptTransform
    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      fingerprint: ALICE_FP,
      supportsSFrame: false,
    });

    // When: avvia una chiamata vocale e scatta l'indicatore speaking locale
    const started = await alice.manager.avviaChiamataContatto(BOB_ID, {
      video: false,
    });
    expect(started).toBe(true);
    expect(alice.store.getState().chiamate.chiamataAttiva?.modalitaE2ee).toBe(
      'dtls-verified',
    );
    expect(alice.webrtc.speakingCallbacks).toHaveLength(1);
    alice.webrtc.speakingCallbacks[0](true);
    expect(alice.store.getState().chiamate.chiamataAttiva?.parlandoLocale).toBe(
      true,
    );
    alice.webrtc.speakingCallbacks[0](false);
    expect(alice.store.getState().chiamate.chiamataAttiva?.parlandoLocale).toBe(
      false,
    );
    alice.manager.terminaChiamata('hangup');

    // Given: permesso microfono negato dall'utente
    const deniedErr = new Error('Permission denied');
    deniedErr.name = 'NotAllowedError';
    vi.mocked(alice.webrtc.adapter.getUserMedia).mockRejectedValueOnce(
      deniedErr,
    );

    // When: prova ad avviare una videochiamata
    const failed = await alice.manager.avviaChiamataContatto(BOB_ID, {
      video: true,
    });

    // Then: fallisce in modo pulito con messaggio italiano chiaro
    expect(failed).toBe(false);
    expect(alice.store.getState().chiamate.erroreChiamata).toBe(
      'Permesso per microfono o fotocamera negato.',
    );
    alice.manager.dispose();
  });

  it('deriva segreti SFrame per-peer distinti nelle chiamate di gruppo sia in offerta iniziale che dopo ratchet (B1)', async () => {
    // Given: Alice in chiamata di gruppo con Bob e Carol (ALICE < BOB < CAROL)
    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: ALICE_FP,
    });
    await alice.manager.entraChiamataGruppo(GROUP_ID, { video: false });

    // When: Alice si connette a Bob e Carol nella stessa epoca 0
    await alice.manager.gestisciStatoChiamataGruppo({
      groupId: GROUP_ID,
      participants: [
        { tacitusId: ALICE_ID, deviceId: 'dev-a', video: false },
        { tacitusId: BOB_ID, deviceId: 'dev-b', video: false },
        { tacitusId: CAROL_ID, deviceId: 'dev-c', video: false },
      ],
    });

    // Then: i due peer ricevono chiavi SFrame derivate strettamente distinte da 32 byte
    const bobOfferCall = alice.relay.inviaSegnaleChiamataGruppo.mock.calls.find(
      c => c[0].toId === BOB_ID && c[0].signalKind === 'offer',
    );
    const carolOfferCall =
      alice.relay.inviaSegnaleChiamataGruppo.mock.calls.find(
        c => c[0].toId === CAROL_ID && c[0].signalKind === 'offer',
      );
    expect(bobOfferCall).toBeDefined();
    expect(carolOfferCall).toBeDefined();

    const bobOffer = JSON.parse(bobOfferCall![0].body.slice(5));
    const carolOffer = JSON.parse(carolOfferCall![0].body.slice(5));
    const bobKey0 = fromBase64Url(bobOffer.sframeKey);
    const carolKey0 = fromBase64Url(carolOffer.sframeKey);
    expect(bobKey0).toHaveLength(32);
    expect(carolKey0).toHaveLength(32);
    expect(bobOffer.sframeKey).not.toBe(carolOffer.sframeKey);

    // And: coincidono esattamente con derivePerPeerEpochSecret rispetto al segreto base (fill(0x11))
    const rawEpoch0 = new Uint8Array(32).fill(0x11);
    const expectedBob0 = await derivePerPeerEpochSecret(
      rawEpoch0,
      chiavePartecipanteChiamata(BOB_ID, 'dev-b'),
    );
    const expectedCarol0 = await derivePerPeerEpochSecret(
      rawEpoch0,
      chiavePartecipanteChiamata(CAROL_ID, 'dev-c'),
    );
    expect(bobKey0).toEqual(expectedBob0);
    expect(carolKey0).toEqual(expectedCarol0);
    expect(alice.webrtc.sframeRecords[0].senderKeys[0].secret).toEqual(
      expectedBob0,
    );
    expect(alice.webrtc.sframeRecords[1].senderKeys[0].secret).toEqual(
      expectedCarol0,
    );

    // When: un quarto dispositivo entra nel gruppo provocando ratchet di epoca 0 -> 1
    alice.relay.inviaSegnaleChiamataGruppo.mockClear();
    await alice.manager.gestisciPartecipanteGruppoEntrato({
      groupId: GROUP_ID,
      tacitusId: CAROL_ID,
      deviceId: 'dev-c2',
      video: false,
    });

    // Then: Bob e Carol (dev-c) ricevono media_key distinti per la nuova epoca 1
    const bobMediaKey = alice.relay.inviaSegnaleChiamataGruppo.mock.calls.find(
      c => c[0].toId === BOB_ID && c[0].signalKind === 'media_key',
    );
    const carolMediaKey =
      alice.relay.inviaSegnaleChiamataGruppo.mock.calls.find(
        c =>
          c[0].toId === CAROL_ID &&
          c[0].toDeviceId === 'dev-c' &&
          c[0].signalKind === 'media_key',
      );
    expect(bobMediaKey).toBeDefined();
    expect(carolMediaKey).toBeDefined();
    const bobPayload1 = JSON.parse(bobMediaKey![0].body.slice(5));
    const carolPayload1 = JSON.parse(carolMediaKey![0].body.slice(5));
    expect(bobPayload1.keyId).toBe(1);
    expect(carolPayload1.keyId).toBe(1);
    expect(bobPayload1.sframeKey).not.toBe(carolPayload1.sframeKey);
    expect(alice.webrtc.sframeRecords[0].senderKeys.at(-1)?.secret).toEqual(
      fromBase64Url(bobPayload1.sframeKey),
    );
    expect(alice.webrtc.sframeRecords[1].senderKeys.at(-1)?.secret).toEqual(
      fromBase64Url(carolPayload1.sframeKey),
    );
    alice.manager.dispose();
  });

  it('negozia sframeSupported tra browser eterogenei (passthrough + downgrade dtls-verified) e riporta modalitaE2ee onesta se transform fallisce (B2)', async () => {
    // Given: Alice supporta SFrame, Bob NON supporta SFrame
    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: ALICE_FP,
      supportsSFrame: true,
    });
    const bob = createTestHarness({
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: BOB_FP,
      supportsSFrame: false,
    });

    // When: Alice chiama Bob e Bob accetta
    await alice.manager.avviaChiamataContatto(BOB_ID, { video: false });
    const inviteArg = alice.relay.inviaInvitoChiamata.mock.calls[0][0];
    expect(JSON.parse(inviteArg.body.slice(5)).sframeSupported).toBe(true);

    bob.manager.gestisciChiamataRicevuta({
      fromId: ALICE_ID,
      fromDeviceId: 'dev-a',
      callId: inviteArg.callId,
      video: false,
      body: inviteArg.body,
    });
    await bob.manager.accettaChiamataInArrivo({ video: false });
    const acceptArg = bob.relay.accettaChiamata.mock.calls[0][0];
    expect(JSON.parse(acceptArg.body.slice(5)).sframeSupported).toBe(false);
    expect(bob.store.getState().chiamate.chiamataAttiva?.modalitaE2ee).toBe(
      'dtls-verified',
    );

    await alice.manager.gestisciChiamataAccettata({
      fromId: BOB_ID,
      fromDeviceId: 'dev-b',
      callId: acceptArg.callId,
      video: false,
      body: acceptArg.body,
    });

    // Then: Alice attiva passthrough sul worker e aggiorna modalitaE2ee a dtls-verified
    expect(alice.webrtc.sframeRecords[0].passthroughCalls).toEqual([true]);
    expect(alice.store.getState().chiamate.chiamataAttiva?.modalitaE2ee).toBe(
      'dtls-verified',
    );
    alice.manager.dispose();
    bob.manager.dispose();

    // Given: reverse heterogeneous 1:1 — offerer invia offerta legacy senza sframeSupported, answerer supporta SFrame
    const legacyBob = createTestHarness({
      tacitusId: BOB_ID,
      deviceId: 'dev-b-legacy',
      fingerprint: BOB_FP,
      supportsSFrame: true,
    });
    legacyBob.manager.gestisciChiamataRicevuta({
      fromId: ALICE_ID,
      fromDeviceId: 'dev-a-legacy',
      callId: 'call-legacy-offer',
      video: false,
      body: `enc1:${JSON.stringify({
        kind: 'call.offer',
        sdp: makeSdp(ALICE_FP, 'offer'),
        dtlsFingerprint: ALICE_FP,
        sframeKey: toBase64Url(new Uint8Array(32).fill(0x2a)),
        keyId: 0,
        video: false,
      })}`,
    });
    await legacyBob.manager.accettaChiamataInArrivo({ video: false });
    expect(legacyBob.webrtc.sframeRecords).toHaveLength(0);
    expect(
      legacyBob.store.getState().chiamate.chiamataAttiva?.modalitaE2ee,
    ).toBe('dtls-verified');
    expect(
      JSON.parse(legacyBob.relay.accettaChiamata.mock.calls[0][0].body.slice(5))
        .sframeSupported,
    ).toBe(false);
    legacyBob.manager.dispose();

    // Given: chiamata di gruppo eterogenea — Alice e Bob hanno SFrame, Carol risponde sframeSupported: false
    const grpAlice = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: ALICE_FP,
      supportsSFrame: true,
    });
    await grpAlice.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await grpAlice.manager.gestisciStatoChiamataGruppo({
      groupId: GROUP_ID,
      participants: [
        { tacitusId: ALICE_ID, deviceId: 'dev-a', video: false },
        { tacitusId: BOB_ID, deviceId: 'dev-b', video: false },
        { tacitusId: CAROL_ID, deviceId: 'dev-c', video: false },
      ],
    });
    await grpAlice.manager.gestisciSegnaleChiamataGruppo({
      groupId: GROUP_ID,
      fromId: BOB_ID,
      fromDeviceId: 'dev-b',
      signalKind: 'answer',
      body: `encg:${JSON.stringify({
        kind: 'answer',
        sdp: makeSdp(BOB_FP, 'answer'),
        dtlsFingerprint: BOB_FP,
        sframeKey: toBase64Url(new Uint8Array(32).fill(0x41)),
        keyId: 0,
        video: false,
        audioMuto: false,
        sframeSupported: true,
      })}`,
    });
    expect(
      grpAlice.store.getState().chiamate.chiamataAttiva?.modalitaE2ee,
    ).toBe('sframe-dtls');
    await grpAlice.manager.gestisciSegnaleChiamataGruppo({
      groupId: GROUP_ID,
      fromId: CAROL_ID,
      fromDeviceId: 'dev-c',
      signalKind: 'answer',
      body: `encg:${JSON.stringify({
        kind: 'answer',
        sdp: makeSdp(ROGUE_FP, 'answer'),
        dtlsFingerprint: ROGUE_FP,
        sframeKey: toBase64Url(new Uint8Array(32).fill(0x42)),
        keyId: 0,
        video: false,
        audioMuto: false,
        sframeSupported: false,
      })}`,
    });
    expect(grpAlice.webrtc.sframeRecords[0].passthroughCalls).toEqual([]);
    expect(grpAlice.webrtc.sframeRecords[1].passthroughCalls).toEqual([true]);
    expect(
      grpAlice.store.getState().chiamate.chiamataAttiva?.modalitaE2ee,
    ).toBe('dtls-verified');
    await grpAlice.manager.gestisciPartecipanteGruppoUscito({
      groupId: GROUP_ID,
      tacitusId: CAROL_ID,
      deviceId: 'dev-c',
    });
    expect(
      grpAlice.store.getState().chiamate.chiamataAttiva?.modalitaE2ee,
    ).toBe('sframe-dtls');
    grpAlice.manager.dispose();

    // Given: Alice ha supportsSFrame() === true ma createSFrameTransform() fallisce (restituisce undefined)
    const brokenWorker = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a2',
      fingerprint: ALICE_FP,
      supportsSFrame: true,
      failCreateSFrameTransform: true,
    });
    await brokenWorker.manager.avviaChiamataContatto(BOB_ID, { video: false });
    const brokenInvite =
      brokenWorker.relay.inviaInvitoChiamata.mock.calls[0][0];
    expect(
      brokenWorker.store.getState().chiamate.chiamataAttiva?.modalitaE2ee,
    ).toBe('dtls-verified');
    expect(JSON.parse(brokenInvite.body.slice(5)).sframeSupported).toBe(false);
    brokenWorker.manager.dispose();

    // Given: Alice ha supportsSFrame() === true ma attachToSender() restituisce false
    const failedAttach = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a3',
      fingerprint: ALICE_FP,
      supportsSFrame: true,
      failAttachToSender: true,
    });
    await failedAttach.manager.avviaChiamataContatto(BOB_ID, { video: false });
    const failedAttachInvite =
      failedAttach.relay.inviaInvitoChiamata.mock.calls[0][0];
    expect(
      failedAttach.store.getState().chiamate.chiamataAttiva?.modalitaE2ee,
    ).toBe('dtls-verified');
    expect(JSON.parse(failedAttachInvite.body.slice(5)).sframeSupported).toBe(
      false,
    );
    failedAttach.manager.dispose();
  });

  it('ignora un secondo call.accept concorrente o tardivo da un altro dispositivo e invia hangup al dispositivo perdente (H2)', async () => {
    // Given: Alice chiama Bob e due dispositivi di Bob rispondono alla stessa chiamata
    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: ALICE_FP,
    });
    await alice.manager.avviaChiamataContatto(BOB_ID, { video: false });

    const makeAnswerBody = (fp: string, seed: number) =>
      `enc1:${JSON.stringify({
        kind: 'call.answer',
        sdp: makeSdp(fp, 'answer'),
        dtlsFingerprint: fp,
        sframeKey: toBase64Url(new Uint8Array(32).fill(seed)),
        keyId: 0,
        video: false,
        sframeSupported: true,
      })}`;

    // When: dev-bob-1 accetta per primo, poi dev-bob-2 invia un call.accept tardivo
    await alice.manager.gestisciChiamataAccettata({
      fromId: BOB_ID,
      fromDeviceId: 'dev-bob-1',
      callId: 'call-test-1',
      video: false,
      body: makeAnswerBody(BOB_FP, 0x31),
    });
    await alice.manager.gestisciChiamataAccettata({
      fromId: BOB_ID,
      fromDeviceId: 'dev-bob-2',
      callId: 'call-test-1',
      video: false,
      body: makeAnswerBody(ROGUE_FP, 0x32),
    });

    // Then: solo la risposta di dev-bob-1 è stata applicata e dev-bob-2 ha ricevuto call.hangup(reason: 'hangup')
    expect(alice.webrtc.peerConnections[0].remoteDescriptions).toHaveLength(1);
    expect(alice.store.getState().chiamate.chiamataAttiva?.peerDeviceId).toBe(
      'dev-bob-1',
    );
    expect(alice.webrtc.sframeRecords[0].receiverKeys).toHaveLength(1);
    expect(alice.webrtc.sframeRecords[0].receiverKeys[0].secret).toEqual(
      new Uint8Array(32).fill(0x31),
    );
    expect(alice.relay.terminaChiamata).toHaveBeenCalledWith({
      toId: BOB_ID,
      toDeviceId: 'dev-bob-2',
      callId: 'call-test-1',
      reason: 'hangup',
    });
    alice.manager.dispose();

    // Given: race CONCORRENTE durante decrypt1to1 asincrono
    const aliceRace = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: ALICE_FP,
    });
    let releaseFirstDecrypt!: (value: string) => void;
    vi.mocked(aliceRace.crypto.decrypt1to1).mockImplementationOnce(
      () =>
        new Promise<string>(resolve => {
          releaseFirstDecrypt = resolve;
        }),
    );
    await aliceRace.manager.avviaChiamataContatto(BOB_ID, { video: false });
    const firstPromise = aliceRace.manager.gestisciChiamataAccettata({
      fromId: BOB_ID,
      fromDeviceId: 'dev-bob-1',
      callId: 'call-test-1',
      video: false,
      body: makeAnswerBody(BOB_FP, 0x33),
    });
    const secondPromise = aliceRace.manager.gestisciChiamataAccettata({
      fromId: BOB_ID,
      fromDeviceId: 'dev-bob-2',
      callId: 'call-test-1',
      video: false,
      body: makeAnswerBody(ROGUE_FP, 0x34),
    });
    releaseFirstDecrypt(makeAnswerBody(BOB_FP, 0x33).slice(5));
    await Promise.all([firstPromise, secondPromise]);

    expect(aliceRace.webrtc.peerConnections[0].remoteDescriptions).toHaveLength(
      1,
    );
    expect(
      aliceRace.store.getState().chiamate.chiamataAttiva?.peerDeviceId,
    ).toBe('dev-bob-1');
    expect(aliceRace.relay.terminaChiamata).toHaveBeenCalledWith({
      toId: BOB_ID,
      toDeviceId: 'dev-bob-2',
      callId: 'call-test-1',
      reason: 'hangup',
    });
    aliceRace.manager.dispose();
  });

  it('serializza i ratchet di gruppo concorrenti nella coda groupEpochQueue senza chiavi interleaved o perdute (H3)', async () => {
    // Given: Alice e Bob sono già nella chiamata di gruppo (epoca 0)
    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: ALICE_FP,
    });
    await alice.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await alice.manager.gestisciStatoChiamataGruppo({
      groupId: GROUP_ID,
      participants: [
        { tacitusId: ALICE_ID, deviceId: 'dev-a', video: false },
        { tacitusId: BOB_ID, deviceId: 'dev-b', video: false },
      ],
    });
    alice.relay.inviaSegnaleChiamataGruppo.mockClear();

    // When: Carol entra e subito dopo (concorrentemente) un altro evento provoca un secondo ratchet
    await Promise.all([
      alice.manager.gestisciPartecipanteGruppoEntrato({
        groupId: GROUP_ID,
        tacitusId: CAROL_ID,
        deviceId: 'dev-c',
        video: false,
      }),
      alice.manager.gestisciPartecipanteGruppoUscito({
        groupId: GROUP_ID,
        tacitusId: CAROL_ID,
        deviceId: 'dev-c',
      }),
    ]);

    // Then: epoca avanzata monotonicamente a 2 e i media_key inviati a Bob sono in ordine stretto (keyId 1, poi 2)
    expect(alice.store.getState().chiamate.chiamataAttiva?.epocaChiave).toBe(2);
    const bobMediaKeys = alice.relay.inviaSegnaleChiamataGruppo.mock.calls
      .filter(c => c[0].toId === BOB_ID && c[0].signalKind === 'media_key')
      .map(c => JSON.parse(c[0].body.slice(5)));
    expect(bobMediaKeys.map(k => k.keyId)).toEqual([1, 2]);
    expect(bobMediaKeys[0].sframeKey).not.toBe(bobMediaKeys[1].sframeKey);
    alice.manager.dispose();
  });

  it('acquisisce getUserMedia prima di decifrare call.offer così un rifiuto microfono non consuma il Double Ratchet (H4)', async () => {
    // Given: Bob riceve una chiamata valida ma il primo tentativo getUserMedia fallisce (permesso negato)
    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: ALICE_FP,
    });
    const bob = createTestHarness({
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: BOB_FP,
    });

    await alice.manager.avviaChiamataContatto(BOB_ID, { video: false });
    const inviteArg = alice.relay.inviaInvitoChiamata.mock.calls[0][0];

    bob.manager.gestisciChiamataRicevuta({
      fromId: ALICE_ID,
      fromDeviceId: 'dev-a',
      callId: inviteArg.callId,
      video: false,
      body: inviteArg.body,
    });

    const deniedErr = new Error('Permission denied');
    deniedErr.name = 'NotAllowedError';
    vi.mocked(bob.webrtc.adapter.getUserMedia).mockRejectedValueOnce(deniedErr);

    // When: primo tentativo di accettazione fallisce per microfono negato
    const firstAttempt = await bob.manager.accettaChiamataInArrivo({
      video: false,
    });

    // Then: decrypt1to1 NON è stato invocato e la chiamata in arrivo è ancora ritentabile
    expect(firstAttempt).toBe(false);
    expect(bob.crypto.decrypt1to1).toHaveBeenCalledTimes(0);
    expect(bob.store.getState().chiamate.chiamataInArrivo?.callId).toBe(
      inviteArg.callId,
    );

    // When: l'utente concede il permesso e ritenta di accettare
    const secondAttempt = await bob.manager.accettaChiamataInArrivo({
      video: false,
    });

    // Then: decifra una sola volta e la chiamata si avvia regolarmente
    expect(secondAttempt).toBe(true);
    expect(bob.crypto.decrypt1to1).toHaveBeenCalledTimes(1);
    expect(bob.store.getState().chiamate.chiamataAttiva?.stato).toBe('attiva');
    alice.manager.dispose();
    bob.manager.dispose();
  });

  it('sopprime auto-busy se esistono altri dispositivi gemelli online e invia busy solo se è unico dispositivo online (M5)', async () => {
    // Given: Bob (dev-b1) è già in chiamata e ha un dispositivo gemello dev-b2 online
    const bob = createTestHarness({
      tacitusId: BOB_ID,
      deviceId: 'dev-b1',
      fingerprint: BOB_FP,
    });
    bob.store.dispatch(
      dispositivoCollegatoAggiunto({
        deviceId: 'dev-b1',
        label: 'Laptop',
        devicePublicKey: 'pk1',
        epoch: 1,
        online: true,
      }),
    );
    bob.store.dispatch(
      dispositivoCollegatoAggiunto({
        deviceId: 'dev-b2',
        label: 'Phone',
        devicePublicKey: 'pk2',
        epoch: 1,
        online: true,
      }),
    );
    await bob.manager.avviaChiamataContatto(ALICE_ID, { video: false });
    bob.relay.terminaChiamata.mockClear();

    // When: Carol chiama Bob mentre dev-b2 è online
    bob.manager.gestisciChiamataRicevuta({
      fromId: CAROL_ID,
      callId: 'call-while-sibling-online',
      video: false,
      body: 'enc1:{}',
    });

    // Then: dev-b1 ignora silenziosamente senza inviare busy (così dev-b2 può squillare)
    expect(bob.relay.terminaChiamata).not.toHaveBeenCalled();

    // When: dev-b2 va offline e arriva una nuova chiamata
    bob.store.dispatch(
      presenzaDispositivoAggiornata({
        deviceId: 'dev-b2',
        label: 'Phone',
        online: false,
      }),
    );
    bob.manager.gestisciChiamataRicevuta({
      fromId: CAROL_ID,
      callId: 'call-when-sole-device',
      video: false,
      body: 'enc1:{}',
    });

    // Then: essendo l'unico dispositivo online, risponde busy
    expect(bob.relay.terminaChiamata).toHaveBeenCalledWith(
      expect.objectContaining({
        toId: CAROL_ID,
        callId: 'call-when-sole-device',
        reason: 'busy',
      }),
    );
    bob.manager.dispose();
  });

  it('azzera in memoria tutti i buffer segreti SFrame ricevuti dopo l’installazione (M7)', async () => {
    // Given: chiamata 1:1 e chiamata di gruppo con scambio di chiavi SFrame
    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: ALICE_FP,
    });
    const bob = createTestHarness({
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: BOB_FP,
    });

    await alice.manager.avviaChiamataContatto(BOB_ID, { video: false });
    const inviteArg = alice.relay.inviaInvitoChiamata.mock.calls[0][0];
    bob.manager.gestisciChiamataRicevuta({
      fromId: ALICE_ID,
      fromDeviceId: 'dev-a',
      callId: inviteArg.callId,
      video: false,
      body: inviteArg.body,
    });
    await bob.manager.accettaChiamataInArrivo({ video: false });
    const acceptArg = bob.relay.accettaChiamata.mock.calls[0][0];
    await alice.manager.gestisciChiamataAccettata({
      fromId: BOB_ID,
      fromDeviceId: 'dev-b',
      callId: acceptArg.callId,
      video: false,
      body: acceptArg.body,
    });

    // Then: i buffer Uint8Array originali passati a setReceiverKey sono stati azzerati (tutti zeri)
    expect(bob.webrtc.sframeRecords[0].rawReceiverKeyRefs).toHaveLength(1);
    expect(
      bob.webrtc.sframeRecords[0].rawReceiverKeyRefs[0].every(b => b === 0),
    ).toBe(true);
    expect(alice.webrtc.sframeRecords[0].rawReceiverKeyRefs).toHaveLength(1);
    expect(
      alice.webrtc.sframeRecords[0].rawReceiverKeyRefs[0].every(b => b === 0),
    ).toBe(true);

    alice.manager.terminaChiamata('hangup');
    bob.manager.terminaChiamata('hangup');

    // Given: anche nei segnali di gruppo (offer, answer, media_key)
    await alice.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await bob.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await alice.manager.gestisciStatoChiamataGruppo({
      groupId: GROUP_ID,
      participants: [
        { tacitusId: ALICE_ID, deviceId: 'dev-a', video: false },
        { tacitusId: BOB_ID, deviceId: 'dev-b', video: false },
      ],
    });
    const offerCall = alice.relay.inviaSegnaleChiamataGruppo.mock.calls[0][0];
    await bob.manager.gestisciSegnaleChiamataGruppo({
      groupId: GROUP_ID,
      fromId: ALICE_ID,
      fromDeviceId: 'dev-a',
      signalKind: 'offer',
      body: offerCall.body,
    });
    const answerCall = bob.relay.inviaSegnaleChiamataGruppo.mock.calls[0][0];
    await alice.manager.gestisciSegnaleChiamataGruppo({
      groupId: GROUP_ID,
      fromId: BOB_ID,
      fromDeviceId: 'dev-b',
      signalKind: 'answer',
      body: answerCall.body,
    });
    await bob.manager.gestisciSegnaleChiamataGruppo({
      groupId: GROUP_ID,
      fromId: ALICE_ID,
      fromDeviceId: 'dev-a',
      signalKind: 'media_key',
      body: `encg:${JSON.stringify({
        kind: 'media_key',
        sframeKey: toBase64Url(new Uint8Array(32).fill(0x77)),
        keyId: 1,
      })}`,
    });

    // Then: tutti i buffer ricevuti nei 3 segnali di gruppo sono stati azzerati
    const bobGroupRefs = bob.webrtc.sframeRecords[1].rawReceiverKeyRefs;
    const aliceGroupRefs = alice.webrtc.sframeRecords[1].rawReceiverKeyRefs;
    expect(bobGroupRefs).toHaveLength(2);
    expect(bobGroupRefs.every(buf => buf.every(b => b === 0))).toBe(true);
    expect(aliceGroupRefs).toHaveLength(1);
    expect(aliceGroupRefs[0].every(b => b === 0)).toBe(true);

    alice.manager.dispose();
    bob.manager.dispose();
  });

  it('rifiuta impronte DTLS deboli (md5/sha-1) ed esegue rollback sul peer polite in caso di glare di gruppo (M8)', async () => {
    // Given: SDP con algoritmi deboli vs forti
    const md5Sdp = makeSdp(
      'md5 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
      'offer',
    );
    const sha1Sdp = makeSdp(
      'sha-1 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
      'offer',
    );
    const sha384Fp = 'sha-384 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
    const sha512Fp = 'sha-512 11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00';

    // When / Then: md5 e sha-1 vengono rifiutati, sha-256/384/512 accettati
    expect(extractSdpDtlsFingerprints(md5Sdp)).toEqual([]);
    expect(extractSdpDtlsFingerprints(sha1Sdp)).toEqual([]);
    expect(
      verifySdpDtlsFingerprint(
        sha1Sdp,
        'sha-1 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
      ),
    ).toBe(false);
    expect(extractSdpDtlsFingerprints(makeSdp(sha384Fp, 'offer'))).toEqual([
      sha384Fp,
    ]);
    expect(extractSdpDtlsFingerprints(makeSdp(sha512Fp, 'offer'))).toEqual([
      sha512Fp,
    ]);

    // Given: Bob (polite, BOB_ID > ALICE_ID) ha un'offerta locale pendente (have-local-offer) quando arriva l'offerta di Alice
    const bob = createTestHarness({
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: BOB_FP,
    });
    await bob.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await bob.manager.gestisciStatoChiamataGruppo({
      groupId: GROUP_ID,
      participants: [
        { tacitusId: ALICE_ID, deviceId: 'dev-a', video: false },
        { tacitusId: BOB_ID, deviceId: 'dev-b', video: false },
      ],
    });
    const bobPc = bob.webrtc.peerConnections[0];
    await bobPc.port.setLocalDescription({
      type: 'offer',
      sdp: makeSdp(BOB_FP, 'offer'),
    });
    expect(bobPc.port.getSignalingState()).toBe('have-local-offer');

    // When: arriva l'offerta di Alice in glare
    await bob.manager.gestisciSegnaleChiamataGruppo({
      groupId: GROUP_ID,
      fromId: ALICE_ID,
      fromDeviceId: 'dev-a',
      signalKind: 'offer',
      body: `encg:${JSON.stringify({
        kind: 'offer',
        sdp: makeSdp(ALICE_FP, 'offer'),
        dtlsFingerprint: ALICE_FP,
        sframeKey: toBase64Url(new Uint8Array(32).fill(0x51)),
        keyId: 0,
        video: false,
        audioMuto: false,
        sframeSupported: true,
      })}`,
    });

    // Then: Bob ha eseguito rollback della localDescription prima di applicare l'offerta remota e rispondere
    const localDescTypes = bobPc.localDescriptions.map(d => d.type);
    expect(localDescTypes).toEqual(['offer', 'rollback', 'answer']);
    expect(bobPc.remoteDescriptions).toHaveLength(1);
    expect(bobPc.remoteDescriptions[0].type).toBe('offer');
    bob.manager.dispose();
  });

  it('chiude AudioContext nel catch di createSpeakingMonitor se createMediaStreamSource lancia (L1)', () => {
    // Given: un AudioContext finto in cui createMediaStreamSource lancia un errore
    const closeSpy = vi.fn().mockResolvedValue(undefined);
    class FailingAudioContext {
      createMediaStreamSource = () => {
        throw new Error('stream source failed');
      };
      createAnalyser = vi.fn();
      close = closeSpy;
    }
    vi.stubGlobal('AudioContext', FailingAudioContext);
    const adapter = createBrowserWebRtcAdapter();
    const fakeStream = createFakeStream([createFakeTrack('audio')]);

    // When: avviamo createSpeakingMonitor
    const stop = adapter.createSpeakingMonitor(fakeStream, vi.fn());

    // Then: AudioContext viene chiuso immediatamente nel catch senza leak
    expect(closeSpy).toHaveBeenCalledTimes(1);
    stop();
    vi.unstubAllGlobals();
  });

  it('notifica il codec video SDP a SFrame, mantiene sframeActive idempotente su rinegoziazione e pota track video stale con listener onunmute/onended (RC-1, RC-6, RC-10)', async () => {
    // Given: SDP con m=video H264/90000 e un receiver già agganciato
    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: ALICE_FP,
      sdpExtraLines:
        'm=video 9 UDP/TLS/RTP/SAVPF 102 96\r\na=rtpmap:96 VP8/90000\r\na=rtpmap:102 H264/90000\r\n',
      failSecondAttachToReceiver: true,
    });

    // When: Alice avvia una videochiamata e riceve prima un track video-1 e poi una sostituzione video-2 sullo stesso receiver
    await alice.manager.avviaChiamataContatto(BOB_ID, { video: true });
    expect(alice.webrtc.sframeRecords[0].videoCodecs).toContain('H264');

    const pc = alice.webrtc.peerConnections[0];
    const sharedReceiver = { track: null } as unknown as RTCRtpReceiver;
    const staleVideoTrack = createFakeTrack('video', 'video-stale-1');
    const freshVideoTrack = createFakeTrack('video', 'video-fresh-2');

    // Emit track 1 and track 2 on the same receiver (simulating renegotiation ontrack)
    pc.emitRemoteTrack(staleVideoTrack, sharedReceiver);
    const versionBeforeSecond = alice.manager.getStreamsVersion();
    pc.emitRemoteTrack(freshVideoTrack, sharedReceiver);

    // Then: video-stale-1 è stato potato, solo video-fresh-2 resta nel remoteStream e onunmute/onended svegliano gli subscriber
    const bobKey = chiavePartecipanteChiamata(BOB_ID);
    const remoteTracks = alice.manager
      .getRemoteStream(bobKey)
      ?.getVideoTracks();
    expect(remoteTracks?.map(t => t.id)).toEqual(['video-fresh-2']);
    expect(alice.manager.getStreamsVersion()).toBeGreaterThan(
      versionBeforeSecond,
    );

    // Re-attaching the exact same receiver never downgrades sframeActive even if shim returns false on 2nd call
    expect(alice.store.getState().chiamate.chiamataAttiva?.modalitaE2ee).toBe(
      'sframe-dtls',
    );
    const versionBeforeUnmute = alice.manager.getStreamsVersion();
    freshVideoTrack.onunmute?.(new Event('unmute'));
    expect(alice.manager.getStreamsVersion()).toBe(versionBeforeUnmute + 1);
    freshVideoTrack.onended?.(new Event('ended'));
    expect(alice.manager.getStreamsVersion()).toBe(versionBeforeUnmute + 2);

    alice.manager.dispose();
  });

  it('usa constraint video mobile con fallback su OverconstrainedError, rilascia la camera prima del cambio dispositivo e serializza doppi tap webcam (RC-2)', async () => {
    // Given: webcam che rifiuta la prima richiesta con OverconstrainedError
    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: ALICE_FP,
    });
    const overconstrained = new Error('Overconstrained');
    overconstrained.name = 'OverconstrainedError';
    vi.mocked(alice.webrtc.adapter.getUserMedia).mockRejectedValueOnce(
      overconstrained,
    );

    // When: Alice avvia una videochiamata
    const started = await alice.manager.avviaChiamataContatto(BOB_ID, {
      video: true,
    });

    // Then: prima tenta 720p@24-30fps facingMode:'user', poi esegue fallback a { video: true }
    expect(started).toBe(true);
    expect(alice.webrtc.adapter.getUserMedia).toHaveBeenNthCalledWith(1, {
      audio: true,
      video: {
        width: { ideal: 1280, max: 1280 },
        height: { ideal: 720, max: 720 },
        frameRate: { ideal: 24, max: 30 },
        facingMode: 'user',
      },
    });
    expect(alice.webrtc.adapter.getUserMedia).toHaveBeenNthCalledWith(2, {
      audio: true,
      video: true,
    });

    // When: Alice cambia fotocamera (rear/front su mobile) -> la vecchia track DEVE essere fermata PRIMA di getUserMedia
    const initialVideoTrack = alice.manager
      .getLocalStream()!
      .getVideoTracks()[0] as FakeTrack;
    let previousStoppedBeforeAcquire = false;
    vi.mocked(alice.webrtc.adapter.getUserMedia).mockImplementationOnce(
      async () => {
        previousStoppedBeforeAcquire = initialVideoTrack.stopped;
        return createFakeStream([createFakeTrack('video', 'cam-rear-2')]);
      },
    );

    await alice.manager.cambiaDispositivoVideo('cam-2');

    // Then: hardware camera precedente già rilasciato prima della nuova getUserMedia
    expect(previousStoppedBeforeAcquire).toBe(true);
    expect(
      alice.manager
        .getLocalStream()
        ?.getVideoTracks()
        .map(t => t.id),
    ).toEqual(['cam-rear-2']);

    // When: doppio tap concorrente su alternaWebcam (OFF poi ON) -> serializzato senza track duplicate
    await Promise.all([
      alice.manager.alternaWebcam(),
      alice.manager.alternaWebcam(),
    ]);
    expect(alice.store.getState().chiamate.chiamataAttiva?.videoLocale).toBe(
      true,
    );
    expect(alice.manager.getLocalStream()?.getVideoTracks()).toHaveLength(1);

    alice.manager.dispose();
  });

  it('permette alternaWebcam durante lo squillo 1:1 senza mutare SDP e rinegozia automaticamente dopo call.accepted (RC-2)', async () => {
    // Given: Alice avvia una chiamata vocale in uscita (stato in-uscita)
    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: ALICE_FP,
    });
    const bob = createTestHarness({
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: BOB_FP,
    });
    await alice.manager.avviaChiamataContatto(BOB_ID, { video: false });
    const inviteArg = alice.relay.inviaInvitoChiamata.mock.calls[0][0];

    // When: Alice attiva la webcam mentre sta ancora squillando
    await alice.manager.alternaWebcam();

    // Then: preview locale attiva ma nessuna offerta di rinegoziazione prima dell'accettazione
    expect(alice.store.getState().chiamate.chiamataAttiva?.videoLocale).toBe(
      true,
    );
    expect(alice.webrtc.peerConnections[0].localDescriptions).toHaveLength(1);
    expect(alice.relay.inviaStatoMediaChiamata).not.toHaveBeenCalled();

    // When: Bob accetta la chiamata vocale e Alice elabora call.accepted
    bob.manager.gestisciChiamataRicevuta({
      fromId: ALICE_ID,
      fromDeviceId: 'dev-a',
      callId: inviteArg.callId,
      video: false,
      body: inviteArg.body,
    });
    await bob.manager.accettaChiamataInArrivo({ video: false });
    const acceptArg = bob.relay.accettaChiamata.mock.calls[0][0];
    await alice.manager.gestisciChiamataAccettata({
      fromId: BOB_ID,
      fromDeviceId: 'dev-b',
      callId: acceptArg.callId,
      video: false,
      body: acceptArg.body,
    });

    // Then: Alice invia automaticamente call.media_state con renegotiateOfferSdp dopo setRemoteDescription(answer)
    expect(alice.relay.inviaStatoMediaChiamata).toHaveBeenCalledTimes(1);
    const mediaStateBody = JSON.parse(
      alice.relay.inviaStatoMediaChiamata.mock.calls[0][0].body.slice(5),
    );
    expect(mediaStateBody.video).toBe(true);
    expect(typeof mediaStateBody.renegotiateOfferSdp).toBe('string');

    alice.manager.dispose();
    bob.manager.dispose();
  });

  it('comprime gli SDP nei segnali di chiamata e resta compatibile con SDP non compressi (RC-11)', async () => {
    // Given: SDP realistico da ~6 KB con molte linee ICE/codec
    const bulkyExtra = Array.from(
      { length: 80 },
      (_, idx) =>
        `a=rtpmap:${100 + idx} H264/90000\r\na=fmtp:${100 + idx} profile-level-id=42e01f;packetization-mode=1\r\n`,
    ).join('');
    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: ALICE_FP,
      sdpExtraLines: bulkyExtra,
    });
    const bob = createTestHarness({
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: BOB_FP,
    });

    // When: Alice invia call.invite e Bob accetta
    await alice.manager.avviaChiamataContatto(BOB_ID, { video: true });
    const inviteArg = alice.relay.inviaInvitoChiamata.mock.calls[0][0];
    const parsedOffer = JSON.parse(inviteArg.body.slice(5));

    // Then: se CompressionStream è disponibile, l'SDP è compresso z1: e molto più piccolo dell'originale
    if (typeof CompressionStream === 'function') {
      expect(parsedOffer.sdp.startsWith('z1:')).toBe(true);
      expect(parsedOffer.sdp.length).toBeLessThan(bulkyExtra.length / 3);
    }

    bob.manager.gestisciChiamataRicevuta({
      fromId: ALICE_ID,
      fromDeviceId: 'dev-a',
      callId: inviteArg.callId,
      video: true,
      body: inviteArg.body,
    });
    const accepted = await bob.manager.accettaChiamataInArrivo({ video: true });
    expect(accepted).toBe(true);
    expect(bob.webrtc.peerConnections[0].remoteDescriptions[0].sdp).toContain(
      'profile-level-id=42e01f',
    );

    alice.manager.dispose();
    bob.manager.dispose();
  });

  it('avvia ICE restart solo sul peer impolite su failed e dopo 4s di disconnected (max 3 tentativi) e aggrega ottieniDiagnosticaChiamata (RC-8)', async () => {
    // Given: timer finti e chiamata 1:1 attiva tra Alice (impolite, ALICE < BOB) e Bob (polite)
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    const stats = new Map<string, Record<string, unknown>>([
      [
        'in-audio',
        {
          type: 'inbound-rtp',
          kind: 'audio',
          bytesReceived: 12_345,
          packetsReceived: 210,
        },
      ],
      [
        'in-video',
        {
          type: 'inbound-rtp',
          kind: 'video',
          framesDecoded: 95,
          frameWidth: 1280,
          frameHeight: 720,
        },
      ],
      ['out-audio', { type: 'outbound-rtp', kind: 'audio', bytesSent: 4_321 }],
      ['out-video', { type: 'outbound-rtp', kind: 'video', bytesSent: 88_000 }],
      [
        'pair-1',
        {
          type: 'candidate-pair',
          nominated: true,
          state: 'succeeded',
        },
      ],
    ]);

    const alice = createTestHarness({
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: ALICE_FP,
      statsReport: stats,
    });
    const bob = createTestHarness({
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: BOB_FP,
    });

    await alice.manager.avviaChiamataContatto(BOB_ID, { video: false });
    const inviteArg = alice.relay.inviaInvitoChiamata.mock.calls[0][0];
    bob.manager.gestisciChiamataRicevuta({
      fromId: ALICE_ID,
      fromDeviceId: 'dev-a',
      callId: inviteArg.callId,
      video: false,
      body: inviteArg.body,
    });
    await bob.manager.accettaChiamataInArrivo({ video: false });
    const acceptArg = bob.relay.accettaChiamata.mock.calls[0][0];
    await alice.manager.gestisciChiamataAccettata({
      fromId: BOB_ID,
      fromDeviceId: 'dev-b',
      callId: acceptArg.callId,
      video: false,
      body: acceptArg.body,
    });

    // When: raccogliamo la diagnostica della chiamata attiva
    const diag = await alice.manager.ottieniDiagnosticaChiamata();

    // Then: tutti i contatori RTP e lo stato ICE sono aggregati correttamente
    expect(diag).toMatchObject({
      callId: 'call-test-1',
      scopeKind: 'contatto',
      scopeId: BOB_ID,
      stato: 'attiva',
      videoLocale: false,
      condivisioneSchermoLocale: false,
      peers: [
        {
          tacitusId: BOB_ID,
          deviceId: 'dev-b',
          signalingState: 'stable',
          iceConnectionState: 'connected',
          sframeActive: true,
          audioBytesReceived: 12_345,
          audioPacketsReceived: 210,
          videoFramesDecoded: 95,
          videoFrameWidth: 1280,
          videoFrameHeight: 720,
          videoBytesSent: 88_000,
          audioBytesSent: 4_321,
        },
      ],
    });

    // When: la connessione di Bob (polite) entra in failed -> Bob NON deve iniziare glare ICE restart
    bob.relay.inviaStatoMediaChiamata.mockClear();
    bob.webrtc.peerConnections[0].emitConnectionState('failed');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(bob.relay.inviaStatoMediaChiamata).not.toHaveBeenCalled();

    // When: la connessione di Alice (impolite) resta disconnected per 4000ms -> avvia ICE restart
    alice.relay.inviaStatoMediaChiamata.mockClear();
    const createOfferSpy = vi.mocked(
      alice.webrtc.peerConnections[0].port.createOffer,
    );
    createOfferSpy.mockClear();
    alice.webrtc.peerConnections[0].emitConnectionState('disconnected');
    await vi.advanceTimersByTimeAsync(3_999);
    expect(createOfferSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(createOfferSpy).toHaveBeenCalledWith({ iceRestart: true });
    await vi.waitFor(() => {
      expect(alice.relay.inviaStatoMediaChiamata).toHaveBeenCalledTimes(1);
    });

    alice.manager.terminaChiamata('hangup');
    bob.manager.terminaChiamata('hangup');
    expect(await alice.manager.ottieniDiagnosticaChiamata()).toBeUndefined();
    alice.manager.dispose();
    bob.manager.dispose();
  });
});

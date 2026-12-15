import type { UnknownAction } from '@reduxjs/toolkit';
import {
  chiamataAvviata,
  chiamataInArrivoAzzerata,
  chiamataInArrivoImpostata,
  chiamataTerminata,
  epocaChiaveAggiornata,
  erroreChiamataImpostato,
  mediaLocaleAggiornato,
  partecipanteChiamataAggiornato,
  partecipanteChiamataGruppoEntrato,
  partecipanteChiamataGruppoUscito,
  partecipanteChiamataRimosso,
  statoChiamataAggiornato,
  statoChiamataGruppoImpostato,
  vistaEspansaMobileImpostata,
  type ChiamateState,
} from '../../application/store/chiamateSlice';
import {
  chiavePartecipanteChiamata,
  creaCallId,
  motivoFineChiamataLabel,
  shouldInitiateCallOffer,
  TIMEOUT_SQUILLO_CHIAMATA_MS,
  type ModalitaE2eeMedia,
  type MotivoFineChiamata,
  type PartecipanteGruppoOnlineChiamata,
} from '../../domain/chiamate';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import type {
  CallEndReason,
  GroupCallSignalKind,
  RelayCommands,
} from '../relay/relayConnection';
import {
  createCallRingtone,
  type CallRingtoneController,
} from './callRingtone';
import {
  createSFrameSender,
  derivePerPeerEpochSecret,
  SFRAME_SECRET_LEN,
  type SFrameSenderState,
} from './sframeCodec';
import {
  canonicalSdpDtlsFingerprint,
  createBrowserWebRtcAdapter,
  mapMediaErrorMessage,
  verifySdpDtlsFingerprint,
  type AvailableMediaDevices,
  type SFrameTransformHandle,
  type WebRtcAdapter,
  type WebRtcPeerConnectionPort,
} from './webrtcAdapter';

export type CallCryptoPort = {
  encrypt1to1: (
    peerId: TacitusId,
    payload: string,
    peerDeviceId?: string,
  ) => string | Promise<string>;
  decrypt1to1: (
    peerId: TacitusId,
    body: string,
    peerDeviceId?: string,
  ) => string | Promise<string>;
  encryptGroupSignal: (
    groupId: GroupId,
    peerId: TacitusId,
    peerDeviceId: string | undefined,
    payload: string,
  ) => string | Promise<string>;
  decryptGroupSignal: (
    groupId: GroupId,
    peerId: TacitusId,
    peerDeviceId: string | undefined,
    body: string,
  ) => string | Promise<string>;
};

export type CallManagerDeps = {
  dispatch: (action: UnknownAction) => unknown;
  getState: () => {
    chiamate: ChiamateState;
    dispositivi?: {
      deviceIdLocale: string;
      dispositivi: ReadonlyArray<{ deviceId: string; online: boolean }>;
    };
  };
  getIdentity: () => { tacitusId: TacitusId; deviceId?: string } | undefined;
  getRelay: () => RelayCommands;
  crypto: CallCryptoPort;
  webrtc?: WebRtcAdapter;
  ringtone?: CallRingtoneController;
  clock?: () => number;
  generateCallId?: () => string;
  generateRandomBytes?: (length: number) => Uint8Array;
  ringTimeoutMs?: number;
  hasOtherOnlineSiblingDevices?: () => boolean;
};

export type IncomingCallFrameInput = {
  fromId: TacitusId;
  fromDeviceId?: string;
  callId: string;
  video: boolean;
  body: string;
};

export type AcceptedCallFrameInput = {
  fromId: TacitusId;
  fromDeviceId?: string;
  callId: string;
  video: boolean;
  body: string;
};

export type CallIceFrameInput = {
  fromId: TacitusId;
  fromDeviceId?: string;
  callId: string;
  body: string;
};

export type CallMediaStateFrameInput = {
  fromId: TacitusId;
  fromDeviceId?: string;
  callId: string;
  body: string;
};

export type CallEndedFrameInput = {
  fromId: TacitusId;
  fromDeviceId?: string;
  callId: string;
  reason: CallEndReason;
};

export type GroupCallStateFrameInput = {
  groupId: GroupId;
  participants: PartecipanteGruppoOnlineChiamata[];
};

export type GroupCallParticipantJoinedFrameInput = {
  groupId: GroupId;
  tacitusId: TacitusId;
  deviceId?: string;
  video: boolean;
};

export type GroupCallParticipantLeftFrameInput = {
  groupId: GroupId;
  tacitusId: TacitusId;
  deviceId?: string;
};

export type GroupCallSignalFrameInput = {
  groupId: GroupId;
  fromId: TacitusId;
  fromDeviceId?: string;
  signalKind: GroupCallSignalKind;
  body: string;
};

export type CallManager = {
  avviaChiamataContatto: (
    peerId: TacitusId,
    options: { video: boolean },
  ) => Promise<boolean>;
  gestisciChiamataRicevuta: (frame: IncomingCallFrameInput) => void;
  accettaChiamataInArrivo: (options: { video: boolean }) => Promise<boolean>;
  rifiutaChiamataInArrivo: () => void;
  gestisciChiamataAccettata: (frame: AcceptedCallFrameInput) => Promise<void>;
  gestisciIceRicevuto: (frame: CallIceFrameInput) => Promise<void>;
  gestisciStatoMediaRicevuto: (
    frame: CallMediaStateFrameInput,
  ) => Promise<void>;
  gestisciChiamataTerminata: (frame: CallEndedFrameInput) => void;
  entraChiamataGruppo: (
    groupId: GroupId,
    options: { video: boolean },
  ) => Promise<boolean>;
  gestisciStatoChiamataGruppo: (
    frame: GroupCallStateFrameInput,
  ) => Promise<void>;
  gestisciPartecipanteGruppoEntrato: (
    frame: GroupCallParticipantJoinedFrameInput,
  ) => Promise<void>;
  gestisciPartecipanteGruppoUscito: (
    frame: GroupCallParticipantLeftFrameInput,
  ) => Promise<void>;
  gestisciSegnaleChiamataGruppo: (
    frame: GroupCallSignalFrameInput,
  ) => Promise<void>;
  alternaMicrofono: () => Promise<void>;
  alternaWebcam: () => Promise<void>;
  cambiaDispositivoAudio: (deviceId: string) => Promise<void>;
  cambiaDispositivoVideo: (deviceId: string) => Promise<void>;
  elencaDispositivi: () => Promise<AvailableMediaDevices>;
  impostaVistaEspansaMobile: (expanded: boolean) => void;
  terminaChiamata: (reason?: MotivoFineChiamata) => void;
  subscribeStreams: (listener: () => void) => () => void;
  getStreamsVersion: () => number;
  getLocalStream: () => MediaStream | undefined;
  getRemoteStream: (participantKey: string) => MediaStream | undefined;
  dispose: () => void;
};

type CallOfferSignal = {
  kind: 'call.offer';
  sdp: string;
  dtlsFingerprint: string;
  sframeKey: string;
  keyId: number;
  video: boolean;
  sframeSupported?: boolean;
};

type CallAnswerSignal = {
  kind: 'call.answer';
  sdp: string;
  dtlsFingerprint: string;
  sframeKey: string;
  keyId: number;
  video: boolean;
  sframeSupported?: boolean;
};

type CallIceSignal = {
  kind: 'call.ice';
  candidate: RTCIceCandidateInit;
};

type CallMediaStateSignal = {
  kind: 'call.media_state';
  video: boolean;
  audioMuto: boolean;
  renegotiateOfferSdp?: string;
  renegotiateAnswerSdp?: string;
  dtlsFingerprint?: string;
};

type GroupOfferOrAnswerSignal = {
  kind: 'offer' | 'answer';
  sdp: string;
  dtlsFingerprint: string;
  sframeKey: string;
  keyId: number;
  video: boolean;
  audioMuto: boolean;
  sframeSupported?: boolean;
};

type GroupIceSignal = {
  kind: 'ice';
  candidate: RTCIceCandidateInit;
};

type GroupMediaKeySignal = {
  kind: 'media_key';
  sframeKey: string;
  keyId: number;
};

type GroupMediaStateSignal = {
  kind: 'media_state';
  video: boolean;
  audioMuto: boolean;
};

type PeerSession = {
  key: string;
  tacitusId: TacitusId;
  deviceId?: string;
  pc: WebRtcPeerConnectionPort;
  sframe?: SFrameTransformHandle;
  sframeActive: boolean;
  installedSenderEpochCounter?: number;
  acceptInProgress?: boolean;
  remoteStream: MediaStream;
  remoteDescriptionSet: boolean;
  pendingRemoteIce: RTCIceCandidateInit[];
  pendingOutboundIce: RTCIceCandidateInit[];
  inviteSent: boolean;
  pinnedDtlsFingerprint?: string;
  stopSpeakingMonitor?: () => void;
};

const MAX_QUEUED_ICE_CANDIDATES = 64;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isValidKeyId = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= 7;

const decodeValidSFrameSecret = (encoded: unknown): Uint8Array | undefined => {
  if (typeof encoded !== 'string' || !encoded.trim()) return undefined;
  try {
    const bytes = fromBase64Url(encoded);
    if (bytes.byteLength !== SFRAME_SECRET_LEN) {
      bytes.fill(0);
      return undefined;
    }
    return bytes;
  } catch {
    return undefined;
  }
};

const isValidEncodedSFrameSecret = (encoded: unknown): boolean => {
  const bytes = decodeValidSFrameSecret(encoded);
  if (!bytes) return false;
  bytes.fill(0);
  return true;
};

const parseJsonRecord = (raw: string): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

const parse1to1SessionSignal = <K extends 'call.offer' | 'call.answer'>(
  raw: string,
  expectedKind: K,
):
  (K extends 'call.offer' ? CallOfferSignal : CallAnswerSignal) | undefined => {
  const record = parseJsonRecord(raw);
  if (!record || record.kind !== expectedKind) return undefined;
  if (
    typeof record.sdp !== 'string' ||
    !record.sdp.trim() ||
    typeof record.dtlsFingerprint !== 'string' ||
    !record.dtlsFingerprint.trim() ||
    typeof record.sframeKey !== 'string' ||
    !isValidKeyId(record.keyId) ||
    typeof record.video !== 'boolean' ||
    (record.sframeSupported !== undefined &&
      typeof record.sframeSupported !== 'boolean')
  ) {
    return undefined;
  }
  if (!isValidEncodedSFrameSecret(record.sframeKey)) return undefined;
  return {
    kind: expectedKind,
    sdp: record.sdp,
    dtlsFingerprint: record.dtlsFingerprint,
    sframeKey: record.sframeKey,
    keyId: record.keyId,
    video: record.video,
    sframeSupported: record.sframeSupported === true,
  } as K extends 'call.offer' ? CallOfferSignal : CallAnswerSignal;
};

const parseIceSignal = <K extends 'call.ice' | 'ice'>(
  raw: string,
  expectedKind: K,
): { kind: K; candidate: RTCIceCandidateInit } | undefined => {
  const record = parseJsonRecord(raw);
  if (!record || record.kind !== expectedKind || !isRecord(record.candidate)) {
    return undefined;
  }
  const candidate = record.candidate as RTCIceCandidateInit;
  if (typeof candidate.candidate !== 'string') return undefined;
  return { kind: expectedKind, candidate };
};

const parse1to1MediaStateSignal = (
  raw: string,
): CallMediaStateSignal | undefined => {
  const record = parseJsonRecord(raw);
  if (!record || record.kind !== 'call.media_state') return undefined;
  if (
    typeof record.video !== 'boolean' ||
    typeof record.audioMuto !== 'boolean'
  ) {
    return undefined;
  }
  const renegotiateOfferSdp =
    typeof record.renegotiateOfferSdp === 'string'
      ? record.renegotiateOfferSdp
      : undefined;
  const renegotiateAnswerSdp =
    typeof record.renegotiateAnswerSdp === 'string'
      ? record.renegotiateAnswerSdp
      : undefined;
  const dtlsFingerprint =
    typeof record.dtlsFingerprint === 'string'
      ? record.dtlsFingerprint
      : undefined;
  return {
    kind: 'call.media_state',
    video: record.video,
    audioMuto: record.audioMuto,
    ...(renegotiateOfferSdp !== undefined ? { renegotiateOfferSdp } : {}),
    ...(renegotiateAnswerSdp !== undefined ? { renegotiateAnswerSdp } : {}),
    ...(dtlsFingerprint !== undefined ? { dtlsFingerprint } : {}),
  };
};

const parseGroupOfferOrAnswerSignal = (
  raw: string,
  expectedKind: 'offer' | 'answer',
): GroupOfferOrAnswerSignal | undefined => {
  const record = parseJsonRecord(raw);
  if (!record || record.kind !== expectedKind) return undefined;
  if (
    typeof record.sdp !== 'string' ||
    !record.sdp.trim() ||
    typeof record.dtlsFingerprint !== 'string' ||
    !record.dtlsFingerprint.trim() ||
    typeof record.sframeKey !== 'string' ||
    !isValidKeyId(record.keyId) ||
    typeof record.video !== 'boolean' ||
    typeof record.audioMuto !== 'boolean' ||
    (record.sframeSupported !== undefined &&
      typeof record.sframeSupported !== 'boolean')
  ) {
    return undefined;
  }
  if (!isValidEncodedSFrameSecret(record.sframeKey)) return undefined;
  return {
    kind: expectedKind,
    sdp: record.sdp,
    dtlsFingerprint: record.dtlsFingerprint,
    sframeKey: record.sframeKey,
    keyId: record.keyId,
    video: record.video,
    audioMuto: record.audioMuto,
    sframeSupported: record.sframeSupported === true,
  };
};

const parseGroupMediaKeySignal = (
  raw: string,
): GroupMediaKeySignal | undefined => {
  const record = parseJsonRecord(raw);
  if (!record || record.kind !== 'media_key') return undefined;
  if (typeof record.sframeKey !== 'string' || !isValidKeyId(record.keyId)) {
    return undefined;
  }
  if (!isValidEncodedSFrameSecret(record.sframeKey)) return undefined;
  return {
    kind: 'media_key',
    sframeKey: record.sframeKey,
    keyId: record.keyId,
  };
};

const parseGroupMediaStateSignal = (
  raw: string,
): GroupMediaStateSignal | undefined => {
  const record = parseJsonRecord(raw);
  if (!record || record.kind !== 'media_state') return undefined;
  if (
    typeof record.video !== 'boolean' ||
    typeof record.audioMuto !== 'boolean'
  ) {
    return undefined;
  }
  return {
    kind: 'media_state',
    video: record.video,
    audioMuto: record.audioMuto,
  };
};

const createEmptyMediaStream = (): MediaStream => {
  if (typeof MediaStream !== 'undefined') {
    return new MediaStream();
  }
  const tracks: MediaStreamTrack[] = [];
  const fakeStream = {
    id: `stream-${Math.random().toString(36).slice(2, 10)}`,
    active: true,
    getTracks: () => [...tracks],
    getAudioTracks: () => tracks.filter(t => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter(t => t.kind === 'video'),
    addTrack: (track: MediaStreamTrack) => {
      if (!tracks.includes(track)) tracks.push(track);
    },
    removeTrack: (track: MediaStreamTrack) => {
      const idx = tracks.indexOf(track);
      if (idx >= 0) tracks.splice(idx, 1);
    },
  };
  return fakeStream as unknown as MediaStream;
};

const stopStreamTracks = (stream?: MediaStream): void => {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped tracks.
    }
  }
};

const defaultRandomBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
};

export const createCallManager = (deps: CallManagerDeps): CallManager => {
  const webrtc = deps.webrtc ?? createBrowserWebRtcAdapter();
  const ringtone = deps.ringtone ?? createCallRingtone();
  const clock = deps.clock ?? (() => Date.now());
  const randomBytes = deps.generateRandomBytes ?? defaultRandomBytes;
  const ringTimeoutMs = deps.ringTimeoutMs ?? TIMEOUT_SQUILLO_CHIAMATA_MS;

  let localStream: MediaStream | undefined;
  let localSFrameSender: SFrameSenderState | undefined;
  let localEpochSecret: Uint8Array | undefined;
  let localKeyId = 0;
  let localEpochCounter = 0;
  let stopLocalSpeakingMonitor: (() => void) | undefined;
  let selectedAudioDeviceId: string | undefined;
  let selectedVideoDeviceId: string | undefined;
  let ringTimeout: ReturnType<typeof setTimeout> | undefined;
  let incomingTimeout: ReturnType<typeof setTimeout> | undefined;
  let streamsVersion = 0;
  let callGeneration = 0;
  let groupEpochQueue: Promise<void> = Promise.resolve();

  const peers = new Map<string, PeerSession>();
  const earlyIncomingIce = new Map<
    string,
    Array<{ fromId: TacitusId; fromDeviceId?: string; body: string }>
  >();
  const cachedIncomingOffers = new Map<string, CallOfferSignal>();
  const streamSubscribers = new Set<() => void>();

  const enqueueGroupEpochOp = <T>(
    op: (generation: number) => Promise<T>,
  ): Promise<T | undefined> => {
    const generation = callGeneration;
    const run = groupEpochQueue.then(() => {
      if (generation !== callGeneration) return undefined;
      return op(generation);
    });
    groupEpochQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const hasOtherOnlineSiblingDevice = (): boolean => {
    if (deps.hasOtherOnlineSiblingDevices) {
      return deps.hasOtherOnlineSiblingDevices();
    }
    const dispositiviState = deps.getState().dispositivi;
    if (!dispositiviState) return false;
    const localDeviceId =
      dispositiviState.deviceIdLocale || deps.getIdentity()?.deviceId || '';
    return dispositiviState.dispositivi.some(
      device => device.online && device.deviceId !== localDeviceId,
    );
  };

  const computeActiveModalitaE2ee = (): ModalitaE2eeMedia => {
    if (peers.size === 0) {
      return webrtc.supportsSFrame() ? 'sframe-dtls' : 'dtls-verified';
    }
    for (const peer of peers.values()) {
      if (!peer.sframeActive) return 'dtls-verified';
    }
    return 'sframe-dtls';
  };

  const syncActiveModalitaE2ee = () => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!active) return;
    const nextModalita = computeActiveModalitaE2ee();
    if (active.modalitaE2ee !== nextModalita) {
      deps.dispatch(
        statoChiamataAggiornato({
          callId: active.callId,
          stato: active.stato,
          modalitaE2ee: nextModalita,
        }),
      );
    }
  };

  const downgradePeerToDtlsOnly = (peer: PeerSession) => {
    if (peer.sframe && peer.sframeActive) {
      peer.sframe.setPassthrough(true);
    }
    peer.sframeActive = false;
    syncActiveModalitaE2ee();
  };

  const notifyStreamsChanged = () => {
    streamsVersion += 1;
    streamSubscribers.forEach(listener => listener());
  };

  const clearRingTimeout = () => {
    if (ringTimeout !== undefined) {
      clearTimeout(ringTimeout);
      ringTimeout = undefined;
    }
  };

  const clearIncomingTimeout = () => {
    if (incomingTimeout !== undefined) {
      clearTimeout(incomingTimeout);
      incomingTimeout = undefined;
    }
  };

  const closePeerSession = (peer: PeerSession) => {
    peer.stopSpeakingMonitor?.();
    peer.stopSpeakingMonitor = undefined;
    stopStreamTracks(peer.remoteStream);
    peer.sframe?.close();
    peer.pc.close();
  };

  const cleanupActiveCallResources = () => {
    callGeneration += 1;
    groupEpochQueue = Promise.resolve();
    clearRingTimeout();
    ringtone.stop();

    stopLocalSpeakingMonitor?.();
    stopLocalSpeakingMonitor = undefined;

    for (const peer of peers.values()) {
      closePeerSession(peer);
    }
    peers.clear();

    stopStreamTracks(localStream);
    localStream = undefined;

    localSFrameSender?.dispose();
    localSFrameSender = undefined;
    if (localEpochSecret) {
      localEpochSecret.fill(0);
      localEpochSecret = undefined;
    }
    localKeyId = 0;
    localEpochCounter = 0;

    notifyStreamsChanged();
  };

  const getLocalKey = (): string | undefined => {
    const identity = deps.getIdentity();
    if (!identity) return undefined;
    return chiavePartecipanteChiamata(identity.tacitusId, identity.deviceId);
  };

  const startLocalSpeakingDetector = (stream: MediaStream) => {
    stopLocalSpeakingMonitor?.();
    stopLocalSpeakingMonitor = webrtc.createSpeakingMonitor(
      stream,
      speaking => {
        const active = deps.getState().chiamate.chiamataAttiva;
        if (!active) return;
        const effectiveSpeaking = active.audioMuto ? false : speaking;
        if (active.parlandoLocale !== effectiveSpeaking) {
          deps.dispatch(
            mediaLocaleAggiornato({ parlandoLocale: effectiveSpeaking }),
          );
        }
      },
    );
  };

  const initLocalSFrame = async (): Promise<{
    secret: Uint8Array;
    keyId: number;
  }> => {
    localSFrameSender?.dispose();
    if (localEpochSecret) {
      localEpochSecret.fill(0);
    }
    const secret = randomBytes(SFRAME_SECRET_LEN);
    localEpochSecret = new Uint8Array(secret);
    localKeyId = 0;
    localEpochCounter = 0;
    localSFrameSender = await createSFrameSender(secret, 0);
    return { secret, keyId: 0 };
  };

  const attachLocalTracksToPeer = (peer: PeerSession) => {
    if (!localStream) return;
    let attachedCount = 0;
    let failedAny = false;
    for (const track of localStream.getTracks()) {
      const sender = peer.pc.addTrack(track, localStream);
      if (peer.sframe && peer.sframeActive) {
        if (peer.sframe.attachToSender(sender)) {
          attachedCount += 1;
        } else {
          failedAny = true;
        }
      }
    }
    if (peer.sframe && failedAny) {
      if (attachedCount === 0) {
        peer.sframe.close();
        peer.sframe = undefined;
      } else {
        peer.sframe.setPassthrough(true);
      }
      peer.sframeActive = false;
    }
  };

  const flushPendingRemoteIce = async (peer: PeerSession) => {
    const queued = peer.pendingRemoteIce.splice(0);
    for (const candidate of queued) {
      try {
        await peer.pc.addIceCandidate(candidate);
      } catch {
        // Ignore stale or unreachable ICE candidates.
      }
    }
  };

  const send1to1Ice = async (
    peer: PeerSession,
    callId: string,
    candidate: RTCIceCandidateInit,
  ) => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'contatto' ||
      active.callId !== callId
    ) {
      return;
    }
    const relay = deps.getRelay();
    if (!relay.inviaIceChiamata) return;
    try {
      const payload: CallIceSignal = { kind: 'call.ice', candidate };
      const body = await deps.crypto.encrypt1to1(
        peer.tacitusId,
        JSON.stringify(payload),
        peer.deviceId,
      );
      relay.inviaIceChiamata({
        toId: peer.tacitusId,
        ...(peer.deviceId ? { toDeviceId: peer.deviceId } : {}),
        callId,
        body,
      });
    } catch {
      // Drop ICE error silently when peer session is closing.
    }
  };

  const sendGroupSignalEncrypted = async (
    groupId: GroupId,
    peerId: TacitusId,
    peerDeviceId: string | undefined,
    signalKind: GroupCallSignalKind,
    payload:
      | GroupOfferOrAnswerSignal
      | GroupIceSignal
      | GroupMediaKeySignal
      | GroupMediaStateSignal,
  ) => {
    const relay = deps.getRelay();
    if (!relay.inviaSegnaleChiamataGruppo) return;
    const body = await deps.crypto.encryptGroupSignal(
      groupId,
      peerId,
      peerDeviceId,
      JSON.stringify(payload),
    );
    relay.inviaSegnaleChiamataGruppo({
      groupId,
      toId: peerId,
      ...(peerDeviceId ? { toDeviceId: peerDeviceId } : {}),
      signalKind,
      body,
    });
  };

  const createPeerSession = (params: {
    tacitusId: TacitusId;
    deviceId?: string;
    scopeKind: 'contatto' | 'gruppo';
    scopeId: TacitusId | GroupId;
    callId: string;
    inviteSent: boolean;
    allowSFrame?: boolean;
  }): PeerSession => {
    const key = chiavePartecipanteChiamata(params.tacitusId, params.deviceId);
    const iceServers = deps.getState().chiamate.iceServers;
    const pc = webrtc.createPeerConnection(iceServers);
    const sframe =
      params.allowSFrame !== false && webrtc.supportsSFrame()
        ? webrtc.createSFrameTransform()
        : undefined;
    // In 1:1 calls there is a single peer, so the epoch secret can be installed directly.
    // In group calls every peer MUST receive its own HKDF-derived secret via prepareGroupPeerEpochMaterial.
    let installedSenderEpochCounter: number | undefined;
    if (params.scopeKind === 'contatto' && sframe && localEpochSecret) {
      sframe.setSenderKey(localEpochSecret, localKeyId);
      installedSenderEpochCounter = localEpochCounter;
    }

    const remoteStream = createEmptyMediaStream();
    const session: PeerSession = {
      key,
      tacitusId: params.tacitusId,
      ...(params.deviceId ? { deviceId: params.deviceId } : {}),
      pc,
      ...(sframe ? { sframe } : {}),
      sframeActive: Boolean(sframe),
      ...(installedSenderEpochCounter !== undefined
        ? { installedSenderEpochCounter }
        : {}),
      remoteStream,
      remoteDescriptionSet: false,
      pendingRemoteIce: [],
      pendingOutboundIce: [],
      inviteSent: params.inviteSent,
    };

    pc.onTrack((track, _streams, receiver) => {
      if (receiver && session.sframe && session.sframeActive) {
        if (!session.sframe.attachToReceiver(receiver)) {
          session.sframeActive = false;
          syncActiveModalitaE2ee();
        }
      }
      session.remoteStream.addTrack(track);
      notifyStreamsChanged();

      if (track.kind === 'audio') {
        session.stopSpeakingMonitor?.();
        session.stopSpeakingMonitor = webrtc.createSpeakingMonitor(
          session.remoteStream,
          speaking => {
            const currentActive = deps.getState().chiamate.chiamataAttiva;
            if (!currentActive) return;
            const participant = currentActive.partecipanti[session.key];
            if (!participant || participant.parlando === speaking) return;
            deps.dispatch(
              partecipanteChiamataAggiornato({
                chiave: session.key,
                tacitusId: session.tacitusId,
                parlando: speaking,
              }),
            );
          },
        );
      }
    });

    pc.onIceCandidate(candidate => {
      if (params.scopeKind === 'contatto') {
        if (!session.inviteSent) {
          if (session.pendingOutboundIce.length < MAX_QUEUED_ICE_CANDIDATES) {
            session.pendingOutboundIce.push(candidate);
          }
          return;
        }
        void send1to1Ice(session, params.callId, candidate);
      } else {
        void sendGroupSignalEncrypted(
          params.scopeId as GroupId,
          session.tacitusId,
          session.deviceId,
          'ice',
          { kind: 'ice', candidate },
        ).catch(() => {});
      }
    });

    pc.onConnectionStateChange(state => {
      const currentActive = deps.getState().chiamate.chiamataAttiva;
      if (!currentActive || currentActive.callId !== params.callId) return;
      if (state === 'connected') {
        deps.dispatch(
          partecipanteChiamataAggiornato({
            chiave: session.key,
            tacitusId: session.tacitusId,
            ...(session.deviceId ? { deviceId: session.deviceId } : {}),
            connesso: true,
          }),
        );
        if (currentActive.stato !== 'attiva') {
          deps.dispatch(
            statoChiamataAggiornato({
              callId: currentActive.callId,
              stato: 'attiva',
              connessaIl: clock(),
            }),
          );
        }
      } else if (state === 'disconnected' || state === 'failed') {
        deps.dispatch(
          partecipanteChiamataAggiornato({
            chiave: session.key,
            tacitusId: session.tacitusId,
            connesso: false,
            parlando: false,
          }),
        );
      }
    });

    attachLocalTracksToPeer(session);
    peers.set(key, session);
    return session;
  };

  const broadcast1to1MediaState = async (extra?: {
    renegotiateOfferSdp?: string;
    renegotiateAnswerSdp?: string;
    dtlsFingerprint?: string;
  }) => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!active || active.scopeKind !== 'contatto') return;
    const peer = peers.values().next().value;
    const relay = deps.getRelay();
    if (!peer || !relay.inviaStatoMediaChiamata) return;
    const payload: CallMediaStateSignal = {
      kind: 'call.media_state',
      video: active.videoLocale,
      audioMuto: active.audioMuto,
      ...(extra ?? {}),
    };
    try {
      const body = await deps.crypto.encrypt1to1(
        peer.tacitusId,
        JSON.stringify(payload),
        peer.deviceId,
      );
      relay.inviaStatoMediaChiamata({
        toId: peer.tacitusId,
        ...(peer.deviceId ? { toDeviceId: peer.deviceId } : {}),
        callId: active.callId,
        body,
      });
    } catch {
      // Ignore media state broadcast failures when peer disconnects.
    }
  };

  const prepareGroupPeerEpochMaterial = async (
    groupId: GroupId,
    peer: PeerSession,
  ): Promise<{ sframeKey: string; keyId: number } | undefined> =>
    enqueueGroupEpochOp(async generation => {
      const active = deps.getState().chiamate.chiamataAttiva;
      if (
        generation !== callGeneration ||
        !active ||
        active.scopeKind !== 'gruppo' ||
        active.scopeId !== groupId ||
        !localEpochSecret ||
        peers.get(peer.key) !== peer
      ) {
        return undefined;
      }
      const epochSecretSnapshot = localEpochSecret;
      const epochCounterSnapshot = localEpochCounter;
      const keyIdSnapshot = localKeyId;
      const peerSecret = await derivePerPeerEpochSecret(
        epochSecretSnapshot,
        peer.key,
      );
      try {
        if (
          generation !== callGeneration ||
          peers.get(peer.key) !== peer ||
          localEpochSecret !== epochSecretSnapshot
        ) {
          return undefined;
        }
        if (peer.installedSenderEpochCounter !== epochCounterSnapshot) {
          peer.sframe?.setSenderKey(peerSecret, keyIdSnapshot);
          peer.installedSenderEpochCounter = epochCounterSnapshot;
        }
        return {
          sframeKey: toBase64Url(peerSecret),
          keyId: keyIdSnapshot,
        };
      } finally {
        peerSecret.fill(0);
      }
    });

  const ratchetGroupSenderKeyAndDistribute = async (
    groupId: GroupId,
  ): Promise<void> => {
    await enqueueGroupEpochOp(async generation => {
      const active = deps.getState().chiamate.chiamataAttiva;
      if (
        generation !== callGeneration ||
        !active ||
        active.scopeKind !== 'gruppo' ||
        active.scopeId !== groupId ||
        !localSFrameSender
      ) {
        return;
      }
      const next = await localSFrameSender.ratchet();
      if (generation !== callGeneration) {
        next.epochSecret.fill(0);
        return;
      }
      if (localEpochSecret) {
        localEpochSecret.fill(0);
      }
      localEpochSecret = next.epochSecret;
      localKeyId = next.keyId;
      localEpochCounter += 1;

      deps.dispatch(epocaChiaveAggiornata({ epocaChiave: localEpochCounter }));

      const currentPeers = Array.from(peers.values());
      const deliveries: Promise<void>[] = [];
      for (const peer of currentPeers) {
        if (
          generation !== callGeneration ||
          !localEpochSecret ||
          peers.get(peer.key) !== peer
        ) {
          continue;
        }
        const peerSecret = await derivePerPeerEpochSecret(
          localEpochSecret,
          peer.key,
        );
        try {
          if (generation !== callGeneration || peers.get(peer.key) !== peer) {
            continue;
          }
          if (peer.installedSenderEpochCounter !== localEpochCounter) {
            peer.sframe?.setSenderKey(peerSecret, localKeyId);
            peer.installedSenderEpochCounter = localEpochCounter;
          }
          const encodedPeerSecret = toBase64Url(peerSecret);
          deliveries.push(
            sendGroupSignalEncrypted(
              groupId,
              peer.tacitusId,
              peer.deviceId,
              'media_key',
              {
                kind: 'media_key',
                sframeKey: encodedPeerSecret,
                keyId: localKeyId,
              },
            ).catch(() => {}),
          );
        } finally {
          peerSecret.fill(0);
        }
      }
      await Promise.all(deliveries);
    });
  };

  const initiateGroupOfferToPeer = async (
    groupId: GroupId,
    peer: PeerSession,
  ) => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== groupId ||
      !localEpochSecret
    ) {
      return;
    }
    const offer = await peer.pc.createOffer();
    await peer.pc.setLocalDescription(offer);
    const sdp = offer.sdp ?? '';
    const dtlsFingerprint = canonicalSdpDtlsFingerprint(sdp);
    if (!dtlsFingerprint) {
      throw new Error('Impronta DTLS locale assente nell’offerta SDP.');
    }
    const epochMaterial = await prepareGroupPeerEpochMaterial(groupId, peer);
    if (!epochMaterial) return;
    const latestActive = deps.getState().chiamate.chiamataAttiva;
    if (
      !latestActive ||
      latestActive.scopeKind !== 'gruppo' ||
      latestActive.scopeId !== groupId
    ) {
      return;
    }
    await sendGroupSignalEncrypted(
      groupId,
      peer.tacitusId,
      peer.deviceId,
      'offer',
      {
        kind: 'offer',
        sdp,
        dtlsFingerprint,
        sframeKey: epochMaterial.sframeKey,
        keyId: epochMaterial.keyId,
        video: latestActive.videoLocale,
        audioMuto: latestActive.audioMuto,
        sframeSupported: peer.sframeActive,
      },
    );
  };

  const ensureGroupPeerConnection = async (
    groupId: GroupId,
    participant: PartecipanteGruppoOnlineChiamata,
  ): Promise<boolean> => {
    const localKey = getLocalKey();
    const active = deps.getState().chiamate.chiamataAttiva;
    if (
      !localKey ||
      !active ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== groupId
    ) {
      return false;
    }
    const remoteKey = chiavePartecipanteChiamata(
      participant.tacitusId,
      participant.deviceId,
    );
    if (remoteKey === localKey) return false;

    const existing = peers.get(remoteKey);
    if (existing) {
      deps.dispatch(
        partecipanteChiamataAggiornato({
          chiave: remoteKey,
          tacitusId: participant.tacitusId,
          ...(participant.deviceId ? { deviceId: participant.deviceId } : {}),
          video: participant.video,
        }),
      );
      return false;
    }

    const peer = createPeerSession({
      tacitusId: participant.tacitusId,
      deviceId: participant.deviceId,
      scopeKind: 'gruppo',
      scopeId: groupId,
      callId: active.callId,
      inviteSent: true,
    });
    syncActiveModalitaE2ee();

    deps.dispatch(
      partecipanteChiamataAggiornato({
        chiave: remoteKey,
        tacitusId: participant.tacitusId,
        ...(participant.deviceId ? { deviceId: participant.deviceId } : {}),
        video: participant.video,
        audioMuto: false,
        parlando: false,
        connesso: false,
      }),
    );

    if (shouldInitiateCallOffer(localKey, remoteKey)) {
      await initiateGroupOfferToPeer(groupId, peer);
    } else {
      await prepareGroupPeerEpochMaterial(groupId, peer);
    }
    return true;
  };

  const terminaChiamata = (reason: MotivoFineChiamata = 'hangup'): void => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (active) {
      try {
        const relay = deps.getRelay();
        if (active.scopeKind === 'contatto') {
          relay.terminaChiamata?.({
            toId: active.scopeId as TacitusId,
            ...(active.peerDeviceId ? { toDeviceId: active.peerDeviceId } : {}),
            callId: active.callId,
            reason,
          });
        } else {
          relay.esciChiamataGruppo?.(active.scopeId as GroupId);
        }
      } catch {
        // Local cleanup must always complete even when offline.
      }
    }
    cleanupActiveCallResources();
    deps.dispatch(chiamataTerminata(active?.callId));
  };

  const avviaChiamataContatto = async (
    peerId: TacitusId,
    options: { video: boolean },
  ): Promise<boolean> => {
    if (deps.getState().chiamate.chiamataAttiva) {
      deps.dispatch(erroreChiamataImpostato('Hai già una chiamata attiva.'));
      return false;
    }
    const identity = deps.getIdentity();
    if (!identity) {
      deps.dispatch(
        erroreChiamataImpostato('Identità locale non disponibile.'),
      );
      return false;
    }
    const relay = deps.getRelay();
    if (!relay.inviaInvitoChiamata) {
      deps.dispatch(
        erroreChiamataImpostato('Segnalazione chiamate non disponibile.'),
      );
      return false;
    }

    let stream: MediaStream;
    try {
      stream = await webrtc.getUserMedia({
        audio: selectedAudioDeviceId
          ? { deviceId: { exact: selectedAudioDeviceId } }
          : true,
        video: options.video
          ? selectedVideoDeviceId
            ? { deviceId: { exact: selectedVideoDeviceId } }
            : true
          : false,
      });
    } catch (reason) {
      deps.dispatch(
        erroreChiamataImpostato(mapMediaErrorMessage(reason, options.video)),
      );
      return false;
    }

    const callId = creaCallId(deps.generateCallId);
    try {
      localStream = stream;
      const { secret, keyId } = await initLocalSFrame();
      let encodedSecret: string;
      let peer: PeerSession;
      let sdp: string;
      let dtlsFingerprint: string;
      try {
        peer = createPeerSession({
          tacitusId: peerId,
          scopeKind: 'contatto',
          scopeId: peerId,
          callId,
          inviteSent: false,
        });

        const offer = await peer.pc.createOffer();
        await peer.pc.setLocalDescription(offer);
        sdp = offer.sdp ?? '';
        const computedFp = canonicalSdpDtlsFingerprint(sdp);
        if (!computedFp) {
          throw new Error('Impronta DTLS locale assente nell’offerta SDP.');
        }
        dtlsFingerprint = computedFp;
        encodedSecret = toBase64Url(secret);
      } finally {
        secret.fill(0);
      }

      const modalitaE2ee: ModalitaE2eeMedia = peer.sframeActive
        ? 'sframe-dtls'
        : 'dtls-verified';

      const signalPayload: CallOfferSignal = {
        kind: 'call.offer',
        sdp,
        dtlsFingerprint,
        sframeKey: encodedSecret,
        keyId,
        video: options.video,
        sframeSupported: peer.sframeActive,
      };
      const encryptedBody = await deps.crypto.encrypt1to1(
        peerId,
        JSON.stringify(signalPayload),
      );

      deps.dispatch(
        chiamataAvviata({
          callId,
          scopeKind: 'contatto',
          scopeId: peerId,
          stato: 'in-uscita',
          videoLocale: options.video,
          audioMuto: false,
          parlandoLocale: false,
          modalitaE2ee,
          epocaChiave: 0,
          iniziataIl: clock(),
          partecipanti: {
            [peer.key]: {
              chiave: peer.key,
              tacitusId: peerId,
              video: false,
              audioMuto: false,
              parlando: false,
              connesso: false,
            },
          },
          vistaEspansaMobile: false,
        }),
      );

      relay.inviaInvitoChiamata({
        toId: peerId,
        callId,
        video: options.video,
        body: encryptedBody,
      });

      peer.inviteSent = true;
      const outboundIce = peer.pendingOutboundIce.splice(0);
      for (const candidate of outboundIce) {
        void send1to1Ice(peer, callId, candidate);
      }

      startLocalSpeakingDetector(stream);
      notifyStreamsChanged();
      ringtone.startOutgoing();

      clearRingTimeout();
      ringTimeout = setTimeout(() => {
        const current = deps.getState().chiamate.chiamataAttiva;
        if (current?.callId === callId && current.stato === 'in-uscita') {
          terminaChiamata('timeout');
          deps.dispatch(
            erroreChiamataImpostato(motivoFineChiamataLabel('timeout')),
          );
        }
      }, ringTimeoutMs);

      return true;
    } catch (reason) {
      cleanupActiveCallResources();
      deps.dispatch(chiamataTerminata(callId));
      deps.dispatch(
        erroreChiamataImpostato(
          reason instanceof Error
            ? reason.message
            : 'Avvio della chiamata non riuscito.',
        ),
      );
      return false;
    }
  };

  const gestisciChiamataRicevuta = (frame: IncomingCallFrameInput): void => {
    const state = deps.getState().chiamate;
    const isBusy =
      state.chiamataAttiva !== undefined ||
      (state.chiamataInArrivo !== undefined &&
        state.chiamataInArrivo.callId !== frame.callId);

    if (isBusy) {
      if (!hasOtherOnlineSiblingDevice()) {
        try {
          deps.getRelay().terminaChiamata?.({
            toId: frame.fromId,
            ...(frame.fromDeviceId ? { toDeviceId: frame.fromDeviceId } : {}),
            callId: frame.callId,
            reason: 'busy',
          });
        } catch {
          // Ignore send errors while reporting busy.
        }
      }
      return;
    }

    deps.dispatch(
      chiamataInArrivoImpostata({
        callId: frame.callId,
        fromId: frame.fromId,
        ...(frame.fromDeviceId ? { fromDeviceId: frame.fromDeviceId } : {}),
        video: frame.video,
        body: frame.body,
        ricevutaIl: clock(),
      }),
    );

    ringtone.startIncoming();
    clearIncomingTimeout();
    incomingTimeout = setTimeout(() => {
      const incoming = deps.getState().chiamate.chiamataInArrivo;
      if (incoming?.callId === frame.callId) {
        ringtone.stop();
        earlyIncomingIce.delete(frame.callId);
        cachedIncomingOffers.delete(frame.callId);
        deps.dispatch(chiamataInArrivoAzzerata(frame.callId));
      }
    }, ringTimeoutMs);
  };

  const rifiutaChiamataInArrivo = (): void => {
    const incoming = deps.getState().chiamate.chiamataInArrivo;
    if (!incoming) return;
    clearIncomingTimeout();
    ringtone.stop();
    earlyIncomingIce.delete(incoming.callId);
    cachedIncomingOffers.delete(incoming.callId);
    try {
      deps.getRelay().terminaChiamata?.({
        toId: incoming.fromId,
        ...(incoming.fromDeviceId ? { toDeviceId: incoming.fromDeviceId } : {}),
        callId: incoming.callId,
        reason: 'decline',
      });
    } catch {
      // Ignore offline errors on decline.
    }
    deps.dispatch(chiamataInArrivoAzzerata(incoming.callId));
  };

  const accettaChiamataInArrivo = async (options: {
    video: boolean;
  }): Promise<boolean> => {
    const incoming = deps.getState().chiamate.chiamataInArrivo;
    if (!incoming) return false;

    // Acquire microphone/camera BEFORE decrypting incoming.body so permission/device failures
    // never consume the Double Ratchet state and the user can cleanly retry Accept.
    let stream: MediaStream;
    try {
      stream = await webrtc.getUserMedia({
        audio: selectedAudioDeviceId
          ? { deviceId: { exact: selectedAudioDeviceId } }
          : true,
        video: options.video
          ? selectedVideoDeviceId
            ? { deviceId: { exact: selectedVideoDeviceId } }
            : true
          : false,
      });
    } catch (reason) {
      deps.dispatch(
        erroreChiamataImpostato(mapMediaErrorMessage(reason, options.video)),
      );
      return false;
    }

    if (deps.getState().chiamate.chiamataInArrivo?.callId !== incoming.callId) {
      stopStreamTracks(stream);
      return false;
    }

    clearIncomingTimeout();
    ringtone.stop();

    let offer = cachedIncomingOffers.get(incoming.callId);
    if (!offer) {
      try {
        const decrypted = await deps.crypto.decrypt1to1(
          incoming.fromId,
          incoming.body,
          incoming.fromDeviceId,
        );
        offer = parse1to1SessionSignal(decrypted, 'call.offer');
        if (offer) {
          cachedIncomingOffers.set(incoming.callId, offer);
        }
      } catch {
        offer = undefined;
      }
    }

    if (!offer || !verifySdpDtlsFingerprint(offer.sdp, offer.dtlsFingerprint)) {
      stopStreamTracks(stream);
      earlyIncomingIce.delete(incoming.callId);
      cachedIncomingOffers.delete(incoming.callId);
      deps.dispatch(chiamataInArrivoAzzerata(incoming.callId));
      deps.dispatch(
        erroreChiamataImpostato(
          'Impronta crittografica della chiamata non valida.',
        ),
      );
      try {
        deps.getRelay().terminaChiamata?.({
          toId: incoming.fromId,
          ...(incoming.fromDeviceId
            ? { toDeviceId: incoming.fromDeviceId }
            : {}),
          callId: incoming.callId,
          reason: 'decline',
        });
      } catch {
        // Ignore offline errors.
      }
      return false;
    }

    const remoteSFrameKey = decodeValidSFrameSecret(offer.sframeKey);
    if (!remoteSFrameKey) {
      stopStreamTracks(stream);
      cachedIncomingOffers.delete(incoming.callId);
      deps.dispatch(chiamataInArrivoAzzerata(incoming.callId));
      deps.dispatch(
        erroreChiamataImpostato(
          'Chiave multimediale della chiamata non valida.',
        ),
      );
      return false;
    }

    try {
      localStream = stream;
      const { secret, keyId } = await initLocalSFrame();
      let encodedSecret: string;
      let peer: PeerSession;
      let answerSdp: string;
      let answerFingerprint: string;
      try {
        peer = createPeerSession({
          tacitusId: incoming.fromId,
          deviceId: incoming.fromDeviceId,
          scopeKind: 'contatto',
          scopeId: incoming.fromId,
          callId: incoming.callId,
          inviteSent: true,
          allowSFrame: offer.sframeSupported === true,
        });
        peer.pinnedDtlsFingerprint = offer.dtlsFingerprint;
        if (peer.sframe && peer.sframeActive) {
          peer.sframe.setReceiverKey(remoteSFrameKey, offer.keyId);
        }
        remoteSFrameKey.fill(0);

        await peer.pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
        peer.remoteDescriptionSet = true;

        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        answerSdp = answer.sdp ?? '';
        const computedFp = canonicalSdpDtlsFingerprint(answerSdp);
        if (!computedFp) {
          throw new Error('Impronta DTLS locale assente nella risposta SDP.');
        }
        answerFingerprint = computedFp;
        encodedSecret = toBase64Url(secret);
      } finally {
        secret.fill(0);
      }

      const modalitaE2ee: ModalitaE2eeMedia = peer.sframeActive
        ? 'sframe-dtls'
        : 'dtls-verified';

      const answerPayload: CallAnswerSignal = {
        kind: 'call.answer',
        sdp: answerSdp,
        dtlsFingerprint: answerFingerprint,
        sframeKey: encodedSecret,
        keyId,
        video: options.video,
        sframeSupported: peer.sframeActive,
      };
      const encryptedAnswer = await deps.crypto.encrypt1to1(
        incoming.fromId,
        JSON.stringify(answerPayload),
        incoming.fromDeviceId,
      );

      cachedIncomingOffers.delete(incoming.callId);
      const now = clock();
      deps.dispatch(chiamataInArrivoAzzerata(incoming.callId));
      deps.dispatch(
        chiamataAvviata({
          callId: incoming.callId,
          scopeKind: 'contatto',
          scopeId: incoming.fromId,
          ...(incoming.fromDeviceId
            ? { peerDeviceId: incoming.fromDeviceId }
            : {}),
          stato: 'attiva',
          videoLocale: options.video,
          audioMuto: false,
          parlandoLocale: false,
          modalitaE2ee,
          epocaChiave: 0,
          iniziataIl: now,
          connessaIl: now,
          partecipanti: {
            [peer.key]: {
              chiave: peer.key,
              tacitusId: incoming.fromId,
              ...(incoming.fromDeviceId
                ? { deviceId: incoming.fromDeviceId }
                : {}),
              video: offer.video,
              audioMuto: false,
              parlando: false,
              connesso: peer.pc.getConnectionState() === 'connected',
            },
          },
          vistaEspansaMobile: false,
        }),
      );

      deps.getRelay().accettaChiamata?.({
        toId: incoming.fromId,
        ...(incoming.fromDeviceId ? { toDeviceId: incoming.fromDeviceId } : {}),
        callId: incoming.callId,
        video: options.video,
        body: encryptedAnswer,
      });

      startLocalSpeakingDetector(stream);
      notifyStreamsChanged();

      const bufferedEarlyIce = earlyIncomingIce.get(incoming.callId) ?? [];
      earlyIncomingIce.delete(incoming.callId);
      for (const item of bufferedEarlyIce) {
        try {
          const decryptedIce = await deps.crypto.decrypt1to1(
            item.fromId,
            item.body,
            item.fromDeviceId,
          );
          const parsedIce = parseIceSignal(decryptedIce, 'call.ice');
          if (parsedIce) {
            await peer.pc.addIceCandidate(parsedIce.candidate);
          }
        } catch {
          // Ignore invalid early ICE candidates.
        }
      }
      await flushPendingRemoteIce(peer);

      return true;
    } catch (reason) {
      cachedIncomingOffers.delete(incoming.callId);
      cleanupActiveCallResources();
      deps.dispatch(chiamataTerminata(incoming.callId));
      deps.dispatch(
        erroreChiamataImpostato(
          reason instanceof Error
            ? reason.message
            : 'Accettazione della chiamata non riuscita.',
        ),
      );
      return false;
    } finally {
      remoteSFrameKey.fill(0);
    }
  };

  const gestisciChiamataAccettata = async (
    frame: AcceptedCallFrameInput,
  ): Promise<void> => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'contatto' ||
      active.callId !== frame.callId ||
      active.scopeId !== frame.fromId
    ) {
      return;
    }

    const peer = peers.values().next().value;
    if (!peer) return;

    if (
      active.stato !== 'in-uscita' ||
      peer.remoteDescriptionSet ||
      peer.acceptInProgress
    ) {
      if (!(
        peer.deviceId !== undefined && frame.fromDeviceId === peer.deviceId
      )) {
        try {
          deps.getRelay().terminaChiamata?.({
            toId: frame.fromId,
            ...(frame.fromDeviceId ? { toDeviceId: frame.fromDeviceId } : {}),
            callId: frame.callId,
            reason: 'hangup',
          });
        } catch {
          // Ignore send errors while rejecting losing multi-device accept.
        }
      }
      return;
    }

    peer.acceptInProgress = true;
    try {
      clearRingTimeout();
      ringtone.stop();

      let answer: CallAnswerSignal | undefined;
      try {
        const decrypted = await deps.crypto.decrypt1to1(
          frame.fromId,
          frame.body,
          frame.fromDeviceId,
        );
        answer = parse1to1SessionSignal(decrypted, 'call.answer');
      } catch {
        answer = undefined;
      }

      const currentActive = deps.getState().chiamate.chiamataAttiva;
      if (
        !currentActive ||
        currentActive.callId !== frame.callId ||
        peers.get(peer.key) !== peer ||
        peer.remoteDescriptionSet
      ) {
        return;
      }

      if (
        !answer ||
        !verifySdpDtlsFingerprint(answer.sdp, answer.dtlsFingerprint)
      ) {
        terminaChiamata('decline');
        deps.dispatch(
          erroreChiamataImpostato(
            'Impronta crittografica del contatto non valida.',
          ),
        );
        return;
      }

      const remoteKeyBytes = decodeValidSFrameSecret(answer.sframeKey);
      if (!remoteKeyBytes) {
        terminaChiamata('decline');
        return;
      }

      try {
        const previousKey = peer.key;
        const nextKey = chiavePartecipanteChiamata(
          frame.fromId,
          frame.fromDeviceId,
        );
        if (nextKey !== previousKey) {
          peers.delete(previousKey);
          peer.key = nextKey;
          peer.deviceId = frame.fromDeviceId;
          peers.set(nextKey, peer);
          deps.dispatch(partecipanteChiamataRimosso(previousKey));
          notifyStreamsChanged();
        }

        peer.pinnedDtlsFingerprint = answer.dtlsFingerprint;
        if (peer.sframe && peer.sframeActive) {
          if (answer.sframeSupported === true) {
            peer.sframe.setReceiverKey(remoteKeyBytes, answer.keyId);
          } else {
            peer.sframe.setPassthrough(true);
            peer.sframeActive = false;
          }
        }
      } finally {
        remoteKeyBytes.fill(0);
      }

      await peer.pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      peer.remoteDescriptionSet = true;
      await flushPendingRemoteIce(peer);

      const modalitaE2ee: ModalitaE2eeMedia = peer.sframeActive
        ? 'sframe-dtls'
        : 'dtls-verified';

      deps.dispatch(
        statoChiamataAggiornato({
          callId: frame.callId,
          stato: 'attiva',
          connessaIl: clock(),
          modalitaE2ee,
          ...(frame.fromDeviceId ? { peerDeviceId: frame.fromDeviceId } : {}),
        }),
      );
      deps.dispatch(
        partecipanteChiamataAggiornato({
          chiave: peer.key,
          tacitusId: frame.fromId,
          ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
          video: answer.video,
          connesso: peer.pc.getConnectionState() === 'connected',
        }),
      );
    } finally {
      peer.acceptInProgress = false;
    }
  };

  const gestisciIceRicevuto = async (
    frame: CallIceFrameInput,
  ): Promise<void> => {
    const state = deps.getState().chiamate;
    if (
      state.chiamataInArrivo &&
      state.chiamataInArrivo.callId === frame.callId &&
      state.chiamataInArrivo.fromId === frame.fromId
    ) {
      const queue = earlyIncomingIce.get(frame.callId) ?? [];
      if (queue.length < MAX_QUEUED_ICE_CANDIDATES) {
        queue.push({
          fromId: frame.fromId,
          ...(frame.fromDeviceId ? { fromDeviceId: frame.fromDeviceId } : {}),
          body: frame.body,
        });
        earlyIncomingIce.set(frame.callId, queue);
      }
      return;
    }

    const active = state.chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'contatto' ||
      active.callId !== frame.callId ||
      active.scopeId !== frame.fromId
    ) {
      return;
    }
    const peer = peers.values().next().value;
    if (!peer) return;

    try {
      const decrypted = await deps.crypto.decrypt1to1(
        frame.fromId,
        frame.body,
        frame.fromDeviceId ?? peer.deviceId,
      );
      const parsed = parseIceSignal(decrypted, 'call.ice');
      if (!parsed) return;
      if (peer.remoteDescriptionSet) {
        await peer.pc.addIceCandidate(parsed.candidate);
      } else if (peer.pendingRemoteIce.length < MAX_QUEUED_ICE_CANDIDATES) {
        peer.pendingRemoteIce.push(parsed.candidate);
      }
    } catch {
      // Ignore malformed or undecryptable ICE frames.
    }
  };

  const gestisciStatoMediaRicevuto = async (
    frame: CallMediaStateFrameInput,
  ): Promise<void> => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'contatto' ||
      active.callId !== frame.callId ||
      active.scopeId !== frame.fromId
    ) {
      return;
    }
    const peer = peers.values().next().value;
    if (!peer) return;

    let signal: CallMediaStateSignal | undefined;
    try {
      const decrypted = await deps.crypto.decrypt1to1(
        frame.fromId,
        frame.body,
        frame.fromDeviceId ?? peer.deviceId,
      );
      signal = parse1to1MediaStateSignal(decrypted);
    } catch {
      return;
    }
    if (!signal) return;

    deps.dispatch(
      partecipanteChiamataAggiornato({
        chiave: peer.key,
        tacitusId: frame.fromId,
        ...(peer.deviceId ? { deviceId: peer.deviceId } : {}),
        video: signal.video,
        audioMuto: signal.audioMuto,
      }),
    );

    if (signal.renegotiateOfferSdp) {
      const expectedFp = peer.pinnedDtlsFingerprint ?? signal.dtlsFingerprint;
      if (
        !expectedFp ||
        !verifySdpDtlsFingerprint(signal.renegotiateOfferSdp, expectedFp)
      ) {
        return;
      }
      await peer.pc.setRemoteDescription({
        type: 'offer',
        sdp: signal.renegotiateOfferSdp,
      });
      const answer = await peer.pc.createAnswer();
      await peer.pc.setLocalDescription(answer);
      const answerSdp = answer.sdp ?? '';
      const localFp = canonicalSdpDtlsFingerprint(answerSdp);
      if (localFp) {
        await broadcast1to1MediaState({
          renegotiateAnswerSdp: answerSdp,
          dtlsFingerprint: localFp,
        });
      }
    } else if (signal.renegotiateAnswerSdp) {
      const expectedFp = peer.pinnedDtlsFingerprint ?? signal.dtlsFingerprint;
      if (
        !expectedFp ||
        !verifySdpDtlsFingerprint(signal.renegotiateAnswerSdp, expectedFp)
      ) {
        return;
      }
      await peer.pc.setRemoteDescription({
        type: 'answer',
        sdp: signal.renegotiateAnswerSdp,
      });
    }
  };

  const gestisciChiamataTerminata = (frame: CallEndedFrameInput): void => {
    const state = deps.getState().chiamate;
    if (state.chiamataInArrivo?.callId === frame.callId) {
      clearIncomingTimeout();
      ringtone.stop();
      earlyIncomingIce.delete(frame.callId);
      cachedIncomingOffers.delete(frame.callId);
      deps.dispatch(chiamataInArrivoAzzerata(frame.callId));
      return;
    }

    const active = state.chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'contatto' ||
      active.callId !== frame.callId
    ) {
      return;
    }

    cleanupActiveCallResources();
    deps.dispatch(chiamataTerminata(frame.callId));

    if (frame.reason !== 'hangup') {
      deps.dispatch(
        erroreChiamataImpostato(motivoFineChiamataLabel(frame.reason)),
      );
    }
  };

  const entraChiamataGruppo = async (
    groupId: GroupId,
    options: { video: boolean },
  ): Promise<boolean> => {
    const existingActive = deps.getState().chiamate.chiamataAttiva;
    if (existingActive) {
      if (
        existingActive.scopeKind === 'gruppo' &&
        existingActive.scopeId === groupId
      ) {
        return true;
      }
      deps.dispatch(erroreChiamataImpostato('Hai già una chiamata attiva.'));
      return false;
    }
    const identity = deps.getIdentity();
    if (!identity) {
      deps.dispatch(
        erroreChiamataImpostato('Identità locale non disponibile.'),
      );
      return false;
    }
    const relay = deps.getRelay();
    if (!relay.entraChiamataGruppo) {
      deps.dispatch(
        erroreChiamataImpostato('Chiamate di gruppo non disponibili.'),
      );
      return false;
    }

    let stream: MediaStream;
    try {
      stream = await webrtc.getUserMedia({
        audio: selectedAudioDeviceId
          ? { deviceId: { exact: selectedAudioDeviceId } }
          : true,
        video: options.video
          ? selectedVideoDeviceId
            ? { deviceId: { exact: selectedVideoDeviceId } }
            : true
          : false,
      });
    } catch (reason) {
      deps.dispatch(
        erroreChiamataImpostato(mapMediaErrorMessage(reason, options.video)),
      );
      return false;
    }

    const callId = creaCallId(deps.generateCallId);
    try {
      localStream = stream;
      const { secret } = await initLocalSFrame();
      secret.fill(0);
      const modalitaE2ee: ModalitaE2eeMedia = computeActiveModalitaE2ee();
      const now = clock();

      deps.dispatch(
        chiamataAvviata({
          callId,
          scopeKind: 'gruppo',
          scopeId: groupId,
          stato: 'attiva',
          videoLocale: options.video,
          audioMuto: false,
          parlandoLocale: false,
          modalitaE2ee,
          epocaChiave: 0,
          iniziataIl: now,
          connessaIl: now,
          partecipanti: {},
          vistaEspansaMobile: false,
        }),
      );

      startLocalSpeakingDetector(stream);
      notifyStreamsChanged();
      relay.entraChiamataGruppo(groupId, options.video);
      return true;
    } catch (reason) {
      cleanupActiveCallResources();
      deps.dispatch(chiamataTerminata(callId));
      deps.dispatch(
        erroreChiamataImpostato(
          reason instanceof Error
            ? reason.message
            : 'Accesso alla chiamata di gruppo non riuscito.',
        ),
      );
      return false;
    }
  };

  const gestisciStatoChiamataGruppo = async (
    frame: GroupCallStateFrameInput,
  ): Promise<void> => {
    deps.dispatch(
      statoChiamataGruppoImpostato({
        groupId: frame.groupId,
        participants: frame.participants,
      }),
    );

    const active = deps.getState().chiamate.chiamataAttiva;
    const localKey = getLocalKey();
    if (
      !active ||
      !localKey ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== frame.groupId
    ) {
      return;
    }

    const incomingKeys = new Set(
      frame.participants.map(p =>
        chiavePartecipanteChiamata(p.tacitusId, p.deviceId),
      ),
    );

    let removedAny = false;
    for (const [key, peer] of peers.entries()) {
      if (!incomingKeys.has(key)) {
        closePeerSession(peer);
        peers.delete(key);
        deps.dispatch(partecipanteChiamataRimosso(key));
        removedAny = true;
      }
    }
    if (removedAny) {
      notifyStreamsChanged();
      syncActiveModalitaE2ee();
      if (peers.size > 0) {
        await ratchetGroupSenderKeyAndDistribute(frame.groupId);
      }
    }

    for (const participant of frame.participants) {
      const key = chiavePartecipanteChiamata(
        participant.tacitusId,
        participant.deviceId,
      );
      if (key === localKey) continue;
      await ensureGroupPeerConnection(frame.groupId, participant);
    }
  };

  const gestisciPartecipanteGruppoEntrato = async (
    frame: GroupCallParticipantJoinedFrameInput,
  ): Promise<void> => {
    const participant: PartecipanteGruppoOnlineChiamata = {
      tacitusId: frame.tacitusId,
      ...(frame.deviceId ? { deviceId: frame.deviceId } : {}),
      video: frame.video,
    };
    deps.dispatch(
      partecipanteChiamataGruppoEntrato({
        groupId: frame.groupId,
        participant,
      }),
    );

    const active = deps.getState().chiamate.chiamataAttiva;
    const localKey = getLocalKey();
    if (
      !active ||
      !localKey ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== frame.groupId
    ) {
      return;
    }

    const remoteKey = chiavePartecipanteChiamata(
      frame.tacitusId,
      frame.deviceId,
    );
    if (remoteKey === localKey) return;

    if (peers.has(remoteKey)) {
      // Existing participant updated their video indicator.
      deps.dispatch(
        partecipanteChiamataAggiornato({
          chiave: remoteKey,
          tacitusId: frame.tacitusId,
          ...(frame.deviceId ? { deviceId: frame.deviceId } : {}),
          video: frame.video,
        }),
      );
      return;
    }

    // Rotate local epoch key on membership change before connecting the new peer
    await ratchetGroupSenderKeyAndDistribute(frame.groupId);
    await ensureGroupPeerConnection(frame.groupId, participant);
  };

  const gestisciPartecipanteGruppoUscito = async (
    frame: GroupCallParticipantLeftFrameInput,
  ): Promise<void> => {
    deps.dispatch(
      partecipanteChiamataGruppoUscito({
        groupId: frame.groupId,
        tacitusId: frame.tacitusId,
        ...(frame.deviceId ? { deviceId: frame.deviceId } : {}),
      }),
    );

    const active = deps.getState().chiamate.chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== frame.groupId
    ) {
      return;
    }

    const remoteKey = chiavePartecipanteChiamata(
      frame.tacitusId,
      frame.deviceId,
    );
    const peer = peers.get(remoteKey);
    if (peer) {
      closePeerSession(peer);
      peers.delete(remoteKey);
      deps.dispatch(partecipanteChiamataRimosso(remoteKey));
      notifyStreamsChanged();
      syncActiveModalitaE2ee();
    }

    // Post-compromise security: ratchet local SFrame key so departing peer cannot decrypt future frames.
    await ratchetGroupSenderKeyAndDistribute(frame.groupId);
  };

  const gestisciSegnaleChiamataGruppo = async (
    frame: GroupCallSignalFrameInput,
  ): Promise<void> => {
    const active = deps.getState().chiamate.chiamataAttiva;
    const localKey = getLocalKey();
    if (
      !active ||
      !localKey ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== frame.groupId
    ) {
      return;
    }

    const remoteKey = chiavePartecipanteChiamata(
      frame.fromId,
      frame.fromDeviceId,
    );
    if (remoteKey === localKey) return;

    let decrypted: string;
    try {
      decrypted = await deps.crypto.decryptGroupSignal(
        frame.groupId,
        frame.fromId,
        frame.fromDeviceId,
        frame.body,
      );
    } catch {
      return;
    }

    if (frame.signalKind === 'offer') {
      const offer = parseGroupOfferOrAnswerSignal(decrypted, 'offer');
      if (
        !offer ||
        !verifySdpDtlsFingerprint(offer.sdp, offer.dtlsFingerprint)
      ) {
        return;
      }
      let peer = peers.get(remoteKey);
      if (!peer) {
        peer = createPeerSession({
          tacitusId: frame.fromId,
          deviceId: frame.fromDeviceId,
          scopeKind: 'gruppo',
          scopeId: frame.groupId,
          callId: active.callId,
          inviteSent: true,
          allowSFrame: offer.sframeSupported === true,
        });
        syncActiveModalitaE2ee();
        deps.dispatch(
          partecipanteChiamataAggiornato({
            chiave: remoteKey,
            tacitusId: frame.fromId,
            ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
            connesso: false,
          }),
        );
      }
      if (
        peer.pinnedDtlsFingerprint &&
        !verifySdpDtlsFingerprint(offer.sdp, peer.pinnedDtlsFingerprint)
      ) {
        return;
      }
      if (peer.pc.getSignalingState() === 'have-local-offer') {
        if (shouldInitiateCallOffer(localKey, remoteKey)) {
          // Deterministic glare resolution (impolite peer): our offer takes precedence.
          return;
        }
        // Polite peer: rollback pending local offer before applying remote offer.
        try {
          await peer.pc.setLocalDescription({ type: 'rollback' });
        } catch {
          // Guard compatibility if rollback is unsupported by a peer connection shim.
        }
      }

      const remoteSecret = decodeValidSFrameSecret(offer.sframeKey);
      if (!remoteSecret || !localEpochSecret) {
        remoteSecret?.fill(0);
        return;
      }

      try {
        peer.pinnedDtlsFingerprint = offer.dtlsFingerprint;
        if (offer.sframeSupported !== true) {
          downgradePeerToDtlsOnly(peer);
        } else if (peer.sframe && peer.sframeActive) {
          peer.sframe.setReceiverKey(remoteSecret, offer.keyId);
        }
      } finally {
        remoteSecret.fill(0);
      }

      await peer.pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
      peer.remoteDescriptionSet = true;
      await flushPendingRemoteIce(peer);

      const answer = await peer.pc.createAnswer();
      await peer.pc.setLocalDescription(answer);
      const answerSdp = answer.sdp ?? '';
      const answerFp = canonicalSdpDtlsFingerprint(answerSdp);
      if (!answerFp) return;

      const epochMaterial = await prepareGroupPeerEpochMaterial(
        frame.groupId,
        peer,
      );
      if (!epochMaterial) return;

      const latestActive = deps.getState().chiamate.chiamataAttiva;
      if (
        !latestActive ||
        latestActive.scopeKind !== 'gruppo' ||
        latestActive.scopeId !== frame.groupId
      ) {
        return;
      }

      await sendGroupSignalEncrypted(
        frame.groupId,
        frame.fromId,
        frame.fromDeviceId,
        'answer',
        {
          kind: 'answer',
          sdp: answerSdp,
          dtlsFingerprint: answerFp,
          sframeKey: epochMaterial.sframeKey,
          keyId: epochMaterial.keyId,
          video: latestActive.videoLocale,
          audioMuto: latestActive.audioMuto,
          sframeSupported: peer.sframeActive,
        },
      );

      syncActiveModalitaE2ee();
      deps.dispatch(
        partecipanteChiamataAggiornato({
          chiave: remoteKey,
          tacitusId: frame.fromId,
          ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
          video: offer.video,
          audioMuto: offer.audioMuto,
        }),
      );
      return;
    }

    let peer = peers.get(remoteKey);
    if (!peer && frame.signalKind === 'ice') {
      peer = createPeerSession({
        tacitusId: frame.fromId,
        deviceId: frame.fromDeviceId,
        scopeKind: 'gruppo',
        scopeId: frame.groupId,
        callId: active.callId,
        inviteSent: true,
      });
      syncActiveModalitaE2ee();
      deps.dispatch(
        partecipanteChiamataAggiornato({
          chiave: remoteKey,
          tacitusId: frame.fromId,
          ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
          connesso: false,
        }),
      );
    }
    if (!peer) return;

    if (frame.signalKind === 'answer') {
      const answer = parseGroupOfferOrAnswerSignal(decrypted, 'answer');
      if (
        !answer ||
        !verifySdpDtlsFingerprint(answer.sdp, answer.dtlsFingerprint)
      ) {
        return;
      }
      if (
        peer.pinnedDtlsFingerprint &&
        !verifySdpDtlsFingerprint(answer.sdp, peer.pinnedDtlsFingerprint)
      ) {
        return;
      }
      const remoteSecret = decodeValidSFrameSecret(answer.sframeKey);
      if (!remoteSecret) return;

      try {
        peer.pinnedDtlsFingerprint = answer.dtlsFingerprint;
        if (answer.sframeSupported !== true) {
          downgradePeerToDtlsOnly(peer);
        } else if (peer.sframe && peer.sframeActive) {
          peer.sframe.setReceiverKey(remoteSecret, answer.keyId);
        }
      } finally {
        remoteSecret.fill(0);
      }

      await peer.pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      peer.remoteDescriptionSet = true;
      await flushPendingRemoteIce(peer);

      syncActiveModalitaE2ee();
      deps.dispatch(
        partecipanteChiamataAggiornato({
          chiave: remoteKey,
          tacitusId: frame.fromId,
          ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
          video: answer.video,
          audioMuto: answer.audioMuto,
        }),
      );
      return;
    }

    if (frame.signalKind === 'ice') {
      const ice = parseIceSignal(decrypted, 'ice');
      if (!ice) return;
      if (peer.remoteDescriptionSet) {
        await peer.pc.addIceCandidate(ice.candidate);
      } else if (peer.pendingRemoteIce.length < MAX_QUEUED_ICE_CANDIDATES) {
        peer.pendingRemoteIce.push(ice.candidate);
      }
      return;
    }

    if (frame.signalKind === 'media_key') {
      const mediaKey = parseGroupMediaKeySignal(decrypted);
      if (!mediaKey) return;
      const keyBytes = decodeValidSFrameSecret(mediaKey.sframeKey);
      if (!keyBytes) return;
      try {
        if (peer.sframe && peer.sframeActive) {
          peer.sframe.setReceiverKey(keyBytes, mediaKey.keyId);
        }
      } finally {
        keyBytes.fill(0);
      }
      return;
    }

    if (frame.signalKind === 'media_state') {
      const mediaState = parseGroupMediaStateSignal(decrypted);
      if (!mediaState) return;
      deps.dispatch(
        partecipanteChiamataAggiornato({
          chiave: remoteKey,
          tacitusId: frame.fromId,
          ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
          video: mediaState.video,
          audioMuto: mediaState.audioMuto,
        }),
      );
    }
  };

  const broadcastGroupMediaState = async (
    groupId: GroupId,
    video: boolean,
    audioMuto: boolean,
  ) => {
    const tasks: Promise<void>[] = [];
    for (const peer of peers.values()) {
      tasks.push(
        sendGroupSignalEncrypted(
          groupId,
          peer.tacitusId,
          peer.deviceId,
          'media_state',
          {
            kind: 'media_state',
            video,
            audioMuto,
          },
        ).catch(() => {}),
      );
    }
    await Promise.all(tasks);
  };

  const alternaMicrofono = async (): Promise<void> => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!active) return;
    const nextMuted = !active.audioMuto;
    if (localStream) {
      for (const track of localStream.getAudioTracks()) {
        track.enabled = !nextMuted;
      }
    }
    deps.dispatch(
      mediaLocaleAggiornato({
        audioMuto: nextMuted,
        ...(nextMuted ? { parlandoLocale: false } : {}),
      }),
    );

    if (active.scopeKind === 'contatto') {
      await broadcast1to1MediaState();
    } else {
      await broadcastGroupMediaState(
        active.scopeId as GroupId,
        active.videoLocale,
        nextMuted,
      );
    }
  };

  const alternaWebcam = async (): Promise<void> => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!active || !localStream) return;

    const nextVideo = !active.videoLocale;
    if (!nextVideo) {
      for (const track of localStream.getVideoTracks()) {
        localStream.removeTrack(track);
        track.stop();
      }
      for (const peer of peers.values()) {
        const videoSender = peer.pc
          .getSenders()
          .find(sender => sender.track?.kind === 'video');
        if (videoSender) {
          try {
            await videoSender.replaceTrack(null);
          } catch {
            peer.pc.removeTrack(videoSender);
          }
        }
      }
      deps.dispatch(mediaLocaleAggiornato({ videoLocale: false }));
      notifyStreamsChanged();

      if (active.scopeKind === 'contatto') {
        await broadcast1to1MediaState();
      } else {
        const groupId = active.scopeId as GroupId;
        try {
          deps.getRelay().entraChiamataGruppo?.(groupId, false);
        } catch {
          // Ignore offline update error.
        }
        await broadcastGroupMediaState(groupId, false, active.audioMuto);
      }
      return;
    }

    let videoStream: MediaStream;
    try {
      videoStream = await webrtc.getUserMedia({
        audio: false,
        video: selectedVideoDeviceId
          ? { deviceId: { exact: selectedVideoDeviceId } }
          : true,
      });
    } catch (reason) {
      deps.dispatch(
        erroreChiamataImpostato(mapMediaErrorMessage(reason, true)),
      );
      return;
    }

    const videoTrack = videoStream.getVideoTracks()[0];
    if (!videoTrack) {
      stopStreamTracks(videoStream);
      deps.dispatch(erroreChiamataImpostato('Nessuna fotocamera disponibile.'));
      return;
    }

    localStream.addTrack(videoTrack);
    deps.dispatch(mediaLocaleAggiornato({ videoLocale: true }));
    notifyStreamsChanged();

    let renegotiated1to1 = false;
    for (const peer of peers.values()) {
      const existingVideoSender = peer.pc
        .getSenders()
        .find(
          sender =>
            sender.track?.kind === 'video' ||
            (sender.track === null &&
              peer.pc.getSenders().some(s => s !== sender)),
        );
      if (existingVideoSender && existingVideoSender.track?.kind !== 'audio') {
        await existingVideoSender.replaceTrack(videoTrack);
      } else {
        const sender = peer.pc.addTrack(videoTrack, localStream);
        if (peer.sframe && peer.sframeActive) {
          if (!peer.sframe.attachToSender(sender)) {
            downgradePeerToDtlsOnly(peer);
          }
        }
        if (active.scopeKind === 'contatto') {
          const offer = await peer.pc.createOffer();
          await peer.pc.setLocalDescription(offer);
          const sdp = offer.sdp ?? '';
          const fp = canonicalSdpDtlsFingerprint(sdp);
          await broadcast1to1MediaState({
            ...(sdp && fp
              ? { renegotiateOfferSdp: sdp, dtlsFingerprint: fp }
              : {}),
          });
          renegotiated1to1 = true;
        } else {
          await initiateGroupOfferToPeer(active.scopeId as GroupId, peer);
        }
      }
    }

    if (active.scopeKind === 'contatto') {
      if (!renegotiated1to1) {
        await broadcast1to1MediaState();
      }
    } else {
      const groupId = active.scopeId as GroupId;
      try {
        deps.getRelay().entraChiamataGruppo?.(groupId, true);
      } catch {
        // Ignore offline update error.
      }
      await broadcastGroupMediaState(groupId, true, active.audioMuto);
    }
  };

  const cambiaDispositivoAudio = async (deviceId: string): Promise<void> => {
    selectedAudioDeviceId = deviceId;
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!active || !localStream) return;

    let replacementStream: MediaStream;
    try {
      replacementStream = await webrtc.getUserMedia({
        audio: { deviceId: { exact: deviceId } },
        video: false,
      });
    } catch (reason) {
      deps.dispatch(
        erroreChiamataImpostato(mapMediaErrorMessage(reason, false)),
      );
      return;
    }

    const nextTrack = replacementStream.getAudioTracks()[0];
    if (!nextTrack) {
      stopStreamTracks(replacementStream);
      return;
    }
    nextTrack.enabled = !active.audioMuto;

    const previousTracks = localStream.getAudioTracks();
    for (const peer of peers.values()) {
      const audioSender = peer.pc
        .getSenders()
        .find(sender => sender.track?.kind === 'audio');
      if (audioSender) {
        await audioSender.replaceTrack(nextTrack);
      }
    }
    for (const oldTrack of previousTracks) {
      localStream.removeTrack(oldTrack);
      oldTrack.stop();
    }
    localStream.addTrack(nextTrack);
    startLocalSpeakingDetector(localStream);
    notifyStreamsChanged();
  };

  const cambiaDispositivoVideo = async (deviceId: string): Promise<void> => {
    selectedVideoDeviceId = deviceId;
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!active || !localStream || !active.videoLocale) return;

    let replacementStream: MediaStream;
    try {
      replacementStream = await webrtc.getUserMedia({
        audio: false,
        video: { deviceId: { exact: deviceId } },
      });
    } catch (reason) {
      deps.dispatch(
        erroreChiamataImpostato(mapMediaErrorMessage(reason, true)),
      );
      return;
    }

    const nextTrack = replacementStream.getVideoTracks()[0];
    if (!nextTrack) {
      stopStreamTracks(replacementStream);
      return;
    }

    const previousTracks = localStream.getVideoTracks();
    for (const peer of peers.values()) {
      const videoSender = peer.pc
        .getSenders()
        .find(sender => sender.track?.kind === 'video');
      if (videoSender) {
        await videoSender.replaceTrack(nextTrack);
      }
    }
    for (const oldTrack of previousTracks) {
      localStream.removeTrack(oldTrack);
      oldTrack.stop();
    }
    localStream.addTrack(nextTrack);
    notifyStreamsChanged();
  };

  const elencaDispositivi = (): Promise<AvailableMediaDevices> =>
    webrtc.enumerateDevices();

  const impostaVistaEspansaMobile = (expanded: boolean): void => {
    deps.dispatch(vistaEspansaMobileImpostata(expanded));
  };

  const dispose = (): void => {
    clearIncomingTimeout();
    earlyIncomingIce.clear();
    cachedIncomingOffers.clear();
    cleanupActiveCallResources();
    streamSubscribers.clear();
  };

  return {
    avviaChiamataContatto,
    gestisciChiamataRicevuta,
    accettaChiamataInArrivo,
    rifiutaChiamataInArrivo,
    gestisciChiamataAccettata,
    gestisciIceRicevuto,
    gestisciStatoMediaRicevuto,
    gestisciChiamataTerminata,
    entraChiamataGruppo,
    gestisciStatoChiamataGruppo,
    gestisciPartecipanteGruppoEntrato,
    gestisciPartecipanteGruppoUscito,
    gestisciSegnaleChiamataGruppo,
    alternaMicrofono,
    alternaWebcam,
    cambiaDispositivoAudio,
    cambiaDispositivoVideo,
    elencaDispositivi,
    impostaVistaEspansaMobile,
    terminaChiamata,
    subscribeStreams: listener => {
      streamSubscribers.add(listener);
      return () => {
        streamSubscribers.delete(listener);
      };
    },
    getStreamsVersion: () => streamsVersion,
    getLocalStream: () => localStream,
    getRemoteStream: participantKey => peers.get(participantKey)?.remoteStream,
    dispose,
  };
};

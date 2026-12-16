import type { UnknownAction } from '@reduxjs/toolkit';
import {
  chiamataAltroDispositivoAggiornata,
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
  MAX_PARTECIPANTI_CHIAMATA_GRUPPO,
  motivoFineChiamataLabel,
  shouldInitiateCallOffer,
  TIMEOUT_SQUILLO_CHIAMATA_MS,
  type DiagnosticaChiamata,
  type DiagnosticaPeerChiamata,
  type ModalitaAccessoChiamata,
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
import { resumeSharedAudioContext } from './callAudioMixer';
import {
  createCallRingtone,
  type CallRingtoneController,
} from './callRingtone';
import {
  createSFrameSender,
  derivePerPeerEpochSecret,
  SFRAME_SECRET_LEN,
  type SFrameMediaKind,
  type SFrameSenderState,
  type VideoCodecHint,
  type VideoCodecPayloadTypeMap,
} from './sframeCodec';
import {
  getSiblingCallReceiver,
  getSiblingCallTransport,
  registerSiblingCallReceiver,
  type SiblingCallControlEnvelope,
  type SiblingCallReceiver,
  type SiblingCallTransport,
  type SiblingCallWebRtcSignalKind,
} from './siblingCallBridge';
import {
  canonicalSdpDtlsFingerprint,
  compressTextDeflateB64,
  createBrowserWebRtcAdapter,
  decompressTextDeflateB64,
  mapDisplayMediaErrorMessage,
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
  onRequestPairwiseRepair?: (
    groupId: GroupId,
    peerId: TacitusId,
    deviceId?: string,
  ) => void;
  siblingTransport?: SiblingCallTransport;
  registerSiblingReceiver?: (receiver: SiblingCallReceiver | undefined) => void;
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
    options: {
      video: boolean;
      initialAudioMuted?: boolean;
      mode?: ModalitaAccessoChiamata;
    },
  ) => Promise<boolean>;
  uniscitiChiamataAltroDispositivo: (
    ownerDeviceId: string,
    mode: 'transfer' | 'companion',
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
  alternaCondivisioneSchermo: () => Promise<void>;
  supportsDisplayMedia: () => boolean;
  cambiaDispositivoAudio: (deviceId: string) => Promise<void>;
  cambiaDispositivoVideo: (deviceId: string) => Promise<void>;
  elencaDispositivi: () => Promise<AvailableMediaDevices>;
  impostaVistaEspansaMobile: (expanded: boolean) => void;
  notificaSessioneCrittograficaPronta: () => void;
  gestisciRiconnessioneGruppo: (groupId: GroupId) => void;
  ottieniDiagnosticaChiamata: () => Promise<DiagnosticaChiamata | undefined>;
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
  screenShare?: boolean;
  sframeSupported?: boolean;
  multiDeviceSupported?: boolean;
};

type CallAnswerSignal = {
  kind: 'call.answer';
  sdp: string;
  dtlsFingerprint: string;
  sframeKey: string;
  keyId: number;
  video: boolean;
  screenShare?: boolean;
  sframeSupported?: boolean;
  multiDeviceSupported?: boolean;
};

type CallIceSignal = {
  kind: 'call.ice';
  candidate: RTCIceCandidateInit;
};

type CallMediaStateSignal = {
  kind: 'call.media_state';
  video: boolean;
  screenShare?: boolean;
  audioMuto: boolean;
  renegotiateOfferSdp?: string;
  renegotiateAnswerSdp?: string;
  dtlsFingerprint?: string;
};

type CallDeviceOfferOrAnswerSignal = {
  kind: 'call.device_offer' | 'call.device_answer';
  sdp: string;
  dtlsFingerprint: string;
  sframeKey: string;
  keyId: number;
  video: boolean;
  screenShare?: boolean;
  audioMuto: boolean;
  sframeSupported?: boolean;
  mode?: ModalitaAccessoChiamata;
};

type CallDeviceLeaveSignal = {
  kind: 'call.device_leave';
  reason?: 'transfer' | 'leave';
};

type SiblingWebRtcOfferOrAnswerSignal = {
  kind: 'webrtc.offer' | 'webrtc.answer';
  callId: string;
  sdp: string;
  dtlsFingerprint: string;
  sframeKey: string;
  keyId: number;
  video: boolean;
  screenShare?: boolean;
  audioMuto: boolean;
  sframeSupported?: boolean;
};

type SiblingWebRtcIceSignal = {
  kind: 'webrtc.ice';
  callId: string;
  candidate: RTCIceCandidateInit;
};

type GroupOfferOrAnswerSignal = {
  kind: 'offer' | 'answer';
  sdp: string;
  dtlsFingerprint: string;
  sframeKey: string;
  keyId: number;
  video: boolean;
  screenShare?: boolean;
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
  screenShare?: boolean;
  audioMuto: boolean;
};

type PeerSession = {
  key: string;
  tacitusId: TacitusId;
  deviceId?: string;
  isOwnSibling: boolean;
  isPrimary1to1: boolean;
  pc: WebRtcPeerConnectionPort;
  sframe?: SFrameTransformHandle;
  sframeActive: boolean;
  attachedSFrameSenders: WeakSet<RTCRtpSender>;
  attachedSFrameReceivers: WeakSet<RTCRtpReceiver>;
  boundRemoteTracks: WeakSet<MediaStreamTrack>;
  trackCleanups: Map<MediaStreamTrack, () => void>;
  videoSender?: RTCRtpSender;
  localTracksAttached: boolean;
  installedSenderEpochCounter?: number;
  acceptInProgress?: boolean;
  makingOffer: boolean;
  needsPostRollbackRenegotiation: boolean;
  pendingLocalRenegotiation: boolean;
  needsVideoSyncAfterConnect: boolean;
  iceRestartCount: number;
  iceDisconnectTimer?: ReturnType<typeof setTimeout>;
  handshakeWatchdogTimer?: ReturnType<typeof setTimeout>;
  handshakeWatchdogAttempts: number;
  remoteStream: MediaStream;
  remoteDescriptionSet: boolean;
  pendingRemoteIce: RTCIceCandidateInit[];
  pendingOutboundIce: RTCIceCandidateInit[];
  pendingEarly1to1MediaStates: CallMediaStateFrameInput[];
  inviteSent: boolean;
  pinnedDtlsFingerprint?: string;
  stopSpeakingMonitor?: () => void;
};

type PendingGroupPeerEntry = {
  groupId: GroupId;
  participant: PartecipanteGruppoOnlineChiamata;
  attempts: number;
  timer?: ReturnType<typeof setTimeout>;
};

type PendingGroupMediaKeyRetry = {
  groupId: GroupId;
  tacitusId: TacitusId;
  deviceId?: string;
  attempts: number;
  timer?: ReturnType<typeof setTimeout>;
};

type PendingIncomingGroupSignal = {
  frame: GroupCallSignalFrameInput;
  expiresAt: number;
  attempts: number;
};

type BufferedGroupMediaKey = {
  secret: Uint8Array;
  keyId: number;
  expiresAt: number;
};

const MAX_QUEUED_ICE_CANDIDATES = 64;
const MAX_PENDING_EARLY_1TO1_MEDIA_STATES = 8;
const MAX_PENDING_INCOMING_GROUP_SIGNALS = 32;
const PENDING_INCOMING_GROUP_SIGNAL_TTL_MS = 8_000;
const PENDING_INCOMING_RETRY_MS = 300;
const PENDING_GROUP_MEDIA_KEY_TTL_MS = 15_000;
const GROUP_PEER_RETRY_DELAYS_MS = [500, 1_500, 3_000, 6_000, 6_000] as const;
const MAX_GROUP_PEER_RETRY_ATTEMPTS = GROUP_PEER_RETRY_DELAYS_MS.length;
const PAIRWISE_REPAIR_COOLDOWN_MS = 1_500;
const ICE_DISCONNECTED_RESTART_DELAY_MS = 4_000;
const MAX_ICE_RESTARTS_PER_PEER = 3;
const GROUP_IMPOLITE_OFFER_WATCHDOG_MS = 2_000;
const GROUP_HANDSHAKE_WATCHDOG_MS = 3_500;
const MAX_GROUP_HANDSHAKE_WATCHDOG_ATTEMPTS = 2;
const GROUP_TRANSFER_SLOT_WAIT_MS = 1_500;
const DEVICE_TRANSFER_ANSWER_WAIT_MS = 1_500;
const ONE_TO_ONE_PEER_QUEUE_KEY = '__1to1__';

const VIDEO_FALLBACK_ERRORS = new Set([
  'OverconstrainedError',
  'ConstraintNotSatisfiedError',
  'NotReadableError',
  'TrackStartError',
  'AbortError',
]);

const AUDIO_FALLBACK_ERRORS = new Set([
  'OverconstrainedError',
  'ConstraintNotSatisfiedError',
  'NotFoundError',
  'NotReadableError',
  'TrackStartError',
]);

const isCoarsePointerDevice = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(pointer: coarse)').matches;

const buildSoftVideoConstraints = (): MediaTrackConstraints => ({
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30 },
  ...(isCoarsePointerDevice() ? { facingMode: { ideal: 'user' } } : {}),
});

const hasExactDeviceId = (
  constraint: boolean | MediaTrackConstraints,
): boolean => {
  if (typeof constraint !== 'object' || constraint === null) return false;
  const devId = constraint.deviceId;
  return isRecord(devId) && typeof devId.exact === 'string';
};

const VIDEO_CODEC_RTPMAP_PATTERN =
  /^a=rtpmap:(\d+)\s+(H264|VP8|VP9|AV1)\/90000(?:\s|$|\/)/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isValidKeyId = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= 7;

const toFiniteNumber = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

const extractErrorName = (reason: unknown): string =>
  reason instanceof Error
    ? reason.name
    : isRecord(reason) && typeof reason.name === 'string'
      ? reason.name
      : '';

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

const extractVideoCodecInfoFromSdp = (
  sdp?: string,
):
  | { codecMap: VideoCodecPayloadTypeMap; primaryCodec?: VideoCodecHint }
  | undefined => {
  if (!sdp) return undefined;
  let inVideoSection = false;
  let preferredPayloadTypes: string[] = [];
  const codecMap: VideoCodecPayloadTypeMap = {};
  const sectionRtpmapByPt = new Map<string, VideoCodecHint>();
  const sectionOrder: VideoCodecHint[] = [];
  let primaryCodec: VideoCodecHint | undefined;

  const finalizeSection = () => {
    if (primaryCodec !== undefined) return;
    for (const pt of preferredPayloadTypes) {
      const codec = sectionRtpmapByPt.get(pt);
      if (codec) {
        primaryCodec = codec;
        return;
      }
    }
    if (sectionOrder.length > 0) {
      primaryCodec = sectionOrder[0];
    }
  };

  for (const rawLine of sdp.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('m=')) {
      if (inVideoSection) {
        finalizeSection();
      }
      if (line.startsWith('m=video ')) {
        const parts = line.split(/\s+/);
        const port = Number(parts[1]);
        if (Number.isFinite(port) && port > 0) {
          inVideoSection = true;
          preferredPayloadTypes = parts.slice(3);
          sectionRtpmapByPt.clear();
          sectionOrder.length = 0;
        } else {
          inVideoSection = false;
        }
      } else {
        inVideoSection = false;
      }
      continue;
    }
    if (!inVideoSection) continue;
    const match = VIDEO_CODEC_RTPMAP_PATTERN.exec(line);
    if (match) {
      const pt = match[1];
      const ptNum = Number(pt);
      const codec = match[2].toUpperCase() as VideoCodecHint;
      if (Number.isInteger(ptNum) && ptNum >= 0 && ptNum <= 127) {
        codecMap[ptNum] = codec;
      }
      sectionRtpmapByPt.set(pt, codec);
      sectionOrder.push(codec);
    }
  }
  if (inVideoSection) {
    finalizeSection();
  }
  if (Object.keys(codecMap).length === 0 && primaryCodec === undefined) {
    return undefined;
  }
  return {
    codecMap,
    ...(primaryCodec !== undefined ? { primaryCodec } : {}),
  };
};

const sdpHasActiveVideoSection = (sdp?: string): boolean => {
  if (!sdp) return false;
  for (const rawLine of sdp.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('m=video ')) {
      const parts = line.split(/\s+/);
      const port = Number(parts[1]);
      if (Number.isFinite(port) && port > 0) {
        return true;
      }
    }
  }
  return false;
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
    (record.screenShare !== undefined &&
      typeof record.screenShare !== 'boolean') ||
    (record.sframeSupported !== undefined &&
      typeof record.sframeSupported !== 'boolean') ||
    (record.multiDeviceSupported !== undefined &&
      typeof record.multiDeviceSupported !== 'boolean')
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
    ...(record.screenShare !== undefined
      ? { screenShare: record.screenShare }
      : {}),
    sframeSupported: record.sframeSupported === true,
    multiDeviceSupported: record.multiDeviceSupported === true,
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
    typeof record.audioMuto !== 'boolean' ||
    (record.screenShare !== undefined &&
      typeof record.screenShare !== 'boolean')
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
    ...(record.screenShare !== undefined
      ? { screenShare: record.screenShare }
      : {}),
    audioMuto: record.audioMuto,
    ...(renegotiateOfferSdp !== undefined ? { renegotiateOfferSdp } : {}),
    ...(renegotiateAnswerSdp !== undefined ? { renegotiateAnswerSdp } : {}),
    ...(dtlsFingerprint !== undefined ? { dtlsFingerprint } : {}),
  };
};

const parse1to1DeviceOfferOrAnswerSignal = (
  record: Record<string, unknown>,
  expectedKind: 'call.device_offer' | 'call.device_answer',
): CallDeviceOfferOrAnswerSignal | undefined => {
  if (record.kind !== expectedKind) return undefined;
  if (
    typeof record.sdp !== 'string' ||
    !record.sdp.trim() ||
    typeof record.dtlsFingerprint !== 'string' ||
    !record.dtlsFingerprint.trim() ||
    typeof record.sframeKey !== 'string' ||
    !isValidKeyId(record.keyId) ||
    typeof record.video !== 'boolean' ||
    typeof record.audioMuto !== 'boolean' ||
    (record.screenShare !== undefined &&
      typeof record.screenShare !== 'boolean') ||
    (record.sframeSupported !== undefined &&
      typeof record.sframeSupported !== 'boolean') ||
    (record.mode !== undefined &&
      record.mode !== 'standard' &&
      record.mode !== 'companion' &&
      record.mode !== 'transfer')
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
    ...(record.screenShare !== undefined
      ? { screenShare: record.screenShare }
      : {}),
    audioMuto: record.audioMuto,
    sframeSupported: record.sframeSupported === true,
    ...(record.mode !== undefined ? { mode: record.mode } : {}),
  };
};

const parse1to1DeviceLeaveSignal = (
  record: Record<string, unknown>,
): CallDeviceLeaveSignal | undefined => {
  if (record.kind !== 'call.device_leave') return undefined;
  if (
    record.reason !== undefined &&
    record.reason !== 'transfer' &&
    record.reason !== 'leave'
  ) {
    return undefined;
  }
  return {
    kind: 'call.device_leave',
    ...(record.reason !== undefined ? { reason: record.reason } : {}),
  };
};

const parseSiblingWebRtcOfferOrAnswerSignal = (
  payload: unknown,
  expectedKind: 'webrtc.offer' | 'webrtc.answer',
): SiblingWebRtcOfferOrAnswerSignal | undefined => {
  const record =
    typeof payload === 'string'
      ? parseJsonRecord(payload)
      : isRecord(payload)
        ? payload
        : undefined;
  if (!record || record.kind !== expectedKind) return undefined;
  if (
    typeof record.callId !== 'string' ||
    !record.callId.trim() ||
    typeof record.sdp !== 'string' ||
    !record.sdp.trim() ||
    typeof record.dtlsFingerprint !== 'string' ||
    !record.dtlsFingerprint.trim() ||
    typeof record.sframeKey !== 'string' ||
    !isValidKeyId(record.keyId) ||
    typeof record.video !== 'boolean' ||
    typeof record.audioMuto !== 'boolean' ||
    (record.screenShare !== undefined &&
      typeof record.screenShare !== 'boolean') ||
    (record.sframeSupported !== undefined &&
      typeof record.sframeSupported !== 'boolean')
  ) {
    return undefined;
  }
  if (!isValidEncodedSFrameSecret(record.sframeKey)) return undefined;
  return {
    kind: expectedKind,
    callId: record.callId,
    sdp: record.sdp,
    dtlsFingerprint: record.dtlsFingerprint,
    sframeKey: record.sframeKey,
    keyId: record.keyId,
    video: record.video,
    ...(record.screenShare !== undefined
      ? { screenShare: record.screenShare }
      : {}),
    audioMuto: record.audioMuto,
    sframeSupported: record.sframeSupported === true,
  };
};

const parseSiblingWebRtcIceSignal = (
  payload: unknown,
): SiblingWebRtcIceSignal | undefined => {
  const record =
    typeof payload === 'string'
      ? parseJsonRecord(payload)
      : isRecord(payload)
        ? payload
        : undefined;
  if (
    !record ||
    record.kind !== 'webrtc.ice' ||
    typeof record.callId !== 'string' ||
    !record.callId.trim() ||
    !isRecord(record.candidate)
  ) {
    return undefined;
  }
  const candidate = record.candidate as RTCIceCandidateInit;
  if (typeof candidate.candidate !== 'string') return undefined;
  return {
    kind: 'webrtc.ice',
    callId: record.callId,
    candidate,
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
    (record.screenShare !== undefined &&
      typeof record.screenShare !== 'boolean') ||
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
    ...(record.screenShare !== undefined
      ? { screenShare: record.screenShare }
      : {}),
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
    typeof record.audioMuto !== 'boolean' ||
    (record.screenShare !== undefined &&
      typeof record.screenShare !== 'boolean')
  ) {
    return undefined;
  }
  return {
    kind: 'media_state',
    video: record.video,
    ...(record.screenShare !== undefined
      ? { screenShare: record.screenShare }
      : {}),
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

const buildVideoConstraints = (deviceId?: string): MediaTrackConstraints => {
  const soft = buildSoftVideoConstraints();
  if (deviceId) {
    return {
      width: soft.width,
      height: soft.height,
      frameRate: soft.frameRate,
      deviceId: { exact: deviceId },
    };
  }
  return soft;
};

export const createCallManager = (deps: CallManagerDeps): CallManager => {
  const webrtc = deps.webrtc ?? createBrowserWebRtcAdapter();
  const ringtone = deps.ringtone ?? createCallRingtone();
  const clock = deps.clock ?? (() => Date.now());
  const randomBytes = deps.generateRandomBytes ?? defaultRandomBytes;
  const ringTimeoutMs = deps.ringTimeoutMs ?? TIMEOUT_SQUILLO_CHIAMATA_MS;

  let localStream: MediaStream | undefined;
  let activeScreenTrack: MediaStreamTrack | undefined;
  let localSFrameSender: SFrameSenderState | undefined;
  let localEpochSecret: Uint8Array | undefined;
  let localKeyId = 0;
  let localEpochCounter = 0;
  let stopLocalSpeakingMonitor: (() => void) | undefined;
  let selectedAudioDeviceId: string | undefined;
  let selectedVideoDeviceId: string | undefined;
  let ringTimeout: ReturnType<typeof setTimeout> | undefined;
  let incomingTimeout: ReturnType<typeof setTimeout> | undefined;
  let pendingIncomingRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let streamsVersion = 0;
  let callGeneration = 0;
  let groupEpochQueue: Promise<void> = Promise.resolve();
  let mediaToggleQueue: Promise<void> = Promise.resolve();
  let drainingCryptoReady = false;
  let rerunCryptoReadyDrain = false;
  let awaitingGroupRejoinConfirm: GroupId | undefined;
  let localVideoClaimedAt = 0;
  let lastSiblingCameraClaim:
    { fromDeviceId: string; claimedAt: number; remoteWon: boolean } | undefined;

  const peers = new Map<string, PeerSession>();
  const peerSignalQueues = new Map<string, Promise<void>>();
  const earlyIncomingIce = new Map<
    string,
    Array<{ fromId: TacitusId; fromDeviceId?: string; body: string }>
  >();
  const cachedIncomingOffers = new Map<string, CallOfferSignal>();
  const pendingGroupPeers = new Map<string, PendingGroupPeerEntry>();
  const pendingGroupMediaKeyRetries = new Map<
    string,
    PendingGroupMediaKeyRetry
  >();
  const pendingIncomingGroupSignals: PendingIncomingGroupSignal[] = [];
  const pendingGroupMediaKeys = new Map<string, BufferedGroupMediaKey>();
  const lastPairwiseRepairRequestedAt = new Map<string, number>();
  const groupRosterListeners = new Map<GroupId, Set<() => void>>();
  const deviceAnswerWaiters = new Map<string, Set<() => void>>();
  const streamSubscribers = new Set<() => void>();

  const getActiveSiblingTransport = (): SiblingCallTransport | undefined =>
    deps.siblingTransport ?? getSiblingCallTransport();

  const getLocalDeviceId = (): string | undefined => {
    const fromIdentity = deps.getIdentity()?.deviceId?.trim();
    if (fromIdentity) return fromIdentity;
    const fromStore = deps.getState().dispositivi?.deviceIdLocale?.trim();
    return fromStore || undefined;
  };

  const isOwnSiblingPeer = (
    tacitusId: TacitusId,
    deviceId?: string,
  ): boolean => {
    const identity = deps.getIdentity();
    if (!identity || tacitusId !== identity.tacitusId) return false;
    const localDev = getLocalDeviceId();
    return Boolean(deviceId && deviceId !== localDev);
  };

  const getRemote1to1PeerDevices = (scopeId: TacitusId): string[] => {
    const devices: string[] = [];
    for (const peer of peers.values()) {
      if (!peer.isOwnSibling && peer.tacitusId === scopeId && peer.deviceId) {
        devices.push(peer.deviceId);
      }
    }
    return devices;
  };

  const hasActiveOwnSiblingIn1to1Call = (callId: string): boolean => {
    for (const peer of peers.values()) {
      if (peer.isOwnSibling) return true;
    }
    const localDev = getLocalDeviceId();
    const siblingCalls = deps.getState().chiamate.chiamateAltriDispositivi;
    return Object.values(siblingCalls).some(
      entry => entry.callId === callId && entry.ownerDeviceId !== localDev,
    );
  };

  const broadcastSiblingCallState = (
    targetDeviceId?: string,
    endedCall?: {
      callId: string;
      scopeKind: 'contatto' | 'gruppo';
      scopeId: TacitusId | GroupId;
      iniziataIl: number;
    },
  ): void => {
    const transport = getActiveSiblingTransport();
    if (!transport) return;
    if (endedCall) {
      void transport
        .sendControl(
          {
            kind: 'call.sibling_state',
            active: false,
            callId: endedCall.callId,
            scopeKind: endedCall.scopeKind,
            scopeId: endedCall.scopeId,
            videoActive: false,
            screenShareActive: false,
            iniziataIl: endedCall.iniziataIl,
          },
          targetDeviceId,
        )
        .catch(() => {});
      return;
    }
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!active) return;
    if (active.scopeKind === 'contatto' && active.stato !== 'attiva') return;
    const remotePeerDevices =
      active.scopeKind === 'contatto'
        ? getRemote1to1PeerDevices(active.scopeId as TacitusId)
        : undefined;
    void transport
      .sendControl(
        {
          kind: 'call.sibling_state',
          active: true,
          callId: active.callId,
          scopeKind: active.scopeKind,
          scopeId: active.scopeId,
          ...(remotePeerDevices !== undefined ? { remotePeerDevices } : {}),
          ...(active.remoteSupportsMultiDevice !== undefined
            ? { remoteSupportsMultiDevice: active.remoteSupportsMultiDevice }
            : {}),
          videoActive: active.videoLocale,
          screenShareActive: active.condivisioneSchermoLocale === true,
          iniziataIl: active.iniziataIl,
          ...(active.connessaIl !== undefined
            ? { connessaIl: active.connessaIl }
            : {}),
        },
        targetDeviceId,
      )
      .catch(() => {});
  };

  const sendSiblingCameraClaim = (
    source: 'camera' | 'screen',
    claimedAt: number,
  ): void => {
    const transport = getActiveSiblingTransport();
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!transport || !active) return;
    void transport
      .sendControl({
        kind: 'call.sibling_camera_claim',
        callId: active.callId,
        scopeKind: active.scopeKind,
        scopeId: active.scopeId,
        source,
        claimedAt,
      })
      .catch(() => {});
  };

  const sendSiblingMediaState = (
    targetDeviceId: string,
    active: {
      callId: string;
      videoLocale: boolean;
      condivisioneSchermoLocale?: boolean;
      audioMuto: boolean;
    },
  ): void => {
    const transport = getActiveSiblingTransport();
    if (!transport) return;
    void transport
      .sendControl(
        {
          kind: 'call.sibling_media_state',
          callId: active.callId,
          video: active.videoLocale,
          screenShare: active.condivisioneSchermoLocale === true,
          audioMuto: active.audioMuto,
        },
        targetDeviceId,
      )
      .catch(() => {});
  };

  const notifyGroupRosterChanged = (groupId: GroupId): void => {
    const listeners = groupRosterListeners.get(groupId);
    if (!listeners) return;
    for (const listener of Array.from(listeners)) {
      listener();
    }
  };

  const notifyDeviceAnswerReceived = (peerKey: string): void => {
    const waiters = deviceAnswerWaiters.get(peerKey);
    if (!waiters) return;
    deviceAnswerWaiters.delete(peerKey);
    for (const resolve of waiters) {
      resolve();
    }
  };

  const resolveAllDeviceAnswerWaiters = (): void => {
    for (const waiters of deviceAnswerWaiters.values()) {
      for (const resolve of waiters) {
        resolve();
      }
    }
    deviceAnswerWaiters.clear();
  };

  const waitForDeviceAnswer = (
    peerKey: string,
    timeoutMs = DEVICE_TRANSFER_ANSWER_WAIT_MS,
  ): Promise<void> =>
    new Promise<void>(resolve => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        const set = deviceAnswerWaiters.get(peerKey);
        set?.delete(finish);
        if (set && set.size === 0) {
          deviceAnswerWaiters.delete(peerKey);
        }
        resolve();
      };
      let set = deviceAnswerWaiters.get(peerKey);
      if (!set) {
        set = new Set();
        deviceAnswerWaiters.set(peerKey, set);
      }
      set.add(finish);
      timer = setTimeout(finish, timeoutMs);
    });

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

  const enqueueMediaToggleOp = <T>(
    op: (generation: number) => Promise<T>,
  ): Promise<T | undefined> => {
    const generation = callGeneration;
    const run = mediaToggleQueue.then(() => {
      if (generation !== callGeneration) return undefined;
      return op(generation);
    });
    mediaToggleQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const enqueuePeerTask = <T>(
    queueKey: string,
    op: (generation: number) => Promise<T>,
  ): Promise<T | undefined> => {
    const generation = callGeneration;
    const previous = peerSignalQueues.get(queueKey);
    const runTask = (): Promise<T | undefined> => {
      if (generation !== callGeneration) return Promise.resolve(undefined);
      try {
        return op(generation);
      } catch (reason) {
        return Promise.reject(reason);
      }
    };
    let marker!: Promise<void>;
    const next = (previous ? previous.then(runTask) : runTask()).finally(() => {
      if (peerSignalQueues.get(queueKey) === marker) {
        peerSignalQueues.delete(queueKey);
      }
    });
    marker = next.then(
      () => undefined,
      () => undefined,
    );
    peerSignalQueues.set(queueKey, marker);
    return next;
  };

  const resolve1to1Peer = (
    fromId: TacitusId,
    fromDeviceId?: string,
  ): PeerSession | undefined => {
    if (fromDeviceId) {
      const exact = peers.get(chiavePartecipanteChiamata(fromId, fromDeviceId));
      if (exact) return exact;
      const active = deps.getState().chiamate.chiamataAttiva;
      if (active?.stato === 'in-uscita') {
        return peers.get(chiavePartecipanteChiamata(fromId));
      }
      return undefined;
    }
    const legacy = peers.get(chiavePartecipanteChiamata(fromId));
    if (legacy) return legacy;
    const matching = Array.from(peers.values()).filter(
      p => !p.isOwnSibling && p.tacitusId === fromId,
    );
    return matching.length === 1 ? matching[0] : undefined;
  };

  const peerQueueKey = (
    scopeKind: 'contatto' | 'gruppo',
    peerKey: string,
  ): string => {
    if (scopeKind === 'contatto') {
      const active = deps.getState().chiamate.chiamataAttiva;
      if (active?.stato === 'in-uscita') {
        return ONE_TO_ONE_PEER_QUEUE_KEY;
      }
    }
    return peerKey;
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

  const hintPeerVideoCodecFromSdp = (peer: PeerSession, sdp?: string) => {
    const info = extractVideoCodecInfoFromSdp(sdp);
    if (!info) return;
    if (typeof peer.sframe?.setVideoCodecMap === 'function') {
      peer.sframe.setVideoCodecMap(info.codecMap, info.primaryCodec);
    } else if (info.primaryCodec) {
      peer.sframe?.setVideoCodec?.(info.primaryCodec);
    }
  };

  const attachSFrameToSender = (
    peer: PeerSession,
    sender: RTCRtpSender,
    kind?: SFrameMediaKind,
  ): boolean => {
    if (!peer.sframe || !peer.sframeActive) return true;
    if (peer.attachedSFrameSenders.has(sender)) {
      peer.sframe.attachToSender(sender, kind);
      return true;
    }
    const attached = peer.sframe.attachToSender(sender, kind);
    if (attached) {
      peer.attachedSFrameSenders.add(sender);
    }
    return attached;
  };

  const attachSFrameToReceiver = (
    peer: PeerSession,
    receiver: RTCRtpReceiver,
    kind?: SFrameMediaKind,
  ): boolean => {
    if (!peer.sframe || !peer.sframeActive) return true;
    if (peer.attachedSFrameReceivers.has(receiver)) {
      peer.sframe.attachToReceiver(receiver, kind);
      return true;
    }
    const attached = peer.sframe.attachToReceiver(receiver, kind);
    if (attached) {
      peer.attachedSFrameReceivers.add(receiver);
    }
    return attached;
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

  const clearPendingIncomingRetryTimer = () => {
    if (pendingIncomingRetryTimer !== undefined) {
      clearTimeout(pendingIncomingRetryTimer);
      pendingIncomingRetryTimer = undefined;
    }
  };

  const clearPendingGroupPeerEntry = (remoteKey: string) => {
    const entry = pendingGroupPeers.get(remoteKey);
    if (entry?.timer !== undefined) {
      clearTimeout(entry.timer);
    }
    pendingGroupPeers.delete(remoteKey);
  };

  const clearPendingGroupMediaKeyRetry = (remoteKey: string) => {
    const entry = pendingGroupMediaKeyRetries.get(remoteKey);
    if (entry?.timer !== undefined) {
      clearTimeout(entry.timer);
    }
    pendingGroupMediaKeyRetries.delete(remoteKey);
  };

  const clearBufferedGroupMediaKey = (remoteKey: string) => {
    const entry = pendingGroupMediaKeys.get(remoteKey);
    if (entry) {
      entry.secret.fill(0);
      pendingGroupMediaKeys.delete(remoteKey);
    }
  };

  const clearAllPendingGroupState = () => {
    clearPendingIncomingRetryTimer();
    for (const key of Array.from(pendingGroupPeers.keys())) {
      clearPendingGroupPeerEntry(key);
    }
    for (const key of Array.from(pendingGroupMediaKeyRetries.keys())) {
      clearPendingGroupMediaKeyRetry(key);
    }
    pendingIncomingGroupSignals.length = 0;
    for (const key of Array.from(pendingGroupMediaKeys.keys())) {
      clearBufferedGroupMediaKey(key);
    }
    lastPairwiseRepairRequestedAt.clear();
  };

  const requestPairwiseRepairRateLimited = (
    groupId: GroupId,
    peerId: TacitusId,
    deviceId?: string,
  ) => {
    if (!deps.onRequestPairwiseRepair) return;
    const repairKey = `${groupId}:${chiavePartecipanteChiamata(peerId, deviceId)}`;
    const now = clock();
    const lastRequested = lastPairwiseRepairRequestedAt.get(repairKey);
    if (
      lastRequested !== undefined &&
      now - lastRequested < PAIRWISE_REPAIR_COOLDOWN_MS
    ) {
      return;
    }
    lastPairwiseRepairRequestedAt.set(repairKey, now);
    try {
      deps.onRequestPairwiseRepair(groupId, peerId, deviceId);
    } catch {
      // Isolate external pairwise repair failures.
    }
  };

  const clearActiveScreenTrack = () => {
    if (!activeScreenTrack) return;
    const track = activeScreenTrack;
    activeScreenTrack = undefined;
    try {
      track.onended = null;
    } catch {
      // Ignore read-only onended shims.
    }
    if (localStream) {
      try {
        localStream.removeTrack(track);
      } catch {
        // Ignore if track already removed.
      }
    }
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track.
    }
  };

  const clearPeerHandshakeWatchdog = (peer: PeerSession) => {
    if (peer.handshakeWatchdogTimer !== undefined) {
      clearTimeout(peer.handshakeWatchdogTimer);
      peer.handshakeWatchdogTimer = undefined;
    }
  };

  const closePeerSession = (peer: PeerSession) => {
    clearPeerHandshakeWatchdog(peer);
    if (peer.iceDisconnectTimer !== undefined) {
      clearTimeout(peer.iceDisconnectTimer);
      peer.iceDisconnectTimer = undefined;
    }
    for (const cleanup of peer.trackCleanups.values()) {
      cleanup();
    }
    peer.trackCleanups.clear();
    peer.stopSpeakingMonitor?.();
    peer.stopSpeakingMonitor = undefined;
    stopStreamTracks(peer.remoteStream);
    peer.sframe?.close();
    peer.pc.close();
  };

  const cleanupActiveCallResources = () => {
    callGeneration += 1;
    awaitingGroupRejoinConfirm = undefined;
    localVideoClaimedAt = 0;
    lastSiblingCameraClaim = undefined;
    groupEpochQueue = Promise.resolve();
    mediaToggleQueue = Promise.resolve();
    peerSignalQueues.clear();
    resolveAllDeviceAnswerWaiters();
    clearRingTimeout();
    clearAllPendingGroupState();
    ringtone.stop();

    stopLocalSpeakingMonitor?.();
    stopLocalSpeakingMonitor = undefined;

    for (const peer of peers.values()) {
      closePeerSession(peer);
    }
    peers.clear();

    clearActiveScreenTrack();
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

  const isPolitePeer = (remoteKey: string): boolean => {
    const localKey = getLocalKey();
    if (!localKey) return false;
    return !shouldInitiateCallOffer(localKey, remoteKey);
  };

  const acquireUserMediaWithFallback = async (
    audioConstraint: boolean | MediaTrackConstraints,
    videoRequested: boolean,
    videoDeviceId?: string,
  ): Promise<MediaStream> => {
    const tryVideoLadder = async (
      audio: boolean | MediaTrackConstraints,
    ): Promise<MediaStream> => {
      if (!videoRequested) {
        return webrtc.getUserMedia({ audio, video: false });
      }
      const videoSteps: Array<boolean | MediaTrackConstraints> = videoDeviceId
        ? [
            buildVideoConstraints(videoDeviceId),
            { deviceId: { exact: videoDeviceId } },
            { deviceId: { ideal: videoDeviceId } },
            true,
          ]
        : [buildVideoConstraints(), true];

      let lastError: unknown;
      for (let i = 0; i < videoSteps.length; i += 1) {
        const step = videoSteps[i];
        try {
          return await webrtc.getUserMedia({ audio, video: step });
        } catch (reason) {
          lastError = reason;
          if (i >= videoSteps.length - 1) {
            throw reason;
          }
          const errorName = extractErrorName(reason);
          const isRetryableVideoError =
            VIDEO_FALLBACK_ERRORS.has(errorName) ||
            (errorName === 'NotFoundError' && hasExactDeviceId(step));
          if (!isRetryableVideoError) {
            throw reason;
          }
        }
      }
      throw lastError;
    };

    try {
      return await tryVideoLadder(audioConstraint);
    } catch (reason) {
      const errorName = extractErrorName(reason);
      if (
        hasExactDeviceId(audioConstraint) &&
        AUDIO_FALLBACK_ERRORS.has(errorName)
      ) {
        return tryVideoLadder(true);
      }
      throw reason;
    }
  };

  const startLocalSpeakingDetector = (stream: MediaStream) => {
    stopLocalSpeakingMonitor?.();
    stopLocalSpeakingMonitor = undefined;
    if (stream.getAudioTracks().length === 0) return;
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

  const isActiveTransceiver = (t: RTCRtpTransceiver): boolean =>
    t.direction !== 'stopped' && t.currentDirection !== 'stopped';

  const findActiveVideoTransceiver = (
    transceivers: readonly RTCRtpTransceiver[],
    peer: PeerSession,
  ): RTCRtpTransceiver | undefined => {
    const active = transceivers.filter(isActiveTransceiver);
    return (
      active.find(
        t =>
          t.mid !== null &&
          (t.receiver?.track?.kind === 'video' ||
            t.sender?.track?.kind === 'video'),
      ) ??
      active.find(
        t =>
          t.receiver?.track?.kind === 'video' ||
          t.sender?.track?.kind === 'video' ||
          (peer.videoSender !== undefined && t.sender === peer.videoSender),
      )
    );
  };

  const ensureRecvOnlyTransceiversForOffer = (
    peer: PeerSession,
    needed: { audio?: boolean; video?: boolean },
  ): void => {
    if (typeof peer.pc.addTransceiver !== 'function') return;
    const activeTransceivers =
      typeof peer.pc.getTransceivers === 'function'
        ? peer.pc.getTransceivers().filter(isActiveTransceiver)
        : [];

    if (needed.audio) {
      const hasAudioTransceiver = activeTransceivers.some(
        t =>
          t.receiver?.track?.kind === 'audio' ||
          t.sender?.track?.kind === 'audio',
      );
      const hasAudioSender = peer.pc
        .getSenders()
        .some(s => s.track?.kind === 'audio');
      if (!hasAudioTransceiver && !hasAudioSender) {
        const audioTx = peer.pc.addTransceiver('audio', {
          direction: 'recvonly',
        });
        if (peer.sframe && peer.sframeActive) {
          if (audioTx.sender) {
            attachSFrameToSender(peer, audioTx.sender, 'audio');
          }
          if (audioTx.receiver) {
            attachSFrameToReceiver(peer, audioTx.receiver, 'audio');
          }
        }
      }
    }

    if (needed.video) {
      const existingVideo = findActiveVideoTransceiver(
        activeTransceivers,
        peer,
      );
      if (!existingVideo && !peer.videoSender) {
        const videoTx = peer.pc.addTransceiver('video', {
          direction: 'recvonly',
        });
        if (videoTx.sender) {
          peer.videoSender = videoTx.sender;
        }
        if (peer.sframe && peer.sframeActive) {
          if (videoTx.sender) {
            attachSFrameToSender(peer, videoTx.sender, 'video');
          }
          if (videoTx.receiver) {
            attachSFrameToReceiver(peer, videoTx.receiver, 'video');
          }
        }
      }
    }
  };

  const attachLocalTracksToPeer = async (
    peer: PeerSession,
    options?: { skipVideo?: boolean },
  ): Promise<void> => {
    if (!localStream || peer.localTracksAttached) return;
    const transceivers = peer.pc
      .getTransceivers?.()
      .filter(isActiveTransceiver);
    const existingSenders = peer.pc.getSenders();
    let attachedCount = 0;
    let failedAny = false;

    for (const track of localStream.getTracks()) {
      if (options?.skipVideo && track.kind === 'video') {
        continue;
      }
      const mediaKind: SFrameMediaKind =
        track.kind === 'audio' ? 'audio' : 'video';
      let sender: RTCRtpSender;
      const alreadyBoundTransceiver = transceivers?.find(
        t => t.sender?.track === track,
      );
      const alreadyBoundSender =
        alreadyBoundTransceiver?.sender ??
        existingSenders.find(s => s.track === track);
      if (alreadyBoundSender) {
        if (
          alreadyBoundTransceiver &&
          (alreadyBoundTransceiver.direction === 'recvonly' ||
            alreadyBoundTransceiver.direction === 'inactive')
        ) {
          alreadyBoundTransceiver.direction = 'sendrecv';
        }
        sender = alreadyBoundSender;
      } else {
        const matchingTransceiver = transceivers?.find(
          t =>
            (t.receiver?.track?.kind === track.kind ||
              t.sender?.track?.kind === track.kind) &&
            t.sender.track === null,
        );
        if (matchingTransceiver) {
          if (
            matchingTransceiver.direction === 'recvonly' ||
            matchingTransceiver.direction === 'inactive'
          ) {
            matchingTransceiver.direction = 'sendrecv';
          }
          await matchingTransceiver.sender.replaceTrack(track);
          sender = matchingTransceiver.sender;
        } else {
          sender = peer.pc.addTrack(track, localStream);
        }
      }

      if (track.kind === 'video') {
        peer.videoSender = sender;
      }
      if (peer.sframe && peer.sframeActive) {
        if (attachSFrameToSender(peer, sender, mediaKind)) {
          attachedCount += 1;
        } else {
          failedAny = true;
        }
      }
    }

    peer.localTracksAttached = true;

    if (peer.sframe && failedAny) {
      if (attachedCount === 0) {
        peer.sframe.close();
        peer.sframe = undefined;
      } else {
        peer.sframe.setPassthrough(true);
      }
      peer.sframeActive = false;
      syncActiveModalitaE2ee();
    }
  };

  const attachOrReplaceVideoTrackOnPeer = async (
    peer: PeerSession,
    videoTrack: MediaStreamTrack,
    stream: MediaStream,
  ): Promise<boolean> => {
    if (typeof peer.pc.getTransceivers === 'function') {
      const transceivers = peer.pc.getTransceivers();
      const videoTransceiver = findActiveVideoTransceiver(transceivers, peer);
      if (videoTransceiver) {
        if (
          videoTransceiver.direction === 'recvonly' ||
          videoTransceiver.direction === 'inactive'
        ) {
          videoTransceiver.direction = 'sendrecv';
        }
        await videoTransceiver.sender.replaceTrack(videoTrack);
        peer.videoSender = videoTransceiver.sender;
        if (peer.sframe && peer.sframeActive) {
          if (!attachSFrameToSender(peer, videoTransceiver.sender, 'video')) {
            downgradePeerToDtlsOnly(peer);
          }
        }
        return (
          videoTransceiver.currentDirection !== 'sendrecv' &&
          videoTransceiver.currentDirection !== 'sendonly'
        );
      }

      const sender =
        typeof peer.pc.addTransceiver === 'function'
          ? peer.pc.addTransceiver(videoTrack, {
              direction: 'sendrecv',
              streams: [stream],
            }).sender
          : peer.pc.addTrack(videoTrack, stream);
      peer.videoSender = sender;
      if (peer.sframe && peer.sframeActive) {
        if (!attachSFrameToSender(peer, sender, 'video')) {
          downgradePeerToDtlsOnly(peer);
        }
      }
      return true;
    }

    const existingVideoSender = peer.pc
      .getSenders()
      .find(
        sender =>
          sender.track?.kind === 'video' ||
          (peer.videoSender !== undefined && sender === peer.videoSender),
      );
    if (existingVideoSender && existingVideoSender.track?.kind !== 'audio') {
      await existingVideoSender.replaceTrack(videoTrack);
      peer.videoSender = existingVideoSender;
      if (peer.sframe && peer.sframeActive) {
        if (!attachSFrameToSender(peer, existingVideoSender, 'video')) {
          downgradePeerToDtlsOnly(peer);
        }
      }
      return false;
    }

    const sender = peer.pc.addTrack(videoTrack, stream);
    peer.videoSender = sender;
    if (peer.sframe && peer.sframeActive) {
      if (!attachSFrameToSender(peer, sender, 'video')) {
        downgradePeerToDtlsOnly(peer);
      }
    }
    return true;
  };

  const clearVideoTrackOnPeer = async (peer: PeerSession): Promise<void> => {
    let videoSender: RTCRtpSender | undefined;
    if (typeof peer.pc.getTransceivers === 'function') {
      const videoTransceiver = findActiveVideoTransceiver(
        peer.pc.getTransceivers(),
        peer,
      );
      videoSender = videoTransceiver?.sender;
    } else {
      videoSender = peer.pc
        .getSenders()
        .find(
          sender =>
            sender.track?.kind === 'video' ||
            (peer.videoSender !== undefined && sender === peer.videoSender),
        );
    }
    if (!videoSender) return;
    try {
      await videoSender.replaceTrack(null);
    } catch {
      peer.pc.removeTrack(videoSender);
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

  const flushPendingOutboundIce = (
    peer: PeerSession,
    scopeKind: 'contatto' | 'gruppo',
    scopeId: TacitusId | GroupId,
    callId: string,
  ) => {
    peer.inviteSent = true;
    const outboundIce = peer.pendingOutboundIce.splice(0);
    for (const candidate of outboundIce) {
      if (peer.isOwnSibling && scopeKind === 'contatto' && peer.deviceId) {
        void getActiveSiblingTransport()
          ?.sendWebRtcSignal(peer.deviceId, 'webrtc.ice', {
            kind: 'webrtc.ice',
            callId,
            candidate,
          } satisfies SiblingWebRtcIceSignal)
          .catch(() => {});
      } else if (scopeKind === 'contatto') {
        void send1to1Ice(peer, callId, candidate);
      } else {
        void sendGroupSignalEncrypted(
          scopeId as GroupId,
          peer.tacitusId,
          peer.deviceId,
          'ice',
          { kind: 'ice', candidate },
        ).catch(() => {});
      }
    }
  };

  const applyPendingGroupMediaKey = (peer: PeerSession) => {
    const buffered = pendingGroupMediaKeys.get(peer.key);
    if (!buffered) return;
    pendingGroupMediaKeys.delete(peer.key);
    try {
      if (clock() <= buffered.expiresAt && peer.sframe && peer.sframeActive) {
        peer.sframe.setReceiverKey(buffered.secret, buffered.keyId);
      }
    } finally {
      buffered.secret.fill(0);
    }
  };

  const bindRemoteTrackListeners = (
    session: PeerSession,
    track: MediaStreamTrack,
  ) => {
    if (session.boundRemoteTracks.has(track)) return;
    session.boundRemoteTracks.add(track);
    const handleTrackEvent = () => {
      if (peers.get(session.key) !== session) return;
      notifyStreamsChanged();
    };
    const prevOnUnmute = track.onunmute;
    const prevOnEnded = track.onended;
    try {
      track.onunmute = event => {
        prevOnUnmute?.call(track, event);
        handleTrackEvent();
      };
      track.onended = event => {
        prevOnEnded?.call(track, event);
        handleTrackEvent();
      };
      session.trackCleanups.set(track, () => {
        try {
          track.onunmute = prevOnUnmute;
          track.onended = prevOnEnded;
        } catch {
          // Ignore read-only track handlers during teardown.
        }
      });
    } catch {
      // Ignore synthetic tracks with frozen handler properties.
    }
  };

  const syncRemoteStreamFromReceivers = (session: PeerSession): void => {
    const receivers = session.pc.getReceivers?.() ?? [];
    const transceivers = session.pc.getTransceivers?.();
    const inactiveReceivers = new Set<RTCRtpReceiver>();
    if (transceivers) {
      for (const transceiver of transceivers) {
        if (
          !isActiveTransceiver(transceiver) ||
          transceiver.currentDirection === 'inactive' ||
          transceiver.currentDirection === 'sendonly'
        ) {
          inactiveReceivers.add(transceiver.receiver);
        }
      }
    }
    let mutated = false;
    for (const existing of session.remoteStream.getTracks()) {
      if (existing.readyState === 'ended') {
        session.remoteStream.removeTrack(existing);
        const cleanup = session.trackCleanups.get(existing);
        if (cleanup) {
          cleanup();
          session.trackCleanups.delete(existing);
        }
        mutated = true;
      }
    }
    for (const receiver of receivers) {
      if (inactiveReceivers.has(receiver)) continue;
      const track = receiver.track;
      if (!track || track.readyState === 'ended') continue;
      const present = session.remoteStream
        .getTracks()
        .some(existing => existing.id === track.id);
      if (!present) {
        session.remoteStream.addTrack(track);
        bindRemoteTrackListeners(session, track);
        mutated = true;
      }
    }
    if (mutated) {
      notifyStreamsChanged();
    }
  };

  const send1to1MediaStateToPeer = async (
    peer: PeerSession,
    extra?: {
      renegotiateOfferSdp?: string;
      renegotiateAnswerSdp?: string;
      dtlsFingerprint?: string;
    },
  ) => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!active || active.scopeKind !== 'contatto' || peer.isOwnSibling) return;
    const relay = deps.getRelay();
    if (!relay.inviaStatoMediaChiamata) return;

    const compressedOffer =
      extra?.renegotiateOfferSdp !== undefined
        ? await compressTextDeflateB64(extra.renegotiateOfferSdp)
        : undefined;
    const compressedAnswer =
      extra?.renegotiateAnswerSdp !== undefined
        ? await compressTextDeflateB64(extra.renegotiateAnswerSdp)
        : undefined;

    const payload: CallMediaStateSignal = {
      kind: 'call.media_state',
      video: active.videoLocale,
      screenShare: active.condivisioneSchermoLocale === true,
      audioMuto: active.audioMuto,
      ...(compressedOffer !== undefined
        ? { renegotiateOfferSdp: compressedOffer }
        : {}),
      ...(compressedAnswer !== undefined
        ? { renegotiateAnswerSdp: compressedAnswer }
        : {}),
      ...(extra?.dtlsFingerprint !== undefined
        ? { dtlsFingerprint: extra.dtlsFingerprint }
        : {}),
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

  const broadcast1to1MediaState = async (
    excludePeerKeys?: ReadonlySet<string>,
  ) => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!active || active.scopeKind !== 'contatto') return;
    const tasks: Promise<void>[] = [];
    for (const peer of Array.from(peers.values())) {
      if (excludePeerKeys?.has(peer.key)) continue;
      if (peer.isOwnSibling) {
        if (peer.deviceId) {
          sendSiblingMediaState(peer.deviceId, active);
        }
      } else {
        tasks.push(send1to1MediaStateToPeer(peer));
      }
    }
    await Promise.all(tasks);
  };

  const sendDeviceLeaveToRemotePeers = (
    activeCallId: string,
    remotePeers: ReadonlyArray<{ tacitusId: TacitusId; deviceId?: string }>,
    reason: 'transfer' | 'leave',
  ): Promise<void> => {
    const relay = deps.getRelay();
    if (!relay.inviaStatoMediaChiamata || remotePeers.length === 0) {
      return Promise.resolve();
    }
    const payload: CallDeviceLeaveSignal = {
      kind: 'call.device_leave',
      reason,
    };
    const serialized = JSON.stringify(payload);
    const sendOne = (target: { tacitusId: TacitusId; deviceId?: string }) => {
      const deliver = (body: string) => {
        relay.inviaStatoMediaChiamata?.({
          toId: target.tacitusId,
          ...(target.deviceId ? { toDeviceId: target.deviceId } : {}),
          callId: activeCallId,
          body,
        });
      };
      try {
        const encrypted = deps.crypto.encrypt1to1(
          target.tacitusId,
          serialized,
          target.deviceId,
        );
        if (typeof encrypted === 'string') {
          deliver(encrypted);
          return Promise.resolve();
        }
        return encrypted.then(deliver).catch(() => {});
      } catch {
        return Promise.resolve();
      }
    };
    return Promise.all(remotePeers.map(sendOne)).then(() => undefined);
  };

  const prepareDerivedPeerEpochMaterial = async (
    peer: PeerSession,
  ): Promise<{ sframeKey: string; keyId: number } | undefined> => {
    const generation = callGeneration;
    if (!localEpochSecret || peers.get(peer.key) !== peer) {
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
  };

  const send1to1RenegotiationOfferInternal = async (
    peer: PeerSession,
    options?: { iceRestart?: boolean },
  ): Promise<boolean> => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'contatto' ||
      peer.isOwnSibling ||
      peers.get(peer.key) !== peer
    ) {
      return false;
    }
    if (active.stato === 'in-uscita' || !peer.remoteDescriptionSet) {
      peer.needsVideoSyncAfterConnect = true;
      return false;
    }
    if (peer.pc.getSignalingState() !== 'stable' || peer.makingOffer) {
      peer.pendingLocalRenegotiation = true;
      return false;
    }

    peer.makingOffer = true;
    try {
      const offer = await peer.pc.createOffer(
        options?.iceRestart ? { iceRestart: true } : undefined,
      );
      await peer.pc.setLocalDescription(offer);
      const sdp = offer.sdp ?? '';
      hintPeerVideoCodecFromSdp(peer, sdp);
      const fp = canonicalSdpDtlsFingerprint(sdp);
      await send1to1MediaStateToPeer(peer, {
        ...(sdp && fp ? { renegotiateOfferSdp: sdp, dtlsFingerprint: fp } : {}),
      });
      return true;
    } finally {
      peer.makingOffer = false;
    }
  };

  const sendSiblingWebRtcOfferInternal = async (
    peer: PeerSession,
    options?: { iceRestart?: boolean },
  ): Promise<boolean> => {
    const active = deps.getState().chiamate.chiamataAttiva;
    const transport = getActiveSiblingTransport();
    if (
      !active ||
      active.scopeKind !== 'contatto' ||
      !peer.isOwnSibling ||
      !peer.deviceId ||
      !transport ||
      !localEpochSecret ||
      peers.get(peer.key) !== peer
    ) {
      return false;
    }
    if (peer.pc.getSignalingState() !== 'stable' || peer.makingOffer) {
      peer.pendingLocalRenegotiation = true;
      return false;
    }

    if (!peer.localTracksAttached) {
      await attachLocalTracksToPeer(peer);
    }
    if (!peer.remoteDescriptionSet) {
      const hasLocalAudio =
        localStream
          ?.getAudioTracks()
          .some(track => track.readyState !== 'ended') ?? false;
      const hasLocalVideo =
        localStream
          ?.getVideoTracks()
          .some(track => track.readyState !== 'ended') ?? false;
      ensureRecvOnlyTransceiversForOffer(peer, {
        audio: !hasLocalAudio,
        video: !hasLocalVideo,
      });
    }

    const epochMaterial = await prepareDerivedPeerEpochMaterial(peer);
    if (!epochMaterial || peers.get(peer.key) !== peer) return false;

    peer.makingOffer = true;
    try {
      const offer = await peer.pc.createOffer(
        options?.iceRestart ? { iceRestart: true } : undefined,
      );
      await peer.pc.setLocalDescription(offer);
      const sdp = offer.sdp ?? '';
      hintPeerVideoCodecFromSdp(peer, sdp);
      const dtlsFingerprint = canonicalSdpDtlsFingerprint(sdp);
      if (!dtlsFingerprint) {
        return false;
      }
      const latestActive = deps.getState().chiamate.chiamataAttiva;
      if (
        !latestActive ||
        latestActive.scopeKind !== 'contatto' ||
        latestActive.callId !== active.callId ||
        peers.get(peer.key) !== peer
      ) {
        return false;
      }
      const compressedSdp = await compressTextDeflateB64(sdp);
      const payload: SiblingWebRtcOfferOrAnswerSignal = {
        kind: 'webrtc.offer',
        callId: latestActive.callId,
        sdp: compressedSdp,
        dtlsFingerprint,
        sframeKey: epochMaterial.sframeKey,
        keyId: epochMaterial.keyId,
        video: latestActive.videoLocale,
        screenShare: latestActive.condivisioneSchermoLocale === true,
        audioMuto: latestActive.audioMuto,
        sframeSupported: peer.sframeActive,
      };
      await transport.sendWebRtcSignal(peer.deviceId, 'webrtc.offer', payload);
      flushPendingOutboundIce(
        peer,
        'contatto',
        latestActive.scopeId,
        latestActive.callId,
      );
      return true;
    } finally {
      peer.makingOffer = false;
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

  const deliverGroupMediaKeyToPeer = async (
    groupId: GroupId,
    peer: PeerSession,
    epochSecretSnapshot: Uint8Array,
    epochCounterSnapshot: number,
    keyIdSnapshot: number,
    generation: number,
  ): Promise<boolean> => {
    const peerSecret = await derivePerPeerEpochSecret(
      epochSecretSnapshot,
      peer.key,
    );
    try {
      if (
        generation !== callGeneration ||
        peers.get(peer.key) !== peer ||
        localEpochCounter !== epochCounterSnapshot
      ) {
        return false;
      }
      const encodedPeerSecret = toBase64Url(peerSecret);
      await sendGroupSignalEncrypted(
        groupId,
        peer.tacitusId,
        peer.deviceId,
        'media_key',
        {
          kind: 'media_key',
          sframeKey: encodedPeerSecret,
          keyId: keyIdSnapshot,
        },
      );
      if (
        generation === callGeneration &&
        peers.get(peer.key) === peer &&
        localEpochCounter === epochCounterSnapshot
      ) {
        peer.sframe?.setSenderKey(peerSecret, keyIdSnapshot);
        peer.installedSenderEpochCounter = epochCounterSnapshot;
        clearPendingGroupMediaKeyRetry(peer.key);
      }
      return true;
    } catch {
      return false;
    } finally {
      peerSecret.fill(0);
    }
  };

  const scheduleGroupMediaKeyRetry = (
    groupId: GroupId,
    peer: PeerSession,
    previousAttempts = 0,
  ) => {
    clearPendingGroupMediaKeyRetry(peer.key);
    requestPairwiseRepairRateLimited(groupId, peer.tacitusId, peer.deviceId);
    if (previousAttempts >= MAX_GROUP_PEER_RETRY_ATTEMPTS) return;
    const delay =
      GROUP_PEER_RETRY_DELAYS_MS[previousAttempts] ??
      GROUP_PEER_RETRY_DELAYS_MS[GROUP_PEER_RETRY_DELAYS_MS.length - 1];
    const generation = callGeneration;
    const entry: PendingGroupMediaKeyRetry = {
      groupId,
      tacitusId: peer.tacitusId,
      ...(peer.deviceId ? { deviceId: peer.deviceId } : {}),
      attempts: previousAttempts + 1,
    };
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (generation !== callGeneration) return;
      void retryPendingGroupMediaKey(peer.key);
    }, delay);
    pendingGroupMediaKeyRetries.set(peer.key, entry);
  };

  const retryPendingGroupMediaKey = async (peerKey: string): Promise<void> => {
    const entry = pendingGroupMediaKeyRetries.get(peerKey);
    if (!entry) return;
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    const peer = peers.get(peerKey);
    const active = deps.getState().chiamate.chiamataAttiva;
    if (
      !peer ||
      !active ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== entry.groupId ||
      !localEpochSecret
    ) {
      clearPendingGroupMediaKeyRetry(peerKey);
      return;
    }
    const generation = callGeneration;
    const delivered = await deliverGroupMediaKeyToPeer(
      entry.groupId,
      peer,
      localEpochSecret,
      localEpochCounter,
      localKeyId,
      generation,
    );
    if (
      !delivered &&
      generation === callGeneration &&
      peers.get(peerKey) === peer
    ) {
      scheduleGroupMediaKeyRetry(entry.groupId, peer, entry.attempts);
    }
  };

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

      const epochSecretSnapshot = localEpochSecret;
      const epochCounterSnapshot = localEpochCounter;
      const keyIdSnapshot = localKeyId;
      const currentPeers = Array.from(peers.values());

      await Promise.all(
        currentPeers.map(async peer => {
          if (
            generation !== callGeneration ||
            peers.get(peer.key) !== peer ||
            localEpochCounter !== epochCounterSnapshot
          ) {
            return;
          }
          const ok = await deliverGroupMediaKeyToPeer(
            groupId,
            peer,
            epochSecretSnapshot,
            epochCounterSnapshot,
            keyIdSnapshot,
            generation,
          );
          if (
            !ok &&
            generation === callGeneration &&
            peers.get(peer.key) === peer
          ) {
            scheduleGroupMediaKeyRetry(groupId, peer, 0);
          }
        }),
      );
    });
  };

  const initiateGroupOfferToPeerInternal = async (
    groupId: GroupId,
    peer: PeerSession,
    options?: { iceRestart?: boolean; allowRetryHaveLocalOffer?: boolean },
  ): Promise<boolean> => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== groupId ||
      !localEpochSecret ||
      peers.get(peer.key) !== peer
    ) {
      return false;
    }
    const signalingState = peer.pc.getSignalingState();
    const canRetryInitialOffer =
      options?.allowRetryHaveLocalOffer === true &&
      !peer.remoteDescriptionSet &&
      signalingState === 'have-local-offer';
    if (
      (signalingState !== 'stable' && !canRetryInitialOffer) ||
      peer.makingOffer
    ) {
      peer.pendingLocalRenegotiation = true;
      return false;
    }

    if (!peer.localTracksAttached) {
      await attachLocalTracksToPeer(peer);
    }
    if (!peer.remoteDescriptionSet) {
      const hasLocalAudio =
        localStream
          ?.getAudioTracks()
          .some(track => track.readyState !== 'ended') ?? false;
      const hasLocalVideo =
        localStream
          ?.getVideoTracks()
          .some(track => track.readyState !== 'ended') ?? false;
      ensureRecvOnlyTransceiversForOffer(peer, {
        audio: !hasLocalAudio,
        video: !active.videoLocale && !hasLocalVideo,
      });
    }

    // RC-7: install per-peer sender key BEFORE setLocalDescription so no early frames leak/drop.
    const epochMaterial = await prepareGroupPeerEpochMaterial(groupId, peer);
    if (!epochMaterial || peers.get(peer.key) !== peer) return false;

    peer.makingOffer = true;
    try {
      const offer = await peer.pc.createOffer(
        options?.iceRestart ? { iceRestart: true } : undefined,
      );
      await peer.pc.setLocalDescription(offer);
      const sdp = offer.sdp ?? '';
      hintPeerVideoCodecFromSdp(peer, sdp);
      const dtlsFingerprint = canonicalSdpDtlsFingerprint(sdp);
      if (!dtlsFingerprint) {
        throw new Error('Impronta DTLS locale assente nell’offerta SDP.');
      }
      const latestActive = deps.getState().chiamate.chiamataAttiva;
      if (
        !latestActive ||
        latestActive.scopeKind !== 'gruppo' ||
        latestActive.scopeId !== groupId ||
        peers.get(peer.key) !== peer
      ) {
        return false;
      }
      const compressedSdp = await compressTextDeflateB64(sdp);
      try {
        await sendGroupSignalEncrypted(
          groupId,
          peer.tacitusId,
          peer.deviceId,
          'offer',
          {
            kind: 'offer',
            sdp: compressedSdp,
            dtlsFingerprint,
            sframeKey: epochMaterial.sframeKey,
            keyId: epochMaterial.keyId,
            video: latestActive.videoLocale,
            screenShare: latestActive.condivisioneSchermoLocale === true,
            audioMuto: latestActive.audioMuto,
            sframeSupported: peer.sframeActive,
          },
        );
      } catch (reason) {
        if (
          !peer.remoteDescriptionSet &&
          peer.pc.getSignalingState() === 'have-local-offer'
        ) {
          try {
            await peer.pc.setLocalDescription({ type: 'rollback' });
          } catch {
            // Ignore rollback errors on shims that do not support it.
          }
        }
        throw reason;
      }
      flushPendingOutboundIce(peer, 'gruppo', groupId, latestActive.callId);
      return true;
    } finally {
      peer.makingOffer = false;
    }
  };

  const triggerIceRestartForPeer = async (
    peer: PeerSession,
    scopeKind: 'contatto' | 'gruppo',
    scopeId: TacitusId | GroupId,
  ): Promise<void> => {
    if (peers.get(peer.key) !== peer) return;
    if (isPolitePeer(peer.key)) return;
    if (!peer.remoteDescriptionSet) return;
    if (peer.iceRestartCount >= MAX_ICE_RESTARTS_PER_PEER) return;
    const active = deps.getState().chiamate.chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== scopeKind ||
      active.scopeId !== scopeId
    ) {
      return;
    }
    peer.iceRestartCount += 1;

    await enqueuePeerTask(peerQueueKey(scopeKind, peer.key), async () => {
      if (peers.get(peer.key) !== peer) return;
      if (peer.pc.getSignalingState() !== 'stable') return;
      peer.pc.restartIce?.();
      try {
        if (scopeKind === 'contatto') {
          if (peer.isOwnSibling) {
            await sendSiblingWebRtcOfferInternal(peer, { iceRestart: true });
          } else {
            await send1to1RenegotiationOfferInternal(peer, {
              iceRestart: true,
            });
          }
        } else {
          await initiateGroupOfferToPeerInternal(scopeId as GroupId, peer, {
            iceRestart: true,
          });
        }
      } catch {
        // Ignore ICE restart signaling error; subsequent state changes or reconnect handle recovery.
      }
    });
  };

  const createPeerSession = (params: {
    tacitusId: TacitusId;
    deviceId?: string;
    scopeKind: 'contatto' | 'gruppo';
    scopeId: TacitusId | GroupId;
    callId: string;
    inviteSent: boolean;
    isPrimary1to1Peer?: boolean;
    allowSFrame?: boolean;
    deferLocalTracks?: boolean;
    skipPendingMediaKeyFlush?: boolean;
  }): PeerSession => {
    const key = chiavePartecipanteChiamata(params.tacitusId, params.deviceId);
    const ownSibling = isOwnSiblingPeer(params.tacitusId, params.deviceId);
    const isPrimary1to1 =
      params.scopeKind === 'contatto' &&
      !ownSibling &&
      params.isPrimary1to1Peer === true;
    const iceServers = deps.getState().chiamate.iceServers;
    const pc = webrtc.createPeerConnection(iceServers);
    const sframe =
      params.allowSFrame !== false && webrtc.supportsSFrame()
        ? webrtc.createSFrameTransform()
        : undefined;
    // Primary 1:1 peer uses localEpochSecret directly for 4.1.0 backward compatibility.
    // Secondary 1:1 peers, own-sibling 1:1 peers, and all group peers MUST use HKDF per-peer secrets.
    let installedSenderEpochCounter: number | undefined;
    if (isPrimary1to1 && sframe && localEpochSecret) {
      sframe.setSenderKey(localEpochSecret, localKeyId);
      installedSenderEpochCounter = localEpochCounter;
    }

    const remoteStream = createEmptyMediaStream();
    const session: PeerSession = {
      key,
      tacitusId: params.tacitusId,
      ...(params.deviceId ? { deviceId: params.deviceId } : {}),
      isOwnSibling: ownSibling,
      isPrimary1to1,
      pc,
      ...(sframe ? { sframe } : {}),
      sframeActive: Boolean(sframe),
      attachedSFrameSenders: new WeakSet<RTCRtpSender>(),
      attachedSFrameReceivers: new WeakSet<RTCRtpReceiver>(),
      boundRemoteTracks: new WeakSet<MediaStreamTrack>(),
      trackCleanups: new Map<MediaStreamTrack, () => void>(),
      localTracksAttached: false,
      ...(installedSenderEpochCounter !== undefined
        ? { installedSenderEpochCounter }
        : {}),
      makingOffer: false,
      needsPostRollbackRenegotiation: false,
      pendingLocalRenegotiation: false,
      needsVideoSyncAfterConnect: false,
      iceRestartCount: 0,
      handshakeWatchdogAttempts: 0,
      remoteStream,
      remoteDescriptionSet: false,
      pendingRemoteIce: [],
      pendingOutboundIce: [],
      pendingEarly1to1MediaStates: [],
      inviteSent: params.inviteSent,
    };

    pc.onTrack((track, _streams, receiver, transceiver) => {
      const trackKind: SFrameMediaKind =
        track.kind === 'audio' ? 'audio' : 'video';
      if (receiver && session.sframe && session.sframeActive) {
        if (!attachSFrameToReceiver(session, receiver, trackKind)) {
          downgradePeerToDtlsOnly(session);
        }
      }
      if (
        track.kind === 'video' &&
        transceiver?.sender &&
        session.sframe &&
        session.sframeActive
      ) {
        attachSFrameToSender(session, transceiver.sender, 'video');
      }

      // RC-10: prune stale tracks of the same kind before adding the replacement track,
      // while never evicting a live unmuted track in favor of a muted placeholder track.
      for (const existing of session.remoteStream.getTracks()) {
        if (existing.kind === track.kind && existing.id !== track.id) {
          const existingLiveUnmuted =
            existing.readyState !== 'ended' && !existing.muted;
          if (existingLiveUnmuted && track.muted) {
            continue;
          }
          session.remoteStream.removeTrack(existing);
          const cleanup = session.trackCleanups.get(existing);
          if (cleanup) {
            cleanup();
            session.trackCleanups.delete(existing);
          }
        }
      }
      const alreadyPresent = session.remoteStream
        .getTracks()
        .some(existing => existing.id === track.id);
      if (!alreadyPresent) {
        session.remoteStream.addTrack(track);
      }
      bindRemoteTrackListeners(session, track);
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
      if (!session.inviteSent) {
        if (session.pendingOutboundIce.length < MAX_QUEUED_ICE_CANDIDATES) {
          session.pendingOutboundIce.push(candidate);
        }
        return;
      }
      if (
        session.isOwnSibling &&
        params.scopeKind === 'contatto' &&
        session.deviceId
      ) {
        void getActiveSiblingTransport()
          ?.sendWebRtcSignal(session.deviceId, 'webrtc.ice', {
            kind: 'webrtc.ice',
            callId: params.callId,
            candidate,
          } satisfies SiblingWebRtcIceSignal)
          .catch(() => {});
      } else if (params.scopeKind === 'contatto') {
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
        if (session.iceDisconnectTimer !== undefined) {
          clearTimeout(session.iceDisconnectTimer);
          session.iceDisconnectTimer = undefined;
        }
        session.iceRestartCount = 0;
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
          broadcastSiblingCallState();
        }
      } else if (state === 'failed') {
        if (session.iceDisconnectTimer !== undefined) {
          clearTimeout(session.iceDisconnectTimer);
          session.iceDisconnectTimer = undefined;
        }
        deps.dispatch(
          partecipanteChiamataAggiornato({
            chiave: session.key,
            tacitusId: session.tacitusId,
            connesso: false,
            parlando: false,
          }),
        );
        void triggerIceRestartForPeer(
          session,
          params.scopeKind,
          params.scopeId,
        );
      } else if (state === 'disconnected') {
        deps.dispatch(
          partecipanteChiamataAggiornato({
            chiave: session.key,
            tacitusId: session.tacitusId,
            connesso: false,
            parlando: false,
          }),
        );
        if (session.iceDisconnectTimer === undefined) {
          const generation = callGeneration;
          session.iceDisconnectTimer = setTimeout(() => {
            session.iceDisconnectTimer = undefined;
            if (
              generation !== callGeneration ||
              peers.get(session.key) !== session
            ) {
              return;
            }
            const latest = session.pc.getConnectionState();
            if (latest === 'disconnected' || latest === 'failed') {
              void triggerIceRestartForPeer(
                session,
                params.scopeKind,
                params.scopeId,
              );
            }
          }, ICE_DISCONNECTED_RESTART_DELAY_MS);
        }
      }
    });

    if (!params.deferLocalTracks) {
      // Synchronous attachment path for offerers: addTrack executes before any await.
      if (localStream) {
        session.localTracksAttached = true;
        let attachedCount = 0;
        let failedAny = false;
        for (const track of localStream.getTracks()) {
          const mediaKind: SFrameMediaKind =
            track.kind === 'audio' ? 'audio' : 'video';
          const sender = session.pc.addTrack(track, localStream);
          if (track.kind === 'video') {
            session.videoSender = sender;
          }
          if (session.sframe && session.sframeActive) {
            if (attachSFrameToSender(session, sender, mediaKind)) {
              attachedCount += 1;
            } else {
              failedAny = true;
            }
          }
        }
        if (session.sframe && failedAny) {
          if (attachedCount === 0) {
            session.sframe.close();
            session.sframe = undefined;
          } else {
            session.sframe.setPassthrough(true);
          }
          session.sframeActive = false;
        }
      }
    }

    if (params.scopeKind === 'gruppo' && !params.skipPendingMediaKeyFlush) {
      applyPendingGroupMediaKey(session);
    }

    peers.set(key, session);
    return session;
  };

  const schedulePendingGroupPeerRetry = (
    groupId: GroupId,
    participant: PartecipanteGruppoOnlineChiamata,
    previousAttempts = 0,
  ) => {
    const remoteKey = chiavePartecipanteChiamata(
      participant.tacitusId,
      participant.deviceId,
    );
    clearPendingGroupPeerEntry(remoteKey);
    requestPairwiseRepairRateLimited(
      groupId,
      participant.tacitusId,
      participant.deviceId,
    );
    if (previousAttempts >= MAX_GROUP_PEER_RETRY_ATTEMPTS) return;

    const delay =
      GROUP_PEER_RETRY_DELAYS_MS[previousAttempts] ??
      GROUP_PEER_RETRY_DELAYS_MS[GROUP_PEER_RETRY_DELAYS_MS.length - 1];
    const generation = callGeneration;
    const entry: PendingGroupPeerEntry = {
      groupId,
      participant,
      attempts: previousAttempts + 1,
    };
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (generation !== callGeneration) return;
      void retryPendingGroupPeer(remoteKey);
    }, delay);
    pendingGroupPeers.set(remoteKey, entry);
  };

  const retryPendingGroupPeer = async (remoteKey: string): Promise<void> => {
    const entry = pendingGroupPeers.get(remoteKey);
    if (!entry) return;
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    const active = deps.getState().chiamate.chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== entry.groupId
    ) {
      clearPendingGroupPeerEntry(remoteKey);
      return;
    }
    if (peers.has(remoteKey)) {
      clearPendingGroupPeerEntry(remoteKey);
      return;
    }
    const { groupId, participant, attempts } = entry;
    pendingGroupPeers.delete(remoteKey);
    const connected = await ensureGroupPeerConnection(
      groupId,
      participant,
      attempts,
    );
    if (connected) {
      clearPendingGroupPeerEntry(remoteKey);
    }
  };

  const scheduleGroupHandshakeWatchdog = (
    groupId: GroupId,
    peer: PeerSession,
  ): void => {
    if (peer.remoteDescriptionSet) return;
    if (
      peer.handshakeWatchdogAttempts >= MAX_GROUP_HANDSHAKE_WATCHDOG_ATTEMPTS
    ) {
      return;
    }
    const localKey = getLocalKey();
    if (!localKey) return;
    clearPeerHandshakeWatchdog(peer);
    const isImpolite = shouldInitiateCallOffer(localKey, peer.key);
    const delayMs = isImpolite
      ? GROUP_IMPOLITE_OFFER_WATCHDOG_MS
      : GROUP_HANDSHAKE_WATCHDOG_MS;
    const generation = callGeneration;

    peer.handshakeWatchdogTimer = setTimeout(() => {
      peer.handshakeWatchdogTimer = undefined;
      if (generation !== callGeneration || peers.get(peer.key) !== peer) {
        return;
      }
      if (peer.remoteDescriptionSet) return;
      const active = deps.getState().chiamate.chiamataAttiva;
      if (
        !active ||
        active.scopeKind !== 'gruppo' ||
        active.scopeId !== groupId
      ) {
        return;
      }
      peer.handshakeWatchdogAttempts += 1;
      void enqueuePeerTask(peer.key, async () => {
        if (
          generation !== callGeneration ||
          peers.get(peer.key) !== peer ||
          peer.remoteDescriptionSet ||
          peer.makingOffer
        ) {
          return;
        }
        const signalingState = peer.pc.getSignalingState();
        if (isImpolite) {
          if (
            signalingState === 'stable' ||
            signalingState === 'have-local-offer'
          ) {
            await initiateGroupOfferToPeerInternal(groupId, peer, {
              allowRetryHaveLocalOffer: true,
            });
          }
        } else if (signalingState === 'stable') {
          await initiateGroupOfferToPeerInternal(groupId, peer);
        }
        if (
          generation === callGeneration &&
          peers.get(peer.key) === peer &&
          !peer.remoteDescriptionSet
        ) {
          scheduleGroupHandshakeWatchdog(groupId, peer);
        }
      }).catch(() => {
        if (
          generation === callGeneration &&
          peers.get(peer.key) === peer &&
          !peer.remoteDescriptionSet
        ) {
          scheduleGroupHandshakeWatchdog(groupId, peer);
        }
      });
    }, delayMs);
  };

  const ensureGroupPeerConnection = async (
    groupId: GroupId,
    participant: PartecipanteGruppoOnlineChiamata,
    previousRetryAttempts = 0,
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
      clearPendingGroupPeerEntry(remoteKey);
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

    const willInitiateOffer = shouldInitiateCallOffer(localKey, remoteKey);
    const peer = createPeerSession({
      tacitusId: participant.tacitusId,
      deviceId: participant.deviceId,
      scopeKind: 'gruppo',
      scopeId: groupId,
      callId: active.callId,
      inviteSent: false,
      deferLocalTracks: !willInitiateOffer,
      skipPendingMediaKeyFlush: true,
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

    if (willInitiateOffer) {
      const hasLocalAudio =
        localStream
          ?.getAudioTracks()
          .some(track => track.readyState !== 'ended') ?? false;
      const hasLocalVideo =
        localStream
          ?.getVideoTracks()
          .some(track => track.readyState !== 'ended') ?? false;
      ensureRecvOnlyTransceiversForOffer(peer, {
        audio: !hasLocalAudio,
        video: !active.videoLocale && !hasLocalVideo,
      });
      try {
        await enqueuePeerTask(remoteKey, async () => {
          if (peers.get(remoteKey) !== peer) return;
          await initiateGroupOfferToPeerInternal(groupId, peer);
        });
        clearPendingGroupPeerEntry(remoteKey);
        scheduleGroupHandshakeWatchdog(groupId, peer);
        return true;
      } catch {
        // RC-3: never leave a poisoned have-local-offer peer; clean up, request pairwise repair & retry.
        if (peers.get(remoteKey) === peer) {
          closePeerSession(peer);
          peers.delete(remoteKey);
          syncActiveModalitaE2ee();
        }
        schedulePendingGroupPeerRetry(
          groupId,
          participant,
          previousRetryAttempts,
        );
        return false;
      }
    }

    await prepareGroupPeerEpochMaterial(groupId, peer);
    clearPendingGroupPeerEntry(remoteKey);
    scheduleGroupHandshakeWatchdog(groupId, peer);
    return true;
  };

  const terminaChiamata = (reason: MotivoFineChiamata = 'hangup'): void => {
    const active = deps.getState().chiamate.chiamataAttiva;
    const endedSummary = active
      ? {
          callId: active.callId,
          scopeKind: active.scopeKind,
          scopeId: active.scopeId,
          iniziataIl: active.iniziataIl,
        }
      : undefined;
    if (active) {
      try {
        const relay = deps.getRelay();
        if (active.scopeKind === 'contatto') {
          const remotePeers = Array.from(peers.values()).filter(
            p => !p.isOwnSibling,
          );
          if (
            reason === 'hangup' &&
            active.stato === 'attiva' &&
            hasActiveOwnSiblingIn1to1Call(active.callId)
          ) {
            const targets =
              remotePeers.length > 0
                ? remotePeers.map(p => ({
                    tacitusId: p.tacitusId,
                    ...(p.deviceId ? { deviceId: p.deviceId } : {}),
                  }))
                : [
                    {
                      tacitusId: active.scopeId as TacitusId,
                      ...(active.peerDeviceId
                        ? { deviceId: active.peerDeviceId }
                        : {}),
                    },
                  ];
            void sendDeviceLeaveToRemotePeers(active.callId, targets, 'leave');
          } else if (remotePeers.length > 0) {
            for (const remotePeer of remotePeers) {
              relay.terminaChiamata?.({
                toId: remotePeer.tacitusId,
                ...(remotePeer.deviceId
                  ? { toDeviceId: remotePeer.deviceId }
                  : {}),
                callId: active.callId,
                reason,
              });
            }
          } else {
            relay.terminaChiamata?.({
              toId: active.scopeId as TacitusId,
              ...(active.peerDeviceId
                ? { toDeviceId: active.peerDeviceId }
                : {}),
              callId: active.callId,
              reason,
            });
          }
        } else {
          relay.esciChiamataGruppo?.(active.scopeId as GroupId);
        }
      } catch {
        // Local cleanup must always complete even when offline.
      }
    }
    if (endedSummary) {
      broadcastSiblingCallState(undefined, endedSummary);
    }
    cleanupActiveCallResources();
    deps.dispatch(chiamataTerminata(active?.callId));
  };

  const avviaChiamataContatto = async (
    peerId: TacitusId,
    options: { video: boolean },
  ): Promise<boolean> => {
    void resumeSharedAudioContext();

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
      stream = await acquireUserMediaWithFallback(
        selectedAudioDeviceId
          ? { deviceId: { exact: selectedAudioDeviceId } }
          : true,
        options.video,
        selectedVideoDeviceId,
      );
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
        // RC-11: keep inviteSent = false until call.accepted reveals the winning peer.deviceId.
        peer = createPeerSession({
          tacitusId: peerId,
          scopeKind: 'contatto',
          scopeId: peerId,
          callId,
          inviteSent: false,
          isPrimary1to1Peer: true,
        });

        const offer = await peer.pc.createOffer();
        await peer.pc.setLocalDescription(offer);
        sdp = offer.sdp ?? '';
        hintPeerVideoCodecFromSdp(peer, sdp);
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

      const compressedSdp = await compressTextDeflateB64(sdp);
      const signalPayload: CallOfferSignal = {
        kind: 'call.offer',
        sdp: compressedSdp,
        dtlsFingerprint,
        sframeKey: encodedSecret,
        keyId,
        video: options.video,
        screenShare: false,
        sframeSupported: peer.sframeActive,
        multiDeviceSupported: true,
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
          condivisioneSchermoLocale: false,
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
              condivisioneSchermo: false,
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

      if (options.video) {
        localVideoClaimedAt = clock();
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
    void resumeSharedAudioContext();

    const incoming = deps.getState().chiamate.chiamataInArrivo;
    if (!incoming) return false;

    // Acquire microphone/camera BEFORE decrypting incoming.body so permission/device failures
    // never consume the Double Ratchet state and the user can cleanly retry Accept.
    let stream: MediaStream;
    try {
      stream = await acquireUserMediaWithFallback(
        selectedAudioDeviceId
          ? { deviceId: { exact: selectedAudioDeviceId } }
          : true,
        options.video,
        selectedVideoDeviceId,
      );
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
        const parsed = parse1to1SessionSignal(decrypted, 'call.offer');
        if (parsed) {
          const decompressedSdp = await decompressTextDeflateB64(parsed.sdp);
          offer = { ...parsed, sdp: decompressedSdp };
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

    const offerHasVideo = offer.video || sdpHasActiveVideoSection(offer.sdp);
    const needsFollowUpVideoRenegotiation = options.video && !offerHasVideo;

    try {
      localStream = stream;
      const { secret, keyId } = await initLocalSFrame();
      let encodedSecret: string;
      let peer: PeerSession;
      let answerSdp: string;
      let answerFingerprint: string;
      try {
        // RC-5: start callee with inviteSent: false so initial ICE candidates buffer until call.accept is sent.
        peer = createPeerSession({
          tacitusId: incoming.fromId,
          deviceId: incoming.fromDeviceId,
          scopeKind: 'contatto',
          scopeId: incoming.fromId,
          callId: incoming.callId,
          inviteSent: false,
          isPrimary1to1Peer: true,
          allowSFrame: offer.sframeSupported === true,
          deferLocalTracks: true,
        });
        peer.pinnedDtlsFingerprint = offer.dtlsFingerprint;
        if (peer.sframe && peer.sframeActive) {
          peer.sframe.setReceiverKey(remoteSFrameKey, offer.keyId);
        }
        remoteSFrameKey.fill(0);

        hintPeerVideoCodecFromSdp(peer, offer.sdp);
        await peer.pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
        peer.remoteDescriptionSet = true;

        // RC-2: attach audio (and video only if offer had video m-line) before RFC-3264 createAnswer.
        await attachLocalTracksToPeer(peer, {
          skipVideo: needsFollowUpVideoRenegotiation,
        });

        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        answerSdp = answer.sdp ?? '';
        hintPeerVideoCodecFromSdp(peer, answerSdp);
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

      const compressedAnswerSdp = await compressTextDeflateB64(answerSdp);
      const answerPayload: CallAnswerSignal = {
        kind: 'call.answer',
        sdp: compressedAnswerSdp,
        dtlsFingerprint: answerFingerprint,
        sframeKey: encodedSecret,
        keyId,
        video: options.video,
        screenShare: false,
        sframeSupported: peer.sframeActive,
        multiDeviceSupported: true,
      };
      const encryptedAnswer = await deps.crypto.encrypt1to1(
        incoming.fromId,
        JSON.stringify(answerPayload),
        incoming.fromDeviceId,
      );

      cachedIncomingOffers.delete(incoming.callId);
      const now = clock();
      if (options.video) {
        localVideoClaimedAt = now;
      }
      deps.dispatch(chiamataInArrivoAzzerata(incoming.callId));
      deps.dispatch(
        chiamataAvviata({
          callId: incoming.callId,
          scopeKind: 'contatto',
          scopeId: incoming.fromId,
          ...(incoming.fromDeviceId
            ? { peerDeviceId: incoming.fromDeviceId }
            : {}),
          remoteSupportsMultiDevice: offer.multiDeviceSupported === true,
          stato: 'attiva',
          videoLocale: options.video,
          condivisioneSchermoLocale: false,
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
              condivisioneSchermo: offer.video
                ? offer.screenShare === true
                : false,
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

      // RC-5: flush buffered callee ICE candidates now that call.accept & Redux state are live.
      flushPendingOutboundIce(
        peer,
        'contatto',
        incoming.fromId,
        incoming.callId,
      );

      startLocalSpeakingDetector(stream);
      notifyStreamsChanged();
      broadcastSiblingCallState();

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

      // RC-2: audio-only call accepted WITH video -> follow up with a clean 1:1 video renegotiation offer.
      if (needsFollowUpVideoRenegotiation) {
        const localVideoTrack = localStream.getVideoTracks()[0];
        if (localVideoTrack) {
          await enqueuePeerTask(
            peerQueueKey('contatto', peer.key),
            async () => {
              if (peers.get(peer.key) !== peer || !localStream) return;
              const needsReneg = await attachOrReplaceVideoTrackOnPeer(
                peer,
                localVideoTrack,
                localStream,
              );
              if (needsReneg) {
                await send1to1RenegotiationOfferInternal(peer);
              }
            },
          );
        }
      }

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

  const process1to1MediaStateInternal = async (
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
    const resolvedPeer = resolve1to1Peer(frame.fromId, frame.fromDeviceId);

    if (
      active.stato === 'in-uscita' &&
      resolvedPeer &&
      !resolvedPeer.remoteDescriptionSet
    ) {
      if (
        resolvedPeer.pendingEarly1to1MediaStates.length <
        MAX_PENDING_EARLY_1TO1_MEDIA_STATES
      ) {
        resolvedPeer.pendingEarly1to1MediaStates.push(frame);
      }
      return;
    }

    let decrypted: string;
    try {
      decrypted = await deps.crypto.decrypt1to1(
        frame.fromId,
        frame.body,
        frame.fromDeviceId ?? resolvedPeer?.deviceId,
      );
    } catch {
      return;
    }
    const record = parseJsonRecord(decrypted);
    if (!record || typeof record.kind !== 'string') return;

    if (record.kind === 'call.device_offer') {
      const parsedOffer = parse1to1DeviceOfferOrAnswerSignal(
        record,
        'call.device_offer',
      );
      if (!parsedOffer || !localEpochSecret) return;
      let offerSdp: string;
      try {
        offerSdp = await decompressTextDeflateB64(parsedOffer.sdp);
      } catch {
        return;
      }
      if (!verifySdpDtlsFingerprint(offerSdp, parsedOffer.dtlsFingerprint)) {
        return;
      }
      const remoteSecret = decodeValidSFrameSecret(parsedOffer.sframeKey);
      if (!remoteSecret) return;

      const remoteKey = chiavePartecipanteChiamata(
        frame.fromId,
        frame.fromDeviceId,
      );
      let peer = peers.get(remoteKey);
      if (
        peer?.pinnedDtlsFingerprint &&
        !verifySdpDtlsFingerprint(offerSdp, peer.pinnedDtlsFingerprint)
      ) {
        remoteSecret.fill(0);
        return;
      }
      if (!peer) {
        peer = createPeerSession({
          tacitusId: frame.fromId,
          deviceId: frame.fromDeviceId,
          scopeKind: 'contatto',
          scopeId: frame.fromId,
          callId: active.callId,
          inviteSent: false,
          isPrimary1to1Peer: false,
          allowSFrame: parsedOffer.sframeSupported === true,
          deferLocalTracks: true,
        });
      }

      try {
        peer.pinnedDtlsFingerprint = parsedOffer.dtlsFingerprint;
        if (parsedOffer.sframeSupported !== true) {
          downgradePeerToDtlsOnly(peer);
        } else if (peer.sframe && peer.sframeActive) {
          peer.sframe.setReceiverKey(remoteSecret, parsedOffer.keyId);
        }
      } finally {
        remoteSecret.fill(0);
      }

      const offerHasVideo =
        parsedOffer.video || sdpHasActiveVideoSection(offerSdp);
      const localHasLiveVideo =
        localStream
          ?.getVideoTracks()
          .some(track => track.readyState !== 'ended') ?? false;
      const needsFollowUpVideoReneg =
        !peer.localTracksAttached && localHasLiveVideo && !offerHasVideo;

      hintPeerVideoCodecFromSdp(peer, offerSdp);
      await peer.pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
      peer.remoteDescriptionSet = true;
      await flushPendingRemoteIce(peer);

      if (!peer.localTracksAttached) {
        await attachLocalTracksToPeer(peer, {
          skipVideo: needsFollowUpVideoReneg,
        });
      }

      const epochMaterial = await prepareDerivedPeerEpochMaterial(peer);
      if (!epochMaterial || peers.get(remoteKey) !== peer) return;

      const answer = await peer.pc.createAnswer();
      await peer.pc.setLocalDescription(answer);
      syncRemoteStreamFromReceivers(peer);
      const answerSdp = answer.sdp ?? '';
      hintPeerVideoCodecFromSdp(peer, answerSdp);
      const answerFp = canonicalSdpDtlsFingerprint(answerSdp);
      if (!answerFp) return;

      const latestActive = deps.getState().chiamate.chiamataAttiva;
      if (
        !latestActive ||
        latestActive.scopeKind !== 'contatto' ||
        latestActive.callId !== frame.callId ||
        peers.get(remoteKey) !== peer
      ) {
        return;
      }

      const compressedAnswerSdp = await compressTextDeflateB64(answerSdp);
      const answerPayload: CallDeviceOfferOrAnswerSignal = {
        kind: 'call.device_answer',
        sdp: compressedAnswerSdp,
        dtlsFingerprint: answerFp,
        sframeKey: epochMaterial.sframeKey,
        keyId: epochMaterial.keyId,
        video: latestActive.videoLocale,
        screenShare: latestActive.condivisioneSchermoLocale === true,
        audioMuto: latestActive.audioMuto,
        sframeSupported: peer.sframeActive,
      };
      try {
        const encryptedAnswer = await deps.crypto.encrypt1to1(
          frame.fromId,
          JSON.stringify(answerPayload),
          frame.fromDeviceId,
        );
        deps.getRelay().inviaStatoMediaChiamata?.({
          toId: frame.fromId,
          ...(frame.fromDeviceId ? { toDeviceId: frame.fromDeviceId } : {}),
          callId: latestActive.callId,
          body: encryptedAnswer,
        });
      } catch {
        return;
      }

      flushPendingOutboundIce(
        peer,
        'contatto',
        frame.fromId,
        latestActive.callId,
      );
      syncActiveModalitaE2ee();
      deps.dispatch(
        partecipanteChiamataAggiornato({
          chiave: remoteKey,
          tacitusId: frame.fromId,
          ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
          video: parsedOffer.video,
          condivisioneSchermo: parsedOffer.video
            ? parsedOffer.screenShare === true
            : false,
          audioMuto: parsedOffer.audioMuto,
          connesso: peer.pc.getConnectionState() === 'connected',
        }),
      );
      broadcastSiblingCallState();

      if (needsFollowUpVideoReneg) {
        const liveVideoTrack = localStream
          ?.getVideoTracks()
          .find(track => track.readyState !== 'ended');
        if (liveVideoTrack && localStream) {
          const needsReneg = await attachOrReplaceVideoTrackOnPeer(
            peer,
            liveVideoTrack,
            localStream,
          );
          if (needsReneg || !offerHasVideo) {
            await send1to1RenegotiationOfferInternal(peer);
          }
        }
      }
      return;
    }

    if (record.kind === 'call.device_answer') {
      if (!resolvedPeer) return;
      if (resolvedPeer.pc.getSignalingState() !== 'have-local-offer') {
        return;
      }
      const parsedAnswer = parse1to1DeviceOfferOrAnswerSignal(
        record,
        'call.device_answer',
      );
      if (!parsedAnswer) return;
      let answerSdp: string;
      try {
        answerSdp = await decompressTextDeflateB64(parsedAnswer.sdp);
      } catch {
        return;
      }
      if (!verifySdpDtlsFingerprint(answerSdp, parsedAnswer.dtlsFingerprint)) {
        return;
      }
      if (
        resolvedPeer.pinnedDtlsFingerprint &&
        !verifySdpDtlsFingerprint(answerSdp, resolvedPeer.pinnedDtlsFingerprint)
      ) {
        return;
      }
      const remoteSecret = decodeValidSFrameSecret(parsedAnswer.sframeKey);
      if (!remoteSecret) return;

      try {
        resolvedPeer.pinnedDtlsFingerprint = parsedAnswer.dtlsFingerprint;
        if (parsedAnswer.sframeSupported !== true) {
          downgradePeerToDtlsOnly(resolvedPeer);
        } else if (resolvedPeer.sframe && resolvedPeer.sframeActive) {
          resolvedPeer.sframe.setReceiverKey(remoteSecret, parsedAnswer.keyId);
        }
      } finally {
        remoteSecret.fill(0);
      }

      hintPeerVideoCodecFromSdp(resolvedPeer, answerSdp);
      await resolvedPeer.pc.setRemoteDescription({
        type: 'answer',
        sdp: answerSdp,
      });
      resolvedPeer.remoteDescriptionSet = true;
      await flushPendingRemoteIce(resolvedPeer);

      syncActiveModalitaE2ee();
      deps.dispatch(
        partecipanteChiamataAggiornato({
          chiave: resolvedPeer.key,
          tacitusId: frame.fromId,
          ...(resolvedPeer.deviceId ? { deviceId: resolvedPeer.deviceId } : {}),
          video: parsedAnswer.video,
          condivisioneSchermo: parsedAnswer.video
            ? parsedAnswer.screenShare === true
            : false,
          audioMuto: parsedAnswer.audioMuto,
          connesso: resolvedPeer.pc.getConnectionState() === 'connected',
        }),
      );
      notifyDeviceAnswerReceived(resolvedPeer.key);

      if (resolvedPeer.pendingLocalRenegotiation) {
        resolvedPeer.pendingLocalRenegotiation = false;
        await send1to1RenegotiationOfferInternal(resolvedPeer);
      }
      return;
    }

    if (record.kind === 'call.device_leave') {
      const parsedLeave = parse1to1DeviceLeaveSignal(record);
      if (!parsedLeave || !resolvedPeer) return;
      closePeerSession(resolvedPeer);
      peers.delete(resolvedPeer.key);
      peerSignalQueues.delete(resolvedPeer.key);
      deps.dispatch(partecipanteChiamataRimosso(resolvedPeer.key));
      const remainingRemote = Array.from(peers.values()).find(
        p => !p.isOwnSibling,
      );
      if (
        remainingRemote?.deviceId &&
        active.peerDeviceId === resolvedPeer.deviceId
      ) {
        deps.dispatch(
          statoChiamataAggiornato({
            callId: active.callId,
            stato: active.stato,
            peerDeviceId: remainingRemote.deviceId,
          }),
        );
      }
      notifyStreamsChanged();
      syncActiveModalitaE2ee();
      broadcastSiblingCallState();
      return;
    }

    const peer = resolvedPeer;
    if (!peer || !peer.remoteDescriptionSet) return;
    const signal = parse1to1MediaStateSignal(decrypted);
    if (!signal) return;

    deps.dispatch(
      partecipanteChiamataAggiornato({
        chiave: peer.key,
        tacitusId: frame.fromId,
        ...(peer.deviceId ? { deviceId: peer.deviceId } : {}),
        video: signal.video,
        condivisioneSchermo: signal.video ? signal.screenShare === true : false,
        audioMuto: signal.audioMuto,
      }),
    );

    if (signal.renegotiateOfferSdp) {
      let offerSdp: string;
      try {
        offerSdp = await decompressTextDeflateB64(signal.renegotiateOfferSdp);
      } catch {
        return;
      }
      const expectedFp = peer.pinnedDtlsFingerprint ?? signal.dtlsFingerprint;
      if (!expectedFp || !verifySdpDtlsFingerprint(offerSdp, expectedFp)) {
        return;
      }

      const offerCollision =
        peer.makingOffer || peer.pc.getSignalingState() !== 'stable';
      if (offerCollision) {
        if (!isPolitePeer(peer.key)) {
          // Impolite peer ignores colliding remote offer.
          return;
        }
        const hasLocalVideo =
          localStream
            ?.getVideoTracks()
            .some(track => track.readyState !== 'ended') ?? false;
        if (hasLocalVideo || peer.pendingLocalRenegotiation) {
          peer.needsPostRollbackRenegotiation = true;
        }
        try {
          await peer.pc.setLocalDescription({ type: 'rollback' });
        } catch {
          // Guard compatibility if rollback is unsupported by a peer connection shim.
        }
      }

      hintPeerVideoCodecFromSdp(peer, offerSdp);
      await peer.pc.setRemoteDescription({
        type: 'offer',
        sdp: offerSdp,
      });
      peer.remoteDescriptionSet = true;
      await flushPendingRemoteIce(peer);

      const answer = await peer.pc.createAnswer();
      await peer.pc.setLocalDescription(answer);
      syncRemoteStreamFromReceivers(peer);
      const answerSdp = answer.sdp ?? '';
      hintPeerVideoCodecFromSdp(peer, answerSdp);
      const localFp = canonicalSdpDtlsFingerprint(answerSdp);
      if (localFp) {
        await send1to1MediaStateToPeer(peer, {
          renegotiateAnswerSdp: answerSdp,
          dtlsFingerprint: localFp,
        });
      }

      if (peer.needsPostRollbackRenegotiation) {
        peer.needsPostRollbackRenegotiation = false;
        const liveVideoTrack = localStream
          ?.getVideoTracks()
          .find(track => track.readyState !== 'ended');
        if (liveVideoTrack && localStream) {
          await attachOrReplaceVideoTrackOnPeer(
            peer,
            liveVideoTrack,
            localStream,
          );
        }
        await send1to1RenegotiationOfferInternal(peer);
      }
    } else if (signal.renegotiateAnswerSdp) {
      if (peer.pc.getSignalingState() !== 'have-local-offer') {
        return;
      }
      let answerSdp: string;
      try {
        answerSdp = await decompressTextDeflateB64(signal.renegotiateAnswerSdp);
      } catch {
        return;
      }
      const expectedFp = peer.pinnedDtlsFingerprint ?? signal.dtlsFingerprint;
      if (!expectedFp || !verifySdpDtlsFingerprint(answerSdp, expectedFp)) {
        return;
      }
      hintPeerVideoCodecFromSdp(peer, answerSdp);
      await peer.pc.setRemoteDescription({
        type: 'answer',
        sdp: answerSdp,
      });
      await flushPendingRemoteIce(peer);

      if (peer.pendingLocalRenegotiation) {
        peer.pendingLocalRenegotiation = false;
        await send1to1RenegotiationOfferInternal(peer);
      }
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

    const peer =
      peers.get(chiavePartecipanteChiamata(frame.fromId)) ??
      Array.from(peers.values()).find(
        p => !p.isOwnSibling && p.tacitusId === frame.fromId,
      );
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
    await enqueuePeerTask(ONE_TO_ONE_PEER_QUEUE_KEY, async () => {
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
          const parsed = parse1to1SessionSignal(decrypted, 'call.answer');
          if (parsed) {
            const decompressedSdp = await decompressTextDeflateB64(parsed.sdp);
            answer = { ...parsed, sdp: decompressedSdp };
          }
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

        hintPeerVideoCodecFromSdp(peer, answer.sdp);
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
            remoteSupportsMultiDevice: answer.multiDeviceSupported === true,
            ...(frame.fromDeviceId ? { peerDeviceId: frame.fromDeviceId } : {}),
          }),
        );
        deps.dispatch(
          partecipanteChiamataAggiornato({
            chiave: peer.key,
            tacitusId: frame.fromId,
            ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
            video: answer.video,
            condivisioneSchermo: answer.video
              ? answer.screenShare === true
              : false,
            connesso: peer.pc.getConnectionState() === 'connected',
          }),
        );
        broadcastSiblingCallState();

        // RC-11: flush caller ICE candidates ONLY to the winning callee deviceId.
        flushPendingOutboundIce(peer, 'contatto', frame.fromId, frame.callId);

        // Replay any early media_state frames that arrived before call.accepted settled.
        const queuedMediaStates = peer.pendingEarly1to1MediaStates.splice(0);
        for (const earlyFrame of queuedMediaStates) {
          await process1to1MediaStateInternal(earlyFrame);
        }

        // RC-2: if caller toggled webcam/screen share while ringing, negotiate now that call is stable.
        if (peer.needsVideoSyncAfterConnect) {
          peer.needsVideoSyncAfterConnect = false;
          const liveVideoTrack = localStream
            ?.getVideoTracks()
            .find(track => track.readyState !== 'ended');
          if (liveVideoTrack && localStream) {
            const needsReneg = await attachOrReplaceVideoTrackOnPeer(
              peer,
              liveVideoTrack,
              localStream,
            );
            if (needsReneg) {
              await send1to1RenegotiationOfferInternal(peer);
            } else {
              await broadcast1to1MediaState();
            }
          } else {
            await broadcast1to1MediaState();
          }
        }
      } finally {
        peer.acceptInProgress = false;
      }
    });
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

    const queueKey =
      active.stato === 'in-uscita'
        ? ONE_TO_ONE_PEER_QUEUE_KEY
        : frame.fromDeviceId
          ? chiavePartecipanteChiamata(frame.fromId, frame.fromDeviceId)
          : (resolve1to1Peer(frame.fromId)?.key ?? ONE_TO_ONE_PEER_QUEUE_KEY);

    await enqueuePeerTask(queueKey, async () => {
      const currentActive = deps.getState().chiamate.chiamataAttiva;
      if (
        !currentActive ||
        currentActive.scopeKind !== 'contatto' ||
        currentActive.callId !== frame.callId ||
        currentActive.scopeId !== frame.fromId
      ) {
        return;
      }
      const peer = resolve1to1Peer(frame.fromId, frame.fromDeviceId);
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
    });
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
    const queueKey =
      active.stato === 'in-uscita'
        ? ONE_TO_ONE_PEER_QUEUE_KEY
        : frame.fromDeviceId
          ? chiavePartecipanteChiamata(frame.fromId, frame.fromDeviceId)
          : (resolve1to1Peer(frame.fromId)?.key ?? ONE_TO_ONE_PEER_QUEUE_KEY);

    await enqueuePeerTask(queueKey, async () => {
      await process1to1MediaStateInternal(frame);
    });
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

    broadcastSiblingCallState(undefined, {
      callId: active.callId,
      scopeKind: active.scopeKind,
      scopeId: active.scopeId,
      iniziataIl: active.iniziataIl,
    });
    cleanupActiveCallResources();
    deps.dispatch(chiamataTerminata(frame.callId));

    if (frame.reason !== 'hangup') {
      deps.dispatch(
        erroreChiamataImpostato(motivoFineChiamataLabel(frame.reason)),
      );
    }
  };

  const getOwnSiblingDevicesInGroupCall = (groupId: GroupId): string[] => {
    const identity = deps.getIdentity();
    if (!identity) return [];
    const localDev = getLocalDeviceId();
    const siblingIds = new Set<string>();
    const roster = deps.getState().chiamate.chiamateGruppoAttive[groupId] ?? [];
    for (const participant of roster) {
      if (
        participant.tacitusId === identity.tacitusId &&
        participant.deviceId &&
        participant.deviceId !== localDev
      ) {
        siblingIds.add(participant.deviceId);
      }
    }
    for (const [ownerDev, siblingCall] of Object.entries(
      deps.getState().chiamate.chiamateAltriDispositivi,
    )) {
      if (
        ownerDev !== localDev &&
        siblingCall.scopeKind === 'gruppo' &&
        siblingCall.scopeId === groupId
      ) {
        siblingIds.add(ownerDev);
      }
    }
    return Array.from(siblingIds);
  };

  const sendTransferRequestToGroupSiblings = async (
    groupId: GroupId,
    siblingDeviceIds: readonly string[],
  ): Promise<void> => {
    const transport = getActiveSiblingTransport();
    if (!transport || siblingDeviceIds.length === 0) return;
    const siblingCalls = deps.getState().chiamate.chiamateAltriDispositivi;
    await Promise.allSettled(
      siblingDeviceIds.map(devId => {
        const known = siblingCalls[devId];
        const targetCallId =
          known && known.scopeKind === 'gruppo' && known.scopeId === groupId
            ? known.callId
            : '';
        return transport.sendControl(
          {
            kind: 'call.sibling_transfer_request',
            callId: targetCallId,
            scopeKind: 'gruppo',
            scopeId: groupId,
          },
          devId,
        );
      }),
    );
  };

  const waitForGroupSlotToFree = (
    groupId: GroupId,
    timeoutMs = GROUP_TRANSFER_SLOT_WAIT_MS,
  ): Promise<void> => {
    const currentRoster =
      deps.getState().chiamate.chiamateGruppoAttive[groupId] ?? [];
    if (currentRoster.length < MAX_PARTECIPANTI_CHIAMATA_GRUPPO) {
      return Promise.resolve();
    }
    return new Promise<void>(resolve => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        const listeners = groupRosterListeners.get(groupId);
        listeners?.delete(check);
        if (listeners && listeners.size === 0) {
          groupRosterListeners.delete(groupId);
        }
        resolve();
      };
      const check = () => {
        const latest =
          deps.getState().chiamate.chiamateGruppoAttive[groupId] ?? [];
        if (latest.length < MAX_PARTECIPANTI_CHIAMATA_GRUPPO) {
          finish();
        }
      };
      let listeners = groupRosterListeners.get(groupId);
      if (!listeners) {
        listeners = new Set();
        groupRosterListeners.set(groupId, listeners);
      }
      listeners.add(check);
      timer = setTimeout(finish, timeoutMs);
    });
  };

  const entraChiamataGruppo = async (
    groupId: GroupId,
    options: {
      video: boolean;
      initialAudioMuted?: boolean;
      mode?: ModalitaAccessoChiamata;
    },
  ): Promise<boolean> => {
    void resumeSharedAudioContext();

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

    const mode: ModalitaAccessoChiamata = options.mode ?? 'standard';
    const initialAudioMuted = options.initialAudioMuted ?? mode === 'companion';
    const videoRequested = mode === 'companion' ? false : options.video;

    let stream: MediaStream;
    try {
      stream = await acquireUserMediaWithFallback(
        selectedAudioDeviceId
          ? { deviceId: { exact: selectedAudioDeviceId } }
          : true,
        videoRequested,
        selectedVideoDeviceId,
      );
    } catch (reason) {
      if (mode === 'companion') {
        stream = createEmptyMediaStream();
      } else {
        deps.dispatch(
          erroreChiamataImpostato(mapMediaErrorMessage(reason, videoRequested)),
        );
        return false;
      }
    }

    if (initialAudioMuted) {
      for (const track of stream.getAudioTracks()) {
        track.enabled = false;
      }
    }

    const siblingDevicesForTransfer =
      mode === 'transfer' ? getOwnSiblingDevicesInGroupCall(groupId) : [];
    const rosterBeforeJoin =
      deps.getState().chiamate.chiamateGruppoAttive[groupId] ?? [];
    const transferBeforeJoin =
      mode === 'transfer' &&
      siblingDevicesForTransfer.length > 0 &&
      rosterBeforeJoin.length >= MAX_PARTECIPANTI_CHIAMATA_GRUPPO;

    if (transferBeforeJoin) {
      const slotWaiter = waitForGroupSlotToFree(
        groupId,
        GROUP_TRANSFER_SLOT_WAIT_MS,
      );
      await sendTransferRequestToGroupSiblings(
        groupId,
        siblingDevicesForTransfer,
      );
      await slotWaiter;
    }

    const callId = creaCallId(deps.generateCallId);
    try {
      localStream = stream;
      const { secret } = await initLocalSFrame();
      secret.fill(0);
      const modalitaE2ee: ModalitaE2eeMedia = computeActiveModalitaE2ee();
      const now = clock();
      if (videoRequested) {
        localVideoClaimedAt = now;
      }

      deps.dispatch(
        chiamataAvviata({
          callId,
          scopeKind: 'gruppo',
          scopeId: groupId,
          stato: 'attiva',
          videoLocale: videoRequested,
          condivisioneSchermoLocale: false,
          audioMuto: initialAudioMuted,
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
      relay.entraChiamataGruppo(groupId, videoRequested);
      broadcastSiblingCallState();
      if (videoRequested) {
        sendSiblingCameraClaim('camera', now);
      }
      if (
        mode === 'transfer' &&
        !transferBeforeJoin &&
        siblingDevicesForTransfer.length > 0
      ) {
        await sendTransferRequestToGroupSiblings(
          groupId,
          siblingDevicesForTransfer,
        );
      }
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

  const uniscitiChiamataAltroDispositivo = async (
    ownerDeviceId: string,
    mode: 'transfer' | 'companion',
  ): Promise<boolean> => {
    void resumeSharedAudioContext();

    if (deps.getState().chiamate.chiamataAttiva) {
      deps.dispatch(erroreChiamataImpostato('Hai già una chiamata attiva.'));
      return false;
    }
    const siblingCall =
      deps.getState().chiamate.chiamateAltriDispositivi[ownerDeviceId];
    if (!siblingCall) {
      deps.dispatch(
        erroreChiamataImpostato(
          'Nessuna chiamata attiva trovata su quel dispositivo.',
        ),
      );
      return false;
    }

    if (siblingCall.scopeKind === 'gruppo') {
      return entraChiamataGruppo(siblingCall.scopeId as GroupId, {
        video: false,
        initialAudioMuted: mode === 'companion',
        mode,
      });
    }

    if (siblingCall.remoteSupportsMultiDevice !== true) {
      deps.dispatch(
        erroreChiamataImpostato(
          'Il contatto deve aggiornare Tacitus per supportare le chiamate multi-dispositivo.',
        ),
      );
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
    if (!relay.inviaStatoMediaChiamata) {
      deps.dispatch(
        erroreChiamataImpostato('Segnalazione chiamate non disponibile.'),
      );
      return false;
    }

    const initialAudioMuted = mode === 'companion';
    let stream: MediaStream;
    try {
      stream = await acquireUserMediaWithFallback(
        selectedAudioDeviceId
          ? { deviceId: { exact: selectedAudioDeviceId } }
          : true,
        false,
        selectedVideoDeviceId,
      );
    } catch (reason) {
      if (mode === 'companion') {
        stream = createEmptyMediaStream();
      } else {
        deps.dispatch(
          erroreChiamataImpostato(mapMediaErrorMessage(reason, false)),
        );
        return false;
      }
    }

    if (initialAudioMuted) {
      for (const track of stream.getAudioTracks()) {
        track.enabled = false;
      }
    }

    const remoteId = siblingCall.scopeId as TacitusId;
    const remoteTargets: Array<string | undefined> =
      siblingCall.remotePeerDevices && siblingCall.remotePeerDevices.length > 0
        ? [...siblingCall.remotePeerDevices]
        : [undefined];

    try {
      localStream = stream;
      const { secret } = await initLocalSFrame();
      secret.fill(0);
      const now = clock();
      const generation = callGeneration;

      deps.dispatch(
        chiamataAvviata({
          callId: siblingCall.callId,
          scopeKind: 'contatto',
          scopeId: remoteId,
          ...(remoteTargets[0] ? { peerDeviceId: remoteTargets[0] } : {}),
          remoteSupportsMultiDevice: true,
          stato: 'attiva',
          videoLocale: false,
          condivisioneSchermoLocale: false,
          audioMuto: initialAudioMuted,
          parlandoLocale: false,
          modalitaE2ee: computeActiveModalitaE2ee(),
          epocaChiave: 0,
          iniziataIl: siblingCall.iniziataIl,
          connessaIl: siblingCall.connessaIl ?? now,
          partecipanti: {},
          vistaEspansaMobile: false,
        }),
      );

      startLocalSpeakingDetector(stream);
      notifyStreamsChanged();
      broadcastSiblingCallState();

      const hasLocalAudio = stream.getAudioTracks().length > 0;
      const answerWaiters: Promise<void>[] = [];

      for (const remoteDeviceId of remoteTargets) {
        const peer = createPeerSession({
          tacitusId: remoteId,
          deviceId: remoteDeviceId,
          scopeKind: 'contatto',
          scopeId: remoteId,
          callId: siblingCall.callId,
          inviteSent: false,
          isPrimary1to1Peer: false,
        });
        deps.dispatch(
          partecipanteChiamataAggiornato({
            chiave: peer.key,
            tacitusId: remoteId,
            ...(remoteDeviceId ? { deviceId: remoteDeviceId } : {}),
            video: false,
            condivisioneSchermo: false,
            audioMuto: false,
            parlando: false,
            connesso: false,
          }),
        );
        ensureRecvOnlyTransceiversForOffer(peer, {
          audio: !hasLocalAudio,
          video: true,
        });

        const epochMaterial = await prepareDerivedPeerEpochMaterial(peer);
        if (!epochMaterial || generation !== callGeneration) {
          throw new Error(
            'Chiave multimediale per dispositivo non disponibile.',
          );
        }

        peer.makingOffer = true;
        let offerSdp: string;
        let dtlsFingerprint: string;
        try {
          const offer = await peer.pc.createOffer();
          await peer.pc.setLocalDescription(offer);
          offerSdp = offer.sdp ?? '';
          hintPeerVideoCodecFromSdp(peer, offerSdp);
          const fp = canonicalSdpDtlsFingerprint(offerSdp);
          if (!fp) {
            throw new Error('Impronta DTLS locale assente nell’offerta SDP.');
          }
          dtlsFingerprint = fp;
        } finally {
          peer.makingOffer = false;
        }

        const compressedSdp = await compressTextDeflateB64(offerSdp);
        const deviceOfferPayload: CallDeviceOfferOrAnswerSignal = {
          kind: 'call.device_offer',
          sdp: compressedSdp,
          dtlsFingerprint,
          sframeKey: epochMaterial.sframeKey,
          keyId: epochMaterial.keyId,
          video: false,
          screenShare: false,
          audioMuto: initialAudioMuted,
          sframeSupported: peer.sframeActive,
          mode,
        };
        if (mode === 'transfer') {
          answerWaiters.push(
            waitForDeviceAnswer(peer.key, DEVICE_TRANSFER_ANSWER_WAIT_MS),
          );
        }
        const encryptedOffer = await deps.crypto.encrypt1to1(
          remoteId,
          JSON.stringify(deviceOfferPayload),
          remoteDeviceId,
        );
        relay.inviaStatoMediaChiamata({
          toId: remoteId,
          ...(remoteDeviceId ? { toDeviceId: remoteDeviceId } : {}),
          callId: siblingCall.callId,
          body: encryptedOffer,
        });
        flushPendingOutboundIce(peer, 'contatto', remoteId, siblingCall.callId);
      }

      if (mode === 'companion') {
        const siblingPeer = createPeerSession({
          tacitusId: identity.tacitusId,
          deviceId: ownerDeviceId,
          scopeKind: 'contatto',
          scopeId: remoteId,
          callId: siblingCall.callId,
          inviteSent: false,
          isPrimary1to1Peer: false,
        });
        deps.dispatch(
          partecipanteChiamataAggiornato({
            chiave: siblingPeer.key,
            tacitusId: identity.tacitusId,
            deviceId: ownerDeviceId,
            video: siblingCall.videoActive,
            condivisioneSchermo: siblingCall.screenShareActive === true,
            audioMuto: false,
            parlando: false,
            connesso: false,
          }),
        );
        await enqueuePeerTask(siblingPeer.key, async () => {
          if (peers.get(siblingPeer.key) !== siblingPeer) return;
          await sendSiblingWebRtcOfferInternal(siblingPeer);
        });
      } else if (mode === 'transfer') {
        const transferCallId = siblingCall.callId;
        void Promise.allSettled(answerWaiters).then(() => {
          if (generation !== callGeneration) return;
          const latest = deps.getState().chiamate.chiamataAttiva;
          if (!latest || latest.callId !== transferCallId) return;
          const transport = getActiveSiblingTransport();
          if (!transport) return;
          void transport
            .sendControl(
              {
                kind: 'call.sibling_transfer_request',
                callId: transferCallId,
                scopeKind: 'contatto',
                scopeId: remoteId,
              },
              ownerDeviceId,
            )
            .catch(() => {});
        });
      }

      syncActiveModalitaE2ee();
      return true;
    } catch (reason) {
      cleanupActiveCallResources();
      deps.dispatch(chiamataTerminata(siblingCall.callId));
      deps.dispatch(
        erroreChiamataImpostato(
          reason instanceof Error
            ? reason.message
            : 'Collegamento alla chiamata sull’altro dispositivo non riuscito.',
        ),
      );
      return false;
    }
  };

  const gestisciStatoChiamataGruppo = async (
    frame: GroupCallStateFrameInput,
  ): Promise<void> => {
    const active = deps.getState().chiamate.chiamataAttiva;
    const localKey = getLocalKey();
    const incomingKeys = new Set(
      frame.participants.map(p =>
        chiavePartecipanteChiamata(p.tacitusId, p.deviceId),
      ),
    );

    if (awaitingGroupRejoinConfirm === frame.groupId) {
      if (
        !active ||
        active.scopeKind !== 'gruppo' ||
        active.scopeId !== frame.groupId
      ) {
        awaitingGroupRejoinConfirm = undefined;
      } else if (localKey && !incomingKeys.has(localKey)) {
        // Ignore stale unsolicited group.call.state snapshots arriving before rejoin confirms localKey.
        return;
      } else if (localKey && incomingKeys.has(localKey)) {
        awaitingGroupRejoinConfirm = undefined;
      }
    }

    deps.dispatch(
      statoChiamataGruppoImpostato({
        groupId: frame.groupId,
        participants: frame.participants,
      }),
    );
    notifyGroupRosterChanged(frame.groupId);

    if (
      !active ||
      !localKey ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== frame.groupId
    ) {
      return;
    }

    let removedAny = false;
    for (const [key, peer] of peers.entries()) {
      if (!incomingKeys.has(key)) {
        closePeerSession(peer);
        peers.delete(key);
        clearPendingGroupPeerEntry(key);
        clearPendingGroupMediaKeyRetry(key);
        clearBufferedGroupMediaKey(key);
        deps.dispatch(partecipanteChiamataRimosso(key));
        removedAny = true;
      }
    }
    for (const key of Array.from(pendingGroupPeers.keys())) {
      if (!incomingKeys.has(key)) {
        clearPendingGroupPeerEntry(key);
      }
    }
    if (removedAny) {
      notifyStreamsChanged();
      syncActiveModalitaE2ee();
      if (peers.size > 0) {
        await ratchetGroupSenderKeyAndDistribute(frame.groupId);
      }
    }

    const remoteParticipants = frame.participants.filter(
      participant =>
        chiavePartecipanteChiamata(
          participant.tacitusId,
          participant.deviceId,
        ) !== localKey,
    );

    // Pre-seed Redux immediately for all remote participants before async peer negotiation.
    for (const participant of remoteParticipants) {
      const key = chiavePartecipanteChiamata(
        participant.tacitusId,
        participant.deviceId,
      );
      const existingParticipant = active.partecipanti[key];
      deps.dispatch(
        partecipanteChiamataAggiornato({
          chiave: key,
          tacitusId: participant.tacitusId,
          ...(participant.deviceId ? { deviceId: participant.deviceId } : {}),
          video: participant.video,
          ...(existingParticipant
            ? {}
            : {
                audioMuto: false,
                parlando: false,
                connesso: false,
              }),
        }),
      );
    }

    await Promise.allSettled(
      remoteParticipants.map(participant =>
        ensureGroupPeerConnection(frame.groupId, participant),
      ),
    );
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
    try {
      await ensureGroupPeerConnection(frame.groupId, participant);
    } catch {
      // RC-3: isolate failure on new participant without corrupting existing mesh.
    }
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
    notifyGroupRosterChanged(frame.groupId);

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
    clearPendingGroupPeerEntry(remoteKey);
    clearPendingGroupMediaKeyRetry(remoteKey);
    clearBufferedGroupMediaKey(remoteKey);
    for (let i = pendingIncomingGroupSignals.length - 1; i >= 0; i -= 1) {
      const candidate = pendingIncomingGroupSignals[i].frame;
      if (
        candidate.groupId === frame.groupId &&
        chiavePartecipanteChiamata(candidate.fromId, candidate.fromDeviceId) ===
          remoteKey
      ) {
        pendingIncomingGroupSignals.splice(i, 1);
      }
    }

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

  const schedulePendingIncomingGroupSignalsDrain = () => {
    if (pendingIncomingRetryTimer !== undefined) return;
    if (pendingIncomingGroupSignals.length === 0) return;
    const generation = callGeneration;
    pendingIncomingRetryTimer = setTimeout(() => {
      pendingIncomingRetryTimer = undefined;
      if (generation !== callGeneration) return;
      void drainPendingIncomingGroupSignals();
    }, PENDING_INCOMING_RETRY_MS);
  };

  const bufferIncomingGroupSignal = (
    frame: GroupCallSignalFrameInput,
    attempts = 0,
  ) => {
    if (
      pendingIncomingGroupSignals.length >= MAX_PENDING_INCOMING_GROUP_SIGNALS
    ) {
      pendingIncomingGroupSignals.shift();
    }
    pendingIncomingGroupSignals.push({
      frame,
      expiresAt: clock() + PENDING_INCOMING_GROUP_SIGNAL_TTL_MS,
      attempts,
    });
    schedulePendingIncomingGroupSignalsDrain();
  };

  const processDecryptedGroupSignalInternal = async (
    frame: GroupCallSignalFrameInput,
    decrypted: string,
    remoteKey: string,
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

    if (frame.signalKind === 'offer') {
      const parsedOffer = parseGroupOfferOrAnswerSignal(decrypted, 'offer');
      if (!parsedOffer) return;
      let offerSdp: string;
      try {
        offerSdp = await decompressTextDeflateB64(parsedOffer.sdp);
      } catch {
        return;
      }
      if (!verifySdpDtlsFingerprint(offerSdp, parsedOffer.dtlsFingerprint)) {
        return;
      }
      const offer = { ...parsedOffer, sdp: offerSdp };

      let peer = peers.get(remoteKey);
      const createdFresh = !peer;
      if (!peer) {
        peer = createPeerSession({
          tacitusId: frame.fromId,
          deviceId: frame.fromDeviceId,
          scopeKind: 'gruppo',
          scopeId: frame.groupId,
          callId: active.callId,
          inviteSent: false,
          allowSFrame: offer.sframeSupported === true,
          deferLocalTracks: true,
          skipPendingMediaKeyFlush: true,
        });
        clearPendingGroupPeerEntry(remoteKey);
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

      const signalingState = peer.pc.getSignalingState();
      const offerCollision = peer.makingOffer || signalingState !== 'stable';
      if (offerCollision) {
        if (
          signalingState !== 'have-remote-offer' &&
          shouldInitiateCallOffer(localKey, remoteKey)
        ) {
          // Deterministic glare resolution (impolite peer): our offer takes precedence.
          return;
        }
        if (signalingState === 'have-local-offer') {
          const hasLocalVideo =
            localStream
              ?.getVideoTracks()
              .some(track => track.readyState !== 'ended') ?? false;
          if (hasLocalVideo || peer.pendingLocalRenegotiation) {
            peer.needsPostRollbackRenegotiation = true;
          }
          // Polite peer: rollback pending local offer before applying remote offer.
          try {
            await peer.pc.setLocalDescription({ type: 'rollback' });
            if (!peer.remoteDescriptionSet) {
              peer.localTracksAttached = false;
            }
          } catch {
            // Guard compatibility if rollback is unsupported by a peer connection shim.
          }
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

      // RC-7: apply any out-of-order media_key buffered before peer existed (layered after offer's key).
      applyPendingGroupMediaKey(peer);

      const offerHasVideo = offer.video || sdpHasActiveVideoSection(offer.sdp);
      const localHasLiveVideo =
        localStream
          ?.getVideoTracks()
          .some(track => track.readyState !== 'ended') ?? false;
      const needsFollowUpVideoReneg =
        !peer.localTracksAttached && localHasLiveVideo && !offerHasVideo;

      hintPeerVideoCodecFromSdp(peer, offer.sdp);
      await peer.pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
      peer.remoteDescriptionSet = true;
      clearPeerHandshakeWatchdog(peer);
      await flushPendingRemoteIce(peer);

      if (!peer.localTracksAttached) {
        await attachLocalTracksToPeer(peer, {
          skipVideo: needsFollowUpVideoReneg,
        });
      }

      // RC-7: prepare sender key material BEFORE setLocalDescription(answer).
      const epochMaterial = await prepareGroupPeerEpochMaterial(
        frame.groupId,
        peer,
      );
      if (!epochMaterial || peers.get(remoteKey) !== peer) return;

      const answer = await peer.pc.createAnswer();
      await peer.pc.setLocalDescription(answer);
      syncRemoteStreamFromReceivers(peer);
      const answerSdp = answer.sdp ?? '';
      hintPeerVideoCodecFromSdp(peer, answerSdp);
      const answerFp = canonicalSdpDtlsFingerprint(answerSdp);
      if (!answerFp) return;

      const latestActive = deps.getState().chiamate.chiamataAttiva;
      if (
        !latestActive ||
        latestActive.scopeKind !== 'gruppo' ||
        latestActive.scopeId !== frame.groupId ||
        peers.get(remoteKey) !== peer
      ) {
        return;
      }

      const compressedAnswerSdp = await compressTextDeflateB64(answerSdp);
      try {
        await sendGroupSignalEncrypted(
          frame.groupId,
          frame.fromId,
          frame.fromDeviceId,
          'answer',
          {
            kind: 'answer',
            sdp: compressedAnswerSdp,
            dtlsFingerprint: answerFp,
            sframeKey: epochMaterial.sframeKey,
            keyId: epochMaterial.keyId,
            video: latestActive.videoLocale,
            screenShare: latestActive.condivisioneSchermoLocale === true,
            audioMuto: latestActive.audioMuto,
            sframeSupported: peer.sframeActive,
          },
        );
      } catch {
        // Pairwise wasn't ready to encrypt answer; roll back fresh peer & request repair so offer can retry.
        if (createdFresh && peers.get(remoteKey) === peer) {
          closePeerSession(peer);
          peers.delete(remoteKey);
          syncActiveModalitaE2ee();
        }
        requestPairwiseRepairRateLimited(
          frame.groupId,
          frame.fromId,
          frame.fromDeviceId,
        );
        return;
      }

      flushPendingOutboundIce(
        peer,
        'gruppo',
        frame.groupId,
        latestActive.callId,
      );

      syncActiveModalitaE2ee();
      deps.dispatch(
        partecipanteChiamataAggiornato({
          chiave: remoteKey,
          tacitusId: frame.fromId,
          ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
          video: offer.video,
          condivisioneSchermo: offer.video ? offer.screenShare === true : false,
          audioMuto: offer.audioMuto,
        }),
      );

      if (needsFollowUpVideoReneg || peer.needsPostRollbackRenegotiation) {
        peer.needsPostRollbackRenegotiation = false;
        const liveVideoTrack = localStream
          ?.getVideoTracks()
          .find(track => track.readyState !== 'ended');
        if (liveVideoTrack && localStream) {
          const needsReneg = await attachOrReplaceVideoTrackOnPeer(
            peer,
            liveVideoTrack,
            localStream,
          );
          if (needsReneg || !offerHasVideo) {
            await initiateGroupOfferToPeerInternal(frame.groupId, peer);
          }
        } else {
          await initiateGroupOfferToPeerInternal(frame.groupId, peer);
        }
      }
      return;
    }

    if (frame.signalKind === 'media_key') {
      const mediaKey = parseGroupMediaKeySignal(decrypted);
      if (!mediaKey) return;
      const keyBytes = decodeValidSFrameSecret(mediaKey.sframeKey);
      if (!keyBytes) return;
      const existingPeer = peers.get(remoteKey);
      if (!existingPeer || !existingPeer.remoteDescriptionSet) {
        // RC-7: buffer out-of-order media_key arriving before initial offer/answer; zeroize on consume/expire/teardown.
        clearBufferedGroupMediaKey(remoteKey);
        pendingGroupMediaKeys.set(remoteKey, {
          secret: keyBytes,
          keyId: mediaKey.keyId,
          expiresAt: clock() + PENDING_GROUP_MEDIA_KEY_TTL_MS,
        });
        return;
      }
      try {
        if (existingPeer.sframe && existingPeer.sframeActive) {
          existingPeer.sframe.setReceiverKey(keyBytes, mediaKey.keyId);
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
          condivisioneSchermo: mediaState.video
            ? mediaState.screenShare === true
            : false,
          audioMuto: mediaState.audioMuto,
        }),
      );
      if (
        mediaState.video &&
        isOwnSiblingPeer(frame.fromId, frame.fromDeviceId) &&
        frame.fromDeviceId
      ) {
        const latestActive = deps.getState().chiamate.chiamataAttiva;
        if (
          latestActive &&
          (latestActive.videoLocale || latestActive.condivisioneSchermoLocale)
        ) {
          const now = clock();
          const alreadyBeatSibling =
            lastSiblingCameraClaim !== undefined &&
            lastSiblingCameraClaim.fromDeviceId === frame.fromDeviceId &&
            !lastSiblingCameraClaim.remoteWon &&
            now - lastSiblingCameraClaim.claimedAt < 2_000;
          const localDev = getLocalDeviceId() ?? '';
          const shouldYield =
            !alreadyBeatSibling &&
            (now > localVideoClaimedAt || frame.fromDeviceId > localDev);
          if (shouldYield) {
            void enqueueMediaToggleOp(async innerGen => {
              if (innerGen !== callGeneration) return;
              const current = deps.getState().chiamate.chiamataAttiva;
              if (
                !current ||
                (!current.videoLocale && !current.condivisioneSchermoLocale)
              ) {
                return;
              }
              await disableLocalVideoOnAllPeers();
            });
          }
        }
      }
      return;
    }

    let peer = peers.get(remoteKey);
    if (!peer && frame.signalKind === 'ice') {
      const willInitiateOffer = shouldInitiateCallOffer(localKey, remoteKey);
      peer = createPeerSession({
        tacitusId: frame.fromId,
        deviceId: frame.fromDeviceId,
        scopeKind: 'gruppo',
        scopeId: frame.groupId,
        callId: active.callId,
        inviteSent: false,
        deferLocalTracks: !willInitiateOffer,
        skipPendingMediaKeyFlush: true,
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
      scheduleGroupHandshakeWatchdog(frame.groupId, peer);
    }
    if (!peer) return;

    if (frame.signalKind === 'answer') {
      if (peer.pc.getSignalingState() !== 'have-local-offer') {
        return;
      }
      const parsedAnswer = parseGroupOfferOrAnswerSignal(decrypted, 'answer');
      if (!parsedAnswer) return;
      let answerSdp: string;
      try {
        answerSdp = await decompressTextDeflateB64(parsedAnswer.sdp);
      } catch {
        return;
      }
      if (!verifySdpDtlsFingerprint(answerSdp, parsedAnswer.dtlsFingerprint)) {
        return;
      }
      if (
        peer.pinnedDtlsFingerprint &&
        !verifySdpDtlsFingerprint(answerSdp, peer.pinnedDtlsFingerprint)
      ) {
        return;
      }
      const remoteSecret = decodeValidSFrameSecret(parsedAnswer.sframeKey);
      if (!remoteSecret) return;

      try {
        peer.pinnedDtlsFingerprint = parsedAnswer.dtlsFingerprint;
        if (parsedAnswer.sframeSupported !== true) {
          downgradePeerToDtlsOnly(peer);
        } else if (peer.sframe && peer.sframeActive) {
          peer.sframe.setReceiverKey(remoteSecret, parsedAnswer.keyId);
        }
      } finally {
        remoteSecret.fill(0);
      }

      // RC-7: layer any buffered out-of-order media_key on top of the answer's initial epoch key.
      applyPendingGroupMediaKey(peer);

      hintPeerVideoCodecFromSdp(peer, answerSdp);
      await peer.pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
      peer.remoteDescriptionSet = true;
      syncRemoteStreamFromReceivers(peer);
      clearPeerHandshakeWatchdog(peer);
      await flushPendingRemoteIce(peer);

      syncActiveModalitaE2ee();
      deps.dispatch(
        partecipanteChiamataAggiornato({
          chiave: remoteKey,
          tacitusId: frame.fromId,
          ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
          video: parsedAnswer.video,
          condivisioneSchermo: parsedAnswer.video
            ? parsedAnswer.screenShare === true
            : false,
          audioMuto: parsedAnswer.audioMuto,
        }),
      );

      if (peer.pendingLocalRenegotiation) {
        peer.pendingLocalRenegotiation = false;
        await initiateGroupOfferToPeerInternal(frame.groupId, peer);
      }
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
    }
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

    await enqueuePeerTask(remoteKey, async () => {
      const latestActive = deps.getState().chiamate.chiamataAttiva;
      if (
        !latestActive ||
        latestActive.scopeKind !== 'gruppo' ||
        latestActive.scopeId !== frame.groupId
      ) {
        return;
      }
      let decrypted: string;
      try {
        decrypted = await deps.crypto.decryptGroupSignal(
          frame.groupId,
          frame.fromId,
          frame.fromDeviceId,
          frame.body,
        );
      } catch {
        // RC-3: buffer incoming group signal while pairwise handshake Confirm completes.
        requestPairwiseRepairRateLimited(
          frame.groupId,
          frame.fromId,
          frame.fromDeviceId,
        );
        bufferIncomingGroupSignal(frame, 0);
        return;
      }

      await processDecryptedGroupSignalInternal(frame, decrypted, remoteKey);
    });
  };

  const drainPendingIncomingGroupSignals = async (): Promise<void> => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!active || active.scopeKind !== 'gruppo') {
      pendingIncomingGroupSignals.length = 0;
      clearPendingIncomingRetryTimer();
      return;
    }

    const now = clock();
    const snapshot = pendingIncomingGroupSignals.splice(0);
    const stillPending: PendingIncomingGroupSignal[] = [];

    for (const entry of snapshot) {
      if (entry.frame.groupId !== active.scopeId) continue;
      if (now > entry.expiresAt) continue;

      const remoteKey = chiavePartecipanteChiamata(
        entry.frame.fromId,
        entry.frame.fromDeviceId,
      );
      let decryptedOk = false;
      await enqueuePeerTask(remoteKey, async () => {
        const latestActive = deps.getState().chiamate.chiamataAttiva;
        if (
          !latestActive ||
          latestActive.scopeKind !== 'gruppo' ||
          latestActive.scopeId !== entry.frame.groupId
        ) {
          return;
        }
        let decrypted: string;
        try {
          decrypted = await deps.crypto.decryptGroupSignal(
            entry.frame.groupId,
            entry.frame.fromId,
            entry.frame.fromDeviceId,
            entry.frame.body,
          );
        } catch {
          return;
        }
        decryptedOk = true;
        await processDecryptedGroupSignalInternal(
          entry.frame,
          decrypted,
          remoteKey,
        );
      });

      if (!decryptedOk && clock() <= entry.expiresAt) {
        stillPending.push({
          ...entry,
          attempts: entry.attempts + 1,
        });
      }
    }

    for (const entry of stillPending) {
      if (
        pendingIncomingGroupSignals.length < MAX_PENDING_INCOMING_GROUP_SIGNALS
      ) {
        pendingIncomingGroupSignals.push(entry);
      }
    }
    if (pendingIncomingGroupSignals.length > 0) {
      schedulePendingIncomingGroupSignalsDrain();
    }
  };

  const notificaSessioneCrittograficaPronta = (): void => {
    if (drainingCryptoReady) {
      rerunCryptoReadyDrain = true;
      return;
    }
    if (
      pendingGroupPeers.size === 0 &&
      pendingIncomingGroupSignals.length === 0 &&
      pendingGroupMediaKeyRetries.size === 0
    ) {
      return;
    }
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!active || active.scopeKind !== 'gruppo') return;

    drainingCryptoReady = true;
    const generation = callGeneration;
    void (async () => {
      try {
        clearPendingIncomingRetryTimer();
        await drainPendingIncomingGroupSignals();

        if (generation !== callGeneration) return;
        const peerKeys = Array.from(pendingGroupPeers.keys());
        for (const key of peerKeys) {
          if (generation !== callGeneration) return;
          await retryPendingGroupPeer(key);
        }

        if (generation !== callGeneration) return;
        const mediaKeyPeerKeys = Array.from(pendingGroupMediaKeyRetries.keys());
        for (const key of mediaKeyPeerKeys) {
          if (generation !== callGeneration) return;
          await retryPendingGroupMediaKey(key);
        }
      } finally {
        drainingCryptoReady = false;
        if (rerunCryptoReadyDrain) {
          rerunCryptoReadyDrain = false;
          if (
            generation === callGeneration &&
            (pendingGroupPeers.size > 0 ||
              pendingIncomingGroupSignals.length > 0 ||
              pendingGroupMediaKeyRetries.size > 0)
          ) {
            notificaSessioneCrittograficaPronta();
          }
        }
      }
    })();
  };

  const gestisciRiconnessioneGruppo = (groupId: GroupId): void => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== groupId
    ) {
      return;
    }

    // RC-9: tear down stale remote peer PCs while keeping local stream & call session intact, then rejoin.
    clearAllPendingGroupState();
    awaitingGroupRejoinConfirm = groupId;
    for (const [key, peer] of Array.from(peers.entries())) {
      closePeerSession(peer);
      peers.delete(key);
      peerSignalQueues.delete(key);
      deps.dispatch(partecipanteChiamataRimosso(key));
    }
    notifyStreamsChanged();
    syncActiveModalitaE2ee();

    try {
      deps.getRelay().entraChiamataGruppo?.(groupId, active.videoLocale);
    } catch {
      // Ignore transient relay error; next reconnect cycle will retry.
    }
  };

  const broadcastGroupMediaState = async (
    groupId: GroupId,
    video: boolean,
    audioMuto: boolean,
    screenShare = false,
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
            screenShare,
            audioMuto,
          },
        ).catch(() => {}),
      );
    }
    await Promise.all(tasks);
  };

  const attachNewVideoTrackToAllPeers = async (
    videoTrack: MediaStreamTrack,
    screenShare: boolean,
  ): Promise<void> => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!active || !localStream) return;
    const streamSnapshot = localStream;

    if (active.scopeKind === 'contatto' && active.stato === 'in-uscita') {
      const peer = peers.values().next().value;
      if (peer) {
        peer.needsVideoSyncAfterConnect = true;
      }
      return;
    }

    const renegotiatedPeers = new Set<string>();
    for (const peer of Array.from(peers.values())) {
      try {
        await enqueuePeerTask(
          peerQueueKey(active.scopeKind, peer.key),
          async () => {
            if (peers.get(peer.key) !== peer || !localStream) return;
            // Polite group peers that haven't received an initial offer yet will attach localStream on offer.
            if (
              active.scopeKind === 'gruppo' &&
              !peer.localTracksAttached &&
              !peer.remoteDescriptionSet
            ) {
              return;
            }
            const needsRenegotiation = await attachOrReplaceVideoTrackOnPeer(
              peer,
              videoTrack,
              streamSnapshot,
            );
            if (needsRenegotiation) {
              if (active.scopeKind === 'contatto') {
                const sent = peer.isOwnSibling
                  ? await sendSiblingWebRtcOfferInternal(peer)
                  : await send1to1RenegotiationOfferInternal(peer);
                if (sent) {
                  renegotiatedPeers.add(peer.key);
                }
              } else {
                await initiateGroupOfferToPeerInternal(
                  active.scopeId as GroupId,
                  peer,
                );
              }
            }
          },
        );
      } catch {
        // Isolate 1 unreachable/closed peer so the remaining N-1 peers still receive video.
      }
    }

    const latestActive = deps.getState().chiamate.chiamataAttiva;
    if (!latestActive) return;

    if (latestActive.scopeKind === 'contatto') {
      await broadcast1to1MediaState(renegotiatedPeers);
    } else {
      const groupId = latestActive.scopeId as GroupId;
      try {
        deps.getRelay().entraChiamataGruppo?.(groupId, true);
      } catch {
        // Ignore offline update error.
      }
      await broadcastGroupMediaState(
        groupId,
        true,
        latestActive.audioMuto,
        screenShare,
      );
    }
    broadcastSiblingCallState();
  };

  const disableLocalVideoOnAllPeers = async (): Promise<void> => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!active || !localStream) return;

    localVideoClaimedAt = 0;
    clearActiveScreenTrack();
    for (const track of localStream.getVideoTracks()) {
      localStream.removeTrack(track);
      try {
        track.stop();
      } catch {
        // Ignore already-stopped video tracks.
      }
    }

    for (const peer of Array.from(peers.values())) {
      try {
        await clearVideoTrackOnPeer(peer);
      } catch {
        // Isolate per-peer video track removal failure.
      }
    }

    deps.dispatch(
      mediaLocaleAggiornato({
        videoLocale: false,
        condivisioneSchermoLocale: false,
      }),
    );
    notifyStreamsChanged();
    broadcastSiblingCallState();

    const latestActive = deps.getState().chiamate.chiamataAttiva;
    if (!latestActive) return;

    if (latestActive.scopeKind === 'contatto') {
      if (latestActive.stato === 'in-uscita') {
        const peer = peers.values().next().value;
        if (peer) peer.needsVideoSyncAfterConnect = true;
      } else {
        await broadcast1to1MediaState();
      }
    } else {
      const groupId = latestActive.scopeId as GroupId;
      try {
        deps.getRelay().entraChiamataGruppo?.(groupId, false);
      } catch {
        // Ignore offline update error.
      }
      await broadcastGroupMediaState(
        groupId,
        false,
        latestActive.audioMuto,
        false,
      );
    }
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
        active.condivisioneSchermoLocale === true,
      );
    }
  };

  const alternaWebcam = async (): Promise<void> => {
    await enqueueMediaToggleOp(async generation => {
      const active = deps.getState().chiamate.chiamataAttiva;
      if (!active || !localStream || generation !== callGeneration) return;

      const isScreenSharing = active.condivisioneSchermoLocale === true;

      // Turn camera OFF when camera is currently active (and NOT screen sharing).
      if (active.videoLocale && !isScreenSharing) {
        await disableLocalVideoOnAllPeers();
        return;
      }

      // Turn camera ON (or switch cleanly from active screen share to camera).
      let videoStream: MediaStream;
      try {
        videoStream = await acquireUserMediaWithFallback(
          false,
          true,
          selectedVideoDeviceId,
        );
      } catch (reason) {
        deps.dispatch(
          erroreChiamataImpostato(mapMediaErrorMessage(reason, true)),
        );
        return;
      }

      if (generation !== callGeneration || !localStream) {
        stopStreamTracks(videoStream);
        return;
      }

      const videoTrack = videoStream.getVideoTracks()[0];
      if (!videoTrack) {
        stopStreamTracks(videoStream);
        deps.dispatch(
          erroreChiamataImpostato('Nessuna fotocamera disponibile.'),
        );
        return;
      }

      clearActiveScreenTrack();
      for (const existingVideo of localStream.getVideoTracks()) {
        localStream.removeTrack(existingVideo);
        try {
          existingVideo.stop();
        } catch {
          // Ignore already-stopped tracks.
        }
      }

      const claimedAt = clock();
      localVideoClaimedAt = claimedAt;
      localStream.addTrack(videoTrack);
      deps.dispatch(
        mediaLocaleAggiornato({
          videoLocale: true,
          condivisioneSchermoLocale: false,
        }),
      );
      notifyStreamsChanged();
      sendSiblingCameraClaim('camera', claimedAt);

      await attachNewVideoTrackToAllPeers(videoTrack, false);
    });
  };

  const supportsDisplayMedia = (): boolean => {
    if (webrtc.supportsDisplayMedia) {
      return webrtc.supportsDisplayMedia();
    }
    return typeof webrtc.getDisplayMedia === 'function';
  };

  const alternaCondivisioneSchermo = async (): Promise<void> => {
    await enqueueMediaToggleOp(async generation => {
      const active = deps.getState().chiamate.chiamataAttiva;
      if (!active || !localStream || generation !== callGeneration) return;

      if (active.condivisioneSchermoLocale === true || activeScreenTrack) {
        await disableLocalVideoOnAllPeers();
        return;
      }

      if (!supportsDisplayMedia() || !webrtc.getDisplayMedia) {
        deps.dispatch(
          erroreChiamataImpostato(
            'Condivisione schermo non supportata in questo browser.',
          ),
        );
        return;
      }

      let displayStream: MediaStream;
      try {
        displayStream = await webrtc.getDisplayMedia({
          video: { frameRate: { ideal: 30 } },
          audio: false,
        });
      } catch (reason) {
        deps.dispatch(
          erroreChiamataImpostato(mapDisplayMediaErrorMessage(reason)),
        );
        return;
      }

      if (generation !== callGeneration || !localStream) {
        stopStreamTracks(displayStream);
        return;
      }

      const screenTrack = displayStream.getVideoTracks()[0];
      if (!screenTrack) {
        stopStreamTracks(displayStream);
        deps.dispatch(
          erroreChiamataImpostato(
            'Nessuno schermo o finestra disponibile per la condivisione.',
          ),
        );
        return;
      }

      try {
        screenTrack.contentHint = 'detail';
      } catch {
        // Ignore read-only contentHint shims.
      }

      clearActiveScreenTrack();
      for (const existingVideo of localStream.getVideoTracks()) {
        localStream.removeTrack(existingVideo);
        try {
          existingVideo.stop();
        } catch {
          // Ignore already-stopped camera tracks.
        }
      }

      activeScreenTrack = screenTrack;
      try {
        screenTrack.onended = () => {
          void enqueueMediaToggleOp(async innerGeneration => {
            if (
              innerGeneration !== callGeneration ||
              activeScreenTrack !== screenTrack
            ) {
              return;
            }
            await disableLocalVideoOnAllPeers();
          });
        };
      } catch {
        // Ignore read-only onended shims.
      }

      const claimedAt = clock();
      localVideoClaimedAt = claimedAt;
      localStream.addTrack(screenTrack);
      deps.dispatch(
        mediaLocaleAggiornato({
          videoLocale: true,
          condivisioneSchermoLocale: true,
        }),
      );
      notifyStreamsChanged();
      sendSiblingCameraClaim('screen', claimedAt);

      await attachNewVideoTrackToAllPeers(screenTrack, true);
    });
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
      try {
        const audioSender = peer.pc
          .getSenders()
          .find(sender => sender.track?.kind === 'audio');
        if (audioSender) {
          await audioSender.replaceTrack(nextTrack);
        }
      } catch {
        // Isolate per-peer audio track replacement failures.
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
    await enqueueMediaToggleOp(async generation => {
      const active = deps.getState().chiamate.chiamataAttiva;
      if (
        !active ||
        !localStream ||
        !active.videoLocale ||
        active.condivisioneSchermoLocale === true ||
        generation !== callGeneration
      ) {
        return;
      }

      // RC-2 mobile camera lock fix: stop previous camera tracks BEFORE calling getUserMedia.
      const previousTracks = localStream.getVideoTracks();
      for (const oldTrack of previousTracks) {
        localStream.removeTrack(oldTrack);
        try {
          oldTrack.stop();
        } catch {
          // Ignore already-stopped video tracks.
        }
      }

      let replacementStream: MediaStream;
      try {
        replacementStream = await acquireUserMediaWithFallback(
          false,
          true,
          deviceId,
        );
      } catch (reason) {
        await disableLocalVideoOnAllPeers();
        deps.dispatch(
          erroreChiamataImpostato(mapMediaErrorMessage(reason, true)),
        );
        return;
      }

      if (generation !== callGeneration || !localStream) {
        stopStreamTracks(replacementStream);
        return;
      }

      const nextTrack = replacementStream.getVideoTracks()[0];
      if (!nextTrack) {
        stopStreamTracks(replacementStream);
        await disableLocalVideoOnAllPeers();
        return;
      }

      localStream.addTrack(nextTrack);
      for (const peer of Array.from(peers.values())) {
        try {
          const needsReneg = await attachOrReplaceVideoTrackOnPeer(
            peer,
            nextTrack,
            localStream,
          );
          if (needsReneg) {
            if (active.scopeKind === 'contatto') {
              await enqueuePeerTask(
                peerQueueKey('contatto', peer.key),
                async () => {
                  if (peer.isOwnSibling) {
                    await sendSiblingWebRtcOfferInternal(peer);
                  } else {
                    await send1to1RenegotiationOfferInternal(peer);
                  }
                },
              );
            } else {
              await enqueuePeerTask(peer.key, async () => {
                await initiateGroupOfferToPeerInternal(
                  active.scopeId as GroupId,
                  peer,
                );
              });
            }
          }
        } catch {
          // Isolate per-peer camera switch failures.
        }
      }
      notifyStreamsChanged();
    });
  };

  const ottieniDiagnosticaChiamata = async (): Promise<
    DiagnosticaChiamata | undefined
  > => {
    const active = deps.getState().chiamate.chiamataAttiva;
    if (!active) return undefined;

    const peerList = Array.from(peers.values());
    const peerDiagnostics: DiagnosticaPeerChiamata[] = await Promise.all(
      peerList.map(async peer => {
        const signalingState = peer.pc.getSignalingState();
        const connectionState = peer.pc.getConnectionState();
        let iceConnectionState: string = connectionState;
        let audioBytesReceived = 0;
        let audioPacketsReceived = 0;
        let videoFramesDecoded = 0;
        let videoFrameWidth = 0;
        let videoFrameHeight = 0;
        let videoBytesSent = 0;
        let audioBytesSent = 0;

        if (typeof peer.pc.getStats === 'function') {
          try {
            const report = await peer.pc.getStats();
            report.forEach((rawStat: unknown) => {
              if (!isRecord(rawStat)) return;
              const statType = rawStat.type;
              const kind =
                typeof rawStat.kind === 'string'
                  ? rawStat.kind
                  : typeof rawStat.mediaType === 'string'
                    ? rawStat.mediaType
                    : undefined;
              if (statType === 'inbound-rtp') {
                if (kind === 'audio') {
                  audioBytesReceived += toFiniteNumber(rawStat.bytesReceived);
                  audioPacketsReceived += toFiniteNumber(
                    rawStat.packetsReceived,
                  );
                } else if (kind === 'video') {
                  videoFramesDecoded += toFiniteNumber(rawStat.framesDecoded);
                  videoFrameWidth = Math.max(
                    videoFrameWidth,
                    toFiniteNumber(rawStat.frameWidth),
                  );
                  videoFrameHeight = Math.max(
                    videoFrameHeight,
                    toFiniteNumber(rawStat.frameHeight),
                  );
                }
              } else if (statType === 'outbound-rtp') {
                if (kind === 'audio') {
                  audioBytesSent += toFiniteNumber(rawStat.bytesSent);
                } else if (kind === 'video') {
                  videoBytesSent += toFiniteNumber(rawStat.bytesSent);
                }
              } else if (statType === 'candidate-pair') {
                if (
                  rawStat.selected === true ||
                  rawStat.nominated === true ||
                  rawStat.state === 'succeeded'
                ) {
                  if (rawStat.state === 'succeeded') {
                    iceConnectionState = 'connected';
                  } else if (rawStat.state === 'in-progress') {
                    iceConnectionState = 'checking';
                  } else if (rawStat.state === 'failed') {
                    iceConnectionState = 'failed';
                  }
                }
              }
            });
          } catch {
            // Return basic peer diagnostics if getStats rejects on a closing PC.
          }
        }

        return {
          chiave: peer.key,
          tacitusId: peer.tacitusId,
          ...(peer.deviceId ? { deviceId: peer.deviceId } : {}),
          signalingState,
          iceConnectionState,
          connectionState,
          sframeActive: peer.sframeActive,
          audioBytesReceived,
          audioPacketsReceived,
          videoFramesDecoded,
          videoFrameWidth,
          videoFrameHeight,
          videoBytesSent,
          audioBytesSent,
        };
      }),
    );

    return {
      callId: active.callId,
      scopeKind: active.scopeKind,
      scopeId: active.scopeId,
      stato: active.stato,
      videoLocale: active.videoLocale,
      condivisioneSchermoLocale: active.condivisioneSchermoLocale === true,
      peers: peerDiagnostics,
    };
  };

  const elencaDispositivi = (): Promise<AvailableMediaDevices> =>
    webrtc.enumerateDevices();

  const impostaVistaEspansaMobile = (expanded: boolean): void => {
    deps.dispatch(vistaEspansaMobileImpostata(expanded));
  };

  const handleIncomingSiblingWebRtcSignal = async (
    fromDeviceId: string,
    signalKind: SiblingCallWebRtcSignalKind,
    payload: unknown,
  ): Promise<void> => {
    const localDev = getLocalDeviceId();
    const identity = deps.getIdentity();
    const localKey = getLocalKey();
    if (!identity || !localKey || !fromDeviceId || fromDeviceId === localDev) {
      return;
    }
    const siblingKey = chiavePartecipanteChiamata(
      identity.tacitusId,
      fromDeviceId,
    );

    await enqueuePeerTask(siblingKey, async () => {
      const active = deps.getState().chiamate.chiamataAttiva;
      if (!active || active.scopeKind !== 'contatto') return;

      if (signalKind === 'webrtc.ice') {
        const parsedIce = parseSiblingWebRtcIceSignal(payload);
        if (!parsedIce || parsedIce.callId !== active.callId) return;
        let peer = peers.get(siblingKey);
        if (!peer) {
          peer = createPeerSession({
            tacitusId: identity.tacitusId,
            deviceId: fromDeviceId,
            scopeKind: 'contatto',
            scopeId: active.scopeId,
            callId: active.callId,
            inviteSent: false,
            isPrimary1to1Peer: false,
            deferLocalTracks: true,
          });
        }
        if (peer.remoteDescriptionSet) {
          await peer.pc.addIceCandidate(parsedIce.candidate);
        } else if (peer.pendingRemoteIce.length < MAX_QUEUED_ICE_CANDIDATES) {
          peer.pendingRemoteIce.push(parsedIce.candidate);
        }
        return;
      }

      if (signalKind === 'webrtc.offer') {
        const parsedOffer = parseSiblingWebRtcOfferOrAnswerSignal(
          payload,
          'webrtc.offer',
        );
        if (
          !parsedOffer ||
          parsedOffer.callId !== active.callId ||
          !localEpochSecret
        ) {
          return;
        }
        let offerSdp: string;
        try {
          offerSdp = await decompressTextDeflateB64(parsedOffer.sdp);
        } catch {
          return;
        }
        if (!verifySdpDtlsFingerprint(offerSdp, parsedOffer.dtlsFingerprint)) {
          return;
        }
        const remoteSecret = decodeValidSFrameSecret(parsedOffer.sframeKey);
        if (!remoteSecret) return;

        let peer = peers.get(siblingKey);
        if (
          peer?.pinnedDtlsFingerprint &&
          !verifySdpDtlsFingerprint(offerSdp, peer.pinnedDtlsFingerprint)
        ) {
          remoteSecret.fill(0);
          return;
        }
        if (!peer) {
          peer = createPeerSession({
            tacitusId: identity.tacitusId,
            deviceId: fromDeviceId,
            scopeKind: 'contatto',
            scopeId: active.scopeId,
            callId: active.callId,
            inviteSent: false,
            isPrimary1to1Peer: false,
            allowSFrame: parsedOffer.sframeSupported === true,
            deferLocalTracks: true,
          });
          deps.dispatch(
            partecipanteChiamataAggiornato({
              chiave: siblingKey,
              tacitusId: identity.tacitusId,
              deviceId: fromDeviceId,
              connesso: false,
            }),
          );
        }

        const offerCollision =
          peer.makingOffer || peer.pc.getSignalingState() !== 'stable';
        if (offerCollision) {
          if (shouldInitiateCallOffer(localKey, siblingKey)) {
            remoteSecret.fill(0);
            return;
          }
          const hasLocalVideo =
            localStream
              ?.getVideoTracks()
              .some(track => track.readyState !== 'ended') ?? false;
          if (hasLocalVideo || peer.pendingLocalRenegotiation) {
            peer.needsPostRollbackRenegotiation = true;
          }
          try {
            await peer.pc.setLocalDescription({ type: 'rollback' });
            if (!peer.remoteDescriptionSet) {
              peer.localTracksAttached = false;
            }
          } catch {
            // Guard compatibility if rollback is unsupported by a PC shim.
          }
        }

        try {
          peer.pinnedDtlsFingerprint = parsedOffer.dtlsFingerprint;
          if (parsedOffer.sframeSupported !== true) {
            downgradePeerToDtlsOnly(peer);
          } else if (peer.sframe && peer.sframeActive) {
            peer.sframe.setReceiverKey(remoteSecret, parsedOffer.keyId);
          }
        } finally {
          remoteSecret.fill(0);
        }

        const offerHasVideo =
          parsedOffer.video || sdpHasActiveVideoSection(offerSdp);
        const localHasLiveVideo =
          localStream
            ?.getVideoTracks()
            .some(track => track.readyState !== 'ended') ?? false;
        const needsFollowUpVideoReneg =
          !peer.localTracksAttached && localHasLiveVideo && !offerHasVideo;

        hintPeerVideoCodecFromSdp(peer, offerSdp);
        await peer.pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
        peer.remoteDescriptionSet = true;
        await flushPendingRemoteIce(peer);

        if (!peer.localTracksAttached) {
          await attachLocalTracksToPeer(peer, {
            skipVideo: needsFollowUpVideoReneg,
          });
        }

        const epochMaterial = await prepareDerivedPeerEpochMaterial(peer);
        if (!epochMaterial || peers.get(siblingKey) !== peer) return;

        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        const answerSdp = answer.sdp ?? '';
        hintPeerVideoCodecFromSdp(peer, answerSdp);
        const answerFp = canonicalSdpDtlsFingerprint(answerSdp);
        if (!answerFp) return;

        const latestActive = deps.getState().chiamate.chiamataAttiva;
        const transport = getActiveSiblingTransport();
        if (
          !latestActive ||
          latestActive.callId !== parsedOffer.callId ||
          !transport ||
          peers.get(siblingKey) !== peer
        ) {
          return;
        }

        const compressedAnswerSdp = await compressTextDeflateB64(answerSdp);
        const answerPayload: SiblingWebRtcOfferOrAnswerSignal = {
          kind: 'webrtc.answer',
          callId: latestActive.callId,
          sdp: compressedAnswerSdp,
          dtlsFingerprint: answerFp,
          sframeKey: epochMaterial.sframeKey,
          keyId: epochMaterial.keyId,
          video: latestActive.videoLocale,
          screenShare: latestActive.condivisioneSchermoLocale === true,
          audioMuto: latestActive.audioMuto,
          sframeSupported: peer.sframeActive,
        };
        await transport
          .sendWebRtcSignal(fromDeviceId, 'webrtc.answer', answerPayload)
          .catch(() => {});
        flushPendingOutboundIce(
          peer,
          'contatto',
          latestActive.scopeId,
          latestActive.callId,
        );
        syncActiveModalitaE2ee();
        deps.dispatch(
          partecipanteChiamataAggiornato({
            chiave: siblingKey,
            tacitusId: identity.tacitusId,
            deviceId: fromDeviceId,
            video: parsedOffer.video,
            condivisioneSchermo: parsedOffer.video
              ? parsedOffer.screenShare === true
              : false,
            audioMuto: parsedOffer.audioMuto,
            connesso: peer.pc.getConnectionState() === 'connected',
          }),
        );

        if (needsFollowUpVideoReneg || peer.needsPostRollbackRenegotiation) {
          peer.needsPostRollbackRenegotiation = false;
          const liveVideoTrack = localStream
            ?.getVideoTracks()
            .find(track => track.readyState !== 'ended');
          if (liveVideoTrack && localStream) {
            const needsReneg = await attachOrReplaceVideoTrackOnPeer(
              peer,
              liveVideoTrack,
              localStream,
            );
            if (needsReneg || !offerHasVideo) {
              await sendSiblingWebRtcOfferInternal(peer);
            }
          } else {
            await sendSiblingWebRtcOfferInternal(peer);
          }
        }
        return;
      }

      if (signalKind === 'webrtc.answer') {
        const peer = peers.get(siblingKey);
        if (!peer || peer.pc.getSignalingState() !== 'have-local-offer') {
          return;
        }
        const parsedAnswer = parseSiblingWebRtcOfferOrAnswerSignal(
          payload,
          'webrtc.answer',
        );
        if (!parsedAnswer || parsedAnswer.callId !== active.callId) return;
        let answerSdp: string;
        try {
          answerSdp = await decompressTextDeflateB64(parsedAnswer.sdp);
        } catch {
          return;
        }
        if (
          !verifySdpDtlsFingerprint(answerSdp, parsedAnswer.dtlsFingerprint)
        ) {
          return;
        }
        if (
          peer.pinnedDtlsFingerprint &&
          !verifySdpDtlsFingerprint(answerSdp, peer.pinnedDtlsFingerprint)
        ) {
          return;
        }
        const remoteSecret = decodeValidSFrameSecret(parsedAnswer.sframeKey);
        if (!remoteSecret) return;

        try {
          peer.pinnedDtlsFingerprint = parsedAnswer.dtlsFingerprint;
          if (parsedAnswer.sframeSupported !== true) {
            downgradePeerToDtlsOnly(peer);
          } else if (peer.sframe && peer.sframeActive) {
            peer.sframe.setReceiverKey(remoteSecret, parsedAnswer.keyId);
          }
        } finally {
          remoteSecret.fill(0);
        }

        hintPeerVideoCodecFromSdp(peer, answerSdp);
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
        peer.remoteDescriptionSet = true;
        await flushPendingRemoteIce(peer);
        syncActiveModalitaE2ee();
        deps.dispatch(
          partecipanteChiamataAggiornato({
            chiave: siblingKey,
            tacitusId: identity.tacitusId,
            deviceId: fromDeviceId,
            video: parsedAnswer.video,
            condivisioneSchermo: parsedAnswer.video
              ? parsedAnswer.screenShare === true
              : false,
            audioMuto: parsedAnswer.audioMuto,
            connesso: peer.pc.getConnectionState() === 'connected',
          }),
        );

        if (peer.pendingLocalRenegotiation) {
          peer.pendingLocalRenegotiation = false;
          await sendSiblingWebRtcOfferInternal(peer);
        }
      }
    });
  };

  const handleSiblingControlEnvelope = async (
    fromDeviceId: string,
    envelope: SiblingCallControlEnvelope,
  ): Promise<void> => {
    const localDev = getLocalDeviceId();
    if (!fromDeviceId || fromDeviceId === localDev) return;

    if (envelope.kind === 'call.sibling_state') {
      if (envelope.active === false) {
        deps.dispatch(
          chiamataAltroDispositivoAggiornata({
            ownerDeviceId: fromDeviceId,
            active: false,
            callId: envelope.callId,
          }),
        );
        const active = deps.getState().chiamate.chiamataAttiva;
        const identity = deps.getIdentity();
        if (
          active &&
          identity &&
          active.scopeKind === 'contatto' &&
          active.callId === envelope.callId
        ) {
          const siblingKey = chiavePartecipanteChiamata(
            identity.tacitusId,
            fromDeviceId,
          );
          const siblingPeer = peers.get(siblingKey);
          if (siblingPeer) {
            closePeerSession(siblingPeer);
            peers.delete(siblingKey);
            peerSignalQueues.delete(siblingKey);
            deps.dispatch(partecipanteChiamataRimosso(siblingKey));
            notifyStreamsChanged();
            syncActiveModalitaE2ee();
          }
        }
        return;
      }

      deps.dispatch(
        chiamataAltroDispositivoAggiornata({
          ownerDeviceId: fromDeviceId,
          active: true,
          callId: envelope.callId,
          scopeKind: envelope.scopeKind,
          scopeId: envelope.scopeId,
          ...(envelope.remotePeerDevices !== undefined
            ? { remotePeerDevices: envelope.remotePeerDevices }
            : {}),
          ...(envelope.remoteSupportsMultiDevice !== undefined
            ? {
                remoteSupportsMultiDevice: envelope.remoteSupportsMultiDevice,
              }
            : {}),
          videoActive: envelope.videoActive,
          ...(envelope.screenShareActive !== undefined
            ? { screenShareActive: envelope.screenShareActive }
            : {}),
          iniziataIl: envelope.iniziataIl,
          ...(envelope.connessaIl !== undefined
            ? { connessaIl: envelope.connessaIl }
            : {}),
        }),
      );
      return;
    }

    if (envelope.kind === 'call.sibling_transfer_request') {
      const active = deps.getState().chiamate.chiamataAttiva;
      if (!active) return;
      const matchesCall =
        active.callId === envelope.callId ||
        (envelope.callId === '' &&
          active.scopeKind === 'gruppo' &&
          envelope.scopeKind === 'gruppo' &&
          active.scopeId === envelope.scopeId);
      if (!matchesCall) return;

      const endedSummary = {
        callId: active.callId,
        scopeKind: active.scopeKind,
        scopeId: active.scopeId,
        iniziataIl: active.iniziataIl,
      };
      if (active.scopeKind === 'contatto') {
        const remotePeers = Array.from(peers.values())
          .filter(p => !p.isOwnSibling)
          .map(p => ({
            tacitusId: p.tacitusId,
            ...(p.deviceId ? { deviceId: p.deviceId } : {}),
          }));
        const targets =
          remotePeers.length > 0
            ? remotePeers
            : [
                {
                  tacitusId: active.scopeId as TacitusId,
                  ...(active.peerDeviceId
                    ? { deviceId: active.peerDeviceId }
                    : {}),
                },
              ];
        await sendDeviceLeaveToRemotePeers(active.callId, targets, 'transfer');
      } else {
        try {
          deps.getRelay().esciChiamataGruppo?.(active.scopeId as GroupId);
        } catch {
          // Local cleanup must still complete if offline.
        }
      }
      broadcastSiblingCallState(undefined, endedSummary);
      cleanupActiveCallResources();
      deps.dispatch(chiamataTerminata(active.callId));
      return;
    }

    if (envelope.kind === 'call.sibling_camera_claim') {
      const active = deps.getState().chiamate.chiamataAttiva;
      if (!active) return;
      const matchesScope =
        active.scopeKind === 'gruppo'
          ? envelope.scopeKind === 'gruppo' &&
            active.scopeId === envelope.scopeId
          : envelope.scopeKind === 'contatto' &&
            active.callId === envelope.callId;
      if (!matchesScope) return;
      if (!active.videoLocale && !active.condivisioneSchermoLocale) return;

      const currentLocalDev = localDev ?? '';
      const remoteWins =
        envelope.claimedAt > localVideoClaimedAt ||
        (envelope.claimedAt === localVideoClaimedAt &&
          fromDeviceId > currentLocalDev);
      lastSiblingCameraClaim = {
        fromDeviceId,
        claimedAt: envelope.claimedAt,
        remoteWon: remoteWins,
      };
      if (remoteWins) {
        await enqueueMediaToggleOp(async generation => {
          if (generation !== callGeneration) return;
          const latest = deps.getState().chiamate.chiamataAttiva;
          if (
            !latest ||
            (!latest.videoLocale && !latest.condivisioneSchermoLocale)
          ) {
            return;
          }
          await disableLocalVideoOnAllPeers();
        });
      }
      return;
    }

    if (envelope.kind === 'call.sibling_media_state') {
      const active = deps.getState().chiamate.chiamataAttiva;
      const identity = deps.getIdentity();
      if (!active || !identity || active.callId !== envelope.callId) return;
      const siblingKey = chiavePartecipanteChiamata(
        identity.tacitusId,
        fromDeviceId,
      );
      deps.dispatch(
        partecipanteChiamataAggiornato({
          chiave: siblingKey,
          tacitusId: identity.tacitusId,
          deviceId: fromDeviceId,
          video: envelope.video,
          condivisioneSchermo: envelope.video
            ? envelope.screenShare === true
            : false,
          audioMuto: envelope.audioMuto,
        }),
      );
    }
  };

  const siblingReceiver: SiblingCallReceiver = {
    onControlEnvelope: handleSiblingControlEnvelope,
    onWebRtcSignal: handleIncomingSiblingWebRtcSignal,
    onSiblingDeviceReady: peerDeviceId => {
      if (!peerDeviceId || peerDeviceId === getLocalDeviceId()) return;
      broadcastSiblingCallState(peerDeviceId);
    },
  };

  if (deps.registerSiblingReceiver) {
    deps.registerSiblingReceiver(siblingReceiver);
  } else {
    registerSiblingCallReceiver(siblingReceiver);
  }

  const dispose = (): void => {
    if (deps.registerSiblingReceiver) {
      deps.registerSiblingReceiver(undefined);
    } else if (getSiblingCallReceiver() === siblingReceiver) {
      registerSiblingCallReceiver(undefined);
    }
    clearIncomingTimeout();
    earlyIncomingIce.clear();
    cachedIncomingOffers.clear();
    for (const listeners of groupRosterListeners.values()) {
      for (const listener of Array.from(listeners)) {
        listener();
      }
    }
    groupRosterListeners.clear();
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
    uniscitiChiamataAltroDispositivo,
    gestisciStatoChiamataGruppo,
    gestisciPartecipanteGruppoEntrato,
    gestisciPartecipanteGruppoUscito,
    gestisciSegnaleChiamataGruppo,
    alternaMicrofono,
    alternaWebcam,
    alternaCondivisioneSchermo,
    supportsDisplayMedia,
    cambiaDispositivoAudio,
    cambiaDispositivoVideo,
    elencaDispositivi,
    impostaVistaEspansaMobile,
    notificaSessioneCrittograficaPronta,
    gestisciRiconnessioneGruppo,
    ottieniDiagnosticaChiamata,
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

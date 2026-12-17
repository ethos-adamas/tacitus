import {
  chiavePartecipanteChiamata,
  shouldInitiateCallOffer,
  TIMEOUT_SQUILLO_CHIAMATA_MS,
  type ChiamataAltroDispositivo,
  type ChiamataAttiva,
  type ChiamataInArrivo,
  type DiagnosticaChiamata,
  type IceServerChiamata,
  type ModalitaAccessoChiamata,
  type ModalitaE2eeMedia,
  type MotivoFineChiamata,
  type PartecipanteChiamata,
  type PartecipanteGruppoOnlineChiamata,
  type StatoChiamata,
} from '../../domain/chiamate';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import type {
  CallEndReason,
  GroupCallSignalKind,
  RelayCommands,
} from '../relay/relayConnection';
import {
  createCallRingtone,
  type CallRingtoneController,
} from './callRingtone';
import type { CallOfferSignal } from './callSignals';
import type { SFrameSenderState } from './sframeCodec';
import {
  getSiblingCallTransport,
  type SiblingCallReceiver,
  type SiblingCallTransport,
} from './siblingCallBridge';
import {
  createBrowserWebRtcAdapter,
  type AvailableMediaDevices,
  type SFrameTransformHandle,
  type WebRtcAdapter,
  type WebRtcPeerConnectionPort,
} from './webrtcAdapter';

export const MAX_QUEUED_ICE_CANDIDATES = 64;
export const MAX_PENDING_EARLY_1TO1_MEDIA_STATES = 8;
export const MAX_PENDING_INCOMING_GROUP_SIGNALS = 32;
export const PENDING_INCOMING_GROUP_SIGNAL_TTL_MS = 8_000;
export const PENDING_INCOMING_RETRY_MS = 300;
export const PENDING_GROUP_MEDIA_KEY_TTL_MS = 15_000;
export const GROUP_PEER_RETRY_DELAYS_MS = [
  500, 1_500, 3_000, 6_000, 6_000,
] as const;
export const MAX_GROUP_PEER_RETRY_ATTEMPTS = GROUP_PEER_RETRY_DELAYS_MS.length;
export const PAIRWISE_REPAIR_COOLDOWN_MS = 1_500;
export const ICE_DISCONNECTED_RESTART_DELAY_MS = 4_000;
export const MAX_ICE_RESTARTS_PER_PEER = 3;
export const GROUP_IMPOLITE_OFFER_WATCHDOG_MS = 2_000;
export const GROUP_HANDSHAKE_WATCHDOG_MS = 3_500;
export const MAX_GROUP_HANDSHAKE_WATCHDOG_ATTEMPTS = 2;
export const RENEGOTIATION_WATCHDOG_MS = 8_000;
export const MAX_RENEGOTIATION_WATCHDOG_ATTEMPTS = 2;
export const KEYFRAME_REOPEN_DELAY_MS = 180;
export const GROUP_TRANSFER_SLOT_WAIT_MS = 1_500;
export const DEVICE_TRANSFER_ANSWER_WAIT_MS = 1_500;
export const ONE_TO_ONE_PEER_QUEUE_KEY = '__1to1__';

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

export type CallStateSnapshot = {
  chiamataAttiva?: ChiamataAttiva;
  chiamataInArrivo?: ChiamataInArrivo;
  chiamateGruppoAttive: Readonly<
    Record<GroupId, ReadonlyArray<PartecipanteGruppoOnlineChiamata>>
  >;
  chiamateAltriDispositivi: Readonly<Record<string, ChiamataAltroDispositivo>>;
  iceServers: ReadonlyArray<IceServerChiamata>;
  dispositivi?: {
    deviceIdLocale: string;
    dispositivi: ReadonlyArray<{ deviceId: string; online: boolean }>;
  };
};

export type CallStatePatch = {
  callId?: string;
  stato: StatoChiamata;
  connessaIl?: number;
  peerDeviceId?: string;
  remoteSupportsMultiDevice?: boolean;
  modalitaE2ee?: ModalitaE2eeMedia;
  epocaChiave?: number;
};

export type LocalMediaPatch = {
  videoLocale?: boolean;
  condivisioneSchermoLocale?: boolean;
  audioMuto?: boolean;
  parlandoLocale?: boolean;
};

export type KeyEpochPatch = {
  epocaChiave: number;
  modalitaE2ee?: ModalitaE2eeMedia;
};

export type ParticipantPatch = Partial<PartecipanteChiamata> & {
  chiave: string;
  tacitusId: TacitusId;
};

export type SiblingDeviceCallPatch =
  | (ChiamataAltroDispositivo & { active?: true })
  | { ownerDeviceId: string; active: false; callId?: string };

export type CallStateSink = {
  getState: () => CallStateSnapshot;
  startCall: (call: ChiamataAttiva) => void;
  updateCallState: (patch: CallStatePatch) => void;
  updateLocalMedia: (patch: LocalMediaPatch) => void;
  updateKeyEpoch: (patch: KeyEpochPatch) => void;
  upsertParticipant: (patch: ParticipantPatch) => void;
  removeParticipant: (participantKey: string) => void;
  setExpandedView: (expanded: boolean) => void;
  endCall: (callId?: string) => void;
  setIncomingCall: (incoming: ChiamataInArrivo) => void;
  clearIncomingCall: (callId?: string) => void;
  setGroupCallState: (
    groupId: GroupId,
    participants: PartecipanteGruppoOnlineChiamata[],
  ) => void;
  addGroupCallParticipant: (
    groupId: GroupId,
    participant: PartecipanteGruppoOnlineChiamata,
  ) => void;
  removeGroupCallParticipant: (
    groupId: GroupId,
    tacitusId: TacitusId,
    deviceId?: string,
  ) => void;
  setError: (message: string | undefined) => void;
  updateSiblingDeviceCall: (patch: SiblingDeviceCallPatch) => void;
};

export type CallCoordinatorDeps = {
  stateSink: CallStateSink;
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

export type CallCoordinator = {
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
  gestisciContattoOffline: (tacitusId: TacitusId) => void;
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
  getLocalScreenStream: () => MediaStream | undefined;
  getRemoteStream: (participantKey: string) => MediaStream | undefined;
  getRemoteScreenStream: (participantKey: string) => MediaStream | undefined;
  dispose: () => void;
};

export type PeerSession = {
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
  cameraSender?: RTCRtpSender;
  screenSender?: RTCRtpSender;
  cameraBitrateCapped: boolean;
  localTracksAttached: boolean;
  installedSenderEpochCounter?: number;
  acceptInProgress?: boolean;
  makingOffer: boolean;
  needsPostRollbackRenegotiation: boolean;
  pendingLocalRenegotiation: boolean;
  needsVideoSyncAfterConnect: boolean;
  needsScreenSyncAfterConnect: boolean;
  iceRestartCount: number;
  iceDisconnectTimer?: ReturnType<typeof setTimeout>;
  handshakeWatchdogTimer?: ReturnType<typeof setTimeout>;
  handshakeWatchdogAttempts: number;
  renegotiationWatchdogTimer?: ReturnType<typeof setTimeout>;
  renegotiationWatchdogAttempts: number;
  keyFrameTimer?: ReturnType<typeof setTimeout>;
  lastLocalOfferSeq: number;
  lastRemoteOfferSeq: number;
  locallyClosed?: boolean;
  remoteStream: MediaStream;
  remoteScreenStream: MediaStream;
  remoteDualVideoSupported: boolean;
  remoteCameraMid?: string;
  remoteScreenMid?: string;
  remoteScreenStreamId?: string;
  remoteDescriptionSet: boolean;
  pendingRemoteIce: RTCIceCandidateInit[];
  pendingOutboundIce: RTCIceCandidateInit[];
  pendingEarly1to1MediaStates: CallMediaStateFrameInput[];
  inviteSent: boolean;
  pinnedDtlsFingerprint?: string;
  stopSpeakingMonitor?: () => void;
};

export type PendingGroupPeerEntry = {
  groupId: GroupId;
  participant: PartecipanteGruppoOnlineChiamata;
  attempts: number;
  timer?: ReturnType<typeof setTimeout>;
};

export type PendingGroupMediaKeyRetry = {
  groupId: GroupId;
  tacitusId: TacitusId;
  deviceId?: string;
  attempts: number;
  timer?: ReturnType<typeof setTimeout>;
};

export type PendingIncomingGroupSignal = {
  frame: GroupCallSignalFrameInput;
  expiresAt: number;
  attempts: number;
};

export type BufferedGroupMediaKey = {
  secret: Uint8Array;
  keyId: number;
  expiresAt: number;
};

export type SiblingCameraClaimRecord = {
  fromDeviceId: string;
  claimedAt: number;
  remoteWon: boolean;
};

export type CallRuntimeContext = {
  readonly deps: CallCoordinatorDeps;
  readonly stateSink: CallStateSink;
  readonly webrtc: WebRtcAdapter;
  readonly ringtone: CallRingtoneController;
  readonly clock: () => number;
  readonly randomBytes: (length: number) => Uint8Array;
  readonly ringTimeoutMs: number;

  localStream?: MediaStream;
  localScreenStream?: MediaStream;
  activeScreenTrack?: MediaStreamTrack;
  localSFrameSender?: SFrameSenderState;
  localEpochSecret?: Uint8Array;
  localKeyId: number;
  localEpochCounter: number;
  stopLocalSpeakingMonitor?: () => void;
  selectedAudioDeviceId?: string;
  selectedVideoDeviceId?: string;
  ringTimeout?: ReturnType<typeof setTimeout>;
  incomingTimeout?: ReturnType<typeof setTimeout>;
  pendingIncomingRetryTimer?: ReturnType<typeof setTimeout>;
  streamsVersion: number;
  callGeneration: number;
  groupEpochQueue: Promise<void>;
  mediaToggleQueue: Promise<void>;
  drainingCryptoReady: boolean;
  rerunCryptoReadyDrain: boolean;
  awaitingGroupRejoinConfirm?: GroupId;
  localCameraClaimedAt: number;
  localScreenClaimedAt: number;
  screenSharePickerPending: boolean;
  lastSiblingCameraClaim?: SiblingCameraClaimRecord;
  lastSiblingScreenClaim?: SiblingCameraClaimRecord;

  readonly peers: Map<string, PeerSession>;
  readonly peerSignalQueues: Map<string, Promise<void>>;
  readonly earlyIncomingIce: Map<
    string,
    Array<{ fromId: TacitusId; fromDeviceId?: string; body: string }>
  >;
  readonly cachedIncomingOffers: Map<string, CallOfferSignal>;
  readonly pendingGroupPeers: Map<string, PendingGroupPeerEntry>;
  readonly pendingGroupMediaKeyRetries: Map<string, PendingGroupMediaKeyRetry>;
  readonly pendingIncomingGroupSignals: PendingIncomingGroupSignal[];
  readonly pendingGroupMediaKeys: Map<string, BufferedGroupMediaKey>;
  readonly lastPairwiseRepairRequestedAt: Map<string, number>;
  readonly groupRosterListeners: Map<GroupId, Set<() => void>>;
  readonly deviceAnswerWaiters: Map<string, Set<() => void>>;
  readonly streamSubscribers: Set<() => void>;
};

const defaultRandomBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
};

export const createCallRuntimeContext = (
  deps: CallCoordinatorDeps,
): CallRuntimeContext => ({
  deps,
  stateSink: deps.stateSink,
  webrtc: deps.webrtc ?? createBrowserWebRtcAdapter(),
  ringtone: deps.ringtone ?? createCallRingtone(),
  clock: deps.clock ?? (() => Date.now()),
  randomBytes: deps.generateRandomBytes ?? defaultRandomBytes,
  ringTimeoutMs: deps.ringTimeoutMs ?? TIMEOUT_SQUILLO_CHIAMATA_MS,
  localKeyId: 0,
  localEpochCounter: 0,
  streamsVersion: 0,
  callGeneration: 0,
  groupEpochQueue: Promise.resolve(),
  mediaToggleQueue: Promise.resolve(),
  drainingCryptoReady: false,
  rerunCryptoReadyDrain: false,
  localCameraClaimedAt: 0,
  localScreenClaimedAt: 0,
  screenSharePickerPending: false,
  peers: new Map<string, PeerSession>(),
  peerSignalQueues: new Map<string, Promise<void>>(),
  earlyIncomingIce: new Map(),
  cachedIncomingOffers: new Map<string, CallOfferSignal>(),
  pendingGroupPeers: new Map<string, PendingGroupPeerEntry>(),
  pendingGroupMediaKeyRetries: new Map<string, PendingGroupMediaKeyRetry>(),
  pendingIncomingGroupSignals: [],
  pendingGroupMediaKeys: new Map<string, BufferedGroupMediaKey>(),
  lastPairwiseRepairRequestedAt: new Map<string, number>(),
  groupRosterListeners: new Map<GroupId, Set<() => void>>(),
  deviceAnswerWaiters: new Map<string, Set<() => void>>(),
  streamSubscribers: new Set<() => void>(),
});

export const getActiveSiblingTransport = (
  ctx: CallRuntimeContext,
): SiblingCallTransport | undefined =>
  ctx.deps.siblingTransport ?? getSiblingCallTransport();

export const getLocalDeviceId = (
  ctx: CallRuntimeContext,
): string | undefined => {
  const fromIdentity = ctx.deps.getIdentity()?.deviceId?.trim();
  if (fromIdentity) return fromIdentity;
  const fromStore = ctx.stateSink
    .getState()
    .dispositivi?.deviceIdLocale?.trim();
  return fromStore || undefined;
};

export const getLocalKey = (ctx: CallRuntimeContext): string | undefined => {
  const identity = ctx.deps.getIdentity();
  if (!identity) return undefined;
  return chiavePartecipanteChiamata(identity.tacitusId, identity.deviceId);
};

export const isPolitePeer = (
  ctx: CallRuntimeContext,
  remoteKey: string,
): boolean => {
  const localKey = getLocalKey(ctx);
  if (!localKey) return false;
  return !shouldInitiateCallOffer(localKey, remoteKey);
};

export const isOwnSiblingPeer = (
  ctx: CallRuntimeContext,
  tacitusId: TacitusId,
  deviceId?: string,
): boolean => {
  const identity = ctx.deps.getIdentity();
  if (!identity || tacitusId !== identity.tacitusId) return false;
  const localDev = getLocalDeviceId(ctx);
  return Boolean(deviceId && deviceId !== localDev);
};

export const hasOtherOnlineSiblingDevice = (
  ctx: CallRuntimeContext,
): boolean => {
  if (ctx.deps.hasOtherOnlineSiblingDevices) {
    return ctx.deps.hasOtherOnlineSiblingDevices();
  }
  const dispositiviState = ctx.stateSink.getState().dispositivi;
  if (!dispositiviState) return false;
  const localDeviceId =
    dispositiviState.deviceIdLocale || ctx.deps.getIdentity()?.deviceId || '';
  return dispositiviState.dispositivi.some(
    device => device.online && device.deviceId !== localDeviceId,
  );
};

export const notifyStreamsChanged = (ctx: CallRuntimeContext): void => {
  ctx.streamsVersion += 1;
  ctx.streamSubscribers.forEach(listener => listener());
};

export const clearRingTimeout = (ctx: CallRuntimeContext): void => {
  if (ctx.ringTimeout !== undefined) {
    clearTimeout(ctx.ringTimeout);
    ctx.ringTimeout = undefined;
  }
};

export const clearIncomingTimeout = (ctx: CallRuntimeContext): void => {
  if (ctx.incomingTimeout !== undefined) {
    clearTimeout(ctx.incomingTimeout);
    ctx.incomingTimeout = undefined;
  }
};

export const clearPendingIncomingRetryTimer = (
  ctx: CallRuntimeContext,
): void => {
  if (ctx.pendingIncomingRetryTimer !== undefined) {
    clearTimeout(ctx.pendingIncomingRetryTimer);
    ctx.pendingIncomingRetryTimer = undefined;
  }
};

export const clearPendingGroupPeerEntry = (
  ctx: CallRuntimeContext,
  remoteKey: string,
): void => {
  const entry = ctx.pendingGroupPeers.get(remoteKey);
  if (entry?.timer !== undefined) {
    clearTimeout(entry.timer);
  }
  ctx.pendingGroupPeers.delete(remoteKey);
};

export const clearPendingGroupMediaKeyRetry = (
  ctx: CallRuntimeContext,
  remoteKey: string,
): void => {
  const entry = ctx.pendingGroupMediaKeyRetries.get(remoteKey);
  if (entry?.timer !== undefined) {
    clearTimeout(entry.timer);
  }
  ctx.pendingGroupMediaKeyRetries.delete(remoteKey);
};

export const clearBufferedGroupMediaKey = (
  ctx: CallRuntimeContext,
  remoteKey: string,
): void => {
  const entry = ctx.pendingGroupMediaKeys.get(remoteKey);
  if (entry) {
    entry.secret.fill(0);
    ctx.pendingGroupMediaKeys.delete(remoteKey);
  }
};

export const clearAllPendingGroupState = (ctx: CallRuntimeContext): void => {
  clearPendingIncomingRetryTimer(ctx);
  for (const key of Array.from(ctx.pendingGroupPeers.keys())) {
    clearPendingGroupPeerEntry(ctx, key);
  }
  for (const key of Array.from(ctx.pendingGroupMediaKeyRetries.keys())) {
    clearPendingGroupMediaKeyRetry(ctx, key);
  }
  ctx.pendingIncomingGroupSignals.length = 0;
  for (const key of Array.from(ctx.pendingGroupMediaKeys.keys())) {
    clearBufferedGroupMediaKey(ctx, key);
  }
  ctx.lastPairwiseRepairRequestedAt.clear();
};

export const requestPairwiseRepairRateLimited = (
  ctx: CallRuntimeContext,
  groupId: GroupId,
  peerId: TacitusId,
  deviceId?: string,
): void => {
  if (!ctx.deps.onRequestPairwiseRepair) return;
  const repairKey = `${groupId}:${chiavePartecipanteChiamata(peerId, deviceId)}`;
  const now = ctx.clock();
  const lastRequested = ctx.lastPairwiseRepairRequestedAt.get(repairKey);
  if (
    lastRequested !== undefined &&
    now - lastRequested < PAIRWISE_REPAIR_COOLDOWN_MS
  ) {
    return;
  }
  ctx.lastPairwiseRepairRequestedAt.set(repairKey, now);
  try {
    ctx.deps.onRequestPairwiseRepair(groupId, peerId, deviceId);
  } catch {
    // Isolate external pairwise repair failures.
  }
};

export const notifyGroupRosterChanged = (
  ctx: CallRuntimeContext,
  groupId: GroupId,
): void => {
  const listeners = ctx.groupRosterListeners.get(groupId);
  if (!listeners) return;
  for (const listener of Array.from(listeners)) {
    listener();
  }
};

export const notifyDeviceAnswerReceived = (
  ctx: CallRuntimeContext,
  peerKey: string,
): void => {
  const waiters = ctx.deviceAnswerWaiters.get(peerKey);
  if (!waiters) return;
  ctx.deviceAnswerWaiters.delete(peerKey);
  for (const resolve of waiters) {
    resolve();
  }
};

export const resolveAllDeviceAnswerWaiters = (
  ctx: CallRuntimeContext,
): void => {
  for (const waiters of ctx.deviceAnswerWaiters.values()) {
    for (const resolve of waiters) {
      resolve();
    }
  }
  ctx.deviceAnswerWaiters.clear();
};

export const waitForDeviceAnswer = (
  ctx: CallRuntimeContext,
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
      const set = ctx.deviceAnswerWaiters.get(peerKey);
      set?.delete(finish);
      if (set && set.size === 0) {
        ctx.deviceAnswerWaiters.delete(peerKey);
      }
      resolve();
    };
    let set = ctx.deviceAnswerWaiters.get(peerKey);
    if (!set) {
      set = new Set();
      ctx.deviceAnswerWaiters.set(peerKey, set);
    }
    set.add(finish);
    timer = setTimeout(finish, timeoutMs);
  });

export const enqueueGroupEpochOp = <T>(
  ctx: CallRuntimeContext,
  op: (generation: number) => Promise<T>,
): Promise<T | undefined> => {
  const generation = ctx.callGeneration;
  const run = ctx.groupEpochQueue.then(() => {
    if (generation !== ctx.callGeneration) return undefined;
    return op(generation);
  });
  ctx.groupEpochQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
};

export const enqueueMediaToggleOp = <T>(
  ctx: CallRuntimeContext,
  op: (generation: number) => Promise<T>,
): Promise<T | undefined> => {
  const generation = ctx.callGeneration;
  const run = ctx.mediaToggleQueue.then(() => {
    if (generation !== ctx.callGeneration) return undefined;
    return op(generation);
  });
  ctx.mediaToggleQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
};

export const enqueuePeerTask = <T>(
  ctx: CallRuntimeContext,
  queueKey: string,
  op: (generation: number) => Promise<T>,
): Promise<T | undefined> => {
  const generation = ctx.callGeneration;
  const previous = ctx.peerSignalQueues.get(queueKey);
  const runTask = (): Promise<T | undefined> => {
    if (generation !== ctx.callGeneration) return Promise.resolve(undefined);
    try {
      return op(generation);
    } catch (reason) {
      return Promise.reject(reason);
    }
  };
  let marker!: Promise<void>;
  const next = (previous ? previous.then(runTask) : runTask()).finally(() => {
    if (ctx.peerSignalQueues.get(queueKey) === marker) {
      ctx.peerSignalQueues.delete(queueKey);
    }
  });
  marker = next.then(
    () => undefined,
    () => undefined,
  );
  ctx.peerSignalQueues.set(queueKey, marker);
  return next;
};

export const resolve1to1Peer = (
  ctx: CallRuntimeContext,
  fromId: TacitusId,
  fromDeviceId?: string,
): PeerSession | undefined => {
  if (fromDeviceId) {
    const exact = ctx.peers.get(
      chiavePartecipanteChiamata(fromId, fromDeviceId),
    );
    if (exact) return exact;
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (active?.stato === 'in-uscita') {
      return ctx.peers.get(chiavePartecipanteChiamata(fromId));
    }
    return undefined;
  }
  const legacy = ctx.peers.get(chiavePartecipanteChiamata(fromId));
  if (legacy) return legacy;
  const matching = Array.from(ctx.peers.values()).filter(
    p => !p.isOwnSibling && p.tacitusId === fromId,
  );
  return matching.length === 1 ? matching[0] : undefined;
};

export const peerQueueKey = (
  ctx: CallRuntimeContext,
  scopeKind: 'contatto' | 'gruppo',
  peerKey: string,
): string => {
  if (scopeKind === 'contatto') {
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (active?.stato === 'in-uscita') {
      return ONE_TO_ONE_PEER_QUEUE_KEY;
    }
  }
  return peerKey;
};

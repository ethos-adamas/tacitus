import { chiavePartecipanteChiamata } from '../../domain/chiamate';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import type { GroupCallSignalKind } from '../relay/relayConnection';
import {
  clearAllPendingGroupState,
  clearRingTimeout,
  enqueuePeerTask,
  getActiveSiblingTransport,
  ICE_DISCONNECTED_RESTART_DELAY_MS,
  isOwnSiblingPeer,
  isPolitePeer,
  MAX_ICE_RESTARTS_PER_PEER,
  MAX_QUEUED_ICE_CANDIDATES,
  notifyStreamsChanged,
  peerQueueKey,
  resolveAllDeviceAnswerWaiters,
  type CallRuntimeContext,
  type PeerSession,
} from './callPorts';
import {
  extractVideoCodecInfoFromSdp,
  type CallIceSignal,
  type GroupIceSignal,
  type GroupMediaKeySignal,
  type GroupMediaStateSignal,
  type GroupOfferOrAnswerSignal,
  type SiblingWebRtcIceSignal,
} from './callSignals';
import { clearPeerRenegotiationWatchdog } from './peerOfferRecovery';
import {
  applyRemoteDualVideoMetadata,
  attachLocalTracksToPeer,
  attachOrReplaceCameraTrackOnPeer,
  attachOrReplaceScreenTrackOnPeer,
  buildLocalVideoSignalFields,
  cleanupOrphanedScreenTransceiverAfterRollback,
  clearCameraTrackOnPeer,
  clearScreenTrackOnPeer,
  ensureRecvOnlyTransceiversForOffer,
  findActiveCameraTransceiver,
  findActiveScreenTransceiver,
  isActiveTransceiver,
  resolveRemoteTrackKind,
  syncAdaptiveCameraBitrateAllPeers,
  syncAdaptiveCameraBitrateForPeer,
} from './peerTrackBindings';
import type { SFrameMediaKind } from './sframeCodec';
import {
  applyPendingGroupMediaKey,
  attachSFrameToReceiver,
  attachSFrameToSender,
  downgradePeerToDtlsOnly,
} from './sframeKeyCoordinator';

export {
  applyRemoteDualVideoMetadata,
  attachLocalTracksToPeer,
  attachOrReplaceCameraTrackOnPeer,
  attachOrReplaceScreenTrackOnPeer,
  buildLocalVideoSignalFields,
  cleanupOrphanedScreenTransceiverAfterRollback,
  clearCameraTrackOnPeer,
  clearScreenTrackOnPeer,
  ensureRecvOnlyTransceiversForOffer,
  findActiveCameraTransceiver,
  findActiveScreenTransceiver,
  isActiveTransceiver,
  resolveRemoteTrackKind,
  syncAdaptiveCameraBitrateAllPeers,
  syncAdaptiveCameraBitrateForPeer,
};

export type PeerTransportCallbacks = {
  broadcastSiblingCallState: () => void;
  send1to1RenegotiationOffer: (
    peer: PeerSession,
    options?: { iceRestart?: boolean },
  ) => Promise<boolean>;
  sendSiblingWebRtcOffer: (
    peer: PeerSession,
    options?: { iceRestart?: boolean },
  ) => Promise<boolean>;
  initiateGroupOfferToPeer: (
    groupId: GroupId,
    peer: PeerSession,
    options?: { iceRestart?: boolean; allowRetryHaveLocalOffer?: boolean },
  ) => Promise<boolean>;
  on1to1PeerDisconnected?: (callId: string) => void;
};

export const createEmptyMediaStream = (): MediaStream => {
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

export const stopStreamTracks = (stream?: MediaStream): void => {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped tracks.
    }
  }
};

export const clearActiveScreenTrack = (ctx: CallRuntimeContext): void => {
  const track = ctx.activeScreenTrack;
  const screenStream = ctx.localScreenStream;
  ctx.activeScreenTrack = undefined;
  ctx.localScreenStream = undefined;
  if (track) {
    try {
      track.onended = null;
    } catch {
      // Ignore read-only onended shims.
    }
    if (screenStream) {
      try {
        screenStream.removeTrack(track);
      } catch {
        // Ignore if track already removed.
      }
    }
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track.
    }
  }
  stopStreamTracks(screenStream);
};

const POLITE_ICE_FAILED_FALLBACK_MS = 12_000;
const politeIceFailedTimers = new WeakMap<
  PeerSession,
  ReturnType<typeof setTimeout>
>();

const clearPoliteIceFailedWatchdog = (peer: PeerSession): void => {
  const timer = politeIceFailedTimers.get(peer);
  if (timer !== undefined) {
    clearTimeout(timer);
    politeIceFailedTimers.delete(peer);
  }
};

export const clearPeerHandshakeWatchdog = (peer: PeerSession): void => {
  if (peer.handshakeWatchdogTimer !== undefined) {
    clearTimeout(peer.handshakeWatchdogTimer);
    peer.handshakeWatchdogTimer = undefined;
  }
};

export const closePeerSession = (peer: PeerSession): void => {
  peer.locallyClosed = true;
  clearPeerHandshakeWatchdog(peer);
  clearPeerRenegotiationWatchdog(peer);
  clearPoliteIceFailedWatchdog(peer);
  if (peer.keyFrameTimer !== undefined) {
    clearTimeout(peer.keyFrameTimer);
    peer.keyFrameTimer = undefined;
  }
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
  stopStreamTracks(peer.remoteScreenStream);
  peer.sframe?.close();
  peer.pc.close();
};

export const cleanupActiveCallResources = (ctx: CallRuntimeContext): void => {
  ctx.callGeneration += 1;
  ctx.awaitingGroupRejoinConfirm = undefined;
  ctx.localCameraClaimedAt = 0;
  ctx.localScreenClaimedAt = 0;
  ctx.screenSharePickerPending = false;
  ctx.lastSiblingCameraClaim = undefined;
  ctx.lastSiblingScreenClaim = undefined;
  ctx.groupEpochQueue = Promise.resolve();
  ctx.mediaToggleQueue = Promise.resolve();
  ctx.peerSignalQueues.clear();
  resolveAllDeviceAnswerWaiters(ctx);
  clearRingTimeout(ctx);
  clearAllPendingGroupState(ctx);
  ctx.ringtone.stop();

  ctx.stopLocalSpeakingMonitor?.();
  ctx.stopLocalSpeakingMonitor = undefined;

  for (const peer of ctx.peers.values()) {
    closePeerSession(peer);
  }
  ctx.peers.clear();

  clearActiveScreenTrack(ctx);
  stopStreamTracks(ctx.localStream);
  ctx.localStream = undefined;

  ctx.localSFrameSender?.dispose();
  ctx.localSFrameSender = undefined;
  if (ctx.localEpochSecret) {
    ctx.localEpochSecret.fill(0);
    ctx.localEpochSecret = undefined;
  }
  ctx.localKeyId = 0;
  ctx.localEpochCounter = 0;

  notifyStreamsChanged(ctx);
};

export const hintPeerVideoCodecFromSdp = (
  peer: PeerSession,
  sdp?: string,
): void => {
  const info = extractVideoCodecInfoFromSdp(sdp);
  if (!info) return;
  if (typeof peer.sframe?.setVideoCodecMap === 'function') {
    peer.sframe.setVideoCodecMap(info.codecMap, info.primaryCodec);
  } else if (info.primaryCodec) {
    peer.sframe?.setVideoCodec?.(info.primaryCodec);
  }
};

export const flushPendingRemoteIce = async (
  peer: PeerSession,
): Promise<void> => {
  const queued = peer.pendingRemoteIce.splice(0);
  for (const candidate of queued) {
    try {
      await peer.pc.addIceCandidate(candidate);
    } catch {
      // Ignore stale or unreachable ICE candidates.
    }
  }
};

export const send1to1Ice = async (
  ctx: CallRuntimeContext,
  peer: PeerSession,
  callId: string,
  candidate: RTCIceCandidateInit,
): Promise<void> => {
  const active = ctx.stateSink.getState().chiamataAttiva;
  if (!active || active.scopeKind !== 'contatto' || active.callId !== callId) {
    return;
  }
  const relay = ctx.deps.getRelay();
  if (!relay.inviaIceChiamata) return;
  try {
    const payload: CallIceSignal = { kind: 'call.ice', candidate };
    const body = await ctx.deps.crypto.encrypt1to1(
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

export const sendGroupSignalEncrypted = async (
  ctx: CallRuntimeContext,
  groupId: GroupId,
  peerId: TacitusId,
  peerDeviceId: string | undefined,
  signalKind: GroupCallSignalKind,
  payload:
    | GroupOfferOrAnswerSignal
    | GroupIceSignal
    | GroupMediaKeySignal
    | GroupMediaStateSignal,
): Promise<void> => {
  const relay = ctx.deps.getRelay();
  if (!relay.inviaSegnaleChiamataGruppo) return;
  const body = await ctx.deps.crypto.encryptGroupSignal(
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

export const flushPendingOutboundIce = (
  ctx: CallRuntimeContext,
  peer: PeerSession,
  scopeKind: 'contatto' | 'gruppo',
  scopeId: TacitusId | GroupId,
  callId: string,
): void => {
  peer.inviteSent = true;
  const outboundIce = peer.pendingOutboundIce.splice(0);
  for (const candidate of outboundIce) {
    if (peer.isOwnSibling && scopeKind === 'contatto' && peer.deviceId) {
      void getActiveSiblingTransport(ctx)
        ?.sendWebRtcSignal(peer.deviceId, 'webrtc.ice', {
          kind: 'webrtc.ice',
          callId,
          candidate,
        } satisfies SiblingWebRtcIceSignal)
        .catch(() => {});
    } else if (scopeKind === 'contatto') {
      void send1to1Ice(ctx, peer, callId, candidate);
    } else {
      void sendGroupSignalEncrypted(
        ctx,
        scopeId as GroupId,
        peer.tacitusId,
        peer.deviceId,
        'ice',
        { kind: 'ice', candidate },
      ).catch(() => {});
    }
  }
};

export const bindRemoteTrackListeners = (
  ctx: CallRuntimeContext,
  session: PeerSession,
  track: MediaStreamTrack,
): void => {
  if (session.boundRemoteTracks.has(track)) return;
  session.boundRemoteTracks.add(track);
  const handleTrackEvent = () => {
    if (ctx.peers.get(session.key) !== session) return;
    notifyStreamsChanged(ctx);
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

export const syncRemoteStreamFromReceivers = (
  ctx: CallRuntimeContext,
  session: PeerSession,
): void => {
  const receivers = session.pc.getReceivers?.() ?? [];
  const transceivers = session.pc.getTransceivers?.();
  const inactiveReceivers = new Set<RTCRtpReceiver>();
  const transceiverByReceiver = new Map<RTCRtpReceiver, RTCRtpTransceiver>();
  if (transceivers) {
    for (const transceiver of transceivers) {
      transceiverByReceiver.set(transceiver.receiver, transceiver);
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
  for (const stream of [session.remoteStream, session.remoteScreenStream]) {
    for (const existing of stream.getTracks()) {
      if (existing.readyState === 'ended') {
        stream.removeTrack(existing);
        const cleanup = session.trackCleanups.get(existing);
        if (cleanup) {
          cleanup();
          session.trackCleanups.delete(existing);
        }
        mutated = true;
      }
    }
  }
  for (const receiver of receivers) {
    if (inactiveReceivers.has(receiver)) continue;
    const track = receiver.track;
    if (!track || track.readyState === 'ended') continue;
    const transceiver = transceiverByReceiver.get(receiver);
    const trackKind = resolveRemoteTrackKind(session, track, [], transceiver);
    const alreadyInScreen = session.remoteScreenStream
      .getTracks()
      .some(existing => existing.id === track.id);
    const targetStream =
      trackKind === 'screen' || alreadyInScreen
        ? session.remoteScreenStream
        : session.remoteStream;
    const present = targetStream
      .getTracks()
      .some(existing => existing.id === track.id);
    if (!present) {
      targetStream.addTrack(track);
      bindRemoteTrackListeners(ctx, session, track);
      mutated = true;
    }
  }
  if (mutated) {
    notifyStreamsChanged(ctx);
  }
};

const hasOtherConnectedRemotePeer = (
  ctx: CallRuntimeContext,
  excludeKey: string,
): boolean =>
  Array.from(ctx.peers.values()).some(
    other =>
      other.key !== excludeKey &&
      !other.isOwnSibling &&
      other.pc.getConnectionState() === 'connected',
  );

export const triggerIceRestartForPeer = async (
  ctx: CallRuntimeContext,
  callbacks: PeerTransportCallbacks,
  peer: PeerSession,
  scopeKind: 'contatto' | 'gruppo',
  scopeId: TacitusId | GroupId,
): Promise<void> => {
  if (ctx.peers.get(peer.key) !== peer) return;
  if (isPolitePeer(ctx, peer.key)) return;
  if (!peer.remoteDescriptionSet) return;
  const active = ctx.stateSink.getState().chiamataAttiva;
  if (!active || active.scopeKind !== scopeKind || active.scopeId !== scopeId) {
    return;
  }
  if (peer.iceRestartCount >= MAX_ICE_RESTARTS_PER_PEER) {
    if (
      scopeKind === 'contatto' &&
      !peer.isOwnSibling &&
      peer.pc.getConnectionState() === 'failed' &&
      !hasOtherConnectedRemotePeer(ctx, peer.key)
    ) {
      callbacks.on1to1PeerDisconnected?.(active.callId);
    }
    return;
  }
  peer.iceRestartCount += 1;

  await enqueuePeerTask(
    ctx,
    peerQueueKey(ctx, scopeKind, peer.key),
    async () => {
      if (ctx.peers.get(peer.key) !== peer) return;
      if (peer.pc.getSignalingState() !== 'stable') return;
      peer.pc.restartIce?.();
      try {
        if (scopeKind === 'contatto') {
          if (peer.isOwnSibling) {
            await callbacks.sendSiblingWebRtcOffer(peer, { iceRestart: true });
          } else {
            await callbacks.send1to1RenegotiationOffer(peer, {
              iceRestart: true,
            });
          }
        } else {
          await callbacks.initiateGroupOfferToPeer(scopeId as GroupId, peer, {
            iceRestart: true,
          });
        }
      } catch {
        // Ignore ICE restart signaling error; subsequent state changes or reconnect handle recovery.
      }
    },
  );
};

export type CreatePeerSessionParams = {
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
};

export const createPeerSession = (
  ctx: CallRuntimeContext,
  callbacks: PeerTransportCallbacks,
  params: CreatePeerSessionParams,
): PeerSession => {
  const key = chiavePartecipanteChiamata(params.tacitusId, params.deviceId);
  const ownSibling = isOwnSiblingPeer(ctx, params.tacitusId, params.deviceId);
  const isPrimary1to1 =
    params.scopeKind === 'contatto' &&
    !ownSibling &&
    params.isPrimary1to1Peer === true;
  const iceServers = [...ctx.stateSink.getState().iceServers];
  const pc = ctx.webrtc.createPeerConnection(iceServers);
  const sframe =
    params.allowSFrame !== false && ctx.webrtc.supportsSFrame()
      ? ctx.webrtc.createSFrameTransform()
      : undefined;
  // Primary 1:1 peer uses localEpochSecret directly for 4.1.0 backward compatibility.
  // Secondary 1:1 peers, own-sibling 1:1 peers, and all group peers MUST use HKDF per-peer secrets.
  let installedSenderEpochCounter: number | undefined;
  if (isPrimary1to1 && sframe && ctx.localEpochSecret) {
    sframe.setSenderKey(ctx.localEpochSecret, ctx.localKeyId);
    installedSenderEpochCounter = ctx.localEpochCounter;
  }

  const remoteStream = createEmptyMediaStream();
  const remoteScreenStream = createEmptyMediaStream();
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
    needsScreenSyncAfterConnect: false,
    iceRestartCount: 0,
    handshakeWatchdogAttempts: 0,
    renegotiationWatchdogAttempts: 0,
    lastLocalOfferSeq: 0,
    lastRemoteOfferSeq: 0,
    remoteStream,
    remoteScreenStream,
    remoteDualVideoSupported: false,
    remoteDescriptionSet: false,
    pendingRemoteIce: [],
    pendingOutboundIce: [],
    pendingEarly1to1MediaStates: [],
    inviteSent: params.inviteSent,
  };

  pc.onTrack((track, streams, receiver, transceiver) => {
    const trackKind = resolveRemoteTrackKind(
      session,
      track,
      streams,
      transceiver,
    );
    if (receiver && session.sframe && session.sframeActive) {
      if (!attachSFrameToReceiver(session, receiver, trackKind)) {
        downgradePeerToDtlsOnly(ctx, session);
      }
    }
    if (
      trackKind === 'video' &&
      transceiver?.sender &&
      session.sframe &&
      session.sframeActive
    ) {
      attachSFrameToSender(session, transceiver.sender, 'video');
    }

    const targetStream =
      trackKind === 'screen'
        ? session.remoteScreenStream
        : session.remoteStream;

    // RC-10: prune stale tracks of the same kind within targetStream only,
    // never evicting a live unmuted track in favor of a muted placeholder track
    // and never evicting camera tracks when screen tracks arrive (or vice versa).
    for (const existing of targetStream.getTracks()) {
      if (existing.kind === track.kind && existing.id !== track.id) {
        const existingLiveUnmuted =
          existing.readyState !== 'ended' && !existing.muted;
        if (existingLiveUnmuted && track.muted) {
          continue;
        }
        targetStream.removeTrack(existing);
        const cleanup = session.trackCleanups.get(existing);
        if (cleanup) {
          cleanup();
          session.trackCleanups.delete(existing);
        }
      }
    }
    const alreadyPresent = targetStream
      .getTracks()
      .some(existing => existing.id === track.id);
    if (!alreadyPresent) {
      targetStream.addTrack(track);
    }
    bindRemoteTrackListeners(ctx, session, track);
    notifyStreamsChanged(ctx);

    if (track.kind === 'audio') {
      session.stopSpeakingMonitor?.();
      session.stopSpeakingMonitor = ctx.webrtc.createSpeakingMonitor(
        session.remoteStream,
        speaking => {
          const currentActive = ctx.stateSink.getState().chiamataAttiva;
          if (!currentActive) return;
          const participant = currentActive.partecipanti[session.key];
          if (!participant || participant.parlando === speaking) return;
          ctx.stateSink.upsertParticipant({
            chiave: session.key,
            tacitusId: session.tacitusId,
            parlando: speaking,
          });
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
      void getActiveSiblingTransport(ctx)
        ?.sendWebRtcSignal(session.deviceId, 'webrtc.ice', {
          kind: 'webrtc.ice',
          callId: params.callId,
          candidate,
        } satisfies SiblingWebRtcIceSignal)
        .catch(() => {});
    } else if (params.scopeKind === 'contatto') {
      void send1to1Ice(ctx, session, params.callId, candidate);
    } else {
      void sendGroupSignalEncrypted(
        ctx,
        params.scopeId as GroupId,
        session.tacitusId,
        session.deviceId,
        'ice',
        { kind: 'ice', candidate },
      ).catch(() => {});
    }
  });

  pc.onConnectionStateChange(state => {
    if (session.locallyClosed || ctx.peers.get(session.key) !== session) return;
    const currentActive = ctx.stateSink.getState().chiamataAttiva;
    if (!currentActive || currentActive.callId !== params.callId) return;
    if (state === 'connected') {
      if (session.iceDisconnectTimer !== undefined) {
        clearTimeout(session.iceDisconnectTimer);
        session.iceDisconnectTimer = undefined;
      }
      clearPoliteIceFailedWatchdog(session);
      session.iceRestartCount = 0;
      void syncAdaptiveCameraBitrateForPeer(ctx, session);
      ctx.stateSink.upsertParticipant({
        chiave: session.key,
        tacitusId: session.tacitusId,
        ...(session.deviceId ? { deviceId: session.deviceId } : {}),
        connesso: true,
      });
      if (currentActive.stato !== 'attiva') {
        ctx.stateSink.updateCallState({
          callId: currentActive.callId,
          stato: 'attiva',
          connessaIl: ctx.clock(),
        });
        callbacks.broadcastSiblingCallState();
      }
    } else if (state === 'failed') {
      if (session.iceDisconnectTimer !== undefined) {
        clearTimeout(session.iceDisconnectTimer);
        session.iceDisconnectTimer = undefined;
      }
      ctx.stateSink.upsertParticipant({
        chiave: session.key,
        tacitusId: session.tacitusId,
        connesso: false,
        parlando: false,
      });
      if (
        params.scopeKind === 'contatto' &&
        !session.isOwnSibling &&
        isPolitePeer(ctx, session.key)
      ) {
        if (!politeIceFailedTimers.has(session)) {
          const generation = ctx.callGeneration;
          const timer = setTimeout(() => {
            politeIceFailedTimers.delete(session);
            if (
              generation !== ctx.callGeneration ||
              session.locallyClosed ||
              ctx.peers.get(session.key) !== session
            ) {
              return;
            }
            const latestActive = ctx.stateSink.getState().chiamataAttiva;
            if (!latestActive || latestActive.callId !== params.callId) {
              return;
            }
            if (
              session.pc.getConnectionState() !== 'connected' &&
              !hasOtherConnectedRemotePeer(ctx, session.key)
            ) {
              callbacks.on1to1PeerDisconnected?.(params.callId);
            }
          }, POLITE_ICE_FAILED_FALLBACK_MS);
          politeIceFailedTimers.set(session, timer);
        }
        return;
      }
      if (
        params.scopeKind === 'contatto' &&
        !session.isOwnSibling &&
        session.iceRestartCount >= MAX_ICE_RESTARTS_PER_PEER &&
        !hasOtherConnectedRemotePeer(ctx, session.key)
      ) {
        callbacks.on1to1PeerDisconnected?.(params.callId);
        return;
      }
      void triggerIceRestartForPeer(
        ctx,
        callbacks,
        session,
        params.scopeKind,
        params.scopeId,
      );
    } else if (state === 'closed') {
      if (session.iceDisconnectTimer !== undefined) {
        clearTimeout(session.iceDisconnectTimer);
        session.iceDisconnectTimer = undefined;
      }
      clearPoliteIceFailedWatchdog(session);
      if (
        params.scopeKind === 'contatto' &&
        !session.isOwnSibling &&
        !hasOtherConnectedRemotePeer(ctx, session.key)
      ) {
        callbacks.on1to1PeerDisconnected?.(params.callId);
      }
    } else if (state === 'disconnected') {
      ctx.stateSink.upsertParticipant({
        chiave: session.key,
        tacitusId: session.tacitusId,
        connesso: false,
        parlando: false,
      });
      if (session.iceDisconnectTimer === undefined) {
        const generation = ctx.callGeneration;
        session.iceDisconnectTimer = setTimeout(() => {
          session.iceDisconnectTimer = undefined;
          if (
            generation !== ctx.callGeneration ||
            ctx.peers.get(session.key) !== session
          ) {
            return;
          }
          const latest = session.pc.getConnectionState();
          if (latest === 'disconnected' || latest === 'failed') {
            void triggerIceRestartForPeer(
              ctx,
              callbacks,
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
    // Synchronous attachment path for offerers: addTrack/addTransceiver execute before any await.
    if (ctx.localStream || ctx.localScreenStream) {
      session.localTracksAttached = true;
      let attachedCount = 0;
      let failedAny = false;
      if (ctx.localStream) {
        for (const track of ctx.localStream.getTracks()) {
          const mediaKind: SFrameMediaKind =
            track.kind === 'audio' ? 'audio' : 'video';
          const sender = session.pc.addTrack(track, ctx.localStream);
          if (track.kind === 'video') {
            session.cameraSender = sender;
          }
          if (session.sframe && session.sframeActive) {
            if (attachSFrameToSender(session, sender, mediaKind)) {
              attachedCount += 1;
            } else {
              failedAny = true;
            }
          }
        }
      }
      const screenTrack = ctx.localScreenStream
        ?.getVideoTracks()
        .find(track => track.readyState !== 'ended');
      if (screenTrack && ctx.localScreenStream) {
        const sender =
          typeof session.pc.addTransceiver === 'function'
            ? session.pc.addTransceiver(screenTrack, {
                direction: 'sendonly',
                streams: [ctx.localScreenStream],
              }).sender
            : session.pc.addTrack(screenTrack, ctx.localScreenStream);
        session.screenSender = sender;
        if (session.sframe && session.sframeActive) {
          if (attachSFrameToSender(session, sender, 'screen')) {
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
    applyPendingGroupMediaKey(ctx, session);
  }

  ctx.peers.set(key, session);
  return session;
};

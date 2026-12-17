import { chiavePartecipanteChiamata } from '../../domain/chiamate';
import type { TacitusId } from '../../domain/tacitusId';
import {
  enqueuePeerTask,
  isPolitePeer,
  MAX_PENDING_EARLY_1TO1_MEDIA_STATES,
  MAX_QUEUED_ICE_CANDIDATES,
  notifyDeviceAnswerReceived,
  notifyStreamsChanged,
  ONE_TO_ONE_PEER_QUEUE_KEY,
  resolve1to1Peer,
  type CallIceFrameInput,
  type CallMediaStateFrameInput,
  type CallRuntimeContext,
  type PeerSession,
} from './callPorts';
import {
  decodeValidSFrameSecret,
  offerHasCameraVideoSlot,
  parse1to1DeviceLeaveSignal,
  parse1to1DeviceOfferOrAnswerSignal,
  parse1to1MediaStateSignal,
  parseIceSignal,
  parseJsonRecord,
  resolveRemoteVideoFlags,
  type CallDeviceLeaveSignal,
  type CallDeviceOfferOrAnswerSignal,
  type CallMediaStateSignal,
} from './callSignals';
import {
  applyRemoteDualVideoMetadata,
  attachLocalTracksToPeer,
  buildLocalVideoSignalFields,
  closePeerSession,
  createPeerSession,
  flushPendingOutboundIce,
  flushPendingRemoteIce,
  hintPeerVideoCodecFromSdp,
  syncRemoteStreamFromReceivers,
  type PeerTransportCallbacks,
} from './peerMediaTransport';
import {
  clearPeerRenegotiationWatchdog,
  markPostRollbackRenegotiationIfNeeded,
  reattachLiveVideoTracksOnPeer,
  rollbackLocalOfferSafely,
  schedulePeerRenegotiationWatchdog,
} from './peerOfferRecovery';
import {
  downgradePeerToDtlsOnly,
  prepareDerivedPeerEpochMaterial,
  syncActiveModalitaE2ee,
} from './sframeKeyCoordinator';
import {
  canonicalSdpDtlsFingerprint,
  compressTextDeflateB64,
  decompressTextDeflateB64,
  verifySdpDtlsFingerprint,
} from './webrtcAdapter';

export type DirectCallMediaCallbacks = {
  broadcastSiblingCallState: () => void;
  sendSiblingMediaState: (
    targetDeviceId: string,
    active: {
      callId: string;
      videoLocale: boolean;
      condivisioneSchermoLocale?: boolean;
      audioMuto: boolean;
    },
  ) => void;
};

export type DirectCallMediaNegotiation = {
  send1to1MediaStateToPeer: (
    peer: PeerSession,
    extra?: {
      renegotiateOfferSdp?: string;
      renegotiateAnswerSdp?: string;
      dtlsFingerprint?: string;
      offerSeq?: number;
    },
  ) => Promise<boolean>;
  broadcast1to1MediaState: (
    excludePeerKeys?: ReadonlySet<string>,
  ) => Promise<void>;
  sendDeviceLeaveToRemotePeers: (
    activeCallId: string,
    remotePeers: ReadonlyArray<{ tacitusId: TacitusId; deviceId?: string }>,
    reason: 'transfer' | 'leave',
  ) => Promise<void>;
  send1to1RenegotiationOfferInternal: (
    peer: PeerSession,
    options?: { iceRestart?: boolean },
  ) => Promise<boolean>;
  process1to1MediaStateInternal: (
    frame: CallMediaStateFrameInput,
  ) => Promise<void>;
  gestisciStatoMediaRicevuto: (
    frame: CallMediaStateFrameInput,
  ) => Promise<void>;
  gestisciIceRicevuto: (frame: CallIceFrameInput) => Promise<void>;
};

export const createDirectCallMediaNegotiation = (
  ctx: CallRuntimeContext,
  transportCallbacks: PeerTransportCallbacks,
  callbacks: DirectCallMediaCallbacks,
): DirectCallMediaNegotiation => {
  const send1to1MediaStateToPeer = async (
    peer: PeerSession,
    extra?: {
      renegotiateOfferSdp?: string;
      renegotiateAnswerSdp?: string;
      dtlsFingerprint?: string;
      offerSeq?: number;
    },
  ): Promise<boolean> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (!active || active.scopeKind !== 'contatto' || peer.isOwnSibling) {
      return false;
    }
    const relay = ctx.deps.getRelay();
    if (!relay.inviaStatoMediaChiamata) return false;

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
      ...buildLocalVideoSignalFields(ctx, peer),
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
      ...(extra?.offerSeq !== undefined ? { offerSeq: extra.offerSeq } : {}),
    };
    try {
      const body = await ctx.deps.crypto.encrypt1to1(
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
      return true;
    } catch {
      // Ignore media state broadcast failures when peer disconnects.
      return false;
    }
  };

  const broadcast1to1MediaState = async (
    excludePeerKeys?: ReadonlySet<string>,
  ): Promise<void> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (!active || active.scopeKind !== 'contatto') return;
    const tasks: Promise<unknown>[] = [];
    for (const peer of Array.from(ctx.peers.values())) {
      if (excludePeerKeys?.has(peer.key)) continue;
      if (peer.isOwnSibling) {
        if (peer.deviceId) {
          callbacks.sendSiblingMediaState(peer.deviceId, active);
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
    const relay = ctx.deps.getRelay();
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
        const encrypted = ctx.deps.crypto.encrypt1to1(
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

  const send1to1RenegotiationOfferInternal = async (
    peer: PeerSession,
    options?: { iceRestart?: boolean },
  ): Promise<boolean> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'contatto' ||
      peer.isOwnSibling ||
      ctx.peers.get(peer.key) !== peer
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
    let localOfferSet = false;
    const rollbackIfNeeded = async () => {
      if (localOfferSet && peer.pc.getSignalingState() === 'have-local-offer') {
        await rollbackLocalOfferSafely(ctx, peer);
      }
    };
    try {
      const offer = await peer.pc.createOffer(
        options?.iceRestart ? { iceRestart: true } : undefined,
      );
      await peer.pc.setLocalDescription(offer);
      localOfferSet = true;
      const sdp = offer.sdp ?? '';
      hintPeerVideoCodecFromSdp(peer, sdp);
      const fp = canonicalSdpDtlsFingerprint(sdp);
      if (!sdp || !fp) {
        await rollbackIfNeeded();
        return false;
      }
      peer.lastLocalOfferSeq += 1;
      const sent = await send1to1MediaStateToPeer(peer, {
        renegotiateOfferSdp: sdp,
        dtlsFingerprint: fp,
        offerSeq: peer.lastLocalOfferSeq,
      });
      if (!sent) {
        await rollbackIfNeeded();
        return false;
      }
      schedulePeerRenegotiationWatchdog(ctx, peer, 'contatto', () =>
        send1to1RenegotiationOfferInternal(peer),
      );
      return true;
    } catch {
      await rollbackIfNeeded();
      return false;
    } finally {
      peer.makingOffer = false;
    }
  };

  const process1to1MediaStateInternal = async (
    frame: CallMediaStateFrameInput,
  ): Promise<void> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'contatto' ||
      active.callId !== frame.callId ||
      active.scopeId !== frame.fromId
    ) {
      return;
    }
    const resolvedPeer = resolve1to1Peer(ctx, frame.fromId, frame.fromDeviceId);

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
      decrypted = await ctx.deps.crypto.decrypt1to1(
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
      if (!parsedOffer || !ctx.localEpochSecret) return;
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
      let peer = ctx.peers.get(remoteKey);
      if (
        peer?.pinnedDtlsFingerprint &&
        !verifySdpDtlsFingerprint(offerSdp, peer.pinnedDtlsFingerprint)
      ) {
        remoteSecret.fill(0);
        return;
      }
      if (!peer) {
        peer = createPeerSession(ctx, transportCallbacks, {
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
          downgradePeerToDtlsOnly(ctx, peer);
        } else if (peer.sframe && peer.sframeActive) {
          peer.sframe.setReceiverKey(remoteSecret, parsedOffer.keyId);
        }
      } finally {
        remoteSecret.fill(0);
      }

      const offerHasVideo = offerHasCameraVideoSlot(parsedOffer, offerSdp);
      const localHasLiveVideo =
        ctx.localStream
          ?.getVideoTracks()
          .some(track => track.readyState !== 'ended') ?? false;
      const localHasLiveScreen =
        ctx.localScreenStream
          ?.getVideoTracks()
          .some(track => track.readyState !== 'ended') ?? false;
      const needsFollowUpVideoReneg =
        !peer.localTracksAttached && localHasLiveVideo && !offerHasVideo;
      const needsFollowUpScreenReneg =
        !peer.localTracksAttached && localHasLiveScreen;

      applyRemoteDualVideoMetadata(peer, parsedOffer);
      hintPeerVideoCodecFromSdp(peer, offerSdp);
      await peer.pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
      peer.remoteDescriptionSet = true;
      await flushPendingRemoteIce(peer);

      if (!peer.localTracksAttached) {
        await attachLocalTracksToPeer(ctx, peer, {
          skipVideo: needsFollowUpVideoReneg,
          skipScreen: true,
        });
      }

      const epochMaterial = await prepareDerivedPeerEpochMaterial(ctx, peer);
      if (!epochMaterial || ctx.peers.get(remoteKey) !== peer) return;

      const answer = await peer.pc.createAnswer();
      await peer.pc.setLocalDescription(answer);
      syncRemoteStreamFromReceivers(ctx, peer);
      const answerSdp = answer.sdp ?? '';
      hintPeerVideoCodecFromSdp(peer, answerSdp);
      const answerFp = canonicalSdpDtlsFingerprint(answerSdp);
      if (!answerFp) return;

      const latestActive = ctx.stateSink.getState().chiamataAttiva;
      if (
        !latestActive ||
        latestActive.scopeKind !== 'contatto' ||
        latestActive.callId !== frame.callId ||
        ctx.peers.get(remoteKey) !== peer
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
        ...buildLocalVideoSignalFields(ctx, peer),
        audioMuto: latestActive.audioMuto,
        sframeSupported: peer.sframeActive,
      };
      try {
        const encryptedAnswer = await ctx.deps.crypto.encrypt1to1(
          frame.fromId,
          JSON.stringify(answerPayload),
          frame.fromDeviceId,
        );
        ctx.deps.getRelay().inviaStatoMediaChiamata?.({
          toId: frame.fromId,
          ...(frame.fromDeviceId ? { toDeviceId: frame.fromDeviceId } : {}),
          callId: latestActive.callId,
          body: encryptedAnswer,
        });
      } catch {
        return;
      }

      flushPendingOutboundIce(
        ctx,
        peer,
        'contatto',
        frame.fromId,
        latestActive.callId,
      );
      syncActiveModalitaE2ee(ctx);
      ctx.stateSink.upsertParticipant({
        chiave: remoteKey,
        tacitusId: frame.fromId,
        ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
        ...resolveRemoteVideoFlags(parsedOffer),
        audioMuto: parsedOffer.audioMuto,
        connesso: peer.pc.getConnectionState() === 'connected',
      });
      callbacks.broadcastSiblingCallState();

      if (needsFollowUpVideoReneg || needsFollowUpScreenReneg) {
        const needsReneg = await reattachLiveVideoTracksOnPeer(ctx, peer, {
          camera: needsFollowUpVideoReneg,
          screen: needsFollowUpScreenReneg,
          forceCameraReneg: !offerHasVideo,
        });
        if (needsReneg) {
          await send1to1RenegotiationOfferInternal(peer);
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
          downgradePeerToDtlsOnly(ctx, resolvedPeer);
        } else if (resolvedPeer.sframe && resolvedPeer.sframeActive) {
          resolvedPeer.sframe.setReceiverKey(remoteSecret, parsedAnswer.keyId);
        }
      } finally {
        remoteSecret.fill(0);
      }

      applyRemoteDualVideoMetadata(resolvedPeer, parsedAnswer);
      hintPeerVideoCodecFromSdp(resolvedPeer, answerSdp);
      try {
        await resolvedPeer.pc.setRemoteDescription({
          type: 'answer',
          sdp: answerSdp,
        });
      } catch {
        return;
      }
      clearPeerRenegotiationWatchdog(resolvedPeer);
      resolvedPeer.renegotiationWatchdogAttempts = 0;
      resolvedPeer.remoteDescriptionSet = true;
      await flushPendingRemoteIce(resolvedPeer);

      syncActiveModalitaE2ee(ctx);
      ctx.stateSink.upsertParticipant({
        chiave: resolvedPeer.key,
        tacitusId: frame.fromId,
        ...(resolvedPeer.deviceId ? { deviceId: resolvedPeer.deviceId } : {}),
        ...resolveRemoteVideoFlags(parsedAnswer),
        audioMuto: parsedAnswer.audioMuto,
        connesso: resolvedPeer.pc.getConnectionState() === 'connected',
      });
      notifyDeviceAnswerReceived(ctx, resolvedPeer.key);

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
      ctx.peers.delete(resolvedPeer.key);
      ctx.peerSignalQueues.delete(resolvedPeer.key);
      ctx.stateSink.removeParticipant(resolvedPeer.key);
      const remainingRemote = Array.from(ctx.peers.values()).find(
        p => !p.isOwnSibling,
      );
      if (
        remainingRemote?.deviceId &&
        active.peerDeviceId === resolvedPeer.deviceId
      ) {
        ctx.stateSink.updateCallState({
          callId: active.callId,
          stato: active.stato,
          peerDeviceId: remainingRemote.deviceId,
        });
      }
      notifyStreamsChanged(ctx);
      syncActiveModalitaE2ee(ctx);
      callbacks.broadcastSiblingCallState();
      return;
    }

    const peer = resolvedPeer;
    if (!peer || !peer.remoteDescriptionSet) return;
    const signal = parse1to1MediaStateSignal(decrypted);
    if (!signal) return;

    const applyMediaStateParticipantUpdate = (): boolean => {
      const latestActive = ctx.stateSink.getState().chiamataAttiva;
      const prevParticipant = latestActive?.partecipanti[peer.key];
      const remoteFlags = resolveRemoteVideoFlags(signal);
      applyRemoteDualVideoMetadata(peer, signal);
      ctx.stateSink.upsertParticipant({
        chiave: peer.key,
        tacitusId: frame.fromId,
        ...(peer.deviceId ? { deviceId: peer.deviceId } : {}),
        ...remoteFlags,
        audioMuto: signal.audioMuto,
      });
      return (
        (remoteFlags.condivisioneSchermo &&
          !prevParticipant?.condivisioneSchermo) ||
        (remoteFlags.video && !prevParticipant?.video)
      );
    };

    if (signal.renegotiateOfferSdp) {
      if (
        signal.offerSeq !== undefined &&
        signal.offerSeq < peer.lastRemoteOfferSeq
      ) {
        return;
      }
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
        if (!isPolitePeer(ctx, peer.key)) {
          // Impolite peer ignores colliding remote offer BEFORE mutating remote dual-video metadata.
          return;
        }
        markPostRollbackRenegotiationIfNeeded(ctx, peer);
        await rollbackLocalOfferSafely(ctx, peer);
      }

      if (signal.offerSeq !== undefined) {
        peer.lastRemoteOfferSeq = Math.max(
          peer.lastRemoteOfferSeq,
          signal.offerSeq,
        );
      }
      const videoOrScreenBecameActive = applyMediaStateParticipantUpdate();

      hintPeerVideoCodecFromSdp(peer, offerSdp);
      await peer.pc.setRemoteDescription({
        type: 'offer',
        sdp: offerSdp,
      });
      peer.remoteDescriptionSet = true;
      await flushPendingRemoteIce(peer);

      const answer = await peer.pc.createAnswer();
      await peer.pc.setLocalDescription(answer);
      peer.renegotiationWatchdogAttempts = 0;
      syncRemoteStreamFromReceivers(ctx, peer);
      if (videoOrScreenBecameActive) {
        peer.sframe?.requestKeyFrame?.();
      }
      const answerSdp = answer.sdp ?? '';
      hintPeerVideoCodecFromSdp(peer, answerSdp);
      const localFp = canonicalSdpDtlsFingerprint(answerSdp);
      if (localFp) {
        await send1to1MediaStateToPeer(peer, {
          renegotiateAnswerSdp: answerSdp,
          dtlsFingerprint: localFp,
          ...(signal.offerSeq !== undefined
            ? { offerSeq: signal.offerSeq }
            : {}),
        });
      }

      if (peer.needsPostRollbackRenegotiation) {
        peer.needsPostRollbackRenegotiation = false;
        await reattachLiveVideoTracksOnPeer(ctx, peer, {
          camera: true,
          screen: true,
        });
        await send1to1RenegotiationOfferInternal(peer);
      }
    } else if (signal.renegotiateAnswerSdp) {
      if (peer.pc.getSignalingState() !== 'have-local-offer') {
        return;
      }
      if (
        signal.offerSeq !== undefined &&
        signal.offerSeq !== peer.lastLocalOfferSeq
      ) {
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
      try {
        await peer.pc.setRemoteDescription({
          type: 'answer',
          sdp: answerSdp,
        });
      } catch {
        return;
      }
      clearPeerRenegotiationWatchdog(peer);
      peer.renegotiationWatchdogAttempts = 0;
      const videoOrScreenBecameActive = applyMediaStateParticipantUpdate();
      if (videoOrScreenBecameActive) {
        peer.sframe?.requestKeyFrame?.();
      }
      await flushPendingRemoteIce(peer);

      if (peer.pendingLocalRenegotiation) {
        peer.pendingLocalRenegotiation = false;
        await send1to1RenegotiationOfferInternal(peer);
      }
    } else {
      const videoOrScreenBecameActive = applyMediaStateParticipantUpdate();
      if (videoOrScreenBecameActive) {
        peer.sframe?.requestKeyFrame?.();
      }
    }
  };

  const gestisciStatoMediaRicevuto = async (
    frame: CallMediaStateFrameInput,
  ): Promise<void> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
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
          : (resolve1to1Peer(ctx, frame.fromId)?.key ??
            ONE_TO_ONE_PEER_QUEUE_KEY);

    await enqueuePeerTask(ctx, queueKey, async () => {
      await process1to1MediaStateInternal(frame);
    });
  };

  const gestisciIceRicevuto = async (
    frame: CallIceFrameInput,
  ): Promise<void> => {
    const state = ctx.stateSink.getState();
    if (
      state.chiamataInArrivo &&
      state.chiamataInArrivo.callId === frame.callId &&
      state.chiamataInArrivo.fromId === frame.fromId
    ) {
      const queue = ctx.earlyIncomingIce.get(frame.callId) ?? [];
      if (queue.length < MAX_QUEUED_ICE_CANDIDATES) {
        queue.push({
          fromId: frame.fromId,
          ...(frame.fromDeviceId ? { fromDeviceId: frame.fromDeviceId } : {}),
          body: frame.body,
        });
        ctx.earlyIncomingIce.set(frame.callId, queue);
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
          : (resolve1to1Peer(ctx, frame.fromId)?.key ??
            ONE_TO_ONE_PEER_QUEUE_KEY);

    await enqueuePeerTask(ctx, queueKey, async () => {
      const currentActive = ctx.stateSink.getState().chiamataAttiva;
      if (
        !currentActive ||
        currentActive.scopeKind !== 'contatto' ||
        currentActive.callId !== frame.callId ||
        currentActive.scopeId !== frame.fromId
      ) {
        return;
      }
      const peer = resolve1to1Peer(ctx, frame.fromId, frame.fromDeviceId);
      if (!peer) return;

      try {
        const decrypted = await ctx.deps.crypto.decrypt1to1(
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

  return {
    send1to1MediaStateToPeer,
    broadcast1to1MediaState,
    sendDeviceLeaveToRemotePeers,
    send1to1RenegotiationOfferInternal,
    process1to1MediaStateInternal,
    gestisciStatoMediaRicevuto,
    gestisciIceRicevuto,
  };
};

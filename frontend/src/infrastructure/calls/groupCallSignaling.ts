import {
  chiavePartecipanteChiamata,
  shouldInitiateCallOffer,
} from '../../domain/chiamate';
import {
  clearPendingGroupPeerEntry,
  clearPendingIncomingRetryTimer,
  enqueueMediaToggleOp,
  enqueuePeerTask,
  getLocalDeviceId,
  getLocalKey,
  isOwnSiblingPeer,
  MAX_PENDING_INCOMING_GROUP_SIGNALS,
  MAX_QUEUED_ICE_CANDIDATES,
  PENDING_INCOMING_GROUP_SIGNAL_TTL_MS,
  PENDING_INCOMING_RETRY_MS,
  requestPairwiseRepairRateLimited,
  type CallRuntimeContext,
  type GroupCallSignalFrameInput,
  type PendingIncomingGroupSignal,
} from './callPorts';
import {
  decodeValidSFrameSecret,
  offerHasCameraVideoSlot,
  parseGroupMediaKeySignal,
  parseGroupMediaStateSignal,
  parseGroupOfferOrAnswerSignal,
  parseIceSignal,
  resolveRemoteVideoFlags,
} from './callSignals';
import type { GroupPeerConnector } from './groupPeerConnector';
import {
  applyRemoteDualVideoMetadata,
  attachLocalTracksToPeer,
  buildLocalVideoSignalFields,
  clearPeerHandshakeWatchdog,
  closePeerSession,
  createPeerSession,
  flushPendingOutboundIce,
  flushPendingRemoteIce,
  hintPeerVideoCodecFromSdp,
  sendGroupSignalEncrypted,
  syncAdaptiveCameraBitrateForPeer,
  syncRemoteStreamFromReceivers,
  type PeerTransportCallbacks,
} from './peerMediaTransport';
import {
  clearPeerRenegotiationWatchdog,
  markPostRollbackRenegotiationIfNeeded,
  reattachLiveVideoTracksOnPeer,
  rollbackLocalOfferSafely,
} from './peerOfferRecovery';
import {
  applyPendingGroupMediaKey,
  bufferGroupMediaKey,
  downgradePeerToDtlsOnly,
  prepareGroupPeerEpochMaterial,
  syncActiveModalitaE2ee,
  type SFrameKeyCoordinator,
} from './sframeKeyCoordinator';
import {
  canonicalSdpDtlsFingerprint,
  compressTextDeflateB64,
  decompressTextDeflateB64,
  verifySdpDtlsFingerprint,
} from './webrtcAdapter';

export type GroupCallSignalingCallbacks = {
  disableLocalCameraOnAllPeers: () => Promise<void>;
  disableLocalScreenShareOnAllPeers: () => Promise<void>;
};

export type GroupCallSignaling = {
  gestisciSegnaleChiamataGruppo: (
    frame: GroupCallSignalFrameInput,
  ) => Promise<void>;
  drainPendingIncomingGroupSignals: () => Promise<void>;
  notificaSessioneCrittograficaPronta: () => void;
};

export const createGroupCallSignaling = (
  ctx: CallRuntimeContext,
  transportCallbacks: PeerTransportCallbacks,
  peerConnector: GroupPeerConnector,
  sframeKeys: SFrameKeyCoordinator,
  callbacks: GroupCallSignalingCallbacks,
): GroupCallSignaling => {
  const schedulePendingIncomingGroupSignalsDrain = () => {
    if (ctx.pendingIncomingRetryTimer !== undefined) return;
    if (ctx.pendingIncomingGroupSignals.length === 0) return;
    const generation = ctx.callGeneration;
    ctx.pendingIncomingRetryTimer = setTimeout(() => {
      ctx.pendingIncomingRetryTimer = undefined;
      if (generation !== ctx.callGeneration) return;
      void drainPendingIncomingGroupSignals();
    }, PENDING_INCOMING_RETRY_MS);
  };

  const bufferIncomingGroupSignal = (
    frame: GroupCallSignalFrameInput,
    attempts = 0,
  ) => {
    if (
      ctx.pendingIncomingGroupSignals.length >=
      MAX_PENDING_INCOMING_GROUP_SIGNALS
    ) {
      ctx.pendingIncomingGroupSignals.shift();
    }
    ctx.pendingIncomingGroupSignals.push({
      frame,
      expiresAt: ctx.clock() + PENDING_INCOMING_GROUP_SIGNAL_TTL_MS,
      attempts,
    });
    schedulePendingIncomingGroupSignalsDrain();
  };

  const processDecryptedGroupSignalInternal = async (
    frame: GroupCallSignalFrameInput,
    decrypted: string,
    remoteKey: string,
  ): Promise<void> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    const localKey = getLocalKey(ctx);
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

      let peer = ctx.peers.get(remoteKey);
      if (
        peer &&
        offer.offerSeq !== undefined &&
        offer.offerSeq < peer.lastRemoteOfferSeq
      ) {
        return;
      }
      const createdFresh = !peer;
      if (!peer) {
        peer = createPeerSession(ctx, transportCallbacks, {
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
        clearPendingGroupPeerEntry(ctx, remoteKey);
        syncActiveModalitaE2ee(ctx);
        ctx.stateSink.upsertParticipant({
          chiave: remoteKey,
          tacitusId: frame.fromId,
          ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
          connesso: false,
        });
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
          markPostRollbackRenegotiationIfNeeded(ctx, peer);
          // Polite peer: rollback pending local offer before applying remote offer.
          await rollbackLocalOfferSafely(ctx, peer, {
            resetInitialLocalTracks: true,
          });
        }
      }

      if (offer.offerSeq !== undefined) {
        peer.lastRemoteOfferSeq = Math.max(
          peer.lastRemoteOfferSeq,
          offer.offerSeq,
        );
      }

      const remoteSecret = decodeValidSFrameSecret(offer.sframeKey);
      if (!remoteSecret || !ctx.localEpochSecret) {
        remoteSecret?.fill(0);
        return;
      }

      try {
        peer.pinnedDtlsFingerprint = offer.dtlsFingerprint;
        if (offer.sframeSupported !== true) {
          downgradePeerToDtlsOnly(ctx, peer);
        } else if (peer.sframe && peer.sframeActive) {
          peer.sframe.setReceiverKey(remoteSecret, offer.keyId);
        }
      } finally {
        remoteSecret.fill(0);
      }

      // RC-7: apply any out-of-order media_key buffered before peer existed (layered after offer's key).
      applyPendingGroupMediaKey(ctx, peer);

      const offerHasVideo = offerHasCameraVideoSlot(offer, offer.sdp);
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

      applyRemoteDualVideoMetadata(peer, offer);
      hintPeerVideoCodecFromSdp(peer, offer.sdp);
      await peer.pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
      peer.remoteDescriptionSet = true;
      clearPeerHandshakeWatchdog(peer);
      await flushPendingRemoteIce(peer);

      if (!peer.localTracksAttached) {
        await attachLocalTracksToPeer(ctx, peer, {
          skipVideo: needsFollowUpVideoReneg,
          skipScreen: true,
        });
      }
      await syncAdaptiveCameraBitrateForPeer(ctx, peer);

      // RC-7: prepare sender key material BEFORE setLocalDescription(answer).
      const epochMaterial = await prepareGroupPeerEpochMaterial(
        ctx,
        frame.groupId,
        peer,
      );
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
        latestActive.scopeKind !== 'gruppo' ||
        latestActive.scopeId !== frame.groupId ||
        ctx.peers.get(remoteKey) !== peer
      ) {
        return;
      }

      const compressedAnswerSdp = await compressTextDeflateB64(answerSdp);
      try {
        await sendGroupSignalEncrypted(
          ctx,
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
            ...buildLocalVideoSignalFields(ctx, peer),
            audioMuto: latestActive.audioMuto,
            sframeSupported: peer.sframeActive,
            ...(offer.offerSeq !== undefined
              ? { offerSeq: offer.offerSeq }
              : {}),
          },
        );
      } catch {
        // Pairwise wasn't ready to encrypt answer; roll back fresh peer & request repair so offer can retry.
        if (createdFresh && ctx.peers.get(remoteKey) === peer) {
          closePeerSession(peer);
          ctx.peers.delete(remoteKey);
          syncActiveModalitaE2ee(ctx);
        }
        requestPairwiseRepairRateLimited(
          ctx,
          frame.groupId,
          frame.fromId,
          frame.fromDeviceId,
        );
        return;
      }

      flushPendingOutboundIce(
        ctx,
        peer,
        'gruppo',
        frame.groupId,
        latestActive.callId,
      );

      peer.renegotiationWatchdogAttempts = 0;
      syncActiveModalitaE2ee(ctx);
      const prevParticipant = latestActive.partecipanti[remoteKey];
      const offerRemoteFlags = resolveRemoteVideoFlags(offer);
      ctx.stateSink.upsertParticipant({
        chiave: remoteKey,
        tacitusId: frame.fromId,
        ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
        ...offerRemoteFlags,
        audioMuto: offer.audioMuto,
      });
      if (
        (offerRemoteFlags.condivisioneSchermo &&
          !prevParticipant?.condivisioneSchermo) ||
        (offerRemoteFlags.video && !prevParticipant?.video)
      ) {
        peer.sframe?.requestKeyFrame?.();
      }

      if (
        needsFollowUpVideoReneg ||
        needsFollowUpScreenReneg ||
        peer.needsPostRollbackRenegotiation
      ) {
        const wasRollback = peer.needsPostRollbackRenegotiation;
        peer.needsPostRollbackRenegotiation = false;
        const trackReneg = await reattachLiveVideoTracksOnPeer(ctx, peer, {
          camera: needsFollowUpVideoReneg || wasRollback,
          screen: needsFollowUpScreenReneg || wasRollback,
          forceCameraReneg: !offerHasVideo,
        });
        if (wasRollback || trackReneg) {
          await peerConnector.initiateGroupOfferToPeerInternal(
            frame.groupId,
            peer,
          );
        }
      }
      return;
    }

    if (frame.signalKind === 'media_key') {
      const mediaKey = parseGroupMediaKeySignal(decrypted);
      if (!mediaKey) return;
      const keyBytes = decodeValidSFrameSecret(mediaKey.sframeKey);
      if (!keyBytes) return;
      const existingPeer = ctx.peers.get(remoteKey);
      if (!existingPeer || !existingPeer.remoteDescriptionSet) {
        // RC-7: buffer out-of-order media_key arriving before initial offer/answer; zeroize on consume/expire/teardown.
        bufferGroupMediaKey(ctx, remoteKey, keyBytes, mediaKey.keyId);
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
      const existingPeer = ctx.peers.get(remoteKey);
      if (existingPeer) {
        applyRemoteDualVideoMetadata(existingPeer, mediaState);
      }
      const prevParticipant = active.partecipanti[remoteKey];
      const remoteFlags = resolveRemoteVideoFlags(mediaState);
      ctx.stateSink.upsertParticipant({
        chiave: remoteKey,
        tacitusId: frame.fromId,
        ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
        ...remoteFlags,
        audioMuto: mediaState.audioMuto,
      });
      if (
        existingPeer &&
        ((remoteFlags.condivisioneSchermo &&
          !prevParticipant?.condivisioneSchermo) ||
          (remoteFlags.video && !prevParticipant?.video))
      ) {
        existingPeer.sframe?.requestKeyFrame?.();
      }
      if (
        isOwnSiblingPeer(ctx, frame.fromId, frame.fromDeviceId) &&
        frame.fromDeviceId
      ) {
        const latestActive = ctx.stateSink.getState().chiamataAttiva;
        if (latestActive) {
          const now = ctx.clock();
          const localDev = getLocalDeviceId(ctx) ?? '';
          if (remoteFlags.video && latestActive.videoLocale) {
            const alreadyBeatCamera =
              ctx.lastSiblingCameraClaim !== undefined &&
              ctx.lastSiblingCameraClaim.fromDeviceId === frame.fromDeviceId &&
              !ctx.lastSiblingCameraClaim.remoteWon &&
              now - ctx.lastSiblingCameraClaim.claimedAt < 2_000;
            const shouldYieldCamera =
              !alreadyBeatCamera &&
              (now > ctx.localCameraClaimedAt || frame.fromDeviceId > localDev);
            if (shouldYieldCamera) {
              void enqueueMediaToggleOp(ctx, async innerGen => {
                if (innerGen !== ctx.callGeneration) return;
                const current = ctx.stateSink.getState().chiamataAttiva;
                if (!current?.videoLocale) return;
                await callbacks.disableLocalCameraOnAllPeers();
              });
            }
          }
          if (
            remoteFlags.condivisioneSchermo &&
            latestActive.condivisioneSchermoLocale
          ) {
            const alreadyBeatScreen =
              ctx.lastSiblingScreenClaim !== undefined &&
              ctx.lastSiblingScreenClaim.fromDeviceId === frame.fromDeviceId &&
              !ctx.lastSiblingScreenClaim.remoteWon &&
              now - ctx.lastSiblingScreenClaim.claimedAt < 2_000;
            const shouldYieldScreen =
              !alreadyBeatScreen &&
              (now > ctx.localScreenClaimedAt || frame.fromDeviceId > localDev);
            if (shouldYieldScreen) {
              void enqueueMediaToggleOp(ctx, async innerGen => {
                if (innerGen !== ctx.callGeneration) return;
                const current = ctx.stateSink.getState().chiamataAttiva;
                if (!current?.condivisioneSchermoLocale) return;
                await callbacks.disableLocalScreenShareOnAllPeers();
              });
            }
          }
        }
      }
      return;
    }

    let peer = ctx.peers.get(remoteKey);
    if (!peer && frame.signalKind === 'ice') {
      const willInitiateOffer = shouldInitiateCallOffer(localKey, remoteKey);
      peer = createPeerSession(ctx, transportCallbacks, {
        tacitusId: frame.fromId,
        deviceId: frame.fromDeviceId,
        scopeKind: 'gruppo',
        scopeId: frame.groupId,
        callId: active.callId,
        inviteSent: false,
        deferLocalTracks: !willInitiateOffer,
        skipPendingMediaKeyFlush: true,
      });
      syncActiveModalitaE2ee(ctx);
      ctx.stateSink.upsertParticipant({
        chiave: remoteKey,
        tacitusId: frame.fromId,
        ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
        connesso: false,
      });
      peerConnector.scheduleGroupHandshakeWatchdog(frame.groupId, peer);
    }
    if (!peer) return;

    if (frame.signalKind === 'answer') {
      if (peer.pc.getSignalingState() !== 'have-local-offer') {
        return;
      }
      const parsedAnswer = parseGroupOfferOrAnswerSignal(decrypted, 'answer');
      if (!parsedAnswer) return;
      if (
        parsedAnswer.offerSeq !== undefined &&
        parsedAnswer.offerSeq !== peer.lastLocalOfferSeq
      ) {
        return;
      }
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
          downgradePeerToDtlsOnly(ctx, peer);
        } else if (peer.sframe && peer.sframeActive) {
          peer.sframe.setReceiverKey(remoteSecret, parsedAnswer.keyId);
        }
      } finally {
        remoteSecret.fill(0);
      }

      // RC-7: layer any buffered out-of-order media_key on top of the answer's initial epoch key.
      applyPendingGroupMediaKey(ctx, peer);

      hintPeerVideoCodecFromSdp(peer, answerSdp);
      try {
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
      } catch {
        return;
      }
      clearPeerRenegotiationWatchdog(peer);
      peer.renegotiationWatchdogAttempts = 0;
      applyRemoteDualVideoMetadata(peer, parsedAnswer);
      peer.remoteDescriptionSet = true;
      syncRemoteStreamFromReceivers(ctx, peer);
      clearPeerHandshakeWatchdog(peer);
      await flushPendingRemoteIce(peer);

      syncActiveModalitaE2ee(ctx);
      ctx.stateSink.upsertParticipant({
        chiave: remoteKey,
        tacitusId: frame.fromId,
        ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
        ...resolveRemoteVideoFlags(parsedAnswer),
        audioMuto: parsedAnswer.audioMuto,
      });

      if (peer.pendingLocalRenegotiation) {
        peer.pendingLocalRenegotiation = false;
        await peerConnector.initiateGroupOfferToPeerInternal(
          frame.groupId,
          peer,
        );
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
    const active = ctx.stateSink.getState().chiamataAttiva;
    const localKey = getLocalKey(ctx);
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

    await enqueuePeerTask(ctx, remoteKey, async () => {
      const latestActive = ctx.stateSink.getState().chiamataAttiva;
      if (
        !latestActive ||
        latestActive.scopeKind !== 'gruppo' ||
        latestActive.scopeId !== frame.groupId
      ) {
        return;
      }
      let decrypted: string;
      try {
        decrypted = await ctx.deps.crypto.decryptGroupSignal(
          frame.groupId,
          frame.fromId,
          frame.fromDeviceId,
          frame.body,
        );
      } catch {
        // RC-3: buffer incoming group signal while pairwise handshake Confirm completes.
        requestPairwiseRepairRateLimited(
          ctx,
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
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (!active || active.scopeKind !== 'gruppo') {
      ctx.pendingIncomingGroupSignals.length = 0;
      clearPendingIncomingRetryTimer(ctx);
      return;
    }

    const now = ctx.clock();
    const snapshot = ctx.pendingIncomingGroupSignals.splice(0);
    const stillPending: PendingIncomingGroupSignal[] = [];

    for (const entry of snapshot) {
      if (entry.frame.groupId !== active.scopeId) continue;
      if (now > entry.expiresAt) continue;

      const remoteKey = chiavePartecipanteChiamata(
        entry.frame.fromId,
        entry.frame.fromDeviceId,
      );
      let decryptedOk = false;
      await enqueuePeerTask(ctx, remoteKey, async () => {
        const latestActive = ctx.stateSink.getState().chiamataAttiva;
        if (
          !latestActive ||
          latestActive.scopeKind !== 'gruppo' ||
          latestActive.scopeId !== entry.frame.groupId
        ) {
          return;
        }
        let decrypted: string;
        try {
          decrypted = await ctx.deps.crypto.decryptGroupSignal(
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

      if (!decryptedOk && ctx.clock() <= entry.expiresAt) {
        stillPending.push({
          ...entry,
          attempts: entry.attempts + 1,
        });
      }
    }

    for (const entry of stillPending) {
      if (
        ctx.pendingIncomingGroupSignals.length <
        MAX_PENDING_INCOMING_GROUP_SIGNALS
      ) {
        ctx.pendingIncomingGroupSignals.push(entry);
      }
    }
    if (ctx.pendingIncomingGroupSignals.length > 0) {
      schedulePendingIncomingGroupSignalsDrain();
    }
  };

  const notificaSessioneCrittograficaPronta = (): void => {
    if (ctx.drainingCryptoReady) {
      ctx.rerunCryptoReadyDrain = true;
      return;
    }
    if (
      ctx.pendingGroupPeers.size === 0 &&
      ctx.pendingIncomingGroupSignals.length === 0 &&
      ctx.pendingGroupMediaKeyRetries.size === 0
    ) {
      return;
    }
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (!active || active.scopeKind !== 'gruppo') return;

    ctx.drainingCryptoReady = true;
    const generation = ctx.callGeneration;
    void (async () => {
      try {
        clearPendingIncomingRetryTimer(ctx);
        await drainPendingIncomingGroupSignals();

        if (generation !== ctx.callGeneration) return;
        const peerKeys = Array.from(ctx.pendingGroupPeers.keys());
        for (const key of peerKeys) {
          if (generation !== ctx.callGeneration) return;
          await peerConnector.retryPendingGroupPeer(key);
        }

        if (generation !== ctx.callGeneration) return;
        const mediaKeyPeerKeys = Array.from(
          ctx.pendingGroupMediaKeyRetries.keys(),
        );
        for (const key of mediaKeyPeerKeys) {
          if (generation !== ctx.callGeneration) return;
          await sframeKeys.retryPendingGroupMediaKey(key);
        }
      } finally {
        ctx.drainingCryptoReady = false;
        if (ctx.rerunCryptoReadyDrain) {
          ctx.rerunCryptoReadyDrain = false;
          if (
            generation === ctx.callGeneration &&
            (ctx.pendingGroupPeers.size > 0 ||
              ctx.pendingIncomingGroupSignals.length > 0 ||
              ctx.pendingGroupMediaKeyRetries.size > 0)
          ) {
            notificaSessioneCrittograficaPronta();
          }
        }
      }
    })();
  };

  return {
    gestisciSegnaleChiamataGruppo,
    drainPendingIncomingGroupSignals,
    notificaSessioneCrittograficaPronta,
  };
};

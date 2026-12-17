import {
  chiavePartecipanteChiamata,
  shouldInitiateCallOffer,
} from '../../domain/chiamate';
import {
  enqueuePeerTask,
  getActiveSiblingTransport,
  getLocalDeviceId,
  getLocalKey,
  MAX_QUEUED_ICE_CANDIDATES,
  type CallRuntimeContext,
  type PeerSession,
} from './callPorts';
import {
  decodeValidSFrameSecret,
  offerHasCameraVideoSlot,
  parseSiblingWebRtcIceSignal,
  parseSiblingWebRtcOfferOrAnswerSignal,
  resolveRemoteVideoFlags,
  type SiblingWebRtcOfferOrAnswerSignal,
} from './callSignals';
import {
  applyRemoteDualVideoMetadata,
  attachLocalTracksToPeer,
  attachOrReplaceCameraTrackOnPeer,
  attachOrReplaceScreenTrackOnPeer,
  buildLocalVideoSignalFields,
  createPeerSession,
  ensureRecvOnlyTransceiversForOffer,
  flushPendingOutboundIce,
  flushPendingRemoteIce,
  hintPeerVideoCodecFromSdp,
  syncRemoteStreamFromReceivers,
  type PeerTransportCallbacks,
} from './peerMediaTransport';
import {
  downgradePeerToDtlsOnly,
  prepareDerivedPeerEpochMaterial,
  syncActiveModalitaE2ee,
} from './sframeKeyCoordinator';
import type { SiblingCallWebRtcSignalKind } from './siblingCallBridge';
import {
  canonicalSdpDtlsFingerprint,
  compressTextDeflateB64,
  decompressTextDeflateB64,
  verifySdpDtlsFingerprint,
} from './webrtcAdapter';

export type SiblingWebRtcChannel = {
  sendSiblingWebRtcOfferInternal: (
    peer: PeerSession,
    options?: { iceRestart?: boolean },
  ) => Promise<boolean>;
  handleIncomingSiblingWebRtcSignal: (
    fromDeviceId: string,
    signalKind: SiblingCallWebRtcSignalKind,
    payload: unknown,
  ) => Promise<void>;
};

export const createSiblingWebRtcChannel = (
  ctx: CallRuntimeContext,
  transportCallbacks: PeerTransportCallbacks,
): SiblingWebRtcChannel => {
  const sendSiblingWebRtcOfferInternal = async (
    peer: PeerSession,
    options?: { iceRestart?: boolean },
  ): Promise<boolean> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    const transport = getActiveSiblingTransport(ctx);
    if (
      !active ||
      active.scopeKind !== 'contatto' ||
      !peer.isOwnSibling ||
      !peer.deviceId ||
      !transport ||
      !ctx.localEpochSecret ||
      ctx.peers.get(peer.key) !== peer
    ) {
      return false;
    }
    if (peer.pc.getSignalingState() !== 'stable' || peer.makingOffer) {
      peer.pendingLocalRenegotiation = true;
      return false;
    }

    if (!peer.localTracksAttached) {
      await attachLocalTracksToPeer(ctx, peer);
    }
    if (!peer.remoteDescriptionSet) {
      const hasLocalAudio =
        ctx.localStream
          ?.getAudioTracks()
          .some(track => track.readyState !== 'ended') ?? false;
      const hasLocalVideo =
        ctx.localStream
          ?.getVideoTracks()
          .some(track => track.readyState !== 'ended') ?? false;
      ensureRecvOnlyTransceiversForOffer(peer, {
        audio: !hasLocalAudio,
        video: !hasLocalVideo,
      });
    }

    const epochMaterial = await prepareDerivedPeerEpochMaterial(ctx, peer);
    if (!epochMaterial || ctx.peers.get(peer.key) !== peer) return false;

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
      const latestActive = ctx.stateSink.getState().chiamataAttiva;
      if (
        !latestActive ||
        latestActive.scopeKind !== 'contatto' ||
        latestActive.callId !== active.callId ||
        ctx.peers.get(peer.key) !== peer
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
        ...buildLocalVideoSignalFields(ctx, peer),
        audioMuto: latestActive.audioMuto,
        sframeSupported: peer.sframeActive,
      };
      await transport.sendWebRtcSignal(peer.deviceId, 'webrtc.offer', payload);
      flushPendingOutboundIce(
        ctx,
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

  const handleIncomingSiblingWebRtcSignal = async (
    fromDeviceId: string,
    signalKind: SiblingCallWebRtcSignalKind,
    payload: unknown,
  ): Promise<void> => {
    const localDev = getLocalDeviceId(ctx);
    const identity = ctx.deps.getIdentity();
    const localKey = getLocalKey(ctx);
    if (!identity || !localKey || !fromDeviceId || fromDeviceId === localDev) {
      return;
    }
    const siblingKey = chiavePartecipanteChiamata(
      identity.tacitusId,
      fromDeviceId,
    );

    await enqueuePeerTask(ctx, siblingKey, async () => {
      const active = ctx.stateSink.getState().chiamataAttiva;
      if (!active || active.scopeKind !== 'contatto') return;

      if (signalKind === 'webrtc.ice') {
        const parsedIce = parseSiblingWebRtcIceSignal(payload);
        if (!parsedIce || parsedIce.callId !== active.callId) return;
        let peer = ctx.peers.get(siblingKey);
        if (!peer) {
          peer = createPeerSession(ctx, transportCallbacks, {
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
          !ctx.localEpochSecret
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

        let peer = ctx.peers.get(siblingKey);
        if (
          peer?.pinnedDtlsFingerprint &&
          !verifySdpDtlsFingerprint(offerSdp, peer.pinnedDtlsFingerprint)
        ) {
          remoteSecret.fill(0);
          return;
        }
        if (!peer) {
          peer = createPeerSession(ctx, transportCallbacks, {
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
          ctx.stateSink.upsertParticipant({
            chiave: siblingKey,
            tacitusId: identity.tacitusId,
            deviceId: fromDeviceId,
            connesso: false,
          });
        }

        const offerCollision =
          peer.makingOffer || peer.pc.getSignalingState() !== 'stable';
        if (offerCollision) {
          if (shouldInitiateCallOffer(localKey, siblingKey)) {
            remoteSecret.fill(0);
            return;
          }
          const hasLocalCamera =
            ctx.localStream
              ?.getVideoTracks()
              .some(track => track.readyState !== 'ended') ?? false;
          const hasLocalScreen =
            ctx.localScreenStream
              ?.getVideoTracks()
              .some(track => track.readyState !== 'ended') ?? false;
          if (
            hasLocalCamera ||
            hasLocalScreen ||
            peer.pendingLocalRenegotiation
          ) {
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
        if (!epochMaterial || ctx.peers.get(siblingKey) !== peer) return;

        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        syncRemoteStreamFromReceivers(ctx, peer);
        const answerSdp = answer.sdp ?? '';
        hintPeerVideoCodecFromSdp(peer, answerSdp);
        const answerFp = canonicalSdpDtlsFingerprint(answerSdp);
        if (!answerFp) return;

        const latestActive = ctx.stateSink.getState().chiamataAttiva;
        const transport = getActiveSiblingTransport(ctx);
        if (
          !latestActive ||
          latestActive.callId !== parsedOffer.callId ||
          !transport ||
          ctx.peers.get(siblingKey) !== peer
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
          ...buildLocalVideoSignalFields(ctx, peer),
          audioMuto: latestActive.audioMuto,
          sframeSupported: peer.sframeActive,
        };
        await transport
          .sendWebRtcSignal(fromDeviceId, 'webrtc.answer', answerPayload)
          .catch(() => {});
        flushPendingOutboundIce(
          ctx,
          peer,
          'contatto',
          latestActive.scopeId,
          latestActive.callId,
        );
        syncActiveModalitaE2ee(ctx);
        ctx.stateSink.upsertParticipant({
          chiave: siblingKey,
          tacitusId: identity.tacitusId,
          deviceId: fromDeviceId,
          ...resolveRemoteVideoFlags(parsedOffer),
          audioMuto: parsedOffer.audioMuto,
          connesso: peer.pc.getConnectionState() === 'connected',
        });

        if (
          needsFollowUpVideoReneg ||
          needsFollowUpScreenReneg ||
          peer.needsPostRollbackRenegotiation
        ) {
          const wasRollback = peer.needsPostRollbackRenegotiation;
          peer.needsPostRollbackRenegotiation = false;
          let needsReneg = wasRollback;
          const liveVideoTrack = ctx.localStream
            ?.getVideoTracks()
            .find(track => track.readyState !== 'ended');
          if (
            (needsFollowUpVideoReneg || wasRollback) &&
            liveVideoTrack &&
            ctx.localStream
          ) {
            const camReneg = await attachOrReplaceCameraTrackOnPeer(
              ctx,
              peer,
              liveVideoTrack,
              ctx.localStream,
            );
            needsReneg = needsReneg || camReneg || !offerHasVideo;
          }
          const liveScreenTrack = ctx.localScreenStream
            ?.getVideoTracks()
            .find(track => track.readyState !== 'ended');
          if (
            (needsFollowUpScreenReneg || wasRollback) &&
            liveScreenTrack &&
            ctx.localScreenStream
          ) {
            const screenReneg = await attachOrReplaceScreenTrackOnPeer(
              ctx,
              peer,
              liveScreenTrack,
              ctx.localScreenStream,
            );
            needsReneg = needsReneg || screenReneg;
          }
          if (needsReneg) {
            await sendSiblingWebRtcOfferInternal(peer);
          }
        }
        return;
      }

      if (signalKind === 'webrtc.answer') {
        const peer = ctx.peers.get(siblingKey);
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
            downgradePeerToDtlsOnly(ctx, peer);
          } else if (peer.sframe && peer.sframeActive) {
            peer.sframe.setReceiverKey(remoteSecret, parsedAnswer.keyId);
          }
        } finally {
          remoteSecret.fill(0);
        }

        applyRemoteDualVideoMetadata(peer, parsedAnswer);
        hintPeerVideoCodecFromSdp(peer, answerSdp);
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
        peer.remoteDescriptionSet = true;
        syncRemoteStreamFromReceivers(ctx, peer);
        await flushPendingRemoteIce(peer);
        syncActiveModalitaE2ee(ctx);
        ctx.stateSink.upsertParticipant({
          chiave: siblingKey,
          tacitusId: identity.tacitusId,
          deviceId: fromDeviceId,
          ...resolveRemoteVideoFlags(parsedAnswer),
          audioMuto: parsedAnswer.audioMuto,
          connesso: peer.pc.getConnectionState() === 'connected',
        });

        if (peer.pendingLocalRenegotiation) {
          peer.pendingLocalRenegotiation = false;
          await sendSiblingWebRtcOfferInternal(peer);
        }
      }
    });
  };

  return {
    sendSiblingWebRtcOfferInternal,
    handleIncomingSiblingWebRtcSignal,
  };
};

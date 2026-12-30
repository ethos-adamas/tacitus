import {
  chiavePartecipanteChiamata,
  creaCallId,
  motivoFineChiamataLabel,
  type ModalitaE2eeMedia,
  type MotivoFineChiamata,
} from '../../domain/chiamate';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { toBase64Url } from '../encoding/base64Url';
import { pauseAllVoicePlayers } from '../media/voicePlaybackCoordinator';
import { resumeSharedAudioContext } from './callAudioMixer';
import {
  clearIncomingTimeout,
  clearRingTimeout,
  enqueuePeerTask,
  hasOtherOnlineSiblingDevice,
  notifyStreamsChanged,
  ONE_TO_ONE_PEER_QUEUE_KEY,
  peerQueueKey,
  type AcceptedCallFrameInput,
  type CallEndedFrameInput,
  type CallRuntimeContext,
  type IncomingCallFrameInput,
  type PeerSession,
} from './callPorts';
import {
  decodeValidSFrameSecret,
  offerHasCameraVideoSlot,
  parse1to1SessionSignal,
  parseIceSignal,
  resolveRemoteVideoFlags,
  type CallAnswerSignal,
  type CallOfferSignal,
} from './callSignals';
import type { DirectCallMediaNegotiation } from './directCallMediaNegotiation';
import {
  acquireUserMediaWithFallback,
  startLocalSpeakingDetector,
} from './localMediaStreams';
import {
  applyRemoteDualVideoMetadata,
  attachLocalTracksToPeer,
  attachOrReplaceCameraTrackOnPeer,
  attachOrReplaceScreenTrackOnPeer,
  buildLocalVideoSignalFields,
  cleanupActiveCallResources,
  createPeerSession,
  flushPendingOutboundIce,
  flushPendingRemoteIce,
  hintPeerVideoCodecFromSdp,
  stopStreamTracks,
  syncAdaptiveCameraBitrateForPeer,
  type PeerTransportCallbacks,
} from './peerMediaTransport';
import { initLocalSFrame } from './sframeKeyCoordinator';
import {
  canonicalSdpDtlsFingerprint,
  compressTextDeflateB64,
  decompressTextDeflateB64,
  mapMediaErrorMessage,
  verifySdpDtlsFingerprint,
} from './webrtcAdapter';

export type DirectCallFlowCallbacks = {
  terminaChiamata: (reason?: MotivoFineChiamata) => void;
  broadcastSiblingCallState: (
    targetDeviceId?: string,
    endedCall?: {
      callId: string;
      scopeKind: 'contatto' | 'gruppo';
      scopeId: TacitusId | GroupId;
      iniziataIl: number;
    },
  ) => void;
};

export type DirectCallFlow = {
  avviaChiamataContatto: (
    peerId: TacitusId,
    options: { video: boolean },
  ) => Promise<boolean>;
  gestisciChiamataRicevuta: (frame: IncomingCallFrameInput) => void;
  rifiutaChiamataInArrivo: () => void;
  accettaChiamataInArrivo: (options: { video: boolean }) => Promise<boolean>;
  gestisciChiamataAccettata: (frame: AcceptedCallFrameInput) => Promise<void>;
  gestisciChiamataTerminata: (frame: CallEndedFrameInput) => void;
  gestisciContattoOffline: (tacitusId: TacitusId) => void;
};

export const createDirectCallFlow = (
  ctx: CallRuntimeContext,
  transportCallbacks: PeerTransportCallbacks,
  mediaNegotiation: DirectCallMediaNegotiation,
  callbacks: DirectCallFlowCallbacks,
): DirectCallFlow => {
  const avviaChiamataContatto = async (
    peerId: TacitusId,
    options: { video: boolean },
  ): Promise<boolean> => {
    void resumeSharedAudioContext();

    if (ctx.stateSink.getState().chiamataAttiva) {
      ctx.stateSink.setError('Hai già una chiamata attiva.');
      return false;
    }
    const identity = ctx.deps.getIdentity();
    if (!identity) {
      ctx.stateSink.setError('Identità locale non disponibile.');
      return false;
    }
    const relay = ctx.deps.getRelay();
    if (!relay.inviaInvitoChiamata) {
      ctx.stateSink.setError('Segnalazione chiamate non disponibile.');
      return false;
    }

    pauseAllVoicePlayers();

    let stream: MediaStream;
    try {
      stream = await acquireUserMediaWithFallback(
        ctx,
        ctx.selectedAudioDeviceId
          ? { deviceId: { exact: ctx.selectedAudioDeviceId } }
          : true,
        options.video,
        ctx.selectedVideoDeviceId,
      );
    } catch (reason) {
      ctx.stateSink.setError(mapMediaErrorMessage(reason, options.video));
      return false;
    }

    const callId = creaCallId(ctx.deps.generateCallId);
    try {
      ctx.localStream = stream;
      const { secret, keyId } = await initLocalSFrame(ctx);
      let encodedSecret: string;
      let peer: PeerSession;
      let sdp: string;
      let dtlsFingerprint: string;
      try {
        // RC-11: keep inviteSent = false until call.accepted reveals the winning peer.deviceId.
        peer = createPeerSession(ctx, transportCallbacks, {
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
          throw new Error('Impossibile avviare la chiamata sicura. Riprova.');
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
        ...buildLocalVideoSignalFields(ctx, peer, {
          videoLocale: options.video,
          screenShare: false,
        }),
        sframeSupported: peer.sframeActive,
        multiDeviceSupported: true,
      };
      const encryptedBody = await ctx.deps.crypto.encrypt1to1(
        peerId,
        JSON.stringify(signalPayload),
      );

      ctx.stateSink.startCall({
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
        iniziataIl: ctx.clock(),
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
      });

      relay.inviaInvitoChiamata({
        toId: peerId,
        callId,
        video: options.video,
        body: encryptedBody,
      });

      if (options.video) {
        ctx.localCameraClaimedAt = ctx.clock();
      }
      startLocalSpeakingDetector(ctx, stream);
      notifyStreamsChanged(ctx);
      ctx.ringtone.startOutgoing();

      clearRingTimeout(ctx);
      ctx.ringTimeout = setTimeout(() => {
        const current = ctx.stateSink.getState().chiamataAttiva;
        if (current?.callId === callId && current.stato === 'in-uscita') {
          callbacks.terminaChiamata('timeout');
          ctx.stateSink.setError(motivoFineChiamataLabel('timeout'));
        }
      }, ctx.ringTimeoutMs);

      return true;
    } catch (reason) {
      cleanupActiveCallResources(ctx);
      ctx.stateSink.endCall(callId);
      ctx.stateSink.setError(
        reason instanceof Error
          ? reason.message
          : 'Avvio della chiamata non riuscito.',
      );
      return false;
    }
  };

  const gestisciChiamataRicevuta = (frame: IncomingCallFrameInput): void => {
    const state = ctx.stateSink.getState();
    const isBusy =
      state.chiamataAttiva !== undefined ||
      (state.chiamataInArrivo !== undefined &&
        state.chiamataInArrivo.callId !== frame.callId);

    if (isBusy) {
      if (!hasOtherOnlineSiblingDevice(ctx)) {
        try {
          ctx.deps.getRelay().terminaChiamata?.({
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

    ctx.stateSink.setIncomingCall({
      callId: frame.callId,
      fromId: frame.fromId,
      ...(frame.fromDeviceId ? { fromDeviceId: frame.fromDeviceId } : {}),
      video: frame.video,
      body: frame.body,
      ricevutaIl: ctx.clock(),
    });

    ctx.ringtone.startIncoming();
    clearIncomingTimeout(ctx);
    ctx.incomingTimeout = setTimeout(() => {
      const incoming = ctx.stateSink.getState().chiamataInArrivo;
      if (incoming?.callId === frame.callId) {
        ctx.ringtone.stop();
        ctx.earlyIncomingIce.delete(frame.callId);
        ctx.cachedIncomingOffers.delete(frame.callId);
        ctx.stateSink.clearIncomingCall(frame.callId);
      }
    }, ctx.ringTimeoutMs);
  };

  const rifiutaChiamataInArrivo = (): void => {
    const incoming = ctx.stateSink.getState().chiamataInArrivo;
    if (!incoming) return;
    clearIncomingTimeout(ctx);
    ctx.ringtone.stop();
    ctx.earlyIncomingIce.delete(incoming.callId);
    ctx.cachedIncomingOffers.delete(incoming.callId);
    try {
      ctx.deps.getRelay().terminaChiamata?.({
        toId: incoming.fromId,
        ...(incoming.fromDeviceId ? { toDeviceId: incoming.fromDeviceId } : {}),
        callId: incoming.callId,
        reason: 'decline',
      });
    } catch {
      // Ignore offline errors on decline.
    }
    ctx.stateSink.clearIncomingCall(incoming.callId);
  };

  const accettaChiamataInArrivo = async (options: {
    video: boolean;
  }): Promise<boolean> => {
    void resumeSharedAudioContext();

    const incoming = ctx.stateSink.getState().chiamataInArrivo;
    if (!incoming) return false;

    pauseAllVoicePlayers();

    // Acquire microphone/camera BEFORE decrypting incoming.body so permission/device failures
    // never consume the Double Ratchet state and the user can cleanly retry Accept.
    let stream: MediaStream;
    try {
      stream = await acquireUserMediaWithFallback(
        ctx,
        ctx.selectedAudioDeviceId
          ? { deviceId: { exact: ctx.selectedAudioDeviceId } }
          : true,
        options.video,
        ctx.selectedVideoDeviceId,
      );
    } catch (reason) {
      ctx.stateSink.setError(mapMediaErrorMessage(reason, options.video));
      return false;
    }

    if (ctx.stateSink.getState().chiamataInArrivo?.callId !== incoming.callId) {
      stopStreamTracks(stream);
      return false;
    }

    clearIncomingTimeout(ctx);
    ctx.ringtone.stop();

    let offer = ctx.cachedIncomingOffers.get(incoming.callId);
    if (!offer) {
      try {
        const decrypted = await ctx.deps.crypto.decrypt1to1(
          incoming.fromId,
          incoming.body,
          incoming.fromDeviceId,
        );
        const parsed = parse1to1SessionSignal(decrypted, 'call.offer');
        if (parsed) {
          const decompressedSdp = await decompressTextDeflateB64(parsed.sdp);
          offer = { ...parsed, sdp: decompressedSdp };
          ctx.cachedIncomingOffers.set(incoming.callId, offer);
        }
      } catch {
        offer = undefined;
      }
    }

    if (!offer || !verifySdpDtlsFingerprint(offer.sdp, offer.dtlsFingerprint)) {
      stopStreamTracks(stream);
      ctx.earlyIncomingIce.delete(incoming.callId);
      ctx.cachedIncomingOffers.delete(incoming.callId);
      ctx.stateSink.clearIncomingCall(incoming.callId);
      ctx.stateSink.setError(
        'Impronta crittografica della chiamata non valida.',
      );
      try {
        ctx.deps.getRelay().terminaChiamata?.({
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
      ctx.cachedIncomingOffers.delete(incoming.callId);
      ctx.stateSink.clearIncomingCall(incoming.callId);
      ctx.stateSink.setError('Chiave multimediale della chiamata non valida.');
      return false;
    }

    const offerHasVideo = offerHasCameraVideoSlot(offer, offer.sdp);
    const needsFollowUpVideoRenegotiation = options.video && !offerHasVideo;

    try {
      ctx.localStream = stream;
      const { secret, keyId } = await initLocalSFrame(ctx);
      let encodedSecret: string;
      let peer: PeerSession;
      let answerSdp: string;
      let answerFingerprint: string;
      try {
        // RC-5: start callee with inviteSent: false so initial ICE candidates buffer until call.accept is sent.
        peer = createPeerSession(ctx, transportCallbacks, {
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

        applyRemoteDualVideoMetadata(peer, offer);
        hintPeerVideoCodecFromSdp(peer, offer.sdp);
        await peer.pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
        peer.remoteDescriptionSet = true;

        // RC-2: attach audio (and video only if offer had camera video slot) before RFC-3264 createAnswer.
        await attachLocalTracksToPeer(ctx, peer, {
          skipVideo: needsFollowUpVideoRenegotiation,
          skipScreen: true,
        });

        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        answerSdp = answer.sdp ?? '';
        hintPeerVideoCodecFromSdp(peer, answerSdp);
        const computedFp = canonicalSdpDtlsFingerprint(answerSdp);
        if (!computedFp) {
          throw new Error('Impossibile avviare la chiamata sicura. Riprova.');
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
        ...buildLocalVideoSignalFields(ctx, peer, {
          videoLocale: options.video,
          screenShare: false,
        }),
        sframeSupported: peer.sframeActive,
        multiDeviceSupported: true,
      };
      const encryptedAnswer = await ctx.deps.crypto.encrypt1to1(
        incoming.fromId,
        JSON.stringify(answerPayload),
        incoming.fromDeviceId,
      );

      ctx.cachedIncomingOffers.delete(incoming.callId);
      const now = ctx.clock();
      if (options.video) {
        ctx.localCameraClaimedAt = now;
      }
      const remoteFlags = resolveRemoteVideoFlags(offer);
      ctx.stateSink.clearIncomingCall(incoming.callId);
      ctx.stateSink.startCall({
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
            ...remoteFlags,
            audioMuto: false,
            parlando: false,
            connesso: peer.pc.getConnectionState() === 'connected',
          },
        },
        vistaEspansaMobile: false,
      });

      ctx.deps.getRelay().accettaChiamata?.({
        toId: incoming.fromId,
        ...(incoming.fromDeviceId ? { toDeviceId: incoming.fromDeviceId } : {}),
        callId: incoming.callId,
        video: options.video,
        body: encryptedAnswer,
      });

      // RC-5: flush buffered callee ICE candidates now that call.accept & state are live.
      flushPendingOutboundIce(
        ctx,
        peer,
        'contatto',
        incoming.fromId,
        incoming.callId,
      );

      startLocalSpeakingDetector(ctx, stream);
      notifyStreamsChanged(ctx);
      callbacks.broadcastSiblingCallState();

      const bufferedEarlyIce = ctx.earlyIncomingIce.get(incoming.callId) ?? [];
      ctx.earlyIncomingIce.delete(incoming.callId);
      for (const item of bufferedEarlyIce) {
        try {
          const decryptedIce = await ctx.deps.crypto.decrypt1to1(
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
        const localVideoTrack = ctx.localStream.getVideoTracks()[0];
        if (localVideoTrack) {
          await enqueuePeerTask(
            ctx,
            peerQueueKey(ctx, 'contatto', peer.key),
            async () => {
              if (ctx.peers.get(peer.key) !== peer || !ctx.localStream) return;
              const needsReneg = await attachOrReplaceCameraTrackOnPeer(
                ctx,
                peer,
                localVideoTrack,
                ctx.localStream,
              );
              if (needsReneg) {
                await mediaNegotiation.send1to1RenegotiationOfferInternal(peer);
              }
            },
          );
        }
      }

      return true;
    } catch (reason) {
      ctx.cachedIncomingOffers.delete(incoming.callId);
      cleanupActiveCallResources(ctx);
      ctx.stateSink.endCall(incoming.callId);
      ctx.stateSink.setError(
        reason instanceof Error
          ? reason.message
          : 'Accettazione della chiamata non riuscita.',
      );
      return false;
    } finally {
      remoteSFrameKey.fill(0);
    }
  };

  const gestisciChiamataAccettata = async (
    frame: AcceptedCallFrameInput,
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

    const peer =
      ctx.peers.get(chiavePartecipanteChiamata(frame.fromId)) ??
      Array.from(ctx.peers.values()).find(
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
          ctx.deps.getRelay().terminaChiamata?.({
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
    await enqueuePeerTask(ctx, ONE_TO_ONE_PEER_QUEUE_KEY, async () => {
      try {
        clearRingTimeout(ctx);
        ctx.ringtone.stop();

        let answer: CallAnswerSignal | undefined;
        try {
          const decrypted = await ctx.deps.crypto.decrypt1to1(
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

        const currentActive = ctx.stateSink.getState().chiamataAttiva;
        if (
          !currentActive ||
          currentActive.callId !== frame.callId ||
          ctx.peers.get(peer.key) !== peer ||
          peer.remoteDescriptionSet
        ) {
          return;
        }

        if (
          !answer ||
          !verifySdpDtlsFingerprint(answer.sdp, answer.dtlsFingerprint)
        ) {
          callbacks.terminaChiamata('decline');
          ctx.stateSink.setError(
            'Impronta crittografica del contatto non valida.',
          );
          return;
        }

        const remoteKeyBytes = decodeValidSFrameSecret(answer.sframeKey);
        if (!remoteKeyBytes) {
          callbacks.terminaChiamata('decline');
          return;
        }

        try {
          const previousKey = peer.key;
          const nextKey = chiavePartecipanteChiamata(
            frame.fromId,
            frame.fromDeviceId,
          );
          if (nextKey !== previousKey) {
            ctx.peers.delete(previousKey);
            peer.key = nextKey;
            peer.deviceId = frame.fromDeviceId;
            ctx.peers.set(nextKey, peer);
            ctx.stateSink.removeParticipant(previousKey);
            notifyStreamsChanged(ctx);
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

        applyRemoteDualVideoMetadata(peer, answer);
        hintPeerVideoCodecFromSdp(peer, answer.sdp);
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
        peer.remoteDescriptionSet = true;
        await flushPendingRemoteIce(peer);

        const modalitaE2ee: ModalitaE2eeMedia = peer.sframeActive
          ? 'sframe-dtls'
          : 'dtls-verified';
        const remoteFlags = resolveRemoteVideoFlags(answer);

        ctx.stateSink.updateCallState({
          callId: frame.callId,
          stato: 'attiva',
          connessaIl: ctx.clock(),
          modalitaE2ee,
          remoteSupportsMultiDevice: answer.multiDeviceSupported === true,
          ...(frame.fromDeviceId ? { peerDeviceId: frame.fromDeviceId } : {}),
        });
        ctx.stateSink.upsertParticipant({
          chiave: peer.key,
          tacitusId: frame.fromId,
          ...(frame.fromDeviceId ? { deviceId: frame.fromDeviceId } : {}),
          ...remoteFlags,
          connesso: peer.pc.getConnectionState() === 'connected',
        });
        callbacks.broadcastSiblingCallState();

        // RC-11: flush caller ICE candidates ONLY to the winning callee deviceId.
        flushPendingOutboundIce(
          ctx,
          peer,
          'contatto',
          frame.fromId,
          frame.callId,
        );

        // Replay any early media_state frames that arrived before call.accepted settled.
        const queuedMediaStates = peer.pendingEarly1to1MediaStates.splice(0);
        for (const earlyFrame of queuedMediaStates) {
          await mediaNegotiation.process1to1MediaStateInternal(earlyFrame);
        }

        // RC-2: if caller toggled webcam/screen share while ringing, negotiate now that call is stable.
        if (
          peer.needsVideoSyncAfterConnect ||
          peer.needsScreenSyncAfterConnect
        ) {
          const syncCamera = peer.needsVideoSyncAfterConnect;
          const syncScreen = peer.needsScreenSyncAfterConnect;
          peer.needsVideoSyncAfterConnect = false;
          peer.needsScreenSyncAfterConnect = false;
          let needsReneg = false;
          if (syncCamera && ctx.localStream) {
            const liveCameraTrack = ctx.localStream
              .getVideoTracks()
              .find(track => track.readyState !== 'ended');
            if (liveCameraTrack) {
              const cameraReneg = await attachOrReplaceCameraTrackOnPeer(
                ctx,
                peer,
                liveCameraTrack,
                ctx.localStream,
              );
              needsReneg = needsReneg || cameraReneg;
            }
          }
          if (syncScreen && ctx.localScreenStream) {
            const liveScreenTrack = ctx.localScreenStream
              .getVideoTracks()
              .find(track => track.readyState !== 'ended');
            if (liveScreenTrack) {
              const screenReneg = await attachOrReplaceScreenTrackOnPeer(
                ctx,
                peer,
                liveScreenTrack,
                ctx.localScreenStream,
              );
              needsReneg = needsReneg || screenReneg;
            }
          }
          await syncAdaptiveCameraBitrateForPeer(ctx, peer);
          if (needsReneg) {
            await mediaNegotiation.send1to1RenegotiationOfferInternal(peer);
          } else {
            await mediaNegotiation.broadcast1to1MediaState();
          }
        }
      } finally {
        peer.acceptInProgress = false;
      }
    });
  };

  const gestisciChiamataTerminata = (frame: CallEndedFrameInput): void => {
    const state = ctx.stateSink.getState();
    if (state.chiamataInArrivo?.callId === frame.callId) {
      clearIncomingTimeout(ctx);
      ctx.ringtone.stop();
      ctx.earlyIncomingIce.delete(frame.callId);
      ctx.cachedIncomingOffers.delete(frame.callId);
      ctx.stateSink.clearIncomingCall(frame.callId);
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

    callbacks.broadcastSiblingCallState(undefined, {
      callId: active.callId,
      scopeKind: active.scopeKind,
      scopeId: active.scopeId,
      iniziataIl: active.iniziataIl,
    });
    cleanupActiveCallResources(ctx);
    ctx.stateSink.endCall(frame.callId);

    if (frame.reason !== 'hangup') {
      ctx.stateSink.setError(motivoFineChiamataLabel(frame.reason));
    }
  };

  const gestisciContattoOffline = (tacitusId: TacitusId): void => {
    const state = ctx.stateSink.getState();
    const incoming = state.chiamataInArrivo;
    if (incoming?.fromId === tacitusId) {
      clearIncomingTimeout(ctx);
      ctx.ringtone.stop();
      ctx.earlyIncomingIce.delete(incoming.callId);
      ctx.cachedIncomingOffers.delete(incoming.callId);
      ctx.stateSink.clearIncomingCall(incoming.callId);
    }

    const active = state.chiamataAttiva;
    if (active?.scopeKind === 'contatto' && active.scopeId === tacitusId) {
      callbacks.broadcastSiblingCallState(undefined, {
        callId: active.callId,
        scopeKind: active.scopeKind,
        scopeId: active.scopeId,
        iniziataIl: active.iniziataIl,
      });
      cleanupActiveCallResources(ctx);
      ctx.stateSink.endCall(active.callId);
      ctx.stateSink.setError('Chiamata terminata: contatto disconnesso.');
    }
  };

  return {
    avviaChiamataContatto,
    gestisciChiamataRicevuta,
    rifiutaChiamataInArrivo,
    accettaChiamataInArrivo,
    gestisciChiamataAccettata,
    gestisciChiamataTerminata,
    gestisciContattoOffline,
  };
};

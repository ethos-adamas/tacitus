import {
  chiavePartecipanteChiamata,
  shouldInitiateCallOffer,
  type PartecipanteGruppoOnlineChiamata,
} from '../../domain/chiamate';
import type { GroupId } from '../../domain/gruppi';
import {
  clearPendingGroupPeerEntry,
  enqueuePeerTask,
  getLocalKey,
  GROUP_HANDSHAKE_WATCHDOG_MS,
  GROUP_IMPOLITE_OFFER_WATCHDOG_MS,
  GROUP_PEER_RETRY_DELAYS_MS,
  MAX_GROUP_HANDSHAKE_WATCHDOG_ATTEMPTS,
  MAX_GROUP_PEER_RETRY_ATTEMPTS,
  requestPairwiseRepairRateLimited,
  type CallRuntimeContext,
  type PeerSession,
  type PendingGroupPeerEntry,
} from './callPorts';
import {
  attachLocalTracksToPeer,
  buildLocalVideoSignalFields,
  clearPeerHandshakeWatchdog,
  closePeerSession,
  createPeerSession,
  ensureRecvOnlyTransceiversForOffer,
  flushPendingOutboundIce,
  hintPeerVideoCodecFromSdp,
  sendGroupSignalEncrypted,
  syncAdaptiveCameraBitrateAllPeers,
  syncAdaptiveCameraBitrateForPeer,
  type PeerTransportCallbacks,
} from './peerMediaTransport';
import {
  rollbackLocalOfferSafely,
  schedulePeerRenegotiationWatchdog,
} from './peerOfferRecovery';
import {
  prepareGroupPeerEpochMaterial,
  syncActiveModalitaE2ee,
} from './sframeKeyCoordinator';
import {
  canonicalSdpDtlsFingerprint,
  compressTextDeflateB64,
} from './webrtcAdapter';

export type GroupPeerConnector = {
  initiateGroupOfferToPeerInternal: (
    groupId: GroupId,
    peer: PeerSession,
    options?: { iceRestart?: boolean; allowRetryHaveLocalOffer?: boolean },
  ) => Promise<boolean>;
  scheduleGroupHandshakeWatchdog: (groupId: GroupId, peer: PeerSession) => void;
  retryPendingGroupPeer: (remoteKey: string) => Promise<void>;
  ensureGroupPeerConnection: (
    groupId: GroupId,
    participant: PartecipanteGruppoOnlineChiamata,
    previousRetryAttempts?: number,
  ) => Promise<boolean>;
};

export const createGroupPeerConnector = (
  ctx: CallRuntimeContext,
  transportCallbacks: PeerTransportCallbacks,
): GroupPeerConnector => {
  const initiateGroupOfferToPeerInternal = async (
    groupId: GroupId,
    peer: PeerSession,
    options?: { iceRestart?: boolean; allowRetryHaveLocalOffer?: boolean },
  ): Promise<boolean> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== groupId ||
      !ctx.localEpochSecret ||
      ctx.peers.get(peer.key) !== peer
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
      await attachLocalTracksToPeer(ctx, peer);
    }
    await syncAdaptiveCameraBitrateForPeer(ctx, peer);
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
        video: !active.videoLocale && !hasLocalVideo,
      });
    }

    // RC-7: install per-peer sender key BEFORE setLocalDescription so no early frames leak/drop.
    const epochMaterial = await prepareGroupPeerEpochMaterial(
      ctx,
      groupId,
      peer,
    );
    if (!epochMaterial || ctx.peers.get(peer.key) !== peer) return false;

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
      const dtlsFingerprint = canonicalSdpDtlsFingerprint(sdp);
      if (!dtlsFingerprint) {
        throw new Error('Impossibile avviare la chiamata sicura. Riprova.');
      }
      const latestActive = ctx.stateSink.getState().chiamataAttiva;
      if (
        !latestActive ||
        latestActive.scopeKind !== 'gruppo' ||
        latestActive.scopeId !== groupId ||
        ctx.peers.get(peer.key) !== peer
      ) {
        await rollbackIfNeeded();
        return false;
      }
      const compressedSdp = await compressTextDeflateB64(sdp);
      peer.lastLocalOfferSeq += 1;
      await sendGroupSignalEncrypted(
        ctx,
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
          ...buildLocalVideoSignalFields(ctx, peer),
          audioMuto: latestActive.audioMuto,
          sframeSupported: peer.sframeActive,
          offerSeq: peer.lastLocalOfferSeq,
        },
      );
      flushPendingOutboundIce(
        ctx,
        peer,
        'gruppo',
        groupId,
        latestActive.callId,
      );
      if (peer.remoteDescriptionSet) {
        schedulePeerRenegotiationWatchdog(ctx, peer, 'gruppo', () =>
          initiateGroupOfferToPeerInternal(groupId, peer),
        );
      }
      return true;
    } catch (reason) {
      await rollbackIfNeeded();
      throw reason;
    } finally {
      peer.makingOffer = false;
    }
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
    clearPendingGroupPeerEntry(ctx, remoteKey);
    requestPairwiseRepairRateLimited(
      ctx,
      groupId,
      participant.tacitusId,
      participant.deviceId,
    );
    if (previousAttempts >= MAX_GROUP_PEER_RETRY_ATTEMPTS) return;

    const delay =
      GROUP_PEER_RETRY_DELAYS_MS[previousAttempts] ??
      GROUP_PEER_RETRY_DELAYS_MS[GROUP_PEER_RETRY_DELAYS_MS.length - 1];
    const generation = ctx.callGeneration;
    const entry: PendingGroupPeerEntry = {
      groupId,
      participant,
      attempts: previousAttempts + 1,
    };
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (generation !== ctx.callGeneration) return;
      void retryPendingGroupPeer(remoteKey);
    }, delay);
    ctx.pendingGroupPeers.set(remoteKey, entry);
  };

  const retryPendingGroupPeer = async (remoteKey: string): Promise<void> => {
    const entry = ctx.pendingGroupPeers.get(remoteKey);
    if (!entry) return;
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== entry.groupId
    ) {
      clearPendingGroupPeerEntry(ctx, remoteKey);
      return;
    }
    if (ctx.peers.has(remoteKey)) {
      clearPendingGroupPeerEntry(ctx, remoteKey);
      return;
    }
    const { groupId, participant, attempts } = entry;
    ctx.pendingGroupPeers.delete(remoteKey);
    const connected = await ensureGroupPeerConnection(
      groupId,
      participant,
      attempts,
    );
    if (connected) {
      clearPendingGroupPeerEntry(ctx, remoteKey);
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
    const localKey = getLocalKey(ctx);
    if (!localKey) return;
    clearPeerHandshakeWatchdog(peer);
    const isImpolite = shouldInitiateCallOffer(localKey, peer.key);
    const delayMs = isImpolite
      ? GROUP_IMPOLITE_OFFER_WATCHDOG_MS
      : GROUP_HANDSHAKE_WATCHDOG_MS;
    const generation = ctx.callGeneration;

    peer.handshakeWatchdogTimer = setTimeout(() => {
      peer.handshakeWatchdogTimer = undefined;
      if (
        generation !== ctx.callGeneration ||
        ctx.peers.get(peer.key) !== peer
      ) {
        return;
      }
      if (peer.remoteDescriptionSet) return;
      const active = ctx.stateSink.getState().chiamataAttiva;
      if (
        !active ||
        active.scopeKind !== 'gruppo' ||
        active.scopeId !== groupId
      ) {
        return;
      }
      peer.handshakeWatchdogAttempts += 1;
      void enqueuePeerTask(ctx, peer.key, async () => {
        if (
          generation !== ctx.callGeneration ||
          ctx.peers.get(peer.key) !== peer ||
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
          generation === ctx.callGeneration &&
          ctx.peers.get(peer.key) === peer &&
          !peer.remoteDescriptionSet
        ) {
          scheduleGroupHandshakeWatchdog(groupId, peer);
        }
      }).catch(() => {
        if (
          generation === ctx.callGeneration &&
          ctx.peers.get(peer.key) === peer &&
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
    const localKey = getLocalKey(ctx);
    const active = ctx.stateSink.getState().chiamataAttiva;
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

    const existing = ctx.peers.get(remoteKey);
    if (existing) {
      clearPendingGroupPeerEntry(ctx, remoteKey);
      if (
        !existing.remoteDualVideoSupported &&
        !active.partecipanti[remoteKey]?.condivisioneSchermo
      ) {
        ctx.stateSink.upsertParticipant({
          chiave: remoteKey,
          tacitusId: participant.tacitusId,
          ...(participant.deviceId ? { deviceId: participant.deviceId } : {}),
          video: participant.video,
        });
      }
      return false;
    }

    const willInitiateOffer = shouldInitiateCallOffer(localKey, remoteKey);
    const peer = createPeerSession(ctx, transportCallbacks, {
      tacitusId: participant.tacitusId,
      deviceId: participant.deviceId,
      scopeKind: 'gruppo',
      scopeId: groupId,
      callId: active.callId,
      inviteSent: false,
      deferLocalTracks: !willInitiateOffer,
      skipPendingMediaKeyFlush: true,
    });
    syncActiveModalitaE2ee(ctx);
    void syncAdaptiveCameraBitrateAllPeers(ctx);

    ctx.stateSink.upsertParticipant({
      chiave: remoteKey,
      tacitusId: participant.tacitusId,
      ...(participant.deviceId ? { deviceId: participant.deviceId } : {}),
      video: participant.video,
      audioMuto: false,
      parlando: false,
      connesso: false,
    });

    if (willInitiateOffer) {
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
        video: !active.videoLocale && !hasLocalVideo,
      });
      try {
        await enqueuePeerTask(ctx, remoteKey, async () => {
          if (ctx.peers.get(remoteKey) !== peer) return;
          await initiateGroupOfferToPeerInternal(groupId, peer);
        });
        clearPendingGroupPeerEntry(ctx, remoteKey);
        scheduleGroupHandshakeWatchdog(groupId, peer);
        return true;
      } catch {
        // RC-3: never leave a poisoned have-local-offer peer; clean up, request pairwise repair & retry.
        if (ctx.peers.get(remoteKey) === peer) {
          closePeerSession(peer);
          ctx.peers.delete(remoteKey);
          syncActiveModalitaE2ee(ctx);
          void syncAdaptiveCameraBitrateAllPeers(ctx);
        }
        schedulePendingGroupPeerRetry(
          groupId,
          participant,
          previousRetryAttempts,
        );
        return false;
      }
    }

    await prepareGroupPeerEpochMaterial(ctx, groupId, peer);
    clearPendingGroupPeerEntry(ctx, remoteKey);
    scheduleGroupHandshakeWatchdog(groupId, peer);
    return true;
  };

  return {
    initiateGroupOfferToPeerInternal,
    scheduleGroupHandshakeWatchdog,
    retryPendingGroupPeer,
    ensureGroupPeerConnection,
  };
};

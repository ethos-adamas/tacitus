import {
  enqueuePeerTask,
  MAX_RENEGOTIATION_WATCHDOG_ATTEMPTS,
  peerQueueKey,
  RENEGOTIATION_WATCHDOG_MS,
  type CallRuntimeContext,
  type PeerSession,
} from './callPorts';
import {
  attachOrReplaceCameraTrackOnPeer,
  attachOrReplaceScreenTrackOnPeer,
  cleanupOrphanedScreenTransceiverAfterRollback,
} from './peerTrackBindings';

export const markPostRollbackRenegotiationIfNeeded = (
  ctx: CallRuntimeContext,
  peer: PeerSession,
): void => {
  const hasLocalCamera =
    ctx.localStream
      ?.getVideoTracks()
      .some(track => track.readyState !== 'ended') ?? false;
  const hasLocalScreen =
    ctx.localScreenStream
      ?.getVideoTracks()
      .some(track => track.readyState !== 'ended') ?? false;
  if (hasLocalCamera || hasLocalScreen || peer.pendingLocalRenegotiation) {
    peer.needsPostRollbackRenegotiation = true;
  }
};

export const reattachLiveVideoTracksOnPeer = async (
  ctx: CallRuntimeContext,
  peer: PeerSession,
  options: {
    camera?: boolean;
    screen?: boolean;
    forceCameraReneg?: boolean;
  },
): Promise<boolean> => {
  let needsReneg = false;
  if (options.camera && ctx.localStream) {
    const liveCameraTrack = ctx.localStream
      .getVideoTracks()
      .find(track => track.readyState !== 'ended');
    if (liveCameraTrack) {
      const camReneg = await attachOrReplaceCameraTrackOnPeer(
        ctx,
        peer,
        liveCameraTrack,
        ctx.localStream,
      );
      needsReneg = needsReneg || camReneg || options.forceCameraReneg === true;
    }
  }
  if (options.screen && ctx.localScreenStream) {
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
  return needsReneg;
};

export const clearPeerRenegotiationWatchdog = (peer: PeerSession): void => {
  if (peer.renegotiationWatchdogTimer !== undefined) {
    clearTimeout(peer.renegotiationWatchdogTimer);
    peer.renegotiationWatchdogTimer = undefined;
  }
};

export const rollbackLocalOfferSafely = async (
  ctx: CallRuntimeContext,
  peer: PeerSession,
  options?: { resetInitialLocalTracks?: boolean },
): Promise<void> => {
  clearPeerRenegotiationWatchdog(peer);
  if (peer.pc.getSignalingState() === 'have-local-offer') {
    try {
      await peer.pc.setLocalDescription({ type: 'rollback' });
      if (options?.resetInitialLocalTracks && !peer.remoteDescriptionSet) {
        peer.localTracksAttached = false;
      }
    } catch {
      // Guard compatibility if rollback is unsupported by a peer connection shim.
    }
  }
  cleanupOrphanedScreenTransceiverAfterRollback(ctx, peer);
};

export const schedulePeerRenegotiationWatchdog = (
  ctx: CallRuntimeContext,
  peer: PeerSession,
  scopeKind: 'contatto' | 'gruppo',
  reoffer: () => Promise<boolean>,
): void => {
  if (
    !peer.remoteDescriptionSet ||
    peer.renegotiationWatchdogAttempts >= MAX_RENEGOTIATION_WATCHDOG_ATTEMPTS
  ) {
    return;
  }
  clearPeerRenegotiationWatchdog(peer);
  const generation = ctx.callGeneration;
  const expectedOfferSeq = peer.lastLocalOfferSeq;
  peer.renegotiationWatchdogTimer = setTimeout(() => {
    peer.renegotiationWatchdogTimer = undefined;
    if (
      generation !== ctx.callGeneration ||
      ctx.peers.get(peer.key) !== peer ||
      !peer.remoteDescriptionSet ||
      peer.lastLocalOfferSeq !== expectedOfferSeq ||
      peer.pc.getSignalingState() !== 'have-local-offer'
    ) {
      return;
    }
    peer.renegotiationWatchdogAttempts += 1;
    void enqueuePeerTask(
      ctx,
      peerQueueKey(ctx, scopeKind, peer.key),
      async () => {
        if (
          generation !== ctx.callGeneration ||
          ctx.peers.get(peer.key) !== peer ||
          !peer.remoteDescriptionSet ||
          peer.makingOffer ||
          peer.lastLocalOfferSeq !== expectedOfferSeq ||
          peer.pc.getSignalingState() !== 'have-local-offer'
        ) {
          return;
        }
        await rollbackLocalOfferSafely(ctx, peer);
        if (peer.pc.getSignalingState() === 'stable') {
          await reoffer();
        }
      },
    ).catch(() => {});
  }, RENEGOTIATION_WATCHDOG_MS);
};

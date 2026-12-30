import type { GroupId } from '../../domain/gruppi';
import {
  enqueueMediaToggleOp,
  enqueuePeerTask,
  KEYFRAME_REOPEN_DELAY_MS,
  notifyStreamsChanged,
  peerQueueKey,
  type CallRuntimeContext,
  type PeerSession,
} from './callPorts';
import { extractErrorName, isRecord } from './callSignals';
import { isMobileCallDevice, syncVideoCapture } from './callVideoProfile';
import {
  attachOrReplaceCameraTrackOnPeer,
  attachOrReplaceScreenTrackOnPeer,
  clearActiveScreenTrack,
  clearCameraTrackOnPeer,
  clearScreenTrackOnPeer,
  createEmptyMediaStream,
  stopStreamTracks,
  syncAdaptiveCameraBitrateAllPeers,
  syncAdaptiveCameraBitrateForPeer,
} from './peerMediaTransport';
import {
  mapDisplayMediaErrorMessage,
  mapMediaErrorMessage,
  selectedCameraFacingMode,
  type AvailableMediaDevices,
} from './webrtcAdapter';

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

const buildSoftVideoConstraints = (): MediaTrackConstraints => ({
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30 },
  ...(isMobileCallDevice() ? { facingMode: { ideal: 'user' } } : {}),
});

const hasExactDeviceId = (
  constraint: boolean | MediaTrackConstraints,
): boolean => {
  if (typeof constraint !== 'object' || constraint === null) return false;
  const devId = constraint.deviceId;
  return isRecord(devId) && typeof devId.exact === 'string';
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

export const acquireUserMediaWithFallback = async (
  ctx: CallRuntimeContext,
  audioConstraint: boolean | MediaTrackConstraints,
  videoRequested: boolean,
  videoDeviceId?: string,
): Promise<MediaStream> => {
  const tryVideoLadder = async (
    audio: boolean | MediaTrackConstraints,
  ): Promise<MediaStream> => {
    if (!videoRequested) {
      return ctx.webrtc.getUserMedia({ audio, video: false });
    }
    const facingMode = selectedCameraFacingMode(videoDeviceId);
    if (facingMode) {
      // Never fall back to the opposite side after an explicit selection.
      return ctx.webrtc.getUserMedia({
        audio,
        video: {
          ...buildSoftVideoConstraints(),
          facingMode: { exact: facingMode },
        },
      });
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
        return await ctx.webrtc.getUserMedia({ audio, video: step });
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

export const startLocalSpeakingDetector = (
  ctx: CallRuntimeContext,
  stream: MediaStream,
): void => {
  ctx.stopLocalSpeakingMonitor?.();
  ctx.stopLocalSpeakingMonitor = undefined;
  if (stream.getAudioTracks().length === 0) return;
  ctx.stopLocalSpeakingMonitor = ctx.webrtc.createSpeakingMonitor(
    stream,
    speaking => {
      const active = ctx.stateSink.getState().chiamataAttiva;
      if (!active) return;
      const effectiveSpeaking = active.audioMuto ? false : speaking;
      if (active.parlandoLocale !== effectiveSpeaking) {
        ctx.stateSink.updateLocalMedia({ parlandoLocale: effectiveSpeaking });
      }
    },
  );
};

export type LocalMediaCallbacks = {
  send1to1RenegotiationOffer: (peer: PeerSession) => Promise<boolean>;
  broadcast1to1MediaState: (
    excludePeerKeys?: ReadonlySet<string>,
  ) => Promise<void>;
  sendSiblingWebRtcOffer: (peer: PeerSession) => Promise<boolean>;
  broadcastSiblingCallState: () => void;
  sendSiblingCameraClaim: (
    source: 'camera' | 'screen',
    claimedAt: number,
  ) => void;
  initiateGroupOfferToPeer: (
    groupId: GroupId,
    peer: PeerSession,
  ) => Promise<boolean>;
  broadcastGroupMediaState: (groupId: GroupId) => Promise<void>;
};

export type LocalMediaStreamsController = {
  disableLocalCameraOnAllPeers: () => Promise<void>;
  disableLocalScreenShareOnAllPeers: () => Promise<void>;
  alternaMicrofono: () => Promise<void>;
  alternaWebcam: () => Promise<void>;
  supportsDisplayMedia: () => boolean;
  alternaCondivisioneSchermo: () => Promise<void>;
  cambiaDispositivoAudio: (deviceId: string) => Promise<void>;
  cambiaDispositivoVideo: (deviceId: string) => Promise<void>;
  elencaDispositivi: () => Promise<AvailableMediaDevices>;
};

export const createLocalMediaStreams = (
  ctx: CallRuntimeContext,
  callbacks: LocalMediaCallbacks,
): LocalMediaStreamsController => {
  const broadcastAfterMediaChange = async (
    excludePeerKeys?: ReadonlySet<string>,
  ): Promise<void> => {
    const latestActive = ctx.stateSink.getState().chiamataAttiva;
    if (!latestActive) return;

    if (latestActive.scopeKind === 'contatto') {
      await callbacks.broadcast1to1MediaState(excludePeerKeys);
    } else {
      const groupId = latestActive.scopeId as GroupId;
      const anyLocalVideo =
        latestActive.videoLocale ||
        Boolean(latestActive.condivisioneSchermoLocale);
      try {
        ctx.deps.getRelay().entraChiamataGruppo?.(groupId, anyLocalVideo);
      } catch {
        // Ignore offline update error.
      }
      await callbacks.broadcastGroupMediaState(groupId);
    }
    callbacks.broadcastSiblingCallState();
  };

  const scheduleDelayedPeerKeyFrame = (
    peer: PeerSession,
    generation: number,
  ): void => {
    if (peer.keyFrameTimer !== undefined) {
      clearTimeout(peer.keyFrameTimer);
      peer.keyFrameTimer = undefined;
    }
    peer.keyFrameTimer = setTimeout(() => {
      peer.keyFrameTimer = undefined;
      if (
        generation !== ctx.callGeneration ||
        ctx.peers.get(peer.key) !== peer
      ) {
        return;
      }
      peer.sframe?.requestKeyFrame?.();
    }, KEYFRAME_REOPEN_DELAY_MS);
  };

  const attachNewVideoRoleToAllPeers = async (
    role: 'camera' | 'screen',
    track: MediaStreamTrack,
    stream: MediaStream,
  ): Promise<void> => {
    const startGeneration = ctx.callGeneration;
    await syncVideoCapture(ctx);
    if (startGeneration !== ctx.callGeneration) return;
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (!active) return;

    if (active.scopeKind === 'contatto' && active.stato === 'in-uscita') {
      const peer = ctx.peers.values().next().value;
      if (peer) {
        if (role === 'screen') {
          peer.needsScreenSyncAfterConnect = true;
        } else {
          peer.needsVideoSyncAfterConnect = true;
        }
      }
      return;
    }

    const renegotiatedPeers = new Set<string>();
    for (const peer of Array.from(ctx.peers.values())) {
      try {
        await enqueuePeerTask(
          ctx,
          peerQueueKey(ctx, active.scopeKind, peer.key),
          async generation => {
            if (ctx.peers.get(peer.key) !== peer) return;
            if (role === 'camera' && !ctx.localStream) return;
            if (role === 'screen' && !ctx.localScreenStream) return;
            // Polite group peers that haven't received an initial offer yet will attach local streams on offer.
            if (
              active.scopeKind === 'gruppo' &&
              !peer.localTracksAttached &&
              !peer.remoteDescriptionSet
            ) {
              return;
            }
            const needsRenegotiation =
              role === 'screen'
                ? await attachOrReplaceScreenTrackOnPeer(
                    ctx,
                    peer,
                    track,
                    stream,
                  )
                : await attachOrReplaceCameraTrackOnPeer(
                    ctx,
                    peer,
                    track,
                    stream,
                  );
            await syncAdaptiveCameraBitrateForPeer(ctx, peer);
            if (needsRenegotiation) {
              if (active.scopeKind === 'contatto') {
                const sent = peer.isOwnSibling
                  ? await callbacks.sendSiblingWebRtcOffer(peer)
                  : await callbacks.send1to1RenegotiationOffer(peer);
                if (sent) {
                  renegotiatedPeers.add(peer.key);
                }
              } else {
                await callbacks.initiateGroupOfferToPeer(
                  active.scopeId as GroupId,
                  peer,
                );
              }
            } else {
              // Reuse path (replaceTrack): force immediate + delayed keyframes so static screen reopens paint immediately.
              peer.sframe?.requestKeyFrame?.();
              scheduleDelayedPeerKeyFrame(peer, generation);
            }
          },
        );
      } catch {
        // Isolate 1 unreachable/closed peer so the remaining N-1 peers still receive media.
      }
    }

    await broadcastAfterMediaChange(renegotiatedPeers);
  };

  const disableLocalCameraOnAllPeers = async (): Promise<void> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (!active || !ctx.localStream) return;

    ctx.localCameraClaimedAt = 0;
    for (const track of ctx.localStream.getVideoTracks()) {
      ctx.localStream.removeTrack(track);
      try {
        track.stop();
      } catch {
        // Ignore already-stopped camera tracks.
      }
    }

    for (const peer of Array.from(ctx.peers.values())) {
      try {
        await enqueuePeerTask(
          ctx,
          peerQueueKey(ctx, active.scopeKind, peer.key),
          async () => {
            if (ctx.peers.get(peer.key) !== peer) return;
            await clearCameraTrackOnPeer(peer);
          },
        );
      } catch {
        // Isolate per-peer camera track removal failure.
      }
    }

    ctx.stateSink.updateLocalMedia({ videoLocale: false });
    await syncVideoCapture(ctx);
    await syncAdaptiveCameraBitrateAllPeers(ctx);
    notifyStreamsChanged(ctx);
    callbacks.broadcastSiblingCallState();

    const latestActive = ctx.stateSink.getState().chiamataAttiva;
    if (!latestActive) return;

    if (
      latestActive.scopeKind === 'contatto' &&
      latestActive.stato === 'in-uscita'
    ) {
      const peer = ctx.peers.values().next().value;
      if (peer) peer.needsVideoSyncAfterConnect = true;
      return;
    }
    await broadcastAfterMediaChange();
  };

  const disableLocalScreenShareOnAllPeers = async (): Promise<void> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (!active) return;

    ctx.localScreenClaimedAt = 0;
    clearActiveScreenTrack(ctx);

    for (const peer of Array.from(ctx.peers.values())) {
      try {
        await enqueuePeerTask(
          ctx,
          peerQueueKey(ctx, active.scopeKind, peer.key),
          async () => {
            if (ctx.peers.get(peer.key) !== peer) return;
            await clearScreenTrackOnPeer(peer);
          },
        );
      } catch {
        // Isolate per-peer screen track removal failure.
      }
    }

    ctx.stateSink.updateLocalMedia({ condivisioneSchermoLocale: false });
    await syncVideoCapture(ctx);
    await syncAdaptiveCameraBitrateAllPeers(ctx);
    notifyStreamsChanged(ctx);
    callbacks.broadcastSiblingCallState();

    const latestActive = ctx.stateSink.getState().chiamataAttiva;
    if (!latestActive) return;

    if (
      latestActive.scopeKind === 'contatto' &&
      latestActive.stato === 'in-uscita'
    ) {
      const peer = ctx.peers.values().next().value;
      if (peer) peer.needsScreenSyncAfterConnect = true;
      return;
    }
    await broadcastAfterMediaChange();
  };

  const alternaMicrofono = async (): Promise<void> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (!active) return;
    const nextMuted = !active.audioMuto;
    if (ctx.localStream) {
      for (const track of ctx.localStream.getAudioTracks()) {
        track.enabled = !nextMuted;
      }
    }
    ctx.stateSink.updateLocalMedia({
      audioMuto: nextMuted,
      ...(nextMuted ? { parlandoLocale: false } : {}),
    });

    if (active.scopeKind === 'contatto') {
      await callbacks.broadcast1to1MediaState();
    } else {
      await callbacks.broadcastGroupMediaState(active.scopeId as GroupId);
    }
  };

  const alternaWebcam = async (): Promise<void> => {
    await enqueueMediaToggleOp(ctx, async generation => {
      const active = ctx.stateSink.getState().chiamataAttiva;
      if (!active || !ctx.localStream || generation !== ctx.callGeneration) {
        return;
      }

      if (active.videoLocale) {
        await disableLocalCameraOnAllPeers();
        return;
      }

      let videoStream: MediaStream;
      try {
        videoStream = await acquireUserMediaWithFallback(
          ctx,
          false,
          true,
          ctx.selectedVideoDeviceId,
        );
      } catch (reason) {
        ctx.stateSink.setError(mapMediaErrorMessage(reason, true));
        return;
      }

      if (generation !== ctx.callGeneration || !ctx.localStream) {
        stopStreamTracks(videoStream);
        return;
      }

      const videoTrack = videoStream.getVideoTracks()[0];
      if (!videoTrack) {
        stopStreamTracks(videoStream);
        ctx.stateSink.setError('Nessuna fotocamera disponibile.');
        return;
      }

      for (const existingVideo of ctx.localStream.getVideoTracks()) {
        ctx.localStream.removeTrack(existingVideo);
        try {
          existingVideo.stop();
        } catch {
          // Ignore already-stopped camera tracks.
        }
      }

      const claimedAt = ctx.clock();
      ctx.localCameraClaimedAt = claimedAt;
      ctx.localStream.addTrack(videoTrack);
      ctx.stateSink.updateLocalMedia({ videoLocale: true });
      notifyStreamsChanged(ctx);
      callbacks.sendSiblingCameraClaim('camera', claimedAt);

      await attachNewVideoRoleToAllPeers('camera', videoTrack, ctx.localStream);
    });
  };

  const supportsDisplayMedia = (): boolean => {
    if (ctx.webrtc.supportsDisplayMedia) {
      return ctx.webrtc.supportsDisplayMedia();
    }
    return typeof ctx.webrtc.getDisplayMedia === 'function';
  };

  const alternaCondivisioneSchermo = async (): Promise<void> => {
    if (ctx.screenSharePickerPending) {
      return;
    }
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (!active || !ctx.localStream) {
      return;
    }

    if (active.condivisioneSchermoLocale === true || ctx.activeScreenTrack) {
      await enqueueMediaToggleOp(ctx, async generation => {
        const current = ctx.stateSink.getState().chiamataAttiva;
        if (!current || generation !== ctx.callGeneration) {
          return;
        }
        if (
          current.condivisioneSchermoLocale === true ||
          ctx.activeScreenTrack
        ) {
          await disableLocalScreenShareOnAllPeers();
        }
      });
      return;
    }

    if (!supportsDisplayMedia() || !ctx.webrtc.getDisplayMedia) {
      ctx.stateSink.setError(
        'Condivisione schermo non supportata in questo browser.',
      );
      return;
    }

    // Call getDisplayMedia synchronously in the user click turn (BEFORE enqueueMediaToggleOp)
    // so Safari/WebKit and Firefox preserve transient user activation.
    const startGeneration = ctx.callGeneration;
    ctx.screenSharePickerPending = true;
    let displayStream: MediaStream;
    try {
      displayStream = await ctx.webrtc.getDisplayMedia({
        video: { frameRate: { ideal: 30 } },
        audio: false,
      });
    } catch (reason) {
      if (startGeneration === ctx.callGeneration) {
        ctx.stateSink.setError(mapDisplayMediaErrorMessage(reason));
      }
      return;
    } finally {
      if (startGeneration === ctx.callGeneration) {
        ctx.screenSharePickerPending = false;
      }
    }

    if (startGeneration !== ctx.callGeneration || !ctx.localStream) {
      stopStreamTracks(displayStream);
      return;
    }

    await enqueueMediaToggleOp(ctx, async generation => {
      const latestActive = ctx.stateSink.getState().chiamataAttiva;
      if (
        generation !== startGeneration ||
        generation !== ctx.callGeneration ||
        !latestActive ||
        !ctx.localStream ||
        latestActive.condivisioneSchermoLocale === true ||
        ctx.activeScreenTrack
      ) {
        stopStreamTracks(displayStream);
        return;
      }

      const screenTrack = displayStream.getVideoTracks()[0];
      if (!screenTrack) {
        stopStreamTracks(displayStream);
        ctx.stateSink.setError(
          'Nessuno schermo o finestra disponibile per la condivisione.',
        );
        return;
      }

      try {
        screenTrack.contentHint = 'detail';
      } catch {
        // Ignore read-only contentHint shims.
      }

      clearActiveScreenTrack(ctx);
      const screenStream = createEmptyMediaStream();
      screenStream.addTrack(screenTrack);
      ctx.localScreenStream = screenStream;
      ctx.activeScreenTrack = screenTrack;
      try {
        screenTrack.onended = () => {
          void enqueueMediaToggleOp(ctx, async innerGeneration => {
            if (
              innerGeneration !== ctx.callGeneration ||
              ctx.activeScreenTrack !== screenTrack
            ) {
              return;
            }
            await disableLocalScreenShareOnAllPeers();
          });
        };
      } catch {
        // Ignore read-only onended shims.
      }

      const claimedAt = ctx.clock();
      ctx.localScreenClaimedAt = claimedAt;
      ctx.stateSink.updateLocalMedia({ condivisioneSchermoLocale: true });
      notifyStreamsChanged(ctx);
      callbacks.sendSiblingCameraClaim('screen', claimedAt);

      await attachNewVideoRoleToAllPeers('screen', screenTrack, screenStream);
    });
  };

  const cambiaDispositivoAudio = async (deviceId: string): Promise<void> => {
    ctx.selectedAudioDeviceId = deviceId;
    await enqueueMediaToggleOp(ctx, async generation => {
      const active = ctx.stateSink.getState().chiamataAttiva;
      if (!active || !ctx.localStream || generation !== ctx.callGeneration) {
        return;
      }

      let replacementStream: MediaStream;
      try {
        replacementStream = await ctx.webrtc.getUserMedia({
          audio: { deviceId: { exact: deviceId } },
          video: false,
        });
      } catch (reason) {
        if (generation === ctx.callGeneration) {
          ctx.stateSink.setError(mapMediaErrorMessage(reason, false));
        }
        return;
      }

      if (generation !== ctx.callGeneration || !ctx.localStream) {
        stopStreamTracks(replacementStream);
        return;
      }

      const nextTrack = replacementStream.getAudioTracks()[0];
      if (!nextTrack) {
        stopStreamTracks(replacementStream);
        return;
      }
      const latestActive = ctx.stateSink.getState().chiamataAttiva;
      if (!latestActive) {
        stopStreamTracks(replacementStream);
        return;
      }
      nextTrack.enabled = !latestActive.audioMuto;

      const previousTracks = ctx.localStream.getAudioTracks();
      for (const peer of Array.from(ctx.peers.values())) {
        if (generation !== ctx.callGeneration || !ctx.localStream) {
          stopStreamTracks(replacementStream);
          return;
        }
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
      if (generation !== ctx.callGeneration || !ctx.localStream) {
        stopStreamTracks(replacementStream);
        return;
      }
      const currentActive = ctx.stateSink.getState().chiamataAttiva;
      if (!currentActive) {
        stopStreamTracks(replacementStream);
        return;
      }
      nextTrack.enabled = !currentActive.audioMuto;
      for (const oldTrack of previousTracks) {
        ctx.localStream.removeTrack(oldTrack);
        try {
          oldTrack.stop();
        } catch {
          // Ignore already-stopped audio tracks.
        }
      }
      ctx.localStream.addTrack(nextTrack);
      startLocalSpeakingDetector(ctx, ctx.localStream);
      notifyStreamsChanged(ctx);
    });
  };

  const cambiaDispositivoVideo = async (deviceId: string): Promise<void> => {
    ctx.selectedVideoDeviceId = deviceId;
    await enqueueMediaToggleOp(ctx, async generation => {
      const active = ctx.stateSink.getState().chiamataAttiva;
      if (
        !active ||
        !ctx.localStream ||
        !active.videoLocale ||
        generation !== ctx.callGeneration
      ) {
        return;
      }

      // RC-2 mobile camera lock fix: stop previous camera tracks BEFORE calling getUserMedia.
      const previousTracks = ctx.localStream.getVideoTracks();
      for (const oldTrack of previousTracks) {
        ctx.localStream.removeTrack(oldTrack);
        try {
          oldTrack.stop();
        } catch {
          // Ignore already-stopped video tracks.
        }
      }

      let replacementStream: MediaStream;
      try {
        replacementStream = await acquireUserMediaWithFallback(
          ctx,
          false,
          true,
          deviceId,
        );
      } catch (reason) {
        await disableLocalCameraOnAllPeers();
        ctx.stateSink.setError(mapMediaErrorMessage(reason, true));
        return;
      }

      if (generation !== ctx.callGeneration || !ctx.localStream) {
        stopStreamTracks(replacementStream);
        return;
      }

      const nextTrack = replacementStream.getVideoTracks()[0];
      if (!nextTrack) {
        stopStreamTracks(replacementStream);
        await disableLocalCameraOnAllPeers();
        return;
      }

      ctx.localStream.addTrack(nextTrack);
      await syncVideoCapture(ctx);
      if (generation !== ctx.callGeneration || !ctx.localStream) return;
      for (const peer of Array.from(ctx.peers.values())) {
        try {
          const needsReneg = await attachOrReplaceCameraTrackOnPeer(
            ctx,
            peer,
            nextTrack,
            ctx.localStream,
          );
          await syncAdaptiveCameraBitrateForPeer(ctx, peer);
          if (needsReneg) {
            if (active.scopeKind === 'contatto') {
              await enqueuePeerTask(
                ctx,
                peerQueueKey(ctx, 'contatto', peer.key),
                async () => {
                  if (peer.isOwnSibling) {
                    await callbacks.sendSiblingWebRtcOffer(peer);
                  } else {
                    await callbacks.send1to1RenegotiationOffer(peer);
                  }
                },
              );
            } else {
              await enqueuePeerTask(ctx, peer.key, async () => {
                await callbacks.initiateGroupOfferToPeer(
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
      notifyStreamsChanged(ctx);
    });
  };

  const elencaDispositivi = (): Promise<AvailableMediaDevices> =>
    ctx.webrtc.enumerateDevices();

  return {
    disableLocalCameraOnAllPeers,
    disableLocalScreenShareOnAllPeers,
    alternaMicrofono,
    alternaWebcam,
    supportsDisplayMedia,
    alternaCondivisioneSchermo,
    cambiaDispositivoAudio,
    cambiaDispositivoVideo,
    elencaDispositivi,
  };
};

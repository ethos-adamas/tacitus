import type { GroupId } from '../../domain/gruppi';
import {
  enqueueMediaToggleOp,
  enqueuePeerTask,
  notifyStreamsChanged,
  peerQueueKey,
  type CallRuntimeContext,
  type PeerSession,
} from './callPorts';
import { extractErrorName, isRecord } from './callSignals';
import {
  attachOrReplaceVideoTrackOnPeer,
  clearActiveScreenTrack,
  clearVideoTrackOnPeer,
  stopStreamTracks,
} from './peerMediaTransport';
import {
  mapDisplayMediaErrorMessage,
  mapMediaErrorMessage,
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
  broadcastGroupMediaState: (
    groupId: GroupId,
    video: boolean,
    audioMuto: boolean,
    screenShare?: boolean,
  ) => Promise<void>;
};

export type LocalMediaStreamsController = {
  attachNewVideoTrackToAllPeers: (
    videoTrack: MediaStreamTrack,
    screenShare: boolean,
  ) => Promise<void>;
  disableLocalVideoOnAllPeers: () => Promise<void>;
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
  const attachNewVideoTrackToAllPeers = async (
    videoTrack: MediaStreamTrack,
    screenShare: boolean,
  ): Promise<void> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (!active || !ctx.localStream) return;
    const streamSnapshot = ctx.localStream;

    if (active.scopeKind === 'contatto' && active.stato === 'in-uscita') {
      const peer = ctx.peers.values().next().value;
      if (peer) {
        peer.needsVideoSyncAfterConnect = true;
      }
      return;
    }

    const renegotiatedPeers = new Set<string>();
    for (const peer of Array.from(ctx.peers.values())) {
      try {
        await enqueuePeerTask(
          ctx,
          peerQueueKey(ctx, active.scopeKind, peer.key),
          async () => {
            if (ctx.peers.get(peer.key) !== peer || !ctx.localStream) return;
            // Polite group peers that haven't received an initial offer yet will attach localStream on offer.
            if (
              active.scopeKind === 'gruppo' &&
              !peer.localTracksAttached &&
              !peer.remoteDescriptionSet
            ) {
              return;
            }
            const needsRenegotiation = await attachOrReplaceVideoTrackOnPeer(
              ctx,
              peer,
              videoTrack,
              streamSnapshot,
            );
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
            }
          },
        );
      } catch {
        // Isolate 1 unreachable/closed peer so the remaining N-1 peers still receive video.
      }
    }

    const latestActive = ctx.stateSink.getState().chiamataAttiva;
    if (!latestActive) return;

    if (latestActive.scopeKind === 'contatto') {
      await callbacks.broadcast1to1MediaState(renegotiatedPeers);
    } else {
      const groupId = latestActive.scopeId as GroupId;
      try {
        ctx.deps.getRelay().entraChiamataGruppo?.(groupId, true);
      } catch {
        // Ignore offline update error.
      }
      await callbacks.broadcastGroupMediaState(
        groupId,
        true,
        latestActive.audioMuto,
        screenShare,
      );
    }
    callbacks.broadcastSiblingCallState();
  };

  const disableLocalVideoOnAllPeers = async (): Promise<void> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (!active || !ctx.localStream) return;

    ctx.localVideoClaimedAt = 0;
    clearActiveScreenTrack(ctx);
    for (const track of ctx.localStream.getVideoTracks()) {
      ctx.localStream.removeTrack(track);
      try {
        track.stop();
      } catch {
        // Ignore already-stopped video tracks.
      }
    }

    for (const peer of Array.from(ctx.peers.values())) {
      try {
        await clearVideoTrackOnPeer(peer);
      } catch {
        // Isolate per-peer video track removal failure.
      }
    }

    ctx.stateSink.updateLocalMedia({
      videoLocale: false,
      condivisioneSchermoLocale: false,
    });
    notifyStreamsChanged(ctx);
    callbacks.broadcastSiblingCallState();

    const latestActive = ctx.stateSink.getState().chiamataAttiva;
    if (!latestActive) return;

    if (latestActive.scopeKind === 'contatto') {
      if (latestActive.stato === 'in-uscita') {
        const peer = ctx.peers.values().next().value;
        if (peer) peer.needsVideoSyncAfterConnect = true;
      } else {
        await callbacks.broadcast1to1MediaState();
      }
    } else {
      const groupId = latestActive.scopeId as GroupId;
      try {
        ctx.deps.getRelay().entraChiamataGruppo?.(groupId, false);
      } catch {
        // Ignore offline update error.
      }
      await callbacks.broadcastGroupMediaState(
        groupId,
        false,
        latestActive.audioMuto,
        false,
      );
    }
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
      await callbacks.broadcastGroupMediaState(
        active.scopeId as GroupId,
        active.videoLocale,
        nextMuted,
        active.condivisioneSchermoLocale === true,
      );
    }
  };

  const alternaWebcam = async (): Promise<void> => {
    await enqueueMediaToggleOp(ctx, async generation => {
      const active = ctx.stateSink.getState().chiamataAttiva;
      if (!active || !ctx.localStream || generation !== ctx.callGeneration) {
        return;
      }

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

      clearActiveScreenTrack(ctx);
      for (const existingVideo of ctx.localStream.getVideoTracks()) {
        ctx.localStream.removeTrack(existingVideo);
        try {
          existingVideo.stop();
        } catch {
          // Ignore already-stopped tracks.
        }
      }

      const claimedAt = ctx.clock();
      ctx.localVideoClaimedAt = claimedAt;
      ctx.localStream.addTrack(videoTrack);
      ctx.stateSink.updateLocalMedia({
        videoLocale: true,
        condivisioneSchermoLocale: false,
      });
      notifyStreamsChanged(ctx);
      callbacks.sendSiblingCameraClaim('camera', claimedAt);

      await attachNewVideoTrackToAllPeers(videoTrack, false);
    });
  };

  const supportsDisplayMedia = (): boolean => {
    if (ctx.webrtc.supportsDisplayMedia) {
      return ctx.webrtc.supportsDisplayMedia();
    }
    return typeof ctx.webrtc.getDisplayMedia === 'function';
  };

  const alternaCondivisioneSchermo = async (): Promise<void> => {
    await enqueueMediaToggleOp(ctx, async generation => {
      const active = ctx.stateSink.getState().chiamataAttiva;
      if (!active || !ctx.localStream || generation !== ctx.callGeneration) {
        return;
      }

      if (active.condivisioneSchermoLocale === true || ctx.activeScreenTrack) {
        await disableLocalVideoOnAllPeers();
        return;
      }

      if (!supportsDisplayMedia() || !ctx.webrtc.getDisplayMedia) {
        ctx.stateSink.setError(
          'Condivisione schermo non supportata in questo browser.',
        );
        return;
      }

      let displayStream: MediaStream;
      try {
        displayStream = await ctx.webrtc.getDisplayMedia({
          video: { frameRate: { ideal: 30 } },
          audio: false,
        });
      } catch (reason) {
        ctx.stateSink.setError(mapDisplayMediaErrorMessage(reason));
        return;
      }

      if (generation !== ctx.callGeneration || !ctx.localStream) {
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
      for (const existingVideo of ctx.localStream.getVideoTracks()) {
        ctx.localStream.removeTrack(existingVideo);
        try {
          existingVideo.stop();
        } catch {
          // Ignore already-stopped camera tracks.
        }
      }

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
            await disableLocalVideoOnAllPeers();
          });
        };
      } catch {
        // Ignore read-only onended shims.
      }

      const claimedAt = ctx.clock();
      ctx.localVideoClaimedAt = claimedAt;
      ctx.localStream.addTrack(screenTrack);
      ctx.stateSink.updateLocalMedia({
        videoLocale: true,
        condivisioneSchermoLocale: true,
      });
      notifyStreamsChanged(ctx);
      callbacks.sendSiblingCameraClaim('screen', claimedAt);

      await attachNewVideoTrackToAllPeers(screenTrack, true);
    });
  };

  const cambiaDispositivoAudio = async (deviceId: string): Promise<void> => {
    ctx.selectedAudioDeviceId = deviceId;
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (!active || !ctx.localStream) return;

    let replacementStream: MediaStream;
    try {
      replacementStream = await ctx.webrtc.getUserMedia({
        audio: { deviceId: { exact: deviceId } },
        video: false,
      });
    } catch (reason) {
      ctx.stateSink.setError(mapMediaErrorMessage(reason, false));
      return;
    }

    const nextTrack = replacementStream.getAudioTracks()[0];
    if (!nextTrack) {
      stopStreamTracks(replacementStream);
      return;
    }
    nextTrack.enabled = !active.audioMuto;

    const previousTracks = ctx.localStream.getAudioTracks();
    for (const peer of ctx.peers.values()) {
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
      ctx.localStream.removeTrack(oldTrack);
      oldTrack.stop();
    }
    ctx.localStream.addTrack(nextTrack);
    startLocalSpeakingDetector(ctx, ctx.localStream);
    notifyStreamsChanged(ctx);
  };

  const cambiaDispositivoVideo = async (deviceId: string): Promise<void> => {
    ctx.selectedVideoDeviceId = deviceId;
    await enqueueMediaToggleOp(ctx, async generation => {
      const active = ctx.stateSink.getState().chiamataAttiva;
      if (
        !active ||
        !ctx.localStream ||
        !active.videoLocale ||
        active.condivisioneSchermoLocale === true ||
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
        await disableLocalVideoOnAllPeers();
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
        await disableLocalVideoOnAllPeers();
        return;
      }

      ctx.localStream.addTrack(nextTrack);
      for (const peer of Array.from(ctx.peers.values())) {
        try {
          const needsReneg = await attachOrReplaceVideoTrackOnPeer(
            ctx,
            peer,
            nextTrack,
            ctx.localStream,
          );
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
    attachNewVideoTrackToAllPeers,
    disableLocalVideoOnAllPeers,
    alternaMicrofono,
    alternaWebcam,
    supportsDisplayMedia,
    alternaCondivisioneSchermo,
    cambiaDispositivoAudio,
    cambiaDispositivoVideo,
    elencaDispositivi,
  };
};

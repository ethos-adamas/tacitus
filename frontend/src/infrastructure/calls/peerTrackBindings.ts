import type { CallRuntimeContext, PeerSession } from './callPorts';
import type { DualVideoSignalMetadata } from './callSignals';
import type { SFrameMediaKind } from './sframeCodec';
import {
  attachSFrameToReceiver,
  attachSFrameToSender,
  downgradePeerToDtlsOnly,
  syncActiveModalitaE2ee,
} from './sframeKeyCoordinator';

const DUAL_STREAM_GROUP_CAMERA_MAX_BITRATE = 250_000;
const DUAL_STREAM_GROUP_CAMERA_SCALE_DOWN_BY = 2;
const DUAL_STREAM_GROUP_CAMERA_MAX_FRAMERATE = 15;

export const isActiveTransceiver = (t: RTCRtpTransceiver): boolean =>
  t.direction !== 'stopped' && t.currentDirection !== 'stopped';

const isLocalScreenTransceiver = (
  t: RTCRtpTransceiver,
  peer: PeerSession,
): boolean => peer.screenSender !== undefined && t.sender === peer.screenSender;

const isRemoteScreenTransceiver = (
  t: RTCRtpTransceiver,
  peer: PeerSession,
): boolean =>
  peer.remoteScreenMid !== undefined &&
  t.mid !== null &&
  t.mid === peer.remoteScreenMid &&
  t.mid !== peer.remoteCameraMid;

export const findActiveCameraTransceiver = (
  transceivers: readonly RTCRtpTransceiver[],
  peer: PeerSession,
): RTCRtpTransceiver | undefined => {
  const active = transceivers.filter(
    t =>
      isActiveTransceiver(t) &&
      !isLocalScreenTransceiver(t, peer) &&
      !isRemoteScreenTransceiver(t, peer),
  );
  if (peer.cameraSender !== undefined) {
    const owned = active.find(t => t.sender === peer.cameraSender);
    if (owned) return owned;
  }
  if (peer.remoteCameraMid !== undefined) {
    const remoteCam = active.find(t => t.mid === peer.remoteCameraMid);
    if (remoteCam) return remoteCam;
  }
  return (
    active.find(
      t =>
        t.mid !== null &&
        (t.receiver?.track?.kind === 'video' ||
          t.sender?.track?.kind === 'video'),
    ) ??
    active.find(
      t =>
        t.receiver?.track?.kind === 'video' ||
        t.sender?.track?.kind === 'video',
    )
  );
};

export const findActiveScreenTransceiver = (
  transceivers: readonly RTCRtpTransceiver[],
  peer: PeerSession,
): RTCRtpTransceiver | undefined => {
  if (peer.screenSender === undefined) return undefined;
  return transceivers.find(
    t => isActiveTransceiver(t) && t.sender === peer.screenSender,
  );
};

export const buildLocalVideoSignalFields = (
  ctx: CallRuntimeContext,
  peer: PeerSession,
  overrides?: { videoLocale?: boolean; screenShare?: boolean },
): {
  video: boolean;
  cameraVideo: boolean;
  screenShare: boolean;
  dualVideoSupported: true;
  cameraMid?: string;
  screenMid?: string;
  screenStreamId?: string;
} => {
  const active = ctx.stateSink.getState().chiamataAttiva;
  const cameraVideo = overrides?.videoLocale ?? active?.videoLocale ?? false;
  const screenShare =
    overrides?.screenShare ?? active?.condivisioneSchermoLocale === true;
  const transceivers =
    peer.pc.getTransceivers?.().filter(isActiveTransceiver) ?? [];
  const cameraTx =
    (peer.cameraSender
      ? transceivers.find(t => t.sender === peer.cameraSender)
      : undefined) ?? findActiveCameraTransceiver(transceivers, peer);
  const screenTx = findActiveScreenTransceiver(transceivers, peer);
  const cameraMid = cameraTx?.mid ?? undefined;
  const screenMid = screenTx?.mid ?? undefined;
  const screenStreamId = ctx.localScreenStream?.id;

  return {
    video: cameraVideo || screenShare,
    cameraVideo,
    screenShare,
    dualVideoSupported: true,
    ...(cameraMid ? { cameraMid } : {}),
    ...(screenMid ? { screenMid } : {}),
    ...(screenStreamId ? { screenStreamId } : {}),
  };
};

export const applyRemoteDualVideoMetadata = (
  peer: PeerSession,
  signal: DualVideoSignalMetadata,
): void => {
  if (signal.dualVideoSupported === true) {
    peer.remoteDualVideoSupported = true;
  }
  if (signal.cameraMid !== undefined) {
    peer.remoteCameraMid = signal.cameraMid;
  }
  if (signal.screenMid !== undefined) {
    peer.remoteScreenMid = signal.screenMid;
  }
  if (signal.screenStreamId !== undefined) {
    peer.remoteScreenStreamId = signal.screenStreamId;
  }
};

export const resolveRemoteTrackKind = (
  session: PeerSession,
  track: MediaStreamTrack,
  streams: readonly MediaStream[],
  transceiver?: RTCRtpTransceiver,
): SFrameMediaKind => {
  if (track.kind === 'audio') return 'audio';
  const mid = transceiver?.mid ?? undefined;
  if (
    mid !== undefined &&
    session.remoteScreenMid !== undefined &&
    mid === session.remoteScreenMid
  ) {
    return 'screen';
  }
  if (
    mid !== undefined &&
    session.remoteCameraMid !== undefined &&
    mid === session.remoteCameraMid
  ) {
    return 'video';
  }
  if (
    session.remoteScreenStreamId !== undefined &&
    streams.some(stream => stream.id === session.remoteScreenStreamId)
  ) {
    return 'screen';
  }
  return 'video';
};

export const ensureRecvOnlyTransceiversForOffer = (
  peer: PeerSession,
  needed: { audio?: boolean; video?: boolean },
): void => {
  if (typeof peer.pc.addTransceiver !== 'function') return;
  const activeTransceivers =
    typeof peer.pc.getTransceivers === 'function'
      ? peer.pc.getTransceivers().filter(isActiveTransceiver)
      : [];

  if (needed.audio) {
    const hasAudioTransceiver = activeTransceivers.some(
      t =>
        t.receiver?.track?.kind === 'audio' ||
        t.sender?.track?.kind === 'audio',
    );
    const hasAudioSender = peer.pc
      .getSenders()
      .some(s => s.track?.kind === 'audio');
    if (!hasAudioTransceiver && !hasAudioSender) {
      const audioTx = peer.pc.addTransceiver('audio', {
        direction: 'recvonly',
      });
      if (peer.sframe && peer.sframeActive) {
        if (audioTx.sender) {
          attachSFrameToSender(peer, audioTx.sender, 'audio');
        }
        if (audioTx.receiver) {
          attachSFrameToReceiver(peer, audioTx.receiver, 'audio');
        }
      }
    }
  }

  if (needed.video) {
    const existingCamera = findActiveCameraTransceiver(
      activeTransceivers,
      peer,
    );
    if (!existingCamera && !peer.cameraSender) {
      const videoTx = peer.pc.addTransceiver('video', {
        direction: 'recvonly',
      });
      if (videoTx.sender) {
        peer.cameraSender = videoTx.sender;
      }
      if (peer.sframe && peer.sframeActive) {
        if (videoTx.sender) {
          attachSFrameToSender(peer, videoTx.sender, 'video');
        }
        if (videoTx.receiver) {
          attachSFrameToReceiver(peer, videoTx.receiver, 'video');
        }
      }
    }
  }
};

export const attachLocalTracksToPeer = async (
  ctx: CallRuntimeContext,
  peer: PeerSession,
  options?: { skipVideo?: boolean; skipScreen?: boolean },
): Promise<void> => {
  if (
    (!ctx.localStream && !ctx.localScreenStream) ||
    peer.localTracksAttached
  ) {
    return;
  }
  const transceivers = peer.pc.getTransceivers?.().filter(isActiveTransceiver);
  const existingSenders = peer.pc.getSenders();
  let attachedCount = 0;
  let failedAny = false;

  if (ctx.localStream) {
    for (const track of ctx.localStream.getTracks()) {
      if (options?.skipVideo && track.kind === 'video') {
        continue;
      }
      const mediaKind: SFrameMediaKind =
        track.kind === 'audio' ? 'audio' : 'video';
      let sender: RTCRtpSender;
      const alreadyBoundTransceiver = transceivers?.find(
        t => t.sender?.track === track,
      );
      const alreadyBoundSender =
        alreadyBoundTransceiver?.sender ??
        existingSenders.find(s => s.track === track);
      if (alreadyBoundSender) {
        if (
          alreadyBoundTransceiver &&
          (alreadyBoundTransceiver.direction === 'recvonly' ||
            alreadyBoundTransceiver.direction === 'inactive')
        ) {
          alreadyBoundTransceiver.direction = 'sendrecv';
        }
        sender = alreadyBoundSender;
      } else {
        const matchingTransceiver =
          track.kind === 'video'
            ? transceivers
              ? (() => {
                  const candidate = findActiveCameraTransceiver(
                    transceivers,
                    peer,
                  );
                  return candidate && candidate.sender.track === null
                    ? candidate
                    : undefined;
                })()
              : undefined
            : transceivers?.find(
                t =>
                  (t.receiver?.track?.kind === 'audio' ||
                    t.sender?.track?.kind === 'audio') &&
                  t.sender.track === null,
              );
        if (matchingTransceiver) {
          if (
            matchingTransceiver.direction === 'recvonly' ||
            matchingTransceiver.direction === 'inactive'
          ) {
            matchingTransceiver.direction = 'sendrecv';
          }
          await matchingTransceiver.sender.replaceTrack(track);
          sender = matchingTransceiver.sender;
        } else {
          sender = peer.pc.addTrack(track, ctx.localStream);
        }
      }

      if (track.kind === 'video') {
        peer.cameraSender = sender;
      }
      if (peer.sframe && peer.sframeActive) {
        if (attachSFrameToSender(peer, sender, mediaKind)) {
          attachedCount += 1;
        } else {
          failedAny = true;
        }
      }
    }
  }

  if (!options?.skipScreen && ctx.localScreenStream) {
    const screenTrack = ctx.localScreenStream
      .getVideoTracks()
      .find(track => track.readyState !== 'ended');
    if (screenTrack) {
      const existingScreenTx = transceivers
        ? findActiveScreenTransceiver(transceivers, peer)
        : undefined;
      let screenSender: RTCRtpSender;
      if (existingScreenTx) {
        if (
          existingScreenTx.direction === 'inactive' ||
          existingScreenTx.direction === 'recvonly'
        ) {
          existingScreenTx.direction = 'sendonly';
        }
        await existingScreenTx.sender.replaceTrack(screenTrack);
        screenSender = existingScreenTx.sender;
      } else {
        screenSender =
          typeof peer.pc.addTransceiver === 'function'
            ? peer.pc.addTransceiver(screenTrack, {
                direction: 'sendonly',
                streams: [ctx.localScreenStream],
              }).sender
            : peer.pc.addTrack(screenTrack, ctx.localScreenStream);
      }
      peer.screenSender = screenSender;
      if (peer.sframe && peer.sframeActive) {
        if (attachSFrameToSender(peer, screenSender, 'screen')) {
          attachedCount += 1;
        } else {
          failedAny = true;
        }
      }
    }
  }

  peer.localTracksAttached = true;

  if (peer.sframe && failedAny) {
    if (attachedCount === 0) {
      peer.sframe.close();
      peer.sframe = undefined;
    } else {
      peer.sframe.setPassthrough(true);
    }
    peer.sframeActive = false;
    syncActiveModalitaE2ee(ctx);
  }
};

export const attachOrReplaceCameraTrackOnPeer = async (
  ctx: CallRuntimeContext,
  peer: PeerSession,
  videoTrack: MediaStreamTrack,
  stream: MediaStream,
): Promise<boolean> => {
  if (typeof peer.pc.getTransceivers === 'function') {
    const transceivers = peer.pc.getTransceivers();
    const cameraTransceiver = findActiveCameraTransceiver(transceivers, peer);
    if (cameraTransceiver) {
      if (
        cameraTransceiver.direction === 'recvonly' ||
        cameraTransceiver.direction === 'inactive'
      ) {
        cameraTransceiver.direction = 'sendrecv';
      }
      await cameraTransceiver.sender.replaceTrack(videoTrack);
      peer.cameraSender = cameraTransceiver.sender;
      if (peer.sframe && peer.sframeActive) {
        if (!attachSFrameToSender(peer, cameraTransceiver.sender, 'video')) {
          downgradePeerToDtlsOnly(ctx, peer);
        }
      }
      return (
        cameraTransceiver.currentDirection !== 'sendrecv' &&
        cameraTransceiver.currentDirection !== 'sendonly'
      );
    }

    const sender =
      typeof peer.pc.addTransceiver === 'function'
        ? peer.pc.addTransceiver(videoTrack, {
            direction: 'sendrecv',
            streams: [stream],
          }).sender
        : peer.pc.addTrack(videoTrack, stream);
    peer.cameraSender = sender;
    if (peer.sframe && peer.sframeActive) {
      if (!attachSFrameToSender(peer, sender, 'video')) {
        downgradePeerToDtlsOnly(ctx, peer);
      }
    }
    return true;
  }

  const existingCameraSender =
    peer.cameraSender ??
    peer.pc
      .getSenders()
      .find(
        sender =>
          sender !== peer.screenSender && sender.track?.kind === 'video',
      );
  if (existingCameraSender && existingCameraSender.track?.kind !== 'audio') {
    await existingCameraSender.replaceTrack(videoTrack);
    peer.cameraSender = existingCameraSender;
    if (peer.sframe && peer.sframeActive) {
      if (!attachSFrameToSender(peer, existingCameraSender, 'video')) {
        downgradePeerToDtlsOnly(ctx, peer);
      }
    }
    return false;
  }

  const sender = peer.pc.addTrack(videoTrack, stream);
  peer.cameraSender = sender;
  if (peer.sframe && peer.sframeActive) {
    if (!attachSFrameToSender(peer, sender, 'video')) {
      downgradePeerToDtlsOnly(ctx, peer);
    }
  }
  return true;
};

export const attachOrReplaceScreenTrackOnPeer = async (
  ctx: CallRuntimeContext,
  peer: PeerSession,
  screenTrack: MediaStreamTrack,
  screenStream: MediaStream,
): Promise<boolean> => {
  if (typeof peer.pc.getTransceivers === 'function') {
    const transceivers = peer.pc.getTransceivers();
    const screenTransceiver = findActiveScreenTransceiver(transceivers, peer);
    if (screenTransceiver) {
      if (
        screenTransceiver.direction === 'inactive' ||
        screenTransceiver.direction === 'recvonly'
      ) {
        screenTransceiver.direction = 'sendonly';
      }
      try {
        await screenTransceiver.sender.replaceTrack(screenTrack);
        peer.screenSender = screenTransceiver.sender;
        if (peer.sframe && peer.sframeActive) {
          if (!attachSFrameToSender(peer, screenTransceiver.sender, 'screen')) {
            downgradePeerToDtlsOnly(ctx, peer);
          }
        }
        return (
          (screenTransceiver.currentDirection !== 'sendonly' &&
            screenTransceiver.currentDirection !== 'sendrecv') ||
          screenTransceiver.mid === null
        );
      } catch {
        // Recover from InvalidModificationError / InvalidStateError by allocating a fresh sendonly transceiver.
        try {
          screenTransceiver.direction = 'inactive';
        } catch {
          // Ignore direction mutation errors on stopped transceivers.
        }
        peer.screenSender = undefined;
      }
    }

    const sender =
      typeof peer.pc.addTransceiver === 'function'
        ? peer.pc.addTransceiver(screenTrack, {
            direction: 'sendonly',
            streams: [screenStream],
          }).sender
        : peer.pc.addTrack(screenTrack, screenStream);
    peer.screenSender = sender;
    if (peer.sframe && peer.sframeActive) {
      if (!attachSFrameToSender(peer, sender, 'screen')) {
        downgradePeerToDtlsOnly(ctx, peer);
      }
    }
    return true;
  }

  if (peer.screenSender) {
    try {
      await peer.screenSender.replaceTrack(screenTrack);
      if (peer.sframe && peer.sframeActive) {
        if (!attachSFrameToSender(peer, peer.screenSender, 'screen')) {
          downgradePeerToDtlsOnly(ctx, peer);
        }
      }
      return false;
    } catch {
      peer.screenSender = undefined;
    }
  }

  const sender = peer.pc.addTrack(screenTrack, screenStream);
  peer.screenSender = sender;
  if (peer.sframe && peer.sframeActive) {
    if (!attachSFrameToSender(peer, sender, 'screen')) {
      downgradePeerToDtlsOnly(ctx, peer);
    }
  }
  return true;
};

export const cleanupOrphanedScreenTransceiverAfterRollback = (
  ctx: CallRuntimeContext,
  peer: PeerSession,
): void => {
  const hasLocalScreen =
    ctx.localScreenStream
      ?.getVideoTracks()
      .some(track => track.readyState !== 'ended') ?? false;
  if (hasLocalScreen) return;
  const transceivers = peer.pc.getTransceivers?.();
  if (!transceivers) return;
  if (peer.screenSender !== undefined) {
    const owned = transceivers.find(t => t.sender === peer.screenSender);
    if (
      !owned ||
      owned.direction === 'stopped' ||
      owned.currentDirection === 'stopped'
    ) {
      peer.screenSender = undefined;
      return;
    }
  }
  const screenTx = findActiveScreenTransceiver(transceivers, peer);
  if (!screenTx) return;
  if (screenTx.mid === null && screenTx.sender.track === null) {
    try {
      screenTx.direction = 'inactive';
    } catch {
      // Ignore read-only or stopped transceivers.
    }
  }
};

export const clearCameraTrackOnPeer = async (
  peer: PeerSession,
): Promise<void> => {
  let cameraSender: RTCRtpSender | undefined;
  if (typeof peer.pc.getTransceivers === 'function') {
    const cameraTransceiver = findActiveCameraTransceiver(
      peer.pc.getTransceivers(),
      peer,
    );
    cameraSender = cameraTransceiver?.sender;
  } else {
    cameraSender =
      peer.cameraSender ??
      peer.pc
        .getSenders()
        .find(
          sender =>
            sender !== peer.screenSender && sender.track?.kind === 'video',
        );
  }
  if (!cameraSender) return;
  try {
    await cameraSender.replaceTrack(null);
  } catch {
    peer.pc.removeTrack(cameraSender);
  }
};

export const clearScreenTrackOnPeer = async (
  peer: PeerSession,
): Promise<void> => {
  let screenSender: RTCRtpSender | undefined;
  if (typeof peer.pc.getTransceivers === 'function') {
    screenSender = findActiveScreenTransceiver(
      peer.pc.getTransceivers(),
      peer,
    )?.sender;
  } else {
    screenSender = peer.screenSender;
  }
  if (!screenSender) return;
  try {
    await screenSender.replaceTrack(null);
  } catch {
    peer.pc.removeTrack(screenSender);
  }
};

export const syncAdaptiveCameraBitrateForPeer = async (
  ctx: CallRuntimeContext,
  peer: PeerSession,
): Promise<void> => {
  const sender = peer.cameraSender;
  if (
    !sender ||
    typeof sender.getParameters !== 'function' ||
    typeof sender.setParameters !== 'function'
  ) {
    return;
  }
  const active = ctx.stateSink.getState().chiamataAttiva;
  const shouldCap =
    active !== undefined &&
    active.scopeKind === 'gruppo' &&
    ctx.peers.size > 2 &&
    active.videoLocale &&
    active.condivisioneSchermoLocale === true;

  if (!shouldCap && !peer.cameraBitrateCapped) {
    return;
  }

  try {
    const params = sender.getParameters();
    const encodings =
      params.encodings && params.encodings.length > 0
        ? params.encodings.map(enc => ({ ...enc }))
        : [{}];
    if (shouldCap) {
      encodings[0] = {
        ...encodings[0],
        maxBitrate: DUAL_STREAM_GROUP_CAMERA_MAX_BITRATE,
        scaleResolutionDownBy: DUAL_STREAM_GROUP_CAMERA_SCALE_DOWN_BY,
        maxFramerate: DUAL_STREAM_GROUP_CAMERA_MAX_FRAMERATE,
      };
    } else {
      delete encodings[0].maxBitrate;
      delete encodings[0].maxFramerate;
      encodings[0].scaleResolutionDownBy = 1;
    }
    await sender.setParameters({ ...params, encodings });
    peer.cameraBitrateCapped = shouldCap;
  } catch {
    // Ignore unsupported or read-only RTCRtpSender.setParameters in older/mock WebRTC shims.
  }
};

export const syncAdaptiveCameraBitrateAllPeers = async (
  ctx: CallRuntimeContext,
): Promise<void> => {
  await Promise.allSettled(
    Array.from(ctx.peers.values()).map(peer =>
      syncAdaptiveCameraBitrateForPeer(ctx, peer),
    ),
  );
};

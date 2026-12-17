import type { CallRuntimeContext, PeerSession } from './callPorts';
import type { SFrameMediaKind } from './sframeCodec';
import {
  attachSFrameToReceiver,
  attachSFrameToSender,
  downgradePeerToDtlsOnly,
  syncActiveModalitaE2ee,
} from './sframeKeyCoordinator';

export const isActiveTransceiver = (t: RTCRtpTransceiver): boolean =>
  t.direction !== 'stopped' && t.currentDirection !== 'stopped';

export const findActiveVideoTransceiver = (
  transceivers: readonly RTCRtpTransceiver[],
  peer: PeerSession,
): RTCRtpTransceiver | undefined => {
  const active = transceivers.filter(isActiveTransceiver);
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
        t.sender?.track?.kind === 'video' ||
        (peer.videoSender !== undefined && t.sender === peer.videoSender),
    )
  );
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
    const existingVideo = findActiveVideoTransceiver(activeTransceivers, peer);
    if (!existingVideo && !peer.videoSender) {
      const videoTx = peer.pc.addTransceiver('video', {
        direction: 'recvonly',
      });
      if (videoTx.sender) {
        peer.videoSender = videoTx.sender;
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
  options?: { skipVideo?: boolean },
): Promise<void> => {
  if (!ctx.localStream || peer.localTracksAttached) return;
  const transceivers = peer.pc.getTransceivers?.().filter(isActiveTransceiver);
  const existingSenders = peer.pc.getSenders();
  let attachedCount = 0;
  let failedAny = false;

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
      const matchingTransceiver = transceivers?.find(
        t =>
          (t.receiver?.track?.kind === track.kind ||
            t.sender?.track?.kind === track.kind) &&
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
      peer.videoSender = sender;
    }
    if (peer.sframe && peer.sframeActive) {
      if (attachSFrameToSender(peer, sender, mediaKind)) {
        attachedCount += 1;
      } else {
        failedAny = true;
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

export const attachOrReplaceVideoTrackOnPeer = async (
  ctx: CallRuntimeContext,
  peer: PeerSession,
  videoTrack: MediaStreamTrack,
  stream: MediaStream,
): Promise<boolean> => {
  if (typeof peer.pc.getTransceivers === 'function') {
    const transceivers = peer.pc.getTransceivers();
    const videoTransceiver = findActiveVideoTransceiver(transceivers, peer);
    if (videoTransceiver) {
      if (
        videoTransceiver.direction === 'recvonly' ||
        videoTransceiver.direction === 'inactive'
      ) {
        videoTransceiver.direction = 'sendrecv';
      }
      await videoTransceiver.sender.replaceTrack(videoTrack);
      peer.videoSender = videoTransceiver.sender;
      if (peer.sframe && peer.sframeActive) {
        if (!attachSFrameToSender(peer, videoTransceiver.sender, 'video')) {
          downgradePeerToDtlsOnly(ctx, peer);
        }
      }
      return (
        videoTransceiver.currentDirection !== 'sendrecv' &&
        videoTransceiver.currentDirection !== 'sendonly'
      );
    }

    const sender =
      typeof peer.pc.addTransceiver === 'function'
        ? peer.pc.addTransceiver(videoTrack, {
            direction: 'sendrecv',
            streams: [stream],
          }).sender
        : peer.pc.addTrack(videoTrack, stream);
    peer.videoSender = sender;
    if (peer.sframe && peer.sframeActive) {
      if (!attachSFrameToSender(peer, sender, 'video')) {
        downgradePeerToDtlsOnly(ctx, peer);
      }
    }
    return true;
  }

  const existingVideoSender = peer.pc
    .getSenders()
    .find(
      sender =>
        sender.track?.kind === 'video' ||
        (peer.videoSender !== undefined && sender === peer.videoSender),
    );
  if (existingVideoSender && existingVideoSender.track?.kind !== 'audio') {
    await existingVideoSender.replaceTrack(videoTrack);
    peer.videoSender = existingVideoSender;
    if (peer.sframe && peer.sframeActive) {
      if (!attachSFrameToSender(peer, existingVideoSender, 'video')) {
        downgradePeerToDtlsOnly(ctx, peer);
      }
    }
    return false;
  }

  const sender = peer.pc.addTrack(videoTrack, stream);
  peer.videoSender = sender;
  if (peer.sframe && peer.sframeActive) {
    if (!attachSFrameToSender(peer, sender, 'video')) {
      downgradePeerToDtlsOnly(ctx, peer);
    }
  }
  return true;
};

export const clearVideoTrackOnPeer = async (
  peer: PeerSession,
): Promise<void> => {
  let videoSender: RTCRtpSender | undefined;
  if (typeof peer.pc.getTransceivers === 'function') {
    const videoTransceiver = findActiveVideoTransceiver(
      peer.pc.getTransceivers(),
      peer,
    );
    videoSender = videoTransceiver?.sender;
  } else {
    videoSender = peer.pc
      .getSenders()
      .find(
        sender =>
          sender.track?.kind === 'video' ||
          (peer.videoSender !== undefined && sender === peer.videoSender),
      );
  }
  if (!videoSender) return;
  try {
    await videoSender.replaceTrack(null);
  } catch {
    peer.pc.removeTrack(videoSender);
  }
};

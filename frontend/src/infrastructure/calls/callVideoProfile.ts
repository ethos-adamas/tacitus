import type { ChiamataAttiva } from '../../domain/chiamate';
import type {
  CallRuntimeContext,
  CallStateSink,
  PeerSession,
} from './callPorts';

const camera = { longEdge: 640, shortEdge: 360, fps: 15, bitrate: 450_000 };
const screen = { longEdge: 1920, shortEdge: 1080, fps: 15, bitrate: 2_500_000 };
const groupCameraBitrate = 250_000;

export const isMobileCallDevice = (): boolean =>
  (typeof window !== 'undefined' &&
    window.matchMedia?.('(pointer: coarse)').matches) ||
  (typeof navigator !== 'undefined' &&
    /iPhone|iPad|iPod|Android/i.test(navigator.userAgent));

const receivingScreen = (call: ChiamataAttiva): boolean =>
  Object.values(call.partecipanti).some(p => p.condivisioneSchermo);

const needsMobileProfile = (call: ChiamataAttiva): boolean =>
  call.videoLocale &&
  isMobileCallDevice() &&
  (call.condivisioneSchermoLocale === true || receivingScreen(call));

// Media-state messages can change the remote screen without replacing any
// track. Observe the same transitions for direct, group and sibling calls.
export const observeRemoteScreen = (
  sink: CallStateSink,
  onChange: () => void,
): CallStateSink => ({
  ...sink,
  startCall: call => {
    sink.startCall(call);
    if (receivingScreen(call)) onChange();
  },
  upsertParticipant: patch => {
    const wasSharing =
      sink.getState().chiamataAttiva?.partecipanti[patch.chiave]
        ?.condivisioneSchermo;
    sink.upsertParticipant(patch);
    if (
      patch.condivisioneSchermo !== undefined &&
      patch.condivisioneSchermo !== Boolean(wasSharing)
    ) {
      onChange();
    }
  },
  removeParticipant: key => {
    const wasSharing =
      sink.getState().chiamataAttiva?.partecipanti[key]?.condivisioneSchermo;
    sink.removeParticipant(key);
    if (wasSharing) onChange();
  },
});

// A single camera feeds all peers and the local preview. Constrain capture
// once per track, preserving the selected lens and its original settings.
const originalCapture = new WeakMap<MediaStreamTrack, MediaTrackConstraints>();

const adaptCapture = async (
  track: MediaStreamTrack | undefined,
  profile: typeof camera | undefined,
): Promise<void> => {
  if (!track || track.readyState === 'ended' || !track.applyConstraints) return;
  const saved = originalCapture.get(track);
  try {
    if (!profile) {
      if (saved) {
        await track.applyConstraints(saved);
        originalCapture.delete(track);
      }
      return;
    }
    if (saved) return;
    const constraints = track.getConstraints?.() ?? {};
    const { width = 0, height = 0 } = track.getSettings?.() ?? {};
    const portrait = height > width;
    const targetWidth = portrait ? profile.shortEdge : profile.longEdge;
    const targetHeight = portrait ? profile.longEdge : profile.shortEdge;
    await track.applyConstraints({
      ...constraints,
      width: { ideal: targetWidth, max: targetWidth },
      height: { ideal: targetHeight, max: targetHeight },
      frameRate: { ideal: profile.fps, max: profile.fps },
    });
    originalCapture.set(track, constraints);
  } catch {
    // Keep the live capture on browsers that can only limit the encoder.
  }
};

export const syncVideoCapture = async (
  ctx: CallRuntimeContext,
): Promise<void> => {
  const call = ctx.stateSink.getState().chiamataAttiva;
  if (!call) return;
  const mobile = needsMobileProfile(call);
  await Promise.all([
    adaptCapture(
      ctx.localStream?.getVideoTracks()[0],
      mobile ? camera : undefined,
    ),
    adaptCapture(ctx.activeScreenTrack, mobile ? screen : undefined),
  ]);
};

type VideoLimits = Pick<
  RTCRtpEncodingParameters,
  'maxBitrate' | 'scaleResolutionDownBy' | 'maxFramerate'
>;
const originalEncoding = new WeakMap<RTCRtpSender, VideoLimits>();

const adaptSender = async (
  sender: RTCRtpSender | undefined,
  limits?: VideoLimits,
): Promise<void> => {
  if (!sender?.getParameters || !sender.setParameters) return;
  const saved = originalEncoding.get(sender);
  if (!limits && !saved) return;
  try {
    const parameters = sender.getParameters();
    const encodings = parameters.encodings?.length
      ? parameters.encodings
      : [{}];
    const first = encodings[0];
    const {
      maxBitrate,
      maxFramerate,
      scaleResolutionDownBy = 1,
      ...other
    } = first;
    const initial = saved ?? {
      ...(maxBitrate !== undefined && { maxBitrate }),
      ...(maxFramerate !== undefined && { maxFramerate }),
      scaleResolutionDownBy,
    };
    const next = limits ?? initial;
    if (
      limits &&
      saved &&
      maxBitrate === next.maxBitrate &&
      maxFramerate === next.maxFramerate &&
      scaleResolutionDownBy === next.scaleResolutionDownBy
    )
      return;
    await sender.setParameters({
      ...parameters,
      encodings: [{ ...other, ...next }, ...encodings.slice(1)],
    });
    if (limits) originalEncoding.set(sender, initial);
    else originalEncoding.delete(sender);
  } catch {
    // The transceiver can be unnegotiated or the browser may not support RTP limits.
  }
};

const senderLimits = (
  track: MediaStreamTrack | null | undefined,
  profile: typeof camera,
  bitrate: number,
): VideoLimits => {
  // Avoid scaling twice when the camera already accepted the smaller capture.
  const { width = 0, height = 0 } = track?.getSettings?.() ?? {};
  return {
    maxBitrate: bitrate,
    maxFramerate: profile.fps,
    scaleResolutionDownBy: Math.max(
      1,
      Math.max(width, height) / profile.longEdge,
    ),
  };
};

export const syncVideoEncoding = async (
  ctx: CallRuntimeContext,
  peer: PeerSession,
): Promise<void> => {
  const call = ctx.stateSink.getState().chiamataAttiva;
  if (!call || peer.locallyClosed) return;
  const mobile = needsMobileProfile(call);
  const group = call.scopeKind === 'gruppo' && ctx.peers.size > 2;
  const groupSharing =
    group && call.videoLocale && call.condivisioneSchermoLocale;
  const cameraLimits = mobile
    ? senderLimits(
        peer.cameraSender?.track,
        camera,
        group ? groupCameraBitrate : camera.bitrate,
      )
    : groupSharing
      ? {
          maxBitrate: groupCameraBitrate,
          maxFramerate: camera.fps,
          scaleResolutionDownBy: 2,
        }
      : undefined;
  const screenLimits =
    mobile && call.condivisioneSchermoLocale
      ? senderLimits(peer.screenSender?.track, screen, screen.bitrate)
      : undefined;
  await Promise.all([
    adaptSender(peer.cameraSender, cameraLimits),
    adaptSender(peer.screenSender, screenLimits),
  ]);
};

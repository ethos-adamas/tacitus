import type { IceServerChiamata } from '../../domain/chiamate';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import { createSharedSpeakingMonitor } from './callAudioMixer';
import type {
  SFrameMediaKind,
  VideoCodecHint,
  VideoCodecPayloadTypeMap,
} from './sframeCodec';
import {
  createSFrameWorkerRuntime,
  type EncodedRtcFrameLike,
  type SFrameWorkerControlMessage,
} from './sframeWorker';

export type { VideoCodecHint, VideoCodecPayloadTypeMap } from './sframeCodec';

export const DEFLATE_B64_PREFIX = 'z1:';
const MAX_DECOMPRESSED_CALL_PAYLOAD_BYTES = 256 * 1024;

const textEncoder = new TextEncoder();

export type MediaDeviceOption = {
  deviceId: string;
  label: string;
  kind: 'audioinput' | 'videoinput';
};

export type AvailableMediaDevices = {
  audioInputs: MediaDeviceOption[];
  videoInputs: MediaDeviceOption[];
};

// On iPhone the browser can expose each lens separately. Keep the two
// directions stable across enumerations and let iOS choose the physical lens.
const iphoneCameras = [
  { deviceId: 'iphone:user', facingMode: 'user', label: 'Frontale' },
  {
    deviceId: 'iphone:environment',
    facingMode: 'environment',
    label: 'Posteriore',
  },
] as const;

export const selectedCameraFacingMode = (deviceId?: string) =>
  iphoneCameras.find(camera => camera.deviceId === deviceId)?.facingMode;

const cameraDirection = (device: MediaDeviceInfo) => {
  try {
    const directions = (device as InputDeviceInfo).getCapabilities?.()
      .facingMode;
    if (directions?.length === 1) return directions[0];
  } catch {
    // Some browsers expose the labels but restrict capabilities.
  }
  if (/front|anterior|truedepth/i.test(device.label)) return 'user';
  if (/back|rear|posterior|environment/i.test(device.label))
    return 'environment';
  return undefined;
};

const cameraOptions = (devices: MediaDeviceInfo[]): MediaDeviceOption[] => {
  if (/iPhone/i.test(navigator.userAgent) && devices.length > 0) {
    const directions = new Set(devices.map(cameraDirection));
    const options = iphoneCameras.filter(
      camera =>
        directions.has(camera.facingMode) ||
        (directions.has(undefined) && devices.length > 1),
    );
    if (options.length > 0) {
      return options.map(({ deviceId, label }) => ({
        deviceId,
        label,
        kind: 'videoinput',
      }));
    }
  }
  return devices.map(({ deviceId, label }, index) => ({
    deviceId,
    label: label.trim() || `Fotocamera ${index + 1}`,
    kind: 'videoinput',
  }));
};

export type SFrameTransformHandle = {
  setSenderKey: (epochSecret: Uint8Array, keyId: number) => void;
  setReceiverKey: (epochSecret: Uint8Array, keyId: number) => void;
  setPassthrough: (enabled: boolean) => void;
  setVideoCodec?: (codec: VideoCodecHint) => void;
  setVideoCodecMap?: (
    codecMap: VideoCodecPayloadTypeMap,
    primaryCodec?: VideoCodecHint,
  ) => void;
  requestKeyFrame?: () => void;
  attachToSender: (sender: RTCRtpSender, kind?: SFrameMediaKind) => boolean;
  attachToReceiver: (
    receiver: RTCRtpReceiver,
    kind?: SFrameMediaKind,
  ) => boolean;
  close: () => void;
};

export type WebRtcPeerConnectionPort = {
  createOffer: (
    options?: RTCOfferOptions,
  ) => Promise<RTCSessionDescriptionInit>;
  createAnswer: () => Promise<RTCSessionDescriptionInit>;
  setLocalDescription: (desc?: RTCSessionDescriptionInit) => Promise<void>;
  setRemoteDescription: (desc: RTCSessionDescriptionInit) => Promise<void>;
  addIceCandidate: (candidate: RTCIceCandidateInit) => Promise<void>;
  addTrack: (
    track: MediaStreamTrack,
    ...streams: MediaStream[]
  ) => RTCRtpSender;
  removeTrack: (sender: RTCRtpSender) => void;
  getSenders: () => RTCRtpSender[];
  getReceivers: () => RTCRtpReceiver[];
  getTransceivers?: () => RTCRtpTransceiver[];
  addTransceiver?: (
    trackOrKind: MediaStreamTrack | 'audio' | 'video',
    init?: RTCRtpTransceiverInit,
  ) => RTCRtpTransceiver;
  restartIce?: () => void;
  getStats?: () => Promise<RTCStatsReport>;
  getConnectionState: () => RTCPeerConnectionState;
  getSignalingState: () => RTCSignalingState;
  onIceCandidate: (listener: (candidate: RTCIceCandidateInit) => void) => void;
  onTrack: (
    listener: (
      track: MediaStreamTrack,
      streams: readonly MediaStream[],
      receiver?: RTCRtpReceiver,
      transceiver?: RTCRtpTransceiver,
    ) => void,
  ) => void;
  onConnectionStateChange: (
    listener: (state: RTCPeerConnectionState) => void,
  ) => void;
  onNegotiationNeeded: (listener: () => void) => void;
  close: () => void;
};

export type WebRtcAdapter = {
  supportsSFrame: () => boolean;
  supportsDisplayMedia?: () => boolean;
  createPeerConnection: (
    iceServers: readonly IceServerChiamata[],
  ) => WebRtcPeerConnectionPort;
  createSFrameTransform: () => SFrameTransformHandle | undefined;
  getUserMedia: (constraints: {
    audio: boolean | MediaTrackConstraints;
    video: boolean | MediaTrackConstraints;
  }) => Promise<MediaStream>;
  getDisplayMedia?: (
    constraints?: DisplayMediaStreamOptions,
  ) => Promise<MediaStream>;
  enumerateDevices: () => Promise<AvailableMediaDevices>;
  createSpeakingMonitor: (
    stream: MediaStream,
    onSpeakingChange: (speaking: boolean) => void,
  ) => () => void;
};

const FINGERPRINT_LINE_PATTERN =
  /^a=fingerprint:(sha-(?:256|384|512))\s+([0-9a-f]{2}(?::[0-9a-f]{2})+)$/i;

export const extractSdpDtlsFingerprints = (sdp: string): string[] => {
  const seen = new Set<string>();
  const fingerprints: string[] = [];
  for (const rawLine of sdp.split(/\r?\n/)) {
    const match = FINGERPRINT_LINE_PATTERN.exec(rawLine.trim());
    if (!match) continue;
    const normalized = `${match[1].toLowerCase()} ${match[2].toUpperCase()}`;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      fingerprints.push(normalized);
    }
  }
  return fingerprints;
};

export const canonicalSdpDtlsFingerprint = (
  sdp: string,
): string | undefined => {
  const fingerprints = extractSdpDtlsFingerprints(sdp);
  if (fingerprints.length === 0) return undefined;
  return [...fingerprints].sort().join('|');
};

export const normalizeDtlsFingerprintString = (value: string): string =>
  value
    .split('|')
    .map(part => {
      const trimmed = part.trim();
      const spaceIndex = trimmed.indexOf(' ');
      if (spaceIndex <= 0) return trimmed;
      const alg = trimmed.slice(0, spaceIndex).toLowerCase();
      const digest = trimmed
        .slice(spaceIndex + 1)
        .trim()
        .toUpperCase();
      return `${alg} ${digest}`;
    })
    .filter(Boolean)
    .sort()
    .join('|');

export const verifySdpDtlsFingerprint = (
  sdp: string,
  expectedFingerprint: string,
): boolean => {
  const actual = canonicalSdpDtlsFingerprint(sdp);
  const expected = normalizeDtlsFingerprintString(expectedFingerprint);
  if (!actual || !expected) return false;
  return actual === expected;
};

type RtcRtpScriptTransformCtor = new (
  worker: Worker,
  options?: {
    operation: 'encrypt' | 'decrypt';
    kind?: SFrameMediaKind;
  },
) => unknown;

type TransformableRtpEndpoint = {
  transform?: unknown;
};

type EncodedStreamsRtpEndpoint = {
  createEncodedStreams?: () => {
    readable: ReadableStream<EncodedRtcFrameLike>;
    writable: WritableStream<EncodedRtcFrameLike>;
  };
};

type LegacyEncodedStreamsRtcConfiguration = RTCConfiguration & {
  encodedInsertableStreams?: boolean;
};

const getRtcRtpScriptTransformCtor = ():
  RtcRtpScriptTransformCtor | undefined => {
  const ctor = (
    globalThis as unknown as {
      RTCRtpScriptTransform?: RtcRtpScriptTransformCtor;
    }
  ).RTCRtpScriptTransform;
  return typeof ctor === 'function' ? ctor : undefined;
};

const isScriptTransformSupported = (): boolean =>
  typeof Worker !== 'undefined' && getRtcRtpScriptTransformCtor() !== undefined;

const isLegacyEncodedStreamsSupported = (): boolean => {
  const globalScope = globalThis as unknown as {
    RTCRtpSender?: { prototype?: EncodedStreamsRtpEndpoint };
    RTCRtpReceiver?: { prototype?: EncodedStreamsRtpEndpoint };
  };
  return (
    typeof globalScope.RTCRtpSender?.prototype?.createEncodedStreams ===
      'function' &&
    typeof globalScope.RTCRtpReceiver?.prototype?.createEncodedStreams ===
      'function'
  );
};

export const isSFrameTransformSupported = (): boolean =>
  isScriptTransformSupported() || isLegacyEncodedStreamsSupported();

export const isDisplayMediaSupported = (): boolean =>
  typeof navigator !== 'undefined' &&
  Boolean(navigator.mediaDevices) &&
  typeof navigator.mediaDevices.getDisplayMedia === 'function';

const extractErrorName = (reason: unknown): string =>
  reason instanceof Error
    ? reason.name
    : typeof reason === 'object' &&
        reason !== null &&
        'name' in reason &&
        typeof (reason as { name?: unknown }).name === 'string'
      ? (reason as { name: string }).name
      : '';

export const mapMediaErrorMessage = (
  reason: unknown,
  videoRequested: boolean,
): string => {
  const errorName = extractErrorName(reason);

  switch (errorName) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return videoRequested
        ? 'Permesso per microfono o fotocamera negato.'
        : 'Permesso per il microfono negato.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return videoRequested
        ? 'Microfono o fotocamera non trovati su questo dispositivo.'
        : 'Microfono non trovato su questo dispositivo.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Il dispositivo audio o video è già in uso da un’altra applicazione.';
    case 'OverconstrainedError':
      return 'Impossibile attivare il dispositivo audio o video selezionato.';
    case 'AbortError':
      return 'Accesso ai dispositivi multimediali interrotto.';
    default:
      return videoRequested
        ? 'Impossibile accedere a microfono o fotocamera.'
        : 'Impossibile accedere al microfono.';
  }
};

export const mapDisplayMediaErrorMessage = (reason: unknown): string => {
  const errorName = extractErrorName(reason);

  switch (errorName) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'AbortError':
      return 'Condivisione schermo annullata o non consentita.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'Nessuno schermo o finestra disponibile per la condivisione.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Impossibile catturare lo schermo selezionato.';
    default:
      return 'Impossibile avviare la condivisione schermo.';
  }
};

const readStreamBytes = async (
  readable: ReadableStream<Uint8Array>,
  maxBytes?: number,
): Promise<Uint8Array<ArrayBuffer>> => {
  const reader = readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (maxBytes !== undefined && total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('Payload compresso oltre il limite consentito.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
};

type ByteTransformStreamLike = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<BufferSource>;
};

const runByteTransformStream = async (
  input: Uint8Array,
  transform: ByteTransformStreamLike,
  maxOutputBytes?: number,
): Promise<Uint8Array<ArrayBuffer>> => {
  const ownedInput = new Uint8Array(input.byteLength);
  ownedInput.set(input);
  const writer = transform.writable.getWriter();
  const readPromise = readStreamBytes(transform.readable, maxOutputBytes);
  const writePromise = (async () => {
    try {
      await writer.write(ownedInput);
      await writer.close();
    } finally {
      writer.releaseLock();
    }
  })();

  const [, output] = await Promise.all([writePromise, readPromise]);
  return output;
};

type CompressionStreamCtor = new (
  format: CompressionFormat,
) => ByteTransformStreamLike;

type DecompressionStreamCtor = new (
  format: CompressionFormat,
) => ByteTransformStreamLike;

const getCompressionStreamCtor = (): CompressionStreamCtor | undefined => {
  const ctor = (
    globalThis as unknown as {
      CompressionStream?: CompressionStreamCtor;
    }
  ).CompressionStream;
  return typeof ctor === 'function' ? ctor : undefined;
};

const getDecompressionStreamCtor = (): DecompressionStreamCtor | undefined => {
  const ctor = (
    globalThis as unknown as {
      DecompressionStream?: DecompressionStreamCtor;
    }
  ).DecompressionStream;
  return typeof ctor === 'function' ? ctor : undefined;
};

export const compressTextDeflateB64 = async (text: string): Promise<string> => {
  const CompressionCtor = getCompressionStreamCtor();
  if (!CompressionCtor) {
    return text;
  }
  try {
    const stream = new CompressionCtor('deflate-raw');
    const compressed = await runByteTransformStream(
      textEncoder.encode(text),
      stream,
    );
    return `${DEFLATE_B64_PREFIX}${toBase64Url(compressed)}`;
  } catch {
    return text;
  }
};

export const decompressTextDeflateB64 = async (
  payload: string,
): Promise<string> => {
  if (!payload.startsWith(DEFLATE_B64_PREFIX)) {
    return payload;
  }
  const DecompressionCtor = getDecompressionStreamCtor();
  if (!DecompressionCtor) {
    throw new Error(
      'DecompressionStream non disponibile per decomprimere il payload.',
    );
  }
  const encoded = payload.slice(DEFLATE_B64_PREFIX.length);
  const compressed = fromBase64Url(encoded);
  const stream = new DecompressionCtor('deflate-raw');
  const decompressed = await runByteTransformStream(
    compressed,
    stream,
    MAX_DECOMPRESSED_CALL_PAYLOAD_BYTES,
  );
  return new TextDecoder('utf-8', { fatal: true }).decode(decompressed);
};

const resolveEndpointMediaKind = (
  track: MediaStreamTrack | null | undefined,
): SFrameMediaKind => (track?.kind === 'audio' ? 'audio' : 'video');

const createWorkerScriptTransformHandle = (
  worker: Worker,
  TransformCtor: RtcRtpScriptTransformCtor,
): SFrameTransformHandle => {
  const attachedSenders = new WeakSet<RTCRtpSender>();
  const attachedReceivers = new WeakSet<RTCRtpReceiver>();
  let closed = false;

  const post = (message: SFrameWorkerControlMessage) => {
    if (closed) return;
    worker.postMessage(message);
  };

  return {
    setSenderKey: (epochSecret, keyId) => {
      post({
        type: 'set-sender-key',
        epochSecretB64: toBase64Url(epochSecret),
        keyId,
      });
    },
    setReceiverKey: (epochSecret, keyId) => {
      post({
        type: 'set-receiver-key',
        epochSecretB64: toBase64Url(epochSecret),
        keyId,
      });
    },
    setPassthrough: enabled => {
      post({
        type: 'set-passthrough',
        enabled,
      });
    },
    setVideoCodec: codec => {
      post({
        type: 'set-video-codec',
        codec,
      });
    },
    setVideoCodecMap: (codecMap, primaryCodec) => {
      post({
        type: 'set-video-codec-map',
        codecMap: { ...codecMap },
        ...(primaryCodec !== undefined ? { primaryCodec } : {}),
      });
    },
    requestKeyFrame: () => {
      post({ type: 'request-keyframe' });
    },
    attachToSender: (sender, kind) => {
      if (closed) return false;
      if (attachedSenders.has(sender)) return true;
      try {
        (sender as unknown as TransformableRtpEndpoint).transform =
          new TransformCtor(worker, {
            operation: 'encrypt',
            kind: kind ?? resolveEndpointMediaKind(sender.track),
          });
        attachedSenders.add(sender);
        return true;
      } catch {
        return false;
      }
    },
    attachToReceiver: (receiver, kind) => {
      if (closed) return false;
      if (attachedReceivers.has(receiver)) return true;
      try {
        (receiver as unknown as TransformableRtpEndpoint).transform =
          new TransformCtor(worker, {
            operation: 'decrypt',
            kind: kind ?? resolveEndpointMediaKind(receiver.track),
          });
        attachedReceivers.add(receiver);
        return true;
      } catch {
        return false;
      }
    },
    close: () => {
      if (closed) return;
      closed = true;
      try {
        worker.postMessage({
          type: 'clear-keys',
        } satisfies SFrameWorkerControlMessage);
      } catch {
        // Worker may already be terminating.
      }
      worker.terminate();
    },
  };
};

const createLegacyEncodedStreamsSFrameTransform = (): SFrameTransformHandle => {
  const runtime = createSFrameWorkerRuntime();
  const attachedSenders = new WeakSet<RTCRtpSender>();
  const attachedReceivers = new WeakSet<RTCRtpReceiver>();
  let closed = false;

  const dispatch = (message: SFrameWorkerControlMessage) => {
    if (closed) return;
    void runtime.handleMessage(message);
  };

  const attachLegacyEndpoint = <T extends RTCRtpSender | RTCRtpReceiver>(
    endpoint: T,
    attached: WeakSet<T>,
    operation: 'encrypt' | 'decrypt',
    kind: SFrameMediaKind,
  ): boolean => {
    if (closed) return false;
    if (attached.has(endpoint)) return true;
    const legacyEndpoint = endpoint as unknown as EncodedStreamsRtpEndpoint;
    if (typeof legacyEndpoint.createEncodedStreams !== 'function') {
      return false;
    }
    try {
      const streams = legacyEndpoint.createEncodedStreams();
      if (!streams?.readable || !streams?.writable) {
        return false;
      }
      attached.add(endpoint);
      void runtime.handleRtcTransform({
        readable: streams.readable,
        writable: streams.writable,
        options: { operation, kind },
      });
      return true;
    } catch {
      return false;
    }
  };

  return {
    setSenderKey: (epochSecret, keyId) => {
      dispatch({
        type: 'set-sender-key',
        epochSecretB64: toBase64Url(epochSecret),
        keyId,
      });
    },
    setReceiverKey: (epochSecret, keyId) => {
      dispatch({
        type: 'set-receiver-key',
        epochSecretB64: toBase64Url(epochSecret),
        keyId,
      });
    },
    setPassthrough: enabled => {
      dispatch({
        type: 'set-passthrough',
        enabled,
      });
    },
    setVideoCodec: codec => {
      dispatch({
        type: 'set-video-codec',
        codec,
      });
    },
    setVideoCodecMap: (codecMap, primaryCodec) => {
      dispatch({
        type: 'set-video-codec-map',
        codecMap: { ...codecMap },
        ...(primaryCodec !== undefined ? { primaryCodec } : {}),
      });
    },
    requestKeyFrame: () => {
      dispatch({ type: 'request-keyframe' });
    },
    attachToSender: (sender, kind) =>
      attachLegacyEndpoint(
        sender,
        attachedSenders,
        'encrypt',
        kind ?? resolveEndpointMediaKind(sender.track),
      ),
    attachToReceiver: (receiver, kind) =>
      attachLegacyEndpoint(
        receiver,
        attachedReceivers,
        'decrypt',
        kind ?? resolveEndpointMediaKind(receiver.track),
      ),
    close: () => {
      if (closed) return;
      closed = true;
      runtime.dispose();
    },
  };
};

const createBrowserSFrameTransform = (): SFrameTransformHandle | undefined => {
  const TransformCtor = getRtcRtpScriptTransformCtor();
  if (typeof Worker !== 'undefined' && TransformCtor) {
    let worker: Worker | undefined;
    try {
      worker = new Worker(new URL('./sframeWorker.ts', import.meta.url), {
        type: 'module',
      });
    } catch {
      worker = undefined;
    }
    if (worker) {
      return createWorkerScriptTransformHandle(worker, TransformCtor);
    }
  }

  if (isLegacyEncodedStreamsSupported()) {
    return createLegacyEncodedStreamsSFrameTransform();
  }
  return undefined;
};

const wrapBrowserPeerConnection = (
  pc: RTCPeerConnection,
): WebRtcPeerConnectionPort => ({
  createOffer: options => pc.createOffer(options),
  createAnswer: () => pc.createAnswer(),
  setLocalDescription: async desc => {
    if (desc !== undefined) {
      await pc.setLocalDescription(desc);
    } else {
      await pc.setLocalDescription();
    }
  },
  setRemoteDescription: desc => pc.setRemoteDescription(desc),
  addIceCandidate: candidate => pc.addIceCandidate(candidate),
  addTrack: (track, ...streams) => pc.addTrack(track, ...streams),
  removeTrack: sender => pc.removeTrack(sender),
  getSenders: () => pc.getSenders(),
  getReceivers: () => pc.getReceivers(),
  getTransceivers: () =>
    typeof pc.getTransceivers === 'function' ? pc.getTransceivers() : [],
  addTransceiver: (trackOrKind, init) => pc.addTransceiver(trackOrKind, init),
  restartIce: () => {
    if (typeof pc.restartIce === 'function') {
      pc.restartIce();
    }
  },
  getStats: () => pc.getStats(),
  getConnectionState: () => pc.connectionState,
  getSignalingState: () => pc.signalingState,
  onIceCandidate: listener => {
    pc.onicecandidate = event => {
      if (event.candidate) {
        listener(event.candidate.toJSON());
      }
    };
  },
  onTrack: listener => {
    pc.ontrack = event => {
      listener(event.track, event.streams, event.receiver, event.transceiver);
    };
  },
  onConnectionStateChange: listener => {
    pc.onconnectionstatechange = () => {
      listener(pc.connectionState);
    };
  },
  onNegotiationNeeded: listener => {
    pc.onnegotiationneeded = () => {
      listener();
    };
  },
  close: () => {
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.onconnectionstatechange = null;
    pc.onnegotiationneeded = null;
    pc.close();
  },
});

export const createBrowserWebRtcAdapter = (): WebRtcAdapter => ({
  supportsSFrame: isSFrameTransformSupported,
  supportsDisplayMedia: isDisplayMediaSupported,
  createPeerConnection: iceServers => {
    const useLegacyInsertableStreams =
      !isScriptTransformSupported() && isLegacyEncodedStreamsSupported();
    const config: LegacyEncodedStreamsRtcConfiguration = {
      iceServers: iceServers.map(server => ({
        urls: [...server.urls],
        ...(server.username !== undefined ? { username: server.username } : {}),
        ...(server.credential !== undefined
          ? { credential: server.credential }
          : {}),
      })),
      ...(useLegacyInsertableStreams ? { encodedInsertableStreams: true } : {}),
    };
    return wrapBrowserPeerConnection(new RTCPeerConnection(config));
  },
  createSFrameTransform: createBrowserSFrameTransform,
  getUserMedia: async constraints => {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      throw new Error(
        'Dispositivi audio/video non disponibili in questo browser.',
      );
    }
    return navigator.mediaDevices.getUserMedia(constraints);
  },
  getDisplayMedia: async constraints => {
    if (!isDisplayMediaSupported()) {
      throw new Error('Condivisione schermo non supportata in questo browser.');
    }
    try {
      return await navigator.mediaDevices.getDisplayMedia(
        constraints ?? { video: true, audio: false },
      );
    } catch (reason) {
      const error = new Error(mapDisplayMediaErrorMessage(reason));
      const originalName = extractErrorName(reason);
      if (originalName) {
        error.name = originalName;
      }
      throw error;
    }
  },
  enumerateDevices: async () => {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.enumerateDevices !== 'function'
    ) {
      return { audioInputs: [], videoInputs: [] };
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    const audioInputs: MediaDeviceOption[] = [];
    const cameras: MediaDeviceInfo[] = [];
    let audioCounter = 1;

    for (const device of devices) {
      if (!device.deviceId) continue;
      if (device.kind === 'audioinput') {
        audioInputs.push({
          deviceId: device.deviceId,
          label: device.label.trim() || `Microfono ${audioCounter}`,
          kind: 'audioinput',
        });
        audioCounter += 1;
      } else if (device.kind === 'videoinput') {
        cameras.push(device);
      }
    }
    return { audioInputs, videoInputs: cameraOptions(cameras) };
  },
  createSpeakingMonitor: createSharedSpeakingMonitor,
});

import type { IceServerChiamata } from '../../domain/chiamate';
import { toBase64Url } from '../encoding/base64Url';
import type { SFrameWorkerControlMessage } from './sframeWorker';

export type MediaDeviceOption = {
  deviceId: string;
  label: string;
  kind: 'audioinput' | 'videoinput';
};

export type AvailableMediaDevices = {
  audioInputs: MediaDeviceOption[];
  videoInputs: MediaDeviceOption[];
};

export type SFrameTransformHandle = {
  setSenderKey: (epochSecret: Uint8Array, keyId: number) => void;
  setReceiverKey: (epochSecret: Uint8Array, keyId: number) => void;
  setPassthrough: (enabled: boolean) => void;
  attachToSender: (sender: RTCRtpSender) => boolean;
  attachToReceiver: (receiver: RTCRtpReceiver) => boolean;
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
  getConnectionState: () => RTCPeerConnectionState;
  getSignalingState: () => RTCSignalingState;
  onIceCandidate: (listener: (candidate: RTCIceCandidateInit) => void) => void;
  onTrack: (
    listener: (
      track: MediaStreamTrack,
      streams: readonly MediaStream[],
      receiver?: RTCRtpReceiver,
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
  createPeerConnection: (
    iceServers: readonly IceServerChiamata[],
  ) => WebRtcPeerConnectionPort;
  createSFrameTransform: () => SFrameTransformHandle | undefined;
  getUserMedia: (constraints: {
    audio: boolean | MediaTrackConstraints;
    video: boolean | MediaTrackConstraints;
  }) => Promise<MediaStream>;
  enumerateDevices: () => Promise<AvailableMediaDevices>;
  createSpeakingMonitor: (
    stream: MediaStream,
    onSpeakingChange: (speaking: boolean) => void,
  ) => () => void;
};

const FINGERPRINT_LINE_PATTERN =
  /^a=fingerprint:(sha-(?:256|384|512))\s+([0-9a-f]{2}(?::[0-9a-f]{2})+)$/i;

const SPEAKING_POLL_MS = 150;
const SPEAKING_RMS_THRESHOLD = 0.025;
const SPEAKING_SILENCE_TICKS = 2;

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
  options?: { operation: 'encrypt' | 'decrypt' },
) => unknown;

type TransformableRtpEndpoint = {
  transform?: unknown;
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

export const isSFrameTransformSupported = (): boolean =>
  typeof Worker !== 'undefined' && getRtcRtpScriptTransformCtor() !== undefined;

export const mapMediaErrorMessage = (
  reason: unknown,
  videoRequested: boolean,
): string => {
  const errorName =
    reason instanceof Error
      ? reason.name
      : typeof reason === 'object' &&
          reason !== null &&
          'name' in reason &&
          typeof (reason as { name?: unknown }).name === 'string'
        ? (reason as { name: string }).name
        : '';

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

const createBrowserSFrameTransform = (): SFrameTransformHandle | undefined => {
  const TransformCtor = getRtcRtpScriptTransformCtor();
  if (typeof Worker === 'undefined' || !TransformCtor) return undefined;

  let worker: Worker;
  try {
    worker = new Worker(new URL('./sframeWorker.ts', import.meta.url), {
      type: 'module',
    });
  } catch {
    return undefined;
  }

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
    attachToSender: sender => {
      if (closed || attachedSenders.has(sender)) return false;
      try {
        (sender as unknown as TransformableRtpEndpoint).transform =
          new TransformCtor(worker, { operation: 'encrypt' });
        attachedSenders.add(sender);
        return true;
      } catch {
        return false;
      }
    },
    attachToReceiver: receiver => {
      if (closed || attachedReceivers.has(receiver)) return false;
      try {
        (receiver as unknown as TransformableRtpEndpoint).transform =
          new TransformCtor(worker, { operation: 'decrypt' });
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
      listener(event.track, event.streams, event.receiver);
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

const getAudioContextCtor = (): (new () => AudioContext) | undefined => {
  const g = globalThis as unknown as {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  return g.AudioContext ?? g.webkitAudioContext;
};

const createBrowserSpeakingMonitor = (
  stream: MediaStream,
  onSpeakingChange: (speaking: boolean) => void,
): (() => void) => {
  const AudioCtx = getAudioContextCtor();
  if (!AudioCtx || stream.getAudioTracks().length === 0) {
    return () => {};
  }

  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode;
  let analyser: AnalyserNode;
  try {
    context = new AudioCtx();
    source = context.createMediaStreamSource(stream);
    analyser = context.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
  } catch {
    if (context) {
      try {
        const closeResult = context.close();
        if (closeResult && typeof closeResult.catch === 'function') {
          void closeResult.catch(() => {});
        }
      } catch {
        // Ignore close errors on partially initialized AudioContext.
      }
    }
    return () => {};
  }

  const samples = new Uint8Array(analyser.fftSize);
  let speaking = false;
  let silentTicks = 0;

  const timer = setInterval(() => {
    const hasEnabledAudio = stream
      .getAudioTracks()
      .some(track => track.enabled && track.readyState !== 'ended');
    if (!hasEnabledAudio) {
      if (speaking) {
        speaking = false;
        silentTicks = 0;
        onSpeakingChange(false);
      }
      return;
    }

    analyser.getByteTimeDomainData(samples);
    let sumSquares = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const normalized = (samples[i] - 128) / 128;
      sumSquares += normalized * normalized;
    }
    const rms = Math.sqrt(sumSquares / samples.length);

    if (rms >= SPEAKING_RMS_THRESHOLD) {
      silentTicks = 0;
      if (!speaking) {
        speaking = true;
        onSpeakingChange(true);
      }
    } else if (speaking) {
      silentTicks += 1;
      if (silentTicks >= SPEAKING_SILENCE_TICKS) {
        speaking = false;
        silentTicks = 0;
        onSpeakingChange(false);
      }
    }
  }, SPEAKING_POLL_MS);

  return () => {
    clearInterval(timer);
    if (speaking) {
      speaking = false;
      onSpeakingChange(false);
    }
    try {
      source.disconnect();
    } catch {
      // Ignore disconnect errors on shutdown.
    }
    void context.close().catch(() => {});
  };
};

export const createBrowserWebRtcAdapter = (): WebRtcAdapter => ({
  supportsSFrame: isSFrameTransformSupported,
  createPeerConnection: iceServers => {
    const config: RTCConfiguration = {
      iceServers: iceServers.map(server => ({
        urls: [...server.urls],
        ...(server.username !== undefined ? { username: server.username } : {}),
        ...(server.credential !== undefined
          ? { credential: server.credential }
          : {}),
      })),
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
    const videoInputs: MediaDeviceOption[] = [];
    let audioCounter = 1;
    let videoCounter = 1;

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
        videoInputs.push({
          deviceId: device.deviceId,
          label: device.label.trim() || `Fotocamera ${videoCounter}`,
          kind: 'videoinput',
        });
        videoCounter += 1;
      }
    }
    return { audioInputs, videoInputs };
  },
  createSpeakingMonitor: createBrowserSpeakingMonitor,
});

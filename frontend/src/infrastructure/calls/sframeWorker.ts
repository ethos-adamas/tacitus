import { fromBase64Url } from '../encoding/base64Url';
import {
  createSFrameReceiver,
  createSFrameSender,
  decryptH264AnnexBFrame,
  decryptVp8Frame,
  deriveMediaKindEpochSecret,
  detectVideoCodecKind,
  encryptH264AnnexBFrame,
  encryptVp8Frame,
  SFRAME_SECRET_LEN,
  SFrameError,
  type SFrameMediaKind,
  type SFrameReceiverState,
  type SFrameSenderState,
  type VideoCodecHint,
  type VideoCodecPayloadTypeMap,
} from './sframeCodec';

export type { VideoCodecHint, VideoCodecPayloadTypeMap } from './sframeCodec';

export type EncodedRtcFrameMetadataLike = {
  payloadType?: number;
};

export type EncodedRtcFrameLike = {
  data: ArrayBuffer;
  type?: 'key' | 'delta' | 'empty';
  getMetadata?: () => EncodedRtcFrameMetadataLike | undefined;
};

export type RtcTransformOperation = 'encrypt' | 'decrypt';

export type RtcTransformTransformerLike = {
  readable: ReadableStream<EncodedRtcFrameLike>;
  writable: WritableStream<EncodedRtcFrameLike>;
  options?: {
    operation?: RtcTransformOperation;
    kind?: SFrameMediaKind;
  };
  generateKeyFrame?: (rid?: string) => Promise<number> | Promise<void> | void;
  sendKeyFrameRequest?: () => Promise<void> | void;
};

export type RtcTransformEventLike = Event & {
  transformer: RtcTransformTransformerLike;
};

export type SFrameWorkerControlMessage =
  | {
      type: 'set-sender-key';
      epochSecretB64: string;
      keyId: number;
    }
  | {
      type: 'set-receiver-key';
      epochSecretB64: string;
      keyId: number;
    }
  | {
      type: 'set-passthrough';
      enabled: boolean;
    }
  | {
      type: 'set-video-codec';
      codec: VideoCodecHint;
    }
  | {
      type: 'set-video-codec-map';
      codecMap: VideoCodecPayloadTypeMap;
      primaryCodec?: VideoCodecHint;
    }
  | {
      type: 'request-keyframe';
    }
  | {
      type: 'clear-keys';
    };

export type SFrameWorkerRuntimeOptions = {
  now?: () => number;
};

export type SFrameWorkerRuntime = {
  handleMessage: (message: unknown) => Promise<void>;
  handleRtcTransform: (
    transformer: RtcTransformTransformerLike,
  ) => Promise<void>;
  dispose: () => void;
};

type StoredReceiverEpochKey = {
  rawSecret: Uint8Array<ArrayBuffer>;
  audioSecret: Uint8Array<ArrayBuffer>;
  videoSecret: Uint8Array<ArrayBuffer>;
  screenSecret: Uint8Array<ArrayBuffer>;
  keyId: number;
};

type DecryptStreamSlot = {
  transformer: RtcTransformTransformerLike;
  kind?: SFrameMediaKind;
  receivers: Partial<Record<SFrameMediaKind, SFrameReceiverState>>;
  lastKeyFrameRequestAt?: number;
};

const KEY_ID_MASK = 0x07;
const KEYFRAME_REQUEST_MIN_INTERVAL_MS = 1000;
const RTP_PAYLOAD_TYPE_PATTERN = /^\d+$/;
const MAX_RTP_PAYLOAD_TYPE = 127;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isValidCodecMapRecord = (
  value: unknown,
): value is VideoCodecPayloadTypeMap => {
  if (!isPlainRecord(value)) return false;
  for (const entryValue of Object.values(value)) {
    if (typeof entryValue !== 'string') return false;
  }
  return true;
};

const populateVideoCodecMap = (
  target: Map<number, VideoCodecHint>,
  codecMap: VideoCodecPayloadTypeMap,
): void => {
  target.clear();
  for (const [rawPt, rawCodec] of Object.entries(codecMap)) {
    if (!RTP_PAYLOAD_TYPE_PATTERN.test(rawPt)) continue;
    const pt = Number(rawPt);
    if (!Number.isInteger(pt) || pt < 0 || pt > MAX_RTP_PAYLOAD_TYPE) {
      continue;
    }
    const trimmed = rawCodec.trim();
    if (!trimmed) continue;
    target.set(pt, trimmed);
  }
};

const readFramePayloadType = (
  frame: EncodedRtcFrameLike,
): number | undefined => {
  if (typeof frame.getMetadata !== 'function') return undefined;
  try {
    const payloadType = frame.getMetadata()?.payloadType;
    return typeof payloadType === 'number' && Number.isInteger(payloadType)
      ? payloadType
      : undefined;
  } catch {
    return undefined;
  }
};

const constantTimeEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
};

const getGlobalFrameCtor = (
  name: 'RTCEncodedAudioFrame' | 'RTCEncodedVideoFrame',
): (new (...args: never[]) => unknown) | undefined => {
  const ctor = (globalThis as Record<string, unknown>)[name];
  return typeof ctor === 'function'
    ? (ctor as new (...args: never[]) => unknown)
    : undefined;
};

const isVideoMediaKind = (kind?: SFrameMediaKind): boolean =>
  kind === 'video' || kind === 'screen';

const resolveFrameMediaKind = (
  frame: EncodedRtcFrameLike,
  optionKind?: SFrameMediaKind,
): SFrameMediaKind => {
  if (optionKind === 'screen') {
    return 'screen';
  }
  if (
    frame.type === 'key' ||
    frame.type === 'delta' ||
    frame.type === 'empty'
  ) {
    return 'video';
  }
  const VideoCtor = getGlobalFrameCtor('RTCEncodedVideoFrame');
  if (VideoCtor && frame instanceof VideoCtor) {
    return 'video';
  }
  const AudioCtor = getGlobalFrameCtor('RTCEncodedAudioFrame');
  if (AudioCtor && frame instanceof AudioCtor) {
    return 'audio';
  }
  if (optionKind === 'video' || optionKind === 'audio') {
    return optionKind;
  }
  return 'audio';
};

const triggerGenerateKeyFrame = (
  transformer: RtcTransformTransformerLike,
): void => {
  if (typeof transformer.generateKeyFrame !== 'function') return;
  try {
    const result = transformer.generateKeyFrame();
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      void (result as Promise<unknown>).catch(() => {});
    }
  } catch {
    // Ignore generateKeyFrame errors on closing or unsupported transformers.
  }
};

const triggerSendKeyFrameRequest = (
  transformer: RtcTransformTransformerLike,
): void => {
  if (typeof transformer.sendKeyFrameRequest !== 'function') return;
  try {
    const result = transformer.sendKeyFrameRequest();
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      void (result as Promise<unknown>).catch(() => {});
    }
  } catch {
    // Ignore sendKeyFrameRequest errors on closing or unsupported transformers.
  }
};

const isControlMessage = (
  value: unknown,
): value is SFrameWorkerControlMessage => {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.type === 'clear-keys' || record.type === 'request-keyframe') {
    return true;
  }
  if (
    record.type === 'set-passthrough' &&
    typeof record.enabled === 'boolean'
  ) {
    return true;
  }
  if (record.type === 'set-video-codec' && typeof record.codec === 'string') {
    return true;
  }
  if (
    record.type === 'set-video-codec-map' &&
    isValidCodecMapRecord(record.codecMap) &&
    (record.primaryCodec === undefined ||
      typeof record.primaryCodec === 'string')
  ) {
    return true;
  }
  if (
    (record.type === 'set-sender-key' || record.type === 'set-receiver-key') &&
    typeof record.epochSecretB64 === 'string' &&
    typeof record.keyId === 'number' &&
    Number.isInteger(record.keyId)
  ) {
    return true;
  }
  return false;
};

const zeroStoredKey = (entry: StoredReceiverEpochKey): void => {
  entry.rawSecret.fill(0);
  entry.audioSecret.fill(0);
  entry.videoSecret.fill(0);
  entry.screenSecret.fill(0);
};

const secretForKind = (
  entry: StoredReceiverEpochKey,
  kind: SFrameMediaKind,
): Uint8Array<ArrayBuffer> => {
  if (kind === 'screen') return entry.screenSecret;
  if (kind === 'video') return entry.videoSecret;
  return entry.audioSecret;
};

export const createSFrameWorkerRuntime = (
  options?: SFrameWorkerRuntimeOptions,
): SFrameWorkerRuntime => {
  const now = options?.now ?? Date.now;
  let audioSender: SFrameSenderState | undefined;
  let videoSender: SFrameSenderState | undefined;
  let screenSender: SFrameSenderState | undefined;
  let passthrough = false;
  let hintedVideoCodec: VideoCodecHint | undefined;
  const videoCodecByPayloadType = new Map<number, VideoCodecHint>();
  let disposed = false;
  let receiverKeyHistory: StoredReceiverEpochKey[] = [];
  const decryptStreams = new Set<DecryptStreamSlot>();
  const videoEncryptTransformers = new Set<RtcTransformTransformerLike>();
  const videoDecryptSlots = new Set<DecryptStreamSlot>();
  let keyUpdateQueue: Promise<void> = Promise.resolve();

  const clearReceiverKeyHistory = () => {
    for (const entry of receiverKeyHistory) {
      zeroStoredKey(entry);
    }
    receiverKeyHistory = [];
  };

  const disposeSlotReceivers = (slot: DecryptStreamSlot) => {
    slot.receivers.audio?.dispose();
    slot.receivers.audio = undefined;
    slot.receivers.video?.dispose();
    slot.receivers.video = undefined;
    slot.receivers.screen?.dispose();
    slot.receivers.screen = undefined;
  };

  const clearAllDecryptReceivers = () => {
    for (const slot of decryptStreams) {
      disposeSlotReceivers(slot);
    }
  };

  const requestKeyFrameRateLimited = (slot: DecryptStreamSlot): void => {
    const currentNow = now();
    if (
      slot.lastKeyFrameRequestAt !== undefined &&
      currentNow - slot.lastKeyFrameRequestAt < KEYFRAME_REQUEST_MIN_INTERVAL_MS
    ) {
      return;
    }
    slot.lastKeyFrameRequestAt = currentNow;
    triggerSendKeyFrameRequest(slot.transformer);
  };

  const isLatestReceiverKeySame = (
    secret: Uint8Array,
    maskedId: number,
  ): boolean => {
    const latest = receiverKeyHistory.at(-1);
    return (
      latest !== undefined &&
      latest.keyId === maskedId &&
      constantTimeEqual(latest.rawSecret, secret)
    );
  };

  const recordReceiverEpochKey = (entry: StoredReceiverEpochKey): void => {
    const latest = receiverKeyHistory.at(-1);
    if (!latest || latest.keyId === entry.keyId) {
      if (latest) {
        zeroStoredKey(latest);
        receiverKeyHistory[receiverKeyHistory.length - 1] = entry;
      } else {
        receiverKeyHistory.push(entry);
      }
      return;
    }
    if (receiverKeyHistory.length >= 2) {
      zeroStoredKey(receiverKeyHistory[0]);
      receiverKeyHistory.shift();
    }
    receiverKeyHistory.push(entry);
  };

  const buildReceiverFromHistory = async (
    kind: SFrameMediaKind,
  ): Promise<SFrameReceiverState | undefined> => {
    if (receiverKeyHistory.length === 0 || disposed) return undefined;
    const rx = await createSFrameReceiver();
    try {
      for (const entry of receiverKeyHistory) {
        await rx.setEpochKey(secretForKind(entry, kind), entry.keyId);
      }
      if (disposed) {
        rx.dispose();
        return undefined;
      }
      return rx;
    } catch {
      rx.dispose();
      return undefined;
    }
  };

  const enqueueControl = (op: () => Promise<void>): Promise<void> => {
    keyUpdateQueue = keyUpdateQueue.then(op).catch(() => {
      // Ignore malformed key updates without crashing active media transforms.
    });
    return keyUpdateQueue;
  };

  type QueuedControlMessage = Exclude<
    SFrameWorkerControlMessage,
    { type: 'set-video-codec' | 'set-video-codec-map' | 'request-keyframe' }
  >;

  type SyncVideoCodecControlMessage = Extract<
    SFrameWorkerControlMessage,
    { type: 'set-video-codec' | 'set-video-codec-map' }
  >;

  const resolveVideoCodecHint = (
    frame: EncodedRtcFrameLike,
  ): VideoCodecHint | undefined => {
    const pt = readFramePayloadType(frame);
    return (
      (pt !== undefined ? videoCodecByPayloadType.get(pt) : undefined) ??
      hintedVideoCodec
    );
  };

  const applyVideoCodecHintSync = (
    message: SyncVideoCodecControlMessage,
  ): void => {
    if (disposed) return;
    const hadHintedCodec = hintedVideoCodec !== undefined;
    const hadCodecMap = videoCodecByPayloadType.size > 0;

    if (message.type === 'set-video-codec') {
      hintedVideoCodec = message.codec.trim() || undefined;
    } else {
      populateVideoCodecMap(videoCodecByPayloadType, message.codecMap);
      if (message.primaryCodec !== undefined) {
        hintedVideoCodec = message.primaryCodec.trim() || undefined;
      }
    }

    const hasHintedCodec = hintedVideoCodec !== undefined;
    const hasCodecMap = videoCodecByPayloadType.size > 0;
    const transitionedFromEmpty =
      (!hadHintedCodec && hasHintedCodec) || (!hadCodecMap && hasCodecMap);

    if (
      transitionedFromEmpty &&
      (videoSender !== undefined || screenSender !== undefined)
    ) {
      for (const transformer of videoEncryptTransformers) {
        triggerGenerateKeyFrame(transformer);
      }
    }
  };

  const applyMessage = async (message: QueuedControlMessage) => {
    if (disposed) return;
    if (message.type === 'clear-keys') {
      passthrough = false;
      hintedVideoCodec = undefined;
      videoCodecByPayloadType.clear();
      audioSender?.dispose();
      audioSender = undefined;
      videoSender?.dispose();
      videoSender = undefined;
      screenSender?.dispose();
      screenSender = undefined;
      clearReceiverKeyHistory();
      clearAllDecryptReceivers();
      return;
    }
    if (message.type === 'set-passthrough') {
      passthrough = message.enabled;
      return;
    }

    const secret = fromBase64Url(message.epochSecretB64);
    try {
      if (secret.byteLength !== SFRAME_SECRET_LEN) {
        return;
      }
      if (message.type === 'set-sender-key') {
        const [audioSecret, videoSecret, screenSecret] = await Promise.all([
          deriveMediaKindEpochSecret(secret, 'audio'),
          deriveMediaKindEpochSecret(secret, 'video'),
          deriveMediaKindEpochSecret(secret, 'screen'),
        ]);
        try {
          const [nextAudioSender, nextVideoSender, nextScreenSender] =
            await Promise.all([
              createSFrameSender(audioSecret, message.keyId),
              createSFrameSender(videoSecret, message.keyId),
              createSFrameSender(screenSecret, message.keyId),
            ]);
          if (disposed) {
            nextAudioSender.dispose();
            nextVideoSender.dispose();
            nextScreenSender.dispose();
            return;
          }
          audioSender?.dispose();
          videoSender?.dispose();
          screenSender?.dispose();
          audioSender = nextAudioSender;
          videoSender = nextVideoSender;
          screenSender = nextScreenSender;
          for (const transformer of videoEncryptTransformers) {
            triggerGenerateKeyFrame(transformer);
          }
        } finally {
          audioSecret.fill(0);
          videoSecret.fill(0);
          screenSecret.fill(0);
        }
        return;
      }

      const maskedId = message.keyId & KEY_ID_MASK;
      if (isLatestReceiverKeySame(secret, maskedId)) {
        return;
      }
      const [audioSecret, videoSecret, screenSecret] = await Promise.all([
        deriveMediaKindEpochSecret(secret, 'audio'),
        deriveMediaKindEpochSecret(secret, 'video'),
        deriveMediaKindEpochSecret(secret, 'screen'),
      ]);
      if (disposed) {
        audioSecret.fill(0);
        videoSecret.fill(0);
        screenSecret.fill(0);
        return;
      }
      const rawSecretCopy = new Uint8Array(secret.byteLength);
      rawSecretCopy.set(secret);
      const entry: StoredReceiverEpochKey = {
        rawSecret: rawSecretCopy,
        audioSecret,
        videoSecret,
        screenSecret,
        keyId: maskedId,
      };
      recordReceiverEpochKey(entry);

      const targets = Array.from(decryptStreams);
      await Promise.all(
        targets.map(async slot => {
          if (!decryptStreams.has(slot) || disposed) return;
          const kindsToUpdate = new Set<SFrameMediaKind>();
          if (slot.kind) kindsToUpdate.add(slot.kind);
          if (slot.receivers.audio) kindsToUpdate.add('audio');
          if (slot.receivers.video) kindsToUpdate.add('video');
          if (slot.receivers.screen) kindsToUpdate.add('screen');

          for (const kind of kindsToUpdate) {
            const existing = slot.receivers[kind];
            const kindSecret = secretForKind(entry, kind);
            if (existing) {
              await existing.setEpochKey(kindSecret, maskedId);
            } else {
              const created = await buildReceiverFromHistory(kind);
              if (!created) continue;
              if (!decryptStreams.has(slot) || disposed) {
                created.dispose();
                return;
              }
              slot.receivers[kind] = created;
            }
          }
        }),
      );

      for (const slot of videoDecryptSlots) {
        if (decryptStreams.has(slot) && !disposed) {
          requestKeyFrameRateLimited(slot);
        }
      }
    } finally {
      secret.fill(0);
    }
  };

  const handleMessage = (raw: unknown): Promise<void> => {
    if (disposed || !isControlMessage(raw)) return Promise.resolve();
    if (raw.type === 'set-video-codec' || raw.type === 'set-video-codec-map') {
      applyVideoCodecHintSync(raw);
      return Promise.resolve();
    }
    if (raw.type === 'request-keyframe') {
      for (const transformer of videoEncryptTransformers) {
        triggerGenerateKeyFrame(transformer);
      }
      for (const slot of videoDecryptSlots) {
        if (decryptStreams.has(slot) && !disposed) {
          requestKeyFrameRateLimited(slot);
        }
      }
      return Promise.resolve();
    }
    return enqueueControl(() => applyMessage(raw));
  };

  const ensureSlotReceiver = async (
    slot: DecryptStreamSlot,
    kind: SFrameMediaKind,
  ): Promise<SFrameReceiverState | undefined> => {
    const existing = slot.receivers[kind];
    if (existing) return existing;
    if (receiverKeyHistory.length === 0) return undefined;
    await enqueueControl(async () => {
      if (disposed || !decryptStreams.has(slot) || slot.receivers[kind]) return;
      const created = await buildReceiverFromHistory(kind);
      if (created) {
        if (disposed || !decryptStreams.has(slot) || slot.receivers[kind]) {
          created.dispose();
          return;
        }
        slot.receivers[kind] = created;
      }
    });
    return slot.receivers[kind];
  };

  const handleRtcTransform = async (
    transformer: RtcTransformTransformerLike,
  ): Promise<void> => {
    const operation = transformer.options?.operation;
    if (operation !== 'encrypt' && operation !== 'decrypt') {
      return;
    }

    const optionKind = transformer.options?.kind;
    if (operation === 'encrypt' && isVideoMediaKind(optionKind)) {
      videoEncryptTransformers.add(transformer);
    }

    const decryptSlot: DecryptStreamSlot | undefined =
      operation === 'decrypt'
        ? {
            transformer,
            kind: optionKind,
            receivers: {},
          }
        : undefined;

    if (decryptSlot) {
      if (isVideoMediaKind(optionKind)) {
        videoDecryptSlots.add(decryptSlot);
      }
      await enqueueControl(async () => {
        if (disposed) return;
        decryptStreams.add(decryptSlot);
        if (optionKind && receiverKeyHistory.length > 0) {
          const rx = await buildReceiverFromHistory(optionKind);
          if (rx) {
            if (disposed || !decryptStreams.has(decryptSlot)) {
              rx.dispose();
              return;
            }
            decryptSlot.receivers[optionKind] = rx;
          }
        }
      });
    }

    const transformStream = new TransformStream<
      EncodedRtcFrameLike,
      EncodedRtcFrameLike
    >({
      transform: async (frame, controller) => {
        const frameKind = resolveFrameMediaKind(frame, optionKind);
        const isVideoFrame = isVideoMediaKind(frameKind);

        if (operation === 'encrypt') {
          if (isVideoFrame) {
            videoEncryptTransformers.add(transformer);
          } else {
            videoEncryptTransformers.delete(transformer);
          }
        }
        if (decryptSlot) {
          decryptSlot.kind = frameKind;
          if (isVideoFrame) {
            videoDecryptSlots.add(decryptSlot);
          } else {
            videoDecryptSlots.delete(decryptSlot);
          }
        }

        if (passthrough) {
          controller.enqueue(frame);
          return;
        }

        if (operation === 'encrypt') {
          const activeSender =
            frameKind === 'screen'
              ? screenSender
              : frameKind === 'video'
                ? videoSender
                : audioSender;
          if (!activeSender) {
            // Never forward unencrypted frames before a sender key is installed.
            return;
          }
          try {
            const raw = new Uint8Array(frame.data);
            let encrypted: Uint8Array<ArrayBuffer>;
            if (isVideoFrame) {
              const codecKind = detectVideoCodecKind(
                raw,
                resolveVideoCodecHint(frame),
              );
              if (codecKind === 'h264') {
                encrypted = await encryptH264AnnexBFrame(activeSender, raw);
              } else if (codecKind === 'vp8') {
                const isKey =
                  frame.type !== undefined ? frame.type === 'key' : undefined;
                encrypted = await encryptVp8Frame(activeSender, raw, isKey);
              } else {
                controller.enqueue(frame);
                return;
              }
            } else {
              encrypted = await activeSender.encryptFrame(raw);
            }
            frame.data = encrypted.buffer.slice(
              encrypted.byteOffset,
              encrypted.byteOffset + encrypted.byteLength,
            );
            controller.enqueue(frame);
          } catch {
            // Drop frame on encryption error; never leak plaintext.
          }
          return;
        }

        if (!decryptSlot) return;
        const activeReceiver = await ensureSlotReceiver(decryptSlot, frameKind);
        if (!activeReceiver) {
          // Drop unauthenticated frames until a receiver key is installed.
          return;
        }
        try {
          const raw = new Uint8Array(frame.data);
          let decrypted: Uint8Array<ArrayBuffer>;
          if (isVideoFrame) {
            const codecKind = detectVideoCodecKind(
              raw,
              resolveVideoCodecHint(frame),
            );
            if (codecKind === 'h264') {
              decrypted = await decryptH264AnnexBFrame(activeReceiver, raw);
            } else if (codecKind === 'vp8') {
              const isKey =
                frame.type !== undefined ? frame.type === 'key' : undefined;
              decrypted = await decryptVp8Frame(activeReceiver, raw, isKey);
            } else {
              controller.enqueue(frame);
              return;
            }
          } else {
            decrypted = await activeReceiver.decryptFrame(raw);
          }
          frame.data = decrypted.buffer.slice(
            decrypted.byteOffset,
            decrypted.byteOffset + decrypted.byteLength,
          );
          controller.enqueue(frame);
        } catch (err) {
          if (
            isVideoFrame &&
            err instanceof SFrameError &&
            (err.code === 'UnknownKeyId' || err.code === 'DecryptionFailed')
          ) {
            requestKeyFrameRateLimited(decryptSlot);
          }
          // Drop tampered, replayed, or unknown-epoch frames without breaking stream.
        }
      },
    });

    try {
      await transformer.readable
        .pipeThrough(transformStream)
        .pipeTo(transformer.writable);
    } catch {
      // Stream closed when peer connection or track ends.
    } finally {
      videoEncryptTransformers.delete(transformer);
      if (decryptSlot) {
        videoDecryptSlots.delete(decryptSlot);
        decryptStreams.delete(decryptSlot);
        disposeSlotReceivers(decryptSlot);
      }
    }
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    passthrough = false;
    hintedVideoCodec = undefined;
    videoCodecByPayloadType.clear();
    audioSender?.dispose();
    audioSender = undefined;
    videoSender?.dispose();
    videoSender = undefined;
    screenSender?.dispose();
    screenSender = undefined;
    clearReceiverKeyHistory();
    clearAllDecryptReceivers();
    decryptStreams.clear();
    videoEncryptTransformers.clear();
    videoDecryptSlots.clear();
  };

  return {
    handleMessage,
    handleRtcTransform,
    dispose,
  };
};

type DedicatedWorkerGlobalLike = {
  addEventListener: (type: string, listener: (event: Event) => void) => void;
  postMessage?: (message: unknown) => void;
};

const isDedicatedWorkerScope = (): boolean =>
  typeof window === 'undefined' &&
  typeof self !== 'undefined' &&
  typeof (self as unknown as DedicatedWorkerGlobalLike).addEventListener ===
    'function';

if (isDedicatedWorkerScope()) {
  const workerGlobal = self as unknown as DedicatedWorkerGlobalLike;
  const runtime = createSFrameWorkerRuntime();

  workerGlobal.addEventListener('message', event => {
    const messageEvent = event as MessageEvent<unknown>;
    void runtime.handleMessage(messageEvent.data);
  });

  workerGlobal.addEventListener('rtctransform', event => {
    const rtcEvent = event as RtcTransformEventLike;
    void runtime.handleRtcTransform(rtcEvent.transformer);
  });
}

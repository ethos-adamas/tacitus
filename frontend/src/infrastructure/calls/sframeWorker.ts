import { fromBase64Url } from '../encoding/base64Url';
import {
  createSFrameReceiver,
  createSFrameSender,
  SFRAME_SECRET_LEN,
  type SFrameReceiverState,
  type SFrameSenderState,
} from './sframeCodec';

export type EncodedRtcFrameLike = {
  data: ArrayBuffer;
};

export type RtcTransformOperation = 'encrypt' | 'decrypt';

export type RtcTransformTransformerLike = {
  readable: ReadableStream<EncodedRtcFrameLike>;
  writable: WritableStream<EncodedRtcFrameLike>;
  options?: {
    operation?: RtcTransformOperation;
  };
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
      type: 'clear-keys';
    };

export type SFrameWorkerRuntime = {
  handleMessage: (message: unknown) => Promise<void>;
  handleRtcTransform: (
    transformer: RtcTransformTransformerLike,
  ) => Promise<void>;
  dispose: () => void;
};

type StoredReceiverEpochKey = {
  epochSecret: Uint8Array<ArrayBuffer>;
  keyId: number;
};

type DecryptStreamSlot = {
  receiver?: SFrameReceiverState;
};

const KEY_ID_MASK = 0x07;

const constantTimeEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
};

const isControlMessage = (
  value: unknown,
): value is SFrameWorkerControlMessage => {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.type === 'clear-keys') return true;
  if (
    record.type === 'set-passthrough' &&
    typeof record.enabled === 'boolean'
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

export const createSFrameWorkerRuntime = (): SFrameWorkerRuntime => {
  let sender: SFrameSenderState | undefined;
  let passthrough = false;
  let disposed = false;
  let receiverKeyHistory: StoredReceiverEpochKey[] = [];
  const decryptStreams = new Set<DecryptStreamSlot>();
  let keyUpdateQueue: Promise<void> = Promise.resolve();

  const clearReceiverKeyHistory = () => {
    for (const entry of receiverKeyHistory) {
      entry.epochSecret.fill(0);
    }
    receiverKeyHistory = [];
  };

  const clearAllDecryptReceivers = () => {
    for (const slot of decryptStreams) {
      slot.receiver?.dispose();
      slot.receiver = undefined;
    }
  };

  const recordReceiverEpochKey = (
    secret: Uint8Array,
    keyId: number,
  ): boolean => {
    const maskedId = keyId & KEY_ID_MASK;
    const latest = receiverKeyHistory.at(-1);
    if (
      latest &&
      latest.keyId === maskedId &&
      constantTimeEqual(latest.epochSecret, secret)
    ) {
      return false;
    }
    const secretCopy = new Uint8Array(secret.byteLength);
    secretCopy.set(secret);
    if (!latest || latest.keyId === maskedId) {
      latest?.epochSecret.fill(0);
      if (latest) {
        receiverKeyHistory[receiverKeyHistory.length - 1] = {
          epochSecret: secretCopy,
          keyId: maskedId,
        };
      } else {
        receiverKeyHistory.push({
          epochSecret: secretCopy,
          keyId: maskedId,
        });
      }
      return true;
    }
    if (receiverKeyHistory.length >= 2) {
      receiverKeyHistory[0].epochSecret.fill(0);
      receiverKeyHistory.shift();
    }
    receiverKeyHistory.push({
      epochSecret: secretCopy,
      keyId: maskedId,
    });
    return true;
  };

  const enqueueControl = (op: () => Promise<void>): Promise<void> => {
    keyUpdateQueue = keyUpdateQueue.then(op).catch(() => {
      // Ignore malformed key updates without crashing active media transforms.
    });
    return keyUpdateQueue;
  };

  const applyMessage = async (message: SFrameWorkerControlMessage) => {
    if (disposed) return;
    if (message.type === 'clear-keys') {
      passthrough = false;
      sender?.dispose();
      sender = undefined;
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
        const nextSender = await createSFrameSender(secret, message.keyId);
        if (disposed) {
          nextSender.dispose();
          return;
        }
        sender?.dispose();
        sender = nextSender;
      } else {
        const changed = recordReceiverEpochKey(secret, message.keyId);
        if (!changed) return;
        const targets = Array.from(decryptStreams);
        await Promise.all(
          targets.map(async slot => {
            if (!decryptStreams.has(slot) || disposed) return;
            if (slot.receiver) {
              await slot.receiver.setEpochKey(secret, message.keyId);
            } else {
              const created = await createSFrameReceiver(secret, message.keyId);
              if (!decryptStreams.has(slot) || disposed) {
                created.dispose();
                return;
              }
              slot.receiver = created;
            }
          }),
        );
      }
    } finally {
      secret.fill(0);
    }
  };

  const handleMessage = (raw: unknown): Promise<void> => {
    if (!isControlMessage(raw)) return Promise.resolve();
    return enqueueControl(() => applyMessage(raw));
  };

  const handleRtcTransform = async (
    transformer: RtcTransformTransformerLike,
  ): Promise<void> => {
    const operation = transformer.options?.operation;
    if (operation !== 'encrypt' && operation !== 'decrypt') {
      return;
    }

    const decryptSlot: DecryptStreamSlot | undefined =
      operation === 'decrypt' ? {} : undefined;

    if (decryptSlot) {
      await enqueueControl(async () => {
        if (disposed) return;
        if (receiverKeyHistory.length > 0) {
          const rx = await createSFrameReceiver();
          try {
            for (const entry of receiverKeyHistory) {
              await rx.setEpochKey(entry.epochSecret, entry.keyId);
            }
            if (disposed) {
              rx.dispose();
              return;
            }
            decryptSlot.receiver = rx;
          } catch {
            rx.dispose();
            return;
          }
        }
        decryptStreams.add(decryptSlot);
      });
    }

    const transformStream = new TransformStream<
      EncodedRtcFrameLike,
      EncodedRtcFrameLike
    >({
      transform: async (frame, controller) => {
        if (passthrough) {
          controller.enqueue(frame);
          return;
        }
        if (operation === 'encrypt') {
          const activeSender = sender;
          if (!activeSender) {
            // Never forward unencrypted frames before a sender key is installed.
            return;
          }
          try {
            const encrypted = await activeSender.encryptFrame(
              new Uint8Array(frame.data),
            );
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

        const activeReceiver = decryptSlot?.receiver;
        if (!activeReceiver) {
          // Drop unauthenticated frames until a receiver key is installed.
          return;
        }
        try {
          const decrypted = await activeReceiver.decryptFrame(
            new Uint8Array(frame.data),
          );
          frame.data = decrypted.buffer.slice(
            decrypted.byteOffset,
            decrypted.byteOffset + decrypted.byteLength,
          );
          controller.enqueue(frame);
        } catch {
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
      if (decryptSlot) {
        decryptStreams.delete(decryptSlot);
        decryptSlot.receiver?.dispose();
        decryptSlot.receiver = undefined;
      }
    }
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    passthrough = false;
    sender?.dispose();
    sender = undefined;
    clearReceiverKeyHistory();
    clearAllDecryptReceivers();
    decryptStreams.clear();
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

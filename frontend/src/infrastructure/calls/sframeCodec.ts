const textEncoder = new TextEncoder();

export const SFRAME_HKDF_SALT = textEncoder.encode('tacitus-sframe-v4');
export const SFRAME_KEY_INFO = textEncoder.encode('aes-128-gcm-key');
export const SFRAME_IV_INFO = textEncoder.encode('aes-128-gcm-iv');
export const SFRAME_RATCHET_SALT = textEncoder.encode(
  'tacitus-sframe-ratchet-v4',
);
export const SFRAME_RATCHET_INFO = textEncoder.encode('next-epoch');
export const SFRAME_PEER_HKDF_SALT = textEncoder.encode(
  'tacitus-sframe-peer-v4',
);
export const SFRAME_REPLAY_WINDOW = 128n;
export const SFRAME_SECRET_LEN = 32;

const AES_GCM_TAG_LEN = 16;
const KEY_ID_MASK = 0x07;
const RESERVED_BITS_MASK = 0x03;
const U64_MAX = 0xffff_ffff_ffff_ffffn;
const BITMAP_MASK_128 = (1n << 128n) - 1n;

export type SFrameErrorCode =
  | 'CounterOverflow'
  | 'InvalidHeader'
  | 'UnknownKeyId'
  | 'ReplayDetected'
  | 'EncryptionFailed'
  | 'DecryptionFailed'
  | 'InvalidSecret';

export class SFrameError extends Error {
  readonly code: SFrameErrorCode;

  constructor(code: SFrameErrorCode, message: string) {
    super(message);
    this.name = 'SFrameError';
    this.code = code;
  }
}

const toOwnedBuffer = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
};

const constantTimeEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
};

const requireEpochSecret = (
  epochSecret: Uint8Array,
): Uint8Array<ArrayBuffer> => {
  if (epochSecret.byteLength !== SFRAME_SECRET_LEN) {
    throw new SFrameError(
      'InvalidSecret',
      'SFrame epoch secret must be exactly 32 bytes',
    );
  }
  return toOwnedBuffer(epochSecret);
};

export const encodeSFrameCounter = (
  counter: bigint,
): Uint8Array<ArrayBuffer> => {
  if (counter < 0n || counter > U64_MAX) {
    throw new SFrameError('CounterOverflow', 'sframe counter overflow');
  }
  if (counter === 0n) {
    return new Uint8Array([0x00]);
  }
  const bytes: number[] = [];
  let value = counter;
  while (value > 0n) {
    bytes.push(Number(value & 0xffn));
    value >>= 8n;
  }
  bytes.reverse();
  return new Uint8Array(bytes);
};

export const decodeSFrameCounter = (ctrBytes: Uint8Array): bigint => {
  if (ctrBytes.length === 0 || ctrBytes.length > 8) {
    throw new SFrameError('InvalidHeader', 'invalid sframe header');
  }
  if (ctrBytes.length > 1 && ctrBytes[0] === 0) {
    throw new SFrameError('InvalidHeader', 'invalid sframe header');
  }
  let value = 0n;
  for (const byte of ctrBytes) {
    value = (value << 8n) | BigInt(byte);
  }
  return value;
};

const deriveNonce = (
  baseIv: Uint8Array,
  counter: bigint,
): Uint8Array<ArrayBuffer> => {
  const nonce = new Uint8Array(12);
  nonce.set(baseIv);
  for (let i = 0; i < 8; i += 1) {
    const shift = BigInt((7 - i) * 8);
    nonce[4 + i] ^= Number((counter >> shift) & 0xffn);
  }
  return nonce;
};

export const deriveSFrameEpochMaterial = async (
  epochSecret: Uint8Array,
): Promise<{
  rawKey: Uint8Array<ArrayBuffer>;
  baseIv: Uint8Array<ArrayBuffer>;
  aesKey: CryptoKey;
}> => {
  const secretCopy = requireEpochSecret(epochSecret);
  const ikm = await crypto.subtle.importKey('raw', secretCopy, 'HKDF', false, [
    'deriveBits',
  ]);
  const [keyBits, ivBits] = await Promise.all([
    crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: toOwnedBuffer(SFRAME_HKDF_SALT),
        info: toOwnedBuffer(SFRAME_KEY_INFO),
      },
      ikm,
      128,
    ),
    crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: toOwnedBuffer(SFRAME_HKDF_SALT),
        info: toOwnedBuffer(SFRAME_IV_INFO),
      },
      ikm,
      96,
    ),
  ]);
  const rawKey = new Uint8Array(keyBits);
  const baseIv = new Uint8Array(ivBits);
  const aesKey = await crypto.subtle.importKey(
    'raw',
    rawKey,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  );
  secretCopy.fill(0);
  return { rawKey, baseIv, aesKey };
};

export const ratchetSFrameEpochSecret = async (
  epochSecret: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> => {
  const secretCopy = requireEpochSecret(epochSecret);
  try {
    const ikm = await crypto.subtle.importKey(
      'raw',
      secretCopy,
      'HKDF',
      false,
      ['deriveBits'],
    );
    const nextBits = await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: toOwnedBuffer(SFRAME_RATCHET_SALT),
        info: toOwnedBuffer(SFRAME_RATCHET_INFO),
      },
      ikm,
      256,
    );
    return new Uint8Array(nextBits);
  } finally {
    secretCopy.fill(0);
  }
};

export const derivePerPeerEpochSecret = async (
  baseEpochSecret: Uint8Array,
  peerKey: string,
): Promise<Uint8Array<ArrayBuffer>> => {
  if (!peerKey) {
    throw new SFrameError('InvalidSecret', 'SFrame peer key must not be empty');
  }
  const secretCopy = requireEpochSecret(baseEpochSecret);
  try {
    const ikm = await crypto.subtle.importKey(
      'raw',
      secretCopy,
      'HKDF',
      false,
      ['deriveBits'],
    );
    const derivedBits = await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: toOwnedBuffer(SFRAME_PEER_HKDF_SALT),
        info: toOwnedBuffer(textEncoder.encode(`peer:${peerKey}`)),
      },
      ikm,
      256,
    );
    return new Uint8Array(derivedBits);
  } finally {
    secretCopy.fill(0);
  }
};

export type SFrameSenderState = {
  getKeyId: () => number;
  getNextCounter: () => bigint | undefined;
  encryptFrame: (plaintext: Uint8Array) => Promise<Uint8Array<ArrayBuffer>>;
  ratchet: () => Promise<{
    epochSecret: Uint8Array<ArrayBuffer>;
    keyId: number;
  }>;
  dispose: () => void;
};

export const createSFrameSender = async (
  initialEpochSecret: Uint8Array,
  initialKeyId: number,
  initialCounter = 0n,
): Promise<SFrameSenderState> => {
  if (initialCounter < 0n || initialCounter > U64_MAX) {
    throw new SFrameError('CounterOverflow', 'sframe counter overflow');
  }
  let epochSecret = requireEpochSecret(initialEpochSecret);
  const initialMaterial = await deriveSFrameEpochMaterial(epochSecret);
  initialMaterial.rawKey.fill(0);
  let aesKey: CryptoKey | undefined = initialMaterial.aesKey;
  let baseIv: Uint8Array<ArrayBuffer> = initialMaterial.baseIv;
  let keyId = initialKeyId & KEY_ID_MASK;
  let nextCounter: bigint | undefined = initialCounter;
  let disposed = false;

  const encryptFrame = async (
    plaintext: Uint8Array,
  ): Promise<Uint8Array<ArrayBuffer>> => {
    if (disposed || !aesKey) {
      throw new SFrameError('EncryptionFailed', 'sframe sender disposed');
    }
    if (nextCounter === undefined) {
      throw new SFrameError('CounterOverflow', 'sframe counter overflow');
    }
    const counter = nextCounter;
    nextCounter = counter === U64_MAX ? undefined : counter + 1n;

    const activeKeyId = keyId;
    const activeAesKey = aesKey;
    const activeBaseIv = toOwnedBuffer(baseIv);

    const ctrBytes = encodeSFrameCounter(counter);
    const headerByte =
      ((activeKeyId & KEY_ID_MASK) << 5) |
      (((ctrBytes.length - 1) & 0x07) << 2);
    const aad = new Uint8Array(1 + ctrBytes.length);
    aad[0] = headerByte;
    aad.set(ctrBytes, 1);

    const nonce = deriveNonce(activeBaseIv, counter);
    activeBaseIv.fill(0);

    try {
      const ciphertextBuf = await crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv: nonce,
          additionalData: aad,
          tagLength: 128,
        },
        activeAesKey,
        toOwnedBuffer(plaintext),
      );
      const ciphertext = new Uint8Array(ciphertextBuf);
      const frame = new Uint8Array(aad.length + ciphertext.length);
      frame.set(aad, 0);
      frame.set(ciphertext, aad.length);
      return frame;
    } catch {
      throw new SFrameError('EncryptionFailed', 'sframe encryption failed');
    }
  };

  const ratchet = async (): Promise<{
    epochSecret: Uint8Array<ArrayBuffer>;
    keyId: number;
  }> => {
    if (disposed) {
      throw new SFrameError('EncryptionFailed', 'sframe sender disposed');
    }
    const nextSecret = await ratchetSFrameEpochSecret(epochSecret);
    const nextMaterial = await deriveSFrameEpochMaterial(nextSecret);
    nextMaterial.rawKey.fill(0);

    epochSecret.fill(0);
    baseIv.fill(0);

    epochSecret = nextSecret;
    aesKey = nextMaterial.aesKey;
    baseIv = nextMaterial.baseIv;
    keyId = (keyId + 1) & KEY_ID_MASK;
    nextCounter = 0n;

    return {
      epochSecret: toOwnedBuffer(epochSecret),
      keyId,
    };
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    epochSecret.fill(0);
    baseIv.fill(0);
    aesKey = undefined;
    nextCounter = undefined;
  };

  return {
    getKeyId: () => keyId,
    getNextCounter: () => nextCounter,
    encryptFrame,
    ratchet,
    dispose,
  };
};

type ReplayWindowState = {
  check: (counter: bigint) => void;
  accept: (counter: bigint) => void;
};

const createReplayWindow = (): ReplayWindowState => {
  let initialized = false;
  let maxCounter = 0n;
  let bitmap = 0n;

  const check = (counter: bigint): void => {
    if (!initialized || counter > maxCounter) return;
    const diff = maxCounter - counter;
    if (diff >= SFRAME_REPLAY_WINDOW) {
      throw new SFrameError('ReplayDetected', 'sframe replay detected');
    }
    if ((bitmap & (1n << diff)) !== 0n) {
      throw new SFrameError('ReplayDetected', 'sframe replay detected');
    }
  };

  const accept = (counter: bigint): void => {
    if (!initialized) {
      initialized = true;
      maxCounter = counter;
      bitmap = 1n;
      return;
    }
    if (counter > maxCounter) {
      const diff = counter - maxCounter;
      if (diff >= SFRAME_REPLAY_WINDOW) {
        bitmap = 1n;
      } else {
        bitmap = ((bitmap << diff) & BITMAP_MASK_128) | 1n;
      }
      maxCounter = counter;
    } else {
      const diff = maxCounter - counter;
      if (diff < SFRAME_REPLAY_WINDOW) {
        bitmap |= 1n << diff;
      }
    }
  };

  return { check, accept };
};

type EpochKeySlot = {
  keyId: number;
  epochSecret: Uint8Array<ArrayBuffer>;
  aesKey: CryptoKey;
  baseIv: Uint8Array<ArrayBuffer>;
  replay: ReplayWindowState;
};

const createEpochKeySlot = async (
  epochSecret: Uint8Array,
  keyId: number,
): Promise<EpochKeySlot> => {
  const secretCopy = requireEpochSecret(epochSecret);
  try {
    const material = await deriveSFrameEpochMaterial(secretCopy);
    material.rawKey.fill(0);
    return {
      keyId: keyId & KEY_ID_MASK,
      epochSecret: secretCopy,
      aesKey: material.aesKey,
      baseIv: material.baseIv,
      replay: createReplayWindow(),
    };
  } catch (err) {
    secretCopy.fill(0);
    throw err;
  }
};

const clearSlot = (slot?: EpochKeySlot): void => {
  slot?.epochSecret.fill(0);
  slot?.baseIv.fill(0);
};

export type SFrameReceiverState = {
  getCurrentKeyId: () => number | undefined;
  setEpochKey: (epochSecret: Uint8Array, keyId: number) => Promise<void>;
  decryptFrame: (frame: Uint8Array) => Promise<Uint8Array<ArrayBuffer>>;
  dispose: () => void;
};

export const createSFrameReceiver = async (
  initialEpochSecret?: Uint8Array,
  initialKeyId?: number,
): Promise<SFrameReceiverState> => {
  let current: EpochKeySlot | undefined =
    initialEpochSecret !== undefined && initialKeyId !== undefined
      ? await createEpochKeySlot(initialEpochSecret, initialKeyId)
      : undefined;
  let previous: EpochKeySlot | undefined;
  let disposed = false;

  const setEpochKey = async (
    epochSecret: Uint8Array,
    keyId: number,
  ): Promise<void> => {
    if (disposed) {
      throw new SFrameError('DecryptionFailed', 'sframe receiver disposed');
    }
    const secretCopy = requireEpochSecret(epochSecret);
    const maskedId = keyId & KEY_ID_MASK;
    try {
      if (
        current &&
        current.keyId === maskedId &&
        constantTimeEqual(current.epochSecret, secretCopy)
      ) {
        return;
      }
      const nextSlot = await createEpochKeySlot(secretCopy, maskedId);
      if (disposed) {
        clearSlot(nextSlot);
        throw new SFrameError('DecryptionFailed', 'sframe receiver disposed');
      }
      if (
        current &&
        current.keyId === maskedId &&
        constantTimeEqual(current.epochSecret, secretCopy)
      ) {
        clearSlot(nextSlot);
        return;
      }
      if (!current || current.keyId === maskedId) {
        clearSlot(current);
        current = nextSlot;
      } else {
        clearSlot(previous);
        previous = current;
        current = nextSlot;
      }
    } finally {
      secretCopy.fill(0);
    }
  };

  const decryptFrame = async (
    frame: Uint8Array,
  ): Promise<Uint8Array<ArrayBuffer>> => {
    if (disposed) {
      throw new SFrameError('DecryptionFailed', 'sframe receiver disposed');
    }
    if (frame.length === 0) {
      throw new SFrameError('InvalidHeader', 'invalid sframe header');
    }
    const headerByte = frame[0];
    if ((headerByte & RESERVED_BITS_MASK) !== 0) {
      throw new SFrameError('InvalidHeader', 'invalid sframe header');
    }

    const keyId = (headerByte >> 5) & KEY_ID_MASK;
    const ctrLen = ((headerByte >> 2) & 0x07) + 1;
    const aadLen = 1 + ctrLen;
    if (frame.length < aadLen + AES_GCM_TAG_LEN) {
      throw new SFrameError('InvalidHeader', 'invalid sframe header');
    }

    const aad = toOwnedBuffer(frame.subarray(0, aadLen));
    const counter = decodeSFrameCounter(frame.subarray(1, aadLen));
    const ciphertext = toOwnedBuffer(frame.subarray(aadLen));

    const slot =
      current && current.keyId === keyId
        ? current
        : previous && previous.keyId === keyId
          ? previous
          : undefined;
    if (!slot) {
      throw new SFrameError('UnknownKeyId', 'unknown sframe key id');
    }

    slot.replay.check(counter);

    const nonce = deriveNonce(slot.baseIv, counter);
    let plaintextBuf: ArrayBuffer;
    try {
      plaintextBuf = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: nonce,
          additionalData: aad,
          tagLength: 128,
        },
        slot.aesKey,
        ciphertext,
      );
    } catch {
      throw new SFrameError('DecryptionFailed', 'sframe decryption failed');
    }

    // Re-check replay window after async decrypt in case concurrent packets raced on the same counter
    slot.replay.check(counter);
    slot.replay.accept(counter);
    return new Uint8Array(plaintextBuf);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    clearSlot(current);
    clearSlot(previous);
    current = undefined;
    previous = undefined;
  };

  return {
    getCurrentKeyId: () => current?.keyId,
    setEpochKey,
    decryptFrame,
    dispose,
  };
};

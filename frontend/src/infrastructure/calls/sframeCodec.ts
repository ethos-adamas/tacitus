const textEncoder = new TextEncoder();

export const SFRAME_HKDF_SALT = textEncoder.encode('tacitus-sframe-v5');
export const SFRAME_KEY_INFO = textEncoder.encode('aes-256-gcm-key');
export const SFRAME_IV_INFO = textEncoder.encode('aes-256-gcm-iv');
export const SFRAME_RATCHET_SALT = textEncoder.encode(
  'tacitus-sframe-ratchet-v5',
);
export const SFRAME_RATCHET_INFO = textEncoder.encode('next-epoch');
export const SFRAME_PEER_SALT = textEncoder.encode('tacitus-sframe-peer-v5');
export const SFRAME_PEER_HKDF_SALT = SFRAME_PEER_SALT;
export const SFRAME_HKDF_HASH = 'SHA-384' as const;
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
        hash: SFRAME_HKDF_HASH,
        salt: toOwnedBuffer(SFRAME_HKDF_SALT),
        info: toOwnedBuffer(SFRAME_KEY_INFO),
      },
      ikm,
      256,
    ),
    crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: SFRAME_HKDF_HASH,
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
        hash: SFRAME_HKDF_HASH,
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
        hash: SFRAME_HKDF_HASH,
        salt: toOwnedBuffer(SFRAME_PEER_SALT),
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

export type SFrameMediaKind = 'audio' | 'video' | 'screen';

export type VideoCodecKind = 'h264' | 'vp8' | 'passthrough';

export type VideoCodecHint = 'H264' | 'VP8' | 'VP9' | 'AV1' | (string & {});

export type VideoCodecPayloadTypeMap = Record<number, VideoCodecHint>;

const START_CODE_3 = new Uint8Array([0x00, 0x00, 0x01]);
const START_CODE_4 = new Uint8Array([0x00, 0x00, 0x00, 0x01]);
const H264_VCL_SLICE_NON_IDR = 1;
const H264_VCL_SLICE_IDR = 5;
const H264_FIRST_MB_ZERO_MARKER = 0x80;
const VP8_KEYFRAME_HEADER_LEN = 10;
const VP8_DELTA_HEADER_LEN = 3;

export const deriveMediaKindEpochSecret = async (
  epochSecret: Uint8Array,
  kind: SFrameMediaKind,
): Promise<Uint8Array<ArrayBuffer>> =>
  derivePerPeerEpochSecret(epochSecret, `media:${kind}`);

const readAnnexBStartCodeLenAtZero = (data: Uint8Array): 0 | 3 | 4 => {
  if (
    data.length >= 4 &&
    data[0] === 0x00 &&
    data[1] === 0x00 &&
    data[2] === 0x00 &&
    data[3] === 0x01
  ) {
    return 4;
  }
  if (
    data.length >= 3 &&
    data[0] === 0x00 &&
    data[1] === 0x00 &&
    data[2] === 0x01
  ) {
    return 3;
  }
  return 0;
};

export const isH264AnnexBFrame = (data: Uint8Array): boolean =>
  readAnnexBStartCodeLenAtZero(data) > 0;

export const addEmulationPreventionBytes = (
  rbsp: Uint8Array,
): Uint8Array<ArrayBuffer> => {
  const out: number[] = [];
  let zeroCount = 0;

  for (let i = 0; i < rbsp.length; i += 1) {
    const byte = rbsp[i];
    if (zeroCount === 2 && byte <= 0x03) {
      out.push(0x03);
      zeroCount = 0;
    }
    out.push(byte);
    if (byte === 0x00) {
      zeroCount += 1;
    } else {
      zeroCount = 0;
    }
  }

  if (zeroCount === 2) {
    out.push(0x03);
  }

  return new Uint8Array(out);
};

export const removeEmulationPreventionBytes = (
  ebsp: Uint8Array,
): Uint8Array<ArrayBuffer> => {
  const out: number[] = [];
  let zeroCount = 0;

  for (let i = 0; i < ebsp.length; i += 1) {
    const byte = ebsp[i];
    if (zeroCount === 2 && byte === 0x03) {
      zeroCount = 0;
      continue;
    }
    out.push(byte);
    if (byte === 0x00) {
      zeroCount += 1;
    } else {
      zeroCount = 0;
    }
  }

  return new Uint8Array(out);
};

type AnnexBNalUnit = {
  startCodeLen: 3 | 4;
  payload: Uint8Array;
};

const parseAnnexBNalUnits = (data: Uint8Array): AnnexBNalUnit[] => {
  const firstStartCodeLen = readAnnexBStartCodeLenAtZero(data);
  if (firstStartCodeLen === 0) {
    return [];
  }

  const units: AnnexBNalUnit[] = [];
  let currentStartCodeLen: 3 | 4 = firstStartCodeLen;
  let payloadStart: number = firstStartCodeLen;

  let i: number = payloadStart;
  while (i + 2 < data.length) {
    if (data[i] === 0x00 && data[i + 1] === 0x00 && data[i + 2] === 0x01) {
      const isFourByte = i > payloadStart && data[i - 1] === 0x00;
      const nextStartCodeOffset = isFourByte ? i - 1 : i;
      const nextStartCodeLen: 3 | 4 = isFourByte ? 4 : 3;

      units.push({
        startCodeLen: currentStartCodeLen,
        payload: data.subarray(payloadStart, nextStartCodeOffset),
      });

      currentStartCodeLen = nextStartCodeLen;
      payloadStart = i + 3;
      i = payloadStart;
      continue;
    }
    i += 1;
  }

  units.push({
    startCodeLen: currentStartCodeLen,
    payload: data.subarray(payloadStart),
  });

  return units;
};

const isH264VclSliceNalType = (nalType: number): boolean =>
  nalType >= H264_VCL_SLICE_NON_IDR && nalType <= H264_VCL_SLICE_IDR;

const concatAnnexBNalUnits = (
  units: readonly AnnexBNalUnit[],
): Uint8Array<ArrayBuffer> => {
  let totalLength = 0;
  const effectiveStartCodes: Array<3 | 4> = [];

  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i];
    const prevPayload = i > 0 ? units[i - 1].payload : undefined;
    const prevEndsWithZero =
      prevPayload !== undefined &&
      prevPayload.length > 0 &&
      prevPayload[prevPayload.length - 1] === 0x00;
    const startCodeLen: 3 | 4 =
      prevEndsWithZero && unit.startCodeLen === 3 ? 4 : unit.startCodeLen;
    effectiveStartCodes.push(startCodeLen);
    totalLength += startCodeLen + unit.payload.length;
  }

  const assembled = new Uint8Array(totalLength);
  let offset = 0;
  for (let i = 0; i < units.length; i += 1) {
    const sc = effectiveStartCodes[i] === 4 ? START_CODE_4 : START_CODE_3;
    assembled.set(sc, offset);
    offset += sc.length;
    assembled.set(units[i].payload, offset);
    offset += units[i].payload.length;
  }
  return assembled;
};

export const encryptH264AnnexBFrame = async (
  sender: SFrameSenderState,
  frame: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> => {
  const units = parseAnnexBNalUnits(frame);
  if (units.length === 0) {
    throw new SFrameError('InvalidHeader', 'expected H.264 Annex-B start code');
  }

  const encryptedUnits: AnnexBNalUnit[] = [];
  for (const unit of units) {
    if (unit.payload.length === 0) {
      encryptedUnits.push(unit);
      continue;
    }
    const nalHeader = unit.payload[0];
    const nalType = nalHeader & 0x1f;
    if (!isH264VclSliceNalType(nalType)) {
      encryptedUnits.push(unit);
      continue;
    }
    const sframeBytes = await sender.encryptFrame(unit.payload.subarray(1));
    const ebsp = addEmulationPreventionBytes(sframeBytes);
    const nextPayload = new Uint8Array(2 + ebsp.length);
    nextPayload[0] = nalHeader;
    // MSB 1 encodes Exp-Golomb first_mb_in_slice = 0 so RTP depacketizers never drop P-frames.
    nextPayload[1] = H264_FIRST_MB_ZERO_MARKER;
    nextPayload.set(ebsp, 2);
    encryptedUnits.push({
      startCodeLen: unit.startCodeLen,
      payload: nextPayload,
    });
  }

  return concatAnnexBNalUnits(encryptedUnits);
};

export const decryptH264AnnexBFrame = async (
  receiver: SFrameReceiverState,
  frame: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> => {
  const units = parseAnnexBNalUnits(frame);
  if (units.length === 0) {
    throw new SFrameError('InvalidHeader', 'expected H.264 Annex-B start code');
  }

  const decryptedUnits: AnnexBNalUnit[] = [];
  for (const unit of units) {
    if (unit.payload.length === 0) {
      decryptedUnits.push(unit);
      continue;
    }
    const nalHeader = unit.payload[0];
    const nalType = nalHeader & 0x1f;
    if (!isH264VclSliceNalType(nalType)) {
      decryptedUnits.push(unit);
      continue;
    }
    if (
      unit.payload.length < 2 ||
      unit.payload[1] !== H264_FIRST_MB_ZERO_MARKER
    ) {
      throw new SFrameError(
        'InvalidHeader',
        'missing H.264 first_mb_in_slice marker',
      );
    }
    const sframeBytes = removeEmulationPreventionBytes(
      unit.payload.subarray(2),
    );
    const decryptedSlice = await receiver.decryptFrame(sframeBytes);
    const nextPayload = new Uint8Array(1 + decryptedSlice.length);
    nextPayload[0] = nalHeader;
    nextPayload.set(decryptedSlice, 1);
    decryptedUnits.push({
      startCodeLen: unit.startCodeLen,
      payload: nextPayload,
    });
  }

  return concatAnnexBNalUnits(decryptedUnits);
};

const vp8HeaderLength = (frame: Uint8Array, isKeyFrame?: boolean): number => {
  const key =
    isKeyFrame !== undefined
      ? isKeyFrame
      : frame.length > 0 && (frame[0] & 0x01) === 0;
  return key ? VP8_KEYFRAME_HEADER_LEN : VP8_DELTA_HEADER_LEN;
};

export const encryptVp8Frame = async (
  sender: SFrameSenderState,
  frame: Uint8Array,
  isKeyFrame?: boolean,
): Promise<Uint8Array<ArrayBuffer>> => {
  const headerLen = vp8HeaderLength(frame, isKeyFrame);
  if (frame.length <= headerLen) {
    return toOwnedBuffer(frame);
  }
  const encryptedPayload = await sender.encryptFrame(frame.subarray(headerLen));
  const out = new Uint8Array(headerLen + encryptedPayload.length);
  out.set(frame.subarray(0, headerLen), 0);
  out.set(encryptedPayload, headerLen);
  return out;
};

export const decryptVp8Frame = async (
  receiver: SFrameReceiverState,
  frame: Uint8Array,
  isKeyFrame?: boolean,
): Promise<Uint8Array<ArrayBuffer>> => {
  const headerLen = vp8HeaderLength(frame, isKeyFrame);
  if (frame.length <= headerLen) {
    return toOwnedBuffer(frame);
  }
  const decryptedPayload = await receiver.decryptFrame(
    frame.subarray(headerLen),
  );
  const out = new Uint8Array(headerLen + decryptedPayload.length);
  out.set(frame.subarray(0, headerLen), 0);
  out.set(decryptedPayload, headerLen);
  return out;
};

export const detectVideoCodecKind = (
  data: Uint8Array,
  hintedCodec?: VideoCodecHint,
): VideoCodecKind => {
  const normalized = hintedCodec?.trim().toLowerCase() ?? '';
  if (normalized.includes('vp9') || normalized.includes('av1')) {
    return 'passthrough';
  }
  if (isH264AnnexBFrame(data)) {
    return 'h264';
  }
  if (normalized.includes('h264')) {
    return 'passthrough';
  }
  if (normalized.includes('vp8')) {
    return 'vp8';
  }
  return 'passthrough';
};

import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import {
  CRYPTO_SUITE_V5,
  HYBRID_KEM_CT_BYTES,
  HYBRID_KEM_EK_BYTES,
  HYBRID_PUBLIC_KEY_BYTES,
  HYBRID_SHARED_SECRET_BYTES,
  HYBRID_SIGNATURE_BYTES,
  decapsulateHybridKemB64,
  encapsulateHybridKem,
  generateHybridKemKeypair,
  verifyHybridSignature,
  type HybridKemKeypairB64,
} from '../protocol/protocolAdapter';

export const DEFAULT_REPLAY_GUARD_CAPACITY = 2048;

const EMPTY_DOMAIN = new Uint8Array(0);

export type HybridKemKeyPairMaterial = HybridKemKeypairB64;

export type HandshakeNonceMaterial = {
  raw: Uint8Array;
  b64: string;
};

export type MonotonicTimestampGenerator = {
  next: () => number;
  reset: () => void;
};

export type ReplayGuard = {
  hasNonce: (nonceKey: string) => boolean;
  recordNonce: (nonceKey: string) => void;
  isTimestampFresh: (peerKey: string, timestamp: number) => boolean;
  recordTimestamp: (peerKey: string, timestamp: number) => void;
  clear: () => void;
};

export const toArrayBufferBytes = (
  value: Uint8Array,
): Uint8Array<ArrayBuffer> => new Uint8Array(value);

export const generateHybridKemPair = (): HybridKemKeyPairMaterial =>
  generateHybridKemKeypair();

export const generateHandshakeNonce = (): HandshakeNonceMaterial => {
  const raw = crypto.getRandomValues(new Uint8Array(16));
  return { raw, b64: toBase64Url(raw) };
};

export const isValidHybridPublicKeyB64 = (value: string): boolean => {
  try {
    const raw = fromBase64Url(value);
    return raw.length === HYBRID_PUBLIC_KEY_BYTES && raw[0] === CRYPTO_SUITE_V5;
  } catch {
    return false;
  }
};

export const isValidHybridKemEkB64 = (value: string): boolean => {
  try {
    const raw = fromBase64Url(value);
    return raw.length === HYBRID_KEM_EK_BYTES && raw[0] === CRYPTO_SUITE_V5;
  } catch {
    return false;
  }
};

export const isValidHybridKemCtB64 = (value: string): boolean => {
  try {
    const raw = fromBase64Url(value);
    return raw.length === HYBRID_KEM_CT_BYTES && raw[0] === CRYPTO_SUITE_V5;
  } catch {
    return false;
  }
};

export const isValidNonceB64 = (value: string): boolean => {
  try {
    return fromBase64Url(value).length === 16;
  } catch {
    return false;
  }
};

export const isValidHybridSignatureB64 = (value: string): boolean => {
  try {
    const raw = fromBase64Url(value);
    return raw.length === HYBRID_SIGNATURE_BYTES && raw[0] === CRYPTO_SUITE_V5;
  } catch {
    return false;
  }
};

export const verifyHybridIdentitySignature = (
  publicKeyRaw: Uint8Array,
  payload: Uint8Array,
  signatureRaw: Uint8Array,
): boolean => {
  try {
    verifyHybridSignature(publicKeyRaw, EMPTY_DOMAIN, payload, signatureRaw);
    return true;
  } catch {
    return false;
  }
};

export const deriveHybridAesGcmKey = async (params: {
  sharedSecret: Uint8Array;
  salt: Uint8Array;
  info: Uint8Array;
}): Promise<CryptoKey> => {
  if (params.sharedSecret.length !== HYBRID_SHARED_SECRET_BYTES) {
    throw new Error('Segreto condiviso ibrido non valido.');
  }
  const hkdfKey = await crypto.subtle.importKey(
    'raw',
    toArrayBufferBytes(params.sharedSecret),
    'HKDF',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-384',
      salt: toArrayBufferBytes(params.salt),
      info: toArrayBufferBytes(params.info),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
};

export const encapsulateHybridAesGcmKey = async (params: {
  peerEkB64: string;
  salt: Uint8Array;
  info: Uint8Array;
}): Promise<{ ctB64: string; aesKey: CryptoKey }> => {
  const { ctB64, ssB64 } = encapsulateHybridKem(
    params.peerEkB64,
    toBase64Url(params.info),
  );
  const sharedSecret = fromBase64Url(ssB64);
  try {
    const aesKey = await deriveHybridAesGcmKey({
      sharedSecret,
      salt: params.salt,
      info: params.info,
    });
    return { ctB64, aesKey };
  } finally {
    sharedSecret.fill(0);
  }
};

export const decapsulateHybridAesGcmKey = async (params: {
  ownSkB64: string;
  peerCtB64: string;
  salt: Uint8Array;
  info: Uint8Array;
}): Promise<CryptoKey> => {
  const ssB64 = decapsulateHybridKemB64(
    params.ownSkB64,
    params.peerCtB64,
    toBase64Url(params.info),
  );
  const sharedSecret = fromBase64Url(ssB64);
  try {
    return await deriveHybridAesGcmKey({
      sharedSecret,
      salt: params.salt,
      info: params.info,
    });
  } finally {
    sharedSecret.fill(0);
  }
};

export const sealAesGcmBytes = async (
  key: CryptoKey,
  plaintext: Uint8Array,
  additionalData: Uint8Array,
): Promise<{ iv: Uint8Array; ciphertext: Uint8Array }> => {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: toArrayBufferBytes(additionalData),
      },
      key,
      toArrayBufferBytes(plaintext),
    ),
  );
  return { iv, ciphertext };
};

export const openAesGcmBytes = async (
  key: CryptoKey,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  additionalData: Uint8Array,
): Promise<Uint8Array> => {
  const plaintext = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBufferBytes(iv),
      additionalData: toArrayBufferBytes(additionalData),
    },
    key,
    toArrayBufferBytes(ciphertext),
  );
  return new Uint8Array(plaintext);
};

export const createMonotonicTimestampGenerator = (
  now: () => number = Date.now,
): MonotonicTimestampGenerator => {
  let lastIssued = 0;
  return {
    next: () => {
      lastIssued = Math.max(now(), lastIssued + 1);
      return lastIssued;
    },
    reset: () => {
      lastIssued = 0;
    },
  };
};

export const createReplayGuard = (
  maxEntries = DEFAULT_REPLAY_GUARD_CAPACITY,
): ReplayGuard => {
  const seenNonces = new Set<string>();
  const lastTimestampByPeer = new Map<string, number>();

  return {
    hasNonce: (nonceKey: string) => seenNonces.has(nonceKey),
    recordNonce: (nonceKey: string) => {
      if (seenNonces.size >= maxEntries) {
        const oldest = seenNonces.values().next().value;
        if (oldest !== undefined) {
          seenNonces.delete(oldest);
        }
      }
      seenNonces.add(nonceKey);
    },
    isTimestampFresh: (peerKey: string, timestamp: number) => {
      const last = lastTimestampByPeer.get(peerKey);
      return last === undefined || timestamp > last;
    },
    recordTimestamp: (peerKey: string, timestamp: number) => {
      lastTimestampByPeer.set(peerKey, timestamp);
    },
    clear: () => {
      seenNonces.clear();
      lastTimestampByPeer.clear();
    },
  };
};

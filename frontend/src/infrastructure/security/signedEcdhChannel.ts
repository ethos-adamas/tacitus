import { fromBase64Url, toBase64Url } from '../encoding/base64Url';

export const DEFAULT_REPLAY_GUARD_CAPACITY = 2048;

export type EcdhKeyPairMaterial = {
  privateKey: CryptoKey;
  publicKeyRaw: Uint8Array;
  publicKeyB64: string;
};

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

export const generateEcdhP256KeyPair =
  async (): Promise<EcdhKeyPairMaterial> => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits'],
    );
    const publicKeyRaw = new Uint8Array(
      await crypto.subtle.exportKey('raw', pair.publicKey),
    );
    return {
      privateKey: pair.privateKey,
      publicKeyRaw,
      publicKeyB64: toBase64Url(publicKeyRaw),
    };
  };

export const generateHandshakeNonce = (): HandshakeNonceMaterial => {
  const raw = crypto.getRandomValues(new Uint8Array(16));
  return { raw, b64: toBase64Url(raw) };
};

export const isValidUncompressedP256B64 = (value: string): boolean => {
  try {
    const raw = fromBase64Url(value);
    return raw.length === 65 && raw[0] === 0x04;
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

export const isValidSignatureB64 = (value: string): boolean => {
  try {
    return fromBase64Url(value).length === 64;
  } catch {
    return false;
  }
};

export const verifyEcdsaP256Signature = async (
  publicKeyRaw: Uint8Array,
  payload: Uint8Array,
  signatureRaw: Uint8Array,
): Promise<boolean> => {
  try {
    const verifyKey = await crypto.subtle.importKey(
      'raw',
      toArrayBufferBytes(publicKeyRaw),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      verifyKey,
      toArrayBufferBytes(signatureRaw),
      toArrayBufferBytes(payload),
    );
  } catch {
    return false;
  }
};

export const deriveEcdhAesGcmKey = async (params: {
  ownPrivateKey: CryptoKey;
  peerPublicKeyRaw: Uint8Array;
  salt: Uint8Array;
  info: Uint8Array;
}): Promise<CryptoKey> => {
  const peerPub = await crypto.subtle.importKey(
    'raw',
    toArrayBufferBytes(params.peerPublicKeyRaw),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerPub },
    params.ownPrivateKey,
    256,
  );
  const hkdfKey = await crypto.subtle.importKey(
    'raw',
    sharedBits,
    'HKDF',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBufferBytes(params.salt),
      info: toArrayBufferBytes(params.info),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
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

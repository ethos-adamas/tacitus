import {
  MLDSA65_SEED_BYTES,
  authenticationPayload,
  composeHybridPublicKeyB64,
  composeHybridSignatureB64,
  createOwnedIdentityDocument,
  deriveIdentitySummary,
  deviceAuthPayload,
  generateDeviceId,
  generateHybridKemKeypair,
  generateMldsa65SeedB64,
  nicknameUpdatePayload,
  normalizeNickname,
  signMldsa65WithSeedB64,
} from '../protocol/protocolAdapter';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import {
  calcolaCommitmentPairingHex,
  creaBundlePrekeyPairing,
} from '../devices/pairingUri';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import * as localPersistence from '../persistence/localPersistence';
import type {
  BrowserIdentity,
  LocalIdentity,
  PendingDevicePairing,
  SealedIdentityKey,
} from './localIdentityTypes';

export type {
  BrowserIdentity,
  LocalIdentity,
  PendingDevicePairing,
  SealedIdentityKey,
};

export interface UnsealedIdentityMaterial {
  readonly p256Pkcs8: Uint8Array;
  readonly mldsa65Seed: Uint8Array;
}

export const updateStoredIdentityNickname = (
  newNickname: string,
): Promise<LocalIdentity | undefined> =>
  localPersistence.updateStoredIdentityNickname(newNickname);

const SEALED_IDENTITY_AAD = new TextEncoder().encode(
  'tacitus/sealed-identity-key/v5',
);
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

const bytes = (value: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(value);

export const detectDeviceLabel = (): string => {
  if (typeof navigator === 'undefined') return 'Browser';
  const ua = navigator.userAgent ?? '';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macOS';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Browser';
};

export const normalizeDeviceLabel = (label?: string): string => {
  const trimmed = (label ?? '').trim().slice(0, 32);
  return trimmed || detectDeviceLabel();
};

const sealIdentityMaterial = async (
  storageKey: CryptoKey,
  p256Pkcs8: Uint8Array,
  mldsa65Seed: Uint8Array,
): Promise<SealedIdentityKey> => {
  if (mldsa65Seed.length !== MLDSA65_SEED_BYTES) {
    throw new Error('Materiale crittografico di identità non valido.');
  }
  const plaintext = utf8Encoder.encode(
    JSON.stringify({
      v: 5,
      p256Pkcs8: toBase64Url(p256Pkcs8),
      mldsa65Seed: toBase64Url(mldsa65Seed),
    }),
  );
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: SEALED_IDENTITY_AAD },
        storageKey,
        bytes(plaintext),
      ),
    );
    return { iv, ciphertext };
  } finally {
    plaintext.fill(0);
  }
};

export const canExportIdentityKey = (identity: LocalIdentity): boolean =>
  Boolean(identity.sealedIdentityKey);

export const unsealIdentityMaterial = async (
  identity: LocalIdentity,
): Promise<UnsealedIdentityMaterial> => {
  if (!identity.sealedIdentityKey) {
    throw new Error(
      'Questo dispositivo non consente di esportare la chiave di accesso.',
    );
  }
  const plaintext = new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: bytes(identity.sealedIdentityKey.iv),
        additionalData: SEALED_IDENTITY_AAD,
      },
      identity.storageKey,
      bytes(identity.sealedIdentityKey.ciphertext),
    ),
  );
  try {
    const parsed: unknown = JSON.parse(utf8Decoder.decode(plaintext));
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error('Materiale crittografico sigillato non valido.');
    }
    const record = parsed as Record<string, unknown>;
    if (
      record.v !== 5 ||
      typeof record.p256Pkcs8 !== 'string' ||
      typeof record.mldsa65Seed !== 'string'
    ) {
      throw new Error('Materiale crittografico sigillato non valido.');
    }
    const p256Pkcs8 = fromBase64Url(record.p256Pkcs8);
    const mldsa65Seed = fromBase64Url(record.mldsa65Seed);
    if (p256Pkcs8.length === 0 || mldsa65Seed.length !== MLDSA65_SEED_BYTES) {
      p256Pkcs8.fill(0);
      mldsa65Seed.fill(0);
      throw new Error('Materiale crittografico sigillato non valido.');
    }
    return { p256Pkcs8, mldsa65Seed };
  } finally {
    plaintext.fill(0);
  }
};

const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const createRandomDeviceId = (): string => {
  try {
    return generateDeviceId();
  } catch {
    const entropy = crypto.getRandomValues(new Uint8Array(26));
    let raw = CROCKFORD_ALPHABET[entropy[0] & 7];
    for (let i = 1; i < 26; i += 1) {
      raw += CROCKFORD_ALPHABET[entropy[i] & 31];
    }
    return `${raw.slice(0, 5)}-${raw.slice(5, 10)}-${raw.slice(10, 15)}-${raw.slice(15, 20)}-${raw.slice(20)}`;
  }
};

export const ensureIdentityDeviceMetadata = (
  identity: LocalIdentity,
): { identity: LocalIdentity; changed: boolean } => {
  const needsDeviceId =
    !identity.deviceId || identity.deviceId.trim() === 'primary';
  const needsLabel = !identity.label || !identity.label.trim();
  const needsIdentityNickname = !identity.identityNickname;
  if (!needsDeviceId && !needsLabel && !needsIdentityNickname) {
    return { identity, changed: false };
  }
  return {
    identity: {
      ...identity,
      deviceId: needsDeviceId ? createRandomDeviceId() : identity.deviceId,
      label: needsLabel ? detectDeviceLabel() : identity.label,
      identityNickname: needsIdentityNickname
        ? identity.nickname
        : identity.identityNickname,
    },
    changed: true,
  };
};

const createIdentityDocument = (nickname: string, publicKey: Uint8Array) =>
  deriveIdentitySummary(nickname, publicKey);

export const createIdentity = async (
  nickname: string,
): Promise<LocalIdentity> => {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const p256PublicKey = new Uint8Array(
    await crypto.subtle.exportKey('raw', pair.publicKey),
  );
  const pkcs8 = new Uint8Array(
    await crypto.subtle.exportKey('pkcs8', pair.privateKey),
  );
  const mldsa65SeedB64 = generateMldsa65SeedB64();
  const mldsa65Seed = fromBase64Url(mldsa65SeedB64);
  try {
    const publicKey = fromBase64Url(
      composeHybridPublicKeyB64(toBase64Url(p256PublicKey), mldsa65SeedB64),
    );
    const storageKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const sealedIdentityKey = await sealIdentityMaterial(
      storageKey,
      pkcs8,
      mldsa65Seed,
    );
    const privateKey = await crypto.subtle.importKey(
      'pkcs8',
      bytes(pkcs8),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
    const doc = createIdentityDocument(nickname, publicKey);
    return {
      ...doc,
      identityNickname: doc.nickname,
      provider: 'browser',
      deviceId: createRandomDeviceId(),
      label: detectDeviceLabel(),
      publicKey,
      privateKey,
      storageKey,
      sealedIdentityKey,
    };
  } finally {
    pkcs8.fill(0);
    mldsa65Seed.fill(0);
  }
};

export const createPendingDevicePairing = async (
  tacitusId: TacitusId,
  label?: string,
): Promise<PendingDevicePairing> => {
  const expectedTacitusId = parseTacitusId(tacitusId);
  const normalizedLabel = normalizeDeviceLabel(label);
  const deviceId = createRandomDeviceId();
  const devicePair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  );
  const p256DevicePublicKey = new Uint8Array(
    await crypto.subtle.exportKey('raw', devicePair.publicKey),
  );
  const deviceMldsa65SeedB64 = generateMldsa65SeedB64();
  const devicePublicKey = fromBase64Url(
    composeHybridPublicKeyB64(
      toBase64Url(p256DevicePublicKey),
      deviceMldsa65SeedB64,
    ),
  );
  const kemPair = generateHybridKemKeypair();
  const prekeyBundleJson = creaBundlePrekeyPairing({
    v: 3,
    tacitusId: expectedTacitusId,
    deviceId,
    label: normalizedLabel,
    devicePublicKey: toBase64Url(devicePublicKey),
    ephKemEk: kemPair.ekB64,
  });
  const commitment = await calcolaCommitmentPairingHex(prekeyBundleJson);
  return {
    tacitusId: expectedTacitusId,
    deviceId,
    label: normalizedLabel,
    devicePublicKey,
    devicePrivateKey: devicePair.privateKey,
    deviceMldsa65SeedB64,
    ephKemEkB64: kemPair.ekB64,
    ephKemSkB64: kemPair.skB64,
    prekeyBundleJson,
    commitment,
  };
};

export const createSymmetricIdentityFromKeyBundle = async (params: {
  pkcs8: Uint8Array;
  mldsa65Seed: Uint8Array;
  tacitusId: TacitusId;
  identityNickname: string;
  nickname: string;
  nicknameUpdatedAt?: number;
  deviceId: string;
  label: string;
}): Promise<BrowserIdentity> => {
  try {
    if (params.mldsa65Seed.length !== MLDSA65_SEED_BYTES) {
      throw new Error('I dati di accesso ricevuti non sono validi.');
    }
    const extractableKey = await crypto.subtle.importKey(
      'pkcs8',
      bytes(params.pkcs8),
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign'],
    );
    const jwk = await crypto.subtle.exportKey('jwk', extractableKey);
    if (
      jwk.kty !== 'EC' ||
      jwk.crv !== 'P-256' ||
      typeof jwk.x !== 'string' ||
      typeof jwk.y !== 'string'
    ) {
      throw new Error('I dati di accesso ricevuti non sono validi.');
    }
    const x = fromBase64Url(jwk.x);
    const y = fromBase64Url(jwk.y);
    if (x.length !== 32 || y.length !== 32) {
      throw new Error('I dati di accesso ricevuti non sono validi.');
    }
    const p256PublicKey = new Uint8Array(65);
    p256PublicKey[0] = 0x04;
    p256PublicKey.set(x, 1);
    p256PublicKey.set(y, 33);

    const publicKey = fromBase64Url(
      composeHybridPublicKeyB64(
        toBase64Url(p256PublicKey),
        toBase64Url(params.mldsa65Seed),
      ),
    );

    const expectedId = parseTacitusId(params.tacitusId);
    const { tacitusId: derivedId, nickname: canonicalIdentityNickname } =
      deriveIdentitySummary(params.identityNickname, publicKey);
    if (derivedId !== expectedId) {
      throw new Error(
        'I dati ricevuti non corrispondono al Tacitus ID atteso.',
      );
    }

    const storageKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const sealedIdentityKey = await sealIdentityMaterial(
      storageKey,
      params.pkcs8,
      params.mldsa65Seed,
    );
    const privateKey = await crypto.subtle.importKey(
      'pkcs8',
      bytes(params.pkcs8),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );

    return {
      provider: 'browser',
      tacitusId: expectedId,
      identityNickname: canonicalIdentityNickname,
      nickname:
        params.nickname.trim().toLowerCase() || canonicalIdentityNickname,
      ...(params.nicknameUpdatedAt !== undefined &&
      Number.isSafeInteger(params.nicknameUpdatedAt) &&
      params.nicknameUpdatedAt >= 1
        ? { nicknameUpdatedAt: params.nicknameUpdatedAt }
        : {}),
      deviceId: parseTacitusId(params.deviceId),
      label: normalizeDeviceLabel(params.label),
      publicKey,
      privateKey,
      storageKey,
      sealedIdentityKey,
    };
  } finally {
    params.pkcs8.fill(0);
    params.mldsa65Seed.fill(0);
  }
};

export const sign = async (
  identity: LocalIdentity,
  payload: Uint8Array,
): Promise<Uint8Array> => {
  const p256Sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      identity.privateKey,
      bytes(payload),
    ),
  );
  const material = await unsealIdentityMaterial(identity);
  let mldsaSigB64: string;
  try {
    mldsaSigB64 = signMldsa65WithSeedB64(
      toBase64Url(material.mldsa65Seed),
      payload,
    );
  } finally {
    material.p256Pkcs8.fill(0);
    material.mldsa65Seed.fill(0);
  }
  return fromBase64Url(
    composeHybridSignatureB64(toBase64Url(p256Sig), mldsaSigB64),
  );
};

export const identityDocument = (identity: LocalIdentity) =>
  createOwnedIdentityDocument(
    identity.identityNickname ?? identity.nickname,
    identity.publicKey,
  );

export const authenticationSignature = (
  identity: LocalIdentity,
  nonce: string,
) =>
  sign(
    identity,
    authenticationPayload(
      identity.identityNickname ?? identity.nickname,
      identity.publicKey,
      nonce,
    ),
  );

export const pairingAuthSignature = async (
  pairing: PendingDevicePairing,
  nonce: string,
): Promise<Uint8Array> => {
  const payload = deviceAuthPayload(
    pairing.tacitusId,
    pairing.deviceId,
    pairing.devicePublicKey,
    nonce,
  );
  const p256Sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      pairing.devicePrivateKey,
      bytes(payload),
    ),
  );
  const mldsaSigB64 = signMldsa65WithSeedB64(
    pairing.deviceMldsa65SeedB64,
    payload,
  );
  return fromBase64Url(
    composeHybridSignatureB64(toBase64Url(p256Sig), mldsaSigB64),
  );
};

export const signNicknameUpdate = async (
  identity: LocalIdentity,
  newNickname: string,
  updatedAt: number,
): Promise<Uint8Array> => {
  if (!Number.isSafeInteger(updatedAt) || updatedAt < 1) {
    throw new Error('Data di aggiornamento del nickname non valida.');
  }
  const normalized = normalizeNickname(newNickname);
  const payload = nicknameUpdatePayload(
    identity.tacitusId,
    normalized,
    BigInt(updatedAt),
  );
  return sign(identity, payload);
};

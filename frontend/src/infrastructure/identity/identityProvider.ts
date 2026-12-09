import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  IdentityDocument,
  authenticationPayload,
  deviceAuthPayload,
  generateDeviceId,
  nicknameUpdatePayload,
  normalizeNickname,
} from '../../generated/tacitus_protocol';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import { loadIdentity, saveIdentity } from '../persistence/localPersistence';

export type SealedIdentityKey = {
  iv: Uint8Array;
  ciphertext: Uint8Array;
};

export type BrowserIdentity = {
  provider: 'browser';
  nickname: string;
  identityNickname?: string;
  nicknameUpdatedAt?: number;
  tacitusId: ReturnType<typeof parseTacitusId>;
  deviceId?: string;
  label?: string;
  publicKey: Uint8Array;
  privateKey: CryptoKey;
  storageKey: CryptoKey;
  sealedIdentityKey?: SealedIdentityKey;
};

export type NativeIdentity = {
  provider: 'native';
  nickname: string;
  identityNickname?: string;
  tacitusId: ReturnType<typeof parseTacitusId>;
  deviceId?: string;
  label?: string;
  publicKey: Uint8Array;
};

export type PendingDevicePairing = {
  tacitusId: TacitusId;
  deviceId: string;
  label: string;
  devicePublicKey: Uint8Array;
  devicePrivateKey: CryptoKey;
  ephPublicKey: Uint8Array;
  ephPrivateKey: CryptoKey;
};

export type LocalIdentity = BrowserIdentity | NativeIdentity;

type IdentityProvider = {
  create: (nickname: string) => Promise<LocalIdentity>;
  sign: (identity: LocalIdentity, payload: Uint8Array) => Promise<Uint8Array>;
};

const SEALED_IDENTITY_AAD = new TextEncoder().encode(
  'tacitus/sealed-identity-key/v1',
);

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

const sealIdentityPkcs8 = async (
  storageKey: CryptoKey,
  pkcs8: Uint8Array,
): Promise<SealedIdentityKey> => {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: SEALED_IDENTITY_AAD },
      storageKey,
      bytes(pkcs8),
    ),
  );
  return { iv, ciphertext };
};

export const canExportIdentityKey = (identity: LocalIdentity): boolean =>
  identity.provider === 'browser' && Boolean(identity.sealedIdentityKey);

export const unsealIdentityPkcs8 = async (
  identity: LocalIdentity,
): Promise<Uint8Array> => {
  if (identity.provider !== 'browser' || !identity.sealedIdentityKey) {
    throw new Error(
      'Questo dispositivo non consente di esportare la chiave di accesso.',
    );
  }
  const plaintext = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: bytes(identity.sealedIdentityKey.iv),
      additionalData: SEALED_IDENTITY_AAD,
    },
    identity.storageKey,
    bytes(identity.sealedIdentityKey.ciphertext),
  );
  return new Uint8Array(plaintext);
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

const createIdentityDocument = (nickname: string, publicKey: Uint8Array) => {
  const document = new IdentityDocument(nickname, publicKey);
  const identity = {
    nickname: document.nickname,
    tacitusId: parseTacitusId(document.id),
  };
  document.free();
  return identity;
};

const browserIdentityProvider: IdentityProvider = {
  create: async nickname => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    );
    const publicKey = new Uint8Array(
      await crypto.subtle.exportKey('raw', pair.publicKey),
    );
    const pkcs8 = new Uint8Array(
      await crypto.subtle.exportKey('pkcs8', pair.privateKey),
    );
    try {
      const storageKey = await crypto.subtle.generateKey(
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      );
      const sealedIdentityKey = await sealIdentityPkcs8(storageKey, pkcs8);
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
    }
  },
  sign: async (identity, payload) => {
    if (identity.provider === 'native') {
      throw new Error('Impossibile firmare con questo dispositivo.');
    }
    return new Uint8Array(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        identity.privateKey,
        bytes(payload),
      ),
    );
  },
};

const nativeIdentityProvider: IdentityProvider = {
  create: async nickname => {
    const response = await invoke<{ publicKey: string }>(
      'plugin:identity|get_or_create',
      { payload: { nickname: nickname.trim().toLowerCase() } },
    );
    const publicKey = fromBase64Url(response.publicKey);
    const doc = createIdentityDocument(nickname, publicKey);
    return {
      ...doc,
      identityNickname: doc.nickname,
      provider: 'native',
      deviceId: createRandomDeviceId(),
      label: detectDeviceLabel(),
      publicKey,
    };
  },
  sign: async (_identity, payload) => {
    const response = await invoke<{ value: string }>('plugin:identity|sign', {
      payload: { value: toBase64Url(payload) },
    });
    return fromBase64Url(response.value);
  },
};

const provider = (): IdentityProvider =>
  isTauri() ? nativeIdentityProvider : browserIdentityProvider;

export const createIdentity = (nickname: string) => provider().create(nickname);

export const createPendingDevicePairing = async (
  tacitusId: TacitusId,
  label?: string,
): Promise<PendingDevicePairing> => {
  const normalizedLabel = normalizeDeviceLabel(label);
  const [devicePair, ephPair] = await Promise.all([
    crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
      'verify',
    ]),
    crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
      'deriveBits',
    ]),
  ]);
  const [devicePublicKey, ephPublicKey] = await Promise.all([
    crypto.subtle.exportKey('raw', devicePair.publicKey),
    crypto.subtle.exportKey('raw', ephPair.publicKey),
  ]);
  return {
    tacitusId: parseTacitusId(tacitusId),
    deviceId: createRandomDeviceId(),
    label: normalizedLabel,
    devicePublicKey: new Uint8Array(devicePublicKey),
    devicePrivateKey: devicePair.privateKey,
    ephPublicKey: new Uint8Array(ephPublicKey),
    ephPrivateKey: ephPair.privateKey,
  };
};

export const createSymmetricIdentityFromKeyBundle = async (params: {
  pkcs8: Uint8Array;
  tacitusId: TacitusId;
  identityNickname: string;
  nickname: string;
  nicknameUpdatedAt?: number;
  deviceId: string;
  label: string;
}): Promise<BrowserIdentity> => {
  try {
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
    const publicKey = new Uint8Array(65);
    publicKey[0] = 0x04;
    publicKey.set(x, 1);
    publicKey.set(y, 33);

    const expectedId = parseTacitusId(params.tacitusId);
    const doc = new IdentityDocument(params.identityNickname, publicKey);
    let derivedId: TacitusId;
    let canonicalIdentityNickname: string;
    try {
      derivedId = parseTacitusId(doc.id);
      canonicalIdentityNickname = doc.nickname;
    } finally {
      doc.free();
    }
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
    const sealedIdentityKey = await sealIdentityPkcs8(storageKey, params.pkcs8);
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
  }
};

export const sign = (identity: LocalIdentity, payload: Uint8Array) =>
  provider().sign(identity, payload);

export const identityDocument = (identity: LocalIdentity) =>
  new IdentityDocument(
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
): Promise<Uint8Array> =>
  new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      pairing.devicePrivateKey,
      bytes(
        deviceAuthPayload(
          pairing.tacitusId,
          pairing.deviceId,
          pairing.devicePublicKey,
          nonce,
        ),
      ),
    ),
  );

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

let pendingNicknameUpdate: Promise<unknown> = Promise.resolve();

export const updateStoredIdentityNickname = async (
  newNickname: string,
): Promise<LocalIdentity | undefined> => {
  const normalized = normalizeNickname(newNickname);
  const next = pendingNicknameUpdate
    .catch(() => undefined)
    .then(async () => {
      const stored = await loadIdentity();
      if (!stored) return undefined;
      const updated: LocalIdentity = {
        ...stored,
        ...(stored.identityNickname
          ? {}
          : { identityNickname: stored.nickname }),
        nickname: normalized,
      };
      await saveIdentity(updated);
      return updated;
    });
  pendingNicknameUpdate = next;
  return next;
};

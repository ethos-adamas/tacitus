import { MAX_VOICE_BLOB_BYTES } from '../../domain/messaggi';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';

const VOICE_KEY_BYTES = 32;
const VOICE_IV_BYTES = 12;
const VOICE_SHA256_BYTES = 32;
const AES_GCM_TAG_BYTES = 16;
const VOICE_KEY_32B_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const VOICE_IV_12B_PATTERN = /^[A-Za-z0-9_-]{16}$/;
const VOICE_SHA256_32B_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type EncryptedVoiceBlob = {
  ciphertext: Uint8Array;
  key: string;
  iv: string;
  sha256: string;
  sizeBytes: number;
};

export type VoiceBlobCryptoParams = {
  key: string;
  iv: string;
  sha256: string;
};

const toBuffer = (value: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(value);

const constantTimeEqual = (first: Uint8Array, second: Uint8Array): boolean => {
  if (first.length !== second.length) return false;
  let diff = 0;
  for (let i = 0; i < first.length; i += 1) {
    diff |= first[i] ^ second[i];
  }
  return diff === 0;
};

export const encryptVoiceBlob = async (
  plaintext: Uint8Array,
): Promise<EncryptedVoiceBlob> => {
  if (plaintext.byteLength === 0) {
    throw new Error('Audio vuoto: impossibile cifrare il messaggio vocale.');
  }
  if (plaintext.byteLength + AES_GCM_TAG_BYTES > MAX_VOICE_BLOB_BYTES) {
    throw new Error(
      'Il messaggio vocale supera la dimensione massima consentita.',
    );
  }

  const rawKey = crypto.getRandomValues(new Uint8Array(VOICE_KEY_BYTES));
  const ivBytes = crypto.getRandomValues(new Uint8Array(VOICE_IV_BYTES));
  const key = toBase64Url(rawKey);
  const iv = toBase64Url(ivBytes);

  try {
    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      toBuffer(rawKey),
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt'],
    );
    const encryptedBuffer = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toBuffer(ivBytes) },
      cryptoKey,
      toBuffer(plaintext),
    );
    const ciphertext = new Uint8Array(encryptedBuffer);
    if (
      ciphertext.byteLength === 0 ||
      ciphertext.byteLength > MAX_VOICE_BLOB_BYTES
    ) {
      throw new Error(
        'Il messaggio vocale supera la dimensione massima consentita.',
      );
    }
    const digestBuffer = await crypto.subtle.digest(
      'SHA-256',
      toBuffer(ciphertext),
    );
    const sha256 = toBase64Url(new Uint8Array(digestBuffer));

    return {
      ciphertext,
      key,
      iv,
      sha256,
      sizeBytes: ciphertext.byteLength,
    };
  } finally {
    rawKey.fill(0);
  }
};

export const decryptVoiceBlob = async (
  ciphertext: Uint8Array,
  params: VoiceBlobCryptoParams,
): Promise<Uint8Array> => {
  if (ciphertext.byteLength <= AES_GCM_TAG_BYTES) {
    throw new Error('Audio cifrato non valido.');
  }
  if (ciphertext.byteLength > MAX_VOICE_BLOB_BYTES) {
    throw new Error(
      'Il messaggio vocale supera la dimensione massima consentita.',
    );
  }
  if (
    !VOICE_KEY_32B_PATTERN.test(params.key) ||
    !VOICE_IV_12B_PATTERN.test(params.iv) ||
    !VOICE_SHA256_32B_PATTERN.test(params.sha256)
  ) {
    throw new Error('Parametri di cifratura del messaggio vocale non validi.');
  }

  const expectedDigest = fromBase64Url(params.sha256);
  const ivBytes = fromBase64Url(params.iv);
  const rawKey = fromBase64Url(params.key);
  if (
    expectedDigest.byteLength !== VOICE_SHA256_BYTES ||
    ivBytes.byteLength !== VOICE_IV_BYTES ||
    rawKey.byteLength !== VOICE_KEY_BYTES
  ) {
    rawKey.fill(0);
    throw new Error('Parametri di cifratura del messaggio vocale non validi.');
  }

  try {
    const actualDigest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', toBuffer(ciphertext)),
    );
    if (!constantTimeEqual(actualDigest, expectedDigest)) {
      throw new Error('Verifica integrità del messaggio vocale non riuscita.');
    }

    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      toBuffer(rawKey),
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt'],
    );
    try {
      const plainBuffer = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: toBuffer(ivBytes) },
        cryptoKey,
        toBuffer(ciphertext),
      );
      return new Uint8Array(plainBuffer);
    } catch {
      throw new Error('Decifratura del messaggio vocale non riuscita.');
    }
  } finally {
    rawKey.fill(0);
  }
};

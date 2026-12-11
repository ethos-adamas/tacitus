import { fromBase64Url, toBase64Url } from '../encoding/base64Url';

export const AUTO_LOCK_OPTIONS = [0, 1, 5, 15, 30] as const;
export type AutoLockMinutes = (typeof AUTO_LOCK_OPTIONS)[number];

export type AppLockRecord = {
  version: 1;
  salt: Uint8Array;
  iv: Uint8Array;
  wrappedKey: Uint8Array;
  verifierIv: Uint8Array;
  verifierCiphertext: Uint8Array;
  autoLockMinutes: AutoLockMinutes;
};

export type LockWrappedSnapshot = {
  lockV1: {
    nonce: Uint8Array;
    ciphertext: Uint8Array;
  };
};

const PBKDF2_ITERATIONS = 210_000;
const VERIFIER_TEXT = 'tacitus/app-lock/v1';
const VERIFIER_AAD = new TextEncoder().encode('tacitus/app-lock-verifier/v1');
const ENVELOPE_AAD = new TextEncoder().encode('tacitus/app-lock-envelope/v1');
const MIN_PASSCODE_LENGTH = 4;
const MAX_PASSCODE_LENGTH = 64;

let activeLockKey: CryptoKey | undefined;

const toBuffer = (value: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(value);

export const isAutoLockMinutes = (value: unknown): value is AutoLockMinutes =>
  typeof value === 'number' &&
  AUTO_LOCK_OPTIONS.includes(value as AutoLockMinutes);

export const parseAutoLockMinutes = (
  value: unknown,
): AutoLockMinutes | undefined => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    return AUTO_LOCK_OPTIONS.find(option => option === parsed);
  }
  if (typeof value === 'number') {
    return AUTO_LOCK_OPTIONS.find(option => option === value);
  }
  return undefined;
};

export const validatePasscode = (passcode: string): string | undefined => {
  if (passcode.length < MIN_PASSCODE_LENGTH) {
    return `Il passcode deve avere almeno ${MIN_PASSCODE_LENGTH} caratteri.`;
  }
  if (passcode.length > MAX_PASSCODE_LENGTH) {
    return `Il passcode può avere al massimo ${MAX_PASSCODE_LENGTH} caratteri.`;
  }
  return undefined;
};

export const getActiveLockKey = (): CryptoKey | undefined => activeLockKey;

export const setActiveLockKey = (key: CryptoKey | undefined): void => {
  activeLockKey = key;
};

export const clearActiveLockKey = (): void => {
  activeLockKey = undefined;
};

const deriveWrappingKey = async (
  passcode: string,
  salt: Uint8Array,
): Promise<CryptoKey> => {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passcode),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toBuffer(salt),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
};

const wrapRawLockKey = async (
  rawLockKey: Uint8Array,
  passcode: string,
): Promise<{ salt: Uint8Array; iv: Uint8Array; wrappedKey: Uint8Array }> => {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrappingKey = await deriveWrappingKey(passcode, salt);
  const wrapped = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toBuffer(iv) },
    wrappingKey,
    toBuffer(rawLockKey),
  );
  return {
    salt,
    iv,
    wrappedKey: new Uint8Array(wrapped),
  };
};

const importLockKey = (rawKey: Uint8Array): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    'raw',
    toBuffer(rawKey),
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );

export const createAppLock = async (
  passcode: string,
  autoLockMinutes: AutoLockMinutes,
): Promise<{ record: AppLockRecord; lockKey: CryptoKey }> => {
  const error = validatePasscode(passcode);
  if (error) throw new Error(error);

  const rawLockKey = crypto.getRandomValues(new Uint8Array(32));
  const lockKey = await importLockKey(rawLockKey);
  const { salt, iv, wrappedKey } = await wrapRawLockKey(rawLockKey, passcode);
  const verifierIv = crypto.getRandomValues(new Uint8Array(12));
  const verifierCiphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toBuffer(verifierIv),
        additionalData: VERIFIER_AAD,
      },
      lockKey,
      new TextEncoder().encode(VERIFIER_TEXT),
    ),
  );
  rawLockKey.fill(0);

  return {
    record: {
      version: 1,
      salt,
      iv,
      wrappedKey,
      verifierIv,
      verifierCiphertext,
      autoLockMinutes,
    },
    lockKey,
  };
};

const unwrapRawLockKey = async (
  record: AppLockRecord,
  passcode: string,
): Promise<Uint8Array> => {
  const wrappingKey = await deriveWrappingKey(passcode, record.salt);
  try {
    const raw = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toBuffer(record.iv) },
      wrappingKey,
      toBuffer(record.wrappedKey),
    );
    const bytes = new Uint8Array(raw);
    if (bytes.length !== 32) {
      throw new Error('Passcode non valido.');
    }
    return bytes;
  } catch {
    throw new Error('Passcode non valido.');
  }
};

const verifyLockKey = async (
  record: AppLockRecord,
  lockKey: CryptoKey,
): Promise<void> => {
  try {
    const plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toBuffer(record.verifierIv),
        additionalData: VERIFIER_AAD,
      },
      lockKey,
      toBuffer(record.verifierCiphertext),
    );
    if (new TextDecoder().decode(plain) !== VERIFIER_TEXT) {
      throw new Error('Passcode non valido.');
    }
  } catch {
    throw new Error('Passcode non valido.');
  }
};

export const unlockAppLock = async (
  record: AppLockRecord,
  passcode: string,
): Promise<CryptoKey> => {
  const raw = await unwrapRawLockKey(record, passcode);
  try {
    const lockKey = await importLockKey(raw);
    await verifyLockKey(record, lockKey);
    return lockKey;
  } finally {
    raw.fill(0);
  }
};

export const changeAppLockPasscode = async (
  record: AppLockRecord,
  currentPasscode: string,
  nextPasscode: string,
): Promise<AppLockRecord> => {
  const error = validatePasscode(nextPasscode);
  if (error) throw new Error(error);

  const raw = await unwrapRawLockKey(record, currentPasscode);
  try {
    const lockKey = await importLockKey(raw);
    await verifyLockKey(record, lockKey);
    const { salt, iv, wrappedKey } = await wrapRawLockKey(raw, nextPasscode);
    return {
      ...record,
      salt,
      iv,
      wrappedKey,
    };
  } finally {
    raw.fill(0);
  }
};

export const isLockWrappedSnapshot = (
  value: unknown,
): value is LockWrappedSnapshot => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const outer = (value as Record<string, unknown>).lockV1;
  if (typeof outer !== 'object' || outer === null || Array.isArray(outer)) {
    return false;
  }
  const inner = outer as Record<string, unknown>;
  return (
    inner.nonce instanceof Uint8Array && inner.ciphertext instanceof Uint8Array
  );
};

export const parseAppLockRecord = (value: unknown): AppLockRecord => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Impostazioni del blocco app non valide.');
  }
  const item = value as Record<string, unknown>;
  if (
    item.version !== 1 ||
    !(item.salt instanceof Uint8Array) ||
    item.salt.length !== 16 ||
    !(item.iv instanceof Uint8Array) ||
    item.iv.length !== 12 ||
    !(item.wrappedKey instanceof Uint8Array) ||
    item.wrappedKey.length < 32 ||
    !(item.verifierIv instanceof Uint8Array) ||
    item.verifierIv.length !== 12 ||
    !(item.verifierCiphertext instanceof Uint8Array) ||
    item.verifierCiphertext.length < 16 ||
    !isAutoLockMinutes(item.autoLockMinutes)
  ) {
    throw new Error('Impostazioni del blocco app non valide.');
  }
  return {
    version: 1,
    salt: new Uint8Array(item.salt),
    iv: new Uint8Array(item.iv),
    wrappedKey: new Uint8Array(item.wrappedKey),
    verifierIv: new Uint8Array(item.verifierIv),
    verifierCiphertext: new Uint8Array(item.verifierCiphertext),
    autoLockMinutes: item.autoLockMinutes,
  };
};

type SerializableSnapshot = { kind: 'aes'; nonce: string; ciphertext: string };

export const sealWithLockKey = async (
  lockKey: CryptoKey,
  inner: { nonce: Uint8Array; ciphertext: Uint8Array },
): Promise<LockWrappedSnapshot> => {
  const payload: SerializableSnapshot = {
    kind: 'aes',
    nonce: toBase64Url(inner.nonce),
    ciphertext: toBase64Url(inner.ciphertext),
  };
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toBuffer(nonce),
        additionalData: ENVELOPE_AAD,
      },
      lockKey,
      new TextEncoder().encode(JSON.stringify(payload)),
    ),
  );
  return { lockV1: { nonce, ciphertext } };
};

export const openWithLockKey = async (
  lockKey: CryptoKey,
  outer: LockWrappedSnapshot,
): Promise<{ nonce: Uint8Array; ciphertext: Uint8Array }> => {
  const plain = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toBuffer(outer.lockV1.nonce),
      additionalData: ENVELOPE_AAD,
    },
    lockKey,
    toBuffer(outer.lockV1.ciphertext),
  );
  const parsed = JSON.parse(
    new TextDecoder().decode(plain),
  ) as SerializableSnapshot;
  if (
    parsed.kind === 'aes' &&
    typeof parsed.nonce === 'string' &&
    typeof parsed.ciphertext === 'string'
  ) {
    return {
      nonce: fromBase64Url(parsed.nonce),
      ciphertext: fromBase64Url(parsed.ciphertext),
    };
  }
  throw new Error('Dati protetti dal codice di sblocco non validi.');
};

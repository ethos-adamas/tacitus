import { isTauri } from '@tauri-apps/api/core';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';

export type WebPushSubscriptionPayload = {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
};

export type SendPushSubscribe = (
  subscription: WebPushSubscriptionPayload,
) => void | boolean | Promise<void | boolean>;

export type SendPushUnsubscribe = (endpoint: string) => void | Promise<void>;

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const P256_UNCOMPRESSED_LENGTH = 65;
const P256_UNCOMPRESSED_PREFIX = 0x04;
const AUTH_SECRET_LENGTH = 16;

const base64UrlToUint8Array = (value: string): Uint8Array<ArrayBuffer> => {
  if (!BASE64URL.test(value)) {
    throw new Error('Chiave VAPID non valida.');
  }
  let decoded: Uint8Array;
  try {
    decoded = fromBase64Url(value);
  } catch {
    throw new Error('Chiave VAPID non valida.');
  }
  const bytes = new Uint8Array(new ArrayBuffer(decoded.length));
  bytes.set(decoded);
  return bytes;
};

const parseVapidPublicKey = (
  vapidPublicKey: string,
): Uint8Array<ArrayBuffer> => {
  const bytes = base64UrlToUint8Array(vapidPublicKey);
  if (
    bytes.length !== P256_UNCOMPRESSED_LENGTH ||
    bytes[0] !== P256_UNCOMPRESSED_PREFIX
  ) {
    throw new Error('Chiave VAPID non valida.');
  }
  return bytes;
};

const isByteBuffer = (value: unknown): value is ArrayBuffer =>
  value instanceof ArrayBuffer ||
  Object.prototype.toString.call(value) === '[object ArrayBuffer]';

const arrayBufferToBase64Url = (buffer: ArrayBuffer): string =>
  toBase64Url(new Uint8Array(buffer));

const isValidHttpsEndpoint = (endpoint: unknown): endpoint is string => {
  if (typeof endpoint !== 'string') return false;
  try {
    return new URL(endpoint).protocol === 'https:';
  } catch {
    return false;
  }
};

const applicationServerKeysMatch = (
  existing: ArrayBuffer | ArrayBufferView | null | undefined,
  expected: Uint8Array,
): boolean => {
  if (existing === undefined) return true;
  if (existing === null) return false;
  const bytes = ArrayBuffer.isView(existing)
    ? new Uint8Array(existing.buffer, existing.byteOffset, existing.byteLength)
    : isByteBuffer(existing)
      ? new Uint8Array(existing)
      : undefined;
  if (!bytes || bytes.length !== expected.length) return false;
  return bytes.every((byte, index) => byte === expected[index]);
};

const extractSubscriptionPayload = (
  subscription: PushSubscription,
): WebPushSubscriptionPayload => {
  if (!isValidHttpsEndpoint(subscription.endpoint)) {
    throw new Error('Endpoint Web Push non valido.');
  }
  const p256dhBuffer = subscription.getKey('p256dh');
  const authBuffer = subscription.getKey('auth');
  if (!isByteBuffer(p256dhBuffer) || !isByteBuffer(authBuffer)) {
    throw new Error('Chiavi Web Push mancanti.');
  }
  const p256dhBytes = new Uint8Array(p256dhBuffer);
  if (
    p256dhBytes.length !== P256_UNCOMPRESSED_LENGTH ||
    p256dhBytes[0] !== P256_UNCOMPRESSED_PREFIX
  ) {
    throw new Error('Chiave p256dh Web Push non valida.');
  }
  if (authBuffer.byteLength !== AUTH_SECRET_LENGTH) {
    throw new Error('Chiave auth Web Push non valida.');
  }
  return {
    endpoint: subscription.endpoint,
    keys: {
      p256dh: arrayBufferToBase64Url(p256dhBuffer),
      auth: arrayBufferToBase64Url(authBuffer),
    },
  };
};

export const webPushSupported = (): boolean => {
  if (isTauri()) return false;
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    Boolean(navigator.serviceWorker) &&
    'PushManager' in window &&
    Boolean(window.PushManager) &&
    'Notification' in window &&
    Boolean(window.Notification)
  );
};

export const isIosBrowserNotInstalled = (): boolean => {
  if (
    isTauri() ||
    typeof window === 'undefined' ||
    typeof navigator === 'undefined'
  ) {
    return false;
  }
  const userAgent = navigator.userAgent ?? '';
  const platform = navigator.platform ?? '';
  const maxTouchPoints = navigator.maxTouchPoints ?? 0;
  const legacyMsStream = (window as { MSStream?: unknown }).MSStream;
  const isIosDevice =
    !legacyMsStream &&
    (/iPad|iPhone|iPod/i.test(userAgent) ||
      ((platform === 'MacIntel' || /Macintosh/i.test(userAgent)) &&
        maxTouchPoints > 1));
  if (!isIosDevice) return false;

  const navigatorStandalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const displayModeStandalone =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  return !navigatorStandalone && !displayModeStandalone;
};

export const syncWebPushSubscription = async (
  vapidPublicKey: string,
  sendSubscribe: SendPushSubscribe,
): Promise<void> => {
  const applicationServerKey = parseVapidPublicKey(vapidPublicKey);
  if (!webPushSupported()) return;

  const registered = await navigator.serviceWorker.register('/sw.js');
  const registration = navigator.serviceWorker.ready
    ? await navigator.serviceWorker.ready
    : registered;

  let subscription = await registration.pushManager.getSubscription();
  if (
    subscription &&
    !applicationServerKeysMatch(
      subscription.options?.applicationServerKey,
      applicationServerKey,
    )
  ) {
    await subscription.unsubscribe();
    subscription = null;
  }

  let createdNewSubscription = false;
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });
    createdNewSubscription = true;
  }

  const payload = extractSubscriptionPayload(subscription);
  const committed = await sendSubscribe(payload);
  if (committed === false && createdNewSubscription) {
    await subscription.unsubscribe().catch(() => undefined);
  }
};

export const unsubscribeWebPush = async (
  sendUnsubscribe: SendPushUnsubscribe,
): Promise<void> => {
  if (!webPushSupported()) return;
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration?.pushManager) return;

  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return;

  try {
    await sendUnsubscribe(subscription.endpoint);
  } catch {
    // Best-effort: anche se il relay è offline, la subscription locale va rimossa.
  }
  await subscription.unsubscribe();
};

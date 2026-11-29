import { afterEach, describe, expect, it, vi } from 'vitest';
import { toBase64Url } from '../../encoding/base64Url';

const { isTauriMock } = vi.hoisted(() => ({
  isTauriMock: vi.fn(() => false),
}));

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: isTauriMock,
}));

import {
  isIosBrowserNotInstalled,
  syncWebPushSubscription,
  unsubscribeWebPush,
  webPushSupported,
} from '../webPush';

const makeUncompressedKey = (fill: number): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(new ArrayBuffer(65));
  bytes[0] = 0x04;
  bytes.fill(fill, 1);
  return bytes;
};

const makeAuthSecret = (fill: number): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(new ArrayBuffer(16));
  bytes.fill(fill);
  return bytes;
};

const originalNavigatorDescriptors = new Map<
  string,
  PropertyDescriptor | undefined
>();

const setNavigatorProperty = (key: string, value: unknown): void => {
  if (!originalNavigatorDescriptors.has(key)) {
    originalNavigatorDescriptors.set(
      key,
      Object.getOwnPropertyDescriptor(navigator, key),
    );
  }
  Object.defineProperty(navigator, key, {
    configurable: true,
    value,
  });
};

const restoreNavigatorProperties = (): void => {
  for (const [key, descriptor] of originalNavigatorDescriptors.entries()) {
    if (descriptor) {
      Object.defineProperty(navigator, key, descriptor);
    } else {
      Reflect.deleteProperty(navigator, key);
    }
  }
  originalNavigatorDescriptors.clear();
};

const setupPushEnvironment = ({
  existingSubscription = null,
  subscribeResult,
}: {
  existingSubscription?: unknown;
  subscribeResult?: unknown;
} = {}) => {
  const getSubscription = vi.fn(async () => existingSubscription);
  const subscribe = vi.fn(async () => subscribeResult);
  const registration = {
    pushManager: {
      getSubscription,
      subscribe,
    },
  };
  const register = vi.fn(async () => registration);
  const getRegistration = vi.fn(async () => registration);
  setNavigatorProperty('serviceWorker', {
    register,
    getRegistration,
    ready: Promise.resolve(registration),
  });
  vi.stubGlobal('PushManager', function FakePushManager() {});
  vi.stubGlobal('Notification', { permission: 'granted' });
  return {
    getRegistration,
    getSubscription,
    register,
    registration,
    subscribe,
  };
};

describe('webPush', () => {
  afterEach(() => {
    isTauriMock.mockReset();
    isTauriMock.mockReturnValue(false);
    restoreNavigatorProperties();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rileva il supporto Web Push solo nei browser compatibili e mai in Tauri', () => {
    // Given
    setupPushEnvironment();

    // When
    const browserSupported = webPushSupported();

    // Then
    expect(browserSupported).toBe(true);

    // Given
    isTauriMock.mockReturnValue(true);

    // When
    const tauriSupported = webPushSupported();

    // Then
    expect(tauriSupported).toBe(false);

    // Given
    isTauriMock.mockReturnValue(false);
    vi.stubGlobal('PushManager', undefined);

    // When
    const missingPushManagerSupported = webPushSupported();

    // Then
    expect(missingPushManagerSupported).toBe(false);
  });

  it('distingue iOS/iPadOS Safari nel browser rispetto alla PWA standalone e ad altri OS', () => {
    // Given: iPhone Safari non installata
    setNavigatorProperty(
      'userAgent',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
    );
    setNavigatorProperty('platform', 'iPhone');
    setNavigatorProperty('maxTouchPoints', 5);
    setNavigatorProperty('standalone', false);
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    );

    // When
    const iphoneBrowser = isIosBrowserNotInstalled();

    // Then
    expect(iphoneBrowser).toBe(true);

    // Given: iPhone PWA installata tramite navigator.standalone
    setNavigatorProperty('standalone', true);

    // When
    const iphoneStandalone = isIosBrowserNotInstalled();

    // Then
    expect(iphoneStandalone).toBe(false);

    // Given: iPadOS Safari in modalità desktop non installata
    setNavigatorProperty(
      'userAgent',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
    );
    setNavigatorProperty('platform', 'MacIntel');
    setNavigatorProperty('maxTouchPoints', 5);
    setNavigatorProperty('standalone', false);

    // When
    const ipadBrowser = isIosBrowserNotInstalled();

    // Then
    expect(ipadBrowser).toBe(true);

    // Given: iPadOS PWA installata tramite display-mode standalone
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true })),
    );

    // When
    const ipadStandalone = isIosBrowserNotInstalled();

    // Then
    expect(ipadStandalone).toBe(false);

    // Given: Android Chrome
    setNavigatorProperty(
      'userAgent',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/125.0.0.0 Mobile Safari/537.36',
    );
    setNavigatorProperty('platform', 'Linux armv8l');
    setNavigatorProperty('maxTouchPoints', 5);
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    );

    // When
    const androidBrowser = isIosBrowserNotInstalled();

    // Then
    expect(androidBrowser).toBe(false);
  });

  it('registra /sw.js, converte la chiave VAPID in Uint8Array, crea la subscription e invia p256dh/auth in Base64URL', async () => {
    // Given
    const vapidKeyBytes = makeUncompressedKey(0x11);
    const vapidPublicKey = toBase64Url(vapidKeyBytes);
    const p256dhBytes = makeUncompressedKey(0x22);
    const authBytes = makeAuthSecret(0x33);
    const subscription = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
      options: { applicationServerKey: vapidKeyBytes.buffer },
      getKey: vi.fn((name: 'p256dh' | 'auth') =>
        name === 'p256dh' ? p256dhBytes.buffer : authBytes.buffer,
      ),
      unsubscribe: vi.fn(async () => true),
    };
    const { register, subscribe } = setupPushEnvironment({
      existingSubscription: null,
      subscribeResult: subscription,
    });
    const sendSubscribe = vi.fn();

    // When
    await syncWebPushSubscription(vapidPublicKey, sendSubscribe);

    // Then
    expect(register).toHaveBeenCalledWith('/sw.js');
    expect(subscribe).toHaveBeenCalledTimes(1);
    const subscribeArgs = (
      subscribe.mock.calls as unknown as Array<
        [{ userVisibleOnly: boolean; applicationServerKey: Uint8Array }]
      >
    )[0][0];
    expect(subscribeArgs.userVisibleOnly).toBe(true);
    expect(subscribeArgs.applicationServerKey).toBeInstanceOf(Uint8Array);
    expect(Array.from(subscribeArgs.applicationServerKey)).toEqual(
      Array.from(vapidKeyBytes),
    );
    expect(sendSubscribe).toHaveBeenCalledWith({
      endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
      keys: {
        p256dh: toBase64Url(p256dhBytes),
        auth: toBase64Url(authBytes),
      },
    });
  });

  it('riusa la subscription esistente quando applicationServerKey coincide senza chiamare subscribe', async () => {
    // Given
    const vapidKeyBytes = makeUncompressedKey(0x14);
    const p256dhBytes = makeUncompressedKey(0x24);
    const authBytes = makeAuthSecret(0x34);
    const unsubscribe = vi.fn(async () => true);
    const existingSubscription = {
      endpoint: 'https://push.example.test/reuse',
      options: { applicationServerKey: vapidKeyBytes.buffer },
      getKey: vi.fn((name: 'p256dh' | 'auth') =>
        name === 'p256dh' ? p256dhBytes.buffer : authBytes.buffer,
      ),
      unsubscribe,
    };
    const { subscribe } = setupPushEnvironment({
      existingSubscription,
    });
    const sendSubscribe = vi.fn();

    // When
    await syncWebPushSubscription(toBase64Url(vapidKeyBytes), sendSubscribe);

    // Then
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(sendSubscribe).toHaveBeenCalledWith({
      endpoint: 'https://push.example.test/reuse',
      keys: {
        p256dh: toBase64Url(p256dhBytes),
        auth: toBase64Url(authBytes),
      },
    });
  });

  it('sostituisce la subscription esistente quando applicationServerKey cambia', async () => {
    // Given
    const oldKeyBytes = makeUncompressedKey(0x10);
    const newKeyBytes = makeUncompressedKey(0x44);
    const p256dhBytes = makeUncompressedKey(0x55);
    const authBytes = makeAuthSecret(0x66);
    const oldUnsubscribe = vi.fn(async () => true);
    const oldSubscription = {
      endpoint: 'https://push.example.test/old',
      options: { applicationServerKey: oldKeyBytes.buffer },
      getKey: vi.fn(),
      unsubscribe: oldUnsubscribe,
    };
    const newSubscription = {
      endpoint: 'https://push.example.test/new',
      options: { applicationServerKey: newKeyBytes.buffer },
      getKey: vi.fn((name: 'p256dh' | 'auth') =>
        name === 'p256dh' ? p256dhBytes.buffer : authBytes.buffer,
      ),
      unsubscribe: vi.fn(async () => true),
    };
    const { subscribe } = setupPushEnvironment({
      existingSubscription: oldSubscription,
      subscribeResult: newSubscription,
    });
    const sendSubscribe = vi.fn();

    // When
    await syncWebPushSubscription(toBase64Url(newKeyBytes), sendSubscribe);

    // Then
    expect(oldUnsubscribe).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(sendSubscribe).toHaveBeenCalledWith({
      endpoint: 'https://push.example.test/new',
      keys: {
        p256dh: toBase64Url(p256dhBytes),
        auth: toBase64Url(authBytes),
      },
    });
  });

  it('annulla la nuova subscription locale se sendSubscribe restituisce false', async () => {
    // Given
    const vapidKeyBytes = makeUncompressedKey(0x71);
    const p256dhBytes = makeUncompressedKey(0x72);
    const authBytes = makeAuthSecret(0x73);
    const unsubscribe = vi.fn(async () => true);
    const newSubscription = {
      endpoint: 'https://push.example.test/aborted',
      options: { applicationServerKey: vapidKeyBytes.buffer },
      getKey: vi.fn((name: 'p256dh' | 'auth') =>
        name === 'p256dh' ? p256dhBytes.buffer : authBytes.buffer,
      ),
      unsubscribe,
    };
    setupPushEnvironment({
      existingSubscription: null,
      subscribeResult: newSubscription,
    });
    const sendSubscribe = vi.fn(() => false);

    // When
    await syncWebPushSubscription(toBase64Url(vapidKeyBytes), sendSubscribe);

    // Then
    expect(sendSubscribe).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('rifiuta chiavi VAPID o endpoint non validi al confine dell’adapter', async () => {
    // Given
    const non04Key = makeUncompressedKey(0x11);
    non04Key[0] = 0x02;
    const validVapidBytes = makeUncompressedKey(0x11);
    const p256dhBytes = makeUncompressedKey(0x22);
    const authBytes = makeAuthSecret(0x33);
    const badEndpointSub = {
      endpoint: 'https://',
      options: { applicationServerKey: validVapidBytes.buffer },
      getKey: vi.fn((name: 'p256dh' | 'auth') =>
        name === 'p256dh' ? p256dhBytes.buffer : authBytes.buffer,
      ),
      unsubscribe: vi.fn(async () => true),
    };
    setupPushEnvironment({ existingSubscription: badEndpointSub });
    const sendSubscribe = vi.fn();

    // When
    const invalidChars = syncWebPushSubscription(
      'not-valid-key!',
      sendSubscribe,
    );
    const invalidSingleChar = syncWebPushSubscription('A', sendSubscribe);
    const invalidPrefix = syncWebPushSubscription(
      toBase64Url(non04Key),
      sendSubscribe,
    );
    const invalidEndpoint = syncWebPushSubscription(
      toBase64Url(validVapidBytes),
      sendSubscribe,
    );

    // Then
    await expect(invalidChars).rejects.toThrow('Chiave VAPID non valida.');
    await expect(invalidSingleChar).rejects.toThrow('Chiave VAPID non valida.');
    await expect(invalidPrefix).rejects.toThrow('Chiave VAPID non valida.');
    await expect(invalidEndpoint).rejects.toThrow(
      'Endpoint Web Push non valido.',
    );
    expect(sendSubscribe).not.toHaveBeenCalled();
  });

  it('annulla la subscription esistente senza registrare un nuovo Service Worker', async () => {
    // Given
    const unsubscribe = vi.fn(async () => true);
    const existingSubscription = {
      endpoint: 'https://push.example.test/active',
      unsubscribe,
    };
    const { getRegistration, register } = setupPushEnvironment({
      existingSubscription,
    });
    const sendUnsubscribe = vi.fn(() => {
      throw new Error('relay offline');
    });

    // When
    await unsubscribeWebPush(sendUnsubscribe);

    // Then
    expect(getRegistration).toHaveBeenCalledTimes(1);
    expect(register).not.toHaveBeenCalled();
    expect(sendUnsubscribe).toHaveBeenCalledWith(
      'https://push.example.test/active',
    );
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

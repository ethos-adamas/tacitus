import type { PermessoNotifiche } from '../../domain/preferenze';

const ENABLED_KEY = 'tacitus.v3.notifications.enabled';
export const DESKTOP_NOTIFICATION_AUTO_CLOSE_MS = 5_000;
export const SW_NOTIFICATION_CLICK_MESSAGE = 'tacitus.notification-click';
const GENERIC_NOTIFICATION_TITLE = 'Tacitus';
const GENERIC_NOTIFICATION_BODY = 'Hai ricevuto un nuovo messaggio';
const GENERIC_NOTIFICATION_TAG = 'tacitus-new-message';
const CONTACT_REQUEST_NOTIFICATION_BODY =
  'Nuova richiesta di contatto su Tacitus';
const CONTACT_REQUEST_NOTIFICATION_TAG = 'tacitus-contact-request';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const notificationsEnabled = (): boolean =>
  localStorage.getItem(ENABLED_KEY) === 'true';

export const saveNotificationsEnabled = (enabled: boolean): void => {
  localStorage.setItem(ENABLED_KEY, String(enabled));
};

export const notificationPermission = async (): Promise<PermessoNotifiche> =>
  'Notification' in window ? Notification.permission : 'unsupported';

export const requestNotificationPermission =
  async (): Promise<PermessoNotifiche> =>
    'Notification' in window
      ? await Notification.requestPermission()
      : 'unsupported';

const isStandaloneDisplayMode = (): boolean => {
  if (typeof navigator !== 'undefined') {
    const nav = navigator as Navigator & { standalone?: boolean };
    if (nav.standalone === true) return true;
  }
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
  ) {
    return window.matchMedia('(display-mode: standalone)').matches;
  }
  return false;
};

export const shouldNotify = (
  enabled: boolean,
  visibility: DocumentVisibilityState,
  focused: boolean,
): boolean => {
  if (!enabled) return false;
  if (visibility === 'visible' && isStandaloneDisplayMode()) return false;
  return visibility !== 'visible' || !focused;
};

const dispatchDesktopNotification = async (
  title: string,
  body: string,
  onClick: () => void,
  tag: string = GENERIC_NOTIFICATION_TAG,
): Promise<void> => {
  const notification = new Notification(title, {
    body,
    tag,
  });
  const timer = window.setTimeout(() => {
    notification.close();
  }, DESKTOP_NOTIFICATION_AUTO_CLOSE_MS);
  notification.onclose = () => {
    window.clearTimeout(timer);
  };
  notification.onclick = () => {
    window.clearTimeout(timer);
    window.focus();
    onClick();
    notification.close();
  };
};

export const showMessageNotification = async (
  onClick: () => void,
): Promise<void> =>
  dispatchDesktopNotification(
    GENERIC_NOTIFICATION_TITLE,
    GENERIC_NOTIFICATION_BODY,
    onClick,
  );

export const showGroupNotification = async (
  onClick: () => void,
): Promise<void> =>
  dispatchDesktopNotification(
    GENERIC_NOTIFICATION_TITLE,
    GENERIC_NOTIFICATION_BODY,
    onClick,
  );

export const showContactRequestNotification = async (
  onClick: () => void,
): Promise<void> =>
  dispatchDesktopNotification(
    GENERIC_NOTIFICATION_TITLE,
    CONTACT_REQUEST_NOTIFICATION_BODY,
    onClick,
    CONTACT_REQUEST_NOTIFICATION_TAG,
  );

export const listenForServiceWorkerNotificationClicks = (
  onNotificationClick: () => void,
): (() => void) => {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return () => undefined;
  }
  const handleMessage = (event: MessageEvent) => {
    if (
      isRecord(event.data) &&
      event.data.type === SW_NOTIFICATION_CLICK_MESSAGE
    ) {
      onNotificationClick();
    }
  };
  navigator.serviceWorker.addEventListener('message', handleMessage);
  return () => {
    navigator.serviceWorker.removeEventListener('message', handleMessage);
  };
};

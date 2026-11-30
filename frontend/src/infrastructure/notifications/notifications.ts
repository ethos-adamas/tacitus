import { isTauri } from '@tauri-apps/api/core';
import { parseGroupId, type GroupId } from '../../domain/gruppi';
import type { PermessoNotifiche } from '../../domain/preferenze';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';

const DENIED_KEY = 'tacitus.v3.notifications.denied';
const ENABLED_KEY = 'tacitus.v3.notifications.enabled';
export const DESKTOP_NOTIFICATION_AUTO_CLOSE_MS = 5_000;
export const SW_NOTIFICATION_CLICK_MESSAGE = 'tacitus.notification-click';
const GENERIC_NOTIFICATION_TITLE = 'Tacitus';
const GENERIC_NOTIFICATION_BODY = 'Hai ricevuto un nuovo messaggio';
const GENERIC_NOTIFICATION_TAG = 'tacitus-new-message';
type NotificationTarget =
  | { tipo: 'contatto'; tacitusId: TacitusId }
  | { tipo: 'gruppo'; groupId: GroupId };
const notificationTargets = new Map<number, NotificationTarget>();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const notificationsEnabled = (): boolean =>
  localStorage.getItem(ENABLED_KEY) === 'true';

export const saveNotificationsEnabled = (enabled: boolean): void => {
  localStorage.setItem(ENABLED_KEY, String(enabled));
};

export const notificationPermission = async (): Promise<PermessoNotifiche> => {
  if (isTauri()) {
    const { isPermissionGranted } =
      await import('@tauri-apps/plugin-notification');
    if (await isPermissionGranted()) return 'granted';
    return localStorage.getItem(DENIED_KEY) === 'true' ? 'denied' : 'default';
  }
  return 'Notification' in window ? Notification.permission : 'unsupported';
};

export const requestNotificationPermission =
  async (): Promise<PermessoNotifiche> => {
    const permission = isTauri()
      ? await (
          await import('@tauri-apps/plugin-notification')
        ).requestPermission()
      : 'Notification' in window
        ? await Notification.requestPermission()
        : 'unsupported';
    if (permission === 'denied') localStorage.setItem(DENIED_KEY, 'true');
    if (permission === 'granted') localStorage.removeItem(DENIED_KEY);
    return permission;
  };

export const notificationSoundSupported = (): boolean => !isTauri();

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
  target: NotificationTarget,
  extra: Record<string, string>,
  onClick: () => void,
): Promise<void> => {
  if (isTauri()) {
    const { sendNotification } =
      await import('@tauri-apps/plugin-notification');
    const id = crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fff_ffff;
    notificationTargets.set(id, target);
    sendNotification({
      id,
      title,
      body,
      extra,
      autoCancel: true,
    });
    return;
  }
  const notification = new Notification(title, {
    body,
    tag: GENERIC_NOTIFICATION_TAG,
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
  tacitusId: TacitusId,
  onClick: () => void,
): Promise<void> =>
  dispatchDesktopNotification(
    GENERIC_NOTIFICATION_TITLE,
    GENERIC_NOTIFICATION_BODY,
    { tipo: 'contatto', tacitusId },
    { tacitusId },
    onClick,
  );

export const showGroupNotification = async (
  groupId: GroupId,
  onClick: () => void,
): Promise<void> =>
  dispatchDesktopNotification(
    GENERIC_NOTIFICATION_TITLE,
    GENERIC_NOTIFICATION_BODY,
    { tipo: 'gruppo', groupId },
    { groupId },
    onClick,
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

export const listenForNotificationClicks = async (
  onClick: (tacitusId: TacitusId) => void,
  onGroupClick?: (groupId: GroupId) => void,
): Promise<() => void> => {
  if (!isTauri()) return () => undefined;
  const { onAction } = await import('@tauri-apps/plugin-notification');
  const listener = await onAction(rawEvent => {
    const event: Record<string, unknown> = isRecord(rawEvent) ? rawEvent : {};
    const notification: Record<string, unknown> = isRecord(event.notification)
      ? event.notification
      : {};
    const notificationExtra = isRecord(notification.extra)
      ? notification.extra
      : {};
    const eventExtra = isRecord(event.extra) ? event.extra : {};
    const rawId = notification.id ?? event.id;
    const id = typeof rawId === 'number' ? rawId : undefined;
    const savedTarget =
      id === undefined ? undefined : notificationTargets.get(id);
    const rawGroupId =
      notificationExtra.groupId ??
      eventExtra.groupId ??
      (savedTarget?.tipo === 'gruppo' ? savedTarget.groupId : undefined);
    const rawTacitusId =
      notificationExtra.tacitusId ??
      eventExtra.tacitusId ??
      (savedTarget?.tipo === 'contatto' ? savedTarget.tacitusId : undefined);
    if (typeof rawGroupId === 'string') {
      try {
        onGroupClick?.(parseGroupId(rawGroupId));
      } catch {
        // Gli eventi nativi sono input esterno: un target non valido va ignorato.
      }
    } else if (typeof rawTacitusId === 'string') {
      try {
        onClick(parseTacitusId(rawTacitusId));
      } catch {
        // Gli eventi nativi sono input esterno: un target non valido va ignorato.
      }
    }
    if (id !== undefined) notificationTargets.delete(id);
  });
  return () => void listener.unregister();
};

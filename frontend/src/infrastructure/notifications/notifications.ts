import { isTauri } from '@tauri-apps/api/core';
import { parseGroupId, type GroupId } from '../../domain/gruppi';
import type { PermessoNotifiche } from '../../domain/preferenze';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';

const DENIED_KEY = 'tacitus.v3.notifications.denied';
const ENABLED_KEY = 'tacitus.v3.notifications.enabled';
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
  const tag =
    target.tipo === 'contatto'
      ? 'tacitus-new-message'
      : `tacitus-group-${target.groupId}`;
  const notification = new Notification(title, { body, tag });
  notification.onclick = () => {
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
    'Tacitus',
    'Hai ricevuto un nuovo messaggio',
    { tipo: 'contatto', tacitusId },
    { tacitusId },
    onClick,
  );

export const showGroupNotification = async (
  groupId: GroupId,
  onClick: () => void,
  groupName?: string,
): Promise<void> =>
  dispatchDesktopNotification(
    groupName ? `Tacitus · ${groupName}` : 'Tacitus',
    groupName
      ? `Nuovo messaggio in ${groupName}`
      : 'Hai ricevuto un nuovo messaggio di gruppo',
    { tipo: 'gruppo', groupId },
    { groupId },
    onClick,
  );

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

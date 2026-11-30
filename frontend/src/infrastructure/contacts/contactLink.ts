import { isTauri } from '@tauri-apps/api/core';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';

export const PUBLIC_APP_ORIGIN = 'https://tacitus.ethos-adamas.it';
export const PENDING_CONTACT_LINK_KEY = 'tacitus.pending-contact-link';
const ADD_HASH_PREFIX = '#add=';

export const buildContactLink = (
  tacitusId: TacitusId,
  originOverride?: string,
): string => {
  const baseOrigin =
    originOverride ??
    (isTauri() ||
    typeof window === 'undefined' ||
    !window.location.origin.startsWith('http')
      ? PUBLIC_APP_ORIGIN
      : window.location.origin);
  return `${baseOrigin.replace(/\/+$/, '')}/${ADD_HASH_PREFIX}${tacitusId}`;
};

export const parseContactLinkHash = (hash: string): TacitusId | undefined => {
  const trimmed = hash.trim();
  if (!trimmed.toLowerCase().startsWith(ADD_HASH_PREFIX)) return undefined;
  const rawId = decodeURIComponent(
    trimmed.slice(ADD_HASH_PREFIX.length),
  ).trim();
  if (!rawId) return undefined;
  try {
    return parseTacitusId(rawId);
  } catch {
    return undefined;
  }
};

export const extractTacitusIdInput = (raw: string): TacitusId => {
  const trimmed = raw.trim();
  const hashIndex = trimmed.indexOf('#');
  if (hashIndex >= 0) {
    const fromHash = parseContactLinkHash(trimmed.slice(hashIndex));
    if (fromHash) return fromHash;
  }
  return parseTacitusId(trimmed);
};

export const readPendingContactLink = (): TacitusId | undefined => {
  try {
    const raw = sessionStorage.getItem(PENDING_CONTACT_LINK_KEY);
    if (!raw) return undefined;
    return parseTacitusId(raw);
  } catch {
    return undefined;
  }
};

export const clearPendingContactLink = (): void => {
  try {
    sessionStorage.removeItem(PENDING_CONTACT_LINK_KEY);
  } catch {
    // Ignore restricted storage environments.
  }
};

const savePendingContactLink = (tacitusId: TacitusId): void => {
  try {
    sessionStorage.setItem(PENDING_CONTACT_LINK_KEY, tacitusId);
  } catch {
    // Ignore restricted storage environments.
  }
};

export const capturePendingContactLink = (): TacitusId | undefined => {
  if (typeof window === 'undefined') return undefined;
  const parsed = parseContactLinkHash(window.location.hash);
  if (parsed) {
    savePendingContactLink(parsed);
    const url = new URL(window.location.href);
    url.hash = '';
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}`,
    );
    return parsed;
  }
  return readPendingContactLink();
};

export const canNativeShare = (): boolean =>
  typeof navigator !== 'undefined' && typeof navigator.share === 'function';

export const copyTextToClipboard = async (text: string): Promise<void> => {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  throw new Error('Appunti non disponibili.');
};

export const shareContactLink = async (
  nickname: string,
  tacitusId: TacitusId,
): Promise<'shared' | 'copied' | 'cancelled'> => {
  const url = buildContactLink(tacitusId);
  if (canNativeShare()) {
    try {
      await navigator.share({
        title: `Tacitus · ${nickname}`,
        text: `Aggiungimi su Tacitus (${nickname})`,
        url,
      });
      return 'shared';
    } catch (reason) {
      if (reason instanceof Error && reason.name === 'AbortError') {
        return 'cancelled';
      }
    }
  }
  await copyTextToClipboard(url);
  return 'copied';
};

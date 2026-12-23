import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';

export const PUBLIC_APP_ORIGIN = 'https://tacitus.ethos-adamas.it';
export const PENDING_CONTACT_LINK_KEY = 'tacitus.pending-contact-link';
const ADD_HASH_PREFIX = '#add=';
const ADD_PARAM_PATTERN = /[#?&]add=([^\s&#?]+)/i;
const TRAILING_PUNCTUATION_PATTERN = /[.,;:!?)\]}\x27\x22»]+$/;
const FORMATTED_ID_PATTERN =
  /(?<![0-9A-Za-z])[0-9A-Za-z]{5}(?:-[0-9A-Za-z]{5}){3}-[0-9A-Za-z]{6}(?![0-9A-Za-z])/g;
const COMPACT_ID_PATTERN = /(?<![0-9A-Za-z])[0-9A-Za-z]{26}(?![0-9A-Za-z])/g;

export type ContactLinkCaptureResult =
  | { kind: 'valid'; tacitusId: TacitusId }
  | { kind: 'invalid' }
  | { kind: 'none' };

const safeDecodeUriComponent = (value: string): string | undefined => {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
};

const tryParseTacitusId = (value: string): TacitusId | undefined => {
  try {
    return parseTacitusId(value);
  } catch {
    return undefined;
  }
};

const clearWindowHash = (): void => {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  url.hash = '';
  window.history.replaceState(
    window.history.state,
    '',
    `${url.pathname}${url.search}`,
  );
};

export const buildContactLink = (
  tacitusId: TacitusId,
  originOverride?: string,
): string => {
  const baseOrigin =
    originOverride ??
    (typeof window === 'undefined' || !window.location.origin.startsWith('http')
      ? PUBLIC_APP_ORIGIN
      : window.location.origin);
  return `${baseOrigin.replace(/\/+$/, '')}/${ADD_HASH_PREFIX}${tacitusId}`;
};

export const hasContactLinkHash = (hash: string): boolean =>
  hash.trim().toLowerCase().startsWith(ADD_HASH_PREFIX);

export const parseContactLinkHash = (hash: string): TacitusId | undefined => {
  const trimmed = hash.trim();
  if (!hasContactLinkHash(trimmed)) return undefined;
  const rawToken = trimmed
    .slice(ADD_HASH_PREFIX.length)
    .trimStart()
    .split(/[&#?\s]/, 1)[0];
  if (!rawToken) return undefined;
  const decoded = safeDecodeUriComponent(rawToken);
  if (!decoded) return undefined;
  const candidate = (decoded.trim().split(/[&#?\s]/, 1)[0] ?? '')
    .trim()
    .replace(TRAILING_PUNCTUATION_PATTERN, '');
  if (!candidate) return undefined;
  return tryParseTacitusId(candidate);
};

export const extractTacitusIdInput = (raw: string): TacitusId => {
  const trimmed = raw.trim();
  const direct = tryParseTacitusId(trimmed);
  if (direct) return direct;

  const paramMatch = ADD_PARAM_PATTERN.exec(trimmed);
  if (paramMatch?.[1]) {
    const decoded = safeDecodeUriComponent(paramMatch[1]);
    if (decoded) {
      const cleaned = decoded.trim().replace(TRAILING_PUNCTUATION_PATTERN, '');
      const fromParam = tryParseTacitusId(cleaned);
      if (fromParam) return fromParam;
    }
  }

  for (const match of trimmed.matchAll(FORMATTED_ID_PATTERN)) {
    const parsed = tryParseTacitusId(match[0]);
    if (parsed) return parsed;
  }

  for (const match of trimmed.matchAll(COMPACT_ID_PATTERN)) {
    const parsed = tryParseTacitusId(match[0]);
    if (parsed) return parsed;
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

export const peekPendingContactLink = (): TacitusId | undefined => {
  if (
    typeof window !== 'undefined' &&
    hasContactLinkHash(window.location.hash)
  ) {
    const parsed = parseContactLinkHash(window.location.hash);
    if (parsed) {
      savePendingContactLink(parsed);
      return parsed;
    }
    return undefined;
  }
  return readPendingContactLink();
};

export const capturePendingContactLinkResult = (): ContactLinkCaptureResult => {
  if (
    typeof window !== 'undefined' &&
    hasContactLinkHash(window.location.hash)
  ) {
    const parsed = parseContactLinkHash(window.location.hash);
    clearWindowHash();
    if (parsed) {
      savePendingContactLink(parsed);
      return { kind: 'valid', tacitusId: parsed };
    }
    clearPendingContactLink();
    return { kind: 'invalid' };
  }
  const pending = readPendingContactLink();
  return pending ? { kind: 'valid', tacitusId: pending } : { kind: 'none' };
};

export const canNativeShare = (): boolean =>
  typeof navigator !== 'undefined' && typeof navigator.share === 'function';

export const canReadClipboard = (): boolean =>
  typeof navigator !== 'undefined' &&
  typeof navigator.clipboard?.readText === 'function';

export const readTextFromClipboard = async (): Promise<string> => {
  if (navigator.clipboard?.readText) {
    return navigator.clipboard.readText();
  }
  throw new Error('Appunti non disponibili.');
};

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

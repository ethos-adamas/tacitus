import type { TacitusId } from './tacitusId';

export const MAX_MESSAGE_LENGTH = 4_000;
export const MAX_REPLY_MESSAGE_ID_LENGTH = 64;
export const MAX_REPLY_EXCERPT_LENGTH = 160;
export const MAX_REACTION_EMOJI_LENGTH = 32;
export const MAX_FILE_NAME_LENGTH = 160;
export const MAX_FILE_MIME_LENGTH = 128;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_GROUP_FILE_BYTES = 2 * 1024 * 1024;
const GENERATED_REPLY_EXCERPT_LENGTH = 120;
const SAFE_MIME_PATTERN =
  /^[a-z0-9][a-z0-9!#$&^_.+-]{0,62}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,62}$/i;

export type AllegatoFile = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
};

export type ContattoCondiviso = {
  tacitusId: TacitusId;
  nickname: string;
};

export type RiferimentoRisposta = {
  messageId: string;
  senderId?: TacitusId;
  excerpt: string;
};

export type Messaggio = {
  id: string;
  direzione: 'ricevuto' | 'inviato';
  testo: string;
  creatoIl: number;
  album?: { id: string; count: number };
  file?: AllegatoFile;
  contattoCondiviso?: ContattoCondiviso;
  rispostaA?: RiferimentoRisposta;
  reazioni?: Record<TacitusId, string>;
};

export const isValidFileName = (value: string): boolean =>
  value.length > 0 &&
  value.length <= MAX_FILE_NAME_LENGTH &&
  !/[\p{Cc}/\\]/u.test(value) &&
  value.trim().length > 0;

export const isValidFileMimeType = (value: string): boolean =>
  value.length > 0 &&
  value.length <= MAX_FILE_MIME_LENGTH &&
  SAFE_MIME_PATTERN.test(value);

export const sanitizeFileName = (raw: string): string => {
  const base = raw.split(/[/\\]/).pop() ?? '';
  const cleaned = base.replace(/\p{Cc}/gu, '').trim();
  if (!cleaned) return 'file';
  let result = '';
  for (const char of cleaned) {
    if (result.length + char.length > MAX_FILE_NAME_LENGTH) break;
    result += char;
  }
  return result || 'file';
};

export const sanitizeFileMimeType = (raw: string | undefined): string => {
  const trimmed = (raw ?? '').split(';')[0].trim().toLowerCase();
  return isValidFileMimeType(trimmed) ? trimmed : 'application/octet-stream';
};

export const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const isValidReplyMessageId = (value: string): boolean =>
  value.length > 0 &&
  value.length <= MAX_REPLY_MESSAGE_ID_LENGTH &&
  !/[\p{Cc}\s]/u.test(value);

export const isValidReplyExcerpt = (value: string): boolean =>
  value.length <= MAX_REPLY_EXCERPT_LENGTH && !/\p{Cc}/u.test(value);

export const isValidReactionEmoji = (value: string): boolean =>
  value.length > 0 &&
  value.length <= MAX_REACTION_EMOJI_LENGTH &&
  !/[\p{Cc}\s]/u.test(value);

export const estrattoRisposta = (messaggio: {
  testo: string;
  album?: { count: number };
  file?: { name: string };
  contattoCondiviso?: { nickname: string };
}): string => {
  if (messaggio.album) {
    return messaggio.album.count > 1
      ? `Album (${messaggio.album.count} foto)`
      : 'Foto';
  }
  if (messaggio.file) {
    const label = `File: ${messaggio.file.name}`;
    let excerpt = '';
    for (const char of label) {
      if (excerpt.length + char.length > GENERATED_REPLY_EXCERPT_LENGTH) break;
      excerpt += char;
    }
    return excerpt;
  }
  if (messaggio.contattoCondiviso) {
    return `Contatto: ${messaggio.contattoCondiviso.nickname}`;
  }
  const normalized = messaggio.testo.replace(/\s+/g, ' ').trim();
  let excerpt = '';
  for (const char of normalized) {
    if (excerpt.length + char.length > GENERATED_REPLY_EXCERPT_LENGTH) break;
    excerpt += char;
  }
  return excerpt;
};

export const applicaReazione = (
  messaggi: ReadonlyArray<{
    id: string;
    direzione: 'ricevuto' | 'inviato';
    reazioni?: Record<TacitusId, string>;
  }>,
  targetMessageId: string,
  autoreId: TacitusId,
  emoji: string | null,
): 'ricevuto' | 'inviato' | undefined => {
  const messaggio = messaggi.find(item => item.id === targetMessageId);
  if (!messaggio) return undefined;
  if (emoji === null) {
    if (messaggio.reazioni) {
      delete messaggio.reazioni[autoreId];
      if (Object.keys(messaggio.reazioni).length === 0) {
        delete messaggio.reazioni;
      }
    }
    return messaggio.direzione;
  }
  messaggio.reazioni ??= {};
  messaggio.reazioni[autoreId] = emoji;
  return messaggio.direzione;
};

export const accodaReazioneNonLetta = (
  target: { reazioniNonLette?: string[] },
  messageId: string,
): void => {
  target.reazioniNonLette ??= [];
  if (!target.reazioniNonLette.includes(messageId)) {
    target.reazioniNonLette.push(messageId);
  }
};

export const rimuoviReazioneNonLetta = (
  target: { reazioniNonLette?: string[] },
  messageId: string,
): void => {
  if (!target.reazioniNonLette) return;
  const remaining = target.reazioniNonLette.filter(id => id !== messageId);
  if (remaining.length > 0) {
    target.reazioniNonLette = remaining;
  } else {
    delete target.reazioniNonLette;
  }
};

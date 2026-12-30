import { piuRecente, type Organizzazione } from './organizzazione';
import { parseTacitusId, type TacitusId } from './tacitusId';
import { reactionDigest } from './tacitusReactions';
import { unisciVoti, type Sondaggio } from './sondaggi';

export const MAX_MESSAGE_LENGTH = 4_000;
export const MAX_MESSAGE_ID_LENGTH = 128;
export const MAX_REPLY_MESSAGE_ID_LENGTH = 64;
export const MAX_REPLY_EXCERPT_LENGTH = 160;
export const MAX_REACTION_EMOJI_LENGTH = 32;
export const MAX_FILE_NAME_LENGTH = 160;
export const MAX_FILE_MIME_LENGTH = 128;
export const MAX_FILE_BYTES = 32 * 1024 * 1024;
export const MAX_GROUP_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_STICKER_BYTES = 2 * 1024 * 1024;
export const MAX_GIF_BYTES = 10 * 1024 * 1024;
export const MAX_VOICE_BLOB_BYTES = 2 * 1024 * 1024;
export const VOICE_BLOB_TTL_SECS = 7 * 24 * 60 * 60;
export const MAX_VOICE_DURATION_MS = 300_000;
export const MAX_GROUP_CALL_PARTICIPANTS = 8;
export const MAX_PINNED_MESSAGES_PER_CHAT = 25;
export const MAX_VOICE_MIME_LENGTH = 64;
export const MAX_VOICE_WAVEFORM_BARS = 64;
const GENERATED_REPLY_EXCERPT_LENGTH = 120;
const SAFE_MIME_PATTERN =
  /^[a-z0-9][a-z0-9!#$&^_.+-]{0,62}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,62}$/i;
const VOICE_BLOB_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const VOICE_KEY_32B_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const VOICE_IV_12B_PATTERN = /^[A-Za-z0-9_-]{16}$/;
const VOICE_SHA256_32B_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SAFE_VOICE_MIME_PATTERN = /^[a-z0-9/+.;=_-]+$/i;

export type FileKind = 'sticker' | 'gif' | 'video' | 'document';

export type AllegatoFile = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind?: FileKind;
  reaction?: true;
};

const inlineVideoTypes = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/ogg',
]);

const validFileKind = (
  kind: unknown,
  mimeType: string,
  size: number,
): kind is FileKind => {
  switch (kind) {
    case 'sticker':
      return (
        (mimeType === 'image/png' || mimeType === 'image/webp') &&
        size <= MAX_STICKER_BYTES
      );
    case 'gif':
      return mimeType === 'image/gif' && size <= MAX_GIF_BYTES;
    case 'video':
      return inlineVideoTypes.has(mimeType);
    case 'document':
      return true;
    default:
      return false;
  }
};

// A 5.4 reader keeps the video and drops the optional marker. Never infer
// autoplay from a filename alone. The content adapter also checks the digest.
const isReactionVideo = (file: Omit<AllegatoFile, 'id'>) =>
  file.reaction === true &&
  file.kind === 'video' &&
  file.mimeType === 'video/mp4' &&
  !!reactionDigest(file.name, file.size);

// 5.3 stored only the picker's name and MIME. An explicit document always
// keeps its presentation, even when its name resembles an old sticker.
export const fileKind = (file: Omit<AllegatoFile, 'id'>): FileKind => {
  const { kind, mimeType, name, size } = file;
  if (kind) return isReactionVideo(file) ? 'gif' : kind;
  if (validFileKind('gif', mimeType, size)) return 'gif';
  if (inlineVideoTypes.has(mimeType)) return 'video';
  if (
    validFileKind('sticker', mimeType, size) &&
    /^adesivo-.+\.(png|webp)$/i.test(name) &&
    name.toLowerCase().endsWith('.' + mimeType.slice(6))
  )
    return 'sticker';
  return 'document';
};

// Approval follows the content, including photos and videos sent as files.
// An album has no file metadata.
export const requiresMediaConsent = (file?: AllegatoFile): boolean => {
  if (!file) return true;
  const kind = fileKind(file);
  if (kind === 'sticker' || kind === 'gif')
    return (
      !isReactionVideo(file) && !validFileKind(kind, file.mimeType, file.size)
    );
  const mime = file.mimeType.toLowerCase();
  return (
    mime.startsWith('video/') ||
    (mime.startsWith('image/') && mime !== 'image/gif') ||
    /\.(?:jpe?g|jfif|png|webp|heic|heif|avif|bmp|tiff?|dng|mp4|mov|webm|ogv|avi|mkv|m4v|3gp|mpeg|mpg)$/i.test(
      file.name,
    )
  );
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

export type MessaggioVocale = {
  blobId: string;
  key: string;
  iv: string;
  sha256: string;
  mimeType: string;
  durationMs: number;
  sizeBytes: number;
  waveform: number[];
};

export type MessaggioFissato = {
  messageId: string;
  fissatoIl: number;
  fissatoDa: TacitusId;
};

export type Messaggio = {
  id: string;
  direzione: 'ricevuto' | 'inviato';
  testo: string;
  creatoIl: number;
  modificatoIl?: number;
  sondaggio?: Sondaggio;
  organizzazione?: Organizzazione;
  origine?: { tipo: 'contatto' | 'gruppo'; scopeId: string; messageId: string };
  album?: { id: string; count: number };
  file?: AllegatoFile;
  contattoCondiviso?: ContattoCondiviso;
  vocale?: MessaggioVocale;
  vocaleAscoltato?: true;
  rispostaA?: RiferimentoRisposta;
  reazioni?: Record<TacitusId, string>;
};

export const isTextMessage = (message: Messaggio): boolean =>
  !message.album &&
  !message.file &&
  !message.vocale &&
  !message.contattoCondiviso &&
  !message.sondaggio &&
  Boolean(message.testo.trim());

export const isEditableMessage = (message: Messaggio): boolean =>
  message.direzione === 'inviato' &&
  isTextMessage(message) &&
  isValidPinTargetMessageId(message.id);

// Two devices can edit in the same millisecond. Use code unit order as a
// deterministic tie breaker independent of the language of either client.
export const modificaPiuRecente = (
  message: Messaggio,
  testo: string,
  modificatoIl: number,
): boolean =>
  isTextMessage(message) &&
  Number.isSafeInteger(modificatoIl) &&
  (modificatoIl > (message.modificatoIl ?? 0) ||
    (modificatoIl === message.modificatoIl && testo > message.testo));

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

export const isValidPinTargetMessageId = (value: string): boolean =>
  value.length > 0 &&
  value.length <= MAX_MESSAGE_ID_LENGTH &&
  !/[\p{Cc}\s]/u.test(value);

export const isValidVoiceMimeType = (value: string): boolean =>
  value.startsWith('audio/') &&
  value.length > 'audio/'.length &&
  value.length <= MAX_VOICE_MIME_LENGTH &&
  SAFE_VOICE_MIME_PATTERN.test(value);

export const estrattoRisposta = (messaggio: {
  testo: string;
  album?: { count: number };
  file?: { name: string };
  contattoCondiviso?: { nickname: string };
  vocale?: Pick<MessaggioVocale, 'durationMs'>;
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
  if (messaggio.vocale) {
    return 'Messaggio vocale';
  }
  const normalized = messaggio.testo.replace(/\s+/g, ' ').trim();
  let excerpt = '';
  for (const char of normalized) {
    if (excerpt.length + char.length > GENERATED_REPLY_EXCERPT_LENGTH) break;
    excerpt += char;
  }
  return excerpt;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isValidAttachmentId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_REPLY_MESSAGE_ID_LENGTH &&
  !/[\p{Cc}\s]/u.test(value);

const parseOptionalAlbum = (
  value: unknown,
): { ok: true; value?: { id: string; count: number } } | { ok: false } => {
  if (value === undefined) return { ok: true };
  if (!isRecord(value)) return { ok: false };
  const { id, count } = value;
  if (
    !isValidAttachmentId(id) ||
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 10
  ) {
    return { ok: false };
  }
  return { ok: true, value: { id, count } };
};

export const parseAllegatoFile = (value: unknown): AllegatoFile | undefined => {
  if (!isRecord(value)) return undefined;
  const { id, name, mimeType, size, kind } = value;
  if (
    !isValidAttachmentId(id) ||
    typeof name !== 'string' ||
    !isValidFileName(name) ||
    typeof mimeType !== 'string' ||
    !isValidFileMimeType(mimeType) ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > MAX_FILE_BYTES
  ) {
    return undefined;
  }
  if (kind === undefined)
    return value.reaction === undefined
      ? { id, name, mimeType, size }
      : undefined;
  if (!validFileKind(kind, mimeType, size)) return undefined;
  const file: AllegatoFile = { id, name, mimeType, size, kind };
  if (value.reaction === undefined) return file;
  if (value.reaction !== true) return undefined;
  const marked = { ...file, reaction: true as const };
  return isReactionVideo(marked) ? marked : undefined;
};

const parseOptionalSharedContact = (
  value: unknown,
): { ok: true; value?: ContattoCondiviso } | { ok: false } => {
  if (value === undefined) return { ok: true };
  if (!isRecord(value)) return { ok: false };
  if (
    typeof value.tacitusId !== 'string' ||
    typeof value.nickname !== 'string'
  ) {
    return { ok: false };
  }
  const nickname = value.nickname;
  if (
    !nickname.trim() ||
    [...nickname].length > 24 ||
    /\p{Cc}/u.test(nickname)
  ) {
    return { ok: false };
  }
  try {
    return {
      ok: true,
      value: {
        tacitusId: parseTacitusId(value.tacitusId),
        nickname,
      },
    };
  } catch {
    return { ok: false };
  }
};

const parseOptionalReply = (
  value: unknown,
): { ok: true; value?: RiferimentoRisposta } | { ok: false } => {
  if (value === undefined) return { ok: true };
  if (!isRecord(value)) return { ok: false };
  const { messageId, excerpt, senderId } = value;
  if (
    typeof messageId !== 'string' ||
    !isValidReplyMessageId(messageId) ||
    typeof excerpt !== 'string' ||
    !isValidReplyExcerpt(excerpt)
  ) {
    return { ok: false };
  }
  if (senderId === undefined) {
    return { ok: true, value: { messageId, excerpt } };
  }
  if (typeof senderId !== 'string') return { ok: false };
  try {
    return {
      ok: true,
      value: {
        messageId,
        senderId: parseTacitusId(senderId),
        excerpt,
      },
    };
  } catch {
    return { ok: false };
  }
};

const parseOptionalReactions = (
  value: unknown,
): { ok: true; value?: Record<TacitusId, string> } | { ok: false } => {
  if (value === undefined) return { ok: true };
  if (!isRecord(value)) return { ok: false };
  const entries = Object.entries(value);
  if (entries.length === 0) return { ok: true };
  const result: Record<TacitusId, string> = {};
  for (const [rawId, rawEmoji] of entries) {
    if (typeof rawEmoji !== 'string' || !isValidReactionEmoji(rawEmoji)) {
      return { ok: false };
    }
    try {
      result[parseTacitusId(rawId)] = rawEmoji;
    } catch {
      return { ok: false };
    }
  }
  return { ok: true, value: result };
};

export type RegistrazioneVocale = Pick<
  MessaggioVocale,
  'mimeType' | 'durationMs' | 'waveform'
>;

export const parseRegistrazioneVocale = (
  value: unknown,
): RegistrazioneVocale | undefined => {
  if (!isRecord(value)) return undefined;
  const { mimeType, durationMs, waveform } = value;
  if (
    typeof mimeType !== 'string' ||
    !isValidVoiceMimeType(mimeType) ||
    typeof durationMs !== 'number' ||
    !Number.isSafeInteger(durationMs) ||
    durationMs < 1 ||
    durationMs > MAX_VOICE_DURATION_MS ||
    !Array.isArray(waveform) ||
    waveform.length < 1 ||
    waveform.length > MAX_VOICE_WAVEFORM_BARS
  ) {
    return undefined;
  }
  const normalizedWaveform: number[] = [];
  for (const bar of waveform) {
    if (
      typeof bar !== 'number' ||
      !Number.isSafeInteger(bar) ||
      bar < 0 ||
      bar > 100
    ) {
      return undefined;
    }
    normalizedWaveform.push(bar === 0 ? 0 : bar);
  }
  return { mimeType, durationMs, waveform: normalizedWaveform };
};

export const parseMessaggioVocale = (
  value: unknown,
): MessaggioVocale | undefined => {
  if (!isRecord(value)) return undefined;
  const { blobId, key, iv, sha256, sizeBytes } = value;
  if (
    typeof blobId !== 'string' ||
    !VOICE_BLOB_ID_PATTERN.test(blobId) ||
    typeof key !== 'string' ||
    !VOICE_KEY_32B_PATTERN.test(key) ||
    typeof iv !== 'string' ||
    !VOICE_IV_12B_PATTERN.test(iv) ||
    typeof sha256 !== 'string' ||
    !VOICE_SHA256_32B_PATTERN.test(sha256) ||
    typeof sizeBytes !== 'number' ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1 ||
    sizeBytes > MAX_VOICE_BLOB_BYTES
  )
    return undefined;
  const recording = parseRegistrazioneVocale(value);
  return recording
    ? { blobId, key, iv, sha256, sizeBytes, ...recording }
    : undefined;
};

const parseOptionalVoice = (
  value: unknown,
): { ok: true; value?: MessaggioVocale } | { ok: false } => {
  if (value === undefined) return { ok: true };
  const parsed = parseMessaggioVocale(value);
  return parsed ? { ok: true, value: parsed } : { ok: false };
};

export const parseMessaggio = (value: unknown): Messaggio | undefined => {
  if (!isRecord(value)) return undefined;
  const { id, direzione, testo, creatoIl } = value;
  if (
    typeof id !== 'string' ||
    !id.trim() ||
    id.length > MAX_MESSAGE_ID_LENGTH ||
    /\p{Cc}/u.test(id)
  ) {
    return undefined;
  }
  if (direzione !== 'ricevuto' && direzione !== 'inviato') return undefined;
  if (typeof testo !== 'string') return undefined;
  if (
    typeof creatoIl !== 'number' ||
    !Number.isSafeInteger(creatoIl) ||
    creatoIl < 1
  ) {
    return undefined;
  }
  const album = parseOptionalAlbum(value.album);
  const file = parseAllegatoFile(value.file);
  const contattoCondiviso = parseOptionalSharedContact(value.contattoCondiviso);
  const vocale = parseOptionalVoice(value.vocale);
  const rispostaA = parseOptionalReply(value.rispostaA);
  const reazioni = parseOptionalReactions(value.reazioni);
  const modificatoIl = value.modificatoIl;
  if (
    modificatoIl !== undefined &&
    (typeof modificatoIl !== 'number' ||
      !Number.isSafeInteger(modificatoIl) ||
      modificatoIl < 1 ||
      !testo.trim() ||
      [...testo].length > MAX_MESSAGE_LENGTH ||
      value.album ||
      value.file ||
      value.contattoCondiviso ||
      value.vocale ||
      value.sondaggio)
  ) {
    return undefined;
  }
  if (
    !album.ok ||
    (value.file !== undefined && !file) ||
    !contattoCondiviso.ok ||
    !vocale.ok ||
    !rispostaA.ok ||
    !reazioni.ok
  ) {
    return undefined;
  }
  return {
    id,
    direzione,
    testo,
    creatoIl,
    ...(modificatoIl !== undefined ? { modificatoIl } : {}),
    ...(album.value ? { album: album.value } : {}),
    ...(file ? { file } : {}),
    ...(contattoCondiviso.value
      ? { contattoCondiviso: contattoCondiviso.value }
      : {}),
    ...(vocale.value ? { vocale: vocale.value } : {}),
    ...(rispostaA.value ? { rispostaA: rispostaA.value } : {}),
    ...(reazioni.value ? { reazioni: reazioni.value } : {}),
  };
};

export const applicaReazione = <
  T extends {
    id: string;
    direzione: 'ricevuto' | 'inviato';
    reazioni?: Record<TacitusId, string>;
  },
>(
  messaggi: readonly T[],
  targetMessageId: string,
  autoreId: TacitusId,
  emoji: string | null,
): { messaggi: T[]; direzione?: 'ricevuto' | 'inviato' } => {
  const index = messaggi.findIndex(item => item.id === targetMessageId);
  if (index < 0) return { messaggi: messaggi.slice() };
  const target = messaggi[index];
  const nextMessaggi = messaggi.slice();
  if (emoji === null) {
    if (!target.reazioni || !(autoreId in target.reazioni)) {
      return { messaggi: nextMessaggi, direzione: target.direzione };
    }
    const nextReazioni: Record<TacitusId, string> = { ...target.reazioni };
    delete nextReazioni[autoreId];
    if (Object.keys(nextReazioni).length === 0) {
      const updated: T = { ...target };
      delete updated.reazioni;
      nextMessaggi[index] = updated;
    } else {
      nextMessaggi[index] = { ...target, reazioni: nextReazioni };
    }
    return { messaggi: nextMessaggi, direzione: target.direzione };
  }
  nextMessaggi[index] = {
    ...target,
    reazioni: { ...(target.reazioni ?? {}), [autoreId]: emoji },
  };
  return { messaggi: nextMessaggi, direzione: target.direzione };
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

const mergeReactions = (
  first?: Record<TacitusId, string>,
  second?: Record<TacitusId, string>,
): Record<TacitusId, string> | undefined => {
  if (!first && !second) return undefined;
  return { ...(first ?? {}), ...(second ?? {}) };
};

export const unisciMessaggiCronologici = <
  T extends Messaggio & { mittenteId?: TacitusId; menzioni?: TacitusId[] },
>(
  esistenti: readonly T[],
  inArrivo: readonly T[],
): { uniti: T[]; aggiunti: number } => {
  if (inArrivo.length === 0) {
    return { uniti: [...esistenti], aggiunti: 0 };
  }
  if (inArrivo.length === 1) {
    const incoming = inArrivo[0];
    if (esistenti.length === 0) {
      return { uniti: [incoming], aggiunti: 1 };
    }
    const last = esistenti[esistenti.length - 1];
    if (
      !incoming.modificatoIl &&
      !incoming.sondaggio &&
      !incoming.organizzazione &&
      !incoming.file?.kind &&
      (incoming.creatoIl > last.creatoIl ||
        (incoming.creatoIl === last.creatoIl &&
          incoming.id.localeCompare(last.id) > 0)) &&
      !esistenti.some(item => item.id === incoming.id)
    ) {
      return { uniti: [...esistenti, incoming], aggiunti: 1 };
    }
  }
  const byId = new Map<string, T>();
  for (const item of esistenti) {
    byId.set(item.id, item);
  }
  let aggiunti = 0;
  for (const item of inArrivo) {
    const existing = byId.get(item.id);
    if (!existing) {
      byId.set(item.id, item);
      aggiunti += 1;
    } else {
      if (
        existing.direzione !== item.direzione ||
        existing.mittenteId !== item.mittenteId
      )
        continue;
      const mergedReactions = mergeReactions(existing.reazioni, item.reazioni);
      let updated = mergedReactions
        ? { ...existing, reazioni: mergedReactions }
        : existing;
      if (
        item.modificatoIl &&
        modificaPiuRecente(existing, item.testo, item.modificatoIl)
      ) {
        updated = {
          ...updated,
          testo: item.testo,
          modificatoIl: item.modificatoIl,
        };
        if (item.menzioni) updated.menzioni = item.menzioni;
        else delete updated.menzioni;
      }
      if (
        existing.sondaggio &&
        item.sondaggio &&
        existing.testo === item.testo
      ) {
        updated = {
          ...updated,
          sondaggio: unisciVoti(existing.sondaggio, item.sondaggio),
        };
      }
      if (
        item.organizzazione &&
        piuRecente(item.organizzazione, existing.organizzazione)
      ) {
        updated = { ...updated, organizzazione: item.organizzazione };
      }
      if (item.origine && !existing.origine) {
        updated = { ...updated, origine: item.origine };
      }
      if (
        item.file?.kind &&
        existing.file &&
        (!existing.file.kind ||
          (existing.file.kind === 'video' &&
            !existing.file.reaction &&
            isReactionVideo(item.file))) &&
        existing.file.id === item.file.id &&
        existing.file.name === item.file.name &&
        existing.file.mimeType === item.file.mimeType &&
        existing.file.size === item.file.size
      ) {
        updated = { ...updated, file: item.file };
      }
      byId.set(item.id, updated);
    }
  }
  const uniti = [...byId.values()].sort((a, b) => {
    if (a.creatoIl !== b.creatoIl) return a.creatoIl - b.creatoIl;
    return a.id.localeCompare(b.id);
  });
  return { uniti, aggiunti };
};

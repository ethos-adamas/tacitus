import { MAX_GROUP_MENTIONS } from '../../domain/gruppi';
import type { FotoProfilo } from '../../domain/fotoProfilo';
import { parseFotoProfilo } from '../identity/fotoProfiloCodec';
import {
  altreScelteValide,
  MAX_POLL_OPTIONS,
  parseSondaggio,
  type NuovoSondaggio,
} from '../../domain/sondaggi';
import {
  isValidPinTargetMessageId,
  isValidReactionEmoji,
  isValidReplyExcerpt,
  isValidReplyMessageId,
  MAX_GROUP_FILE_BYTES,
  MAX_MESSAGE_LENGTH,
  parseAllegatoFile,
  parseMessaggioVocale,
  type AllegatoFile,
  type MessaggioVocale,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import {
  CHUNK_BYTES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  validAlbumId,
} from '../album/album';
import { base64UrlDecodedByteLength } from '../encoding/base64Url';
import {
  parseAttachmentManifest,
  type AttachmentManifest,
} from './attachmentManifest';

export const MAX_GROUP_ALBUM_CHUNKS = 160;
const MAX_CONTENT_JSON_LENGTH = 32_000;

export type ContenutoMessaggio =
  | AttachmentManifest
  | { type: 'profile.photo'; foto: FotoProfilo }
  | { type: 'chat.edit'; targetMessageId: string; text: string }
  | ({ type: 'group.poll' } & NuovoSondaggio)
  | {
      type: 'group.vote';
      targetMessageId: string;
      option: number;
      additionalOptions?: number[];
    }
  | { type: 'group.vote.clear'; targetMessageId: string }
  | {
      type: 'chat.reply';
      text: string;
      replyTo: RiferimentoRisposta;
      mentions?: TacitusId[];
    }
  | { type: 'chat.mention'; text: string; mentions: TacitusId[] }
  | { type: 'chat.contact'; tacitusId: TacitusId; nickname: string }
  | { type: 'chat.reaction'; targetMessageId: string; emoji: string | null }
  | {
      type: 'chat.pin';
      targetMessageId: string;
      pinned: boolean;
      pinnedAt: number;
    }
  | { type: 'chat.voice'; vocale: MessaggioVocale }
  | { type: 'group.album.start'; id: string; sizes: number[] }
  | {
      type: 'group.album.chunk';
      id: string;
      index: number;
      offset: number;
      data: string;
    }
  | { type: 'group.album.cancel'; id: string }
  | ({ type: 'group.file.start' } & AllegatoFile)
  | {
      type: 'group.file.chunk';
      id: string;
      offset: number;
      data: string;
    }
  | { type: 'group.file.cancel'; id: string };

const invalidContent = (): never => {
  throw new Error('Contenuto messaggio non valido.');
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const recordOf = (value: unknown): Record<string, unknown> =>
  isRecord(value) ? value : invalidContent();

const stringOf = (value: unknown): string =>
  typeof value === 'string' ? value : invalidContent();

const integerInRange = (value: unknown, min: number, max: number): number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= min &&
  value <= max
    ? value
    : invalidContent();

export const countGroupAlbumChunks = (sizes: readonly number[]): number =>
  sizes.reduce((total, size) => total + Math.ceil(size / CHUNK_BYTES), 0);

const parseReplyTarget = (value: unknown): RiferimentoRisposta => {
  const reply = recordOf(value);
  const messageId = stringOf(reply.messageId);
  if (!isValidReplyMessageId(messageId)) return invalidContent();
  const excerpt = stringOf(reply.excerpt);
  if (!isValidReplyExcerpt(excerpt)) {
    return invalidContent();
  }
  let senderId: TacitusId | undefined;
  if (reply.senderId !== undefined) {
    try {
      senderId = parseTacitusId(stringOf(reply.senderId));
    } catch {
      return invalidContent();
    }
  }
  return {
    messageId,
    ...(senderId !== undefined ? { senderId } : {}),
    excerpt,
  };
};

const parseMentionsList = (value: unknown): TacitusId[] => {
  if (!Array.isArray(value) || value.length > MAX_GROUP_MENTIONS) {
    return invalidContent();
  }
  const unique = new Set<TacitusId>();
  for (const item of value) {
    try {
      unique.add(parseTacitusId(stringOf(item)));
    } catch {
      return invalidContent();
    }
  }
  return Array.from(unique);
};

const parseKnownContenuto = (
  item: Record<string, unknown>,
): ContenutoMessaggio | undefined => {
  switch (item.type) {
    case 'profile.photo': {
      const foto = parseFotoProfilo(item.foto);
      return foto ? { type: item.type, foto } : invalidContent();
    }
    case 'chat.attachment':
      return parseAttachmentManifest(item);
    case 'chat.edit': {
      const targetMessageId = stringOf(item.targetMessageId);
      const text = stringOf(item.text).trim();
      if (
        !isValidPinTargetMessageId(targetMessageId) ||
        !text ||
        [...text].length > MAX_MESSAGE_LENGTH
      ) {
        return invalidContent();
      }
      return { type: 'chat.edit', targetMessageId, text };
    }
    case 'group.poll': {
      const poll = parseSondaggio(item.question, item.options, item.multiple);
      if (!poll) return invalidContent();
      return { type: 'group.poll', ...poll };
    }
    case 'group.vote.clear':
    case 'group.vote': {
      const targetMessageId = stringOf(item.targetMessageId);
      if (!isValidPinTargetMessageId(targetMessageId)) return invalidContent();
      if (item.type === 'group.vote.clear') {
        if (item.option !== undefined || item.additionalOptions !== undefined)
          return invalidContent();
        return { type: item.type, targetMessageId };
      }
      const option = integerInRange(item.option, 0, MAX_POLL_OPTIONS - 1);
      const { additionalOptions } = item;
      if (additionalOptions === undefined)
        return { type: item.type, targetMessageId, option };
      if (!altreScelteValide(option, additionalOptions, MAX_POLL_OPTIONS))
        return invalidContent();
      return { type: item.type, targetMessageId, option, additionalOptions };
    }
    case 'chat.reply': {
      const text = stringOf(item.text).trim();
      if (!text || [...text].length > MAX_MESSAGE_LENGTH) {
        return invalidContent();
      }
      const mentions =
        item.mentions !== undefined
          ? parseMentionsList(item.mentions)
          : undefined;
      return {
        type: 'chat.reply',
        text,
        replyTo: parseReplyTarget(item.replyTo),
        ...(mentions && mentions.length > 0 ? { mentions } : {}),
      };
    }
    case 'chat.mention': {
      const text = stringOf(item.text).trim();
      if (!text || [...text].length > MAX_MESSAGE_LENGTH) {
        return invalidContent();
      }
      const mentions = parseMentionsList(item.mentions);
      if (mentions.length === 0) return invalidContent();
      return {
        type: 'chat.mention',
        text,
        mentions,
      };
    }
    case 'chat.contact': {
      let tacitusId: TacitusId;
      try {
        tacitusId = parseTacitusId(stringOf(item.tacitusId));
      } catch {
        return invalidContent();
      }
      const nickname = stringOf(item.nickname).trim();
      if (!nickname || [...nickname].length > 24 || /\p{Cc}/u.test(nickname)) {
        return invalidContent();
      }
      return {
        type: 'chat.contact',
        tacitusId,
        nickname,
      };
    }
    case 'chat.reaction': {
      const targetMessageId = stringOf(item.targetMessageId);
      if (!isValidReplyMessageId(targetMessageId)) return invalidContent();
      const emoji = item.emoji === null ? null : stringOf(item.emoji);
      if (emoji !== null && !isValidReactionEmoji(emoji)) {
        return invalidContent();
      }
      return {
        type: 'chat.reaction',
        targetMessageId,
        emoji,
      };
    }
    case 'chat.pin': {
      const targetMessageId = stringOf(item.targetMessageId);
      if (!isValidPinTargetMessageId(targetMessageId)) return invalidContent();
      if (typeof item.pinned !== 'boolean') return invalidContent();
      const pinnedAt = item.pinnedAt;
      if (
        typeof pinnedAt !== 'number' ||
        !Number.isSafeInteger(pinnedAt) ||
        pinnedAt < 0
      ) {
        return invalidContent();
      }
      return {
        type: 'chat.pin',
        targetMessageId,
        pinned: item.pinned,
        pinnedAt: pinnedAt === 0 ? 0 : pinnedAt,
      };
    }
    case 'chat.voice': {
      const vocale = parseMessaggioVocale(item);
      if (!vocale) return invalidContent();
      return {
        type: 'chat.voice',
        vocale,
      };
    }
    case 'group.album.start': {
      if (!validAlbumId(item.id) || !Array.isArray(item.sizes)) {
        return invalidContent();
      }
      if (item.sizes.length < 1 || item.sizes.length > MAX_IMAGES) {
        return invalidContent();
      }
      const sizes = item.sizes.map(size =>
        integerInRange(size, 12, MAX_IMAGE_BYTES),
      );
      if (countGroupAlbumChunks(sizes) > MAX_GROUP_ALBUM_CHUNKS) {
        return invalidContent();
      }
      return {
        type: 'group.album.start',
        id: item.id,
        sizes,
      };
    }
    case 'group.album.chunk': {
      if (!validAlbumId(item.id)) return invalidContent();
      const index = integerInRange(item.index, 0, MAX_IMAGES - 1);
      const offset = integerInRange(item.offset, 0, MAX_IMAGE_BYTES - 1);
      const data = stringOf(item.data);
      if (data.length < 2 || data.length > 24_000) return invalidContent();
      const decodedLength = base64UrlDecodedByteLength(data);
      if (
        decodedLength === undefined ||
        decodedLength < 1 ||
        decodedLength > CHUNK_BYTES ||
        offset + decodedLength > MAX_IMAGE_BYTES
      ) {
        return invalidContent();
      }
      return {
        type: 'group.album.chunk',
        id: item.id,
        index,
        offset,
        data,
      };
    }
    case 'group.album.cancel': {
      if (!validAlbumId(item.id)) return invalidContent();
      return {
        type: 'group.album.cancel',
        id: item.id,
      };
    }
    case 'group.file.start': {
      const file = parseAllegatoFile(item);
      if (
        !file ||
        !validAlbumId(file.id) ||
        file.size > MAX_GROUP_FILE_BYTES ||
        Math.ceil(file.size / CHUNK_BYTES) > MAX_GROUP_ALBUM_CHUNKS
      ) {
        return invalidContent();
      }
      return { type: 'group.file.start', ...file };
    }
    case 'group.file.chunk': {
      if (!validAlbumId(item.id)) return invalidContent();
      const offset = integerInRange(item.offset, 0, MAX_GROUP_FILE_BYTES - 1);
      const data = stringOf(item.data);
      if (data.length < 2 || data.length > 24_000) return invalidContent();
      const decodedLength = base64UrlDecodedByteLength(data);
      if (
        decodedLength === undefined ||
        decodedLength < 1 ||
        decodedLength > CHUNK_BYTES ||
        offset + decodedLength > MAX_GROUP_FILE_BYTES
      ) {
        return invalidContent();
      }
      return {
        type: 'group.file.chunk',
        id: item.id,
        offset,
        data,
      };
    }
    case 'group.file.cancel': {
      if (!validAlbumId(item.id)) return invalidContent();
      return {
        type: 'group.file.cancel',
        id: item.id,
      };
    }
    default:
      return undefined;
  }
};

export const parseContenutoMessaggio = (
  content: string,
): ContenutoMessaggio | undefined => {
  if (content.length > MAX_CONTENT_JSON_LENGTH) return invalidContent();
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return invalidContent();
  }
  const item = recordOf(parsed);
  if (typeof item.type !== 'string') return invalidContent();
  return parseKnownContenuto(item);
};

export const serializeContenutoMessaggio = (
  contenuto: ContenutoMessaggio,
): string => {
  if (
    contenuto.type === 'group.album.chunk' ||
    contenuto.type === 'group.file.chunk'
  ) {
    const encoded = JSON.stringify(contenuto);
    if (encoded.length > MAX_CONTENT_JSON_LENGTH) return invalidContent();
    return encoded;
  }
  if (contenuto.type === 'chat.voice') {
    const vocale = parseMessaggioVocale(contenuto.vocale);
    if (!vocale) return invalidContent();
    const encoded = JSON.stringify({
      type: 'chat.voice',
      blobId: vocale.blobId,
      key: vocale.key,
      iv: vocale.iv,
      sha256: vocale.sha256,
      mimeType: vocale.mimeType,
      durationMs: vocale.durationMs,
      sizeBytes: vocale.sizeBytes,
      waveform: vocale.waveform,
    });
    if (encoded.length > MAX_CONTENT_JSON_LENGTH) return invalidContent();
    return encoded;
  }
  const validated = parseKnownContenuto(
    contenuto as unknown as Record<string, unknown>,
  );
  if (!validated) return invalidContent();
  const encoded = JSON.stringify(validated);
  if (encoded.length > MAX_CONTENT_JSON_LENGTH) return invalidContent();
  return encoded;
};

import type { Messaggio } from '../../domain/messaggi';
import { derivePasswordKey } from './passwordKey';

export type HistoryChat = {
  title: string;
  messages: { sender: string; time: number; text: string }[];
};
type SourceChat = { title: string; messages: readonly Messaggio[] };

// The version fixes the KDF parameters. An input file cannot select a cost.
const encoder = new TextEncoder();
const format = encoder.encode('tacitus/history/v1');
const saltBytes = 16;
const ivBytes = 12;
const headerBytes = format.length + saltBytes + ivBytes;
const iterations = 600_000;
export const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;
export const MIN_PASSWORD_LENGTH = 12;
const invalid = (): never => {
  throw new Error('Password errata o archivio non valido.');
};

const passwordKey = async (password: string, header: Uint8Array) => {
  if (password.trim().length < MIN_PASSWORD_LENGTH || password.length > 256)
    return invalid();
  return derivePasswordKey(
    password,
    header.slice(0, format.length + saltBytes),
    iterations,
  );
};

// Positive projection only. Never serialize a message, the store, a session,
// an attachment descriptor, or the sync log into an exported file.
const readableHistory = ({ title, messages }: SourceChat): HistoryChat => ({
  title,
  messages: messages.map(message => {
    const sender =
      message.direzione === 'inviato'
        ? 'Tu'
        : 'mittenteNickname' in message &&
            typeof message.mittenteNickname === 'string'
          ? message.mittenteNickname
          : title;
    const text = [
      message.file?.name,
      message.album &&
        (message.album.count === 1
          ? 'Foto'
          : `Album di ${message.album.count} foto`),
      message.vocale && 'Messaggio vocale',
      message.contattoCondiviso?.nickname,
      message.testo,
      ...(message.sondaggio?.opzioni ?? []),
      ...(message.organizzazione?.lista.map(
        item => `${item.fatto ? '[x]' : '[ ]'} ${item.testo}`,
      ) ?? []),
    ]
      .filter(Boolean)
      .join('\n');
    return { sender, time: message.creatoIl, text };
  }),
});

export const sealHistory = async (
  chats: readonly SourceChat[],
  password: string,
): Promise<Uint8Array<ArrayBuffer>> => {
  const header = crypto.getRandomValues(new Uint8Array(headerBytes));
  header.set(format);
  const key = await passwordKey(password, header);
  const plain = encoder.encode(
    JSON.stringify(
      chats.filter(chat => chat.messages.length).map(readableHistory),
    ),
  );
  try {
    if (plain.length + headerBytes + 16 > MAX_ARCHIVE_BYTES)
      throw new Error(
        'Archivio oltre 32 MB. Seleziona una sola conversazione.',
      );
    const sealed = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: header.slice(-ivBytes), additionalData: header },
      key,
      plain,
    );
    const file = new Uint8Array(headerBytes + sealed.byteLength);
    file.set(header);
    file.set(new Uint8Array(sealed), headerBytes);
    return file;
  } finally {
    plain.fill(0);
  }
};

const parseHistory = (raw: unknown): HistoryChat[] => {
  if (!Array.isArray(raw)) return invalid();
  return raw.map(chat => {
    if (
      !chat ||
      typeof chat.title !== 'string' ||
      chat.title.length > 256 ||
      !Array.isArray(chat.messages)
    )
      return invalid();
    const messages = chat.messages.map((row: unknown) => {
      if (
        !row ||
        typeof row !== 'object' ||
        !('sender' in row) ||
        !('time' in row) ||
        !('text' in row) ||
        typeof row.sender !== 'string' ||
        row.sender.length > 256 ||
        typeof row.text !== 'string' ||
        row.text.length > 65536 ||
        typeof row.time !== 'number' ||
        !Number.isSafeInteger(row.time) ||
        Math.abs(row.time) > 8_640_000_000_000_000
      )
        return invalid();
      return { sender: row.sender, time: row.time, text: row.text };
    });
    return { title: chat.title, messages };
  });
};

export const openHistory = async (
  file: Uint8Array,
  password: string,
): Promise<HistoryChat[]> => {
  if (
    file.length > MAX_ARCHIVE_BYTES ||
    file.length <= headerBytes + 16 ||
    !format.every((byte, i) => file[i] === byte)
  )
    return invalid();
  const header = file.slice(0, headerBytes);
  const key = await passwordKey(password, header);
  let plain: Uint8Array | undefined;
  try {
    plain = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: header.slice(-ivBytes), additionalData: header },
        key,
        file.slice(headerBytes),
      ),
    );
    return parseHistory(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain)),
    );
  } catch {
    return invalid();
  } finally {
    plain?.fill(0);
  }
};

import type { Gif } from '../../domain/gif';
import { stickerMimeType, validReactionVideo } from '../files/stickerFormat';
import { canSearchGifsOnline } from '../persistence/gifSearchPrivacy';
import { leggiMediaToken } from './mediaSessionToken';

type Match = Pick<Gif, 'id' | 'title'>;
export type GifPreview = { item: Gif; file: File };
const maxBytes = 1024 * 1024;
const controls = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;
const failure = () => new Error('Ricerca GIF non disponibile.');

// Each endpoint has its own quota. A closed panel must not reset a server
// cooldown. Remember only the deadlines, never terms or account identifiers.
const retryAt = { search: 0, content: 0 };

const request = async (
  body: { query: string } | { id: string },
  signal: AbortSignal,
) => {
  const search = 'query' in body;
  const endpoint = search ? 'search' : 'content';
  const limit = search ? 16 * 1024 : maxBytes;
  const token = leggiMediaToken();
  if (
    !token ||
    !canSearchGifsOnline() ||
    retryAt[endpoint] > Date.now() ||
    globalThis.navigator?.onLine === false
  )
    throw failure();
  const response = await fetch('/ws/media/gif/' + endpoint, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    cache: 'no-store',
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  });
  const reader = response.body?.getReader();
  try {
    if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After'));
      const delay =
        Number.isSafeInteger(seconds) && seconds > 0
          ? Math.min(seconds, 3600)
          : 60;
      retryAt[endpoint] = Date.now() + delay * 1000;
      throw failure();
    }
    const type = response.headers.get('Content-Type')?.split(';')[0].trim();
    if (
      response.status !== 200 ||
      !reader ||
      Number(response.headers.get('Content-Length')) > limit ||
      (search
        ? type !== 'application/json'
        : type !== 'video/mp4' && type !== 'image/gif')
    )
      throw failure();
    // Bound the *decoded* body even when Content-Length is absent or misleading.
    const data = new Uint8Array(limit);
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > limit - length) throw failure();
      data.set(value, length);
      length += value.length;
    }
    if (!length) throw failure();
    return { type, bytes: data.subarray(0, length) };
  } finally {
    await reader?.cancel().catch(() => undefined);
  }
};

const fields = (
  value: unknown,
  count: number,
): value is Record<string, unknown> =>
  typeof value === 'object' &&
  !!value &&
  !Array.isArray(value) &&
  Object.keys(value).length === count;

export const searchGifs = async (
  term: string,
  signal: AbortSignal,
): Promise<Match[]> => {
  const query = term.trim();
  if (!query || [...query].length > 80 || controls.test(query)) throw failure();
  const { bytes } = await request({ query }, signal);
  const data: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes),
  );
  if (
    !fields(data, 1) ||
    !Array.isArray(data.results) ||
    data.results.length > 12
  )
    throw failure();
  const ids = new Set<string>();
  // One invalid provider entry must not hide valid matches from this page.
  return data.results.flatMap((entry: unknown) => {
    if (!fields(entry, 2)) return [];
    const { id, title } = entry;
    if (
      typeof id !== 'string' ||
      !/^(?:tc|wm)-[A-Za-z0-9_-]{1,61}$/.test(id) ||
      ids.has(id) ||
      typeof title !== 'string' ||
      !title.trim() ||
      [...title].length > 80 ||
      controls.test(title)
    )
      return [];
    ids.add(id);
    return [{ id, title: title.trim() }];
  });
};

export const gifPreview = async (
  { id, title }: Match,
  mimeType: string | undefined,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<GifPreview> => {
  const size = bytes.length;
  if (!size || size > maxBytes) throw failure();
  if (mimeType === 'video/mp4') {
    const name = id + '.mp4';
    if (!(await validReactionVideo(name, bytes))) throw failure();
    return {
      item: { id, title, mimeType, size, width: 320, height: 240 },
      file: new File([bytes], name, { type: mimeType }),
    };
  }
  if (
    !id.startsWith('wm-') ||
    mimeType !== 'image/gif' ||
    stickerMimeType(bytes) !== mimeType
  )
    throw failure();
  const header = new DataView(bytes.buffer, bytes.byteOffset, size);
  const width = header.getUint16(6, true);
  const height = header.getUint16(8, true);
  if (width > 640 || height > 640) throw failure();
  return {
    item: { id, title, mimeType, size, width, height },
    file: new File([bytes], 'adesivo-personale.gif', { type: mimeType }),
  };
};

export const downloadGif = async (match: Match, signal: AbortSignal) => {
  const { type, bytes } = await request({ id: match.id }, signal);
  return gifPreview(match, type, bytes);
};

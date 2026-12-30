import { MAX_GIF_BYTES } from './messaggi';
import { RECENT_PER_TYPE } from './sticker';
import { reactionDigest } from './tacitusReactions';

export type Gif = {
  id: string;
  title: string;
  mimeType: 'image/gif' | 'video/mp4';
  size: number;
  width: number;
  height: number;
};

export const MAX_FAVORITE_GIFS = 30;
const MAX_GIF_SOURCES = 96;
const MAX_STAMP = 8_640_000_000_000_000;
const validSource = (value: string) =>
  /^[A-Za-z0-9_-]{1,36}$/.test(value) &&
  !Object.hasOwn(Object.prototype, value);

const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= min &&
  value <= max;
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const parseGif = (value: unknown): Gif | undefined => {
  if (!object(value)) return;
  const { id, title, mimeType, size, width, height } = value;
  if (
    typeof id !== 'string' ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(id) ||
    typeof title !== 'string' ||
    !title.trim() ||
    [...title].length > 80 ||
    /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(title) ||
    (mimeType !== 'image/gif' && mimeType !== 'video/mp4') ||
    !integer(width, 1, 2048) ||
    !integer(height, 1, 2048)
  )
    return;
  const builtIn = id.startsWith('gif-');
  if (!integer(size, builtIn ? 0 : 1, builtIn ? 0 : MAX_GIF_BYTES)) return;
  if (mimeType === 'video/mp4' && !reactionDigest(id + '.mp4', size)) return;
  if (mimeType === 'image/gif' && id.startsWith('tc-')) return;
  if (
    id.startsWith('wm-') &&
    (size > 1024 * 1024 || width > 640 || height > 640)
  )
    return;
  return { id, title, mimeType, width, height, size };
};

// Each device owns its increasing sequence. An absent favorite whose addition
// was already observed is a removal, even when an old snapshot arrives later.
type Entry = { item: Gif; source: string; stamp: number; digest?: string };
export type GifLibrary = {
  seen: Record<string, number>;
  favorites: Entry[];
  recent: Entry[];
};

export const emptyGifLibrary: GifLibrary = {
  seen: {},
  favorites: [],
  recent: [],
};
export const gifEntries = (library: GifLibrary) => [
  ...library.favorites,
  ...library.recent,
];

// A digest may be shared by an imported GIF and a search result. It cannot
// change format or dimensions when a peer introduces another reference.
export const consistentGifAssets = (entries: Entry[]) => {
  const known = new Map<string, Gif>();
  const byId = new Map<string, string>();
  for (const { digest, item } of entries) {
    if (!digest) continue;
    if (
      item.mimeType === 'video/mp4' &&
      reactionDigest(item.id + '.mp4', item.size) !== digest
    )
      return false;
    const prior = known.get(digest);
    if (
      prior &&
      (prior.mimeType !== item.mimeType ||
        prior.size !== item.size ||
        prior.width !== item.width ||
        prior.height !== item.height)
    )
      return false;
    if (byId.has(item.id) && byId.get(item.id) !== digest) return false;
    known.set(digest, item);
    byId.set(item.id, digest);
  }
  return true;
};

export const parseGifLibrary = (value: unknown): GifLibrary | undefined => {
  if (!object(value) || !object(value.seen)) return;
  const sources = Object.entries(value.seen);
  if (sources.length > MAX_GIF_SOURCES) return;
  const seen: Record<string, number> = {};
  for (const [source, stamp] of sources) {
    if (!validSource(source) || !integer(stamp, 1, MAX_STAMP)) return;
    seen[source] = stamp;
  }
  const parseEntries = (entries: unknown, max: number) => {
    if (!Array.isArray(entries) || entries.length > max) return;
    const parsed: Entry[] = [];
    const ids = new Set<string>();
    for (const entry of entries) {
      if (!object(entry)) return;
      const { source, stamp, digest } = entry;
      const item = parseGif(entry.item);
      if (
        !item ||
        ids.has(item.id) ||
        typeof source !== 'string' ||
        !Object.hasOwn(seen, source) ||
        !integer(stamp, 1, seen[source]) ||
        (item.size === 0
          ? digest !== undefined
          : typeof digest !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(digest))
      )
        return;
      ids.add(item.id);
      parsed.push({
        item,
        source,
        stamp,
        ...(typeof digest === 'string' ? { digest } : {}),
      });
    }
    return parsed;
  };
  const favorites = parseEntries(value.favorites, MAX_FAVORITE_GIFS);
  const recent = parseEntries(value.recent, RECENT_PER_TYPE);
  if (favorites && recent && consistentGifAssets([...favorites, ...recent]))
    return { seen, favorites, recent };
};

const newest = (entries: Entry[], limit: number) => {
  const chosen = new Map<string, Entry>();
  const ordered = entries.sort(
    (a, b) =>
      b.stamp - a.stamp ||
      (a.source > b.source ? -1 : a.source === b.source ? 0 : 1),
  );
  for (const entry of ordered) {
    if (!chosen.has(entry.item.id)) chosen.set(entry.item.id, entry);
    if (chosen.size === limit) break;
  }
  return [...chosen.values()];
};

export const mergeGifLibraries = (
  left: GifLibrary,
  right: GifLibrary,
): GifLibrary => {
  const seen = { ...left.seen };
  for (const [source, stamp] of Object.entries(right.seen))
    seen[source] = Math.max(seen[source] ?? 0, stamp);
  if (Object.keys(seen).length > MAX_GIF_SOURCES)
    throw new Error('Troppi dispositivi nella raccolta GIF.');

  const retained = (a: GifLibrary, b: GifLibrary) =>
    a.favorites.filter(
      entry =>
        entry.stamp > (b.seen[entry.source] ?? 0) ||
        b.favorites.some(
          other =>
            entry.item.id === other.item.id &&
            entry.source === other.source &&
            entry.stamp === other.stamp,
        ),
    );
  return {
    seen,
    favorites: newest(
      [...retained(left, right), ...retained(right, left)],
      MAX_FAVORITE_GIFS,
    ),
    recent: newest([...left.recent, ...right.recent], RECENT_PER_TYPE),
  };
};

export type GifChoice = 'favorite' | 'unfavorite' | 'recent';

export const editGifLibrary = (
  library: GifLibrary,
  choice: GifChoice,
  source: string,
  item: Gif,
  digest?: string,
): GifLibrary => {
  const list = choice === 'recent' ? 'recent' : 'favorites';
  const others = library[list].filter(entry => entry.item.id !== item.id);
  if (choice === 'unfavorite') return { ...library, favorites: others };
  if (choice === 'favorite') {
    if (others.length !== library.favorites.length) return library;
    if (others.length >= MAX_FAVORITE_GIFS)
      throw new Error(
        `Puoi salvare fino a ${MAX_FAVORITE_GIFS} GIF preferite. Rimuovine una per continuare.`,
      );
  }
  const stamp = Math.max(
    Date.now(),
    1 + Math.max(0, ...Object.values(library.seen)),
  );
  if (
    !validSource(source) ||
    stamp > MAX_STAMP ||
    (!Object.hasOwn(library.seen, source) &&
      Object.keys(library.seen).length >= MAX_GIF_SOURCES)
  )
    throw new Error('Impossibile aggiornare la raccolta GIF.');
  const entry = { item, source, stamp, ...(digest ? { digest } : {}) };
  return {
    ...library,
    seen: { ...library.seen, [source]: stamp },
    [list]: [entry, ...others].slice(
      0,
      list === 'recent' ? RECENT_PER_TYPE : MAX_FAVORITE_GIFS,
    ),
  };
};

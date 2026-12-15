import emojiDataUrl from 'emoji-picker-element-data/en/emojibase/data.json?url';
import {
  normalizeEmojiKey,
  readCombinedEmojiUsageCounts,
  recordEmojiUsage,
} from '../../infrastructure/emoji/emojiFrequency';

export const EMOJI_DATA_SOURCE = emojiDataUrl;
const TOP_FAVORITE_EMOJI_LIMIT = 100;

export type ShortcodeToken = {
  start: number;
  end: number;
  query: string;
};

export type EmojiSuggestion = {
  annotation: string;
  shortcode: string;
  unicode: string;
  baseUnicode: string;
};

type EmojiRecord = {
  annotation?: string;
  name?: string;
  shortcodes?: string[];
  unicode?: string;
  skins?: { tone: number; unicode: string }[];
};

let emojiDatabasePromise:
  Promise<import('emoji-picker-element/database').default> | undefined;

const database = () => {
  emojiDatabasePromise ??= import('emoji-picker-element/database')
    .then(
      ({ default: Database }) =>
        new Database({ dataSource: EMOJI_DATA_SOURCE, locale: 'en' }),
    )
    .catch(error => {
      emojiDatabasePromise = undefined;
      throw error;
    });
  return emojiDatabasePromise;
};

export const findShortcodeToken = (
  text: string,
  cursor: number,
): ShortcodeToken | undefined => {
  const beforeCursor = text.slice(0, cursor);
  const match = /(?:^|\s):([a-z0-9_+-]+)$/i.exec(beforeCursor);
  if (!match) return undefined;
  const colon = beforeCursor.lastIndexOf(':');
  return { start: colon, end: cursor, query: match[1].toLowerCase() };
};

export const replaceToken = (
  text: string,
  token: ShortcodeToken,
  unicode: string,
) => {
  return `${text.slice(0, token.start)}${unicode}${text.slice(token.end)}`;
};

const buildNormalizedUsageMap = (
  usageCounts?: Readonly<Record<string, number>>,
): Map<string, number> => {
  const normalized = new Map<string, number>();
  if (!usageCounts) return normalized;
  for (const [emoji, count] of Object.entries(usageCounts)) {
    if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) {
      continue;
    }
    const key = normalizeEmojiKey(emoji);
    if (!key) continue;
    normalized.set(key, (normalized.get(key) ?? 0) + count);
  }
  return normalized;
};

export const rankEmoji = (
  query: string,
  records: EmojiRecord[],
  skinTone = 0,
  usageCounts?: Readonly<Record<string, number>>,
): EmojiSuggestion[] => {
  const normalizedQuery = query.toLowerCase();
  const normalizedUsage = buildNormalizedUsageMap(usageCounts);
  return records
    .flatMap((emoji, order) => {
      if (!emoji.unicode || !emoji.shortcodes?.length) return [];
      const shortcodes = emoji.shortcodes.map(shortcode =>
        shortcode.toLowerCase(),
      );
      const shortcode =
        shortcodes.find(candidate => candidate === normalizedQuery) ??
        shortcodes.find(candidate => candidate.startsWith(normalizedQuery)) ??
        shortcodes.find(candidate => candidate.includes(normalizedQuery)) ??
        shortcodes[0];
      const annotation = emoji.annotation ?? emoji.name ?? shortcode;
      const score =
        shortcode === normalizedQuery
          ? 0
          : shortcode.startsWith(normalizedQuery)
            ? 1
            : annotation.toLowerCase().startsWith(normalizedQuery)
              ? 2
              : 3;
      const usageCount =
        normalizedUsage.get(normalizeEmojiKey(emoji.unicode)) ?? 0;
      return [
        {
          suggestion: {
            annotation,
            shortcode,
            unicode:
              emoji.skins?.find(({ tone }) => tone === skinTone)?.unicode ??
              emoji.unicode,
            baseUnicode: emoji.unicode,
          },
          order,
          score,
          usageCount,
        },
      ];
    })
    .sort((left, right) => {
      const leftExact = left.score === 0 ? 0 : 1;
      const rightExact = right.score === 0 ? 0 : 1;
      return (
        leftExact - rightExact ||
        right.usageCount - left.usageCount ||
        left.score - right.score ||
        left.order - right.order
      );
    })
    .slice(0, 8)
    .map(({ suggestion }) => suggestion);
};

const readFavoriteUnicodes = async (
  store: Awaited<ReturnType<typeof database>>,
): Promise<string[]> => {
  try {
    const favorites = await store.getTopFavoriteEmoji(TOP_FAVORITE_EMOJI_LIMIT);
    return favorites.flatMap(emoji =>
      'unicode' in emoji && typeof emoji.unicode === 'string'
        ? [emoji.unicode]
        : [],
    );
  } catch {
    return [];
  }
};

export const searchEmoji = async (query: string) => {
  const store = await database();
  const [records, skinTone, favoriteUnicodes] = await Promise.all([
    store.getEmojiBySearchQuery(query),
    store.getPreferredSkinTone(),
    readFavoriteUnicodes(store),
  ]);
  const usageCounts = readCombinedEmojiUsageCounts(favoriteUnicodes);
  return rankEmoji(query, records as EmojiRecord[], skinTone, usageCounts);
};

export const rememberEmoji = async (unicode: string) => {
  recordEmojiUsage(unicode);
  try {
    const store = await database();
    const matched = await store.getEmojiByUnicodeOrName(unicode);
    const favoriteKey =
      matched && 'unicode' in matched && matched.unicode
        ? matched.unicode
        : unicode;
    await store.incrementFavoriteEmojiCount(favoriteKey);
  } catch {
    // IndexedDB non disponibile: la frequenza resta comunque in localStorage.
  }
};

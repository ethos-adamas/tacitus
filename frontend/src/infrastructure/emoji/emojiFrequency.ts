import { isValidReactionEmoji } from '../../domain/messaggi';
import { registerPreferenceKey } from '../persistence/browserPreferences';
import { readReactionCounts } from './reactionFrequency';

export const EMOJI_USAGE_FREQUENCY_KEY = 'tacitus.emoji-usage-frequency';

registerPreferenceKey(EMOJI_USAGE_FREQUENCY_KEY);

const MAX_TRACKED_EMOJIS = 200;
const SKIN_TONE_OR_VS16 = /[\u{1F3FB}-\u{1F3FF}]|\uFE0F/gu;
const VS16 = /\uFE0F/gu;

const createEmptyCounts = (): Record<string, number> =>
  Object.create(null) as Record<string, number>;

export const normalizeEmojiKey = (unicode: string): string => {
  const stripped = unicode.replace(SKIN_TONE_OR_VS16, '');
  return stripped || unicode.replace(VS16, '');
};

const addCount = (
  counts: Record<string, number>,
  key: string,
  delta: number,
): void => {
  const existing = Object.hasOwn(counts, key) ? counts[key] : 0;
  counts[key] = Math.min(Number.MAX_SAFE_INTEGER, existing + delta);
};

const dropLeastUsedEntry = (counts: Record<string, number>): void => {
  let victim: string | undefined;
  let lowestCount = Number.POSITIVE_INFINITY;
  for (const [emoji, count] of Object.entries(counts)) {
    if (count < lowestCount) {
      lowestCount = count;
      victim = emoji;
    }
  }
  if (victim !== undefined) {
    delete counts[victim];
  }
};

export const readEmojiUsageCounts = (): Record<string, number> => {
  try {
    const raw = localStorage.getItem(EMOJI_USAGE_FREQUENCY_KEY);
    if (!raw) return createEmptyCounts();
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return createEmptyCounts();
    }
    const result = createEmptyCounts();
    for (const [emoji, count] of Object.entries(parsed)) {
      if (
        !isValidReactionEmoji(emoji) ||
        typeof count !== 'number' ||
        !Number.isSafeInteger(count) ||
        count <= 0
      ) {
        continue;
      }
      const key = normalizeEmojiKey(emoji);
      if (!isValidReactionEmoji(key)) continue;
      if (
        !Object.hasOwn(result, key) &&
        Object.keys(result).length >= MAX_TRACKED_EMOJIS
      ) {
        break;
      }
      addCount(result, key, count);
    }
    return result;
  } catch {
    return createEmptyCounts();
  }
};

export const recordEmojiUsage = (unicode: string): Record<string, number> => {
  const counts = readEmojiUsageCounts();
  if (!isValidReactionEmoji(unicode)) {
    return counts;
  }
  const key = normalizeEmojiKey(unicode);
  if (!isValidReactionEmoji(key)) {
    return counts;
  }
  const hasExisting = Object.hasOwn(counts, key);
  const nextCount = Math.min(
    Number.MAX_SAFE_INTEGER,
    (hasExisting ? counts[key] : 0) + 1,
  );
  if (!hasExisting && Object.keys(counts).length >= MAX_TRACKED_EMOJIS) {
    dropLeastUsedEntry(counts);
  }
  delete counts[key];
  counts[key] = nextCount;
  try {
    localStorage.setItem(EMOJI_USAGE_FREQUENCY_KEY, JSON.stringify(counts));
  } catch {
    // Storage non disponibile: la frequenza resta valida solo per la chiamata corrente.
  }
  return counts;
};

export const readCombinedEmojiUsageCounts = (
  favoriteUnicodes: readonly string[] = [],
): Record<string, number> => {
  const combined = readEmojiUsageCounts();
  const reactionCounts = readReactionCounts();
  for (const [emoji, count] of Object.entries(reactionCounts)) {
    const key = normalizeEmojiKey(emoji);
    if (!isValidReactionEmoji(key) || count <= 0) continue;
    addCount(combined, key, count);
  }
  const seenFavorites = new Set<string>();
  const totalFavorites = favoriteUnicodes.length;
  for (let index = 0; index < totalFavorites; index++) {
    const emoji = favoriteUnicodes[index];
    if (!isValidReactionEmoji(emoji)) continue;
    const key = normalizeEmojiKey(emoji);
    if (!isValidReactionEmoji(key) || seenFavorites.has(key)) continue;
    seenFavorites.add(key);
    const rankWeight = (totalFavorites - index) / (totalFavorites + 1);
    addCount(combined, key, rankWeight);
  }
  return combined;
};

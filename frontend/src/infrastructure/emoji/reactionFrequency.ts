import { isValidReactionEmoji } from '../../domain/messaggi';
import { registerPreferenceKey } from '../persistence/browserPreferences';

export const REACTION_FREQUENCY_KEY = 'tacitus.reaction-emoji-frequency';

registerPreferenceKey(REACTION_FREQUENCY_KEY);

export const DEFAULT_QUICK_REACTIONS: readonly string[] = [
  '👍',
  '❤️',
  '😂',
  '😮',
  '😢',
  '🙏',
];

const QUICK_REACTION_COUNT = 6;
const MAX_TRACKED_EMOJIS = 100;

const createEmptyCounts = (): Record<string, number> =>
  Object.create(null) as Record<string, number>;

const readFrequencyCounts = (): Record<string, number> => {
  try {
    const raw = localStorage.getItem(REACTION_FREQUENCY_KEY);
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
        isValidReactionEmoji(emoji) &&
        typeof count === 'number' &&
        Number.isSafeInteger(count) &&
        count > 0
      ) {
        result[emoji] = count;
        if (Object.keys(result).length >= MAX_TRACKED_EMOJIS) break;
      }
    }
    return result;
  } catch {
    return createEmptyCounts();
  }
};

const rankQuickReactions = (
  counts: Record<string, number>,
): readonly string[] => {
  const ranked = Object.entries(counts)
    .map(([emoji, count], order) => ({ emoji, count, order }))
    .sort((left, right) => right.count - left.count || right.order - left.order)
    .slice(0, QUICK_REACTION_COUNT)
    .map(entry => entry.emoji);

  for (const fallback of DEFAULT_QUICK_REACTIONS) {
    if (ranked.length >= QUICK_REACTION_COUNT) break;
    if (!ranked.includes(fallback)) {
      ranked.push(fallback);
    }
  }
  return ranked;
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

export const readReactionCounts = (): Readonly<Record<string, number>> =>
  readFrequencyCounts();

export const leggiEmojiRapide = (): readonly string[] =>
  rankQuickReactions(readFrequencyCounts());

export const registraEmojiReazione = (emoji: string): readonly string[] => {
  const counts = readFrequencyCounts();
  if (!isValidReactionEmoji(emoji)) {
    return rankQuickReactions(counts);
  }
  const hasExisting = Object.hasOwn(counts, emoji);
  const nextCount = Math.min(
    Number.MAX_SAFE_INTEGER,
    (hasExisting ? counts[emoji] : 0) + 1,
  );
  if (!hasExisting && Object.keys(counts).length >= MAX_TRACKED_EMOJIS) {
    dropLeastUsedEntry(counts);
  }
  delete counts[emoji];
  counts[emoji] = nextCount;
  try {
    localStorage.setItem(REACTION_FREQUENCY_KEY, JSON.stringify(counts));
  } catch {
    // Storage non disponibile: la frequenza resta valida solo per la chiamata corrente.
  }
  return rankQuickReactions(counts);
};

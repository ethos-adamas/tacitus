import { isValidReactionEmoji } from '../../domain/messaggi';

export const REACTION_FREQUENCY_KEY = 'tacitus.reaction-emoji-frequency';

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

const readFrequencyCounts = (): Record<string, number> => {
  try {
    const raw = localStorage.getItem(REACTION_FREQUENCY_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {};
    }
    const result: Record<string, number> = {};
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
    return {};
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

export const leggiEmojiRapide = (): readonly string[] =>
  rankQuickReactions(readFrequencyCounts());

export const registraEmojiReazione = (emoji: string): readonly string[] => {
  const counts = readFrequencyCounts();
  if (!isValidReactionEmoji(emoji)) {
    return rankQuickReactions(counts);
  }
  const nextCount = Math.min(Number.MAX_SAFE_INTEGER, (counts[emoji] ?? 0) + 1);
  if (!(emoji in counts) && Object.keys(counts).length >= MAX_TRACKED_EMOJIS) {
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

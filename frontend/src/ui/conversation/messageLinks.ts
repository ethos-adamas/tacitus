type MessageLink = Readonly<{
  kind: 'link';
  start: number;
  end: number;
  href: string;
}>;
const URL_CANDIDATE_PATTERN =
  /(?:https?:\/\/|(?<![\w@./-])www\.)[^\s<>"{}|\\^`[\]]+/gi;
const TRAILING_PUNCTUATION = /[.,!?;:'"]$/;

const trimTrailingPunctuation = (raw: string): string => {
  let value = raw;
  while (value.length > 0) {
    if (TRAILING_PUNCTUATION.test(value)) {
      value = value.slice(0, -1);
      continue;
    }
    const last = value[value.length - 1];
    if (last === ')') {
      const opens = (value.match(/\(/g) ?? []).length;
      const closes = (value.match(/\)/g) ?? []).length;
      if (closes > opens) {
        value = value.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return value;
};

const toSafeHref = (raw: string): string | undefined => {
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    if (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost') {
      return undefined;
    }
    return parsed.href;
  } catch {
    return undefined;
  }
};

export const extractLinkRanges = (text: string): MessageLink[] => {
  const links: MessageLink[] = [];
  URL_CANDIDATE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_CANDIDATE_PATTERN.exec(text)) !== null) {
    const raw = trimTrailingPunctuation(match[0]);
    if (!raw) continue;
    const href = toSafeHref(raw);
    if (!href) continue;
    links.push({
      kind: 'link',
      start: match.index,
      end: match.index + raw.length,
      href,
    });
  }
  return links;
};

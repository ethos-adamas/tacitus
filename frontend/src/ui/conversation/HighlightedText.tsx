import { Fragment, type ReactNode } from 'react';
import type { SearchMatchRange } from '../../infrastructure/search/messageSearchIndex';

type HighlightedTextProps = {
  text: string;
  ranges?: readonly SearchMatchRange[];
  linkify?: boolean;
  mentionNicknames?: readonly string[] | ReadonlySet<string>;
  selfNickname?: string;
};

type InlineToken =
  | Readonly<{ kind: 'link'; start: number; end: number; href: string }>
  | Readonly<{ kind: 'mention'; start: number; end: number; isSelf: boolean }>;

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

const extractLinkRanges = (text: string): InlineToken[] => {
  const links: InlineToken[] = [];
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

const MENTION_RENDER_PATTERN = /(^|[\s([{"'`])(@([a-zA-Z0-9._-]{1,24}))\b/g;

const isReadonlySet = (
  value: readonly string[] | ReadonlySet<string>,
): value is ReadonlySet<string> => value instanceof Set;

const extractMentionTokens = (
  text: string,
  mentionNicknames: readonly string[] | ReadonlySet<string> | undefined,
  selfNickname: string | undefined,
  links: readonly InlineToken[],
): InlineToken[] => {
  if (!mentionNicknames || !text.includes('@')) return [];
  const allowed = isReadonlySet(mentionNicknames)
    ? mentionNicknames
    : new Set(mentionNicknames.map(name => name.toLowerCase()));
  if (allowed.size === 0) return [];
  const selfLower = selfNickname?.toLowerCase();
  const tokens: InlineToken[] = [];
  MENTION_RENDER_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_RENDER_PATTERN.exec(text)) !== null) {
    const prefix = match[1];
    const tokenText = match[2];
    const nick = match[3].toLowerCase();
    const isAll = nick === 'all';
    if (!isAll && !allowed.has(nick)) continue;
    const start = match.index + prefix.length;
    const end = start + tokenText.length;
    const overlapsLink = links.some(
      link => start < link.end && end > link.start,
    );
    if (overlapsLink) continue;
    tokens.push({
      kind: 'mention',
      start,
      end,
      isSelf: isAll || (selfLower !== undefined && nick === selfLower),
    });
  }
  return tokens;
};

const renderHighlightedSlice = (
  text: string,
  sliceStart: number,
  sliceEnd: number,
  ranges: readonly SearchMatchRange[] | undefined,
): ReactNode => {
  if (!ranges || ranges.length === 0) {
    return text.slice(sliceStart, sliceEnd);
  }
  const nodes: ReactNode[] = [];
  let cursor = sliceStart;
  for (let i = 0; i < ranges.length; i += 1) {
    const { end, start } = ranges[i];
    if (end <= sliceStart) continue;
    if (start >= sliceEnd) break;
    const clampedStart = Math.max(start, sliceStart);
    const clampedEnd = Math.min(end, sliceEnd);
    if (clampedStart > cursor) {
      nodes.push(
        <Fragment key={`t-${cursor}`}>
          {text.slice(cursor, clampedStart)}
        </Fragment>,
      );
    }
    nodes.push(
      <mark key={`m-${clampedStart}`} className="search-highlight">
        {text.slice(clampedStart, clampedEnd)}
      </mark>,
    );
    cursor = clampedEnd;
  }
  if (cursor < sliceEnd) {
    nodes.push(
      <Fragment key={`t-${cursor}`}>{text.slice(cursor, sliceEnd)}</Fragment>,
    );
  }
  return nodes;
};

const HighlightedText = ({
  linkify = true,
  mentionNicknames,
  ranges,
  selfNickname,
  text,
}: HighlightedTextProps) => {
  const links = linkify ? extractLinkRanges(text) : [];
  const mentions = extractMentionTokens(
    text,
    mentionNicknames,
    selfNickname,
    links,
  );
  const tokens =
    mentions.length === 0
      ? links
      : [...links, ...mentions].sort((a, b) => a.start - b.start);

  if (tokens.length === 0) {
    return <>{renderHighlightedSlice(text, 0, text.length, ranges)}</>;
  }

  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.start > cursor) {
      nodes.push(
        <Fragment key={`s-${cursor}`}>
          {renderHighlightedSlice(text, cursor, token.start, ranges)}
        </Fragment>,
      );
    }
    if (token.kind === 'link') {
      nodes.push(
        <a
          key={`a-${token.start}`}
          href={token.href}
          target="_blank"
          rel="noopener noreferrer"
          className="message-link">
          {renderHighlightedSlice(text, token.start, token.end, ranges)}
        </a>,
      );
    } else {
      nodes.push(
        <span
          key={`at-${token.start}`}
          className={`mention-token${token.isSelf ? ' mention-token-self' : ''}`}>
          {renderHighlightedSlice(text, token.start, token.end, ranges)}
        </span>,
      );
    }
    cursor = token.end;
  }
  if (cursor < text.length) {
    nodes.push(
      <Fragment key={`s-${cursor}`}>
        {renderHighlightedSlice(text, cursor, text.length, ranges)}
      </Fragment>,
    );
  }
  return <>{nodes}</>;
};

export default HighlightedText;

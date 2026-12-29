import { extractLinkRanges } from './messageLinks';
import { Fragment, type ReactNode } from 'react';
import type { SearchMatchRange } from '../../infrastructure/search/messageSearchIndex';

type HighlightedTextProps = {
  text: string;
  ranges?: readonly SearchMatchRange[];
  linkify?: boolean;
  formatted?: boolean;
  mentionNicknames?: readonly string[] | ReadonlySet<string>;
  selfNickname?: string;
};

type InlineToken =
  | Readonly<{ kind: 'link'; start: number; end: number; href: string }>
  | Readonly<{ kind: 'mention'; start: number; end: number; isSelf: boolean }>;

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

const PlainText = ({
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

// Keep the source text (and search offsets) identical on older clients.
// Only recognized spans become React elements. Raw HTML always remains text.
const HighlightedText = ({ formatted, ...props }: HighlightedTextProps) => {
  const { text, ranges } = props;
  if (!formatted) return <PlainText {...props} />;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  const slice = (start: number, end: number, code = false) => {
    const matches = ranges
      ?.filter(r => r.start < end && r.end > start)
      .map(r => ({
        start: Math.max(0, r.start - start),
        end: Math.min(end, r.end) - start,
      }));
    const value = text.slice(start, end);
    return code ? (
      renderHighlightedSlice(value, 0, value.length, matches)
    ) : (
      <PlainText key={start} {...props} text={value} ranges={matches} />
    );
  };
  for (const match of text.matchAll(
    /(^|[\s(])([*][*]|~~|_|`)([^\s\n](?:[^\n]*?[^\s\n])?)\2(?=$|[\s.,!?:;)])/g,
  )) {
    const marker = match[2];
    const start = match.index + match[1].length;
    if (start > cursor) nodes.push(slice(cursor, start));
    const Tag =
      marker === '**'
        ? 'strong'
        : marker === '_'
          ? 'em'
          : marker === '~~'
            ? 's'
            : 'code';
    const from = start + marker.length;
    nodes.push(
      <Tag key={start}>
        {slice(from, from + match[3].length, Tag === 'code')}
      </Tag>,
    );
    cursor = from + match[3].length + marker.length;
  }
  if (!nodes.length) return <PlainText {...props} />;
  if (cursor < text.length) nodes.push(slice(cursor, text.length));
  return <>{nodes}</>;
};

export default HighlightedText;

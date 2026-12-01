import { Fragment, type ReactNode } from 'react';
import type { SearchMatchRange } from '../../infrastructure/search/messageSearchIndex';

type HighlightedTextProps = {
  text: string;
  ranges?: readonly SearchMatchRange[];
  linkify?: boolean;
};

type LinkRange = Readonly<{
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

const extractLinkRanges = (text: string): LinkRange[] => {
  const links: LinkRange[] = [];
  URL_CANDIDATE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_CANDIDATE_PATTERN.exec(text)) !== null) {
    const raw = trimTrailingPunctuation(match[0]);
    if (!raw) continue;
    const href = toSafeHref(raw);
    if (!href) continue;
    links.push({
      start: match.index,
      end: match.index + raw.length,
      href,
    });
  }
  return links;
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
  ranges,
  text,
}: HighlightedTextProps) => {
  const links = linkify ? extractLinkRanges(text) : [];
  if (links.length === 0) {
    return <>{renderHighlightedSlice(text, 0, text.length, ranges)}</>;
  }

  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < links.length; i += 1) {
    const { end, href, start } = links[i];
    if (start > cursor) {
      nodes.push(
        <Fragment key={`s-${cursor}`}>
          {renderHighlightedSlice(text, cursor, start, ranges)}
        </Fragment>,
      );
    }
    nodes.push(
      <a
        key={`a-${start}`}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="message-link">
        {renderHighlightedSlice(text, start, end, ranges)}
      </a>,
    );
    cursor = end;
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

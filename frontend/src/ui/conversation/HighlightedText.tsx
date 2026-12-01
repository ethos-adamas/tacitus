import { Fragment } from 'react';
import type { SearchMatchRange } from '../../infrastructure/search/messageSearchIndex';

type HighlightedTextProps = {
  text: string;
  ranges?: readonly SearchMatchRange[];
};

const HighlightedText = ({ ranges, text }: HighlightedTextProps) => {
  if (!ranges || ranges.length === 0) {
    return <>{text}</>;
  }
  const nodes = [];
  let cursor = 0;
  for (let i = 0; i < ranges.length; i += 1) {
    const { end, start } = ranges[i];
    if (start > cursor) {
      nodes.push(
        <Fragment key={`t-${cursor}`}>{text.slice(cursor, start)}</Fragment>,
      );
    }
    nodes.push(
      <mark key={`m-${start}`} className="search-highlight">
        {text.slice(start, end)}
      </mark>,
    );
    cursor = end;
  }
  if (cursor < text.length) {
    nodes.push(<Fragment key={`t-${cursor}`}>{text.slice(cursor)}</Fragment>);
  }
  return <>{nodes}</>;
};

export default HighlightedText;

export type SearchChatKind = 'contatto' | 'gruppo' | 'salvati';

export type SearchMatchRange = Readonly<{
  start: number;
  end: number;
}>;

export type SearchableMessage = Readonly<{
  id: string;
  text: string;
  createdAt: number;
  direction: 'inviato' | 'ricevuto';
  senderName?: string;
}>;

export type SearchableChat = Readonly<{
  scopeId: string;
  kind: SearchChatKind;
  title: string;
  messages: readonly SearchableMessage[];
  senderMetaVersion?: number;
}>;

export type SearchHit = Readonly<{
  scopeId: string;
  kind: SearchChatKind;
  chatTitle: string;
  messageId: string;
  text: string;
  createdAt: number;
  direction: 'inviato' | 'ricevuto';
  senderName?: string;
  score: number;
  ranges: readonly SearchMatchRange[];
}>;

export type SearchSnippet = Readonly<{
  text: string;
  ranges: readonly SearchMatchRange[];
  truncatedStart: boolean;
  truncatedEnd: boolean;
}>;

type NormalizedText = {
  normalized: string;
  // Maps each UTF-16 index in `normalized` back to its starting UTF-16 index in the original text.
  originMap: Int32Array;
};

type IndexedDocument = {
  docId: number;
  scopeId: string;
  kind: SearchChatKind;
  chatTitle: string;
  messageId: string;
  text: string;
  normalized: string;
  isAscii: boolean;
  createdAt: number;
  direction: 'inviato' | 'ricevuto';
  senderName?: string;
  tokenCount: number;
  termFreqs: Map<string, number>;
  trigrams: Set<string>;
};

type ScopeEntry = {
  kind: SearchChatKind;
  title: string;
  sourceRef: readonly SearchableMessage[];
  sourceLength: number;
  senderMetaVersion?: number;
  // A text can gain or lose all searchable tokens when it is edited.
  docIdsByPosition: Map<number, number>;
};

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const MIN_FUZZY_TOKEN_LENGTH = 4;
const MAX_VOCAB_FUZZY_SCAN = 20_000;

let editScratchCapacity = 64;
let editRowA = new Int32Array(editScratchCapacity);
let editRowB = new Int32Array(editScratchCapacity);
let editRowC = new Int32Array(editScratchCapacity);

const ensureEditScratch = (size: number): void => {
  if (size <= editScratchCapacity) return;
  while (editScratchCapacity < size) {
    editScratchCapacity *= 2;
  }
  editRowA = new Int32Array(editScratchCapacity);
  editRowB = new Int32Array(editScratchCapacity);
  editRowC = new Int32Array(editScratchCapacity);
};

const isPureAscii = (text: string): boolean => {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) >= 128) return false;
  }
  return true;
};

const stripDiacritic = (char: string): string =>
  char
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

export const normalizeSearchString = (text: string): string => {
  if (isPureAscii(text)) {
    return text.toLowerCase();
  }
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
};

export const normalizeSearchText = (text: string): NormalizedText => {
  if (isPureAscii(text)) {
    const normalized = text.toLowerCase();
    const originMap = new Int32Array(normalized.length);
    for (let i = 0; i < normalized.length; i += 1) {
      originMap[i] = i;
    }
    return { normalized, originMap };
  }
  const parts: string[] = [];
  const map: number[] = [];
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index)!;
    const width = codePoint > 0xffff ? 2 : 1;
    const slice = text.slice(index, index + width);
    const folded = stripDiacritic(slice);
    for (let j = 0; j < folded.length; j += 1) {
      parts.push(folded[j]);
      map.push(index);
    }
    index += width;
  }
  return { normalized: parts.join(''), originMap: Int32Array.from(map) };
};

export const tokenizeNormalized = (normalized: string): string[] => {
  const matches = normalized.match(/[\p{L}\p{N}]+/gu);
  return matches ?? [];
};

const extractTrigrams = (token: string): string[] => {
  if (token.length < 3) return [];
  const result: string[] = [];
  for (let i = 0; i <= token.length - 3; i += 1) {
    result.push(token.slice(i, i + 3));
  }
  return result;
};

// Bounded Damerau-Levenshtein (OSA) with early exit when row minimum exceeds maxDistance.
const boundedEditDistance = (
  left: string,
  right: string,
  maxDistance: number,
): number => {
  const m = left.length;
  const n = right.length;
  if (Math.abs(m - n) > maxDistance) return maxDistance + 1;
  if (left === right) return 0;

  ensureEditScratch(n + 1);
  let prevPrev = editRowA;
  let prev = editRowB;
  let curr = editRowC;
  for (let j = 0; j <= n; j += 1) prev[j] = j;

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    const leftChar = left.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = leftChar === right.charCodeAt(j - 1) ? 0 : 1;
      let best = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (
        i > 1 &&
        j > 1 &&
        leftChar === right.charCodeAt(j - 2) &&
        left.charCodeAt(i - 2) === right.charCodeAt(j - 1)
      ) {
        best = Math.min(best, prevPrev[j - 2] + 1);
      }
      curr[j] = best;
      if (best < rowMin) rowMin = best;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    const tmp = prevPrev;
    prevPrev = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
};

const mergeRanges = (ranges: SearchMatchRange[]): SearchMatchRange[] => {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: SearchMatchRange[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i];
    const last = merged[merged.length - 1];
    if (next.start <= last.end) {
      merged[merged.length - 1] = {
        start: last.start,
        end: Math.max(last.end, next.end),
      };
    } else {
      merged.push(next);
    }
  }
  return merged;
};

const mapNormalizedSpanToOriginal = (
  text: string,
  originMap: Int32Array,
  normStart: number,
  normEnd: number,
): SearchMatchRange => {
  const origStart = originMap[normStart] ?? 0;
  let origEnd = normEnd < originMap.length ? originMap[normEnd] : text.length;
  // Include combining diacritical marks immediately following the last matched base character.
  while (origEnd < text.length && /\p{Diacritic}/u.test(text[origEnd])) {
    origEnd += 1;
  }
  return { start: origStart, end: Math.max(origStart + 1, origEnd) };
};

const findHighlightRangesAscii = (
  normalized: string,
  queryTokens: readonly string[],
  fuzzyMatchedTerms?: ReadonlyMap<string, string>,
): SearchMatchRange[] => {
  const rawRanges: SearchMatchRange[] = [];
  for (const token of queryTokens) {
    const needle = fuzzyMatchedTerms?.get(token) ?? token;
    if (!needle) continue;
    let from = 0;
    while (from < normalized.length) {
      const idx = normalized.indexOf(needle, from);
      if (idx === -1) break;
      rawRanges.push({ start: idx, end: idx + needle.length });
      from = idx + needle.length;
    }
  }
  return mergeRanges(rawRanges);
};

const findHighlightRangesInNormalized = (
  text: string,
  normalized: string,
  originMap: Int32Array,
  queryTokens: readonly string[],
  fuzzyMatchedTerms?: ReadonlyMap<string, string>,
): SearchMatchRange[] => {
  const rawRanges: SearchMatchRange[] = [];
  for (const token of queryTokens) {
    const needle = fuzzyMatchedTerms?.get(token) ?? token;
    if (!needle) continue;
    let from = 0;
    while (from < normalized.length) {
      const idx = normalized.indexOf(needle, from);
      if (idx === -1) break;
      rawRanges.push(
        mapNormalizedSpanToOriginal(text, originMap, idx, idx + needle.length),
      );
      from = idx + needle.length;
    }
  }
  return mergeRanges(rawRanges);
};

export const findHighlightRanges = (
  text: string,
  query: string,
): SearchMatchRange[] => {
  const normQuery = normalizeSearchString(query.trim());
  const queryTokens = Array.from(new Set(tokenizeNormalized(normQuery)));
  if (queryTokens.length === 0) return [];
  if (isPureAscii(text)) {
    return findHighlightRangesAscii(text.toLowerCase(), queryTokens);
  }
  const { normalized, originMap } = normalizeSearchText(text);
  return findHighlightRangesInNormalized(
    text,
    normalized,
    originMap,
    queryTokens,
  );
};

export const buildSearchSnippet = (
  text: string,
  ranges: readonly SearchMatchRange[],
  maxLength = 110,
): SearchSnippet => {
  if (text.length <= maxLength) {
    return {
      text,
      ranges,
      truncatedStart: false,
      truncatedEnd: false,
    };
  }
  const first = ranges[0];
  const anchorStart = first ? first.start : 0;
  const lead = Math.floor(maxLength * 0.3);
  let sliceStart = Math.max(0, anchorStart - lead);
  if (sliceStart > 0) {
    const nextSpace = text.indexOf(' ', sliceStart);
    if (nextSpace !== -1 && nextSpace < anchorStart) {
      sliceStart = nextSpace + 1;
    }
  }
  let sliceEnd = Math.min(text.length, sliceStart + maxLength);
  if (sliceEnd < text.length) {
    const prevSpace = text.lastIndexOf(' ', sliceEnd);
    if (prevSpace > (first?.end ?? sliceStart)) {
      sliceEnd = prevSpace;
    }
  }
  const shiftedRanges: SearchMatchRange[] = [];
  for (const range of ranges) {
    if (range.end <= sliceStart || range.start >= sliceEnd) continue;
    shiftedRanges.push({
      start: Math.max(0, range.start - sliceStart),
      end: Math.min(sliceEnd - sliceStart, range.end - sliceStart),
    });
  }
  return {
    text: text.slice(sliceStart, sliceEnd),
    ranges: shiftedRanges,
    truncatedStart: sliceStart > 0,
    truncatedEnd: sliceEnd < text.length,
  };
};

export type MessageSearchIndex = {
  syncChats: (chats: readonly SearchableChat[]) => void;
  search: (
    query: string,
    options?: { scopeId?: string; limit?: number },
  ) => SearchHit[];
  clear: () => void;
};

export const createMessageSearchIndex = (): MessageSearchIndex => {
  let nextDocId = 1;
  let totalTokens = 0;

  const docs = new Map<number, IndexedDocument>();
  const scopes = new Map<string, ScopeEntry>();
  const wordPostings = new Map<string, Set<number>>();
  const trigramPostings = new Map<string, Set<number>>();

  const addPosting = (
    map: Map<string, Set<number>>,
    key: string,
    docId: number,
  ) => {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(docId);
  };

  const removePosting = (
    map: Map<string, Set<number>>,
    key: string,
    docId: number,
  ) => {
    const set = map.get(key);
    if (!set) return;
    set.delete(docId);
    if (set.size === 0) map.delete(key);
  };

  const indexMessage = (
    chat: SearchableChat,
    message: SearchableMessage,
  ): number | undefined => {
    const trimmed = message.text.trim();
    if (!trimmed) return undefined;
    const isAscii = isPureAscii(message.text);
    const normalized = isAscii
      ? message.text.toLowerCase()
      : message.text
          .normalize('NFD')
          .replace(/\p{Diacritic}/gu, '')
          .toLowerCase();
    const tokens = tokenizeNormalized(normalized);
    if (tokens.length === 0) return undefined;

    const docId = nextDocId++;
    const termFreqs = new Map<string, number>();
    const trigrams = new Set<string>();
    for (const token of tokens) {
      termFreqs.set(token, (termFreqs.get(token) ?? 0) + 1);
      for (const tri of extractTrigrams(token)) {
        trigrams.add(tri);
      }
    }

    const doc: IndexedDocument = {
      docId,
      scopeId: chat.scopeId,
      kind: chat.kind,
      chatTitle: chat.title,
      messageId: message.id,
      text: message.text,
      normalized,
      isAscii,
      createdAt: message.createdAt,
      direction: message.direction,
      ...(message.senderName ? { senderName: message.senderName } : {}),
      tokenCount: tokens.length,
      termFreqs,
      trigrams,
    };

    docs.set(docId, doc);
    totalTokens += tokens.length;
    termFreqs.forEach((_freq, term) => addPosting(wordPostings, term, docId));
    trigrams.forEach(tri => addPosting(trigramPostings, tri, docId));
    return docId;
  };

  const removeDoc = (docId: number) => {
    const doc = docs.get(docId);
    if (!doc) return;
    docs.delete(docId);
    totalTokens -= doc.tokenCount;
    doc.termFreqs.forEach((_freq, term) =>
      removePosting(wordPostings, term, docId),
    );
    doc.trigrams.forEach(tri => removePosting(trigramPostings, tri, docId));
  };

  const removeScope = (scopeId: string) => {
    const entry = scopes.get(scopeId);
    if (!entry) return;
    for (const docId of entry.docIdsByPosition.values()) {
      removeDoc(docId);
    }
    scopes.delete(scopeId);
  };

  const syncChats = (chats: readonly SearchableChat[]) => {
    const seen = new Set<string>();
    for (const chat of chats) {
      seen.add(chat.scopeId);
      const existing = scopes.get(chat.scopeId);
      if (existing) {
        if (existing.title !== chat.title) {
          existing.title = chat.title;
          for (const docId of existing.docIdsByPosition.values()) {
            const doc = docs.get(docId);
            if (doc) doc.chatTitle = chat.title;
          }
        }
        if (
          existing.sourceRef === chat.messages &&
          existing.senderMetaVersion === chat.senderMetaVersion
        ) {
          continue;
        }
        // Fast incremental path: messages only appended at the end (common live messaging path).
        if (
          chat.messages.length >= existing.sourceLength &&
          existing.sourceLength > 0 &&
          chat.messages[0]?.id === existing.sourceRef[0]?.id &&
          chat.messages[existing.sourceLength - 1]?.id ===
            existing.sourceRef[existing.sourceLength - 1]?.id
        ) {
          const skipSenderScan =
            chat.senderMetaVersion !== undefined &&
            existing.senderMetaVersion === chat.senderMetaVersion;
          if (
            !skipSenderScan ||
            chat.messages.length === existing.sourceLength
          ) {
            for (let i = 0; i < existing.sourceLength; i += 1) {
              const prevMsg = existing.sourceRef[i];
              const nextMsg = chat.messages[i];
              if (prevMsg === nextMsg) continue;
              const docId = existing.docIdsByPosition.get(i);
              if (prevMsg.id !== nextMsg.id || prevMsg.text !== nextMsg.text) {
                if (docId !== undefined) removeDoc(docId);
                const replacement = indexMessage(chat, nextMsg);
                if (replacement !== undefined)
                  existing.docIdsByPosition.set(i, replacement);
                else existing.docIdsByPosition.delete(i);
              } else if (
                docId !== undefined &&
                prevMsg.senderName !== nextMsg.senderName
              ) {
                const doc = docs.get(docId);
                if (!doc) continue;
                if (nextMsg.senderName !== undefined)
                  doc.senderName = nextMsg.senderName;
                else delete doc.senderName;
              }
            }
          }
          for (
            let i = existing.sourceLength;
            i < chat.messages.length;
            i += 1
          ) {
            const docId = indexMessage(chat, chat.messages[i]);
            if (docId !== undefined) existing.docIdsByPosition.set(i, docId);
          }
          existing.sourceRef = chat.messages;
          existing.sourceLength = chat.messages.length;
          existing.senderMetaVersion = chat.senderMetaVersion;
          continue;
        }
        removeScope(chat.scopeId);
      }

      const docIdsByPosition = new Map<number, number>();
      for (const [position, message] of chat.messages.entries()) {
        const docId = indexMessage(chat, message);
        if (docId !== undefined) docIdsByPosition.set(position, docId);
      }
      scopes.set(chat.scopeId, {
        kind: chat.kind,
        title: chat.title,
        sourceRef: chat.messages,
        sourceLength: chat.messages.length,
        senderMetaVersion: chat.senderMetaVersion,
        docIdsByPosition,
      });
    }

    for (const existingScopeId of Array.from(scopes.keys())) {
      if (!seen.has(existingScopeId)) {
        removeScope(existingScopeId);
      }
    }
  };

  const candidatesForToken = (
    token: string,
    scopeDocSet?: Set<number>,
  ): {
    docIds: Set<number>;
    fuzzyTermByDoc: Map<number, string>;
  } => {
    const docIds = new Set<number>();
    const fuzzyTermByDoc = new Map<number, string>();

    const addFiltered = (posting: Set<number> | undefined) => {
      if (!posting) return;
      posting.forEach(docId => {
        if (!scopeDocSet || scopeDocSet.has(docId)) {
          docIds.add(docId);
        }
      });
    };

    // 1. Exact word match (O(1) hash lookup).
    addFiltered(wordPostings.get(token));

    // 2. Substring / prefix candidates via trigram intersection (sub-millisecond on large histories).
    if (token.length >= 3) {
      const tris = extractTrigrams(token);
      const lists = tris
        .map(tri => trigramPostings.get(tri))
        .filter((list): list is Set<number> => list !== undefined);
      if (lists.length === tris.length && lists.length > 0) {
        lists.sort((a, b) => a.size - b.size);
        const smallest = lists[0];
        smallest.forEach(docId => {
          if (scopeDocSet && !scopeDocSet.has(docId)) return;
          if (docIds.has(docId)) return;
          for (let i = 1; i < lists.length; i += 1) {
            if (!lists[i].has(docId)) return;
          }
          const doc = docs.get(docId);
          if (doc && doc.normalized.includes(token)) {
            docIds.add(docId);
          }
        });
      }
    } else {
      // Short 1-2 character queries: prefix scan on vocabulary (or scoped docs).
      if (scopeDocSet) {
        scopeDocSet.forEach(docId => {
          const doc = docs.get(docId);
          if (doc && doc.normalized.includes(token)) {
            docIds.add(docId);
          }
        });
      } else {
        wordPostings.forEach((posting, term) => {
          if (term.startsWith(token)) {
            addFiltered(posting);
          }
        });
      }
    }

    // 3. Typo-tolerant fallback (bounded Damerau-Levenshtein) only if no exact/prefix/substring match.
    if (
      docIds.size === 0 &&
      token.length >= MIN_FUZZY_TOKEN_LENGTH &&
      wordPostings.size <= MAX_VOCAB_FUZZY_SCAN
    ) {
      const maxDistance = token.length >= 7 ? 2 : 1;
      wordPostings.forEach((posting, term) => {
        if (Math.abs(term.length - token.length) > maxDistance) return;
        const dist = boundedEditDistance(token, term, maxDistance);
        if (dist <= maxDistance) {
          posting.forEach(docId => {
            if (scopeDocSet && !scopeDocSet.has(docId)) return;
            docIds.add(docId);
            if (!fuzzyTermByDoc.has(docId)) {
              fuzzyTermByDoc.set(docId, term);
            }
          });
        }
      });
    }

    return { docIds, fuzzyTermByDoc };
  };

  const search = (
    query: string,
    options?: { scopeId?: string; limit?: number },
  ): SearchHit[] => {
    const trimmed = query.trim();
    if (!trimmed || docs.size === 0) return [];
    const filter = /^da:(?:"([^"]+)"|([^"\s]+))(?:\s+|$)/i.exec(trimmed);
    const sender = filter
      ? normalizeSearchString((filter[1] ?? filter[2]).trim())
      : '';
    const normQuery = normalizeSearchString(
      trimmed.slice(filter?.[0].length ?? 0),
    );
    const queryTokens = Array.from(new Set(tokenizeNormalized(normQuery)));
    if (!queryTokens.length && (!sender || normQuery)) return [];

    let scopeDocSet: Set<number> | undefined;
    if (options?.scopeId !== undefined) {
      const scope = scopes.get(options.scopeId);
      if (!scope || scope.docIdsByPosition.size === 0) return [];
      scopeDocSet = new Set(scope.docIdsByPosition.values());
    }

    const tokenResults = queryTokens.map(token => ({
      token,
      ...candidatesForToken(token, scopeDocSet),
    }));

    // Multi-token AND intersection starting from the rarest token posting list.
    tokenResults.sort((a, b) => a.docIds.size - b.docIds.size);
    if (tokenResults[0]?.docIds.size === 0) return [];

    const matchedDocIds: number[] = [];
    const candidates = tokenResults[0]?.docIds ?? scopeDocSet ?? docs.keys();
    for (const docId of candidates) {
      if (
        sender &&
        !normalizeSearchString(docs.get(docId)?.senderName ?? '').includes(
          sender,
        )
      )
        continue;
      let matches = true;
      for (let i = 1; i < tokenResults.length; i += 1) {
        if (!tokenResults[i].docIds.has(docId)) {
          matches = false;
          break;
        }
      }
      if (matches) matchedDocIds.push(docId);
    }
    if (matchedDocIds.length === 0) return [];

    const totalDocs = docs.size;
    const avgDocLength = Math.max(1, totalTokens / totalDocs);

    type ScoredCandidate = {
      doc: IndexedDocument;
      score: number;
      fuzzyTermsForDoc?: Map<string, string>;
    };

    const scored: ScoredCandidate[] = [];
    for (const docId of matchedDocIds) {
      const doc = docs.get(docId);
      if (!doc) continue;

      let score = 0;
      let fuzzyTermsForDoc: Map<string, string> | undefined;
      for (const { docIds: tokenDocs, fuzzyTermByDoc, token } of tokenResults) {
        const df = Math.max(1, tokenDocs.size);
        const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
        const exactTf = doc.termFreqs.get(token) ?? 0;
        const fuzzyTerm = fuzzyTermByDoc.get(docId);
        if (fuzzyTerm) {
          (fuzzyTermsForDoc ??= new Map()).set(token, fuzzyTerm);
        }

        if (exactTf > 0) {
          const bm25 =
            (idf * (exactTf * (BM25_K1 + 1))) /
            (exactTf +
              BM25_K1 *
                (1 - BM25_B + BM25_B * (doc.tokenCount / avgDocLength)));
          score += bm25 * 2.0 + 3.0;
        } else if (fuzzyTerm) {
          const fuzzyTf = doc.termFreqs.get(fuzzyTerm) ?? 1;
          const bm25 =
            (idf * (fuzzyTf * (BM25_K1 + 1))) /
            (fuzzyTf +
              BM25_K1 *
                (1 - BM25_B + BM25_B * (doc.tokenCount / avgDocLength)));
          score += bm25 * 0.6;
        } else {
          // Prefix or substring match inside a word.
          let prefixHit = false;
          for (const term of doc.termFreqs.keys()) {
            if (term.startsWith(token)) {
              prefixHit = true;
              break;
            }
          }
          score += idf * (prefixHit ? 1.5 : 1.0) + (prefixHit ? 1.5 : 0.75);
        }
      }

      if (queryTokens.length > 1 && doc.normalized.includes(normQuery)) {
        score += 4.0;
      }

      scored.push({ doc, score, fuzzyTermsForDoc });
    }

    if (options?.scopeId !== undefined) {
      // Inside a single chat: chronological newest-first is the most intuitive order for Up/Down navigation.
      scored.sort((a, b) => b.doc.createdAt - a.doc.createdAt);
    } else {
      // Global search: relevance first (BM25 + phrase/exact boost), recency tie-breaker.
      scored.sort((a, b) => {
        const diff = b.score - a.score;
        if (Math.abs(diff) > 0.05) return diff;
        return b.doc.createdAt - a.doc.createdAt;
      });
    }

    const winners =
      options?.limit !== undefined ? scored.slice(0, options.limit) : scored;

    return winners.map(({ doc, score, fuzzyTermsForDoc }) => {
      const ranges = doc.isAscii
        ? findHighlightRangesAscii(
            doc.normalized,
            queryTokens,
            fuzzyTermsForDoc,
          )
        : (() => {
            const { normalized, originMap } = normalizeSearchText(doc.text);
            return findHighlightRangesInNormalized(
              doc.text,
              normalized,
              originMap,
              queryTokens,
              fuzzyTermsForDoc,
            );
          })();

      return {
        scopeId: doc.scopeId,
        kind: doc.kind,
        chatTitle: doc.chatTitle,
        messageId: doc.messageId,
        text: doc.text,
        createdAt: doc.createdAt,
        direction: doc.direction,
        ...(doc.senderName ? { senderName: doc.senderName } : {}),
        score,
        ranges,
      };
    });
  };

  const clear = () => {
    docs.clear();
    scopes.clear();
    wordPostings.clear();
    trigramPostings.clear();
    totalTokens = 0;
  };

  return { syncChats, search, clear };
};

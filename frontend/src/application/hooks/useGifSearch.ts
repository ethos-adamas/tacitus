import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Gif } from '../../domain/gif';
import {
  downloadGif,
  searchGifs,
  type GifPreview,
} from '../../infrastructure/media/gifProxy';
import {
  cacheGif,
  cachedGifs,
  readCachedGif,
} from '../../infrastructure/persistence/gifCache';
import {
  defaultApplicationPorts,
  requireIdentity,
} from '../runtime/applicationPorts';
import { useSelector } from '../store/hooks';

export const readCachedGifFile = async (id: string) => {
  const identity = requireIdentity(defaultApplicationPorts);
  const preview = await readCachedGif(identity, id);
  if (identity === defaultApplicationPorts.getIdentity()) return preview?.file;
};

type Results = {
  term: string;
  items: GifPreview[];
  loading: boolean;
  failed: boolean;
};
const empty: Results = { term: '', items: [], loading: false, failed: false };
const pauseMs = 400;

// Two workers share a single ordered page. One broken preview must not hide
// the others. Only verified media, never the entered terms, enters the cache.
const loadPage = async (
  term: string,
  signal: AbortSignal,
  publish: (results: Results) => void,
  updateCache: (items: Gif[]) => void,
) => {
  const identity = requireIdentity(defaultApplicationPorts);
  const current = () =>
    !signal.aborted && identity === defaultApplicationPorts.getIdentity();
  const matches = await searchGifs(term, signal);
  const previews: GifPreview[] = [];
  let next = 0;
  const worker = async () => {
    while (next < matches.length && current()) {
      const index = next++;
      const match = matches[index];
      const local = await readCachedGif(identity, match.id).catch(
        () => undefined,
      );
      if (!current()) return;
      try {
        const preview = local ?? (await downloadGif(match, signal));
        if (!current()) return;
        if (!local) {
          // Quota exhaustion must still allow sending the in-memory file.
          await cacheGif(identity, preview, signal).catch(() => undefined);
        }
        if (!current()) return;
        previews[index] = preview;
        publish({
          term,
          items: previews.filter(Boolean),
          loading: true,
          failed: false,
        });
      } catch {
        continue;
      }
    }
  };
  await Promise.all([worker(), worker()]);
  if (!current()) return;
  const items = previews.filter(Boolean);
  publish({
    term,
    items,
    loading: false,
    failed: !!matches.length && !items.length,
  });
  if (!items.length) return;
  const updated = await cachedGifs(identity).catch(() => undefined);
  if (updated && current()) updateCache(updated);
};

export const useGifSearch = (enabled: boolean, query: string) => {
  const allowed = useSelector(
    state =>
      state.preferenzeChat.ricercaGifOnline !== false &&
      state.identitaLocale.stato === 'pronta' &&
      state.connessioneRelay === 'online',
  );
  const term =
    enabled && allowed && globalThis.navigator?.onLine !== false
      ? query.trim()
      : '';
  const [cached, setCached] = useState<Gif[]>([]);
  const [results, setResults] = useState(empty);
  const flush = useRef<(() => void) | undefined>(undefined);
  // Release the previous page before rendering the new query, including
  // when the panel stays mounted but the search field has been cleared.
  if (results.term !== term)
    setResults(term ? { ...empty, term, loading: true } : empty);

  useEffect(() => {
    if (!enabled) return;
    const identity = defaultApplicationPorts.getIdentity();
    let mounted = true;
    if (identity)
      void cachedGifs(identity)
        .then(items => {
          if (mounted && identity === defaultApplicationPorts.getIdentity())
            setCached(items);
        })
        .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, [enabled]);

  useLayoutEffect(() => {
    if (!term) return;
    const controller = new AbortController();
    const { signal } = controller;
    const start = () => {
      window.clearTimeout(timer);
      flush.current = undefined;
      void loadPage(term, signal, setResults, setCached).catch(() => {
        if (!signal.aborted) {
          setResults({ ...empty, term, failed: true });
          flush.current = start;
        }
      });
    };
    const timer = window.setTimeout(start, pauseMs);
    flush.current = start;
    return () => {
      flush.current = undefined;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [term]);

  return {
    items: results.items,
    loading: results.loading,
    failed: results.failed,
    cached,
    submit: () => flush.current?.(),
  };
};

import { useEffect, useRef, useState } from 'react';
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

export const readCachedGifFile = async (id: string) => {
  const identity = requireIdentity(defaultApplicationPorts);
  const preview = await readCachedGif(identity, id);
  if (identity === defaultApplicationPorts.getIdentity()) return preview?.file;
};

type Results = {
  items: GifPreview[];
  loading: boolean;
  message?: string;
};
const empty: Results = { items: [], loading: false };

// Search terms and consent live only for the open panel. Input edits cancel
// the previous request and never initiate one, even after consent.
export const useGifSearch = (enabled: boolean) => {
  const [consent, setConsent] = useState<'off' | 'asking' | 'on'>('off');
  const [cached, setCached] = useState<Gif[]>([]);
  const [results, setResults] = useState(empty);
  const active = useRef<AbortController | undefined>(undefined);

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
      active.current?.abort();
    };
  }, [enabled]);

  const reset = () => {
    active.current?.abort();
    setResults(empty);
    if (consent === 'asking') setConsent('off');
  };
  const disable = () => {
    reset();
    setConsent('off');
  };
  const run = async (query: string) => {
    if (!enabled || !query.trim()) return;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setResults({ items: [], loading: true });
    try {
      const identity = requireIdentity(defaultApplicationPorts);
      const current = () =>
        !signal.aborted && identity === defaultApplicationPorts.getIdentity();
      const matches = await searchGifs(query, signal);
      let next = 0;
      const previews: GifPreview[] = [];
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
            setResults({ items: previews.filter(Boolean), loading: true });
          } catch {
            // A missing result must not discard the other matches.
            continue;
          }
        }
      };
      await Promise.all([worker(), worker()]);
      if (!current()) return;
      const updated = await cachedGifs(identity).catch(() => undefined);
      if (!current()) return;
      if (updated) setCached(updated);
      const items = previews.filter(Boolean);
      setResults({
        items,
        loading: false,
        message: !matches.length
          ? 'Nessun risultato online.'
          : !items.length
            ? 'GIF online non disponibili. Riprova più tardi.'
            : undefined,
      });
    } catch (reason) {
      if (!signal.aborted)
        setResults({
          ...empty,
          message:
            reason instanceof Error && reason.cause === 'gif-proxy'
              ? reason.message
              : 'Ricerca online non disponibile. Riprova più tardi.',
        });
    }
  };
  const request = (query: string) => {
    if (consent === 'on') void run(query);
    else setConsent('asking');
  };
  const accept = (query: string) => {
    if (consent !== 'asking') return;
    setConsent('on');
    void run(query);
  };
  return { consent, cached, results, request, accept, disable, reset };
};

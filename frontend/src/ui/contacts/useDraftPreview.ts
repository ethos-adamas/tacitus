import { useMemo, useSyncExternalStore } from 'react';
import { useSelector, useStore } from '../../application/store/hooks';
import type { RootState } from '../../application/store/rootReducer';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';

const DRAFT_PREVIEW_DELAY_MS = 3_000;

export const useDraftPreview = <Id extends TacitusId | GroupId>(
  id: Id,
  selectDraft: (state: RootState, id: Id) => string,
) => {
  const store = useStore();
  // Only notify the row when a preview appears or disappears. The composer
  // and encrypted persistence still receive each edit directly from Redux.
  const preview = useMemo(() => {
    let draft = '';
    let timer: number | undefined;
    const snapshot = () => (timer === undefined ? draft.trim() : '');
    const subscribe = (notify: () => void) => {
      const update = () => {
        const state = store.getState();
        const next = state.preferenzeChat.anteprimaUltimoMessaggio
          ? selectDraft(state, id)
          : '';
        if (next === draft) return;
        const visible = snapshot();
        window.clearTimeout(timer);
        draft = next;
        timer = undefined;
        if (draft) {
          timer = window.setTimeout(() => {
            timer = undefined;
            notify();
          }, DRAFT_PREVIEW_DELAY_MS);
        }
        if (visible) notify();
      };
      const unsubscribe = store.subscribe(update);
      update();
      return () => {
        unsubscribe();
        window.clearTimeout(timer);
        timer = undefined;
        draft = '';
      };
    };
    return { subscribe, snapshot };
  }, [id, selectDraft, store]);

  const text = useSyncExternalStore(
    preview.subscribe,
    preview.snapshot,
    preview.snapshot,
  );
  const photos = useSelector(state =>
    state.preferenzeChat.anteprimaUltimoMessaggio
      ? state.album.anteprime[id]?.fotoIds.length
      : undefined,
  );
  return [text, photos ? photos + ' foto' : undefined]
    .filter(Boolean)
    .join(' · ');
};

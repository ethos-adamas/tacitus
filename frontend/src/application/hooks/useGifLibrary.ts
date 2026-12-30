import { useEffect, useMemo } from 'react';
import type { Gif, GifChoice } from '../../domain/gif';
import {
  loadGifLibrary,
  loadSavedGif,
  saveGifChoice,
} from '../../infrastructure/persistence/gifLibrary';
import {
  defaultApplicationPorts,
  requireIdentity,
} from '../runtime/applicationPorts';
import { gifChoiceSaved, gifLibraryLoaded } from '../store/gifSlice';
import { useDispatch, useSelector, useStore } from '../store/hooks';

export const readSavedGif = async (item: Gif) => {
  const identity = requireIdentity(defaultApplicationPorts);
  const file = await loadSavedGif(identity, item);
  if (identity === defaultApplicationPorts.getIdentity()) return file;
};

export const useGifLibrary = () => {
  const dispatch = useDispatch();
  const store = useStore();
  const { library, available } = useSelector(state => state.gif);
  useEffect(() => {
    const identity = defaultApplicationPorts.getIdentity();
    if (!identity) return;
    const initial = store.getState().gif;
    void loadGifLibrary(identity)
      .then(view => {
        if (
          identity === defaultApplicationPorts.getIdentity() &&
          initial === store.getState().gif
        )
          dispatch(gifLibraryLoaded(view));
      })
      .catch(() => undefined);
  }, [dispatch, store]);

  const lists = useMemo(() => {
    const local = new Set(available);
    // Missing files still occupy a favorite slot. Keep them removable while
    // waiting for a linked device, even when that device stays offline.
    return {
      favorites: library.favorites.map(({ item }) => item),
      pendingFavorites: new Set(
        library.favorites.flatMap(({ item, digest }) =>
          digest && !local.has(digest) ? [item.id] : [],
        ),
      ),
      recent: library.recent.flatMap(({ item, digest }) =>
        !digest || local.has(digest) ? [item] : [],
      ),
    };
  }, [library, available]);

  const save = async (choice: GifChoice, item: Gif, file?: File) => {
    const identity = requireIdentity(defaultApplicationPorts);
    const active = () => identity === defaultApplicationPorts.getIdentity();
    const view = await saveGifChoice(identity, choice, item, file, active);
    if (active()) dispatch(gifChoiceSaved(view));
  };
  // Capture the intent the picker showed before a peer edit can arrive.
  const toggleFavorite = (item: Gif, file?: File) => {
    const selected = lists.favorites.some(gif => gif.id === item.id);
    return save(selected ? 'unfavorite' : 'favorite', item, file);
  };
  const remember = (item: Gif, file?: File) => {
    // Saving a recent choice must never undo a successful send.
    void save('recent', item, file).catch(() => undefined);
  };
  return { ...lists, toggleFavorite, remember };
};

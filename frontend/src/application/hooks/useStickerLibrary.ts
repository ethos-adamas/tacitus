import { useEffect, useRef, useState } from 'react';
import { type Sticker } from '../../domain/sticker';
import type { StickerDraft } from '../../infrastructure/media/stickerImport';
import {
  changeStickerLibrary,
  loadSticker,
  loadStickerLibrary,
} from '../../infrastructure/persistence/stickerPacks';
import {
  defaultApplicationPorts,
  requireIdentity,
} from '../runtime/applicationPorts';
import { useDispatch, useSelector } from '../store/hooks';
import { catalogoStickerCaricato } from '../store/stickerSlice';

export const readStickerFile = async (item: Sticker) =>
  loadSticker(requireIdentity(defaultApplicationPorts), item);

export const useStickerLibrary = () => {
  const library = useSelector(state => state.sticker);
  const dispatch = useDispatch();
  const [unavailable, setUnavailable] = useState(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    const identity = defaultApplicationPorts.getIdentity();
    let active = true;
    if (identity) {
      void loadStickerLibrary(identity).then(
        result => {
          if (active && identity === defaultApplicationPorts.getIdentity())
            dispatch(catalogoStickerCaricato(result));
        },
        () => {
          if (active) setUnavailable(true);
        },
      );
    }
    return () => {
      active = false;
      mounted.current = false;
    };
  }, [dispatch]);

  const change = async (action: Parameters<typeof changeStickerLibrary>[1]) => {
    const identity = requireIdentity(defaultApplicationPorts);
    const result = await changeStickerLibrary(identity, action);
    if (!mounted.current || identity !== defaultApplicationPorts.getIdentity())
      return;
    dispatch(catalogoStickerCaricato(result));
    setUnavailable(false);
  };

  const add = (draft: StickerDraft) => change({ type: 'add', draft });
  const remove = (id: string) => change({ type: 'remove', id });
  const remember = (item: Sticker) => {
    // A failure to update recent items must never cancel an outgoing message.
    void change({ type: 'recent', item }).catch(() => undefined);
  };
  return { library, unavailable, add, remove, remember };
};

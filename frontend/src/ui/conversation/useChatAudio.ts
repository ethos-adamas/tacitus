import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import { ReactReduxContext } from 'react-redux';
import { createChatAudio } from '../../application/media/chatAudio';
import {
  audioTrackKey,
  type ChatAudioTrack,
} from '../../application/media/chatAudioSource';
import type { AppStore } from '../../application/store/rootReducer';

export const ChatAudioContext = createContext<
  ReturnType<typeof createChatAudio> | undefined
>(undefined);

export const useChatAudio = () => {
  const parent = useContext(ChatAudioContext);
  const store = useContext(ReactReduxContext)?.store as AppStore | undefined;
  const id = useId();
  const [player] = useState(() => parent ?? createChatAudio(id, store));
  return { player, store, standalone: !parent };
};

export const useInlineAudio = (track: ChatAudioTrack) => {
  const { player, standalone } = useChatAudio();
  const key = audioTrackKey(track);
  useLayoutEffect(
    () => (standalone ? player.close : undefined),
    [key, standalone, player],
  );
  const subscribe = useCallback(
    (notify: () => void) => player.subscribe(notify, key),
    [key, player],
  );
  const read = () => {
    const current = player.snapshot();
    return current?.key === key ? current : undefined;
  };
  // Only the active message (possibly also in the media view) follows the clock.
  const current = useSyncExternalStore(subscribe, read, read);
  return { player, current, standalone };
};

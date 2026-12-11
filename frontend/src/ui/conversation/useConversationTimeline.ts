import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useSelector } from '../../application/store/hooks';
import type { GroupId, MessaggioGruppo } from '../../domain/gruppi';
import type { Messaggio } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { registraEmojiReazione } from '../../infrastructure/emoji/reactionFrequency';
import type { SearchChatKind } from '../../infrastructure/search/messageSearchIndex';
import { useAlbumLightbox } from './useAlbumLightbox';
import { useChatSearch } from './useChatSearch';
import { useMessageContextTrigger } from './useMessageContextTrigger';
import { useMessageJump } from './useMessageJump';
import { useScrollToBottomOnKeyboard } from './useScrollToBottomOnKeyboard';
import { useSmartConversationScroll } from './useSmartConversationScroll';
import { useWindowedMessages } from './useWindowedMessages';

export type MessageBubbleHandlers = Readonly<{
  onAlbumLoaded: (id: string, images: readonly string[]) => void;
  onOpenPhoto: (albumId: string, index: number) => void;
  onJumpToMessage: (messageId: string) => void;
  onToggleReaction: (messageId: string, emoji: string) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
}>;

type UseConversationTimelineParams<T extends Messaggio | MessaggioGruppo> = {
  scopeId: TacitusId | GroupId;
  kind: SearchChatKind;
  title: string;
  messages: readonly T[];
  ownId?: TacitusId;
  contextDisabled: boolean;
  onReact: (messageId: string, emoji: string | null) => void;
};

export const useConversationTimeline = <T extends Messaggio | MessaggioGruppo>({
  contextDisabled,
  kind,
  messages,
  onReact,
  ownId,
  scopeId,
  title,
}: UseConversationTimelineParams<T>) => {
  const messagesRef = useRef<HTMLDivElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);

  const pendingJump = useSelector(state =>
    state.navigazione.messaggioDaRaggiungere?.scopeId === scopeId
      ? state.navigazione.messaggioDaRaggiungere
      : undefined,
  );

  const messagesById = useMemo(() => {
    const map = new Map<string, T>();
    for (const item of messages) {
      map.set(item.id, item);
    }
    return map;
  }, [messages]);
  const messagesByIdRef = useRef(messagesById);
  useEffect(() => {
    messagesByIdRef.current = messagesById;
  }, [messagesById]);

  const {
    hasNewer,
    hasOlder,
    isCompensatingScrollRef,
    loadNewer,
    loadOlder,
    nextBoundaryMessage,
    previousBoundaryMessage,
    revealMessage,
    snapToTail,
    visibleMessages,
  } = useWindowedMessages({
    messages,
    messagesRef,
    scopeKey: scopeId,
    pendingJumpMessageId: pendingJump?.messageId,
  });

  const { handleComposerFocus, scrollToBottom } =
    useScrollToBottomOnKeyboard(messagesRef);

  const { highlightedMessageId, jumpToMessage, jumpToNextUnreadReaction } =
    useMessageJump(messagesRef, scopeId, revealMessage);

  const {
    activeTarget,
    closeMenu,
    handleBackdropClick,
    handleContextMenu,
    handlePointerCancel,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
  } = useMessageContextTrigger({
    disabled: contextDisabled,
    scopeKey: scopeId,
  });

  const {
    albums,
    closePhoto,
    openPhoto,
    photos,
    rememberAlbum,
    selectedIndex,
    showPhoto,
  } = useAlbumLightbox(messages, visibleMessages, scopeId);

  const {
    cancelPendingRestore,
    jumpToBottom,
    newMessagesCount,
    showScrollToBottom,
  } = useSmartConversationScroll({
    messagesRef,
    messages,
    scopeKey: scopeId,
    scrollToBottom,
    hasNewer,
    onSnapToTail: snapToTail,
    isAdjustingScrollRef: isCompensatingScrollRef,
  });

  const search = useChatSearch({
    scopeKey: scopeId,
    kind,
    title,
    messages,
    pendingJump,
    cancelPendingRestore,
    jumpToMessage,
  });

  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const bumpComposerFocus = useCallback(
    () => setFocusSignal(count => count + 1),
    [],
  );

  const handleJumpToMessage = useCallback(
    (messageId: string) => {
      jumpToMessage(messageId);
    },
    [jumpToMessage],
  );

  const handleJumpFromSettings = useCallback(
    (messageId: string) => {
      setSettingsOpen(false);
      cancelPendingRestore();
      jumpToMessage(messageId);
    },
    [cancelPendingRestore, jumpToMessage],
  );

  const handleToggleReactionPill = useCallback(
    (messageId: string, emoji: string) => {
      const target = messagesByIdRef.current.get(messageId);
      const currentOwnEmoji = ownId ? target?.reazioni?.[ownId] : undefined;
      if (currentOwnEmoji === emoji) {
        onReact(messageId, null);
      } else {
        registraEmojiReazione(emoji);
        onReact(messageId, emoji);
      }
    },
    [onReact, ownId],
  );

  const bubbleHandlers = useMemo<MessageBubbleHandlers>(
    () => ({
      onAlbumLoaded: rememberAlbum,
      onOpenPhoto: openPhoto,
      onJumpToMessage: handleJumpToMessage,
      onToggleReaction: handleToggleReactionPill,
      onContextMenu: handleContextMenu,
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: handlePointerUp,
      onPointerCancel: handlePointerCancel,
    }),
    [
      handleContextMenu,
      handleJumpToMessage,
      handlePointerCancel,
      handlePointerDown,
      handlePointerMove,
      handlePointerUp,
      handleToggleReactionPill,
      openPhoto,
      rememberAlbum,
    ],
  );

  const focusedMessage = activeTarget
    ? messagesById.get(activeTarget.messageId)
    : undefined;
  const focusedOwnReaction =
    ownId && focusedMessage?.reazioni
      ? focusedMessage.reazioni[ownId]
      : undefined;
  const focusedAlbumImages = focusedMessage?.album
    ? albums[focusedMessage.album.id]
    : undefined;

  return {
    activeTarget,
    albums,
    boundedSearchIndex: search.boundedSearchIndex,
    bubbleHandlers,
    bumpComposerFocus,
    cancelPendingRestore,
    closeMenu,
    closePhoto,
    closeSearch: search.closeSearch,
    focusedAlbumImages,
    focusedMessage,
    focusedOwnReaction,
    focusSignal,
    handleBackdropClick,
    handleComposerFocus,
    handleJumpFromSettings,
    handleSearchNext: search.handleSearchNext,
    handleSearchPrevious: search.handleSearchPrevious,
    handleSearchQueryChange: search.handleSearchQueryChange,
    hasNewer,
    hasOlder,
    highlightedMessageId,
    jumpToBottom,
    jumpToMessage,
    jumpToNextUnreadReaction,
    loadNewer,
    loadOlder,
    messagesById,
    messagesRef,
    newMessagesCount,
    nextBoundaryMessage,
    openSearch: search.openSearch,
    openSettings,
    photos,
    previousBoundaryMessage,
    rangesByMessageId: search.rangesByMessageId,
    searchFocusTrigger: search.searchFocusTrigger,
    searchHits: search.searchHits,
    searchHitsCount: search.searchHits.length,
    searchOpen: search.searchOpen,
    searchQuery: search.searchQuery,
    selectedIndex,
    setSettingsOpen,
    settingsOpen,
    showPhoto,
    showScrollToBottom,
    visibleMessages,
  };
};

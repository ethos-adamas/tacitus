import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  avvisoMostrato,
  erroreMostrato,
} from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import type { GroupId, MessaggioGruppo } from '../../domain/gruppi';
import type { Messaggio } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { copyImageToClipboard } from '../../infrastructure/clipboard/copyImageToClipboard';
import { registraEmojiReazione } from '../../infrastructure/emoji/reactionFrequency';
import type { SearchChatKind } from '../../infrastructure/search/messageSearchIndex';
import { useAlbumLightbox } from './useAlbumLightbox';
import { useChatSearch } from './useChatSearch';
import { useMessageContextTrigger } from './useMessageContextTrigger';
import { useMessageActions } from './useMessageActions';
import { useMessageJump } from './useMessageJump';
import { useScrollToBottomOnKeyboard } from './useScrollToBottomOnKeyboard';
import { useSmartConversationScroll } from './useSmartConversationScroll';
import { useWindowedMessages } from './useWindowedMessages';

const DOUBLE_CLICK_IGNORE_SELECTOR =
  'button, a, input, textarea, select, audio, video, .reply-quote, .message-reactions, .album-photo, .file-attachment, .file-attachment-card, .shared-contact-card, .voice-player';

const resolveClickedPhotoIndex = (
  target: EventTarget | null,
  article: HTMLElement,
): number => {
  if (!(target instanceof Element)) return 0;
  const tile = target.closest('.album-photo');
  if (!tile) return 0;
  const container = tile.closest('.album-gallery') ?? article;
  const tiles = container.querySelectorAll('.album-photo');
  const index = Array.prototype.indexOf.call(tiles, tile);
  return index >= 0 ? index : 0;
};

export type MessageBubbleHandlers = Readonly<{
  onAlbumLoaded: (id: string, images: readonly string[]) => void;
  onOpenPhoto: (albumId: string, index: number) => void;
  onJumpToMessage: (messageId: string) => void;
  onToggleReaction: (messageId: string, emoji: string) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  onDoubleClick?: (event: ReactMouseEvent<HTMLElement>) => void;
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
  replyDisabled?: boolean;
  onReact: (messageId: string, emoji: string | null) => void;
  onReply?: (message: T) => void;
};

export const useConversationTimeline = <T extends Messaggio | MessaggioGruppo>({
  contextDisabled,
  kind,
  messages,
  onReact,
  onReply,
  ownId,
  replyDisabled,
  scopeId,
  title,
}: UseConversationTimelineParams<T>) => {
  const dispatch = useDispatch();
  const messagesRef = useRef<HTMLDivElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);
  const [focusedPhotoIndex, setFocusedPhotoIndex] = useState(0);
  const pendingTouchPhotoIndexRef = useRef(0);
  const onReplyRef = useRef(onReply);
  const registeredReplyHandlerRef = useRef<
    ((message: Messaggio | MessaggioGruppo) => void) | undefined
  >(undefined);
  const actions = useMessageActions({
    scopeId,
    kind,
    ownId,
    messages,
    disabled: contextDisabled,
  });
  const selecting = actions.selected.size > 0;
  const effectiveReplyDisabled =
    selecting || (replyDisabled ?? contextDisabled);

  useEffect(() => {
    onReplyRef.current = onReply;
  }, [onReply]);

  const firstUnreadId = useSelector(state =>
    kind === 'contatto'
      ? state.conversazioni.primoNonLettoId
      : kind === 'gruppo'
        ? state.gruppi.primoNonLettoId
        : undefined,
  );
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

  const {
    highlightedMessageId,
    jumpToMessage,
    jumpToNextUnreadReaction,
    returnToPosition,
  } = useMessageJump(messagesRef, scopeId, revealMessage);

  const {
    activeTarget,
    closeMenu,
    handleBackdropClick,
    handleContextMenu,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
  } = useMessageContextTrigger({
    disabled: contextDisabled || selecting,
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

  useEffect(() => {
    if (activeTarget?.mode === 'mobile') {
      setFocusedPhotoIndex(pendingTouchPhotoIndexRef.current);
    }
  }, [activeTarget?.mode, activeTarget?.openId]);

  const registerReplyHandler = useCallback(
    (handler: ((message: Messaggio | MessaggioGruppo) => void) | undefined) => {
      registeredReplyHandlerRef.current = handler;
    },
    [],
  );

  const handleMessageContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (!contextDisabled) {
        const selectedText = window.getSelection()?.toString().trim() ?? '';
        if (selectedText.length === 0) {
          setFocusedPhotoIndex(
            resolveClickedPhotoIndex(event.target, event.currentTarget),
          );
        }
      }
      handleContextMenu(event);
    },
    [contextDisabled, handleContextMenu],
  );

  const handleMessagePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!contextDisabled && event.pointerType === 'touch') {
        pendingTouchPhotoIndexRef.current = resolveClickedPhotoIndex(
          event.target,
          event.currentTarget,
        );
      }
      handlePointerDown(event);
    },
    [contextDisabled, handlePointerDown],
  );

  const handleMessageDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (effectiveReplyDisabled) return;
      const directReply = onReplyRef.current;
      const registeredReply = registeredReplyHandlerRef.current;
      if (!directReply && !registeredReply) return;
      if (
        event.target instanceof Element &&
        event.target.closest(DOUBLE_CLICK_IGNORE_SELECTOR) !== null
      ) {
        return;
      }
      const messageId = event.currentTarget.dataset.messageId;
      if (!messageId) return;
      const message = messagesByIdRef.current.get(messageId);
      if (!message) return;
      window.getSelection()?.removeAllRanges();
      if (directReply) {
        directReply(message);
      } else {
        registeredReply?.(message);
      }
    },
    [effectiveReplyDisabled],
  );

  const handleCopyFocusedImage = useCallback(
    (src: string) => {
      void copyImageToClipboard(src)
        .then(() => {
          dispatch(avvisoMostrato('Immagine copiata negli appunti.'));
        })
        .catch(reason => {
          dispatch(
            erroreMostrato(
              reason instanceof Error && reason.message
                ? reason.message
                : 'Impossibile copiare l’immagine negli appunti.',
            ),
          );
        });
    },
    [dispatch],
  );

  const swipe = useRef<
    { id: number; x: number; y: number; scope: string } | undefined
  >(undefined);
  const startSwipe = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      handleMessagePointerDown(event);
      swipe.current = undefined;
      if (
        event.pointerType !== 'touch' ||
        event.isPrimary === false ||
        event.clientX < 32 ||
        effectiveReplyDisabled ||
        (event.target instanceof Element &&
          event.target.closest(DOUBLE_CLICK_IGNORE_SELECTOR))
      )
        return;
      swipe.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        scope: scopeId,
      };
    },
    [effectiveReplyDisabled, handleMessagePointerDown, scopeId],
  );

  const moveSwipe = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      handlePointerMove(event);
      const start = swipe.current;
      if (!start || start.id !== event.pointerId) return;
      const dx = event.clientX - start.x;
      const dy = Math.abs(event.clientY - start.y);
      if (dx < -10 || (dy > 12 && dy > dx)) {
        swipe.current = undefined;
        event.currentTarget.style.removeProperty('translate');
      } else if (dx > 12)
        event.currentTarget.style.translate = Math.min(48, dx / 2) + 'px';
    },
    [handlePointerMove],
  );

  const endSwipe = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      handlePointerUp(event);
      const start = swipe.current;
      swipe.current = undefined;
      event.currentTarget.style.removeProperty('translate');
      if (
        !start ||
        start.scope !== scopeId ||
        start.id !== event.pointerId ||
        activeTarget ||
        event.type === 'pointercancel'
      )
        return;
      const dx = event.clientX - start.x;
      if (dx >= 64 && dx > Math.abs(event.clientY - start.y) * 1.6)
        handleMessageDoubleClick(event);
    },
    [scopeId, activeTarget, handlePointerUp, handleMessageDoubleClick],
  );

  const bubbleHandlers = useMemo<MessageBubbleHandlers>(
    () => ({
      onAlbumLoaded: rememberAlbum,
      onOpenPhoto: openPhoto,
      onJumpToMessage: handleJumpToMessage,
      onToggleReaction: handleToggleReactionPill,
      onContextMenu: handleMessageContextMenu,
      onDoubleClick: handleMessageDoubleClick,
      onPointerDown: startSwipe,
      onPointerMove: moveSwipe,
      onPointerUp: endSwipe,
      onPointerCancel: endSwipe,
    }),
    [
      handleJumpToMessage,
      handleMessageContextMenu,
      handleMessageDoubleClick,
      startSwipe,
      moveSwipe,
      endSwipe,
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
    actions,
    albums,
    boundedSearchIndex: search.boundedSearchIndex,
    bubbleHandlers,
    bumpComposerFocus,
    cancelPendingRestore,
    closeMenu,
    closePhoto,
    closeSearch: search.closeSearch,
    firstUnreadId,
    focusedAlbumImages,
    focusedMessage,
    focusedOwnReaction,
    focusedPhotoIndex,
    focusSignal,
    handleBackdropClick,
    handleComposerFocus,
    handleCopyFocusedImage,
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
    registerReplyHandler,
    returnToPosition,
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

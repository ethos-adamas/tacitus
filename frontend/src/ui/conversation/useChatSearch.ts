import { useCallback, useEffect, useState } from 'react';
import { useRicercaInChat } from '../../application/hooks/useRicercaMessaggi';
import { useDispatch } from '../../application/store/hooks';
import { navigazioneMessaggioCompletata } from '../../application/store/navigazioneSlice';
import type { MessaggioGruppo } from '../../domain/gruppi';
import type { Messaggio } from '../../domain/messaggi';
import type { SearchChatKind } from '../../infrastructure/search/messageSearchIndex';

type PendingJumpTarget = Readonly<{
  scopeId: string;
  messageId: string;
}>;

type UseChatSearchParams = {
  scopeKey: string;
  kind: SearchChatKind;
  title: string;
  messages: readonly (Messaggio | MessaggioGruppo)[];
  pendingJump?: PendingJumpTarget;
  cancelPendingRestore: () => void;
  jumpToMessage: (messageId: string) => boolean;
};

export const useChatSearch = ({
  cancelPendingRestore,
  jumpToMessage,
  kind,
  messages,
  pendingJump,
  scopeKey,
  title,
}: UseChatSearchParams) => {
  const dispatch = useDispatch();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);
  const [searchFocusTrigger, setSearchFocusTrigger] = useState(0);

  const { hits: searchHits, rangesByMessageId } = useRicercaInChat(
    scopeKey,
    kind,
    title,
    messages,
    searchQuery,
    searchOpen,
  );
  const boundedSearchIndex =
    searchHits.length > 0 ? Math.min(searchIndex, searchHits.length - 1) : 0;

  const openSearch = useCallback(() => {
    setSearchOpen(true);
    setSearchFocusTrigger(count => count + 1);
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery('');
    setSearchIndex(0);
  }, []);

  const handleSearchQueryChange = useCallback((value: string) => {
    setSearchQuery(value);
    setSearchIndex(0);
  }, []);

  const handleSearchPrevious = useCallback(() => {
    if (searchHits.length === 0) return;
    const next = (boundedSearchIndex + 1) % searchHits.length;
    setSearchIndex(next);
    cancelPendingRestore();
    jumpToMessage(searchHits[next].messageId);
  }, [boundedSearchIndex, cancelPendingRestore, jumpToMessage, searchHits]);

  const handleSearchNext = useCallback(() => {
    if (searchHits.length === 0) return;
    const next =
      (boundedSearchIndex - 1 + searchHits.length) % searchHits.length;
    setSearchIndex(next);
    cancelPendingRestore();
    jumpToMessage(searchHits[next].messageId);
  }, [boundedSearchIndex, cancelPendingRestore, jumpToMessage, searchHits]);

  useEffect(() => {
    if (!searchOpen || searchHits.length === 0) return;
    cancelPendingRestore();
    jumpToMessage(searchHits[0].messageId);
  }, [cancelPendingRestore, jumpToMessage, searchHits, searchOpen]);

  useEffect(() => {
    if (!pendingJump) return;
    cancelPendingRestore();
    jumpToMessage(pendingJump.messageId);
    dispatch(navigazioneMessaggioCompletata());
  }, [cancelPendingRestore, dispatch, jumpToMessage, pendingJump]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === 'f'
      ) {
        event.preventDefault();
        openSearch();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [openSearch]);

  return {
    boundedSearchIndex,
    closeSearch,
    handleSearchNext,
    handleSearchPrevious,
    handleSearchQueryChange,
    openSearch,
    rangesByMessageId,
    searchFocusTrigger,
    searchHits,
    searchOpen,
    searchQuery,
  };
};

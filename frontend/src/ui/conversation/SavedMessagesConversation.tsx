import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { ArrowLeft, Bookmark, Ellipsis, Search } from 'lucide-react';
import { salvaFileLocale } from '../../application/files/trasferimentiFile';
import { useRicercaInChat } from '../../application/hooks/useRicercaMessaggi';
import { messaggiSalvatiSelezionati } from '../../application/store/eventi';
import { erroreMostrato } from '../../application/store/feedbackSlice';
import {
  useDispatch,
  useSelector,
  useStore,
} from '../../application/store/hooks';
import {
  bozzaSalvatiAggiornata,
  messaggioSalvatoAggiunto,
  reazioneSalvataApplicata,
  rispostaSalvatiImpostata,
} from '../../application/store/messaggiSalvatiSlice';
import { navigazioneMessaggioCompletata } from '../../application/store/navigazioneSlice';
import type { MessaggioGruppo } from '../../domain/gruppi';
import {
  estrattoRisposta,
  MAX_MESSAGE_LENGTH,
  type Messaggio,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import type { Tema } from '../../domain/preferenze';
import type { TacitusId } from '../../domain/tacitusId';
import { prepareImages } from '../../infrastructure/album/album';
import { registraEmojiReazione } from '../../infrastructure/emoji/reactionFrequency';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { saveAlbum } from '../../infrastructure/persistence/localPersistence';
import type { SearchMatchRange } from '../../infrastructure/search/messageSearchIndex';
import { contactField } from '../contacts/contactField';
import EmojiComposer from '../emoji/EmojiComposer';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';
import PhotoDropzone from '../kit/PhotoDropzone';
import { AlbumGallery, PhotoPicker } from './Album';
import ChatMediaSection from './ChatMediaSection';
import ChatSearchBar from './ChatSearchBar';
import { FileAttachmentCard, FilePicker } from './FileAttachment';
import HighlightedText from './HighlightedText';
import MessageContextMenu from './MessageContextMenu';
import MessageReactions from './MessageReactions';
import NewMessagesButton from './NewMessagesButton';
import ReplyBanner from './ReplyBanner';
import ReplyQuote from './ReplyQuote';
import { useAlbumLightbox } from './useAlbumLightbox';
import { useMessageContextTrigger } from './useMessageContextTrigger';
import { useMessageJump } from './useMessageJump';
import { useScrollToBottomOnKeyboard } from './useScrollToBottomOnKeyboard';
import { useSmartConversationScroll } from './useSmartConversationScroll';
import { useWindowedMessages } from './useWindowedMessages';

const PhotoViewer = lazy(() => import('../kit/PhotoViewer'));

type SavedMessageProps = {
  message: Messaggio;
  ownId: TacitusId;
  showTimestamp: boolean;
  highlighted: boolean;
  highlightRanges?: readonly SearchMatchRange[];
  onAlbumLoaded: (id: string, images: readonly string[]) => void;
  onOpenPhoto: (albumId: string, index: number) => void;
  onJumpToMessage: (messageId: string) => void;
  onToggleReaction: (messageId: string, emoji: string) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
};

const SavedMessage = memo(
  ({
    highlighted,
    highlightRanges,
    message,
    onAlbumLoaded,
    onContextMenu,
    onJumpToMessage,
    onOpenPhoto,
    onPointerCancel,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onToggleReaction,
    ownId,
    showTimestamp,
  }: SavedMessageProps) => (
    <article
      data-message-id={message.id}
      className={`message outgoing${highlighted ? ' message-highlighted' : ''}`}
      onContextMenu={onContextMenu}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}>
      {message.rispostaA && (
        <ReplyQuote
          replyTo={message.rispostaA}
          authorName="Tu"
          onJump={onJumpToMessage}
        />
      )}
      {message.album ? (
        <AlbumGallery
          key={`${ownId}-${message.album.id}`}
          tacitusId={ownId}
          id={message.album.id}
          onLoaded={onAlbumLoaded}
          onOpen={onOpenPhoto}
        />
      ) : message.file ? (
        <FileAttachmentCard scopeId={ownId} file={message.file} />
      ) : (
        <p>
          <HighlightedText text={message.testo} ranges={highlightRanges} />
        </p>
      )}
      {showTimestamp && (
        <time dateTime={new Date(message.creatoIl).toISOString()}>
          {new Date(message.creatoIl).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })}
        </time>
      )}
      <MessageReactions
        messageId={message.id}
        reactions={message.reazioni}
        ownId={ownId}
        disabled={false}
        onToggle={onToggleReaction}
      />
    </article>
  ),
);

type SavedMessageHistoryProps = {
  messages: readonly Messaggio[];
  nextBoundaryMessage?: Messaggio;
  ownId: TacitusId;
  highlightedMessageId?: string;
  rangesByMessageId?: ReadonlyMap<string, readonly SearchMatchRange[]>;
  onAlbumLoaded: (id: string, images: readonly string[]) => void;
  onOpenPhoto: (albumId: string, index: number) => void;
  onJumpToMessage: (messageId: string) => void;
  onToggleReaction: (messageId: string, emoji: string) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
};

const SavedMessageHistory = memo(
  ({
    highlightedMessageId,
    messages,
    nextBoundaryMessage,
    onAlbumLoaded,
    onContextMenu,
    onJumpToMessage,
    onOpenPhoto,
    onPointerCancel,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onToggleReaction,
    ownId,
    rangesByMessageId,
  }: SavedMessageHistoryProps) =>
    messages.map((message, index) => {
      const next = messages[index + 1] ?? nextBoundaryMessage;
      return (
        <SavedMessage
          key={message.id}
          message={message}
          ownId={ownId}
          showTimestamp={next?.direzione !== message.direzione}
          highlighted={highlightedMessageId === message.id}
          highlightRanges={rangesByMessageId?.get(message.id)}
          onAlbumLoaded={onAlbumLoaded}
          onOpenPhoto={onOpenPhoto}
          onJumpToMessage={onJumpToMessage}
          onToggleReaction={onToggleReaction}
          onContextMenu={onContextMenu}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
        />
      );
    }),
);

type SavedComposerProps = {
  ownId: TacitusId;
  theme: Tema;
  replyTo?: RiferimentoRisposta;
  focusSignal: number;
  onCancelReply: () => void;
  onFocusInput: () => void;
  onSendText: () => void;
  onSendPhotos: (files: File[]) => void;
  onSendFile: (file: File) => void;
  onAttachmentError: (reason: unknown) => void;
};

// Isolated draft subscriber: typing never re-renders SavedMessagesConversation or its history.
const SavedComposer = memo(
  ({
    focusSignal,
    onAttachmentError,
    onCancelReply,
    onFocusInput,
    onSendFile,
    onSendPhotos,
    onSendText,
    replyTo,
    theme,
  }: SavedComposerProps) => {
    const dispatch = useDispatch();
    const draft = useSelector(state => state.messaggiSalvati.dati.bozza);
    const inputRef = useRef<HTMLTextAreaElement | null>(null);

    useEffect(() => {
      if (!focusSignal) return;
      inputRef.current?.focus({ preventScroll: true });
    }, [focusSignal]);

    const handleChange = useCallback(
      (value: string) => dispatch(bozzaSalvatiAggiornata(value)),
      [dispatch],
    );

    const attachment: ReactNode = (
      <>
        <PhotoPicker
          disabled={false}
          title="Salva foto"
          onFiles={onSendPhotos}
        />
        <FilePicker disabled={false} title="Salva file" onFile={onSendFile} />
      </>
    );

    return (
      <div className="message-composer">
        {replyTo && (
          <ReplyBanner
            replyTo={replyTo}
            authorName="te stesso"
            onCancel={onCancelReply}
          />
        )}
        <PhotoDropzone
          disabled={false}
          onFiles={onSendPhotos}
          onFile={onSendFile}
          onFilesError={onAttachmentError}>
          <EmojiComposer
            value={draft}
            maxLength={MAX_MESSAGE_LENGTH}
            placeholder="Scrivi una nota salvata…"
            disabled={false}
            theme={theme}
            attachment={attachment}
            inputRef={inputRef}
            onFiles={onSendPhotos}
            onFilesError={onAttachmentError}
            onFocus={onFocusInput}
            onEscapeWhenIdle={replyTo ? onCancelReply : undefined}
            onChange={handleChange}
            onSend={onSendText}
          />
        </PhotoDropzone>
      </div>
    );
  },
);

const SavedMessagesConversation = () => {
  const dispatch = useDispatch();
  const store = useStore();
  const identitaState = useSelector(state => state.identitaLocale);
  const theme = useSelector(state => state.tema.effettivo);
  const messages = useSelector(state => state.messaggiSalvati.dati.messaggi);
  const replyTo = useSelector(
    state => state.messaggiSalvati.dati.rispostaInCorso,
  );
  const ownId =
    identitaState.stato === 'pronta'
      ? identitaState.identita.tacitusId
      : undefined;
  const pendingJump = useSelector(state =>
    ownId && state.navigazione.messaggioDaRaggiungere?.scopeId === ownId
      ? state.navigazione.messaggioDaRaggiungere
      : undefined,
  );

  const messagesRef = useRef<HTMLDivElement>(null);

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);
  const [searchFocusTrigger, setSearchFocusTrigger] = useState(0);

  const scopeKey = ownId ?? 'saved-messages';
  const { hits: searchHits, rangesByMessageId } = useRicercaInChat(
    scopeKey,
    'salvati',
    'Messaggi salvati',
    messages,
    searchQuery,
    searchOpen,
  );
  const boundedSearchIndex =
    searchHits.length > 0 ? Math.min(searchIndex, searchHits.length - 1) : 0;

  const messagesById = useMemo(() => {
    const map = new Map<string, Messaggio>();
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
    revealMessage,
    snapToTail,
    visibleMessages,
  } = useWindowedMessages({
    messages,
    messagesRef,
    scopeKey,
    pendingJumpMessageId: pendingJump?.messageId,
  });

  const { handleComposerFocus, scrollToBottom } =
    useScrollToBottomOnKeyboard(messagesRef);
  const { highlightedMessageId, jumpToMessage } = useMessageJump(
    messagesRef,
    scopeKey,
    revealMessage,
  );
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
    disabled: false,
    scopeKey,
  });
  const {
    albums,
    closePhoto,
    openPhoto,
    photos,
    rememberAlbum,
    selectedIndex,
    showPhoto,
  } = useAlbumLightbox(messages, visibleMessages, ownId);

  const {
    cancelPendingRestore,
    jumpToBottom,
    newMessagesCount,
    showScrollToBottom,
  } = useSmartConversationScroll({
    messagesRef,
    messages,
    scopeKey,
    scrollToBottom,
    hasNewer,
    onSnapToTail: snapToTail,
    isAdjustingScrollRef: isCompensatingScrollRef,
  });

  const handleBack = useCallback(
    () => dispatch(messaggiSalvatiSelezionati(false)),
    [dispatch],
  );
  const openDetails = useCallback(() => setDetailsOpen(true), []);

  const handleSendText = useCallback(() => {
    if (!ownId) return;
    const trimmed = store.getState().messaggiSalvati.dati.bozza.trim();
    if (!trimmed) return;
    dispatch(
      messaggioSalvatoAggiunto({
        id: crypto.randomUUID(),
        direzione: 'inviato',
        testo: trimmed,
        creatoIl: Date.now(),
        ...(replyTo ? { rispostaA: replyTo } : {}),
      }),
    );
  }, [dispatch, ownId, replyTo, store]);

  const handleAttachmentError = useCallback(
    (reason: unknown) => {
      dispatch(
        erroreMostrato(
          reason instanceof Error && reason.message
            ? reason.message
            : 'Salvataggio allegato non riuscito.',
        ),
      );
    },
    [dispatch],
  );

  const handleSendPhotos = useCallback(
    (files: File[]) => {
      if (!ownId) return;
      void (async () => {
        try {
          const images = await prepareImages(files);
          const id = crypto.randomUUID();
          await saveAlbum(leggiIdentitaLocale(), ownId, id, images);
          dispatch(
            messaggioSalvatoAggiunto({
              id,
              direzione: 'inviato',
              testo: '',
              creatoIl: Date.now(),
              album: { id, count: images.length },
            }),
          );
        } catch (reason) {
          handleAttachmentError(reason);
        }
      })();
    },
    [dispatch, handleAttachmentError, ownId],
  );

  const handleSendFile = useCallback(
    (file: File) => {
      if (!ownId) return;
      void (async () => {
        try {
          const meta = await salvaFileLocale(ownId, file);
          dispatch(
            messaggioSalvatoAggiunto({
              id: meta.id,
              direzione: 'inviato',
              testo: '',
              creatoIl: Date.now(),
              file: meta,
            }),
          );
        } catch (reason) {
          handleAttachmentError(reason);
        }
      })();
    },
    [dispatch, handleAttachmentError, ownId],
  );

  const handleReplyFromMenu = useCallback(
    (message: Messaggio | MessaggioGruppo) => {
      dispatch(
        rispostaSalvatiImpostata({
          messageId: message.id,
          ...(ownId ? { senderId: ownId } : {}),
          excerpt: estrattoRisposta(message),
        }),
      );
      setFocusSignal(count => count + 1);
    },
    [dispatch, ownId],
  );

  const handleCancelReply = useCallback(
    () => dispatch(rispostaSalvatiImpostata(undefined)),
    [dispatch],
  );

  const handleReactFromMenu = useCallback(
    (messageId: string, emoji: string | null) => {
      if (!ownId) return;
      if (emoji) registraEmojiReazione(emoji);
      dispatch(
        reazioneSalvataApplicata({
          targetMessageId: messageId,
          autoreId: ownId,
          emoji,
        }),
      );
    },
    [dispatch, ownId],
  );

  const handleToggleReactionPill = useCallback(
    (messageId: string, emoji: string) => {
      if (!ownId) return;
      const target = messagesByIdRef.current.get(messageId);
      const currentOwnEmoji = target?.reazioni?.[ownId];
      if (currentOwnEmoji === emoji) {
        dispatch(
          reazioneSalvataApplicata({
            targetMessageId: messageId,
            autoreId: ownId,
            emoji: null,
          }),
        );
      } else {
        registraEmojiReazione(emoji);
        dispatch(
          reazioneSalvataApplicata({
            targetMessageId: messageId,
            autoreId: ownId,
            emoji,
          }),
        );
      }
    },
    [dispatch, ownId],
  );

  const handleJumpToMessage = useCallback(
    (messageId: string) => {
      jumpToMessage(messageId);
    },
    [jumpToMessage],
  );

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

  const handleJumpFromDetails = useCallback(
    (messageId: string) => {
      setDetailsOpen(false);
      cancelPendingRestore();
      jumpToMessage(messageId);
    },
    [cancelPendingRestore, jumpToMessage],
  );

  if (!ownId) return null;

  const focusedMessage = activeTarget
    ? messagesById.get(activeTarget.messageId)
    : undefined;
  const focusedOwnReaction = focusedMessage?.reazioni?.[ownId];
  const focusedReplyQuote = focusedMessage?.rispostaA
    ? {
        replyTo: focusedMessage.rispostaA,
        authorName: 'Tu',
      }
    : undefined;
  const focusedAlbumImages = focusedMessage?.album
    ? albums[focusedMessage.album.id]
    : undefined;

  return (
    <section className="conversation">
      <div className="conversation-title" data-field={contactField(ownId)}>
        <Button
          variant="ghost"
          className="back icon-button"
          onClick={handleBack}
          aria-label="Torna alle conversazioni">
          <ArrowLeft size={22} aria-hidden="true" />
        </Button>
        <span className="avatar" aria-hidden="true">
          <Bookmark size={18} />
        </span>
        <div className="conversation-heading">
          <h2 className="group-title-heading">
            <button
              type="button"
              className="group-title-trigger"
              onClick={openDetails}
              title="Dettagli Messaggi salvati">
              Messaggi salvati
            </button>
          </h2>
          <small className="conversation-subtitle">Appunti personali</small>
        </div>
        <Button
          type="button"
          variant="ghost"
          className="chat-search-trigger icon-button"
          onClick={openSearch}
          aria-label="Cerca nella conversazione"
          title="Cerca nella conversazione (Ctrl+F)">
          <Search size={20} aria-hidden="true" />
        </Button>
        <Modal
          open={detailsOpen}
          onOpenChange={setDetailsOpen}
          trigger={
            <Button
              type="button"
              variant="ghost"
              className="contact-settings-trigger icon-button"
              aria-label="Dettagli Messaggi salvati"
              title="Dettagli Messaggi salvati">
              <Ellipsis size={22} aria-hidden="true" />
            </Button>
          }
          title="Messaggi salvati">
          {detailsOpen && (
            <>
              <p className="contact-settings-description">
                Spazio personale per appunti, link, foto e file.
              </p>
              <ChatMediaSection
                scopeId={ownId}
                messages={messages}
                contactName="Tu"
                open={detailsOpen}
                onJumpToMessage={handleJumpFromDetails}
              />
            </>
          )}
        </Modal>
      </div>

      <div className="messages-area">
        {searchOpen && (
          <ChatSearchBar
            query={searchQuery}
            totalMatches={searchHits.length}
            activeIndex={boundedSearchIndex}
            focusTrigger={searchFocusTrigger}
            onQueryChange={handleSearchQueryChange}
            onPrevious={handleSearchPrevious}
            onNext={handleSearchNext}
            onClose={closeSearch}
          />
        )}
        <div className="messages" ref={messagesRef}>
          {messages.length === 0 && (
            <p className="empty">Scrivi qui appunti, link, foto o file.</p>
          )}
          {hasOlder && (
            <div className="history-window-control">
              <Button type="button" variant="ghost" onClick={loadOlder}>
                Carica messaggi precedenti
              </Button>
            </div>
          )}
          <SavedMessageHistory
            messages={visibleMessages}
            nextBoundaryMessage={nextBoundaryMessage}
            ownId={ownId}
            highlightedMessageId={highlightedMessageId}
            rangesByMessageId={rangesByMessageId}
            onAlbumLoaded={rememberAlbum}
            onOpenPhoto={openPhoto}
            onJumpToMessage={handleJumpToMessage}
            onToggleReaction={handleToggleReactionPill}
            onContextMenu={handleContextMenu}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
          />
          {hasNewer && (
            <div className="history-window-control">
              <Button type="button" variant="ghost" onClick={loadNewer}>
                Carica messaggi successivi
              </Button>
            </div>
          )}
        </div>
        {showScrollToBottom && (
          <div className="chat-jump-stack">
            <NewMessagesButton
              count={newMessagesCount}
              visible={showScrollToBottom}
              onClick={jumpToBottom}
            />
          </div>
        )}
      </div>

      <MessageContextMenu
        target={activeTarget}
        message={focusedMessage}
        replyQuote={focusedReplyQuote}
        albumImages={focusedAlbumImages}
        ownReaction={focusedOwnReaction}
        theme={theme}
        onReact={handleReactFromMenu}
        onReply={handleReplyFromMenu}
        onClose={closeMenu}
        onBackdropDismiss={handleBackdropClick}
      />

      {selectedIndex !== -1 && (
        <Suspense fallback={null}>
          <PhotoViewer
            photos={photos}
            index={selectedIndex}
            onIndexChange={showPhoto}
            onClose={closePhoto}
          />
        </Suspense>
      )}

      <div className="conversation-composer">
        <SavedComposer
          ownId={ownId}
          theme={theme}
          replyTo={replyTo}
          focusSignal={focusSignal}
          onCancelReply={handleCancelReply}
          onFocusInput={handleComposerFocus}
          onSendText={handleSendText}
          onSendPhotos={handleSendPhotos}
          onSendFile={handleSendFile}
          onAttachmentError={handleAttachmentError}
        />
      </div>
    </section>
  );
};

export default SavedMessagesConversation;

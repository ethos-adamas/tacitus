import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { ArrowLeft, Search } from 'lucide-react';
import { useConversazioneAttiva } from '../../application/hooks/useConversazioneAttiva';
import { useRelazioni } from '../../application/hooks/useRelazioni';
import { useRicercaInChat } from '../../application/hooks/useRicercaMessaggi';
import { useScambioMessaggi } from '../../application/hooks/useScambioMessaggi';
import { useSessioniSicure } from '../../application/hooks/useSessioniSicure';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { navigazioneMessaggioCompletata } from '../../application/store/navigazioneSlice';
import {
  selectBozzaConversazione,
  selectStatoContatto,
  type ConversazioneAttivaView,
} from '../../application/store/selectors';
import type { MessaggioGruppo } from '../../domain/gruppi';
import {
  estrattoRisposta,
  MAX_MESSAGE_LENGTH,
  type Messaggio,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import type { Tema } from '../../domain/preferenze';
import type {
  Contatto,
  PresenzaContatto,
  Relazione,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import { registraEmojiReazione } from '../../infrastructure/emoji/reactionFrequency';
import type { SearchMatchRange } from '../../infrastructure/search/messageSearchIndex';
import ContactSettingsDialog from '../contacts/ContactSettingsDialog';
import { contactField } from '../contacts/contactField';
import { Button } from '../kit/Button';
import PhotoViewer from '../kit/PhotoViewer';
import { AlbumGallery } from './Album';
import ChatSearchBar from './ChatSearchBar';
import { FileAttachmentCard } from './FileAttachment';
import HighlightedText from './HighlightedText';
import { SharedContactCard } from './SharedContactCard';
import MessageComposer from './MessageComposer';
import MessageContextMenu from './MessageContextMenu';
import MessageReactions from './MessageReactions';
import NewMessagesButton from './NewMessagesButton';
import ReplyQuote from './ReplyQuote';
import UnreadReactionButton from './UnreadReactionButton';
import { useAlbumLightbox } from './useAlbumLightbox';
import { useMessageContextTrigger } from './useMessageContextTrigger';
import { useMessageJump } from './useMessageJump';
import { useScrollToBottomOnKeyboard } from './useScrollToBottomOnKeyboard';
import { useSmartConversationScroll } from './useSmartConversationScroll';
import { useWindowedMessages } from './useWindowedMessages';

const resolveReplyQuoteAuthor = (
  replyTo: RiferimentoRisposta,
  contact: Contatto,
  ownId: TacitusId | undefined,
  messagesById: ReadonlyMap<string, Messaggio>,
): string => {
  if (replyTo.senderId === contact.tacitusId) return contact.nickname;
  if (ownId && replyTo.senderId === ownId) return 'Tu';
  const target = messagesById.get(replyTo.messageId);
  if (target?.direzione === 'ricevuto') return contact.nickname;
  if (target?.direzione === 'inviato') return 'Tu';
  return 'Contatto';
};

const resolveReplyBannerAuthor = (
  replyTo: RiferimentoRisposta,
  contact: Contatto,
  ownId: TacitusId | undefined,
  messagesById: ReadonlyMap<string, Messaggio>,
): string => {
  const quoteAuthor = resolveReplyQuoteAuthor(
    replyTo,
    contact,
    ownId,
    messagesById,
  );
  return quoteAuthor === 'Tu' ? 'te stesso' : quoteAuthor;
};

type MessageProps = {
  message: Messaggio;
  tacitusId: TacitusId;
  ownId?: TacitusId;
  replyAuthor?: string;
  showTimestamp: boolean;
  highlighted: boolean;
  highlightRanges?: readonly SearchMatchRange[];
  reactionsDisabled: boolean;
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

// Memoized: a new Messaggio must not re-render the ones already in the history.
const Message = memo(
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
    reactionsDisabled,
    replyAuthor,
    showTimestamp,
    tacitusId,
  }: MessageProps) => (
    <article
      data-message-id={message.id}
      className={`message ${message.direzione === 'ricevuto' ? 'incoming' : 'outgoing'}${highlighted ? ' message-highlighted' : ''}`}
      onContextMenu={onContextMenu}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}>
      {message.rispostaA && (
        <ReplyQuote
          replyTo={message.rispostaA}
          authorName={replyAuthor ?? 'Contatto'}
          onJump={onJumpToMessage}
        />
      )}
      {message.album ? (
        <AlbumGallery
          key={`${tacitusId}-${message.album.id}`}
          tacitusId={tacitusId}
          id={message.album.id}
          onLoaded={onAlbumLoaded}
          onOpen={onOpenPhoto}
        />
      ) : message.file ? (
        <FileAttachmentCard scopeId={tacitusId} file={message.file} />
      ) : message.contattoCondiviso ? (
        <SharedContactCard contatto={message.contattoCondiviso} />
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
        disabled={reactionsDisabled}
        onToggle={onToggleReaction}
      />
    </article>
  ),
);

type MessageHistoryProps = {
  messages: readonly Messaggio[];
  messagesById: ReadonlyMap<string, Messaggio>;
  nextBoundaryMessage?: Messaggio;
  contact: Contatto;
  ownId?: TacitusId;
  highlightedMessageId?: string;
  rangesByMessageId?: ReadonlyMap<string, readonly SearchMatchRange[]>;
  reactionsDisabled: boolean;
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

// Memoized: every keystroke stores the draft and re-renders the Conversazione, the history must not follow.
const MessageHistory = memo(
  ({
    contact,
    highlightedMessageId,
    messages,
    messagesById,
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
    reactionsDisabled,
  }: MessageHistoryProps) =>
    messages.map((message, index) => {
      const next = messages[index + 1] ?? nextBoundaryMessage;
      return (
        <Message
          key={message.id}
          message={message}
          tacitusId={contact.tacitusId}
          ownId={ownId}
          replyAuthor={
            message.rispostaA
              ? resolveReplyQuoteAuthor(
                  message.rispostaA,
                  contact,
                  ownId,
                  messagesById,
                )
              : undefined
          }
          showTimestamp={next?.direzione !== message.direzione}
          highlighted={highlightedMessageId === message.id}
          highlightRanges={rangesByMessageId?.get(message.id)}
          reactionsDisabled={reactionsDisabled}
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

type ConversationComposerProps = {
  tacitusId: TacitusId;
  placeholder: string;
  disabled: boolean;
  photosDisabled: boolean;
  photosDisabledTitle?: string;
  theme: Tema;
  replyTo?: RiferimentoRisposta;
  replyAuthor?: string;
  onCancelReply: () => void;
  onFocusInput: () => void;
  focusSignal: number;
  onChange: (value: string) => void;
  onSend: () => void;
};

// Isolated draft subscriber: keystrokes only re-render the composer, never the chat or message history.
const ConversationComposer = memo(
  ({
    disabled,
    focusSignal,
    onCancelReply,
    onChange,
    onFocusInput,
    onSend,
    photosDisabled,
    photosDisabledTitle,
    placeholder,
    replyAuthor,
    replyTo,
    tacitusId,
    theme,
  }: ConversationComposerProps) => {
    const draft = useSelector(state =>
      selectBozzaConversazione(state, tacitusId),
    );
    return (
      <MessageComposer
        tacitusId={tacitusId}
        value={draft}
        maxLength={MAX_MESSAGE_LENGTH}
        placeholder={placeholder}
        disabled={disabled}
        photosDisabled={photosDisabled}
        photosDisabledTitle={photosDisabledTitle}
        theme={theme}
        replyTo={replyTo}
        replyAuthor={replyAuthor}
        onCancelReply={onCancelReply}
        onFocusInput={onFocusInput}
        focusSignal={focusSignal}
        onChange={onChange}
        onSend={onSend}
      />
    );
  },
);

type ConversationContentProps = {
  contact: Contatto;
  conversation: ConversazioneAttivaView;
  contactIntentPending: boolean;
  presence?: PresenzaContatto;
  relationship: Relazione;
  onBack: () => void;
};

const ConversationContent = ({
  contact,
  contactIntentPending,
  conversation,
  presence,
  relationship,
  onBack,
}: ConversationContentProps) => {
  const dispatch = useDispatch();
  const connection = useSelector(state => state.connessioneRelay);
  const theme = useSelector(state => state.tema.effettivo);
  const ownId = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : undefined,
  );
  const pendingJump = useSelector(state =>
    state.navigazione.messaggioDaRaggiungere?.scopeId === contact.tacitusId
      ? state.navigazione.messaggioDaRaggiungere
      : undefined,
  );
  const secureSession = useSessioniSicure(contact.tacitusId);
  const contactState = useSelector(state =>
    selectStatoContatto(state, contact.tacitusId),
  );
  const contactOnline = presence === 'online';
  const offlineCapable = relationship.offlineCapable === true;
  const canSendText =
    connection === 'online' &&
    relationship.stato === 'attiva' &&
    secureSession === 'pronta' &&
    (contactOnline || offlineCapable);
  const composerPlaceholder =
    connection !== 'online'
      ? 'In attesa della connessione…'
      : canSendText
        ? contactOnline
          ? 'Scrivi un messaggio'
          : 'Scrivi un messaggio (verrà consegnato quando torna online)…'
        : 'Il Contatto deve essere online';
  const photosDisabled = !canSendText || !contactOnline;
  const photosDisabledTitle =
    canSendText && !contactOnline
      ? 'Le foto possono essere inviate solo quando il Contatto è online'
      : undefined;
  const status =
    contactState === 'sessione-sicura'
      ? 'Online'
      : contactState === 'offline'
        ? 'Offline'
        : contactState === 'negoziazione'
          ? 'Connessione sicura…'
          : contactState === 'in-attesa'
            ? 'In attesa del Contatto'
            : 'Riattivazione necessaria';
  const { riattiva } = useRelazioni();
  const { aggiornaBozza, impostaRisposta, invia, reagisci, visitaReazione } =
    useScambioMessaggi(contact.tacitusId);
  const messagesRef = useRef<HTMLDivElement>(null);
  const messagesListRef = useRef(conversation.messaggi);
  useEffect(() => {
    messagesListRef.current = conversation.messaggi;
  }, [conversation.messaggi]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);
  const [searchFocusTrigger, setSearchFocusTrigger] = useState(0);
  const { hits: searchHits, rangesByMessageId } = useRicercaInChat(
    contact.tacitusId,
    'contatto',
    contact.nickname,
    conversation.messaggi,
    searchQuery,
    searchOpen,
  );
  const boundedSearchIndex =
    searchHits.length > 0 ? Math.min(searchIndex, searchHits.length - 1) : 0;
  const messagesById = useMemo(() => {
    const map = new Map<string, Messaggio>();
    for (const message of conversation.messaggi) {
      map.set(message.id, message);
    }
    return map;
  }, [conversation.messaggi]);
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
    messages: conversation.messaggi,
    messagesRef,
    scopeKey: contact.tacitusId,
    pendingJumpMessageId: pendingJump?.messageId,
  });
  const { handleComposerFocus, scrollToBottom } =
    useScrollToBottomOnKeyboard(messagesRef);
  const { highlightedMessageId, jumpToMessage, jumpToNextUnreadReaction } =
    useMessageJump(messagesRef, contact.tacitusId, revealMessage);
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
    disabled: !canSendText,
    scopeKey: contact.tacitusId,
  });
  const {
    albums,
    closePhoto,
    openPhoto,
    photos,
    rememberAlbum,
    selectedIndex,
    showPhoto,
  } = useAlbumLightbox(
    conversation.messaggi,
    visibleMessages,
    contact.tacitusId,
  );

  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const reactivate = useCallback(
    () => riattiva(contact.tacitusId),
    [contact.tacitusId, riattiva],
  );

  const handleReplyFromMenu = useCallback(
    (message: Messaggio | MessaggioGruppo) => {
      const senderId =
        message.direzione === 'ricevuto' ? contact.tacitusId : ownId;
      impostaRisposta({
        messageId: message.id,
        ...(senderId ? { senderId } : {}),
        excerpt: estrattoRisposta(message),
      });
      setFocusSignal(count => count + 1);
    },
    [contact.tacitusId, impostaRisposta, ownId],
  );

  const handleCancelReply = useCallback(
    () => impostaRisposta(undefined),
    [impostaRisposta],
  );

  const handleReactFromMenu = useCallback(
    (messageId: string, emoji: string | null) => reagisci(messageId, emoji),
    [reagisci],
  );

  const handleToggleReactionPill = useCallback(
    (messageId: string, emoji: string) => {
      const target = messagesListRef.current.find(
        item => item.id === messageId,
      );
      const currentOwnEmoji = ownId ? target?.reazioni?.[ownId] : undefined;
      if (currentOwnEmoji === emoji) {
        reagisci(messageId, null);
      } else {
        registraEmojiReazione(emoji);
        reagisci(messageId, emoji);
      }
    },
    [ownId, reagisci],
  );

  const handleJumpToMessage = useCallback(
    (messageId: string) => {
      jumpToMessage(messageId);
    },
    [jumpToMessage],
  );

  const handleJumpUnreadReaction = useCallback(() => {
    jumpToNextUnreadReaction(
      conversation.reazioniNonLette ?? [],
      visitaReazione,
    );
  }, [conversation.reazioniNonLette, jumpToNextUnreadReaction, visitaReazione]);

  const {
    cancelPendingRestore,
    jumpToBottom,
    newMessagesCount,
    showScrollToBottom,
  } = useSmartConversationScroll({
    messagesRef,
    messages: conversation.messaggi,
    scopeKey: contact.tacitusId,
    scrollToBottom,
    hasNewer,
    onSnapToTail: snapToTail,
    isAdjustingScrollRef: isCompensatingScrollRef,
  });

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
    setSearchIndex(current => {
      const next = (current + 1) % searchHits.length;
      cancelPendingRestore();
      jumpToMessage(searchHits[next].messageId);
      return next;
    });
  }, [cancelPendingRestore, jumpToMessage, searchHits]);

  const handleSearchNext = useCallback(() => {
    if (searchHits.length === 0) return;
    setSearchIndex(current => {
      const next = (current - 1 + searchHits.length) % searchHits.length;
      cancelPendingRestore();
      jumpToMessage(searchHits[next].messageId);
      return next;
    });
  }, [cancelPendingRestore, jumpToMessage, searchHits]);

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

  const handleJumpFromSettings = useCallback(
    (messageId: string) => {
      setSettingsOpen(false);
      cancelPendingRestore();
      jumpToMessage(messageId);
    },
    [cancelPendingRestore, jumpToMessage],
  );

  const focusedMessage = activeTarget
    ? messagesById.get(activeTarget.messageId)
    : undefined;
  const focusedOwnReaction =
    ownId && focusedMessage?.reazioni
      ? focusedMessage.reazioni[ownId]
      : undefined;
  const focusedReplyQuote = focusedMessage?.rispostaA
    ? {
        replyTo: focusedMessage.rispostaA,
        authorName: resolveReplyQuoteAuthor(
          focusedMessage.rispostaA,
          contact,
          ownId,
          messagesById,
        ),
      }
    : undefined;
  const focusedAlbumImages = focusedMessage?.album
    ? albums[focusedMessage.album.id]
    : undefined;
  const replyAuthor = useMemo(
    () =>
      conversation.rispostaInCorso
        ? resolveReplyBannerAuthor(
            conversation.rispostaInCorso,
            contact,
            ownId,
            messagesById,
          )
        : undefined,
    [contact, conversation.rispostaInCorso, messagesById, ownId],
  );
  const unreadReactionCount = conversation.reazioniNonLette?.length ?? 0;

  return (
    <>
      <div
        className="conversation-title"
        data-field={contactField(contact.tacitusId)}>
        <Button
          variant="ghost"
          className="back icon-button"
          onClick={onBack}
          aria-label="Torna alle Conversazioni">
          <ArrowLeft size={22} aria-hidden="true" />
        </Button>
        <span className="avatar" aria-hidden="true">
          {contact.nickname[0].toUpperCase()}
        </span>
        <div className="conversation-heading">
          <h2 className="group-title-heading">
            <button
              type="button"
              className="group-title-trigger"
              onClick={openSettings}
              title="Impostazioni del Contatto">
              {contact.nickname}
            </button>
          </h2>
          <small className={`contact-state ${contactState}`}>{status}</small>
        </div>
        {relationship.stato === 'da-riattivare' && !contactIntentPending && (
          <Button disabled={connection !== 'online'} onClick={reactivate}>
            Riattiva
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          className="chat-search-trigger icon-button"
          onClick={openSearch}
          aria-label="Cerca nella conversazione"
          title="Cerca nella conversazione (Ctrl+F)">
          <Search size={20} aria-hidden="true" />
        </Button>
        <ContactSettingsDialog
          key={contact.tacitusId}
          tacitusId={contact.tacitusId}
          nickname={contact.nickname}
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          onJumpToMessage={handleJumpFromSettings}
        />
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
          {conversation.messaggi.length === 0 && (
            <p className="empty">La Conversazione è vuota.</p>
          )}
          {hasOlder && (
            <div className="history-window-control">
              <Button type="button" variant="ghost" onClick={loadOlder}>
                Carica messaggi precedenti
              </Button>
            </div>
          )}
          <MessageHistory
            messages={visibleMessages}
            messagesById={messagesById}
            nextBoundaryMessage={nextBoundaryMessage}
            contact={contact}
            ownId={ownId}
            highlightedMessageId={highlightedMessageId}
            rangesByMessageId={rangesByMessageId}
            reactionsDisabled={!canSendText}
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
        {(unreadReactionCount > 0 || showScrollToBottom) && (
          <div className="chat-jump-stack">
            <UnreadReactionButton
              count={unreadReactionCount}
              onClick={handleJumpUnreadReaction}
            />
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
      <PhotoViewer
        photos={photos}
        index={selectedIndex === -1 ? undefined : selectedIndex}
        onIndexChange={showPhoto}
        onClose={closePhoto}
      />
      <div className="conversation-composer">
        <ConversationComposer
          key={contact.tacitusId}
          tacitusId={contact.tacitusId}
          placeholder={composerPlaceholder}
          disabled={!canSendText}
          photosDisabled={photosDisabled}
          photosDisabledTitle={photosDisabledTitle}
          theme={theme}
          replyTo={conversation.rispostaInCorso}
          replyAuthor={replyAuthor}
          onCancelReply={handleCancelReply}
          onFocusInput={handleComposerFocus}
          focusSignal={focusSignal}
          onChange={aggiornaBozza}
          onSend={invia}
        />
      </div>
    </>
  );
};

const Conversation = () => {
  const { chiudi, conversazioneAttiva } = useConversazioneAttiva();

  return (
    <section className="conversation">
      {conversazioneAttiva ? (
        <ConversationContent
          key={conversazioneAttiva.contatto.tacitusId}
          contact={conversazioneAttiva.contatto}
          contactIntentPending={conversazioneAttiva.intentoInCorso}
          conversation={conversazioneAttiva.conversazione}
          presence={conversazioneAttiva.presenza}
          relationship={conversazioneAttiva.relazione}
          onBack={chiudi}
        />
      ) : (
        <p className="empty">Scegli una Conversazione.</p>
      )}
    </section>
  );
};

export default Conversation;

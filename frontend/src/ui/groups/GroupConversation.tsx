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
} from 'react';
import { ArrowLeft, Ellipsis, PenLine, Search, Users } from 'lucide-react';
import { useGruppi } from '../../application/hooks/useGruppi';
import { useRicercaInChat } from '../../application/hooks/useRicercaMessaggi';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { navigazioneMessaggioCompletata } from '../../application/store/navigazioneSlice';
import {
  selectBozzaGruppo,
  type GruppoAttivoView,
} from '../../application/store/selectors';
import type { ConnessioneRelay } from '../../application/store/connessioneRelaySlice';
import type {
  GroupId,
  Gruppo,
  MembroGruppo,
  MessaggioGruppo,
} from '../../domain/gruppi';
import {
  estrattoRisposta,
  MAX_MESSAGE_LENGTH,
  type Messaggio,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import type { Tema } from '../../domain/preferenze';
import {
  haNicknameLocale,
  nomeVisualizzatoContatto,
  type Contatto,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import { registraEmojiReazione } from '../../infrastructure/emoji/reactionFrequency';
import type { SearchMatchRange } from '../../infrastructure/search/messageSearchIndex';
import { contactField } from '../contacts/contactField';
import { AlbumGallery } from '../conversation/Album';
import ChatSearchBar from '../conversation/ChatSearchBar';
import { FileAttachmentCard } from '../conversation/FileAttachment';
import HighlightedText from '../conversation/HighlightedText';
import { SharedContactCard } from '../conversation/SharedContactCard';
import MessageComposer, {
  type MentionCandidate,
} from '../conversation/MessageComposer';
import MessageContextMenu from '../conversation/MessageContextMenu';
import MessageReactions from '../conversation/MessageReactions';
import NewMessagesButton from '../conversation/NewMessagesButton';
import ReplyQuote from '../conversation/ReplyQuote';
import UnreadReactionButton from '../conversation/UnreadReactionButton';
import { useAlbumLightbox } from '../conversation/useAlbumLightbox';
import { useMessageContextTrigger } from '../conversation/useMessageContextTrigger';
import { useMessageJump } from '../conversation/useMessageJump';
import { useScrollToBottomOnKeyboard } from '../conversation/useScrollToBottomOnKeyboard';
import { useSmartConversationScroll } from '../conversation/useSmartConversationScroll';
import { useWindowedMessages } from '../conversation/useWindowedMessages';
import { Button } from '../kit/Button';

const PhotoViewer = lazy(() => import('../kit/PhotoViewer'));
const GroupSettingsDialog = lazy(() => import('./GroupSettingsDialog'));

type GroupMessageLookup = Readonly<{
  byId: ReadonlyMap<string, MessaggioGruppo>;
  ownSenderIds: ReadonlySet<TacitusId>;
  senderNicknameById: ReadonlyMap<TacitusId, string>;
}>;

const buildGroupMessageLookup = (
  messages: readonly MessaggioGruppo[],
): GroupMessageLookup => {
  const byId = new Map<string, MessaggioGruppo>();
  const ownSenderIds = new Set<TacitusId>();
  const senderNicknameById = new Map<TacitusId, string>();
  for (const item of messages) {
    byId.set(item.id, item);
    if (item.direzione === 'inviato') {
      ownSenderIds.add(item.mittenteId);
    }
    if (!senderNicknameById.has(item.mittenteId)) {
      senderNicknameById.set(item.mittenteId, item.mittenteNickname);
    }
  }
  return { byId, ownSenderIds, senderNicknameById };
};

const isOwnGroupSender = (
  senderId: TacitusId,
  ownId: TacitusId | undefined,
  lookup: GroupMessageLookup,
): boolean => {
  if (ownId && senderId === ownId) return true;
  return lookup.ownSenderIds.has(senderId);
};

const resolveContactDisplayName = (
  tacitusId: TacitusId,
  fallbackNickname: string,
  contatti: Readonly<Record<TacitusId, Contatto>>,
): string => {
  const contatto = contatti[tacitusId];
  return contatto ? nomeVisualizzatoContatto(contatto) : fallbackNickname;
};

const resolveContactOriginalNickname = (
  tacitusId: TacitusId,
  contatti: Readonly<Record<TacitusId, Contatto>>,
): string | undefined => {
  const contatto = contatti[tacitusId];
  return contatto && haNicknameLocale(contatto) ? contatto.nickname : undefined;
};

const resolveGroupSenderName = (
  message: MessaggioGruppo,
  members: Readonly<Record<TacitusId, MembroGruppo>>,
  contatti: Readonly<Record<TacitusId, Contatto>>,
  ownId: TacitusId | undefined,
  selfNickname: string | undefined,
): string => {
  if (ownId && message.mittenteId === ownId) {
    return (
      selfNickname ??
      members[message.mittenteId]?.nickname ??
      message.mittenteNickname
    );
  }
  const fallbackNickname =
    members[message.mittenteId]?.nickname ?? message.mittenteNickname;
  return resolveContactDisplayName(
    message.mittenteId,
    fallbackNickname,
    contatti,
  );
};

const resolveGroupReplyQuoteAuthor = (
  replyTo: RiferimentoRisposta,
  lookup: GroupMessageLookup,
  members: Readonly<Record<TacitusId, MembroGruppo>>,
  contatti: Readonly<Record<TacitusId, Contatto>>,
  ownId: TacitusId | undefined,
): string => {
  if (!replyTo.senderId) {
    const target = lookup.byId.get(replyTo.messageId);
    if (!target) return 'Membro';
    if (target.direzione === 'inviato') return 'Tu';
    const fallbackNickname =
      members[target.mittenteId]?.nickname ?? target.mittenteNickname;
    return resolveContactDisplayName(
      target.mittenteId,
      fallbackNickname,
      contatti,
    );
  }
  if (isOwnGroupSender(replyTo.senderId, ownId, lookup)) return 'Tu';
  const fallbackNickname =
    members[replyTo.senderId]?.nickname ??
    lookup.senderNicknameById.get(replyTo.senderId) ??
    'Membro';
  return resolveContactDisplayName(
    replyTo.senderId,
    fallbackNickname,
    contatti,
  );
};

const resolveGroupReplyBannerAuthor = (
  replyTo: RiferimentoRisposta,
  lookup: GroupMessageLookup,
  members: Readonly<Record<TacitusId, MembroGruppo>>,
  contatti: Readonly<Record<TacitusId, Contatto>>,
  ownId: TacitusId | undefined,
): string => {
  const quoteAuthor = resolveGroupReplyQuoteAuthor(
    replyTo,
    lookup,
    members,
    contatti,
    ownId,
  );
  return quoteAuthor === 'Tu' ? 'te stesso' : quoteAuthor;
};

type GroupMessageProps = {
  message: MessaggioGruppo;
  groupId: GroupId;
  ownId?: TacitusId;
  senderName: string;
  senderOriginalNickname?: string;
  replyAuthor?: string;
  showSender: boolean;
  showTimestamp: boolean;
  highlighted: boolean;
  highlightRanges?: readonly SearchMatchRange[];
  mentionNicknames: ReadonlySet<string>;
  selfNickname?: string;
  reactionsDisabled: boolean;
  resolveReactionAuthorName: (tacitusId: TacitusId) => string;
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

// Memoized: keystrokes in the composer must not re-render existing messages.
const GroupMessage = memo(
  ({
    groupId,
    highlighted,
    highlightRanges,
    mentionNicknames,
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
    resolveReactionAuthorName,
    selfNickname,
    senderName,
    senderOriginalNickname,
    showSender,
    showTimestamp,
  }: GroupMessageProps) => (
    <article
      data-message-id={message.id}
      className={`message ${message.direzione === 'ricevuto' ? 'incoming' : 'outgoing'}${highlighted ? ' message-highlighted' : ''}`}
      onContextMenu={onContextMenu}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}>
      {showSender && (
        <span
          className="group-message-sender"
          data-field={contactField(message.mittenteId)}
          title={
            senderOriginalNickname
              ? `${senderName} (originale: ${senderOriginalNickname})`
              : undefined
          }>
          <span className="group-message-sender-name">{senderName}</span>
          {senderOriginalNickname && (
            <PenLine
              size={11}
              className="contact-renamed-icon"
              aria-hidden="true"
            />
          )}
        </span>
      )}
      {message.rispostaA && (
        <ReplyQuote
          replyTo={message.rispostaA}
          authorName={replyAuthor ?? 'Membro'}
          onJump={onJumpToMessage}
        />
      )}
      {message.album ? (
        <AlbumGallery
          key={`${groupId}-${message.album.id}`}
          tacitusId={groupId}
          id={message.album.id}
          onLoaded={onAlbumLoaded}
          onOpen={onOpenPhoto}
        />
      ) : message.file ? (
        <FileAttachmentCard scopeId={groupId} file={message.file} />
      ) : message.contattoCondiviso ? (
        <SharedContactCard contatto={message.contattoCondiviso} />
      ) : (
        <p>
          <HighlightedText
            text={message.testo}
            ranges={highlightRanges}
            mentionNicknames={mentionNicknames}
            selfNickname={selfNickname}
          />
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
        resolveAuthorName={resolveReactionAuthorName}
        onToggle={onToggleReaction}
      />
    </article>
  ),
);

type GroupMessageHistoryProps = {
  groupId: GroupId;
  messages: readonly MessaggioGruppo[];
  messageLookup: GroupMessageLookup;
  previousBoundaryMessage?: MessaggioGruppo;
  nextBoundaryMessage?: MessaggioGruppo;
  members: Readonly<Record<TacitusId, MembroGruppo>>;
  contatti: Readonly<Record<TacitusId, Contatto>>;
  ownId?: TacitusId;
  mentionNicknames: ReadonlySet<string>;
  selfNickname?: string;
  highlightedMessageId?: string;
  rangesByMessageId?: ReadonlyMap<string, readonly SearchMatchRange[]>;
  reactionsDisabled: boolean;
  resolveReactionAuthorName: (tacitusId: TacitusId) => string;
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

const GroupMessageHistory = memo(
  ({
    contatti,
    groupId,
    highlightedMessageId,
    members,
    mentionNicknames,
    messageLookup,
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
    previousBoundaryMessage,
    rangesByMessageId,
    reactionsDisabled,
    resolveReactionAuthorName,
    selfNickname,
  }: GroupMessageHistoryProps) => {
    const resolveReactionAuthorNameRef = useRef(resolveReactionAuthorName);
    useEffect(() => {
      resolveReactionAuthorNameRef.current = resolveReactionAuthorName;
    }, [resolveReactionAuthorName]);
    const stableResolveReactionAuthorName = useCallback(
      (tacitusId: TacitusId) => resolveReactionAuthorNameRef.current(tacitusId),
      [],
    );

    return messages.map((message, index) => {
      const prev = index === 0 ? previousBoundaryMessage : messages[index - 1];
      const next = messages[index + 1] ?? nextBoundaryMessage;
      const showSender =
        message.direzione === 'ricevuto' &&
        (!prev ||
          prev.direzione !== 'ricevuto' ||
          prev.mittenteId !== message.mittenteId);
      const showTimestamp =
        next?.direzione !== message.direzione ||
        next?.mittenteId !== message.mittenteId;
      return (
        <GroupMessage
          key={message.id}
          message={message}
          groupId={groupId}
          ownId={ownId}
          senderName={resolveGroupSenderName(
            message,
            members,
            contatti,
            ownId,
            selfNickname,
          )}
          senderOriginalNickname={
            showSender && !(ownId && message.mittenteId === ownId)
              ? resolveContactOriginalNickname(message.mittenteId, contatti)
              : undefined
          }
          replyAuthor={
            message.rispostaA
              ? resolveGroupReplyQuoteAuthor(
                  message.rispostaA,
                  messageLookup,
                  members,
                  contatti,
                  ownId,
                )
              : undefined
          }
          showSender={showSender}
          showTimestamp={showTimestamp}
          highlighted={highlightedMessageId === message.id}
          highlightRanges={rangesByMessageId?.get(message.id)}
          mentionNicknames={mentionNicknames}
          selfNickname={selfNickname}
          reactionsDisabled={reactionsDisabled}
          resolveReactionAuthorName={stableResolveReactionAuthorName}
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
    });
  },
);

type GroupConversationComposerProps = {
  groupId: GroupId;
  placeholder: string;
  disabled: boolean;
  photosDisabled: boolean;
  photosDisabledTitle?: string;
  theme: Tema;
  replyTo?: RiferimentoRisposta;
  replyAuthor?: string;
  mentionCandidates: readonly MentionCandidate[];
  onCancelReply: () => void;
  onFocusInput: () => void;
  focusSignal: number;
  onChange: (value: string) => void;
  onSend: () => void;
};

// Isolated draft subscriber: keystrokes only re-render the composer, never the group chat or history.
const GroupConversationComposer = memo(
  ({
    disabled,
    focusSignal,
    groupId,
    mentionCandidates,
    onCancelReply,
    onChange,
    onFocusInput,
    onSend,
    photosDisabled,
    photosDisabledTitle,
    placeholder,
    replyAuthor,
    replyTo,
    theme,
  }: GroupConversationComposerProps) => {
    const draft = useSelector(state => selectBozzaGruppo(state, groupId));
    return (
      <MessageComposer
        scope="gruppo"
        tacitusId={groupId}
        value={draft}
        maxLength={MAX_MESSAGE_LENGTH}
        placeholder={placeholder}
        disabled={disabled}
        photosDisabled={photosDisabled}
        photosDisabledTitle={photosDisabledTitle}
        theme={theme}
        replyTo={replyTo}
        replyAuthor={replyAuthor}
        mentionCandidates={mentionCandidates}
        onCancelReply={onCancelReply}
        onFocusInput={onFocusInput}
        focusSignal={focusSignal}
        onChange={onChange}
        onSend={onSend}
      />
    );
  },
);

const groupStatusSubtitle = (
  stato: Gruppo['stato'],
  onlineCount: number,
  connection: ConnessioneRelay,
): string => {
  if (stato === 'rimosso') return 'Sei stato rimosso dal gruppo';
  if (stato === 'eliminato') return 'Gruppo eliminato';
  if (onlineCount === 0 && connection === 'offline') return 'Offline';
  if (onlineCount === 0) return 'Connessione…';
  if (onlineCount === 1) return 'Solo tu online';
  return `${onlineCount} online`;
};

const groupStateClass = (
  stato: Gruppo['stato'],
  onlineCount: number,
  connection: ConnessioneRelay,
): string => {
  if (stato !== 'attivo') return 'offline';
  if (onlineCount === 0 && connection === 'offline') {
    return 'offline';
  }
  if (onlineCount === 0) return 'negoziazione';
  if (onlineCount === 1) return 'solo';
  return 'sessione-sicura';
};

type GroupConversationContentProps = {
  group: GruppoAttivoView;
  presences: Record<TacitusId, boolean>;
  onlineCount: number;
  ready: boolean;
  isCreator: boolean;
  onBack: () => void;
  onDraftChange: (bozza: string) => void;
  onSend: () => void;
  onSetReply: (rispostaA?: RiferimentoRisposta) => void;
  onReact: (targetMessageId: string, emoji: string | null) => void;
  onVisitReaction: (messageId: string) => void;
};

const GroupConversationContent = ({
  group,
  isCreator,
  onBack,
  onDraftChange,
  onReact,
  onSend,
  onSetReply,
  onVisitReaction,
  onlineCount,
  presences,
  ready,
}: GroupConversationContentProps) => {
  const dispatch = useDispatch();
  const connection = useSelector(state => state.connessioneRelay);
  const theme = useSelector(state => state.tema.effettivo);
  const contatti = useSelector(state => state.relazioni.contatti);
  const ownId = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : undefined,
  );
  const ownNickname = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.nickname
      : undefined,
  );
  const pendingJump = useSelector(state =>
    state.navigazione.messaggioDaRaggiungere?.scopeId === group.groupId
      ? state.navigazione.messaggioDaRaggiungere
      : undefined,
  );
  const messageLookup = useMemo(
    () => buildGroupMessageLookup(group.messaggi),
    [group.messaggi],
  );
  const effectiveOwnId = useMemo(
    () => ownId ?? messageLookup.ownSenderIds.values().next().value,
    [messageLookup, ownId],
  );
  const mentionCandidates = useMemo<MentionCandidate[]>(
    () =>
      Object.values(group.membri)
        .filter(member => member.tacitusId !== effectiveOwnId)
        .map(member => {
          const contatto = contatti[member.tacitusId];
          const hasLocal = Boolean(contatto && haNicknameLocale(contatto));
          const localName = contatto
            ? nomeVisualizzatoContatto(contatto)
            : undefined;
          return {
            id: member.tacitusId,
            nickname: member.nickname,
            ...(hasLocal && localName ? { displayName: localName } : {}),
          };
        })
        .sort((a, b) =>
          (a.displayName ?? a.nickname).localeCompare(
            b.displayName ?? b.nickname,
          ),
        ),
    [contatti, effectiveOwnId, group.membri],
  );
  const mentionNicknames = useMemo<ReadonlySet<string>>(
    () =>
      new Set(
        Object.values(group.membri).map(member =>
          member.nickname.toLowerCase(),
        ),
      ),
    [group.membri],
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);
  const [searchFocusTrigger, setSearchFocusTrigger] = useState(0);
  const { hits: searchHits, rangesByMessageId } = useRicercaInChat(
    group.groupId,
    'gruppo',
    group.nome,
    group.messaggi,
    searchQuery,
    searchOpen,
  );
  const boundedSearchIndex =
    searchHits.length > 0 ? Math.min(searchIndex, searchHits.length - 1) : 0;
  const messagesRef = useRef<HTMLDivElement>(null);
  const messageLookupRef = useRef(messageLookup);
  useEffect(() => {
    messageLookupRef.current = messageLookup;
  }, [messageLookup]);

  const subtitle = groupStatusSubtitle(group.stato, onlineCount, connection);
  const stateClass = groupStateClass(group.stato, onlineCount, connection);
  const composerDisabled = group.stato !== 'attivo';
  const composerPlaceholder = composerDisabled
    ? 'Solo lettura'
    : 'Scrivi un messaggio…';
  const photosDisabled = composerDisabled || !ready || connection !== 'online';
  const photosDisabledTitle =
    !composerDisabled && photosDisabled
      ? 'Le foto possono essere inviate quando la connessione è pronta'
      : undefined;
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
    messages: group.messaggi,
    messagesRef,
    scopeKey: group.groupId,
    pendingJumpMessageId: pendingJump?.messageId,
  });

  const { handleComposerFocus, scrollToBottom } =
    useScrollToBottomOnKeyboard(messagesRef);
  const { highlightedMessageId, jumpToMessage, jumpToNextUnreadReaction } =
    useMessageJump(messagesRef, group.groupId, revealMessage);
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
    disabled: composerDisabled,
    scopeKey: group.groupId,
  });
  const {
    albums,
    closePhoto,
    openPhoto,
    photos,
    rememberAlbum,
    selectedIndex,
    showPhoto,
  } = useAlbumLightbox(group.messaggi, visibleMessages, group.groupId);

  const openSettings = useCallback(() => setSettingsOpen(true), []);

  const handleReplyFromMenu = useCallback(
    (message: Messaggio | MessaggioGruppo) => {
      const senderId =
        'mittenteId' in message ? message.mittenteId : effectiveOwnId;
      onSetReply({
        messageId: message.id,
        ...(senderId ? { senderId } : {}),
        excerpt: estrattoRisposta(message),
      });
      setFocusSignal(count => count + 1);
    },
    [effectiveOwnId, onSetReply],
  );

  const handleCancelReply = useCallback(
    () => onSetReply(undefined),
    [onSetReply],
  );

  const handleReactFromMenu = useCallback(
    (messageId: string, emoji: string | null) => onReact(messageId, emoji),
    [onReact],
  );

  const handleToggleReactionPill = useCallback(
    (messageId: string, emoji: string) => {
      const target = messageLookupRef.current.byId.get(messageId);
      const currentOwnEmoji = effectiveOwnId
        ? target?.reazioni?.[effectiveOwnId]
        : undefined;
      if (currentOwnEmoji === emoji) {
        onReact(messageId, null);
      } else {
        registraEmojiReazione(emoji);
        onReact(messageId, emoji);
      }
    },
    [effectiveOwnId, onReact],
  );

  const handleJumpToMessage = useCallback(
    (messageId: string) => {
      jumpToMessage(messageId);
    },
    [jumpToMessage],
  );

  const handleJumpUnreadReaction = useCallback(() => {
    jumpToNextUnreadReaction(group.reazioniNonLette ?? [], onVisitReaction);
  }, [group.reazioniNonLette, jumpToNextUnreadReaction, onVisitReaction]);

  const resolveReactionAuthorName = useCallback(
    (tacitusId: TacitusId): string => {
      if (effectiveOwnId && tacitusId === effectiveOwnId) return 'Tu';
      const fallbackNickname =
        group.membri[tacitusId]?.nickname ??
        messageLookup.senderNicknameById.get(tacitusId) ??
        'Membro';
      return resolveContactDisplayName(tacitusId, fallbackNickname, contatti);
    },
    [contatti, effectiveOwnId, group.membri, messageLookup],
  );

  const {
    cancelPendingRestore,
    jumpToBottom,
    newMessagesCount,
    showScrollToBottom,
  } = useSmartConversationScroll({
    messagesRef,
    messages: group.messaggi,
    scopeKey: group.groupId,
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

  const handleJumpFromSettings = useCallback(
    (messageId: string) => {
      setSettingsOpen(false);
      cancelPendingRestore();
      jumpToMessage(messageId);
    },
    [cancelPendingRestore, jumpToMessage],
  );

  const focusedMessage = activeTarget
    ? messageLookup.byId.get(activeTarget.messageId)
    : undefined;
  const focusedOwnReaction =
    effectiveOwnId && focusedMessage?.reazioni
      ? focusedMessage.reazioni[effectiveOwnId]
      : undefined;
  const focusedSenderLabel =
    focusedMessage && focusedMessage.direzione === 'ricevuto'
      ? resolveGroupSenderName(
          focusedMessage,
          group.membri,
          contatti,
          effectiveOwnId,
          ownNickname,
        )
      : undefined;
  const focusedReplyQuote = focusedMessage?.rispostaA
    ? {
        replyTo: focusedMessage.rispostaA,
        authorName: resolveGroupReplyQuoteAuthor(
          focusedMessage.rispostaA,
          messageLookup,
          group.membri,
          contatti,
          effectiveOwnId,
        ),
      }
    : undefined;
  const focusedAlbumImages = focusedMessage?.album
    ? albums[focusedMessage.album.id]
    : undefined;
  const replyAuthor = useMemo(
    () =>
      group.rispostaInCorso
        ? resolveGroupReplyBannerAuthor(
            group.rispostaInCorso,
            messageLookup,
            group.membri,
            contatti,
            effectiveOwnId,
          )
        : undefined,
    [
      contatti,
      effectiveOwnId,
      group.membri,
      group.rispostaInCorso,
      messageLookup,
    ],
  );
  const unreadReactionCount = group.reazioniNonLette?.length ?? 0;

  return (
    <>
      <div
        className="conversation-title"
        data-field={contactField(group.groupId)}>
        <Button
          variant="ghost"
          className="back icon-button"
          onClick={onBack}
          aria-label="Torna alle conversazioni">
          <ArrowLeft size={22} aria-hidden="true" />
        </Button>
        <span className="avatar" aria-hidden="true">
          <Users size={20} />
        </span>
        <div className="conversation-heading">
          <h2 className="group-title-heading">
            <button
              type="button"
              className="group-title-trigger"
              onClick={openSettings}
              title="Impostazioni del gruppo">
              {group.nome}
            </button>
          </h2>
          <small className={`contact-state ${stateClass}`}>{subtitle}</small>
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
        <Button
          type="button"
          variant="ghost"
          className="contact-settings-trigger icon-button"
          onClick={openSettings}
          aria-label="Impostazioni del gruppo"
          title={`Opzioni di ${group.nome}`}>
          <Ellipsis size={22} aria-hidden="true" />
        </Button>
        {settingsOpen && (
          <Suspense fallback={null}>
            <GroupSettingsDialog
              key={group.groupId}
              group={group}
              presences={presences}
              isCreator={isCreator}
              open={settingsOpen}
              onOpenChange={setSettingsOpen}
              onJumpToMessage={handleJumpFromSettings}
            />
          </Suspense>
        )}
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
          {group.messaggi.length === 0 && (
            <p className="empty">La conversazione è vuota.</p>
          )}
          {hasOlder && (
            <div className="history-window-control">
              <Button type="button" variant="ghost" onClick={loadOlder}>
                Carica messaggi precedenti
              </Button>
            </div>
          )}
          <GroupMessageHistory
            groupId={group.groupId}
            messages={visibleMessages}
            messageLookup={messageLookup}
            previousBoundaryMessage={previousBoundaryMessage}
            nextBoundaryMessage={nextBoundaryMessage}
            members={group.membri}
            contatti={contatti}
            ownId={effectiveOwnId}
            mentionNicknames={mentionNicknames}
            selfNickname={ownNickname}
            highlightedMessageId={highlightedMessageId}
            rangesByMessageId={rangesByMessageId}
            reactionsDisabled={composerDisabled}
            resolveReactionAuthorName={resolveReactionAuthorName}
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
        senderLabel={focusedSenderLabel}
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
        {group.stato === 'rimosso' && (
          <p role="status" className="group-readonly-banner">
            Sei stato rimosso dal gruppo: puoi solo leggere i messaggi.
          </p>
        )}
        {group.stato === 'eliminato' && (
          <p role="status" className="group-readonly-banner">
            Il gruppo è stato eliminato: puoi solo leggere i messaggi.
          </p>
        )}
        <GroupConversationComposer
          key={group.groupId}
          groupId={group.groupId}
          placeholder={composerPlaceholder}
          disabled={composerDisabled}
          photosDisabled={photosDisabled}
          photosDisabledTitle={photosDisabledTitle}
          theme={theme}
          replyTo={group.rispostaInCorso}
          replyAuthor={replyAuthor}
          mentionCandidates={mentionCandidates}
          onCancelReply={handleCancelReply}
          onFocusInput={handleComposerFocus}
          focusSignal={focusSignal}
          onChange={onDraftChange}
          onSend={onSend}
        />
      </div>
    </>
  );
};

const GroupConversation = () => {
  const {
    aggiornaBozzaGruppo,
    gruppoAttivo,
    impostaRispostaGruppo,
    inviaMessaggioGruppo,
    reagisciGruppo,
    selezionaGruppo,
    visitaReazioneGruppo,
  } = useGruppi();

  const activeGroupId = gruppoAttivo?.gruppo.groupId;
  const closeGroup = useCallback(
    () => selezionaGruppo(undefined),
    [selezionaGruppo],
  );
  const updateDraft = useCallback(
    (bozza: string) => {
      if (activeGroupId) aggiornaBozzaGruppo(activeGroupId, bozza);
    },
    [activeGroupId, aggiornaBozzaGruppo],
  );
  const sendMessage = useCallback(() => {
    if (activeGroupId) inviaMessaggioGruppo(activeGroupId);
  }, [activeGroupId, inviaMessaggioGruppo]);
  const setReply = useCallback(
    (rispostaA?: RiferimentoRisposta) => {
      if (activeGroupId) impostaRispostaGruppo(activeGroupId, rispostaA);
    },
    [activeGroupId, impostaRispostaGruppo],
  );
  const reactToMessage = useCallback(
    (targetMessageId: string, emoji: string | null) => {
      if (activeGroupId) reagisciGruppo(activeGroupId, targetMessageId, emoji);
    },
    [activeGroupId, reagisciGruppo],
  );
  const visitReaction = useCallback(
    (messageId: string) => {
      if (activeGroupId) visitaReazioneGruppo(activeGroupId, messageId);
    },
    [activeGroupId, visitaReazioneGruppo],
  );

  return (
    <section className="conversation">
      {gruppoAttivo ? (
        <GroupConversationContent
          key={gruppoAttivo.gruppo.groupId}
          group={gruppoAttivo.gruppo}
          presences={gruppoAttivo.presenze}
          onlineCount={gruppoAttivo.onlineCount}
          ready={gruppoAttivo.pronto}
          isCreator={gruppoAttivo.sonoCreatore}
          onBack={closeGroup}
          onDraftChange={updateDraft}
          onSend={sendMessage}
          onSetReply={setReply}
          onReact={reactToMessage}
          onVisitReaction={visitReaction}
        />
      ) : (
        <p className="empty">Scegli una conversazione.</p>
      )}
    </section>
  );
};

export default GroupConversation;

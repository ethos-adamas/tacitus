import { lazy, memo, Suspense, useCallback, useMemo } from 'react';
import { Ellipsis, PenLine } from 'lucide-react';
import { useConversazioneAttiva } from '../../application/hooks/useConversazioneAttiva';
import { useRelazioni } from '../../application/hooks/useRelazioni';
import { useScambioMessaggi } from '../../application/hooks/useScambioMessaggi';
import { useSessioniSicure } from '../../application/hooks/useSessioniSicure';
import { erroreMostrato } from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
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
import {
  haNicknameLocale,
  nomeVisualizzatoContatto,
  type Contatto,
  type PresenzaContatto,
  type Relazione,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import { contactField } from '../contacts/contactField';
import { contactStatusLabel } from '../contacts/statusLabels';
import { Button } from '../kit/Button';
import ConversationShell from './ConversationShell';
import MessageBubbleRow from './MessageBubbleRow';
import MessageComposer from './MessageComposer';
import { useConversationTimeline } from './useConversationTimeline';

const ContactSettingsDialog = lazy(
  () => import('../contacts/ContactSettingsDialog'),
);

const resolveReplyQuoteAuthor = (
  replyTo: RiferimentoRisposta,
  contact: Contatto,
  ownId: TacitusId | undefined,
  messagesById: ReadonlyMap<string, Messaggio>,
): string => {
  const contactDisplayName = nomeVisualizzatoContatto(contact);
  if (replyTo.senderId === contact.tacitusId) return contactDisplayName;
  if (ownId && replyTo.senderId === ownId) return 'Tu';
  const target = messagesById.get(replyTo.messageId);
  if (target?.direzione === 'ricevuto') return contactDisplayName;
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
  return quoteAuthor === 'Tu'
    ? 'te stesso'
    : quoteAuthor === 'Contatto'
      ? 'contatto'
      : quoteAuthor;
};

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
  onBack,
  presence,
  relationship,
}: ConversationContentProps) => {
  const connection = useSelector(state => state.connessioneRelay);
  const theme = useSelector(state => state.tema.effettivo);
  const ownId = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : undefined,
  );
  const secureSession = useSessioniSicure(contact.tacitusId);
  const contactState = useSelector(state =>
    selectStatoContatto(state, contact.tacitusId),
  );
  const contactOnline = presence === 'online';
  const canSendText = relationship.stato === 'attiva';
  const composerPlaceholder = canSendText
    ? 'Scrivi un messaggio…'
    : 'Riattiva il contatto per scrivere';
  const photosDisabled =
    connection !== 'online' ||
    !canSendText ||
    secureSession !== 'pronta' ||
    !contactOnline;
  const photosDisabledTitle =
    canSendText && !contactOnline
      ? 'Le foto possono essere inviate quando il contatto è online'
      : undefined;
  const status = contactStatusLabel(contactState);

  const dispatch = useDispatch();
  const { riattiva } = useRelazioni();
  const { aggiornaBozza, impostaRisposta, invia, reagisci, visitaReazione } =
    useScambioMessaggi(contact.tacitusId);
  const displayName = nomeVisualizzatoContatto(contact);
  const isRenamed = haNicknameLocale(contact);

  const timeline = useConversationTimeline({
    scopeId: contact.tacitusId,
    kind: 'contatto',
    title: displayName,
    messages: conversation.messaggi,
    ownId,
    contextDisabled: !canSendText,
    onReact: reagisci,
  });

  const reactivate = useCallback(() => {
    void riattiva(contact.tacitusId).catch(reason => {
      dispatch(
        erroreMostrato(
          reason instanceof Error
            ? reason.message
            : 'Riattivazione contatto non riuscita.',
        ),
      );
    });
  }, [contact.tacitusId, dispatch, riattiva]);

  const handleReplyFromMenu = useCallback(
    (message: Messaggio | MessaggioGruppo) => {
      const senderId =
        message.direzione === 'ricevuto' ? contact.tacitusId : ownId;
      impostaRisposta({
        messageId: message.id,
        ...(senderId ? { senderId } : {}),
        excerpt: estrattoRisposta(message),
      });
      timeline.bumpComposerFocus();
    },
    [contact.tacitusId, impostaRisposta, ownId, timeline],
  );

  const handleCancelReply = useCallback(
    () => impostaRisposta(undefined),
    [impostaRisposta],
  );

  const handleJumpUnreadReaction = useCallback(() => {
    timeline.jumpToNextUnreadReaction(
      conversation.reazioniNonLette ?? [],
      visitaReazione,
    );
  }, [conversation.reazioniNonLette, timeline, visitaReazione]);

  const focusedReplyQuote = timeline.focusedMessage?.rispostaA
    ? {
        replyTo: timeline.focusedMessage.rispostaA,
        authorName: resolveReplyQuoteAuthor(
          timeline.focusedMessage.rispostaA,
          contact,
          ownId,
          timeline.messagesById,
        ),
      }
    : undefined;
  const replyAuthor = useMemo(
    () =>
      conversation.rispostaInCorso
        ? resolveReplyBannerAuthor(
            conversation.rispostaInCorso,
            contact,
            ownId,
            timeline.messagesById,
          )
        : undefined,
    [contact, conversation.rispostaInCorso, ownId, timeline.messagesById],
  );

  return (
    <ConversationShell
      headerField={contactField(contact.tacitusId)}
      onBack={onBack}
      avatar={Array.from(displayName)[0]?.toUpperCase() ?? '?'}
      titleTrigger={
        <button
          type="button"
          className="group-title-trigger"
          onClick={timeline.openSettings}
          title={
            isRenamed
              ? `Impostazioni di ${displayName} (nickname originale: ${contact.nickname})`
              : 'Impostazioni del contatto'
          }>
          <span className="conversation-title-name">{displayName}</span>
          {isRenamed && (
            <PenLine
              size={14}
              className="contact-renamed-icon"
              aria-hidden="true"
            />
          )}
        </button>
      }
      subtitle={
        <small className={`contact-state ${contactState}`}>
          <span className="contact-state-label">{status}</span>
          {isRenamed && (
            <span className="contact-original-hint">
              {' · '}originale: {contact.nickname}
            </span>
          )}
        </small>
      }
      headerExtraActions={
        relationship.stato === 'da-riattivare' && !contactIntentPending ? (
          <Button disabled={connection !== 'online'} onClick={reactivate}>
            Riattiva
          </Button>
        ) : undefined
      }
      settingsTrigger={
        <Button
          type="button"
          variant="ghost"
          className="contact-settings-trigger icon-button"
          onClick={timeline.openSettings}
          aria-label="Impostazioni del contatto"
          title={`Opzioni di ${displayName}`}>
          <Ellipsis size={22} aria-hidden="true" />
        </Button>
      }
      settingsDialog={
        timeline.settingsOpen ? (
          <Suspense fallback={null}>
            <ContactSettingsDialog
              key={contact.tacitusId}
              tacitusId={contact.tacitusId}
              nickname={contact.nickname}
              open={timeline.settingsOpen}
              onOpenChange={timeline.setSettingsOpen}
              onJumpToMessage={timeline.handleJumpFromSettings}
              trigger={null}
            />
          </Suspense>
        ) : undefined
      }
      emptyText="La conversazione è vuota."
      isEmpty={conversation.messaggi.length === 0}
      timeline={timeline}
      unreadReactionCount={conversation.reazioniNonLette?.length ?? 0}
      onJumpUnreadReaction={handleJumpUnreadReaction}
      history={timeline.visibleMessages.map((message, index) => {
        const next =
          timeline.visibleMessages[index + 1] ?? timeline.nextBoundaryMessage;
        return (
          <MessageBubbleRow
            key={message.id}
            message={message}
            scopeId={contact.tacitusId}
            ownId={ownId}
            defaultReplyAuthor="Contatto"
            replyAuthor={
              message.rispostaA
                ? resolveReplyQuoteAuthor(
                    message.rispostaA,
                    contact,
                    ownId,
                    timeline.messagesById,
                  )
                : undefined
            }
            showTimestamp={next?.direzione !== message.direzione}
            highlighted={timeline.highlightedMessageId === message.id}
            highlightRanges={timeline.rangesByMessageId?.get(message.id)}
            reactionsDisabled={!canSendText}
            handlers={timeline.bubbleHandlers}
          />
        );
      })}
      contextMenu={{
        message: timeline.focusedMessage,
        replyQuote: focusedReplyQuote,
        albumImages: timeline.focusedAlbumImages,
        ownReaction: timeline.focusedOwnReaction,
        theme,
        onReact: reagisci,
        onReply: handleReplyFromMenu,
      }}
      composer={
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
          onFocusInput={timeline.handleComposerFocus}
          focusSignal={timeline.focusSignal}
          onChange={aggiornaBozza}
          onSend={invia}
        />
      }
    />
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
        <p className="empty">Scegli una conversazione.</p>
      )}
    </section>
  );
};

export default Conversation;

import { disposizioneMessaggio } from '../../domain/cronologia';
import { lazy, memo, Suspense, useCallback, useMemo, useState } from 'react';
import { Ellipsis, PenLine, Phone, Plus, QrCode, Video } from 'lucide-react';
import { useConversazioneAttiva } from '../../application/hooks/useConversazioneAttiva';
import { useRelazioni } from '../../application/hooks/useRelazioni';
import { useScambioMessaggi } from '../../application/hooks/useScambioMessaggi';
import { useSessioniSicure } from '../../application/hooks/useSessioniSicure';
import { erroreMostrato } from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import {
  selectBozzaConversazione,
  selectChiamateAltriDispositivi,
  selectStatoContatto,
  type ConversazioneAttivaView,
} from '../../application/store/selectors';
import type { MessaggioGruppo } from '../../domain/gruppi';
import {
  estrattoRisposta,
  MAX_MESSAGE_LENGTH,
  type Messaggio,
  type MessaggioFissato,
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
import type { RecordedVoiceClip } from '../../infrastructure/media/voiceRecorder';
import CallStage from '../calls/CallStage';
import SiblingCallBanner from '../calls/SiblingCallBanner';
import { useCallStageControls } from '../calls/useCallStageControls';
import { contactField } from '../contacts/contactField';
import { contactStatusLabel } from '../contacts/statusLabels';
import { ProfilePhoto } from '../identity/ProfilePhoto';
import { Button } from '../kit/Button';
import ConversationShell from './ConversationShell';
import MessageBubbleRow from './MessageBubbleRow';
import MessageComposer from './MessageComposer';
import { PendingVoiceRecordings } from './PendingVoiceRecordings';
import PinnedMessageBanner from './PinnedMessageBanner';
import { useConversationTimeline } from './useConversationTimeline';

const EMPTY_PINNED_MESSAGES: readonly MessaggioFissato[] = [];

const ContactSettingsDialog = lazy(
  () => import('../contacts/ContactSettingsDialog'),
);
const AddContactDialog = lazy(() => import('../contacts/AddContactDialog'));
const ShareIdentityDialog = lazy(
  () => import('../contacts/ShareIdentityDialog'),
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
  onSendVoice: (clip: RecordedVoiceClip) => Promise<void>;
  voiceDisabled: boolean;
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
    onSendVoice,
    photosDisabled,
    photosDisabledTitle,
    placeholder,
    replyAuthor,
    replyTo,
    tacitusId,
    theme,
    voiceDisabled,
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
        onSendVoice={onSendVoice}
        voiceDisabled={voiceDisabled}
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
  const ownNickname = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.nickname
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
    !canSendText ||
    (!relationship.offlineCapable &&
      (connection !== 'online' ||
        secureSession !== 'pronta' ||
        !contactOnline));
  const photosDisabledTitle =
    photosDisabled && canSendText && !contactOnline
      ? 'Le foto possono essere inviate quando il contatto è online'
      : undefined;
  const status = contactStatusLabel(contactState);

  const dispatch = useDispatch();
  const { riattiva } = useRelazioni();
  const {
    aggiornaBozza,
    fissaMessaggio,
    impostaRisposta,
    invia,
    inviaMessaggioVocale,
    reagisci,
    visitaReazione,
  } = useScambioMessaggi(contact.tacitusId);
  const {
    adattamentoVideoPartecipanti,
    aggiungiQuestoDispositivoAChiamata,
    availableDevices,
    avviaChiamataContatto,
    chiamataAttiva,
    getRemoteScreenStream,
    getRemoteStream,
    handleChangeParticipantVideoFit,
    handleChangeParticipantVolume,
    handleHangUp,
    handleRequestDevices,
    handleSelectAudioDevice,
    handleSelectVideoDevice,
    handleToggleExpand,
    handleToggleMute,
    handleToggleScreenShare,
    handleToggleVideo,
    localScreenStream,
    localStream,
    selectedAudioDeviceId,
    selectedVideoDeviceId,
    streamsVersion,
    supportsScreenShare,
    trasferisciChiamataSuQuestoDispositivo,
    volumiPartecipanti,
  } = useCallStageControls();
  const chiamateAltriDispositivi = useSelector(selectChiamateAltriDispositivi);
  const dispositivi = useSelector(state => state.dispositivi.dispositivi);
  const siblingCall = useMemo(
    () =>
      !chiamataAttiva
        ? Object.values(chiamateAltriDispositivi).find(
            item =>
              item.scopeKind === 'contatto' &&
              item.scopeId === contact.tacitusId,
          )
        : undefined,
    [chiamataAttiva, chiamateAltriDispositivi, contact.tacitusId],
  );
  const siblingDeviceName = useMemo(
    () =>
      siblingCall
        ? dispositivi.find(item => item.deviceId === siblingCall.ownerDeviceId)
            ?.label
        : undefined,
    [dispositivi, siblingCall],
  );
  const displayName = nomeVisualizzatoContatto(contact);
  const isRenamed = haNicknameLocale(contact);
  const headerField = contactField(contact.tacitusId);
  const callDisabledReason = (() => {
    if (chiamataAttiva) return 'Hai già una chiamata attiva';
    if (siblingCall) return 'Chiamata già attiva su un altro dispositivo';
    if (connection !== 'online') return 'Sei offline';
    if (!contactOnline) return 'Il contatto deve essere online per chiamare';
    if (secureSession !== 'pronta') return 'Connessione protetta in corso…';
    return undefined;
  })();
  const callDisabled = callDisabledReason !== undefined;
  const isInThisContactCall =
    chiamataAttiva?.scopeKind === 'contatto' &&
    chiamataAttiva.scopeId === contact.tacitusId;
  const pinnedMessages = conversation.messaggiFissati ?? EMPTY_PINNED_MESSAGES;
  const pinnedMessageIds = useMemo(
    () => new Set(pinnedMessages.map(item => item.messageId)),
    [pinnedMessages],
  );
  const pinDisabled =
    !canSendText ||
    (secureSession !== 'pronta' && (!contactOnline || connection !== 'online'));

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

  const handleTogglePinFromMenu = useCallback(
    (message: Messaggio | MessaggioGruppo) => {
      fissaMessaggio(message.id, !pinnedMessageIds.has(message.id));
    },
    [fissaMessaggio, pinnedMessageIds],
  );

  const handleUnpinMessage = useCallback(
    (messageId: string) => {
      fissaMessaggio(messageId, false);
    },
    [fissaMessaggio],
  );

  const handleJumpToPinned = useCallback(
    (messageId: string) => {
      timeline.cancelPendingRestore();
      timeline.jumpToMessage(messageId);
    },
    [timeline],
  );

  const resolvePinnedAuthorName = useCallback(
    (message: Messaggio | MessaggioGruppo) =>
      message.direzione === 'inviato' ? 'Tu' : displayName,
    [displayName],
  );

  const handleStartAudioCall = useCallback(() => {
    void avviaChiamataContatto(contact.tacitusId, { video: false });
  }, [avviaChiamataContatto, contact.tacitusId]);

  const handleStartVideoCall = useCallback(() => {
    void avviaChiamataContatto(contact.tacitusId, { video: true });
  }, [avviaChiamataContatto, contact.tacitusId]);

  const handleTransferSiblingCall = useCallback(() => {
    if (!siblingCall) return;
    void trasferisciChiamataSuQuestoDispositivo(siblingCall.ownerDeviceId);
  }, [siblingCall, trasferisciChiamataSuQuestoDispositivo]);

  const handleJoinSiblingCallCompanion = useCallback(() => {
    if (!siblingCall) return;
    void aggiungiQuestoDispositivoAChiamata(siblingCall.ownerDeviceId);
  }, [aggiungiQuestoDispositivoAChiamata, siblingCall]);

  const resolveCallParticipantName = useCallback(
    (tacitusId: TacitusId) =>
      tacitusId === contact.tacitusId ? displayName : tacitusId,
    [contact.tacitusId, displayName],
  );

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
      headerField={headerField}
      onBack={onBack}
      avatar={<ProfilePhoto tacitusId={contact.tacitusId} name={displayName} />}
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
        relationship.stato === 'attiva' ? (
          <>
            <Button
              type="button"
              variant="ghost"
              className="chat-call-trigger icon-button"
              disabled={callDisabled}
              onClick={handleStartAudioCall}
              aria-label="Avvia chiamata vocale"
              title={callDisabledReason ?? 'Avvia chiamata vocale'}>
              <Phone size={20} aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="chat-call-trigger icon-button"
              disabled={callDisabled}
              onClick={handleStartVideoCall}
              aria-label="Avvia videochiamata"
              title={callDisabledReason ?? 'Avvia videochiamata'}>
              <Video size={20} aria-hidden="true" />
            </Button>
          </>
        ) : relationship.stato === 'da-riattivare' && !contactIntentPending ? (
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
      callStage={
        isInThisContactCall && chiamataAttiva ? (
          <CallStage
            Avatar={ProfilePhoto}
            chiamata={chiamataAttiva}
            titolo={displayName}
            localTacitusId={ownId ?? contact.tacitusId}
            localNome={ownNickname ?? 'Tu'}
            localStream={localStream}
            localScreenStream={localScreenStream}
            streamsVersion={streamsVersion}
            resolveParticipantName={resolveCallParticipantName}
            getRemoteStream={getRemoteStream}
            getRemoteScreenStream={getRemoteScreenStream}
            availableDevices={availableDevices}
            selectedAudioDeviceId={selectedAudioDeviceId}
            selectedVideoDeviceId={selectedVideoDeviceId}
            supportsScreenShare={supportsScreenShare}
            volumiPartecipanti={volumiPartecipanti}
            adattamentoVideoPartecipanti={adattamentoVideoPartecipanti}
            onToggleMute={handleToggleMute}
            onToggleVideo={handleToggleVideo}
            onToggleScreenShare={handleToggleScreenShare}
            onHangUp={handleHangUp}
            onToggleExpand={handleToggleExpand}
            onRequestDevices={handleRequestDevices}
            onSelectAudioDevice={handleSelectAudioDevice}
            onSelectVideoDevice={handleSelectVideoDevice}
            onChangeParticipantVolume={handleChangeParticipantVolume}
            onChangeParticipantVideoFit={handleChangeParticipantVideoFit}
          />
        ) : siblingCall && relationship.stato === 'attiva' ? (
          <SiblingCallBanner
            nomeDispositivo={siblingDeviceName}
            disabled={connection !== 'online' || secureSession !== 'pronta'}
            onTransfer={handleTransferSiblingCall}
            onJoinCompanion={handleJoinSiblingCallCompanion}
          />
        ) : undefined
      }
      pinnedBanner={
        pinnedMessages.length > 0 ? (
          <PinnedMessageBanner
            headerField={headerField}
            pinnedMessages={pinnedMessages}
            messagesById={timeline.messagesById}
            disabled={pinDisabled}
            onJumpToMessage={handleJumpToPinned}
            onUnpin={handleUnpinMessage}
            resolveAuthorName={resolvePinnedAuthorName}
          />
        ) : undefined
      }
      timeline={timeline}
      unreadReactionCount={conversation.reazioniNonLette?.length ?? 0}
      onJumpUnreadReaction={handleJumpUnreadReaction}
      history={timeline.visibleMessages.map((message, index) => {
        const prev =
          timeline.visibleMessages[index - 1] ??
          timeline.previousBoundaryMessage;
        const next =
          timeline.visibleMessages[index + 1] ?? timeline.nextBoundaryMessage;
        const layout = disposizioneMessaggio(
          prev,
          message,
          next,
          timeline.firstUnreadId,
        );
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
            {...layout}
            selected={timeline.actions.selected.has(message.id)}
            onSelect={
              timeline.actions.selected.size
                ? timeline.actions.toggle
                : undefined
            }
            pinned={pinnedMessageIds.has(message.id)}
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
        isPinned: timeline.focusedMessage
          ? pinnedMessageIds.has(timeline.focusedMessage.id)
          : false,
        pinDisabled,
        onTogglePin: handleTogglePinFromMenu,
      }}
      composerPrefix={<PendingVoiceRecordings scopeId={contact.tacitusId} />}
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
          onSendVoice={inviaMessaggioVocale}
          voiceDisabled={!canSendText}
        />
      }
    />
  );
};

const EmptyConversationPlaceholder = () => {
  const hasAnyChat = useSelector(
    state =>
      Object.keys(state.relazioni.contatti).length > 0 ||
      Object.keys(state.gruppi.perGruppo).length > 0,
  );
  const localIdentity = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita
      : undefined,
  );
  const [shareOpen, setShareOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);

  const openShare = useCallback(() => setShareOpen(true), []);
  const closeShare = useCallback(() => setShareOpen(false), []);
  const openAdd = useCallback(() => setAddOpen(true), []);
  const closeAdd = useCallback(() => setAddOpen(false), []);

  if (hasAnyChat) {
    return <p className="empty">Scegli una conversazione.</p>;
  }

  return (
    <div className="empty conversation-welcome">
      <p className="conversation-welcome-title">Inizia una conversazione</p>
      <p className="conversation-welcome-note">
        Condividi il tuo link o aggiungi un contatto per iniziare.
      </p>
      <div className="empty-quick-actions">
        {localIdentity && (
          <Button type="button" variant="primary" onClick={openShare}>
            <QrCode size={16} aria-hidden="true" />
            Condividi il mio link
          </Button>
        )}
        <Button type="button" onClick={openAdd}>
          <Plus size={16} aria-hidden="true" />
          Aggiungi contatto
        </Button>
      </div>
      {shareOpen && localIdentity && (
        <Suspense fallback={null}>
          <ShareIdentityDialog
            open={shareOpen}
            onClose={closeShare}
            nickname={localIdentity.nickname}
            tacitusId={localIdentity.tacitusId}
          />
        </Suspense>
      )}
      {addOpen && (
        <Suspense fallback={null}>
          <AddContactDialog open={addOpen} onClose={closeAdd} />
        </Suspense>
      )}
    </div>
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
        <EmptyConversationPlaceholder />
      )}
    </section>
  );
};

export default Conversation;

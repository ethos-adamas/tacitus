import type { SavePersonalAlbum } from '../../application/album/anteprimeAlbum';
import { NoteForm, SavedOrganizer, SavedNote, SavedSource } from './SavedNote';
import { disposizioneMessaggio } from '../../domain/cronologia';
import { memo, useCallback, useMemo } from 'react';
import { Bookmark, Ellipsis } from 'lucide-react';
import {
  useBozzaMessaggiSalvati,
  useMessaggiSalvati,
} from '../../application/hooks/useMessaggiSalvati';
import { useSelector } from '../../application/store/hooks';
import type { MessaggioGruppo } from '../../domain/gruppi';
import {
  estrattoRisposta,
  MAX_MESSAGE_LENGTH,
  type Messaggio,
  type MessaggioFissato,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import type { Tema } from '../../domain/preferenze';
import type { TacitusId } from '../../domain/tacitusId';
import type { RecordedVoiceClip } from '../../infrastructure/media/voiceRecorder';
import { contactField } from '../contacts/contactField';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';
import ChatMediaSection from './ChatMediaSection';
import ConversationShell from './ConversationShell';
import MessageBubbleRow from './MessageBubbleRow';
import MessageComposer from './MessageComposer';
import PinnedMessageBanner from './PinnedMessageBanner';
import { useConversationTimeline } from './useConversationTimeline';

const EMPTY_PINNED_MESSAGES: readonly MessaggioFissato[] = [];

type SavedConversationComposerProps = {
  ownId: TacitusId;
  theme: Tema;
  replyTo?: RiferimentoRisposta;
  focusSignal: number;
  onChange: (value: string) => void;
  onCancelReply: () => void;
  onFocusInput: () => void;
  onSendText: () => void;
  onSendPhotos: SavePersonalAlbum;
  onSendFile: ReturnType<typeof useMessaggiSalvati>['salvaFile'];
  onSendVoice: (clip: RecordedVoiceClip) => Promise<void>;
};

// Isolated draft subscriber: typing never re-renders SavedMessagesConversation or its history.
const SavedConversationComposer = memo(
  ({
    focusSignal,
    ownId,
    onCancelReply,
    onChange,
    onFocusInput,
    onSendFile,
    onSendPhotos,
    onSendText,
    onSendVoice,
    replyTo,
    theme,
  }: SavedConversationComposerProps) => {
    const draft = useBozzaMessaggiSalvati();
    return (
      <MessageComposer
        allowPhotos="direct"
        tacitusId={ownId}
        value={draft}
        maxLength={MAX_MESSAGE_LENGTH}
        placeholder="Scrivi una nota salvata…"
        disabled={false}

        theme={theme}
        replyTo={replyTo}
        replyAuthor="te stesso"
        focusSignal={focusSignal}
        onCancelReply={onCancelReply}
        onFocusInput={onFocusInput}
        onChange={onChange}
        onSend={onSendText}
        onSendVoice={onSendVoice}
        onDirectPhotos={onSendPhotos}
        onDirectFile={onSendFile}
      />
    );
  },
);

type SavedMessagesContentProps = {
  ownId: TacitusId;
  messages: readonly Messaggio[];
  pinnedMessages: readonly MessaggioFissato[];
  replyTo?: RiferimentoRisposta;
  onBack: () => void;
  onDraftChange: (bozza: string) => void;
  onSendText: () => void;
  onSendPhotos: SavePersonalAlbum;
  onSendFile: ReturnType<typeof useMessaggiSalvati>['salvaFile'];
  onSendVoice: (clip: RecordedVoiceClip) => Promise<void>;

  onSetReply: (rispostaA?: RiferimentoRisposta) => void;
  onReact: (messageId: string, emoji: string | null) => void;
  onTogglePin: (messageId: string, fissato: boolean) => void;
};

const SavedMessagesContent = ({
  messages,

  onBack,
  onDraftChange,
  onReact,
  onSendFile,
  onSendPhotos,
  onSendText,
  onSendVoice,
  onSetReply,
  onTogglePin,
  ownId,
  pinnedMessages,
  replyTo,
}: SavedMessagesContentProps) => {
  const theme = useSelector(state => state.tema.effettivo);
  const headerField = contactField(ownId);
  const pinnedMessageIds = useMemo(
    () => new Set(pinnedMessages.map(item => item.messageId)),
    [pinnedMessages],
  );

  const timeline = useConversationTimeline({
    scopeId: ownId,
    kind: 'salvati',
    title: 'Messaggi salvati',
    messages,
    ownId,
    contextDisabled: false,
    onReact,
  });

  const handleReplyFromMenu = useCallback(
    (message: Messaggio | MessaggioGruppo) => {
      onSetReply({
        messageId: message.id,
        senderId: ownId,
        excerpt: estrattoRisposta(message),
      });
      timeline.bumpComposerFocus();
    },
    [onSetReply, ownId, timeline],
  );

  const handleCancelReply = useCallback(
    () => onSetReply(undefined),
    [onSetReply],
  );

  const handleTogglePinFromMenu = useCallback(
    (message: Messaggio | MessaggioGruppo) => {
      onTogglePin(message.id, !pinnedMessageIds.has(message.id));
    },
    [onTogglePin, pinnedMessageIds],
  );

  const handleUnpinMessage = useCallback(
    (messageId: string) => {
      onTogglePin(messageId, false);
    },
    [onTogglePin],
  );

  const handleJumpToPinned = useCallback(
    (messageId: string) => {
      timeline.cancelPendingRestore();
      timeline.jumpToMessage(messageId);
    },
    [timeline],
  );

  const resolvePinnedAuthorName = useCallback(() => 'Tu', []);
  const { organizing, organize } = timeline.actions;
  const note = organizing && timeline.messagesById.get(organizing);
  const closeNote = () => organize(undefined);

  const focusedReplyQuote = timeline.focusedMessage?.rispostaA
    ? {
        replyTo: timeline.focusedMessage.rispostaA,
        authorName: 'Tu',
      }
    : undefined;

  return (
    <ConversationShell
      headerField={headerField}
      onBack={onBack}
      avatar={<Bookmark size={18} />}
      titleTrigger={
        <button
          type="button"
          className="group-title-trigger"
          onClick={timeline.openSettings}
          title="Dettagli Messaggi salvati">
          Messaggi salvati
        </button>
      }
      subtitle={
        <small className="conversation-subtitle">Appunti personali</small>
      }
      settingsTrigger={
        <Modal
          open={timeline.settingsOpen}
          onOpenChange={timeline.setSettingsOpen}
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
          {timeline.settingsOpen && (
            <>
              <p className="contact-settings-description">
                Spazio personale per appunti, link, foto e file.
              </p>
              <SavedOrganizer
                messages={messages}
                onJump={timeline.handleJumpFromSettings}
              />
              <ChatMediaSection
                scopeId={ownId}
                messages={messages}
                contactName="Tu"
                open={timeline.settingsOpen}
                onJumpToMessage={timeline.handleJumpFromSettings}
              />
            </>
          )}
        </Modal>
      }
      emptyText="Scrivi qui appunti, link, foto o file."
      settingsDialog={
        note && <NoteForm key={note.id} message={note} close={closeNote} />
      }
      isEmpty={messages.length === 0}
      pinnedBanner={
        pinnedMessages.length > 0 ? (
          <PinnedMessageBanner
            headerField={headerField}
            pinnedMessages={pinnedMessages}
            messagesById={timeline.messagesById}
            disabled={false}
            onJumpToMessage={handleJumpToPinned}
            onUnpin={handleUnpinMessage}
            resolveAuthorName={resolvePinnedAuthorName}
          />
        ) : undefined
      }
      timeline={timeline}
      history={timeline.visibleMessages.map((message, index) => {
        const prev =
          timeline.visibleMessages[index - 1] ??
          timeline.previousBoundaryMessage;
        const next =
          timeline.visibleMessages[index + 1] ?? timeline.nextBoundaryMessage;
        const layout = disposizioneMessaggio(
          prev,
          message,
          next?.origine?.scopeId === message.origine?.scopeId
            ? next
            : undefined,
          timeline.firstUnreadId,
        );
        return (
          <MessageBubbleRow
            key={message.id}
            message={message}
            savedSource={
              message.origine && <SavedSource origin={message.origine} />
            }
            note={<SavedNote message={message} onOrganize={organize} />}
            scopeId={ownId}
            ownId={ownId}
            defaultReplyAuthor="Tu"
            replyAuthor={message.rispostaA ? 'Tu' : undefined}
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
            reactionsDisabled={false}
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
        onReact,
        onReply: handleReplyFromMenu,
        isPinned: timeline.focusedMessage
          ? pinnedMessageIds.has(timeline.focusedMessage.id)
          : false,
        pinDisabled: false,
        onTogglePin: handleTogglePinFromMenu,
      }}
      composer={
        <SavedConversationComposer
          ownId={ownId}
          theme={theme}
          replyTo={replyTo}
          focusSignal={timeline.focusSignal}
          onChange={onDraftChange}
          onCancelReply={handleCancelReply}
          onFocusInput={timeline.handleComposerFocus}
          onSendText={onSendText}
          onSendPhotos={onSendPhotos}
          onSendFile={onSendFile}
          onSendVoice={onSendVoice}
        />
      }
    />
  );
};

const SavedMessagesConversation = () => {
  const {
    aggiornaBozza,
    aggiungiMessaggioVocale,
    chiudi,
    fissaMessaggio,
    impostaRisposta,
    inviaTesto,
    messaggi,
    messaggiFissati,
    ownId,
    reagisci,
    rispostaInCorso,
    salvaFile,
    salvaFoto,
  } = useMessaggiSalvati();

  if (!ownId) return null;

  return (
    <section className="conversation">
      <SavedMessagesContent
        key={ownId}
        ownId={ownId}
        messages={messaggi}
        pinnedMessages={messaggiFissati ?? EMPTY_PINNED_MESSAGES}
        replyTo={rispostaInCorso}
        onBack={chiudi}
        onDraftChange={aggiornaBozza}
        onSendText={inviaTesto}
        onSendPhotos={salvaFoto}
        onSendFile={salvaFile}
        onSendVoice={aggiungiMessaggioVocale}

        onSetReply={impostaRisposta}
        onReact={reagisci}
        onTogglePin={fissaMessaggio}
      />
    </section>
  );
};

export default SavedMessagesConversation;

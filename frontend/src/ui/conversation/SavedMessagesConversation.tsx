import { memo, useCallback } from 'react';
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
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import type { Tema } from '../../domain/preferenze';
import type { TacitusId } from '../../domain/tacitusId';
import { contactField } from '../contacts/contactField';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';
import ChatMediaSection from './ChatMediaSection';
import ConversationShell from './ConversationShell';
import MessageBubbleRow from './MessageBubbleRow';
import MessageComposer from './MessageComposer';
import { useConversationTimeline } from './useConversationTimeline';

type SavedConversationComposerProps = {
  theme: Tema;
  replyTo?: RiferimentoRisposta;
  focusSignal: number;
  onChange: (value: string) => void;
  onCancelReply: () => void;
  onFocusInput: () => void;
  onSendText: () => void;
  onSendPhotos: (files: File[]) => void;
  onSendFile: (file: File) => void;
  onAttachmentError: (reason: unknown) => void;
};

// Isolated draft subscriber: typing never re-renders SavedMessagesConversation or its history.
const SavedConversationComposer = memo(
  ({
    focusSignal,
    onAttachmentError,
    onCancelReply,
    onChange,
    onFocusInput,
    onSendFile,
    onSendPhotos,
    onSendText,
    replyTo,
    theme,
  }: SavedConversationComposerProps) => {
    const draft = useBozzaMessaggiSalvati();
    return (
      <MessageComposer
        allowPhotos="direct"
        value={draft}
        maxLength={MAX_MESSAGE_LENGTH}
        placeholder="Scrivi una nota salvata…"
        disabled={false}
        photoTitle="Salva foto"
        fileTitle="Salva file"
        theme={theme}
        replyTo={replyTo}
        replyAuthor="te stesso"
        focusSignal={focusSignal}
        onCancelReply={onCancelReply}
        onFocusInput={onFocusInput}
        onChange={onChange}
        onSend={onSendText}
        onDirectPhotos={onSendPhotos}
        onDirectFile={onSendFile}
        onDirectAttachmentError={onAttachmentError}
      />
    );
  },
);

type SavedMessagesContentProps = {
  ownId: TacitusId;
  messages: readonly Messaggio[];
  replyTo?: RiferimentoRisposta;
  onBack: () => void;
  onDraftChange: (bozza: string) => void;
  onSendText: () => void;
  onSendPhotos: (files: File[]) => void;
  onSendFile: (file: File) => void;
  onAttachmentError: (reason: unknown) => void;
  onSetReply: (rispostaA?: RiferimentoRisposta) => void;
  onReact: (messageId: string, emoji: string | null) => void;
};

const SavedMessagesContent = ({
  messages,
  onAttachmentError,
  onBack,
  onDraftChange,
  onReact,
  onSendFile,
  onSendPhotos,
  onSendText,
  onSetReply,
  ownId,
  replyTo,
}: SavedMessagesContentProps) => {
  const theme = useSelector(state => state.tema.effettivo);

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

  const focusedReplyQuote = timeline.focusedMessage?.rispostaA
    ? {
        replyTo: timeline.focusedMessage.rispostaA,
        authorName: 'Tu',
      }
    : undefined;

  return (
    <ConversationShell
      headerField={contactField(ownId)}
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
      isEmpty={messages.length === 0}
      timeline={timeline}
      history={timeline.visibleMessages.map((message, index) => {
        const next =
          timeline.visibleMessages[index + 1] ?? timeline.nextBoundaryMessage;
        return (
          <MessageBubbleRow
            key={message.id}
            message={message}
            scopeId={ownId}
            ownId={ownId}
            defaultReplyAuthor="Tu"
            replyAuthor={message.rispostaA ? 'Tu' : undefined}
            showTimestamp={next?.direzione !== message.direzione}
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
      }}
      composer={
        <SavedConversationComposer
          theme={theme}
          replyTo={replyTo}
          focusSignal={timeline.focusSignal}
          onChange={onDraftChange}
          onCancelReply={handleCancelReply}
          onFocusInput={timeline.handleComposerFocus}
          onSendText={onSendText}
          onSendPhotos={onSendPhotos}
          onSendFile={onSendFile}
          onAttachmentError={onAttachmentError}
        />
      }
    />
  );
};

const SavedMessagesConversation = () => {
  const {
    aggiornaBozza,
    chiudi,
    impostaRisposta,
    inviaTesto,
    messaggi,
    ownId,
    reagisci,
    rispostaInCorso,
    salvaFile,
    salvaFoto,
    segnalaErroreAllegato,
  } = useMessaggiSalvati();

  if (!ownId) return null;

  return (
    <section className="conversation">
      <SavedMessagesContent
        key={ownId}
        ownId={ownId}
        messages={messaggi}
        replyTo={rispostaInCorso}
        onBack={chiudi}
        onDraftChange={aggiornaBozza}
        onSendText={inviaTesto}
        onSendPhotos={salvaFoto}
        onSendFile={salvaFile}
        onAttachmentError={segnalaErroreAllegato}
        onSetReply={impostaRisposta}
        onReact={reagisci}
      />
    </section>
  );
};

export default SavedMessagesConversation;

import type { ReactNode } from 'react';
import { memo } from 'react';
import { CheckCircle2, Circle, PenLine, Pin } from 'lucide-react';
import { loadAndDecryptVoiceMessage } from '../../application/media/voiceMessaging';
import type { GroupId, MessaggioGruppo } from '../../domain/gruppi';
import type { Messaggio, MessaggioVocale } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import type { SearchMatchRange } from '../../infrastructure/search/messageSearchIndex';
import { AlbumGallery } from './Album';
import { PollBubble } from './PollBubble';
import { FileAttachmentCard } from './FileAttachment';
import { formatMessageTime } from './formatMessageTime';
import HighlightedText from './HighlightedText';
import MessageReactions from './MessageReactions';
import ReplyQuote from './ReplyQuote';
import { SharedContactCard } from './SharedContactCard';
import type { MessageBubbleHandlers } from './useConversationTimeline';
import { VoiceMessagePlayer } from './VoiceMessagePlayer';

const loadVoiceAudioBytes = (
  vocale: MessaggioVocale,
  scopeId?: string,
): Promise<Uint8Array> =>
  loadAndDecryptVoiceMessage(leggiIdentitaLocale(), vocale, { scopeId });

// Inline spans follow each line's actual width while keeping the bubble intact.
const MessageText = ({ children }: { children: ReactNode }) => (
  <p>
    <span className="message-text">
      <span className="message-ink">{children}</span>
    </span>
  </p>
);

export type MessageBubbleRowProps = {
  message: Messaggio | MessaggioGruppo;
  scopeId: TacitusId | GroupId;
  ownId?: TacitusId;
  senderName?: string;
  senderField?: number;
  senderOriginalNickname?: string;
  replyAuthor?: string;
  defaultReplyAuthor: string;
  showTimestamp: boolean;
  dayLabel?: string;
  firstUnread?: boolean;
  savedSource?: ReactNode;
  note?: ReactNode;
  selected?: boolean;
  onSelect?: (messageId: string) => void;
  pinned?: boolean;
  highlighted: boolean;
  highlightRanges?: readonly SearchMatchRange[];
  mentionNicknames?: ReadonlySet<string>;
  selfNickname?: string;
  reactionsDisabled: boolean;
  resolveReactionAuthorName?: (tacitusId: TacitusId) => string;
  handlers: MessageBubbleHandlers;
};

// Memoized: keystrokes and newly appended messages must not re-render existing rows.
export const MessageBubbleRow = memo(
  ({
    dayLabel,
    firstUnread,
    savedSource,
    note,
    selected,
    onSelect,
    defaultReplyAuthor,
    handlers,
    highlighted,
    highlightRanges,
    mentionNicknames,
    message,
    ownId,
    pinned = false,
    reactionsDisabled,
    replyAuthor,
    resolveReactionAuthorName,
    scopeId,
    selfNickname,
    senderField,
    senderName,
    senderOriginalNickname,
    showTimestamp,
  }: MessageBubbleRowProps) => {
    const handleSelect = () => onSelect?.(message.id);
    const side = savedSource
      ? 'incoming saved-origin'
      : message.direzione === 'ricevuto'
        ? 'incoming'
        : 'outgoing';
    return (
      <>
        {dayLabel && <div className="conversation-day">{dayLabel}</div>}
        {firstUnread && (
          <div
            className="conversation-unread"
            role="separator"
            aria-label="Messaggi non letti">
            Messaggi non letti
          </div>
        )}
        <article
          data-private={scopeId}
          data-message-id={message.id}
          className={`message ${selected ? 'message-selected ' : ''}${side}${highlighted ? ' message-highlighted' : ''}`}
          onContextMenu={handlers.onContextMenu}
          onDoubleClick={handlers.onDoubleClick}
          onPointerDown={handlers.onPointerDown}
          onPointerMove={handlers.onPointerMove}
          onPointerUp={handlers.onPointerUp}
          onPointerCancel={handlers.onPointerCancel}>
          {onSelect && (
            <button
              className="message-selection"
              type="button"
              aria-label="Seleziona messaggio"
              aria-pressed={selected}
              onClick={handleSelect}>
              {selected ? <CheckCircle2 size={20} /> : <Circle size={20} />}
            </button>
          )}
          <div className="message-content">
            {savedSource}
            {senderName !== undefined && (
              <span
                className="group-message-sender"
                data-field={senderField}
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
                authorName={replyAuthor ?? defaultReplyAuthor}
                onJump={handlers.onJumpToMessage}
              />
            )}
            {message.sondaggio && 'mittenteId' in message ? (
              <PollBubble
                message={message}
                groupId={scopeId as GroupId}
                ownId={ownId}
                disabled={reactionsDisabled}
                resolveVoterName={resolveReactionAuthorName}
              />
            ) : message.album ? (
              <AlbumGallery
                key={`${scopeId}-${message.album.id}`}
                tacitusId={scopeId}
                id={message.album.id}
                onLoaded={handlers.onAlbumLoaded}
                onOpen={handlers.onOpenPhoto}
              />
            ) : message.file ? (
              <FileAttachmentCard
                scopeId={scopeId}
                messageId={message.id}
                group={'mittenteId' in message}
                file={message.file}
              />
            ) : message.contattoCondiviso ? (
              <SharedContactCard contatto={message.contattoCondiviso} />
            ) : message.vocale ? (
              <VoiceMessagePlayer
                scopeId={scopeId}
                messageId={message.id}
                group={'mittenteId' in message}
                unheard={
                  message.direzione === 'ricevuto' && !message.vocaleAscoltato
                }
                vocale={message.vocale}
                direction={message.direzione}
                loadAudioBytes={loadVoiceAudioBytes}
              />
            ) : (
              <MessageText>
                <HighlightedText
                  formatted
                  text={message.testo}
                  ranges={highlightRanges}
                  mentionNicknames={mentionNicknames}
                  selfNickname={selfNickname}
                />
              </MessageText>
            )}
            {(message.album || message.file) && message.testo && (
              <MessageText>
                <HighlightedText
                  formatted
                  text={message.testo}
                  ranges={highlightRanges}
                />
              </MessageText>
            )}
            {note}
            <MessageReactions
              messageId={message.id}
              reactions={message.reazioni}
              ownId={ownId}
              disabled={reactionsDisabled}
              resolveAuthorName={resolveReactionAuthorName}
              onToggle={handlers.onToggleReaction}
            />
          </div>
          {(showTimestamp || pinned || message.modificatoIl !== undefined) && (
            <div className="message-meta">
              {message.modificatoIl !== undefined && <span>modificato</span>}
              {pinned && (
                <Pin
                  size={11}
                  className="message-pin-indicator"
                  aria-label="Messaggio fissato"
                />
              )}
              {showTimestamp && (
                <time dateTime={new Date(message.creatoIl).toISOString()}>
                  {formatMessageTime(message.creatoIl)}
                </time>
              )}
            </div>
          )}
        </article>
      </>
    );
  },
);

export default MessageBubbleRow;

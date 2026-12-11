import { memo } from 'react';
import { PenLine } from 'lucide-react';
import type { GroupId, MessaggioGruppo } from '../../domain/gruppi';
import type { Messaggio } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import type { SearchMatchRange } from '../../infrastructure/search/messageSearchIndex';
import { AlbumGallery } from './Album';
import { FileAttachmentCard } from './FileAttachment';
import { formatMessageTime } from './formatMessageTime';
import HighlightedText from './HighlightedText';
import MessageReactions from './MessageReactions';
import ReplyQuote from './ReplyQuote';
import { SharedContactCard } from './SharedContactCard';
import type { MessageBubbleHandlers } from './useConversationTimeline';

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
    defaultReplyAuthor,
    handlers,
    highlighted,
    highlightRanges,
    mentionNicknames,
    message,
    ownId,
    reactionsDisabled,
    replyAuthor,
    resolveReactionAuthorName,
    scopeId,
    selfNickname,
    senderField,
    senderName,
    senderOriginalNickname,
    showTimestamp,
  }: MessageBubbleRowProps) => (
    <article
      data-message-id={message.id}
      className={`message ${message.direzione === 'ricevuto' ? 'incoming' : 'outgoing'}${highlighted ? ' message-highlighted' : ''}`}
      onContextMenu={handlers.onContextMenu}
      onPointerDown={handlers.onPointerDown}
      onPointerMove={handlers.onPointerMove}
      onPointerUp={handlers.onPointerUp}
      onPointerCancel={handlers.onPointerCancel}>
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
      {message.album ? (
        <AlbumGallery
          key={`${scopeId}-${message.album.id}`}
          tacitusId={scopeId}
          id={message.album.id}
          onLoaded={handlers.onAlbumLoaded}
          onOpen={handlers.onOpenPhoto}
        />
      ) : message.file ? (
        <FileAttachmentCard scopeId={scopeId} file={message.file} />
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
          {formatMessageTime(message.creatoIl)}
        </time>
      )}
      <MessageReactions
        messageId={message.id}
        reactions={message.reazioni}
        ownId={ownId}
        disabled={reactionsDisabled}
        resolveAuthorName={resolveReactionAuthorName}
        onToggle={handlers.onToggleReaction}
      />
    </article>
  ),
);

export default MessageBubbleRow;

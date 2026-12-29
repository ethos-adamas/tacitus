import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import { Bookmark, PenLine, Search, Users, X } from 'lucide-react';
import {
  useRicercaGlobale,
  type GlobalChatMatch,
} from '../../application/hooks/useRicercaMessaggi';
import {
  buildSearchSnippet,
  type SearchChatKind,
  type SearchHit,
} from '../../infrastructure/search/messageSearchIndex';
import { contactField } from '../contacts/contactField';
import { ProfilePhoto } from '../identity/ProfilePhoto';
import { Button } from '../kit/Button';
import { formatMessageTime, formatShortDate } from './formatMessageTime';
import HighlightedText from './HighlightedText';

type GlobalSearchPanelProps = {
  open: boolean;
  focusTrigger: number;
  onClose: () => void;
  onSelectChat: (scopeId: string, kind: SearchChatKind) => void;
  onSelectMessage: (
    scopeId: string,
    kind: SearchChatKind,
    messageId: string,
  ) => void;
};

type SearchResultItem =
  { type: 'chat'; chat: GlobalChatMatch } | { type: 'message'; hit: SearchHit };

const formatResultTimestamp = (timestamp: number): string => {
  const date = new Date(timestamp);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return formatMessageTime(timestamp);
  }
  return formatShortDate(timestamp);
};

type ChatResultRowProps = {
  chat: GlobalChatMatch;
  active: boolean;
  onSelect: (scopeId: string, kind: SearchChatKind) => void;
};

const ChatResultRow = ({ active, chat, onSelect }: ChatResultRowProps) => {
  const handleClick = () => onSelect(chat.scopeId, chat.kind);
  return (
    <Button
      type="button"
      variant="ghost"
      data-private
      className={`global-search-chat-row${active ? ' selected' : ''}`}
      onClick={handleClick}>
      <span
        className="avatar"
        data-field={contactField(chat.scopeId)}
        aria-hidden="true">
        {chat.kind === 'gruppo' ? (
          <Users size={18} />
        ) : chat.kind === 'salvati' ? (
          <Bookmark size={18} />
        ) : (
          <ProfilePhoto tacitusId={chat.scopeId} name={chat.title} />
        )}
      </span>
      <span className="global-search-chat-meta">
        <span className="contact-name-row">
          <strong className="contact-name-title">{chat.title}</strong>
          {chat.renamed && (
            <PenLine
              size={13}
              className="contact-renamed-icon"
              aria-hidden="true"
            />
          )}
        </span>
        <small>
          {chat.kind === 'gruppo'
            ? 'Gruppo'
            : chat.kind === 'salvati'
              ? 'Spazio personale'
              : chat.renamed && chat.originalNickname
                ? `Contatto · originale: ${chat.originalNickname}`
                : 'Contatto'}
        </small>
      </span>
    </Button>
  );
};

type MessageResultRowProps = {
  hit: SearchHit;
  active: boolean;
  onSelect: (scopeId: string, kind: SearchChatKind, messageId: string) => void;
};

const MessageResultRow = ({ active, hit, onSelect }: MessageResultRowProps) => {
  const snippet = useMemo(
    () => buildSearchSnippet(hit.text, hit.ranges, 100),
    [hit.ranges, hit.text],
  );
  const handleClick = () => onSelect(hit.scopeId, hit.kind, hit.messageId);
  const senderPrefix =
    hit.kind === 'gruppo' && hit.senderName
      ? `${hit.senderName}: `
      : hit.direction === 'inviato'
        ? 'Tu: '
        : '';

  return (
    <Button
      type="button"
      variant="ghost"
      data-private
      className={`global-search-hit${active ? ' selected' : ''}`}
      onClick={handleClick}>
      <span
        className="avatar"
        data-field={contactField(hit.scopeId)}
        aria-hidden="true">
        {hit.kind === 'gruppo' ? (
          <Users size={18} />
        ) : hit.kind === 'salvati' ? (
          <Bookmark size={18} />
        ) : (
          <ProfilePhoto tacitusId={hit.scopeId} name={hit.chatTitle} />
        )}
      </span>
      <span className="global-search-hit-body">
        <span className="global-search-hit-header">
          <strong>{hit.chatTitle}</strong>
          <time dateTime={new Date(hit.createdAt).toISOString()}>
            {formatResultTimestamp(hit.createdAt)}
          </time>
        </span>
        <span className="global-search-hit-snippet">
          {senderPrefix && (
            <span className="global-search-sender">{senderPrefix}</span>
          )}
          {snippet.truncatedStart && '…'}
          <HighlightedText
            text={snippet.text}
            ranges={snippet.ranges}
            linkify={false}
          />
          {snippet.truncatedEnd && '…'}
        </span>
      </span>
    </Button>
  );
};

const GlobalSearchPanel = ({
  focusTrigger,
  onClose,
  onSelectChat,
  onSelectMessage,
  open,
}: GlobalSearchPanelProps) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const { chatMatches, messageHits } = useRicercaGlobale(query, open);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusTrigger, open]);

  const flatItems = useMemo<SearchResultItem[]>(
    () => [
      ...chatMatches.map(chat => ({ type: 'chat' as const, chat })),
      ...messageHits.map(hit => ({ type: 'message' as const, hit })),
    ],
    [chatMatches, messageHits],
  );

  const boundedIndex =
    flatItems.length > 0 ? Math.min(selectedIndex, flatItems.length - 1) : 0;

  if (!open) return null;

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    setQuery(event.target.value);
    setSelectedIndex(0);
  };

  const handleClose = () => {
    setQuery('');
    setSelectedIndex(0);
    onClose();
  };

  const chooseChat = (scopeId: string, kind: SearchChatKind) => {
    setQuery('');
    setSelectedIndex(0);
    onSelectChat(scopeId, kind);
    onClose();
  };

  const chooseMessage = (
    scopeId: string,
    kind: SearchChatKind,
    messageId: string,
  ) => {
    setQuery('');
    setSelectedIndex(0);
    onSelectMessage(scopeId, kind, messageId);
    onClose();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      handleClose();
      return;
    }
    if (flatItems.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedIndex(current => (current + 1) % flatItems.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedIndex(
        current => (current - 1 + flatItems.length) % flatItems.length,
      );
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const chosen = flatItems[boundedIndex];
      if (!chosen) return;
      if (chosen.type === 'chat') {
        chooseChat(chosen.chat.scopeId, chosen.chat.kind);
      } else {
        chooseMessage(
          chosen.hit.scopeId,
          chosen.hit.kind,
          chosen.hit.messageId,
        );
      }
    }
  };

  const trimmed = query.trim();

  return (
    <div
      className="global-search-panel"
      role="search"
      aria-label="Ricerca globale">
      <div className="global-search-input-row">
        <Search size={16} className="chat-search-icon" aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          data-private-edit
          className="global-search-input"
          aria-label="Cerca in tutte le chat"
          placeholder="Chat, testo o da:nome"
          title={
            'Filtra per mittente con da:nome o da:"Nome Cognome" seguito dal testo'
          }
          value={query}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
        />
        <Button
          type="button"
          variant="ghost"
          className="icon-button"
          aria-label="Chiudi ricerca globale"
          title="Chiudi ricerca"
          onClick={handleClose}>
          <X size={18} aria-hidden="true" />
        </Button>
      </div>
      {trimmed.length > 0 && (
        <div className="global-search-results" aria-live="polite">
          {flatItems.length === 0 ? (
            <p className="global-search-empty">
              Nessun risultato per «{trimmed}».
            </p>
          ) : (
            <>
              {chatMatches.length > 0 && (
                <div className="global-search-group">
                  <h2 className="global-search-heading">
                    Chat ({chatMatches.length})
                  </h2>
                  {chatMatches.map((chat, idx) => (
                    <ChatResultRow
                      key={`${chat.kind}-${chat.scopeId}`}
                      chat={chat}
                      active={idx === boundedIndex}
                      onSelect={chooseChat}
                    />
                  ))}
                </div>
              )}
              {messageHits.length > 0 && (
                <div className="global-search-group">
                  <h2 className="global-search-heading">
                    Messaggi ({messageHits.length})
                  </h2>
                  {messageHits.map((hit, idx) => (
                    <MessageResultRow
                      key={`${hit.scopeId}-${hit.messageId}`}
                      hit={hit}
                      active={chatMatches.length + idx === boundedIndex}
                      onSelect={chooseMessage}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default GlobalSearchPanel;

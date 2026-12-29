import { useEffect, useRef, type ChangeEvent, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { Button } from '../kit/Button';

type ChatSearchBarProps = {
  query: string;
  totalMatches: number;
  activeIndex: number;
  focusTrigger: number;
  onQueryChange: (value: string) => void;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
};

const ChatSearchBar = ({
  activeIndex,
  focusTrigger,
  onClose,
  onNext,
  onPrevious,
  onQueryChange,
  query,
  totalMatches,
}: ChatSearchBarProps) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusTrigger]);

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    onQueryChange(event.target.value);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (event.shiftKey) {
        onNext();
      } else {
        onPrevious();
      }
    }
  };

  const hasQuery = query.trim().length > 0;
  const counterLabel = hasQuery
    ? totalMatches > 0
      ? `${activeIndex + 1} / ${totalMatches}`
      : 'Nessun risultato'
    : '';

  return (
    <div
      className="chat-search-bar"
      role="search"
      aria-label="Cerca nella chat">
      <Search size={16} className="chat-search-icon" aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        data-private-edit
        className="chat-search-input"
        aria-label="Cerca nella conversazione"
        placeholder="Testo o da:nome"
        title={
          'Filtra per mittente con da:nome o da:"Nome Cognome" seguito dal testo'
        }
        value={query}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
      />
      {hasQuery && (
        <span className="chat-search-count" aria-live="polite">
          {counterLabel}
        </span>
      )}
      <div className="chat-search-nav">
        <Button
          type="button"
          variant="ghost"
          className="icon-button"
          disabled={totalMatches === 0}
          aria-label="Risultato precedente"
          title="Risultato precedente (più vecchio)"
          onClick={onPrevious}>
          <ChevronUp size={18} aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="icon-button"
          disabled={totalMatches === 0}
          aria-label="Risultato successivo"
          title="Risultato successivo (più recente)"
          onClick={onNext}>
          <ChevronDown size={18} aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="icon-button"
          aria-label="Chiudi ricerca"
          title="Chiudi ricerca"
          onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
};

export default ChatSearchBar;

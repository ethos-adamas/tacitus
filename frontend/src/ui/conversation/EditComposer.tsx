import { useLayoutEffect, useRef } from 'react';
import { Check, X } from 'lucide-react';
import { useDispatch } from '../../application/store/hooks';
import {
  modificaChiusa,
  testoModificaCambiato,
  type ModificaInCorso,
} from '../../application/store/modificaSlice';
import { modificaRichiesta } from '../../application/store/modifiche';
import { MAX_MESSAGE_LENGTH } from '../../domain/messaggi';
import type { Tema } from '../../domain/preferenze';
import EmojiComposer from '../emoji/EmojiComposer';
import { Button } from '../kit/Button';

type Props = {
  edit: ModificaInCorso;
  theme: Tema;
  disabled: boolean;
};

export const EditComposer = ({ edit, theme, disabled }: Props) => {
  const dispatch = useDispatch();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { target, messageId, testo, originale } = edit;
  const saveDisabled = disabled || !testo.trim() || testo.trim() === originale;
  const cancel = () => dispatch(modificaChiusa());
  const change = (value: string) => dispatch(testoModificaCambiato(value));
  const save = () => {
    if (saveDisabled) return;
    dispatch(modificaRichiesta({ target, messageId, testo }));
    cancel();
  };

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }, [messageId]);

  return (
    <div className="message-composer">
      <div
        className="reply-banner"
        role="region"
        aria-label="Modifica messaggio">
        <span className="reply-banner-bar" aria-hidden="true" />
        <div data-private className="reply-banner-content">
          <strong className="reply-banner-title">Modifica messaggio</strong>
          <p className="reply-banner-excerpt">{originale}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          className="icon-button reply-banner-cancel"
          aria-label="Annulla modifica"
          title="Annulla modifica"
          onClick={cancel}>
          <X size={18} aria-hidden="true" />
        </Button>
      </div>
      <EmojiComposer
        inputRef={inputRef}
        theme={theme}
        disabled={disabled}
        value={testo}
        placeholder="Modifica messaggio…"
        maxLength={MAX_MESSAGE_LENGTH}
        onChange={change}
        onSend={save}
        onEscapeWhenIdle={cancel}
        rightAction={
          <Button
            type="button"
            variant="primary"
            className="send"
            aria-label="Salva modifica"
            title="Salva modifica"
            disabled={saveDisabled}
            onClick={save}>
            <Check size={20} aria-hidden="true" />
          </Button>
        }
      />
    </div>
  );
};

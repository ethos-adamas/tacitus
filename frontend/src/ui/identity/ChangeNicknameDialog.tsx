import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { useGestioneIdentitaLocale } from '../../application/hooks/useIdentitaLocale';
import { useSelector } from '../../application/store/hooks';
import {
  MAX_NICKNAME_LENGTH,
  MIN_NICKNAME_LENGTH,
  normalizzaNickname,
  validaNickname,
} from '../../domain/identitaLocale';
import { Button } from '../kit/Button';
import { TextInput } from '../kit/Fields';
import { Modal } from '../kit/Modal';

type ChangeNicknameDialogProps = {
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
};

const ChangeNicknameDialogBody = ({
  onClose,
  onCloseAutoFocus,
  open,
}: ChangeNicknameDialogProps) => {
  const identitaState = useSelector(state => state.identitaLocale);
  const { cambiaNickname } = useGestioneIdentitaLocale();
  const currentNickname =
    identitaState.stato === 'pronta' ? identitaState.identita.nickname : '';

  const [nickname, setNickname] = useState(currentNickname);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const wasOpenRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const shouldFocusErrorRef = useRef(false);
  const formId = useId();
  const inputId = useId();
  const helpId = useId();
  const errorId = useId();

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setNickname(currentNickname);
      setError(undefined);
      shouldFocusErrorRef.current = false;
    }
    wasOpenRef.current = open;
  }, [currentNickname, open]);

  useEffect(() => {
    if (!busy && error && shouldFocusErrorRef.current) {
      shouldFocusErrorRef.current = false;
      inputRef.current?.focus();
    }
  }, [busy, error]);

  const normalizedNickname = normalizzaNickname(nickname);
  const unchanged = normalizedNickname === currentNickname;

  const handleClose = () => {
    if (busy) return;
    setNickname(currentNickname);
    setError(undefined);
    shouldFocusErrorRef.current = false;
    onClose();
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      handleClose();
    }
  };

  const handleNicknameChange = (event: ChangeEvent<HTMLInputElement>) => {
    setNickname(event.target.value);
    if (error) setError(undefined);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || unchanged) return;
    const validationError = validaNickname(nickname);
    if (validationError) {
      setError(validationError);
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await cambiaNickname(normalizedNickname);
      setError(undefined);
      onClose();
    } catch (reason) {
      shouldFocusErrorRef.current = true;
      setError(
        reason instanceof Error
          ? reason.message
          : 'Aggiornamento del nickname non riuscito.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={handleOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      closeDisabled={busy}
      title="Cambia nickname"
      footer={
        <div className="dialog-actions">
          <Button type="button" onClick={handleClose} disabled={busy}>
            Annulla
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={busy || unchanged}>
            {busy ? 'Salvataggio…' : 'Salva'}
          </Button>
        </div>
      }>
      <form id={formId} onSubmit={handleSubmit} noValidate>
        <label className="field-label" htmlFor={inputId}>
          Nuovo nickname
          <TextInput
            ref={inputRef}
            id={inputId}
            value={nickname}
            onChange={handleNicknameChange}
            minLength={MIN_NICKNAME_LENGTH}
            maxLength={MAX_NICKNAME_LENGTH}
            pattern="[A-Za-z0-9_]+"
            enterKeyHint="done"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? `${helpId} ${errorId}` : helpId}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            disabled={busy}
          />
        </label>
        <small id={helpId} className="settings-help">
          3–24 caratteri (a–z, 0–9, _). I tuoi contatti e gruppi vedranno subito
          il nuovo nickname.
        </small>
        {error && (
          <p id={errorId} className="error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
};

const ChangeNicknameDialog = (props: ChangeNicknameDialogProps) => {
  if (!props.open) return null;
  return <ChangeNicknameDialogBody {...props} />;
};

export default ChangeNicknameDialog;

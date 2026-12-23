import { useState, type ChangeEvent, type FormEvent } from 'react';
import { Lock } from 'lucide-react';
import { useGestioneIdentitaLocale } from '../../application/hooks/useIdentitaLocale';
import { useSelector } from '../../application/store/hooks';
import {
  AUTO_LOCK_OPTIONS,
  parseAutoLockMinutes,
  validatePasscode,
  type AutoLockMinutes,
} from '../../infrastructure/security/appLock';
import { Button } from '../kit/Button';
import { SelectField, TextInput } from '../kit/Fields';
import { Modal } from '../kit/Modal';

type AppLockSettingsDialogProps = {
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
};

const AUTO_LOCK_LABELS: Record<AutoLockMinutes, string> = {
  0: 'Solo blocco manuale',
  1: 'Dopo 1 minuto di inattività',
  5: 'Dopo 5 minuti di inattività',
  15: 'Dopo 15 minuti di inattività',
  30: 'Dopo 30 minuti di inattività',
};

const AppLockSettingsDialogBody = ({
  onClose,
  onCloseAutoFocus,
  open,
}: AppLockSettingsDialogProps) => {
  const identitaState = useSelector(state => state.identitaLocale);
  const {
    attivaPasscode,
    blocca,
    cambiaPasscode,
    disattivaPasscode,
    impostaAutoLock,
  } = useGestioneIdentitaLocale();

  const isEnabled =
    identitaState.stato === 'pronta' && identitaState.appLockAttivo;
  const currentAutoLock: AutoLockMinutes =
    identitaState.stato === 'pronta' ? identitaState.autoLockMinutes : 0;

  const [currentPasscode, setCurrentPasscode] = useState('');
  const [newPasscode, setNewPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [autoLockMinutes, setAutoLockMinutes] = useState<AutoLockMinutes>(
    isEnabled ? currentAutoLock : 5,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const resetFields = () => {
    setCurrentPasscode('');
    setNewPasscode('');
    setConfirmPasscode('');
    setError(undefined);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      resetFields();
      onClose();
    }
  };

  const handleClose = () => {
    resetFields();
    onClose();
  };

  const handleCurrentChange = (event: ChangeEvent<HTMLInputElement>) => {
    setCurrentPasscode(event.target.value);
    if (error) setError(undefined);
  };

  const handleNewChange = (event: ChangeEvent<HTMLInputElement>) => {
    setNewPasscode(event.target.value);
    if (error) setError(undefined);
  };

  const handleConfirmChange = (event: ChangeEvent<HTMLInputElement>) => {
    setConfirmPasscode(event.target.value);
    if (error) setError(undefined);
  };

  const handleAutoLockChange = async (
    event: ChangeEvent<HTMLSelectElement>,
  ) => {
    if (busy) return;
    const minutes = parseAutoLockMinutes(event.target.value);
    if (minutes === undefined) return;
    setAutoLockMinutes(minutes);
    if (isEnabled) {
      setBusy(true);
      setError(undefined);
      try {
        await impostaAutoLock(minutes);
      } catch (reason) {
        setError(
          reason instanceof Error
            ? reason.message
            : 'Impossibile aggiornare il blocco automatico.',
        );
      } finally {
        setBusy(false);
      }
    }
  };

  const handleEnable = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validation = validatePasscode(newPasscode);
    if (validation) {
      setError(validation);
      return;
    }
    if (newPasscode !== confirmPasscode) {
      setError('I due passcode non coincidono.');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await attivaPasscode(newPasscode, autoLockMinutes);
      handleClose();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Attivazione blocco non riuscita.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleChangePasscode = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validation = validatePasscode(newPasscode);
    if (validation) {
      setError(validation);
      return;
    }
    if (newPasscode !== confirmPasscode) {
      setError('I due nuovi passcode non coincidono.');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await cambiaPasscode(currentPasscode, newPasscode);
      handleClose();
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Passcode non valido.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    if (!currentPasscode) {
      setError('Inserisci il passcode attuale per disattivare il blocco.');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await disattivaPasscode(currentPasscode);
      handleClose();
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Passcode non valido.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleLockNow = () => {
    handleClose();
    blocca();
  };

  return (
    <Modal
      open={open}
      onOpenChange={handleOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      title="Blocco con passcode"
      description="Protegge l’accesso su questo dispositivo richiedendo un passcode all’apertura o dopo inattività."
      footer={<></>}>
      {!isEnabled ? (
        <form className="app-lock-settings-form" onSubmit={handleEnable}>
          <label htmlFor="new-passcode">Nuovo passcode (4–64 caratteri)</label>
          <TextInput
            id="new-passcode"
            type="password"
            value={newPasscode}
            onChange={handleNewChange}
            autoComplete="new-password"
            placeholder="Scegli un passcode"
            disabled={busy}
          />
          <label htmlFor="confirm-passcode">Conferma passcode</label>
          <TextInput
            id="confirm-passcode"
            type="password"
            value={confirmPasscode}
            onChange={handleConfirmChange}
            autoComplete="new-password"
            placeholder="Ripeti il passcode"
            disabled={busy}
          />
          <SelectField
            id="autolock-select"
            label="Blocco automatico"
            value={String(autoLockMinutes)}
            onChange={handleAutoLockChange}
            disabled={busy}>
            {AUTO_LOCK_OPTIONS.map(minutes => (
              <option key={minutes} value={String(minutes)}>
                {AUTO_LOCK_LABELS[minutes]}
              </option>
            ))}
          </SelectField>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <Button
              variant="ghost"
              type="button"
              onClick={handleClose}
              disabled={busy}>
              Annulla
            </Button>
            <Button variant="primary" type="submit" disabled={busy}>
              {busy ? 'Attivazione…' : 'Attiva passcode'}
            </Button>
          </div>
        </form>
      ) : (
        <div className="app-lock-settings-active">
          <div className="app-lock-status-row">
            <span className="app-lock-badge">
              <Lock size={14} aria-hidden="true" /> Blocco attivo
            </span>
            <Button type="button" onClick={handleLockNow} disabled={busy}>
              Blocca ora
            </Button>
          </div>

          <div className="app-lock-settings-form">
            <SelectField
              id="autolock-active-select"
              label="Blocco automatico"
              value={String(currentAutoLock)}
              onChange={handleAutoLockChange}
              disabled={busy}>
              {AUTO_LOCK_OPTIONS.map(minutes => (
                <option key={minutes} value={String(minutes)}>
                  {AUTO_LOCK_LABELS[minutes]}
                </option>
              ))}
            </SelectField>
          </div>

          <form
            className="app-lock-settings-form"
            onSubmit={handleChangePasscode}>
            <label htmlFor="current-passcode">Passcode attuale</label>
            <TextInput
              id="current-passcode"
              type="password"
              value={currentPasscode}
              onChange={handleCurrentChange}
              autoComplete="current-password"
              placeholder="Inserisci il passcode attuale"
              disabled={busy}
            />
            <label htmlFor="next-passcode">Nuovo passcode</label>
            <TextInput
              id="next-passcode"
              type="password"
              value={newPasscode}
              onChange={handleNewChange}
              autoComplete="new-password"
              placeholder="Nuovo passcode (per cambiarlo)"
              disabled={busy}
            />
            <label htmlFor="next-passcode-confirm">
              Conferma nuovo passcode
            </label>
            <TextInput
              id="next-passcode-confirm"
              type="password"
              value={confirmPasscode}
              onChange={handleConfirmChange}
              autoComplete="new-password"
              placeholder="Ripeti il nuovo passcode"
              disabled={busy}
            />
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="dialog-actions">
              <Button
                variant="danger"
                type="button"
                onClick={handleDisable}
                disabled={busy}>
                Disattiva blocco
              </Button>
              <Button
                variant="primary"
                type="submit"
                disabled={busy || !newPasscode}>
                Aggiorna passcode
              </Button>
            </div>
          </form>
        </div>
      )}
    </Modal>
  );
};

const AppLockSettingsDialog = (props: AppLockSettingsDialogProps) => {
  if (!props.open) return null;
  return <AppLockSettingsDialogBody {...props} />;
};

export default AppLockSettingsDialog;

import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Copy, KeyRound, Laptop, RefreshCw, ShieldCheck } from 'lucide-react';
import { useDispositivi } from '../../application/hooks/useDispositivi';
import type { DispositivoCollegatoView } from '../../application/store/dispositiviSlice';
import { PRIMARY_DEVICE_ID } from '../../domain/sincronizzazioneDispositivi';
import { Button } from '../kit/Button';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { TextInput } from '../kit/Fields';
import { Modal } from '../kit/Modal';

type LinkedDevicesDialogProps = {
  open: boolean;
  onClose: () => void;
};

type DeviceRowProps = {
  device: DispositivoCollegatoView;
  isCurrent: boolean;
  busy: boolean;
  onRevoke: (deviceId: string) => Promise<void>;
};

const DeviceRow = ({ busy, device, isCurrent, onRevoke }: DeviceRowProps) => {
  const handleConfirmRevoke = () => onRevoke(device.deviceId);
  const canRevoke = !isCurrent && device.deviceId !== PRIMARY_DEVICE_ID;
  return (
    <div className="device-row">
      <div className="device-row-meta">
        <div className="device-row-title">
          <Laptop size={16} aria-hidden="true" />
          <strong>{device.label}</strong>
          {isCurrent && (
            <span className="group-role-badge">Questo dispositivo</span>
          )}
        </div>
        <small
          className={`contact-state ${device.online ? 'sessione-sicura' : 'offline'}`}>
          {device.online ? 'Online' : 'Offline'} ·{' '}
          {device.deviceId === PRIMARY_DEVICE_ID
            ? 'Principale'
            : device.deviceId.slice(0, 11)}
        </small>
      </div>
      {canRevoke && (
        <ConfirmDialog
          trigger={
            <Button
              variant="danger"
              type="button"
              disabled={busy}
              aria-label={`Revoca ${device.label}`}>
              Revoca
            </Button>
          }
          title={`Revocare ${device.label}?`}
          description="Il dispositivo verrà disconnesso immediatamente e non potrà più riconnettersi a questo Tacitus ID."
          confirmLabel="Revoca dispositivo"
          onConfirm={handleConfirmRevoke}
        />
      )}
    </div>
  );
};

const LinkedDevicesDialog = ({ open, onClose }: LinkedDevicesDialogProps) => {
  const {
    aggiornaDispositivi,
    autorizzaDispositivoDaCodice,
    deviceIdLocale,
    dispositivi,
    generaCodiceAccoppiamentoLocale,
    passkey,
    passkeySupportata,
    registraPasskey,
    revocaDispositivo,
    sincronizzaOra,
    ultimoSyncIl,
  } = useDispositivi();

  const [pairingCodeInput, setPairingCodeInput] = useState('');
  const [generatedLabel, setGeneratedLabel] = useState('');
  const [generatedCode, setGeneratedCode] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (open) {
      aggiornaDispositivi();
    }
  }, [aggiornaDispositivi, open]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setError(undefined);
      onClose();
    }
  };

  const handlePairingInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    setPairingCodeInput(event.target.value);
    if (error) setError(undefined);
  };

  const handleGeneratedLabelChange = (event: ChangeEvent<HTMLInputElement>) => {
    setGeneratedLabel(event.target.value);
  };

  const handleRegisterPasskey = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await registraPasskey();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Registrazione Passkey non riuscita.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleAuthorizeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!pairingCodeInput.trim()) {
      setError('Incolla il codice di collegamento del nuovo dispositivo.');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await autorizzaDispositivoDaCodice(pairingCodeInput);
      setPairingCodeInput('');
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Autorizzazione dispositivo non riuscita.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (deviceId: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await revocaDispositivo(deviceId);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Revoca dispositivo non riuscita.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateCode = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const code = await generaCodiceAccoppiamentoLocale(
        generatedLabel || 'Dispositivo secondario',
      );
      setGeneratedCode(code);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Generazione codice non riuscita.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCopyGenerated = async () => {
    if (!generatedCode) return;
    try {
      await navigator.clipboard.writeText(generatedCode);
    } catch {
      // Clipboard fallback ignored if blocked.
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={handleOpenChange}
      title="Dispositivi collegati & Passkey"
      description="Sincronizzazione E2EE eventual-consistent tra i tuoi dispositivi, senza salvare alcuno storico sul server.">
      <section className="device-section">
        <h3>
          <KeyRound size={15} aria-hidden="true" /> Passkey sincronizzata
        </h3>
        {passkey ? (
          <p className="device-passkey-active">
            <ShieldCheck size={15} aria-hidden="true" /> Passkey attiva su{' '}
            <code>{passkey.rpId}</code> (usata per autorizzare e revocare
            dispositivi).
          </p>
        ) : (
          <p className="contact-settings-description">
            Registra una Passkey (iCloud Keychain, Google Password Manager,
            Bitwarden, 1Password o YubiKey) per autorizzare e revocare i tuoi
            dispositivi senza dipendere da un singolo device principale.
          </p>
        )}
        <Button
          type="button"
          variant={passkey ? 'ghost' : 'primary'}
          disabled={busy || !passkeySupportata}
          onClick={handleRegisterPasskey}>
          <KeyRound size={16} aria-hidden="true" />
          {passkey ? 'Aggiorna Passkey' : 'Registra Passkey'}
        </Button>
      </section>

      <section className="device-section">
        <div className="device-section-header">
          <h3>Dispositivi ({dispositivi.length})</h3>
          <Button
            type="button"
            variant="ghost"
            onClick={sincronizzaOra}
            disabled={busy}>
            <RefreshCw size={14} aria-hidden="true" /> Sincronizza ora
          </Button>
        </div>
        {ultimoSyncIl && (
          <p className="contact-settings-description">
            Ultimo delta-sync E2EE alle{' '}
            {new Date(ultimoSyncIl).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
              hour12: false,
            })}
          </p>
        )}
        <div className="device-list">
          {dispositivi.length === 0 ? (
            <p className="contact-settings-description">
              Solo questo dispositivo è attualmente attivo.
            </p>
          ) : (
            dispositivi.map(device => (
              <DeviceRow
                key={device.deviceId}
                device={device}
                isCurrent={device.deviceId === deviceIdLocale}
                busy={busy}
                onRevoke={handleRevoke}
              />
            ))
          )}
        </div>
      </section>

      <section className="device-section">
        <h3>Collega un nuovo dispositivo</h3>
        <form className="device-pair-form" onSubmit={handleAuthorizeSubmit}>
          <label htmlFor="pairing-code-input">
            Codice di accoppiamento (<code>tacitus-pair://v1/...</code>)
          </label>
          <TextInput
            id="pairing-code-input"
            value={pairingCodeInput}
            onChange={handlePairingInputChange}
            placeholder="Incolla il codice generato dal nuovo dispositivo"
            disabled={busy}
          />
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !pairingCodeInput.trim()}>
            {passkey ? 'Autorizza con Passkey' : 'Autorizza nuovo dispositivo'}
          </Button>
        </form>
      </section>

      <section className="device-section">
        <h3>Genera codice per nuovo dispositivo</h3>
        <div className="device-pair-form">
          <TextInput
            aria-label="Nome del nuovo dispositivo"
            value={generatedLabel}
            onChange={handleGeneratedLabelChange}
            placeholder="Es. Laptop ufficio, iPad, Telefono"
            maxLength={32}
            disabled={busy}
          />
          <Button type="button" onClick={handleGenerateCode} disabled={busy}>
            Genera codice di accoppiamento
          </Button>
          {generatedCode && (
            <div className="device-generated-code">
              <code>{generatedCode}</code>
              <Button
                type="button"
                variant="ghost"
                onClick={handleCopyGenerated}
                aria-label="Copia codice di accoppiamento">
                <Copy size={16} aria-hidden="true" />
              </Button>
            </div>
          )}
        </div>
      </section>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
};

export default LinkedDevicesDialog;

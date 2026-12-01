import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  Copy,
  GitMerge,
  KeyRound,
  Laptop,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { encode } from 'uqr';
import { useDispositivi } from '../../application/hooks/useDispositivi';
import { useGestioneIdentitaLocale } from '../../application/hooks/useIdentitaLocale';
import type { DispositivoCollegatoView } from '../../application/store/dispositiviSlice';
import { avvisoMostrato } from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import {
  creaCodiceAccoppiamento,
  PRIMARY_DEVICE_ID,
} from '../../domain/sincronizzazioneDispositivi';
import {
  copyTextToClipboard,
  extractTacitusIdInput,
} from '../../infrastructure/contacts/contactLink';
import { toBase64Url } from '../../infrastructure/encoding/base64Url';
import {
  createLinkedDeviceIdentity,
  type LinkedDeviceIdentity,
} from '../../infrastructure/identity/identityProvider';
import { probeLinkedDeviceAuthorization } from '../../infrastructure/relay/relayConnection';
import { Button } from '../kit/Button';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { TextInput } from '../kit/Fields';
import { Modal } from '../kit/Modal';

type LinkedDevicesDialogProps = {
  open: boolean;
  onClose: () => void;
};

type MergeChoiceTab = 'keep' | 'switch';

type DeviceRowProps = {
  device: DispositivoCollegatoView;
  isCurrent: boolean;
  busy: boolean;
  onRevoke: (deviceId: string) => Promise<void>;
};

const buildQrSvgPath = (matrix: boolean[][]): string => {
  const segments: string[] = [];
  for (let row = 0; row < matrix.length; row += 1) {
    const line = matrix[row];
    for (let col = 0; col < line.length; col += 1) {
      if (line[col]) {
        segments.push(`M${col},${row}h1v1h-1z`);
      }
    }
  }
  return segments.join('');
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
  const dispatch = useDispatch();
  const identitaState = useSelector(state => state.identitaLocale);
  const contactChatsCount = useSelector(
    state => Object.keys(state.conversazioni.perContatto).length,
  );
  const groupsCount = useSelector(
    state => Object.keys(state.gruppi.perGruppo).length,
  );
  const savedMessagesCount = useSelector(
    state => state.messaggiSalvati.dati.messaggi.length,
  );
  const { migraSuDispositivoCollegato } = useGestioneIdentitaLocale();
  const {
    aggiornaDispositivi,
    autorizzaDispositivoDaCodice,
    deviceIdLocale,
    dispositivi,
    passkey,
    passkeySupportata,
    registraPasskey,
    revocaDispositivo,
    sincronizzaOra,
    ultimoSyncIl,
  } = useDispositivi();

  const [pairingCodeInput, setPairingCodeInput] = useState('');
  const [mergeTab, setMergeTab] = useState<MergeChoiceTab>('keep');
  const [targetTacitusIdInput, setTargetTacitusIdInput] = useState('');
  const [mergeDeviceLabel, setMergeDeviceLabel] = useState('');
  const [pendingMergeDevice, setPendingMergeDevice] =
    useState<LinkedDeviceIdentity>();
  const [mergePairingCode, setMergePairingCode] = useState<string>();
  const [mergeStatus, setMergeStatus] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const currentTacitusId =
    identitaState.stato === 'pronta'
      ? identitaState.identita.tacitusId
      : undefined;

  const mergeQr = useMemo(() => {
    if (!mergePairingCode) return undefined;
    const encoded = encode(mergePairingCode, { ecc: 'L', border: 2 });
    return {
      size: encoded.size,
      path: buildQrSvgPath(encoded.data),
    };
  }, [mergePairingCode]);

  useEffect(() => {
    if (open) {
      aggiornaDispositivi();
    }
  }, [aggiornaDispositivi, open]);

  const attemptCompleteMerge = useCallback(
    async (silent: boolean) => {
      if (!pendingMergeDevice) return;
      if (!silent) {
        setBusy(true);
        setError(undefined);
      }
      try {
        const result = await probeLinkedDeviceAuthorization(pendingMergeDevice);
        if (result.authorized) {
          await migraSuDispositivoCollegato({
            ...pendingMergeDevice,
            nickname: result.nickname,
          });
          setPendingMergeDevice(undefined);
          setMergePairingCode(undefined);
          setMergeStatus(undefined);
          setTargetTacitusIdInput('');
          onClose();
          return;
        }
        if (!silent) {
          setMergeStatus(result.reason);
        }
      } catch (reason) {
        if (!silent) {
          setError(
            reason instanceof Error
              ? reason.message
              : 'Verifica dell’unione non riuscita.',
          );
        }
      } finally {
        if (!silent) {
          setBusy(false);
        }
      }
    },
    [migraSuDispositivoCollegato, onClose, pendingMergeDevice],
  );

  useEffect(() => {
    if (!open || !pendingMergeDevice) return;
    const timer = window.setInterval(() => {
      void attemptCompleteMerge(true);
    }, 2_500);
    return () => window.clearInterval(timer);
  }, [attemptCompleteMerge, open, pendingMergeDevice]);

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

  const handleSelectKeepTab = () => {
    setMergeTab('keep');
    setError(undefined);
  };

  const handleSelectSwitchTab = () => {
    setMergeTab('switch');
    setError(undefined);
  };

  const handleTargetIdChange = (event: ChangeEvent<HTMLInputElement>) => {
    setTargetTacitusIdInput(event.target.value);
    if (error) setError(undefined);
  };

  const handleMergeLabelChange = (event: ChangeEvent<HTMLInputElement>) => {
    setMergeDeviceLabel(event.target.value);
  };

  const handleCopyCurrentId = async () => {
    if (!currentTacitusId) return;
    try {
      await copyTextToClipboard(currentTacitusId);
      dispatch(avvisoMostrato('Tacitus ID copiato.'));
    } catch {
      setError('Copia del Tacitus ID non riuscita.');
    }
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
      setError('Incolla il codice di collegamento dell’altro dispositivo.');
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

  const handlePrepareMergeSubmit = async (
    event: FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setError(undefined);
    setMergeStatus(undefined);
    let parsedTargetId;
    try {
      parsedTargetId = extractTacitusIdInput(targetTacitusIdInput);
    } catch {
      setError(
        'Inserisci un Tacitus ID valido (o incolla il link) del dispositivo che vuoi mantenere.',
      );
      return;
    }
    if (currentTacitusId && parsedTargetId === currentTacitusId) {
      setError(
        'Questo è già il tuo Tacitus ID attuale. Inserisci il Tacitus ID dell’altro dispositivo.',
      );
      return;
    }
    setBusy(true);
    try {
      const identity = await createLinkedDeviceIdentity(
        parsedTargetId,
        mergeDeviceLabel || 'Dispositivo unito',
      );
      const code = creaCodiceAccoppiamento({
        version: 1,
        deviceId: identity.deviceId,
        devicePublicKey: toBase64Url(identity.publicKey),
        label: identity.label,
      });
      setPendingMergeDevice(identity);
      setMergePairingCode(code);
      setMergeStatus(
        'Codice generato! Incollalo e approvalo sul dispositivo di cui vuoi mantenere il Tacitus ID, poi completa l’unione.',
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Preparazione dell’unione non riuscita.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCopyMergeCode = async () => {
    if (!mergePairingCode) return;
    try {
      await copyTextToClipboard(mergePairingCode);
      dispatch(avvisoMostrato('Codice di collegamento copiato.'));
    } catch {
      setError('Copia del codice non riuscita.');
    }
  };

  const handleCompleteMergeNow = () => {
    void attemptCompleteMerge(false);
  };

  const handleCancelPendingMerge = () => {
    setPendingMergeDevice(undefined);
    setMergePairingCode(undefined);
    setMergeStatus(undefined);
    setError(undefined);
  };

  return (
    <Modal
      open={open}
      onOpenChange={handleOpenChange}
      title="Dispositivi collegati & Passkey"
      description="Collega più dispositivi allo stesso Tacitus ID con sincronizzazione E2EE eventual-consistent e zero storico sul server.">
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
            dispositivi senza dipendere da un singolo device.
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
        <h3>Autorizza un nuovo dispositivo</h3>
        <p className="contact-settings-description">
          Su un dispositivo nuovo scegli <strong>Collega dispositivo</strong>{' '}
          nella schermata iniziale (oppure usa <em>Unisci due dispositivi</em>{' '}
          qui sotto se ha già delle chat), poi incolla qui il codice generato.
        </p>
        <form className="device-pair-form" onSubmit={handleAuthorizeSubmit}>
          <label htmlFor="pairing-code-input">
            Codice di accoppiamento (<code>tacitus-pair://v1/...</code>)
          </label>
          <TextInput
            id="pairing-code-input"
            value={pairingCodeInput}
            onChange={handlePairingInputChange}
            placeholder="Incolla il codice generato dall’altro dispositivo"
            disabled={busy}
          />
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !pairingCodeInput.trim()}>
            {passkey ? 'Autorizza con Passkey' : 'Autorizza dispositivo'}
          </Button>
        </form>
      </section>

      <section className="device-section">
        <h3>
          <GitMerge size={15} aria-hidden="true" /> Unisci due dispositivi con
          Tacitus ID diversi
        </h3>
        <p className="contact-settings-description">
          Se hai già chat sia sul portatile sia sul telefono con due Tacitus ID
          diversi, scegli quale Tacitus ID tenere: le chat di entrambi verranno
          unite in ordine cronologico senza perdere messaggi.
        </p>
        <div
          className="group-tabs"
          role="tablist"
          aria-label="Scelta Tacitus ID da mantenere">
          <button
            type="button"
            role="tab"
            className="group-tab"
            aria-selected={mergeTab === 'keep'}
            onClick={handleSelectKeepTab}>
            Tieni questo ID
          </button>
          <button
            type="button"
            role="tab"
            className="group-tab"
            aria-selected={mergeTab === 'switch'}
            onClick={handleSelectSwitchTab}>
            Passa a un altro ID
          </button>
        </div>

        {mergeTab === 'keep' ? (
          <div className="device-pair-form">
            <p className="contact-settings-description">
              1. Copia questo Tacitus ID e sull’altro dispositivo apri{' '}
              <strong>Dispositivi collegati → Passa a un altro ID</strong>.
              <br />
              2. Incolla il codice generato dall’altro dispositivo nella sezione{' '}
              <em>Autorizza un nuovo dispositivo</em> qui sopra: le chat di
              entrambi si uniranno automaticamente.
            </p>
            {currentTacitusId && (
              <div className="device-generated-code">
                <code>{currentTacitusId}</code>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={handleCopyCurrentId}
                  aria-label="Copia il tuo Tacitus ID">
                  <Copy size={16} aria-hidden="true" />
                </Button>
              </div>
            )}
          </div>
        ) : !mergePairingCode ? (
          <form
            className="device-pair-form"
            onSubmit={handlePrepareMergeSubmit}>
            <p className="contact-settings-description">
              Dati locali che verranno preservati e uniti: {contactChatsCount}{' '}
              {contactChatsCount === 1 ? 'chat contatto' : 'chat contatti'},{' '}
              {groupsCount} {groupsCount === 1 ? 'gruppo' : 'gruppi'},{' '}
              {savedMessagesCount}{' '}
              {savedMessagesCount === 1
                ? 'messaggio salvato'
                : 'messaggi salvati'}
              .
            </p>
            <label htmlFor="merge-target-id-input">
              Tacitus ID da mantenere (o link di contatto)
            </label>
            <TextInput
              id="merge-target-id-input"
              value={targetTacitusIdInput}
              onChange={handleTargetIdChange}
              placeholder="Es. 2G2DX-6P175-0PJ6E-Q37T0-Q94YJC"
              required
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              disabled={busy}
            />
            <label htmlFor="merge-device-label-input">
              Nome di questo dispositivo
            </label>
            <TextInput
              id="merge-device-label-input"
              value={mergeDeviceLabel}
              onChange={handleMergeLabelChange}
              placeholder="Es. Telefono personale, Laptop"
              maxLength={32}
              disabled={busy}
            />
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !targetTacitusIdInput.trim()}>
              Prepara unione e genera codice
            </Button>
          </form>
        ) : (
          <div className="device-pair-form">
            <p className="contact-settings-description">
              1. Sul dispositivo di cui vuoi mantenere il Tacitus ID, incolla e
              approva questo codice in{' '}
              <strong>Autorizza un nuovo dispositivo</strong>:
            </p>
            {mergeQr && (
              <div className="share-qr-card device-qr-card">
                <svg
                  className="share-qr-svg"
                  viewBox={`0 0 ${mergeQr.size} ${mergeQr.size}`}
                  role="img"
                  aria-label="QR codice di unione dispositivo">
                  <rect
                    width={mergeQr.size}
                    height={mergeQr.size}
                    fill="#ffffff"
                  />
                  <path d={mergeQr.path} fill="#111111" />
                </svg>
              </div>
            )}
            <div className="device-generated-code">
              <code data-testid="merge-pairing-code">{mergePairingCode}</code>
              <Button
                type="button"
                variant="ghost"
                onClick={handleCopyMergeCode}
                aria-label="Copia codice di unione">
                <Copy size={16} aria-hidden="true" />
              </Button>
            </div>
            {mergeStatus && (
              <p className="contact-settings-description" role="status">
                {mergeStatus}
              </p>
            )}
            <Button
              type="button"
              variant="primary"
              disabled={busy}
              onClick={handleCompleteMergeNow}>
              <RefreshCw size={16} aria-hidden="true" />
              Ho autorizzato — Completa unione chat
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={handleCancelPendingMerge}>
              Annulla preparazione
            </Button>
          </div>
        )}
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

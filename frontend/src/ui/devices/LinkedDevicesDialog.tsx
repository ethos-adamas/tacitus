import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { Copy } from 'lucide-react';
import { encode } from 'uqr';
import { useDispositivi } from '../../application/hooks/useDispositivi';
import { useGestioneIdentitaLocale } from '../../application/hooks/useIdentitaLocale';
import type { DispositivoCollegatoView } from '../../application/store/dispositiviSlice';
import { avvisoMostrato } from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { creaCodiceAccoppiamento } from '../../domain/sincronizzazioneDispositivi';
import {
  copyTextToClipboard,
  extractTacitusIdInput,
} from '../../infrastructure/contacts/contactLink';
import { toBase64Url } from '../../infrastructure/encoding/base64Url';
import {
  createPendingDevicePairing,
  type PendingDevicePairing,
} from '../../infrastructure/identity/identityProvider';
import { probeLinkedDeviceAuthorization } from '../../infrastructure/relay/relayConnection';
import { Button } from '../kit/Button';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { TextInput } from '../kit/Fields';
import { Modal } from '../kit/Modal';

type LinkedDevicesDialogProps = {
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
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
  const canRevoke = !isCurrent;
  return (
    <div className="device-row">
      <div className="device-row-meta">
        <div className="device-row-title">
          <strong>{device.label}</strong>
          {isCurrent && (
            <span className="group-role-badge">Questo dispositivo</span>
          )}
        </div>
        <small
          className={`contact-state ${device.online ? 'sessione-sicura' : 'offline'}`}>
          {device.online ? 'Online' : 'Offline'}
        </small>
      </div>
      {canRevoke && (
        <ConfirmDialog
          trigger={
            <Button
              variant="danger"
              type="button"
              disabled={busy}
              aria-label={`Rimuovi ${device.label}`}>
              Rimuovi
            </Button>
          }
          title={`Rimuovere ${device.label}?`}
          description="Il dispositivo verrà disconnesso e non potrà più accedere."
          confirmLabel="Rimuovi dispositivo"
          onConfirm={handleConfirmRevoke}
        />
      )}
    </div>
  );
};

const LinkedDevicesDialogBody = ({
  onClose,
  onCloseAutoFocus,
  open,
}: LinkedDevicesDialogProps) => {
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
    canPairDevices,
    deviceIdLocale,
    dispositivi,
    revocaDispositivo,
    sincronizzaOra,
    ultimoSyncIl,
  } = useDispositivi();

  const [pairingCodeInput, setPairingCodeInput] = useState('');
  const [mergeTab, setMergeTab] = useState<MergeChoiceTab>('keep');
  const [targetTacitusIdInput, setTargetTacitusIdInput] = useState('');
  const [mergeDeviceLabel, setMergeDeviceLabel] = useState('');
  const [pendingMergeDevice, setPendingMergeDevice] =
    useState<PendingDevicePairing>();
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
          await migraSuDispositivoCollegato(result.identity);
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
            reason instanceof Error ? reason.message : 'Unione non riuscita.',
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

  const handleAuthorizeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!pairingCodeInput.trim()) {
      setError('Incolla il codice generato dall’altro dispositivo.');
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
          : 'Aggiunta dispositivo non riuscita.',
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
          : 'Rimozione dispositivo non riuscita.',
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
        'Inserisci un Tacitus ID valido del dispositivo che vuoi mantenere.',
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
      const pairing = await createPendingDevicePairing(
        parsedTargetId,
        mergeDeviceLabel || undefined,
      );
      const code = creaCodiceAccoppiamento({
        v: 2,
        deviceId: pairing.deviceId,
        devicePublicKey: toBase64Url(pairing.devicePublicKey),
        ephPublicKey: toBase64Url(pairing.ephPublicKey),
        label: pairing.label,
      });
      setPendingMergeDevice(pairing);
      setMergePairingCode(code);
      setMergeStatus(
        'Incolla e approva questo codice sull’altro dispositivo, poi completa l’unione.',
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
      dispatch(avvisoMostrato('Codice copiato.'));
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
      onCloseAutoFocus={onCloseAutoFocus}
      title="Dispositivi"
      description="Usa Tacitus su più dispositivi con lo stesso Tacitus ID.">
      <section className="device-section">
        <div className="device-section-header">
          <h3>Dispositivi ({dispositivi.length})</h3>
          <Button
            type="button"
            variant="ghost"
            onClick={sincronizzaOra}
            disabled={busy}>
            Aggiorna
          </Button>
        </div>
        {ultimoSyncIl && (
          <p className="contact-settings-description">
            Ultimo aggiornamento alle{' '}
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
        <h3>Aggiungi un dispositivo</h3>
        {!canPairDevices ? (
          <p className="contact-settings-description">
            Questo dispositivo non può approvare altri dispositivi.
          </p>
        ) : (
          <>
            <p className="contact-settings-description">
              Su un altro dispositivo apri <strong>Aggiungi dispositivo</strong>{' '}
              (oppure usa <em>Unisci due dispositivi</em> qui sotto se ha già
              delle chat), poi incolla qui il codice generato.
            </p>
            <form className="device-pair-form" onSubmit={handleAuthorizeSubmit}>
              <label htmlFor="pairing-code-input">Codice dispositivo</label>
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
                Aggiungi dispositivo
              </Button>
            </form>
          </>
        )}
      </section>

      <section className="device-section">
        <h3>Unisci due dispositivi</h3>
        <p className="contact-settings-description">
          Se hai già delle chat su un altro dispositivo con un Tacitus ID
          diverso, puoi unirle senza perdere messaggi.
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
              <strong>Dispositivi → Passa a un altro ID</strong>.
              <br />
              2. Incolla il codice generato dall’altro dispositivo qui sopra per
              unire le chat.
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
              Chat conservate: {contactChatsCount}{' '}
              {contactChatsCount === 1 ? 'contatto' : 'contatti'}, {groupsCount}{' '}
              {groupsCount === 1 ? 'gruppo' : 'gruppi'}, {savedMessagesCount}{' '}
              {savedMessagesCount === 1
                ? 'messaggio salvato'
                : 'messaggi salvati'}
              .
            </p>
            <label htmlFor="merge-target-id-input">
              Tacitus ID da mantenere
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
              placeholder="Es. Telefono, Laptop"
              maxLength={32}
              disabled={busy}
            />
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !targetTacitusIdInput.trim()}>
              Genera codice
            </Button>
          </form>
        ) : (
          <div className="device-pair-form">
            <p className="contact-settings-description">
              1. Sull’altro dispositivo incolla questo codice in{' '}
              <strong>Aggiungi un dispositivo</strong>:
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
              Completa unione
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={handleCancelPendingMerge}>
              Annulla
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

const LinkedDevicesDialog = (props: LinkedDevicesDialogProps) => {
  if (!props.open) return null;
  return <LinkedDevicesDialogBody {...props} />;
};

export default LinkedDevicesDialog;

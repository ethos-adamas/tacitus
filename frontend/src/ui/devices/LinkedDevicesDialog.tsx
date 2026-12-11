import {
  useCallback,
  useEffect,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { Copy } from 'lucide-react';
import { useDevicePairingFlow } from '../../application/hooks/useDevicePairingFlow';
import { useDispositivi } from '../../application/hooks/useDispositivi';
import { useGestioneIdentitaLocale } from '../../application/hooks/useIdentitaLocale';
import type { DispositivoCollegatoView } from '../../application/store/dispositiviSlice';
import { avvisoMostrato } from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { copyTextToClipboard } from '../../infrastructure/contacts/contactLink';
import type { BrowserIdentity } from '../../infrastructure/identity/identityProvider';
import { formatTimeWithSeconds } from '../conversation/formatMessageTime';
import { Button } from '../kit/Button';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { TextInput } from '../kit/Fields';
import { Modal } from '../kit/Modal';
import { SegmentedTabs, type SegmentedTabOption } from '../kit/SegmentedTabs';
import { PairingCodePanel } from './PairingCodePanel';

type LinkedDevicesDialogProps = {
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
};

type MergeChoiceTab = 'keep' | 'switch';

const MERGE_TAB_OPTIONS: readonly SegmentedTabOption<MergeChoiceTab>[] = [
  { value: 'keep', label: 'Tieni questo ID' },
  { value: 'switch', label: 'Passa a un altro ID' },
];

type DeviceRowProps = {
  device: DispositivoCollegatoView;
  isCurrent: boolean;
  busy: boolean;
  onRevoke: (deviceId: string) => Promise<void>;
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
  const [localBusy, setLocalBusy] = useState(false);
  const [localError, setLocalError] = useState<string>();

  const currentTacitusId =
    identitaState.stato === 'pronta'
      ? identitaState.identita.tacitusId
      : undefined;

  const handleMergeAuthorized = useCallback(
    async (identity: BrowserIdentity) => {
      await migraSuDispositivoCollegato(identity);
      setTargetTacitusIdInput('');
      onClose();
    },
    [migraSuDispositivoCollegato, onClose],
  );

  const mergePairing = useDevicePairingFlow({
    enabled: open,
    currentTacitusId,
    invalidTargetError:
      'Inserisci un Tacitus ID valido del dispositivo che vuoi mantenere.',
    sameIdError:
      'Questo è già il tuo Tacitus ID attuale. Inserisci il Tacitus ID dell’altro dispositivo.',
    generatedStatus:
      'Incolla e approva questo codice sull’altro dispositivo, poi completa l’unione.',
    generateFailureError: 'Preparazione dell’unione non riuscita.',
    probeFailureError: 'Unione non riuscita.',
    copySuccessMessage: 'Codice copiato.',
    onAuthorized: handleMergeAuthorized,
  });

  const busy = localBusy || mergePairing.busy;
  const error = localError ?? mergePairing.error;

  useEffect(() => {
    if (open) {
      aggiornaDispositivi();
    }
  }, [aggiornaDispositivi, open]);

  const clearErrors = () => {
    setLocalError(undefined);
    mergePairing.clearError();
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      clearErrors();
      onClose();
    }
  };

  const handlePairingInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    setPairingCodeInput(event.target.value);
    if (error) clearErrors();
  };

  const handleMergeTabChange = (nextTab: MergeChoiceTab) => {
    setMergeTab(nextTab);
    clearErrors();
  };

  const handleTargetIdChange = (event: ChangeEvent<HTMLInputElement>) => {
    setTargetTacitusIdInput(event.target.value);
    if (error) clearErrors();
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
      setLocalError('Copia del Tacitus ID non riuscita.');
    }
  };

  const handleAuthorizeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!pairingCodeInput.trim()) {
      setLocalError('Incolla il codice generato dall’altro dispositivo.');
      return;
    }
    setLocalBusy(true);
    clearErrors();
    try {
      await autorizzaDispositivoDaCodice(pairingCodeInput);
      setPairingCodeInput('');
    } catch (reason) {
      setLocalError(
        reason instanceof Error
          ? reason.message
          : 'Aggiunta dispositivo non riuscita.',
      );
    } finally {
      setLocalBusy(false);
    }
  };

  const handleRevoke = async (deviceId: string) => {
    setLocalBusy(true);
    clearErrors();
    try {
      await revocaDispositivo(deviceId);
    } catch (reason) {
      setLocalError(
        reason instanceof Error
          ? reason.message
          : 'Rimozione dispositivo non riuscita.',
      );
    } finally {
      setLocalBusy(false);
    }
  };

  const handlePrepareMergeSubmit = async (
    event: FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setLocalError(undefined);
    await mergePairing.generate(targetTacitusIdInput, mergeDeviceLabel);
  };

  const handleCancelPendingMerge = () => {
    setLocalError(undefined);
    mergePairing.reset();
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
            Ultimo aggiornamento alle {formatTimeWithSeconds(ultimoSyncIl)}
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
        <SegmentedTabs
          ariaLabel="Scelta Tacitus ID da mantenere"
          options={MERGE_TAB_OPTIONS}
          value={mergeTab}
          onChange={handleMergeTabChange}
        />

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
        ) : !mergePairing.pairingCode ? (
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
          <PairingCodePanel
            instruction={
              <>
                1. Sull’altro dispositivo incolla questo codice in{' '}
                <strong>Aggiungi un dispositivo</strong>:
              </>
            }
            instructionClassName="contact-settings-description"
            pairingCode={mergePairing.pairingCode}
            codeTestId="merge-pairing-code"
            qrLabel="QR codice di unione dispositivo"
            copyAriaLabel="Copia codice di unione"
            status={mergePairing.status}
            busy={busy}
            confirmLabel="Completa unione"
            cancelLabel="Annulla"
            onCopy={mergePairing.copyCode}
            onConfirm={mergePairing.checkNow}
            onCancel={handleCancelPendingMerge}
          />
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

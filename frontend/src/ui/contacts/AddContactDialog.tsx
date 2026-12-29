import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactElement,
} from 'react';
import { parseTacitusId } from '../../domain/tacitusId';
import { startQrScanner } from '../../infrastructure/devices/qrScanner';
import { ClipboardPaste, ScanQrCode } from 'lucide-react';
import { useRelazioni } from '../../application/hooks/useRelazioni';
import { avvisoMostrato } from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import {
  canReadClipboard,
  extractTacitusIdInput,
  parseContactLinkHash,
  readTextFromClipboard,
} from '../../infrastructure/contacts/contactLink';
import { Button } from '../kit/Button';
import { TextInput } from '../kit/Fields';
import { Modal } from '../kit/Modal';

type AddContactDialogProps = {
  open: boolean;
  onClose: () => void;
  trigger?: ReactElement;
  initialTacitusId?: string;
};

const AddContactDialogBody = ({
  initialTacitusId,
  onClose,
  open,
  trigger,
}: AddContactDialogProps) => {
  const dispatch = useDispatch();
  const connection = useSelector(state => state.connessioneRelay);
  const { creaIntento } = useRelazioni();
  const inputId = useId();
  const statusId = useId();
  const errorId = useId();
  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  const [tacitusIdInserito, setTacitusIdInserito] = useState(
    initialTacitusId ?? '',
  );
  const [submitError, setSubmitError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const preview = useRef<HTMLVideoElement>(null);
  const [scanning, setScanning] = useState(false);
  const toggleScan = () => {
    setSubmitError(undefined);
    if (!scanning) setTacitusIdInserito('');
    setScanning(!scanning);
  };
  useEffect(() => {
    if (!scanning || !preview.current) return;
    const fail = (message: string) => {
      setScanning(false);
      setSubmitError(message);
    };
    const receive = (raw: string) => {
      try {
        const id = raw.includes('#')
          ? parseContactLinkHash(new URL(raw).hash)
          : parseTacitusId(raw);
        if (!id) throw new Error();
        setTacitusIdInserito(id);
        setScanning(false);
      } catch {
        fail('Inquadra un codice QR di contatto Tacitus.');
      }
    };
    return startQrScanner(preview.current, receive, fail);
  }, [scanning]);

  const canPaste = canReadClipboard();
  const isOnline = connection === 'online';
  const connectionStatus =
    connection === 'connecting'
      ? 'Connessione in corso…'
      : connection === 'offline'
        ? 'Connessione assente.'
        : undefined;
  const modalDescription = initialTacitusId
    ? 'Hai aperto un link di contatto: conferma per inviare la richiesta.'
    : 'Inserisci un Tacitus ID o incolla un link di contatto.';
  const describedByIds = [
    connectionStatus ? statusId : undefined,
    submitError ? errorId : undefined,
  ]
    .filter(Boolean)
    .join(' ');

  const changeTacitusId = (event: ChangeEvent<HTMLInputElement>) => {
    setScanning(false);
    setTacitusIdInserito(event.target.value);
    if (submitError) setSubmitError(undefined);
  };

  const resetAndClose = () => {
    setTacitusIdInserito('');
    setSubmitError(undefined);
    onClose();
  };

  const handleCancel = () => {
    if (submitting || submittingRef.current) return;
    resetAndClose();
  };

  const changeOpen = (nextOpen: boolean) => {
    if (!nextOpen && !submitting && !submittingRef.current) {
      resetAndClose();
    }
  };

  const pasteClipboard = async () => {
    if (submitting || submittingRef.current) return;
    try {
      const raw = (await readTextFromClipboard()).trim();
      if (!mountedRef.current) return;
      if (!raw) {
        setSubmitError('Gli appunti sono vuoti.');
        return;
      }
      try {
        setTacitusIdInserito(extractTacitusIdInput(raw));
      } catch {
        setTacitusIdInserito(raw);
      }
      setSubmitError(undefined);
    } catch {
      if (!mountedRef.current) return;
      setSubmitError(
        'Impossibile leggere gli appunti. Incolla manualmente nel campo.',
      );
    }
  };

  const handlePaste = () => {
    setScanning(false);
    void pasteClipboard();
  };

  const submitContact = async () => {
    if (submitting || submittingRef.current || !isOnline) return;
    if (!tacitusIdInserito.trim()) {
      setSubmitError('Inserisci un Tacitus ID o un link di contatto.');
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(undefined);
    try {
      await creaIntento(tacitusIdInserito);
      if (!mountedRef.current) return;
      dispatch(avvisoMostrato('Richiesta di contatto inviata.'));
      resetAndClose();
    } catch (reason) {
      if (!mountedRef.current) return;
      const message =
        reason instanceof Error ? reason.message : 'Tacitus ID non valido.';
      setSubmitError(message);
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void submitContact();
  };

  return (
    <Modal
      open={open}
      onOpenChange={changeOpen}
      trigger={trigger}
      title="Aggiungi contatto"
      description={modalDescription}
      closeDisabled={submitting}
      footer={
        <div className="dialog-actions">
          <Button type="button" onClick={handleCancel} disabled={submitting}>
            Annulla
          </Button>
          <Button
            type="submit"
            form="add-contact-form"
            variant="primary"
            disabled={submitting || !isOnline || scanning}>
            {submitting ? 'Invio…' : 'Aggiungi'}
          </Button>
        </div>
      }>
      <form id="add-contact-form" onSubmit={submit} noValidate>
        <Button
          type="button"
          disabled={submitting}
          aria-expanded={scanning}
          onClick={toggleScan}>
          <ScanQrCode size={18} />
          {scanning ? 'Annulla scansione' : 'Scansiona codice QR'}
        </Button>
        {scanning && (
          <video
            ref={preview}
            className="device-qr-preview"
            muted
            playsInline
            aria-label="Anteprima fotocamera"
          />
        )}
        <div className="add-contact-field">
          <div className="add-contact-label-row">
            <label htmlFor={inputId}>Tacitus ID</label>
            {canPaste && (
              <Button
                type="button"
                variant="secondary"
                className="add-contact-paste"
                onClick={handlePaste}
                disabled={submitting}
                aria-label="Incolla dagli appunti">
                <ClipboardPaste size={15} aria-hidden="true" />
                Incolla
              </Button>
            )}
          </div>
          <TextInput
            id={inputId}
            value={tacitusIdInserito}
            onChange={changeTacitusId}
            placeholder="00000-00000-00000-00000-000000 o link"
            required
            disabled={submitting}
            aria-invalid={Boolean(submitError)}
            aria-describedby={describedByIds || undefined}
            autoFocus
          />
        </div>
        {connectionStatus && (
          <p id={statusId} className="settings-help" role="status">
            {connectionStatus}
          </p>
        )}
        {submitError && (
          <p id={errorId} className="error" role="alert">
            {submitError}
          </p>
        )}
      </form>
    </Modal>
  );
};

const AddContactDialog = (props: AddContactDialogProps) => {
  const handleClosedOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) props.onClose();
  };

  if (!props.open) {
    if (!props.trigger) return null;
    return (
      <Modal
        open={false}
        onOpenChange={handleClosedOpenChange}
        trigger={props.trigger}
        title="Aggiungi contatto">
        {null}
      </Modal>
    );
  }
  return <AddContactDialogBody {...props} />;
};

export default AddContactDialog;

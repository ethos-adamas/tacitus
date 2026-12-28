import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { ScanQrCode } from 'lucide-react';
import type { PayloadAccoppiamentoDispositivo } from '../../domain/sincronizzazioneDispositivi';
import { startPairingQrScanner } from '../../infrastructure/devices/pairingQrScanner';
import { Button } from '../kit/Button';
import { TextInput } from '../kit/Fields';

type DevicePairingFormProps = {
  busy: boolean;
  currentTacitusId?: string;
  onAuthorize: (
    code: string | PayloadAccoppiamentoDispositivo,
  ) => Promise<void>;
};

type PairingInput = {
  code: string;
  scanned?: PayloadAccoppiamentoDispositivo;
};

export const DevicePairingForm = ({
  busy,
  currentTacitusId,
  onAuthorize,
}: DevicePairingFormProps) => {
  const [input, setInput] = useState<PairingInput>({ code: '' });
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string>();
  const preview = useRef<HTMLVideoElement>(null);

  const handleScan = useEffectEvent(
    (code: string, scanned: PayloadAccoppiamentoDispositivo) => {
      setScanning(false);
      if (scanned.tacitusId !== currentTacitusId) {
        setError('Questo codice appartiene a un altro Tacitus ID.');
        return;
      }
      setInput({ code, scanned });
    },
  );
  const handleScanError = useEffectEvent((message: string) => {
    setScanning(false);
    setError(message);
  });

  useEffect(() => {
    if (!scanning || !preview.current) return;
    return startPairingQrScanner(preview.current, handleScan, handleScanError);
  }, [scanning]);

  const toggleScanner = () => {
    if (!scanning) setInput({ code: '' });
    setError(undefined);
    setScanning(!scanning);
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    setScanning(false);
    setInput({ code: event.target.value });
    setError(undefined);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || scanning || !input.code.trim()) return;
    setError(undefined);
    try {
      await onAuthorize(input.scanned ?? input.code);
      setInput({ code: '' });
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Aggiunta dispositivo non riuscita.',
      );
    }
  };

  return (
    <form className="device-pair-form" onSubmit={handleSubmit}>
      <Button
        type="button"
        disabled={busy && !scanning}
        aria-expanded={scanning}
        onClick={toggleScanner}>
        <ScanQrCode size={18} aria-hidden="true" />
        {scanning ? 'Annulla scansione' : 'Scansiona codice QR'}
      </Button>
      {scanning && (
        <>
          <p className="contact-settings-description" role="status">
            Inquadra il codice QR dell’altro dispositivo.
          </p>
          <video
            ref={preview}
            className="device-qr-preview"
            aria-label="Anteprima fotocamera"
            muted
            playsInline
          />
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <label htmlFor="pairing-code-input">Codice dispositivo</label>
      <TextInput
        id="pairing-code-input"
        value={input.code}
        onChange={handleChange}
        placeholder="Incolla il codice generato dall’altro dispositivo"
        disabled={busy}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
      />
      {input.scanned && (
        <p className="contact-settings-description" role="status">
          Conferma solo se riconosci il dispositivo{' '}
          <strong>{input.scanned.label}</strong>.
        </p>
      )}
      <Button
        type="submit"
        variant="primary"
        disabled={busy || scanning || !input.code.trim()}>
        Aggiungi dispositivo
      </Button>
    </form>
  );
};

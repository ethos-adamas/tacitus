import Brand from '../shell/Brand';
import { Copy, Laptop, Link2, RefreshCw, Settings } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { encode } from 'uqr';
import { useGestioneIdentitaLocale } from '../../application/hooks/useIdentitaLocale';
import {
  avvisoMostrato,
  erroreMostrato,
} from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { creaCodiceAccoppiamento } from '../../domain/sincronizzazioneDispositivi';
import {
  capturePendingContactLink,
  copyTextToClipboard,
  extractTacitusIdInput,
  readPendingContactLink,
} from '../../infrastructure/contacts/contactLink';
import { toBase64Url } from '../../infrastructure/encoding/base64Url';
import {
  createLinkedDeviceIdentity,
  type LinkedDeviceIdentity,
} from '../../infrastructure/identity/identityProvider';
import { probeLinkedDeviceAuthorization } from '../../infrastructure/relay/relayConnection';
import { Button } from '../kit/Button';
import { SettingsPopover } from '../kit/SettingsPopover';
import ThemeSelector from '../shell/ThemeSelector';
import { TextInput } from '../kit/Fields';
import { version } from '../../../package.json';

type SetupTab = 'create' | 'link';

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

const IdentitySetup = () => {
  const dispatch = useDispatch();
  const { collegaDispositivo, crea } = useGestioneIdentitaLocale();
  const error = useSelector(state => state.feedback.errore);
  const [activeTab, setActiveTab] = useState<SetupTab>('create');
  const [nickname, setNickname] = useState('');
  const [targetIdInput, setTargetIdInput] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('');
  const [pendingDevice, setPendingDevice] = useState<LinkedDeviceIdentity>();
  const [pairingCode, setPairingCode] = useState<string>();
  const [linkStatus, setLinkStatus] = useState<string>();
  const [linkError, setLinkError] = useState<string>();
  const [linkBusy, setLinkBusy] = useState(false);
  const [pendingLinkId] = useState(
    () => capturePendingContactLink() ?? readPendingContactLink(),
  );

  const pairingQr = useMemo(() => {
    if (!pairingCode) return undefined;
    const encoded = encode(pairingCode, { ecc: 'L', border: 2 });
    return {
      size: encoded.size,
      path: buildQrSvgPath(encoded.data),
    };
  }, [pairingCode]);

  const selectCreateTab = () => {
    setActiveTab('create');
    setLinkError(undefined);
  };

  const selectLinkTab = () => {
    setActiveTab('link');
    setLinkError(undefined);
  };

  const changeNickname = (event: ChangeEvent<HTMLInputElement>) => {
    setNickname(event.target.value.toLowerCase());
  };

  const changeTargetIdInput = (event: ChangeEvent<HTMLInputElement>) => {
    setTargetIdInput(event.target.value);
    if (linkError) setLinkError(undefined);
  };

  const changeDeviceLabel = (event: ChangeEvent<HTMLInputElement>) => {
    setDeviceLabel(event.target.value);
  };

  const submitIdentity = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await crea(nickname);
    } catch {
      dispatch(
        erroreMostrato(
          'Usa 3–24 caratteri: lettere minuscole, numeri o underscore.',
        ),
      );
    }
  };

  const submitGenerateLinkCode = async (event: FormEvent) => {
    event.preventDefault();
    setLinkError(undefined);
    setLinkStatus(undefined);
    let parsedTargetId;
    try {
      parsedTargetId = extractTacitusIdInput(targetIdInput);
    } catch {
      setLinkError(
        'Inserisci un Tacitus ID valido o incolla il link di contatto del dispositivo già autenticato.',
      );
      return;
    }
    setLinkBusy(true);
    try {
      const identity = await createLinkedDeviceIdentity(
        parsedTargetId,
        deviceLabel || 'Nuovo dispositivo',
      );
      const code = creaCodiceAccoppiamento({
        version: 1,
        deviceId: identity.deviceId,
        devicePublicKey: toBase64Url(identity.publicKey),
        label: identity.label,
      });
      setPendingDevice(identity);
      setPairingCode(code);
      setLinkStatus(
        'Codice generato! Approva questo codice sul dispositivo già autenticato in Impostazioni → Dispositivi collegati.',
      );
    } catch {
      setLinkError('Generazione del codice di collegamento non riuscita.');
    } finally {
      setLinkBusy(false);
    }
  };

  const attemptLinkConnection = useCallback(
    async (silent: boolean) => {
      if (!pendingDevice) return;
      if (!silent) {
        setLinkBusy(true);
        setLinkError(undefined);
      }
      try {
        const result = await probeLinkedDeviceAuthorization(pendingDevice);
        if (result.authorized) {
          await collegaDispositivo({
            ...pendingDevice,
            nickname: result.nickname,
          });
          return;
        }
        if (!silent) {
          setLinkStatus(result.reason);
        }
      } catch {
        if (!silent) {
          setLinkError('Verifica collegamento non riuscita.');
        }
      } finally {
        if (!silent) {
          setLinkBusy(false);
        }
      }
    },
    [collegaDispositivo, pendingDevice],
  );

  useEffect(() => {
    if (!pendingDevice) return;
    const timer = window.setInterval(() => {
      void attemptLinkConnection(true);
    }, 2_500);
    return () => window.clearInterval(timer);
  }, [attemptLinkConnection, pendingDevice]);

  const handleManualCheck = () => {
    void attemptLinkConnection(false);
  };

  const handleCopyPairingCode = async () => {
    if (!pairingCode) return;
    try {
      await copyTextToClipboard(pairingCode);
      dispatch(avvisoMostrato('Codice di collegamento copiato.'));
    } catch {
      setLinkError('Copia del codice non riuscita.');
    }
  };

  const handleResetPendingLink = () => {
    setPendingDevice(undefined);
    setPairingCode(undefined);
    setLinkStatus(undefined);
    setLinkError(undefined);
  };

  return (
    <>
      <SettingsPopover
        trigger={
          <Button
            variant="ghost"
            className="landing-settings icon-button"
            aria-label="Impostazioni Tacitus"
            title="Impostazioni Tacitus">
            <Settings size={22} aria-hidden="true" />
          </Button>
        }>
        <div className="settings-content">
          <ThemeSelector />
          <small className="settings-help">
            Tacitus v{version} · ethos-adamas
          </small>
        </div>
      </SettingsPopover>
      <main className="landing">
        <section className="identity-card">
          <Brand />
          <h1>Messaggistica privata senza account.</h1>
          <p>Le chiavi private non lasciano mai questo dispositivo.</p>
          {pendingLinkId && (
            <p className="identity-link-hint" role="status">
              Hai aperto un link di contatto: crea la tua Identità per inviare
              subito la richiesta.
            </p>
          )}
          <div
            className="group-tabs identity-setup-tabs"
            role="tablist"
            aria-label="Modalità di accesso">
            <button
              type="button"
              role="tab"
              className="group-tab"
              aria-selected={activeTab === 'create'}
              onClick={selectCreateTab}>
              Nuova Identità
            </button>
            <button
              type="button"
              role="tab"
              className="group-tab"
              aria-selected={activeTab === 'link'}
              onClick={selectLinkTab}>
              Collega dispositivo
            </button>
          </div>

          {activeTab === 'create' ? (
            <form onSubmit={submitIdentity}>
              <label>
                Nickname immutabile
                <TextInput
                  value={nickname}
                  onChange={changeNickname}
                  minLength={3}
                  maxLength={24}
                  pattern="[a-z0-9_]+"
                  required
                  aria-describedby="nickname-help"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoFocus
                />
              </label>
              <small id="nickname-help" className="settings-help">
                3–24 caratteri: lettere minuscole, numeri o underscore.
              </small>
              <Button type="submit" variant="primary">
                Crea Identità
              </Button>
            </form>
          ) : !pairingCode ? (
            <form onSubmit={submitGenerateLinkCode}>
              <label>
                Tacitus ID (o link) del dispositivo già autenticato
                <TextInput
                  value={targetIdInput}
                  onChange={changeTargetIdInput}
                  placeholder="Es. 2G2DX-6P175-0PJ6E-Q37T0-Q94YJC"
                  required
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  disabled={linkBusy}
                />
              </label>
              <label>
                Nome di questo dispositivo
                <TextInput
                  value={deviceLabel}
                  onChange={changeDeviceLabel}
                  placeholder="Es. Telefono, Laptop, Tablet"
                  maxLength={32}
                  disabled={linkBusy}
                />
              </label>
              <small className="settings-help">
                Questo dispositivo si collegherà allo stesso Tacitus ID e
                sincronizzerà le chat in E2EE direttamente dai tuoi altri
                dispositivi.
              </small>
              <Button type="submit" variant="primary" disabled={linkBusy}>
                <Link2 size={16} aria-hidden="true" />
                Genera codice di collegamento
              </Button>
            </form>
          ) : (
            <div className="device-pair-form">
              <p className="settings-help">
                1. Sul dispositivo già autenticato apri{' '}
                <strong>
                  Impostazioni → Dispositivi collegati &amp; Passkey
                </strong>{' '}
                e autorizza questo codice:
              </p>
              {pairingQr && (
                <div className="share-qr-card device-qr-card">
                  <svg
                    className="share-qr-svg"
                    viewBox={`0 0 ${pairingQr.size} ${pairingQr.size}`}
                    role="img"
                    aria-label="QR codice di collegamento dispositivo">
                    <rect
                      width={pairingQr.size}
                      height={pairingQr.size}
                      fill="#ffffff"
                    />
                    <path d={pairingQr.path} fill="#111111" />
                  </svg>
                </div>
              )}
              <div className="device-generated-code">
                <code data-testid="login-pairing-code">{pairingCode}</code>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={handleCopyPairingCode}
                  aria-label="Copia codice di collegamento">
                  <Copy size={16} aria-hidden="true" />
                </Button>
              </div>
              {linkStatus && (
                <p className="settings-help" role="status">
                  {linkStatus}
                </p>
              )}
              <Button
                type="button"
                variant="primary"
                disabled={linkBusy}
                onClick={handleManualCheck}>
                <RefreshCw size={16} aria-hidden="true" />
                Ho autorizzato — Connetti ora
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={linkBusy}
                onClick={handleResetPendingLink}>
                <Laptop size={16} aria-hidden="true" />
                Cambia Tacitus ID
              </Button>
            </div>
          )}

          {(error || linkError) && (
            <p className="error" role="alert">
              {linkError ?? error}
            </p>
          )}
        </section>
      </main>
    </>
  );
};

export default IdentitySetup;

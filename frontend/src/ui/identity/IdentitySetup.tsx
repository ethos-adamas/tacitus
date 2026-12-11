import Brand from '../shell/Brand';
import { GitHubLink } from '../shell/GitHubLink';
import { Copy, ScrollText, Settings } from 'lucide-react';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { encode } from 'uqr';
import { useChangelog } from '../../application/hooks/useChangelog';
import { useGestioneIdentitaLocale } from '../../application/hooks/useIdentitaLocale';
import {
  avvisoMostrato,
  erroreMostrato,
} from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { normalizzaNickname } from '../../domain/identitaLocale';
import { creaCodiceAccoppiamento } from '../../domain/sincronizzazioneDispositivi';
import {
  capturePendingContactLink,
  copyTextToClipboard,
  extractTacitusIdInput,
  readPendingContactLink,
} from '../../infrastructure/contacts/contactLink';
import { toBase64Url } from '../../infrastructure/encoding/base64Url';
import {
  createPendingDevicePairing,
  type PendingDevicePairing,
} from '../../infrastructure/identity/identityProvider';
import { probeLinkedDeviceAuthorization } from '../../infrastructure/relay/relayConnection';
import { Button } from '../kit/Button';
import { SettingsPopover } from '../kit/SettingsPopover';
import ThemeSelector from '../shell/ThemeSelector';
import { TextInput } from '../kit/Fields';

const ChangelogDialog = lazy(() => import('../shell/ChangelogDialog'));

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
  const { versioneCorrente, ultimaVersioneLetta, nonLetto, segnaComeLetto } =
    useChangelog();
  const error = useSelector(state => state.feedback.errore);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [hadUnreadOnOpen, setHadUnreadOnOpen] = useState(false);
  const [lastReadBeforeOpen, setLastReadBeforeOpen] = useState<
    string | undefined
  >(undefined);
  const settingsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const changelogTriggerRef = useRef<HTMLButtonElement | null>(null);
  const changelogSourceRef = useRef<'header' | 'settings'>('header');
  const [activeTab, setActiveTab] = useState<SetupTab>('create');
  const [nickname, setNickname] = useState('');
  const [targetIdInput, setTargetIdInput] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('');
  const [pendingDevice, setPendingDevice] = useState<PendingDevicePairing>();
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
    setNickname(event.target.value);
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
      await crea(normalizzaNickname(nickname));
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
        'Inserisci un Tacitus ID valido o incolla il link dell’altro dispositivo.',
      );
      return;
    }
    setLinkBusy(true);
    try {
      const pairing = await createPendingDevicePairing(
        parsedTargetId,
        deviceLabel || undefined,
      );
      const code = creaCodiceAccoppiamento({
        v: 2,
        deviceId: pairing.deviceId,
        devicePublicKey: toBase64Url(pairing.devicePublicKey),
        ephPublicKey: toBase64Url(pairing.ephPublicKey),
        label: pairing.label,
      });
      setPendingDevice(pairing);
      setPairingCode(code);
      setLinkStatus(
        'Codice generato. Aprilo sull’altro dispositivo in Dispositivi → Aggiungi un dispositivo.',
      );
    } catch {
      setLinkError('Generazione del codice non riuscita.');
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
          await collegaDispositivo(result.identity);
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

  const openChangelogFromHeader = () => {
    changelogSourceRef.current = 'header';
    setHadUnreadOnOpen(nonLetto);
    setLastReadBeforeOpen(ultimaVersioneLetta);
    segnaComeLetto();
    setChangelogOpen(true);
  };

  const openChangelogFromSettings = () => {
    changelogSourceRef.current = 'settings';
    setSettingsOpen(false);
    setHadUnreadOnOpen(nonLetto);
    setLastReadBeforeOpen(ultimaVersioneLetta);
    segnaComeLetto();
    setChangelogOpen(true);
  };

  const closeChangelog = () => setChangelogOpen(false);

  const restoreChangelogFocus = (event: Event) => {
    event.preventDefault();
    if (changelogSourceRef.current === 'header') {
      changelogTriggerRef.current?.focus();
      return;
    }
    settingsTriggerRef.current?.focus();
  };

  return (
    <>
      <div className="landing-actions">
        <GitHubLink />
        <Button
          ref={changelogTriggerRef}
          type="button"
          variant="ghost"
          className="icon-button changelog-trigger"
          onClick={openChangelogFromHeader}
          aria-label={
            nonLetto
              ? 'Novità della versione (nuove da leggere)'
              : 'Novità e cronologia delle versioni'
          }
          title={
            nonLetto
              ? 'Nuova versione disponibile — clicca per leggere le novità'
              : 'Novità e cronologia delle versioni'
          }
          data-unread={nonLetto ? 'true' : 'false'}>
          <ScrollText size={20} aria-hidden="true" />
          {nonLetto && (
            <span className="changelog-unread-dot" aria-hidden="true" />
          )}
        </Button>
        <SettingsPopover
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          trigger={
            <Button
              ref={settingsTriggerRef}
              variant="ghost"
              className="landing-settings icon-button"
              aria-label="Impostazioni Tacitus"
              title="Impostazioni Tacitus">
              <Settings size={22} aria-hidden="true" />
            </Button>
          }>
          {settingsOpen && (
            <div className="settings-content">
              <ThemeSelector />
              <div className="settings-footer">
                <Button
                  type="button"
                  variant="ghost"
                  className="settings-changelog-button"
                  onClick={openChangelogFromSettings}
                  data-unread={nonLetto ? 'true' : 'false'}>
                  <span>Tacitus v{versioneCorrente}</span>
                  <span
                    className={
                      nonLetto
                        ? 'changelog-status-badge unread'
                        : 'changelog-status-badge read'
                    }
                    data-status={nonLetto ? 'unread' : 'read'}>
                    {nonLetto ? 'Novità' : 'Letto'}
                  </span>
                </Button>
                <div className="settings-footer-actions">
                  <GitHubLink />
                </div>
              </div>
            </div>
          )}
        </SettingsPopover>
      </div>
      <main className="landing">
        <section className="identity-card">
          <Brand />
          <h1>Tacitus</h1>
          <p>Crea una nuova identità o aggiungi questo dispositivo.</p>
          {pendingLinkId && (
            <p className="identity-link-hint" role="status">
              Hai aperto un link di contatto: crea la tua identità per inviare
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
              Nuova identità
            </button>
            <button
              type="button"
              role="tab"
              className="group-tab"
              aria-selected={activeTab === 'link'}
              onClick={selectLinkTab}>
              Aggiungi dispositivo
            </button>
          </div>

          {activeTab === 'create' ? (
            <form onSubmit={submitIdentity}>
              <label>
                Nickname
                <TextInput
                  value={nickname}
                  onChange={changeNickname}
                  minLength={3}
                  maxLength={24}
                  pattern="[A-Za-z0-9_]+"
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
                Crea identità
              </Button>
            </form>
          ) : !pairingCode ? (
            <form onSubmit={submitGenerateLinkCode}>
              <label>
                Tacitus ID (o link) dell’altro dispositivo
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
                Questo dispositivo accederà allo stesso Tacitus ID.
              </small>
              <Button type="submit" variant="primary" disabled={linkBusy}>
                Genera codice
              </Button>
            </form>
          ) : (
            <div className="device-pair-form">
              <p className="settings-help">
                1. Sull’altro dispositivo apri <strong>Dispositivi</strong> e
                incolla questo codice:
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
                Connetti ora
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={linkBusy}
                onClick={handleResetPendingLink}>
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
      {changelogOpen && (
        <Suspense fallback={null}>
          <ChangelogDialog
            open={changelogOpen}
            onClose={closeChangelog}
            onCloseAutoFocus={restoreChangelogFocus}
            hadUnreadOnOpen={hadUnreadOnOpen}
            lastReadBeforeOpen={lastReadBeforeOpen}
          />
        </Suspense>
      )}
    </>
  );
};

export default IdentitySetup;

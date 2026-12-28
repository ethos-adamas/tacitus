import Brand from '../shell/Brand';
import { GitHubLink } from '../shell/GitHubLink';
import {
  ChangelogTriggerButton,
  SettingsFooter,
} from '../shell/SettingsFooter';
import { Settings } from 'lucide-react';
import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { useChangelog } from '../../application/hooks/useChangelog';
import { useDevicePairingFlow } from '../../application/hooks/useDevicePairingFlow';
import { useGestioneIdentitaLocale } from '../../application/hooks/useIdentitaLocale';
import {
  erroreMostrato,
  erroreNascosto,
} from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import {
  normalizzaNickname,
  validaNickname,
} from '../../domain/identitaLocale';
import { peekPendingContactLink } from '../../infrastructure/contacts/contactLink';
import { PairingCodePanel } from '../devices/PairingCodePanel';
import { Button } from '../kit/Button';
import { TextInput } from '../kit/Fields';
import { SegmentedTabs, type SegmentedTabOption } from '../kit/SegmentedTabs';
import { SettingsPopover } from '../kit/SettingsPopover';
import ThemeSelector from '../shell/ThemeSelector';

const ChangelogDialog = lazy(() => import('../shell/ChangelogDialog'));

type SetupTab = 'create' | 'link';

const IdentitySetup = () => {
  const dispatch = useDispatch();
  const { collegaDispositivo, crea } = useGestioneIdentitaLocale();
  const { versioneCorrente, ultimaVersioneLetta, nonLetto, segnaComeLetto } =
    useChangelog();
  const error = useSelector(state => state.feedback.errore);
  const createTabId = useId();
  const linkTabId = useId();
  const createPanelId = useId();
  const linkPanelId = useId();
  const setupTabOptions = useMemo<readonly SegmentedTabOption<SetupTab>[]>(
    () => [
      {
        value: 'create',
        label: 'Nuova identità',
        tabId: createTabId,
        panelId: createPanelId,
      },
      {
        value: 'link',
        label: 'Aggiungi dispositivo',
        tabId: linkTabId,
        panelId: linkPanelId,
      },
    ],
    [createPanelId, createTabId, linkPanelId, linkTabId],
  );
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
  const [creating, setCreating] = useState(false);
  const [targetIdInput, setTargetIdInput] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('');
  const [pendingLinkId, setPendingLinkId] = useState(() =>
    peekPendingContactLink(),
  );

  useEffect(() => {
    const handleHashChange = () => {
      setPendingLinkId(peekPendingContactLink());
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const pairing = useDevicePairingFlow({
    invalidTargetError:
      'Inserisci un Tacitus ID valido o incolla il link dell’altro dispositivo.',
    generatedStatus: 'In attesa di conferma dall’altro dispositivo…',
    generateFailureError: 'Generazione del codice non riuscita.',
    probeFailureError: 'Verifica collegamento non riuscita.',
    copySuccessMessage: 'Codice di collegamento copiato.',
    onAuthorized: collegaDispositivo,
  });

  const handleTabChange = (nextTab: SetupTab) => {
    setActiveTab(nextTab);
    pairing.clearError();
    if (error) dispatch(erroreNascosto());
  };

  const changeNickname = (event: ChangeEvent<HTMLInputElement>) => {
    setNickname(event.target.value);
    if (error) dispatch(erroreNascosto());
  };

  const changeTargetIdInput = (event: ChangeEvent<HTMLInputElement>) => {
    setTargetIdInput(event.target.value);
    if (pairing.error) pairing.clearError();
  };

  const changeDeviceLabel = (event: ChangeEvent<HTMLInputElement>) => {
    setDeviceLabel(event.target.value);
  };

  const createIdentity = async () => {
    if (creating) return;
    const validationError = validaNickname(nickname);
    if (validationError) {
      dispatch(erroreMostrato(validationError));
      return;
    }
    setCreating(true);
    try {
      await crea(normalizzaNickname(nickname));
    } catch (reason) {
      const message =
        reason instanceof Error && reason.message.trim().length > 0
          ? reason.message
          : 'Impossibile creare l’identità su questo dispositivo. Riprova.';
      dispatch(erroreMostrato(message));
    } finally {
      setCreating(false);
    }
  };

  const submitIdentity = (event: FormEvent) => {
    event.preventDefault();
    void createIdentity();
  };

  const submitGenerateLinkCode = async (event: FormEvent) => {
    event.preventDefault();
    await pairing.generate(targetIdInput, deviceLabel);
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
        <ChangelogTriggerButton
          ref={changelogTriggerRef}
          unread={nonLetto}
          onClick={openChangelogFromHeader}
        />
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
              <SettingsFooter
                version={versioneCorrente}
                unread={nonLetto}
                onOpenChangelog={openChangelogFromSettings}
              />
            </div>
          )}
        </SettingsPopover>
      </div>
      <main className="landing">
        <section className="identity-card">
          <Brand />
          <h1>Benvenuto su Tacitus</h1>
          <p className="identity-subtitle">
            Crea una nuova identità o aggiungi questo dispositivo.
          </p>
          <p className="identity-privacy-note">
            Nessun account, nessuna email o numero: le tue chat restano cifrate
            solo sui tuoi dispositivi.
          </p>
          {pendingLinkId && (
            <p className="identity-link-hint" role="status">
              {activeTab === 'create'
                ? 'Hai aperto un link di contatto: crea la tua identità per inviare subito la richiesta.'
                : 'Hai aperto un link di contatto: collega questo dispositivo per inviare subito la richiesta.'}
            </p>
          )}
          <SegmentedTabs
            ariaLabel="Modalità di accesso"
            className="identity-setup-tabs"
            options={setupTabOptions}
            value={activeTab}
            onChange={handleTabChange}
          />

          {activeTab === 'create' ? (
            <div
              role="tabpanel"
              id={createPanelId}
              aria-labelledby={createTabId}
              tabIndex={0}>
              <form onSubmit={submitIdentity} noValidate>
                <label>
                  Nickname
                  <TextInput
                    value={nickname}
                    onChange={changeNickname}
                    minLength={3}
                    maxLength={24}
                    pattern="[A-Za-z0-9_]+"
                    required
                    disabled={creating}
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
                <Button type="submit" variant="primary" disabled={creating}>
                  {creating ? 'Creazione…' : 'Crea identità'}
                </Button>
              </form>
            </div>
          ) : (
            <div
              role="tabpanel"
              id={linkPanelId}
              aria-labelledby={linkTabId}
              tabIndex={0}>
              {!pairing.pairingCode ? (
                <form onSubmit={submitGenerateLinkCode} noValidate>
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
                      disabled={pairing.busy}
                    />
                  </label>
                  <label>
                    Nome di questo dispositivo
                    <TextInput
                      value={deviceLabel}
                      onChange={changeDeviceLabel}
                      placeholder="Es. Telefono, Laptop, Tablet"
                      maxLength={32}
                      disabled={pairing.busy}
                    />
                  </label>
                  <small className="settings-help">
                    Questo dispositivo accederà allo stesso Tacitus ID.
                  </small>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={pairing.busy}>
                    {pairing.busy ? 'Generazione…' : 'Genera codice'}
                  </Button>
                </form>
              ) : (
                <PairingCodePanel
                  instruction={
                    <>
                      Sull’altro dispositivo apri <strong>Dispositivi</strong> →{' '}
                      <strong>Aggiungi un dispositivo</strong>. Scansiona il QR
                      o incolla il codice, poi conferma.
                    </>
                  }
                  instructionClassName="settings-help"
                  pairingCode={pairing.pairingCode}
                  codeTestId="login-pairing-code"
                  qrLabel="QR codice di collegamento dispositivo"
                  copyAriaLabel="Copia codice di collegamento"
                  status={pairing.status}
                  busy={pairing.busy}
                  confirmLabel={pairing.busy ? 'Verifica…' : 'Connetti ora'}
                  cancelLabel="Cambia Tacitus ID"
                  onCopy={pairing.copyCode}
                  onConfirm={pairing.checkNow}
                  onCancel={pairing.reset}
                />
              )}
            </div>
          )}

          {(error || pairing.error) && (
            <p className="error" role="alert">
              {pairing.error ?? error}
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

import Brand from '../shell/Brand';
import { GitHubLink } from '../shell/GitHubLink';
import { ScrollText, Settings } from 'lucide-react';
import {
  lazy,
  Suspense,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { useChangelog } from '../../application/hooks/useChangelog';
import { useDevicePairingFlow } from '../../application/hooks/useDevicePairingFlow';
import { useGestioneIdentitaLocale } from '../../application/hooks/useIdentitaLocale';
import { erroreMostrato } from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { normalizzaNickname } from '../../domain/identitaLocale';
import {
  capturePendingContactLink,
  readPendingContactLink,
} from '../../infrastructure/contacts/contactLink';
import { PairingCodePanel } from '../devices/PairingCodePanel';
import { Button } from '../kit/Button';
import { TextInput } from '../kit/Fields';
import { SegmentedTabs, type SegmentedTabOption } from '../kit/SegmentedTabs';
import { SettingsPopover } from '../kit/SettingsPopover';
import ThemeSelector from '../shell/ThemeSelector';

const ChangelogDialog = lazy(() => import('../shell/ChangelogDialog'));

type SetupTab = 'create' | 'link';

const SETUP_TAB_OPTIONS: readonly SegmentedTabOption<SetupTab>[] = [
  { value: 'create', label: 'Nuova identità' },
  { value: 'link', label: 'Aggiungi dispositivo' },
];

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
  const [pendingLinkId] = useState(
    () => capturePendingContactLink() ?? readPendingContactLink(),
  );

  const pairing = useDevicePairingFlow({
    invalidTargetError:
      'Inserisci un Tacitus ID valido o incolla il link dell’altro dispositivo.',
    generatedStatus:
      'Codice generato. Aprilo sull’altro dispositivo in Dispositivi → Aggiungi un dispositivo.',
    generateFailureError: 'Generazione del codice non riuscita.',
    probeFailureError: 'Verifica collegamento non riuscita.',
    copySuccessMessage: 'Codice di collegamento copiato.',
    onAuthorized: collegaDispositivo,
  });

  const handleTabChange = (nextTab: SetupTab) => {
    setActiveTab(nextTab);
    pairing.clearError();
  };

  const changeNickname = (event: ChangeEvent<HTMLInputElement>) => {
    setNickname(event.target.value);
  };

  const changeTargetIdInput = (event: ChangeEvent<HTMLInputElement>) => {
    setTargetIdInput(event.target.value);
    if (pairing.error) pairing.clearError();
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
          <SegmentedTabs
            ariaLabel="Modalità di accesso"
            className="identity-setup-tabs"
            options={SETUP_TAB_OPTIONS}
            value={activeTab}
            onChange={handleTabChange}
          />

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
          ) : !pairing.pairingCode ? (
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
              <Button type="submit" variant="primary" disabled={pairing.busy}>
                Genera codice
              </Button>
            </form>
          ) : (
            <PairingCodePanel
              instruction={
                <>
                  1. Sull’altro dispositivo apri <strong>Dispositivi</strong> e
                  incolla questo codice:
                </>
              }
              instructionClassName="settings-help"
              pairingCode={pairing.pairingCode}
              codeTestId="login-pairing-code"
              qrLabel="QR codice di collegamento dispositivo"
              copyAriaLabel="Copia codice di collegamento"
              status={pairing.status}
              busy={pairing.busy}
              confirmLabel="Connetti ora"
              cancelLabel="Cambia Tacitus ID"
              onCopy={pairing.copyCode}
              onConfirm={pairing.checkNow}
              onCancel={pairing.reset}
            />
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

import { lazy, Suspense, useRef, useState } from 'react';
import { Copy, Laptop, Lock, QrCode, ScrollText, Settings } from 'lucide-react';
import { useChangelog } from '../../application/hooks/useChangelog';
import { ricezioneFotoCambiata } from '../../application/store/albumSlice';
import { messaggiSalvatiSelezionati } from '../../application/store/eventi';
import Brand from './Brand';
import { GitHubLink } from './GitHubLink';
import { useGestioneIdentitaLocale } from '../../application/hooks/useIdentitaLocale';
import { useImpostazioniNotifiche } from '../../application/hooks/useNotifications';
import {
  avvisoMostrato,
  erroreMostrato,
} from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { copyTacitusId } from '../../infrastructure/clipboard/clipboard';
import { isIosBrowserNotInstalled } from '../../infrastructure/notifications/webPush';
import { Button } from '../kit/Button';
import { CheckboxField } from '../kit/Fields';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { SettingsPopover } from '../kit/SettingsPopover';
import ThemeSelector from './ThemeSelector';

const ChangelogDialog = lazy(() => import('./ChangelogDialog'));
const ShareIdentityDialog = lazy(
  () => import('../contacts/ShareIdentityDialog'),
);
const LinkedDevicesDialog = lazy(
  () => import('../devices/LinkedDevicesDialog'),
);
const AppLockSettingsDialog = lazy(
  () => import('../identity/AppLockSettingsDialog'),
);
const ChangeNicknameDialog = lazy(
  () => import('../identity/ChangeNicknameDialog'),
);

const AppHeader = () => {
  const dispatch = useDispatch();
  const fotoAbilitate = useSelector(state => state.album.preferenze.abilitate);
  const connection = useSelector(state => state.connessioneRelay);
  const identitaState = useSelector(state => state.identitaLocale);
  const savedMessagesOpen = useSelector(state => state.messaggiSalvati.aperta);
  const contactsCollapsed = useSelector(
    state => state.navigazione.contattiRidotti,
  );
  const { blocca, cancella } = useGestioneIdentitaLocale();
  const { cambiaNotifiche, cambiaSuonoNotifiche, notifiche } =
    useImpostazioniNotifiche();
  const { versioneCorrente, ultimaVersioneLetta, nonLetto, segnaComeLetto } =
    useChangelog();
  const [notificationsPending, setNotificationsPending] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [changeNicknameOpen, setChangeNicknameOpen] = useState(false);
  const [appLockOpen, setAppLockOpen] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [hadUnreadOnOpen, setHadUnreadOnOpen] = useState(false);
  const [lastReadBeforeOpen, setLastReadBeforeOpen] = useState<
    string | undefined
  >(undefined);
  const notificationsPendingRef = useRef(false);
  const settingsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const shareTriggerRef = useRef<HTMLButtonElement | null>(null);
  const shareSourceRef = useRef<'settings' | 'footer'>('settings');
  const changelogTriggerRef = useRef<HTMLButtonElement | null>(null);
  const changelogSourceRef = useRef<'header' | 'settings'>('header');

  const openShare = () => {
    shareSourceRef.current = 'settings';
    setSettingsOpen(false);
    setShareOpen(true);
  };
  const openShareFromFooter = () => {
    shareSourceRef.current = 'footer';
    setShareOpen(true);
  };
  const closeShare = () => setShareOpen(false);
  const restoreSettingsFocus = (event: Event) => {
    event.preventDefault();
    settingsTriggerRef.current?.focus();
  };
  const restoreShareFocus = (event: Event) => {
    event.preventDefault();
    if (shareSourceRef.current === 'footer') {
      shareTriggerRef.current?.focus();
      return;
    }
    settingsTriggerRef.current?.focus();
  };
  const openChangeNickname = () => {
    setSettingsOpen(false);
    setChangeNicknameOpen(true);
  };
  const closeChangeNickname = () => setChangeNicknameOpen(false);
  const openAppLock = () => {
    setSettingsOpen(false);
    setAppLockOpen(true);
  };
  const closeAppLock = () => setAppLockOpen(false);
  const openDevices = () => {
    setSettingsOpen(false);
    setDevicesOpen(true);
  };
  const closeDevices = () => setDevicesOpen(false);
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
  const lockNow = () => {
    setSettingsOpen(false);
    blocca();
  };
  const openSavedMessages = () => dispatch(messaggiSalvatiSelezionati(true));

  if (identitaState.stato !== 'pronta') {
    throw new Error('Identità locale assente nell’applicazione autenticata.');
  }
  const identity = identitaState.identita;
  const appLockEnabled = identitaState.appLockAttivo;

  const shareIdentity = async () => {
    try {
      await copyTacitusId(identity.tacitusId);
      dispatch(avvisoMostrato('Tacitus ID copiato.'));
    } catch {
      dispatch(erroreMostrato('Copia del Tacitus ID non riuscita.'));
    }
  };

  const togglePhotos = (enabled: boolean) =>
    dispatch(ricezioneFotoCambiata(enabled));

  const iosInstallHint = isIosBrowserNotInstalled();

  const changeNotifications = async (nextChecked: boolean) => {
    if (
      nextChecked === notifiche.abilitate ||
      notificationsPendingRef.current ||
      iosInstallHint ||
      notifiche.permesso === 'denied' ||
      notifiche.permesso === 'unsupported'
    )
      return;
    notificationsPendingRef.current = true;
    setNotificationsPending(true);
    try {
      await cambiaNotifiche();
    } catch {
      dispatch(erroreMostrato('Configurazione delle notifiche non riuscita.'));
    } finally {
      notificationsPendingRef.current = false;
      setNotificationsPending(false);
    }
  };

  const notificationsHelp = notificationsPending
    ? 'Richiesta del permesso…'
    : iosInstallHint
      ? 'Su iPhone/iPad, aggiungi Tacitus alla schermata Home (Condividi → Aggiungi alla schermata Home) per attivare le notifiche push.'
      : notifiche.permesso === 'denied'
        ? 'Notifiche bloccate: consentile nelle impostazioni del browser.'
        : notifiche.permesso === 'unsupported'
          ? 'Notifiche non supportate in questo ambiente.'
          : notifiche.abilitate && notifiche.pushStato === 'sincronizzazione'
            ? 'Attivazione notifiche push in corso…'
            : notifiche.abilitate && notifiche.pushStato === 'attiva'
              ? 'Notifiche attive anche ad app chiusa.'
              : notifiche.abilitate && notifiche.pushStato === 'errore'
                ? (notifiche.pushErrore ??
                  'Le notifiche sono disponibili ad app aperta.')
                : undefined;
  const notificationsDisabled =
    notificationsPending ||
    iosInstallHint ||
    notifiche.permesso === 'denied' ||
    notifiche.permesso === 'unsupported';
  const soundDisabled = !notifiche.abilitate || notificationsDisabled;

  const changeNotificationSound = (nextChecked: boolean) => {
    if (soundDisabled) return;
    cambiaSuonoNotifiche(nextChecked);
  };

  return (
    <>
      <header className="app-header">
        <Brand />
        <div className="app-header-actions">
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
                className="icon-button"
                aria-label="Impostazioni"
                title="Impostazioni">
                <Settings size={22} aria-hidden="true" />
                {contactsCollapsed && nonLetto && (
                  <span className="changelog-unread-dot" aria-hidden="true" />
                )}
              </Button>
            }>
            {settingsOpen && (
              <div className="settings-content">
                <div className="identity">
                  <strong>{identity.nickname}</strong>
                  <code>{identity.tacitusId}</code>
                  <div className="identity-actions">
                    <Button variant="primary" onClick={openShare}>
                      <QrCode size={18} aria-hidden="true" />
                      Mostra QR e link
                    </Button>
                    <Button onClick={shareIdentity}>
                      <Copy size={18} aria-hidden="true" />
                      Copia Tacitus ID
                    </Button>
                    <Button onClick={openChangeNickname}>
                      Cambia nickname
                    </Button>
                  </div>
                </div>
                <ThemeSelector />
                <CheckboxField
                  checked={fotoAbilitate}
                  label="Ricevi foto e file"
                  onCheckedChange={togglePhotos}
                />
                <CheckboxField
                  id="notifications-setting"
                  label="Notifiche"
                  checked={notifiche.abilitate}
                  disabled={notificationsDisabled}
                  onCheckedChange={changeNotifications}
                  descriptionId={
                    notificationsHelp ? 'notifications-help' : undefined
                  }
                />
                {notificationsHelp && (
                  <p id="notifications-help" className="settings-help">
                    {notificationsHelp}
                  </p>
                )}
                <CheckboxField
                  id="notifications-sound-setting"
                  label="Suono notifiche"
                  checked={notifiche.suonoAbilitato}
                  disabled={soundDisabled}
                  onCheckedChange={changeNotificationSound}
                />
                <div className="settings-security-actions">
                  <Button type="button" onClick={openDevices}>
                    <Laptop size={16} aria-hidden="true" />
                    Dispositivi
                  </Button>
                  <Button type="button" onClick={openAppLock}>
                    <Lock size={16} aria-hidden="true" />
                    {appLockEnabled
                      ? 'Blocco con passcode (attivo)'
                      : 'Blocco con passcode'}
                  </Button>
                  {appLockEnabled && (
                    <Button type="button" variant="ghost" onClick={lockNow}>
                      Blocca ora
                    </Button>
                  )}
                </div>
                <ConfirmDialog
                  trigger={<Button variant="danger">Cancella dati</Button>}
                  title="Cancellare definitivamente i dati?"
                  description="Cancella identità, contatti e conversazioni da questo dispositivo."
                  confirmLabel="Cancella definitivamente"
                  onConfirm={cancella}
                />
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
      </header>
      <footer
        className={`local-identity${savedMessagesOpen ? ' selected' : ''}`}
        data-connection={connection}>
        <button
          type="button"
          className="local-identity-trigger"
          onClick={openSavedMessages}
          aria-label={`Messaggi salvati (${identity.nickname})${connection === 'offline' ? ', Offline' : connection === 'connecting' ? ', Connessione in corso' : ''}`}
          aria-pressed={savedMessagesOpen}
          title="Apri messaggi salvati">
          <span className="avatar" aria-hidden="true">
            {identity.nickname[0].toUpperCase()}
          </span>
          <span className="identity-summary">
            <strong>{identity.nickname}</strong>
            {connection !== 'online' && (
              <span className={`connection ${connection}`}>
                {connection === 'connecting' ? 'Connessione…' : 'Offline'}
              </span>
            )}
          </span>
        </button>
        <Button
          ref={shareTriggerRef}
          className="copy-identity icon-button"
          variant="ghost"
          onClick={openShareFromFooter}
          aria-label="Condividi il tuo contatto"
          title="Mostra QR e link di contatto">
          <QrCode size={22} aria-hidden="true" />
        </Button>
      </footer>
      {shareOpen && (
        <Suspense fallback={null}>
          <ShareIdentityDialog
            open={shareOpen}
            onClose={closeShare}
            onCloseAutoFocus={restoreShareFocus}
            nickname={identity.nickname}
            tacitusId={identity.tacitusId}
          />
        </Suspense>
      )}
      {changeNicknameOpen && (
        <Suspense fallback={null}>
          <ChangeNicknameDialog
            open={changeNicknameOpen}
            onClose={closeChangeNickname}
            onCloseAutoFocus={restoreSettingsFocus}
          />
        </Suspense>
      )}
      {appLockOpen && (
        <Suspense fallback={null}>
          <AppLockSettingsDialog
            open={appLockOpen}
            onClose={closeAppLock}
            onCloseAutoFocus={restoreSettingsFocus}
          />
        </Suspense>
      )}
      {devicesOpen && (
        <Suspense fallback={null}>
          <LinkedDevicesDialog
            open={devicesOpen}
            onClose={closeDevices}
            onCloseAutoFocus={restoreSettingsFocus}
          />
        </Suspense>
      )}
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

export default AppHeader;

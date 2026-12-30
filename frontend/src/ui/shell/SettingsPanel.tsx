import { useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Bell,
  ChevronRight,
  Copy,
  HardDrive,
  Laptop,
  Lock,
  Palette,
  QrCode,
  Shield,
} from 'lucide-react';
import { ricezioneFotoCambiata } from '../../application/store/albumSlice';
import {
  avvisoMostrato,
  erroreMostrato,
} from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import type { IdentitaLocale } from '../../domain/identitaLocale';
import { copyTacitusId } from '../../infrastructure/clipboard/clipboard';
import { ProfilePhoto } from '../identity/ProfilePhoto';
import { ProfilePhotoSettings } from '../identity/ProfilePhotoSettings';
import { Button } from '../kit/Button';
import { CheckboxField } from '../kit/Fields';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { ChatSettings, PrivacySettings } from './ChatSettings';

const categories = [
  { title: 'Identità', icon: null },
  { title: 'Aspetto e chat', icon: Palette },
  { title: 'Notifiche', icon: Bell },
  { title: 'Privacy e sicurezza', icon: Shield },
  { title: 'Dati e archiviazione', icon: HardDrive },
] as const;

type Category = (typeof categories)[number]['title'];

type SettingsPanelProps = {
  headingId: string;
  identity: IdentitaLocale;
  appLockEnabled: boolean;
  onShare: () => void;
  onChangeNickname: () => void;
  onOpenDevices: () => void;
  onOpenStorage: () => void;
  onOpenAppLock: () => void;
  onLock: () => void;
  onDelete: () => Promise<void>;
  notifications: ReactNode;
  footer: ReactNode;
};

export const SettingsPanel = ({
  headingId,
  identity,
  appLockEnabled,
  onShare,
  onChangeNickname,
  onOpenDevices,
  onOpenStorage,
  onOpenAppLock,
  onLock,
  onDelete,
  notifications,
  footer,
}: SettingsPanelProps) => {
  const [{ page, focus }, navigate] = useState<{
    page?: Category;
    focus?: Category;
  }>({});
  const dispatch = useDispatch();
  const photosEnabled = useSelector(state => state.album.preferenze.abilitate);
  const nicknameId = `${headingId}-nickname`;
  const back = () => navigate({ focus: page });
  const togglePhotos = (enabled: boolean) =>
    dispatch(ricezioneFotoCambiata(enabled));
  const copyId = async () => {
    try {
      await copyTacitusId(identity.tacitusId);
      dispatch(avvisoMostrato('Tacitus ID copiato.'));
    } catch {
      dispatch(erroreMostrato('Copia del Tacitus ID non riuscita.'));
    }
  };

  if (!page) {
    return (
      <>
        <h2 id={headingId} className="settings-heading">
          Impostazioni Tacitus
        </h2>
        <nav className="settings-categories" aria-labelledby={headingId}>
          {categories.map(({ title, icon: Icon }) => {
            const open = () => navigate({ page: title });
            return (
              <Button
                key={title}
                variant="ghost"
                className="settings-row"
                aria-label={title}
                aria-describedby={Icon ? undefined : nicknameId}
                autoFocus={focus === title}
                onClick={open}>
                {Icon ? (
                  <>
                    <Icon size={20} aria-hidden="true" />
                    {title}
                  </>
                ) : (
                  <>
                    <span className="avatar" data-private aria-hidden="true">
                      <ProfilePhoto name={identity.nickname} />
                    </span>
                    <span className="settings-identity">
                      <strong id={nicknameId} data-private>
                        {identity.nickname}
                      </strong>
                      {title}
                    </span>
                  </>
                )}
                <ChevronRight size={16} aria-hidden="true" />
              </Button>
            );
          })}
          <Button
            variant="ghost"
            className="settings-row"
            aria-haspopup="dialog"
            onClick={onOpenDevices}>
            <Laptop size={20} aria-hidden="true" />
            Dispositivi
            <ChevronRight size={16} aria-hidden="true" />
          </Button>
        </nav>
        {footer}
      </>
    );
  }

  const pages: Record<Category, ReactNode> = {
    Identità: (
      <>
        <div className="identity" data-private>
          <strong>{identity.nickname}</strong>
          <code>{identity.tacitusId}</code>
          <ProfilePhotoSettings
            key={identity.tacitusId}
            name={identity.nickname}
          />
        </div>
        <div className="identity-actions">
          <Button variant="primary" onClick={onShare}>
            <QrCode size={18} aria-hidden="true" />
            Mostra QR e link
          </Button>
          <Button onClick={copyId}>
            <Copy size={18} aria-hidden="true" />
            Copia Tacitus ID
          </Button>
          <Button onClick={onChangeNickname}>Cambia nickname</Button>
        </div>
      </>
    ),
    'Aspetto e chat': <ChatSettings />,
    Notifiche: notifications,
    'Privacy e sicurezza': (
      <>
        <PrivacySettings />
        <div className="settings-security-actions">
          <Button onClick={onOpenAppLock}>
            <Lock size={16} aria-hidden="true" />
            {appLockEnabled
              ? 'Blocco con passcode (attivo)'
              : 'Blocco con passcode'}
          </Button>
          {appLockEnabled && (
            <Button variant="ghost" onClick={onLock}>
              Blocca ora
            </Button>
          )}
        </div>
      </>
    ),
    'Dati e archiviazione': (
      <>
        <CheckboxField
          checked={photosEnabled}
          label="Ricevi foto e file"
          onCheckedChange={togglePhotos}
        />
        <Button onClick={onOpenStorage}>
          <HardDrive size={16} aria-hidden="true" />
          Gestisci spazio
        </Button>
        <ConfirmDialog
          trigger={<Button variant="danger">Cancella dati</Button>}
          title="Cancellare definitivamente i dati?"
          description="Cancella identità, contatti e conversazioni da questo dispositivo."
          confirmLabel="Cancella definitivamente"
          onConfirm={onDelete}
        />
      </>
    ),
  };

  return (
    <>
      <div className="settings-page-heading">
        <Button
          variant="ghost"
          className="icon-button"
          aria-label="Indietro"
          aria-describedby={headingId}
          title="Indietro"
          autoFocus
          onClick={back}>
          <ArrowLeft size={20} aria-hidden="true" />
        </Button>
        <h2 id={headingId} className="settings-heading">
          {page}
        </h2>
      </div>
      <div className="settings-content">{pages[page]}</div>
    </>
  );
};

import {
  forwardRef,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ComponentPropsWithoutRef,
  type FormEvent,
  type ReactElement,
} from 'react';
import { Ellipsis, PenLine } from 'lucide-react';
import { useStatoChatArchiviata } from '../../application/hooks/useChatArchiviate';
import { useStatoChatFissata } from '../../application/hooks/useChatFissate';
import { useRelazioni } from '../../application/hooks/useRelazioni';
import { useSelector } from '../../application/store/hooks';
import { chiaveChatContatto } from '../../domain/elencoChat';
import type { Messaggio } from '../../domain/messaggi';
import {
  haNicknameLocale,
  MAX_LOCAL_NICKNAME_LENGTH,
  nomeVisualizzatoContatto,
  normalizzaNicknameLocale,
  validaNicknameLocale,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import { ProfilePhoto } from '../identity/ProfilePhoto';
import { Button } from '../kit/Button';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { CheckboxField, TextInput } from '../kit/Fields';
import { Modal } from '../kit/Modal';
import { SegmentedTabs, type SegmentedTabOption } from '../kit/SegmentedTabs';
import { AlbumConsent } from '../conversation/Album';
import ChatMediaSection from '../conversation/ChatMediaSection';
import { ContactMute } from './ChatMute';
import { contactField } from './contactField';

type ContactSettingsTab = 'general' | 'media' | 'management';

const EMPTY_MESSAGES: readonly Messaggio[] = [];

type ContactSettingsDialogProps = {
  tacitusId: TacitusId;
  nickname: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onJumpToMessage?: (messageId: string) => void;
  trigger?: ReactElement | null;
};

const ContactSettingsDefaultTrigger = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<typeof Button> & {
    nickname: string;
    tacitusId: TacitusId;
  }
>(({ nickname, tacitusId, ...buttonProps }, ref) => {
  const displayName = useSelector(state => {
    const contatto = state.relazioni.contatti[tacitusId];
    return contatto ? nomeVisualizzatoContatto(contatto) : nickname;
  });
  return (
    <Button
      ref={ref}
      type="button"
      variant="ghost"
      className="contact-settings-trigger icon-button"
      aria-label="Impostazioni del contatto"
      title={`Opzioni di ${displayName}`}
      {...buttonProps}>
      <Ellipsis size={22} aria-hidden="true" />
    </Button>
  );
});

type ContactSettingsDialogBodyProps = {
  tacitusId: TacitusId;
  nickname: string;
  onJumpToMessage?: (messageId: string) => void;
};

const ContactSettingsDialogBody = ({
  nickname,
  onJumpToMessage,
  tacitusId,
}: ContactSettingsDialogBodyProps) => {
  const [activeTab, setActiveTab] = useState<ContactSettingsTab>('general');
  const [editingLocalNickname, setEditingLocalNickname] = useState(false);
  const [draftLocalNickname, setDraftLocalNickname] = useState('');
  const [localNicknameError, setLocalNicknameError] = useState<string>();
  const inputRef = useRef<HTMLInputElement>(null);
  const focusFrameRef = useRef<number | undefined>(undefined);
  const inputId = useId();
  const helpId = useId();
  const errorId = useId();
  const generalTabId = useId();
  const mediaTabId = useId();
  const managementTabId = useId();
  const generalPanelId = useId();
  const mediaPanelId = useId();
  const managementPanelId = useId();
  const { bloccaContatto, impostaNicknameLocale, rimuoviContatto } =
    useRelazioni();
  const chatKey = chiaveChatContatto(tacitusId);
  const { alternaFissaChat, fissata } = useStatoChatFissata(chatKey);
  const { alternaArchiviaChat, archiviata } = useStatoChatArchiviata(chatKey);
  const contatto = useSelector(state => state.relazioni.contatti[tacitusId]);
  const ricezioneGlobale = useSelector(
    state => state.album.preferenze.abilitate,
  );
  const messages = useSelector(
    state =>
      state.conversazioni.perContatto[tacitusId]?.messaggi ?? EMPTY_MESSAGES,
  );
  const error = useSelector(state => state.feedback.errore);

  const tabOptions = useMemo<readonly SegmentedTabOption<ContactSettingsTab>[]>(
    () => [
      {
        value: 'general',
        label: 'Generali',
        tabId: generalTabId,
        panelId: generalPanelId,
      },
      {
        value: 'media',
        label: 'Media',
        tabId: mediaTabId,
        panelId: mediaPanelId,
      },
      {
        value: 'management',
        label: 'Gestione',
        tabId: managementTabId,
        panelId: managementPanelId,
      },
    ],
    [
      generalPanelId,
      generalTabId,
      managementPanelId,
      managementTabId,
      mediaPanelId,
      mediaTabId,
    ],
  );

  const originalNickname = contatto?.nickname ?? nickname;
  const currentLocalNickname = contatto?.nicknameLocale;
  const displayName = contatto ? nomeVisualizzatoContatto(contatto) : nickname;
  const isRenamed = contatto ? haNicknameLocale(contatto) : false;

  const normalizedDraft = normalizzaNicknameLocale(draftLocalNickname);
  const effectiveDraft =
    normalizedDraft && normalizedDraft !== originalNickname
      ? normalizedDraft
      : undefined;
  const unchanged =
    effectiveDraft === (isRenamed ? currentLocalNickname : undefined);

  useEffect(() => {
    return () => {
      if (focusFrameRef.current !== undefined) {
        cancelAnimationFrame(focusFrameRef.current);
      }
    };
  }, []);

  const resetLocalNicknameEditor = () => {
    if (focusFrameRef.current !== undefined) {
      cancelAnimationFrame(focusFrameRef.current);
      focusFrameRef.current = undefined;
    }
    setEditingLocalNickname(false);
    setDraftLocalNickname('');
    setLocalNicknameError(undefined);
  };

  const openLocalNicknameEditor = () => {
    setDraftLocalNickname(isRenamed ? (currentLocalNickname ?? '') : '');
    setLocalNicknameError(undefined);
    setEditingLocalNickname(true);
    if (focusFrameRef.current !== undefined) {
      cancelAnimationFrame(focusFrameRef.current);
    }
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = undefined;
      inputRef.current?.focus();
    });
  };

  const cancelLocalNicknameEdit = () => {
    resetLocalNicknameEditor();
  };

  const handleLocalNicknameChange = (event: ChangeEvent<HTMLInputElement>) => {
    setDraftLocalNickname(event.target.value);
    if (localNicknameError) {
      setLocalNicknameError(undefined);
    }
  };

  const handleSaveLocalNickname = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validationError = validaNicknameLocale(draftLocalNickname);
    if (validationError) {
      setLocalNicknameError(validationError);
      inputRef.current?.focus();
      return;
    }
    if (unchanged) return;
    impostaNicknameLocale(tacitusId, draftLocalNickname);
    resetLocalNicknameEditor();
  };

  const handleResetLocalNickname = () => {
    impostaNicknameLocale(tacitusId, '');
    resetLocalNicknameEditor();
  };

  const handleTogglePinned = (checked: boolean) => {
    if (checked !== fissata) {
      alternaFissaChat();
    }
  };
  const handleToggleArchived = (checked: boolean) => {
    if (checked !== archiviata) {
      alternaArchiviaChat();
    }
  };
  const removeContact = () => rimuoviContatto(tacitusId);
  const blockContact = () => bloccaContatto(tacitusId);

  return (
    <>
      <div data-private className="contact-identity">
        <div className="contact-identity-header">
          <span
            className="avatar"
            data-field={contactField(tacitusId)}
            aria-hidden="true">
            <ProfilePhoto tacitusId={tacitusId} name={displayName} />
          </span>
          <strong className="contact-identity-name">{displayName}</strong>
          {isRenamed && (
            <PenLine
              size={14}
              className="contact-renamed-icon"
              aria-hidden="true"
            />
          )}
        </div>
        {isRenamed && (
          <p className="contact-original-nickname">
            Nickname originale: <span>{originalNickname}</span>
          </p>
        )}
        <code>{tacitusId}</code>
      </div>

      <SegmentedTabs
        ariaLabel="Sezioni impostazioni contatto"
        options={tabOptions}
        value={activeTab}
        onChange={setActiveTab}
      />

      {activeTab === 'general' && (
        <div
          role="tabpanel"
          id={generalPanelId}
          aria-labelledby={generalTabId}
          tabIndex={0}
          className="settings-tab-panel">
          {editingLocalNickname ? (
            <form
              className="contact-local-nickname-form"
              onSubmit={handleSaveLocalNickname}
              noValidate>
              <label className="field-label" htmlFor={inputId}>
                Nome locale
                <TextInput
                  ref={inputRef}
                  id={inputId}
                  data-private-edit
                  value={draftLocalNickname}
                  onChange={handleLocalNicknameChange}
                  maxLength={MAX_LOCAL_NICKNAME_LENGTH}
                  placeholder={originalNickname}
                  aria-invalid={Boolean(localNicknameError)}
                  aria-describedby={
                    localNicknameError ? `${helpId} ${errorId}` : helpId
                  }
                  enterKeyHint="done"
                />
              </label>
              <small id={helpId} className="settings-help">
                {isRenamed
                  ? 'Visibile solo a te.'
                  : `Visibile solo a te. Nickname originale: ${originalNickname}.`}
              </small>
              {localNicknameError && (
                <p id={errorId} className="error" role="alert">
                  {localNicknameError}
                </p>
              )}
              <div className="contact-local-nickname-actions">
                {isRenamed && (
                  <Button type="button" onClick={handleResetLocalNickname}>
                    Ripristina originale
                  </Button>
                )}
                <Button type="button" onClick={cancelLocalNicknameEdit}>
                  Annulla
                </Button>
                <Button type="submit" variant="primary" disabled={unchanged}>
                  Salva
                </Button>
              </div>
            </form>
          ) : (
            <Button
              type="button"
              className="contact-local-nickname-trigger"
              onClick={openLocalNicknameEditor}>
              <PenLine size={16} aria-hidden="true" />
              {isRenamed ? 'Modifica nome locale' : 'Imposta nome locale'}
            </Button>
          )}
          <AlbumConsent tacitusId={tacitusId} />
          <ContactMute tacitusId={tacitusId} />
          {!ricezioneGlobale && (
            <p role="status" className="contact-settings-description">
              La ricezione di foto e file è disattivata nelle impostazioni
              generali.
            </p>
          )}
          <CheckboxField
            label="Fissa chat in alto"
            checked={fissata}
            onCheckedChange={handleTogglePinned}
          />
          <CheckboxField
            label="Archivia chat"
            checked={archiviata}
            onCheckedChange={handleToggleArchived}
          />
        </div>
      )}

      {activeTab === 'media' && (
        <div
          role="tabpanel"
          id={mediaPanelId}
          aria-labelledby={mediaTabId}
          tabIndex={0}
          className="settings-tab-panel">
          <ChatMediaSection
            scopeId={tacitusId}
            messages={messages}
            contactName={displayName}
            open={true}
            onJumpToMessage={onJumpToMessage}
          />
        </div>
      )}

      {activeTab === 'management' && (
        <div
          role="tabpanel"
          id={managementPanelId}
          aria-labelledby={managementTabId}
          tabIndex={0}
          className="settings-tab-panel">
          <section className="contact-management">
            <h3>Gestione del contatto</h3>
            <div className="contact-management-actions">
              <ConfirmDialog
                trigger={<Button variant="danger">Rimuovi contatto</Button>}
                title="Rimuovere il contatto?"
                sensitive="description"
                description={`Rimuovere ${displayName} e cancellare messaggi, foto e file?`}
                confirmLabel="Rimuovi definitivamente"
                onConfirm={removeContact}
              />
              <ConfirmDialog
                trigger={<Button variant="danger">Blocca contatto</Button>}
                title="Bloccare il contatto?"
                sensitive="description"
                description={`Bloccare ${displayName} e cancellare messaggi, foto e file?`}
                confirmLabel="Blocca definitivamente"
                onConfirm={blockContact}
              />
            </div>
          </section>
        </div>
      )}

      {error && <p role="alert">{error}</p>}
    </>
  );
};

const ContactSettingsDialog = ({
  nickname,
  onJumpToMessage,
  onOpenChange,
  open,
  tacitusId,
  trigger,
}: ContactSettingsDialogProps) => {
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = open !== undefined;
  const dialogOpen = isControlled ? open : internalOpen;

  const handleOpenChange = (nextOpen: boolean) => {
    if (!isControlled) {
      setInternalOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  };

  const resolvedTrigger =
    trigger === null
      ? undefined
      : (trigger ?? (
          <ContactSettingsDefaultTrigger
            tacitusId={tacitusId}
            nickname={nickname}
          />
        ));

  if (!dialogOpen && !resolvedTrigger) {
    return null;
  }

  return (
    <Modal
      open={dialogOpen}
      onOpenChange={handleOpenChange}
      trigger={resolvedTrigger}
      title="Impostazioni del contatto">
      {dialogOpen && (
        <ContactSettingsDialogBody
          tacitusId={tacitusId}
          nickname={nickname}
          onJumpToMessage={onJumpToMessage}
        />
      )}
    </Modal>
  );
};

export default ContactSettingsDialog;

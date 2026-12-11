import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import { PenLine } from 'lucide-react';
import { useGruppi } from '../../application/hooks/useGruppi';
import { useSelector } from '../../application/store/hooks';
import { selectContatti } from '../../application/store/selectors';
import {
  isGruppoSilenziato,
  MAX_GROUP_PENDING_INVITES,
  type GroupId,
  type Gruppo,
  type InvitoGruppoInviato,
  type MembroGruppo,
  type MuteGruppo,
} from '../../domain/gruppi';
import {
  haNicknameLocale,
  nomeVisualizzatoContatto,
  type Contatto,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import { Button } from '../kit/Button';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { CheckboxField, SelectField } from '../kit/Fields';
import { Modal } from '../kit/Modal';
import ChatMediaSection from '../conversation/ChatMediaSection';

type CreatorTab = 'added' | 'pending';

type CreatorMemberRowProps = {
  member: MembroGruppo;
  contatto?: Contatto;
  online: boolean;
  onRemove: (targetId: TacitusId) => Promise<void>;
};

const CreatorMemberRow = ({
  contatto,
  member,
  online,
  onRemove,
}: CreatorMemberRowProps) => {
  const displayName = contatto
    ? nomeVisualizzatoContatto(contatto)
    : member.nickname;
  const originalNickname =
    contatto && haNicknameLocale(contatto) ? contatto.nickname : undefined;
  const confirmRemove = () => onRemove(member.tacitusId);
  return (
    <div className="group-member-row">
      <div className="group-member-meta">
        <div className="group-member-name">
          <strong>{displayName}</strong>
          {originalNickname && (
            <PenLine
              size={13}
              className="contact-renamed-icon"
              aria-hidden="true"
            />
          )}
        </div>
        {originalNickname && (
          <small className="group-member-original">
            originale: {originalNickname}
          </small>
        )}
        <small
          className={`contact-state ${online ? 'sessione-sicura' : 'offline'}`}>
          {online ? 'Online' : 'Offline'}
        </small>
      </div>
      <ConfirmDialog
        trigger={
          <Button variant="danger" aria-label={`Rimuovi ${displayName}`}>
            Rimuovi
          </Button>
        }
        title={`Rimuovere ${displayName} dal gruppo?`}
        description="Il contatto verrà rimosso subito dal gruppo e potrà rientrare solo se lo inviterai di nuovo."
        confirmLabel="Rimuovi dal gruppo"
        onConfirm={confirmRemove}
      />
    </div>
  );
};

type PendingInviteRowProps = {
  invite: InvitoGruppoInviato;
  contatto?: Contatto;
  onCancel: (targetId: TacitusId) => void;
};

const PendingInviteRow = ({
  contatto,
  invite,
  onCancel,
}: PendingInviteRowProps) => {
  const displayName = contatto
    ? nomeVisualizzatoContatto(contatto)
    : invite.nickname;
  const originalNickname =
    contatto && haNicknameLocale(contatto) ? contatto.nickname : undefined;
  const handleCancel = () => onCancel(invite.tacitusId);
  return (
    <div className="group-member-row">
      <div className="group-member-meta">
        <div className="group-member-name">
          <strong>{displayName}</strong>
          {originalNickname && (
            <PenLine
              size={13}
              className="contact-renamed-icon"
              aria-hidden="true"
            />
          )}
        </div>
        {originalNickname && (
          <small className="group-member-original">
            originale: {originalNickname}
          </small>
        )}
        <small className="contact-state negoziazione">In attesa</small>
      </div>
      <Button
        type="button"
        onClick={handleCancel}
        aria-label={`Annulla invito per ${displayName}`}>
        Annulla invito
      </Button>
    </div>
  );
};

type InviteContactRowProps = {
  contatto: Contatto;
  disabled: boolean;
  onInvite: (targetId: TacitusId) => Promise<void>;
};

const InviteContactRow = ({
  contatto,
  disabled,
  onInvite,
}: InviteContactRowProps) => {
  const displayName = nomeVisualizzatoContatto(contatto);
  const originalNickname = haNicknameLocale(contatto)
    ? contatto.nickname
    : undefined;
  const handleInvite = () => onInvite(contatto.tacitusId);
  return (
    <div className="group-member-row">
      <div className="group-member-meta">
        <div className="group-member-name">
          <strong>{displayName}</strong>
          {originalNickname && (
            <PenLine
              size={13}
              className="contact-renamed-icon"
              aria-hidden="true"
            />
          )}
        </div>
        {originalNickname && (
          <small className="group-member-original">
            originale: {originalNickname}
          </small>
        )}
      </div>
      <Button
        type="button"
        disabled={disabled}
        onClick={handleInvite}
        aria-label={`Invita ${displayName}`}>
        Invita
      </Button>
    </div>
  );
};

type MemberReadonlyRowProps = {
  member: MembroGruppo;
  contatto?: Contatto;
  isCreator: boolean;
  online: boolean;
};

const MemberReadonlyRow = ({
  contatto,
  isCreator,
  member,
  online,
}: MemberReadonlyRowProps) => {
  const displayName = contatto
    ? nomeVisualizzatoContatto(contatto)
    : member.nickname;
  const originalNickname =
    contatto && haNicknameLocale(contatto) ? contatto.nickname : undefined;
  return (
    <div className="group-member-row">
      <div className="group-member-meta">
        <div className="group-member-name">
          <strong>{displayName}</strong>
          {originalNickname && (
            <PenLine
              size={13}
              className="contact-renamed-icon"
              aria-hidden="true"
            />
          )}
          {isCreator && <span className="group-role-badge">Creatore</span>}
        </div>
        {originalNickname && (
          <small className="group-member-original">
            originale: {originalNickname}
          </small>
        )}
        <small
          className={`contact-state ${online ? 'sessione-sicura' : 'offline'}`}>
          {online ? 'Online' : 'Offline'}
        </small>
      </div>
    </div>
  );
};

type PendingInvitesListProps = {
  invites: InvitoGruppoInviato[];
  contattiById: Readonly<Record<TacitusId, Contatto>>;
  onCancelInvite: (targetId: TacitusId) => void;
};

const PendingInvitesList = ({
  contattiById,
  invites,
  onCancelInvite,
}: PendingInvitesListProps) => {
  if (invites.length === 0) {
    return (
      <p className="contact-settings-description">Nessun invito in attesa</p>
    );
  }
  return (
    <div className="group-member-list">
      {invites.map(invite => (
        <PendingInviteRow
          key={invite.tacitusId}
          invite={invite}
          contatto={contattiById[invite.tacitusId]}
          onCancel={onCancelInvite}
        />
      ))}
    </div>
  );
};

type GroupSettingsDialogProps = {
  group: Omit<Gruppo, 'bozza'>;
  presences: Record<TacitusId, boolean>;
  isCreator: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onJumpToMessage?: (messageId: string) => void;
  trigger?: ReactElement;
};

type GroupSettingsDialogBodyProps = {
  group: Omit<Gruppo, 'bozza'>;
  presences: Record<TacitusId, boolean>;
  isCreator: boolean;
  onJumpToMessage?: (messageId: string) => void;
};

const GroupSettingsDialogBody = ({
  group,
  isCreator,
  onJumpToMessage,
  presences,
}: GroupSettingsDialogBodyProps) => {
  const [activeTab, setActiveTab] = useState<CreatorTab>('added');
  const [invitingId, setInvitingId] = useState<TacitusId>();
  const addedTabRef = useRef<HTMLButtonElement>(null);
  const pendingTabRef = useRef<HTMLButtonElement>(null);
  const addedTabId = useId();
  const pendingTabId = useId();
  const addedPanelId = useId();
  const pendingPanelId = useId();

  const {
    aggiornaMuteGruppo,
    annullaInvito,
    eliminaCronologiaLocale,
    eliminaGruppo,
    esciDalGruppo,
    invitaContatto,
    rimuoviMembro,
  } = useGruppi();
  const contattiById = useSelector(state => state.relazioni.contatti);
  const contatti = useSelector(selectContatti);
  const blocchi = useSelector(state => state.relazioni.blocchi);
  const error = useSelector(state => state.feedback.errore);

  const otherMembers = Object.values(group.membri).filter(
    member => member.tacitusId !== group.creatoreId,
  );
  const pendingInvites = Object.values(group.invitatiInAttesa);
  const eligibleContacts = contatti.filter(
    contatto =>
      contatto.tacitusId !== group.creatoreId &&
      !blocchi[contatto.tacitusId] &&
      !group.membri[contatto.tacitusId] &&
      !group.invitatiInAttesa[contatto.tacitusId],
  );

  const observedMembers: MembroGruppo[] = (() => {
    const creatorMember = group.membri[group.creatoreId] ?? {
      tacitusId: group.creatoreId,
      nickname: group.certificatoMembro.creatoreNickname,
      epoca: group.certificatoMembro.epoca,
    };
    const rest = Object.values(group.membri).filter(
      member => member.tacitusId !== group.creatoreId,
    );
    return [creatorMember, ...rest];
  })();

  const currentTab: CreatorTab =
    otherMembers.length === 0 ? 'pending' : activeTab;

  const selectAddedTab = () => setActiveTab('added');
  const selectPendingTab = () => setActiveTab('pending');

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    let nextTab: CreatorTab | undefined;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      nextTab = currentTab === 'added' ? 'pending' : 'added';
    } else if (event.key === 'Home') {
      nextTab = 'added';
    } else if (event.key === 'End') {
      nextTab = 'pending';
    }
    if (!nextTab) return;
    event.preventDefault();
    setActiveTab(nextTab);
    (nextTab === 'added' ? addedTabRef : pendingTabRef).current?.focus();
  };

  const handleInviteContact = async (targetId: TacitusId) => {
    setInvitingId(targetId);
    try {
      await invitaContatto(group.groupId, targetId);
    } finally {
      setInvitingId(undefined);
    }
  };

  const handleCancelInvite = (targetId: TacitusId) => {
    annullaInvito(group.groupId, targetId);
  };

  const handleRemoveMember = (targetId: TacitusId) =>
    rimuoviMembro(group.groupId, targetId);

  const handleDeleteGroup = () => eliminaGruppo(group.groupId);
  const handleLeaveGroup = () => esciDalGruppo(group.groupId);
  const handleDeleteLocalHistory = () =>
    eliminaCronologiaLocale(group.groupId as GroupId);

  const isMuted = isGruppoSilenziato(group);
  const allowMentionsWhenMuted =
    group.notificaMenzioniQuandoSilenziato !== false;
  const currentMuteSelectValue = !isMuted
    ? 'attive'
    : group.silenziatoFinoA === 'sempre'
      ? 'sempre'
      : 'temporaneo';

  const handleMuteChange = (event: ChangeEvent<HTMLSelectElement>) => {
    const choice = event.target.value;
    let nextMute: MuteGruppo | undefined;
    if (choice === '1h') nextMute = Date.now() + 60 * 60_000;
    else if (choice === '8h') nextMute = Date.now() + 8 * 60 * 60_000;
    else if (choice === '24h') nextMute = Date.now() + 24 * 60 * 60_000;
    else if (choice === 'sempre') nextMute = 'sempre';
    else nextMute = undefined;
    aggiornaMuteGruppo(group.groupId, nextMute, allowMentionsWhenMuted);
  };

  const handleMuteMentionsToggle = (checked: boolean) => {
    aggiornaMuteGruppo(group.groupId, group.silenziatoFinoA, checked);
  };

  const inviteLimitReached = pendingInvites.length >= MAX_GROUP_PENDING_INVITES;

  return (
    <>
      <div className="contact-identity">
        <strong>{group.nome}</strong>
        <code>{group.groupId}</code>
      </div>

      {isCreator && group.stato === 'attivo' ? (
        <>
          {otherMembers.length === 0 ? (
            <section className="group-section-first">
              <h3>In attesa ({pendingInvites.length})</h3>
              <PendingInvitesList
                invites={pendingInvites}
                contattiById={contattiById}
                onCancelInvite={handleCancelInvite}
              />
            </section>
          ) : (
            <section className="group-section-first">
              <div
                className="group-tabs"
                role="tablist"
                aria-label="Membri e inviti del gruppo">
                <button
                  ref={addedTabRef}
                  type="button"
                  role="tab"
                  id={addedTabId}
                  aria-selected={currentTab === 'added'}
                  aria-controls={addedPanelId}
                  tabIndex={currentTab === 'added' ? 0 : -1}
                  className="group-tab"
                  onClick={selectAddedTab}
                  onKeyDown={handleTabKeyDown}>
                  Aggiunti ({otherMembers.length})
                </button>
                <button
                  ref={pendingTabRef}
                  type="button"
                  role="tab"
                  id={pendingTabId}
                  aria-selected={currentTab === 'pending'}
                  aria-controls={pendingPanelId}
                  tabIndex={currentTab === 'pending' ? 0 : -1}
                  className="group-tab"
                  onClick={selectPendingTab}
                  onKeyDown={handleTabKeyDown}>
                  In attesa ({pendingInvites.length})
                </button>
              </div>
              {currentTab === 'added' ? (
                <div
                  role="tabpanel"
                  id={addedPanelId}
                  aria-labelledby={addedTabId}
                  tabIndex={0}
                  className="group-member-list">
                  {otherMembers.map(member => (
                    <CreatorMemberRow
                      key={member.tacitusId}
                      member={member}
                      contatto={contattiById[member.tacitusId]}
                      online={presences[member.tacitusId] === true}
                      onRemove={handleRemoveMember}
                    />
                  ))}
                </div>
              ) : (
                <div
                  role="tabpanel"
                  id={pendingPanelId}
                  aria-labelledby={pendingTabId}
                  tabIndex={0}>
                  <PendingInvitesList
                    invites={pendingInvites}
                    contattiById={contattiById}
                    onCancelInvite={handleCancelInvite}
                  />
                </div>
              )}
            </section>
          )}

          <section className="group-section">
            <h3>Invita contatto</h3>
            {eligibleContacts.length === 0 ? (
              <p className="contact-settings-description">
                Nessun altro contatto disponibile da invitare.
              </p>
            ) : (
              <div className="group-member-list">
                {eligibleContacts.map(contatto => (
                  <InviteContactRow
                    key={contatto.tacitusId}
                    contatto={contatto}
                    disabled={
                      inviteLimitReached || invitingId === contatto.tacitusId
                    }
                    onInvite={handleInviteContact}
                  />
                ))}
              </div>
            )}
          </section>
        </>
      ) : (
        <section className="group-section-first">
          <h3>Membri</h3>
          <div className="group-member-list">
            {observedMembers.map(member => (
              <MemberReadonlyRow
                key={member.tacitusId}
                member={member}
                contatto={contattiById[member.tacitusId]}
                isCreator={member.tacitusId === group.creatoreId}
                online={presences[member.tacitusId] === true}
              />
            ))}
          </div>
        </section>
      )}

      <ChatMediaSection
        scopeId={group.groupId}
        messages={group.messaggi}
        open={true}
        onJumpToMessage={onJumpToMessage}
      />

      {group.stato === 'attivo' && (
        <section className="group-section">
          <h3>Notifiche del gruppo</h3>
          <SelectField
            label="Stato notifiche"
            value={currentMuteSelectValue}
            onChange={handleMuteChange}>
            <option value="attive">Notifiche attive</option>
            {currentMuteSelectValue === 'temporaneo' && (
              <option value="temporaneo">
                Silenziato fino alle{' '}
                {typeof group.silenziatoFinoA === 'number'
                  ? new Date(group.silenziatoFinoA).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      hour12: false,
                    })
                  : ''}
              </option>
            )}
            <option value="1h">Silenzia per 1 ora</option>
            <option value="8h">Silenzia per 8 ore</option>
            <option value="24h">Silenzia per 24 ore</option>
            <option value="sempre">Silenzia sempre</option>
          </SelectField>
          {isMuted && (
            <CheckboxField
              label="Notifica comunque se vengo menzionato (@)"
              checked={allowMentionsWhenMuted}
              onCheckedChange={handleMuteMentionsToggle}
            />
          )}
        </section>
      )}

      {error && <p role="alert">{error}</p>}

      <section className="contact-management">
        <h3>Gestione del gruppo</h3>
        {isCreator ? (
          <ConfirmDialog
            trigger={<Button variant="danger">Elimina gruppo</Button>}
            title="Eliminare il gruppo?"
            description="Il gruppo verrà eliminato per tutti i membri e la cronologia sarà cancellata definitivamente da questo dispositivo."
            confirmLabel="Elimina definitivamente"
            onConfirm={handleDeleteGroup}
          />
        ) : group.stato === 'attivo' ? (
          <ConfirmDialog
            trigger={<Button variant="danger">Esci dal gruppo</Button>}
            title="Uscire dal gruppo?"
            description={`Abbandonerai ${group.nome} e la cronologia sarà cancellata da questo dispositivo.`}
            confirmLabel="Esci dal gruppo"
            onConfirm={handleLeaveGroup}
          />
        ) : (
          <ConfirmDialog
            trigger={<Button variant="danger">Elimina cronologia</Button>}
            title="Eliminare la cronologia?"
            description={`Rimuovere definitivamente ${group.nome} e la cronologia da questo dispositivo?`}
            confirmLabel="Elimina definitivamente"
            onConfirm={handleDeleteLocalHistory}
          />
        )}
      </section>
    </>
  );
};

const GroupSettingsDialog = ({
  group,
  isCreator,
  onJumpToMessage,
  onOpenChange,
  open,
  presences,
  trigger,
}: GroupSettingsDialogProps) => {
  if (!open && !trigger) {
    return null;
  }
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      trigger={trigger}
      title="Impostazioni del gruppo">
      {open && (
        <GroupSettingsDialogBody
          group={group}
          presences={presences}
          isCreator={isCreator}
          onJumpToMessage={onJumpToMessage}
        />
      )}
    </Modal>
  );
};

export default GroupSettingsDialog;

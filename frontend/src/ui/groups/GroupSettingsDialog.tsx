import {
  useId,
  useMemo,
  useState,
  type ChangeEvent,
  type ReactElement,
} from 'react';
import { PenLine } from 'lucide-react';
import { useStatoChatFissata } from '../../application/hooks/useChatFissate';
import { useAzioniGruppi } from '../../application/hooks/useGruppi';
import { useSelector } from '../../application/store/hooks';
import { selectContatti } from '../../application/store/selectors';
import { chiaveChatGruppo } from '../../domain/elencoChat';
import {
  isGruppoSilenziato,
  MAX_GROUP_PENDING_INVITES,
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
import { SegmentedTabs, type SegmentedTabOption } from '../kit/SegmentedTabs';
import ChatMediaSection from '../conversation/ChatMediaSection';
import { formatMessageTime } from '../conversation/formatMessageTime';

type CreatorTab = 'added' | 'pending';

type ParticipantStatus = Readonly<{
  label: string;
  stateClass: string;
}>;

const ONLINE_STATUS: ParticipantStatus = {
  label: 'Online',
  stateClass: 'sessione-sicura',
};

const OFFLINE_STATUS: ParticipantStatus = {
  label: 'Offline',
  stateClass: 'offline',
};

const PENDING_INVITE_STATUS: ParticipantStatus = {
  label: 'In attesa',
  stateClass: 'negoziazione',
};

type ParticipantRowAction =
  | {
      kind: 'remove';
      onRemove: (targetId: TacitusId) => Promise<void>;
    }
  | {
      kind: 'cancel-invite';
      onCancel: (targetId: TacitusId) => void;
    }
  | {
      kind: 'invite';
      disabled: boolean;
      onInvite: (targetId: TacitusId) => Promise<void>;
    };

type ParticipantRowProps = {
  tacitusId: TacitusId;
  fallbackNickname: string;
  contatto?: Contatto;
  roleBadge?: string;
  status?: ParticipantStatus;
  action?: ParticipantRowAction;
};

const ParticipantRow = ({
  action,
  contatto,
  fallbackNickname,
  roleBadge,
  status,
  tacitusId,
}: ParticipantRowProps) => {
  const displayName = contatto
    ? nomeVisualizzatoContatto(contatto)
    : fallbackNickname;
  const originalNickname =
    contatto && haNicknameLocale(contatto) ? contatto.nickname : undefined;

  const handleConfirmRemove = () =>
    action?.kind === 'remove' ? action.onRemove(tacitusId) : Promise.resolve();
  const handleCancelInvite = () => {
    if (action?.kind === 'cancel-invite') {
      action.onCancel(tacitusId);
    }
  };
  const handleInvite = () => {
    if (action?.kind === 'invite') {
      void action.onInvite(tacitusId);
    }
  };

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
          {roleBadge && <span className="group-role-badge">{roleBadge}</span>}
        </div>
        {originalNickname && (
          <small className="group-member-original">
            originale: {originalNickname}
          </small>
        )}
        {status && (
          <small className={`contact-state ${status.stateClass}`}>
            {status.label}
          </small>
        )}
      </div>
      {action?.kind === 'remove' && (
        <ConfirmDialog
          trigger={
            <Button variant="danger" aria-label={`Rimuovi ${displayName}`}>
              Rimuovi
            </Button>
          }
          title={`Rimuovere ${displayName} dal gruppo?`}
          description="Il contatto verrà rimosso subito dal gruppo e potrà rientrare solo se lo inviterai di nuovo."
          confirmLabel="Rimuovi dal gruppo"
          onConfirm={handleConfirmRemove}
        />
      )}
      {action?.kind === 'cancel-invite' && (
        <Button
          type="button"
          onClick={handleCancelInvite}
          aria-label={`Annulla invito per ${displayName}`}>
          Annulla invito
        </Button>
      )}
      {action?.kind === 'invite' && (
        <Button
          type="button"
          disabled={action.disabled}
          onClick={handleInvite}
          aria-label={`Invita ${displayName}`}>
          Invita
        </Button>
      )}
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
        <ParticipantRow
          key={invite.tacitusId}
          tacitusId={invite.tacitusId}
          fallbackNickname={invite.nickname}
          contatto={contattiById[invite.tacitusId]}
          status={PENDING_INVITE_STATUS}
          action={{ kind: 'cancel-invite', onCancel: onCancelInvite }}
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
  } = useAzioniGruppi();
  const { alternaFissaChat, fissata } = useStatoChatFissata(
    chiaveChatGruppo(group.groupId),
  );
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

  const creatorTabOptions = useMemo<readonly SegmentedTabOption<CreatorTab>[]>(
    () => [
      {
        value: 'added',
        label: `Aggiunti (${otherMembers.length})`,
        tabId: addedTabId,
        panelId: addedPanelId,
      },
      {
        value: 'pending',
        label: `In attesa (${pendingInvites.length})`,
        tabId: pendingTabId,
        panelId: pendingPanelId,
      },
    ],
    [
      addedPanelId,
      addedTabId,
      otherMembers.length,
      pendingInvites.length,
      pendingPanelId,
      pendingTabId,
    ],
  );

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
  const handleDeleteLocalHistory = () => eliminaCronologiaLocale(group.groupId);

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

  const handleTogglePinned = (checked: boolean) => {
    if (checked !== fissata) {
      alternaFissaChat();
    }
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
              <SegmentedTabs
                ariaLabel="Membri e inviti del gruppo"
                options={creatorTabOptions}
                value={currentTab}
                onChange={setActiveTab}
              />
              {currentTab === 'added' ? (
                <div
                  role="tabpanel"
                  id={addedPanelId}
                  aria-labelledby={addedTabId}
                  tabIndex={0}
                  className="group-member-list">
                  {otherMembers.map(member => (
                    <ParticipantRow
                      key={member.tacitusId}
                      tacitusId={member.tacitusId}
                      fallbackNickname={member.nickname}
                      contatto={contattiById[member.tacitusId]}
                      status={
                        presences[member.tacitusId] === true
                          ? ONLINE_STATUS
                          : OFFLINE_STATUS
                      }
                      action={{ kind: 'remove', onRemove: handleRemoveMember }}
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
                  <ParticipantRow
                    key={contatto.tacitusId}
                    tacitusId={contatto.tacitusId}
                    fallbackNickname={contatto.nickname}
                    contatto={contatto}
                    action={{
                      kind: 'invite',
                      disabled:
                        inviteLimitReached || invitingId === contatto.tacitusId,
                      onInvite: handleInviteContact,
                    }}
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
              <ParticipantRow
                key={member.tacitusId}
                tacitusId={member.tacitusId}
                fallbackNickname={member.nickname}
                contatto={contattiById[member.tacitusId]}
                roleBadge={
                  member.tacitusId === group.creatoreId ? 'Creatore' : undefined
                }
                status={
                  presences[member.tacitusId] === true
                    ? ONLINE_STATUS
                    : OFFLINE_STATUS
                }
              />
            ))}
          </div>
        </section>
      )}

      <CheckboxField
        label="Fissa chat in alto"
        checked={fissata}
        onCheckedChange={handleTogglePinned}
      />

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
                  ? formatMessageTime(group.silenziatoFinoA)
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

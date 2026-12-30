import { useId, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  Crown,
  ShieldPlus,
  ShieldMinus,
  Check,
  PenLine,
  UserPlus,
} from 'lucide-react';
import { useStatoChatArchiviata } from '../../application/hooks/useChatArchiviate';
import { useStatoChatFissata } from '../../application/hooks/useChatFissate';
import { useAzioniGruppi } from '../../application/hooks/useGruppi';
import { useRelazioni } from '../../application/hooks/useRelazioni';
import {
  avvisoMostrato,
  erroreMostrato,
} from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { selectContatti } from '../../application/store/selectors';
import { chiaveChatGruppo } from '../../domain/elencoChat';
import {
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
import {
  amministratoreGruppo,
  proprietarioGruppo,
  puoRimuovereMembro,
  type AzioneRuolo,
} from '../../domain/ruoliGruppo';
import type { TacitusId } from '../../domain/tacitusId';
import { contactField } from '../contacts/contactField';
import { ProfilePhoto } from '../identity/ProfilePhoto';
import { Button } from '../kit/Button';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { CheckboxField } from '../kit/Fields';
import { Modal } from '../kit/Modal';
import { SegmentedTabs, type SegmentedTabOption } from '../kit/SegmentedTabs';
import ChatMediaSection from '../conversation/ChatMediaSection';
import { useMuteStatus } from '../contacts/useMuteStatus';
import { ChatMute } from '../contacts/ChatMute';
import AddGroupMembersDialog from './AddGroupMembersDialog';

type GroupSettingsTab = 'members' | 'media' | 'settings';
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

type MemberContactAction =
  | { kind: 'request-sent' }
  | {
      kind: 'accept-request';
      disabled: boolean;
      onAcceptRequest: (targetId: TacitusId) => void;
    }
  | {
      kind: 'add-contact';
      disabled: boolean;
      onAddContact: (targetId: TacitusId, displayName: string) => Promise<void>;
    };

type ParticipantRowAction =
  | {
      kind: 'remove';
      onRemove: (targetId: TacitusId) => Promise<void>;
    }
  | {
      kind: 'cancel-invite';
      onCancel: (targetId: TacitusId) => void;
    };

type ParticipantRowProps = {
  tacitusId: TacitusId;
  fallbackNickname: string;
  contatto?: Contatto;
  roleActions?: {
    admin: boolean;
    online: boolean;
    change: (id: TacitusId, action: AzioneRuolo) => Promise<void>;
  };
  roleBadge?: string;
  status?: ParticipantStatus;
  contactAction?: MemberContactAction;
  action?: ParticipantRowAction;
};

const ParticipantRow = ({
  action,
  contactAction,
  contatto,
  fallbackNickname,
  roleActions,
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
  const handleAddContact = () => {
    if (contactAction?.kind === 'add-contact') {
      void contactAction.onAddContact(tacitusId, displayName);
    }
  };
  const handleAcceptRequest = () => {
    if (contactAction?.kind === 'accept-request') {
      contactAction.onAcceptRequest(tacitusId);
    }
  };

  const handleChangeAdmin = () =>
    roleActions?.change(tacitusId, roleActions.admin ? 'demote' : 'promote');
  const handleTransfer = () => roleActions?.change(tacitusId, 'transfer');
  const adminAction = roleActions?.admin
    ? 'Revoca amministratore'
    : 'Nomina amministratore';
  const hasActions =
    !!roleActions || contactAction !== undefined || action !== undefined;

  return (
    <div data-private className="group-member-row">
      <div className="group-member-profile">
        <span
          className="avatar"
          data-field={contactField(tacitusId)}
          aria-hidden="true">
          <ProfilePhoto tacitusId={tacitusId} name={displayName} />
        </span>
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
      </div>
      {hasActions && (
        <div className="group-member-row-actions">
          {contactAction?.kind === 'accept-request' && (
            <Button
              type="button"
              variant="primary"
              disabled={contactAction.disabled}
              onClick={handleAcceptRequest}
              aria-label={`Accetta richiesta di ${displayName}`}>
              <Check size={15} aria-hidden="true" /> Accetta richiesta
            </Button>
          )}
          {contactAction?.kind === 'request-sent' && (
            <span className="group-member-request-sent">
              <Check size={14} aria-hidden="true" /> Richiesta inviata
            </span>
          )}
          {contactAction?.kind === 'add-contact' && (
            <Button
              type="button"
              variant="primary"
              disabled={contactAction.disabled}
              onClick={handleAddContact}
              aria-label={`Aggiungi contatto ${displayName}`}>
              <UserPlus size={15} aria-hidden="true" /> Aggiungi
            </Button>
          )}
          {roleActions && (
            <>
              <ConfirmDialog
                trigger={
                  <Button
                    type="button"
                    disabled={!roleActions.online}
                    title={adminAction}
                    aria-label={`${adminAction} ${displayName}`}>
                    {roleActions.admin ? (
                      <ShieldMinus size={16} aria-hidden="true" />
                    ) : (
                      <ShieldPlus size={16} aria-hidden="true" />
                    )}
                  </Button>
                }
                sensitive="title"
                title={
                  roleActions.admin
                    ? `Revocare il ruolo di amministratore a ${displayName}?`
                    : `Nominare ${displayName} amministratore?`
                }
                description={
                  roleActions.admin
                    ? 'Resterà nel gruppo senza poter invitare o rimuovere membri.'
                    : 'Potrà invitare e rimuovere membri. Solo tu potrai assegnare i ruoli, trasferire la proprietà ed eliminare il gruppo.'
                }
                confirmLabel={
                  roleActions.admin ? 'Revoca ruolo' : 'Nomina amministratore'
                }
                onConfirm={handleChangeAdmin}
              />
              <ConfirmDialog
                trigger={
                  <Button
                    type="button"
                    disabled={!roleActions.online}
                    title="Trasferisci proprietà"
                    aria-label={`Trasferisci proprietà a ${displayName}`}>
                    <Crown size={16} aria-hidden="true" />
                  </Button>
                }
                sensitive="title"
                title={`Trasferire la proprietà a ${displayName}?`}
                description="Resterai nel gruppo come membro. Solo il nuovo proprietario potrà assegnare ruoli, eliminare il gruppo o restituirti la proprietà."
                confirmLabel="Trasferisci proprietà"
                onConfirm={handleTransfer}
              />
            </>
          )}
          {action?.kind === 'remove' && (
            <ConfirmDialog
              trigger={
                <Button variant="danger" aria-label={`Rimuovi ${displayName}`}>
                  Rimuovi
                </Button>
              }
              sensitive="title"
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
        </div>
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
  const [settingsTab, setSettingsTab] = useState<GroupSettingsTab>('members');
  const [creatorTab, setCreatorTab] = useState<CreatorTab>('added');
  const [addMembersOpen, setAddMembersOpen] = useState(false);
  const [pendingContactIds, setPendingContactIds] = useState<
    ReadonlySet<TacitusId>
  >(() => new Set());
  const pendingContactIdsRef = useRef<Set<TacitusId>>(new Set());
  const addMembersTriggerRef = useRef<HTMLButtonElement>(null);
  const membersPanelRef = useRef<HTMLDivElement>(null);

  const membersTabId = useId();
  const mediaTabId = useId();
  const settingsTabId = useId();
  const membersPanelId = useId();
  const mediaPanelId = useId();
  const settingsPanelId = useId();
  const addedTabId = useId();
  const pendingTabId = useId();
  const addedPanelId = useId();
  const pendingPanelId = useId();

  const dispatch = useDispatch();
  const { accettaRichiesta, creaIntento } = useRelazioni();
  const {
    aggiornaRuolo,
    aggiornaMuteGruppo,
    annullaInvito,
    eliminaCronologiaLocale,
    eliminaGruppo,
    esciDalGruppo,
    invitaContatto,
    rimuoviMembro,
  } = useAzioniGruppi();
  const chatKey = chiaveChatGruppo(group.groupId);
  const { alternaFissaChat, fissata } = useStatoChatFissata(chatKey);
  const { alternaArchiviaChat, archiviata } = useStatoChatArchiviata(chatKey);
  const ownId = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : undefined,
  );
  const contattiById = useSelector(state => state.relazioni.contatti);
  const contatti = useSelector(selectContatti);
  const intenti = useSelector(state => state.relazioni.intenti);
  const richiesteRicevute = useSelector(
    state => state.relazioni.richiesteRicevute,
  );
  const blocchi = useSelector(state => state.relazioni.blocchi);
  const isOnline = useSelector(state => state.connessioneRelay === 'online');
  const error = useSelector(state => state.feedback.errore);

  const ownerId = proprietarioGruppo(group);
  const canManage =
    isCreator || (ownId !== undefined && amministratoreGruppo(group, ownId));
  const roleBadge = (id: TacitusId) =>
    id === ownerId
      ? group.ruoli
        ? 'Proprietario'
        : 'Creatore'
      : amministratoreGruppo(group, id)
        ? 'Amministratore'
        : undefined;
  const otherMembers = Object.values(group.membri).filter(
    member => member.tacitusId !== ownId,
  );
  const pendingInvites = Object.values(group.invitatiInAttesa);
  const eligibleContacts = contatti.filter(
    contatto =>
      contatto.tacitusId !== ownerId &&
      !blocchi[contatto.tacitusId] &&
      !group.membri[contatto.tacitusId] &&
      !group.invitatiInAttesa[contatto.tacitusId],
  );

  const observedMembers: MembroGruppo[] = (() => {
    const creatorMember = group.membri[ownerId] ?? {
      tacitusId: ownerId,
      nickname:
        group.ruoli?.documenti[ownerId]?.nickname ??
        group.certificatoMembro.creatoreNickname,
      epoca: group.certificatoMembro.epoca,
    };
    const rest = Object.values(group.membri).filter(
      member => member.tacitusId !== ownerId,
    );
    return [creatorMember, ...rest];
  })();

  const currentCreatorTab: CreatorTab =
    otherMembers.length === 0 ? 'pending' : creatorTab;

  const settingsTabOptions = useMemo<
    readonly SegmentedTabOption<GroupSettingsTab>[]
  >(
    () => [
      {
        value: 'members',
        label: 'Membri',
        tabId: membersTabId,
        panelId: membersPanelId,
      },
      {
        value: 'media',
        label: 'Media',
        tabId: mediaTabId,
        panelId: mediaPanelId,
      },
      {
        value: 'settings',
        label: 'Impostazioni',
        tabId: settingsTabId,
        panelId: settingsPanelId,
      },
    ],
    [
      mediaPanelId,
      mediaTabId,
      membersPanelId,
      membersTabId,
      settingsPanelId,
      settingsTabId,
    ],
  );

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

  const handleOpenAddMembers = () => setAddMembersOpen(true);

  const handleAddMembersCloseAutoFocus = (event: Event) => {
    const trigger = addMembersTriggerRef.current;
    if (trigger && trigger.isConnected && !trigger.disabled) {
      return;
    }
    event.preventDefault();
    membersPanelRef.current?.focus();
  };

  const handleInviteContact = (targetId: TacitusId) =>
    invitaContatto(group.groupId, targetId);

  const handleAcceptRequest = (targetId: TacitusId) => {
    try {
      const accepted = accettaRichiesta(targetId);
      if (accepted !== false) {
        dispatch(avvisoMostrato('Richiesta di contatto accettata.'));
      }
    } catch (reason) {
      dispatch(
        erroreMostrato(
          reason instanceof Error
            ? reason.message
            : 'Accettazione richiesta di contatto non riuscita.',
        ),
      );
    }
  };

  const handleAddContact = async (targetId: TacitusId, displayName: string) => {
    if (pendingContactIdsRef.current.has(targetId)) return;
    pendingContactIdsRef.current.add(targetId);
    setPendingContactIds(new Set(pendingContactIdsRef.current));
    try {
      await creaIntento(targetId, { nicknameContestoGruppo: displayName });
      dispatch(
        avvisoMostrato(`Richiesta di contatto inviata a ${displayName}.`),
      );
    } catch (reason) {
      dispatch(
        erroreMostrato(
          reason instanceof Error
            ? reason.message
            : 'Invio richiesta di contatto non riuscito.',
        ),
      );
    } finally {
      pendingContactIdsRef.current.delete(targetId);
      setPendingContactIds(new Set(pendingContactIdsRef.current));
    }
  };

  const getMemberContactAction = (
    memberId: TacitusId,
  ): MemberContactAction | undefined => {
    if (memberId === ownId || contattiById[memberId] || blocchi[memberId]) {
      return undefined;
    }
    if (richiesteRicevute[memberId]) {
      return {
        kind: 'accept-request',
        disabled: !isOnline,
        onAcceptRequest: handleAcceptRequest,
      };
    }
    if (intenti[memberId]) {
      return { kind: 'request-sent' };
    }
    return {
      kind: 'add-contact',
      disabled: !isOnline || pendingContactIds.has(memberId),
      onAddContact: handleAddContact,
    };
  };

  const handleCancelInvite = (targetId: TacitusId) => {
    annullaInvito(group.groupId, targetId);
  };

  const handleChangeRole = (id: TacitusId, action: AzioneRuolo) =>
    aggiornaRuolo(group.groupId, id, action);
  const handleRemoveMember = (targetId: TacitusId) =>
    rimuoviMembro(group.groupId, targetId);

  const handleDeleteGroup = () => eliminaGruppo(group.groupId);
  const handleLeaveGroup = () => esciDalGruppo(group.groupId);
  const handleDeleteLocalHistory = () => eliminaCronologiaLocale(group.groupId);

  const isMuted = useMuteStatus(group.silenziatoFinoA);
  const allowMentionsWhenMuted =
    group.notificaMenzioniQuandoSilenziato !== false;
  const handleMuteChange = (nextMute?: MuteGruppo) => {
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

  const handleToggleArchived = (checked: boolean) => {
    if (checked !== archiviata) {
      alternaArchiviaChat();
    }
  };

  const inviteLimitReached = pendingInvites.length >= MAX_GROUP_PENDING_INVITES;

  return (
    <>
      <div data-private className="contact-identity">
        <strong>{group.nome}</strong>
        <code>{group.groupId}</code>
      </div>

      <SegmentedTabs
        ariaLabel="Sezioni impostazioni gruppo"
        className="group-settings-tabs"
        options={settingsTabOptions}
        value={settingsTab}
        onChange={setSettingsTab}
      />

      {settingsTab === 'members' && (
        <div
          ref={membersPanelRef}
          role="tabpanel"
          id={membersPanelId}
          aria-labelledby={membersTabId}
          tabIndex={0}
          className="settings-tab-panel">
          {canManage && group.stato === 'attivo' ? (
            <>
              {otherMembers.length === 0 ? (
                <section className="group-section-first">
                  <div className="group-members-toolbar">
                    <h3>In attesa ({pendingInvites.length})</h3>
                    <Button
                      ref={addMembersTriggerRef}
                      type="button"
                      variant="primary"
                      className="group-add-member-button"
                      disabled={
                        eligibleContacts.length === 0 || inviteLimitReached
                      }
                      onClick={handleOpenAddMembers}>
                      <UserPlus size={16} aria-hidden="true" />
                      Aggiungi membro
                    </Button>
                  </div>
                  <PendingInvitesList
                    invites={pendingInvites}
                    contattiById={contattiById}
                    onCancelInvite={handleCancelInvite}
                  />
                </section>
              ) : (
                <section className="group-section-first">
                  <div className="group-members-toolbar">
                    <SegmentedTabs
                      ariaLabel="Membri e inviti del gruppo"
                      className="group-members-subtabs"
                      options={creatorTabOptions}
                      value={currentCreatorTab}
                      onChange={setCreatorTab}
                    />
                    <Button
                      ref={addMembersTriggerRef}
                      type="button"
                      variant="primary"
                      className="group-add-member-button"
                      disabled={
                        eligibleContacts.length === 0 || inviteLimitReached
                      }
                      onClick={handleOpenAddMembers}>
                      <UserPlus size={16} aria-hidden="true" />
                      Aggiungi membro
                    </Button>
                  </div>
                  {currentCreatorTab === 'added' ? (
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
                          contactAction={getMemberContactAction(
                            member.tacitusId,
                          )}
                          roleBadge={roleBadge(member.tacitusId)}
                          roleActions={
                            isCreator
                              ? {
                                  admin: amministratoreGruppo(
                                    group,
                                    member.tacitusId,
                                  ),
                                  online: isOnline,
                                  change: handleChangeRole,
                                }
                              : undefined
                          }
                          action={
                            ownId &&
                            puoRimuovereMembro(group, ownId, member.tacitusId)
                              ? {
                                  kind: 'remove',
                                  onRemove: handleRemoveMember,
                                }
                              : undefined
                          }
                        />
                      ))}
                    </div>
                  ) : (
                    <div
                      role="tabpanel"
                      id={pendingPanelId}
                      className="group-pending-panel"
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

              <AddGroupMembersDialog
                open={addMembersOpen}
                onOpenChange={setAddMembersOpen}
                onCloseAutoFocus={handleAddMembersCloseAutoFocus}
                eligibleContacts={eligibleContacts}
                pendingInvitesCount={pendingInvites.length}
                onInvite={handleInviteContact}
              />
            </>
          ) : (
            <section className="group-section-first">
              <div className="group-member-list">
                {observedMembers.map(member => (
                  <ParticipantRow
                    key={member.tacitusId}
                    tacitusId={member.tacitusId}
                    fallbackNickname={member.nickname}
                    contatto={contattiById[member.tacitusId]}
                    roleBadge={roleBadge(member.tacitusId)}
                    status={
                      presences[member.tacitusId] === true
                        ? ONLINE_STATUS
                        : OFFLINE_STATUS
                    }
                    contactAction={getMemberContactAction(member.tacitusId)}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {settingsTab === 'media' && (
        <div
          role="tabpanel"
          id={mediaPanelId}
          aria-labelledby={mediaTabId}
          tabIndex={0}
          className="settings-tab-panel">
          <ChatMediaSection
            scopeId={group.groupId}
            messages={group.messaggi}
            open={true}
            onJumpToMessage={onJumpToMessage}
          />
        </div>
      )}

      {settingsTab === 'settings' && (
        <div
          role="tabpanel"
          id={settingsPanelId}
          aria-labelledby={settingsTabId}
          tabIndex={0}
          className="settings-tab-panel group-settings-options">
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

          {group.stato === 'attivo' && (
            <section className="group-section">
              <h3>Notifiche del gruppo</h3>
              <ChatMute
                label="Stato notifiche"
                until={group.silenziatoFinoA}
                onChange={handleMuteChange}
              />
              {isMuted && (
                <CheckboxField
                  label="Notifica comunque se vengo menzionato (@)"
                  checked={allowMentionsWhenMuted}
                  onCheckedChange={handleMuteMentionsToggle}
                />
              )}
            </section>
          )}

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
                sensitive="description"
                description={`Abbandonerai ${group.nome} e la cronologia sarà cancellata da questo dispositivo.`}
                confirmLabel="Esci dal gruppo"
                onConfirm={handleLeaveGroup}
              />
            ) : (
              <ConfirmDialog
                trigger={<Button variant="danger">Elimina cronologia</Button>}
                title="Eliminare la cronologia?"
                sensitive="description"
                description={`Rimuovere definitivamente ${group.nome} e la cronologia da questo dispositivo?`}
                confirmLabel="Elimina definitivamente"
                onConfirm={handleDeleteLocalHistory}
              />
            )}
          </section>
        </div>
      )}

      {error && <p role="alert">{error}</p>}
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

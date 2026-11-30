import { useState } from 'react';
import {
  PanelLeftClose,
  Plus,
  ShieldBan,
  ShieldCheck,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import { useElencoConversazioni } from '../../application/hooks/useElencoConversazioni';
import { useGruppi } from '../../application/hooks/useGruppi';
import { useRelazioni } from '../../application/hooks/useRelazioni';
import { useDispatch, useSelector } from '../../application/store/hooks';
import type { ConnessioneRelay } from '../../application/store/connessioneRelaySlice';
import { pannelloContattiAlternato } from '../../application/store/navigazioneSlice';
import {
  selectIdentitaBloccate,
  type VoceElencoConversazioni,
  type VoceElencoGruppo,
} from '../../application/store/selectors';
import type { GroupId, InvitoGruppoRicevuto } from '../../domain/gruppi';
import type { StatoContatto } from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import CreateGroupDialog from '../groups/CreateGroupDialog';
import { Button } from '../kit/Button';
import AddContactDialog from './AddContactDialog';
import { contactField } from './contactField';

const statusLabel: Record<StatoContatto, string> = {
  'in-attesa': 'In attesa del Contatto',
  offline: 'Offline',
  negoziazione: 'Negoziazione…',
  'riattivazione-necessaria': 'Riattivazione necessaria',
  'sessione-sicura': 'Sessione sicura',
};

type IntentRowProps = {
  tacitusId: TacitusId;
};

const IntentRow = ({ tacitusId }: IntentRowProps) => {
  const { annullaIntento } = useRelazioni();
  const cancel = () => annullaIntento(tacitusId);
  return (
    <div className="contact">
      <span className="avatar" aria-hidden="true">
        <UserRound size={22} />
      </span>
      <span>
        <strong>Intento di contatto</strong>
        <small>In attesa del Contatto</small>
        <code>{tacitusId}</code>
      </span>
      <Button
        type="button"
        variant="ghost"
        className="icon-button"
        onClick={cancel}
        aria-label="Annulla Intento">
        <X size={20} aria-hidden="true" />
      </Button>
    </div>
  );
};

type ConversationRowProps = Extract<
  VoceElencoConversazioni,
  { tipo: 'conversazione' }
> & {
  onSelect: (tacitusId: TacitusId) => void;
};

const ConversationRow = ({
  attiva,
  nickname,
  nonLetti,
  onSelect,
  stato,
  tacitusId,
}: ConversationRowProps) => {
  const fotoInAttesa = useSelector(state => !!state.album.offerte[tacitusId]);
  const select = () => onSelect(tacitusId);
  return (
    <Button
      type="button"
      variant="ghost"
      className={`!grid contact ${stato} ${attiva ? 'selected' : ''}`}
      aria-current={attiva ? 'true' : undefined}
      aria-label={`${nickname}, ${statusLabel[stato]}${fotoInAttesa ? ', Foto da accettare' : ''}${nonLetti > 0 ? `, ${nonLetti} non letti` : ''}`}
      title={`${nickname} · ${statusLabel[stato]}`}
      onClick={select}>
      <span
        className="avatar"
        data-field={contactField(tacitusId)}
        aria-hidden="true">
        {nickname[0].toUpperCase()}
      </span>
      <span>
        <strong>{nickname}</strong>
        <small className={`contact-state ${stato}`}>{statusLabel[stato]}</small>
        {fotoInAttesa && <small>Foto da accettare</small>}
      </span>
      {nonLetti > 0 && <b className="unread">{nonLetti}</b>}
    </Button>
  );
};

type GroupInviteRowProps = {
  collapsed: boolean;
  invito: InvitoGruppoRicevuto;
  onAccept: (groupId: GroupId) => void;
  onDecline: (groupId: GroupId) => void;
  onExpand: () => void;
};

const GroupInviteRow = ({
  collapsed,
  invito,
  onAccept,
  onDecline,
  onExpand,
}: GroupInviteRowProps) => {
  const accept = () => onAccept(invito.groupId);
  const decline = () => onDecline(invito.groupId);
  const content = (
    <>
      <span
        className="avatar"
        data-field={contactField(invito.groupId)}
        aria-hidden="true">
        <Users size={22} />
      </span>
      <span className="group-invite-info">
        <strong>{invito.nome}</strong>
        <small>Invito da {invito.creatoreNickname}</small>
      </span>
    </>
  );
  if (collapsed) {
    const expandLabel = `Invito al Gruppo ${invito.nome} da ${invito.creatoreNickname}, espandi per rispondere`;
    return (
      <Button
        type="button"
        variant="ghost"
        className="!grid contact group-invite"
        aria-label={expandLabel}
        title={expandLabel}
        onClick={onExpand}>
        {content}
        <b className="unread invite-badge" aria-hidden="true">
          !
        </b>
      </Button>
    );
  }
  return (
    <div
      className="contact group-invite"
      title={`Invito a ${invito.nome} da ${invito.creatoreNickname}`}>
      {content}
      <div className="group-invite-actions">
        <Button type="button" variant="primary" onClick={accept}>
          Accetta
        </Button>
        <Button type="button" onClick={decline}>
          Rifiuta
        </Button>
      </div>
    </div>
  );
};

const groupRowStatus = (
  stato: VoceElencoGruppo['stato'],
  onlineCount: number,
  connection: ConnessioneRelay,
): { label: string; stateClass: string } => {
  if (stato === 'rimosso') return { label: 'Rimosso', stateClass: 'offline' };
  if (stato === 'eliminato') {
    return { label: 'Eliminato', stateClass: 'offline' };
  }
  if (onlineCount === 0 && connection === 'offline') {
    return { label: 'Offline', stateClass: 'offline' };
  }
  if (onlineCount === 0) {
    return { label: 'Connessione sicura…', stateClass: 'negoziazione' };
  }
  if (onlineCount === 1) {
    return { label: 'Solo tu online', stateClass: 'solo' };
  }
  return { label: `${onlineCount} online`, stateClass: 'sessione-sicura' };
};

type GroupRowProps = VoceElencoGruppo & {
  connection: ConnessioneRelay;
  onSelect: (groupId: GroupId) => void;
};

const GroupRow = ({
  attiva,
  connection,
  groupId,
  nome,
  nonLetti,
  onSelect,
  onlineCount,
  stato,
}: GroupRowProps) => {
  const { label, stateClass } = groupRowStatus(stato, onlineCount, connection);
  const select = () => onSelect(groupId);
  return (
    <Button
      type="button"
      variant="ghost"
      className={`!grid contact ${stateClass} ${attiva ? 'selected' : ''}`}
      aria-current={attiva ? 'true' : undefined}
      aria-label={`${nome}, ${label}${nonLetti > 0 ? `, ${nonLetti} non letti` : ''}`}
      title={`${nome} · ${label}`}
      onClick={select}>
      <span
        className="avatar"
        data-field={contactField(groupId)}
        aria-hidden="true">
        <Users size={20} />
      </span>
      <span>
        <strong>{nome}</strong>
        <small className={`contact-state ${stateClass}`}>{label}</small>
      </span>
      {nonLetti > 0 && <b className="unread">{nonLetti}</b>}
    </Button>
  );
};

type BlockedRowProps = { tacitusId: TacitusId };

const BlockedRow = ({ tacitusId }: BlockedRowProps) => {
  const { sbloccaContatto } = useRelazioni();
  const unblock = () => sbloccaContatto(tacitusId);
  return (
    <div className="contact blocked-contact">
      <span className="avatar" aria-hidden="true">
        <ShieldBan size={22} />
      </span>
      <span>
        <strong>Identità bloccata</strong>
        <code>{tacitusId}</code>
      </span>
      <Button
        type="button"
        onClick={unblock}
        aria-label="Sblocca"
        title="Sblocca">
        <ShieldCheck className="unblock-icon" size={22} aria-hidden="true" />
        <span>Sblocca</span>
      </Button>
    </div>
  );
};

const ConversationList = () => {
  const dispatch = useDispatch();
  const collapsed = useSelector(state => state.navigazione.contattiRidotti);
  const connection = useSelector(state => state.connessioneRelay);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const { seleziona, voci } = useElencoConversazioni();
  const {
    accettaInvito,
    gruppi,
    invitiRicevuti,
    rifiutaInvito,
    selezionaGruppo,
  } = useGruppi();
  const blocchi = useSelector(selectIdentitaBloccate);
  const openDialog = () => setDialogOpen(true);
  const closeDialog = () => setDialogOpen(false);
  const openGroupDialog = () => setGroupDialogOpen(true);
  const closeGroupDialog = () => setGroupDialogOpen(false);
  const toggleContacts = () => dispatch(pannelloContattiAlternato());

  const intenti = voci.filter(voce => voce.tipo === 'intento');
  const conversazioni = voci.filter(voce => voce.tipo === 'conversazione');
  const isEmpty =
    invitiRicevuti.length === 0 && gruppi.length === 0 && voci.length === 0;

  return (
    <aside
      id="conversation-list"
      className="conversation-list"
      aria-label="Conversazioni">
      <div className="panel-title">
        <h1>Conversazioni</h1>
        <Button
          variant="ghost"
          className="sidebar-toggle icon-button"
          onClick={toggleContacts}
          aria-controls="conversation-list"
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Espandi Contatti' : 'Riduci Contatti'}
          title={collapsed ? 'Espandi Contatti' : 'Riduci Contatti'}>
          <PanelLeftClose size={22} aria-hidden="true" />
        </Button>
        <CreateGroupDialog
          open={groupDialogOpen}
          onClose={closeGroupDialog}
          trigger={
            <Button
              className="create-group icon-button"
              variant="ghost"
              onClick={openGroupDialog}
              aria-label="Crea Gruppo"
              title="Crea Gruppo">
              <Users size={22} aria-hidden="true" />
            </Button>
          }
        />
        <AddContactDialog
          open={dialogOpen}
          onClose={closeDialog}
          trigger={
            <Button
              className="add icon-button"
              variant="ghost"
              onClick={openDialog}
              aria-label="Aggiungi Contatto"
              title="Aggiungi Contatto">
              <Plus size={24} aria-hidden="true" />
            </Button>
          }
        />
      </div>
      {isEmpty ? (
        <p className="empty">Aggiungi il Tacitus ID di una persona online.</p>
      ) : (
        <>
          {invitiRicevuti.map(invito => (
            <GroupInviteRow
              key={invito.groupId}
              collapsed={collapsed}
              invito={invito}
              onAccept={accettaInvito}
              onDecline={rifiutaInvito}
              onExpand={toggleContacts}
            />
          ))}
          {intenti.map(voce => (
            <IntentRow key={voce.tacitusId} tacitusId={voce.tacitusId} />
          ))}
          {gruppi.map(gruppo => (
            <GroupRow
              key={gruppo.groupId}
              {...gruppo}
              connection={connection}
              onSelect={selezionaGruppo}
            />
          ))}
          {conversazioni.map(voce => (
            <ConversationRow
              key={voce.tacitusId}
              {...voce}
              onSelect={seleziona}
            />
          ))}
        </>
      )}
      {blocchi.length > 0 && (
        <section className="blocked-identities">
          <h2>Identità bloccate</h2>
          {blocchi.map(({ tacitusId }) => (
            <BlockedRow key={tacitusId} tacitusId={tacitusId} />
          ))}
        </section>
      )}
    </aside>
  );
};

export default ConversationList;

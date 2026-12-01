import { useState } from 'react';
import { Check, MessageSquare, UserPlus } from 'lucide-react';
import { useRelazioni } from '../../application/hooks/useRelazioni';
import { conversazioneSelezionata } from '../../application/store/conversazioniSlice';
import {
  invioContattoCondivisoGruppoRichiesto,
  invioContattoCondivisoRichiesto,
} from '../../application/store/eventi';
import {
  avvisoMostrato,
  erroreMostrato,
} from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { selectContatti } from '../../application/store/selectors';
import type { GroupId } from '../../domain/gruppi';
import type { ContattoCondiviso } from '../../domain/messaggi';
import type { Contatto } from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import { contactField } from '../contacts/contactField';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';

type SharedContactCardProps = {
  contatto: ContattoCondiviso;
};

export const SharedContactCard = ({ contatto }: SharedContactCardProps) => {
  const dispatch = useDispatch();
  const { creaIntento } = useRelazioni();
  const ownId = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : undefined,
  );
  const existingContact = useSelector(
    state => state.relazioni.contatti[contatto.tacitusId],
  );
  const pendingIntent = useSelector(
    state => state.relazioni.intenti[contatto.tacitusId],
  );
  const isBlocked = useSelector(
    state => state.relazioni.blocchi[contatto.tacitusId] !== undefined,
  );
  const isOnline = useSelector(state => state.connessioneRelay === 'online');

  const isSelf = ownId === contatto.tacitusId;

  const handleOpenChat = () => {
    dispatch(conversazioneSelezionata(contatto.tacitusId));
  };

  const handleAddContact = () => {
    try {
      creaIntento(contatto.tacitusId);
      dispatch(
        avvisoMostrato(`Richiesta di contatto inviata a ${contatto.nickname}.`),
      );
    } catch (reason) {
      dispatch(
        erroreMostrato(
          reason instanceof Error
            ? reason.message
            : 'Invio richiesta di contatto non riuscito.',
        ),
      );
    }
  };

  return (
    <div className="shared-contact-card" data-selectable="true">
      <div className="shared-contact-header">
        <span
          className="avatar"
          data-field={contactField(contatto.tacitusId)}
          aria-hidden="true">
          {contatto.nickname[0].toUpperCase()}
        </span>
        <div className="shared-contact-meta">
          <strong>{contatto.nickname}</strong>
          <code>{contatto.tacitusId}</code>
        </div>
      </div>
      <div className="shared-contact-actions">
        {isSelf ? (
          <span className="shared-contact-status">Il tuo profilo</span>
        ) : existingContact ? (
          <Button type="button" variant="ghost" onClick={handleOpenChat}>
            <MessageSquare size={15} aria-hidden="true" />
            Apri chat
          </Button>
        ) : isBlocked ? (
          <span className="shared-contact-status">Contatto bloccato</span>
        ) : pendingIntent ? (
          <span className="shared-contact-status">
            <Check size={14} aria-hidden="true" /> Richiesta inviata
          </span>
        ) : (
          <Button
            type="button"
            variant="primary"
            disabled={!isOnline}
            onClick={handleAddContact}>
            <UserPlus size={15} aria-hidden="true" />
            Aggiungi Contatto
          </Button>
        )}
      </div>
    </div>
  );
};

type ShareContactRowProps = {
  contatto: Contatto;
  onShare: (contatto: ContattoCondiviso) => void;
};

const ShareContactRow = ({ contatto, onShare }: ShareContactRowProps) => {
  const handleClick = () =>
    onShare({ tacitusId: contatto.tacitusId, nickname: contatto.nickname });
  return (
    <div className="group-member-row">
      <div className="group-member-meta">
        <div className="group-member-name">
          <strong>{contatto.nickname}</strong>
        </div>
        <small className="contact-request-code">{contatto.tacitusId}</small>
      </div>
      <Button
        type="button"
        variant="primary"
        onClick={handleClick}
        aria-label={`Inoltra ${contatto.nickname}`}>
        Inoltra
      </Button>
    </div>
  );
};

type ShareContactPickerProps = {
  scope: 'contatto' | 'gruppo';
  targetId: TacitusId | GroupId;
  disabled: boolean;
  title?: string;
};

export const ShareContactPicker = ({
  disabled,
  scope,
  targetId,
  title,
}: ShareContactPickerProps) => {
  const dispatch = useDispatch();
  const [open, setOpen] = useState(false);
  const contatti = useSelector(selectContatti);
  const blocchi = useSelector(state => state.relazioni.blocchi);

  const shareableContacts = contatti.filter(
    contatto =>
      !blocchi[contatto.tacitusId] &&
      (scope !== 'contatto' || contatto.tacitusId !== targetId),
  );

  const handleOpenChange = (nextOpen: boolean) => setOpen(nextOpen);

  const handleShare = (contatto: ContattoCondiviso) => {
    if (scope === 'gruppo') {
      dispatch(
        invioContattoCondivisoGruppoRichiesto({
          groupId: targetId as GroupId,
          contatto,
        }),
      );
    } else {
      dispatch(
        invioContattoCondivisoRichiesto({
          tacitusId: targetId as TacitusId,
          contatto,
        }),
      );
    }
    setOpen(false);
  };

  return (
    <Modal
      open={open}
      onOpenChange={handleOpenChange}
      title="Condividi un Contatto"
      description="Inoltra un contatto della tua rubrica in modo cifrato: il destinatario potrà inviargli una richiesta direttamente da Tacitus."
      trigger={
        <Button
          type="button"
          variant="ghost"
          className="icon-button"
          disabled={disabled}
          aria-label="Condividi contatto"
          title={title ?? 'Condividi un contatto'}>
          <UserPlus size={20} aria-hidden="true" />
        </Button>
      }>
      {shareableContacts.length === 0 ? (
        <p className="contact-settings-description">
          Nessun altro Contatto disponibile da condividere.
        </p>
      ) : (
        <div className="group-member-list">
          {shareableContacts.map(contatto => (
            <ShareContactRow
              key={contatto.tacitusId}
              contatto={contatto}
              onShare={handleShare}
            />
          ))}
        </div>
      )}
    </Modal>
  );
};

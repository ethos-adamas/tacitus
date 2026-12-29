import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Check, MessageSquare, PenLine, UserPlus } from 'lucide-react';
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
import {
  haNicknameLocale,
  nomeVisualizzatoContatto,
  type Contatto,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import { contactField } from '../contacts/contactField';
import { ProfilePhoto } from '../identity/ProfilePhoto';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';

type SharedContactCardProps = {
  contatto: ContattoCondiviso;
};

export const SharedContactCard = ({ contatto }: SharedContactCardProps) => {
  const dispatch = useDispatch();
  const { accettaRichiesta, creaIntento } = useRelazioni();
  const [adding, setAdding] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const addingRef = useRef(false);
  const acceptingRef = useRef(false);
  const mountedRef = useRef(true);
  const ownId = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : undefined,
  );
  const existingContact = useSelector(
    state => state.relazioni.contatti[contatto.tacitusId],
  );
  const incomingRequest = useSelector(
    state => state.relazioni.richiesteRicevute[contatto.tacitusId],
  );
  const pendingIntent = useSelector(
    state => state.relazioni.intenti[contatto.tacitusId],
  );
  const isBlocked = useSelector(
    state => state.relazioni.blocchi[contatto.tacitusId] !== undefined,
  );
  const isOnline = useSelector(state => state.connessioneRelay === 'online');

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if ((!isOnline || !incomingRequest) && acceptingRef.current) {
      acceptingRef.current = false;
      setAccepting(false);
    }
  }, [incomingRequest, isOnline]);

  const isSelf = ownId === contatto.tacitusId;
  const isRenamed =
    existingContact !== undefined && haNicknameLocale(existingContact);
  const displayName = isRenamed
    ? nomeVisualizzatoContatto(existingContact)
    : contatto.nickname;

  const handleOpenChat = () => {
    dispatch(conversazioneSelezionata(contatto.tacitusId));
  };

  const handleAcceptRequest = () => {
    if (acceptingRef.current || !isOnline) return;
    acceptingRef.current = true;
    setAccepting(true);
    const accepted = accettaRichiesta(contatto.tacitusId);
    if (accepted !== false) {
      dispatch(avvisoMostrato(`Richiesta di ${contatto.nickname} accettata.`));
    } else {
      acceptingRef.current = false;
      setAccepting(false);
    }
  };

  const addContact = async () => {
    if (adding || addingRef.current) return;
    addingRef.current = true;
    setAdding(true);
    try {
      await creaIntento(contatto.tacitusId, {
        nicknameContestoGruppo: contatto.nickname,
      });
      if (!mountedRef.current) return;
      dispatch(
        avvisoMostrato(`Richiesta di contatto inviata a ${contatto.nickname}.`),
      );
    } catch (reason) {
      if (!mountedRef.current) return;
      dispatch(
        erroreMostrato(
          reason instanceof Error
            ? reason.message
            : 'Invio richiesta di contatto non riuscito.',
        ),
      );
    } finally {
      addingRef.current = false;
      if (mountedRef.current) {
        setAdding(false);
      }
    }
  };

  const handleAddContact = () => {
    void addContact();
  };

  return (
    <div className="shared-contact-card" data-selectable="true">
      <div className="shared-contact-header">
        <span
          className="avatar"
          data-field={contactField(contatto.tacitusId)}
          aria-hidden="true">
          <ProfilePhoto tacitusId={contatto.tacitusId} name={displayName} />
        </span>
        <div className="shared-contact-meta">
          {isRenamed ? (
            <>
              <span className="contact-name-row">
                <strong className="contact-name-title">{displayName}</strong>
                <PenLine
                  size={13}
                  className="contact-renamed-icon"
                  aria-hidden="true"
                />
              </span>
              <small className="shared-contact-original">
                originale: {existingContact.nickname}
              </small>
            </>
          ) : (
            <strong>{contatto.nickname}</strong>
          )}
          <code>{contatto.tacitusId}</code>
        </div>
      </div>
      <div className="shared-contact-actions">
        {isSelf ? (
          <span className="shared-contact-status">Il tuo contatto</span>
        ) : existingContact ? (
          <Button type="button" variant="ghost" onClick={handleOpenChat}>
            <MessageSquare size={15} aria-hidden="true" />
            Apri chat
          </Button>
        ) : isBlocked ? (
          <span className="shared-contact-status">Contatto bloccato</span>
        ) : incomingRequest ? (
          <Button
            type="button"
            variant="primary"
            disabled={!isOnline || accepting}
            onClick={handleAcceptRequest}>
            <Check size={15} aria-hidden="true" />
            Accetta richiesta
          </Button>
        ) : pendingIntent ? (
          <span className="shared-contact-status">
            <Check size={14} aria-hidden="true" /> Richiesta inviata
          </span>
        ) : (
          <Button
            type="button"
            variant="primary"
            disabled={!isOnline || adding}
            onClick={handleAddContact}>
            <UserPlus size={15} aria-hidden="true" />
            {adding ? 'Invio…' : 'Aggiungi contatto'}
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
  const displayName = nomeVisualizzatoContatto(contatto);
  const isRenamed = haNicknameLocale(contatto);
  const handleClick = () =>
    onShare({ tacitusId: contatto.tacitusId, nickname: contatto.nickname });
  return (
    <div data-private className="group-member-row">
      <div className="group-member-meta">
        <div className="group-member-name">
          <strong>{displayName}</strong>
          {isRenamed && (
            <PenLine
              size={13}
              className="contact-renamed-icon"
              aria-hidden="true"
            />
          )}
        </div>
        {isRenamed && (
          <small className="shared-contact-original">
            originale: {contatto.nickname}
          </small>
        )}
        <code className="contact-request-code">{contatto.tacitusId}</code>
      </div>
      <Button
        type="button"
        variant="primary"
        onClick={handleClick}
        aria-label={`Inoltra ${displayName}`}>
        Inoltra
      </Button>
    </div>
  );
};

type ShareContactPickerProps = (
  | { scope: 'contatto'; targetId: TacitusId }
  | { scope: 'gruppo'; targetId: GroupId }
) & {
  disabled: boolean;
  title?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  trigger?: ReactElement | null;
};

export const ShareContactPicker = (props: ShareContactPickerProps) => {
  const { disabled, onCloseAutoFocus, onOpenChange, open, title, trigger } =
    props;
  const dispatch = useDispatch();
  const [internalOpen, setInternalOpen] = useState(false);
  const [prevDisabled, setPrevDisabled] = useState(disabled);
  const isControlled = open !== undefined;
  if (prevDisabled !== disabled) {
    setPrevDisabled(disabled);
    if (disabled && !isControlled && internalOpen) {
      setInternalOpen(false);
    }
  }
  const dialogOpen = (isControlled ? open : internalOpen) && !disabled;
  const contatti = useSelector(selectContatti);
  const blocchi = useSelector(state => state.relazioni.blocchi);

  const shareableContacts = contatti.filter(
    contatto =>
      !blocchi[contatto.tacitusId] &&
      (props.scope !== 'contatto' || contatto.tacitusId !== props.targetId),
  );

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && disabled) return;
    if (!isControlled) {
      setInternalOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  };

  const handleShare = (contatto: ContattoCondiviso) => {
    if (disabled) return;
    if (props.scope === 'gruppo') {
      dispatch(
        invioContattoCondivisoGruppoRichiesto({
          groupId: props.targetId,
          contatto,
        }),
      );
    } else {
      dispatch(
        invioContattoCondivisoRichiesto({
          tacitusId: props.targetId,
          contatto,
        }),
      );
    }
    handleOpenChange(false);
  };

  const resolvedTrigger =
    trigger === null
      ? undefined
      : (trigger ?? (
          <Button
            type="button"
            variant="ghost"
            className="icon-button"
            disabled={disabled}
            aria-label="Condividi contatto"
            title={title ?? 'Condividi un contatto'}>
            <UserPlus size={20} aria-hidden="true" />
          </Button>
        ));

  return (
    <Modal
      open={dialogOpen}
      onOpenChange={handleOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      title="Condividi un contatto"
      description="Inoltra un contatto della tua rubrica: il destinatario potrà inviargli una richiesta direttamente da Tacitus."
      trigger={resolvedTrigger}>
      {shareableContacts.length === 0 ? (
        <p className="contact-settings-description">
          Nessun altro contatto disponibile da condividere.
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

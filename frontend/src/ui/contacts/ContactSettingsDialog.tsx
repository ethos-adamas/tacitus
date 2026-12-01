import { useState } from 'react';
import { Ellipsis } from 'lucide-react';
import { useRelazioni } from '../../application/hooks/useRelazioni';
import { useSelector } from '../../application/store/hooks';
import type { Messaggio } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { Button } from '../kit/Button';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { Modal } from '../kit/Modal';
import { AlbumConsent } from '../conversation/Album';
import ChatMediaSection from '../conversation/ChatMediaSection';

const EMPTY_MESSAGES: readonly Messaggio[] = [];

type ContactSettingsDialogProps = {
  tacitusId: TacitusId;
  nickname: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onJumpToMessage?: (messageId: string) => void;
};

const ContactSettingsDialog = ({
  nickname,
  onJumpToMessage,
  onOpenChange,
  open,
  tacitusId,
}: ContactSettingsDialogProps) => {
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = open !== undefined;
  const dialogOpen = isControlled ? open : internalOpen;
  const { bloccaContatto, rimuoviContatto } = useRelazioni();
  const ricezioneGlobale = useSelector(
    state => state.album.preferenze.abilitate,
  );
  const messages = useSelector(
    state =>
      state.conversazioni.perContatto[tacitusId]?.messaggi ?? EMPTY_MESSAGES,
  );
  const error = useSelector(state => state.feedback.errore);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!isControlled) {
      setInternalOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  };
  const removeContact = () => rimuoviContatto(tacitusId);
  const blockContact = () => bloccaContatto(tacitusId);

  return (
    <Modal
      open={dialogOpen}
      onOpenChange={handleOpenChange}
      trigger={
        <Button
          type="button"
          variant="ghost"
          className="contact-settings-trigger icon-button"
          aria-label="Impostazioni del Contatto"
          title={`Opzioni di ${nickname}`}>
          <Ellipsis size={22} aria-hidden="true" />
        </Button>
      }
      title="Impostazioni del Contatto">
      <div className="contact-identity">
        <strong>{nickname}</strong>
        <code>{tacitusId}</code>
      </div>
      <AlbumConsent tacitusId={tacitusId} />
      <p className="contact-settings-description">
        Le modifiche ai consensi si applicano subito.
      </p>
      {!ricezioneGlobale && (
        <p role="status" className="contact-settings-description">
          La ricezione di dati (foto e file) è disattivata nelle impostazioni
          generali.
        </p>
      )}
      <ChatMediaSection
        scopeId={tacitusId}
        messages={messages}
        contactName={nickname}
        open={dialogOpen}
        onJumpToMessage={onJumpToMessage}
      />
      {error && <p role="alert">{error}</p>}
      <section className="contact-management">
        <h3>Gestione del Contatto</h3>
        <ConfirmDialog
          trigger={<Button variant="danger">Rimuovi Contatto</Button>}
          title="Rimuovere il Contatto?"
          description={`Rimuovere ${nickname} e cancellare la Conversazione e gli Album locali?`}
          confirmLabel="Rimuovi definitivamente"
          onConfirm={removeContact}
        />
        <ConfirmDialog
          trigger={<Button variant="danger">Blocca Contatto</Button>}
          title="Bloccare il Contatto?"
          description={`Bloccare ${nickname} e cancellare la Conversazione e gli Album locali?`}
          confirmLabel="Blocca definitivamente"
          onConfirm={blockContact}
        />
      </section>
    </Modal>
  );
};

export default ContactSettingsDialog;

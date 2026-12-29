import { eliminaCronologie } from '../../application/messaging/eliminaCronologie';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { useState } from 'react';
import { muteContattiAggiornato } from '../../application/store/preferenzeChatSlice';
import { muteGruppoAggiornato } from '../../application/store/gruppiSlice';
import type { MuteChat } from '../../domain/preferenze';
import { Modal } from '../kit/Modal';
import { ChatMute } from './ChatMute';
import {
  Archive,
  ArchiveRestore,
  BellOff,
  ListChecks,
  Trash2,
  X,
} from 'lucide-react';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { archivioChatImpostato } from '../../application/store/chatArchiviateSlice';
import { erroreMostrato } from '../../application/store/feedbackSlice';
import {
  selezioneChatAvviata,
  selezioneChatChiusa,
} from '../../application/store/navigazioneSlice';
import { selectElencoChatOrdinato } from '../../application/store/selectors';
import { MAX_CHAT_ARCHIVIATE } from '../../domain/elencoChat';
import { Button } from '../kit/Button';

export const ChatSelectionTrigger = () => {
  const dispatch = useDispatch();
  const start = () => dispatch(selezioneChatAvviata());
  return (
    <Button
      type="button"
      className="icon-button"
      variant="ghost"
      onClick={start}
      aria-label="Seleziona chat"
      title="Seleziona chat">
      <ListChecks size={20} aria-hidden="true" />
    </Button>
  );
};

export const ChatSelection = ({ archived }: { archived: boolean }) => {
  const dispatch = useDispatch();
  const selection = useSelector(state => state.navigazione.selezioneChat);
  const archiveKeys = useSelector(state => state.chatArchiviate.chiavi);
  const { fissate, recenti, archiviate } = useSelector(
    selectElencoChatOrdinato,
  );
  const visible = archived ? archiviate : [...fissate, ...recenti];
  const chosen = visible.filter(chat => selection?.[chat.chiave]);
  const count = chosen.length;
  const [muteOpen, setMuteOpen] = useState(false);
  const cancel = () => dispatch(selezioneChatChiusa());
  const contatti = chosen.flatMap(chat =>
    chat.tipo === 'conversazione' ? [chat.tacitusId] : [],
  );
  const remove = () => {
    const gruppi = chosen.flatMap(chat =>
      chat.tipo === 'gruppo' ? [chat.groupId] : [],
    );
    dispatch(eliminaCronologie({ contatti, gruppi }));
    cancel();
  };
  const mute = (finoA?: MuteChat) => {
    if (contatti.length) dispatch(muteContattiAggiornato({ contatti, finoA }));
    for (const chat of chosen) {
      if (chat.tipo === 'gruppo')
        dispatch(
          muteGruppoAggiornato({
            groupId: chat.groupId,
            silenziatoFinoA: finoA,
          }),
        );
    }
    cancel();
  };
  const archive = () => {
    const keys = new Set(chosen.map(chat => chat.chiave));
    const next = archived
      ? archiveKeys.filter(key => !keys.has(key))
      : [...archiveKeys, ...keys];
    if (next.length > MAX_CHAT_ARCHIVIATE) {
      dispatch(
        erroreMostrato(
          'Archivio pieno. Rimuovi alcune chat prima di aggiungerne altre.',
        ),
      );
      return;
    }
    dispatch(archivioChatImpostato({ chiavi: next, aggiornatoIl: Date.now() }));
    cancel();
  };
  const archiveLabel = archived
    ? "Rimuovi selezionate dall'archivio"
    : 'Archivia selezionate';
  const ArchiveIcon = archived ? ArchiveRestore : Archive;
  return (
    <div
      className="panel-title chat-selection"
      role="toolbar"
      aria-label="Azioni chat selezionate">
      <Button
        type="button"
        variant="ghost"
        className="icon-button"
        aria-label="Annulla selezione"
        title="Annulla selezione"
        onClick={cancel}>
        <X size={20} aria-hidden="true" />
      </Button>
      <h1 aria-live="polite">
        {count} <span>{count === 1 ? 'selezionata' : 'selezionate'}</span>
      </h1>
      <Button
        type="button"
        variant="ghost"
        className="icon-button"
        aria-label={archiveLabel}
        title={archiveLabel}
        disabled={!count}
        onClick={archive}>
        <ArchiveIcon size={20} aria-hidden="true" />
      </Button>
      <Modal
        open={muteOpen}
        onOpenChange={setMuteOpen}
        title="Notifiche delle chat"
        trigger={
          <Button
            type="button"
            variant="ghost"
            className="icon-button"
            aria-label="Silenzia selezionate"
            title="Silenzia selezionate"
            disabled={!count}>
            <BellOff size={20} aria-hidden="true" />
          </Button>
        }>
        <ChatMute label="Notifiche chat selezionate" multiple onChange={mute} />
        <p className="settings-help">
          Le menzioni dei gruppi seguono le impostazioni del gruppo. Le
          notifiche push offline restano generiche e non distinguono le chat.
        </p>
      </Modal>
      <ConfirmDialog
        trigger={
          <Button
            type="button"
            className="icon-button"
            disabled={!count}
            title="Elimina cronologie"
            aria-label="Elimina cronologie"
            variant="ghost">
            <Trash2 size={20} aria-hidden="true" />
          </Button>
        }
        title={
          count === 1
            ? 'Eliminare la cronologia di questa chat?'
            : 'Eliminare le cronologie di ' + count + ' chat?'
        }
        description="Elimini messaggi, bozze e allegati locali. Conservi i contatti e resti nei gruppi. Le copie sugli altri dispositivi possono tornare con la sincronizzazione. Non puoi annullare questa operazione."
        confirmLabel="Elimina da questo dispositivo"
        onConfirm={remove}
      />
    </div>
  );
};

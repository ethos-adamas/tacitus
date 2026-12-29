import { useMemo, useState, type ChangeEvent } from 'react';
import {
  Bookmark,
  CheckSquare,
  Copy,
  Download,
  Forward,
  Pencil,
  Tags,
  X,
} from 'lucide-react';
import type { ChatTarget } from '../../application/messaging/inoltro';
import { useSelector } from '../../application/store/hooks';
import {
  selectElencoChatOrdinato,
  type VoceChatElenco,
} from '../../application/store/selectors';
import { normalizeSearchString } from '../../infrastructure/search/messageSearchIndex';
import { Button } from '../kit/Button';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { Modal } from '../kit/Modal';
import { TextInput } from '../kit/Fields';
import type { MessageActions } from './useMessageActions';

export const ExtraMessageActions = ({
  actions,
  canEdit,
  close,
}: {
  actions: ReturnType<MessageActions['menu']>;
  canEdit: boolean;
  close: () => void;
}) => {
  const action = (fn: () => unknown) => () => {
    close();
    void fn();
  };
  const copy = action(actions.copy);
  const save = actions.save && action(actions.save);
  const edit = actions.edit && canEdit && action(actions.edit);
  const organize = actions.organize && action(actions.organize);
  const forward = action(actions.forward);
  const select = action(actions.select);
  return (
    <>
      {edit && (
        <Button
          variant="ghost"
          className="message-context-action"
          onClick={edit}>
          <Pencil size={18} />
          Modifica
        </Button>
      )}
      <Button variant="ghost" className="message-context-action" onClick={copy}>
        <Copy size={18} />
        Copia testo
      </Button>
      <Button
        variant="ghost"
        className="message-context-action"
        onClick={forward}>
        <Forward size={18} />
        Inoltra
      </Button>
      {save && (
        <Button
          variant="ghost"
          className="message-context-action"
          onClick={save}>
          <Bookmark size={18} />
          Salva nei messaggi salvati
        </Button>
      )}
      {organize && (
        <Button
          variant="ghost"
          className="message-context-action"
          onClick={organize}>
          <Tags size={18} />
          Organizza nota
        </Button>
      )}
      <Button
        variant="ghost"
        className="message-context-action"
        onClick={select}>
        <CheckSquare size={18} />
        Seleziona
      </Button>
    </>
  );
};
export const SelectionBar = ({ actions }: { actions: MessageActions }) => {
  const { batch, cancel, busy } = actions;
  if (!batch) return null;
  return (
    <div
      role="toolbar"
      aria-label="Messaggi selezionati"
      className="selection-bar">
      <Button
        variant="ghost"
        aria-label="Annulla selezione"
        disabled={busy}
        onClick={cancel}>
        <X size={19} />
      </Button>
      <strong>{actions.selected.size}</strong>
      <Button
        variant="ghost"
        title="Copia testo"
        aria-label="Copia testo"
        disabled={busy}
        onClick={batch.copy}>
        <Copy size={18} />
      </Button>
      {batch.save && (
        <Button
          variant="ghost"
          title="Salva nei messaggi salvati"
          aria-label="Salva nei messaggi salvati"
          disabled={busy}
          onClick={batch.save}>
          <Bookmark size={18} />
        </Button>
      )}
      {batch.download && (
        <ConfirmDialog
          title="Scarica gli allegati?"
          description="Il file ZIP conterrà copie in chiaro degli allegati. Chi ha accesso ai download del dispositivo potrà aprirle."
          confirmLabel="Scarica ZIP"
          onConfirm={batch.download}
          trigger={
            <Button
              variant="ghost"
              title="Scarica allegati in ZIP"
              aria-label="Scarica allegati in ZIP"
              disabled={busy}>
              <Download size={18} />
            </Button>
          }
        />
      )}
      <Button
        variant="ghost"
        title="Inoltra"
        aria-label="Inoltra"
        disabled={busy}
        onClick={batch.forward}>
        <Forward size={18} />
      </Button>
    </div>
  );
};

const chatTitle = (chat: VoceChatElenco) =>
  chat.tipo === 'gruppo' ? chat.nome : chat.nickname;

const normalizeTargetName = (name: string) =>
  normalizeSearchString(name.trim().replace(/\s+/g, ' '));

const ForwardTarget = ({
  chat,
  showId,
  choose,
}: {
  chat: VoceChatElenco;
  showId: boolean;
  choose: (dest: ChatTarget) => void;
}) => {
  const destination: ChatTarget =
    chat.tipo === 'gruppo'
      ? { tipo: 'gruppo', id: chat.groupId }
      : { tipo: 'contatto', id: chat.tacitusId };
  const select = () => choose(destination);
  return (
    <Button
      className="forward-target"
      data-private
      variant="ghost"
      onClick={select}>
      <bdi>{chatTitle(chat)}</bdi>{' '}
      <small>{destination.tipo === 'gruppo' ? 'Gruppo' : 'Contatto'}</small>{' '}
      {showId && <code>{destination.id}</code>}
    </Button>
  );
};
export const ForwardDialog = ({
  actions,
}: {
  actions: Pick<MessageActions, 'dismissForward' | 'busy' | 'sendForward'>;
}) => {
  const chats = useSelector(selectElencoChatOrdinato);
  const [query, setQuery] = useState('');
  const handleSearch = (e: ChangeEvent<HTMLInputElement>) =>
    setQuery(e.currentTarget.value);
  const { targets, counts } = useMemo(() => {
    const counts = new Map<string, number>();
    const targets = [...chats.fissate, ...chats.recenti, ...chats.archiviate]
      .filter(chat =>
        chat.tipo === 'gruppo'
          ? chat.stato === 'attivo'
          : chat.stato !== 'riattivazione-necessaria',
      )
      .map(chat => {
        const name = normalizeTargetName(chatTitle(chat));
        counts.set(name, (counts.get(name) ?? 0) + 1);
        return { chat, name };
      });
    return { targets, counts };
  }, [chats]);
  const search = normalizeTargetName(query);
  const results = targets.filter(({ name }) => name.includes(search));
  return (
    <Modal
      title="Inoltra a"
      open
      onOpenChange={actions.dismissForward}
      closeDisabled={actions.busy}>
      <TextInput
        data-private-edit
        autoFocus
        type="search"
        value={query}
        aria-label="Cerca destinatario"
        placeholder="Cerca destinatario"
        onChange={handleSearch}
      />
      <fieldset className="forward-targets" disabled={actions.busy}>
        {results.map(({ chat, name }) => (
          <ForwardTarget
            key={chat.chiave}
            chat={chat}
            showId={counts.get(name)! > 1}
            choose={actions.sendForward}
          />
        ))}
        {results.length === 0 && <p>Nessun destinatario disponibile.</p>}
      </fieldset>
    </Modal>
  );
};

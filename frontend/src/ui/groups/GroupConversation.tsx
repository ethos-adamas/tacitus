import { memo, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Ellipsis, Users } from 'lucide-react';
import { useGruppi } from '../../application/hooks/useGruppi';
import { useSelector } from '../../application/store/hooks';
import type { ConnessioneRelay } from '../../application/store/connessioneRelaySlice';
import type { Gruppo, MessaggioGruppo } from '../../domain/gruppi';
import { MAX_MESSAGE_LENGTH } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { contactField } from '../contacts/contactField';
import MessageComposer from '../conversation/MessageComposer';
import { Button } from '../kit/Button';
import GroupSettingsDialog from './GroupSettingsDialog';

type GroupMessageProps = {
  message: MessaggioGruppo;
  showSender: boolean;
  showTimestamp: boolean;
};

// Memoized: keystrokes in the composer must not re-render existing messages.
const GroupMessage = memo(
  ({ message, showSender, showTimestamp }: GroupMessageProps) => (
    <article
      className={`message ${message.direzione === 'ricevuto' ? 'incoming' : 'outgoing'}`}>
      {showSender && (
        <strong
          className="group-message-sender"
          data-field={contactField(message.mittenteId)}>
          {message.mittenteNickname}
        </strong>
      )}
      <p>{message.testo}</p>
      {showTimestamp && (
        <time dateTime={new Date(message.creatoIl).toISOString()}>
          {new Date(message.creatoIl).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })}
        </time>
      )}
    </article>
  ),
);

type GroupMessageHistoryProps = {
  messages: readonly MessaggioGruppo[];
};

const GroupMessageHistory = memo(({ messages }: GroupMessageHistoryProps) =>
  messages.map((message, index) => {
    const prev = messages[index - 1];
    const next = messages[index + 1];
    const showSender =
      message.direzione === 'ricevuto' &&
      (index === 0 ||
        prev.direzione !== 'ricevuto' ||
        prev.mittenteId !== message.mittenteId);
    const showTimestamp =
      next?.direzione !== message.direzione ||
      next?.mittenteId !== message.mittenteId;
    return (
      <GroupMessage
        key={message.id}
        message={message}
        showSender={showSender}
        showTimestamp={showTimestamp}
      />
    );
  }),
);

const groupStatusSubtitle = (
  stato: Gruppo['stato'],
  onlineCount: number,
  connection: ConnessioneRelay,
): string => {
  if (stato === 'rimosso') return 'Sei stato rimosso dal Gruppo';
  if (stato === 'eliminato') return 'Il Gruppo è stato eliminato dal Creatore';
  if (onlineCount === 0 && connection === 'offline') return 'Offline';
  if (onlineCount === 0) return 'Connessione sicura…';
  if (onlineCount === 1) return 'Solo tu online';
  return `${onlineCount} online`;
};

const groupStateClass = (
  stato: Gruppo['stato'],
  onlineCount: number,
  connection: ConnessioneRelay,
): string => {
  if (stato !== 'attivo') return 'offline';
  if (onlineCount === 0 && connection === 'offline') return 'offline';
  if (onlineCount === 0) return 'negoziazione';
  if (onlineCount === 1) return 'solo';
  return 'sessione-sicura';
};

type GroupConversationContentProps = {
  group: Gruppo;
  presences: Record<TacitusId, boolean>;
  onlineCount: number;
  ready: boolean;
  isCreator: boolean;
  onBack: () => void;
  onDraftChange: (bozza: string) => void;
  onSend: () => void;
};

const GroupConversationContent = ({
  group,
  isCreator,
  onBack,
  onDraftChange,
  onSend,
  onlineCount,
  presences,
  ready,
}: GroupConversationContentProps) => {
  const connection = useSelector(state => state.connessioneRelay);
  const theme = useSelector(state => state.tema.effettivo);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const messagesEnd = useRef<HTMLDivElement>(null);

  const openSettings = () => setSettingsOpen(true);

  useEffect(() => {
    const history = messagesEnd.current?.parentElement;
    if (history) history.scrollTop = history.scrollHeight;
  }, [group.messaggi]);

  const subtitle = groupStatusSubtitle(group.stato, onlineCount, connection);
  const stateClass = groupStateClass(group.stato, onlineCount, connection);
  const composerDisabled =
    group.stato !== 'attivo' || !ready || connection !== 'online';
  const composerPlaceholder =
    group.stato !== 'attivo'
      ? 'Cronologia in sola lettura'
      : !ready
        ? 'In attesa di altri membri online'
        : connection !== 'online'
          ? 'In attesa della connessione…'
          : onlineCount <= 1
            ? 'Scrivi un messaggio (consegna al rientro dei membri)'
            : 'Scrivi un messaggio';

  return (
    <>
      <div
        className="conversation-title"
        data-field={contactField(group.groupId)}>
        <Button
          variant="ghost"
          className="back icon-button"
          onClick={onBack}
          aria-label="Torna alle Conversazioni">
          <ArrowLeft size={22} aria-hidden="true" />
        </Button>
        <span className="avatar" aria-hidden="true">
          <Users size={20} />
        </span>
        <div className="conversation-heading">
          <h2 className="group-title-heading">
            <button
              type="button"
              className="group-title-trigger"
              onClick={openSettings}
              title="Impostazioni del Gruppo">
              {group.nome}
            </button>
          </h2>
          <small className={`contact-state ${stateClass}`}>{subtitle}</small>
        </div>
        <GroupSettingsDialog
          key={group.groupId}
          group={group}
          presences={presences}
          isCreator={isCreator}
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          trigger={
            <Button
              type="button"
              variant="ghost"
              className="contact-settings-trigger icon-button"
              aria-label="Impostazioni del Gruppo"
              title={`Opzioni di ${group.nome}`}>
              <Ellipsis size={22} aria-hidden="true" />
            </Button>
          }
        />
      </div>

      <div className="messages">
        {group.messaggi.length === 0 && (
          <p className="empty">La Conversazione è vuota.</p>
        )}
        <GroupMessageHistory messages={group.messaggi} />
        <div ref={messagesEnd} />
      </div>

      <div className="conversation-composer">
        {group.stato === 'rimosso' && (
          <p role="status" className="group-readonly-banner">
            Sei stato rimosso dal Gruppo — cronologia locale in sola lettura.
          </p>
        )}
        {group.stato === 'eliminato' && (
          <p role="status" className="group-readonly-banner">
            Il Gruppo è stato eliminato dal Creatore — cronologia locale in sola
            lettura.
          </p>
        )}
        <MessageComposer
          key={group.groupId}
          allowPhotos={false}
          value={group.bozza}
          maxLength={MAX_MESSAGE_LENGTH}
          placeholder={composerPlaceholder}
          disabled={composerDisabled}
          theme={theme}
          onChange={onDraftChange}
          onSend={onSend}
        />
      </div>
    </>
  );
};

const GroupConversation = () => {
  const {
    aggiornaBozzaGruppo,
    gruppoAttivo,
    inviaMessaggioGruppo,
    selezionaGruppo,
  } = useGruppi();

  const closeGroup = () => selezionaGruppo(undefined);
  const updateDraft = (bozza: string) => {
    if (gruppoAttivo) aggiornaBozzaGruppo(gruppoAttivo.gruppo.groupId, bozza);
  };
  const sendMessage = () => {
    if (gruppoAttivo) inviaMessaggioGruppo(gruppoAttivo.gruppo.groupId);
  };

  return (
    <section className="conversation">
      {gruppoAttivo ? (
        <GroupConversationContent
          key={gruppoAttivo.gruppo.groupId}
          group={gruppoAttivo.gruppo}
          presences={gruppoAttivo.presenze}
          onlineCount={gruppoAttivo.onlineCount}
          ready={gruppoAttivo.pronto}
          isCreator={gruppoAttivo.sonoCreatore}
          onBack={closeGroup}
          onDraftChange={updateDraft}
          onSend={sendMessage}
        />
      ) : (
        <p className="empty">Scegli una Conversazione.</p>
      )}
    </section>
  );
};

export default GroupConversation;

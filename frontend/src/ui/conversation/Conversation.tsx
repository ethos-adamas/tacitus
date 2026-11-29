import { AlbumGallery } from './Album';
import { ArrowLeft } from 'lucide-react';
import type { TacitusId } from '../../domain/tacitusId';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useConversazioneAttiva } from '../../application/hooks/useConversazioneAttiva';
import { useRelazioni } from '../../application/hooks/useRelazioni';
import { useScambioMessaggi } from '../../application/hooks/useScambioMessaggi';
import { useSessioniSicure } from '../../application/hooks/useSessioniSicure';
import { useSelector } from '../../application/store/hooks';
import { selectStatoContatto } from '../../application/store/selectors';
import type { Conversazione as ConversazioneModel } from '../../domain/conversazioni';
import { MAX_MESSAGE_LENGTH, type Messaggio } from '../../domain/messaggi';
import type {
  Contatto,
  PresenzaContatto,
  Relazione,
} from '../../domain/relazioni';
import ContactSettingsDialog from '../contacts/ContactSettingsDialog';
import { contactField } from '../contacts/contactField';
import { Button } from '../kit/Button';
import PhotoViewer, { type Photo } from '../kit/PhotoViewer';
import MessageComposer from './MessageComposer';

type MessageProps = {
  message: Messaggio;
  tacitusId: TacitusId;
  showTimestamp: boolean;
  onAlbumLoaded: (id: string, images: readonly string[]) => void;
  onOpenPhoto: (albumId: string, index: number) => void;
};

// Memoized: a new Messaggio must not re-render the ones already in the history.
const Message = memo(
  ({
    message,
    onAlbumLoaded,
    onOpenPhoto,
    showTimestamp,
    tacitusId,
  }: MessageProps) => (
    <article
      className={`message ${message.direzione === 'ricevuto' ? 'incoming' : 'outgoing'}`}>
      {message.album ? (
        <AlbumGallery
          key={`${tacitusId}-${message.album.id}`}
          tacitusId={tacitusId}
          id={message.album.id}
          onLoaded={onAlbumLoaded}
          onOpen={onOpenPhoto}
        />
      ) : (
        <p>{message.testo}</p>
      )}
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

type MessageHistoryProps = {
  messages: readonly Messaggio[];
  tacitusId: TacitusId;
  onAlbumLoaded: (id: string, images: readonly string[]) => void;
  onOpenPhoto: (albumId: string, index: number) => void;
};

// Memoized: every keystroke stores the draft and re-renders the Conversazione, the history must not follow.
const MessageHistory = memo(
  ({ messages, onAlbumLoaded, onOpenPhoto, tacitusId }: MessageHistoryProps) =>
    messages.map((message, index) => (
      <Message
        key={message.id}
        message={message}
        tacitusId={tacitusId}
        showTimestamp={messages[index + 1]?.direzione !== message.direzione}
        onAlbumLoaded={onAlbumLoaded}
        onOpenPhoto={onOpenPhoto}
      />
    )),
);

type AlbumPhoto = Photo & Readonly<{ albumId: string; index: number }>;

type PhotoSelection = Readonly<{ albumId: string; index: number }>;

const albumPhotos = (
  messages: readonly Messaggio[],
  albums: Readonly<Record<string, readonly string[]>>,
): AlbumPhoto[] =>
  messages.flatMap(message => {
    const album = message.album;
    if (!album) return [];
    return (albums[album.id] ?? []).map((src, index) => ({
      albumId: album.id,
      index,
      src,
      alt: `Foto ${index + 1}`,
      downloadName: `foto-${index + 1}.webp`,
    }));
  });

type ConversationContentProps = {
  contact: Contatto;
  conversation: ConversazioneModel;
  contactIntentPending: boolean;
  presence?: PresenzaContatto;
  relationship: Relazione;
  onBack: () => void;
};

const ConversationContent = ({
  contact,
  contactIntentPending,
  conversation,
  presence,
  relationship,
  onBack,
}: ConversationContentProps) => {
  const connection = useSelector(state => state.connessioneRelay);
  const theme = useSelector(state => state.tema.effettivo);
  const secureSession = useSessioniSicure(contact.tacitusId);
  const contactState = useSelector(state =>
    selectStatoContatto(state, contact.tacitusId),
  );
  const contactOnline = presence === 'online';
  const offlineCapable = relationship.offlineCapable === true;
  const canSendText =
    connection === 'online' &&
    relationship.stato === 'attiva' &&
    secureSession === 'pronta' &&
    (contactOnline || offlineCapable);
  const composerPlaceholder =
    connection !== 'online'
      ? 'In attesa della connessione…'
      : canSendText
        ? contactOnline
          ? 'Scrivi un messaggio'
          : 'Scrivi un messaggio (verrà consegnato quando torna online)…'
        : 'Il Contatto deve essere online';
  const photosDisabled = !canSendText || !contactOnline;
  const photosDisabledTitle =
    canSendText && !contactOnline
      ? 'Le foto possono essere inviate solo quando il Contatto è online'
      : undefined;
  const status =
    contactState === 'sessione-sicura'
      ? 'Online'
      : contactState === 'offline'
        ? 'Offline'
        : contactState === 'negoziazione'
          ? 'Connessione sicura…'
          : contactState === 'in-attesa'
            ? 'In attesa del Contatto'
            : 'Riattivazione necessaria';
  const { riattiva } = useRelazioni();
  const { aggiornaBozza, invia } = useScambioMessaggi(contact.tacitusId);
  const messagesEnd = useRef<HTMLDivElement>(null);
  const [albums, setAlbums] = useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  const [selectedPhoto, setSelectedPhoto] = useState<PhotoSelection>();
  const photos = useMemo(
    () => albumPhotos(conversation.messaggi, albums),
    [albums, conversation.messaggi],
  );
  const selectedIndex = selectedPhoto
    ? photos.findIndex(
        photo =>
          photo.albumId === selectedPhoto.albumId &&
          photo.index === selectedPhoto.index,
      )
    : -1;

  const reactivate = () => riattiva(contact.tacitusId);
  const rememberAlbum = useCallback(
    (id: string, images: readonly string[]) =>
      setAlbums(current => ({ ...current, [id]: images })),
    [],
  );
  const openPhoto = useCallback(
    (albumId: string, index: number) => setSelectedPhoto({ albumId, index }),
    [],
  );
  const showPhoto = (index: number) => setSelectedPhoto(photos[index]);
  const closePhoto = () => setSelectedPhoto(undefined);

  useEffect(() => {
    const history = messagesEnd.current?.parentElement;
    if (history) history.scrollTop = history.scrollHeight;
  }, [conversation.messaggi]);

  return (
    <>
      <div
        className="conversation-title"
        data-field={contactField(contact.tacitusId)}>
        <Button
          variant="ghost"
          className="back icon-button"
          onClick={onBack}
          aria-label="Torna alle Conversazioni">
          <ArrowLeft size={22} aria-hidden="true" />
        </Button>
        <span className="avatar" aria-hidden="true">
          {contact.nickname[0].toUpperCase()}
        </span>
        <div className="conversation-heading">
          <h2>{contact.nickname}</h2>
          <small className={`contact-state ${contactState}`}>{status}</small>
        </div>
        {relationship.stato === 'da-riattivare' && !contactIntentPending && (
          <Button disabled={connection !== 'online'} onClick={reactivate}>
            Riattiva
          </Button>
        )}
        <ContactSettingsDialog
          key={contact.tacitusId}
          tacitusId={contact.tacitusId}
          nickname={contact.nickname}
        />
      </div>
      <div className="messages">
        {conversation.messaggi.length === 0 && (
          <p className="empty">La Conversazione è vuota.</p>
        )}
        <MessageHistory
          messages={conversation.messaggi}
          tacitusId={contact.tacitusId}
          onAlbumLoaded={rememberAlbum}
          onOpenPhoto={openPhoto}
        />
        <div ref={messagesEnd} />
      </div>
      <PhotoViewer
        photos={photos}
        index={selectedIndex === -1 ? undefined : selectedIndex}
        onIndexChange={showPhoto}
        onClose={closePhoto}
      />
      <div className="conversation-composer">
        <MessageComposer
          key={contact.tacitusId}
          tacitusId={contact.tacitusId}
          value={conversation.bozza}
          maxLength={MAX_MESSAGE_LENGTH}
          placeholder={composerPlaceholder}
          disabled={!canSendText}
          photosDisabled={photosDisabled}
          photosDisabledTitle={photosDisabledTitle}
          theme={theme}
          onChange={aggiornaBozza}
          onSend={invia}
        />
      </div>
    </>
  );
};

const Conversation = () => {
  const { chiudi, conversazioneAttiva } = useConversazioneAttiva();

  return (
    <section className="conversation">
      {conversazioneAttiva ? (
        <ConversationContent
          key={conversazioneAttiva.contatto.tacitusId}
          contact={conversazioneAttiva.contatto}
          contactIntentPending={conversazioneAttiva.intentoInCorso}
          conversation={conversazioneAttiva.conversazione}
          presence={conversazioneAttiva.presenza}
          relationship={conversazioneAttiva.relazione}
          onBack={chiudi}
        />
      ) : (
        <p className="empty">Scegli una Conversazione.</p>
      )}
    </section>
  );
};

export default Conversation;

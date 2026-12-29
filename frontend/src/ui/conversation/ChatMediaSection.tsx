import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  type ChangeEvent,
  useState,
  type UIEvent,
} from 'react';
import { loadAndDecryptVoiceMessage } from '../../application/media/voiceMessaging';
import type { Messaggio, MessaggioVocale } from '../../domain/messaggi';
import { normalizeSearchString } from '../../infrastructure/search/messageSearchIndex';
import { FileAttachmentCard } from './FileAttachment';
import { VoiceMessagePlayer } from './VoiceMessagePlayer';
import { TextInput } from '../kit/Fields';
import HighlightedText from './HighlightedText';
import { extractLinkRanges } from './messageLinks';
import { pruneOffWindowAlbums } from './useAlbumLightbox';
import { CornerUpLeft } from 'lucide-react';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { loadAlbum } from '../../infrastructure/persistence/localPersistence';
import { Button } from '../kit/Button';
import type { Photo } from '../kit/PhotoViewer';

const PhotoViewer = lazy(() => import('../kit/PhotoViewer'));

const ALBUM_BATCH_SIZE = 12;
const SCROLL_LOAD_THRESHOLD_PX = 120;

export type MediaMessage = Readonly<{
  id: string;
  creatoIl: number;
  direzione: 'inviato' | 'ricevuto';
  album?: { id: string; count: number };
  file?: Messaggio['file'];
  vocale?: MessaggioVocale;
  vocaleAscoltato?: boolean;
  testo?: string;
  mittenteId?: string;
  mittenteNickname?: string;
}>;

type ChatMediaSectionProps = {
  scopeId: TacitusId | GroupId;
  messages: readonly MediaMessage[];
  contactName?: string;
  open: boolean;
  onJumpToMessage?: (messageId: string) => void;
};

type MediaTileItem = Photo &
  Readonly<{
    key: string;
    messageId: string;
    author: string;
    formattedDate: string;
  }>;

const formatMediaDate = (timestamp: number): string =>
  new Date(timestamp).toLocaleDateString([], {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

const resolveMediaAuthor = (
  message: MediaMessage,
  contactName?: string,
): string => {
  if (message.direzione === 'inviato') return 'Tu';
  if (message.mittenteNickname) return message.mittenteNickname;
  return contactName ?? 'Contatto';
};

type MediaTileProps = {
  item: MediaTileItem;
  index: number;
  onOpen: (index: number) => void;
  onJump?: (messageId: string) => void;
};

const MediaTile = ({ index, item, onJump, onOpen }: MediaTileProps) => {
  const handleOpen = () => onOpen(index);
  const handleJump = () => onJump?.(item.messageId);

  return (
    <div className="chat-media-tile" data-private>
      <Button
        type="button"
        variant="ghost"
        className="chat-media-thumb"
        aria-label={item.alt}
        title={`${item.author} · ${item.formattedDate}`}
        onClick={handleOpen}>
        <img src={item.src} alt={item.alt} loading="lazy" decoding="async" />
      </Button>
      {onJump && (
        <Button
          type="button"
          variant="ghost"
          className="chat-media-jump"
          aria-label={`Mostra foto di ${item.author} nella chat`}
          title="Mostra nella chat"
          onClick={handleJump}>
          <CornerUpLeft size={14} aria-hidden="true" />
        </Button>
      )}
    </div>
  );
};

const sections = ['Foto e video', 'File', 'Link', 'Vocali'] as const;
type Section = (typeof sections)[number];

const included = (message: MediaMessage, section: Section) => {
  const file = message.file;
  const visual =
    file &&
    (file.mimeType.startsWith('video/') ||
      file.mimeType === 'image/gif' ||
      (file.mimeType.startsWith('image/') && file.name.startsWith('adesivo-')));
  switch (section) {
    case 'Foto e video':
      return Boolean(message.album || visual);
    case 'File':
      return Boolean(file && !visual);
    case 'Vocali':
      return Boolean(message.vocale);
    case 'Link':
      return Boolean(message.testo && extractLinkRanges(message.testo).length);
  }
};
const monthFormat = new Intl.DateTimeFormat('it-IT', {
  month: 'long',
  year: 'numeric',
});
const mediaDate = (timestamp: number) => monthFormat.format(timestamp);

const MediaLine = ({
  message,
  scopeId,
  author,
  onJump,
  section,
}: {
  message: MediaMessage;
  scopeId: TacitusId | GroupId;
  author: string;
  section: Section;
  onJump?: (id: string) => void;
}) => {
  const jump = () => onJump?.(message.id);
  const loadVoice = (clip: MessaggioVocale) =>
    loadAndDecryptVoiceMessage(leggiIdentitaLocale(), clip, { scopeId });
  return (
    <div className="media-line" data-private>
      <div className="media-line-author">
        <small>
          {author} · {formatMediaDate(message.creatoIl)}
        </small>
        {onJump && (
          <Button
            variant="ghost"
            title="Mostra nella chat"
            aria-label="Mostra nella chat"
            onClick={jump}>
            <CornerUpLeft size={16} />
          </Button>
        )}
      </div>
      {section === 'Link' ? (
        <HighlightedText text={message.testo ?? ''} />
      ) : message.file ? (
        <FileAttachmentCard file={message.file} scopeId={scopeId} />
      ) : message.vocale ? (
        <VoiceMessagePlayer
          direction={message.direzione}
          messageId={message.id}
          group={Boolean(message.mittenteId)}
          unheard={message.direzione === 'ricevuto' && !message.vocaleAscoltato}
          vocale={message.vocale}
          scopeId={scopeId}
          loadAudioBytes={loadVoice}
        />
      ) : (
        <small>Foto non disponibili su questo dispositivo.</small>
      )}
    </div>
  );
};

type MediaPageProps = Omit<ChatMediaSectionProps, 'open'> & {
  section: Section;
};
const MediaPage = ({
  messages,
  scopeId,
  contactName,
  onJumpToMessage,
  section,
}: MediaPageProps) => {
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState(ALBUM_BATCH_SIZE);
  const [viewerKey, setViewerKey] = useState<string>();
  const [albums, setLoaded] = useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  const batch = useMemo(
    () => messages.slice(offset, offset + limit),
    [messages, offset, limit],
  );
  // An incoming message can move albums out of the current page.
  const loaded = pruneOffWindowAlbums(albums, batch);
  if (loaded !== albums) setLoaded(loaded);
  const loading =
    section === 'Foto e video' &&
    batch.some(item => item.album && !loaded[item.album.id]);
  const hasMore = offset + limit < messages.length;
  useEffect(() => {
    if (!loading) return;
    let active = true;
    const load = async () => {
      const missing = batch.flatMap(({ album }) =>
        album && !loaded[album.id] ? [album.id] : [],
      );
      const rows = await Promise.all(
        missing.map(async id => {
          try {
            return [
              id,
              await loadAlbum(leggiIdentitaLocale(), scopeId, id),
            ] as const;
          } catch {
            return [id, []] as const;
          }
        }),
      );
      if (active) setLoaded(old => ({ ...old, ...Object.fromEntries(rows) }));
    };
    void load();
    return () => {
      active = false;
    };
  }, [batch, loading, loaded, scopeId]);
  const { items, months } = useMemo(() => {
    const items: MediaTileItem[] = [];
    const months = new Map<string, (number | MediaMessage)[]>();
    for (const message of batch) {
      const key = mediaDate(message.creatoIl);
      let entries = months.get(key);
      if (!entries) {
        entries = [];
        months.set(key, entries);
      }
      if (section !== 'Foto e video' || !message.album) {
        entries.push(message);
        continue;
      }
      const photos = loaded[message.album.id];
      if (!photos) continue;
      if (!photos.length) {
        entries.push(message);
        continue;
      }
      const author = resolveMediaAuthor(message, contactName);
      const formattedDate = formatMediaDate(message.creatoIl);
      for (const [index, src] of photos.entries()) {
        entries.push(items.length);
        items.push({
          key: message.id + '-' + index,
          messageId: message.id,
          author,
          formattedDate,
          src,
          alt:
            'Foto ' + (index + 1) + ' di ' + author + ' del ' + formattedDate,
          downloadName:
            'foto-' + message.album.id + '-' + (index + 1) + '.webp',
        });
      }
    }
    return { items, months };
  }, [batch, section, contactName, loaded]);

  const viewerIndex =
    viewerKey === undefined
      ? -1
      : items.findIndex(item => item.key === viewerKey);
  if (viewerKey !== undefined && viewerIndex === -1) setViewerKey(undefined);

  // The first expansion keeps the current scroll anchor. Moving past 24 album
  // records replaces the page and releases the previous decrypted thumbnails.
  const pageSize = 2 * ALBUM_BATCH_SIZE;
  const expand = useCallback(() => setLimit(pageSize), [pageSize]);
  const changePage = (by: number) => () => {
    setLoaded({});
    setOffset(current => Math.max(0, current + by));
    setLimit(by > 0 ? ALBUM_BATCH_SIZE : pageSize);
  };
  const previous = changePage(-pageSize);
  const more = limit === pageSize ? changePage(pageSize) : expand;
  const scroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    if (
      !loading &&
      hasMore &&
      limit < pageSize &&
      el.scrollHeight - el.scrollTop - el.clientHeight <=
        SCROLL_LOAD_THRESHOLD_PX
    )
      expand();
  };
  const open = (index: number) => {
    setViewerKey(items[index].key);
    if (index >= items.length - 3 && hasMore && limit < pageSize) expand();
  };
  const close = () => setViewerKey(undefined);

  return (
    <>
      <div className="chat-media-scroll" onScroll={scroll} key={offset}>
        {offset > 0 && (
          <Button variant="secondary" onClick={previous}>
            Più recenti
          </Button>
        )}
        {Array.from(months, ([month, entries]) => (
          <div key={month}>
            <h4 className="media-month">{month}</h4>
            <div
              className={
                section === 'Foto e video' ? 'chat-media-grid' : 'media-records'
              }>
              {entries.map(item =>
                typeof item === 'number' ? (
                  <MediaTile
                    key={items[item].key}
                    item={items[item]}
                    index={item}
                    onOpen={open}
                    onJump={onJumpToMessage}
                  />
                ) : (
                  <MediaLine
                    key={item.id}
                    message={item}
                    scopeId={scopeId}
                    section={section}
                    author={resolveMediaAuthor(item, contactName)}
                    onJump={onJumpToMessage}
                  />
                ),
              )}
            </div>
          </div>
        ))}
        {loading && <small role="status">Caricamento foto…</small>}
        {hasMore && (
          <div className="chat-media-more">
            <Button variant="secondary" disabled={loading} onClick={more}>
              {section === 'Foto e video'
                ? 'Carica altre foto'
                : 'Carica altri risultati'}
            </Button>
          </div>
        )}
      </div>
      {viewerIndex !== -1 && (
        <Suspense fallback={null}>
          <PhotoViewer
            photos={items}
            index={viewerIndex}
            onIndexChange={open}
            onClose={close}
          />
        </Suspense>
      )}
    </>
  );
};

const ChatMediaSectionBody = ({
  contactName,
  messages,
  onJumpToMessage,
  scopeId,
}: Omit<ChatMediaSectionProps, 'open'>) => {
  const [section, setSection] = useState<Section>('Foto e video');
  const [query, setQuery] = useState('');
  const filter = normalizeSearchString(query.trim());
  const results = useMemo(
    () =>
      messages
        .filter(
          message =>
            included(message, section) &&
            (!filter ||
              normalizeSearchString(
                [
                  resolveMediaAuthor(message, contactName),
                  message.file?.name,
                  message.testo,
                  mediaDate(message.creatoIl),
                ].join(' '),
              ).includes(filter)),
        )
        .reverse(),
    [section, filter, contactName, messages],
  );
  const count = results.reduce(
    (sum, m) =>
      sum + (section === 'Foto e video' && m.album ? m.album.count : 1),
    0,
  );
  const change = (e: ChangeEvent<HTMLInputElement>) =>
    setQuery(e.currentTarget.value);
  return (
    <section className="chat-media-section" aria-label="Media condivisi">
      <h3 className="chat-media-heading">
        {count ? 'Media (' + count + ')' : 'Media'}
      </h3>
      <div
        className="media-sections"
        role="group"
        aria-label="Tipo di contenuto">
        {sections.map(label => {
          const choose = () => setSection(label);
          return (
            <Button
              key={label}
              variant="ghost"
              aria-pressed={section === label}
              onClick={choose}>
              {label}
            </Button>
          );
        })}
      </div>
      <TextInput
        data-private-edit
        type="search"
        value={query}
        placeholder="Cerca per testo, mese o mittente"
        aria-label="Cerca nei media"
        onChange={change}
      />
      {results.length ? (
        <MediaPage
          key={section + ':' + filter}
          scopeId={scopeId}
          messages={results}
          section={section}
          contactName={contactName}
          onJumpToMessage={onJumpToMessage}
        />
      ) : (
        <p className="contact-settings-description">
          {section === 'Foto e video' && !filter
            ? 'Nessuna foto condivisa in questa conversazione.'
            : 'Nessun risultato.'}
        </p>
      )}
    </section>
  );
};

const ChatMediaSection = ({ open, ...props }: ChatMediaSectionProps) =>
  open ? <ChatMediaSectionBody key={props.scopeId} {...props} /> : null;
export default ChatMediaSection;

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CornerUpLeft, Image as ImageIcon } from 'lucide-react';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { loadAlbum } from '../../infrastructure/persistence/localPersistence';
import { Button } from '../kit/Button';
import PhotoViewer, { type Photo } from '../kit/PhotoViewer';

export type MediaMessage = Readonly<{
  id: string;
  creatoIl: number;
  direzione: 'inviato' | 'ricevuto';
  album?: { id: string; count: number };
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
    <div className="chat-media-tile">
      <Button
        type="button"
        variant="ghost"
        className="chat-media-thumb"
        aria-label={item.alt}
        title={`${item.author} · ${item.formattedDate}`}
        onClick={handleOpen}>
        <img src={item.src} alt={item.alt} loading="lazy" />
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

const ChatMediaSection = ({
  contactName,
  messages,
  onJumpToMessage,
  open,
  scopeId,
}: ChatMediaSectionProps) => {
  const [loadedAlbums, setLoadedAlbums] = useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  const [loading, setLoading] = useState(false);
  const [viewerIndex, setViewerIndex] = useState<number>();

  const albumMessages = useMemo(
    () =>
      messages
        .filter(
          (
            message,
          ): message is MediaMessage & {
            album: { id: string; count: number };
          } => message.album !== undefined,
        )
        .slice()
        .reverse(),
    [messages],
  );

  const totalDeclaredPhotos = useMemo(
    () => albumMessages.reduce((sum, message) => sum + message.album.count, 0),
    [albumMessages],
  );

  useEffect(() => {
    if (!open || albumMessages.length === 0) return undefined;
    let active = true;
    const identity = (() => {
      try {
        return leggiIdentitaLocale();
      } catch {
        return undefined;
      }
    })();
    if (!identity) return undefined;

    const loadAll = async () => {
      setLoading(true);
      const next: Record<string, readonly string[]> = {};
      await Promise.all(
        albumMessages.map(async message => {
          try {
            const images = await loadAlbum(identity, scopeId, message.album.id);
            if (active) {
              next[message.album.id] = images;
            }
          } catch {
            // Skip locally unavailable album without breaking the rest of the gallery.
          }
        }),
      );
      if (active) {
        setLoadedAlbums(next);
        setLoading(false);
      }
    };
    void loadAll();
    return () => {
      active = false;
    };
  }, [albumMessages, open, scopeId]);

  const items = useMemo<MediaTileItem[]>(() => {
    const result: MediaTileItem[] = [];
    for (const message of albumMessages) {
      const images = loadedAlbums[message.album.id];
      if (!images || images.length === 0) continue;
      const author = resolveMediaAuthor(message, contactName);
      const formattedDate = formatMediaDate(message.creatoIl);
      images.forEach((src, photoIndex) => {
        result.push({
          key: `${message.id}-${photoIndex}`,
          messageId: message.id,
          author,
          formattedDate,
          src,
          alt: `Foto ${photoIndex + 1} di ${author} del ${formattedDate}`,
          downloadName: `foto-${message.album.id}-${photoIndex + 1}.webp`,
        });
      });
    }
    return result;
  }, [albumMessages, contactName, loadedAlbums]);

  const openViewer = useCallback((index: number) => setViewerIndex(index), []);
  const closeViewer = useCallback(() => setViewerIndex(undefined), []);

  const headingCount = items.length > 0 ? items.length : totalDeclaredPhotos;

  return (
    <section className="chat-media-section" aria-label="Media condivisi">
      <h3 className="chat-media-heading">
        <ImageIcon size={15} aria-hidden="true" />
        <span>{headingCount > 0 ? `Media (${headingCount})` : 'Media'}</span>
      </h3>
      {albumMessages.length === 0 ? (
        <p className="contact-settings-description">
          Nessuna foto condivisa in questa conversazione.
        </p>
      ) : loading && items.length === 0 ? (
        <p role="status" className="contact-settings-description">
          Caricamento foto…
        </p>
      ) : items.length === 0 ? (
        <p className="contact-settings-description">
          Foto locali non disponibili su questo dispositivo.
        </p>
      ) : (
        <div className="chat-media-grid">
          {items.map((item, index) => (
            <MediaTile
              key={item.key}
              item={item}
              index={index}
              onOpen={openViewer}
              onJump={onJumpToMessage}
            />
          ))}
        </div>
      )}
      <PhotoViewer
        photos={items}
        index={viewerIndex}
        onIndexChange={openViewer}
        onClose={closeViewer}
      />
    </section>
  );
};

export default ChatMediaSection;

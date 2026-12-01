import { useCallback, useMemo, useState } from 'react';
import type { Photo } from '../kit/PhotoViewer';

type AlbumPhoto = Photo & Readonly<{ albumId: string; index: number }>;
type PhotoSelection = Readonly<{ albumId: string; index: number }>;

const collectAlbumPhotos = (
  messages: readonly { album?: { id: string; count: number } }[],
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

const sameImages = (
  left: readonly string[] | undefined,
  right: readonly string[],
): boolean =>
  left !== undefined &&
  left.length === right.length &&
  left.every((value, index) => value === right[index]);

const pruneOffWindowAlbums = (
  current: Readonly<Record<string, readonly string[]>>,
  messages: readonly { album?: { id: string; count: number } }[],
): Readonly<Record<string, readonly string[]>> => {
  const keys = Object.keys(current);
  if (keys.length === 0) return current;
  const activeIds = new Set<string>();
  for (const message of messages) {
    if (message.album) {
      activeIds.add(message.album.id);
    }
  }
  if (keys.every(key => activeIds.has(key))) {
    return current;
  }
  const next: Record<string, readonly string[]> = {};
  for (const key of keys) {
    if (activeIds.has(key)) {
      next[key] = current[key];
    }
  }
  return next;
};

export const useAlbumLightbox = (
  messages: readonly { album?: { id: string; count: number } }[],
) => {
  const [albums, setAlbums] = useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  const [selectedPhoto, setSelectedPhoto] = useState<PhotoSelection>();
  const [trackedMessages, setTrackedMessages] = useState(messages);

  // Release decoded album images as soon as they leave the active message window.
  if (trackedMessages !== messages) {
    setTrackedMessages(messages);
    if (selectedPhoto === undefined) {
      const pruned = pruneOffWindowAlbums(albums, messages);
      if (pruned !== albums) {
        setAlbums(pruned);
      }
    }
  }

  const photos = useMemo(
    () => collectAlbumPhotos(messages, albums),
    [albums, messages],
  );

  const selectedIndex = selectedPhoto
    ? photos.findIndex(
        photo =>
          photo.albumId === selectedPhoto.albumId &&
          photo.index === selectedPhoto.index,
      )
    : -1;

  const rememberAlbum = useCallback(
    (id: string, images: readonly string[]) =>
      setAlbums(current =>
        sameImages(current[id], images)
          ? current
          : { ...current, [id]: images },
      ),
    [],
  );

  const openPhoto = useCallback(
    (albumId: string, index: number) => setSelectedPhoto({ albumId, index }),
    [],
  );

  const showPhoto = useCallback(
    (index: number) => setSelectedPhoto(photos[index]),
    [photos],
  );

  const closePhoto = useCallback(() => {
    setSelectedPhoto(undefined);
    setAlbums(current => pruneOffWindowAlbums(current, messages));
  }, [messages]);

  return {
    albums,
    closePhoto,
    openPhoto,
    photos,
    rememberAlbum,
    selectedIndex,
    showPhoto,
  };
};

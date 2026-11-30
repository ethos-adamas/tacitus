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

export const useAlbumLightbox = (
  messages: readonly { album?: { id: string; count: number } }[],
) => {
  const [albums, setAlbums] = useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  const [selectedPhoto, setSelectedPhoto] = useState<PhotoSelection>();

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
      setAlbums(current => ({ ...current, [id]: images })),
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

  const closePhoto = useCallback(() => setSelectedPhoto(undefined), []);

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

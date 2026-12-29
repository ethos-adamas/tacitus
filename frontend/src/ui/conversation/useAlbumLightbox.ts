import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { loadAlbum } from '../../infrastructure/persistence/localPersistence';
import type { Photo } from '../kit/PhotoViewer';

type AlbumPhoto = Photo & Readonly<{ albumId: string; index: number }>;
type PhotoSelection = Readonly<{ albumId: string; index: number }>;
type AlbumAwareMessage = Readonly<{ album?: { id: string; count: number } }>;

const PREFETCH_NEIGHBOR_ALBUMS = 2;
const EMPTY_ALBUM_IDS: readonly string[] = [];
const EMPTY_PHOTOS: readonly AlbumPhoto[] = [];

const collectLoadedAlbumPhotos = (
  messages: readonly AlbumAwareMessage[],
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

const collectFullChatPhotoSlots = (
  messages: readonly AlbumAwareMessage[],
  albums: Readonly<Record<string, readonly string[]>>,
  unavailableAlbums: Readonly<Record<string, true>>,
): AlbumPhoto[] =>
  messages.flatMap(message => {
    const album = message.album;
    if (!album) return [];
    const loaded = albums[album.id];
    if (loaded && loaded.length > 0) {
      return loaded.map((src, index) => ({
        albumId: album.id,
        index,
        src,
        alt: `Foto ${index + 1}`,
        downloadName: `foto-${index + 1}.webp`,
      }));
    }
    const unavailable = unavailableAlbums[album.id] === true;
    const count = Math.max(1, album.count);
    return Array.from({ length: count }, (_, index) => ({
      albumId: album.id,
      index,
      src: '',
      alt: `Foto ${index + 1}`,
      downloadName: `foto-${index + 1}.webp`,
      loading: !unavailable,
      unavailable,
    }));
  });

const sameImages = (
  left: readonly string[] | undefined,
  right: readonly string[],
): boolean =>
  left !== undefined &&
  left.length === right.length &&
  left.every((value, index) => value === right[index]);

export const pruneOffWindowAlbums = (
  current: Readonly<Record<string, readonly string[]>>,
  messages: readonly AlbumAwareMessage[],
  viewerAlbumIds: readonly string[] = EMPTY_ALBUM_IDS,
): Readonly<Record<string, readonly string[]>> => {
  const keys = Object.keys(current);
  if (keys.length === 0) return current;
  const activeIds = new Set(viewerAlbumIds);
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
  allMessages: readonly AlbumAwareMessage[],
  visibleMessages: readonly AlbumAwareMessage[] = allMessages,
  scopeId?: TacitusId | GroupId,
) => {
  const [albums, setAlbums] = useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  const [unavailableAlbums, setUnavailableAlbums] = useState<
    Readonly<Record<string, true>>
  >({});
  const [selectedPhoto, setSelectedPhoto] = useState<PhotoSelection>();
  const [trackedScopeId, setTrackedScopeId] = useState(scopeId);
  if (trackedScopeId !== scopeId) {
    setTrackedScopeId(scopeId);
    if (selectedPhoto !== undefined) {
      setSelectedPhoto(undefined);
    }
    if (Object.keys(unavailableAlbums).length > 0) {
      setUnavailableAlbums({});
    }
    if (Object.keys(albums).length > 0) {
      setAlbums({});
    }
  }
  const inFlightRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const activeScopeIdRef = useRef<TacitusId | GroupId | undefined>(scopeId);
  const isLightboxOpen = selectedPhoto !== undefined;
  const viewerAlbumIdsRef = useRef(EMPTY_ALBUM_IDS);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const albumIds = useMemo(() => {
    if (!isLightboxOpen) return EMPTY_ALBUM_IDS;
    const ids: string[] = [];
    for (const message of allMessages) {
      if (message.album) {
        ids.push(message.album.id);
      }
    }
    return ids;
  }, [allMessages, isLightboxOpen]);

  const selectedAlbumId = selectedPhoto?.albumId;
  const viewerAlbumIds = useMemo(() => {
    if (!selectedAlbumId) return EMPTY_ALBUM_IDS;
    const position = albumIds.indexOf(selectedAlbumId);
    if (position < 0) return EMPTY_ALBUM_IDS;
    return albumIds.slice(
      Math.max(0, position - PREFETCH_NEIGHBOR_ALBUMS),
      position + PREFETCH_NEIGHBOR_ALBUMS + 1,
    );
  }, [albumIds, selectedAlbumId]);

  // Keep the images used by the timeline and the current viewer window only.
  const activeAlbums = pruneOffWindowAlbums(
    albums,
    visibleMessages,
    viewerAlbumIds,
  );
  if (trackedScopeId === scopeId && activeAlbums !== albums) {
    setAlbums(activeAlbums);
  }

  useLayoutEffect(() => {
    activeScopeIdRef.current = scopeId;
    viewerAlbumIdsRef.current = viewerAlbumIds;
  }, [scopeId, viewerAlbumIds]);

  const photos = useMemo(() => {
    if (!isLightboxOpen) return EMPTY_PHOTOS;
    return scopeId !== undefined
      ? collectFullChatPhotoSlots(allMessages, albums, unavailableAlbums)
      : collectLoadedAlbumPhotos(visibleMessages, albums);
  }, [
    allMessages,
    albums,
    isLightboxOpen,
    scopeId,
    unavailableAlbums,
    visibleMessages,
  ]);

  const selectedIndex = selectedPhoto
    ? photos.findIndex(
        photo =>
          photo.albumId === selectedPhoto.albumId &&
          photo.index === selectedPhoto.index,
      )
    : -1;

  // Lazy-load the selected album and its immediate neighbors across the full chat while PhotoViewer is open.
  useEffect(() => {
    if (!scopeId || viewerAlbumIds.length === 0) return;

    const loadScopeId = scopeId;
    const toLoad: string[] = [];
    for (const id of viewerAlbumIds) {
      const flightKey = `${loadScopeId}:${id}`;
      if (
        albums[id] === undefined &&
        unavailableAlbums[id] !== true &&
        !inFlightRef.current.has(flightKey)
      ) {
        toLoad.push(id);
      }
    }
    if (toLoad.length === 0) return;

    const identity = (() => {
      try {
        return leggiIdentitaLocale();
      } catch {
        return undefined;
      }
    })();
    if (!identity) return;

    toLoad.forEach(id => inFlightRef.current.add(`${loadScopeId}:${id}`));

    const canCommit = (id: string): boolean =>
      mountedRef.current &&
      activeScopeIdRef.current === loadScopeId &&
      viewerAlbumIdsRef.current.includes(id);

    void Promise.all(
      toLoad.map(async id => {
        const flightKey = `${loadScopeId}:${id}`;
        try {
          const images = await loadAlbum(identity, loadScopeId, id);
          if (!canCommit(id)) return;
          if (images.length > 0) {
            setAlbums(current =>
              sameImages(current[id], images)
                ? current
                : { ...current, [id]: images },
            );
          } else {
            setUnavailableAlbums(current => ({ ...current, [id]: true }));
          }
        } catch {
          if (canCommit(id)) {
            setUnavailableAlbums(current => ({ ...current, [id]: true }));
          }
        } finally {
          inFlightRef.current.delete(flightKey);
        }
      }),
    );
  }, [albums, scopeId, unavailableAlbums, viewerAlbumIds]);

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
    (index: number) => {
      const target = photos[index];
      if (target) {
        setSelectedPhoto({ albumId: target.albumId, index: target.index });
      }
    },
    [photos],
  );

  const closePhoto = useCallback(() => {
    viewerAlbumIdsRef.current = EMPTY_ALBUM_IDS;
    setSelectedPhoto(undefined);
    setUnavailableAlbums({});
    setAlbums(current => pruneOffWindowAlbums(current, visibleMessages));
  }, [visibleMessages]);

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

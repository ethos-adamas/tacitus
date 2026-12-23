export type PhotoThumbnailSendingState = 'sent' | 'active' | 'queued';

export type AlbumSendingProgress = Readonly<{
  activePhotoIndex: number | undefined;
  overallPercent: number | undefined;
}>;

export type AlbumDockSnapshot = Readonly<{
  scopeKey: string | undefined;
  visible: boolean;
  sending: boolean;
  preparing: boolean;
  fotoCount: number;
}>;

export type AlbumDockSyncState = AlbumDockSnapshot &
  Readonly<{ collapsed: boolean }>;

export const parseAlbumSendingProgress = (
  progress: string | undefined,
  totalPhotos: number,
): AlbumSendingProgress => {
  if (!progress) {
    return { activePhotoIndex: undefined, overallPercent: undefined };
  }
  const match = /Invio foto (\d+)\/(\d+)(?:\s*·\s*(\d{1,3})\s*%)?/i.exec(
    progress,
  );
  if (match) {
    const photoNumber = Number(match[1]);
    const reportedTotal = Math.max(1, Number(match[2]));
    const maxIndex = Math.max(0, totalPhotos - 1);
    const activePhotoIndex =
      totalPhotos > 0
        ? Math.max(0, Math.min(maxIndex, photoNumber - 1))
        : undefined;
    if (match[3] !== undefined) {
      const photoPercent = Math.max(0, Math.min(100, Number(match[3])));
      const overallPercent = Math.max(
        0,
        Math.min(
          100,
          Math.round(
            ((photoNumber - 1 + photoPercent / 100) / reportedTotal) * 100,
          ),
        ),
      );
      return { activePhotoIndex, overallPercent };
    }
    return { activePhotoIndex, overallPercent: undefined };
  }
  const fallback = /(\d{1,3})\s*%/.exec(progress);
  if (fallback) {
    return {
      activePhotoIndex: undefined,
      overallPercent: Math.max(0, Math.min(100, Number(fallback[1]))),
    };
  }
  return { activePhotoIndex: undefined, overallPercent: undefined };
};

export const reconcileAlbumDockState = (
  prev: AlbumDockSyncState,
  next: AlbumDockSnapshot,
): AlbumDockSyncState => {
  if (
    prev.scopeKey === next.scopeKey &&
    prev.visible === next.visible &&
    prev.sending === next.sending &&
    prev.preparing === next.preparing &&
    prev.fotoCount === next.fotoCount
  ) {
    return prev;
  }
  if (!next.visible) {
    return { ...next, collapsed: false };
  }
  if (prev.scopeKey !== next.scopeKey || !prev.visible) {
    return { ...next, collapsed: next.sending };
  }
  if (!prev.sending && next.sending) {
    return { ...next, collapsed: true };
  }
  if (prev.sending && !next.sending) {
    return { ...next, collapsed: false };
  }
  if (
    !next.sending &&
    (next.fotoCount > prev.fotoCount || (!prev.preparing && next.preparing))
  ) {
    return { ...next, collapsed: false };
  }
  return { ...next, collapsed: prev.collapsed };
};

export const formatSendingFallbackLabel = (photoCount: number): string => {
  if (photoCount === 1) return 'Invio 1 foto…';
  if (photoCount > 1) return `Invio ${photoCount} foto…`;
  return 'Invio foto…';
};

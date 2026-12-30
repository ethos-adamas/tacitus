export type StickerMime = 'image/gif' | 'image/png' | 'image/webp';

export type Sticker = {
  id: string;
  title: string;
  mimeType: StickerMime;
  size: number;
  width: number;
  height: number;
};

export type StickerPack = { id: string; name: string; items: Sticker[] };
export type StickerLibrary = { packs: StickerPack[]; recent: string[] };

export const MAX_PACK_ITEMS = 120;
export const MAX_PACK_BYTES = 32 * 1024 * 1024;
export const MAX_LIBRARY_BYTES = 128 * 1024 * 1024;
export const MAX_PACKS = 32;
export const RECENT_PER_TYPE = 15;

export const stickerPackError = (message: string) =>
  new Error(message, { cause: 'sticker-pack' });

export const isGif = ({ mimeType }: { mimeType: string }) =>
  mimeType === 'image/gif' || mimeType === 'video/mp4';

export const pickerFileKind = (mimeType: string) =>
  isGif({ mimeType }) ? 'gif' : 'sticker';
export const packBytes = (pack: StickerPack) =>
  pack.items.reduce((sum, item) => sum + item.size, 0);

export const rememberSticker = (
  recent: string[],
  item: Sticker,
  packs: StickerPack[],
) => {
  const gifs = new Set(
    packs.flatMap(pack => pack.items.filter(isGif).map(({ id }) => id)),
  );
  let gifCount = 0,
    stickerCount = 0;
  return [item.id, ...recent.filter(id => id !== item.id)].filter(id => {
    const count =
      gifs.has(id) || id.startsWith('gif-') ? ++gifCount : ++stickerCount;
    return count <= RECENT_PER_TYPE;
  });
};

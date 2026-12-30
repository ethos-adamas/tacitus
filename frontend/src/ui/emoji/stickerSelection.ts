import { readSavedGif } from '../../application/hooks/useGifLibrary';
import { readCachedGifFile } from '../../application/hooks/useGifSearch';
import { readStickerFile } from '../../application/hooks/useStickerLibrary';
import { isGif } from '../../domain/sticker';
import { createSticker } from '../../infrastructure/media/sticker';
import type { Choice } from './stickerCatalog';

export const readPickerFile = async (item: Choice): Promise<File> => {
  if (item.symbol) return createSticker(item.symbol, item.title, isGif(item));
  if (!('source' in item)) return readStickerFile(item);
  if (item.source === 'online') return item.file;
  const file =
    item.source === 'cache'
      ? await readCachedGifFile(item.id)
      : await readSavedGif(item);
  if (!file) throw new Error('GIF non disponibile.');
  return file;
};

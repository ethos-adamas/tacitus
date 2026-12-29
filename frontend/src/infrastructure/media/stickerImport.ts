import { MAX_GIF_BYTES, MAX_STICKER_BYTES } from '../../domain/messaggi';
import {
  MAX_PACK_BYTES,
  MAX_PACK_ITEMS,
  stickerPackError,
  type Sticker,
  type StickerMime,
  type StickerPack,
} from '../../domain/sticker';
import { stickerMimeType } from '../files/stickerFormat';

export type StickerDraft = {
  pack: StickerPack;
  files: ReadonlyMap<string, File>;
};

const formats = new Map<string, StickerMime>([
  ['png', 'image/png'],
  ['webp', 'image/webp'],
  ['gif', 'image/gif'],
]);
const extension = (name: string) => name.split('.').at(-1)?.toLowerCase() ?? '';
const label = (name: string) =>
  (name.split('/').at(-1) ?? '')
    .replace(/\.[^.]*$/, '')
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .slice(0, 64);

const invalidZip = () => stickerPackError('Pacchetto ZIP non valido.');
const checkTotal = (count: number, bytes: number) => {
  if (count > MAX_PACK_ITEMS || bytes > MAX_PACK_BYTES)
    throw stickerPackError(
      'Scegli al massimo 120 file e 32 MiB per pacchetto.',
    );
};
const checkSize = (mime: StickerMime, size: number) => {
  if (
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > (mime === 'image/gif' ? MAX_GIF_BYTES : MAX_STICKER_BYTES)
  )
    throw stickerPackError(
      'Ogni sticker può pesare fino a 2 MiB e ogni GIF fino a 10 MiB.',
    );
};

const extractImages = async (archive: File): Promise<File[]> => {
  const { unzipSync } = await import('fflate');
  const bytes = new Uint8Array(await archive.arrayBuffer());
  let entries = 0,
    total = 0,
    compressed = 0;
  const accepted = new Map<string, number>();
  const images = unzipSync(bytes, {
    // Limit both input and output *before* fflate allocates each output buffer.
    filter: ({ name, size, originalSize, compression }) => {
      if (
        ++entries > 256 ||
        name.length > 512 ||
        /[\\:\p{Cc}]/u.test(name) ||
        name.startsWith('/') ||
        name.split('/').includes('..') ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        !Number.isSafeInteger(originalSize) ||
        originalSize < 0 ||
        (compression === 0 && size !== originalSize) ||
        (compressed += size) > bytes.length
      )
        throw invalidZip();
      const mime = formats.get(extension(name));
      if (
        !mime ||
        name.startsWith('__MACOSX/') ||
        name.split('/').at(-1)?.startsWith('.')
      )
        return false;
      if (accepted.has(name) || (compression !== 0 && compression !== 8))
        throw invalidZip();
      checkSize(mime, originalSize);
      total += originalSize;
      checkTotal(accepted.size + 1, total);
      accepted.set(name, originalSize);
      return true;
    },
  });
  return Object.entries(images).map(([name, data]) => {
    if (data.byteLength !== accepted.get(name)) throw invalidZip();
    return new File([new Uint8Array(data)], name, {
      type: formats.get(extension(name)),
    });
  });
};

export const stickerFile = (bytes: BlobPart, mimeType: StickerMime) =>
  new File([bytes], 'adesivo-personale.' + mimeType.slice(6), {
    type: mimeType,
  });

const decode = async (file: File) => {
  const expected = formats.get(extension(file.name));
  if (
    !expected ||
    (file.type &&
      file.type !== expected &&
      file.type !== 'application/octet-stream')
  )
    throw stickerPackError('Scegli file PNG, WebP o GIF.');
  checkSize(expected, file.size);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mimeType = stickerMimeType(bytes);
  if (!mimeType || expected !== mimeType)
    throw stickerPackError('Immagine non valida o formato errato.');
  const image = stickerFile(bytes, mimeType);
  const bitmap = await createImageBitmap(image);
  const { width, height } = bitmap;
  bitmap.close();
  if (!width || !height || width > 2048 || height > 2048)
    throw stickerPackError('Scegli immagini fino a 2048 × 2048 pixel.');
  const item: Sticker = {
    id: crypto.randomUUID(),
    title: label(file.name) || (mimeType === 'image/gif' ? 'GIF' : 'Sticker'),
    mimeType,
    width,
    height,
    size: image.size,
  };
  return { item, image };
};

export const importStickerPack = async (
  selected: File[],
): Promise<StickerDraft> => {
  checkTotal(
    selected.length,
    selected.reduce((sum, file) => sum + file.size, 0),
  );
  const archive =
    selected.length === 1 && extension(selected[0].name) === 'zip'
      ? selected[0]
      : undefined;
  const files = archive ? await extractImages(archive) : selected;
  if (!files.length)
    throw stickerPackError(
      'Il pacchetto deve contenere almeno uno sticker PNG o WebP oppure una GIF.',
    );
  const images = new Map<string, File>();
  const items: Sticker[] = [];
  for (const file of files) {
    const { item, image } = await decode(file);
    items.push(item);
    images.set(item.id, image);
  }
  const name = archive
    ? label(archive.name)
    : files.length === 1
      ? items[0].title
      : '';
  return {
    pack: { id: crypto.randomUUID(), name: name || 'Il mio pacchetto', items },
    files: images,
  };
};

import {
  decodeHeic,
  getHeicInfo,
  type DecodedImage,
} from '@keeratita/heic-converter';

type Request = { file: File; maxPixels: number };
type Result = ImageBitmap | 'invalid' | 'oversized';

// libheif already applies container transforms. Only an EXIF-only orientation
// remains to be applied before dropping the original metadata.
const orient = async ({
  data,
  width,
  height,
  orientation = 1,
}: DecodedImage) => {
  if (!(data.buffer instanceof ArrayBuffer)) throw new Error();
  const rgba = new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
  const bitmap = await createImageBitmap(new ImageData(rgba, width, height));
  if (orientation === 1) return bitmap;
  try {
    const canvas = new OffscreenCanvas(
      orientation >= 5 ? height : width,
      orientation >= 5 ? width : height,
    );
    const context = canvas.getContext('2d');
    if (!context) throw new Error();
    switch (orientation) {
      case 2:
        context.setTransform(-1, 0, 0, 1, width, 0);
        break;
      case 3:
        context.setTransform(-1, 0, 0, -1, width, height);
        break;
      case 4:
        context.setTransform(1, 0, 0, -1, 0, height);
        break;
      case 5:
        context.setTransform(0, 1, 1, 0, 0, 0);
        break;
      case 6:
        context.setTransform(0, 1, -1, 0, height, 0);
        break;
      case 7:
        context.setTransform(0, -1, -1, 0, height, width);
        break;
      case 8:
        context.setTransform(0, -1, 1, 0, 0, width);
        break;
      default:
        throw new Error();
    }
    context.drawImage(bitmap, 0, 0);
    return canvas.transferToImageBitmap();
  } finally {
    bitmap.close();
  }
};

const readPhoto = async ({ file, maxPixels }: Request): Promise<Result> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const info = await getHeicInfo(bytes);
  if (!info || info.width < 1 || info.height < 1) return 'invalid';
  if (info.width * info.height > maxPixels) return 'oversized';
  const image = await decodeHeic(bytes);
  if (image.width * image.height > maxPixels) return 'oversized';
  return orient(image);
};

const worker = globalThis as unknown as {
  onmessage: (event: MessageEvent<Request>) => void;
  postMessage: (result: Result, transfer?: Transferable[]) => void;
};
worker.onmessage = async ({ data }) => {
  try {
    const result = await readPhoto(data);
    worker.postMessage(result, typeof result === 'string' ? [] : [result]);
  } catch {
    worker.postMessage('invalid');
  }
};

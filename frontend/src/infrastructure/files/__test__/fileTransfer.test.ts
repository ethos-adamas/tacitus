import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  formatFileSize,
  MAX_FILE_BYTES,
  MAX_GROUP_FILE_BYTES,
  sanitizeFileMimeType,
  sanitizeFileName,
} from '../../../domain/messaggi';
import { toBase64Url } from '../../encoding/base64Url';
import {
  parseContenutoMessaggio,
  serializeContenutoMessaggio,
} from '../../messaging/contenutiMessaggio';
import { initProtocolForTest } from '../../protocol/initProtocolForTest';
import {
  FILE_CHUNK_BYTES,
  IMAGE_METADATA_STRIP_ERROR,
  parseDirectFileFrame,
  prepareLocalFile,
} from '../fileTransfer';

const VALID_ID = '550e8400-e29b-41d4-a716-446655440000';

const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);

const concatBytes = (...parts: Uint8Array[]): Uint8Array => {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

const containsAscii = (bytes: Uint8Array, needle: string): boolean => {
  const target = utf8(needle);
  if (target.length === 0 || target.length > bytes.length) return false;
  for (let i = 0; i <= bytes.length - target.length; i += 1) {
    let matched = true;
    for (let j = 0; j < target.length; j += 1) {
      if (bytes[i + j] !== target[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
};

const makeJpegSegment = (marker: number, payload: Uint8Array): Uint8Array => {
  const segLen = payload.length + 2;
  const out = new Uint8Array(4 + payload.length);
  out[0] = 0xff;
  out[1] = marker;
  out[2] = (segLen >> 8) & 0xff;
  out[3] = segLen & 0xff;
  out.set(payload, 4);
  return out;
};

const buildExifApp1 = (orientation: number, sentinel: string): Uint8Array => {
  // Minimal little-endian TIFF header + 1 IFD0 entry (tag 0x0112 Orientation) + trailing sentinel
  const tiffHeader = new Uint8Array([
    0x49,
    0x49,
    0x2a,
    0x00,
    0x08,
    0x00,
    0x00,
    0x00,
    // 1 IFD entry
    0x01,
    0x00,
    // Tag 0x0112 (Orientation), type SHORT (3), count 1, value = orientation
    0x12,
    0x01,
    0x03,
    0x00,
    0x01,
    0x00,
    0x00,
    0x00,
    orientation,
    0x00,
    0x00,
    0x00,
    // Next IFD offset = 0
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
  return makeJpegSegment(
    0xe1,
    concatBytes(
      new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]),
      tiffHeader,
      utf8(sentinel),
    ),
  );
};

const buildDirtyJpeg = (orientation = 1): Uint8Array => {
  const soi = new Uint8Array([0xff, 0xd8]);
  const exif = buildExifApp1(orientation, 'GPS_LAT_45_SECRET_IPHONE');
  const xmp = makeJpegSegment(
    0xe1,
    utf8('http://ns.adobe.com/xap/1.0/\0<xmp>XMP_SECRET_TAG</xmp>'),
  );
  const icc = makeJpegSegment(0xe2, utf8('ICC_PROFILE\0DisplayP3_SECRET'));
  const iptc = makeJpegSegment(0xed, utf8('Photoshop 3.0\0IPTC_SECRET_CREDIT'));
  const com = makeJpegSegment(0xfe, utf8('COM_SECRET_COMMENT'));
  // Minimal SOF0 (1x1 grayscale), SOS, entropy byte, EOI + trailing bytes
  const sof0 = makeJpegSegment(
    0xc0,
    new Uint8Array([0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00]),
  );
  const sos = makeJpegSegment(
    0xda,
    new Uint8Array([0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]),
  );
  const scanAndEoi = new Uint8Array([0x12, 0x34, 0xff, 0xd9]);
  const trailing = utf8('TRAILING_SECRET_DATA');
  return concatBytes(
    soi,
    exif,
    xmp,
    icc,
    iptc,
    com,
    sof0,
    sos,
    scanAndEoi,
    trailing,
  );
};

const crc32Ieee = (typeBytes: Uint8Array, data: Uint8Array): number => {
  let crc = 0xffffffff;
  for (const byte of concatBytes(typeBytes, data)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return ~crc >>> 0;
};

const makePngChunk = (type: string, data: Uint8Array): Uint8Array => {
  const typeBytes = utf8(type);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out.set(typeBytes, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32Ieee(typeBytes, data), false);
  return out;
};

const buildDirtyPng = (): Uint8Array => {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = makePngChunk(
    'IHDR',
    new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
  );
  const textChunk = makePngChunk('tEXt', utf8('Author\0PNG_TEXT_SECRET'));
  const exifChunk = makePngChunk('eXIf', utf8('PNG_EXIF_GPS_SECRET'));
  const iccpChunk = makePngChunk('iCCP', utf8('P3\0\0PNG_ICCP_SECRET'));
  const idat = makePngChunk('IDAT', new Uint8Array([0x78, 0x9c, 0x63, 0x00]));
  const iend = makePngChunk('IEND', new Uint8Array(0));
  return concatBytes(sig, ihdr, textChunk, exifChunk, iccpChunk, idat, iend);
};

const makeWebpChunk = (fourcc: string, payload: Uint8Array): Uint8Array => {
  const pad = payload.length % 2;
  const out = new Uint8Array(8 + payload.length + pad);
  out.set(utf8(fourcc), 0);
  new DataView(out.buffer).setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
};

const buildDirtyWebp = (): Uint8Array => {
  const vp8x = new Uint8Array(10);
  vp8x[0] = 0x20 | 0x08 | 0x04;
  vp8x[4] = 15;
  vp8x[7] = 15;
  const vp8l = new Uint8Array(8);
  vp8l[0] = 0x2f;
  new DataView(vp8l.buffer).setUint32(1, 15 | (15 << 14), true);
  const chunks = concatBytes(
    makeWebpChunk('VP8X', vp8x),
    makeWebpChunk('ICCP', utf8('WEBP_ICCP_SECRET')),
    makeWebpChunk('VP8L', vp8l),
    makeWebpChunk('EXIF', utf8('WEBP_EXIF_GPS_SECRET')),
    makeWebpChunk('XMP ', utf8('WEBP_XMP_SECRET')),
  );
  const out = new Uint8Array(12 + chunks.length);
  out.set(utf8('RIFF'), 0);
  new DataView(out.buffer).setUint32(4, 4 + chunks.length, true);
  out.set(utf8('WEBP'), 8);
  out.set(chunks, 12);
  return out;
};

const buildDirtyGif = (): Uint8Array => {
  const header = utf8('GIF89a');
  const lsd = new Uint8Array([0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]);
  const commentText = utf8('GIF_COM_SECRET');
  const commentExt = concatBytes(
    new Uint8Array([0x21, 0xfe, commentText.length]),
    commentText,
    new Uint8Array([0x00]),
  );
  const xmpPayload = utf8('GIF_XMP_SECRET');
  const xmpExt = concatBytes(
    new Uint8Array([0x21, 0xff, 11]),
    utf8('XMP DataXMP'),
    new Uint8Array([xmpPayload.length]),
    xmpPayload,
    new Uint8Array([0x00]),
  );
  const imageDescAndData = new Uint8Array([
    0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02,
    0x44, 0x01, 0x00,
  ]);
  const trailer = new Uint8Array([0x3b]);
  return concatBytes(
    header,
    lsd,
    commentExt,
    xmpExt,
    imageDescAndData,
    trailer,
  );
};

beforeAll(() => {
  initProtocolForTest();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('fileTransfer adapter & group file frames', () => {
  it('valida i frame file diretti e rifiuta dimensioni o nomi non validi', () => {
    // Given: frame offer valido
    const offer = parseDirectFileFrame(
      JSON.stringify({
        type: 'file.offer',
        id: VALID_ID,
        name: 'report.pdf',
        mimeType: 'application/pdf',
        size: 1024,
      }),
    );

    // Then
    expect(offer).toEqual({
      type: 'file.offer',
      id: VALID_ID,
      name: 'report.pdf',
      mimeType: 'application/pdf',
      size: 1024,
    });

    // Then: frame non-file restituisce undefined (lascia passare ad album)
    expect(
      parseDirectFileFrame(
        JSON.stringify({ type: 'album.cancel', id: VALID_ID }),
      ),
    ).toBeUndefined();

    // Then: path traversal e dimensione oltre limite vengono rifiutati
    expect(() =>
      parseDirectFileFrame(
        JSON.stringify({
          type: 'file.offer',
          id: VALID_ID,
          name: '../secret.txt',
          mimeType: 'text/plain',
          size: 100,
        }),
      ),
    ).toThrow();
    expect(() =>
      parseDirectFileFrame(
        JSON.stringify({
          type: 'file.offer',
          id: VALID_ID,
          name: 'big.bin',
          mimeType: 'application/octet-stream',
          size: MAX_FILE_BYTES + 1,
        }),
      ),
    ).toThrow();
  });

  it('serializza e valida frame group.file.start e rifiuta file oltre MAX_GROUP_FILE_BYTES', () => {
    // Given / When
    const encoded = serializeContenutoMessaggio({
      type: 'group.file.start',
      id: VALID_ID,
      name: 'note.txt',
      mimeType: 'text/plain',
      size: 2048,
    });

    // Then
    expect(parseContenutoMessaggio(encoded)).toEqual({
      type: 'group.file.start',
      id: VALID_ID,
      name: 'note.txt',
      mimeType: 'text/plain',
      size: 2048,
    });

    expect(() =>
      serializeContenutoMessaggio({
        type: 'group.file.start',
        id: VALID_ID,
        name: 'enorme.zip',
        mimeType: 'application/zip',
        size: MAX_GROUP_FILE_BYTES + 1,
      }),
    ).toThrow();
  });

  it('sanitizza nomi file, MIME e prepara file locali con limiti di dimensione', async () => {
    // Given
    const raw = new File([new Uint8Array([1, 2, 3, 4])], 'C:\\tmp\\doc.pdf', {
      type: 'application/pdf',
    });

    // When
    const prepared = await prepareLocalFile(raw, MAX_FILE_BYTES);

    // Then
    expect(prepared.name).toBe('doc.pdf');
    expect(prepared.mimeType).toBe('application/pdf');
    expect(prepared.size).toBe(4);
    expect(sanitizeFileName('../../evil\u0000name.txt')).toBe('evilname.txt');
    expect(sanitizeFileMimeType('text/plain; charset=utf-8')).toBe(
      'text/plain',
    );
    expect(sanitizeFileMimeType('invalid mime')).toBe(
      'application/octet-stream',
    );
    expect(formatFileSize(1536)).toBe('1.5 KB');
  });

  it('valida i chunk file diretti senza decodificare base64 con atob', () => {
    // Given
    const validData = toBase64Url(new Uint8Array(FILE_CHUNK_BYTES));
    const oversizedData = toBase64Url(new Uint8Array(FILE_CHUNK_BYTES + 1));
    const atobSpy = vi.spyOn(globalThis, 'atob');

    try {
      // When
      const parsed = parseDirectFileFrame(
        JSON.stringify({
          type: 'file.chunk',
          id: VALID_ID,
          offset: 0,
          data: validData,
        }),
      );

      // Then
      expect(parsed).toEqual({
        type: 'file.chunk',
        id: VALID_ID,
        offset: 0,
        data: validData,
      });
      expect(() =>
        parseDirectFileFrame(
          JSON.stringify({
            type: 'file.chunk',
            id: VALID_ID,
            offset: 0,
            data: oversizedData,
          }),
        ),
      ).toThrow();
      expect(() =>
        parseDirectFileFrame(
          JSON.stringify({
            type: 'file.chunk',
            id: VALID_ID,
            offset: 0,
            data: 'AAAAA',
          }),
        ),
      ).toThrow();
      expect(atobSpy).not.toHaveBeenCalled();
    } finally {
      atobSpy.mockRestore();
    }
  });

  it('rimuove EXIF, GPS, XMP, ICC, IPTC, COM e byte finali da JPEG, PNG, WebP e GIF in prepareLocalFile', async () => {
    // Given: immagini con metadati reali iniettati (anche con MIME generico application/octet-stream)
    const dirtyJpeg = buildDirtyJpeg(1);
    const dirtyPng = buildDirtyPng();
    const dirtyWebp = buildDirtyWebp();
    const dirtyGif = buildDirtyGif();

    // When
    const jpeg = await prepareLocalFile(
      new File([new Uint8Array(dirtyJpeg)], 'foto.bin', {
        type: 'application/octet-stream',
      }),
      MAX_FILE_BYTES,
    );
    const png = await prepareLocalFile(
      new File([new Uint8Array(dirtyPng)], 'screen.png', { type: 'image/png' }),
      MAX_FILE_BYTES,
    );
    const webp = await prepareLocalFile(
      new File([new Uint8Array(dirtyWebp)], 'sticker.webp', {
        type: 'image/webp',
      }),
      MAX_FILE_BYTES,
    );
    const gif = await prepareLocalFile(
      new File([new Uint8Array(dirtyGif)], 'anim.gif', { type: 'image/gif' }),
      MAX_FILE_BYTES,
    );

    // Then: ZERO sentinelle o chunk metadati sopravvivono su nessun formato
    expect(jpeg.mimeType).toBe('image/jpeg');
    expect(containsAscii(jpeg.bytes, 'GPS_LAT_45_SECRET_IPHONE')).toBe(false);
    expect(containsAscii(jpeg.bytes, 'XMP_SECRET_TAG')).toBe(false);
    expect(containsAscii(jpeg.bytes, 'DisplayP3_SECRET')).toBe(false);
    expect(containsAscii(jpeg.bytes, 'IPTC_SECRET_CREDIT')).toBe(false);
    expect(containsAscii(jpeg.bytes, 'COM_SECRET_COMMENT')).toBe(false);
    expect(containsAscii(jpeg.bytes, 'TRAILING_SECRET_DATA')).toBe(false);
    expect(jpeg.bytes[0]).toBe(0xff);
    expect(jpeg.bytes[1]).toBe(0xd8);
    expect(jpeg.bytes[jpeg.bytes.length - 2]).toBe(0xff);
    expect(jpeg.bytes[jpeg.bytes.length - 1]).toBe(0xd9);

    expect(png.mimeType).toBe('image/png');
    expect(containsAscii(png.bytes, 'tEXt')).toBe(false);
    expect(containsAscii(png.bytes, 'eXIf')).toBe(false);
    expect(containsAscii(png.bytes, 'iCCP')).toBe(false);
    expect(containsAscii(png.bytes, 'PNG_TEXT_SECRET')).toBe(false);
    expect(containsAscii(png.bytes, 'PNG_EXIF_GPS_SECRET')).toBe(false);
    expect(containsAscii(png.bytes, 'PNG_ICCP_SECRET')).toBe(false);

    expect(webp.mimeType).toBe('image/webp');
    expect(containsAscii(webp.bytes, 'ICCP')).toBe(false);
    expect(containsAscii(webp.bytes, 'EXIF')).toBe(false);
    expect(containsAscii(webp.bytes, 'XMP ')).toBe(false);
    expect(containsAscii(webp.bytes, 'WEBP_ICCP_SECRET')).toBe(false);
    expect(containsAscii(webp.bytes, 'WEBP_EXIF_GPS_SECRET')).toBe(false);
    expect(containsAscii(webp.bytes, 'WEBP_XMP_SECRET')).toBe(false);

    expect(gif.mimeType).toBe('image/gif');
    expect(containsAscii(gif.bytes, 'GIF_COM_SECRET')).toBe(false);
    expect(containsAscii(gif.bytes, 'GIF_XMP_SECRET')).toBe(false);
  });

  it('cuoce l’orientamento EXIF (2..8) dei JPEG via canvas e rimuove tutti i metadati', async () => {
    // Given: JPEG con orientamento EXIF = 6 e ambiente browser con ImageBitmap + Canvas
    const rotatedDirtyJpeg = buildDirtyJpeg(6);
    const reencodedDirtyJpeg = buildDirtyJpeg(1);
    const closeSpy = vi.fn();
    const createBitmapSpy = vi.fn(async () => ({
      width: 64,
      height: 48,
      close: closeSpy,
    }));
    vi.stubGlobal('createImageBitmap', createBitmapSpy);
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage: vi.fn() })),
      toBlob: vi.fn((cb: (blob: Blob | null) => void) => {
        cb(
          new Blob([new Uint8Array(reencodedDirtyJpeg)], {
            type: 'image/jpeg',
          }),
        );
      }),
    } as unknown as HTMLCanvasElement;
    vi.spyOn(document, 'createElement').mockReturnValue(fakeCanvas);

    // When
    const prepared = await prepareLocalFile(
      new File([new Uint8Array(rotatedDirtyJpeg)], 'ritratto.jpg', {
        type: 'image/jpeg',
      }),
      MAX_FILE_BYTES,
    );

    // Then: ImageBitmap richiesto con imageOrientation from-image e zero metadati nell'output
    expect(createBitmapSpy).toHaveBeenCalledWith(expect.any(File), {
      imageOrientation: 'from-image',
      colorSpaceConversion: 'default',
    });
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(containsAscii(prepared.bytes, 'GPS_LAT_45_SECRET_IPHONE')).toBe(
      false,
    );
    expect(containsAscii(prepared.bytes, 'COM_SECRET_COMMENT')).toBe(false);
  });

  it('ri-codifica formati immagine decodificabili dal browser (es. AVIF/BMP) in PNG privo di metadati e rifiuta fail-closed i non decodificabili (.heic/.tiff/.dng)', async () => {
    // Given: file BMP decodificabile via canvas -> PNG pulito
    const cleanPngFromCanvas = buildDirtyPng();
    const createBitmapSpy = vi.fn(async () => ({
      width: 10,
      height: 10,
      close: vi.fn(),
    }));
    vi.stubGlobal('createImageBitmap', createBitmapSpy);
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage: vi.fn() })),
      toBlob: vi.fn((cb: (blob: Blob | null) => void) => {
        cb(
          new Blob([new Uint8Array(cleanPngFromCanvas)], { type: 'image/png' }),
        );
      }),
    } as unknown as HTMLCanvasElement;
    vi.spyOn(document, 'createElement').mockReturnValue(fakeCanvas);

    // When
    const converted = await prepareLocalFile(
      new File([new Uint8Array([0x42, 0x4d, 0, 0, 0, 0])], 'scan.bmp', {
        type: 'image/bmp',
      }),
      MAX_FILE_BYTES,
    );

    // Then: convertito in PNG privo di metadati con nome/MIME aggiornati
    expect(converted.mimeType).toBe('image/png');
    expect(converted.name).toBe('scan.png');
    expect(containsAscii(converted.bytes, 'PNG_EXIF_GPS_SECRET')).toBe(false);

    // Given: formati non decodificabili (.heic, .tiff, .dng, .jpg corrotto)
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        throw new Error('decode failed');
      }),
    );

    // When / Then: fail-closed con errore italiano chiaro (nessuna fuga di EXIF/GPS)
    for (const [name, type, raw] of [
      ['foto.heic', 'image/heic', utf8('0000ftypheicGPS_SECRET')],
      [
        'raw.tiff',
        'image/tiff',
        new Uint8Array([0x49, 0x49, 0x2a, 0x00, 1, 2]),
      ],
      ['scatto.dng', 'application/octet-stream', utf8('DNG_GPS_SECRET')],
      [
        'rotta.jpg',
        'image/jpeg',
        new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00]),
      ],
    ] as const) {
      await expect(
        prepareLocalFile(
          new File([new Uint8Array(raw)], name, { type }),
          MAX_FILE_BYTES,
        ),
      ).rejects.toThrow(
        type === 'image/heic'
          ? /^Impossibile leggere la foto HEIC o HEIF/
          : IMAGE_METADATA_STRIP_ERROR,
      );
    }

    // And: i file non-immagine (PDF, ZIP, TXT) passano intatti byte-per-byte
    const pdfBytes = utf8('%PDF-1.7\nSecretPayload');
    const pdf = await prepareLocalFile(
      new File([new Uint8Array(pdfBytes)], 'contratto.pdf', {
        type: 'application/pdf',
      }),
      MAX_FILE_BYTES,
    );
    expect(Array.from(pdf.bytes)).toEqual(Array.from(pdfBytes));
  });
});

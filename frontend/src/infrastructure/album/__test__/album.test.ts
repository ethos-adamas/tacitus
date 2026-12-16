import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { toBase64Url } from '../../encoding/base64Url';
import { initProtocolForTest } from '../../protocol/initProtocolForTest';
import {
  CHUNK_BYTES,
  parseAlbumFrame,
  prepareImages,
  validateWebP,
} from '../album';

const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);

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

const makeWebpChunk = (fourcc: string, payload: Uint8Array): Uint8Array => {
  const pad = payload.length % 2;
  const out = new Uint8Array(8 + payload.length + pad);
  out.set(utf8(fourcc), 0);
  new DataView(out.buffer).setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
};

const buildWebpWithMetadata = (options?: {
  includeIccp?: boolean;
  includeExif?: boolean;
  includeXmp?: boolean;
}): Uint8Array => {
  const includeIccp = options?.includeIccp ?? true;
  const includeExif = options?.includeExif ?? true;
  const includeXmp = options?.includeXmp ?? true;

  const vp8xPayload = new Uint8Array(10);
  let flags = 0;
  if (includeIccp) flags |= 0x20;
  if (includeExif) flags |= 0x08;
  if (includeXmp) flags |= 0x04;
  vp8xPayload[0] = flags;
  // 16x16 canvas (width-1=15, height-1=15)
  vp8xPayload[4] = 15;
  vp8xPayload[7] = 15;

  // Minimal valid VP8L chunk (16x16)
  const vp8lPayload = new Uint8Array(8);
  vp8lPayload[0] = 0x2f;
  const packedDims = 15 | (15 << 14);
  new DataView(vp8lPayload.buffer).setUint32(1, packedDims, true);

  const chunks: Uint8Array[] = [makeWebpChunk('VP8X', vp8xPayload)];
  if (includeIccp) {
    chunks.push(makeWebpChunk('ICCP', utf8('Display P3 ICC_PROFILE_SECRET')));
  }
  chunks.push(makeWebpChunk('VP8L', vp8lPayload));
  if (includeExif) {
    chunks.push(makeWebpChunk('EXIF', utf8('GPS_LAT_45.4642_NIKON_CAMERA')));
  }
  if (includeXmp) {
    chunks.push(
      makeWebpChunk('XMP ', utf8('<x:xmpmeta>XMP_SECRET_AUTHOR</x:xmpmeta>')),
    );
  }

  const bodyLen = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(12 + bodyLen);
  out.set(utf8('RIFF'), 0);
  new DataView(out.buffer).setUint32(4, 4 + bodyLen, true);
  out.set(utf8('WEBP'), 8);
  let offset = 12;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

beforeAll(() => {
  initProtocolForTest();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('contenuto Album non fidato', () => {
  it('ammette solo offerte limitate e chunk contigui validabili', () => {
    // Given
    const id = crypto.randomUUID();
    const valid = { type: 'album.offer', id, sizes: [12, 5 * 1024 * 1024] };
    // When / Then
    expect(parseAlbumFrame(JSON.stringify(valid))).toEqual(valid);
    for (const sizes of [
      [],
      Array(11).fill(12),
      [0],
      [-1],
      [1.5],
      [5 * 1024 * 1024 + 1],
    ]) {
      expect(() =>
        parseAlbumFrame(JSON.stringify({ ...valid, sizes })),
      ).toThrow();
    }
    for (const frame of [
      { type: 'album.offer', id: '<img>', sizes: [12] },
      { type: 'album.chunk', id, index: 10, offset: 0, data: 'AA' },
      { type: 'album.chunk', id, index: 0, offset: -1, data: 'AA' },
      { type: 'album.chunk', id, index: 0, offset: 0, data: '!@' },
      { type: 'album.answer', id, accepted: 'yes' },
      { type: 'album.unknown', id },
    ])
      expect(() => parseAlbumFrame(JSON.stringify(frame))).toThrow();
  });

  it('valida la dimensione dei chunk album senza decodificare base64 con atob', () => {
    // Given
    const id = crypto.randomUUID();
    const maxChunkData = toBase64Url(new Uint8Array(CHUNK_BYTES));
    const oversizedData = toBase64Url(new Uint8Array(CHUNK_BYTES + 1));
    const atobSpy = vi.spyOn(globalThis, 'atob');

    try {
      // When
      const parsed = parseAlbumFrame(
        JSON.stringify({
          type: 'album.chunk',
          id,
          index: 0,
          offset: 0,
          data: maxChunkData,
        }),
      );

      // Then
      expect(parsed).toEqual({
        type: 'album.chunk',
        id,
        index: 0,
        offset: 0,
        data: maxChunkData,
      });
      expect(() =>
        parseAlbumFrame(
          JSON.stringify({
            type: 'album.chunk',
            id,
            index: 0,
            offset: 0,
            data: oversizedData,
          }),
        ),
      ).toThrow();
      expect(() =>
        parseAlbumFrame(
          JSON.stringify({
            type: 'album.chunk',
            id,
            index: 0,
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

  it('validateWebP accetta ICCP in ingresso per compatibilità ma lo rifiuta in uscita quando allowIccp è false', () => {
    // Given: WebP statico con chunk ICCP (Display P3) ma senza EXIF/XMP
    const webpWithIccp = buildWebpWithMetadata({
      includeIccp: true,
      includeExif: false,
      includeXmp: false,
    });

    // When / Then: default (incoming) accetta ICCP; outgoing (allowIccp: false) rifiuta ICCP
    expect(() => validateWebP(webpWithIccp)).not.toThrow();
    expect(() => validateWebP(webpWithIccp, { allowIccp: true })).not.toThrow();
    expect(() => validateWebP(webpWithIccp, { allowIccp: false })).toThrow(
      'Album ricevuto non valido.',
    );
  });

  it('prepareImages rimuove al 100% ICCP, EXIF e XMP dal WebP prodotto da canvas.toBlob e richiede sRGB + orientamento', async () => {
    // Given: canvas.toBlob restituisce un WebP contaminato con ICCP Display P3, EXIF GPS e XMP
    const dirtyWebp = buildWebpWithMetadata({
      includeIccp: true,
      includeExif: true,
      includeXmp: true,
    });
    const closeSpy = vi.fn();
    const createBitmapSpy = vi.fn(async () => ({
      width: 16,
      height: 16,
      close: closeSpy,
    }));
    vi.stubGlobal('createImageBitmap', createBitmapSpy);

    const drawImageSpy = vi.fn();
    const getContextSpy = vi.fn(() => ({
      drawImage: drawImageSpy,
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(16 * 16 * 4) })),
    }));
    const toBlobSpy = vi.fn((cb: (blob: Blob | null) => void) => {
      cb(new Blob([new Uint8Array(dirtyWebp)], { type: 'image/webp' }));
    });
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: getContextSpy,
      toBlob: toBlobSpy,
    } as unknown as HTMLCanvasElement;
    vi.spyOn(document, 'createElement').mockReturnValue(fakeCanvas);

    const inputFile = new File([new Uint8Array([1, 2, 3])], 'vacanza.jpg', {
      type: 'image/jpeg',
    });

    // When
    const [prepared] = await prepareImages([inputFile]);

    // Then: decodifica con imageOrientation from-image e canvas sRGB
    expect(createBitmapSpy).toHaveBeenCalledWith(inputFile, {
      imageOrientation: 'from-image',
      colorSpaceConversion: 'default',
    });
    expect(getContextSpy).toHaveBeenCalledWith('2d', { colorSpace: 'srgb' });
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // And: ZERO chunk o stringhe sentinella ICCP/EXIF/XMP sopravvivono nell'output
    expect(containsAscii(prepared, 'ICCP')).toBe(false);
    expect(containsAscii(prepared, 'EXIF')).toBe(false);
    expect(containsAscii(prepared, 'XMP ')).toBe(false);
    expect(containsAscii(prepared, 'ICC_PROFILE_SECRET')).toBe(false);
    expect(containsAscii(prepared, 'GPS_LAT_45.4642')).toBe(false);
    expect(containsAscii(prepared, 'XMP_SECRET_AUTHOR')).toBe(false);
    expect(() => validateWebP(prepared, { allowIccp: false })).not.toThrow();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { toBase64Url } from '../../encoding/base64Url';
import { CHUNK_BYTES, parseAlbumFrame } from '../album';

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
});

import { describe, expect, it, vi } from 'vitest';
import {
  MAX_MESSAGE_LENGTH,
  MAX_REACTION_EMOJI_LENGTH,
  MAX_REPLY_EXCERPT_LENGTH,
} from '../../../domain/messaggi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { CHUNK_BYTES, MAX_IMAGE_BYTES } from '../../album/album';
import { toBase64Url } from '../../encoding/base64Url';
import {
  MAX_GROUP_ALBUM_CHUNKS,
  parseContenutoMessaggio,
  serializeContenutoMessaggio,
} from '../contenutiMessaggio';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('parser e serializer contenuti E2EE', () => {
  it('valida e serializza chat.reply con e senza senderId opzionale', () => {
    // Given
    const withSender = {
      type: 'chat.reply' as const,
      text: 'Risposta ricevuta',
      replyTo: {
        messageId: 'msg-target-123',
        senderId: ALICE_ID,
        excerpt: 'Testo originale',
      },
    };
    const withoutSender = {
      type: 'chat.reply' as const,
      text: 'Altra risposta',
      replyTo: {
        messageId: 'msg-target-456',
        excerpt: '',
      },
    };

    // When
    const parsedWithSender = parseContenutoMessaggio(
      serializeContenutoMessaggio(withSender),
    );
    const parsedWithoutSender = parseContenutoMessaggio(
      serializeContenutoMessaggio(withoutSender),
    );

    // Then
    expect(parsedWithSender).toEqual(withSender);
    expect(parsedWithoutSender).toEqual(withoutSender);
  });

  it('rifiuta chat.reply con testo o replyTo malformati', () => {
    // Given
    const validReplyTo = {
      messageId: 'msg-1',
      senderId: ALICE_ID,
      excerpt: 'ciao',
    };
    const invalidPayloads = [
      { type: 'chat.reply', text: '   ', replyTo: validReplyTo },
      {
        type: 'chat.reply',
        text: 'a'.repeat(MAX_MESSAGE_LENGTH + 1),
        replyTo: validReplyTo,
      },
      { type: 'chat.reply', text: 123, replyTo: validReplyTo },
      { type: 'chat.reply', text: 'ok', replyTo: null },
      {
        type: 'chat.reply',
        text: 'ok',
        replyTo: { ...validReplyTo, messageId: '' },
      },
      {
        type: 'chat.reply',
        text: 'ok',
        replyTo: { ...validReplyTo, messageId: 'm'.repeat(65) },
      },
      {
        type: 'chat.reply',
        text: 'ok',
        replyTo: { ...validReplyTo, messageId: 'bad id' },
      },
      {
        type: 'chat.reply',
        text: 'ok',
        replyTo: { ...validReplyTo, senderId: 'not-a-tacitus-id' },
      },
      {
        type: 'chat.reply',
        text: 'ok',
        replyTo: { ...validReplyTo, senderId: null },
      },
      {
        type: 'chat.reply',
        text: 'ok',
        replyTo: {
          ...validReplyTo,
          excerpt: 'x'.repeat(MAX_REPLY_EXCERPT_LENGTH + 1),
        },
      },
      {
        type: 'chat.reply',
        text: 'ok',
        replyTo: { ...validReplyTo, excerpt: 'linea\ncontrollo' },
      },
    ];

    // When / Then
    for (const payload of invalidPayloads) {
      expect(() => parseContenutoMessaggio(JSON.stringify(payload))).toThrow();
    }
  });

  it('valida e serializza chat.reaction per aggiunta, sostituzione, ZWJ e rimozione (null)', () => {
    // Given
    const zwjEmoji = '👨‍👩‍👧‍👦';
    const addReaction = {
      type: 'chat.reaction' as const,
      targetMessageId: 'msg-1',
      emoji: zwjEmoji,
    };
    const removeReaction = {
      type: 'chat.reaction' as const,
      targetMessageId: 'msg-1',
      emoji: null,
    };

    // When
    const parsedAdd = parseContenutoMessaggio(
      serializeContenutoMessaggio(addReaction),
    );
    const parsedRemove = parseContenutoMessaggio(
      serializeContenutoMessaggio(removeReaction),
    );

    // Then
    expect(parsedAdd).toEqual(addReaction);
    expect(parsedRemove).toEqual(removeReaction);
  });

  it('rifiuta chat.reaction con targetMessageId o emoji non validi', () => {
    // Given
    const invalidPayloads = [
      { type: 'chat.reaction', targetMessageId: '', emoji: '👍' },
      { type: 'chat.reaction', targetMessageId: 'a'.repeat(65), emoji: '👍' },
      { type: 'chat.reaction', targetMessageId: 'msg-1' },
      { type: 'chat.reaction', targetMessageId: 'msg-1', emoji: '' },
      { type: 'chat.reaction', targetMessageId: 'msg-1', emoji: '   ' },
      { type: 'chat.reaction', targetMessageId: 'msg-1', emoji: '👍\n' },
      {
        type: 'chat.reaction',
        targetMessageId: 'msg-1',
        emoji: 'a'.repeat(MAX_REACTION_EMOJI_LENGTH + 1),
      },
      { type: 'chat.reaction', targetMessageId: 'msg-1', emoji: 42 },
    ];

    // When / Then
    for (const payload of invalidPayloads) {
      expect(() => parseContenutoMessaggio(JSON.stringify(payload))).toThrow();
    }
  });

  it('valida group.album.start, group.album.chunk e group.album.cancel rispettando il cap di 160 chunk', () => {
    // Given
    const albumId = crypto.randomUUID();
    const validStartAtCap = {
      type: 'group.album.start' as const,
      id: albumId,
      sizes: [MAX_GROUP_ALBUM_CHUNKS * CHUNK_BYTES],
    };
    const validChunk = {
      type: 'group.album.chunk' as const,
      id: albumId,
      index: 0,
      offset: 0,
      data: toBase64Url(new Uint8Array([1, 2, 3, 4])),
    };
    const validCancel = {
      type: 'group.album.cancel' as const,
      id: albumId,
    };

    // When / Then
    expect(MAX_GROUP_ALBUM_CHUNKS).toBe(160);
    expect(
      parseContenutoMessaggio(serializeContenutoMessaggio(validStartAtCap)),
    ).toEqual(validStartAtCap);
    expect(
      parseContenutoMessaggio(serializeContenutoMessaggio(validChunk)),
    ).toEqual(validChunk);
    expect(
      parseContenutoMessaggio(serializeContenutoMessaggio(validCancel)),
    ).toEqual(validCancel);

    // Invalid group album payloads
    for (const payload of [
      {
        type: 'group.album.start',
        id: albumId,
        sizes: [MAX_GROUP_ALBUM_CHUNKS * CHUNK_BYTES + 1],
      },
      {
        type: 'group.album.start',
        id: albumId,
        sizes: Array(10).fill(17 * CHUNK_BYTES),
      },
      { type: 'group.album.start', id: albumId, sizes: [] },
      { type: 'group.album.start', id: albumId, sizes: Array(11).fill(100) },
      { type: 'group.album.start', id: albumId, sizes: [11] },
      {
        type: 'group.album.start',
        id: albumId,
        sizes: [MAX_IMAGE_BYTES + 1],
      },
      { type: 'group.album.start', id: 'not-uuid', sizes: [100] },
      {
        type: 'group.album.chunk',
        id: albumId,
        index: 10,
        offset: 0,
        data: 'AAAA',
      },
      {
        type: 'group.album.chunk',
        id: albumId,
        index: 0,
        offset: -1,
        data: 'AAAA',
      },
      {
        type: 'group.album.chunk',
        id: albumId,
        index: 0,
        offset: 0,
        data: '!@',
      },
      {
        type: 'group.album.chunk',
        id: albumId,
        index: 0,
        offset: MAX_IMAGE_BYTES,
        data: 'AAAA',
      },
      { type: 'group.album.cancel', id: 'invalid' },
    ]) {
      expect(() => parseContenutoMessaggio(JSON.stringify(payload))).toThrow();
    }
  });

  it('restituisce undefined per tipi non gestiti dal parser e rifiuta JSON non validi', () => {
    // Given
    const albumOffer = JSON.stringify({
      type: 'album.offer',
      id: crypto.randomUUID(),
      sizes: [120],
    });
    const reconnectReceipt = JSON.stringify({
      type: 'reconnect.receipt',
      signature: 'AAAA',
    });
    const futureType = JSON.stringify({
      type: 'future.unknown',
      payload: 1,
    });

    // When / Then
    expect(parseContenutoMessaggio(albumOffer)).toBeUndefined();
    expect(parseContenutoMessaggio(reconnectReceipt)).toBeUndefined();
    expect(parseContenutoMessaggio(futureType)).toBeUndefined();
    expect(() => parseContenutoMessaggio('{not-json')).toThrow();
    expect(() => parseContenutoMessaggio('[]')).toThrow();
    expect(() => parseContenutoMessaggio('{}')).toThrow();
  });

  it('valida e serializza chunk di gruppo (album e file) senza decodificare base64 con atob', () => {
    // Given
    const albumId = crypto.randomUUID();
    const validData = toBase64Url(new Uint8Array(CHUNK_BYTES));
    const oversizedData = toBase64Url(new Uint8Array(CHUNK_BYTES + 1));
    const albumChunk = {
      type: 'group.album.chunk' as const,
      id: albumId,
      index: 0,
      offset: 0,
      data: validData,
    };
    const fileChunk = {
      type: 'group.file.chunk' as const,
      id: albumId,
      offset: 0,
      data: validData,
    };
    const atobSpy = vi.spyOn(globalThis, 'atob');

    try {
      // When
      const serializedAlbum = serializeContenutoMessaggio(albumChunk);
      const parsedAlbum = parseContenutoMessaggio(serializedAlbum);
      const serializedFile = serializeContenutoMessaggio(fileChunk);
      const parsedFile = parseContenutoMessaggio(serializedFile);

      // Then
      expect(parsedAlbum).toEqual(albumChunk);
      expect(parsedFile).toEqual(fileChunk);
      expect(() =>
        parseContenutoMessaggio(
          JSON.stringify({ ...albumChunk, data: oversizedData }),
        ),
      ).toThrow();
      expect(() =>
        parseContenutoMessaggio(
          JSON.stringify({ ...fileChunk, data: 'AAAAA' }),
        ),
      ).toThrow();
      expect(atobSpy).not.toHaveBeenCalled();
    } finally {
      atobSpy.mockRestore();
    }
  });
});

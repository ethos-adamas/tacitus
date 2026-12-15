import { describe, expect, it } from 'vitest';
import {
  MAX_GROUP_CALL_PARTICIPANTS,
  MAX_PINNED_MESSAGES_PER_CHAT,
  MAX_REACTION_EMOJI_LENGTH,
  MAX_REPLY_EXCERPT_LENGTH,
  MAX_VOICE_BLOB_BYTES,
  MAX_VOICE_DURATION_MS,
  VOICE_BLOB_TTL_SECS,
  applicaReazione,
  estrattoRisposta,
  parseMessaggio,
  type Messaggio,
  type MessaggioFissato,
  type MessaggioVocale,
} from '../messaggi';
import { parseTacitusId } from '../tacitusId';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('Messaggi domain', () => {
  it('espone i limiti per estratti di risposta ed emoji di reazione', () => {
    // Given / When / Then
    expect(MAX_REPLY_EXCERPT_LENGTH).toBe(160);
    expect(MAX_REACTION_EMOJI_LENGTH).toBe(32);
  });

  it('formatta estrattoRisposta per foto singola, album e testo normalizzato', () => {
    // Given
    const onePhoto = { testo: '', album: { count: 1 } };
    const multiPhoto = { testo: '', album: { count: 4 } };
    const multiline = { testo: '  Prima riga\n\n\tseconda   riga  ' };
    const longText = { testo: 'a'.repeat(150) };
    const emojiText = { testo: '😀'.repeat(80) };

    // When
    const singleExcerpt = estrattoRisposta(onePhoto);
    const albumExcerpt = estrattoRisposta(multiPhoto);
    const normalizedExcerpt = estrattoRisposta(multiline);
    const truncatedExcerpt = estrattoRisposta(longText);
    const emojiExcerpt = estrattoRisposta(emojiText);

    // Then
    expect(singleExcerpt).toBe('Foto');
    expect(albumExcerpt).toBe('Album (4 foto)');
    expect(normalizedExcerpt).toBe('Prima riga seconda riga');
    expect(truncatedExcerpt).toBe('a'.repeat(120));
    expect(emojiExcerpt.length).toBeLessThanOrEqual(120);
    expect(emojiExcerpt).toBe('😀'.repeat(60));
  });

  it('applicaReazione è pura e non muta array, messaggi o mappe di reazioni in ingresso', () => {
    // Given: messaggi e reazioni congelati in sola lettura
    const originalReactions = Object.freeze({ [ALICE_ID]: '👍' });
    const firstMessage: Messaggio = Object.freeze({
      id: 'm1',
      direzione: 'inviato',
      testo: 'Ciao',
      creatoIl: 1_000,
      reazioni: originalReactions,
    });
    const originalList: readonly Messaggio[] = Object.freeze([firstMessage]);

    // When: aggiunge la reazione di BOB, poi rimuove quella di ALICE e poi quella di BOB
    const added = applicaReazione(originalList, 'm1', BOB_ID, '🔥');
    const removedAlice = applicaReazione(added.messaggi, 'm1', ALICE_ID, null);
    const removedAll = applicaReazione(
      removedAlice.messaggi,
      'm1',
      BOB_ID,
      null,
    );
    const missing = applicaReazione(originalList, 'unknown', BOB_ID, '🎉');

    // Then: input invariato e risultati puri coerenti
    expect(originalList[0].reazioni).toEqual({ [ALICE_ID]: '👍' });
    expect(added.direzione).toBe('inviato');
    expect(added.messaggi[0].reazioni).toEqual({
      [ALICE_ID]: '👍',
      [BOB_ID]: '🔥',
    });
    expect(removedAlice.messaggi[0].reazioni).toEqual({ [BOB_ID]: '🔥' });
    expect(removedAll.direzione).toBe('inviato');
    expect('reazioni' in removedAll.messaggi[0]).toBe(false);
    expect(missing.direzione).toBeUndefined();
    expect(missing.messaggi).toEqual(originalList);
  });

  it('espone le costanti V4 per vocali, messaggi fissati e chiamate di gruppo', () => {
    // Given / When / Then
    expect(MAX_VOICE_BLOB_BYTES).toBe(2 * 1024 * 1024);
    expect(VOICE_BLOB_TTL_SECS).toBe(7 * 24 * 60 * 60);
    expect(MAX_VOICE_DURATION_MS).toBe(300_000);
    expect(MAX_GROUP_CALL_PARTICIPANTS).toBe(8);
    expect(MAX_PINNED_MESSAGES_PER_CHAT).toBe(25);
  });

  it('formatta estrattoRisposta per messaggi vocali e valida Messaggio con vocale in parseMessaggio', () => {
    // Given
    const vocale: MessaggioVocale = {
      blobId: 'voiceBlobId_1234567890',
      key: 'A'.repeat(43),
      iv: 'B'.repeat(16),
      sha256: 'C'.repeat(43),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 12_500,
      sizeBytes: 48_000,
      waveform: [0, 25, 50, 75, 100],
    };
    const fissato: MessaggioFissato = {
      messageId: 'm-voice-1',
      fissatoIl: 1_740_000_000_000,
      fissatoDa: ALICE_ID,
    };
    const voiceMessage: Messaggio = {
      id: fissato.messageId,
      direzione: 'ricevuto',
      testo: '',
      creatoIl: 1_740_000_000_000,
      vocale,
    };

    // When
    const excerpt = estrattoRisposta(voiceMessage);
    const parsedValid = parseMessaggio(voiceMessage);
    const parsedInvalidVoice = parseMessaggio({
      ...voiceMessage,
      vocale: { ...vocale, durationMs: MAX_VOICE_DURATION_MS + 1 },
    });

    // Then
    expect(excerpt).toBe('Messaggio vocale');
    expect(parsedValid).toEqual(voiceMessage);
    expect(parsedInvalidVoice).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';
import {
  applicaMessaggioFissato,
  creaConversazione,
  unisciMessaggiFissati,
} from '../conversazioni';
import { parseMessaggioGruppo } from '../gruppi';
import {
  MAX_PINNED_MESSAGES_PER_CHAT,
  type MessaggioFissato,
  type MessaggioVocale,
} from '../messaggi';
import { parseTacitusId } from '../tacitusId';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');

describe('conversazioni — messaggi fissati', () => {
  it('applicaMessaggioFissato aggiunge, ordina per (fissatoIl, messageId) con il più recente in coda e deduplica re-pin', () => {
    // Given: una conversazione vuota
    const conv = creaConversazione(ALICE_ID);
    expect(conv.messaggiFissati).toEqual([]);

    // When: si fissano tre messaggi in ordine sparso e poi si ri-fissa il primo con timestamp più recente
    let pins = applicaMessaggioFissato([], 'msg-b', true, 200, ALICE_ID);
    pins = applicaMessaggioFissato(pins, 'msg-a', true, 100, BOB_ID);
    pins = applicaMessaggioFissato(pins, 'msg-c', true, 200, ALICE_ID);

    // Then: l'ordine è crescente per (fissatoIl, messageId), il più recente è l'ultimo elemento
    expect(pins).toEqual([
      { messageId: 'msg-a', fissatoIl: 100, fissatoDa: BOB_ID },
      { messageId: 'msg-b', fissatoIl: 200, fissatoDa: ALICE_ID },
      { messageId: 'msg-c', fissatoIl: 200, fissatoDa: ALICE_ID },
    ]);

    // When: ri-fissa msg-a con nuovo timestamp
    const repinned = applicaMessaggioFissato(
      pins,
      'msg-a',
      true,
      350,
      ALICE_ID,
    );

    // Then: nessuna voce duplicata e msg-a diventa il più recente in coda
    expect(repinned).toEqual([
      { messageId: 'msg-b', fissatoIl: 200, fissatoDa: ALICE_ID },
      { messageId: 'msg-c', fissatoIl: 200, fissatoDa: ALICE_ID },
      { messageId: 'msg-a', fissatoIl: 350, fissatoDa: ALICE_ID },
    ]);

    // When: rimuove msg-b dai fissati
    const unpinned = applicaMessaggioFissato(
      repinned,
      'msg-b',
      false,
      400,
      BOB_ID,
    );

    // Then: msg-b viene rimosso preservando l'ordine degli altri
    expect(unpinned).toEqual([
      { messageId: 'msg-c', fissatoIl: 200, fissatoDa: ALICE_ID },
      { messageId: 'msg-a', fissatoIl: 350, fissatoDa: ALICE_ID },
    ]);
  });

  it('tronca i messaggi fissati più vecchi quando si supera MAX_PINNED_MESSAGES_PER_CHAT (25)', () => {
    // Given: una lista iniziale vuota
    let pins: MessaggioFissato[] = [];

    // When: si fissano 28 messaggi con timestamp crescenti
    for (let i = 1; i <= MAX_PINNED_MESSAGES_PER_CHAT + 3; i += 1) {
      pins = applicaMessaggioFissato(
        pins,
        `msg-${String(i).padStart(2, '0')}`,
        true,
        i * 100,
        ALICE_ID,
      );
    }

    // Then: restano esattamente i 25 più recenti (da msg-04 a msg-28)
    expect(pins).toHaveLength(MAX_PINNED_MESSAGES_PER_CHAT);
    expect(pins[0].messageId).toBe('msg-04');
    expect(pins[pins.length - 1].messageId).toBe('msg-28');
  });

  it('unisciMessaggiFissati fonde due insiemi conservando il timestamp più recente per ciascun messaggio', () => {
    // Given
    const locali: MessaggioFissato[] = [
      { messageId: 'm1', fissatoIl: 100, fissatoDa: ALICE_ID },
      { messageId: 'm2', fissatoIl: 200, fissatoDa: ALICE_ID },
    ];
    const remoti: MessaggioFissato[] = [
      { messageId: 'm2', fissatoIl: 500, fissatoDa: BOB_ID },
      { messageId: 'm3', fissatoIl: 300, fissatoDa: BOB_ID },
    ];

    // When
    const uniti = unisciMessaggiFissati(locali, remoti);

    // Then
    expect(uniti).toEqual([
      { messageId: 'm1', fissatoIl: 100, fissatoDa: ALICE_ID },
      { messageId: 'm3', fissatoIl: 300, fissatoDa: BOB_ID },
      { messageId: 'm2', fissatoIl: 500, fissatoDa: BOB_ID },
    ]);
  });

  it('parseMessaggioGruppo preserva il campo opzionale vocale valido e rifiuta un vocale malformato', () => {
    // Given: un messaggio gruppo con allegato vocale valido
    const validVoice: MessaggioVocale = {
      blobId: 'voiceBlobId12345678',
      key: 'A'.repeat(43),
      iv: 'B'.repeat(16),
      sha256: 'C'.repeat(43),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 4_200,
      sizeBytes: 12_345,
      waveform: [10, 45, 80, 30],
    };

    // When
    const parsed = parseMessaggioGruppo({
      id: 'grp-voice-1',
      mittenteId: ALICE_ID,
      mittenteNickname: 'alice',
      direzione: 'ricevuto',
      testo: '',
      creatoIl: 1_700_000_000_000,
      vocale: validVoice,
    });
    const malformed = parseMessaggioGruppo({
      id: 'grp-voice-2',
      mittenteId: ALICE_ID,
      mittenteNickname: 'alice',
      direzione: 'ricevuto',
      testo: '',
      creatoIl: 1_700_000_000_000,
      vocale: { ...validVoice, mimeType: 'text/plain' },
    });

    // Then
    expect(parsed?.vocale).toEqual(validVoice);
    expect(malformed).toBeUndefined();
  });
});

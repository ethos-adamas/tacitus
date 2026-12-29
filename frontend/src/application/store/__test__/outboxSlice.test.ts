import { describe, expect, it } from 'vitest';
import { parseGroupId } from '../../../domain/gruppi';
import type { MessaggioVocale } from '../../../domain/messaggi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  MAX_OUTBOX_ITEMS,
  outboxAccodata,
  outboxCaricata,
  outboxContattoPulita,
  outboxGruppoPulita,
  outboxReducer,
  outboxRimossa,
  outboxSvuotata,
  type OutboxItem,
} from '../outboxSlice';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_A = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_B = parseGroupId('6G6DX-6P175-0PJ6E-Q37T0-Q94YJC');

const SAMPLE_VOICE: MessaggioVocale = {
  blobId: 'voiceBlobOutboxTest00001',
  key: 'A'.repeat(43),
  iv: 'B'.repeat(16),
  sha256: 'C'.repeat(43),
  mimeType: 'audio/webm;codecs=opus',
  durationMs: 2_500,
  sizeBytes: 4_096,
  waveform: [10, 40, 80, 30],
};

const makeContactMessage = (
  id: string,
  contattoId = ALICE_ID,
): Extract<OutboxItem, { kind: 'contatto.messaggio' }> => ({
  id,
  kind: 'contatto.messaggio',
  contattoId,
  testo: `testo-${id}`,
  creatoIl: 1_000,
});

describe('outboxSlice', () => {
  it('non perde una registrazione locale quando arriva un altro messaggio a coda piena', () => {
    // Given
    const recording: OutboxItem = {
      id: 'registrazione',
      kind: 'contatto.registrazione',
      contattoId: ALICE_ID,
      creatoIl: 1,
      mimeType: 'audio/webm',
      durationMs: 500,
      waveform: [12],
    };
    const state = outboxReducer(
      undefined,
      outboxCaricata([
        recording,
        ...Array.from({ length: MAX_OUTBOX_ITEMS - 1 }, (_, index) =>
          makeContactMessage('m' + index),
        ),
      ]),
    );
    // When
    const next = outboxReducer(
      state,
      outboxAccodata(makeContactMessage('nuovo')),
    );
    // Then
    expect(next.items[0]).toEqual(recording);
    expect(next.items).toEqual(state.items);
    expect(next.items).toHaveLength(MAX_OUTBOX_ITEMS);
  });

  it('accoda senza duplicati su id, applica il limite massimo di 500 voci e carica slice delimitato', () => {
    // Given
    const initialOverflow = Array.from({ length: 505 }, (_, index) =>
      makeContactMessage(`msg-${index}`),
    );

    // When
    let state = outboxReducer(undefined, outboxCaricata(initialOverflow));

    // Then
    expect(state.items).toHaveLength(MAX_OUTBOX_ITEMS);
    expect(state.items[0].id).toBe('msg-5');
    expect(state.items.at(-1)?.id).toBe('msg-504');

    // When: aggiorna una voce esistente per id (dedup + spostamento in coda)
    state = outboxReducer(
      state,
      outboxAccodata({
        ...makeContactMessage('msg-10'),
        testo: 'aggiornato',
      }),
    );

    // Then
    expect(state.items).toHaveLength(MAX_OUTBOX_ITEMS);
    expect(state.items.filter(item => item.id === 'msg-10')).toHaveLength(1);
    expect(state.items.at(-1)).toMatchObject({
      id: 'msg-10',
      testo: 'aggiornato',
    });

    // When a coda piena un nuovo elemento non può scartare i messaggi precedenti
    state = outboxReducer(state, outboxAccodata(makeContactMessage('msg-505')));
    expect(state.items).toHaveLength(MAX_OUTBOX_ITEMS);
    expect(state.items[0].id).toBe('msg-5');
  });

  it('rimuove singole voci e pulisce selettivamente per contatto, per gruppo o tutto', () => {
    // Given
    const items: OutboxItem[] = [
      makeContactMessage('c1', ALICE_ID),
      {
        id: 'cr1',
        kind: 'contatto.reazione',
        contattoId: ALICE_ID,
        messageId: 'm1',
        emoji: '🔥',
        creatoIl: 1_001,
      },
      {
        id: 'cv1',
        kind: 'contatto.vocale',
        contattoId: ALICE_ID,
        vocale: SAMPLE_VOICE,
        creatoIl: 1_001,
      },
      makeContactMessage('c2', BOB_ID),
      {
        id: 'g1',
        kind: 'gruppo.messaggio',
        groupId: GROUP_A,
        testo: 'ciao',
        creatoIl: 1_002,
      },
      {
        id: 'gr1',
        kind: 'gruppo.reazione',
        groupId: GROUP_A,
        messageId: 'gm1',
        emoji: null,
        creatoIl: 1_003,
      },
      {
        id: 'gv1',
        kind: 'gruppo.vocale',
        groupId: GROUP_A,
        vocale: SAMPLE_VOICE,
        creatoIl: 1_003,
      },
      {
        id: 'g2',
        kind: 'gruppo.messaggio',
        groupId: GROUP_B,
        testo: 'altro gruppo',
        creatoIl: 1_004,
      },
    ];
    let state = outboxReducer(undefined, outboxCaricata(items));

    // When: rimuove voci di ALICE_ID
    state = outboxReducer(state, outboxContattoPulita(ALICE_ID));

    // Then
    expect(state.items.map(item => item.id)).toEqual([
      'c2',
      'g1',
      'gr1',
      'gv1',
      'g2',
    ]);

    // When: rimuove voci di GROUP_A
    state = outboxReducer(state, outboxGruppoPulita(GROUP_A));

    // Then
    expect(state.items.map(item => item.id)).toEqual(['c2', 'g2']);

    // When: rimuove singola voce c2 e poi svuota tutto
    state = outboxReducer(state, outboxRimossa('c2'));
    expect(state.items.map(item => item.id)).toEqual(['g2']);

    state = outboxReducer(state, outboxSvuotata());
    expect(state.items).toEqual([]);
  });
});

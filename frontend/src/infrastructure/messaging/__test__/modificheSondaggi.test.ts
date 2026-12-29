import { describe, expect, it } from 'vitest';
import {
  parseContenutoMessaggio,
  serializeContenutoMessaggio,
} from '../contenutiMessaggio';

describe('Contenuti cifrati per modifiche e sondaggi', () => {
  it('trasporta solo testo, destinazione e opzioni, mai identità o risultati dichiarati dal mittente', () => {
    // Given
    const frames = [
      { type: 'chat.edit', targetMessageId: 'original', text: 'Corretto' },
      { type: 'group.poll', question: 'Quando?', options: ['Oggi', 'Domani'] },
      { type: 'group.vote', targetMessageId: 'poll', option: 1 },
    ] as const;

    // When
    const parsed = frames.map(frame =>
      parseContenutoMessaggio(
        JSON.stringify({
          ...frame,
          autoreId: 'terzo',
          voti: { falso: 1 },
        }),
      ),
    );

    // Then
    expect(parsed).toEqual(frames);
    for (const frame of parsed) {
      expect(
        frame && parseContenutoMessaggio(serializeContenutoMessaggio(frame)),
      ).toEqual(frame);
    }
  });
});

it('rifiuta modifiche vuote o troppo lunghe, opzioni duplicate, gruppi di scelte non validi e voti frazionari', () => {
  // Given
  const invalid = [
    { type: 'chat.edit', targetMessageId: 'ref', text: ' ' },
    { type: 'chat.edit', targetMessageId: 'ref', text: 'a'.repeat(4_001) },
    { type: 'group.vote', targetMessageId: 'ref', option: -1 },
    { type: 'group.vote', targetMessageId: 'ref', option: 1.5 },
    { type: 'group.vote', targetMessageId: 'ref', option: 10 },
    { type: 'group.poll', question: 'Quando?', options: ['Oggi'] },
    { type: 'group.poll', question: 'Quando?', options: ['Oggi', 'oggi '] },
    {
      type: 'group.poll',
      question: 'Quando?',
      options: ['Oggi', '👏'.repeat(60)],
    },
    {
      type: 'group.poll',
      question: 'Quando?',
      options: Array.from({ length: 11 }, (_, i) => String(i)),
    },
  ];

  // When
  const parse = invalid.map(
    value => () => parseContenutoMessaggio(JSON.stringify(value)),
  );

  // Then
  for (const attempt of parse) expect(attempt).toThrow();
});

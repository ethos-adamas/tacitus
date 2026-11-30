import { describe, expect, it } from 'vitest';
import {
  MAX_REACTION_EMOJI_LENGTH,
  MAX_REPLY_EXCERPT_LENGTH,
  estrattoRisposta,
} from '../messaggi';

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
});

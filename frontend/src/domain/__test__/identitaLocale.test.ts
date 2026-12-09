import { describe, expect, it } from 'vitest';
import {
  normalizzaNickname,
  parseNickname,
  validaNickname,
} from '../identitaLocale';

describe('identitaLocale — validazione e normalizzazione nickname', () => {
  it('accetta nickname tra 3 e 24 caratteri ASCII alfanumerici o underscore e li normalizza', () => {
    // Given
    const raw = '  Alice_09  ';

    // When
    const error = validaNickname(raw);
    const normalized = normalizzaNickname(raw);
    const parsed = parseNickname(raw);

    // Then
    expect(error).toBeUndefined();
    expect(normalized).toBe('alice_09');
    expect(parsed).toBe('alice_09');
  });

  it('rifiuta nickname troppo corti, troppo lunghi o con caratteri non ammessi', () => {
    // Given / When / Then
    expect(validaNickname('')).toBe(
      'Il nickname deve avere tra 3 e 24 caratteri.',
    );
    expect(validaNickname('ab')).toBe(
      'Il nickname deve avere tra 3 e 24 caratteri.',
    );
    expect(validaNickname('a'.repeat(25))).toBe(
      'Il nickname deve avere tra 3 e 24 caratteri.',
    );
    expect(validaNickname('alice!')).toBe(
      'Usa solo lettere minuscole (a–z), numeri (0–9) o underscore (_).',
    );
    expect(validaNickname('alice rossi')).toBe(
      'Usa solo lettere minuscole (a–z), numeri (0–9) o underscore (_).',
    );
    expect(() => parseNickname('alice!')).toThrow(
      'Usa solo lettere minuscole (a–z), numeri (0–9) o underscore (_).',
    );
  });
});

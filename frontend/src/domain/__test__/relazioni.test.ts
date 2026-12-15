import { describe, expect, it } from 'vitest';
import {
  haNicknameLocale,
  MAX_GROUP_CONTEXT_NICKNAME_LENGTH,
  MAX_LOCAL_NICKNAME_LENGTH,
  nomeVisualizzatoContatto,
  normalizzaNicknameContestoGruppo,
  normalizzaNicknameLocale,
  parseNicknameContestoGruppo,
  parseNicknameLocale,
  validaNicknameLocale,
} from '../relazioni';

describe('relazioni — nickname locale dei contatti', () => {
  it('normalizza gli spazi esterni e interni preservando maiuscole, accenti ed emoji', () => {
    // Given
    const raw = '   Mario   De\u00a0Luca  🍝  ';

    // When
    const normalized = normalizzaNicknameLocale(raw);

    // Then
    expect(MAX_LOCAL_NICKNAME_LENGTH).toBe(32);
    expect(normalized).toBe('Mario De Luca 🍝');
  });

  it('accetta stringa vuota o soli spazi come rimozione del nome locale', () => {
    // Given / When / Then
    expect(validaNicknameLocale('')).toBeUndefined();
    expect(validaNicknameLocale('     ')).toBeUndefined();
    expect(parseNicknameLocale('')).toBeUndefined();
    expect(parseNicknameLocale('     ')).toBeUndefined();
  });

  it('accetta nomi locali validi fino a 32 caratteri normalizzati', () => {
    // Given
    const padded = `   ${'a'.repeat(32)}   `;
    const withSpaces = '  Alice   Lavoro  ';

    // When
    const paddedError = validaNicknameLocale(padded);
    const parsedPadded = parseNicknameLocale(padded);
    const parsedSpaces = parseNicknameLocale(withSpaces);

    // Then
    expect(paddedError).toBeUndefined();
    expect(parsedPadded).toBe('a'.repeat(32));
    expect(parsedSpaces).toBe('Alice Lavoro');
  });

  it('rifiuta caratteri di controllo ASCII e nomi oltre i 32 caratteri', () => {
    // Given
    const withNull = 'Alice\u0000Lavoro';
    const withNewline = 'Alice\nLavoro';
    const withTab = 'Alice\tLavoro';
    const withDel = 'Alice\u007fLavoro';
    const tooLong = 'a'.repeat(33);

    // When / Then
    for (const invalid of [withNull, withNewline, withTab, withDel]) {
      expect(validaNicknameLocale(invalid)).toBe(
        'Il nome locale contiene caratteri non validi.',
      );
      expect(() => parseNicknameLocale(invalid)).toThrow(
        'Il nome locale contiene caratteri non validi.',
      );
    }
    expect(validaNicknameLocale(tooLong)).toBe(
      'Il nome locale può avere al massimo 32 caratteri.',
    );
    expect(() => parseNicknameLocale(tooLong)).toThrow(
      'Il nome locale può avere al massimo 32 caratteri.',
    );
  });

  it('risolve nomeVisualizzatoContatto e haNicknameLocale distinguendo il nome locale dal canonico', () => {
    // Given
    const senzaLocale = { nickname: 'alice' };
    const conLocaleDiverso = {
      nickname: 'alice',
      nicknameLocale: 'Alice Lavoro',
    };
    const conLocaleUguale = { nickname: 'alice', nicknameLocale: 'alice' };
    const conLocaleVuoto = { nickname: 'alice', nicknameLocale: '' };

    // When / Then
    expect(nomeVisualizzatoContatto(senzaLocale)).toBe('alice');
    expect(haNicknameLocale(senzaLocale)).toBe(false);

    expect(nomeVisualizzatoContatto(conLocaleDiverso)).toBe('Alice Lavoro');
    expect(haNicknameLocale(conLocaleDiverso)).toBe(true);

    expect(nomeVisualizzatoContatto(conLocaleUguale)).toBe('alice');
    expect(haNicknameLocale(conLocaleUguale)).toBe(false);

    expect(nomeVisualizzatoContatto(conLocaleVuoto)).toBe('alice');
    expect(haNicknameLocale(conLocaleVuoto)).toBe(false);
  });

  it('normalizza e valida nicknameContestoGruppo entro 64 caratteri senza caratteri di controllo ASCII', () => {
    // Given
    const maxValid = 'a'.repeat(64);
    const tooLong = 'a'.repeat(65);

    // When / Then
    expect(MAX_GROUP_CONTEXT_NICKNAME_LENGTH).toBe(64);
    expect(normalizzaNicknameContestoGruppo('  Carol   Rossi  ')).toBe(
      'Carol Rossi',
    );
    expect(normalizzaNicknameContestoGruppo(`  ${maxValid}  `)).toBe(maxValid);
    expect(normalizzaNicknameContestoGruppo('')).toBeUndefined();
    expect(normalizzaNicknameContestoGruppo('    ')).toBeUndefined();
    expect(normalizzaNicknameContestoGruppo(undefined)).toBeUndefined();
    expect(normalizzaNicknameContestoGruppo(tooLong)).toBeUndefined();
    expect(normalizzaNicknameContestoGruppo('Carol\nRossi')).toBeUndefined();
    expect(
      normalizzaNicknameContestoGruppo('Carol\u0000Rossi'),
    ).toBeUndefined();
    expect(
      normalizzaNicknameContestoGruppo('Carol\u007fRossi'),
    ).toBeUndefined();

    expect(parseNicknameContestoGruppo('  Carol   Rossi  ')).toBe(
      'Carol Rossi',
    );
    expect(parseNicknameContestoGruppo(maxValid)).toBe(maxValid);
    for (const invalid of [
      '',
      '   ',
      tooLong,
      'Carol\nX',
      'Carol\tX',
      'Carol\u007fX',
    ]) {
      expect(() => parseNicknameContestoGruppo(invalid)).toThrow();
    }
  });
});

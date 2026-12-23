import { afterEach, describe, expect, it } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  buildContactLink,
  capturePendingContactLinkResult,
  clearPendingContactLink,
  extractTacitusIdInput,
  hasContactLinkHash,
  parseContactLinkHash,
  peekPendingContactLink,
  readPendingContactLink,
} from '../contactLink';

const VALID_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const COMPACT_ID = VALID_ID.replaceAll('-', '');

describe('link di contatto Tacitus', () => {
  afterEach(() => {
    clearPendingContactLink();
    window.history.replaceState(null, '', '/');
  });

  it('costruisce e interpreta correttamente un link di contatto con hash #add= senza andare in crash su sequenze % malformate', () => {
    // Given
    const link = buildContactLink(VALID_ID, 'https://tacitus.ethos-adamas.it');

    // When
    const parsedFromHash = parseContactLinkHash(`#add=${VALID_ID}`);
    const parsedWithExtraParams = parseContactLinkHash(
      `#add=${VALID_ID}&utm_source=share`,
    );
    const parsedWithMalformedTrailingParam = parseContactLinkHash(
      `#add=${VALID_ID}&utm=100%`,
    );
    const parsedInvalid = parseContactLinkHash('#add=invalid-id');
    const parsedMalformedPercent = parseContactLinkHash('#add=%');
    const parsedBrokenUtf8 = parseContactLinkHash('#add=%E0%A4%A');
    const parsedOther = parseContactLinkHash('#other=123');

    // Then
    expect(link).toBe(`https://tacitus.ethos-adamas.it/#add=${VALID_ID}`);
    expect(parsedFromHash).toBe(VALID_ID);
    expect(parsedWithExtraParams).toBe(VALID_ID);
    expect(parsedWithMalformedTrailingParam).toBe(VALID_ID);
    expect(parsedInvalid).toBeUndefined();
    expect(parsedMalformedPercent).toBeUndefined();
    expect(parsedBrokenUtf8).toBeUndefined();
    expect(parsedOther).toBeUndefined();
    expect(hasContactLinkHash('#add=%')).toBe(true);
    expect(hasContactLinkHash('#other=123')).toBe(false);
  });

  it('estrae un Tacitus ID da testo semplice, hash, query ?add=, testo di condivisione e punteggiatura finale', () => {
    // Given
    const raw = `  ${VALID_ID.toLowerCase()}  `;
    const hash = `#add=${VALID_ID}`;
    const fullUrl = `https://tacitus.ethos-adamas.it/#add=${VALID_ID}`;
    const shareSheetText = `Aggiungimi su Tacitus (alice) https://tacitus.ethos-adamas.it/#add=${VALID_ID}!`;
    const queryUrl = `https://tacitus.ethos-adamas.it/?add=${VALID_ID}&ref=qr`;
    const hashWithParams = `https://tacitus.ethos-adamas.it/#add=${VALID_ID}&ref=qr`;
    const wrappedPlainText = `Ecco il mio contatto Tacitus: ${VALID_ID}.`;
    const wrappedCompactText = `Scrivimi usando ${COMPACT_ID}, grazie!`;

    // When / Then
    expect(extractTacitusIdInput(raw)).toBe(VALID_ID);
    expect(extractTacitusIdInput(hash)).toBe(VALID_ID);
    expect(extractTacitusIdInput(fullUrl)).toBe(VALID_ID);
    expect(extractTacitusIdInput(shareSheetText)).toBe(VALID_ID);
    expect(extractTacitusIdInput(queryUrl)).toBe(VALID_ID);
    expect(extractTacitusIdInput(hashWithParams)).toBe(VALID_ID);
    expect(extractTacitusIdInput(wrappedPlainText)).toBe(VALID_ID);
    expect(extractTacitusIdInput(wrappedCompactText)).toBe(VALID_ID);
    expect(() =>
      extractTacitusIdInput('https://tacitus.ethos-adamas.it/#add=invalid'),
    ).toThrow();
    expect(() => extractTacitusIdInput('#add=%')).toThrow(
      'Inserisci un Tacitus ID valido di 26 caratteri.',
    );
  });

  it('cattura il deep link valido in sessionStorage e ripulisce l’hash dell’URL tramite capturePendingContactLinkResult', () => {
    // Given
    window.history.replaceState(null, '', `/#add=${VALID_ID}`);

    // When
    const captured = capturePendingContactLinkResult();

    // Then
    expect(captured).toEqual({ kind: 'valid', tacitusId: VALID_ID });
    expect(window.location.hash).toBe('');
    expect(readPendingContactLink()).toBe(VALID_ID);

    // When
    clearPendingContactLink();

    // Then
    expect(readPendingContactLink()).toBeUndefined();
    expect(capturePendingContactLinkResult()).toEqual({ kind: 'none' });
  });

  it('preserva l’hash #add= nell’URL durante peekPendingContactLink salvando il backup in sessionStorage', () => {
    // Given
    window.history.replaceState(null, '', `/#add=${VALID_ID}`);

    // When
    const peeked = peekPendingContactLink();

    // Then
    expect(peeked).toBe(VALID_ID);
    expect(window.location.hash).toBe(`#add=${VALID_ID}`);
    expect(readPendingContactLink()).toBe(VALID_ID);
  });

  it('rileva e ripulisce un hash #add= non valido tramite capturePendingContactLinkResult', () => {
    // Given
    window.history.replaceState(null, '', '/#add=non-valido-%');

    // When
    const result = capturePendingContactLinkResult();

    // Then
    expect(result).toEqual({ kind: 'invalid' });
    expect(window.location.hash).toBe('');
    expect(readPendingContactLink()).toBeUndefined();
  });
});

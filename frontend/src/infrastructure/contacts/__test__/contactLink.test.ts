import { afterEach, describe, expect, it } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  buildContactLink,
  capturePendingContactLink,
  clearPendingContactLink,
  extractTacitusIdInput,
  parseContactLinkHash,
  readPendingContactLink,
} from '../contactLink';

const VALID_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('link di contatto Tacitus', () => {
  afterEach(() => {
    clearPendingContactLink();
    window.history.replaceState(null, '', '/');
  });

  it('costruisce e interpreta correttamente un link di contatto con hash #add=', () => {
    // Given
    const link = buildContactLink(VALID_ID, 'https://tacitus.ethos-adamas.it');

    // When
    const parsedFromHash = parseContactLinkHash(`#add=${VALID_ID}`);
    const parsedInvalid = parseContactLinkHash('#add=invalid-id');
    const parsedOther = parseContactLinkHash('#other=123');

    // Then
    expect(link).toBe(`https://tacitus.ethos-adamas.it/#add=${VALID_ID}`);
    expect(parsedFromHash).toBe(VALID_ID);
    expect(parsedInvalid).toBeUndefined();
    expect(parsedOther).toBeUndefined();
  });

  it('estrae un Tacitus ID da testo semplice, hash o URL completo', () => {
    // Given
    const raw = `  ${VALID_ID.toLowerCase()}  `;
    const hash = `#add=${VALID_ID}`;
    const fullUrl = `https://tacitus.ethos-adamas.it/#add=${VALID_ID}`;

    // When / Then
    expect(extractTacitusIdInput(raw)).toBe(VALID_ID);
    expect(extractTacitusIdInput(hash)).toBe(VALID_ID);
    expect(extractTacitusIdInput(fullUrl)).toBe(VALID_ID);
    expect(() =>
      extractTacitusIdInput('https://tacitus.ethos-adamas.it/#add=invalid'),
    ).toThrow();
  });

  it('cattura il deep link in sessionStorage e ripulisce l’hash dell’URL', () => {
    // Given
    window.history.replaceState(null, '', `/#add=${VALID_ID}`);

    // When
    const captured = capturePendingContactLink();

    // Then
    expect(captured).toBe(VALID_ID);
    expect(window.location.hash).toBe('');
    expect(readPendingContactLink()).toBe(VALID_ID);

    // When
    clearPendingContactLink();

    // Then
    expect(readPendingContactLink()).toBeUndefined();
  });
});

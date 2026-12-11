import { describe, expect, it, vi } from 'vitest';
import {
  base64UrlDecodedByteLength,
  fromBase64Url,
  toBase64Url,
} from '../base64Url';

describe('base64Url encoding e validazione lunghezza', () => {
  it('esegue round-trip fedele per buffer vuoti, piccoli, tutti i 256 byte e buffer grandi da 256 KiB', () => {
    // Given
    const allBytes = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) allBytes[i] = i;

    const large = new Uint8Array(256 * 1024 + 17);
    for (let i = 0; i < large.length; i += 1) {
      large[i] = (i * 31 + 7) & 0xff;
    }

    const cases = [
      new Uint8Array(0),
      new Uint8Array([0]),
      new Uint8Array([0, 255]),
      new Uint8Array([1, 2, 3]),
      allBytes,
      large,
    ];

    // When / Then
    for (const input of cases) {
      const encoded = toBase64Url(input);
      expect(encoded).toMatch(/^[A-Za-z0-9_-]*$/);
      expect(encoded.includes('=')).toBe(false);
      expect(base64UrlDecodedByteLength(encoded)).toBe(input.length);
      const decoded = fromBase64Url(encoded);
      expect(decoded.length).toBe(input.length);
      expect(decoded).toEqual(input);
    }
  });

  it('calcola la lunghezza decodificata senza invocare atob e rifiuta charset o lunghezze non valide', () => {
    // Given
    const atobSpy = vi.spyOn(globalThis, 'atob');
    const validCases = [
      { encoded: '', expected: 0 },
      { encoded: 'AA', expected: 1 },
      { encoded: 'AAA', expected: 2 },
      { encoded: 'AAAA', expected: 3 },
      { encoded: toBase64Url(new Uint8Array(18_000)), expected: 18_000 },
      { encoded: 'ab-_09AZ', expected: 6 },
    ];
    const invalidCases = [
      'A',
      'AAAAA',
      'AA==',
      'AA+',
      'AA/',
      'AA!',
      'AA BB',
      'àè',
    ];

    try {
      // When / Then
      for (const { encoded, expected } of validCases) {
        expect(base64UrlDecodedByteLength(encoded)).toBe(expected);
      }
      for (const invalid of invalidCases) {
        expect(base64UrlDecodedByteLength(invalid)).toBeUndefined();
      }
      expect(atobSpy).not.toHaveBeenCalled();
    } finally {
      atobSpy.mockRestore();
    }
  });
});

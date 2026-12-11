import { describe, expect, it } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  LEGACY_DEVICE_ID,
  compositePeerPrefix,
  extractPeerIdFromCompositeKey,
  formatCompositePeerKey,
  formatPersistedPeerKey,
  parseCompositePeerKey,
  parseStrictPersistedCompositePeerKey,
} from '../compositePeerKey';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('compositePeerKey', () => {
  it('formatta e analizza chiavi composite peer::device e fallback legacy', () => {
    // Given
    const keyWithDevice = formatCompositePeerKey(ALICE_ID, 'dev_phone1');
    const keyLegacy = formatCompositePeerKey(ALICE_ID);

    // When / Then
    expect(keyWithDevice).toBe(`${ALICE_ID}::dev_phone1`);
    expect(keyLegacy).toBe(`${ALICE_ID}::${LEGACY_DEVICE_ID}`);
    expect(compositePeerPrefix(ALICE_ID)).toBe(`${ALICE_ID}::`);
    expect(parseCompositePeerKey(keyWithDevice)).toEqual({
      peerId: ALICE_ID,
      deviceId: 'dev_phone1',
    });
    expect(parseCompositePeerKey(ALICE_ID)).toEqual({
      peerId: ALICE_ID,
      deviceId: LEGACY_DEVICE_ID,
    });
    expect(extractPeerIdFromCompositeKey(keyWithDevice)).toBe(ALICE_ID);
    expect(extractPeerIdFromCompositeKey(ALICE_ID)).toBe(ALICE_ID);
  });

  it('formatta e valida in modo stretto le chiavi persistite per peer legacy e multi-dispositivo', () => {
    // Given / When / Then
    expect(formatPersistedPeerKey(ALICE_ID, LEGACY_DEVICE_ID)).toBe(ALICE_ID);
    expect(formatPersistedPeerKey(ALICE_ID, 'dev_laptop')).toBe(
      `${ALICE_ID}::dev_laptop`,
    );
    expect(parseStrictPersistedCompositePeerKey(ALICE_ID)).toBe(ALICE_ID);
    expect(
      parseStrictPersistedCompositePeerKey(`${ALICE_ID}::dev_laptop`),
    ).toBe(`${ALICE_ID}::dev_laptop`);
    expect(() =>
      parseStrictPersistedCompositePeerKey(`${ALICE_ID}::a::b`),
    ).toThrow();
    expect(() =>
      parseStrictPersistedCompositePeerKey(`${ALICE_ID}::bad device!`),
    ).toThrow();
    expect(() => parseStrictPersistedCompositePeerKey('not-an-id')).toThrow();
  });
});

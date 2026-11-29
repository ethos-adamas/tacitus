import { describe, expect, it } from 'vitest';
import {
  MAX_ACTIVE_GROUPS,
  MAX_GROUP_MEMBERS,
  MAX_GROUP_NAME_LENGTH,
  MAX_GROUP_PENDING_INVITES,
  MIN_GROUP_NAME_LENGTH,
  parseGroupId,
  parseNomeGruppo,
} from '../gruppi';

describe('Gruppi domain', () => {
  it('normalizza un GroupId Crockford valido e rifiuta identificativi malformati', () => {
    // Given
    const rawId = '2g2dx-6p175-0pj6e-q37t0-q94yjc';

    // When
    const groupId = parseGroupId(rawId);

    // Then
    expect(groupId).toBe('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    expect(() => parseGroupId('ABC')).toThrow();
    expect(() => parseGroupId('UUUUU-UUUUU-UUUUU-UUUUU-UUUUUU')).toThrow();
    expect(() => parseGroupId('80000-00000-00000-00000-000000')).toThrow();
  });

  it('valida e normalizza il nome del Gruppo tra 3 e 32 caratteri stampabili', () => {
    // Given
    const rawName = '  Squadra Olivetti  ';
    const maxLenName = 'a'.repeat(MAX_GROUP_NAME_LENGTH);

    // When
    const normalized = parseNomeGruppo(rawName);
    const maxNormalized = parseNomeGruppo(maxLenName);

    // Then
    expect(MIN_GROUP_NAME_LENGTH).toBe(3);
    expect(MAX_GROUP_NAME_LENGTH).toBe(32);
    expect(MAX_ACTIVE_GROUPS).toBe(16);
    expect(MAX_GROUP_MEMBERS).toBe(32);
    expect(MAX_GROUP_PENDING_INVITES).toBe(32);
    expect(normalized).toBe('Squadra Olivetti');
    expect(maxNormalized).toBe(maxLenName);
    expect(() => parseNomeGruppo('ab')).toThrow();
    expect(() => parseNomeGruppo('   ab   ')).toThrow();
    expect(() => parseNomeGruppo('a'.repeat(33))).toThrow();
    expect(() => parseNomeGruppo('Gruppo\nNuovo')).toThrow();
    expect(() => parseNomeGruppo('Gruppo\tNuovo')).toThrow();
  });
});

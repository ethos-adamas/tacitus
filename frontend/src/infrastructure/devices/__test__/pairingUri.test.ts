import { beforeAll, describe, expect, it } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { initProtocolForTest } from '../../protocol/initProtocolForTest';
import {
  generateHybridKemKeypair,
  generateHybridKeypair,
} from '../../protocol/protocolAdapter';
import {
  calcolaCommitmentPairingHex,
  creaBundlePrekeyPairing,
  creaCodiceAccoppiamento,
  parseBundlePrekeyPairing,
  parseCodiceAccoppiamento,
} from '../pairingUri';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const DEVICE_ID = '01234-56789-ABCDE-FGHJK-MNPQR0';
const SAMPLE_COMMITMENT =
  '831d24a08fa6a9f5c8cc93f3225f74f3030c63a3bdcec03db31ecee85489541b';

describe('pairingUri (tacitus-pair://v3 commitment-gated PQ)', () => {
  beforeAll(() => {
    initProtocolForTest();
  });

  it('codifica e decodifica URI compatti tacitus-pair://v3 con etichette UTF-8 e commitment SHA-256 hex', () => {
    // Given
    const v3Uri = creaCodiceAccoppiamento({
      v: 3,
      tacitusId: ALICE_ID,
      deviceId: DEVICE_ID,
      label: 'Telefono di Nicolò',
      commitment: SAMPLE_COMMITMENT,
    });

    // When / Then
    expect(v3Uri.startsWith('tacitus-pair://v3/')).toBe(true);
    expect(v3Uri.length).toBeLessThan(320);
    expect(parseCodiceAccoppiamento(v3Uri)).toEqual({
      v: 3,
      tacitusId: ALICE_ID,
      deviceId: DEVICE_ID,
      label: 'Telefono di Nicolò',
      commitment: SAMPLE_COMMITMENT,
    });
  });

  it('costruisce, valida e calcola commitment SHA-256 deterministico del prekey bundle PQ', async () => {
    // Given
    const hybridKeys = generateHybridKeypair();
    const kemKeys = generateHybridKemKeypair();
    const bundleJson = creaBundlePrekeyPairing({
      v: 3,
      tacitusId: ALICE_ID,
      deviceId: DEVICE_ID,
      label: 'Laptop',
      devicePublicKey: hybridKeys.publicKeyB64,
      ephKemEk: kemKeys.ekB64,
    });

    // When
    const commitment = await calcolaCommitmentPairingHex(bundleJson);
    const parsed = parseBundlePrekeyPairing(bundleJson);

    // Then
    expect(commitment).toMatch(/^[0-9a-f]{64}$/);
    expect(parsed).toEqual({
      v: 3,
      tacitusId: ALICE_ID,
      deviceId: DEVICE_ID,
      label: 'Laptop',
      devicePublicKey: hybridKeys.publicKeyB64,
      ephKemEk: kemKeys.ekB64,
    });
  });

  it('rifiuta schemi non validi, versioni legacy v1/v2 o payload corrotti', () => {
    // Given / When / Then
    expect(() => parseCodiceAccoppiamento('invalid://code')).toThrow(
      'Codice di collegamento dispositivo non valido.',
    );
    expect(() => parseCodiceAccoppiamento('tacitus-pair://v2/abc')).toThrow(
      'Codice di collegamento dispositivo non valido.',
    );
    expect(() => parseCodiceAccoppiamento('tacitus-pair://v3/%%%')).toThrow(
      'Codice di collegamento dispositivo corrotto.',
    );
  });
});

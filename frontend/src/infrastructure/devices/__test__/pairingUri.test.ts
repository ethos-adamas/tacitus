import { describe, expect, it } from 'vitest';
import {
  creaCodiceAccoppiamento,
  parseCodiceAccoppiamento,
} from '../pairingUri';

describe('pairingUri', () => {
  it('codifica e decodifica URI tacitus-pair://v1 e v2 con etichette UTF-8 usando base64Url condiviso', () => {
    // Given
    const v1Uri = creaCodiceAccoppiamento({
      version: 1,
      deviceId: '0AAAAAAAAAAAAAAAAAAAAAAAAA',
      devicePublicKey: 'BPUBKEY_EXAMPLE_BASE64URL',
      label: 'MacBook Pro',
    });
    const v2Uri = creaCodiceAccoppiamento({
      v: 2,
      deviceId: '01234-56789-ABCDE-FGHJK-MNPQR0',
      devicePublicKey: 'BDEVICE_PUB_BASE64URL',
      ephPublicKey: 'BEPH_PUB_BASE64URL',
      label: 'Telefono di Nicolò',
    });

    // When / Then
    expect(v1Uri.startsWith('tacitus-pair://v1/')).toBe(true);
    expect(parseCodiceAccoppiamento(v1Uri)).toEqual({
      version: 1,
      deviceId: '0AAAAAAAAAAAAAAAAAAAAAAAAA',
      devicePublicKey: 'BPUBKEY_EXAMPLE_BASE64URL',
      label: 'MacBook Pro',
    });
    expect(v2Uri.startsWith('tacitus-pair://v2/')).toBe(true);
    expect(parseCodiceAccoppiamento(v2Uri)).toEqual({
      v: 2,
      deviceId: '01234-56789-ABCDE-FGHJK-MNPQR0',
      devicePublicKey: 'BDEVICE_PUB_BASE64URL',
      ephPublicKey: 'BEPH_PUB_BASE64URL',
      label: 'Telefono di Nicolò',
    });
  });

  it('rifiuta schemi non validi o payload corrotti', () => {
    // Given / When / Then
    expect(() => parseCodiceAccoppiamento('invalid://code')).toThrow(
      'Codice di collegamento dispositivo non valido.',
    );
    expect(() => parseCodiceAccoppiamento('tacitus-pair://v2/%%%')).toThrow(
      'Codice di collegamento dispositivo corrotto.',
    );
  });
});

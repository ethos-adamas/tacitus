import { describe, expect, it } from 'vitest';
import {
  MAX_VOICE_BLOB_BYTES,
  parseMessaggioVocale,
} from '../../../domain/messaggi';
import { fromBase64Url, toBase64Url } from '../../encoding/base64Url';
import { decryptVoiceBlob, encryptVoiceBlob } from '../voiceCrypto';

describe('voiceCrypto', () => {
  it('cifra e decifra un messaggio vocale producendo metadati compatibili con il dominio', async () => {
    // Given
    const plaintext = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5]);

    // When
    const encrypted = await encryptVoiceBlob(plaintext);
    const decrypted = await decryptVoiceBlob(encrypted.ciphertext, {
      key: encrypted.key,
      iv: encrypted.iv,
      sha256: encrypted.sha256,
    });

    // Then
    expect(decrypted).toEqual(plaintext);
    expect(encrypted.key).toHaveLength(43);
    expect(encrypted.iv).toHaveLength(16);
    expect(encrypted.sha256).toHaveLength(43);
    expect(encrypted.sizeBytes).toBe(encrypted.ciphertext.byteLength);
    expect(
      parseMessaggioVocale({
        blobId: 'a'.repeat(43),
        key: encrypted.key,
        iv: encrypted.iv,
        sha256: encrypted.sha256,
        mimeType: 'audio/webm;codecs=opus',
        durationMs: 3_500,
        sizeBytes: encrypted.sizeBytes,
        waveform: [12, 48, 82, 30],
      }),
    ).toBeDefined();
  });

  it('genera chiave, IV e ciphertext diversi per ogni cifratura dello stesso audio', async () => {
    // Given
    const plaintext = new Uint8Array(64).fill(0x5a);

    // When
    const first = await encryptVoiceBlob(plaintext);
    const second = await encryptVoiceBlob(plaintext);

    // Then
    expect(first.key).not.toBe(second.key);
    expect(first.iv).not.toBe(second.iv);
    expect(first.sha256).not.toBe(second.sha256);
    expect(first.ciphertext).not.toEqual(second.ciphertext);
  });

  it('rifiuta un ciphertext manomesso fallendo la verifica SHA-256 prima della decifratura', async () => {
    // Given
    const encrypted = await encryptVoiceBlob(new Uint8Array([10, 20, 30, 40]));
    const tampered = new Uint8Array(encrypted.ciphertext);
    tampered[0] ^= 0xff;

    // When / Then
    await expect(
      decryptVoiceBlob(tampered, {
        key: encrypted.key,
        iv: encrypted.iv,
        sha256: encrypted.sha256,
      }),
    ).rejects.toThrow(/integrità/i);
  });

  it('rifiuta una chiave errata anche quando il digest SHA-256 corrisponde', async () => {
    // Given
    const encrypted = await encryptVoiceBlob(new Uint8Array([7, 8, 9, 10]));
    const wrongKeyBytes = fromBase64Url(encrypted.key);
    wrongKeyBytes[0] ^= 0x01;
    const wrongKey = toBase64Url(wrongKeyBytes);

    // When / Then
    await expect(
      decryptVoiceBlob(encrypted.ciphertext, {
        key: wrongKey,
        iv: encrypted.iv,
        sha256: encrypted.sha256,
      }),
    ).rejects.toThrow(/decifratura/i);
  });

  it('rifiuta audio vuoto, oltre il limite massimo o parametri non validi', async () => {
    // Given
    const empty = new Uint8Array(0);
    const oversized = new Uint8Array(MAX_VOICE_BLOB_BYTES);
    const encrypted = await encryptVoiceBlob(new Uint8Array([1, 2, 3]));

    // When / Then
    await expect(encryptVoiceBlob(empty)).rejects.toThrow(/vuoto/i);
    await expect(encryptVoiceBlob(oversized)).rejects.toThrow(/dimensione/i);
    await expect(
      decryptVoiceBlob(encrypted.ciphertext, {
        key: 'short',
        iv: encrypted.iv,
        sha256: encrypted.sha256,
      }),
    ).rejects.toThrow(/parametri/i);
    await expect(
      decryptVoiceBlob(new Uint8Array(10), {
        key: encrypted.key,
        iv: encrypted.iv,
        sha256: encrypted.sha256,
      }),
    ).rejects.toThrow(/non valido/i);
  });
});

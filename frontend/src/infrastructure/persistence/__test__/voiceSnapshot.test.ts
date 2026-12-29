import { describe, expect, it } from 'vitest';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  decryptSnapshot,
  encryptSnapshot,
  parsePersistedState,
} from '../snapshotCodec';

const recording = {
  id: 'WmY7FCG9G9tZ0LfE6pSQqA',
  creatoIl: 1000,
  mimeType: 'audio/webm',
  durationMs: 2000,
  waveform: [8, 70, 20],
};
const contactId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const groupId = parseGroupId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const snapshot = {
  conversazioni: { perContatto: {} },
  relazioni: { contatti: {}, intenti: {}, relazioni: {} },
  outbox: [
    { ...recording, kind: 'contatto.registrazione', contattoId: contactId },
    {
      ...recording,
      id: 'tmY7FCG9G9tZ0LfE6pSQqA',
      kind: 'gruppo.registrazione',
      groupId,
    },
  ],
};

describe('snapshot dei vocali', () => {
  it('ripristina destinazione e metadati dei vocali offline dopo la riapertura dello snapshot cifrato', async () => {
    // Given
    const key = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );

    // When
    const encrypted = await encryptSnapshot(key, snapshot);
    const restored = parsePersistedState(await decryptSnapshot(key, encrypted));

    // Then
    expect(new TextDecoder().decode(encrypted.ciphertext)).not.toContain(
      'audio/webm',
    );
    expect(restored.outbox).toEqual(snapshot.outbox);
  });
  it.each([
    { waveform: [200] },
    { mimeType: 'video/mp4' },
    { id: 'invalid' },
    { durationMs: 0 },
  ])('rifiuta registrazioni con metadati non validi (%j)', invalid => {
    // Given
    const corrupted = {
      ...snapshot,
      outbox: [{ ...snapshot.outbox[0], ...invalid }],
    };
    // When
    const restore = () => parsePersistedState(corrupted);
    // Then
    expect(restore).toThrow('Dati salvati non validi.');
  });
});

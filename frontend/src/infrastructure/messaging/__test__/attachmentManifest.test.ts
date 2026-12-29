import { describe, it, expect } from 'vitest';
import { MAX_FILE_BYTES, MAX_GROUP_FILE_BYTES } from '../../../domain/messaggi';
import {
  parseContenutoMessaggio,
  serializeContenutoMessaggio,
} from '../contenutiMessaggio';

describe('allegati asincroni', () => {
  it('trasporta una sola descrizione cifrata per un file grande e scarta riferimenti incompleti', () => {
    // Given
    const id = '470d98cb-1c96-44e1-a07b-64028c99c694';
    const blocks = Array.from({ length: 33 }, (_, i) => ({
      sha256: String(i).padStart(43, 'a'),
      key: 'k'.repeat(43),
      iv: 'i'.repeat(16),
    }));
    const file = {
      id,
      name: 'nome.pdf',
      mimeType: 'application/pdf',
      size: 32 * 1024 * 1024,
    };
    const manifest = {
      type: 'chat.attachment' as const,
      id,
      blocks,
      file,
      caption: 'Didascalia',
    };
    // When
    const encoded = serializeContenutoMessaggio(manifest);
    // Then
    expect(MAX_FILE_BYTES).toBe(32 * 1024 * 1024);
    expect(MAX_GROUP_FILE_BYTES).toBe(10 * 1024 * 1024);
    expect(parseContenutoMessaggio(encoded)).toEqual(manifest);
    for (const invalid of [
      { blocks: blocks.slice(1) },
      { blocks: [...blocks.slice(1), blocks[1]] },
      { file: { ...file, size: file.size + 1 } },
      { file: { ...file, name: '../nome.pdf' } },
      { sizes: [12] },
      { caption: 'a'.repeat(4001) },
    ]) {
      expect(() =>
        parseContenutoMessaggio(JSON.stringify({ ...manifest, ...invalid })),
      ).toThrow();
    }
  });
});

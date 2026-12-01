import { describe, expect, it } from 'vitest';
import {
  formatFileSize,
  MAX_FILE_BYTES,
  MAX_GROUP_FILE_BYTES,
  sanitizeFileMimeType,
  sanitizeFileName,
} from '../../../domain/messaggi';
import {
  parseContenutoMessaggio,
  serializeContenutoMessaggio,
} from '../../messaging/contenutiMessaggio';
import { parseDirectFileFrame, prepareLocalFile } from '../fileTransfer';

const VALID_ID = '550e8400-e29b-41d4-a716-446655440000';

describe('fileTransfer adapter & group file frames', () => {
  it('valida i frame file diretti e rifiuta dimensioni o nomi non validi', () => {
    // Given: frame offer valido
    const offer = parseDirectFileFrame(
      JSON.stringify({
        type: 'file.offer',
        id: VALID_ID,
        name: 'report.pdf',
        mimeType: 'application/pdf',
        size: 1024,
      }),
    );

    // Then
    expect(offer).toEqual({
      type: 'file.offer',
      id: VALID_ID,
      name: 'report.pdf',
      mimeType: 'application/pdf',
      size: 1024,
    });

    // Then: frame non-file restituisce undefined (lascia passare ad album)
    expect(
      parseDirectFileFrame(
        JSON.stringify({ type: 'album.cancel', id: VALID_ID }),
      ),
    ).toBeUndefined();

    // Then: path traversal e dimensione oltre limite vengono rifiutati
    expect(() =>
      parseDirectFileFrame(
        JSON.stringify({
          type: 'file.offer',
          id: VALID_ID,
          name: '../secret.txt',
          mimeType: 'text/plain',
          size: 100,
        }),
      ),
    ).toThrow();
    expect(() =>
      parseDirectFileFrame(
        JSON.stringify({
          type: 'file.offer',
          id: VALID_ID,
          name: 'big.bin',
          mimeType: 'application/octet-stream',
          size: MAX_FILE_BYTES + 1,
        }),
      ),
    ).toThrow();
  });

  it('serializza e valida frame group.file.start e rifiuta file oltre MAX_GROUP_FILE_BYTES', () => {
    // Given / When
    const encoded = serializeContenutoMessaggio({
      type: 'group.file.start',
      id: VALID_ID,
      name: 'note.txt',
      mimeType: 'text/plain',
      size: 2048,
    });

    // Then
    expect(parseContenutoMessaggio(encoded)).toEqual({
      type: 'group.file.start',
      id: VALID_ID,
      name: 'note.txt',
      mimeType: 'text/plain',
      size: 2048,
    });

    expect(() =>
      serializeContenutoMessaggio({
        type: 'group.file.start',
        id: VALID_ID,
        name: 'enorme.zip',
        mimeType: 'application/zip',
        size: MAX_GROUP_FILE_BYTES + 1,
      }),
    ).toThrow();
  });

  it('sanitizza nomi file, MIME e prepara file locali con limiti di dimensione', async () => {
    // Given
    const raw = new File([new Uint8Array([1, 2, 3, 4])], 'C:\\tmp\\doc.pdf', {
      type: 'application/pdf',
    });

    // When
    const prepared = await prepareLocalFile(raw, MAX_FILE_BYTES);

    // Then
    expect(prepared.name).toBe('doc.pdf');
    expect(prepared.mimeType).toBe('application/pdf');
    expect(prepared.size).toBe(4);
    expect(sanitizeFileName('../../evil\u0000name.txt')).toBe('evilname.txt');
    expect(sanitizeFileMimeType('text/plain; charset=utf-8')).toBe(
      'text/plain',
    );
    expect(sanitizeFileMimeType('invalid mime')).toBe(
      'application/octet-stream',
    );
    expect(formatFileSize(1536)).toBe('1.5 KB');
  });
});

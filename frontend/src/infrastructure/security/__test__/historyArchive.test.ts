import { describe, expect, it } from 'vitest';
import { openHistory, sealHistory } from '../historyArchive';

const password = 'una password locale lunga';
const encrypted = () =>
  sealHistory(
    [
      {
        title: 'Amici',
        messages: [
          {
            id: 'segreto',
            testo: 'messaggio privato',
            creatoIl: 123,
            direzione: 'ricevuto',
            vocale: {
              blobId: 'id audio',
              key: 'chiave privata',
              sha256: 'sha256',
              iv: 'iv',
              mimeType: 'audio/ogg',
              durationMs: 200,
              sizeBytes: 500,
              waveform: [],
            },
          },
        ],
      },
    ],
    password,
  );

describe('Archivio locale cifrato di sola lettura', () => {
  it('conserva il testo leggibile senza chiavi, ID o dati degli allegati e produce un file diverso a ogni esportazione', async () => {
    // Given
    const raw = await encrypted();

    // When
    const history = await openHistory(raw, password);

    // Then
    expect(new TextDecoder().decode(raw)).not.toContain('messaggio privato');
    expect(history).toEqual([
      {
        title: 'Amici',
        messages: [
          {
            sender: 'Amici',
            time: 123,
            text: 'Messaggio vocale\nmessaggio privato',
          },
        ],
      },
    ]);
    expect(await encrypted()).not.toEqual(raw);
  });

  it('rifiuta password errate e archivi alterati', async () => {
    // Given
    const raw = await encrypted();

    // When
    const modified = raw.slice();
    modified[modified.length - 1] ^= 1;

    // Then
    await expect(openHistory(raw, 'una password diversa')).rejects.toThrow();
    await expect(openHistory(modified, password)).rejects.toThrow();
    await expect(openHistory(raw.slice(0, 30), password)).rejects.toThrow();
  });
});

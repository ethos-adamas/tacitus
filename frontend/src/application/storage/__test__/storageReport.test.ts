import { expect, it } from 'vitest';
import type { Messaggio } from '../../../domain/messaggi';
import { storageReport } from '../storageReport';

it('conta una sola volta le copie condivise e separa le dimensioni locali dalle descrizioni sincronizzate', () => {
  // Given
  const voice: Messaggio = {
    id: 'a',
    testo: '',
    direzione: 'inviato',
    creatoIl: 1,
    vocale: {
      blobId: 'audio',
      key: 'chiave',
      sha256: 'abc',
      iv: 'iv',
      mimeType: 'audio/webm',
      durationMs: 100,
      sizeBytes: 100,
      waveform: [],
    },
  };
  const file: Messaggio = {
    id: 'b',
    testo: '',
    direzione: 'ricevuto',
    creatoIl: 2,
    file: {
      id: 'pdf',
      size: 500,
      name: 'note.pdf',
      mimeType: 'application/pdf',
    },
  };
  const chats = [
    { key: 'chat', scopeId: 'A', title: 'Bob', messages: [voice, voice, file] },
    {
      key: 'saved',
      scopeId: 'B',
      title: 'Messaggi salvati',
      messages: [voice],
    },
  ];

  // When
  const report = storageReport(chats, {
    histories: new Map([
      ['chat', 40],
      ['saved', 15],
    ]),
    voices: new Map([['audio', 128]]),
    assets: new Map([['pdf', { scopeId: 'C', bytes: 1000 }]]),
  });

  // Then
  expect(report.total).toBe(183);
  expect(report.conversations.map(c => c.bytes)).toEqual([168, 143]);
  expect(report.attachments.map(item => item.bytes)).toEqual([128, 0]);
  expect(report.attachments[0].owners.size).toBe(2);
  expect(JSON.stringify(report)).not.toContain('chiave');
});

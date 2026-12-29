import { expect, it } from 'vitest';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { parsePersistedState } from '../snapshotCodec';

it('ripristina modifiche, origine dei Messaggi salvati, voti e coda insieme ai messaggi precedenti', () => {
  // Given
  const contattoId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
  const groupId = parseGroupId('6L6HB-AT5B9-4T0AJ-V7BY4-V38CPG');
  const legacy = { id: 'm', direzione: 'inviato', testo: 'Nota', creatoIl: 1 };
  const edited = {
    ...legacy,
    id: 'edit',
    testo: 'Aggiornato',
    modificatoIl: 55,
  };
  const saved = {
    ...edited,
    origine: { tipo: 'contatto', scopeId: contattoId, messageId: 'ref' },
  };
  const poll = {
    ...legacy,
    id: 'p',
    testo: 'Quando?',
    mittenteId: contattoId,
    mittenteNickname: 'alice',
    sondaggio: {
      opzioni: ['Ora', 'Mai'],
      voti: { [contattoId]: { scelta: 1, votatoIl: 123 } },
    },
  };
  const snapshot = {
    conversazioni: {
      perContatto: {
        [contattoId]: {
          tacitusId: contattoId,
          bozza: '',
          nonLetti: 0,
          messaggi: [legacy, edited],
        },
      },
    },
    relazioni: { blocchi: {}, intenti: {}, contatti: {}, relazioni: {} },
    messaggiSalvati: { bozza: '', messaggi: [saved] },
    syncDispositivi: {
      vettoreSync: { phone: 1 },
      logSync: [
        {
          originDeviceId: 'phone',
          seq: 1,
          hlc: { wallMs: 125, counter: 1, deviceId: 'phone' },
          op: { kind: 'messaggio.gruppo', groupId, messaggio: poll },
        },
      ],
    },
    outbox: [
      {
        id: 'e',
        kind: 'contatto.modifica',
        messageId: 'edit',
        contattoId,
        creatoIl: 55,
      },
      { id: 'v', kind: 'gruppo.voto', messageId: 'p', groupId, creatoIl: 123 },
      {
        id: 'p',
        kind: 'gruppo.sondaggio',
        messageId: 'p',
        groupId,
        creatoIl: 1,
      },
    ],
  };

  // When
  const restored = parsePersistedState(snapshot);

  // Then
  expect(restored).toEqual(snapshot);
});

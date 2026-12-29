import { describe, it, expect } from 'vitest';
import { parseMessaggioSalvato } from '../messaggiSalvati';
import {
  parseMessaggio,
  unisciMessaggiCronologici,
  type Messaggio,
} from '../messaggi';
import { parsePersistedState } from '../../infrastructure/persistence/snapshotCodec';

const legacy = {
  id: 'a',
  testo: 'Spesa',
  direzione: 'inviato' as const,
  creatoIl: 1000,
};
const organizzazione = {
  etichette: ['Casa'],
  lista: [{ testo: 'Olio', fatto: false }],
  promemoria: 1500,
  aggiornatoIl: 1400,
};
const saved: Messaggio = { ...legacy, organizzazione };
describe('organizzazione dei salvati', () => {
  it('conserva etichette, lista e promemoria solo nello spazio privato e rilegge le note antecedenti', () => {
    // Given
    const snapshot = {
      conversazioni: { perContatto: {} },
      relazioni: { blocchi: {}, intenti: {}, contatti: {}, relazioni: {} },
      messaggiSalvati: { bozza: '', messaggi: [legacy, { ...saved, id: 'b' }] },
    };
    // When
    const parsed = parsePersistedState(snapshot);
    // Then
    expect(parsed.messaggiSalvati?.messaggi).toEqual(
      snapshot.messaggiSalvati.messaggi,
    );
    expect(parseMessaggioSalvato(saved)).toEqual(saved);
    expect(parseMessaggio(saved)).toEqual(legacy);
    expect(
      parseMessaggioSalvato({
        ...legacy,
        organizzazione: { ...organizzazione, promemoria: -1 },
      }),
    ).toBeUndefined();
  });
  it('unisce una spunta con una modifica del testo e non ripristina promemoria cancellati con delta in ritardo', () => {
    // Given
    const other = {
      ...legacy,
      testo: 'Dispensa',
      modificatoIl: 1800,
      organizzazione: {
        etichette: [],
        lista: [{ testo: 'Olio', fatto: true }],
        aggiornatoIl: 1750,
      },
    };
    // When
    const { uniti } = unisciMessaggiCronologici([saved], [other]);
    // Then
    expect(uniti).toEqual([other]);
    expect(unisciMessaggiCronologici(uniti, [saved]).uniti).toEqual([other]);
  });
});

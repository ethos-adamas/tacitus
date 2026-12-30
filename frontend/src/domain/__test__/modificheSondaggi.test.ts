import { describe, expect, it } from 'vitest';
import { parseMessaggioGruppo, type MessaggioGruppo } from '../gruppi';
import {
  parseMessaggio,
  unisciMessaggiCronologici,
  type Messaggio,
} from '../messaggi';
import { parseTacitusId } from '../tacitusId';

const alice = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const bob = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('Sincronizzazione tra dispositivi collegati', () => {
  it('conserva l’ultima modifica del solo autore mantenendo la posizione e le reazioni', () => {
    // Given
    const base: Messaggio = {
      id: 'm',
      testo: 'Oggi',
      creatoIl: 10,
      direzione: 'inviato',
      reazioni: { [alice]: '👍' },
    };
    const edited = { ...base, testo: 'Domani', modificatoIl: 20 };

    // When
    const restored = parseMessaggio(edited);
    const merged = unisciMessaggiCronologici(
      [base],
      [
        edited,
        { ...edited, testo: 'Ieri', modificatoIl: 12 },
        { ...edited, testo: 'Mai', modificatoIl: 30, direzione: 'ricevuto' },
      ],
    );

    // Then
    expect(restored).toEqual(edited);
    expect(merged).toEqual({ uniti: [edited], aggiunti: 0 });
  });
});

it('unisce voti indipendenti e conserva una sola scelta per ciascun Membro, anche con duplicati e ordine inverso', () => {
  // Given
  const base: MessaggioGruppo = {
    id: 'm',
    testo: 'Quando?',
    creatoIl: 10,
    direzione: 'ricevuto',
    mittenteId: alice,
    mittenteNickname: 'alice',
    sondaggio: {
      opzioni: ['Ora', 'Mai'],
      voti: { [alice]: { scelta: 1, votatoIl: 100 } },
    },
  };
  const altroDispositivo: MessaggioGruppo = {
    ...base,
    sondaggio: {
      opzioni: ['Ora', 'Mai'],
      voti: {
        [alice]: { scelta: 0, votatoIl: 50 },
        [bob]: { scelta: 0, votatoIl: 120 },
      },
    },
  };

  // When
  const merged = unisciMessaggiCronologici(
    [base],
    [altroDispositivo, altroDispositivo],
  );
  const reversed = unisciMessaggiCronologici([altroDispositivo], [base]);
  const restored = parseMessaggioGruppo(merged.uniti[0]);

  // Then
  expect(merged).toEqual(reversed);
  expect(restored?.sondaggio?.voti).toEqual({
    [alice]: { scelta: 1, votatoIl: 100 },
    [bob]: { scelta: 0, votatoIl: 120 },
  });
});

it('un aggiornamento non crea una seconda copia se l’ultimo arrivo ha un orologio arretrato', () => {
  // Given
  const earlier: Messaggio = {
    id: 'm',
    direzione: 'ricevuto',
    testo: 'Che ore?',
    creatoIl: 100,
  };
  const last = { ...earlier, id: 'last', creatoIl: 80 };
  const edited = { ...earlier, testo: 'Che ore sono?', modificatoIl: 110 };

  // When
  const merged = unisciMessaggiCronologici([earlier, last], [edited]);

  // Then
  expect(merged.aggiunti).toBe(0);
  expect(merged.uniti).toEqual([last, edited]);
});

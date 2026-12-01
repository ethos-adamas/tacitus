import { describe, expect, it } from 'vitest';
import {
  estraiMenzioniGruppo,
  isGruppoSilenziato,
  isUtenteMenzionato,
  type MembroGruppo,
} from '../gruppi';
import { parseTacitusId } from '../tacitusId';

const ALICE_ID = parseTacitusId('0AAAAAAAAAAAAAAAAAAAAAAAAA');
const BOB_ID = parseTacitusId('1BBBBBBBBBBBBBBBBBBBBBBBBB');
const CAROL_ID = parseTacitusId('2CCCCCCCCCCCCCCCCCCCCCCCCC');

const MEMBERS: Record<typeof ALICE_ID, MembroGruppo> = {
  [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'alice', epoca: 1 },
  [BOB_ID]: { tacitusId: BOB_ID, nickname: 'bob', epoca: 1 },
  [CAROL_ID]: { tacitusId: CAROL_ID, nickname: 'carol_dev', epoca: 1 },
};

describe('Menzioni e mute nei Gruppi', () => {
  it('estrae le menzioni valide dai nickname dei membri escludendo il mittente', () => {
    // Given
    const testo = 'Ciao @bob e @CAROL_DEV, ignoriamo @sconosciuto e @alice';

    // When
    const menzioni = estraiMenzioniGruppo(testo, MEMBERS, ALICE_ID);

    // Then
    expect(menzioni).toEqual([BOB_ID, CAROL_ID]);
  });

  it('riconosce se l’utente locale è menzionato sia via ID esplicito sia via testo', () => {
    // Given / When / Then
    expect(
      isUtenteMenzionato(
        { testo: 'Ciao a tutti', menzioni: [BOB_ID] },
        BOB_ID,
        'bob',
      ),
    ).toBe(true);
    expect(
      isUtenteMenzionato({ testo: 'Puoi controllare @bob?' }, BOB_ID, 'bob'),
    ).toBe(true);
    expect(
      isUtenteMenzionato(
        { testo: 'Puoi controllare @carol_dev?' },
        BOB_ID,
        'bob',
      ),
    ).toBe(false);
  });

  it('espande @all a tutti gli altri membri del Gruppo e lo riconosce come menzione', () => {
    // Given
    const testo = 'Avviso importante @all controllate!';

    // When
    const menzioni = estraiMenzioniGruppo(testo, MEMBERS, ALICE_ID);

    // Then
    expect(menzioni).toEqual([BOB_ID, CAROL_ID]);
    expect(isUtenteMenzionato({ testo }, BOB_ID, 'bob')).toBe(true);
    expect(isUtenteMenzionato({ testo }, CAROL_ID, 'carol_dev')).toBe(true);
  });

  it('valuta correttamente il mute permanente e temporaneo di un Gruppo', () => {
    // Given
    const now = 1_700_000_000_000;

    // When / Then
    expect(isGruppoSilenziato({ silenziatoFinoA: undefined }, now)).toBe(false);
    expect(isGruppoSilenziato({ silenziatoFinoA: 'sempre' }, now)).toBe(true);
    expect(isGruppoSilenziato({ silenziatoFinoA: now + 60_000 }, now)).toBe(
      true,
    );
    expect(isGruppoSilenziato({ silenziatoFinoA: now - 1 }, now)).toBe(false);
  });
});

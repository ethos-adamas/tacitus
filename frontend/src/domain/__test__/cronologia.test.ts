import { describe, expect, it } from 'vitest';
import { stessoBlocco, primoNonLetto, intestazioneGiorno } from '../cronologia';
const first = {
  id: 'a',
  creatoIl: new Date(2026, 1, 7, 23, 54).getTime(),
  direzione: 'ricevuto' as const,
  mittenteId: 'alpha',
};
describe('cronologia', () => {
  it('raggruppa al massimo cinque minuti per mittente e giorno locale', () => {
    // Given
    const later = { ...first, id: 'b', creatoIl: first.creatoIl + 300_000 };
    // When
    const results = [
      later,
      { ...later, creatoIl: later.creatoIl + 1 },
      { ...later, mittenteId: 'beta' },
      { ...later, creatoIl: later.creatoIl + 60_000 },
    ].map(m => stessoBlocco(first, m));
    // Then
    expect(results).toEqual([true, false, false, false]);
    expect(
      stessoBlocco(later, { ...later, creatoIl: later.creatoIl + 60_000 }),
    ).toBe(false);
  });
  it('individua il primo dei ricevuti non letti ignorando i propri messaggi', () => {
    // Given
    const messaggi = [
      first,
      { ...first, id: 'b' },
      { ...first, id: 'c', direzione: 'inviato' as const },
      { ...first, id: 'd' },
    ];
    // When
    const unread = primoNonLetto({ messaggi, nonLetti: 2 });
    // Then
    expect(unread).toBe('b');
    expect(primoNonLetto({ messaggi, nonLetti: 0 })).toBeUndefined();
  });
  it('ignora le reazioni nel badge anche in assenza di nuovi messaggi', () => {
    // Given
    const messaggi = [first, { ...first, id: 'b' }];
    // When
    const reazioniNelContatore = 1;
    const soloReazione = primoNonLetto({
      messaggi,
      nonLetti: 1,
      reazioniNelContatore,
    });
    const ancheMessaggio = primoNonLetto({
      messaggi,
      nonLetti: 2,
      reazioniNelContatore,
    });
    // Then
    expect(soloReazione).toBeUndefined();
    expect(ancheMessaggio).toBe('b');
  });
  it('mostra Oggi, Ieri e la data per i giorni più lontani', () => {
    // Given
    const now = new Date(2026, 1, 8, 0, 1);
    // When
    const labels = [
      now.getTime(),
      first.creatoIl,
      new Date(2025, 1, 6).getTime(),
    ].map(time => intestazioneGiorno(time, now));
    // Then
    expect(labels).toEqual(['Oggi', 'Ieri', expect.stringContaining('2025')]);
  });
});

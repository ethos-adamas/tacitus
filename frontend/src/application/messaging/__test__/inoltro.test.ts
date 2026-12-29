import { describe, it, expect, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { inoltraMessaggi, testoSelezione } from '../inoltro';
import { messaggioSalvatoAggiunto } from '../../store/messaggiSalvatiSlice';
import { inoltroTestoRichiesto } from '../../store/eventi';

const alice = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const bob = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const source = { tipo: 'contatto' as const, id: bob };
const messages = [
  {
    id: 'one',
    testo: 'prima',
    direzione: 'ricevuto' as const,
    creatoIl: 15,
    rispostaA: { excerpt: 'privato', messageId: 'old' },
  },
  { id: 'two', testo: 'seconda', direzione: 'ricevuto' as const, creatoIl: 30 },
];
describe('azioni su più messaggi', () => {
  it('copia i testi nell’ordine della cronologia e inoltra senza citazioni e riferimenti originali', async () => {
    // Given
    const dispatch = vi.fn();
    // When
    await inoltraMessaggi(
      source,
      { tipo: 'contatto', id: alice },
      messages,
      dispatch,
    );
    // Then
    expect(testoSelezione(messages)).toBe('prima\nseconda');
    expect(dispatch.mock.calls).toEqual([
      [inoltroTestoRichiesto({ tacitusId: alice, testo: 'prima' })],
      [inoltroTestoRichiesto({ tacitusId: alice, testo: 'seconda' })],
    ]);
  });
  it('salva con nuovi identificatori e collegamento privato alla provenienza', async () => {
    // Given
    const dispatch = vi.fn();
    // When
    await inoltraMessaggi(
      source,
      { tipo: 'salvati', id: alice },
      messages,
      dispatch,
    );
    // Then
    const action = dispatch.mock.calls[0][0];
    expect(messaggioSalvatoAggiunto.match(action)).toBe(true);
    expect(action.payload).toMatchObject({
      testo: 'prima',
      origine: { tipo: 'contatto', scopeId: bob, messageId: 'one' },
    });
    expect(action.payload.id).not.toBe('one');
    expect(action.payload.rispostaA).toBeUndefined();
  });
  it('un tentativo interrotto consente di riprendere dal primo messaggio ancora da inviare', async () => {
    // Given
    const accepted = new Set<string>();
    const dest = { tipo: 'contatto' as const, id: alice };
    const dispatch = vi.fn();
    // When
    await expect(
      inoltraMessaggi(
        source,
        dest,
        messages,
        dispatch,
        () => accepted.size === 0,
        id => accepted.add(id),
      ),
    ).rejects.toThrow('interrotto');
    await inoltraMessaggi(
      source,
      dest,
      messages.filter(m => !accepted.has(m.id)),
      dispatch,
    );
    // Then
    expect(dispatch.mock.calls.map(([action]) => action.payload.testo)).toEqual(
      ['prima', 'seconda'],
    );
  });
});

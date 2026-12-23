import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { initProtocolForTest } from '../../../infrastructure/protocol/initProtocolForTest';
import { verifyContactRequestPow } from '../../../infrastructure/protocol/protocolAdapter';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import { contattoAssociato } from '../../store/eventi';
import {
  identitaLocaleDisponibile,
  nicknameLocaleAggiornato,
} from '../../store/identitaLocaleSlice';
import { createTestStore } from '../../store/store';
import { useRelazioni } from '../useRelazioni';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('useRelazioni hook', () => {
  beforeAll(() => {
    initProtocolForTest();
  });

  afterEach(() => {
    cleanup();
  });

  it('non sottoscrive identitaLocale né relazioni.contatti, evita re-render superflui e mantiene callback stabili', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
    store.dispatch(
      contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
    );
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    let renderCount = 0;
    const { result, rerender } = renderHook(
      () => {
        renderCount += 1;
        return useRelazioni();
      },
      { wrapper },
    );
    const firstImpostaNickname = result.current.impostaNicknameLocale;
    const firstCreaIntento = result.current.creaIntento;
    const initialRenders = renderCount;

    // When: aggiorna nickname identità locale e aggiunge/aggiorna contatti
    act(() => {
      store.dispatch(
        nicknameLocaleAggiornato({ nickname: 'alice_2', aggiornatoIl: 2_000 }),
      );
      store.dispatch(
        contattoAssociato({
          tacitusId: BOB_ID,
          nickname: 'bob_nuovo',
          online: true,
        }),
      );
    });

    // Then: zero re-render da cambiamenti non collegati
    expect(renderCount).toBe(initialRenders);

    // When: invoca impostaNicknameLocale (legge stato fresco da store.getState()) e forza rerender
    act(() => {
      result.current.impostaNicknameLocale(BOB_ID, 'Bob Ufficio');
    });
    rerender();

    // Then: nickname locale salvato correttamente e riferimenti callback stabili
    expect(store.getState().relazioni.contatti[BOB_ID].nicknameLocale).toBe(
      'Bob Ufficio',
    );
    expect(result.current.impostaNicknameLocale).toBe(firstImpostaNickname);
    expect(result.current.creaIntento).toBe(firstCreaIntento);
  });

  it('calcola la Proof-of-Work in modo asincrono in creaIntento e riattiva prima di inviare la richiesta al relay', async () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
    const inviaRichiestaContatto = vi.fn();
    const relay = { inviaRichiestaContatto } as unknown as RelayCommands;
    registraRelay(relay);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useRelazioni(), { wrapper });

    try {
      // When
      await result.current.creaIntento(BOB_ID);
      await result.current.riattiva(BOB_ID);

      // Then
      expect(inviaRichiestaContatto).toHaveBeenCalledTimes(2);
      const [firstTarget, firstNonce] = inviaRichiestaContatto.mock
        .calls[0] as [string, number];
      const [secondTarget, secondNonce] = inviaRichiestaContatto.mock
        .calls[1] as [string, number];
      expect(firstTarget).toBe(BOB_ID);
      expect(secondTarget).toBe(BOB_ID);
      expect(verifyContactRequestPow(ALICE_ID, BOB_ID, firstNonce)).toBe(true);
      expect(verifyContactRequestPow(ALICE_ID, BOB_ID, secondNonce)).toBe(true);
      expect(store.getState().relazioni.intenti[BOB_ID]).toBeUndefined();
    } finally {
      rimuoviRelay(relay);
    }
  });

  it('memorizza nicknameContestoGruppo in Redux quando creaIntento viene invocato da un gruppo e non lo imposta fuori dai gruppi', async () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
    const inviaRichiestaContatto = vi.fn();
    const relay = { inviaRichiestaContatto } as unknown as RelayCommands;
    registraRelay(relay);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useRelazioni(), { wrapper });

    try {
      // When: richiesta inviata da un gruppo con nicknameContestoGruppo
      await act(async () => {
        await result.current.creaIntento(BOB_ID, {
          nicknameContestoGruppo: '  Bob   Gruppo  ',
        });
      });

      // Then: invia al relay e registra l'intento con nicknameContestoGruppo normalizzato
      expect(inviaRichiestaContatto).toHaveBeenCalledTimes(1);
      expect(store.getState().relazioni.intenti[BOB_ID]).toEqual({
        tacitusId: BOB_ID,
        nicknameContestoGruppo: 'Bob Gruppo',
      });
    } finally {
      rimuoviRelay(relay);
    }
  });

  it('gestisce in sicurezza accettaRichiesta, rifiutaRichiesta, annullaIntento e rimuoviContatto quando il relay è assente senza lanciare eccezioni', () => {
    // Given: nessun relay registrato (offline)
    const store = createTestStore();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useRelazioni(), { wrapper });

    // When / Then: nessuna eccezione non catturata e feedback.errore valorizzato in italiano semplice
    let accepted = true;
    expect(() => {
      act(() => {
        accepted = result.current.accettaRichiesta(BOB_ID);
      });
    }).not.toThrow();
    expect(accepted).toBe(false);
    expect(store.getState().feedback.errore).toBe(
      'Connessione non ancora pronta. Attendi un istante e riprova.',
    );

    expect(() => {
      act(() => {
        result.current.rifiutaRichiesta(BOB_ID);
        result.current.annullaIntento(BOB_ID);
        result.current.rimuoviContatto(BOB_ID);
      });
    }).not.toThrow();
    expect(store.getState().feedback.errore).toBe(
      'Connessione non ancora pronta. Attendi un istante e riprova.',
    );
  });
});

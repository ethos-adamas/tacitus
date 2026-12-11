import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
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
});

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  gruppoSelezionato,
  messaggioGruppoRicevuto,
  relayConnesso,
} from '../../../application/store/eventi';
import {
  gruppoCreato,
  prontezzaGruppoCambiata,
} from '../../../application/store/gruppiSlice';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import {
  selectElencoGruppi,
  selectGruppoAttivo,
} from '../../../application/store/selectors';
import { createTestStore } from '../../../application/store/store';
import type { GroupId, Gruppo } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import GroupConversation from '../GroupConversation';

const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;

const renderGroupWithHistory = (count: number) => {
  const store = createTestStore();
  store.dispatch(
    identitaLocaleDisponibile({ nickname: 'bob', tacitusId: bobId }),
  );
  store.dispatch(relayConnesso());
  const messaggi: Gruppo['messaggi'] = Array.from(
    { length: count },
    (_, index) => ({
      id: `grp-${index}`,
      direzione: index % 2 === 0 ? 'inviato' : 'ricevuto',
      mittenteId: index % 2 === 0 ? bobId : aliceId,
      mittenteNickname: index % 2 === 0 ? 'bob' : 'alice',
      testo: `Messaggio di gruppo ${index}`,
      creatoIl: 1_700_000_000_000 + index * 1000,
    }),
  );
  const gruppo: Gruppo = {
    groupId,
    nome: 'Olivetti',
    creatoreId: aliceId,
    stato: 'attivo',
    epocaCorrente: 1,
    certificatoMembro: {
      creatoreNickname: 'alice',
      creatorePublicKey: 'pk-alice',
      epoca: 1,
      firma: 'sig',
    },
    membri: {
      [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
      [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
    },
    invitatiInAttesa: {},
    revoche: {},
    messaggi,
    bozza: '',
    nonLetti: 0,
  };
  store.dispatch(gruppoCreato(gruppo));
  store.dispatch(prontezzaGruppoCambiata({ groupId, pronto: true }));
  store.dispatch(gruppoSelezionato(groupId));

  return {
    store,
    ...render(
      <Provider store={store}>
        <GroupConversation />
      </Provider>,
    ),
  };
};

describe('GroupConversation render isolation', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('non ri-renderizza la cronologia del Gruppo né ricalcola i selector mentre si digita nel compositore', () => {
    // Given: un Gruppo attivo con 20 messaggi alternati in cronologia
    const timeSpy = vi.spyOn(Date.prototype, 'toLocaleTimeString');
    const { store } = renderGroupWithHistory(20);
    expect(timeSpy).toHaveBeenCalledTimes(20);

    const activeBefore = selectGruppoAttivo(store.getState());
    const listBefore = selectElencoGruppi(store.getState());
    timeSpy.mockClear();

    // When: l'utente digita 5 caratteri nel compositore
    const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
    for (const draft of ['c', 'ci', 'cia', 'ciao', 'ciao!']) {
      fireEvent.change(textarea, { target: { value: draft } });
    }

    // Then: la bozza si aggiorna nel compositore e in Redux, ma 0 messaggi vengono ri-renderizzati
    expect(textarea.value).toBe('ciao!');
    expect(store.getState().gruppi.perGruppo[groupId].bozza).toBe('ciao!');
    expect(timeSpy).toHaveBeenCalledTimes(0);
    expect(selectGruppoAttivo(store.getState())).toBe(activeBefore);
    expect(selectElencoGruppi(store.getState())).toBe(listBefore);
  });

  it('ri-renderizza soltanto il nuovo messaggio del Gruppo senza toccare quelli precedenti', () => {
    // Given: un Gruppo attivo con 20 messaggi alternati (l'ultimo è di alice)
    const timeSpy = vi.spyOn(Date.prototype, 'toLocaleTimeString');
    const { store } = renderGroupWithHistory(20);
    expect(timeSpy).toHaveBeenCalledTimes(20);
    timeSpy.mockClear();

    // When: arriva un nuovo messaggio di bob (mittente/direzione diversa dall'ultimo)
    act(() => {
      store.dispatch(
        messaggioGruppoRicevuto({
          groupId,
          messaggio: {
            id: 'grp-20',
            direzione: 'inviato',
            mittenteId: bobId,
            mittenteNickname: 'bob',
            testo: 'Nuovo messaggio di gruppo',
            creatoIl: 1_700_000_030_000,
          },
        }),
      );
    });

    // Then: soltanto il nuovo messaggio viene renderizzato
    expect(timeSpy).toHaveBeenCalledTimes(1);
  });
});

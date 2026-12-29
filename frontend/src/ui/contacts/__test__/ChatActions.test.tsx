import { gruppoCreato } from '../../../application/store/gruppiSlice';
import { outboxAccodata } from '../../../application/store/outboxSlice';
import { parseGroupId } from '../../../domain/gruppi';
import { chatFissataAlternata } from '../../../application/store/chatFissateSlice';
import { chiaveChatContatto } from '../../../domain/elencoChat';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { createTestStore } from '../../../application/store/store';
import { anteprimaImpostata } from '../../../application/store/preferenzeChatSlice';
import { bozzaAggiornata } from '../../../application/store/conversazioniSlice';
import {
  contattoAssociato,
  messaggioRicevuto,
} from '../../../application/store/eventi';
import { parseTacitusId } from '../../../domain/tacitusId';
import ConversationList from '../ConversationList';

const bob = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const carol = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
const renderList = () => {
  const store = createTestStore();
  store.dispatch(
    contattoAssociato({ tacitusId: bob, nickname: 'Bob', online: true }),
  );
  store.dispatch(
    contattoAssociato({ tacitusId: carol, nickname: 'Carol', online: true }),
  );
  store.dispatch(
    messaggioRicevuto({
      tacitusId: bob,
      messaggio: {
        id: 'b1',
        direzione: 'ricevuto',
        testo: 'Ciao Bob',
        creatoIl: new Date(2026, 1, 1, 17, 45).getTime(),
      },
    }),
  );
  store.dispatch(
    messaggioRicevuto({
      tacitusId: carol,
      messaggio: {
        id: 'c1',
        direzione: 'ricevuto',
        testo: '',
        creatoIl: 2000,
        file: {
          id: 'file-id',
          name: 'Piano.pdf',
          mimeType: 'application/pdf',
          size: 10,
        },
      },
    }),
  );
  render(
    <Provider store={store}>
      <ConversationList />
    </Provider>,
  );
  return store;
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('mostra ora, testo, bozza e allegati solo con anteprime attive', () => {
  // Given
  const store = renderList();
  expect(screen.queryByText('Ciao Bob')).toBeNull();
  expect(screen.queryByText(/Piano.pdf/)).toBeNull();
  expect(screen.queryByText('17:45')).toBeNull();

  // When
  act(() => {
    store.dispatch(anteprimaImpostata(true));
  });
  expect(screen.getByText('Ciao Bob')).toBeDefined();
  expect(screen.getByText('17:45')).toBeDefined();
  expect(screen.getByText(/Piano.pdf/)).toBeDefined();
  act(() => {
    store.dispatch(bozzaAggiornata({ tacitusId: bob, bozza: 'Da inviare' }));
  });

  // Then
  expect(screen.getByText(/Bozza.*Da inviare/)).toBeDefined();
  expect(screen.queryByText('Ciao Bob')).toBeNull();
  act(() => {
    store.dispatch(anteprimaImpostata(false));
  });
  expect(screen.queryByText(/Da inviare/)).toBeNull();
  expect(screen.queryByText(/Piano.pdf/)).toBeNull();
  expect(screen.queryByText('17:45')).toBeNull();
});

it('archivia e ripristina in un passaggio chat recenti e fissate senza aprirle', () => {
  // Given
  const store = renderList();
  act(() => {
    store.dispatch(chatFissataAlternata(chiaveChatContatto(bob)));
  });

  // When
  fireEvent.click(screen.getByRole('button', { name: 'Seleziona chat' }));
  fireEvent.click(screen.getByRole('button', { name: /Bob/ }));
  fireEvent.click(screen.getByRole('button', { name: /Carol/ }));
  expect(store.getState().conversazioni.idConversazioneAttiva).toBeUndefined();
  fireEvent.click(screen.getByRole('button', { name: 'Archivia selezionate' }));

  // Then
  expect(store.getState().chatArchiviate.chiavi).toEqual([
    chiaveChatContatto(bob),
    chiaveChatContatto(carol),
  ]);
  expect(store.getState().chatFissate.ordine).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: /Chat archiviate/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Seleziona chat' }));
  fireEvent.click(screen.getByRole('button', { name: /Bob/ }));
  fireEvent.click(screen.getByRole('button', { name: /Carol/ }));
  fireEvent.click(
    screen.getByRole('button', { name: "Rimuovi selezionate dall'archivio" }),
  );
  expect(store.getState().chatArchiviate.chiavi).toEqual([]);
});

it('silenzia le chat selezionate e rimuove il simbolo alla scadenza senza altre azioni', () => {
  // Given
  vi.useFakeTimers();
  const store = renderList();
  fireEvent.click(screen.getByRole('button', { name: 'Seleziona chat' }));
  fireEvent.click(screen.getByRole('button', { name: /Bob/ }));
  fireEvent.click(screen.getByRole('button', { name: /Carol/ }));

  // When
  fireEvent.click(screen.getByRole('button', { name: 'Silenzia selezionate' }));
  fireEvent.change(screen.getByLabelText('Notifiche chat selezionate'), {
    target: { value: '1h' },
  });

  // Then
  expect(store.getState().preferenzeChat.silenziaContatti).toEqual({
    [bob]: Date.now() + 3_600_000,
    [carol]: Date.now() + 3_600_000,
  });
  expect(screen.getAllByRole('button', { name: /silenziato/ })).toHaveLength(2);
  act(() => {
    vi.advanceTimersByTime(3_600_000);
  });
  expect(screen.queryAllByRole('button', { name: /silenziato/ })).toHaveLength(
    0,
  );
});

it('chiede conferma ed elimina la cronologia selezionata senza rimuovere i contatti né lasciare i gruppi', () => {
  // Given
  const store = renderList();
  const groupId = parseGroupId('6M6H1-AT5B9-4TP0J-V7BX4-V382PG');
  act(() => {
    store.dispatch(bozzaAggiornata({ tacitusId: bob, bozza: 'Da inviare' }));
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Studio',
        creatoreId: carol,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: 'Carol',
          creatorePublicKey: 'pk',
          epoca: 1,
          firma: 'sig',
        },
        membri: { [carol]: { tacitusId: carol, nickname: 'Carol', epoca: 1 } },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [
          {
            id: 'm1',
            testo: 'Ciao',
            direzione: 'ricevuto',
            creatoIl: 1000,
            mittenteId: carol,
            mittenteNickname: 'Carol',
          },
        ],
        bozza: 'Confermare',
        nonLetti: 1,
      }),
    );
  });
  const unselected = store.getState().conversazioni.perContatto[carol];
  fireEvent.click(screen.getByRole('button', { name: 'Seleziona chat' }));
  fireEvent.click(screen.getByRole('button', { name: /Bob/ }));
  fireEvent.click(screen.getByRole('button', { name: /Studio/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Elimina cronologie' }));
  expect(screen.getByRole('alertdialog').textContent).toContain('2 chat');
  fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
  expect(store.getState().conversazioni.perContatto[bob].messaggi).toHaveLength(
    1,
  );

  // When
  fireEvent.click(screen.getByRole('button', { name: 'Elimina cronologie' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Elimina da questo dispositivo' }),
  );

  // Then
  expect(store.getState().conversazioni.perContatto[bob]).toMatchObject({
    messaggi: [],
    bozza: '',
    nonLetti: 0,
  });
  expect(store.getState().relazioni.contatti[bob].nickname).toBe('Bob');
  expect(store.getState().conversazioni.perContatto[carol]).toEqual(unselected);
  expect(store.getState().gruppi.perGruppo[groupId]).toMatchObject({
    stato: 'attivo',
    messaggi: [],
    bozza: '',
    nonLetti: 0,
    membri: { [carol]: { nickname: 'Carol' } },
  });
});

it('preserva la cronologia se ci sono invii ancora in attesa', async () => {
  // Given
  const store = renderList();
  act(() => {
    store.dispatch(
      outboxAccodata({
        kind: 'contatto.messaggio',
        id: 'in-coda',
        testo: 'Messaggio',
        contattoId: bob,
        creatoIl: 1,
      }),
    );
  });
  fireEvent.click(screen.getByRole('button', { name: 'Seleziona chat' }));
  fireEvent.click(screen.getByRole('button', { name: /Bob/ }));

  // When
  fireEvent.click(screen.getByRole('button', { name: 'Elimina cronologie' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Elimina da questo dispositivo' }),
  );

  // Then
  expect((await screen.findByRole('alert')).textContent).toContain(
    'invii in attesa',
  );
  expect(store.getState().conversazioni.perContatto[bob].messaggi).toHaveLength(
    1,
  );
  expect(store.getState().outbox.items).toHaveLength(1);
});

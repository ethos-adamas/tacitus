import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { createTestStore } from '../../../application/store/store';
import {
  contattoBloccato,
  gruppoSelezionato,
  intentoDiContattoCreato,
  invitoGruppoRicevuto,
  membroGruppoOnlineRicevuto,
  messaggioGruppoRicevuto,
  richiestaContattoRicevuta,
} from '../../../application/store/eventi';
import { gruppoCreato } from '../../../application/store/gruppiSlice';
import { pannelloContattiAlternato } from '../../../application/store/navigazioneSlice';
import type { GroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { clearPendingContactLink } from '../../../infrastructure/contacts/contactLink';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import { contactField } from '../contactField';
import ConversationList from '../ConversationList';

const createMockRelay = (): RelayCommands => ({
  aggiungiContatto: vi.fn(),
  annullaIntento: vi.fn(),
  inviaRichiestaContatto: vi.fn(),
  annullaRichiestaContatto: vi.fn(),
  rispondiRichiestaContatto: vi.fn(),
  bloccaContatto: vi.fn(),
  rimuoviContatto: vi.fn(),
  sbloccaContatto: vi.fn(),
  sincronizzaRiconnessioni: vi.fn(),
  inviaHandshake: vi.fn(),
  inviaMessaggio: vi.fn(),
  uniscitiAlGruppo: vi.fn(),
  inviaInvitoGruppo: vi.fn(),
  annullaInvitoGruppo: vi.fn(),
  rispondiInvitoGruppo: vi.fn(),
  rimuoviMembroGruppo: vi.fn(),
  eliminaGruppo: vi.fn(),
  abbandonaGruppo: vi.fn(),
  inviaPairwiseGruppo: vi.fn(),
  inviaMessaggioGruppo: vi.fn(),
  iscriviPush: vi.fn(),
  disiscriviPush: vi.fn(),
});

describe('elenco delle Conversazioni', () => {
  afterEach(cleanup);

  it('mostra un Intento non ricambiato senza creare una Conversazione', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      intentoDiContattoCreato(parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC')),
    );

    // When
    render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );

    // Then
    expect(screen.getByText('Intento di contatto')).toBeDefined();
    expect(screen.queryByText('La Conversazione è vuota.')).toBeNull();
  });

  it('mostra le Identità bloccate in una sezione dedicata', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoBloccato(parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC')),
    );

    // When
    render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );

    // Then
    expect(screen.getByText('Identità bloccate')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Sblocca' })).toBeDefined();
  });

  it('mostra il pulsante Crea Gruppo, gli inviti ricevuti e i Gruppi con stato e non letti', () => {
    // Given
    const relay = createMockRelay();
    registraRelay(relay);
    const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const inviteGroupId = '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC' as GroupId;
    const activeGroupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;
    const store = createTestStore();
    store.dispatch(
      invitoGruppoRicevuto({
        groupId: inviteGroupId,
        nome: 'Invito Team',
        creatoreId: bobId,
        creatoreNickname: 'bob',
        creatorePublicKey: 'pk-bob',
        epoca: 1,
        firma: 'sig',
      }),
    );
    store.dispatch(
      gruppoCreato({
        groupId: activeGroupId,
        nome: 'Studio',
        creatoreId: aliceId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: 'alice',
          creatorePublicKey: 'pk-alice',
          epoca: 1,
          firma: 'sig-self',
        },
        membri: {
          [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
          [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch(
      membroGruppoOnlineRicevuto({
        groupId: activeGroupId,
        membro: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
      }),
    );
    store.dispatch(
      membroGruppoOnlineRicevuto({
        groupId: activeGroupId,
        membro: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
      }),
    );
    store.dispatch(
      messaggioGruppoRicevuto({
        groupId: activeGroupId,
        messaggio: {
          id: 'msg-1',
          mittenteId: bobId,
          mittenteNickname: 'bob',
          direzione: 'ricevuto',
          testo: 'ciao',
          creatoIl: 1000,
        },
      }),
    );

    try {
      // When
      const { container } = render(
        <Provider store={store}>
          <ConversationList />
        </Provider>,
      );

      // Then
      expect(screen.getByRole('button', { name: 'Crea Gruppo' })).toBeDefined();
      expect(screen.getByText('Invito Team')).toBeDefined();
      expect(screen.getByText('Invito da bob')).toBeDefined();

      const groupButton = screen.getByRole('button', { name: /Studio/ });
      expect(groupButton.textContent).toContain('2 online');
      expect(groupButton.querySelector('.unread')?.textContent).toBe('1');
      expect(
        groupButton.querySelector('.avatar')?.getAttribute('data-field'),
      ).toBe(String(contactField(activeGroupId)));
      expect(container.querySelector('.empty')).toBeNull();

      // When: seleziona Gruppo e rifiuta invito
      fireEvent.click(groupButton);
      fireEvent.click(screen.getByRole('button', { name: 'Rifiuta' }));

      // Then
      expect(store.getState().gruppi.idGruppoAttivo).toBe(activeGroupId);
      expect(store.getState().gruppi.perGruppo[activeGroupId].nonLetti).toBe(0);
      expect(relay.rispondiInvitoGruppo).toHaveBeenCalledWith(
        inviteGroupId,
        false,
      );

      // When: dispatch gruppoSelezionato(undefined)
      store.dispatch(gruppoSelezionato(undefined));
      expect(store.getState().gruppi.idGruppoAttivo).toBeUndefined();
    } finally {
      rimuoviRelay(relay);
    }
  });

  it('mostra badge e pulsante accessibile per Invito al Gruppo con sidebar ridotta ed espande al click', () => {
    // Given
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const inviteGroupId = '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC' as GroupId;
    const store = createTestStore();
    store.dispatch(
      invitoGruppoRicevuto({
        groupId: inviteGroupId,
        nome: 'Invito Team',
        creatoreId: bobId,
        creatoreNickname: 'bob',
        creatorePublicKey: 'pk-bob',
        epoca: 1,
        firma: 'sig',
      }),
    );
    store.dispatch(pannelloContattiAlternato());
    expect(store.getState().navigazione.contattiRidotti).toBe(true);

    // When
    render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );

    // Then
    const inviteButton = screen.getByRole('button', {
      name: 'Invito al Gruppo Invito Team da bob, espandi per rispondere',
    });
    expect(inviteButton.getAttribute('title')).toBe(
      'Invito al Gruppo Invito Team da bob, espandi per rispondere',
    );
    const badge = inviteButton.querySelector('.unread.invite-badge');
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe('!');
    expect(screen.queryByRole('button', { name: 'Accetta' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rifiuta' })).toBeNull();

    // When: clicca l'invito nella sidebar ridotta
    fireEvent.click(inviteButton);

    // Then: la sidebar si espande mostrando Accetta e Rifiuta
    expect(store.getState().navigazione.contattiRidotti).toBe(false);
    expect(screen.getByRole('button', { name: 'Accetta' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Rifiuta' })).toBeDefined();
  });

  it('mantiene la stessa icona SVG nel pulsante della sidebar durante riduzione ed espansione', () => {
    // Given
    const store = createTestStore();
    render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );
    const collapseButton = screen.getByRole('button', {
      name: 'Riduci Contatti',
    });
    const iconSvg = collapseButton.querySelector('svg');
    expect(iconSvg).not.toBeNull();
    expect(collapseButton.getAttribute('aria-expanded')).toBe('true');

    // When
    fireEvent.click(collapseButton);

    // Then
    const expandButton = screen.getByRole('button', {
      name: 'Espandi Contatti',
    });
    expect(expandButton.getAttribute('aria-expanded')).toBe('false');
    expect(expandButton.querySelector('svg')).toBe(iconSvg);
  });

  it('mostra una richiesta di contatto ricevuta e consente Accetta, Rifiuta e Blocca', () => {
    // Given
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const relay = createMockRelay();
    registraRelay(relay);
    const store = createTestStore();
    store.dispatch(
      richiestaContattoRicevuta({
        tacitusId: bobId,
        nickname: 'bob',
        creatoIl: 1_700_000_000,
      }),
    );

    try {
      // When
      render(
        <Provider store={store}>
          <ConversationList />
        </Provider>,
      );

      // Then
      expect(screen.getByText('bob')).toBeDefined();
      expect(screen.getByText('Richiesta di contatto')).toBeDefined();

      // When: clicca Accetta
      fireEvent.click(screen.getByRole('button', { name: 'Accetta' }));
      expect(relay.rispondiRichiestaContatto).toHaveBeenCalledWith(
        bobId,
        'accept',
      );

      // When: clicca Rifiuta
      fireEvent.click(screen.getByRole('button', { name: 'Rifiuta' }));
      expect(relay.rispondiRichiestaContatto).toHaveBeenCalledWith(
        bobId,
        'decline',
      );
      expect(
        store.getState().relazioni.richiesteRicevute[bobId],
      ).toBeUndefined();

      // Given: nuova richiesta da bloccare
      act(() => {
        store.dispatch(
          richiestaContattoRicevuta({
            tacitusId: bobId,
            nickname: 'bob',
            creatoIl: 1_700_000_001,
          }),
        );
      });

      // When: clicca Blocca
      fireEvent.click(screen.getByRole('button', { name: 'Blocca' }));

      // Then
      expect(relay.rispondiRichiestaContatto).toHaveBeenCalledWith(
        bobId,
        'block',
      );
      expect(store.getState().relazioni.blocchi[bobId]).toBeDefined();
    } finally {
      rimuoviRelay(relay);
    }
  });

  it('mostra badge ! per richiesta di contatto con sidebar ridotta e apre il dialog da #add=', () => {
    // Given
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    window.history.replaceState(null, '', `/#add=${bobId}`);
    const store = createTestStore();
    store.dispatch(
      richiestaContattoRicevuta({
        tacitusId: bobId,
        nickname: 'bob',
        creatoIl: 1_700_000_000,
      }),
    );
    store.dispatch(pannelloContattiAlternato());

    try {
      // When
      render(
        <Provider store={store}>
          <ConversationList />
        </Provider>,
      );

      // Then: il dialog Aggiungi Contatto si apre precompilato col deep link
      const input = screen.getByLabelText('Tacitus ID') as HTMLInputElement;
      expect(input.value).toBe(bobId);
      fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));

      // Then: la sidebar ridotta mostra il badge ! sulla richiesta
      const reqButton = screen.getByRole('button', {
        name: 'Richiesta di contatto da bob, espandi per rispondere',
      });
      expect(reqButton.querySelector('.unread.invite-badge')?.textContent).toBe(
        '!',
      );

      // When: clicca per espandere
      fireEvent.click(reqButton);

      // Then
      expect(store.getState().navigazione.contattiRidotti).toBe(false);
      expect(screen.getByRole('button', { name: 'Accetta' })).toBeDefined();
    } finally {
      clearPendingContactLink();
      window.history.replaceState(null, '', '/');
    }
  });
});

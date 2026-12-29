import { StrictMode } from 'react';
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
  offertaAlbumRicevuta,
  offertaFileRicevuta,
} from '../../../application/store/albumSlice';
import { chatArchiviataAlternata } from '../../../application/store/chatArchiviateSlice';
import { chatFissataAlternata } from '../../../application/store/chatFissateSlice';
import {
  partecipanteChiamataGruppoUscito,
  statoChiamataGruppoImpostato,
} from '../../../application/store/chiamateSlice';
import { conversazioneSelezionata } from '../../../application/store/conversazioniSlice';
import { dispositivoLocaleImpostato } from '../../../application/store/dispositiviSlice';
import {
  contattoAssociato,
  contattoBloccato,
  gruppoSelezionato,
  intentoDiContattoCreato,
  invitoGruppoRicevuto,
  membroGruppoOnlineRicevuto,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioRicevuto,
  relayConnesso,
  richiestaContattoRicevuta,
  sessioneSicuraStabilita,
} from '../../../application/store/eventi';
import { gruppoCreato } from '../../../application/store/gruppiSlice';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import {
  pannelloContattiAlternato,
  vistaArchivioImpostata,
} from '../../../application/store/navigazioneSlice';
import {
  contattoNicknameLocaleImpostato,
  intentoCreato,
} from '../../../application/store/relazioniSlice';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
} from '../../../domain/elencoChat';
import type { GroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { clearPendingContactLink } from '../../../infrastructure/contacts/contactLink';
import { ARCHIVE_ROW_COLLAPSED_KEY } from '../../../infrastructure/layout/archiveRowPreference';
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

  it('mostra una richiesta inviata con classe .contact-intent e code con title senza creare una conversazione', () => {
    // Given
    const targetId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const store = createTestStore();
    store.dispatch(intentoDiContattoCreato(targetId));

    // When
    const { container } = render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );

    // Then
    const intentRow = container.querySelector('.contact.contact-intent');
    expect(intentRow).not.toBeNull();
    expect(screen.getByText('Richiesta inviata')).toBeDefined();
    expect(screen.getByText('In attesa di risposta')).toBeDefined();
    expect(
      screen.getByRole('button', { name: 'Annulla richiesta' }),
    ).toBeDefined();
    const code = intentRow?.querySelector('code');
    expect(code?.textContent).toBe(targetId);
    expect(code?.getAttribute('title')).toBe(targetId);
    expect(
      intentRow?.querySelector('.avatar')?.getAttribute('data-field'),
    ).toBeNull();
    expect(screen.queryByText('La conversazione è vuota.')).toBeNull();
  });

  it('mostra il nickname di contesto gruppo su IntentRow solo per richieste originate da un gruppo e mantiene etichetta accessibile di annullamento', () => {
    // Given: una richiesta originata da un gruppo (con nicknameContestoGruppo) e una richiesta manuale (senza nickname)
    const groupTargetId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const manualTargetId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
    const relay = createMockRelay();
    registraRelay(relay);
    const store = createTestStore();
    store.dispatch(relayConnesso());
    store.dispatch(
      intentoCreato({
        tacitusId: groupTargetId,
        nicknameContestoGruppo: 'carol',
      }),
    );
    store.dispatch(intentoDiContattoCreato(manualTargetId));

    try {
      // When
      const { container } = render(
        <Provider store={store}>
          <ConversationList />
        </Provider>,
      );

      // Then: la riga da gruppo mostra avatar con iniziale + data-field, nickname, stato e pulsante dedicato
      const intentRows = container.querySelectorAll('.contact.contact-intent');
      expect(intentRows).toHaveLength(2);
      const groupRow = Array.from(intentRows).find(row =>
        row.textContent?.includes(groupTargetId),
      );
      const manualRow = Array.from(intentRows).find(row =>
        row.textContent?.includes(manualTargetId),
      );
      expect(groupRow).toBeDefined();
      expect(manualRow).toBeDefined();

      const groupAvatar = groupRow?.querySelector('.avatar');
      expect(groupAvatar?.textContent).toBe('C');
      expect(groupAvatar?.getAttribute('data-field')).toBe(
        String(contactField(groupTargetId)),
      );
      expect(groupRow?.querySelector('strong')?.textContent).toBe('carol');
      expect(groupRow?.querySelector('small')?.textContent).toBe(
        'Richiesta inviata · In attesa',
      );
      expect(groupRow?.querySelector('code')?.textContent).toBe(groupTargetId);
      expect(groupRow?.querySelector('code')?.getAttribute('title')).toBe(
        groupTargetId,
      );

      // Then: la riga manuale resta invariata senza esporre alcun nickname né data-field
      expect(
        manualRow?.querySelector('.avatar')?.getAttribute('data-field'),
      ).toBeNull();
      expect(manualRow?.querySelector('strong')?.textContent).toBe(
        'Richiesta inviata',
      );
      expect(manualRow?.querySelector('small')?.textContent).toBe(
        'In attesa di risposta',
      );

      // When: clicca annulla sulla riga da gruppo
      const cancelGroupBtn = screen.getByRole('button', {
        name: 'Annulla richiesta a carol',
      });
      expect(cancelGroupBtn.getAttribute('title')).toBe(
        'Annulla richiesta a carol',
      );
      fireEvent.click(cancelGroupBtn);

      // Then
      expect(relay.annullaRichiestaContatto).toHaveBeenCalledWith(
        groupTargetId,
      );
      expect(store.getState().relazioni.intenti[groupTargetId]).toBeUndefined();
    } finally {
      rimuoviRelay(relay);
    }
  });

  it('mostra le Identità bloccate in una sezione dedicata con riga adattiva e code con title', () => {
    // Given
    const targetId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const store = createTestStore();
    store.dispatch(contattoBloccato(targetId));

    // When
    const { container } = render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );

    // Then
    expect(screen.getByText('Identità bloccate')).toBeDefined();
    const blockedRow = container.querySelector('.contact.blocked-contact');
    expect(blockedRow).not.toBeNull();
    expect(blockedRow?.querySelector('.blocked-contact-info')).not.toBeNull();
    expect(
      blockedRow?.querySelector('.blocked-contact-actions'),
    ).not.toBeNull();
    expect(blockedRow?.querySelector('code')?.getAttribute('title')).toBe(
      targetId,
    );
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
      expect(screen.getByRole('button', { name: 'Crea gruppo' })).toBeDefined();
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
      name: 'Invito al gruppo Invito Team da bob, espandi per rispondere',
    });
    expect(inviteButton.getAttribute('title')).toBe(
      'Invito al gruppo Invito Team da bob, espandi per rispondere',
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
      name: 'Riduci contatti',
    });
    const iconSvg = collapseButton.querySelector('svg');
    expect(iconSvg).not.toBeNull();
    expect(collapseButton.getAttribute('aria-expanded')).toBe('true');

    // When
    fireEvent.click(collapseButton);

    // Then
    const expandButton = screen.getByRole('button', {
      name: 'Espandi contatti',
    });
    expect(expandButton.getAttribute('aria-expanded')).toBe('false');
    expect(expandButton.querySelector('svg')).toBe(iconSvg);
  });

  it('mostra una richiesta di contatto ricevuta e consente Accetta (con apertura chat), Rifiuta e Blocca con conferma', () => {
    // Given
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const relay = createMockRelay();
    registraRelay(relay);
    const store = createTestStore();
    store.dispatch(relayConnesso());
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

      // When: clicca Accetta due volte rapidamente prima della risposta del server -> invia una sola volta e poi apre la chat
      const acceptButton = screen.getByRole('button', {
        name: 'Accetta',
      }) as HTMLButtonElement;
      fireEvent.click(acceptButton);
      fireEvent.click(acceptButton);
      expect(acceptButton.disabled).toBe(true);
      expect(relay.rispondiRichiestaContatto).toHaveBeenCalledTimes(1);
      expect(relay.rispondiRichiestaContatto).toHaveBeenCalledWith(
        bobId,
        'accept',
      );
      act(() => {
        store.dispatch(
          contattoAssociato({
            tacitusId: bobId,
            nickname: 'bob',
            online: true,
          }),
        );
      });
      expect(store.getState().conversazioni.idConversazioneAttiva).toBe(bobId);

      // Given: nuova richiesta da rifiutare da un altro utente
      const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
      act(() => {
        store.dispatch(
          richiestaContattoRicevuta({
            tacitusId: carolId,
            nickname: 'carol',
            creatoIl: 1_700_000_001,
          }),
        );
      });

      // When: clicca Rifiuta
      fireEvent.click(screen.getByRole('button', { name: 'Rifiuta' }));
      expect(relay.rispondiRichiestaContatto).toHaveBeenCalledWith(
        carolId,
        'decline',
      );
      expect(
        store.getState().relazioni.richiesteRicevute[carolId],
      ).toBeUndefined();

      // Given: nuova richiesta da bloccare
      act(() => {
        store.dispatch(
          richiestaContattoRicevuta({
            tacitusId: carolId,
            nickname: 'carol',
            creatoIl: 1_700_000_002,
          }),
        );
      });

      // When: clicca Blocca -> apre conferma e blocca solo dopo conferma esplicita
      fireEvent.click(screen.getByRole('button', { name: 'Blocca' }));
      expect(store.getState().relazioni.blocchi[carolId]).toBeUndefined();
      fireEvent.click(
        screen.getByRole('button', { name: 'Blocca definitivamente' }),
      );

      // Then
      expect(relay.rispondiRichiestaContatto).toHaveBeenCalledWith(
        carolId,
        'block',
      );
      expect(store.getState().relazioni.blocchi[carolId]).toBeDefined();
    } finally {
      rimuoviRelay(relay);
    }
  });

  it('mostra badge ! per richiesta di contatto con sidebar ridotta e apre il dialog da #add=', async () => {
    // Given
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
    window.history.replaceState(null, '', `/#add=${carolId}`);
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

      // Then: il dialog Aggiungi contatto si apre precompilato col deep link
      const input = (await screen.findByLabelText(
        'Tacitus ID',
      )) as HTMLInputElement;
      expect(input.value).toBe(carolId);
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

  it('disabilita Accetta, Rifiuta e Annulla richiesta quando la connessione non è online', () => {
    // Given: connessione offline con richiesta in entrata e intento in uscita
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
    const store = createTestStore();
    store.dispatch(
      richiestaContattoRicevuta({
        tacitusId: bobId,
        nickname: 'bob',
        creatoIl: 1_700_000_000,
      }),
    );
    store.dispatch(intentoDiContattoCreato(carolId));

    // When
    render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );

    // Then
    expect(
      (screen.getByRole('button', { name: 'Accetta' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Rifiuta' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: 'Annulla richiesta',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('pre-verifica i deep link #add= per contatti bloccati, richieste già inviate, richieste già ricevute e link non validi', () => {
    // Given
    const blockedId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const intentId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
    const incomingId = parseTacitusId('4J4FZ-8R397-2RM8G-S59W2-S160ME');
    const store = createTestStore();
    store.dispatch(contattoBloccato(blockedId));
    store.dispatch(intentoDiContattoCreato(intentId));
    store.dispatch(
      richiestaContattoRicevuta({
        tacitusId: incomingId,
        nickname: 'dina',
        creatoIl: 1_700_000_000,
      }),
    );
    store.dispatch(pannelloContattiAlternato());

    try {
      render(
        <Provider store={store}>
          <ConversationList />
        </Provider>,
      );

      // When: apre #add= di un contatto bloccato
      act(() => {
        window.history.replaceState(null, '', `/#add=${blockedId}`);
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });

      // Then
      expect(store.getState().feedback.errore).toBe(
        'Hai bloccato questo contatto. Sbloccalo dall’elenco per aggiungerlo.',
      );
      expect(screen.queryByRole('dialog')).toBeNull();

      // When: apre #add= di un intento già inviato
      act(() => {
        window.history.replaceState(null, '', `/#add=${intentId}`);
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });

      // Then
      expect(store.getState().feedback.avviso).toBe(
        'Richiesta già inviata a questo contatto.',
      );
      expect(screen.queryByRole('dialog')).toBeNull();

      // When: apre #add= di una richiesta già ricevuta (mentre la sidebar è ridotta)
      act(() => {
        window.history.replaceState(null, '', `/#add=${incomingId}`);
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });

      // Then: espande la sidebar, mostra l'avviso e non apre AddContactDialog
      expect(store.getState().navigazione.contattiRidotti).toBe(false);
      expect(store.getState().feedback.avviso).toBe(
        'Hai già una richiesta da questo contatto.',
      );
      expect(screen.queryByRole('dialog')).toBeNull();

      // When: apre #add= malformato/non valido
      act(() => {
        window.history.replaceState(null, '', '/#add=non-valido-%');
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });

      // Then: mostra errore e ripulisce l'hash
      expect(store.getState().feedback.errore).toBe(
        'Link di contatto non valido.',
      );
      expect(window.location.hash).toBe('');
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      clearPendingContactLink();
      window.history.replaceState(null, '', '/');
    }
  });

  it('gestisce in StrictMode il deep link #add= verso una richiesta in ingresso uscendo dall’archivio, chiudendo la chat mobile e focalizzando la riga via rAF', () => {
    // Given: viewport mobile con chat attiva, vista archivio aperta, sidebar ridotta e richiesta in arrivo da Dina
    const origInnerWidth = Object.getOwnPropertyDescriptor(
      window,
      'innerWidth',
    );
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation(cb => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      });
    const cancelRafSpy = vi
      .spyOn(window, 'cancelAnimationFrame')
      .mockImplementation(() => undefined);
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 390,
    });

    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const dinaId = parseTacitusId('4J4FZ-8R397-2RM8G-S59W2-S160ME');
    const store = createTestStore();
    store.dispatch(relayConnesso());
    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'Bob', online: true }),
    );
    store.dispatch(
      chatArchiviataAlternata({
        chiave: chiaveChatContatto(bobId),
        aggiornatoIl: 1_000,
      }),
    );
    store.dispatch(vistaArchivioImpostata(true));
    store.dispatch(pannelloContattiAlternato());
    store.dispatch(conversazioneSelezionata(bobId));
    store.dispatch(
      richiestaContattoRicevuta({
        tacitusId: dinaId,
        nickname: 'dina',
        creatoIl: 1_700_000_000,
      }),
    );
    window.history.replaceState(null, '', `/#add=${dinaId}`);

    try {
      // When: monta sotto StrictMode
      render(
        <StrictMode>
          <Provider store={store}>
            <ConversationList />
          </Provider>
        </StrictMode>,
      );

      // Then: esce dall'archivio, espande la sidebar, chiude la chat mobile e mostra l'avviso breve
      expect(store.getState().navigazione.archivioAperto).toBe(false);
      expect(store.getState().navigazione.contattiRidotti).toBe(false);
      expect(
        store.getState().conversazioni.idConversazioneAttiva,
      ).toBeUndefined();
      expect(store.getState().feedback.avviso).toBe(
        'Hai già una richiesta da questo contatto.',
      );
      expect(rafCallbacks.length).toBeGreaterThan(0);

      // When: esegue il frame differito
      act(() => {
        const next = rafCallbacks.pop();
        next?.(16);
      });

      // Then: il focus è sul pulsante Accetta della riga di Dina
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Accetta' }),
      );
    } finally {
      rafSpy.mockRestore();
      cancelRafSpy.mockRestore();
      if (origInnerWidth) {
        Object.defineProperty(window, 'innerWidth', origInnerWidth);
      }
      clearPendingContactLink();
      window.history.replaceState(null, '', '/');
    }
  });

  it('non perde l’errore di link non valido montando ConversationList in StrictMode', () => {
    // Given
    const store = createTestStore();
    window.history.replaceState(null, '', '/#add=non-valido-%');

    try {
      // When
      render(
        <StrictMode>
          <Provider store={store}>
            <ConversationList />
          </Provider>
        </StrictMode>,
      );

      // Then
      expect(store.getState().feedback.errore).toBe(
        'Link di contatto non valido.',
      );
      expect(window.location.hash).toBe('');
    } finally {
      clearPendingContactLink();
      window.history.replaceState(null, '', '/');
    }
  });

  it('mostra pulsanti rapidi nello stato vuoto della sidebar e segnala File da accettare / Allegati da accettare sulle conversazioni', async () => {
    // Given: identità pronta con 0 chat
    const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
    );

    render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );

    // Then: nello stato vuoto sono presenti entrambi i pulsanti rapidi
    const shareButton = screen.getByRole('button', {
      name: 'Condividi il mio link',
    });
    expect(shareButton).toBeDefined();
    expect(
      screen.getAllByRole('button', { name: 'Aggiungi contatto' }).length,
    ).toBeGreaterThanOrEqual(2);

    // When: clicca Condividi il mio link
    fireEvent.click(shareButton);

    // Then: apre ShareIdentityDialog
    expect(
      await screen.findByRole('dialog', { name: 'Il tuo contatto Tacitus' }),
    ).toBeDefined();

    // When: arriva un contatto con offerta file pendente
    act(() => {
      store.dispatch(
        contattoAssociato({ tacitusId: bobId, nickname: 'Bob', online: true }),
      );
      store.dispatch(sessioneSicuraStabilita(bobId));
      store.dispatch(
        offertaFileRicevuta({
          tacitusId: bobId,
          id: 'file-1',
          name: 'report.pdf',
          size: 1024,
        }),
      );
    });

    // Then: mostra "File da accettare"
    expect(screen.getByText('File da accettare')).toBeDefined();

    // When: arriva anche un'offerta album contemporanea
    act(() => {
      store.dispatch(
        offertaAlbumRicevuta({ tacitusId: bobId, id: 'alb-2', count: 1 }),
      );
    });

    // Then: mostra "Allegati da accettare"
    expect(screen.getByText('Allegati da accettare')).toBeDefined();
  });

  it('avvolge il nome del gruppo in .group-row-title con icona silenziato, usa Online e non espone Principale offline', () => {
    // Given
    const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;
    const store = createTestStore();
    store.dispatch(dispositivoLocaleImpostato('device-secondary'));
    store.dispatch({ type: 'relay/connesso' });
    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'Bob', online: true }),
    );
    store.dispatch(sessioneSicuraStabilita(bobId));
    store.dispatch(
      offertaAlbumRicevuta({ tacitusId: bobId, id: 'alb-1', count: 2 }),
    );
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Nome di gruppo lunghissimo per testare troncamento',
        creatoreId: aliceId,
        stato: 'attivo',
        epocaCorrente: 1,
        silenziatoFinoA: 'sempre',
        certificatoMembro: {
          creatoreNickname: 'alice',
          creatorePublicKey: 'pk-alice',
          epoca: 1,
          firma: 'sig-self',
        },
        membri: {
          [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    // When
    render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );

    // Then
    const groupButton = screen.getByRole('button', {
      name: /Nome di gruppo lunghissimo/,
    });
    const titleSpan = groupButton.querySelector(
      '.group-row-name .group-row-title',
    );
    expect(titleSpan?.textContent).toBe(
      'Nome di gruppo lunghissimo per testare troncamento',
    );
    expect(
      groupButton.querySelector('.group-row-name .group-muted-icon'),
    ).not.toBeNull();
    expect(groupButton.textContent).toContain('Connessione…');
    expect(screen.queryByText('Principale offline')).toBeNull();
    expect(screen.queryByText('Connessione sicura…')).toBeNull();
    expect(screen.queryByText('Sessione sicura')).toBeNull();
    expect(screen.getByText('Online')).toBeDefined();
    expect(screen.getByText('Foto da accettare')).toBeDefined();
  });

  it('mostra il nome locale con icona rinominato e mantiene il nickname originale in title e aria-label', () => {
    // Given
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
    const inviteGroupId = '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC' as GroupId;
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'bob', online: true }),
    );
    store.dispatch(sessioneSicuraStabilita(bobId));
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: bobId,
        nicknameLocale: 'Roberto lavoro',
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: carolId,
        nickname: 'carol',
        online: true,
      }),
    );
    store.dispatch(sessioneSicuraStabilita(carolId));
    store.dispatch(
      invitoGruppoRicevuto({
        groupId: inviteGroupId,
        nome: 'Progetto',
        creatoreId: bobId,
        creatoreNickname: 'bob',
        creatorePublicKey: 'pk-bob',
        epoca: 1,
        firma: 'sig',
      }),
    );

    // When
    render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );

    // Then: il contatto rinominato mostra nome locale, avatar aggiornato, icona e originale in title/aria-label
    const renamedRow = screen.getByRole('button', {
      name: 'Roberto lavoro (originale: bob), Online',
    });
    expect(renamedRow.getAttribute('title')).toBe(
      'Roberto lavoro (originale: bob) · Online',
    );
    expect(renamedRow.querySelector('.avatar')?.textContent).toBe('R');
    expect(
      renamedRow.querySelector('.contact-name-row .contact-name-title')
        ?.textContent,
    ).toBe('Roberto lavoro');
    expect(
      renamedRow.querySelector('.contact-name-row .contact-renamed-icon'),
    ).not.toBeNull();

    // Then: il contatto non rinominato mantiene etichette identiche senza icona
    const plainRow = screen.getByRole('button', { name: 'carol, Online' });
    expect(plainRow.getAttribute('title')).toBe('carol · Online');
    expect(plainRow.querySelector('.contact-renamed-icon')).toBeNull();

    // Then: anche l’invito di gruppo dal contatto rinominato mostra il nome locale
    expect(screen.getByText('Invito da Roberto lavoro')).toBeDefined();
  });

  it('ordina contatti e gruppi insieme per messaggio più recente e porta in cima la chat quando riceve o invia un nuovo messaggio', () => {
    // Given
    const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
    const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;
    const store = createTestStore();

    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'Bob', online: true }),
    );
    store.dispatch(sessioneSicuraStabilita(bobId));
    store.dispatch(
      contattoAssociato({
        tacitusId: carolId,
        nickname: 'Carol',
        online: true,
      }),
    );
    store.dispatch(sessioneSicuraStabilita(carolId));
    store.dispatch(
      gruppoCreato({
        groupId,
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
          [bobId]: { tacitusId: bobId, nickname: 'Bob', epoca: 1 },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    store.dispatch(
      messaggioRicevuto({
        tacitusId: bobId,
        messaggio: {
          id: 'm-bob-1',
          direzione: 'ricevuto',
          testo: 'ciao bob',
          creatoIl: 1_000,
        },
      }),
    );
    store.dispatch(
      messaggioGruppoRicevuto({
        groupId,
        messaggio: {
          id: 'm-grp-1',
          mittenteId: bobId,
          mittenteNickname: 'Bob',
          direzione: 'ricevuto',
          testo: 'ciao gruppo',
          creatoIl: 2_000,
        },
      }),
    );
    store.dispatch(
      messaggioRicevuto({
        tacitusId: carolId,
        messaggio: {
          id: 'm-carol-1',
          direzione: 'ricevuto',
          testo: 'ciao carol',
          creatoIl: 3_000,
        },
      }),
    );

    // When
    const { container } = render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );

    const chatKeysInOrder = () =>
      Array.from(
        container.querySelectorAll<HTMLElement>('[data-chat-row]'),
      ).map(el => el.dataset.chatRow);

    // Then: Carol (3000) > Studio (2000) > Bob (1000)
    expect(chatKeysInOrder()).toEqual([
      chiaveChatContatto(carolId),
      chiaveChatGruppo(groupId),
      chiaveChatContatto(bobId),
    ]);

    // When: invia un messaggio più recente a Bob (4000)
    act(() => {
      store.dispatch(
        messaggioInviato({
          tacitusId: bobId,
          messaggio: {
            id: 'm-bob-2',
            direzione: 'inviato',
            testo: 'risposta a bob',
            creatoIl: 4_000,
          },
        }),
      );
    });

    // Then: Bob sale in cima
    expect(chatKeysInOrder()).toEqual([
      chiaveChatContatto(bobId),
      chiaveChatContatto(carolId),
      chiaveChatGruppo(groupId),
    ]);
  });

  it('permette di fissare, mantenere in alto rispetto ai nuovi messaggi, riordinare e rimuovere chat fissate da menu contestuale e drag', () => {
    // Given
    const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
    const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;
    const store = createTestStore();

    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'Bob', online: true }),
    );
    store.dispatch(sessioneSicuraStabilita(bobId));
    store.dispatch(
      contattoAssociato({
        tacitusId: carolId,
        nickname: 'Carol',
        online: true,
      }),
    );
    store.dispatch(sessioneSicuraStabilita(carolId));
    store.dispatch(
      gruppoCreato({
        groupId,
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
          [bobId]: { tacitusId: bobId, nickname: 'Bob', epoca: 1 },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    const { container } = render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );

    const chatKeysInOrder = () =>
      Array.from(
        container.querySelectorAll<HTMLElement>('[data-chat-row]'),
      ).map(el => el.dataset.chatRow);

    // When: tasto destro su Bob -> Fissa in alto
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Bob, Online' }), {
      clientX: 100,
      clientY: 120,
    });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Fissa in alto' }));

    // Then: Bob appare nella sezione Chat fissate con icona pin, aria-label e title aggiornati, senza maniglia drag (1 sola fissata)
    const pinnedList = screen.getByRole('list', { name: 'Chat fissate' });
    expect(pinnedList.className).toContain('has-recent');
    const pinnedBobButton = screen.getByRole('button', {
      name: 'Bob, Online, fissata',
    });
    expect(pinnedBobButton.getAttribute('title')).toBe(
      'Bob · Online · fissata',
    );
    expect(pinnedBobButton.querySelector('.chat-pin-icon')).not.toBeNull();
    expect(container.querySelector('.pinned-drag-handle')).toBeNull();

    // When: Carol (non fissata) riceve un messaggio molto più recente -> Bob resta comunque in cima
    act(() => {
      store.dispatch(
        messaggioRicevuto({
          tacitusId: carolId,
          messaggio: {
            id: 'm-carol-new',
            direzione: 'ricevuto',
            testo: 'nuovissimo',
            creatoIl: 9_999,
          },
        }),
      );
    });
    expect(chatKeysInOrder()[0]).toBe(chiaveChatContatto(bobId));
    expect(chatKeysInOrder()[1]).toBe(chiaveChatContatto(carolId));

    // When: tasto destro sul gruppo Studio -> Fissa in alto (ora 2 fissate: [Studio, Bob])
    fireEvent.contextMenu(screen.getByRole('button', { name: /Studio/ }), {
      clientX: 100,
      clientY: 200,
    });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Fissa in alto' }));

    // Then: entrambe fissate con maniglie di riordino
    expect(chatKeysInOrder()).toEqual([
      chiaveChatGruppo(groupId),
      chiaveChatContatto(bobId),
      chiaveChatContatto(carolId),
    ]);
    expect(container.querySelectorAll('.pinned-drag-handle')).toHaveLength(2);
    expect(
      screen.getByRole('button', { name: /Studio.*fissata/ }),
    ).toBeDefined();

    // When: menu contestuale su Studio -> Sposta giù
    fireEvent.contextMenu(
      screen.getByRole('button', { name: /Studio.*fissata/ }),
      { clientX: 100, clientY: 100 },
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sposta giù' }));

    // Then: Bob torna primo, Studio secondo
    expect(chatKeysInOrder()).toEqual([
      chiaveChatContatto(bobId),
      chiaveChatGruppo(groupId),
      chiaveChatContatto(carolId),
    ]);

    // When: riordino drag-and-drop tra chat fissate (Bob verso il basso)
    const pinnedItems = Array.from(
      container.querySelectorAll<HTMLElement>('.pinned-chat-item'),
    );
    pinnedItems.forEach((item, index) => {
      const top = index * 62;
      vi.spyOn(item, 'getBoundingClientRect').mockReturnValue({
        x: 0,
        y: top,
        top,
        left: 0,
        width: 300,
        height: 60,
        right: 300,
        bottom: top + 60,
        toJSON: () => ({}),
      });
    });
    fireEvent.pointerDown(pinnedItems[0], {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: 'mouse',
      clientY: 95,
    });
    fireEvent.pointerUp(window, {
      pointerId: 1,
      pointerType: 'mouse',
      clientY: 95,
    });

    // Then: Studio torna primo, Bob secondo
    expect(chatKeysInOrder()).toEqual([
      chiaveChatGruppo(groupId),
      chiaveChatContatto(bobId),
      chiaveChatContatto(carolId),
    ]);

    // When: menu contestuale su Bob -> Rimuovi dai fissati
    fireEvent.contextMenu(
      screen.getByRole('button', { name: 'Bob, Online, fissata' }),
      { clientX: 100, clientY: 160 },
    );
    fireEvent.click(
      screen.getByRole('menuitem', { name: 'Rimuovi dai fissati' }),
    );

    // Then: Bob torna tra i recenti e resta solo Studio fissata (nessuna maniglia drag)
    expect(screen.getByRole('button', { name: 'Bob, Online' })).toBeDefined();
    expect(container.querySelector('.pinned-drag-handle')).toBeNull();
  });

  it('seleziona la prima chat con pressione prolungata touch senza aprirla', () => {
    // Given
    vi.useFakeTimers();
    const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: carolId,
        nickname: 'Carol',
        online: true,
      }),
    );
    store.dispatch(sessioneSicuraStabilita(carolId));
    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'Bob', online: true }),
    );
    store.dispatch(sessioneSicuraStabilita(bobId));
    const initialActiveId =
      store.getState().conversazioni.idConversazioneAttiva;

    try {
      render(
        <Provider store={store}>
          <ConversationList />
        </Provider>,
      );

      const bobButton = screen.getByRole('button', { name: 'Bob, Online' });

      // When: touch hold per 450ms senza muovere il dito
      fireEvent.pointerDown(bobButton, {
        pointerId: 7,
        pointerType: 'touch',
        isPrimary: true,
        clientX: 80,
        clientY: 90,
      });
      act(() => {
        vi.advanceTimersByTime(460);
      });
      fireEvent.pointerUp(window, {
        pointerId: 7,
        pointerType: 'touch',
        clientX: 80,
        clientY: 90,
      });
      fireEvent.click(bobButton);

      // Then: il click sintetico non deseleziona la chat e non apre il menu
      expect(screen.queryByRole('menu')).toBeNull();
      expect(
        screen.getByRole('toolbar', { name: 'Azioni chat selezionate' }),
      ).toBeDefined();
      expect(bobButton.getAttribute('aria-pressed')).toBe('true');
      expect(
        screen
          .getByRole('button', { name: 'Carol, Online' })
          .getAttribute('aria-pressed'),
      ).toBe('false');
      expect(store.getState().conversazioni.idConversazioneAttiva).toBe(
        initialActiveId,
      );
      expect(store.getState().conversazioni.idConversazioneAttiva).not.toBe(
        bobId,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('non apre il menu contestuale quando si fa tasto destro durante un drag attivo e annulla il riordino', () => {
    // Given
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'Bob', online: true }),
    );
    store.dispatch(sessioneSicuraStabilita(bobId));
    store.dispatch(
      contattoAssociato({
        tacitusId: carolId,
        nickname: 'Carol',
        online: true,
      }),
    );
    store.dispatch(sessioneSicuraStabilita(carolId));
    store.dispatch(chatFissataAlternata(chiaveChatContatto(bobId)));
    store.dispatch(chatFissataAlternata(chiaveChatContatto(carolId)));

    const { container } = render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );

    const pinnedItems = Array.from(
      container.querySelectorAll<HTMLElement>('.pinned-chat-item'),
    );
    pinnedItems.forEach((item, index) => {
      const top = index * 62;
      vi.spyOn(item, 'getBoundingClientRect').mockReturnValue({
        x: 0,
        y: top,
        top,
        left: 0,
        width: 300,
        height: 60,
        right: 300,
        bottom: top + 60,
        toJSON: () => ({}),
      });
    });

    // When: avvia un drag su Carol e fa click destro mentre il drag è in corso
    const carolButton = screen.getByRole('button', {
      name: 'Carol, Online, fissata',
    });
    fireEvent.pointerDown(pinnedItems[0], {
      pointerId: 8,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 8,
      pointerType: 'mouse',
      clientY: 95,
    });
    fireEvent.contextMenu(carolButton, { clientX: 80, clientY: 95 });

    // Then: il menu contestuale NON si apre e il drag è stato annullato
    expect(screen.queryByRole('menu')).toBeNull();
    expect(
      screen
        .getByRole('list', { name: 'Chat fissate' })
        .getAttribute('data-reordering'),
    ).toBeNull();
  });

  it('mostra l’indicatore chiamata attiva (.group-call-active-icon) e il conteggio accessibile su GroupRow solo quando ci sono partecipanti', () => {
    // Given: un gruppo attivo senza chiamata in corso
    const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;
    const store = createTestStore();
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Sala Team',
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

    render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );

    const idleGroupButton = screen.getByRole('button', { name: /Sala Team/ });
    expect(idleGroupButton.querySelector('.group-call-active-icon')).toBeNull();
    expect(idleGroupButton.getAttribute('aria-label')).not.toContain(
      'chiamata attiva',
    );

    // When: due partecipanti entrano in chiamata di gruppo
    act(() => {
      store.dispatch(
        statoChiamataGruppoImpostato({
          groupId,
          participants: [
            { tacitusId: aliceId, video: false },
            { tacitusId: bobId, video: true },
          ],
        }),
      );
    });

    // Then: mostra l'icona chiamata attiva e aggiorna aria-label e title
    const liveGroupButton = screen.getByRole('button', {
      name: /Sala Team.*chiamata attiva \(2\)/,
    });
    expect(
      liveGroupButton.querySelector('.group-row-name .group-call-active-icon'),
    ).not.toBeNull();
    expect(liveGroupButton.getAttribute('title')).toContain(
      ', chiamata attiva (2)',
    );

    // When: i partecipanti escono dalla chiamata
    act(() => {
      store.dispatch(
        partecipanteChiamataGruppoUscito({ groupId, tacitusId: aliceId }),
      );
      store.dispatch(
        partecipanteChiamataGruppoUscito({ groupId, tacitusId: bobId }),
      );
    });

    // Then: l'indicatore scompare
    const endedGroupButton = screen.getByRole('button', { name: /Sala Team/ });
    expect(
      endedGroupButton.querySelector('.group-call-active-icon'),
    ).toBeNull();
    expect(endedGroupButton.getAttribute('aria-label')).not.toContain(
      'chiamata attiva',
    );
  });

  it('deduplica i dispositivi multipli dello stesso partecipante nel conteggio chiamata di gruppo su GroupRow', () => {
    // Given: un gruppo con chiamata in cui Alice partecipa con 2 dispositivi e Bob con 1 dispositivo
    const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;
    const store = createTestStore();
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Sala Multi',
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
      statoChiamataGruppoImpostato({
        groupId,
        participants: [
          { tacitusId: aliceId, deviceId: 'dev-1', video: false },
          { tacitusId: aliceId, deviceId: 'dev-2', video: true },
          { tacitusId: bobId, deviceId: 'dev-3', video: false },
        ],
      }),
    );

    // When
    render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );

    // Then: conta 2 partecipanti unici (non 3 dispositivi)
    expect(
      screen.getByRole('button', { name: /Sala Multi.*chiamata attiva \(2\)/ }),
    ).toBeDefined();
  });

  it('gestisce le Chat archiviate in stile Telegram (riga in cima, vista dedicata con checkbox, uscita automatica, riduzione desktop e pull-down mobile)', () => {
    // Given: Bob (con 2 messaggi non letti) e Carol come contatti attivi, localStorage stubbed e viewport desktop
    const storage = new Map<string, string>();
    const origLocalStorage = Object.getOwnPropertyDescriptor(
      globalThis,
      'localStorage',
    );
    const origInnerWidth = Object.getOwnPropertyDescriptor(
      window,
      'innerWidth',
    );
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    });
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1280,
    });

    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'Bob', online: true }),
    );
    store.dispatch(sessioneSicuraStabilita(bobId));
    store.dispatch(
      messaggioRicevuto({
        tacitusId: bobId,
        messaggio: {
          id: 'arch-m1',
          direzione: 'ricevuto',
          testo: 'uno',
          creatoIl: 1_000,
        },
      }),
    );
    store.dispatch(
      messaggioRicevuto({
        tacitusId: bobId,
        messaggio: {
          id: 'arch-m2',
          direzione: 'ricevuto',
          testo: 'due',
          creatoIl: 2_000,
        },
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: carolId,
        nickname: 'Carol',
        online: true,
      }),
    );
    store.dispatch(sessioneSicuraStabilita(carolId));

    try {
      const { container } = render(
        <Provider store={store}>
          <ConversationList />
        </Provider>,
      );

      // When: archivia Bob dal menu contestuale
      fireEvent.contextMenu(
        screen.getByRole('button', { name: 'Bob, Online, 2 non letti' }),
        { clientX: 80, clientY: 120 },
      );
      fireEvent.click(screen.getByRole('menuitem', { name: 'Archivia chat' }));

      // Then: Bob esce dall'elenco principale e compare ArchivedChatsRow in cima con anteprima e badge muted = 2
      expect(screen.queryByRole('button', { name: /Bob, Online/ })).toBeNull();
      const archiveRow = screen.getByRole('button', {
        name: /Chat archiviate, 1 chat: Bob, 2 non letti/,
      });
      expect(archiveRow.className).toContain('archived-chats-row');
      expect(
        archiveRow.querySelector('.archived-chats-preview')?.textContent,
      ).toBe('Bob');
      expect(archiveRow.querySelector('.unread.muted')?.textContent).toBe('2');

      // When: archivia anche Carol -> TUTTE le chat sono archiviate ma non mostra stato vuoto onboarding
      fireEvent.contextMenu(
        screen.getByRole('button', { name: 'Carol, Online' }),
        { clientX: 80, clientY: 180 },
      );
      fireEvent.click(screen.getByRole('menuitem', { name: 'Archivia chat' }));
      expect(container.querySelector('.empty')).toBeNull();

      // When: tasto destro su ArchivedChatsRow su desktop -> "Riduci in alto"
      fireEvent.contextMenu(
        screen.getByRole('button', { name: /Chat archiviate/ }),
        { clientX: 60, clientY: 80 },
      );
      fireEvent.click(screen.getByRole('menuitem', { name: 'Riduci in alto' }));

      // Then: passa a .archived-chats-strip e salva in localStorage
      const strip = container.querySelector('.archived-chats-strip');
      expect(strip).not.toBeNull();
      expect(storage.get(ARCHIVE_ROW_COLLAPSED_KEY)).toBe('true');

      // When: passa a viewport mobile (390px) con archivioRidotto=true -> nasconde strip e mostra .archived-pull-slot + sr-only button
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: 390,
      });
      fireEvent(window, new Event('resize'));
      expect(container.querySelector('.archived-chats-strip')).toBeNull();
      expect(container.querySelector('.archived-pull-slot')).not.toBeNull();
      expect(
        screen.getByRole('button', { name: 'Apri chat archiviate' }),
      ).toBeDefined();

      // When: trascina in basso sull'aside #conversation-list >= 56px -> rivela temporaneamente ArchivedChatsRow
      const aside = container.querySelector(
        '#conversation-list',
      ) as HTMLElement;
      Object.defineProperty(aside, 'scrollTop', {
        configurable: true,
        writable: true,
        value: 0,
      });
      fireEvent.touchStart(aside, { touches: [{ clientX: 100, clientY: 80 }] });
      fireEvent.touchMove(aside, { touches: [{ clientX: 100, clientY: 148 }] });
      expect(
        container.querySelector('.archived-pull-slot')?.textContent,
      ).toContain("Rilascia per mostrare l'archivio");
      fireEvent.touchEnd(aside);
      expect(container.querySelector('.archived-chats-row')).not.toBeNull();

      // When: clicca sulla riga Chat archiviate -> apre vista dedicata con checkbox e back
      fireEvent.click(screen.getByRole('button', { name: /Chat archiviate/ }));
      expect(
        screen.getByRole('heading', { name: 'Chat archiviate' }),
      ).toBeDefined();
      const autoUnarchiveCheckbox = screen.getByRole('checkbox', {
        name: "Rimuovi dall'archivio all'arrivo di un messaggio",
      });
      expect(autoUnarchiveCheckbox.getAttribute('aria-checked')).toBe('true');
      fireEvent.click(autoUnarchiveCheckbox);
      expect(store.getState().chatArchiviate.rimuoviAllArrivoMessaggio).toBe(
        false,
      );

      // When: rimuove Bob e Carol dall'archivio -> esce automaticamente alla vista Conversazioni
      fireEvent.contextMenu(
        screen.getByRole('button', { name: 'Bob, Online, 2 non letti' }),
        { clientX: 80, clientY: 140 },
      );
      fireEvent.click(
        screen.getByRole('menuitem', { name: "Rimuovi dall'archivio" }),
      );
      fireEvent.contextMenu(
        screen.getByRole('button', { name: 'Carol, Online' }),
        { clientX: 80, clientY: 140 },
      );
      fireEvent.click(
        screen.getByRole('menuitem', { name: "Rimuovi dall'archivio" }),
      );

      // Then: ritorna automaticamente a Conversazioni senza riga archivio
      expect(
        screen.getByRole('heading', { name: 'Conversazioni' }),
      ).toBeDefined();
      expect(store.getState().navigazione.archivioAperto).toBe(false);
      expect(
        screen.queryByRole('button', { name: /Chat archiviate/ }),
      ).toBeNull();
    } finally {
      if (origLocalStorage) {
        Object.defineProperty(globalThis, 'localStorage', origLocalStorage);
      } else {
        vi.unstubAllGlobals();
      }
      if (origInnerWidth) {
        Object.defineProperty(window, 'innerWidth', origInnerWidth);
      }
    }
  });
});

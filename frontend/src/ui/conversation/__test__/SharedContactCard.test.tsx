import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  contattoAssociato,
  invioContattoCondivisoRichiesto,
  richiestaContattoRicevuta,
} from '../../../application/store/eventi';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import { contattoNicknameLocaleImpostato } from '../../../application/store/relazioniSlice';
import { createTestStore } from '../../../application/store/store';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  parseContenutoMessaggio,
  serializeContenutoMessaggio,
} from '../../../infrastructure/messaging/contenutiMessaggio';
import { SharedContactCard, ShareContactPicker } from '../SharedContactCard';

const { accettaRichiestaMock, creaIntentoMock } = vi.hoisted(() => ({
  accettaRichiestaMock: vi.fn(() => true),
  creaIntentoMock: vi.fn(),
}));

vi.mock('../../../application/hooks/useRelazioni', () => ({
  useRelazioni: () => ({
    accettaRichiesta: accettaRichiestaMock,
    creaIntento: creaIntentoMock,
  }),
}));

const DANIELE_ID = parseTacitusId('0AAAAAAAAAAAAAAAAAAAAAAAAA');
const PIERO_ID = parseTacitusId('1BBBBBBBBBBBBBBBBBBBBBBBBB');

describe('SharedContactCard & chat.contact E2EE payload', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('serializza e valida il payload E2EE chat.contact', () => {
    // Given
    const raw = serializeContenutoMessaggio({
      type: 'chat.contact',
      tacitusId: PIERO_ID,
      nickname: 'piero',
    });

    // When
    const parsed = parseContenutoMessaggio(raw);

    // Then
    expect(parsed).toEqual({
      type: 'chat.contact',
      tacitusId: PIERO_ID,
      nickname: 'piero',
    });
  });

  it('permette al destinatario di inviare una richiesta di contatto a Piero cliccando Aggiungi contatto e mostra Il tuo contatto su se stessi', () => {
    // Given: Daniele è online e riceve da Maria la scheda contatto di Piero
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'daniele', tacitusId: DANIELE_ID }),
    );
    store.dispatch({ type: 'relay/connesso' });

    const { rerender } = render(
      <Provider store={store}>
        <SharedContactCard
          contatto={{ tacitusId: PIERO_ID, nickname: 'piero' }}
        />
      </Provider>,
    );

    // When: Daniele clicca Aggiungi contatto
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi contatto' }));

    // Then: parte la richiesta PoW verso Piero includendo il nickname per l'IntentRow
    expect(creaIntentoMock).toHaveBeenCalledWith(PIERO_ID, {
      nicknameContestoGruppo: 'piero',
    });

    // When: la scheda rappresenta la propria identità
    rerender(
      <Provider store={store}>
        <SharedContactCard
          contatto={{ tacitusId: DANIELE_ID, nickname: 'daniele' }}
        />
      </Provider>,
    );

    // Then: mostra "Il tuo contatto" e non "Il tuo profilo"
    expect(screen.getByText('Il tuo contatto')).toBeDefined();
    expect(screen.queryByText('Il tuo profilo')).toBeNull();
  });

  it('renderizza il Tacitus ID nella lista condivisione dentro un elemento <code>', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: PIERO_ID,
        nickname: 'piero',
        online: true,
        peerFeatures: ['reconnect_receipt'],
      }),
    );

    render(
      <Provider store={store}>
        <ShareContactPicker
          scope="contatto"
          targetId={DANIELE_ID}
          disabled={false}
        />
      </Provider>,
    );

    // When
    fireEvent.click(screen.getByRole('button', { name: 'Condividi contatto' }));

    // Then
    const codeElement = document.querySelector('code.contact-request-code');
    expect(codeElement?.textContent).toBe(PIERO_ID);
    expect(document.querySelector('small.contact-request-code')).toBeNull();
  });

  it('mostra il nome locale nel selettore di condivisione ma inoltra sempre il nickname originale canonico', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: PIERO_ID,
        nickname: 'piero',
        online: true,
        peerFeatures: ['reconnect_receipt'],
      }),
    );
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: PIERO_ID,
        nicknameLocale: 'Zio Piero',
      }),
    );
    const dispatchSpy = vi.spyOn(store, 'dispatch');

    render(
      <Provider store={store}>
        <ShareContactPicker
          scope="contatto"
          targetId={DANIELE_ID}
          disabled={false}
        />
      </Provider>,
    );

    // When: apre il picker e inoltra il contatto rinominato
    fireEvent.click(screen.getByRole('button', { name: 'Condividi contatto' }));

    // Then: mostra nome locale, icona e nickname originale nella rubrica
    expect(
      document.querySelector('.group-member-name strong')?.textContent,
    ).toBe('Zio Piero');
    expect(
      document.querySelector('.group-member-name .contact-renamed-icon'),
    ).not.toBeNull();
    expect(
      document.querySelector('.shared-contact-original')?.textContent,
    ).toBe('originale: piero');

    // When: clicca Inoltra
    fireEvent.click(screen.getByRole('button', { name: 'Inoltra Zio Piero' }));

    // Then: il payload inoltrato contiene il nickname originale 'piero' e mai il nicknameLocale
    expect(dispatchSpy).toHaveBeenCalledWith(
      invioContattoCondivisoRichiesto({
        tacitusId: DANIELE_ID,
        contatto: { tacitusId: PIERO_ID, nickname: 'piero' },
      }),
    );
  });

  it('mostra il nome locale e il riferimento originale nella scheda ricevuta per un contatto già in rubrica', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'daniele', tacitusId: DANIELE_ID }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: PIERO_ID,
        nickname: 'piero',
        online: true,
        peerFeatures: ['reconnect_receipt'],
      }),
    );
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: PIERO_ID,
        nicknameLocale: 'Zio Piero',
      }),
    );

    // When
    const { container } = render(
      <Provider store={store}>
        <SharedContactCard
          contatto={{ tacitusId: PIERO_ID, nickname: 'piero' }}
        />
      </Provider>,
    );

    // Then
    expect(container.querySelector('.avatar')?.textContent).toBe('Z');
    expect(
      container.querySelector('.contact-name-row .contact-name-title')
        ?.textContent,
    ).toBe('Zio Piero');
    expect(
      container.querySelector('.contact-name-row .contact-renamed-icon'),
    ).not.toBeNull();
    expect(
      container.querySelector('.shared-contact-original')?.textContent,
    ).toBe('originale: piero');
    expect(screen.getByRole('button', { name: 'Apri chat' })).toBeDefined();
  });

  it('supporta la modalità controllata con trigger={null} e renderizza 5+ contatti rinominati senza compressione in .group-member-list', () => {
    // Given: 6 contatti in rubrica, tutti con nickname locale personalizzato
    const store = createTestStore();
    const contacts = [
      {
        id: parseTacitusId('1BBBBBBBBBBBBBBBBBBBBBBBBB'),
        nickname: 'piero',
        local: 'Zio Piero',
      },
      {
        id: parseTacitusId('2CCCCCCCCCCCCCCCCCCCCCCCCC'),
        nickname: 'anna',
        local: 'Anna Studio',
      },
      {
        id: parseTacitusId('3DDDDDDDDDDDDDDDDDDDDDDDDD'),
        nickname: 'marco',
        local: 'Marco Ufficio',
      },
      {
        id: parseTacitusId('4EEEEEEEEEEEEEEEEEEEEEEEEE'),
        nickname: 'lucia',
        local: 'Lucia Casa',
      },
      {
        id: parseTacitusId('5FFFFFFFFFFFFFFFFFFFFFFFFF'),
        nickname: 'giulia',
        local: 'Giulia Progetto',
      },
      {
        id: parseTacitusId('6GGGGGGGGGGGGGGGGGGGGGGGGG'),
        nickname: 'matteo',
        local: 'Matteo Archivio',
      },
    ];
    for (const contact of contacts) {
      store.dispatch(
        contattoAssociato({
          tacitusId: contact.id,
          nickname: contact.nickname,
          online: true,
          peerFeatures: ['reconnect_receipt'],
        }),
      );
      store.dispatch(
        contattoNicknameLocaleImpostato({
          tacitusId: contact.id,
          nicknameLocale: contact.local,
        }),
      );
    }
    const onOpenChange = vi.fn();
    const dispatchSpy = vi.spyOn(store, 'dispatch');

    // When: montato chiuso con trigger={null}
    const { rerender } = render(
      <Provider store={store}>
        <ShareContactPicker
          scope="contatto"
          targetId={DANIELE_ID}
          disabled={false}
          open={false}
          onOpenChange={onOpenChange}
          trigger={null}
        />
      </Provider>,
    );

    // Then: nessun trigger di default e nessuna modale aperta
    expect(
      screen.queryByRole('button', { name: 'Condividi contatto' }),
    ).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();

    // When: il chiamante apre la modale controllata
    rerender(
      <Provider store={store}>
        <ShareContactPicker
          scope="contatto"
          targetId={DANIELE_ID}
          disabled={false}
          open
          onOpenChange={onOpenChange}
          trigger={null}
        />
      </Provider>,
    );

    // Then: la modale mostra tutti e 6 i contatti rinominati come righe .group-member-row dentro .group-member-list
    expect(screen.getByRole('dialog')).toBeDefined();
    const list = document.querySelector('.group-member-list');
    expect(list).not.toBeNull();
    const rows = Array.from(list!.querySelectorAll('.group-member-row'));
    expect(rows).toHaveLength(6);
    for (const contact of contacts) {
      expect(
        screen.getByRole('button', { name: `Inoltra ${contact.local}` }),
      ).toBeDefined();
      expect(screen.getByText(`originale: ${contact.nickname}`)).toBeDefined();
    }

    // When: inoltra un contatto
    fireEvent.click(
      screen.getByRole('button', { name: 'Inoltra Giulia Progetto' }),
    );

    // Then: invia il nickname canonico e notifica onOpenChange(false)
    expect(dispatchSpy).toHaveBeenCalledWith(
      invioContattoCondivisoRichiesto({
        tacitusId: DANIELE_ID,
        contatto: {
          tacitusId: contacts[4].id,
          nickname: 'giulia',
        },
      }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('chiude la modale quando disabled diventa true e inoltra onCloseAutoFocus', async () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: PIERO_ID,
        nickname: 'piero',
        online: true,
        peerFeatures: ['reconnect_receipt'],
      }),
    );
    const onCloseAutoFocus = vi.fn((event: Event) => event.preventDefault());
    const { rerender } = render(
      <Provider store={store}>
        <ShareContactPicker
          scope="contatto"
          targetId={DANIELE_ID}
          disabled={false}
          open
          onOpenChange={vi.fn()}
          onCloseAutoFocus={onCloseAutoFocus}
          trigger={null}
        />
      </Provider>,
    );
    expect(screen.getByRole('dialog')).toBeDefined();

    // When: disabled diventa true mentre open è ancora true
    rerender(
      <Provider store={store}>
        <ShareContactPicker
          scope="contatto"
          targetId={DANIELE_ID}
          disabled
          open
          onOpenChange={vi.fn()}
          onCloseAutoFocus={onCloseAutoFocus}
          trigger={null}
        />
      </Provider>,
    );

    // Then: la modale si chiude e invoca onCloseAutoFocus
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(onCloseAutoFocus).toHaveBeenCalledTimes(1));
  });

  it('mostra Accetta richiesta con guardia anti doppio-clic e mostra Invio… mentre invia una nuova richiesta', async () => {
    // Given: richiesta in ingresso da Piero
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'daniele', tacitusId: DANIELE_ID }),
    );
    store.dispatch({ type: 'relay/connesso' });
    store.dispatch(
      richiestaContattoRicevuta({
        tacitusId: PIERO_ID,
        nickname: 'piero',
        creatoIl: 1_700_000_000,
      }),
    );

    render(
      <Provider store={store}>
        <SharedContactCard
          contatto={{ tacitusId: PIERO_ID, nickname: 'piero' }}
        />
      </Provider>,
    );

    // When: clicca Accetta richiesta due volte rapidamente
    const acceptButton = screen.getByRole('button', {
      name: 'Accetta richiesta',
    }) as HTMLButtonElement;
    fireEvent.click(acceptButton);
    fireEvent.click(acceptButton);

    // Then: invoca accettaRichiesta una sola volta e disabilita il pulsante
    expect(acceptButton.disabled).toBe(true);
    expect(accettaRichiestaMock).toHaveBeenCalledTimes(1);
    expect(accettaRichiestaMock).toHaveBeenCalledWith(PIERO_ID);
    expect(creaIntentoMock).not.toHaveBeenCalled();
    expect(store.getState().feedback.avviso).toBe(
      'Richiesta di piero accettata.',
    );

    // Given: contatto senza richiesta pendente e invio PoW pendente
    cleanup();
    let resolveAdd!: () => void;
    creaIntentoMock.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          resolveAdd = resolve;
        }),
    );
    const freshStore = createTestStore();
    freshStore.dispatch(
      identitaLocaleDisponibile({ nickname: 'daniele', tacitusId: DANIELE_ID }),
    );
    freshStore.dispatch({ type: 'relay/connesso' });

    render(
      <Provider store={freshStore}>
        <SharedContactCard
          contatto={{ tacitusId: PIERO_ID, nickname: 'piero' }}
        />
      </Provider>,
    );

    // When: clicca Aggiungi contatto
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi contatto' }));

    // Then: il pulsante mostra Invio… ed è disabilitato fino al completamento
    const busyButton = (await screen.findByRole('button', {
      name: 'Invio…',
    })) as HTMLButtonElement;
    expect(busyButton.disabled).toBe(true);
    expect(creaIntentoMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveAdd();
      await Promise.resolve();
    });
    expect(freshStore.getState().feedback.avviso).toBe(
      'Richiesta di contatto inviata a piero.',
    );
  });
});

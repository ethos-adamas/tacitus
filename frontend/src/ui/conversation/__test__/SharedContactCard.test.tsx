import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  contattoAssociato,
  invioContattoCondivisoRichiesto,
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

const creaIntentoMock = vi.fn();

vi.mock('../../../application/hooks/useRelazioni', () => ({
  useRelazioni: () => ({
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

    // Then: parte la richiesta PoW verso Piero
    expect(creaIntentoMock).toHaveBeenCalledWith(PIERO_ID);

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
});

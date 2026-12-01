import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import { createTestStore } from '../../../application/store/store';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  parseContenutoMessaggio,
  serializeContenutoMessaggio,
} from '../../../infrastructure/messaging/contenutiMessaggio';
import { SharedContactCard } from '../SharedContactCard';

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

  it('permette al destinatario di inviare una richiesta di contatto a Piero cliccando Aggiungi Contatto', () => {
    // Given: Daniele è online e riceve da Maria la scheda contatto di Piero
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'daniele', tacitusId: DANIELE_ID }),
    );
    store.dispatch({ type: 'relay/connesso' });

    render(
      <Provider store={store}>
        <SharedContactCard
          contatto={{ tacitusId: PIERO_ID, nickname: 'piero' }}
        />
      </Provider>,
    );

    // When: Daniele clicca Aggiungi Contatto
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi Contatto' }));

    // Then: parte la richiesta PoW verso Piero
    expect(creaIntentoMock).toHaveBeenCalledWith(PIERO_ID);
  });
});

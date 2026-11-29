import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { conversazioneSelezionata } from '../../../application/store/conversazioniSlice';
import {
  contattoAssociato,
  presenzaContattoCambiata,
  relayConnesso,
  relayDisconnesso,
  sessioneSicuraStabilita,
} from '../../../application/store/eventi';
import { createTestStore } from '../../../application/store/store';
import { parseTacitusId } from '../../../domain/tacitusId';
import Conversation from '../Conversation';

const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

const renderConversation = (options: {
  relayOnline: boolean;
  contactOnline: boolean;
  offlineCapable: boolean;
  ready: boolean;
}) => {
  const store = createTestStore();
  if (options.relayOnline) {
    store.dispatch(relayConnesso());
  } else {
    store.dispatch(relayDisconnesso());
  }
  store.dispatch(
    contattoAssociato({
      tacitusId: bobId,
      nickname: 'bob',
      online: true,
      peerFeatures: options.offlineCapable
        ? ['reconnect_receipt', 'groups', 'offline_delivery']
        : ['reconnect_receipt'],
    }),
  );
  if (options.ready) {
    store.dispatch(sessioneSicuraStabilita(bobId));
  }
  if (!options.contactOnline) {
    store.dispatch(
      presenzaContattoCambiata({
        tacitusId: bobId,
        online: false,
        offlineCapable: options.offlineCapable,
      }),
    );
  }
  store.dispatch(conversazioneSelezionata(bobId));
  return {
    store,
    ...render(
      <Provider store={store}>
        <Conversation />
      </Provider>,
    ),
  };
};

describe('Conversation offline UX', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('abilita il compositore testuale con placeholder offline e disabilita il bottone foto per un Contatto offlineCapable offline', () => {
    // Given / When
    const { store } = renderConversation({
      relayOnline: true,
      contactOnline: false,
      offlineCapable: true,
      ready: true,
    });

    // Then
    expect(screen.getByText('Offline')).toBeDefined();
    const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
    expect(textarea.placeholder).toContain(
      'verrà consegnato quando torna online',
    );
    const photoButton = screen.getByRole('button', {
      name: 'Aggiungi foto',
    }) as HTMLButtonElement;
    expect(photoButton.disabled).toBe(true);
    expect(photoButton.title).toContain('online');

    // When: digita nel compositore abilitato
    fireEvent.change(textarea, { target: { value: 'ciao offline' } });
    expect(store.getState().conversazioni.perContatto[bobId].bozza).toBe(
      'ciao offline',
    );

    // When: incolla un'immagine mentre il Contatto è offline -> ignorata senza errore né anteprima
    fireEvent.paste(textarea, {
      clipboardData: {
        files: [new File(['webp'], 'foto.webp', { type: 'image/webp' })],
        items: [],
      },
    });
    expect(store.getState().album.anteprime[bobId]).toBeUndefined();
    expect(store.getState().feedback.errore).toBeUndefined();
  });

  it('mantiene disabilitato il compositore per un peer 1.4.0 offline e quando il relay non è online', () => {
    // Given / When: peer 1.4.0 offline
    renderConversation({
      relayOnline: true,
      contactOnline: false,
      offlineCapable: false,
      ready: false,
    });

    // Then
    const legacyTextarea = screen.getByLabelText(
      'Messaggio',
    ) as HTMLTextAreaElement;
    expect(legacyTextarea.disabled).toBe(true);
    expect(legacyTextarea.placeholder).toBe('Il Contatto deve essere online');

    cleanup();

    // Given / When: peer 2.0.0 con sessione ripristinata ma relay offline
    renderConversation({
      relayOnline: false,
      contactOnline: false,
      offlineCapable: true,
      ready: true,
    });

    // Then
    const disconnectedTextarea = screen.getByLabelText(
      'Messaggio',
    ) as HTMLTextAreaElement;
    expect(disconnectedTextarea.disabled).toBe(true);
  });
});

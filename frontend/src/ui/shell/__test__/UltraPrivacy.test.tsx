import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { createTestStore } from '../../../application/store/store';
import {
  ultraPrivacyImpostata,
  anteprimaImpostata,
} from '../../../application/store/preferenzeChatSlice';
import {
  contattoAssociato,
  messaggioRicevuto,
  statoApplicazioneBloccato,
} from '../../../application/store/eventi';
import { parseTacitusId } from '../../../domain/tacitusId';
import ConversationList from '../../contacts/ConversationList';
import { UltraPrivacy } from '../UltraPrivacy';

const bob = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
afterEach(cleanup);

it('lascia visibili i contatti, rivela una bolla per volta e la ricopre al cambio finestra e al blocco', async () => {
  // Given
  const store = createTestStore();
  store.dispatch(
    contattoAssociato({ tacitusId: bob, nickname: 'Bob', online: true }),
  );
  store.dispatch(
    messaggioRicevuto({
      tacitusId: bob,
      messaggio: {
        direzione: 'ricevuto',
        id: 'b1',
        creatoIl: 1000,
        testo: 'Testo riservato',
      },
    }),
  );
  store.dispatch(anteprimaImpostata(true));
  const open = vi.fn();
  const { container } = render(
    <Provider store={store}>
      <UltraPrivacy />
      <ConversationList />
      <div className="messages">
        <article className="message incoming" data-message-id="a" data-private>
          <div className="message-content">
            <button onClick={open}>Messaggio A</button>
          </div>
        </article>
        <article className="message outgoing" data-message-id="b" data-private>
          <div className="message-content">Messaggio B</div>
        </article>
      </div>
    </Provider>,
  );
  const contact = screen.getByRole('button', { name: /Bob/ });
  const [first, second] = container.querySelectorAll('article');
  expect(screen.getByText('Testo riservato')).toBeDefined();
  expect(contact.title).toContain('Bob');

  // When
  act(() => {
    store.dispatch(ultraPrivacyImpostata(true));
  });
  expect(contact.title).toContain('Bob');
  expect(screen.getByRole('button', { name: /Bob/ })).toBe(contact);
  expect(screen.getByText('Testo riservato')).toBeDefined();
  fireEvent.click(contact);
  expect(store.getState().conversazioni.idConversazioneAttiva).toBe(bob);
  expect(first.tabIndex).toBe(0);
  fireEvent.pointerOver(first, { pointerType: 'mouse' });
  expect(first.hasAttribute('data-revealed')).toBe(false);
  fireEvent.click(screen.getByText('Messaggio A'));
  expect(contact.title).toContain('Bob');
  expect(open).not.toHaveBeenCalled();
  expect(first.hasAttribute('data-revealed')).toBe(true);
  fireEvent.click(screen.getByText('Messaggio A'));
  expect(open).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(second, { key: 'Enter' });
  expect(second.hasAttribute('data-revealed')).toBe(true);
  expect(first.hasAttribute('data-revealed')).toBe(false);
  fireEvent.blur(window);

  // Then
  expect(second.hasAttribute('data-revealed')).toBe(false);
  fireEvent.click(second);
  act(() => {
    store.dispatch(statoApplicazioneBloccato());
  });
  await waitFor(() => expect(second.hasAttribute('data-revealed')).toBe(false));
  expect(second.hasAttribute('tabindex')).toBe(false);
});

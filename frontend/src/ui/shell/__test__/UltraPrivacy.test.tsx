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

it('nasconde nome e anteprima, rivela un elemento per volta e ricopre al cambio finestra e al blocco', async () => {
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
      <article data-private>
        <button onClick={open}>Messaggio A</button>
      </article>
      <article data-private>Messaggio B</article>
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
  expect(contact.title).toBe('');
  expect(screen.queryByRole('button', { name: /Bob/ })).toBeNull();
  expect(first.tabIndex).toBe(0);
  fireEvent.pointerOver(contact, { pointerType: 'mouse' });
  expect(contact.title).toContain('Bob');
  expect(first.hasAttribute('data-revealed')).toBe(false);
  fireEvent.pointerOut(contact, { pointerType: 'mouse' });
  expect(contact.title).toBe('');
  fireEvent.click(contact);
  expect(contact.title).toContain('Bob');
  expect(store.getState().conversazioni.idConversazioneAttiva).toBeUndefined();
  fireEvent.click(screen.getByText('Messaggio A'));
  expect(contact.title).toBe('');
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

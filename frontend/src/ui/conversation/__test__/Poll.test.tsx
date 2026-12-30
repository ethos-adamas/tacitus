import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, expect, it, vi } from 'vitest';
import { createTestStore } from '../../../application/store/store';
import { parseGroupId, type MessaggioGruppo } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  sondaggioRichiesto,
  votoRichiesto,
} from '../../../application/store/modifiche';
import { PollDialog } from '../PollDialog';
import { PollBubble } from '../PollBubble';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const groupId = parseGroupId('6L6HB-AT5B9-4T0AJ-V7BY4-V38CPG');
const ownId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const bob = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');

it('richiede almeno due scelte distinte e invia il sondaggio al Gruppo', () => {
  // Given
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  const store = createTestStore();
  const dispatch = vi.spyOn(store, 'dispatch');
  const onOpenChange = vi.fn();
  render(
    <Provider store={store}>
      <PollDialog groupId={groupId} open onOpenChange={onOpenChange} />
    </Provider>,
  );

  // When
  fireEvent.change(screen.getByLabelText('Domanda'), {
    target: { value: 'Quando?' },
  });
  fireEvent.change(screen.getByLabelText('Opzione 1'), {
    target: { value: 'Oggi' },
  });
  fireEvent.change(screen.getByLabelText('Opzione 2'), {
    target: { value: ' oggi ' },
  });
  const button = screen.getByRole('button', {
    name: 'Invia sondaggio',
  }) as HTMLButtonElement;
  const disabledForDuplicate = button.disabled;
  fireEvent.change(screen.getByLabelText('Opzione 2'), {
    target: { value: 'Domani' },
  });
  fireEvent.click(button);

  // Then
  expect(disabledForDuplicate).toBe(true);
  expect(dispatch).toHaveBeenCalledWith(
    sondaggioRichiesto({
      groupId,
      question: 'Quando?',
      options: ['Oggi', 'Domani'],
    }),
  );
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('mostra conteggi e scelta propria, consente di cambiarla e disabilita il voto in sola lettura', () => {
  // Given
  const store = createTestStore();
  const dispatch = vi.spyOn(store, 'dispatch');
  const message: MessaggioGruppo = {
    id: 'm',
    testo: 'Quando?',
    creatoIl: 5,
    mittenteId: bob,
    mittenteNickname: 'bob',
    direzione: 'ricevuto',
    sondaggio: {
      opzioni: ['Ora', 'Mai'],
      voti: {
        [ownId]: { scelta: 1, votatoIl: 15 },
        [bob]: { scelta: 1, votatoIl: 17 },
      },
    },
  };
  const view = (disabled: boolean) => (
    <Provider store={store}>
      <PollBubble
        groupId={groupId}
        message={message}
        ownId={ownId}
        disabled={disabled}
      />
    </Provider>
  );
  const { rerender } = render(view(false));

  // When
  const choice = screen.getByRole('button', { name: /Mai/, pressed: true });
  fireEvent.click(screen.getByRole('button', { name: /Ora/ }));
  rerender(view(true));
  fireEvent.click(screen.getByRole('button', { name: /Ora/ }));

  // Then
  expect(choice.textContent).toContain('2');
  expect(screen.getByText('2 voti')).toBeDefined();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    votoRichiesto({ groupId, messageId: 'm', scelta: 0 }),
  );
});

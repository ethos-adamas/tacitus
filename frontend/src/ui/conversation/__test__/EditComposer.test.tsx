import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, expect, it } from 'vitest';
import { createTestStore } from '../../../application/store/store';
import { messaggioSalvatoAggiunto } from '../../../application/store/messaggiSalvatiSlice';
import { useMessageEdit } from '../useMessageEdit';
import { EditComposer } from '../EditComposer';

afterEach(cleanup);

const Editor = () => {
  const edit = useMessageEdit({ scope: 'salvati' }, false);
  return edit.current ? (
    <EditComposer edit={edit.current} theme="light" disabled={false} />
  ) : (
    <textarea aria-label="Bozza" onKeyDown={edit.onKeyDown} />
  );
};

it('Freccia su precompila l’ultimo testo proprio, Esc annulla e Invio modifica senza duplicare', () => {
  // Given
  const store = createTestStore(undefined, { clock: () => 55 });
  const base = {
    direzione: 'inviato' as const,
    id: 'm',
    testo: 'Oggi',
    creatoIl: 5,
  };
  store.dispatch(messaggioSalvatoAggiunto(base));
  store.dispatch(
    messaggioSalvatoAggiunto({
      ...base,
      id: 'p',
      album: { id: 'a', count: 1 },
    }),
  );
  render(
    <Provider store={store}>
      <Editor />
    </Provider>,
  );

  // When
  fireEvent.keyDown(screen.getByLabelText('Bozza'), { key: 'ArrowUp' });
  const first = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  const initial = first.value;
  fireEvent.change(first, { target: { value: 'Prima' } });
  fireEvent.keyDown(first, { key: 'Escape' });
  const afterCancel = store.getState().messaggiSalvati.dati.messaggi[0];
  fireEvent.keyDown(screen.getByLabelText('Bozza'), { key: 'ArrowUp' });
  const second = screen.getByLabelText('Messaggio');
  fireEvent.change(second, { target: { value: 'Domani' } });
  fireEvent.keyDown(second, { key: 'Enter' });

  // Then
  expect(initial).toBe('Oggi');
  expect(afterCancel).toEqual(base);
  const messages = store.getState().messaggiSalvati.dati.messaggi;
  expect(messages).toHaveLength(2);
  expect(messages[0]).toEqual({ ...base, testo: 'Domani', modificatoIl: 55 });
  expect(screen.queryByLabelText('Salva modifica')).toBeNull();
});

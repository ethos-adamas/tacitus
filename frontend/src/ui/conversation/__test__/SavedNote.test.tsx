import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, expect, it, vi } from 'vitest';
import { createTestStore } from '../../../application/store/store';
import { messaggioSalvatoAggiunto } from '../../../application/store/messaggiSalvatiSlice';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import { parseTacitusId } from '../../../domain/tacitusId';
import AuthenticatedApplication from '../../shell/AuthenticatedApplication';
import { SavedOrganizer } from '../SavedNote';

afterEach(cleanup);
it('organizza la nota esistente con etichetta, promemoria e attività spuntabili', () => {
  // Given
  const store = createTestStore();
  const message = {
    id: 'a',
    testo: 'Spesa',
    direzione: 'inviato' as const,
    creatoIl: 1000,
  };
  store.dispatch(messaggioSalvatoAggiunto(message));
  store.dispatch(
    identitaLocaleDisponibile({
      nickname: 'alice',
      tacitusId: parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB'),
    }),
  );
  render(
    <Provider store={store}>
      <AuthenticatedApplication />
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /^Messaggi salvati/ }));
  // When
  fireEvent.click(screen.getByRole('button', { name: 'Organizza nota' }));
  for (const name of ['Etichette', 'Promemoria', 'Lista di controllo'])
    expect(screen.getByLabelText(name).hasAttribute('data-private-edit')).toBe(
      true,
    );
  fireEvent.change(screen.getByLabelText('Etichette'), {
    target: { value: 'Casa, Spesa' },
  });
  fireEvent.change(screen.getByLabelText('Promemoria'), {
    target: { value: '2030-07-14T12:00' },
  });
  fireEvent.change(screen.getByLabelText('Lista di controllo'), {
    target: { value: 'Olio\nSale' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Salva modifiche' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Olio' }));
  // Then
  expect(store.getState().messaggiSalvati.dati.messaggi[0]).toMatchObject({
    testo: 'Spesa',
    organizzazione: {
      etichette: ['Casa', 'Spesa'],
      promemoria: new Date('2030-07-14T12:00').getTime(),
      lista: [
        { testo: 'Olio', fatto: true },
        { testo: 'Sale', fatto: false },
      ],
    },
  });
});
it('limita la lista a una pagina e filtra per etichetta con salto al messaggio', () => {
  // Given
  const jump = vi.fn();
  const messages = Array.from({ length: 250 }, (_, i) => ({
    id: String(i),
    testo: 'Nota ' + i,
    direzione: 'inviato' as const,
    creatoIl: i + 1,
    organizzazione: {
      etichette: [i === 1 ? 'Casa' : 'Altro'],
      lista: [],
      aggiornatoIl: i + 1,
    },
  }));
  render(
    <Provider store={createTestStore()}>
      <SavedOrganizer messages={messages} onJump={jump} />
    </Provider>,
  );
  expect(
    screen.getAllByRole('button', { name: /Nota / }).length,
  ).toBeLessThanOrEqual(40);
  // When
  fireEvent.change(screen.getByLabelText('Filtra per etichetta'), {
    target: { value: 'Casa' },
  });
  fireEvent.click(screen.getByRole('button', { name: /Nota 1$/ }));
  // Then
  expect(jump).toHaveBeenCalledWith('1');
  for (const name of ['Filtra per etichetta', 'Filtra per provenienza'])
    expect(screen.getByLabelText(name).hasAttribute('data-private')).toBe(true);
});

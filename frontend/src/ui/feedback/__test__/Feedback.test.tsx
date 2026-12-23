import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { relayConnesso } from '../../../application/store/eventi';
import {
  avvisoMostrato,
  erroreMostrato,
} from '../../../application/store/feedbackSlice';
import { createTestStore } from '../../../application/store/store';
import Feedback from '../Feedback';

const renderFeedback = () => {
  const store = createTestStore();
  const view = render(
    <Provider store={store}>
      <Feedback />
    </Provider>,
  );
  return { store, ...view };
};

describe('Feedback', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('mantiene visibile il toast di errore per 5 secondi, avvia la transizione di uscita e lo rimuove dopo 280 ms', () => {
    // Given
    const { store } = renderFeedback();
    act(() => {
      store.dispatch(erroreMostrato('Invio messaggio non riuscito.'));
    });

    // When: trascorrono 4.999 ms
    act(() => {
      vi.advanceTimersByTime(4_999);
    });

    // Then: il toast è ancora visibile e non in uscita
    const alertBeforeTimeout = screen.getByRole('alert');
    expect(alertBeforeTimeout.textContent).toContain(
      'Invio messaggio non riuscito.',
    );
    expect(alertBeforeTimeout.className).toBe('toast');
    expect(alertBeforeTimeout.getAttribute('data-state')).toBe('visible');
    expect(store.getState().feedback.errore).toBe(
      'Invio messaggio non riuscito.',
    );

    // When: si raggiungono i 5.000 ms
    act(() => {
      vi.advanceTimersByTime(1);
    });

    // Then: il toast entra nella transizione di uscita restando nel DOM
    const alertExiting = screen.getByRole('alert');
    expect(alertExiting.className).toBe('toast toast-exiting');
    expect(alertExiting.getAttribute('data-state')).toBe('exiting');
    expect(store.getState().feedback.errore).toBe(
      'Invio messaggio non riuscito.',
    );

    // When: trascorrono 279 ms di transizione
    act(() => {
      vi.advanceTimersByTime(279);
    });

    // Then: il toast è ancora nel DOM fino al completamento dei 280 ms
    expect(screen.getByRole('alert').getAttribute('data-state')).toBe(
      'exiting',
    );

    // When: si completano i 280 ms della transizione (5.280 ms totali)
    act(() => {
      vi.advanceTimersByTime(1);
    });

    // Then: il toast viene rimosso dal DOM e dallo store Redux
    expect(screen.queryByRole('alert')).toBeNull();
    expect(store.getState().feedback.errore).toBeUndefined();
  });

  it('reimposta il timer di 5 secondi quando lo stesso errore viene emesso di nuovo prima della scadenza', () => {
    // Given
    const { store } = renderFeedback();
    act(() => {
      store.dispatch(erroreMostrato('Copia del link non riuscita.'));
    });
    const firstSequence = store.getState().feedback.erroreSequenza;

    // When: a 4.000 ms arriva esattamente lo stesso errore
    act(() => {
      vi.advanceTimersByTime(4_000);
      store.dispatch(erroreMostrato('Copia del link non riuscita.'));
    });

    // Then: la sequenza avanza e dopo altri 4.999 ms il toast è ancora visibile
    expect(store.getState().feedback.erroreSequenza).toBe(firstSequence + 1);
    act(() => {
      vi.advanceTimersByTime(4_999);
    });
    const alert = screen.getByRole('alert');
    expect(alert.className).toBe('toast');
    expect(alert.getAttribute('data-state')).toBe('visible');

    // When: scadono i 5.000 ms dal secondo errore e poi i 280 ms di uscita
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole('alert').getAttribute('data-state')).toBe(
      'exiting',
    );
    act(() => {
      vi.advanceTimersByTime(280);
    });

    // Then
    expect(screen.queryByRole('alert')).toBeNull();
    expect(store.getState().feedback.errore).toBeUndefined();
  });

  it('annulla la transizione di uscita e riparte da 5 secondi se arriva lo stesso errore durante toast-exiting', () => {
    // Given
    const { store } = renderFeedback();
    act(() => {
      store.dispatch(erroreMostrato('Connessione non disponibile.'));
    });
    act(() => {
      vi.advanceTimersByTime(5_100);
    });
    expect(screen.getByRole('alert').className).toBe('toast toast-exiting');
    expect(screen.getByRole('alert').getAttribute('data-state')).toBe(
      'exiting',
    );

    // When: lo stesso errore viene riemesso durante la transizione di uscita
    act(() => {
      store.dispatch(erroreMostrato('Connessione non disponibile.'));
    });

    // Then: lo stato di uscita si azzera subito e il vecchio timer di 280 ms non rimuove il toast
    expect(screen.getByRole('alert').className).toBe('toast');
    expect(screen.getByRole('alert').getAttribute('data-state')).toBe(
      'visible',
    );

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByRole('alert').className).toBe('toast');
    expect(store.getState().feedback.errore).toBe(
      'Connessione non disponibile.',
    );

    // When: trascorrono i restanti 4.499 ms (4.999 ms dal nuovo errore)
    act(() => {
      vi.advanceTimersByTime(4_499);
    });
    expect(screen.getByRole('alert').getAttribute('data-state')).toBe(
      'visible',
    );

    // When: scadono i 5.000 ms + 280 ms
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole('alert').getAttribute('data-state')).toBe(
      'exiting',
    );
    act(() => {
      vi.advanceTimersByTime(280);
    });

    // Then
    expect(screen.queryByRole('alert')).toBeNull();
    expect(store.getState().feedback.errore).toBeUndefined();
  });

  it('chiude immediatamente il toast cliccando Chiudi errore senza lasciare timer residui', () => {
    // Given
    const { store } = renderFeedback();
    act(() => {
      store.dispatch(erroreMostrato('Operazione non riuscita.'));
    });
    act(() => {
      vi.advanceTimersByTime(3_000);
    });

    // When: l’utente chiude manualmente il toast
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi errore' }));

    // Then: scompare subito e non restano timer attivi
    expect(screen.queryByRole('alert')).toBeNull();
    expect(store.getState().feedback.errore).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);

    // When: dopo 1.000 ms appare un nuovo errore e passa il vecchio traguardo dei 5.280 ms
    act(() => {
      vi.advanceTimersByTime(1_000);
      store.dispatch(erroreMostrato('Nuovo errore.'));
    });
    act(() => {
      vi.advanceTimersByTime(2_500);
    });

    // Then: il nuovo errore non viene chiuso da timer stantii
    expect(screen.getByRole('alert').textContent).toContain('Nuovo errore.');
    expect(screen.getByRole('alert').getAttribute('data-state')).toBe(
      'visible',
    );
  });

  it('pulisce i timer senza dispatch stantii quando relayConnesso rimuove l’errore di connessione', () => {
    // Given
    const { store } = renderFeedback();
    act(() => {
      store.dispatch(erroreMostrato('Connessione non riuscita.'));
    });
    act(() => {
      vi.advanceTimersByTime(5_100);
    });
    expect(screen.getByRole('alert').getAttribute('data-state')).toBe(
      'exiting',
    );

    // When: il relay si riconnette mentre il toast è in uscita
    act(() => {
      store.dispatch(relayConnesso());
    });

    // Then: il toast sparisce e non restano timer residui
    expect(screen.queryByRole('alert')).toBeNull();
    expect(store.getState().feedback.errore).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);

    // When: arriva subito un altro errore e si supera la finestra di 280 ms precedente
    act(() => {
      store.dispatch(erroreMostrato('Altro errore.'));
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });

    // Then: il nuovo errore resta visibile e relayConnesso non lo rimuove
    act(() => {
      store.dispatch(relayConnesso());
    });
    expect(screen.getByRole('alert').textContent).toContain('Altro errore.');
    expect(store.getState().feedback.errore).toBe('Altro errore.');
  });

  it('annulla i timer allo smontaggio e mantiene visibile il toast di avviso per 3,5 secondi', () => {
    // Given
    const { store, unmount } = renderFeedback();
    act(() => {
      store.dispatch(avvisoMostrato('Link di contatto copiato.'));
    });

    // When: trascorrono 3.499 ms e poi 1 ms per l’avviso
    act(() => {
      vi.advanceTimersByTime(3_499);
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Link di contatto copiato.',
    );
    act(() => {
      vi.advanceTimersByTime(1);
    });

    // Then: l’avviso si chiude a 3.500 ms
    expect(screen.queryByRole('status')).toBeNull();
    expect(store.getState().feedback.avviso).toBeUndefined();

    // When: un errore è visibile e il componente viene smontato prima della scadenza
    act(() => {
      store.dispatch(erroreMostrato('Errore prima dello smontaggio.'));
    });
    unmount();
    act(() => {
      vi.advanceTimersByTime(6_000);
    });

    // Then: nessun timer residuo ha dispatchato erroreNascosto dopo lo smontaggio
    expect(vi.getTimerCount()).toBe(0);
    expect(store.getState().feedback.errore).toBe(
      'Errore prima dello smontaggio.',
    );
  });

  it('mantiene mutualmente esclusivi errore e avviso nello store così da non sovrapporre mai due toast', () => {
    // Given: un avviso è visibile
    const { store } = renderFeedback();
    act(() => {
      store.dispatch(avvisoMostrato('Richiesta di contatto inviata.'));
    });
    expect(screen.getByRole('status')).toBeDefined();

    // When: arriva un errore
    act(() => {
      store.dispatch(erroreMostrato('Connessione non riuscita.'));
    });

    // Then: l'avviso viene rimosso immediatamente e resta solo l'errore
    expect(store.getState().feedback.avviso).toBeUndefined();
    expect(store.getState().feedback.errore).toBe('Connessione non riuscita.');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('alert')).toBeDefined();

    // When: arriva un nuovo avviso mentre l'errore è visibile
    act(() => {
      store.dispatch(avvisoMostrato('Link copiato.'));
    });

    // Then: l'errore viene rimosso immediatamente e resta solo l'avviso
    expect(store.getState().feedback.errore).toBeUndefined();
    expect(store.getState().feedback.avviso).toBe('Link copiato.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Link copiato.');
  });
});

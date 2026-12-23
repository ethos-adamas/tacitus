import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAutoLockTimer } from '../useAutoLockTimer';

type HarnessProps = {
  minutes: number;
  onLock: () => void;
};

const AutoLockHarness = ({ minutes, onLock }: HarnessProps) => {
  useAutoLockTimer(minutes, onLock);
  return null;
};

describe('useAutoLockTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('attiva il blocco dopo il periodo di inattività configurato', () => {
    // Given: timer configurato a 5 minuti
    const onLock = vi.fn();
    render(<AutoLockHarness minutes={5} onLock={onLock} />);

    // When: trascorrono quasi 5 minuti -> non ancora bloccato
    act(() => {
      vi.advanceTimersByTime(5 * 60_000 - 1);
    });
    expect(onLock).not.toHaveBeenCalled();

    // When: trascorre l'ultimo millisecondo
    act(() => {
      vi.advanceTimersByTime(1);
    });

    // Then: onLock viene invocato una volta
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it('azzera il timer di inattività su interazioni utente (pointerdown, keydown, touchstart)', () => {
    // Given: timer configurato a 2 minuti
    const onLock = vi.fn();
    render(<AutoLockHarness minutes={2} onLock={onLock} />);

    // When: dopo 90s l'utente interagisce con pointerdown, poi dopo altri 90s con keydown, poi touchstart
    act(() => {
      vi.advanceTimersByTime(90_000);
      window.dispatchEvent(new Event('pointerdown'));
    });
    act(() => {
      vi.advanceTimersByTime(90_000);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    });
    act(() => {
      vi.advanceTimersByTime(90_000);
      window.dispatchEvent(new Event('touchstart'));
    });

    // Then: nonostante 270s totali trascorsi, non blocca perché il timer è sempre stato resettato
    expect(onLock).not.toHaveBeenCalled();

    // When: seguono 2 minuti pieni di inattività
    act(() => {
      vi.advanceTimersByTime(120_000);
    });

    // Then: blocca esattamente dopo la nuova finestra
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it('resta completamente disabilitato quando minutes è 0', () => {
    // Given: auto-lock disabilitato (0 minuti)
    const onLock = vi.fn();
    render(<AutoLockHarness minutes={0} onLock={onLock} />);

    // When: trascorre molto tempo e cambia visibilità della scheda
    act(() => {
      vi.advanceTimersByTime(60 * 60_000);
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // Then: onLock non viene mai chiamato
    expect(onLock).not.toHaveBeenCalled();
  });

  it('blocca subito al rientro in foreground se il timeout è scaduto mentre la scheda era in background', () => {
    // Given: timer a 1 minuto e tempo di sistema avanzato senza timer callback
    const onLock = vi.fn();
    const startNow = Date.now();
    render(<AutoLockHarness minutes={1} onLock={onLock} />);

    // When: il sistema salta in avanti di 2 minuti e la pagina torna visibile
    vi.setSystemTime(startNow + 120_000);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // Then: blocca immediatamente
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it('non azzera il timer di inattività quando re-render in background ricreano la callback onLock e invoca l ultima callback', () => {
    // Given: timer configurato a 1 minuto
    const firstOnLock = vi.fn();
    const secondOnLock = vi.fn();
    const thirdOnLock = vi.fn();
    const { rerender } = render(
      <AutoLockHarness minutes={1} onLock={firstOnLock} />,
    );

    // When: trascorrono 30s e il componente fa rerender con una nuova funzione onLock (senza attività utente)
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    rerender(<AutoLockHarness minutes={1} onLock={secondOnLock} />);

    // And: trascorrono altri 20s e un nuovo rerender ricrea ancora onLock
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    rerender(<AutoLockHarness minutes={1} onLock={thirdOnLock} />);
    expect(firstOnLock).not.toHaveBeenCalled();
    expect(secondOnLock).not.toHaveBeenCalled();
    expect(thirdOnLock).not.toHaveBeenCalled();

    // When: trascorrono gli ultimi 10s (60s totali dall'inizio)
    act(() => {
      vi.advanceTimersByTime(10_000);
    });

    // Then: blocca esattamente al minuto 1 senza mai aver resettato il timer, invocando l'ultima callback
    expect(firstOnLock).not.toHaveBeenCalled();
    expect(secondOnLock).not.toHaveBeenCalled();
    expect(thirdOnLock).toHaveBeenCalledTimes(1);
  });
});

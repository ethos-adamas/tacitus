import { useRef } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ARCHIVE_PULL_MAX_HEIGHT_PX,
  useArchivePullReveal,
} from '../useArchivePullReveal';

const PullHarness = ({ enabled = true }: { enabled?: boolean }) => {
  const containerRef = useRef<HTMLElement | null>(null);
  const { pullDistance, pulling, readyToReveal, revealed } =
    useArchivePullReveal({ containerRef, enabled });

  return (
    <aside ref={containerRef} data-testid="pull-container">
      <button type="button" className="pinned-drag-handle">
        Drag
      </button>
      <div data-testid="state">
        {JSON.stringify({ pulling, readyToReveal, revealed, pullDistance })}
      </div>
    </aside>
  );
};

const readState = () =>
  JSON.parse(screen.getByTestId('state').textContent ?? '{}') as {
    pulling: boolean;
    readyToReveal: boolean;
    revealed: boolean;
    pullDistance: number;
  };

describe('useArchivePullReveal', () => {
  afterEach(() => {
    cleanup();
  });

  it('rivela l archivio su trascinamento verso il basso >= 56px, clampa a 84px e richiude scorrendo giù oltre 40px', () => {
    // Given: container in cima (scrollTop = 0) con pull-to-reveal abilitato
    render(<PullHarness enabled />);
    const container = screen.getByTestId('pull-container');
    Object.defineProperty(container, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 0,
    });

    // When: trascina in basso di 30px (sotto soglia 56px) e rilascia
    fireEvent.touchStart(container, {
      touches: [{ clientX: 100, clientY: 100 }],
    });
    fireEvent.touchMove(container, {
      touches: [{ clientX: 102, clientY: 130 }],
    });

    // Then: aggiorna --archive-pull-height a 30px senza essere ancora pronto
    expect(container.style.getPropertyValue('--archive-pull-height')).toBe(
      '30px',
    );
    expect(readState()).toEqual({
      pulling: true,
      readyToReveal: false,
      revealed: false,
      pullDistance: 30,
    });

    fireEvent.touchEnd(container);
    expect(container.style.getPropertyValue('--archive-pull-height')).toBe('');
    expect(readState().revealed).toBe(false);

    // When: trascina in basso di 140px (oltre max 84px) e rilascia
    fireEvent.touchStart(container, {
      touches: [{ clientX: 100, clientY: 100 }],
    });
    fireEvent.touchMove(container, {
      touches: [{ clientX: 100, clientY: 240 }],
    });

    // Then: clampa a 84px e segnala readyToReveal = true
    expect(container.style.getPropertyValue('--archive-pull-height')).toBe(
      `${ARCHIVE_PULL_MAX_HEIGHT_PX}px`,
    );
    expect(readState()).toEqual({
      pulling: true,
      readyToReveal: true,
      revealed: false,
      pullDistance: ARCHIVE_PULL_MAX_HEIGHT_PX,
    });

    fireEvent.touchEnd(container);
    expect(container.style.getPropertyValue('--archive-pull-height')).toBe('');
    expect(readState().revealed).toBe(true);

    // When: scorre verso il basso oltre 40px
    container.scrollTop = 48;
    fireEvent.scroll(container);

    // Then: nasconde nuovamente la rivelazione temporanea
    expect(readState().revealed).toBe(false);
  });

  it('ignora swipe orizzontali, drag su .pinned-drag-handle e scrollTop > 0 per zero conflitti con la navigazione', () => {
    // Given: container abilitato
    render(<PullHarness enabled />);
    const container = screen.getByTestId('pull-container');
    const dragHandle = screen.getByRole('button', { name: 'Drag' });
    Object.defineProperty(container, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 0,
    });

    // When: swipe orizzontale (dx = 70, dy = 12 -> dy <= |dx| * 1.2)
    fireEvent.touchStart(container, {
      touches: [{ clientX: 40, clientY: 100 }],
    });
    fireEvent.touchMove(container, {
      touches: [{ clientX: 110, clientY: 112 }],
    });
    fireEvent.touchEnd(container);

    // Then: nessun pull né reveal
    expect(readState().pulling).toBe(false);
    expect(readState().revealed).toBe(false);

    // When: touch iniziato sulla maniglia .pinned-drag-handle
    fireEvent.touchStart(dragHandle, {
      touches: [{ clientX: 50, clientY: 50 }],
    });
    fireEvent.touchMove(dragHandle, {
      touches: [{ clientX: 50, clientY: 140 }],
    });
    fireEvent.touchEnd(dragHandle);
    expect(readState().revealed).toBe(false);

    // When: scrollTop > 0
    container.scrollTop = 20;
    fireEvent.touchStart(container, {
      touches: [{ clientX: 50, clientY: 50 }],
    });
    fireEvent.touchMove(container, {
      touches: [{ clientX: 50, clientY: 140 }],
    });
    fireEvent.touchEnd(container);
    expect(readState().revealed).toBe(false);
  });
});

import { Profiler, type CSSProperties, useRef } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SIDEBAR_WIDTH_KEY } from '../../../infrastructure/layout/sidebarWidth';
import { useSidebarResizer } from '../useSidebarResizer';

type HarnessProps = {
  viewportWidth: number;
};

const SidebarResizerHarness = ({ viewportWidth }: HarnessProps) => {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const {
    effectiveSidebarWidth,
    handleDoubleClick,
    handleKeyDown,
    handlePointerCancel,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    isDragging,
    maxWidth,
    minWidth,
  } = useSidebarResizer({ shellRef, viewportWidth });

  const shellStyle = {
    '--sidebar-width': `${effectiveSidebarWidth}px`,
  } as CSSProperties;

  return (
    <div ref={shellRef} data-testid="shell" style={shellStyle}>
      <div
        role="separator"
        tabIndex={0}
        aria-label="Ridimensiona sidebar"
        aria-valuemin={minWidth}
        aria-valuemax={maxWidth}
        aria-valuenow={effectiveSidebarWidth}
        data-dragging={isDragging ? 'true' : undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
      />
    </div>
  );
};

const originalInnerWidth = Object.getOwnPropertyDescriptor(
  window,
  'innerWidth',
);

describe('useSidebarResizer', () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    });
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1440,
    });
  });

  afterEach(() => {
    cleanup();
    if (originalInnerWidth) {
      Object.defineProperty(window, 'innerWidth', originalInnerWidth);
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('aggiorna --sidebar-width direttamente sul DOM durante il pointer drag senza ri-render React e committa su pointerup', () => {
    // Given: resizer montato in React Profiler a viewport 1440px (larghezza default 340px)
    const onRender = vi.fn();
    render(
      <Profiler id="sidebar-resizer" onRender={onRender}>
        <SidebarResizerHarness viewportWidth={1440} />
      </Profiler>,
    );
    const shell = screen.getByTestId('shell');
    const separator = screen.getByRole('separator', {
      name: 'Ridimensiona sidebar',
    });

    // When: inizia il drag e muove il puntatore su più frame
    fireEvent.pointerDown(separator, { pointerId: 7, clientX: 340, button: 0 });
    onRender.mockClear();
    fireEvent.pointerMove(separator, { pointerId: 7, clientX: 400 });
    fireEvent.pointerMove(separator, { pointerId: 7, clientX: 460 });

    // Then: zero ri-render React durante i pointerMove ma CSS var e aria-valuenow aggiornati subito
    expect(onRender).not.toHaveBeenCalled();
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('460px');
    expect(separator.getAttribute('aria-valuenow')).toBe('460');
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBeNull();

    // When: rilascia il puntatore
    fireEvent.pointerUp(separator, { pointerId: 7 });

    // Then: persiste la nuova larghezza in localStorage e azzera lo stato di drag
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe('460');
    expect(separator.getAttribute('data-dragging')).toBeNull();
  });

  it('ripristina la larghezza iniziale su pointercancel senza salvare in localStorage', () => {
    // Given
    render(<SidebarResizerHarness viewportWidth={1440} />);
    const shell = screen.getByTestId('shell');
    const separator = screen.getByRole('separator', {
      name: 'Ridimensiona sidebar',
    });

    // When: trascina e poi annulla il gesto
    fireEvent.pointerDown(separator, { pointerId: 3, clientX: 340, button: 0 });
    fireEvent.pointerMove(separator, { pointerId: 3, clientX: 480 });
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('480px');
    fireEvent.pointerCancel(separator, { pointerId: 3 });

    // Then: torna a 340px e non persiste nulla
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('340px');
    expect(separator.getAttribute('aria-valuenow')).toBe('340');
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBeNull();
  });

  it('clampa correttamente le frecce da tastiera tra minWidth e maxWidth e ripristina il default con Home e doppio clic', () => {
    // Given: viewport 1440px (min=240, max=520, default=340) e larghezza salvata vicina al massimo
    localStorage.setItem(SIDEBAR_WIDTH_KEY, '512');
    render(<SidebarResizerHarness viewportWidth={1440} />);
    const shell = screen.getByTestId('shell');
    const separator = screen.getByRole('separator', {
      name: 'Ridimensiona sidebar',
    });

    // When: ArrowRight oltre il massimo (512 + 16 = 528 -> clampato a 520)
    fireEvent.keyDown(separator, { key: 'ArrowRight' });

    // Then: clampato esattamente a 520px
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('520px');
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe('520');

    // When: Home ripristina 340px
    fireEvent.keyDown(separator, { key: 'Home' });
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('340px');

    // When: ripetuti ArrowLeft fino al minimo (240px)
    for (let step = 0; step < 10; step += 1) {
      fireEvent.keyDown(separator, { key: 'ArrowLeft' });
    }

    // Then: clampato a 240px senza scendere sotto minWidth
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('240px');
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe('240');

    // When: doppio clic ripristina 340px
    fireEvent.doubleClick(separator);
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('340px');
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe('340');
  });
});

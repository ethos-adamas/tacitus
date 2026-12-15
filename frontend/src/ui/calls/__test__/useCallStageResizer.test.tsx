import { Profiler, type CSSProperties, useRef } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CALL_STAGE_HEIGHT_KEY } from '../../../infrastructure/layout/callStageHeight';
import { useCallStageResizer } from '../useCallStageResizer';

type HarnessProps = {
  enabled?: boolean;
  isMobile?: boolean;
  messagesAreaHeight?: number;
  onParentPointerDown?: () => void;
  onParentTouchStart?: () => void;
};

const CallStageResizerHarness = ({
  enabled = true,
  isMobile = false,
  messagesAreaHeight,
  onParentPointerDown,
  onParentTouchStart,
}: HarnessProps) => {
  const stageRef = useRef<HTMLElement | null>(null);
  const { handlers, height, maxHeight, minHeight, resizing } =
    useCallStageResizer({
      stageRef,
      enabled,
      isMobile,
    });

  const attachMessagesAreaHeight = (node: HTMLDivElement | null) => {
    if (node && messagesAreaHeight !== undefined) {
      Object.defineProperty(node, 'clientHeight', {
        configurable: true,
        value: messagesAreaHeight,
      });
    }
  };

  const stageStyle = (
    enabled ? { '--call-grid-height': `${height}px` } : undefined
  ) as CSSProperties | undefined;

  return (
    <div
      ref={attachMessagesAreaHeight}
      className="messages-area"
      data-testid="messages-area"
      onPointerDown={onParentPointerDown}
      onTouchStart={onParentTouchStart}>
      <section ref={stageRef} data-testid="call-stage" style={stageStyle}>
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="horizontal"
          aria-label="Ridimensiona riquadro chiamata"
          aria-valuemin={minHeight}
          aria-valuemax={maxHeight}
          aria-valuenow={height}
          data-resizing={resizing ? 'true' : undefined}
          onPointerDown={handlers.onPointerDown}
          onPointerMove={handlers.onPointerMove}
          onPointerUp={handlers.onPointerUp}
          onPointerCancel={handlers.onPointerCancel}
          onKeyDown={handlers.onKeyDown}
          onDoubleClick={handlers.onDoubleClick}
          onTouchStart={handlers.onTouchStart}
        />
      </section>
    </div>
  );
};

describe('useCallStageResizer', () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('aggiorna --call-grid-height sul DOM a 60fps durante il pointer drag senza ri-render React e committa su pointerup', () => {
    // Given: resizer abilitato in React Profiler con container da 1000px (default 260px, max 620px)
    const onRender = vi.fn();
    render(
      <Profiler id="call-stage-resizer" onRender={onRender}>
        <CallStageResizerHarness messagesAreaHeight={1000} />
      </Profiler>,
    );
    const stage = screen.getByTestId('call-stage');
    const separator = screen.getByRole('separator', {
      name: 'Ridimensiona riquadro chiamata',
    });
    const setPointerCapture = vi.fn();
    const hasPointerCapture = vi.fn(() => true);
    const releasePointerCapture = vi.fn();
    Object.defineProperty(separator, 'setPointerCapture', {
      configurable: true,
      value: setPointerCapture,
    });
    Object.defineProperty(separator, 'hasPointerCapture', {
      configurable: true,
      value: hasPointerCapture,
    });
    Object.defineProperty(separator, 'releasePointerCapture', {
      configurable: true,
      value: releasePointerCapture,
    });

    // When: inizia il drag e sposta il puntatore verso il basso su più frame
    fireEvent.pointerDown(separator, {
      pointerId: 5,
      clientY: 260,
      button: 0,
      pointerType: 'mouse',
    });
    expect(setPointerCapture).toHaveBeenCalledWith(5);
    expect(separator.getAttribute('data-resizing')).toBe('true');

    onRender.mockClear();
    fireEvent.pointerMove(separator, { pointerId: 5, clientY: 320 });
    fireEvent.pointerMove(separator, { pointerId: 5, clientY: 400 });

    // Then: zero ri-render React durante i pointerMove ma CSS var e aria-valuenow aggiornati subito
    expect(onRender).not.toHaveBeenCalled();
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('400px');
    expect(separator.getAttribute('aria-valuenow')).toBe('400');
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBeNull();

    // When: rilascia il puntatore
    fireEvent.pointerUp(separator, { pointerId: 5 });

    // Then: rilascia la cattura, persiste la nuova altezza in localStorage e azzera lo stato resizing
    expect(releasePointerCapture).toHaveBeenCalledWith(5);
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBe('400');
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('400px');
    expect(separator.getAttribute('data-resizing')).toBeNull();
  });

  it('ripristina l altezza precedente su pointercancel senza salvare in localStorage', () => {
    // Given: resizer con altezza iniziale salvata di 300px
    localStorage.setItem(CALL_STAGE_HEIGHT_KEY, '300');
    render(<CallStageResizerHarness messagesAreaHeight={900} />);
    const stage = screen.getByTestId('call-stage');
    const separator = screen.getByRole('separator', {
      name: 'Ridimensiona riquadro chiamata',
    });

    // When: trascina il separatore e poi il gesto viene annullato
    fireEvent.pointerDown(separator, { pointerId: 9, clientY: 300, button: 0 });
    fireEvent.pointerMove(separator, { pointerId: 9, clientY: 460 });
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('460px');

    fireEvent.pointerCancel(separator, { pointerId: 9 });

    // Then: --call-grid-height e aria-valuenow tornano a 300px senza sovrascrivere localStorage
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('300px');
    expect(separator.getAttribute('aria-valuenow')).toBe('300');
    expect(separator.getAttribute('data-resizing')).toBeNull();
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBe('300');
  });

  it('supporta ArrowDown (+16px), ArrowUp (-16px), Home e doppio clic con clamping su minHeight e maxHeight dinamico', () => {
    // Given: container da 600px (riserva 240px -> maxHeight = 360px, minHeight = 140px, default desktop = 260px)
    localStorage.setItem(CALL_STAGE_HEIGHT_KEY, '350');
    render(<CallStageResizerHarness messagesAreaHeight={600} />);
    const stage = screen.getByTestId('call-stage');
    const separator = screen.getByRole('separator', {
      name: 'Ridimensiona riquadro chiamata',
    });

    expect(separator.getAttribute('aria-valuemin')).toBe('140');
    expect(separator.getAttribute('aria-valuemax')).toBe('360');

    // When: ArrowDown oltre il massimo dinamico (350 + 16 = 366 -> clampato a 360)
    fireEvent.keyDown(separator, { key: 'ArrowDown' });

    // Then: clampato esattamente a 360px
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('360px');
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBe('360');

    // When: ArrowUp riduce di 16px (360 - 16 = 344)
    fireEvent.keyDown(separator, { key: 'ArrowUp' });
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('344px');
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBe('344');

    // When: Home ripristina l'altezza di default desktop (260px)
    fireEvent.keyDown(separator, { key: 'Home' });
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('260px');
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBe('260');

    // When: ArrowUp ripetuto oltre il minimo (140px)
    for (let step = 0; step < 12; step += 1) {
      fireEvent.keyDown(separator, { key: 'ArrowUp' });
    }

    // Then: clampato esattamente a 140px
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('140px');
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBe('140');

    // When: doppio clic ripristina il default (260px)
    fireEvent.doubleClick(separator);
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('260px');
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBe('260');
  });

  it('usa il default mobile (220px), clampa il drag entro i limiti e blocca la propagazione pointerdown/touchstart', () => {
    // Given: resizer mobile con callback sul contenitore genitore per simulare swipe orizzontale
    const onParentPointerDown = vi.fn();
    const onParentTouchStart = vi.fn();
    render(
      <CallStageResizerHarness
        isMobile
        messagesAreaHeight={500}
        onParentPointerDown={onParentPointerDown}
        onParentTouchStart={onParentTouchStart}
      />,
    );
    const stage = screen.getByTestId('call-stage');
    const separator = screen.getByRole('separator', {
      name: 'Ridimensiona riquadro chiamata',
    });

    // Then: parte dal default mobile 220px con maxHeight = 500 - 240 = 260px
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('220px');
    expect(separator.getAttribute('aria-valuemax')).toBe('260');

    // When: tocco e trascinamento oltre i limiti superiore e inferiore
    fireEvent.touchStart(separator);
    fireEvent.pointerDown(separator, {
      pointerId: 11,
      clientY: 220,
      pointerType: 'touch',
    });
    fireEvent.pointerMove(separator, { pointerId: 11, clientY: 900 });
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('260px');

    fireEvent.pointerMove(separator, { pointerId: 11, clientY: -200 });
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('140px');

    fireEvent.pointerUp(separator, { pointerId: 11 });

    // Then: propagazione bloccata e valore finale clampato a 140px; doppio clic torna a 220px
    expect(onParentTouchStart).not.toHaveBeenCalled();
    expect(onParentPointerDown).not.toHaveBeenCalled();
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBe('140');

    fireEvent.doubleClick(separator);
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('220px');
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBe('220');
  });

  it('ignora le interazioni e rimuove --call-grid-height quando enabled è false', () => {
    // Given: resizer disabilitato (es. vista chiamata espansa a schermo intero)
    render(<CallStageResizerHarness enabled={false} />);
    const stage = screen.getByTestId('call-stage');
    const separator = screen.getByRole('separator', {
      name: 'Ridimensiona riquadro chiamata',
    });

    // When: si provano drag, tastiera e doppio clic
    fireEvent.pointerDown(separator, { pointerId: 1, clientY: 260, button: 0 });
    fireEvent.pointerMove(separator, { pointerId: 1, clientY: 400 });
    fireEvent.pointerUp(separator, { pointerId: 1 });
    fireEvent.keyDown(separator, { key: 'ArrowDown' });
    fireEvent.doubleClick(separator);

    // Then: nessuna mutazione di stile o persistenza
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('');
    expect(separator.getAttribute('data-resizing')).toBeNull();
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBeNull();
  });

  it('accumula correttamente pressioni consecutive e ravvicinate di ArrowDown/ArrowUp senza perdere step per closure stale', () => {
    // Given: resizer abilitato con altezza iniziale 260px e spazio sufficiente (max 620px)
    render(<CallStageResizerHarness messagesAreaHeight={1000} />);
    const stage = screen.getByTestId('call-stage');
    const separator = screen.getByRole('separator', {
      name: 'Ridimensiona riquadro chiamata',
    });

    // When: quattro ArrowDown rapidi nello stesso frame logico (senza attendere re-render tra un evento e l'altro)
    for (let step = 0; step < 4; step += 1) {
      separator.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
    }

    // Then: tutti e 4 gli step da 16px vengono sommati (260 + 64 = 324px) e persistiti
    expect(stage.style.getPropertyValue('--call-grid-height')).toBe('324px');
    expect(localStorage.getItem(CALL_STAGE_HEIGHT_KEY)).toBe('324');
  });
});

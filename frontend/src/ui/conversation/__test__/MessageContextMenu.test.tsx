import { useState } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Messaggio } from '../../../domain/messaggi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  DEFAULT_QUICK_REACTIONS,
  REACTION_FREQUENCY_KEY,
} from '../../../infrastructure/emoji/reactionFrequency';
import * as clipboardAdapter from '../../../infrastructure/clipboard/copyImageToClipboard';
import MessageContextMenu from '../MessageContextMenu';
import { useMessageContextTrigger } from '../useMessageContextTrigger';

vi.mock('../../kit/EmojiPicker', () => ({
  default: ({ onChoose }: { onChoose: (unicode: string) => void }) => {
    const chooseParty = () => onChoose('🎉');
    return (
      <div data-testid="mock-emoji-picker">
        <button type="button" onClick={chooseParty}>
          🎉
        </button>
      </div>
    );
  },
}));

const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

const sampleMessage: Messaggio = {
  id: 'msg-1',
  direzione: 'ricevuto',
  testo: 'Ciao dal messaggio',
  creatoIl: 1_700_000_000_000,
};

type HarnessProps = {
  disabled?: boolean;
  scopeKey?: string;
  message?: Messaggio;
  albumImages?: readonly string[];
  clickedPhotoIndex?: number;
  ownReaction?: string;
  isPinned?: boolean;
  pinDisabled?: boolean;
  onReact?: (messageId: string, emoji: string | null) => void;
  onReply?: (message: Messaggio) => void;
  onCopyImage?: (src: string) => void;
  onTogglePin?: (message: Messaggio) => void;
  onChildClick?: () => void;
};

const MenuHarness = ({
  albumImages,
  clickedPhotoIndex,
  disabled = false,
  isPinned,
  message = sampleMessage,
  onChildClick,
  onCopyImage,
  onReact = vi.fn(),
  onReply = vi.fn(),
  onTogglePin,
  ownReaction,
  pinDisabled,
  scopeKey = 'chat-1',
}: HarnessProps) => {
  const {
    activeTarget,
    closeMenu,
    handleBackdropClick,
    handleContextMenu,
    handlePointerCancel,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
  } = useMessageContextTrigger({ disabled, scopeKey });

  const handleReplyAction = (targetMessage: typeof message) => {
    onReply(targetMessage as Messaggio);
  };
  const handleTogglePinAction = onTogglePin
    ? (targetMessage: typeof message) => {
        onTogglePin(targetMessage as Messaggio);
      }
    : undefined;

  return (
    <div>
      <article
        className="message incoming"
        data-message-id={message.id}
        onContextMenu={handleContextMenu}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}>
        <p>{message.testo}</p>
        {onChildClick && (
          <button type="button" className="album-photo" onClick={onChildClick}>
            Apri foto
          </button>
        )}
      </article>
      <MessageContextMenu
        target={activeTarget}
        message={activeTarget?.messageId === message.id ? message : undefined}
        albumImages={albumImages}
        clickedPhotoIndex={clickedPhotoIndex}
        ownReaction={ownReaction}
        theme="light"
        onReact={onReact}
        onReply={handleReplyAction}
        onCopyImage={onCopyImage}
        isPinned={isPinned}
        pinDisabled={pinDisabled}
        onTogglePin={handleTogglePinAction}
        onClose={closeMenu}
        onBackdropDismiss={handleBackdropClick}
      />
    </div>
  );
};

class FakePointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;

  constructor(
    type: string,
    init: MouseEventInit & {
      pointerId?: number;
      pointerType?: string;
      isPrimary?: boolean;
    } = {},
  ) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? 'mouse';
    this.isPrimary = init.isPrimary ?? true;
  }
}

describe('MessageContextMenu', () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    });
    vi.stubGlobal('PointerEvent', FakePointerEvent);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('apre popover desktop con 6 emoji rapide, bottone espansione e solo Rispondi al tasto destro senza selezione', () => {
    // Given
    const onReact = vi.fn();
    const onReply = vi.fn();
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '',
    } as Selection);
    render(<MenuHarness onReact={onReact} onReply={onReply} />);
    const bubbleText = screen.getByText('Ciao dal messaggio');

    // When
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 120,
      clientY: 160,
    });
    act(() => {
      bubbleText.dispatchEvent(event);
    });

    // Then
    expect(event.defaultPrevented).toBe(true);
    const popover = document.querySelector('.message-context-popover');
    expect(popover).not.toBeNull();
    for (const emoji of DEFAULT_QUICK_REACTIONS) {
      expect(
        screen.getByRole('button', { name: `Reagisci con ${emoji}` }),
      ).toBeDefined();
    }
    expect(screen.getByRole('button', { name: 'Altre emoji' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Rispondi' })).toBeDefined();
    expect(screen.queryByRole('button', { name: /Copia/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Elimina/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Inoltra/i })).toBeNull();

    // When: clicca un'emoji -> registra frequenza e invoca onReact
    fireEvent.click(screen.getByRole('button', { name: 'Reagisci con 😂' }));

    // Then
    expect(onReact).toHaveBeenCalledWith('msg-1', '😂');
    expect(localStorage.getItem(REACTION_FREQUENCY_KEY)).toContain('"😂":1');
    expect(document.querySelector('.message-context-popover')).toBeNull();

    // When: riapre e clicca Rispondi
    fireEvent.contextMenu(bubbleText, { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('button', { name: 'Rispondi' }));

    // Then
    expect(onReply).toHaveBeenCalledWith(sampleMessage);
    expect(document.querySelector('.message-context-popover')).toBeNull();
  });

  it('mantiene il menu nativo del browser su desktop quando c’è testo selezionato', () => {
    // Given
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => 'testo evidenziato',
    } as Selection);
    render(<MenuHarness />);
    const bubbleText = screen.getByText('Ciao dal messaggio');

    // When
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 100,
      clientY: 120,
    });
    act(() => {
      bubbleText.dispatchEvent(event);
    });

    // Then
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector('.message-context-popover')).toBeNull();
  });

  it('rimuove la propria reazione attiva senza incrementare la frequenza e supporta il picker espanso', () => {
    // Given
    const onReact = vi.fn();
    render(<MenuHarness ownReaction="👍" onReact={onReact} />);
    const bubbleText = screen.getByText('Ciao dal messaggio');

    // When: apre menu e clicca sulla stessa emoji già attiva
    fireEvent.contextMenu(bubbleText, { clientX: 80, clientY: 90 });
    const activeButton = screen.getByRole('button', {
      name: 'Reagisci con 👍',
    });
    expect(activeButton.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(activeButton);

    // Then: rimuove con null e non incrementa la frequenza
    expect(onReact).toHaveBeenCalledWith('msg-1', null);
    expect(localStorage.getItem(REACTION_FREQUENCY_KEY)).toBeNull();

    // When: riapre, espande picker completo e sceglie 🎉
    fireEvent.contextMenu(bubbleText, { clientX: 80, clientY: 90 });
    fireEvent.click(screen.getByRole('button', { name: 'Altre emoji' }));
    expect(screen.getByTestId('mock-emoji-picker')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '🎉' }));

    // Then
    expect(onReact).toHaveBeenLastCalledWith('msg-1', '🎉');
    expect(localStorage.getItem(REACTION_FREQUENCY_KEY)).toContain('"🎉":1');
  });

  it('apre overlay mobile sfocato con bolla isolata selezionabile dopo long-press >= 420ms', () => {
    // Given
    vi.useFakeTimers();
    const vibrate = vi.fn();
    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      value: vibrate,
    });
    render(
      <MenuHarness
        message={{
          ...sampleMessage,
          reazioni: { [aliceId]: '👍', [bobId]: '❤️' },
        }}
      />,
    );
    const bubble = document.querySelector('.message')!;

    // When: pressione touch per 420ms
    fireEvent.pointerDown(bubble, {
      pointerId: 1,
      pointerType: 'touch',
      clientX: 100,
      clientY: 200,
    });
    act(() => {
      vi.advanceTimersByTime(419);
    });
    expect(
      document.querySelector('.message-context-backdrop.mobile'),
    ).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });

    // Then
    expect(vibrate).toHaveBeenCalledWith(10);
    const backdrop = document.querySelector('.message-context-backdrop.mobile');
    expect(backdrop).not.toBeNull();
    expect(document.querySelector('.message-context-sheet')).not.toBeNull();
    const selectable = document.querySelector(
      '.message-context-preview [data-selectable="true"]',
    );
    expect(selectable).not.toBeNull();
    expect(selectable?.textContent).toContain('Ciao dal messaggio');
    expect(screen.getByRole('button', { name: 'Rispondi' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Altre emoji' })).toBeDefined();

    // When: drag selezione testo da dentro la bolla fino al backdrop -> resta aperto
    fireEvent.pointerDown(selectable!);
    fireEvent.click(backdrop!);
    expect(document.querySelector('.message-context-backdrop')).not.toBeNull();

    // When: tap sul backdrop chiude l'overlay
    fireEvent.pointerDown(backdrop!);
    fireEvent.click(backdrop!);
    expect(document.querySelector('.message-context-backdrop')).toBeNull();
  });

  it('annulla il timer long-press mobile se il dito si sposta di oltre 10px (scroll) ma non sotto soglia', () => {
    // Given
    vi.useFakeTimers();
    const vibrate = vi.fn();
    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      value: vibrate,
    });
    render(<MenuHarness />);
    const bubble = document.querySelector('.message')!;

    // When: pointerdown seguito da movimento > 10px prima dei 420ms
    fireEvent.pointerDown(bubble, {
      pointerId: 1,
      pointerType: 'touch',
      clientX: 100,
      clientY: 200,
    });
    fireEvent.pointerMove(bubble, {
      pointerId: 1,
      pointerType: 'touch',
      clientX: 100,
      clientY: 215,
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });

    // Then: annullato
    expect(vibrate).not.toHaveBeenCalled();
    expect(document.querySelector('.message-context-backdrop')).toBeNull();
    expect(document.querySelector('.message-context-sheet')).toBeNull();

    // When: micro-movimento <= 10px (es. 5px) -> non annulla il long-press
    fireEvent.pointerDown(bubble, {
      pointerId: 2,
      pointerType: 'touch',
      clientX: 100,
      clientY: 200,
    });
    fireEvent.pointerMove(bubble, {
      pointerId: 2,
      pointerType: 'touch',
      clientX: 103,
      clientY: 204,
    });
    act(() => {
      vi.advanceTimersByTime(420);
    });

    // Then: overlay aperto
    expect(vibrate).toHaveBeenCalledWith(10);
    expect(
      document.querySelector('.message-context-backdrop.mobile'),
    ).not.toBeNull();
  });

  it('limita le coordinate del popover desktop dentro la viewport e chiude con Escape, cambio chat o disabled', () => {
    // Given
    const SwitchHarness = () => {
      const [scopeKey, setScopeKey] = useState('chat-a');
      const [disabled, setDisabled] = useState(false);
      const switchScope = () => setScopeKey('chat-b');
      const disableMenu = () => setDisabled(true);
      return (
        <div>
          <button type="button" onClick={switchScope}>
            Cambia chat
          </button>
          <button type="button" onClick={disableMenu}>
            Disabilita
          </button>
          <MenuHarness scopeKey={scopeKey} disabled={disabled} />
        </div>
      );
    };
    render(<SwitchHarness />);
    const bubble = document.querySelector('.message')!;

    // When: click vicino al bordo destro/inferiore fuori viewport
    fireEvent.contextMenu(bubble, { clientX: 5000, clientY: 5000 });
    const popover = document.querySelector(
      '.message-context-popover',
    ) as HTMLElement;

    // Then: clampato dentro la viewport
    expect(Number.parseFloat(popover.style.left)).toBeLessThan(
      window.innerWidth,
    );
    expect(Number.parseFloat(popover.style.top)).toBeLessThan(
      window.innerHeight,
    );

    // When: Escape chiude
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.querySelector('.message-context-popover')).toBeNull();

    // When: cambio conversazione chiude il menu aperto
    fireEvent.contextMenu(bubble, { clientX: 100, clientY: 100 });
    expect(document.querySelector('.message-context-popover')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cambia chat' }));
    expect(document.querySelector('.message-context-popover')).toBeNull();

    // When: disabled=true impedisce apertura
    fireEvent.click(screen.getByRole('button', { name: 'Disabilita' }));
    fireEvent.contextMenu(bubble, { clientX: 100, clientY: 100 });
    expect(document.querySelector('.message-context-popover')).toBeNull();
  });

  it('collassa EmojiPicker quando il menu viene chiuso (da scelta emoji o Escape) e riaperto sullo stesso messaggio', () => {
    // Given
    const onReact = vi.fn();
    render(<MenuHarness onReact={onReact} />);
    const bubbleText = screen.getByText('Ciao dal messaggio');

    // When: apre menu, espande EmojiPicker e sceglie un emoji
    fireEvent.contextMenu(bubbleText, { clientX: 80, clientY: 90 });
    fireEvent.click(screen.getByRole('button', { name: 'Altre emoji' }));
    expect(screen.getByTestId('mock-emoji-picker')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '🎉' }));
    expect(document.querySelector('.message-context-popover')).toBeNull();

    // When: riapre sullo stesso messaggio -> picker deve partire chiuso
    fireEvent.contextMenu(bubbleText, { clientX: 80, clientY: 90 });
    expect(screen.queryByTestId('mock-emoji-picker')).toBeNull();
    expect(
      screen
        .getByRole('button', { name: 'Altre emoji' })
        .getAttribute('aria-expanded'),
    ).toBe('false');

    // When: espande di nuovo, chiude con Escape e riapre sullo stesso messaggio
    fireEvent.click(screen.getByRole('button', { name: 'Altre emoji' }));
    expect(screen.getByTestId('mock-emoji-picker')).toBeDefined();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.querySelector('.message-context-popover')).toBeNull();

    fireEvent.contextMenu(bubbleText, { clientX: 80, clientY: 90 });

    // Then: picker ancora chiuso
    expect(screen.queryByTestId('mock-emoji-picker')).toBeNull();
  });

  it('non riapre il menu contestuale dopo il ripristino di disabled o scopeKey', () => {
    // Given
    const FlickerHarness = () => {
      const [scopeKey, setScopeKey] = useState('chat-a');
      const [disabled, setDisabled] = useState(false);
      const toggleDisabled = () => setDisabled(current => !current);
      const toggleScope = () =>
        setScopeKey(current => (current === 'chat-a' ? 'chat-b' : 'chat-a'));
      return (
        <div>
          <button type="button" onClick={toggleDisabled}>
            Alterna disabled
          </button>
          <button type="button" onClick={toggleScope}>
            Alterna chat
          </button>
          <MenuHarness scopeKey={scopeKey} disabled={disabled} />
        </div>
      );
    };
    render(<FlickerHarness />);
    const bubble = document.querySelector('.message')!;

    // When: menu aperto -> disabled diventa true -> disabled torna false
    fireEvent.contextMenu(bubble, { clientX: 100, clientY: 120 });
    expect(document.querySelector('.message-context-popover')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Alterna disabled' }));
    expect(document.querySelector('.message-context-popover')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Alterna disabled' }));

    // Then: il menu resta chiuso
    expect(document.querySelector('.message-context-popover')).toBeNull();

    // When: menu aperto -> cambia chat A -> B -> torna a chat A
    fireEvent.contextMenu(bubble, { clientX: 100, clientY: 120 });
    expect(document.querySelector('.message-context-popover')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Alterna chat' }));
    expect(document.querySelector('.message-context-popover')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Alterna chat' }));

    // Then: il menu resta chiuso
    expect(document.querySelector('.message-context-popover')).toBeNull();
  });

  it('ripristina il focus desktop su trigger non-composer con Escape/esterno ma mai su compositore, reazioni o mobile', () => {
    // Given
    vi.useFakeTimers();
    render(
      <div>
        <button type="button">Azione esterna</button>
        <MenuHarness />
        <div className="conversation-composer">
          <div className="composer">
            <textarea aria-label="Messaggio" />
          </div>
        </div>
      </div>,
    );
    const externalTrigger = screen.getByRole('button', {
      name: 'Azione esterna',
    });
    const composerTextarea = screen.getByLabelText('Messaggio');
    const bubble = document.querySelector('.message')!;

    // When: trigger non-composer a fuoco -> apre desktop e chiude con Escape
    externalTrigger.focus();
    fireEvent.contextMenu(bubble, { clientX: 80, clientY: 90 });
    expect(document.activeElement).toBe(
      document.querySelector('.message-context-popover'),
    );
    fireEvent.keyDown(document, { key: 'Escape' });

    // Then: focus ripristinato sul trigger non-composer
    expect(document.activeElement).toBe(externalTrigger);

    // When: trigger non-composer a fuoco -> apre desktop e reagisce con emoji
    externalTrigger.focus();
    fireEvent.contextMenu(bubble, { clientX: 80, clientY: 90 });
    fireEvent.click(screen.getByRole('button', { name: 'Reagisci con 👍' }));

    // Then: focus NON ripristinato dopo scelta emoji
    expect(document.activeElement).not.toBe(externalTrigger);

    // When: composer textarea a fuoco -> apre desktop e chiude con Escape e poi fuori
    composerTextarea.focus();
    fireEvent.contextMenu(bubble, { clientX: 80, clientY: 90 });
    fireEvent.keyDown(document, { key: 'Escape' });

    // Then: focus NON ripristinato sul composer
    expect(document.activeElement).not.toBe(composerTextarea);

    composerTextarea.focus();
    fireEvent.contextMenu(bubble, { clientX: 80, clientY: 90 });
    fireEvent.pointerDown(externalTrigger);

    // Then
    expect(document.activeElement).not.toBe(composerTextarea);

    // When: trigger non-composer a fuoco -> long-press mobile e chiusura con Escape
    externalTrigger.focus();
    fireEvent.pointerDown(bubble, {
      pointerId: 1,
      pointerType: 'touch',
      clientX: 100,
      clientY: 200,
    });
    act(() => {
      vi.advanceTimersByTime(420);
    });
    fireEvent.keyDown(document, { key: 'Escape' });

    // Then: in modalità mobile il focus NON viene ripristinato
    expect(document.activeElement).not.toBe(externalTrigger);
  });

  it('sopprime il click sintetico fantasma su un bottone figlio subito dopo il long-press touch', () => {
    // Given
    vi.useFakeTimers();
    const onChildClick = vi.fn();
    render(<MenuHarness onChildClick={onChildClick} />);
    const photoButton = screen.getByRole('button', { name: 'Apri foto' });

    // When: long-press touch sul bottone figlio fino all'apertura dell'overlay mobile, poi pointerUp
    fireEvent.pointerDown(photoButton, {
      pointerId: 7,
      pointerType: 'touch',
      clientX: 100,
      clientY: 200,
    });
    act(() => {
      vi.advanceTimersByTime(420);
    });
    expect(
      document.querySelector('.message-context-backdrop.mobile'),
    ).not.toBeNull();
    fireEvent.pointerUp(photoButton, {
      pointerId: 7,
      pointerType: 'touch',
      clientX: 100,
      clientY: 200,
    });

    // When: WebKit emette click sintetico sul bottone figlio dietro l'overlay subito dopo pointerUp
    const ghostClick = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      photoButton.dispatchEvent(ghostClick);
    });

    // Then: il click fantasma viene intercettato in capture phase e non attiva il bottone figlio
    expect(ghostClick.defaultPrevented).toBe(true);
    expect(onChildClick).not.toHaveBeenCalled();
    expect(
      document.querySelector('.message-context-backdrop.mobile'),
    ).not.toBeNull();

    // When: successivo tap sul backdrop chiude l'overlay e un nuovo click dopo 400ms torna normale
    const backdrop = document.querySelector(
      '.message-context-backdrop.mobile',
    )!;
    fireEvent.pointerDown(backdrop, { pointerId: 8, pointerType: 'touch' });
    fireEvent.click(backdrop);
    expect(
      document.querySelector('.message-context-backdrop.mobile'),
    ).toBeNull();

    act(() => {
      vi.advanceTimersByTime(400);
    });
    fireEvent.click(photoButton);
    expect(onChildClick).toHaveBeenCalledTimes(1);
  });

  it('mostra Copia immagine solo su messaggi album con foto caricate e copia la foto indicizzata', () => {
    // Given: messaggio album con 2 foto caricate e clickedPhotoIndex=1
    const albumMessage: Messaggio = {
      id: 'msg-album',
      direzione: 'ricevuto',
      testo: '',
      creatoIl: 1_700_000_000_000,
      album: { id: 'alb-1', count: 2 },
    };
    const onCopyImage = vi.fn();
    const { rerender } = render(
      <MenuHarness
        message={albumMessage}
        albumImages={['blob:photo-1', 'blob:photo-2']}
        clickedPhotoIndex={1}
        onCopyImage={onCopyImage}
      />,
    );
    const bubble = document.querySelector('.message')!;

    // When: apre menu con tasto destro e clicca Copia immagine
    fireEvent.contextMenu(bubble, { clientX: 90, clientY: 90 });
    const copyButton = screen.getByRole('button', { name: 'Copia immagine' });
    fireEvent.click(copyButton);

    // Then: invoca onCopyImage con la seconda foto e chiude il menu
    expect(onCopyImage).toHaveBeenCalledWith('blob:photo-2');
    expect(document.querySelector('.message-context-popover')).toBeNull();

    // When: riapre con albumImages non caricate (vuoto)
    rerender(
      <MenuHarness
        message={albumMessage}
        albumImages={[]}
        onCopyImage={onCopyImage}
      />,
    );
    fireEvent.contextMenu(bubble, { clientX: 90, clientY: 90 });

    // Then: Copia immagine non è visibile
    expect(screen.queryByRole('button', { name: 'Copia immagine' })).toBeNull();

    // When: riapre senza onCopyImage personalizzato -> usa copyImageToClipboard direttamente sulla prima foto
    const copySpy = vi
      .spyOn(clipboardAdapter, 'copyImageToClipboard')
      .mockResolvedValue(undefined);
    rerender(
      <MenuHarness
        message={albumMessage}
        albumImages={['blob:photo-1', 'blob:photo-2']}
      />,
    );
    fireEvent.contextMenu(bubble, { clientX: 90, clientY: 90 });
    fireEvent.click(screen.getByRole('button', { name: 'Copia immagine' }));

    // Then
    expect(copySpy).toHaveBeenCalledWith('blob:photo-1');
  });

  it('supporta in modo estensibile l’azione opzionale onTogglePin (fissa/rimuovi dai fissati)', () => {
    // Given
    const onTogglePin = vi.fn();
    const { rerender } = render(
      <MenuHarness isPinned={false} onTogglePin={onTogglePin} />,
    );
    const bubble = document.querySelector('.message')!;

    // When: messaggio non fissato
    fireEvent.contextMenu(bubble, { clientX: 80, clientY: 80 });
    fireEvent.click(screen.getByRole('button', { name: 'Fissa messaggio' }));

    // Then
    expect(onTogglePin).toHaveBeenCalledWith(sampleMessage);
    expect(document.querySelector('.message-context-popover')).toBeNull();

    // When: messaggio già fissato
    rerender(<MenuHarness isPinned={true} onTogglePin={onTogglePin} />);
    fireEvent.contextMenu(bubble, { clientX: 80, clientY: 80 });
    fireEvent.click(
      screen.getByRole('button', { name: 'Rimuovi dai fissati' }),
    );

    // Then
    expect(onTogglePin).toHaveBeenCalledTimes(2);

    // When: pinDisabled=true -> pulsante disabilitato e nessun callback
    rerender(
      <MenuHarness
        isPinned={false}
        pinDisabled={true}
        onTogglePin={onTogglePin}
      />,
    );
    fireEvent.contextMenu(bubble, { clientX: 80, clientY: 80 });
    const disabledPinBtn = screen.getByRole('button', {
      name: 'Fissa messaggio',
    }) as HTMLButtonElement;
    expect(disabledPinBtn.disabled).toBe(true);
    fireEvent.click(disabledPinBtn);
    expect(onTogglePin).toHaveBeenCalledTimes(2);
  });

  it('mostra estrattoRisposta nella bolla di anteprima mobile per vocali, file e contatti condivisi senza testo', () => {
    // Given: messaggi non testuali (vocale, file, contatto condiviso) con testo vuoto
    vi.useFakeTimers();
    const voiceMessage: Messaggio = {
      id: 'msg-voice',
      direzione: 'ricevuto',
      testo: '',
      creatoIl: 1_700_000_000_000,
      vocale: {
        blobId: 'voice-blob-1',
        key: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        iv: 'AAAAAAAAAAAAAAAA',
        sha256: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        mimeType: 'audio/webm;codecs=opus',
        durationMs: 12_000,
        sizeBytes: 4096,
        waveform: [10, 40, 80, 30],
      },
    };
    const fileMessage: Messaggio = {
      id: 'msg-file',
      direzione: 'ricevuto',
      testo: '',
      creatoIl: 1_700_000_000_000,
      file: {
        id: 'file-1',
        name: 'verbale.pdf',
        mimeType: 'application/pdf',
        size: 2048,
      },
    };
    const contactMessage: Messaggio = {
      id: 'msg-contact',
      direzione: 'ricevuto',
      testo: '',
      creatoIl: 1_700_000_000_000,
      contattoCondiviso: {
        tacitusId: bobId,
        nickname: 'Bob',
      },
    };

    const cases: Array<{ message: Messaggio; expected: string }> = [
      { message: voiceMessage, expected: 'Messaggio vocale' },
      { message: fileMessage, expected: 'File: verbale.pdf' },
      { message: contactMessage, expected: 'Contatto: Bob' },
    ];

    for (const item of cases) {
      const { unmount } = render(<MenuHarness message={item.message} />);
      const bubble = document.querySelector('.message')!;

      // When: long-press mobile sul messaggio non testuale
      fireEvent.pointerDown(bubble, {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 100,
        clientY: 200,
      });
      act(() => {
        vi.advanceTimersByTime(420);
      });

      // Then: l'anteprima mobile non è mai vuota e mostra estrattoRisposta
      const previewParagraph = document.querySelector(
        '.message-context-preview .message p',
      );
      expect(previewParagraph?.textContent).toBe(item.expected);
      unmount();
    }
  });
});

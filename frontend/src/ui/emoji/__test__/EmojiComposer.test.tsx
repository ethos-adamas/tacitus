import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as emojiModule from '../emoji';
import EmojiComposer from '../EmojiComposer';

const renderComposer = (
  props: Partial<React.ComponentProps<typeof EmojiComposer>> = {},
) =>
  render(
    <EmojiComposer
      value="abc"
      maxLength={100}
      placeholder="Scrivi"
      disabled={false}
      theme="light"
      attachment={<span>allegato</span>}
      onFiles={vi.fn()}
      onFilesError={vi.fn()}
      onChange={vi.fn()}
      onSend={vi.fn()}
      {...props}
    />,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('consegna le immagini incollate senza modificare testo e selezione', () => {
  // Given
  const onFiles = vi.fn();
  const onChange = vi.fn();
  renderComposer({ onFiles, onChange });
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  textarea.setSelectionRange(1, 2);
  const file = new File(['png'], 'foto.png', { type: 'image/png' });

  // When
  const event = createEvent.paste(textarea, {
    clipboardData: { files: [file], items: [] },
  });
  fireEvent(textarea, event);

  // Then
  expect(event.defaultPrevented).toBe(true);
  expect(onFiles).toHaveBeenCalledWith([file]);
  expect(onChange).not.toHaveBeenCalled();
  expect(textarea.selectionStart).toBe(1);
  expect(textarea.selectionEnd).toBe(2);
});

it('usa gli item come fallback e consegna una sola volta il file', () => {
  // Given
  const onFiles = vi.fn();
  renderComposer({ onFiles });
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  const file = new File(['png'], 'foto.png', { type: 'image/png' });
  const item = { kind: 'file', getAsFile: () => file };

  // When
  fireEvent.paste(textarea, {
    clipboardData: { files: [], items: [item] },
  });

  // Then
  expect(onFiles).toHaveBeenCalledTimes(1);
  expect(onFiles).toHaveBeenCalledWith([file]);
});

it('lascia il testo al paste nativo quando la clipboard contiene solo testo', () => {
  // Given
  const onFiles = vi.fn();
  const onChange = vi.fn();
  renderComposer({ onFiles, onChange });
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  const event = createEvent.paste(textarea, {
    clipboardData: {
      files: [],
      items: [{ kind: 'string' }],
    },
  });

  // When
  fireEvent(textarea, event);

  // Then
  expect(event.defaultPrevented).toBe(false);
  expect(onFiles).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
});

it('rifiuta il gruppo se un item non è leggibile', () => {
  // Given
  const onFiles = vi.fn();
  const onFilesError = vi.fn();
  renderComposer({ onFiles, onFilesError });
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  const file = new File(['png'], 'foto.png', { type: 'image/png' });

  // When
  const event = createEvent.paste(textarea, {
    clipboardData: {
      files: [],
      items: [
        { kind: 'file', getAsFile: () => file },
        { kind: 'file', getAsFile: () => null },
      ],
    },
  });
  fireEvent(textarea, event);

  // Then
  expect(event.defaultPrevented).toBe(true);
  expect(onFiles).not.toHaveBeenCalled();
  expect(onFilesError).toHaveBeenCalledOnce();
});

it('non intercetta il paste quando il campo è disabilitato', () => {
  // Given
  const onFiles = vi.fn();
  renderComposer({ disabled: true, onFiles });
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  const file = new File(['png'], 'foto.png', { type: 'image/png' });

  // When
  const event = createEvent.paste(textarea, {
    clipboardData: { files: [file], items: [] },
  });
  fireEvent(textarea, event);

  // Then
  expect(event.defaultPrevented).toBe(false);
  expect(onFiles).not.toHaveBeenCalled();
});

it('mantiene il focus nella textarea su mousedown e touchend del pulsante Invia evitando la chiusura della tastiera iOS', () => {
  // Given: textarea attiva con testo pronto da inviare
  const onSend = vi.fn();
  renderComposer({ value: 'Ciao bro', onSend });
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  const sendButton = screen.getByRole('button', {
    name: 'Invia',
  }) as HTMLButtonElement;
  vi.spyOn(sendButton, 'getBoundingClientRect').mockReturnValue({
    top: 500,
    left: 300,
    right: 344,
    bottom: 544,
    width: 44,
    height: 44,
    x: 300,
    y: 500,
    toJSON: () => ({}),
  });
  textarea.focus();
  expect(document.activeElement).toBe(textarea);

  // When: mousedown su Invia (desktop / pointer)
  const mouseDownEvent = createEvent.mouseDown(sendButton);
  fireEvent(sendButton, mouseDownEvent);

  // Then: previene il furto di focus dalla textarea
  expect(mouseDownEvent.defaultPrevented).toBe(true);

  // When: tap touch su Invia dentro i bounds del pulsante mentre la textarea ha focus
  fireEvent.touchStart(sendButton, {
    changedTouches: [{ identifier: 7, clientX: 320, clientY: 520 }],
  });
  const touchEndEvent = createEvent.touchEnd(sendButton, {
    changedTouches: [{ identifier: 7, clientX: 322, clientY: 522 }],
  });
  fireEvent(sendButton, touchEndEvent);

  // Then: preventDefault blocca blur/click sintetico iOS, invia una volta e lascia il focus nella textarea
  expect(touchEndEvent.defaultPrevented).toBe(true);
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(textarea);

  // When: il dito si trascina fuori dal pulsante Invia prima di rilasciare
  fireEvent.touchStart(sendButton, {
    changedTouches: [{ identifier: 8, clientX: 320, clientY: 520 }],
  });
  const cancelledTouchEnd = createEvent.touchEnd(sendButton, {
    changedTouches: [{ identifier: 8, clientX: 100, clientY: 100 }],
  });
  fireEvent(sendButton, cancelledTouchEnd);

  // Then: non invia il messaggio
  expect(cancelledTouchEnd.defaultPrevented).toBe(false);
  expect(onSend).toHaveBeenCalledTimes(1);
});

it('lascia gestire il click nativo al tap touch quando la textarea non ha focus (es. album pronto)', () => {
  // Given: textarea non focalizzata ma invio abilitato tramite album pronto
  const onSend = vi.fn();
  renderComposer({ value: '', canSendWithoutText: true, onSend });
  const sendButton = screen.getByRole('button', { name: 'Invia' });

  // When: tap touch su Invia senza focus nella textarea
  fireEvent.touchStart(sendButton, {
    changedTouches: [{ identifier: 1, clientX: 10, clientY: 10 }],
  });
  const touchEndEvent = createEvent.touchEnd(sendButton, {
    changedTouches: [{ identifier: 1, clientX: 10, clientY: 10 }],
  });
  fireEvent(sendButton, touchEndEvent);

  // Then: non intercetta il touchEnd, lasciando il click normale
  expect(touchEndEvent.defaultPrevented).toBe(false);
  expect(onSend).not.toHaveBeenCalled();

  fireEvent.click(sendButton);
  expect(onSend).toHaveBeenCalledTimes(1);
});

it('espone etichette accessibili in italiano sul pulsante emoji', () => {
  // Given / When
  renderComposer();

  // Then
  expect(screen.getByRole('button', { name: 'Scegli un’emoji' })).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Choose an emoji' })).toBeNull();
});

it('chiude il selettore emoji quando si passa col mouse o si interagisce su .composer-attachment evitando sovrapposizioni', () => {
  // Given
  class TestPointerEvent extends MouseEvent {
    readonly pointerType: string;
    constructor(
      type: string,
      init: MouseEventInit & { pointerType?: string } = {},
    ) {
      super(type, init);
      this.pointerType = init.pointerType ?? 'mouse';
    }
  }
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  const { container } = renderComposer({
    attachment: <button type="button">Allega</button>,
  });
  const emojiToggle = screen.getByRole('button', { name: 'Scegli un’emoji' });
  const attachmentSlot = container.querySelector('.composer-attachment')!;

  // When: apre il selettore emoji e passa con il mouse su .composer-attachment
  fireEvent.click(emojiToggle);
  expect(emojiToggle.getAttribute('aria-expanded')).toBe('true');
  fireEvent.pointerEnter(attachmentSlot, { pointerType: 'mouse' });

  // Then: il selettore emoji si chiude
  expect(emojiToggle.getAttribute('aria-expanded')).toBe('false');

  // When: riapre il selettore emoji e riceve pointerdown dentro .composer-attachment
  fireEvent.click(emojiToggle);
  expect(emojiToggle.getAttribute('aria-expanded')).toBe('true');
  fireEvent.pointerDown(attachmentSlot, { pointerType: 'touch' });

  // Then: il selettore emoji si chiude
  expect(emojiToggle.getAttribute('aria-expanded')).toBe('false');
});

it('chiude i suggerimenti shortcode (.emoji-suggestions) quando si interagisce con .composer-attachment', async () => {
  // Given: suggerimenti shortcode aperti nel compositore
  class TestPointerEvent extends MouseEvent {
    readonly pointerType: string;
    constructor(
      type: string,
      init: MouseEventInit & { pointerType?: string } = {},
    ) {
      super(type, init);
      this.pointerType = init.pointerType ?? 'mouse';
    }
  }
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  vi.spyOn(emojiModule, 'searchEmoji').mockResolvedValue([
    {
      unicode: '😄',
      baseUnicode: '😄',
      shortcode: 'smile',
      annotation: 'grinning face with smiling eyes',
    },
  ]);

  const { container } = renderComposer({
    value: '',
    attachment: <button type="button">Allega</button>,
  });
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  const attachmentSlot = container.querySelector('.composer-attachment')!;

  const triggerSuggestions = async () => {
    fireEvent.change(textarea, { target: { value: ':sm', selectionStart: 3 } });
    await waitFor(() =>
      expect(
        screen.getByRole('listbox', { name: 'Suggerimenti emoji' }),
      ).toBeDefined(),
    );
  };

  // When: hover mouse su .composer-attachment
  await triggerSuggestions();
  fireEvent.pointerEnter(attachmentSlot, { pointerType: 'mouse' });

  // Then: chiude .emoji-suggestions
  expect(
    screen.queryByRole('listbox', { name: 'Suggerimenti emoji' }),
  ).toBeNull();

  // When: pointerdown touch su .composer-attachment
  await triggerSuggestions();
  fireEvent.pointerDown(attachmentSlot, { pointerType: 'touch' });

  // Then: chiude .emoji-suggestions
  expect(
    screen.queryByRole('listbox', { name: 'Suggerimenti emoji' }),
  ).toBeNull();

  // When: attivazione da tastiera (Enter) su .composer-attachment
  await triggerSuggestions();
  fireEvent.keyDown(attachmentSlot, { key: 'Enter' });

  // Then: chiude .emoji-suggestions
  expect(
    screen.queryByRole('listbox', { name: 'Suggerimenti emoji' }),
  ).toBeNull();
});

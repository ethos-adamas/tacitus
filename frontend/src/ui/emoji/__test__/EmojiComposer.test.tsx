import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { readEmojiUsageCounts } from '../../../infrastructure/emoji/emojiFrequency';
import * as emojiModule from '../emoji';
import EmojiComposer from '../EmojiComposer';

vi.mock('emoji-picker-element/picker', () => ({
  default: class MockEmojiPicker {
    constructor() {
      return document.createElement('div');
    }
  },
}));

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
  expect(onFilesError).toHaveBeenCalledWith(
    new Error('Immagine negli appunti non leggibile.'),
  );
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

it('registra la frequenza in localStorage quando l emoji viene scelta da EmojiPicker senza doppio incremento su IndexedDB', async () => {
  // Given
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  });
  const onChange = vi.fn();
  const rememberSpy = vi
    .spyOn(emojiModule, 'rememberEmoji')
    .mockResolvedValue(undefined);
  const { container } = renderComposer({ value: 'ciao ', onChange });
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  textarea.setSelectionRange(5, 5);

  // When: apre il picker e seleziona 🌚
  fireEvent.click(screen.getByRole('button', { name: 'Scegli un’emoji' }));
  await waitFor(() => {
    expect(
      container.querySelector('.emoji-picker-panel')?.firstElementChild,
    ).not.toBeNull();
  });
  const pickerNode = container.querySelector(
    '.emoji-picker-panel',
  )!.firstElementChild!;
  pickerNode.dispatchEvent(
    new CustomEvent('emoji-click', { detail: { unicode: '🌚' } }),
  );

  // Then: inserisce 🌚, registra in localStorage e non richiama rememberEmoji (già contato da emoji-picker)
  expect(onChange).toHaveBeenCalledWith('ciao 🌚');
  expect(readEmojiUsageCounts()['🌚']).toBe(1);
  expect(rememberSpy).not.toHaveBeenCalled();
});

it('delega i tasti a onBeforeKeyDown e imposta gli attributi ARIA combobox sulla textarea solo a listbox aperta', () => {
  // Given: un menu esterno (es. menzioni) gestisce i tasti prima del compositore
  const onSend = vi.fn();
  const onEscapeWhenIdle = vi.fn();
  const onBeforeKeyDown = vi.fn(event => {
    if (event.key === 'Enter' || event.key === 'Escape') {
      event.preventDefault();
      return true;
    }
    return false;
  });
  const { rerender } = renderComposer({
    value: '@al',
    ariaControls: 'mention-listbox-id',
    ariaExpanded: true,
    ariaActiveDescendant: 'mention-suggestion-1',
    onBeforeKeyDown,
    onEscapeWhenIdle,
    onSend,
  });
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;

  // Then: gli attributi ARIA combobox riflettono il menu esterno
  expect(textarea.getAttribute('role')).toBe('combobox');
  expect(textarea.getAttribute('aria-autocomplete')).toBe('list');
  expect(textarea.getAttribute('aria-controls')).toBe('mention-listbox-id');
  expect(textarea.getAttribute('aria-expanded')).toBe('true');
  expect(textarea.getAttribute('aria-activedescendant')).toBe(
    'mention-suggestion-1',
  );

  // When: Enter ed Escape sono intercettati da onBeforeKeyDown
  fireEvent.keyDown(textarea, { key: 'Enter' });
  fireEvent.keyDown(textarea, { key: 'Escape' });

  // Then: non invia il messaggio e non invoca onEscapeWhenIdle
  expect(onBeforeKeyDown).toHaveBeenCalledTimes(2);
  expect(onSend).not.toHaveBeenCalled();
  expect(onEscapeWhenIdle).not.toHaveBeenCalled();

  // When: onBeforeKeyDown restituisce false (menu chiuso)
  onBeforeKeyDown.mockReturnValue(false);
  rerender(
    <EmojiComposer
      value="ciao"
      maxLength={100}
      placeholder="Scrivi"
      disabled={false}
      theme="light"
      ariaControls={undefined}
      ariaExpanded={false}
      ariaActiveDescendant={undefined}
      onBeforeKeyDown={onBeforeKeyDown}
      onEscapeWhenIdle={onEscapeWhenIdle}
      onChange={vi.fn()}
      onSend={onSend}
    />,
  );
  fireEvent.keyDown(textarea, { key: 'Enter' });
  fireEvent.keyDown(textarea, { key: 'Escape' });

  // Then: omette gli attributi combobox quando chiuso e riprende il comportamento standard
  expect(textarea.getAttribute('role')).toBeNull();
  expect(textarea.getAttribute('aria-autocomplete')).toBeNull();
  expect(textarea.getAttribute('aria-controls')).toBeNull();
  expect(textarea.getAttribute('aria-expanded')).toBeNull();
  expect(textarea.getAttribute('aria-activedescendant')).toBeNull();
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onEscapeWhenIdle).toHaveBeenCalledTimes(1);
});

it('riporta la selezione nei limiti quando una ricerca emoji asincrona restringe i risultati ed espone ARIA combobox valido', async () => {
  // Given: prima ricerca con 3 suggerimenti, seconda ricerca in-flight che si restringe a 1 solo risultato
  let resolveSecondSearch:
    ((matches: emojiModule.EmojiSuggestion[]) => void) | undefined;
  const searchSpy = vi
    .spyOn(emojiModule, 'searchEmoji')
    .mockResolvedValueOnce([
      {
        unicode: '🥮',
        baseUnicode: '🥮',
        shortcode: 'moon_cake',
        annotation: 'moon cake',
      },
      {
        unicode: '🌕',
        baseUnicode: '🌕',
        shortcode: 'full_moon',
        annotation: 'full moon',
      },
      {
        unicode: '🌚',
        baseUnicode: '🌚',
        shortcode: 'new_moon_with_face',
        annotation: 'new moon face',
      },
    ])
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveSecondSearch = resolve;
        }),
    );
  const rememberSpy = vi
    .spyOn(emojiModule, 'rememberEmoji')
    .mockResolvedValue(undefined);
  const onChange = vi.fn();
  const { rerender } = renderComposer({ value: '', onChange });
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;

  // When: apre 3 suggerimenti per :mo
  fireEvent.change(textarea, { target: { value: ':mo', selectionStart: 3 } });
  rerender(
    <EmojiComposer
      value=":mo"
      maxLength={100}
      placeholder="Scrivi"
      disabled={false}
      theme="light"
      onChange={onChange}
      onSend={vi.fn()}
    />,
  );
  const listbox = await screen.findByRole('listbox', {
    name: 'Suggerimenti emoji',
  });

  // Then: la listbox ha id stabile collegato da aria-controls con role="combobox"
  expect(listbox.id).not.toBe('');
  expect(textarea.getAttribute('role')).toBe('combobox');
  expect(textarea.getAttribute('aria-autocomplete')).toBe('list');
  expect(textarea.getAttribute('aria-controls')).toBe(listbox.id);
  expect(textarea.getAttribute('aria-expanded')).toBe('true');
  expect(textarea.getAttribute('aria-activedescendant')).toBe(
    'emoji-suggestion-0',
  );

  // When: avvia la seconda ricerca per :moo e intanto si sposta all indice 2 sui risultati ancora visibili
  fireEvent.change(textarea, { target: { value: ':moo', selectionStart: 4 } });
  rerender(
    <EmojiComposer
      value=":moo"
      maxLength={100}
      placeholder="Scrivi"
      disabled={false}
      theme="light"
      onChange={onChange}
      onSend={vi.fn()}
    />,
  );
  fireEvent.keyDown(textarea, { key: 'ArrowDown' });
  fireEvent.keyDown(textarea, { key: 'ArrowDown' });
  expect(textarea.getAttribute('aria-activedescendant')).toBe(
    'emoji-suggestion-2',
  );

  // When: la seconda ricerca si risolve con un solo elemento e l utente preme Tab
  resolveSecondSearch?.([
    {
      unicode: '🌚',
      baseUnicode: '🌚',
      shortcode: 'new_moon_with_face',
      annotation: 'new moon face',
    },
  ]);
  await waitFor(() => {
    expect(screen.getAllByRole('option')).toHaveLength(1);
  });
  expect(textarea.getAttribute('aria-activedescendant')).toBe(
    'emoji-suggestion-0',
  );
  const tabEvent = createEvent.keyDown(textarea, { key: 'Tab' });
  fireEvent(textarea, tabEvent);

  // Then: nessun crash, inserisce 🌚, richiama rememberEmoji e chiude il combobox
  expect(searchSpy).toHaveBeenCalledTimes(2);
  expect(tabEvent.defaultPrevented).toBe(true);
  expect(onChange).toHaveBeenLastCalledWith('🌚');
  expect(rememberSpy).toHaveBeenCalledWith('🌚');
  expect(textarea.getAttribute('role')).toBeNull();
  expect(textarea.getAttribute('aria-expanded')).toBeNull();
  expect(textarea.getAttribute('aria-controls')).toBeNull();
});

it('notifica onCursorChange su focus, click, select, change e inserimento emoji', async () => {
  // Given
  const onCursorChange = vi.fn();
  const rafCallbacks: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafCallbacks.push(cb);
    return rafCallbacks.length;
  });
  const { container } = renderComposer({ value: 'ciao mondo', onCursorChange });
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;

  // When: focus, click, select e change in posizioni diverse del cursore
  textarea.setSelectionRange(4, 4);
  fireEvent.focus(textarea);
  textarea.setSelectionRange(2, 2);
  fireEvent.click(textarea);
  textarea.setSelectionRange(7, 7);
  fireEvent.select(textarea);
  fireEvent.change(textarea, {
    target: { value: 'ciao! mondo', selectionStart: 5 },
  });

  // And: inserimento emoji dal picker alla posizione corrente (5 -> 5 + '🌚'.length = 7)
  textarea.setSelectionRange(5, 5);
  fireEvent.click(screen.getByRole('button', { name: 'Scegli un’emoji' }));
  await waitFor(() => {
    expect(
      container.querySelector('.emoji-picker-panel')?.firstElementChild,
    ).not.toBeNull();
  });
  const pickerNode = container.querySelector(
    '.emoji-picker-panel',
  )!.firstElementChild!;
  pickerNode.dispatchEvent(
    new CustomEvent('emoji-click', { detail: { unicode: '🌚' } }),
  );
  while (rafCallbacks.length) {
    rafCallbacks.shift()?.(0);
  }

  // Then
  expect(onCursorChange.mock.calls.map(call => call[0])).toEqual([
    4, 2, 7, 5, 5, 7, 7,
  ]);
});

it('aggiunge la classe composer-recording-locked quando la registrazione vocale è bloccata (rightAction=null o isRecordingLocked=true)', () => {
  // Given: compositore in registrazione hold-to-record (rightAction presente)
  const { container, rerender } = renderComposer({
    isRecording: true,
    recordingBar: <div className="voice-recorder-bar" data-locked="false" />,
    rightAction: <button type="button">Mic</button>,
  });
  const composerEl = container.querySelector('.composer')!;

  // Then: ha composer-recording ma non composer-recording-locked
  expect(composerEl.classList.contains('composer-recording')).toBe(true);
  expect(composerEl.classList.contains('composer-recording-locked')).toBe(
    false,
  );

  // When: la registrazione viene bloccata (rightAction=null come da MessageComposer)
  rerender(
    <EmojiComposer
      value=""
      maxLength={100}
      placeholder="Scrivi"
      disabled={false}
      theme="light"
      attachment={<span>allegato</span>}
      isRecording={true}
      recordingBar={<div className="voice-recorder-bar" data-locked="true" />}
      rightAction={null}
      onChange={vi.fn()}
      onSend={vi.fn()}
    />,
  );

  // Then: applica composer-recording-locked per espandere la barra a tutta larghezza
  expect(composerEl.classList.contains('composer-recording-locked')).toBe(true);

  // When: esplicitamente isRecordingLocked=true anche con rightAction undefined
  rerender(
    <EmojiComposer
      value=""
      maxLength={100}
      placeholder="Scrivi"
      disabled={false}
      theme="light"
      isRecording={true}
      isRecordingLocked={true}
      recordingBar={<div className="voice-recorder-bar" data-locked="true" />}
      onChange={vi.fn()}
      onSend={vi.fn()}
    />,
  );
  expect(composerEl.classList.contains('composer-recording-locked')).toBe(true);
});

it('applica il formato solo al testo selezionato dalla tastiera e dal menu', () => {
  // Given
  const onChange = vi.fn();
  renderComposer({ onChange, value: 'ciao sole' });
  const field = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  field.focus();
  field.setSelectionRange(5, 9);
  // When
  fireEvent.click(field);
  fireEvent.click(screen.getByRole('button', { name: 'Barrato' }));
  fireEvent.keyDown(field, { key: 'b', ctrlKey: true });
  // Then
  expect(onChange.mock.calls).toEqual([['ciao ~~sole~~'], ['ciao **sole**']]);
});

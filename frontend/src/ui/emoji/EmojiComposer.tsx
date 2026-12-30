import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  type TouchEvent as ReactTouchEvent,
} from 'react';
import {
  EMOJI_DATA_SOURCE,
  findShortcodeToken,
  rememberEmoji,
  replaceToken,
  searchEmoji,
  type EmojiSuggestion,
  type ShortcodeToken,
} from './emoji';
import { recordEmojiUsage } from '../../infrastructure/emoji/emojiFrequency';
import type { Tema } from '../../domain/preferenze';
import { Smile } from 'lucide-react';
import { Button } from '../kit/Button';
import { TextArea } from '../kit/Fields';
import { keyboardFormat } from './textFormats';
import { FormatSelection } from './FormatSelection';
import EmojiPicker from '../kit/EmojiPicker';
import { StickerPicker } from '../conversation/StickerPicker';
import { OpenStickers } from './openStickers';

const nativeTextareaSizing = globalThis.CSS?.supports?.(
  'field-sizing',
  'content',
);

type Props = {
  canSendWithoutText?: boolean;
  disabled: boolean;
  maxLength: number;
  placeholder: string;
  theme: Tema;
  value: string;
  attachment?: ReactNode;
  onSticker?: (file: File) => void;
  pickerScope?: string;
  isRecording?: boolean;
  isRecordingLocked?: boolean;
  recordingBar?: ReactNode;
  rightAction?: ReactNode;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  ariaControls?: string;
  ariaExpanded?: boolean;
  ariaActiveDescendant?: string;
  onBeforeKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  onCursorChange?: (cursor: number) => void;
  onFiles?: (files: File[]) => void;
  onFilesError?: (reason: unknown) => void;
  onFocus?: () => void;
  onEscapeWhenIdle?: () => void;
  onChange: (value: string) => void;
  onSend: () => void;
};

type SuggestionButtonProps = {
  index: number;
  selected: boolean;
  suggestion: EmojiSuggestion;
  onChoose: (suggestion: EmojiSuggestion) => void;
};

const SuggestionButton = ({
  index,
  onChoose,
  selected,
  suggestion,
}: SuggestionButtonProps) => {
  const choose = () => onChoose(suggestion);
  return (
    <Button
      type="button"
      variant="ghost"
      role="option"
      aria-selected={selected}
      id={`emoji-suggestion-${index}`}
      className={selected ? 'selected' : undefined}
      onClick={choose}>
      <span>{suggestion.unicode}</span>
      <span>
        <strong>:{suggestion.shortcode}:</strong>
        <small>{suggestion.annotation}</small>
      </span>
    </Button>
  );
};

const EmojiComposer = ({
  ariaActiveDescendant,
  ariaControls,
  ariaExpanded = false,
  canSendWithoutText = false,
  disabled,
  inputRef,
  isRecording = false,
  isRecordingLocked,
  maxLength,
  placeholder,
  recordingBar,
  rightAction,
  theme,
  value,
  attachment,
  onSticker,
  pickerScope,
  onBeforeKeyDown,
  onCursorChange,
  onEscapeWhenIdle,
  onFiles,
  onFilesError,
  onFocus,
  onChange,
  onSend,
}: Props) => {
  const emojiListboxId = useId();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [initialTab, setInitialTab] = useState<'Emoji' | 'Sticker'>('Emoji');
  const [lastPickerScope, setLastPickerScope] = useState(pickerScope);
  if (lastPickerScope !== pickerScope) {
    setLastPickerScope(pickerScope);
    setPickerOpen(false);
  }
  const [suggestions, setSuggestions] = useState<EmojiSuggestion[]>([]);
  const [token, setToken] = useState<ShortcodeToken>();
  const [selected, setSelected] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const selectionRef = useRef({ start: value.length, end: value.length });
  const searchRef = useRef(0);
  const sendTouchRef = useRef<
    { identifier: number; keepFocus: boolean } | undefined
  >(undefined);
  const pickerVisible = pickerOpen && !disabled && !isRecording;
  // A transfer can temporarily remove onSticker. Keep the same picker mounted
  // until the user actually switches conversations or closes the panel.
  const mediaPicker = pickerScope !== undefined;
  const visibleSuggestions = disabled || isRecording ? [] : suggestions;
  const safeSelected =
    visibleSuggestions.length > 0
      ? Math.min(selected, visibleSuggestions.length - 1)
      : 0;
  const sendDisabled = disabled || (!value.trim() && !canSendWithoutText);

  const setTextareaRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      textareaRef.current = node;
      if (inputRef) inputRef.current = node;
    },
    [inputRef],
  );

  const rememberSelection = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    selectionRef.current = {
      start: textarea.selectionStart,
      end: textarea.selectionEnd,
    };
    setHasSelection(textarea.selectionEnd > textarea.selectionStart);
    onCursorChange?.(textarea.selectionStart);
    if (
      suggestions.length > 0 &&
      !findShortcodeToken(textarea.value, textarea.selectionStart)
    ) {
      setSuggestions([]);
      setToken(undefined);
    }
  };

  const handleFocus = () => {
    rememberSelection();
    onFocus?.();
  };

  const focusAt = (cursor: number) => {
    requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true });
      textareaRef.current?.setSelectionRange(cursor, cursor);
      selectionRef.current = { start: cursor, end: cursor };
      onCursorChange?.(cursor);
    });
  };

  const insert = (
    unicode: string,
    replacement: ShortcodeToken | null | undefined = token,
  ): boolean => {
    const selection = selectionRef.current;
    const next = replacement
      ? replaceToken(value, replacement, unicode)
      : `${value.slice(0, selection.start)}${unicode}${value.slice(selection.end)}`;
    if (next.length > maxLength) return false;
    const cursor = (replacement?.start ?? selection.start) + unicode.length;
    onChange(next);
    onCursorChange?.(cursor);
    setSuggestions([]);
    setToken(undefined);
    setPickerOpen(false);
    focusAt(cursor);
    return true;
  };
  const insertFromPicker = (unicode: string) => {
    if (insert(unicode, null)) {
      recordEmojiUsage(unicode);
    }
  };

  const chooseSuggestion = (suggestion: EmojiSuggestion) => {
    if (insert(suggestion.unicode)) {
      void rememberEmoji(suggestion.baseUnicode);
    }
  };

  const updateSuggestions = async (next: string, cursor: number) => {
    const currentSearch = ++searchRef.current;
    const nextToken = findShortcodeToken(next, cursor);
    if (!nextToken && !token && !suggestions.length && !pickerOpen) return;
    setToken(nextToken);
    setSelected(0);
    setPickerOpen(false);
    if (!nextToken) {
      setSuggestions([]);
      return;
    }
    try {
      const matches = await searchEmoji(nextToken.query);
      if (searchRef.current === currentSearch) {
        setSuggestions(matches);
        setSelected(0);
      }
    } catch {
      if (searchRef.current === currentSearch) {
        setSuggestions([]);
        setSelected(0);
      }
    }
  };

  const formatSelection = (marker: string) => {
    const { start, end } = selectionRef.current;
    if (start === end || !value.slice(start, end).trim()) return;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const text = value.slice(start, end);
    const wrapped = before.endsWith(marker) && after.startsWith(marker);
    const next = wrapped
      ? before.slice(0, -marker.length) + text + after.slice(marker.length)
      : before +
        text.replace(
          /^(\s*)(.+?)(\s*)$/gm,
          (_, left, inner, right) => left + marker + inner + marker + right,
        ) +
        after;
    if (next.length > maxLength) return;
    onChange(next);
    setHasSelection(false);
    focusAt(next.length - after.length + (wrapped ? marker.length : 0));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.nativeEvent.isComposing &&
      event.currentTarget.selectionStart !== event.currentTarget.selectionEnd
    ) {
      const marker = keyboardFormat(event.key);
      if (marker) {
        event.preventDefault();
        rememberSelection();
        formatSelection(marker);
        return;
      }
    }
    if (onBeforeKeyDown?.(event)) {
      return;
    }
    if (visibleSuggestions.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        setSelected(
          current =>
            (Math.min(current, visibleSuggestions.length - 1) +
              direction +
              visibleSuggestions.length) %
            visibleSuggestions.length,
        );
        return;
      }
      if (
        (event.key === 'Enter' || event.key === 'Tab') &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        const chosen = visibleSuggestions[safeSelected];
        if (chosen) {
          chooseSuggestion(chosen);
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setSuggestions([]);
        setToken(undefined);
        return;
      }
    }
    if (event.key === 'Escape' && pickerOpen) {
      event.preventDefault();
      setPickerOpen(false);
    } else if (event.key === 'Escape' && onEscapeWhenIdle) {
      event.preventDefault();
      onEscapeWhenIdle();
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      onSend();
    }
  };

  const showPicker = (tab: 'Emoji' | 'Sticker') => {
    rememberSelection();
    ++searchRef.current;
    setSuggestions([]);
    setToken(undefined);
    setInitialTab(tab);
    setPickerOpen(true);
  };

  const togglePicker = () =>
    pickerOpen ? setPickerOpen(false) : showPicker('Emoji');
  const openStickers = () => showPicker('Sticker');
  const closePicker = () => {
    setPickerOpen(false);
    textareaRef.current?.focus({ preventScroll: true });
  };
  const chooseSticker = (file: File) => {
    closePicker();
    onSticker?.(file);
  };

  const changeMessage = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const textarea = event.target;
    selectionRef.current = {
      start: textarea.selectionStart,
      end: textarea.selectionEnd,
    };
    setHasSelection(false);
    onChange(textarea.value);
    onCursorChange?.(textarea.selectionStart);
    void updateSuggestions(textarea.value, textarea.selectionStart);
  };

  const pasteFiles = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (disabled || !onFiles) return;
    const clipboard = event.clipboardData;
    const files = Array.from(clipboard.files);
    if (files.length) {
      event.preventDefault();
      onFiles(files);
      return;
    }
    const fileItems = Array.from(clipboard.items).filter(
      item => item.kind === 'file',
    );
    if (!fileItems.length) return;
    const itemFiles = fileItems.map(item => item.getAsFile());
    event.preventDefault();
    if (itemFiles.some(file => file === null)) {
      onFilesError?.(new Error('Immagine negli appunti non leggibile.'));
      return;
    }
    onFiles(itemFiles.filter((file): file is File => file !== null));
  };

  const resizeTextarea = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    // Older browsers only need a full measurement between the two height limits.
    if (
      (textarea.style.height === '48px' &&
        textarea.scrollHeight <= textarea.clientHeight) ||
      (textarea.style.height === '144px' &&
        textarea.scrollHeight > textarea.clientHeight)
    )
      return;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.max(48, Math.min(textarea.scrollHeight, 144))}px`;
  }, []);

  useLayoutEffect(() => {
    if (!nativeTextareaSizing) resizeTextarea();
  }, [isRecording, resizeTextarea, value]);

  useEffect(() => {
    if (nativeTextareaSizing) return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    let active = true;
    let frame = 0;
    let width = textarea.clientWidth;
    const resized = () => {
      if (textarea.clientWidth === width) return;
      width = textarea.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(resizeTextarea);
    };
    void document.fonts?.ready.then(() => {
      if (active) resizeTextarea();
    });
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(resized);
    observer?.observe(textarea);
    return () => {
      active = false;
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [isRecording, resizeTextarea]);

  useEffect(() => {
    if (!pickerVisible && !visibleSuggestions.length) return;
    const close = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !rootRef.current?.contains(event.target)
      ) {
        setPickerOpen(false);
        setSuggestions([]);
      }
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [pickerVisible, visibleSuggestions.length]);

  const handleSendMouseDown = (event: ReactMouseEvent<HTMLButtonElement>) => {
    // Keep focus inside the textarea so clicking/tapping Send never collapses the mobile keyboard.
    event.preventDefault();
  };

  const handleSendTouchStart = (event: ReactTouchEvent<HTMLButtonElement>) => {
    if (sendDisabled) {
      sendTouchRef.current = undefined;
      return;
    }
    const touch = event.changedTouches[0];
    if (!touch) return;
    sendTouchRef.current = {
      identifier: touch.identifier,
      keepFocus: document.activeElement === textareaRef.current,
    };
  };

  const handleSendTouchCancel = () => {
    sendTouchRef.current = undefined;
  };

  const handleSendTouchEnd = (event: ReactTouchEvent<HTMLButtonElement>) => {
    const tracked = sendTouchRef.current;
    sendTouchRef.current = undefined;
    if (!tracked || !tracked.keepFocus || sendDisabled) return;
    const touch = Array.from(event.changedTouches).find(
      item => item.identifier === tracked.identifier,
    );
    if (!touch) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const slop = 12;
    const inside =
      touch.clientX >= rect.left - slop &&
      touch.clientX <= rect.right + slop &&
      touch.clientY >= rect.top - slop &&
      touch.clientY <= rect.bottom + slop;
    if (!inside) return;
    // On iOS Safari, preventing default on touchend prevents textarea blur/keyboard dismiss
    // and cancels the synthetic click so onSend runs exactly once with the keyboard kept open.
    event.preventDefault();
    onSend();
  };

  const dismissPopovers = () => {
    if (pickerOpen) {
      setPickerOpen(false);
    }
    if (suggestions.length > 0 || token !== undefined) {
      setSuggestions([]);
      setToken(undefined);
    }
  };

  const handleAttachmentPointerDown = () => {
    dismissPopovers();
  };

  const handleAttachmentPointerEnter = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.pointerType === 'mouse') {
      dismissPopovers();
    }
  };

  const handleAttachmentClick = () => {
    dismissPopovers();
  };

  const handleAttachmentKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.key === 'Enter' ||
      event.key === ' ' ||
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp'
    ) {
      dismissPopovers();
    }
  };

  const externalAriaExpanded = !disabled && ariaExpanded;
  const externalActiveDescendant = !disabled ? ariaActiveDescendant : undefined;
  const externalControls = !disabled ? ariaControls : undefined;
  const emojiSuggestionsOpen = visibleSuggestions.length > 0;
  const listboxOpen = externalAriaExpanded || emojiSuggestionsOpen;
  const activeListboxId = externalAriaExpanded
    ? externalControls
    : emojiSuggestionsOpen
      ? emojiListboxId
      : undefined;
  const textAreaActiveDescendant = externalAriaExpanded
    ? externalActiveDescendant
    : emojiSuggestionsOpen
      ? `emoji-suggestion-${safeSelected}`
      : undefined;

  const recordingLocked =
    isRecording && (Boolean(isRecordingLocked) || rightAction === null);

  return (
    <div
      className={`composer${attachment ? '' : ' composer-no-attachment'}${isRecording ? ' composer-recording' : ''}${recordingLocked ? ' composer-recording-locked' : ''}`}
      ref={rootRef}>
      {hasSelection && value && !disabled && !isRecording && (
        <FormatSelection apply={formatSelection} />
      )}
      {visibleSuggestions.length > 0 && (
        <div
          id={emojiListboxId}
          className="emoji-suggestions"
          role="listbox"
          aria-label="Suggerimenti emoji">
          {visibleSuggestions.map((suggestion, index) => (
            <SuggestionButton
              key={suggestion.baseUnicode}
              index={index}
              selected={index === safeSelected}
              suggestion={suggestion}
              onChoose={chooseSuggestion}
            />
          ))}
        </div>
      )}
      {pickerVisible &&
        (mediaPicker ? (
          <StickerPicker
            initialTab={initialTab}
            theme={theme}
            onEmoji={insertFromPicker}
            onChoose={onSticker && chooseSticker}
            onClose={closePicker}
          />
        ) : (
          <EmojiPicker
            theme={theme}
            dataSource={EMOJI_DATA_SOURCE}
            onChoose={insertFromPicker}
          />
        ))}
      {isRecording ? (
        recordingBar
      ) : (
        <>
          {attachment && (
            <div
              className="composer-attachment"
              onPointerDown={handleAttachmentPointerDown}
              onPointerEnter={handleAttachmentPointerEnter}
              onClickCapture={handleAttachmentClick}
              onKeyDown={handleAttachmentKeyDown}>
              <OpenStickers value={mediaPicker ? openStickers : undefined}>
                {attachment}
              </OpenStickers>
            </div>
          )}
          <Button
            type="button"
            variant="ghost"
            className="emoji-toggle icon-button"
            disabled={disabled}
            aria-label="Scegli un’emoji"
            title={mediaPicker ? 'Emoji, sticker e GIF' : 'Scegli un’emoji'}
            aria-haspopup={mediaPicker ? 'dialog' : undefined}
            aria-expanded={pickerVisible}
            onClick={togglePicker}>
            <Smile size={22} aria-hidden="true" />
          </Button>
          <div className="message-input">
            <TextArea
              data-private-edit
              ref={setTextareaRef}
              aria-label="Messaggio"
              enterKeyHint="send"
              rows={1}
              value={value}
              maxLength={maxLength}
              placeholder={placeholder}
              disabled={disabled}
              role={listboxOpen ? 'combobox' : undefined}
              aria-autocomplete={listboxOpen ? 'list' : undefined}
              aria-controls={listboxOpen ? activeListboxId : undefined}
              aria-expanded={listboxOpen ? true : undefined}
              aria-activedescendant={
                listboxOpen ? textAreaActiveDescendant : undefined
              }
              onFocus={handleFocus}
              onClick={rememberSelection}
              onSelect={rememberSelection}
              onChange={changeMessage}
              onKeyDown={onKeyDown}
              onPaste={pasteFiles}
            />
            {value.length >= maxLength * 0.9 && (
              <small>
                {value.length}/{maxLength}
              </small>
            )}
          </div>
        </>
      )}
      {rightAction !== undefined ? (
        rightAction
      ) : (
        <Button
          type="button"
          variant="primary"
          className="send"
          aria-label="Invia"
          disabled={sendDisabled}
          onMouseDown={handleSendMouseDown}
          onTouchStart={handleSendTouchStart}
          onTouchEnd={handleSendTouchEnd}
          onTouchCancel={handleSendTouchCancel}
          onClick={onSend}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 3 22 12 3 21v-7h10v-4H3Z" />
          </svg>
        </Button>
      )}
    </div>
  );
};

export default EmojiComposer;

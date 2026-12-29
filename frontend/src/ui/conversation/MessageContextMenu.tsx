import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Copy, Pin, PinOff, Reply } from 'lucide-react';
import type { MessaggioGruppo } from '../../domain/gruppi';
import {
  estrattoRisposta,
  isEditableMessage,
  type Messaggio,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import type { Tema } from '../../domain/preferenze';
import { copyImageToClipboard } from '../../infrastructure/clipboard/copyImageToClipboard';
import {
  leggiEmojiRapide,
  registraEmojiReazione,
} from '../../infrastructure/emoji/reactionFrequency';
import { contactField } from '../contacts/contactField';
import { formatMessageTime } from './formatMessageTime';
import { EMOJI_DATA_SOURCE } from '../emoji/emoji';
import { Button } from '../kit/Button';
import EmojiPicker from '../kit/EmojiPicker';
import { ExtraMessageActions } from './MessageActions';
import type { MessageActions } from './useMessageActions';
import ReplyQuote from './ReplyQuote';
import { SavedSource } from './SavedNote';
import type { MessageContextTarget } from './useMessageContextTrigger';

const VIEWPORT_MARGIN_PX = 12;
const FALLBACK_POPOVER_WIDTH = 280;
const FALLBACK_POPOVER_HEIGHT = 120;
const FALLBACK_PICKER_HEIGHT = 420;
const COMPOSER_SELECTOR = '.composer, .conversation-composer';

const isComposerElement = (element: HTMLElement | null): boolean =>
  element !== null && element.closest(COMPOSER_SELECTOR) !== null;

type QuickEmojiButtonProps = {
  emoji: string;
  active: boolean;
  onChoose: (emoji: string) => void;
};

const QuickEmojiButton = ({
  active,
  emoji,
  onChoose,
}: QuickEmojiButtonProps) => {
  const handleClick = () => onChoose(emoji);

  return (
    <Button
      type="button"
      variant="ghost"
      className={`reaction-bar-emoji${active ? ' active' : ''}`}
      aria-label={`Reagisci con ${emoji}`}
      aria-pressed={active}
      onClick={handleClick}>
      {emoji}
    </Button>
  );
};

type ReactionBarProps = {
  quickReactions: readonly string[];
  ownReaction?: string;
  pickerOpen: boolean;
  onChooseEmoji: (emoji: string) => void;
  onTogglePicker: () => void;
};

const ReactionBar = ({
  onChooseEmoji,
  onTogglePicker,
  ownReaction,
  pickerOpen,
  quickReactions,
}: ReactionBarProps) => (
  <div className="reaction-bar" role="toolbar" aria-label="Reazioni rapide">
    {quickReactions.map(emoji => (
      <QuickEmojiButton
        key={emoji}
        emoji={emoji}
        active={ownReaction === emoji}
        onChoose={onChooseEmoji}
      />
    ))}
    <Button
      type="button"
      variant="ghost"
      className="reaction-bar-expand"
      aria-label="Altre emoji"
      title="Altre emoji"
      aria-expanded={pickerOpen}
      onClick={onTogglePicker}>
      <ChevronDown size={18} aria-hidden="true" />
    </Button>
  </div>
);

type MessageContextMenuProps = {
  actions?: ReturnType<MessageActions['menu']>;
  target: MessageContextTarget | undefined;
  message: Messaggio | MessaggioGruppo | undefined;
  senderLabel?: string;
  replyQuote?: { authorName: string; replyTo: RiferimentoRisposta };
  albumImages?: readonly string[];
  clickedPhotoIndex?: number;
  ownReaction?: string;
  theme: Tema;
  onReact: (messageId: string, emoji: string | null) => void;
  onReply: (message: Messaggio | MessaggioGruppo) => void;
  onCopyImage?: (src: string) => void;
  isPinned?: boolean;
  pinDisabled?: boolean;
  onTogglePin?: (message: Messaggio | MessaggioGruppo) => void;
  onClose: () => void;
  onBackdropDismiss?: (isTrusted: boolean) => void;
};

const MessageContextMenu = ({
  actions,
  albumImages,
  clickedPhotoIndex,
  isPinned,
  message,
  onBackdropDismiss,
  onClose,
  onCopyImage,
  onReact,
  onReply,
  onTogglePin,
  ownReaction,
  pinDisabled = false,
  replyQuote,
  senderLabel,
  target,
  theme,
}: MessageContextMenuProps) => {
  const [pickerTargetKey, setPickerTargetKey] = useState<string | undefined>(
    undefined,
  );
  const [desktopCoords, setDesktopCoords] = useState<{
    left: number;
    top: number;
  }>({ left: VIEWPORT_MARGIN_PX, top: VIEWPORT_MARGIN_PX });
  const popoverRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const skipFocusRestoreRef = useRef(false);
  const startedInsideSheetRef = useRef(false);

  const open = target !== undefined && message !== undefined;
  const targetKey = target
    ? `${target.openId}:${target.mode}:${target.messageId}`
    : '';
  const pickerOpen = open && pickerTargetKey === targetKey;

  const quickReactions = useMemo(
    () => (open && targetKey ? leggiEmojiRapide() : []),
    [open, targetKey],
  );

  useEffect(() => {
    skipFocusRestoreRef.current = false;
    startedInsideSheetRef.current = false;
  }, [targetKey]);

  useEffect(() => {
    if (!open) return undefined;
    const mode = target.mode;
    const activeElement =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    previousFocusRef.current =
      mode === 'desktop' && !isComposerElement(activeElement)
        ? activeElement
        : null;
    const focusTarget =
      mode === 'desktop' ? popoverRef.current : sheetRef.current;
    focusTarget?.focus({ preventScroll: true });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', handleKeyDown, true);

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      const previousFocus = previousFocusRef.current;
      if (
        !skipFocusRestoreRef.current &&
        mode === 'desktop' &&
        previousFocus &&
        previousFocus.isConnected &&
        !isComposerElement(previousFocus)
      ) {
        previousFocus.focus({ preventScroll: true });
      }
      previousFocusRef.current = null;
      skipFocusRestoreRef.current = false;
    };
  }, [onClose, open, target?.mode]);

  useEffect(() => {
    if (!open || target.mode !== 'desktop') return undefined;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        popoverRef.current?.contains(event.target)
      ) {
        return;
      }
      onClose();
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    return () =>
      document.removeEventListener(
        'pointerdown',
        handleOutsidePointerDown,
        true,
      );
  }, [onClose, open, target?.mode]);

  useLayoutEffect(() => {
    if (!open || target.mode !== 'desktop') return;
    const node = popoverRef.current;
    const rect = node?.getBoundingClientRect();
    const width = rect?.width || FALLBACK_POPOVER_WIDTH;
    const height =
      rect?.height ||
      (pickerOpen ? FALLBACK_PICKER_HEIGHT : FALLBACK_POPOVER_HEIGHT);
    const maxLeft = Math.max(
      VIEWPORT_MARGIN_PX,
      window.innerWidth - width - VIEWPORT_MARGIN_PX,
    );
    const maxTop = Math.max(
      VIEWPORT_MARGIN_PX,
      window.innerHeight - height - VIEWPORT_MARGIN_PX,
    );
    setDesktopCoords({
      left: Math.min(Math.max(VIEWPORT_MARGIN_PX, target.x), maxLeft),
      top: Math.min(Math.max(VIEWPORT_MARGIN_PX, target.y), maxTop),
    });
  }, [open, pickerOpen, target]);

  if (!open || !target || !message) return null;

  const handleChooseEmoji = (emoji: string) => {
    setPickerTargetKey(undefined);
    skipFocusRestoreRef.current = true;
    if (ownReaction === emoji) {
      onReact(message.id, null);
    } else {
      registraEmojiReazione(emoji);
      onReact(message.id, emoji);
    }
    onClose();
  };

  const handleTogglePicker = () =>
    setPickerTargetKey(current =>
      current === targetKey ? undefined : targetKey,
    );

  const copyableImageSrc =
    message.album && albumImages && albumImages.length > 0
      ? albumImages[
          Math.min(Math.max(0, clickedPhotoIndex ?? 0), albumImages.length - 1)
        ]
      : undefined;

  const handleReply = () => {
    setPickerTargetKey(undefined);
    skipFocusRestoreRef.current = true;
    onReply(message);
    onClose();
  };

  const handleCopyImage = () => {
    if (!copyableImageSrc) return;
    setPickerTargetKey(undefined);
    skipFocusRestoreRef.current = true;
    if (onCopyImage) {
      onCopyImage(copyableImageSrc);
    } else {
      void copyImageToClipboard(copyableImageSrc).catch(() => undefined);
    }
    onClose();
  };

  const handleTogglePin = () => {
    if (!onTogglePin || pinDisabled) return;
    setPickerTargetKey(undefined);
    skipFocusRestoreRef.current = true;
    onTogglePin(message);
    onClose();
  };

  const handleBackdropPointerDown = (
    event: ReactMouseEvent<HTMLDivElement>,
  ) => {
    startedInsideSheetRef.current =
      event.target !== backdropRef.current && event.target !== sheetRef.current;
  };

  const handleBackdropClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (startedInsideSheetRef.current) {
      startedInsideSheetRef.current = false;
      return;
    }
    if (event.target !== event.currentTarget) return;
    if (onBackdropDismiss) {
      onBackdropDismiss(event.isTrusted);
    } else {
      onClose();
    }
  };

  const handleSheetClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (startedInsideSheetRef.current) {
      startedInsideSheetRef.current = false;
      return;
    }
    if (event.target !== event.currentTarget) return;
    if (onBackdropDismiss) {
      onBackdropDismiss(event.isTrusted);
    } else {
      onClose();
    }
  };

  const actionsCard = (
    <div className="message-context-actions">
      <Button
        type="button"
        variant="ghost"
        className="message-context-action"
        onClick={handleReply}>
        <Reply size={18} aria-hidden="true" />
        <span>Rispondi</span>
      </Button>
      {actions && (
        <ExtraMessageActions
          actions={actions}
          canEdit={isEditableMessage(message)}
          close={onClose}
        />
      )}
      {copyableImageSrc && (
        <Button
          type="button"
          variant="ghost"
          className="message-context-action"
          onClick={handleCopyImage}>
          <Copy size={18} aria-hidden="true" />
          <span>Copia immagine</span>
        </Button>
      )}
      {onTogglePin && (
        <Button
          type="button"
          variant="ghost"
          className="message-context-action"
          disabled={pinDisabled}
          onClick={handleTogglePin}>
          {isPinned ? (
            <>
              <PinOff size={18} aria-hidden="true" />
              <span>Rimuovi dai fissati</span>
            </>
          ) : (
            <>
              <Pin size={18} aria-hidden="true" />
              <span>Fissa messaggio</span>
            </>
          )}
        </Button>
      )}
    </div>
  );

  const pickerPanel = pickerOpen ? (
    <div className="message-context-picker">
      <EmojiPicker
        theme={theme}
        dataSource={EMOJI_DATA_SOURCE}
        onChoose={handleChooseEmoji}
      />
    </div>
  ) : null;

  if (target.mode === 'desktop') {
    const popoverStyle: CSSProperties = {
      left: `${desktopCoords.left}px`,
      top: `${desktopCoords.top}px`,
    };

    return createPortal(
      <div
        className="message-context-backdrop desktop"
        onClick={handleBackdropClick}>
        <div
          ref={popoverRef}
          className="message-context-popover"
          role="dialog"
          aria-modal="true"
          aria-label="Azioni messaggio"
          tabIndex={-1}
          style={popoverStyle}>
          <ReactionBar
            quickReactions={quickReactions}
            ownReaction={ownReaction}
            pickerOpen={pickerOpen}
            onChooseEmoji={handleChooseEmoji}
            onTogglePicker={handleTogglePicker}
          />
          {pickerPanel}
          {actionsCard}
        </div>
      </div>,
      document.body,
    );
  }

  const formattedTime = formatMessageTime(message.creatoIl);
  const senderId = 'mittenteId' in message ? message.mittenteId : undefined;
  const side = message.origine
    ? 'incoming saved-origin'
    : message.direzione === 'ricevuto'
      ? 'incoming'
      : 'outgoing';

  return createPortal(
    <div
      ref={backdropRef}
      className="message-context-backdrop mobile"
      onPointerDown={handleBackdropPointerDown}
      onClick={handleBackdropClick}>
      <div
        ref={sheetRef}
        className="message-context-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Azioni messaggio"
        tabIndex={-1}
        onPointerDown={handleBackdropPointerDown}
        onClick={handleSheetClick}>
        <ReactionBar
          quickReactions={quickReactions}
          ownReaction={ownReaction}
          pickerOpen={pickerOpen}
          onChooseEmoji={handleChooseEmoji}
          onTogglePicker={handleTogglePicker}
        />
        {pickerPanel}
        <div className="message-context-preview">
          <article
            data-private
            className={`message ${side}`}
            data-selectable="true">
            {message.origine && (
              <SavedSource origin={message.origine} preview />
            )}
            {senderLabel && senderId && (
              <strong
                className="group-message-sender"
                data-field={contactField(senderId)}>
                {senderLabel}
              </strong>
            )}
            {replyQuote && (
              <ReplyQuote
                replyTo={replyQuote.replyTo}
                authorName={replyQuote.authorName}
              />
            )}
            {message.album ? (
              albumImages && albumImages.length > 0 ? (
                <div className="album-gallery">
                  {albumImages.map((src, index) => (
                    <div key={`${message.id}-${index}`} className="album-photo">
                      <img src={src} alt={`Foto ${index + 1}`} />
                    </div>
                  ))}
                </div>
              ) : (
                <p data-selectable="true">{estrattoRisposta(message)}</p>
              )
            ) : (
              <p data-selectable="true">
                {message.testo || estrattoRisposta(message)}
              </p>
            )}
            <time dateTime={new Date(message.creatoIl).toISOString()}>
              {formattedTime}
            </time>
          </article>
        </div>
        {actionsCard}
      </div>
    </div>,
    document.body,
  );
};

export default MessageContextMenu;

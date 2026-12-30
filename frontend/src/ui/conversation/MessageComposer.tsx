import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  type SavePersonalAlbum,
  sostituisciFoto,
} from '../../application/album/anteprimeAlbum';
import { annullaAlbum } from '../../application/album/trasferimentiAlbum';
import { annullaAlbumGruppo } from '../../application/album/trasferimentiAlbumGruppo';
import {
  inviaFileContatto,
  inviaFileGruppo,
} from '../../application/files/trasferimentiFile';
import { useAnteprimaAlbum } from '../../application/hooks/useAnteprimaAlbum';
import { erroreMostrato } from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import type { GroupId } from '../../domain/gruppi';
import type { RiferimentoRisposta } from '../../domain/messaggi';
import type { Tema } from '../../domain/preferenze';
import { pickerFileKind } from '../../domain/sticker';
import type { TacitusId } from '../../domain/tacitusId';
import { MAX_IMAGES } from '../../infrastructure/album/album';
import type { RecordedVoiceClip } from '../../infrastructure/media/voiceRecorder';
import EmojiComposer from '../emoji/EmojiComposer';
import PhotoDropzone from '../kit/PhotoDropzone';
import { AlbumPreview, AlbumTransferStatus } from './Album';
import AttachmentMenu, {
  type PreviewVideoDrop,
  type SendAttachment,
  type ShareContactAttachmentConfig,
} from './AttachmentMenu';
import { EditComposer } from './EditComposer';
import { useMessageEdit } from './useMessageEdit';
import ReplyBanner from './ReplyBanner';
import TransferStatusIndicator from './TransferStatusIndicator';
import {
  useVoiceRecorderState,
  VoiceMicButton,
  VoiceRecorderWaveformBar,
} from './VoiceRecorderBar';

export type MentionCandidate = Readonly<{
  id: TacitusId;
  nickname: string;
  displayName?: string;
}>;

const TRAILING_MENTION_QUERY = /(?:^|\s)@([a-zA-Z0-9._-]{0,24})$/;

const findActiveMentionQuery = (
  value: string,
  cursor: number,
): { query: string; startIndex: number; endIndex: number } | undefined => {
  const safeCursor = Math.max(0, Math.min(cursor, value.length));
  const beforeCursor = value.slice(0, safeCursor);
  const match = TRAILING_MENTION_QUERY.exec(beforeCursor);
  if (!match) return undefined;
  const atIndex = beforeCursor.lastIndexOf('@');
  if (atIndex < 0) return undefined;
  return {
    query: match[1].toLowerCase(),
    startIndex: atIndex,
    endIndex: safeCursor,
  };
};

type MentionOptionItem = Readonly<{
  key: string;
  nickname: string;
  subtitle?: string;
}>;

type MentionOptionProps = {
  id: string;
  index: number;
  selected: boolean;
  nickname: string;
  subtitle?: string;
  onHighlight: (index: number) => void;
  onSelect: (nickname: string) => void;
};

const MentionOption = ({
  id,
  index,
  nickname,
  onHighlight,
  onSelect,
  selected,
  subtitle,
}: MentionOptionProps) => {
  const handleSelect = () => onSelect(nickname);
  const handleMouseEnter = () => onHighlight(index);
  return (
    <button
      type="button"
      id={id}
      data-private
      role="option"
      aria-selected={selected}
      className={
        selected
          ? 'mention-suggestion-item selected'
          : 'mention-suggestion-item'
      }
      onMouseEnter={handleMouseEnter}
      onClick={handleSelect}>
      <span className="mention-suggestion-at">@</span>
      <span>{nickname}</span>
      {subtitle && <small className="mention-suggestion-sub">{subtitle}</small>}
    </button>
  );
};

type CommonMessageComposerProps = {
  value: string;
  theme: Tema;
  disabled: boolean;
  placeholder: string;
  maxLength: number;
  replyTo?: RiferimentoRisposta;
  replyAuthor?: string;
  mentionCandidates?: readonly MentionCandidate[];
  onCancelReply?: () => void;
  onFocusInput?: () => void;
  focusSignal?: number;
  onChange: (value: string) => void;
  onSend: () => void;
  onSendVoice?: (clip: RecordedVoiceClip) => Promise<void> | void;
  voiceDisabled?: boolean;
  onVoiceError?: (message: string) => void;
};

type PersonalTarget = {
  scope: 'salvati';
  tacitusId: TacitusId;
  onDirectPhotos: SavePersonalAlbum;
  onDirectFile: SendAttachment;
};
type TransferTarget =
  | PersonalTarget
  | { scope: 'contatto'; tacitusId: TacitusId }
  | { scope: 'gruppo'; tacitusId: GroupId };

type MessageComposerProps = CommonMessageComposerProps &
  (
    | {
        allowPhotos?: true;
        scope?: 'contatto';
        tacitusId: TacitusId;
        photosDisabled?: boolean;
        photosDisabledTitle?: string;
      }
    | {
        allowPhotos?: true;
        scope: 'gruppo';
        tacitusId: GroupId;
        photosDisabled?: boolean;
        photosDisabledTitle?: string;
      }
    | (Omit<PersonalTarget, 'scope'> & {
        allowPhotos: 'direct';
        photosDisabled?: boolean;
        photosDisabledTitle?: string;
      })
    | {
        allowPhotos: false;
        scope?: 'contatto' | 'gruppo';
        tacitusId?: TacitusId | GroupId;
      }
  );

type PhotoMessageComposerProps = CommonMessageComposerProps & {
  target: TransferTarget;
  rootRef: RefObject<HTMLDivElement | null>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  photosDisabled?: boolean;
  photosDisabledTitle?: string;
  replyBanner?: ReactNode;
  mentionMenu?: ReactNode;
  ariaControls?: string;
  ariaExpanded?: boolean;
  ariaActiveDescendant?: string;
  onBeforeKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  onCursorChange?: (cursor: number) => void;
  onEscapeWhenIdle?: () => void;
  voiceEnabled: boolean;
  isVoiceActive: boolean;
  isVoiceLocked: boolean;
  voiceRecordingBar?: ReactNode;
  voiceMicButton?: ReactNode;
};

const PhotoMessageComposer = ({
  ariaActiveDescendant,
  ariaControls,
  ariaExpanded,
  disabled,
  inputRef,
  isVoiceActive,
  isVoiceLocked,
  maxLength,
  mentionMenu,
  onBeforeKeyDown,
  onChange,
  onCursorChange,
  onEscapeWhenIdle,
  onFocusInput,
  onSend,
  photosDisabled: forcePhotosDisabled,
  photosDisabledTitle,
  placeholder,
  replyBanner,
  rootRef,
  target,
  theme,
  value,
  voiceEnabled,
  voiceMicButton,
  voiceRecordingBar,
}: PhotoMessageComposerProps) => {
  const {
    foto,
    onCancel,
    onFiles,
    onFilesError,
    onRemove,
    onSend: submitAlbum,
    photosDisabled,
    preparing,
    sendDisabled,
    sending,
  } = useAnteprimaAlbum(
    target.tacitusId,
    disabled || Boolean(forcePhotosDisabled),
    target.scope === 'salvati' ? target.onDirectPhotos : target.scope,
  );
  const albumProgress = useSelector(
    state => state.album.progresso[target.tacitusId],
  );
  const photoInputRef = useRef<HTMLInputElement>(null);
  const videoDropRef = useRef<PreviewVideoDrop>(null);
  const [caption, setCaption] = useState('');
  const [albumScope, setAlbumScope] = useState(target.tacitusId);
  if (albumScope !== target.tacitusId || (!foto.length && caption)) {
    setAlbumScope(target.tacitusId);
    setCaption('');
  }
  const sendAlbum = useCallback(() => {
    if (caption.trim()) submitAlbum(caption.trim());
    else submitAlbum();
  }, [caption, submitAlbum]);
  const hasReadyAlbum = foto.length > 0 && !sendDisabled;
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  const handleComposerSend = () => {
    const hasText = value.trim().length > 0;
    if (hasReadyAlbum) {
      sendAlbum();
    }
    if (hasText && (!hasReadyAlbum || !caption.trim())) {
      onSend();
    }
  };

  useEffect(() => {
    if (!hasReadyAlbum) return;
    const handleWindowEnter = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Enter' || event.shiftKey || event.defaultPrevented) {
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const targetElement = event.target as HTMLElement | null;
      if (targetElement?.closest('[role="dialog"], [role="alertdialog"]')) {
        return;
      }
      if (
        targetElement &&
        (targetElement.tagName === 'BUTTON' ||
          targetElement.tagName === 'A' ||
          targetElement.tagName === 'INPUT' ||
          targetElement.tagName === 'SELECT' ||
          targetElement.tagName === 'TEXTAREA' ||
          targetElement.tagName === 'EMOJI-PICKER' ||
          targetElement.closest('emoji-picker') !== null)
      ) {
        return;
      }
      event.preventDefault();
      sendAlbum();
      if (valueRef.current.trim().length > 0 && !caption.trim()) {
        onSend();
      }
    };
    window.addEventListener('keydown', handleWindowEnter);
    return () => window.removeEventListener('keydown', handleWindowEnter);
  }, [hasReadyAlbum, onSend, sendAlbum, caption]);

  const dropDisabled =
    isVoiceActive ||
    disabled ||
    Boolean(forcePhotosDisabled) ||
    (photosDisabled && !preparing);
  const canAddMorePhotos =
    !photosDisabled &&
    !preparing &&
    !sending &&
    !isVoiceActive &&
    foto.length < MAX_IMAGES;

  const editPhoto = (id: string, bytes: Uint8Array) =>
    sostituisciFoto(target.tacitusId, id, bytes);
  const handleAddMorePhotos = () => {
    if (!canAddMorePhotos) {
      return;
    }
    photoInputRef.current?.click();
  };

  const handleAbortAlbumSend = () => {
    if (target.scope === 'salvati') return;
    if (target.scope === 'gruppo') {
      annullaAlbumGruppo(target.tacitusId);
    } else {
      annullaAlbum(target.tacitusId);
    }
  };

  const handleRestoreInputFocus = () => {
    inputRef.current?.focus({ preventScroll: true });
  };

  const handleSendFile: SendAttachment = (...args) => {
    if (target.scope === 'salvati') return target.onDirectFile(...args);
    if (target.scope === 'gruppo')
      return inviaFileGruppo(target.tacitusId, ...args);
    return inviaFileContatto(target.tacitusId, ...args);
  };
  const handleVideoDrop: PreviewVideoDrop = (files, asDocument) =>
    videoDropRef.current?.(files, asDocument) ?? false;
  const handleDroppedFile = (file: File) =>
    file.type.startsWith('video/')
      ? handleSendFile(file, undefined, 'document')
      : handleSendFile(file);
  const handleSendSticker = (file: File) =>
    handleSendFile(file, undefined, pickerFileKind(file.type));
  const shareContact: ShareContactAttachmentConfig | undefined =
    target.scope === 'salvati'
      ? undefined
      : target.scope === 'gruppo'
        ? { scope: 'gruppo', targetId: target.tacitusId, disabled }
        : { scope: 'contatto', targetId: target.tacitusId, disabled };

  const attachment: ReactNode = (
    <>
      <AttachmentMenu
        key={target.tacitusId}
        photosDisabled={photosDisabled}
        photoTitle={
          target.scope === 'salvati' ? 'Salva foto' : photosDisabledTitle
        }
        photoInputRef={photoInputRef}
        videoDropRef={videoDropRef}
        onFiles={onFiles}
        filesDisabled={photosDisabled}
        fileTitle={
          target.scope === 'salvati'
            ? 'Salva file'
            : (photosDisabledTitle ?? 'Allega file')
        }
        onFile={handleSendFile}
        shareContact={shareContact}
      />
      {target.scope !== 'salvati' &&
        !sending &&
        (target.scope === 'gruppo' ? (
          <TransferStatusIndicator
            scope="gruppo"
            tacitusId={target.tacitusId}
          />
        ) : (
          <TransferStatusIndicator
            scope="contatto"
            tacitusId={target.tacitusId}
          />
        ))}
    </>
  );

  const rightAction: ReactNode = !voiceEnabled
    ? undefined
    : isVoiceActive
      ? isVoiceLocked
        ? null
        : voiceMicButton
      : value.trim().length === 0 && !hasReadyAlbum
        ? voiceMicButton
        : undefined;

  return (
    <div className="message-composer" ref={rootRef}>
      {target.scope === 'salvati' ? null : target.scope === 'gruppo' ? (
        <AlbumTransferStatus scope="gruppo" tacitusId={target.tacitusId} />
      ) : (
        <AlbumTransferStatus scope="contatto" tacitusId={target.tacitusId} />
      )}
      <AlbumPreview
        scopeKey={target.tacitusId}
        foto={foto}
        preparing={preparing}
        sending={sending}
        sendDisabled={sendDisabled}
        progress={albumProgress}
        canAddMore={canAddMorePhotos}
        onAddMore={handleAddMorePhotos}
        onAbortSend={
          target.scope === 'salvati' ? undefined : handleAbortAlbumSend
        }
        personal={target.scope === 'salvati'}
        onDismissFocus={handleRestoreInputFocus}
        onEdit={editPhoto}
        onRemove={onRemove}
        onCancel={onCancel}
        caption={caption}
        onCaption={setCaption}
        onSend={sendAlbum}
      />
      {replyBanner}
      {mentionMenu}
      <PhotoDropzone
        disabled={dropDisabled}
        onFiles={onFiles}
        onPreviewVideos={handleVideoDrop}
        onFile={handleDroppedFile}
        onFilesError={onFilesError}>
        <EmojiComposer
          canSendWithoutText={hasReadyAlbum}
          value={value}
          maxLength={maxLength}
          placeholder={placeholder}
          disabled={disabled}
          theme={theme}
          attachment={attachment}
          onSticker={photosDisabled ? undefined : handleSendSticker}
          pickerScope={target.tacitusId}
          isRecording={isVoiceActive}
          recordingBar={voiceRecordingBar}
          rightAction={rightAction}
          inputRef={inputRef}
          ariaControls={ariaControls}
          ariaExpanded={ariaExpanded}
          ariaActiveDescendant={ariaActiveDescendant}
          onBeforeKeyDown={onBeforeKeyDown}
          onCursorChange={onCursorChange}
          onFiles={dropDisabled ? undefined : onFiles}
          onFilesError={dropDisabled ? undefined : onFilesError}
          onFocus={onFocusInput}
          onEscapeWhenIdle={onEscapeWhenIdle}
          onChange={onChange}
          onSend={handleComposerSend}
        />
      </PhotoDropzone>
    </div>
  );
};

const MessageComposer = (props: MessageComposerProps) => {
  const mentionListboxId = useId();
  const composerRootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const mentionListRef = useRef<HTMLDivElement | null>(null);
  const scrollMentionIntoViewRef = useRef(false);
  const latestChangedValueRef = useRef<string | undefined>(undefined);
  const [trackedCursor, setTrackedCursor] = useState<
    { position: number; forValue: string } | undefined
  >(undefined);
  const [selectedMentionIndex, setSelectedMentionIndex] = useState(0);
  const [dismissedMentionKey, setDismissedMentionKey] = useState<
    string | undefined
  >(undefined);
  const [prevMentionState, setPrevMentionState] = useState<{
    key: string | undefined;
    signature: string;
  }>({ key: undefined, signature: '' });
  const dispatch = useDispatch();
  const {
    focusSignal,
    onCancelReply,
    onFocusInput,
    onSendVoice,
    onVoiceError,
    replyAuthor,
    replyTo,
    voiceDisabled,
  } = props;

  const edit = useMessageEdit(
    props.allowPhotos === false
      ? undefined
      : props.allowPhotos === 'direct'
        ? { scope: 'salvati' }
        : props.scope === 'gruppo'
          ? { scope: 'gruppo', groupId: props.tacitusId }
          : { scope: 'contatto', tacitusId: props.tacitusId },
    props.disabled,
  );
  const voiceEnabled = onSendVoice !== undefined;
  const effectiveVoiceDisabled =
    !voiceEnabled || (voiceDisabled ?? props.disabled);

  const handleSendVoice = useCallback(
    (clip: RecordedVoiceClip) => onSendVoice?.(clip),
    [onSendVoice],
  );

  const handleVoiceError = useCallback(
    (message: string) => {
      if (onVoiceError) {
        onVoiceError(message);
      } else {
        dispatch(erroreMostrato(message));
      }
    },
    [dispatch, onVoiceError],
  );

  const voice = useVoiceRecorderState({
    disabled: effectiveVoiceDisabled,
    onSendVoice: handleSendVoice,
    onError: handleVoiceError,
  });

  const isVoiceActive = voiceEnabled && (voice.isRecording || voice.isSending);
  const voiceRecordingBar: ReactNode = isVoiceActive ? (
    <VoiceRecorderWaveformBar
      isRecording={voice.isRecording}
      isLocked={voice.isLocked}
      isSending={voice.isSending}
      elapsedMs={voice.elapsedMs}
      liveLevels={voice.liveLevels}
      slideLockProgress={voice.slideLockProgress}
      slideCancelProgress={voice.slideCancelProgress}
      onCancel={voice.cancelRecording}
      onSend={voice.sendLockedRecording}
    />
  ) : undefined;
  const voiceMicButton: ReactNode = voiceEnabled ? (
    <VoiceMicButton
      disabled={effectiveVoiceDisabled}
      isRecording={voice.isRecording}
      isLocked={voice.isLocked}
      isSending={voice.isSending}
      slideLockProgress={voice.slideLockProgress}
      slideCancelProgress={voice.slideCancelProgress}
      hintMessage={voice.hintMessage}
      onPointerDown={voice.startHold}
      onPointerMove={voice.handlePointerMove}
      onPointerUp={voice.handlePointerUp}
      onPointerCancel={voice.handlePointerCancel}
      onStartLockedFromKeyboard={voice.startLockedFromKeyboard}
    />
  ) : undefined;
  const defaultRightAction: ReactNode = !voiceEnabled
    ? undefined
    : isVoiceActive
      ? voice.isLocked
        ? null
        : voiceMicButton
      : props.value.trim().length === 0
        ? voiceMicButton
        : undefined;

  useEffect(() => {
    if (!focusSignal) return;
    inputRef.current?.focus({ preventScroll: true });
  }, [focusSignal]);

  const handleCancelReply = () => onCancelReply?.();
  const escapeCancelReply = replyTo ? handleCancelReply : undefined;
  const replyBanner = replyTo ? (
    <ReplyBanner
      replyTo={replyTo}
      authorName={replyAuthor ?? 'Messaggio'}
      onCancel={handleCancelReply}
    />
  ) : undefined;

  const effectiveCursor =
    trackedCursor?.forValue === props.value
      ? trackedCursor.position
      : props.value.length;

  const activeMention =
    !props.disabled && !isVoiceActive && props.mentionCandidates?.length
      ? findActiveMentionQuery(props.value, effectiveCursor)
      : undefined;
  const includeAllOption =
    activeMention !== undefined &&
    ('all'.startsWith(activeMention.query) ||
      'tutti'.startsWith(activeMention.query));
  const matchingMentions = activeMention
    ? (props.mentionCandidates ?? [])
        .filter(
          candidate =>
            candidate.nickname.toLowerCase().includes(activeMention.query) ||
            Boolean(
              candidate.displayName
                ?.toLowerCase()
                .includes(activeMention.query),
            ),
        )
        .slice(0, includeAllOption ? 5 : 6)
    : [];

  const mentionOptions: MentionOptionItem[] = [];
  if (includeAllOption) {
    mentionOptions.push({
      key: 'all',
      nickname: 'all',
      subtitle: 'Tutti i membri',
    });
  }
  for (const candidate of matchingMentions) {
    mentionOptions.push({
      key: candidate.id,
      nickname: candidate.nickname,
      subtitle:
        candidate.displayName && candidate.displayName !== candidate.nickname
          ? candidate.displayName
          : undefined,
    });
  }

  const activeMentionKey = activeMention
    ? `${activeMention.startIndex}:${activeMention.query}`
    : undefined;
  const mentionOptionsSignature = activeMentionKey
    ? `${activeMentionKey}|${mentionOptions.map(option => option.key).join(',')}`
    : '';
  if (
    prevMentionState.key !== activeMentionKey ||
    prevMentionState.signature !== mentionOptionsSignature
  ) {
    setPrevMentionState({
      key: activeMentionKey,
      signature: mentionOptionsSignature,
    });
    if (selectedMentionIndex !== 0) {
      setSelectedMentionIndex(0);
    }
    if (
      dismissedMentionKey !== undefined &&
      dismissedMentionKey !== activeMentionKey
    ) {
      setDismissedMentionKey(undefined);
    }
  }
  const isMentionDismissed =
    activeMentionKey !== undefined && dismissedMentionKey === activeMentionKey;
  const mentionMenuOpen = mentionOptions.length > 0 && !isMentionDismissed;
  const clampedMentionIndex = mentionMenuOpen
    ? Math.min(selectedMentionIndex, mentionOptions.length - 1)
    : 0;
  const activeMentionDescendant = mentionMenuOpen
    ? `mention-suggestion-${clampedMentionIndex}`
    : undefined;

  useEffect(() => {
    if (!mentionMenuOpen || !scrollMentionIntoViewRef.current) return;
    scrollMentionIntoViewRef.current = false;
    const activeOption = mentionListRef.current?.children[
      clampedMentionIndex
    ] as HTMLElement | undefined;
    if (typeof activeOption?.scrollIntoView === 'function') {
      activeOption.scrollIntoView({ block: 'nearest' });
    }
  }, [clampedMentionIndex, mentionMenuOpen, mentionOptionsSignature]);

  useEffect(() => {
    if (!mentionMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !composerRootRef.current?.contains(event.target)
      ) {
        setDismissedMentionKey(activeMentionKey);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [activeMentionKey, mentionMenuOpen]);

  const handleComposerChange = (nextValue: string) => {
    if (props.mentionCandidates?.length)
      latestChangedValueRef.current = nextValue;
    props.onChange(nextValue);
  };

  const handleCursorChange = (cursor: number) => {
    if (!props.mentionCandidates?.length) return;
    const forValue =
      latestChangedValueRef.current ?? inputRef.current?.value ?? props.value;
    latestChangedValueRef.current = undefined;
    // Typing also fires a selection event. Only an off-tail cursor changes mention lookup.
    setTrackedCursor(previous => {
      if (cursor === forValue.length) return undefined;
      if (previous?.position === cursor && previous.forValue === forValue)
        return previous;
      return { position: cursor, forValue };
    });
  };

  const handleSelectMention = (nickname: string) => {
    if (!activeMention) return;
    const prefix = props.value.slice(0, activeMention.startIndex);
    const insertion = `@${nickname} `;
    const suffix = props.value.slice(activeMention.endIndex);
    const nextValue = `${prefix}${insertion}${suffix}`.slice(
      0,
      props.maxLength,
    );
    const cursor = Math.min(prefix.length + insertion.length, nextValue.length);
    props.onChange(nextValue);
    inputRef.current?.focus({ preventScroll: true });
    setTrackedCursor({ position: cursor, forValue: nextValue });
    requestAnimationFrame(() => {
      const textarea = inputRef.current;
      if (!textarea) return;
      textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(cursor, cursor);
      setTrackedCursor({ position: cursor, forValue: nextValue });
    });
  };

  const handleHighlightMention = (index: number) => {
    setSelectedMentionIndex(index);
  };

  const handleMentionKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
  ): boolean => {
    if (
      !isVoiceActive &&
      !props.value &&
      !props.replyTo &&
      edit.onKeyDown(event)
    )
      return true;
    if (!mentionMenuOpen || event.nativeEvent.isComposing) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex =
        (clampedMentionIndex + direction + mentionOptions.length) %
        mentionOptions.length;
      scrollMentionIntoViewRef.current = true;
      setSelectedMentionIndex(nextIndex);
      return true;
    }
    if (
      (event.key === 'Tab' || event.key === 'Enter') &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      const selectedOption = mentionOptions[clampedMentionIndex];
      if (selectedOption) {
        handleSelectMention(selectedOption.nickname);
      }
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setDismissedMentionKey(activeMentionKey);
      return true;
    }
    return false;
  };

  const mentionMenu = mentionMenuOpen ? (
    <div
      id={mentionListboxId}
      ref={mentionListRef}
      className="mention-suggestions"
      role="listbox"
      aria-label="Menziona un membro del gruppo">
      {mentionOptions.map((option, index) => (
        <MentionOption
          key={option.key}
          id={`mention-suggestion-${index}`}
          index={index}
          selected={index === clampedMentionIndex}
          nickname={option.nickname}
          subtitle={option.subtitle}
          onHighlight={handleHighlightMention}
          onSelect={handleSelectMention}
        />
      ))}
    </div>
  ) : undefined;

  if (edit.current && !isVoiceActive)
    return (
      <EditComposer
        edit={edit.current}
        theme={props.theme}
        disabled={props.disabled}
      />
    );
  if (props.allowPhotos === false) {
    return (
      <div className="message-composer" ref={composerRootRef}>
        {replyBanner}
        {mentionMenu}
        <EmojiComposer
          value={props.value}
          maxLength={props.maxLength}
          placeholder={props.placeholder}
          disabled={props.disabled}
          theme={props.theme}
          isRecording={isVoiceActive}
          recordingBar={voiceRecordingBar}
          rightAction={defaultRightAction}
          inputRef={inputRef}
          ariaControls={mentionMenuOpen ? mentionListboxId : undefined}
          ariaExpanded={mentionMenuOpen}
          ariaActiveDescendant={activeMentionDescendant}
          onBeforeKeyDown={handleMentionKeyDown}
          onCursorChange={handleCursorChange}
          onFocus={onFocusInput}
          onEscapeWhenIdle={escapeCancelReply}
          onChange={handleComposerChange}
          onSend={props.onSend}
        />
      </div>
    );
  }

  const target: TransferTarget =
    props.allowPhotos === 'direct'
      ? {
          scope: 'salvati',
          tacitusId: props.tacitusId,
          onDirectPhotos: props.onDirectPhotos,
          onDirectFile: props.onDirectFile,
        }
      : props.scope === 'gruppo'
        ? { scope: 'gruppo', tacitusId: props.tacitusId }
        : { scope: 'contatto', tacitusId: props.tacitusId };

  return (
    <PhotoMessageComposer
      target={target}
      rootRef={composerRootRef}
      value={props.value}
      theme={props.theme}
      disabled={props.disabled}
      inputRef={inputRef}
      photosDisabled={props.photosDisabled}
      photosDisabledTitle={props.photosDisabledTitle}
      placeholder={props.placeholder}
      maxLength={props.maxLength}
      replyBanner={replyBanner}
      mentionMenu={mentionMenu}
      ariaControls={mentionMenuOpen ? mentionListboxId : undefined}
      ariaExpanded={mentionMenuOpen}
      ariaActiveDescendant={activeMentionDescendant}
      onBeforeKeyDown={handleMentionKeyDown}
      onCursorChange={handleCursorChange}
      onFocusInput={onFocusInput}
      onEscapeWhenIdle={escapeCancelReply}
      onChange={handleComposerChange}
      onSend={props.onSend}
      voiceEnabled={voiceEnabled}
      isVoiceActive={isVoiceActive}
      isVoiceLocked={voice.isLocked}
      voiceRecordingBar={voiceRecordingBar}
      voiceMicButton={voiceMicButton}
    />
  );
};

export default MessageComposer;

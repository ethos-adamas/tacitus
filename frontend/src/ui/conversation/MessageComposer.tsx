import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import {
  inviaFileContatto,
  inviaFileGruppo,
} from '../../application/files/trasferimentiFile';
import { useAnteprimaAlbum } from '../../application/hooks/useAnteprimaAlbum';
import type { GroupId } from '../../domain/gruppi';
import type { RiferimentoRisposta } from '../../domain/messaggi';
import type { Tema } from '../../domain/preferenze';
import type { TacitusId } from '../../domain/tacitusId';
import EmojiComposer from '../emoji/EmojiComposer';
import PhotoDropzone from '../kit/PhotoDropzone';
import { AlbumPreview, AlbumTransferStatus, PhotoPicker } from './Album';
import { FilePicker } from './FileAttachment';
import ReplyBanner from './ReplyBanner';
import { ShareContactPicker } from './SharedContactCard';

export type MentionCandidate = Readonly<{
  id: TacitusId;
  nickname: string;
  displayName?: string;
}>;

const TRAILING_MENTION_QUERY = /(?:^|\s)@([a-zA-Z0-9._-]{0,24})$/;

const findActiveMentionQuery = (
  value: string,
): { query: string; startIndex: number } | undefined => {
  const match = TRAILING_MENTION_QUERY.exec(value);
  if (!match) return undefined;
  const atIndex = value.lastIndexOf('@');
  if (atIndex < 0) return undefined;
  return { query: match[1].toLowerCase(), startIndex: atIndex };
};

type MentionOptionProps = {
  nickname: string;
  subtitle?: string;
  onSelect: (nickname: string) => void;
};

const MentionOption = ({
  nickname,
  onSelect,
  subtitle,
}: MentionOptionProps) => {
  const handleSelect = () => onSelect(nickname);
  return (
    <button
      type="button"
      role="option"
      aria-selected={false}
      className="mention-suggestion-item"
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
};

type TransferTarget =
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
    | {
        allowPhotos: 'direct';
        photosDisabled?: boolean;
        photoTitle?: string;
        fileTitle?: string;
        onDirectPhotos: (files: File[]) => void;
        onDirectFile: (file: File) => void;
        onDirectAttachmentError: (reason: unknown) => void;
      }
    | {
        allowPhotos: false;
        scope?: 'contatto' | 'gruppo';
        tacitusId?: TacitusId | GroupId;
      }
  );

type PhotoMessageComposerProps = CommonMessageComposerProps & {
  target: TransferTarget;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  photosDisabled?: boolean;
  photosDisabledTitle?: string;
  replyBanner?: ReactNode;
  mentionMenu?: ReactNode;
  onEscapeWhenIdle?: () => void;
};

const PhotoMessageComposer = ({
  disabled,
  inputRef,
  maxLength,
  mentionMenu,
  onChange,
  onEscapeWhenIdle,
  onFocusInput,
  onSend,
  photosDisabled: forcePhotosDisabled,
  photosDisabledTitle,
  placeholder,
  replyBanner,
  target,
  theme,
  value,
}: PhotoMessageComposerProps) => {
  const {
    foto,
    onCancel,
    onFiles,
    onFilesError,
    onRemove,
    onSend: sendAlbum,
    photosDisabled,
    preparing,
    sendDisabled,
    sending,
  } = useAnteprimaAlbum(
    target.tacitusId,
    disabled || Boolean(forcePhotosDisabled),
    target.scope,
  );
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
    if (hasText) {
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
          targetElement.tagName === 'TEXTAREA')
      ) {
        return;
      }
      event.preventDefault();
      sendAlbum();
      if (valueRef.current.trim().length > 0) {
        onSend();
      }
    };
    window.addEventListener('keydown', handleWindowEnter);
    return () => window.removeEventListener('keydown', handleWindowEnter);
  }, [hasReadyAlbum, onSend, sendAlbum]);

  const handleSendFile = (file: File) => {
    if (target.scope === 'gruppo') {
      void inviaFileGruppo(target.tacitusId, file);
    } else {
      void inviaFileContatto(target.tacitusId, file);
    }
  };
  const attachment: ReactNode = (
    <>
      <PhotoPicker
        disabled={photosDisabled}
        title={photosDisabledTitle}
        onFiles={onFiles}
      />
      <FilePicker
        disabled={photosDisabled}
        title={photosDisabledTitle ?? 'Allega file'}
        onFile={handleSendFile}
      />
      {target.scope === 'gruppo' ? (
        <ShareContactPicker
          scope="gruppo"
          targetId={target.tacitusId}
          disabled={disabled}
        />
      ) : (
        <ShareContactPicker
          scope="contatto"
          targetId={target.tacitusId}
          disabled={disabled}
        />
      )}
    </>
  );

  return (
    <div className="message-composer">
      {target.scope === 'gruppo' ? (
        <AlbumTransferStatus scope="gruppo" tacitusId={target.tacitusId} />
      ) : (
        <AlbumTransferStatus scope="contatto" tacitusId={target.tacitusId} />
      )}
      <AlbumPreview
        foto={foto}
        preparing={preparing}
        sending={sending}
        sendDisabled={sendDisabled}
        onRemove={onRemove}
        onCancel={onCancel}
        onSend={sendAlbum}
      />
      {replyBanner}
      {mentionMenu}
      <PhotoDropzone
        disabled={photosDisabled}
        onFiles={onFiles}
        onFile={handleSendFile}
        onFilesError={onFilesError}>
        <EmojiComposer
          canSendWithoutText={hasReadyAlbum}
          value={value}
          maxLength={maxLength}
          placeholder={placeholder}
          disabled={disabled}
          theme={theme}
          attachment={attachment}
          inputRef={inputRef}
          onFiles={photosDisabled ? undefined : onFiles}
          onFilesError={photosDisabled ? undefined : onFilesError}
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
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const { focusSignal, onCancelReply, onFocusInput, replyAuthor, replyTo } =
    props;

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

  const activeMention =
    !props.disabled && props.mentionCandidates?.length
      ? findActiveMentionQuery(props.value)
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

  const handleSelectMention = (nickname: string) => {
    if (!activeMention) return;
    const prefix = props.value.slice(0, activeMention.startIndex);
    const nextValue = `${prefix}@${nickname} `;
    props.onChange(nextValue.slice(0, props.maxLength));
    inputRef.current?.focus({ preventScroll: true });
  };

  const mentionMenu =
    includeAllOption || matchingMentions.length > 0 ? (
      <div
        className="mention-suggestions"
        role="listbox"
        aria-label="Menziona un membro del gruppo">
        {includeAllOption && (
          <MentionOption
            key="all"
            nickname="all"
            subtitle="Tutti i membri"
            onSelect={handleSelectMention}
          />
        )}
        {matchingMentions.map(candidate => (
          <MentionOption
            key={candidate.id}
            nickname={candidate.nickname}
            subtitle={
              candidate.displayName &&
              candidate.displayName !== candidate.nickname
                ? candidate.displayName
                : undefined
            }
            onSelect={handleSelectMention}
          />
        ))}
      </div>
    ) : undefined;

  if (props.allowPhotos === false) {
    return (
      <div className="message-composer">
        {replyBanner}
        {mentionMenu}
        <EmojiComposer
          value={props.value}
          maxLength={props.maxLength}
          placeholder={props.placeholder}
          disabled={props.disabled}
          theme={props.theme}
          inputRef={inputRef}
          onFocus={onFocusInput}
          onEscapeWhenIdle={escapeCancelReply}
          onChange={props.onChange}
          onSend={props.onSend}
        />
      </div>
    );
  }

  if (props.allowPhotos === 'direct') {
    const directPhotosDisabled =
      props.disabled || Boolean(props.photosDisabled);
    const directAttachment: ReactNode = (
      <>
        <PhotoPicker
          disabled={directPhotosDisabled}
          title={props.photoTitle ?? 'Aggiungi foto'}
          onFiles={props.onDirectPhotos}
        />
        <FilePicker
          disabled={directPhotosDisabled}
          title={props.fileTitle ?? 'Allega file'}
          onFile={props.onDirectFile}
        />
      </>
    );
    return (
      <div className="message-composer">
        {replyBanner}
        {mentionMenu}
        <PhotoDropzone
          disabled={directPhotosDisabled}
          onFiles={props.onDirectPhotos}
          onFile={props.onDirectFile}
          onFilesError={props.onDirectAttachmentError}>
          <EmojiComposer
            value={props.value}
            maxLength={props.maxLength}
            placeholder={props.placeholder}
            disabled={props.disabled}
            theme={props.theme}
            attachment={directAttachment}
            inputRef={inputRef}
            onFiles={directPhotosDisabled ? undefined : props.onDirectPhotos}
            onFilesError={
              directPhotosDisabled ? undefined : props.onDirectAttachmentError
            }
            onFocus={onFocusInput}
            onEscapeWhenIdle={escapeCancelReply}
            onChange={props.onChange}
            onSend={props.onSend}
          />
        </PhotoDropzone>
      </div>
    );
  }

  const target: TransferTarget =
    props.scope === 'gruppo'
      ? { scope: 'gruppo', tacitusId: props.tacitusId }
      : { scope: 'contatto', tacitusId: props.tacitusId };

  return (
    <PhotoMessageComposer
      target={target}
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
      onFocusInput={onFocusInput}
      onEscapeWhenIdle={escapeCancelReply}
      onChange={props.onChange}
      onSend={props.onSend}
    />
  );
};

export default MessageComposer;

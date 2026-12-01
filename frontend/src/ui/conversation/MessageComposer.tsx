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

type CommonMessageComposerProps = {
  value: string;
  theme: Tema;
  disabled: boolean;
  placeholder: string;
  maxLength: number;
  replyTo?: RiferimentoRisposta;
  replyAuthor?: string;
  onCancelReply?: () => void;
  onFocusInput?: () => void;
  focusSignal?: number;
  onChange: (value: string) => void;
  onSend: () => void;
};

type MessageComposerProps = CommonMessageComposerProps &
  (
    | {
        allowPhotos?: true;
        scope?: 'contatto' | 'gruppo';
        tacitusId: TacitusId | GroupId;
        photosDisabled?: boolean;
        photosDisabledTitle?: string;
      }
    | {
        allowPhotos: false;
        scope?: 'contatto' | 'gruppo';
        tacitusId?: TacitusId | GroupId;
      }
  );

type PhotoMessageComposerProps = CommonMessageComposerProps & {
  scope: 'contatto' | 'gruppo';
  tacitusId: TacitusId | GroupId;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  photosDisabled?: boolean;
  photosDisabledTitle?: string;
  replyBanner?: ReactNode;
  onEscapeWhenIdle?: () => void;
};

const PhotoMessageComposer = ({
  disabled,
  inputRef,
  maxLength,
  onChange,
  onEscapeWhenIdle,
  onFocusInput,
  onSend,
  photosDisabled: forcePhotosDisabled,
  photosDisabledTitle,
  placeholder,
  replyBanner,
  scope,
  tacitusId,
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
    tacitusId,
    disabled || Boolean(forcePhotosDisabled),
    scope,
  );
  const handleSendFile = (file: File) => {
    if (scope === 'gruppo') {
      void inviaFileGruppo(tacitusId as GroupId, file);
    } else {
      void inviaFileContatto(tacitusId as TacitusId, file);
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
    </>
  );

  return (
    <div className="message-composer">
      <AlbumTransferStatus tacitusId={tacitusId} scope={scope} />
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
      <PhotoDropzone
        disabled={photosDisabled}
        onFiles={onFiles}
        onFilesError={onFilesError}>
        <EmojiComposer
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
          onSend={onSend}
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
    inputRef.current?.focus();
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

  if (props.allowPhotos === false) {
    return (
      <div className="message-composer">
        {replyBanner}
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

  return (
    <PhotoMessageComposer
      scope={props.scope ?? 'contatto'}
      tacitusId={props.tacitusId}
      value={props.value}
      theme={props.theme}
      disabled={props.disabled}
      inputRef={inputRef}
      photosDisabled={props.photosDisabled}
      photosDisabledTitle={props.photosDisabledTitle}
      placeholder={props.placeholder}
      maxLength={props.maxLength}
      replyBanner={replyBanner}
      onFocusInput={onFocusInput}
      onEscapeWhenIdle={escapeCancelReply}
      onChange={props.onChange}
      onSend={props.onSend}
    />
  );
};

export default MessageComposer;

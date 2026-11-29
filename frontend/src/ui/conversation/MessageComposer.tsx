import type { ReactNode } from 'react';
import { useAnteprimaAlbum } from '../../application/hooks/useAnteprimaAlbum';
import type { Tema } from '../../domain/preferenze';
import type { TacitusId } from '../../domain/tacitusId';
import { AlbumPreview, AlbumTransferStatus, PhotoPicker } from './Album';
import EmojiComposer from '../emoji/EmojiComposer';
import PhotoDropzone from '../kit/PhotoDropzone';

type CommonMessageComposerProps = {
  value: string;
  theme: Tema;
  disabled: boolean;
  placeholder: string;
  maxLength: number;
  onChange: (value: string) => void;
  onSend: () => void;
};

type MessageComposerProps = CommonMessageComposerProps &
  (
    | {
        allowPhotos?: true;
        tacitusId: TacitusId;
        photosDisabled?: boolean;
        photosDisabledTitle?: string;
      }
    | { allowPhotos: false; tacitusId?: TacitusId }
  );

type PhotoMessageComposerProps = CommonMessageComposerProps & {
  tacitusId: TacitusId;
  photosDisabled?: boolean;
  photosDisabledTitle?: string;
};

const PhotoMessageComposer = ({
  disabled,
  maxLength,
  onChange,
  onSend,
  photosDisabled: forcePhotosDisabled,
  photosDisabledTitle,
  placeholder,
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
  } = useAnteprimaAlbum(tacitusId, disabled || Boolean(forcePhotosDisabled));
  const attachment: ReactNode = (
    <PhotoPicker
      disabled={photosDisabled}
      title={photosDisabledTitle}
      onFiles={onFiles}
    />
  );

  return (
    <div className="message-composer">
      <AlbumTransferStatus tacitusId={tacitusId} />
      <AlbumPreview
        foto={foto}
        preparing={preparing}
        sending={sending}
        sendDisabled={sendDisabled}
        onRemove={onRemove}
        onCancel={onCancel}
        onSend={sendAlbum}
      />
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
          onFiles={photosDisabled ? undefined : onFiles}
          onFilesError={photosDisabled ? undefined : onFilesError}
          onChange={onChange}
          onSend={onSend}
        />
      </PhotoDropzone>
    </div>
  );
};

const MessageComposer = (props: MessageComposerProps) => {
  if (props.allowPhotos === false) {
    return (
      <div className="message-composer">
        <EmojiComposer
          value={props.value}
          maxLength={props.maxLength}
          placeholder={props.placeholder}
          disabled={props.disabled}
          theme={props.theme}
          onChange={props.onChange}
          onSend={props.onSend}
        />
      </div>
    );
  }

  return (
    <PhotoMessageComposer
      tacitusId={props.tacitusId}
      value={props.value}
      theme={props.theme}
      disabled={props.disabled}
      photosDisabled={props.photosDisabled}
      photosDisabledTitle={props.photosDisabledTitle}
      placeholder={props.placeholder}
      maxLength={props.maxLength}
      onChange={props.onChange}
      onSend={props.onSend}
    />
  );
};

export default MessageComposer;

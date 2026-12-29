import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import { X } from 'lucide-react';
import {
  MAX_PENDING_BYTES,
  MAX_TRANSFERS,
} from '../../application/transfers/allegati';
import {
  fileKind,
  formatFileSize,
  MAX_MESSAGE_LENGTH,
} from '../../domain/messaggi';
import { Button } from '../kit/Button';
import { CheckboxField, TextInput } from '../kit/Fields';
import { Modal } from '../kit/Modal';
import { VideoPlayer } from './VideoPlayer';

type Props = {
  files: File[];
  initiallyAsDocument: boolean;
  maxBytes: number;
  onFilesChange: (files: File[]) => void;
  onAdd: () => void;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onSend: (
    file: File,
    caption: string | undefined,
    kind: 'video' | 'document',
  ) => void | Promise<boolean>;
  disabled: boolean;
  personal: boolean;
};

const selectionError = (files: File[], maxBytes: number, personal: boolean) => {
  if (files.length > MAX_TRANSFERS)
    return `Puoi selezionare fino a ${MAX_TRANSFERS} video alla volta.`;
  let total = 0;
  for (const [index, file] of files.entries()) {
    if (!file.type.startsWith('video/'))
      return `Il file ${index + 1} non è un video.`;
    if (!file.size) return `Il video ${index + 1} è vuoto.`;
    if (file.size > maxBytes)
      return `Il video ${index + 1} supera il limite di ${formatFileSize(maxBytes)}.`;
    total += file.size;
  }
  if (!personal && total > MAX_PENDING_BYTES)
    return `La selezione supera il limite di ${formatFileSize(MAX_PENDING_BYTES)}.`;
};

export const VideoDraft = ({
  files,
  initiallyAsDocument,
  maxBytes,
  onFilesChange,
  onAdd,
  onClose,
  onCloseAutoFocus,
  onSend,
  disabled,
  personal,
}: Props) => {
  const [selected, setSelected] = useState(0);
  const [caption, setCaption] = useState('');
  const [asDocument, setAsDocument] = useState(initiallyAsDocument);
  const [progress, setProgress] = useState(0);
  const [failed, setFailed] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const file = files[selected];
  const sending = progress > 0;
  const action = personal ? 'Salva' : 'Invia';
  const title =
    files.length > 1 ? `${action} ${files.length} video` : `${action} video`;
  const error = selectionError(files, maxBytes, personal);
  const documentOnly = files.some(
    ({ name, size, type }) =>
      fileKind({ name, size, mimeType: type }) !== 'video',
  );
  const sendDisabled = disabled || sending || Boolean(error);
  const change = (e: ChangeEvent<HTMLInputElement>) =>
    setCaption(e.currentTarget.value);
  const remove = () => {
    if (files.length === 1) return onClose();
    setSelected(Math.min(selected, files.length - 2));
    setFailed(false);
    onFilesChange(files.filter((_, index) => index !== selected));
  };
  const send = async () => {
    if (sendDisabled) return;
    setFailed(false);
    const kind = asDocument || documentOnly ? 'document' : 'video';
    // Stage in order. Only the first item carries the shared caption, even
    // when the user retries the remainder after a partially accepted batch.
    let sent = 0;
    try {
      for (const video of files) {
        setProgress(sent + 1);
        const accepted = await onSend(
          video,
          sent === 0 ? caption.trim() : undefined,
          kind,
        );
        if (!active.current) return;
        if (accepted === false) break;
        sent++;
      }
    } catch {
      // The failing item stays in the selection alongside pending items.
    }
    if (!active.current) return;
    if (sent === files.length) return onClose();
    if (sent) {
      setSelected(0);
      setCaption('');
      onFilesChange(files.slice(sent));
    }
    setProgress(0);
    setFailed(true);
  };
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  };
  const footer = (
    <div className="dialog-actions video-draft-actions">
      <Button
        variant="ghost"
        onClick={onAdd}
        disabled={disabled || sending || files.length >= MAX_TRANSFERS}>
        Aggiungi
      </Button>
      <Button variant="ghost" onClick={onClose} disabled={sending}>
        Annulla
      </Button>
      <Button variant="primary" onClick={send} disabled={sendDisabled}>
        {action}
      </Button>
    </div>
  );
  return (
    <Modal
      title={title}
      open
      onOpenChange={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
      closeDisabled={sending}
      footer={footer}>
      <div className="video-draft" data-private>
        <div className="video-draft-frame">
          {file.size > 0 &&
            file.size <= maxBytes &&
            file.type.startsWith('video/') && (
              <VideoPlayer
                key={selected + ':' + file.name + ':' + file.lastModified}
                source={file}
              />
            )}
          <Button
            className="video-remove"
            variant="ghost"
            aria-label={`Rimuovi video ${selected + 1}`}
            onClick={remove}
            disabled={sending}>
            <X size={18} aria-hidden="true" />
          </Button>
        </div>
        {files.length > 1 && (
          <div
            className="video-selection"
            role="group"
            aria-label="Video selezionati">
            {files.map((clip, index) => {
              const select = () => setSelected(index);
              return (
                <Button
                  key={index}
                  variant="ghost"
                  onClick={select}
                  aria-pressed={selected === index}
                  disabled={sending}>
                  {index + 1}. <bdi>{clip.name}</bdi>
                </Button>
              );
            })}
          </div>
        )}
        <CheckboxField
          label={personal ? 'Salva come documento' : 'Invia come documento'}
          checked={asDocument || documentOnly}
          disabled={sending || documentOnly}
          onCheckedChange={setAsDocument}
        />
        <TextInput
          data-private-edit
          value={caption}
          maxLength={MAX_MESSAGE_LENGTH}
          placeholder="Didascalia facoltativa"
          aria-label="Didascalia"
          disabled={sending}
          onChange={change}
          onKeyDown={keyDown}
        />
        {error ? (
          <small role="alert">{error}</small>
        ) : (
          failed && (
            <small role="alert">
              {personal ? 'Salvataggio interrotto.' : 'Invio interrotto.'} Puoi
              riprovare con i video rimasti.
            </small>
          )
        )}
        {sending && (
          <small role="status">
            {personal ? 'Salvataggio' : 'Invio'} {progress} di {files.length}…
          </small>
        )}
      </div>
    </Modal>
  );
};

import { useEffect, useState, useRef, type ChangeEvent } from 'react';
import { MAX_MESSAGE_LENGTH } from '../../domain/messaggi';
import { Button } from '../kit/Button';
import { TextInput } from '../kit/Fields';
import { Modal } from '../kit/Modal';

type Props = {
  file: File;
  onClose: () => void;
  onSend: (file: File, caption?: string) => void;
  disabled: boolean;
  personal: boolean;
};
export const VideoDraft = ({
  file,
  onClose,
  onSend,
  disabled,
  personal,
}: Props) => {
  const [caption, setCaption] = useState('');
  const preview = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const source = URL.createObjectURL(file);
    if (preview.current) preview.current.src = source;
    return () => URL.revokeObjectURL(source);
  }, [file]);
  const change = (e: ChangeEvent<HTMLInputElement>) =>
    setCaption(e.currentTarget.value);
  const send = () => {
    onSend(file, caption.trim());
    onClose();
  };
  return (
    <Modal title="Video" open onOpenChange={onClose} footer={null}>
      <div data-private>
        <video
          ref={preview}
          controls
          playsInline
          className="camera-preview"
          aria-label="Anteprima video"
        />
      </div>
      <TextInput
        data-private-edit
        value={caption}
        maxLength={MAX_MESSAGE_LENGTH}
        placeholder="Didascalia facoltativa"
        aria-label="Didascalia"
        onChange={change}
      />
      <Button onClick={send} disabled={disabled}>
        {personal ? 'Salva video' : 'Invia video'}
      </Button>
    </Modal>
  );
};

import { useRef, useState, type ChangeEvent } from 'react';
import { Download, FileText, Paperclip } from 'lucide-react';
import type { GroupId } from '../../domain/gruppi';
import { formatFileSize, type AllegatoFile } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { loadFile } from '../../infrastructure/persistence/localPersistence';
import { Button } from '../kit/Button';

type FileAttachmentCardProps = {
  scopeId: TacitusId | GroupId;
  file: AllegatoFile;
};

export const FileAttachmentCard = ({
  file,
  scopeId,
}: FileAttachmentCardProps) => {
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    setError('');
    try {
      const loaded = await loadFile(leggiIdentitaLocale(), scopeId, file.id);
      const copy = new Uint8Array(loaded.bytes.length);
      copy.set(loaded.bytes);
      const blob = new Blob([copy], { type: loaded.mimeType });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = loaded.name;
      anchor.rel = 'noopener noreferrer';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError('File locale non disponibile.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="file-attachment">
      <span className="file-attachment-icon" aria-hidden="true">
        <FileText size={20} />
      </span>
      <span className="file-attachment-meta">
        <strong title={file.name}>{file.name}</strong>
        <small>{formatFileSize(file.size)}</small>
        {error && (
          <small className="error" role="alert">
            {error}
          </small>
        )}
      </span>
      <Button
        type="button"
        variant="ghost"
        className="icon-button file-attachment-download"
        disabled={downloading}
        onClick={handleDownload}
        aria-label={`Scarica ${file.name}`}
        title={`Scarica ${file.name}`}>
        <Download size={18} aria-hidden="true" />
      </Button>
    </div>
  );
};

type FilePickerProps = {
  disabled: boolean;
  title?: string;
  onFile: (file: File) => void;
};

export const FilePicker = ({ disabled, onFile, title }: FilePickerProps) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const openPicker = () => inputRef.current?.click();
  const chooseFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) onFile(file);
  };

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        className="icon-button"
        disabled={disabled}
        onClick={openPicker}
        aria-label="Allega file"
        title={title ?? 'Allega file'}>
        <Paperclip size={20} aria-hidden="true" />
      </Button>
      <input
        ref={inputRef}
        className="photo-picker-input"
        aria-label="Scegli file"
        type="file"
        disabled={disabled}
        onChange={chooseFile}
      />
    </>
  );
};

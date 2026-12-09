import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from 'react';
import { FileUp, Image as ImageIcon } from 'lucide-react';
import {
  useDropzone,
  type DropEvent,
  type FileRejection,
} from 'react-dropzone';

type DropMode = 'photo' | 'file';

type PhotoDropzoneProps = {
  children: ReactNode;
  disabled: boolean;
  onFiles: (files: File[]) => void;
  onFile?: (file: File) => void;
  onFilesError: (reason: unknown) => void;
};

export const contieneFile = (
  dataTransfer: DataTransfer | null | undefined,
): boolean =>
  Boolean(
    dataTransfer &&
    (Array.from(dataTransfer.types).includes('Files') ||
      Array.from(dataTransfer.items).some(item => item.kind === 'file')),
  );

const dataTransferFrom = (event: DropEvent): DataTransfer | undefined => {
  if (typeof event !== 'object' || event === null || !('dataTransfer' in event))
    return undefined;
  return event.dataTransfer ?? undefined;
};

export const getFilesFromEvent = (
  event: DropEvent,
): Promise<Array<File | DataTransferItem>> => {
  try {
    const dataTransfer = dataTransferFrom(event);
    if (!dataTransfer) return Promise.resolve([]);
    const eventType = 'type' in event ? event.type : '';
    if (eventType !== 'drop')
      return Promise.resolve(
        Array.from(dataTransfer.items).filter(item => item.kind === 'file'),
      );
    const hasDirectory = Array.from(dataTransfer.items).some(item => {
      const entry = item.webkitGetAsEntry?.();
      return entry?.isDirectory === true;
    });
    if (hasDirectory)
      return Promise.reject(new Error('Trascina file, non cartelle.'));
    return Promise.resolve(Array.from(dataTransfer.files));
  } catch (reason) {
    return Promise.reject(reason);
  }
};

const firstRejectionReason = (rejections: FileRejection[]) =>
  rejections[0]?.errors[0]?.message ?? 'File trascinati non validi.';

const areAllImages = (files: readonly File[]): boolean =>
  files.length > 0 && files.every(file => file.type.startsWith('image/'));

export const PhotoDropzone = ({
  children,
  disabled,
  onFile,
  onFiles,
  onFilesError,
}: PhotoDropzoneProps) => {
  const [hoverZone, setHoverZone] = useState<DropMode>('photo');
  const dropZoneRef = useRef<DropMode | undefined>(undefined);

  const onDrop = (acceptedFiles: File[], fileRejections: FileRejection[]) => {
    const explicitZone = dropZoneRef.current;
    dropZoneRef.current = undefined;
    setHoverZone('photo');
    if (fileRejections.length) {
      onFilesError(new Error(firstRejectionReason(fileRejections)));
      return;
    }
    if (!acceptedFiles.length) return;
    if (onFile) {
      const sendAsFile =
        explicitZone === 'file' ||
        (explicitZone === undefined && !areAllImages(acceptedFiles));
      if (sendAsFile) {
        acceptedFiles.forEach(file => onFile(file));
        return;
      }
    }
    onFiles(acceptedFiles);
  };

  const { getRootProps, isDragActive } = useDropzone({
    disabled,
    getFilesFromEvent,
    maxFiles: 0,
    maxSize: Infinity,
    minSize: 0,
    multiple: true,
    noClick: true,
    noDragEventsBubbling: false,
    noKeyboard: true,
    onDrop,
    onError: onFilesError,
    preventDropOnDocument: false,
  });
  const rootProps = getRootProps();

  const resolveZoneFromTarget = (
    target: EventTarget | null,
  ): DropMode | undefined => {
    if (!(target instanceof Element)) return undefined;
    const mode =
      target.closest<HTMLElement>('[data-drop-mode]')?.dataset.dropMode;
    return mode === 'file' || mode === 'photo' ? mode : undefined;
  };

  const onDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!contieneFile(event.dataTransfer)) return;
    event.preventDefault();
    const zone = resolveZoneFromTarget(event.target);
    if (zone) {
      dropZoneRef.current = zone;
      setHoverZone(zone);
    }
    rootProps.onDragEnter?.(event);
  };

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!contieneFile(event.dataTransfer)) return;
    event.preventDefault();
    const zone = resolveZoneFromTarget(event.target);
    if (zone) {
      dropZoneRef.current = zone;
      setHoverZone(zone);
    }
    rootProps.onDragOver?.(event);
  };

  const onDropEvent = (event: DragEvent<HTMLDivElement>) => {
    if (!contieneFile(event.dataTransfer)) return;
    event.preventDefault();
    const zone = resolveZoneFromTarget(event.target);
    if (zone) {
      dropZoneRef.current = zone;
    }
    if (disabled) {
      dropZoneRef.current = undefined;
      onFilesError(
        new Error('Il contatto non è pronto per ricevere allegati.'),
      );
      return;
    }
    rootProps.onDrop?.(event);
  };

  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (
      event.relatedTarget instanceof Node &&
      event.currentTarget.contains(event.relatedTarget)
    ) {
      return;
    }
    dropZoneRef.current = undefined;
    rootProps.onDragLeave?.(event);
  };

  const handlePhotoZoneEnter = () => {
    dropZoneRef.current = 'photo';
    setHoverZone('photo');
  };

  const handleFileZoneEnter = () => {
    dropZoneRef.current = 'file';
    setHoverZone('file');
  };

  return (
    <div
      {...rootProps}
      className="photo-dropzone"
      data-photo-dropzone="true"
      data-disabled={disabled}
      onDragEnter={onDragEnter}
      onDragLeave={onDragLeave}
      onDragOver={onDragOver}
      onDrop={onDropEvent}>
      {children}
      {isDragActive &&
        !disabled &&
        (onFile ? (
          <div className="photo-dropzone-dual" role="status">
            <div
              className={`drop-zone-option${hoverZone === 'photo' ? ' active' : ''}`}
              data-drop-mode="photo"
              onDragEnter={handlePhotoZoneEnter}>
              <ImageIcon size={20} aria-hidden="true" />
              <span>Invia come foto</span>
            </div>
            <div
              className={`drop-zone-option${hoverZone === 'file' ? ' active' : ''}`}
              data-drop-mode="file"
              onDragEnter={handleFileZoneEnter}>
              <FileUp size={20} aria-hidden="true" />
              <span>Invia come file originale</span>
            </div>
          </div>
        ) : (
          <div className="photo-dropzone-active" role="status">
            Rilascia le foto per aggiungerle all&apos;album
          </div>
        ))}
    </div>
  );
};

export const usePhotoDropProtection = (): void => {
  useEffect(() => {
    const protectFileDrag = (event: globalThis.DragEvent) => {
      if (!contieneFile(event.dataTransfer)) return;
      event.preventDefault();
      if (event.type === 'dragover' && event.dataTransfer) {
        const target = event.target;
        const dropzone =
          target instanceof Element
            ? target.closest<HTMLElement>('[data-photo-dropzone]')
            : null;
        event.dataTransfer.dropEffect =
          dropzone?.dataset.disabled === 'false' ? 'copy' : 'none';
      }
    };
    window.addEventListener('dragover', protectFileDrag);
    window.addEventListener('drop', protectFileDrag);
    return () => {
      window.removeEventListener('dragover', protectFileDrag);
      window.removeEventListener('drop', protectFileDrag);
    };
  }, []);
};

export default PhotoDropzone;

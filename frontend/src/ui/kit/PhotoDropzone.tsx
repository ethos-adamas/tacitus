import { useRef, useState, type DragEvent, type ReactNode } from 'react';
import { FileUp, Image as ImageIcon } from 'lucide-react';
import { isHeifPhoto } from '../../infrastructure/album/heif';
import { contieneFile, getFilesFromEvent } from './photoDropPolicy';

type DropMode = 'photo' | 'file';

const photoFileDescription =
  'Tacitus rimuove i metadati delle foto e converte le immagini HEIC e HEIF in JPEG o WebP.';

type PhotoDropzoneProps = {
  children: ReactNode;
  disabled: boolean;
  onFiles: (files: File[]) => void;
  onFile?: (file: File) => void | Promise<boolean>;
  onPreviewVideos?: (files: File[], asDocument: boolean) => boolean;
  onFilesError: (reason: unknown) => void;
};

const areAllImages = (files: readonly File[]): boolean =>
  files.length > 0 &&
  files.every(file => file.type.startsWith('image/') || isHeifPhoto(file));

const resolveZoneFromTarget = (
  target: EventTarget | null,
): DropMode | undefined => {
  if (!(target instanceof Element)) return undefined;
  const mode =
    target.closest<HTMLElement>('[data-drop-mode]')?.dataset.dropMode;
  return mode === 'file' || mode === 'photo' ? mode : undefined;
};

const isFile = (item: File | DataTransferItem): item is File =>
  typeof File !== 'undefined'
    ? item instanceof File
    : typeof (item as File).name === 'string';

export const PhotoDropzone = ({
  children,
  disabled,
  onFile,
  onFiles,
  onPreviewVideos,
  onFilesError,
}: PhotoDropzoneProps) => {
  const [isDragActive, setIsDragActive] = useState(false);
  const [hoverZone, setHoverZone] = useState<DropMode>('photo');
  const dragDepthRef = useRef(0);
  const dropZoneRef = useRef<DropMode | undefined>(undefined);

  const resetDragState = () => {
    dragDepthRef.current = 0;
    dropZoneRef.current = undefined;
    setIsDragActive(false);
    setHoverZone('photo');
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!contieneFile(event.dataTransfer)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    if (!disabled) {
      setIsDragActive(true);
    }
    const zone = resolveZoneFromTarget(event.target);
    if (zone) {
      dropZoneRef.current = zone;
      setHoverZone(zone);
    }
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!contieneFile(event.dataTransfer)) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
    }
    const zone = resolveZoneFromTarget(event.target);
    if (zone) {
      dropZoneRef.current = zone;
      setHoverZone(zone);
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (dragDepthRef.current === 0 && !isDragActive) return;
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) {
      dragDepthRef.current = Math.max(1, dragDepthRef.current - 1);
      return;
    }
    if (related instanceof Node && !event.currentTarget.contains(related)) {
      resetDragState();
      return;
    }
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      resetDragState();
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!contieneFile(event.dataTransfer)) return;
    event.preventDefault();
    const explicitZone =
      resolveZoneFromTarget(event.target) ?? dropZoneRef.current;
    resetDragState();

    if (disabled) {
      onFilesError(
        new Error('Non è possibile inviare allegati in questo momento.'),
      );
      return;
    }

    void getFilesFromEvent({
      type: event.type,
      dataTransfer: event.dataTransfer,
    })
      .then(async entries => {
        const files = entries.filter(isFile);
        if (!files.length) return;
        if (onPreviewVideos?.(files, explicitZone === 'file')) return;
        if (onFile) {
          const sendAsFile =
            explicitZone === 'file' ||
            (explicitZone === undefined && !areAllImages(files));
          if (sendAsFile) {
            for (const file of files) await onFile(file);
            return;
          }
        }
        onFiles(files);
      })
      .catch(onFilesError);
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
      role="presentation"
      className="photo-dropzone"
      data-photo-dropzone="true"
      data-disabled={disabled}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}>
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
              <span>
                {onPreviewVideos
                  ? 'Invia come foto o video'
                  : 'Invia come foto'}
              </span>
            </div>
            <div
              className={`drop-zone-option${hoverZone === 'file' ? ' active' : ''}`}
              data-drop-mode="file"
              title={photoFileDescription}
              onDragEnter={handleFileZoneEnter}>
              <FileUp size={20} aria-hidden="true" />
              <span>Invia come file</span>
              <span className="sr-only">{photoFileDescription}</span>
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

export default PhotoDropzone;

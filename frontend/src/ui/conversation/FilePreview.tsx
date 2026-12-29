import type { TacitusId } from '../../domain/tacitusId';
import type { GroupId } from '../../domain/gruppi';
import { lazy, Suspense, useEffect, useState } from 'react';
import { FileSearch, Play, X } from 'lucide-react';
import type { AllegatoFile } from '../../domain/messaggi';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { loadFile } from '../../infrastructure/persistence/localPersistence';
import { Button } from '../kit/Button';

const PdfPage = lazy(() => import('./PdfPage'));

type Props = { file: AllegatoFile; scopeId: TacitusId | GroupId };
const previewType = ({ mimeType, name }: AllegatoFile) => {
  if (
    ['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg'].includes(
      mimeType,
    )
  )
    return 'video';
  if (mimeType === 'application/pdf') return 'pdf';
  if (
    mimeType === 'image/gif' ||
    (name.startsWith('adesivo-') &&
      ['image/webp', 'image/png'].includes(mimeType))
  )
    return 'image';
};
export const FilePreview = ({ file, scopeId }: Props) => {
  const kind = previewType(file);
  const [open, setOpen] = useState(kind === 'image');
  const [data, setData] = useState<string | Uint8Array>();
  const [error, setError] = useState(false);
  const show = () => setOpen(true);
  const close = () => {
    setOpen(false);
    setData(undefined);
    setError(false);
  };
  const fail = () => setError(true);
  useEffect(() => {
    if (!kind || !open) return;
    let disposed = false;
    let url: string | undefined;
    const read = async () => {
      try {
        const loaded = await loadFile(leggiIdentitaLocale(), scopeId, file.id);
        if (disposed) return;
        if (kind === 'pdf') setData(loaded.bytes);
        else {
          url = URL.createObjectURL(
            new Blob([new Uint8Array(loaded.bytes)], { type: file.mimeType }),
          );
          setData(url);
        }
      } catch {
        if (!disposed) setError(true);
      }
    };
    void read();
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [open, file.id, file.mimeType, kind, scopeId]);
  if (!kind) return null;
  if (!open)
    return (
      <Button variant="ghost" onClick={show} className="file-open-preview">
        {kind === 'video' ? (
          <>
            <Play size={16} />
            Apri video
          </>
        ) : (
          <>
            <FileSearch size={16} />
            Anteprima PDF
          </>
        )}
      </Button>
    );
  if (error && kind === 'image') return null;
  return (
    <div className="file-preview">
      {kind !== 'image' && (
        <Button
          variant="ghost"
          aria-label="Chiudi anteprima"
          className="icon-button"
          onClick={close}>
          <X size={17} />
        </Button>
      )}
      {error ? (
        <small role="status">Anteprima non disponibile.</small>
      ) : data === undefined ? (
        <small role="status">Apertura…</small>
      ) : typeof data === 'string' ? (
        kind === 'video' ? (
          <video
            src={data}
            controls
            playsInline
            autoPlay
            preload="metadata"
            onError={fail}
            aria-label={file.name}
          />
        ) : (
          <img
            src={data}
            alt={file.mimeType === 'image/gif' ? 'GIF' : 'Sticker'}
            onError={fail}
          />
        )
      ) : (
        <Suspense fallback={<small>Apertura PDF…</small>}>
          <PdfPage data={data} onFailure={fail} />
        </Suspense>
      )}
    </div>
  );
};

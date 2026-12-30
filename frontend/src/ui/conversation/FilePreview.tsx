import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type SyntheticEvent,
} from 'react';
import { FileSearch, X } from 'lucide-react';
import type { TacitusId } from '../../domain/tacitusId';
import type { GroupId } from '../../domain/gruppi';
import type { AllegatoFile, FileKind } from '../../domain/messaggi';
import { validStickerContent } from '../../infrastructure/files/stickerFormat';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { requestMissingSyncedAsset } from '../../infrastructure/media/assetSyncBridge';
import { loadFile } from '../../infrastructure/persistence/localPersistence';
import { Button } from '../kit/Button';
import { VideoPlayer } from './VideoPlayer';

const PdfPage = lazy(() => import('./PdfPage'));

type Props = { file: AllegatoFile; scopeId: TacitusId | GroupId };
type MediaProps = Props & {
  kind: Exclude<FileKind, 'document'>;
  hasLinkedDevices: boolean;
  syncRevision: number;
};

export const FilePreview = (props: MediaProps) => {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(
    typeof IntersectionObserver === 'undefined',
  );
  const [ratio, setRatio] = useState<number>();
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(entry.isIntersecting),
    );
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  // Preserve the measured footprint, but release decrypted data and the decoder
  // as soon as the preview leaves the viewport, including in the media panel.
  return (
    <div
      className={'file-preview inline-' + props.kind}
      ref={box}
      style={{ '--media-ratio': ratio } as CSSProperties}>
      {visible && (
        <VisibleMedia
          key={props.syncRevision}
          {...props}
          onAspectRatio={setRatio}
        />
      )}
    </div>
  );
};

type MediaPreview =
  | 'opening'
  | 'syncing'
  | 'missing'
  | 'invalid'
  | { image: string }
  | { video: Blob };

const VisibleMedia = ({
  file,
  kind,
  scopeId,
  hasLinkedDevices,
  onAspectRatio,
}: MediaProps & { onAspectRatio: (ratio: number) => void }) => {
  const [preview, setPreview] = useState<MediaPreview>('opening');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let disposed = false;
    let url: string | undefined;
    const local = () => loadFile(leggiIdentitaLocale(), scopeId, file.id);
    const read = async () => {
      const loaded = await local().catch(async reason => {
        if (disposed || !hasLinkedDevices) throw reason;
        setPreview('syncing');
        // Join any background request. Only successful transfers emit a revision.
        const available = await requestMissingSyncedAsset(
          'file',
          scopeId,
          file.id,
        );
        if (disposed || !available) throw reason;
        return local();
      });
      if (disposed) return;
      const valid = await validStickerContent(file, loaded.bytes);
      if (disposed) return;
      if (!valid) {
        setPreview('invalid');
        return;
      }
      const blob = new Blob([new Uint8Array(loaded.bytes)], {
        type: file.mimeType,
      });
      if (kind === 'video') setPreview({ video: blob });
      else {
        url = URL.createObjectURL(blob);
        setPreview({ image: url });
      }
    };
    void read().catch(() => {
      if (!disposed) setPreview('missing');
    });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [attempt, file, hasLinkedDevices, kind, scopeId]);
  const measure = ({ currentTarget }: SyntheticEvent<HTMLImageElement>) =>
    onAspectRatio(currentTarget.naturalWidth / currentTarget.naturalHeight);
  const measureVideo = ({ currentTarget }: SyntheticEvent<HTMLVideoElement>) =>
    onAspectRatio(currentTarget.videoWidth / currentTarget.videoHeight);
  const fail = () => setPreview('invalid');
  const retry = () => {
    setPreview('opening');
    setAttempt(current => current + 1);
  };
  if (preview === 'missing')
    return (
      <>
        <small role="status">Contenuto non disponibile.</small>
        <Button onClick={retry}>Riprova</Button>
      </>
    );
  if (preview === 'invalid')
    return <small role="status">Immagine non disponibile.</small>;
  if (preview === 'opening') return <small role="status">Apertura…</small>;
  if (preview === 'syncing')
    return <small role="status">Sincronizzazione…</small>;
  if ('video' in preview)
    return (
      <VideoPlayer
        source={preview.video}
        downloadName={file.name}
        onAspectRatio={onAspectRatio}
      />
    );
  if (kind === 'gif' && file.mimeType === 'video/mp4')
    return (
      <video
        src={preview.image}
        aria-label="GIF"
        muted
        autoPlay
        loop
        playsInline
        disablePictureInPicture
        onLoadedMetadata={measureVideo}
        onError={fail}
      />
    );
  return (
    <img
      src={preview.image}
      alt={kind === 'gif' ? 'GIF' : 'Sticker'}
      onLoad={measure}
      onError={fail}
    />
  );
};

export const PdfPreview = ({ file, scopeId }: Props) => {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Uint8Array>();
  const [error, setError] = useState(false);
  const show = () => setOpen(true);
  const close = () => {
    setOpen(false);
    setData(undefined);
    setError(false);
  };
  const fail = () => setError(true);
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    const read = async () => {
      try {
        const loaded = await loadFile(leggiIdentitaLocale(), scopeId, file.id);
        if (!disposed) setData(loaded.bytes);
      } catch {
        if (!disposed) setError(true);
      }
    };
    void read();
    return () => {
      disposed = true;
    };
  }, [open, file.id, scopeId]);
  if (!open)
    return (
      <Button variant="ghost" onClick={show} className="file-open-preview">
        <FileSearch size={16} />
        Anteprima PDF
      </Button>
    );
  return (
    <div className="file-preview">
      <Button
        variant="ghost"
        aria-label="Chiudi anteprima"
        className="icon-button"
        onClick={close}>
        <X size={17} />
      </Button>
      {error ? (
        <small role="status">Anteprima non disponibile.</small>
      ) : data === undefined ? (
        <small role="status">Apertura…</small>
      ) : (
        <Suspense fallback={<small>Apertura PDF…</small>}>
          <PdfPage data={data} onFailure={fail} />
        </Suspense>
      )}
    </div>
  );
};

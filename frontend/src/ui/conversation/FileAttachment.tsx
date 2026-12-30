import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Download, FileText } from 'lucide-react';
import { ReactReduxContext } from 'react-redux';
import { chiaveRevisioneAssetSync } from '../../application/store/dispositiviSlice';
import type { GroupId } from '../../domain/gruppi';
import {
  fileKind,
  formatFileSize,
  type AllegatoFile,
} from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { audioFileType } from '../../infrastructure/media/audioFile';
import {
  isSyncedAssetInFlight,
  requestMissingSyncedAsset,
} from '../../infrastructure/media/assetSyncBridge';
import { loadFile } from '../../infrastructure/persistence/localPersistence';
import { Button } from '../kit/Button';
import { AudioFilePlayer } from './AudioFilePlayer';
import { FilePreview, PdfPreview } from './FilePreview';

const EMPTY_SUBSCRIBE = () => () => {};
const ZERO_SNAPSHOT = () => 0;
const FALSE_SNAPSHOT = () => false;

const useOptionalFileSync = (
  scopeId: string,
  fileId: string,
): { hasLinkedDevices: boolean; syncRevision: number } => {
  const reduxContext = useContext(ReactReduxContext);
  const store = reduxContext?.store;
  const revisionKey = chiaveRevisioneAssetSync('file', scopeId, fileId);

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      store ? store.subscribe(onStoreChange) : EMPTY_SUBSCRIBE(),
    [store],
  );
  const getRevision = useCallback((): number => {
    if (!store) return 0;
    const state = store.getState() as {
      dispositivi?: { assetSyncRevision?: Record<string, number> };
    };
    return state.dispositivi?.assetSyncRevision?.[revisionKey] ?? 0;
  }, [revisionKey, store]);
  const getHasLinkedDevices = useCallback((): boolean => {
    if (!store) return false;
    const state = store.getState() as {
      dispositivi?: { dispositivi?: readonly unknown[] };
    };
    return (state.dispositivi?.dispositivi?.length ?? 0) > 1;
  }, [store]);

  const syncRevision = useSyncExternalStore(
    subscribe,
    getRevision,
    ZERO_SNAPSHOT,
  );
  const hasLinkedDevices = useSyncExternalStore(
    subscribe,
    getHasLinkedDevices,
    FALSE_SNAPSHOT,
  );
  return { hasLinkedDevices, syncRevision };
};

const triggerBrowserFileDownload = (loaded: {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}): void => {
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
};

type FileAttachmentCardProps = {
  messageId?: string;
  group?: boolean;
  scopeId: TacitusId | GroupId;
  file: AllegatoFile;
};

export const FileAttachmentCard = ({
  file,
  scopeId,
  messageId,
  group,
}: FileAttachmentCardProps) => {
  const fileKey = `${scopeId}:${file.id}`;
  const sync = useOptionalFileSync(scopeId, file.id);
  const kind = fileKind(file);
  if (kind !== 'document')
    return (
      <FilePreview
        key={fileKey}
        file={file}
        kind={kind}
        scopeId={scopeId}
        {...sync}
      />
    );
  return (
    <DocumentAttachment
      messageId={messageId}
      group={group}
      key={fileKey}
      file={file}
      scopeId={scopeId}
      {...sync}
    />
  );
};

const DocumentAttachment = ({
  file,
  scopeId,
  messageId,
  group,
  hasLinkedDevices,
  syncRevision,
}: FileAttachmentCardProps & ReturnType<typeof useOptionalFileSync>) => {
  const [downloading, setDownloading] = useState(false);
  const [syncing, setSyncing] = useState(() =>
    isSyncedAssetInFlight('file', scopeId, file.id),
  );
  const [error, setError] = useState('');
  const [prevSyncRevision, setPrevSyncRevision] = useState(syncRevision);
  if (prevSyncRevision !== syncRevision) {
    setPrevSyncRevision(syncRevision);
    setSyncing(false);
    setError('');
  }
  const mountedRef = useRef(true);
  const requestedRef = useRef(false);
  const pendingDownloadRef = useRef(false);
  const syncRevisionRef = useRef(syncRevision);
  const lastHandledRevisionRef = useRef(syncRevision);

  useEffect(() => {
    syncRevisionRef.current = syncRevision;
  }, [syncRevision]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const performDownload = useCallback(
    async (allowSyncRequest: boolean) => {
      setDownloading(true);
      setError('');
      try {
        const loaded = await loadFile(leggiIdentitaLocale(), scopeId, file.id);
        if (!mountedRef.current) return;
        setSyncing(false);
        triggerBrowserFileDownload(loaded);
      } catch {
        if (!mountedRef.current) return;
        if (allowSyncRequest && hasLinkedDevices && !requestedRef.current) {
          requestedRef.current = true;
          pendingDownloadRef.current = true;
          const revBefore = syncRevisionRef.current;
          setSyncing(true);
          try {
            const requested = await requestMissingSyncedAsset(
              'file',
              scopeId,
              file.id,
            );
            if (!mountedRef.current || syncRevisionRef.current > revBefore) {
              return;
            }
            if (
              !requested &&
              !isSyncedAssetInFlight('file', scopeId, file.id)
            ) {
              pendingDownloadRef.current = false;
              setSyncing(false);
              setError('File non disponibile.');
            }
          } catch {
            if (!mountedRef.current || syncRevisionRef.current > revBefore) {
              return;
            }
            pendingDownloadRef.current = false;
            setSyncing(false);
            setError('File non disponibile.');
          }
          return;
        }
        if (
          hasLinkedDevices &&
          isSyncedAssetInFlight('file', scopeId, file.id)
        ) {
          pendingDownloadRef.current = true;
          setSyncing(true);
          return;
        }
        setSyncing(false);
        setError('File non disponibile.');
      } finally {
        if (mountedRef.current) {
          setDownloading(false);
        }
      }
    },
    [file.id, hasLinkedDevices, scopeId],
  );

  useEffect(() => {
    if (syncRevision <= lastHandledRevisionRef.current) return;
    lastHandledRevisionRef.current = syncRevision;
    if (pendingDownloadRef.current) {
      pendingDownloadRef.current = false;
      void performDownload(false);
    }
  }, [performDownload, syncRevision]);

  const handleDownload = useCallback(() => {
    if (downloading || syncing) return;
    void performDownload(true);
  }, [downloading, performDownload, syncing]);

  const audioType = audioFileType(file);
  const metadata = (
    <>
      <strong title={file.name}>{file.name}</strong>
      <small>{formatFileSize(file.size)}</small>
      {syncing && (
        <small className="media-sync-status" role="status">
          Sincronizzazione file…
        </small>
      )}
      {!syncing && error && (
        <small className="error" role="alert">
          {error}
        </small>
      )}
    </>
  );
  return (
    <>
      {file.mimeType === 'application/pdf' && (
        <PdfPreview file={file} scopeId={scopeId} key={syncRevision} />
      )}
      <div
        className={
          audioType ? 'file-attachment audio-file' : 'file-attachment'
        }>
        {audioType ? (
          <AudioFilePlayer
            messageId={messageId}
            group={group}
            file={file}
            scopeId={scopeId}
            hasLinkedDevices={hasLinkedDevices}
            mimeType={audioType}>
            {metadata}
          </AudioFilePlayer>
        ) : (
          <>
            <span className="file-attachment-icon" aria-hidden="true">
              <FileText size={20} />
            </span>
            <span className="file-attachment-meta">{metadata}</span>
          </>
        )}
        <Button
          type="button"
          variant="ghost"
          className="icon-button file-attachment-download"
          disabled={downloading || syncing}
          onClick={handleDownload}
          aria-label={`Scarica ${file.name}`}
          title={`Scarica ${file.name}`}>
          <Download size={18} aria-hidden="true" />
        </Button>
      </div>
    </>
  );
};

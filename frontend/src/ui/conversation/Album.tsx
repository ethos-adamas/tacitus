import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Pencil, ChevronUp, Plus, X } from 'lucide-react';
import { ReactReduxContext } from 'react-redux';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  rifiutaFoto,
  rispondiAlbum,
} from '../../application/album/trasferimentiAlbum';
import {
  rifiutaFileContatto,
  rispondiFileContatto,
} from '../../application/files/trasferimentiFile';
import { formatFileSize, MAX_MESSAGE_LENGTH } from '../../domain/messaggi';
import { consensoFotoCambiato } from '../../application/store/albumSlice';
import { chiaveRevisioneAssetSync } from '../../application/store/dispositiviSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { MAX_IMAGES } from '../../infrastructure/album/album';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import {
  isSyncedAssetInFlight,
  requestMissingSyncedAsset,
} from '../../infrastructure/media/assetSyncBridge';
import { loadAlbum } from '../../infrastructure/persistence/localPersistence';
import { SelectField, TextInput } from '../kit/Fields';
import { Button } from '../kit/Button';
import {
  formatSendingFallbackLabel,
  parseAlbumSendingProgress,
  reconcileAlbumDockState,
  type AlbumDockSyncState,
  type PhotoThumbnailSendingState,
} from './albumDockState';

const EMPTY_SUBSCRIBE = () => () => {};
const ZERO_SNAPSHOT = () => 0;
const FALSE_SNAPSHOT = () => false;

const useOptionalAlbumSync = (
  scopeId: string,
  albumId: string,
): { hasLinkedDevices: boolean; syncRevision: number } => {
  const reduxContext = useContext(ReactReduxContext);
  const store = reduxContext?.store;
  const revisionKey = chiaveRevisioneAssetSync('album', scopeId, albumId);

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

type AlbumThumbnailProps = {
  src: string;
  index: number;
  onOpen: (index: number) => void;
};

const AlbumThumbnail = ({ index, onOpen, src }: AlbumThumbnailProps) => {
  const open = () => onOpen(index);
  return (
    <Button
      type="button"
      variant="ghost"
      className="album-photo"
      aria-label={`Apri foto ${index + 1}`}
      onClick={open}>
      <img src={src} alt={`Foto ${index + 1}`} loading="lazy" />
    </Button>
  );
};

type AlbumGalleryProps = {
  tacitusId: TacitusId | GroupId;
  id: string;
  onLoaded: (id: string, images: readonly string[]) => void;
  onOpen: (id: string, index: number) => void;
};

type LoadedAlbumState = Readonly<{
  key: string;
  images: readonly string[];
  error: string;
  syncing: boolean;
}>;

export const AlbumGallery = ({
  id,
  onLoaded,
  onOpen,
  tacitusId,
}: AlbumGalleryProps) => {
  const albumKey = `${tacitusId}:${id}`;
  const { hasLinkedDevices, syncRevision } = useOptionalAlbumSync(
    tacitusId,
    id,
  );
  const requestedKeyRef = useRef<string | undefined>(undefined);
  const syncRevisionRef = useRef(syncRevision);
  useEffect(() => {
    syncRevisionRef.current = syncRevision;
  }, [syncRevision]);
  const [loaded, setLoaded] = useState<LoadedAlbumState>({
    key: albumKey,
    images: [],
    error: '',
    syncing: false,
  });

  useEffect(() => {
    let active = true;
    void loadAlbum(leggiIdentitaLocale(), tacitusId, id)
      .then(value => {
        if (!active) return;
        setLoaded({ key: albumKey, images: value, error: '', syncing: false });
        onLoaded(id, value);
      })
      .catch(() => {
        if (!active) return;
        if (!hasLinkedDevices) {
          setLoaded({
            key: albumKey,
            images: [],
            error: 'Foto non disponibili.',
            syncing: false,
          });
          return;
        }
        if (requestedKeyRef.current !== albumKey) {
          requestedKeyRef.current = albumKey;
          const revBefore = syncRevisionRef.current;
          setLoaded({
            key: albumKey,
            images: [],
            error: '',
            syncing: true,
          });
          void requestMissingSyncedAsset('album', tacitusId, id)
            .then(requested => {
              if (!active || syncRevisionRef.current > revBefore) return;
              if (
                !requested &&
                !isSyncedAssetInFlight('album', tacitusId, id)
              ) {
                setLoaded(prev =>
                  prev.key === albumKey && prev.images.length === 0
                    ? {
                        key: albumKey,
                        images: [],
                        error: 'Foto non disponibili.',
                        syncing: false,
                      }
                    : prev,
                );
              }
            })
            .catch(() => {
              if (!active || syncRevisionRef.current > revBefore) return;
              setLoaded({
                key: albumKey,
                images: [],
                error: 'Foto non disponibili.',
                syncing: false,
              });
            });
          return;
        }
        if (isSyncedAssetInFlight('album', tacitusId, id)) {
          setLoaded({
            key: albumKey,
            images: [],
            error: '',
            syncing: true,
          });
          return;
        }
        setLoaded({
          key: albumKey,
          images: [],
          error: 'Foto non disponibili.',
          syncing: false,
        });
      });
    return () => {
      active = false;
    };
  }, [albumKey, hasLinkedDevices, id, onLoaded, syncRevision, tacitusId]);

  const images = loaded.key === albumKey ? loaded.images : [];
  const error = loaded.key === albumKey ? loaded.error : '';
  const syncing = loaded.key === albumKey ? loaded.syncing : false;
  const openPhoto = (index: number) => onOpen(id, index);
  return (
    <div className="album-gallery">
      {syncing && images.length === 0 && (
        <p role="status" className="media-sync-status">
          Sincronizzazione foto…
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {images.map((src, index) => (
        <AlbumThumbnail
          key={`${tacitusId}-${id}-${index}`}
          src={src}
          index={index}
          onOpen={openPhoto}
        />
      ))}
    </div>
  );
};

export const AlbumConsent = ({ tacitusId }: { tacitusId: TacitusId }) => {
  const dispatch = useDispatch();
  const consent = useSelector(
    state => state.album.preferenze.contatti[tacitusId] ?? 'ask',
  );
  const change = (event: ChangeEvent<HTMLSelectElement>) => {
    const value = event.target.value;
    if (value === 'ask' || value === 'allow' || value === 'block')
      dispatch(consensoFotoCambiato({ tacitusId, consenso: value }));
  };
  return (
    <SelectField
      className="contact-photo-select"
      label="Foto e file"
      aria-label="Foto e file da questo contatto"
      value={consent}
      onChange={change}>
      <option value="ask">Chiedi per foto e video</option>
      <option value="allow">Accetta automaticamente</option>
      <option value="block">Blocca tutti gli allegati</option>
    </SelectField>
  );
};

const PhotoEditor = lazy(() => import('./PhotoEditor'));
type PhotoEdit = (id: string, bytes: Uint8Array) => void;
type FotoPreview = Readonly<{ id: string; src: string }>;

type AlbumPreviewProps = {
  personal?: boolean;
  scopeKey?: TacitusId | GroupId;
  foto: readonly FotoPreview[];
  onEdit?: PhotoEdit;
  preparing: boolean;
  sending: boolean;
  sendDisabled: boolean;
  progress?: string;
  canAddMore?: boolean;
  onAddMore?: () => void;
  onAbortSend?: () => void;
  onDismissFocus?: () => void;
  onRemove: (fotoId: string) => void;
  onCancel: () => void;
  caption?: string;
  onCaption?: (caption: string) => void;
  onSend: () => void;
};

type PhotoThumbnailProps = {
  onEdit?: PhotoEdit;
  foto: FotoPreview;
  index: number;
  disabled: boolean;
  sending: boolean;
  sendingState: PhotoThumbnailSendingState | undefined;
  tabIndex: number | undefined;
  onRemove: (fotoId: string, index: number) => void;
};

const PhotoThumbnail = ({
  onEdit,
  disabled,
  foto,
  index,
  onRemove,
  sending,
  sendingState,
  tabIndex,
}: PhotoThumbnailProps) => {
  const [editing, setEditing] = useState(false);
  const close = () => setEditing(false);
  const edit = () => setEditing(true);
  const apply = (bytes: Uint8Array) => onEdit?.(foto.id, bytes);
  const remove = () => onRemove(foto.id, index);
  const sendingAltSuffix =
    sendingState === 'sent'
      ? ' (inviata)'
      : sendingState === 'active'
        ? ' (in invio)'
        : sendingState === 'queued'
          ? ' (in coda)'
          : '';
  return (
    <figure data-private data-sending-state={sendingState}>
      {!sending && onEdit && (
        <Button
          variant="ghost"
          className="edit-photo"
          disabled={disabled}
          tabIndex={tabIndex}
          aria-label={'Modifica foto ' + (index + 1)}
          onClick={edit}>
          <Pencil size={14} />
        </Button>
      )}
      {editing && !sending && (
        <Suspense fallback={null}>
          <PhotoEditor src={foto.src} onClose={close} onApply={apply} />
        </Suspense>
      )}
      <img src={foto.src} alt={`Anteprima ${index + 1}${sendingAltSuffix}`} />
      {!sending && (
        <Button
          type="button"
          variant="ghost"
          className="album-thumb-remove"
          disabled={disabled}
          tabIndex={tabIndex}
          aria-label={`Rimuovi foto ${index + 1}`}
          onClick={remove}>
          <span className="album-thumb-remove-badge" aria-hidden="true">
            <X size={13} aria-hidden="true" />
          </span>
        </Button>
      )}
    </figure>
  );
};

export const AlbumPreview = ({
  personal,
  onEdit,
  caption,
  onCaption,
  canAddMore = false,
  foto,
  onAbortSend,
  onAddMore,
  onCancel,
  onDismissFocus,
  onRemove,
  onSend,
  preparing,
  progress,
  scopeKey,
  sendDisabled,
  sending,
}: AlbumPreviewProps) => {
  const handleCaption = (event: ChangeEvent<HTMLInputElement>) =>
    onCaption?.(event.currentTarget.value);
  const captionKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (
      event.key === 'Enter' &&
      !event.nativeEvent.isComposing &&
      !sendDisabled
    ) {
      event.preventDefault();
      onSend();
    }
  };
  const panelId = useId();
  const dockRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dockFocusedRef = useRef(false);
  const bodyFocusedRef = useRef(false);
  const visible = foto.length > 0 || preparing || sending;
  const prevVisibleRef = useRef(visible);
  const prevSendingRef = useRef(sending);
  const pendingRemoveIndexRef = useRef<number | undefined>(undefined);
  const onDismissFocusRef = useRef(onDismissFocus);
  useLayoutEffect(() => {
    onDismissFocusRef.current = onDismissFocus;
  }, [onDismissFocus]);

  const nextSnapshot = {
    scopeKey,
    visible,
    sending,
    preparing,
    fotoCount: foto.length,
  };
  const [dockState, setDockState] = useState<AlbumDockSyncState>(() => ({
    ...nextSnapshot,
    collapsed: visible ? sending : false,
  }));
  const effectiveDock = reconcileAlbumDockState(dockState, nextSnapshot);
  if (effectiveDock !== dockState) {
    setDockState(effectiveDock);
  }
  const collapsed = effectiveDock.collapsed;

  useLayoutEffect(() => {
    const prevVisible = prevVisibleRef.current;
    const prevSending = prevSendingRef.current;
    prevVisibleRef.current = visible;
    prevSendingRef.current = sending;

    const activeElement = document.activeElement;
    const focusDroppedToBody =
      activeElement === null || activeElement === document.body;

    if (!visible) {
      const shouldRestoreInput =
        prevVisible && dockFocusedRef.current && focusDroppedToBody;
      dockFocusedRef.current = false;
      bodyFocusedRef.current = false;
      pendingRemoveIndexRef.current = undefined;
      if (shouldRestoreInput) {
        onDismissFocusRef.current?.();
      }
      return;
    }

    if (collapsed) {
      pendingRemoveIndexRef.current = undefined;
      const focusInsideBody =
        activeElement instanceof Node &&
        Boolean(bodyRef.current?.contains(activeElement));
      if (focusInsideBody || (bodyFocusedRef.current && focusDroppedToBody)) {
        bodyFocusedRef.current = false;
        toggleRef.current?.focus({ preventScroll: true });
      }
      return;
    }

    if (pendingRemoveIndexRef.current !== undefined) {
      const removedIndex = pendingRemoveIndexRef.current;
      pendingRemoveIndexRef.current = undefined;
      if (focusDroppedToBody) {
        const removeButtons =
          foto.length > 0
            ? bodyRef.current?.querySelectorAll<HTMLButtonElement>(
                '.album-thumb-remove:not(:disabled)',
              )
            : undefined;
        if (removeButtons && removeButtons.length > 0) {
          const targetIndex = Math.min(removedIndex, removeButtons.length - 1);
          removeButtons[targetIndex]?.focus({ preventScroll: true });
        } else {
          const addMoreButton =
            bodyRef.current?.querySelector<HTMLButtonElement>(
              '.album-add-more',
            );
          if (addMoreButton) {
            addMoreButton.focus({ preventScroll: true });
          } else {
            bodyFocusedRef.current = false;
            toggleRef.current?.focus({ preventScroll: true });
          }
        }
      }
      return;
    }

    if (
      prevSending &&
      !sending &&
      bodyFocusedRef.current &&
      (focusDroppedToBody || activeElement === listRef.current)
    ) {
      bodyFocusedRef.current = false;
      toggleRef.current?.focus({ preventScroll: true });
    }
  }, [collapsed, foto.length, sending, visible]);

  if (!visible) return null;

  const progressMeta = sending
    ? parseAlbumSendingProgress(progress, foto.length)
    : { activePhotoIndex: undefined, overallPercent: undefined };
  const activeThumb =
    sending && progressMeta.activePhotoIndex !== undefined
      ? (foto[progressMeta.activePhotoIndex] ?? foto[0])
      : foto[0];

  const handleDockFocusCapture = () => {
    dockFocusedRef.current = true;
  };

  const handleDockBlurCapture = (event: ReactFocusEvent<HTMLElement>) => {
    if (
      !(event.relatedTarget instanceof Node) ||
      !dockRef.current?.contains(event.relatedTarget)
    ) {
      dockFocusedRef.current = false;
    }
  };

  const handleBodyFocusCapture = () => {
    bodyFocusedRef.current = true;
  };

  const handleBodyBlurCapture = (event: ReactFocusEvent<HTMLDivElement>) => {
    if (
      !(event.relatedTarget instanceof Node) ||
      !bodyRef.current?.contains(event.relatedTarget)
    ) {
      bodyFocusedRef.current = false;
    }
  };

  const handleToggleCollapsed = () => {
    setDockState(prev => ({ ...prev, collapsed: !prev.collapsed }));
  };

  const handleDockKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' && !collapsed) {
      event.preventDefault();
      event.stopPropagation();
      setDockState(prev => ({ ...prev, collapsed: true }));
      toggleRef.current?.focus({ preventScroll: true });
    }
  };

  const handleRemovePhoto = (fotoId: string, index: number) => {
    pendingRemoveIndexRef.current = index;
    onRemove(fotoId);
  };

  const resolveSendingState = (
    index: number,
  ): PhotoThumbnailSendingState | undefined => {
    if (!sending || progressMeta.activePhotoIndex === undefined) {
      return undefined;
    }
    if (index < progressMeta.activePhotoIndex) return 'sent';
    if (index === progressMeta.activePhotoIndex) return 'active';
    return 'queued';
  };

  const sendingStatusText = progress ?? formatSendingFallbackLabel(foto.length);
  const toggleActionLabel = sending
    ? collapsed
      ? 'Espandi stato invio album'
      : 'Riduci stato invio album'
    : collapsed
      ? 'Espandi anteprima album'
      : 'Riduci anteprima album';
  const toggleAriaLabel = sending
    ? `${toggleActionLabel}, ${sendingStatusText}`
    : `${toggleActionLabel}, ${foto.length} di ${MAX_IMAGES} foto`;
  const hasPreviewItems = foto.length > 0 || (canAddMore && Boolean(onAddMore));
  const bodyTabIndex = collapsed ? -1 : undefined;

  return (
    <section
      ref={dockRef}
      className="album-preview"
      aria-label="Anteprima album"
      data-collapsed={collapsed ? 'true' : 'false'}
      data-sending={sending ? 'true' : 'false'}
      onFocusCapture={handleDockFocusCapture}
      onBlurCapture={handleDockBlurCapture}
      onKeyDown={handleDockKeyDown}>
      <div className="album-dock">
        <div className="album-dock-header">
          <div
            className="album-dock-summary"
            data-private={collapsed && activeThumb ? true : undefined}>
            {collapsed && activeThumb && (
              <img
                className="album-dock-mini-thumb"
                src={activeThumb.src}
                alt=""
                aria-hidden="true"
              />
            )}
            {sending ? (
              <span
                className="album-dock-status-text"
                role="status"
                aria-live="polite">
                {sendingStatusText}
              </span>
            ) : (
              <>
                <strong className="album-dock-count">
                  {foto.length}/{MAX_IMAGES} foto
                </strong>
                {preparing ? (
                  <span
                    className="album-dock-hint"
                    role="status"
                    aria-live="polite">
                    Preparazione foto…
                  </span>
                ) : !sendDisabled ? (
                  <span
                    className="album-dock-hint"
                    role="status"
                    aria-live="polite">
                    Pronto · premi Invio
                  </span>
                ) : null}
              </>
            )}
          </div>
          {onCaption && hasPreviewItems && !sending && !collapsed && (
            <div className="album-caption">
              <TextInput
                data-private-edit
                value={caption}
                maxLength={MAX_MESSAGE_LENGTH}
                aria-label="Didascalia foto"
                placeholder="Didascalia facoltativa"
                onChange={handleCaption}
                onKeyDown={captionKeyDown}
                tabIndex={bodyTabIndex}
              />
            </div>
          )}
          <button
            ref={toggleRef}
            type="button"
            className="album-dock-toggle"
            aria-expanded={!collapsed}
            aria-controls={panelId}
            aria-label={toggleAriaLabel}
            title={toggleActionLabel}
            onClick={handleToggleCollapsed}>
            <span className="album-dock-chevron" aria-hidden="true">
              <ChevronUp size={16} />
            </span>
          </button>
          {sending && (
            <span
              className={
                progressMeta.overallPercent === undefined
                  ? 'album-dock-progress-track is-indeterminate'
                  : 'album-dock-progress-track'
              }
              aria-hidden="true">
              <span
                className="album-dock-progress-fill"
                style={
                  progressMeta.overallPercent !== undefined
                    ? {
                        transform: `scaleX(${Math.max(0.04, progressMeta.overallPercent / 100)})`,
                      }
                    : undefined
                }
              />
            </span>
          )}
        </div>
        <div
          ref={bodyRef}
          id={panelId}
          className="album-dock-body-wrap"
          aria-hidden={collapsed}
          inert={collapsed || undefined}
          onFocusCapture={handleBodyFocusCapture}
          onBlurCapture={handleBodyBlurCapture}>
          <div className="album-dock-body">
            <div className="album-dock-content">
              {hasPreviewItems && (
                <div
                  ref={listRef}
                  className="album-preview-list"
                  role={sending ? 'group' : undefined}
                  tabIndex={sending && !collapsed ? 0 : undefined}
                  aria-label={sending ? 'Foto in invio' : undefined}>
                  {foto.map((item, index) => (
                    <PhotoThumbnail
                      onEdit={onEdit}
                      key={item.id}
                      foto={item}
                      index={index}
                      disabled={preparing || sending}
                      sending={sending}
                      sendingState={resolveSendingState(index)}
                      tabIndex={bodyTabIndex}
                      onRemove={handleRemovePhoto}
                    />
                  ))}
                  {canAddMore && onAddMore && (
                    <button
                      type="button"
                      className="album-add-more"
                      aria-label="Aggiungi altre foto"
                      title="Aggiungi altre foto"
                      tabIndex={bodyTabIndex}
                      onClick={onAddMore}>
                      <Plus size={20} aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
              <div className="album-preview-actions">
                {sending ? (
                  onAbortSend ? (
                    <Button
                      key="abort"
                      type="button"
                      variant="danger"
                      className="album-dock-action"
                      tabIndex={bodyTabIndex}
                      onClick={onAbortSend}>
                      <span className="album-dock-action-label">
                        Interrompi album
                      </span>
                    </Button>
                  ) : null
                ) : (
                  <>
                    <Button
                      key="cancel"
                      type="button"
                      variant="secondary"
                      className="album-dock-action"
                      tabIndex={bodyTabIndex}
                      onClick={onCancel}>
                      <span className="album-dock-action-label">
                        Annulla album
                      </span>
                    </Button>
                    <Button
                      key="send"
                      type="button"
                      variant="primary"
                      className="album-dock-action"
                      disabled={sendDisabled}
                      tabIndex={bodyTabIndex}
                      onClick={onSend}>
                      <span className="album-dock-action-label">
                        {personal ? 'Salva album' : 'Invia album'}
                      </span>
                    </Button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

type AlbumTransferStatusProps =
  | { scope?: 'contatto'; tacitusId: TacitusId }
  | { scope: 'gruppo'; tacitusId: GroupId };

export const AlbumTransferStatus = (props: AlbumTransferStatusProps) => {
  const offer = useSelector(state =>
    props.scope === 'gruppo' ? undefined : state.album.offerte[props.tacitusId],
  );
  const fileOffer = useSelector(state =>
    props.scope === 'gruppo'
      ? undefined
      : state.album.offerteFile[props.tacitusId],
  );
  const accept = () => {
    if (props.scope !== 'gruppo') rispondiAlbum(props.tacitusId, true);
  };
  const reject = () => {
    if (props.scope !== 'gruppo') rifiutaFoto(props.tacitusId);
  };
  const acceptFile = () => {
    if (props.scope !== 'gruppo') rispondiFileContatto(props.tacitusId, true);
  };
  const rejectFile = () => {
    if (props.scope !== 'gruppo') rifiutaFileContatto(props.tacitusId);
  };
  if (!offer && !fileOffer) return null;
  return (
    <div className="album-transfer-status">
      {offer && (
        <div className="album-consent" role="status">
          <p>Accettare foto da questo contatto?</p>
          <small>
            {offer.count} foto. Se accetti, riceverai anche le prossime foto e i
            prossimi video. Se rifiuti, bloccherai tutti gli allegati di questo
            contatto. Puoi cambiare scelta nelle sue impostazioni.
          </small>
          <div className="album-transfer-actions">
            <Button type="button" onClick={accept}>
              Accetta foto
            </Button>
            <Button type="button" onClick={reject}>
              Rifiuta foto
            </Button>
          </div>
        </div>
      )}
      {fileOffer && (
        <div className="album-consent" role="status">
          <p data-private>Accettare il file «{fileOffer.name}»?</p>
          <small>
            {formatFileSize(fileOffer.size)}. Se accetti, riceverai anche le
            prossime foto e i prossimi video. Se rifiuti, bloccherai tutti gli
            allegati di questo contatto. Puoi cambiare scelta nelle sue
            impostazioni.
          </small>
          <div className="album-transfer-actions">
            <Button type="button" onClick={acceptFile}>
              Accetta file
            </Button>
            <Button type="button" onClick={rejectFile}>
              Rifiuta
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};

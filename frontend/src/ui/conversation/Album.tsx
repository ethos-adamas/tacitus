import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { ImagePlus, X } from 'lucide-react';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  annullaAlbum,
  rifiutaFoto,
  rispondiAlbum,
} from '../../application/album/trasferimentiAlbum';
import { annullaAlbumGruppo } from '../../application/album/trasferimentiAlbumGruppo';
import {
  annullaFile,
  rifiutaFileContatto,
  rispondiFileContatto,
} from '../../application/files/trasferimentiFile';
import { formatFileSize } from '../../domain/messaggi';
import { consensoFotoCambiato } from '../../application/store/albumSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { MAX_IMAGES } from '../../infrastructure/album/album';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { loadAlbum } from '../../infrastructure/persistence/localPersistence';
import { SelectField } from '../kit/Fields';
import { Button } from '../kit/Button';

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
}>;

export const AlbumGallery = ({
  id,
  onLoaded,
  onOpen,
  tacitusId,
}: AlbumGalleryProps) => {
  const albumKey = `${tacitusId}:${id}`;
  const [loaded, setLoaded] = useState<LoadedAlbumState>({
    key: albumKey,
    images: [],
    error: '',
  });
  useEffect(() => {
    let active = true;
    void loadAlbum(leggiIdentitaLocale(), tacitusId, id)
      .then(value => {
        if (!active) return;
        setLoaded({ key: albumKey, images: value, error: '' });
        onLoaded(id, value);
      })
      .catch(() => {
        if (active) {
          setLoaded({
            key: albumKey,
            images: [],
            error: 'Foto non disponibili.',
          });
        }
      });
    return () => {
      active = false;
    };
  }, [albumKey, tacitusId, id, onLoaded]);
  const images = loaded.key === albumKey ? loaded.images : [];
  const error = loaded.key === albumKey ? loaded.error : '';
  const openPhoto = (index: number) => onOpen(id, index);
  return (
    <div className="album-gallery">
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
      <option value="ask">Chiedi consenso</option>
      <option value="allow">Accetta automaticamente</option>
      <option value="block">Non ricevere</option>
    </SelectField>
  );
};

type PhotoPickerProps = {
  disabled: boolean;
  title?: string;
  onFiles: (files: File[]) => void;
};

export const PhotoPicker = ({ disabled, onFiles, title }: PhotoPickerProps) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const openPicker = () => inputRef.current?.click();
  const chooseFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length) onFiles(files);
  };
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        className="icon-button"
        disabled={disabled}
        onClick={openPicker}
        aria-label="Aggiungi foto"
        title={title ?? 'Aggiungi foto'}>
        <ImagePlus size={22} aria-hidden="true" />
      </Button>
      <input
        ref={inputRef}
        className="photo-picker-input"
        aria-label="Scegli foto"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        disabled={disabled}
        onChange={chooseFiles}
      />
    </>
  );
};

type FotoPreview = Readonly<{ id: string; src: string }>;

type AlbumPreviewProps = {
  foto: readonly FotoPreview[];
  preparing: boolean;
  sending: boolean;
  sendDisabled: boolean;
  onRemove: (fotoId: string) => void;
  onCancel: () => void;
  onSend: () => void;
};

type PhotoThumbnailProps = {
  foto: FotoPreview;
  index: number;
  disabled: boolean;
  onRemove: (fotoId: string) => void;
};

const PhotoThumbnail = ({
  disabled,
  foto,
  index,
  onRemove,
}: PhotoThumbnailProps) => {
  const remove = () => onRemove(foto.id);
  return (
    <figure>
      <img src={foto.src} alt={`Anteprima ${index + 1}`} />
      <Button
        type="button"
        variant="ghost"
        disabled={disabled}
        aria-label={`Rimuovi foto ${index + 1}`}
        onClick={remove}>
        <X size={18} aria-hidden="true" />
      </Button>
    </figure>
  );
};

export const AlbumPreview = ({
  foto,
  onCancel,
  onRemove,
  onSend,
  preparing,
  sendDisabled,
  sending,
}: AlbumPreviewProps) => {
  if (!foto.length && !preparing && !sending) return null;
  return (
    <section className="album-preview" aria-label="Anteprima album">
      <div className="album-preview-heading">
        <strong>
          {foto.length}/{MAX_IMAGES} foto
        </strong>
        {preparing ? (
          <span role="status">Preparazione foto…</span>
        ) : !sending && !sendDisabled ? (
          <span role="status">Pronto · premi Invio</span>
        ) : null}
      </div>
      <div className="album-preview-list">
        {foto.map((item, index) => (
          <PhotoThumbnail
            key={item.id}
            foto={item}
            index={index}
            disabled={preparing || sending}
            onRemove={onRemove}
          />
        ))}
      </div>
      <div className="album-preview-actions">
        <Button type="button" disabled={sending} onClick={onCancel}>
          Annulla album
        </Button>
        <Button
          type="button"
          variant="primary"
          disabled={sendDisabled}
          onClick={onSend}>
          Invia album
        </Button>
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
  const progress = useSelector(state => state.album.progresso[props.tacitusId]);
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
  const cancelTransfer = () => {
    annullaFile(props.tacitusId);
    if (props.scope === 'gruppo') annullaAlbumGruppo(props.tacitusId);
    else annullaAlbum(props.tacitusId);
  };
  if (!offer && !fileOffer && !progress) return null;
  return (
    <div className="album-transfer-status">
      {offer && (
        <div className="album-consent" role="status">
          <p>Accettare foto da questo contatto?</p>
          <small>
            {offer.count} foto. Accettando, anche le successive saranno
            accettate. Puoi revocare il consenso nelle impostazioni del
            contatto.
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
          <p>Accettare il file «{fileOffer.name}»?</p>
          <small>
            Dimensione: {formatFileSize(fileOffer.size)}. Accettando, i
            successivi allegati di questo contatto saranno accettati
            automaticamente.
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
      {progress && (
        <div className="album-progress" role="status">
          <p>{progress}</p>
          <div className="album-transfer-actions">
            <Button type="button" onClick={cancelTransfer}>
              {/album|foto/i.test(progress)
                ? 'Interrompi album'
                : 'Interrompi trasferimento'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};

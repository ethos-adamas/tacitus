import { useRef, useState, type ChangeEvent } from 'react';
import {
  impostaFotoProfilo,
  selectFotoProfilo,
} from '../../application/identity/fotoProfilo';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { PHOTO_TYPES } from '../../infrastructure/album/album';
import { prepareProfilePhoto } from '../../infrastructure/identity/profilePhoto';
import { Button } from '../kit/Button';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { Modal } from '../kit/Modal';
import { ProfilePhoto } from './ProfilePhoto';

type PhotoPreview = { bytes: Uint8Array; src: string };

export const ProfilePhotoSettings = ({ name }: { name: string }) => {
  const dispatch = useDispatch();
  const hasPhoto = useSelector(state => Boolean(selectFotoProfilo(state)));
  const inputRef = useRef<HTMLInputElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<PhotoPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const choose = () => inputRef.current?.click();
  const readFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const bytes = await prepareProfilePhoto(file);
      const src =
        'data:image/webp;base64,' + btoa(String.fromCharCode(...bytes));
      setPreview({ bytes, src });
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Impossibile leggere la foto.',
      );
    } finally {
      setBusy(false);
    }
  };
  const closePreview = () => {
    setError(undefined);
    setPreview(undefined);
  };
  const rejectPreview = () => {
    setPreview(undefined);
    setError('Impossibile mostrare l’anteprima. Scegli un’altra foto.');
  };
  const restoreFocus = (event: Event) => {
    event.preventDefault();
    chooseRef.current?.focus();
  };
  const save = () => {
    if (!preview) return;
    try {
      dispatch(impostaFotoProfilo(preview.bytes));
      closePreview();
    } catch {
      setError('Impossibile salvare la foto profilo. Riprova.');
    }
  };
  const remove = () => {
    dispatch(impostaFotoProfilo(null));
    setError(undefined);
    chooseRef.current?.focus();
  };

  return (
    <>
      <div
        className="profile-photo-settings"
        role="group"
        aria-busy={busy}
        aria-label="Foto profilo">
        <span className="avatar" aria-hidden="true">
          <ProfilePhoto name={name} />
        </span>
        <input
          ref={inputRef}
          type="file"
          hidden
          accept={PHOTO_TYPES.join(',')}
          aria-label="Scegli foto profilo"
          onChange={readFile}
        />
        <Button ref={chooseRef} disabled={busy} onClick={choose}>
          {busy ? 'Preparazione…' : hasPhoto ? 'Cambia foto' : 'Aggiungi foto'}
        </Button>
        {hasPhoto && (
          <ConfirmDialog
            trigger={
              <Button variant="danger" disabled={busy}>
                Rimuovi foto
              </Button>
            }
            title="Rimuovere la foto profilo?"
            description="La rimozione verrà comunicata ai tuoi contatti e ai dispositivi collegati."
            confirmLabel="Rimuovi foto"
            onConfirm={remove}
          />
        )}
      </div>
      {error && !preview && <p role="alert">{error}</p>}
      {preview && (
        <Modal
          open
          title="Foto profilo"
          description="La foto verrà condivisa con i tuoi contatti e sincronizzata sui dispositivi collegati."
          onOpenChange={closePreview}
          onCloseAutoFocus={restoreFocus}
          footer={
            <div className="dialog-actions">
              <Button onClick={closePreview}>Annulla</Button>
              <Button variant="primary" onClick={save}>
                Salva foto
              </Button>
            </div>
          }>
          <img
            className="profile-photo-preview"
            src={preview.src}
            alt="Anteprima della foto profilo"
            draggable={false}
            onError={rejectPreview}
          />
          {error && <p role="alert">{error}</p>}
        </Modal>
      )}
    </>
  );
};

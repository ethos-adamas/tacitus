import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  aggiungiFoto,
  annullaAnteprima,
  inviaAnteprima,
  leggiFotoAnteprima,
  rimuoviFoto,
} from '../album/anteprimeAlbum';
import { erroreMostrato } from '../store/feedbackSlice';
import { useDispatch, useSelector } from '../store/hooks';

export const useAnteprimaAlbum = (
  scopeId: TacitusId | GroupId,
  disabled: boolean,
  scope: 'contatto' | 'gruppo' = 'contatto',
) => {
  const dispatch = useDispatch();
  const meta = useSelector(state => state.album.anteprime[scopeId]);
  const progress = useSelector(state => state.album.progresso[scopeId]);
  const anotherSending = useSelector(state =>
    Object.entries(state.album.anteprime).some(
      ([peer, anteprima]) => peer !== scopeId && anteprima.invio,
    ),
  );
  const foto = leggiFotoAnteprima(scopeId);
  const preparing = meta?.preparazione ?? false;
  const sending = meta?.invio ?? false;
  const photosDisabled = disabled || preparing || sending || !!progress;
  const sendDisabled = photosDisabled || !foto.length || anotherSending;

  const onFiles = (files: File[]) => {
    void aggiungiFoto(scopeId, files, scope);
  };
  const onFilesError = (reason: unknown) => {
    dispatch(
      erroreMostrato(
        reason instanceof Error && reason.message
          ? reason.message
          : 'Acquisizione foto non riuscita.',
      ),
    );
  };
  const onRemove = (fotoId: string) => rimuoviFoto(scopeId, fotoId);
  const onCancel = () => annullaAnteprima(scopeId);
  const onSend = () => {
    void inviaAnteprima(scopeId, scope);
  };

  return {
    foto,
    preparing,
    sending,
    photosDisabled,
    sendDisabled,
    onFiles,
    onFilesError,
    onRemove,
    onCancel,
    onSend,
  };
};

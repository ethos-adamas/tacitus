import { useCallback } from 'react';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  type AlbumScope,
  aggiungiFoto,
  annullaAnteprima,
  inviaAnteprima,
  leggiFotoAnteprima,
  rimuoviFoto,
} from '../album/anteprimeAlbum';
import { erroreMostrato } from '../store/feedbackSlice';
import { useDispatch, useSelector } from '../store/hooks';
import { selectSendingAlbumScopeId } from '../store/selectors';

export const useAnteprimaAlbum = (
  scopeId: TacitusId | GroupId,
  disabled: boolean,
  scope: AlbumScope = 'contatto',
) => {
  const dispatch = useDispatch();
  const meta = useSelector(state => state.album.anteprime[scopeId]);
  const progress = useSelector(state => state.album.progresso[scopeId]);
  const sendingScopeId = useSelector(selectSendingAlbumScopeId);
  const anotherSending =
    sendingScopeId !== undefined && sendingScopeId !== scopeId;
  const foto = leggiFotoAnteprima(scopeId);
  const preparing = meta?.preparazione ?? false;
  const sending = meta?.invio ?? false;
  const photosDisabled = disabled || preparing || sending || !!progress;
  const sendDisabled = photosDisabled || !foto.length || anotherSending;

  const onFiles = useCallback(
    (files: File[]) => {
      void aggiungiFoto(scopeId, files, scope);
    },
    [scope, scopeId],
  );
  const onFilesError = useCallback(
    (reason: unknown) => {
      dispatch(
        erroreMostrato(
          reason instanceof Error && reason.message
            ? reason.message
            : 'Acquisizione foto non riuscita.',
        ),
      );
    },
    [dispatch],
  );
  const onRemove = useCallback(
    (fotoId: string) => rimuoviFoto(scopeId, fotoId),
    [scopeId],
  );
  const onCancel = useCallback(() => annullaAnteprima(scopeId), [scopeId]);
  const onSend = useCallback(
    (caption?: string) => {
      if (caption === undefined) void inviaAnteprima(scopeId, scope);
      else void inviaAnteprima(scopeId, scope, caption);
    },
    [scope, scopeId],
  );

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

import type { GroupId } from '../../domain/gruppi';
import {
  estrattoRisposta,
  fileKind,
  type Messaggio,
} from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { decodeAlbumDataUrl } from '../../infrastructure/album/albumDataUrl';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { announceLocalSyncedAsset } from '../../infrastructure/media/assetSyncBridge';
import {
  loadAlbum,
  loadFile,
  saveAlbum,
  saveFile,
} from '../../infrastructure/persistence/localPersistence';
import { inviaAlbum } from '../album/trasferimentiAlbum';
import { inviaAlbumGruppo } from '../album/trasferimentiAlbumGruppo';
import { inviaFileContatto, inviaFileGruppo } from '../files/trasferimentiFile';
import { sendVoiceMessage } from '../media/voiceOutbox';
import {
  loadAndDecryptVoiceMessage,
  prepareSavedVoiceMessage,
} from '../media/voiceMessaging';
import {
  inoltroTestoGruppoRichiesto,
  inoltroTestoRichiesto,
  invioContattoCondivisoGruppoRichiesto,
  invioContattoCondivisoRichiesto,
} from '../store/eventi';
import { messaggioSalvatoAggiunto } from '../store/messaggiSalvatiSlice';
import type { AppDispatch } from '../store/rootReducer';

export type ChatTarget =
  | { tipo: 'contatto' | 'salvati'; id: TacitusId }
  | { tipo: 'gruppo'; id: GroupId };

const testoPubblico = (m: Messaggio) =>
  m.sondaggio
    ? [m.testo, ...m.sondaggio.opzioni.map(option => '• ' + option)].join('\n')
    : m.testo;
export const testoSelezione = (items: readonly Messaggio[]) =>
  items.map(item => testoPubblico(item) || estrattoRisposta(item)).join('\n');

export const inoltraMessaggi = async (
  source: ChatTarget,
  to: ChatTarget,
  items: readonly Messaggio[],
  dispatch: AppDispatch,
  active = () => true,
  onAccepted?: (messageId: string) => void,
) => {
  const ensureActive = () => {
    if (!active()) throw new Error('Invio interrotto.');
  };
  for (const item of items) {
    ensureActive();
    const testo = testoPubblico(item);
    const saved: Messaggio = {
      id: crypto.randomUUID(),
      direzione: 'inviato',
      creatoIl: Date.now(),
      testo,
      ...(source.tipo === 'salvati'
        ? {}
        : {
            origine: {
              tipo: source.tipo,
              scopeId: source.id,
              messageId: item.id,
            },
          }),
    };
    const identity = () => leggiIdentitaLocale();
    let accepted = true;
    if (item.album) {
      const images = (
        await loadAlbum(identity(), source.id, item.album.id)
      ).map(decodeAlbumDataUrl);
      if (images.length !== item.album.count)
        throw new Error('Alcune foto non sono disponibili.');
      ensureActive();
      if (to.tipo === 'salvati') {
        saved.album = { id: saved.id, count: images.length };
        await saveAlbum(identity(), to.id, saved.id, images);
      } else
        accepted = await (to.tipo === 'gruppo'
          ? inviaAlbumGruppo(to.id, images, testo)
          : inviaAlbum(to.id, images, testo));
    } else if (item.file) {
      const { bytes } = await loadFile(identity(), source.id, item.file.id);
      ensureActive();
      if (to.tipo === 'salvati') {
        saved.file = { ...item.file, id: saved.id };
        await saveFile(identity(), to.id, saved.file, bytes);
      } else {
        const file = new File([new Uint8Array(bytes)], item.file.name, {
          type: item.file.mimeType,
        });
        const kind = fileKind(item.file);
        accepted = await (to.tipo === 'gruppo'
          ? inviaFileGruppo(to.id, file, testo, kind)
          : inviaFileContatto(to.id, file, testo, kind));
      }
    } else if (item.vocale) {
      const { mimeType, waveform, durationMs } = item.vocale;
      const clip = {
        bytes: await loadAndDecryptVoiceMessage(identity(), item.vocale, {
          scopeId: source.id,
        }),
        mimeType,
        waveform,
        durationMs,
      };
      ensureActive();
      if (to.tipo === 'salvati')
        saved.vocale = await prepareSavedVoiceMessage(identity(), clip);
      else {
        await sendVoiceMessage(
          identity(),
          to.tipo === 'gruppo' ? { groupId: to.id } : { contattoId: to.id },
          clip,
          dispatch,
          active,
        );
      }
    } else if (item.contattoCondiviso) {
      const contatto = item.contattoCondiviso;
      if (to.tipo === 'salvati') saved.contattoCondiviso = contatto;
      else
        dispatch(
          to.tipo === 'gruppo'
            ? invioContattoCondivisoGruppoRichiesto({
                groupId: to.id,
                contatto,
              })
            : invioContattoCondivisoRichiesto({ tacitusId: to.id, contatto }),
        );
    } else if (to.tipo !== 'salvati') {
      dispatch(
        to.tipo === 'gruppo'
          ? inoltroTestoGruppoRichiesto({ groupId: to.id, testo })
          : inoltroTestoRichiesto({ tacitusId: to.id, testo }),
      );
    }
    if (!accepted)
      throw new Error(
        'Allegato non inviato. Verifica la disponibilità e riprova.',
      );
    if (to.tipo === 'salvati') {
      ensureActive();
      dispatch(messaggioSalvatoAggiunto(saved));
      if (saved.album)
        void announceLocalSyncedAsset('album', to.id, saved.album.id);
      if (saved.file)
        void announceLocalSyncedAsset('file', to.id, saved.file.id);
      if (saved.vocale)
        void announceLocalSyncedAsset('voice', to.id, saved.vocale.blobId);
    }
    onAccepted?.(item.id);
  }
};

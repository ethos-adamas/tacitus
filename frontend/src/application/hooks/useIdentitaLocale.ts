import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { annullaAlbum } from '../album/trasferimentiAlbum';
import { svuotaAnteprime } from '../album/anteprimeAlbum';
import { preferenzeAlbumCaricate } from '../store/albumSlice';
import { useEffect } from 'react';
import { conversazioniCaricate } from '../store/conversazioniSlice';
import {
  sessioniGruppoRipristinate,
  sessioniSicureRipristinate,
} from '../store/eventi';
import { erroreMostrato } from '../store/feedbackSlice';
import { gruppiCaricati } from '../store/gruppiSlice';
import { messaggiSalvatiCaricati } from '../store/messaggiSalvatiSlice';
import {
  identitaLocaleAssente,
  identitaLocaleDisponibile,
} from '../store/identitaLocaleSlice';
import { relazioniCaricate } from '../store/relazioniSlice';
import { useDispatch } from '../store/hooks';
import {
  leggiIdentitaLocale,
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../infrastructure/identity/identitaLocaleCorrente';
import { createIdentity } from '../../infrastructure/identity/identityProvider';
import {
  unsubscribeWebPush,
  webPushSupported,
} from '../../infrastructure/notifications/webPush';
import {
  clearLocalData,
  loadIdentity,
  loadState,
  resetLegacyData,
  saveIdentity,
} from '../../infrastructure/persistence/localPersistence';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import type { PersistedGroupSession } from '../../infrastructure/secure-session/sessioniGruppo';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';

export const useIdentitaLocale = (): void => {
  const dispatch = useDispatch();

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        await resetLegacyData();
        const identity = await loadIdentity();
        if (!active) return;
        if (!identity) {
          dispatch(identitaLocaleAssente());
          return;
        }
        const persisted = await loadState(identity);
        if (!active) return;
        memorizzaIdentitaLocale(identity);
        if (persisted) {
          if (persisted.album)
            dispatch(preferenzeAlbumCaricate(persisted.album));
          dispatch(relazioniCaricate(persisted.relazioni));
          dispatch(conversazioniCaricate(persisted.conversazioni));
          if (persisted.gruppi) dispatch(gruppiCaricati(persisted.gruppi));
          if (persisted.messaggiSalvati)
            dispatch(messaggiSalvatiCaricati(persisted.messaggiSalvati));
          if (persisted.sessioniSicure) {
            const eligibleSecure: Record<TacitusId, string> = {};
            (
              Object.entries(persisted.sessioniSicure) as Array<
                [TacitusId, string]
              >
            ).forEach(([tacitusId, json]) => {
              const rel = persisted.relazioni.relazioni[tacitusId];
              if (
                persisted.relazioni.contatti[tacitusId] &&
                !persisted.relazioni.blocchi[tacitusId] &&
                rel?.stato === 'attiva' &&
                rel.offlineCapable === true
              ) {
                eligibleSecure[tacitusId] = json;
              }
            });
            const restoredContacts = sessioniSicureAttive.ripristinaStati(
              identity,
              eligibleSecure,
            );
            if (restoredContacts.length > 0) {
              dispatch(sessioniSicureRipristinate(restoredContacts));
            }
          }
          if (persisted.sessioniGruppo && persisted.gruppi) {
            const eligibleGroups: Record<GroupId, PersistedGroupSession> = {};
            (
              Object.entries(persisted.sessioniGruppo) as Array<
                [GroupId, PersistedGroupSession]
              >
            ).forEach(([groupId, sessionState]) => {
              if (persisted.gruppi?.perGruppo[groupId]?.stato === 'attivo') {
                eligibleGroups[groupId] = sessionState;
              }
            });
            const readyGroups = sessioniGruppoAttive.ripristinaStati(
              identity,
              eligibleGroups,
            );
            if (readyGroups.length > 0) {
              dispatch(sessioniGruppoRipristinate(readyGroups));
            }
          }
        }
        dispatch(
          identitaLocaleDisponibile({
            nickname: identity.nickname,
            tacitusId: identity.tacitusId,
          }),
        );
      } catch {
        if (active) {
          dispatch(
            erroreMostrato(
              'I dati locali non possono essere letti. Cancella i dati per ripartire.',
            ),
          );
          dispatch(identitaLocaleAssente());
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [dispatch]);
};

export const useGestioneIdentitaLocale = () => {
  const dispatch = useDispatch();

  const crea = async (nickname: string) => {
    const identity = await createIdentity(nickname);
    await saveIdentity(identity);
    memorizzaIdentitaLocale(identity);
    dispatch(
      identitaLocaleDisponibile({
        nickname: identity.nickname,
        tacitusId: identity.tacitusId,
      }),
    );
  };

  const cancella = async () => {
    leggiIdentitaLocale();
    if (webPushSupported()) {
      try {
        await unsubscribeWebPush(endpoint => {
          leggiRelay().disiscriviPush(endpoint);
        });
      } catch {
        // Best-effort: la cancellazione locale deve procedere comunque.
      }
    }
    annullaAlbum();
    svuotaAnteprime();
    sessioniSicureAttive.eliminaTutte();
    sessioniGruppoAttive.eliminaTutti();
    await clearLocalData();
    rimuoviIdentitaLocale();
    location.reload();
  };

  return { cancella, crea };
};

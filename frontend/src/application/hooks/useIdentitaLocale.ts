import { useEffect } from 'react';
import type { GroupId } from '../../domain/gruppi';
import { creaBundleMigrazione } from '../../domain/mergeIdentita';
import { PRIMARY_DEVICE_ID } from '../../domain/sincronizzazioneDispositivi';
import type { TacitusId } from '../../domain/tacitusId';
import { annullaAlbum } from '../album/trasferimentiAlbum';
import { svuotaAnteprime } from '../album/anteprimeAlbum';
import { buildPersistedState } from '../listeners/persistenzaListeners';
import { preferenzeAlbumCaricate } from '../store/albumSlice';
import { conversazioniCaricate } from '../store/conversazioniSlice';
import {
  dispositivoLocaleImpostato,
  statoDispositiviResettato,
} from '../store/dispositiviSlice';
import {
  sessioniGruppoRipristinate,
  sessioniSicureRipristinate,
  statoApplicazioneBloccato,
} from '../store/eventi';
import { avvisoMostrato, erroreMostrato } from '../store/feedbackSlice';
import { gruppiCaricati } from '../store/gruppiSlice';
import {
  appLockStatoAggiornato,
  identitaLocaleAssente,
  identitaLocaleBloccata,
  identitaLocaleDisponibile,
} from '../store/identitaLocaleSlice';
import { messaggiSalvatiCaricati } from '../store/messaggiSalvatiSlice';
import { relazioniCaricate } from '../store/relazioniSlice';
import { useDispatch, useStore } from '../store/hooks';
import type { AppDispatch } from '../store/store';
import {
  leggiIdentitaLocale,
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../infrastructure/identity/identitaLocaleCorrente';
import {
  createIdentity,
  type LinkedDeviceIdentity,
  type LocalIdentity,
} from '../../infrastructure/identity/identityProvider';
import {
  unsubscribeWebPush,
  webPushSupported,
} from '../../infrastructure/notifications/webPush';
import {
  clearLocalData,
  deleteAppLockRecord,
  enqueueStateSave,
  loadAppLockRecord,
  loadIdentity,
  loadState,
  resetLegacyData,
  saveAppLockRecord,
  saveIdentity,
  savePendingMigration,
} from '../../infrastructure/persistence/localPersistence';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import {
  changeAppLockPasscode,
  clearActiveLockKey,
  createAppLock,
  setActiveLockKey,
  unlockAppLock,
  type AutoLockMinutes,
} from '../../infrastructure/security/appLock';
import type { PersistedGroupSession } from '../../infrastructure/secure-session/sessioniGruppo';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';

const hydratePersistedState = async (
  identity: LocalIdentity,
  dispatch: AppDispatch,
  appLockAttivo: boolean,
  autoLockMinutes: AutoLockMinutes,
  isStillActive: () => boolean = () => true,
): Promise<void> => {
  const persisted = await loadState(identity);
  if (!isStillActive()) return;
  memorizzaIdentitaLocale(identity);
  if (persisted) {
    if (persisted.album) dispatch(preferenzeAlbumCaricate(persisted.album));
    dispatch(relazioniCaricate(persisted.relazioni));
    dispatch(conversazioniCaricate(persisted.conversazioni));
    if (persisted.gruppi) dispatch(gruppiCaricati(persisted.gruppi));
    if (persisted.messaggiSalvati) {
      dispatch(messaggiSalvatiCaricati(persisted.messaggiSalvati));
    }
    if (persisted.sessioniSicure) {
      const eligibleSecure: Record<TacitusId, string> = {};
      (
        Object.entries(persisted.sessioniSicure) as Array<[TacitusId, string]>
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
    dispositivoLocaleImpostato(
      identity.provider === 'linked-device'
        ? identity.deviceId
        : PRIMARY_DEVICE_ID,
    ),
  );
  dispatch(
    identitaLocaleDisponibile({
      nickname: identity.nickname,
      tacitusId: identity.tacitusId,
      appLockAttivo,
      autoLockMinutes,
    }),
  );
};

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
        const appLockRecord = await loadAppLockRecord();
        if (!active) return;
        if (appLockRecord) {
          clearActiveLockKey();
          dispatch(
            identitaLocaleBloccata({
              identita: {
                nickname: identity.nickname,
                tacitusId: identity.tacitusId,
              },
              autoLockMinutes: appLockRecord.autoLockMinutes,
            }),
          );
          return;
        }
        await hydratePersistedState(identity, dispatch, false, 0, () => active);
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
  const store = useStore();

  const crea = async (nickname: string) => {
    const identity = await createIdentity(nickname);
    await saveIdentity(identity);
    memorizzaIdentitaLocale(identity);
    dispatch(statoDispositiviResettato(PRIMARY_DEVICE_ID));
    dispatch(
      identitaLocaleDisponibile({
        nickname: identity.nickname,
        tacitusId: identity.tacitusId,
        appLockAttivo: false,
        autoLockMinutes: 0,
      }),
    );
  };

  const collegaDispositivo = async (identity: LinkedDeviceIdentity) => {
    await saveIdentity(identity);
    memorizzaIdentitaLocale(identity);
    dispatch(statoDispositiviResettato(identity.deviceId));
    dispatch(
      identitaLocaleDisponibile({
        nickname: identity.nickname,
        tacitusId: identity.tacitusId,
        appLockAttivo: false,
        autoLockMinutes: 0,
      }),
    );
  };

  const migraSuDispositivoCollegato = async (
    identity: LinkedDeviceIdentity,
  ) => {
    const currentState = store.getState();
    if (currentState.identitaLocale.stato !== 'pronta') {
      throw new Error('Identità locale non disponibile per la migrazione.');
    }
    const sourceTacitusId = currentState.identitaLocale.identita.tacitusId;
    const bundle = creaBundleMigrazione({
      sorgenteTacitusId: sourceTacitusId,
      contatti: currentState.relazioni.contatti,
      conversazioni: currentState.conversazioni.perContatto,
      gruppi: currentState.gruppi.perGruppo,
      messaggiSalvati: currentState.messaggiSalvati.dati.messaggi,
    });
    const currentPersisted = buildPersistedState(currentState);
    const archivedPerGruppo = {} as NonNullable<
      typeof currentPersisted.gruppi
    >['perGruppo'];
    const sourceGroups = currentPersisted.gruppi?.perGruppo ?? {};
    for (const groupId of Object.keys(sourceGroups) as GroupId[]) {
      const gruppo = sourceGroups[groupId];
      if (!gruppo) continue;
      archivedPerGruppo[groupId] = {
        ...gruppo,
        stato: gruppo.stato === 'eliminato' ? 'eliminato' : 'rimosso',
        certificatoMembro: {
          creatoreNickname: '',
          creatorePublicKey: '',
          epoca: Math.max(1, Math.trunc(gruppo.certificatoMembro.epoca || 1)),
          firma: '',
        },
        invitatiInAttesa: {},
      };
    }
    const preservedState = {
      ...currentPersisted,
      relazioni: {
        ...currentPersisted.relazioni,
        intenti: {},
        relazioni: Object.fromEntries(
          Object.entries(currentPersisted.relazioni.relazioni).map(
            ([id, rel]) => [
              id,
              { tacitusId: rel.tacitusId, stato: 'da-riattivare' as const },
            ],
          ),
        ),
      },
      gruppi: { perGruppo: archivedPerGruppo },
      sessioniSicure: undefined,
      sessioniGruppo: undefined,
    };
    annullaAlbum();
    svuotaAnteprime();
    sessioniSicureAttive.eliminaTutte();
    sessioniGruppoAttive.eliminaTutti();
    memorizzaIdentitaLocale(identity);
    await saveIdentity(identity);
    await enqueueStateSave(identity, preservedState);
    await savePendingMigration(identity, bundle);
    dispatch(relazioniCaricate(preservedState.relazioni));
    dispatch(gruppiCaricati({ perGruppo: archivedPerGruppo }));
    dispatch(sessioniSicureRipristinate([]));
    dispatch(sessioniGruppoRipristinate([]));
    dispatch(statoDispositiviResettato(identity.deviceId));
    dispatch(
      identitaLocaleDisponibile({
        nickname: identity.nickname,
        tacitusId: identity.tacitusId,
        appLockAttivo: currentState.identitaLocale.appLockAttivo,
        autoLockMinutes: currentState.identitaLocale.autoLockMinutes,
      }),
    );
    dispatch(
      avvisoMostrato(
        'Dispositivo collegato al nuovo Tacitus ID: unione e sincronizzazione E2EE delle chat avviate.',
      ),
    );
  };

  const sblocca = async (passcode: string) => {
    const [identity, appLockRecord] = await Promise.all([
      loadIdentity(),
      loadAppLockRecord(),
    ]);
    if (!identity || !appLockRecord) {
      throw new Error('Identità locale o blocco non disponibili.');
    }
    const lockKey = await unlockAppLock(appLockRecord, passcode);
    setActiveLockKey(lockKey);
    try {
      await hydratePersistedState(
        identity,
        dispatch,
        true,
        appLockRecord.autoLockMinutes,
      );
    } catch (reason) {
      clearActiveLockKey();
      throw reason;
    }
  };

  const blocca = () => {
    const state = store.getState().identitaLocale;
    if (state.stato !== 'pronta' || !state.appLockAttivo) return;
    annullaAlbum();
    svuotaAnteprime();
    sessioniSicureAttive.eliminaTutte();
    sessioniGruppoAttive.eliminaTutti();
    clearActiveLockKey();
    rimuoviIdentitaLocale();
    dispatch(
      identitaLocaleBloccata({
        identita: state.identita,
        autoLockMinutes: state.autoLockMinutes,
      }),
    );
    dispatch(statoApplicazioneBloccato());
  };

  const attivaPasscode = async (
    passcode: string,
    autoLockMinutes: AutoLockMinutes,
  ) => {
    const identity = leggiIdentitaLocale();
    const { record, lockKey } = await createAppLock(passcode, autoLockMinutes);
    setActiveLockKey(lockKey);
    await saveAppLockRecord(record);
    await enqueueStateSave(identity, buildPersistedState(store.getState()));
    dispatch(
      appLockStatoAggiornato({
        appLockAttivo: true,
        autoLockMinutes,
      }),
    );
    dispatch(avvisoMostrato('Blocco con passcode attivato.'));
  };

  const disattivaPasscode = async (currentPasscode: string) => {
    const identity = leggiIdentitaLocale();
    const record = await loadAppLockRecord();
    if (!record) return;
    await unlockAppLock(record, currentPasscode);
    clearActiveLockKey();
    await deleteAppLockRecord();
    await enqueueStateSave(identity, buildPersistedState(store.getState()));
    dispatch(
      appLockStatoAggiornato({
        appLockAttivo: false,
        autoLockMinutes: 0,
      }),
    );
    dispatch(avvisoMostrato('Blocco con passcode disattivato.'));
  };

  const cambiaPasscode = async (
    currentPasscode: string,
    nextPasscode: string,
  ) => {
    const record = await loadAppLockRecord();
    if (!record) throw new Error('Blocco con passcode non attivo.');
    const updated = await changeAppLockPasscode(
      record,
      currentPasscode,
      nextPasscode,
    );
    await saveAppLockRecord(updated);
    dispatch(avvisoMostrato('Passcode aggiornato.'));
  };

  const impostaAutoLock = async (autoLockMinutes: AutoLockMinutes) => {
    const record = await loadAppLockRecord();
    if (!record) return;
    await saveAppLockRecord({ ...record, autoLockMinutes });
    dispatch(
      appLockStatoAggiornato({
        appLockAttivo: true,
        autoLockMinutes,
      }),
    );
  };

  const cancella = async () => {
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
    clearActiveLockKey();
    await clearLocalData();
    rimuoviIdentitaLocale();
    location.reload();
  };

  return {
    attivaPasscode,
    blocca,
    cambiaPasscode,
    cancella,
    collegaDispositivo,
    crea,
    disattivaPasscode,
    impostaAutoLock,
    migraSuDispositivoCollegato,
    sblocca,
  };
};

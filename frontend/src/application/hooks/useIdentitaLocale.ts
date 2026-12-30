import {
  preferenzeChatCaricate,
  ricercaGifOnlineImpostata,
} from '../store/preferenzeChatSlice';
import {
  canSearchGifsOnline,
  setGifSearchPermission,
} from '../../infrastructure/persistence/gifSearchPrivacy';
import { useEffect } from 'react';
import type { GroupId, Gruppo } from '../../domain/gruppi';
import {
  normalizzaNickname,
  validaNickname,
} from '../../domain/identitaLocale';
import { creaBundleMigrazione } from '../../domain/mergeIdentita';
import type { TacitusId } from '../../domain/tacitusId';
import { annullaAlbum } from '../album/trasferimentiAlbum';
import { annullaAlbumGruppo } from '../album/trasferimentiAlbumGruppo';
import { svuotaAnteprime } from '../album/anteprimeAlbum';
import { annullaFile } from '../files/trasferimentiFile';
import { applyLocalNicknameUpdate } from '../identity/applyLocalNicknameUpdate';
import {
  buildPersistedState,
  flushPendingPersistence,
} from '../listeners/persistenzaListeners';
import { preferenzeAlbumCaricate } from '../store/albumSlice';
import { fotoProfiloCaricate } from '../store/fotoProfiloSlice';
import { chatArchiviateCaricate } from '../store/chatArchiviateSlice';
import { chatFissateCaricate } from '../store/chatFissateSlice';
import { conversazioniCaricate } from '../store/conversazioniSlice';
import {
  dispositivoLocaleImpostato,
  statoDispositiviResettato,
  statoSyncDispositiviCaricato,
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
import { outboxCaricata, outboxSvuotata } from '../store/outboxSlice';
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
  ensureIdentityDeviceMetadata,
  signNicknameUpdate,
  type BrowserIdentity,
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
  rewrapEncryptedState,
  saveAppLockRecord,
  saveIdentity,
  saveMergedIdentity,
} from '../../infrastructure/persistence/localPersistence';
import {
  assertNoPendingTransfers,
  transferInProgress,
} from '../../infrastructure/persistence/linkedIdentityMerge';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import {
  changeAppLockPasscode,
  clearActiveLockKey,
  createAppLock,
  getActiveLockKey,
  setActiveLockKey,
  unlockAppLock,
  type AutoLockMinutes,
} from '../../infrastructure/security/appLock';
import { extractPeerIdFromCompositeKey } from '../../infrastructure/secure-session/compositePeerKey';
import type { PersistedGroupSession } from '../../infrastructure/secure-session/sessioniGruppo';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';

const lastNicknameUpdatedAtByTacitusId = new Map<TacitusId, number>();

const restoreGifPrivacy = (dispatch: AppDispatch, saved?: boolean) => {
  if (saved === false) setGifSearchPermission(false);
  else if (!canSearchGifsOnline()) dispatch(ricercaGifOnlineImpostata(false));
};

const hydratePersistedState = async (
  rawIdentity: LocalIdentity,
  dispatch: AppDispatch,
  appLockAttivo: boolean,
  autoLockMinutes: AutoLockMinutes,
  isStillActive: () => boolean = () => true,
): Promise<void> => {
  const { identity, changed } = ensureIdentityDeviceMetadata(rawIdentity);
  if (changed) {
    await saveIdentity(identity);
    if (!isStillActive()) return;
  }
  const persisted = await loadState(identity);
  if (!isStillActive()) return;
  memorizzaIdentitaLocale(identity);
  dispatch(dispositivoLocaleImpostato(identity.deviceId!));
  if (persisted) {
    if (persisted.album) dispatch(preferenzeAlbumCaricate(persisted.album));
    if (persisted.preferenzeChat)
      dispatch(preferenzeChatCaricate(persisted.preferenzeChat));
    if (persisted.chatArchiviate) {
      dispatch(chatArchiviateCaricate(persisted.chatArchiviate));
    }
    if (persisted.chatFissate) {
      dispatch(chatFissateCaricate(persisted.chatFissate));
    }
    dispatch(relazioniCaricate(persisted.relazioni));
    if (persisted.fotoProfilo)
      dispatch(fotoProfiloCaricate(persisted.fotoProfilo));
    dispatch(conversazioniCaricate(persisted.conversazioni));
    if (persisted.gruppi) dispatch(gruppiCaricati(persisted.gruppi));
    if (persisted.messaggiSalvati) {
      dispatch(messaggiSalvatiCaricati(persisted.messaggiSalvati));
    }
    if (persisted.outbox) {
      dispatch(outboxCaricata(persisted.outbox));
    }
    if (persisted.syncDispositivi) {
      dispatch(statoSyncDispositiviCaricato(persisted.syncDispositivi));
    }
    if (persisted.sessioniSicure) {
      const eligibleSecure: Record<string, string> = {};
      Object.entries(persisted.sessioniSicure).forEach(
        ([compositeKey, json]) => {
          const tacitusId = extractPeerIdFromCompositeKey(compositeKey);
          const rel = persisted.relazioni.relazioni[tacitusId];
          if (
            persisted.relazioni.contatti[tacitusId] &&
            !persisted.relazioni.blocchi[tacitusId] &&
            rel?.stato === 'attiva' &&
            rel.offlineCapable === true
          ) {
            eligibleSecure[compositeKey] = json;
          }
        },
      );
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
  restoreGifPrivacy(dispatch, persisted?.preferenzeChat?.ricercaGifOnline);
  const identityNicknameUpdatedAt = identity.nicknameUpdatedAt;
  const effectiveNicknameUpdatedAt =
    persisted?.nicknameUpdatedAt !== undefined &&
    identityNicknameUpdatedAt !== undefined
      ? Math.max(persisted.nicknameUpdatedAt, identityNicknameUpdatedAt)
      : (persisted?.nicknameUpdatedAt ?? identityNicknameUpdatedAt);
  dispatch(
    identitaLocaleDisponibile({
      nickname: identity.nickname,
      tacitusId: identity.tacitusId,
      appLockAttivo,
      autoLockMinutes,
      ...(effectiveNicknameUpdatedAt !== undefined
        ? { nicknameUpdatedAt: effectiveNicknameUpdatedAt }
        : {}),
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
              'Impossibile leggere i dati salvati su questo dispositivo. Cancella i dati per ripartire.',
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
    const rawIdentity = await createIdentity(nickname);
    const { identity } = ensureIdentityDeviceMetadata(rawIdentity);
    await saveIdentity(identity);
    memorizzaIdentitaLocale(identity);
    dispatch(statoDispositiviResettato(identity.deviceId!));
    dispatch(outboxSvuotata());
    restoreGifPrivacy(dispatch);
    dispatch(
      identitaLocaleDisponibile({
        nickname: identity.nickname,
        tacitusId: identity.tacitusId,
        appLockAttivo: false,
        autoLockMinutes: 0,
      }),
    );
  };

  const collegaDispositivo = async (rawIdentity: BrowserIdentity) => {
    const { identity } = ensureIdentityDeviceMetadata(rawIdentity);
    await saveIdentity(identity);
    memorizzaIdentitaLocale(identity);
    dispatch(statoDispositiviResettato(identity.deviceId!));
    dispatch(outboxSvuotata());
    restoreGifPrivacy(dispatch);
    dispatch(
      identitaLocaleDisponibile({
        nickname: identity.nickname,
        tacitusId: identity.tacitusId,
        appLockAttivo: false,
        autoLockMinutes: 0,
        ...(rawIdentity.nicknameUpdatedAt !== undefined
          ? { nicknameUpdatedAt: rawIdentity.nicknameUpdatedAt }
          : {}),
      }),
    );
  };

  const checkTransfers = () => {
    const album = store.getState().album;
    if (
      Object.keys(album.offerte).length ||
      Object.keys(album.offerteFile).length ||
      Object.keys(album.progresso).length ||
      Object.values(album.anteprime).some(
        entry => entry.preparazione || entry.invio || entry.fotoIds.length,
      )
    )
      throw transferInProgress();
  };

  const verificaUnione = async () => {
    checkTransfers();
    await assertNoPendingTransfers();
  };

  const migraSuDispositivoCollegato = async (rawIdentity: BrowserIdentity) => {
    const { identity } = ensureIdentityDeviceMetadata(rawIdentity);
    const currentState = store.getState();
    if (currentState.identitaLocale.stato !== 'pronta') {
      throw new Error('Identità locale non pronta per il collegamento.');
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
    const nextPerGruppo = {} as Record<GroupId, Gruppo>;
    const sourceGroups = currentPersisted.gruppi?.perGruppo ?? {};
    for (const groupId of Object.keys(sourceGroups) as GroupId[]) {
      const gruppo = sourceGroups[groupId];
      if (!gruppo) continue;
      const belongsToTarget =
        gruppo.creatoreId === identity.tacitusId ||
        Boolean(gruppo.membri[identity.tacitusId]);
      if (belongsToTarget) {
        nextPerGruppo[groupId] = gruppo;
      } else {
        nextPerGruppo[groupId] = {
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
    }
    const sanitizedContatti = Object.fromEntries(
      Object.entries(currentPersisted.relazioni.contatti).map(
        ([id, contatto]) => [
          id,
          {
            tacitusId: contatto.tacitusId,
            nickname: contatto.nickname,
            ...(contatto.aggiuntoIl !== undefined
              ? { aggiuntoIl: contatto.aggiuntoIl }
              : {}),
          },
        ],
      ),
    );
    const album = {
      abilitate: currentState.album.preferenze.abilitate,
      contatti: Object.fromEntries(
        Object.entries(currentState.album.preferenze.contatti).filter(
          ([, consent]) => consent === 'block',
        ),
      ),
    };
    const preservedState = {
      ...currentPersisted,
      album,
      fotoProfilo: undefined,
      relazioni: {
        ...currentPersisted.relazioni,
        contatti: sanitizedContatti,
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
      gruppi: { perGruppo: nextPerGruppo },
      chatArchiviate: undefined,
      chatFissate: undefined,
      outbox: undefined,
      sessioniSicure: undefined,
      sessioniGruppo: undefined,
      syncDispositivi: undefined,
    };
    const assertCurrent = () => {
      checkTransfers();
      const latest = store.getState();
      if (
        latest.identitaLocale !== currentState.identitaLocale ||
        latest.conversazioni.perContatto !==
          currentState.conversazioni.perContatto ||
        latest.gruppi.perGruppo !== currentState.gruppi.perGruppo ||
        latest.messaggiSalvati.dati !== currentState.messaggiSalvati.dati ||
        latest.relazioni.contatti !== currentState.relazioni.contatti ||
        latest.relazioni.blocchi !== currentState.relazioni.blocchi ||
        latest.album.preferenze !== currentState.album.preferenze
      )
        throw new Error('Le chat sono cambiate durante l’unione. Riprova.');
    };
    await saveMergedIdentity(
      identity,
      preservedState,
      bundle,
      {
        lockKey: getActiveLockKey(),
        expectedLockEnabled: currentState.identitaLocale.appLockAttivo,
      },
      assertCurrent,
    );
    annullaAlbum();
    annullaAlbumGruppo();
    annullaFile();
    svuotaAnteprime();
    sessioniSicureAttive.eliminaTutte();
    sessioniGruppoAttive.eliminaTutti();
    memorizzaIdentitaLocale(identity);
    dispatch(statoDispositiviResettato(identity.deviceId!));
    dispatch(preferenzeAlbumCaricate(album));
    dispatch(relazioniCaricate(preservedState.relazioni));
    dispatch(gruppiCaricati({ perGruppo: nextPerGruppo }));
    dispatch(
      chatArchiviateCaricate({ chiavi: [], rimuoviAllArrivoMessaggio: true }),
    );
    dispatch(chatFissateCaricate({ ordine: [] }));
    dispatch(outboxSvuotata());
    dispatch(sessioniSicureRipristinate([]));
    dispatch(sessioniGruppoRipristinate([]));
    dispatch(
      identitaLocaleDisponibile({
        nickname: identity.nickname,
        tacitusId: identity.tacitusId,
        appLockAttivo: currentState.identitaLocale.appLockAttivo,
        autoLockMinutes: currentState.identitaLocale.autoLockMinutes,
        ...(rawIdentity.nicknameUpdatedAt !== undefined
          ? { nicknameUpdatedAt: rawIdentity.nicknameUpdatedAt }
          : {}),
      }),
    );
    dispatch(
      avvisoMostrato(
        'Dispositivo aggiunto. Le chat verranno aggiornate in background.',
      ),
    );
  };

  const sblocca = async (passcode: string) => {
    const [identity, appLockRecord] = await Promise.all([
      loadIdentity(),
      loadAppLockRecord(),
    ]);
    if (!identity || !appLockRecord) {
      throw new Error('Dati di accesso non disponibili.');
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
    flushPendingPersistence();
    annullaAlbum();
    annullaAlbumGruppo();
    annullaFile();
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
    flushPendingPersistence();
    const { record, lockKey } = await createAppLock(passcode, autoLockMinutes);
    flushPendingPersistence();
    await rewrapEncryptedState(identity, getActiveLockKey(), lockKey);
    setActiveLockKey(lockKey);
    await saveAppLockRecord(record);
    await enqueueStateSave(identity, buildPersistedState(store.getState()), {
      lockKey,
      expectedLockEnabled: true,
    });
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
    const currentLockKey = await unlockAppLock(record, currentPasscode);
    flushPendingPersistence();
    await rewrapEncryptedState(identity, currentLockKey, undefined);
    clearActiveLockKey();
    await deleteAppLockRecord();
    await enqueueStateSave(identity, buildPersistedState(store.getState()), {
      lockKey: undefined,
      expectedLockEnabled: false,
    });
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

  const cambiaNickname = async (nuovoNickname: string): Promise<void> => {
    const identita = leggiIdentitaLocale();
    const state = store.getState();
    if (state.identitaLocale.stato !== 'pronta') {
      throw new Error('Identità non disponibile.');
    }
    const validationError = validaNickname(nuovoNickname);
    if (validationError) {
      throw new Error(validationError);
    }
    const normalized = normalizzaNickname(nuovoNickname);
    if (normalized === state.identitaLocale.identita.nickname) {
      return;
    }
    if (state.connessioneRelay !== 'online') {
      throw new Error(
        'Connettiti alla rete per cambiare nickname e aggiornare i tuoi contatti.',
      );
    }
    let relay: ReturnType<typeof leggiRelay>;
    try {
      relay = leggiRelay();
    } catch {
      throw new Error(
        'Connettiti alla rete per cambiare nickname e aggiornare i tuoi contatti.',
      );
    }
    if (!relay.aggiornaNickname) {
      throw new Error(
        'Connettiti alla rete per cambiare nickname e aggiornare i tuoi contatti.',
      );
    }
    const previousUpdatedAt = Math.max(
      state.identitaLocale.nicknameUpdatedAt ?? 0,
      lastNicknameUpdatedAtByTacitusId.get(identita.tacitusId) ?? 0,
    );
    const updatedAt = Math.max(Date.now(), previousUpdatedAt + 1);
    const signature = await signNicknameUpdate(identita, normalized, updatedAt);
    const confirmed = await relay.aggiornaNickname(
      normalized,
      updatedAt,
      signature,
    );
    lastNicknameUpdatedAtByTacitusId.set(
      identita.tacitusId,
      Math.max(previousUpdatedAt, confirmed.updatedAt),
    );
    await applyLocalNicknameUpdate({
      dispatch,
      getState: store.getState,
      nickname: confirmed.nickname,
      aggiornatoIl: confirmed.updatedAt,
      awaitPersistence: true,
    });
    dispatch(avvisoMostrato('Nickname aggiornato.'));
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
    annullaAlbumGruppo();
    annullaFile();
    svuotaAnteprime();
    sessioniSicureAttive.eliminaTutte();
    sessioniGruppoAttive.eliminaTutti();
    clearActiveLockKey();
    lastNicknameUpdatedAtByTacitusId.clear();
    await clearLocalData();
    rimuoviIdentitaLocale();
    location.reload();
  };

  return {
    attivaPasscode,
    blocca,
    cambiaNickname,
    cambiaPasscode,
    cancella,
    collegaDispositivo,
    crea,
    disattivaPasscode,
    impostaAutoLock,
    migraSuDispositivoCollegato,
    verificaUnione,
    sblocca,
  };
};

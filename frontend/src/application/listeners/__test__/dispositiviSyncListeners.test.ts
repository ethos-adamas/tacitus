import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseGroupId,
  type GroupId,
  type Gruppo,
} from '../../../domain/gruppi';
import { PRIMARY_DEVICE_ID } from '../../../domain/sincronizzazioneDispositivi';
import { parseTacitusId, type TacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import type {
  LinkedDeviceIdentity,
  LocalIdentity,
} from '../../../infrastructure/identity/identityProvider';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import {
  createSignedSyncHandshake,
  decryptSyncPayload,
  encryptSyncPayload,
  getPeerSyncKey,
  resetDeviceSyncCrypto,
  verifyAndEstablishPeerSyncKey,
} from '../../../infrastructure/security/deviceSyncCrypto';
import { sessioniGruppoAttive } from '../../../infrastructure/secure-session/sessioniGruppoAttive';
import { albumReducer } from '../../store/albumSlice';
import { connessioneRelayReducer } from '../../store/connessioneRelaySlice';
import { conversazioniReducer } from '../../store/conversazioniSlice';
import {
  dispositiviReducer,
  dispositivoLocaleImpostato,
  presenzaDispositivoAggiornata,
  statoDispositiviAggiornato,
} from '../../store/dispositiviSlice';
import {
  invioRemotoGruppoDispositivoRichiesto,
  relayConnesso,
  syncDispositivoRicevuto,
} from '../../store/eventi';
import { feedbackReducer } from '../../store/feedbackSlice';
import {
  bozzaGruppoAggiornata,
  gruppiCaricati,
  gruppiReducer,
  gruppoEliminatoLocalmente,
  prontezzaGruppoCambiata,
} from '../../store/gruppiSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../../store/identitaLocaleSlice';
import { messaggiSalvatiReducer } from '../../store/messaggiSalvatiSlice';
import { navigazioneReducer } from '../../store/navigazioneSlice';
import { presenzeContattiReducer } from '../../store/presenzeContattiSlice';
import { relazioniReducer } from '../../store/relazioniSlice';
import { sessioniSicureReducer } from '../../store/sessioniSicureSlice';
import { temaReducer } from '../../store/temaSlice';
import { registerDispositiviSyncListeners } from '../dispositiviSyncListeners';

const ALICE_ID = parseTacitusId('01234-56789-ABCDE-FGHJK-MNPQR0') as TacitusId;
const BOB_ID = parseTacitusId('12345-6789A-BCDEF-GHJKM-NPQRS1') as TacitusId;
const GROUP_GANG = parseGroupId('23456-789AB-CDEFG-HJKMN-PQRST2') as GroupId;
const PHONE_DEVICE_ID = 'dev-phone-1';
const TABLET_DEVICE_ID = 'dev-tablet-2';

const generateTestIdentity = async (
  provider: 'browser' | 'linked-device',
  deviceId?: string,
): Promise<LocalIdentity> => {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  );
  const publicKey = new Uint8Array(
    await crypto.subtle.exportKey('raw', pair.publicKey),
  );
  const storageKey = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  if (provider === 'linked-device') {
    const linked: LinkedDeviceIdentity = {
      provider: 'linked-device',
      nickname: 'daniele',
      tacitusId: ALICE_ID,
      deviceId: deviceId ?? PHONE_DEVICE_ID,
      label: 'Telefono',
      privateKey: pair.privateKey,
      publicKey,
      storageKey,
    };
    return linked;
  }
  return {
    provider: 'browser',
    nickname: 'daniele',
    tacitusId: ALICE_ID,
    privateKey: pair.privateKey,
    publicKey,
    storageKey,
  };
};

const makeActiveGroup = (): Gruppo => ({
  groupId: GROUP_GANG,
  nome: 'GANG',
  creatoreId: ALICE_ID,
  stato: 'attivo',
  epocaCorrente: 2,
  certificatoMembro: {
    creatoreNickname: 'daniele',
    creatorePublicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    epoca: 2,
    firma: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
  },
  membri: {
    [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'daniele', epoca: 2 },
    [BOB_ID]: { tacitusId: BOB_ID, nickname: 'phat_nikker', epoca: 2 },
  },
  invitatiInAttesa: {},
  revoche: {},
  messaggi: [],
  nonLetti: 0,
  bozza: '',
});

const createTestStore = () => {
  const listenerMiddleware = createListenerMiddleware();
  registerDispositiviSyncListeners(
    listenerMiddleware.startListening as Parameters<
      typeof registerDispositiviSyncListeners
    >[0],
  );
  return configureStore({
    reducer: {
      identitaLocale: identitaLocaleReducer,
      connessioneRelay: connessioneRelayReducer,
      relazioni: relazioniReducer,
      presenzeContatti: presenzeContattiReducer,
      conversazioni: conversazioniReducer,
      gruppi: gruppiReducer,
      messaggiSalvati: messaggiSalvatiReducer,
      sessioniSicure: sessioniSicureReducer,
      album: albumReducer,
      dispositivi: dispositiviReducer,
      feedback: feedbackReducer,
      navigazione: navigazioneReducer,
      tema: temaReducer,
    },
    middleware: getDefault =>
      getDefault().prepend(listenerMiddleware.middleware),
  });
};

const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

describe('dispositiviSyncListeners — integrità gruppi multi-device', () => {
  let sentSyncFrames: Array<{
    syncKind: string;
    body: string;
    toDeviceId?: string;
  }>;

  let mockRelay: RelayCommands;

  beforeEach(() => {
    resetDeviceSyncCrypto();
    sentSyncFrames = [];
    mockRelay = {
      inviaSyncDispositivo: (
        syncKind: string,
        body: string,
        toDeviceId?: string,
      ) => {
        sentSyncFrames.push({ syncKind, body, toDeviceId });
      },
      elencaDispositivi: vi.fn(),
      inviaMessaggioGruppo: vi.fn(() => 'req-group-1'),
      inviaMessaggio: vi.fn(() => 'req-1to1-1'),
    } as unknown as RelayCommands;
    registraRelay(mockRelay);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetDeviceSyncCrypto();
    rimuoviRelay(mockRelay);
    rimuoviIdentitaLocale();
  });

  it('impedisce a un dispositivo collegato con stato rimosso di sovrascrivere i gruppi attivi sul principale', async () => {
    // Given: dispositivo principale (portatile) con GANG attivo e chiave sync stabilita col telefono
    const primaryIdentity = await generateTestIdentity('browser');
    const phoneIdentity = await generateTestIdentity(
      'linked-device',
      PHONE_DEVICE_ID,
    );
    memorizzaIdentitaLocale(primaryIdentity);
    const store = createTestStore();

    store.dispatch(
      identitaLocaleDisponibile({
        nickname: 'daniele',
        tacitusId: ALICE_ID,
        appLockAttivo: false,
      }),
    );
    store.dispatch(relayConnesso(undefined));
    store.dispatch(dispositivoLocaleImpostato(PRIMARY_DEVICE_ID));
    store.dispatch(
      gruppiCaricati({ perGruppo: { [GROUP_GANG]: makeActiveGroup() } }),
    );
    store.dispatch(
      statoDispositiviAggiornato({
        dispositivi: [
          {
            deviceId: PRIMARY_DEVICE_ID,
            label: 'Dispositivo principale',
            devicePublicKey: toBase64Url(primaryIdentity.publicKey),
            epoch: 1,
            online: true,
          },
          {
            deviceId: PHONE_DEVICE_ID,
            label: 'Telefono',
            devicePublicKey: toBase64Url(phoneIdentity.publicKey),
            epoch: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );

    const phoneHandshake = await createSignedSyncHandshake(
      phoneIdentity,
      PHONE_DEVICE_ID,
    );
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: PHONE_DEVICE_ID,
        syncKind: 'handshake',
        body: JSON.stringify(phoneHandshake),
      }),
    );
    await flushMicrotasks();

    const syncKey = getPeerSyncKey(PHONE_DEVICE_ID);
    expect(syncKey).toBeDefined();

    // When: il telefono invia uno snapshot_group malevolo/legacy con stato 'rimosso' e certificato vuoto
    const rogueSnapshot = await encryptSyncPayload(syncKey!, {
      kind: 'sync.snapshot_group',
      groupId: GROUP_GANG,
      nome: 'GANG',
      creatoreId: ALICE_ID,
      stato: 'rimosso',
      epocaCorrente: 1,
      certificatoMembro: {
        creatoreNickname: '',
        creatorePublicKey: '',
        epoca: 1,
        firma: '',
      },
      membri: {},
      messaggi: [],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: PHONE_DEVICE_ID,
        syncKind: 'delta',
        body: rogueSnapshot,
      }),
    );
    await flushMicrotasks();

    // Then: il portatile rifiuta lo snapshot non autorevole e mantiene GANG attivo e integro
    const gang = store.getState().gruppi.perGruppo[GROUP_GANG];
    expect(gang?.stato).toBe('attivo');
    expect(gang?.certificatoMembro.firma).toBe(
      'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
    );
    expect(Object.keys(gang?.membri ?? {})).toContain(BOB_ID);

    // And: il principale non ha mai inviato sync.snapshot_request al telefono
    const decodedSent = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey!, f.body)),
    );
    expect(
      decodedSent.some(
        env =>
          typeof env === 'object' &&
          env !== null &&
          (env as { kind?: string }).kind === 'sync.snapshot_request',
      ),
    ).toBe(false);
  });

  it('sul telefono serializza handshake + snapshot_group con presenze + ready_groups ed evita lo stallo Connessione sicura', async () => {
    // Given: dispositivo collegato (telefono) che parte con GANG rimosso dal vecchio bug
    const primaryIdentity = await generateTestIdentity('browser');
    const phoneIdentity = await generateTestIdentity(
      'linked-device',
      PHONE_DEVICE_ID,
    );
    memorizzaIdentitaLocale(phoneIdentity);
    const store = createTestStore();

    store.dispatch(
      identitaLocaleDisponibile({
        nickname: 'daniele',
        tacitusId: ALICE_ID,
        appLockAttivo: false,
      }),
    );
    store.dispatch(relayConnesso(undefined));
    store.dispatch(dispositivoLocaleImpostato(PHONE_DEVICE_ID));
    store.dispatch(
      gruppiCaricati({
        perGruppo: {
          [GROUP_GANG]: {
            ...makeActiveGroup(),
            stato: 'rimosso',
            certificatoMembro: {
              creatoreNickname: '',
              creatorePublicKey: '',
              epoca: 1,
              firma: '',
            },
            membri: {},
          },
        },
      }),
    );
    store.dispatch(
      statoDispositiviAggiornato({
        dispositivi: [
          {
            deviceId: PRIMARY_DEVICE_ID,
            label: 'Dispositivo principale',
            devicePublicKey: toBase64Url(primaryIdentity.publicKey),
            epoch: 1,
            online: true,
          },
          {
            deviceId: PHONE_DEVICE_ID,
            label: 'Telefono',
            devicePublicKey: toBase64Url(phoneIdentity.publicKey),
            epoch: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );

    const primaryHandshake = await createSignedSyncHandshake(
      primaryIdentity,
      PRIMARY_DEVICE_ID,
    );
    const key = await verifyAndEstablishPeerSyncKey({
      tacitusId: ALICE_ID,
      peerDeviceId: PRIMARY_DEVICE_ID,
      peerIdentityPublicKeyB64: toBase64Url(primaryIdentity.publicKey),
      handshake: primaryHandshake,
    });

    const snapshotGroupBody = await encryptSyncPayload(key, {
      kind: 'sync.snapshot_group',
      groupId: GROUP_GANG,
      nome: 'GANG',
      creatoreId: ALICE_ID,
      stato: 'attivo',
      epocaCorrente: 2,
      certificatoMembro: makeActiveGroup().certificatoMembro,
      membri: makeActiveGroup().membri,
      invitatiInAttesa: {},
      revoche: {},
      presenze: { [ALICE_ID]: true, [BOB_ID]: true },
      messaggi: [],
    });
    const readyGroupsBody = await encryptSyncPayload(key, {
      kind: 'sync.snapshot_ready_groups',
      gruppi: [GROUP_GANG],
    });

    // When: arrivano nello stesso tick snapshot_group e snapshot_ready_groups dal principale
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: PRIMARY_DEVICE_ID,
        syncKind: 'delta',
        body: snapshotGroupBody,
      }),
    );
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: PRIMARY_DEVICE_ID,
        syncKind: 'delta',
        body: readyGroupsBody,
      }),
    );
    await flushMicrotasks();

    // Then: il telefono aggiorna GANG ad attivo, sincronizza presenzePerGruppo e imposta pronto=true
    const state = store.getState();
    expect(state.gruppi.perGruppo[GROUP_GANG]?.stato).toBe('attivo');
    expect(state.gruppi.presenzePerGruppo[GROUP_GANG]).toEqual({
      [ALICE_ID]: true,
      [BOB_ID]: true,
    });
    expect(state.gruppi.prontiPerGruppo[GROUP_GANG]).toBe(true);

    // When: il principale segnala readyGroups = []
    const emptyReadyBody = await encryptSyncPayload(key, {
      kind: 'sync.snapshot_ready_groups',
      gruppi: [],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: PRIMARY_DEVICE_ID,
        syncKind: 'delta',
        body: emptyReadyBody,
      }),
    );
    await flushMicrotasks();

    // Then: prontezza viene azzerata correttamente a false
    expect(store.getState().gruppi.prontiPerGruppo[GROUP_GANG]).toBe(false);
  });

  it('non invia mai remote_send_group a un altro dispositivo collegato e azzera lo stato quando il principale va offline', async () => {
    // Given: telefono online, principale offline, un altro tablet collegato online
    const primaryIdentity = await generateTestIdentity('browser');
    const phoneIdentity = await generateTestIdentity(
      'linked-device',
      PHONE_DEVICE_ID,
    );
    const tabletIdentity = await generateTestIdentity(
      'linked-device',
      TABLET_DEVICE_ID,
    );
    memorizzaIdentitaLocale(phoneIdentity);
    const store = createTestStore();

    store.dispatch(
      identitaLocaleDisponibile({
        nickname: 'daniele',
        tacitusId: ALICE_ID,
        appLockAttivo: false,
      }),
    );
    store.dispatch(relayConnesso(undefined));
    store.dispatch(dispositivoLocaleImpostato(PHONE_DEVICE_ID));
    store.dispatch(
      gruppiCaricati({ perGruppo: { [GROUP_GANG]: makeActiveGroup() } }),
    );
    store.dispatch(
      prontezzaGruppoCambiata({ groupId: GROUP_GANG, pronto: true }),
    );
    store.dispatch(
      bozzaGruppoAggiornata({ groupId: GROUP_GANG, bozza: 'Ciao gruppo' }),
    );
    store.dispatch(
      statoDispositiviAggiornato({
        dispositivi: [
          {
            deviceId: PRIMARY_DEVICE_ID,
            label: 'Dispositivo principale',
            devicePublicKey: toBase64Url(primaryIdentity.publicKey),
            epoch: 1,
            online: true,
          },
          {
            deviceId: PHONE_DEVICE_ID,
            label: 'Telefono',
            devicePublicKey: toBase64Url(phoneIdentity.publicKey),
            epoch: 1,
            online: true,
          },
          {
            deviceId: TABLET_DEVICE_ID,
            label: 'Tablet',
            devicePublicKey: toBase64Url(tabletIdentity.publicKey),
            epoch: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    await flushMicrotasks();

    // When: il principale va offline mentre il tablet resta online
    store.dispatch(
      presenzaDispositivoAggiornata({
        deviceId: PRIMARY_DEVICE_ID,
        label: 'Dispositivo principale',
        online: false,
      }),
    );
    await flushMicrotasks();

    // Then: la chiave del principale è invalidata e prontezza/presenze del telefono sono azzerate
    expect(getPeerSyncKey(PRIMARY_DEVICE_ID)).toBeUndefined();
    expect(store.getState().gruppi.prontiPerGruppo[GROUP_GANG]).toBe(false);
    expect(store.getState().gruppi.presenzePerGruppo).toEqual({});

    // When: il telefono prova a inviare nel gruppo con solo il tablet online
    sentSyncFrames = [];
    store.dispatch(
      invioRemotoGruppoDispositivoRichiesto({
        groupId: GROUP_GANG,
        testo: 'Ciao gruppo',
      }),
    );
    await flushMicrotasks();

    // Then: nessun frame viene mandato al tablet e la bozza resta preservata con errore visibile
    expect(
      sentSyncFrames.filter(f => f.toDeviceId === TABLET_DEVICE_ID),
    ).toHaveLength(0);
    expect(store.getState().gruppi.perGruppo[GROUP_GANG]?.bozza).toBe(
      'Ciao gruppo',
    );
    expect(store.getState().feedback.errore).toContain(
      'dispositivo principale',
    );
  });

  it('svuota la bozza solo dopo ack del principale e propaga eliminazione gruppo via sync.group_deleted', async () => {
    // Given: telefono connesso al principale con chiave sync attiva e bozza scritta
    const primaryIdentity = await generateTestIdentity('browser');
    const phoneIdentity = await generateTestIdentity(
      'linked-device',
      PHONE_DEVICE_ID,
    );
    memorizzaIdentitaLocale(phoneIdentity);
    const store = createTestStore();

    store.dispatch(
      identitaLocaleDisponibile({
        nickname: 'daniele',
        tacitusId: ALICE_ID,
        appLockAttivo: false,
      }),
    );
    store.dispatch(relayConnesso(undefined));
    store.dispatch(dispositivoLocaleImpostato(PHONE_DEVICE_ID));
    store.dispatch(
      gruppiCaricati({ perGruppo: { [GROUP_GANG]: makeActiveGroup() } }),
    );
    store.dispatch(
      bozzaGruppoAggiornata({ groupId: GROUP_GANG, bozza: 'Messaggio test' }),
    );
    store.dispatch(
      statoDispositiviAggiornato({
        dispositivi: [
          {
            deviceId: PRIMARY_DEVICE_ID,
            label: 'Dispositivo principale',
            devicePublicKey: toBase64Url(primaryIdentity.publicKey),
            epoch: 1,
            online: true,
          },
          {
            deviceId: PHONE_DEVICE_ID,
            label: 'Telefono',
            devicePublicKey: toBase64Url(phoneIdentity.publicKey),
            epoch: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    const primaryHandshake = await createSignedSyncHandshake(
      primaryIdentity,
      PRIMARY_DEVICE_ID,
    );
    const key = await verifyAndEstablishPeerSyncKey({
      tacitusId: ALICE_ID,
      peerDeviceId: PRIMARY_DEVICE_ID,
      peerIdentityPublicKeyB64: toBase64Url(primaryIdentity.publicKey),
      handshake: primaryHandshake,
    });
    sentSyncFrames = [];

    // When: il telefono invia remote_send_group
    store.dispatch(
      invioRemotoGruppoDispositivoRichiesto({
        groupId: GROUP_GANG,
        testo: 'Messaggio test',
      }),
    );
    await flushMicrotasks();

    // Then: prima dell'ack la bozza non viene cancellata prematuramente
    expect(store.getState().gruppi.perGruppo[GROUP_GANG]?.bozza).toBe(
      'Messaggio test',
    );
    const remoteFrame = sentSyncFrames.find(
      f => f.syncKind === 'delta' && f.toDeviceId === PRIMARY_DEVICE_ID,
    );
    expect(remoteFrame).toBeDefined();
    const decoded = (await decryptSyncPayload(key, remoteFrame!.body)) as {
      kind: string;
      requestId: string;
    };
    expect(decoded.kind).toBe('sync.remote_send_group');

    // When: il principale conferma con sync.remote_send_ack
    const ackBody = await encryptSyncPayload(key, {
      kind: 'sync.remote_send_ack',
      requestId: decoded.requestId,
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: PRIMARY_DEVICE_ID,
        syncKind: 'delta',
        body: ackBody,
      }),
    );
    await flushMicrotasks();

    // Then: la bozza viene svuotata
    expect(store.getState().gruppi.perGruppo[GROUP_GANG]?.bozza).toBe('');

    // When: il principale invia sync.group_deleted
    const deletedBody = await encryptSyncPayload(key, {
      kind: 'sync.group_deleted',
      groupId: GROUP_GANG,
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: PRIMARY_DEVICE_ID,
        syncKind: 'delta',
        body: deletedBody,
      }),
    );
    await flushMicrotasks();

    // Then: il gruppo viene rimosso anche sul telefono
    expect(store.getState().gruppi.perGruppo[GROUP_GANG]).toBeUndefined();
  });

  it('il principale invia sync.group_deleted ai dispositivi collegati su gruppoEliminatoLocalmente', async () => {
    // Given: dispositivo principale con telefono online e chiave sync attiva
    const primaryIdentity = await generateTestIdentity('browser');
    const phoneIdentity = await generateTestIdentity(
      'linked-device',
      PHONE_DEVICE_ID,
    );
    memorizzaIdentitaLocale(primaryIdentity);
    vi.spyOn(sessioniGruppoAttive, 'pronto').mockReturnValue(false);
    const store = createTestStore();

    store.dispatch(
      identitaLocaleDisponibile({
        nickname: 'daniele',
        tacitusId: ALICE_ID,
        appLockAttivo: false,
      }),
    );
    store.dispatch(relayConnesso(undefined));
    store.dispatch(dispositivoLocaleImpostato(PRIMARY_DEVICE_ID));
    store.dispatch(
      gruppiCaricati({ perGruppo: { [GROUP_GANG]: makeActiveGroup() } }),
    );
    store.dispatch(
      statoDispositiviAggiornato({
        dispositivi: [
          {
            deviceId: PRIMARY_DEVICE_ID,
            label: 'Dispositivo principale',
            devicePublicKey: toBase64Url(primaryIdentity.publicKey),
            epoch: 1,
            online: true,
          },
          {
            deviceId: PHONE_DEVICE_ID,
            label: 'Telefono',
            devicePublicKey: toBase64Url(phoneIdentity.publicKey),
            epoch: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    const phoneHandshake = await createSignedSyncHandshake(
      phoneIdentity,
      PHONE_DEVICE_ID,
    );
    const key = await verifyAndEstablishPeerSyncKey({
      tacitusId: ALICE_ID,
      peerDeviceId: PHONE_DEVICE_ID,
      peerIdentityPublicKeyB64: toBase64Url(phoneIdentity.publicKey),
      handshake: phoneHandshake,
    });
    sentSyncFrames = [];

    // When: il principale elimina localmente GANG
    store.dispatch(gruppoEliminatoLocalmente(GROUP_GANG));
    await flushMicrotasks();

    // Then: viene inviato sync.group_deleted al telefono
    const decoded = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta' && f.toDeviceId === PHONE_DEVICE_ID)
        .map(f => decryptSyncPayload(key, f.body)),
    );
    expect(decoded).toContainEqual({
      kind: 'sync.group_deleted',
      groupId: GROUP_GANG,
    });
  });

  it('riconcilia i gruppi eliminati offline tramite sync.snapshot_group_ids e non sovrascrive una nuova bozza su ack', async () => {
    // Given: telefono con GANG presente e richiesta remote_send_group in volo
    const primaryIdentity = await generateTestIdentity('browser');
    const phoneIdentity = await generateTestIdentity(
      'linked-device',
      PHONE_DEVICE_ID,
    );
    memorizzaIdentitaLocale(phoneIdentity);
    const store = createTestStore();

    store.dispatch(
      identitaLocaleDisponibile({
        nickname: 'daniele',
        tacitusId: ALICE_ID,
        appLockAttivo: false,
      }),
    );
    store.dispatch(relayConnesso(undefined));
    store.dispatch(dispositivoLocaleImpostato(PHONE_DEVICE_ID));
    store.dispatch(
      gruppiCaricati({ perGruppo: { [GROUP_GANG]: makeActiveGroup() } }),
    );
    store.dispatch(
      bozzaGruppoAggiornata({ groupId: GROUP_GANG, bozza: 'Primo messaggio' }),
    );
    store.dispatch(
      statoDispositiviAggiornato({
        dispositivi: [
          {
            deviceId: PRIMARY_DEVICE_ID,
            label: 'Dispositivo principale',
            devicePublicKey: toBase64Url(primaryIdentity.publicKey),
            epoch: 1,
            online: true,
          },
          {
            deviceId: PHONE_DEVICE_ID,
            label: 'Telefono',
            devicePublicKey: toBase64Url(phoneIdentity.publicKey),
            epoch: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    const primaryHandshake = await createSignedSyncHandshake(
      primaryIdentity,
      PRIMARY_DEVICE_ID,
    );
    const key = await verifyAndEstablishPeerSyncKey({
      tacitusId: ALICE_ID,
      peerDeviceId: PRIMARY_DEVICE_ID,
      peerIdentityPublicKeyB64: toBase64Url(primaryIdentity.publicKey),
      handshake: primaryHandshake,
    });
    sentSyncFrames = [];

    // When: il telefono invia "Primo messaggio", poi l'utente scrive subito "Nuova bozza" prima dell'ack
    store.dispatch(
      invioRemotoGruppoDispositivoRichiesto({
        groupId: GROUP_GANG,
        testo: 'Primo messaggio',
      }),
    );
    await flushMicrotasks();
    const remoteFrame = sentSyncFrames.find(
      f => f.syncKind === 'delta' && f.toDeviceId === PRIMARY_DEVICE_ID,
    );
    const decoded = (await decryptSyncPayload(key, remoteFrame!.body)) as {
      requestId: string;
    };
    store.dispatch(
      bozzaGruppoAggiornata({ groupId: GROUP_GANG, bozza: 'Nuova bozza' }),
    );
    const ackBody = await encryptSyncPayload(key, {
      kind: 'sync.remote_send_ack',
      requestId: decoded.requestId,
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: PRIMARY_DEVICE_ID,
        syncKind: 'delta',
        body: ackBody,
      }),
    );
    await flushMicrotasks();

    // Then: la nuova bozza NON viene cancellata dall'ack del messaggio precedente
    expect(store.getState().gruppi.perGruppo[GROUP_GANG]?.bozza).toBe(
      'Nuova bozza',
    );

    // When: arriva sync.snapshot_group_ids vuoto dal principale (gruppo eliminato mentre il telefono era offline)
    const groupIdsBody = await encryptSyncPayload(key, {
      kind: 'sync.snapshot_group_ids',
      groupIds: [],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: PRIMARY_DEVICE_ID,
        syncKind: 'delta',
        body: groupIdsBody,
      }),
    );
    await flushMicrotasks();

    // Then: il gruppo eliminato offline viene rimosso sul telefono
    expect(store.getState().gruppi.perGruppo[GROUP_GANG]).toBeUndefined();
  });
});

import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { payloadRuoloGruppo } from '../../../infrastructure/protocol/ruoliGruppo';
import { initProtocolForTest } from '../../../infrastructure/protocol/initProtocolForTest';
import {
  generateGroupId,
  groupDissolvePayload,
  groupMemberPayload,
  groupRevokePayload,
  PeerSession,
} from '../../../infrastructure/protocol/protocolAdapter';
import {
  createIdentity,
  identityDocument,
  sign,
  type LocalIdentity,
} from '../../../infrastructure/identity/identityProvider';
import {
  parseGroupId,
  type GroupId,
  type Gruppo,
} from '../../../domain/gruppi';
import type { TacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import {
  ChiaveRicezioneGruppoAssenteError,
  createSessioniGruppo,
  type GestoreSessioniGruppo,
} from '../../../infrastructure/secure-session/sessioniGruppo';
import {
  codaDrenata,
  contattoBloccato,
  erroreGruppoRelayRicevuto,
  erroreMessaggioGruppoRelayRicevuto,
  gruppoScioltoDaVerificare,
  invioContattoCondivisoGruppoRichiesto,
  invioMessaggioGruppoRichiesto,
  invitoGruppoAccettatoRicevuto,
  invitoGruppoDaVerificare,
  membroGruppoOfflineRicevuto,
  membroGruppoOnlineRicevuto,
  membroGruppoRimossoDaVerificare,
  membroGruppoUscitoRicevuto,
  messaggioGruppoCifratoRicevuto,
  messaggioGruppoConfermatoRelay,
  messaggioGruppoFissatoRichiesto,
  messaggioVocaleGruppoRichiesto,
  notificaGruppoRichiesta,
  pairwiseGruppoRicevuto,
  reazioneGruppoRichiesta,
  relayConnesso,
  relayDisconnesso,
  ruoliGruppoRicevuti,
  revocheGruppoSincronizzateRicevute,
  statoCrittograficoAggiornato,
  statoGruppoRicevuto,
} from '../../store/eventi';
import { feedbackReducer } from '../../store/feedbackSlice';
import {
  bozzaGruppoAggiornata,
  gruppiReducer,
  gruppoCreato,
  gruppoEliminatoLocalmente,
  gruppoSincronizzatoUnito,
  gruppoStatoCambiato,
  invitoGruppoAccettazioneInviata,
  invitoGruppoInviatoLocale,
  presenzeGruppiAzzerate,
  prontezzaGruppoCambiata,
  rispostaGruppoImpostata,
} from '../../store/gruppiSlice';
import { albumReducer, ricezioneFotoCambiata } from '../../store/albumSlice';
import { connessioneRelayReducer } from '../../store/connessioneRelaySlice';
import {
  dispositiviReducer,
  dispositivoLocaleImpostato,
  statoDispositiviAggiornato,
} from '../../store/dispositiviSlice';
import { registerAlbumGruppoListeners } from '../../album/trasferimentiAlbumGruppo';
import { registerFileListeners } from '../../files/trasferimentiFile';
import { serializeContenutoMessaggio } from '../../../infrastructure/messaging/contenutiMessaggio';
import {
  identitaLocaleAssente,
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../../store/identitaLocaleSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import {
  notificheReducer,
  notificheConfigurate,
} from '../../store/notificheSlice';
import { outboxAccodata, outboxReducer } from '../../store/outboxSlice';
import { relazioniReducer } from '../../store/relazioniSlice';
import { registerGruppiListeners } from '../gruppiListeners';
import { registerNotificheListeners } from '../notificheListeners';

const { playNotificationSoundMock, showGroupNotificationMock } = vi.hoisted(
  () => ({
    playNotificationSoundMock: vi.fn(),
    showGroupNotificationMock: vi.fn(),
  }),
);

vi.mock('../../../infrastructure/notifications/notificationSound', () => ({
  playNotificationSound: playNotificationSoundMock,
}));

vi.mock('../../../infrastructure/notifications/notifications', async () => {
  const actual = await vi.importActual<
    typeof import('../../../infrastructure/notifications/notifications')
  >('../../../infrastructure/notifications/notifications');
  return {
    ...actual,
    showGroupNotification: showGroupNotificationMock,
  };
});

const createMockRelay = (): RelayCommands => ({
  aggiungiContatto: vi.fn(),
  annullaIntento: vi.fn(),
  inviaRichiestaContatto: vi.fn(),
  annullaRichiestaContatto: vi.fn(),
  rispondiRichiestaContatto: vi.fn(),
  bloccaContatto: vi.fn(),
  rimuoviContatto: vi.fn(),
  sbloccaContatto: vi.fn(),
  sincronizzaRiconnessioni: vi.fn(),
  inviaHandshake: vi.fn(),
  inviaMessaggio: vi.fn(),
  uniscitiAlGruppo: vi.fn(),
  sincronizzaRevocheGruppo: vi.fn(),
  inviaInvitoGruppo: vi.fn(),
  annullaInvitoGruppo: vi.fn(),
  rispondiInvitoGruppo: vi.fn(),
  rimuoviMembroGruppo: vi.fn(),
  eliminaGruppo: vi.fn(),
  abbandonaGruppo: vi.fn(),
  inviaPairwiseGruppo: vi.fn(),
  inviaMessaggioGruppo: vi.fn(),
  iscriviPush: vi.fn(),
  disiscriviPush: vi.fn(),
});

const flushAsync = () => new Promise(resolve => setTimeout(resolve));

describe('Listener dei Gruppi', () => {
  let alice: LocalIdentity;
  let bob: LocalIdentity;
  let mallory: LocalIdentity;

  beforeAll(async () => {
    initProtocolForTest();
    const identities = await Promise.all([
      createIdentity('alice'),
      createIdentity('bob'),
      createIdentity('mallory'),
    ]);
    identities.sort((a, b) => (a.tacitusId < b.tacitusId ? -1 : 1));
    [alice, bob, mallory] = identities;
  });

  beforeEach(() => {
    playNotificationSoundMock.mockReset();
    showGroupNotificationMock.mockReset();
    showGroupNotificationMock.mockResolvedValue(undefined);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  });

  afterEach(() => {
    rimuoviIdentitaLocale();
    vi.restoreAllMocks();
  });

  const setupStore = (
    identity: LocalIdentity,
    relay = createMockRelay(),
    sessioni?: GestoreSessioniGruppo,
  ) => {
    memorizzaIdentitaLocale(identity);
    const middleware = createListenerMiddleware();
    const sessioniGruppo =
      sessioni ??
      createSessioniGruppo((groupId, toId, kind, body) =>
        relay.inviaPairwiseGruppo(groupId, toId, kind, body),
      );
    registerGruppiListeners(
      middleware.startListening as StartListening,
      sessioniGruppo,
      () => relay,
    );
    registerNotificheListeners(middleware.startListening as StartListening);
    const store = configureStore({
      reducer: {
        album: albumReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        notifiche: notificheReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: identity.nickname,
        tacitusId: identity.tacitusId,
      }),
    );
    return { store, relay, sessioniGruppo };
  };

  it('accetta una delega firmata, ignora una cessione falsa e verifica il nuovo proprietario senza cambiare certificato', async () => {
    // Given
    const { store } = setupStore(bob);
    const groupId = parseGroupId(generateGroupId());
    const doc = (identity: LocalIdentity) => ({
      id: identity.tacitusId,
      nickname: identity.nickname,
      publicKey: toBase64Url(identity.publicKey),
    });
    const change = async (
      azione: 'transfer' | 'promote' | 'demote',
      revisione: number,
      signer = alice,
    ) => ({
      proprietario: doc(alice),
      destinatario: doc(bob),
      azione,
      revisione,
      epocaMembro: 1,
      firma: toBase64Url(
        await sign(
          signer,
          payloadRuoloGruppo(
            groupId,
            alice.tacitusId,
            bob.tacitusId,
            azione,
            revisione,
            1,
          ),
        ),
      ),
    });
    const firma = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(groupId, alice.tacitusId, bob.tacitusId, 1n, 'Team'),
      ),
    );
    store.dispatch(
      invitoGruppoDaVerificare({
        groupId,
        nome: 'Team',
        creatoreId: alice.tacitusId,
        creatoreNickname: alice.nickname,
        creatorePublicKey: toBase64Url(alice.publicKey),
        epoca: 1,
        firma,
      }),
    );
    store.dispatch(invitoGruppoAccettazioneInviata(groupId));
    // When
    const stato = {
      groupId,
      nome: 'Team',
      creatoreId: alice.tacitusId,
      membri: [alice, bob].map(({ nickname, tacitusId }) => ({
        nickname,
        tacitusId,
        epoca: 1,
      })),
      revoche: [],
      revisioneRuoli: 1,
    };
    store.dispatch(statoGruppoRicevuto(stato));
    expect(store.getState().gruppi.perGruppo[groupId]).toBeUndefined();
    store.dispatch(
      ruoliGruppoRicevuti({ groupId, cambi: [await change('promote', 1)] }),
    );
    store.dispatch(statoGruppoRicevuto(stato));
    store.dispatch(
      invitoGruppoInviatoLocale({
        groupId,
        epocaCorrente: 2,
        invito: {
          tacitusId: mallory.tacitusId,
          nickname: mallory.nickname,
          epoca: 2,
          firma,
        },
      }),
    );
    store.dispatch(
      ruoliGruppoRicevuti({
        groupId,
        cambi: [await change('demote', 2, mallory)],
      }),
    );
    // Then
    const gruppo = () => store.getState().gruppi.perGruppo[groupId];
    expect(gruppo().ruoli?.amministratori[bob.tacitusId]).toBe(1);
    expect(gruppo().ruoli?.proprietarioId).toBe(alice.tacitusId);
    expect(gruppo().invitatiInAttesa[mallory.tacitusId]).toBeDefined();
    // Una sincronizzazione dopo la disconnessione può contenere in ordine revoca e cessione.
    store.dispatch(
      ruoliGruppoRicevuti({
        groupId,
        cambi: [await change('demote', 2), await change('transfer', 3)],
      }),
    );
    expect(gruppo().invitatiInAttesa).toEqual({});
    expect(gruppo().ruoli?.proprietarioId).toBe(bob.tacitusId);
    expect(gruppo().certificatoMembro.firma).toBe(firma);
    const sciogli = async (identity: LocalIdentity) =>
      store.dispatch(
        gruppoScioltoDaVerificare({
          groupId,
          firma: toBase64Url(
            await sign(
              identity,
              groupDissolvePayload(groupId, identity.tacitusId),
            ),
          ),
        }),
      );
    await sciogli(alice);
    expect(gruppo().stato).toBe('attivo');
    await sciogli(bob);
    expect(gruppo().stato).toBe('eliminato');
  });

  it('auto-rejoina i Gruppi attivi su relayConnesso, ri-sincronizza gli inviti pendenti del Creatore dopo group.state e salta rimossi/eliminati', async () => {
    // Given
    const activeGroupId = parseGroupId(generateGroupId());
    const removedGroupId = parseGroupId(generateGroupId());
    const dissolvedGroupId = parseGroupId(generateGroupId());
    const selfSig = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          activeGroupId,
          alice.tacitusId,
          alice.tacitusId,
          1n,
          'Gruppo Attivo',
        ),
      ),
    );
    const bobInviteSig = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          activeGroupId,
          alice.tacitusId,
          bob.tacitusId,
          1n,
          'Gruppo Attivo',
        ),
      ),
    );
    const malloryInviteSig = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          activeGroupId,
          alice.tacitusId,
          mallory.tacitusId,
          1n,
          'Gruppo Attivo',
        ),
      ),
    );
    const activeGroup: Gruppo = {
      groupId: activeGroupId,
      nome: 'Gruppo Attivo',
      creatoreId: alice.tacitusId,
      stato: 'attivo',
      epocaCorrente: 1,
      certificatoMembro: {
        creatoreNickname: alice.nickname,
        creatorePublicKey: toBase64Url(alice.publicKey),
        epoca: 1,
        firma: selfSig,
      },
      membri: {
        [alice.tacitusId]: {
          tacitusId: alice.tacitusId,
          nickname: alice.nickname,
          epoca: 1,
        },
      },
      invitatiInAttesa: {
        [bob.tacitusId]: {
          tacitusId: bob.tacitusId,
          nickname: bob.nickname,
          epoca: 1,
          firma: bobInviteSig,
        },
        [mallory.tacitusId]: {
          tacitusId: mallory.tacitusId,
          nickname: mallory.nickname,
          epoca: 1,
          firma: malloryInviteSig,
        },
      },
      revoche: {},
      messaggi: [],
      bozza: '',
      nonLetti: 0,
    };
    const { store, relay } = setupStore(alice);
    store.dispatch(gruppoCreato(activeGroup));
    store.dispatch(
      gruppoCreato({
        ...activeGroup,
        groupId: removedGroupId,
        stato: 'rimosso',
      }),
    );
    store.dispatch(
      gruppoCreato({
        ...activeGroup,
        groupId: dissolvedGroupId,
        stato: 'eliminato',
      }),
    );

    // When: reconnect
    store.dispatch(relayConnesso());
    await flushAsync();

    // Then: solo il Gruppo attivo invia group.join
    expect(relay.uniscitiAlGruppo).toHaveBeenCalledTimes(1);
    expect(relay.uniscitiAlGruppo).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: activeGroupId }),
    );
    expect(relay.inviaInvitoGruppo).not.toHaveBeenCalled();

    // When: group.state arriva indicando che Mallory ha già accettato mentre Bob è ancora in attesa
    store.dispatch(
      statoGruppoRicevuto({
        groupId: activeGroupId,
        nome: 'Gruppo Attivo',
        creatoreId: alice.tacitusId,
        membri: [
          { tacitusId: alice.tacitusId, nickname: alice.nickname, epoca: 1 },
          {
            tacitusId: mallory.tacitusId,
            nickname: mallory.nickname,
            epoca: 1,
          },
        ],
        revoche: [],
      }),
    );
    await flushAsync();

    // Then: ri-sincronizza solo l'invito ancora pendente per Bob
    expect(relay.inviaInvitoGruppo).toHaveBeenCalledTimes(1);
    expect(relay.inviaInvitoGruppo).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: activeGroupId,
        targetId: bob.tacitusId,
        memberEpoch: 1,
        memberSignature: bobInviteSig,
      }),
    );

    // When: stato passa a rimosso -> futuro relayConnesso non invia più group.join
    vi.mocked(relay.uniscitiAlGruppo).mockClear();
    store.dispatch(
      gruppoStatoCambiato({ groupId: activeGroupId, stato: 'rimosso' }),
    );
    store.dispatch(relayConnesso());

    // Then
    expect(relay.uniscitiAlGruppo).not.toHaveBeenCalled();
  });

  it('verifica firme crittografiche su inviti, revoche e scioglimenti e scarta pacchetti falsificati', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const { store } = setupStore(bob);
    const validInviteSig = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(groupId, alice.tacitusId, bob.tacitusId, 1n, 'Team'),
      ),
    );
    const forgedInviteSig = toBase64Url(
      await sign(
        mallory,
        groupMemberPayload(groupId, alice.tacitusId, bob.tacitusId, 1n, 'Team'),
      ),
    );

    // When: invito falsificato viene scartato
    store.dispatch(
      invitoGruppoDaVerificare({
        groupId,
        nome: 'Team',
        creatoreId: alice.tacitusId,
        creatoreNickname: alice.nickname,
        creatorePublicKey: toBase64Url(alice.publicKey),
        epoca: 1,
        firma: forgedInviteSig,
      }),
    );

    // Then
    expect(store.getState().gruppi.invitiRicevuti[groupId]).toBeUndefined();

    // When: invito valido viene accettato
    store.dispatch(
      invitoGruppoDaVerificare({
        groupId,
        nome: 'Team',
        creatoreId: alice.tacitusId,
        creatoreNickname: alice.nickname,
        creatorePublicKey: toBase64Url(alice.publicKey),
        epoca: 1,
        firma: validInviteSig,
      }),
    );
    expect(store.getState().gruppi.invitiRicevuti[groupId]).toBeDefined();

    store.dispatch(invitoGruppoAccettazioneInviata(groupId));
    store.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'Team',
        creatoreId: alice.tacitusId,
        membri: [
          { tacitusId: alice.tacitusId, nickname: alice.nickname, epoca: 1 },
          { tacitusId: bob.tacitusId, nickname: bob.nickname, epoca: 1 },
        ],
        revoche: [],
      }),
    );

    // When: revoca falsificata viene ignorata, poi scioglimento valido viene accettato
    const forgedRevokeSig = toBase64Url(
      await sign(
        mallory,
        groupRevokePayload(groupId, alice.tacitusId, bob.tacitusId, 2n),
      ),
    );
    store.dispatch(
      membroGruppoRimossoDaVerificare({
        groupId,
        targetId: bob.tacitusId,
        epoca: 2,
        firma: forgedRevokeSig,
      }),
    );
    expect(store.getState().gruppi.perGruppo[groupId].stato).toBe('attivo');

    const validDissolveSig = toBase64Url(
      await sign(alice, groupDissolvePayload(groupId, alice.tacitusId)),
    );
    store.dispatch(
      gruppoScioltoDaVerificare({ groupId, firma: validDissolveSig }),
    );

    // Then
    expect(store.getState().gruppi.perGruppo[groupId].stato).toBe('eliminato');
  });

  it('cifra e decifra messaggi di gruppo end-to-end tra listener e attiva notifica + suono', async () => {
    // Given: due istanze client complete collegate via mock relay
    const groupId = parseGroupId(generateGroupId());
    const aliceRelay = createMockRelay();
    const bobRelay = createMockRelay();
    const { store: aliceStore, sessioniGruppo: aliceSessioni } = setupStore(
      alice,
      aliceRelay,
    );
    const { store: bobStore, sessioniGruppo: bobSessioni } = setupStore(
      bob,
      bobRelay,
    );

    aliceStore.dispatch(
      notificheConfigurate({
        abilitate: true,
        permesso: 'granted',
        suonoAbilitato: true,
      }),
    );
    bobStore.dispatch(
      notificheConfigurate({
        abilitate: true,
        permesso: 'granted',
        suonoAbilitato: true,
      }),
    );

    const aliceCert = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          alice.tacitusId,
          1n,
          'Radio',
        ),
      ),
    );
    const bobCert = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          bob.tacitusId,
          1n,
          'Radio',
        ),
      ),
    );

    const pairwiseQueue: Array<{
      to: LocalIdentity;
      from: LocalIdentity;
      kind: 'handshake' | 'sender_key';
      body: string;
    }> = [];
    vi.mocked(aliceRelay.inviaPairwiseGruppo).mockImplementation(
      (_gid, toId, kind, body) => {
        const target = toId === bob.tacitusId ? bob : alice;
        pairwiseQueue.push({ to: target, from: alice, kind, body });
      },
    );
    vi.mocked(bobRelay.inviaPairwiseGruppo).mockImplementation(
      (_gid, toId, kind, body) => {
        const target = toId === alice.tacitusId ? alice : bob;
        pairwiseQueue.push({ to: target, from: bob, kind, body });
      },
    );

    aliceStore.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Radio',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: aliceCert,
        },
        membri: {
          [alice.tacitusId]: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    bobStore.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Radio',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: bobCert,
        },
        membri: {},
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    memorizzaIdentitaLocale(alice);
    aliceStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'Radio',
        creatoreId: alice.tacitusId,
        membri: [
          { tacitusId: alice.tacitusId, nickname: alice.nickname, epoca: 1 },
          { tacitusId: bob.tacitusId, nickname: bob.nickname, epoca: 1 },
        ],
        revoche: [],
      }),
    );
    memorizzaIdentitaLocale(bob);
    bobStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'Radio',
        creatoreId: alice.tacitusId,
        membri: [
          { tacitusId: alice.tacitusId, nickname: alice.nickname, epoca: 1 },
          { tacitusId: bob.tacitusId, nickname: bob.nickname, epoca: 1 },
        ],
        revoche: [],
      }),
    );

    await vi.waitFor(async () => {
      for (let step = 0; step < 20 && pairwiseQueue.length > 0; step += 1) {
        const next = pairwiseQueue.shift()!;
        memorizzaIdentitaLocale(next.to);
        const targetStore = next.to === alice ? aliceStore : bobStore;
        targetStore.dispatch(
          pairwiseGruppoRicevuto({
            groupId,
            fromId: next.from.tacitusId,
            kind: next.kind,
            body: next.body,
          }),
        );
        await flushAsync();
      }
      expect(aliceStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
      expect(bobStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
      expect(pairwiseQueue).toHaveLength(0);
    });

    // When: Alice invia un messaggio di gruppo
    memorizzaIdentitaLocale(alice);
    aliceStore.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: '  salve!  ' }),
    );
    aliceStore.dispatch(invioMessaggioGruppoRichiesto(groupId));
    await vi.waitFor(() =>
      expect(aliceRelay.inviaMessaggioGruppo).toHaveBeenCalledTimes(1),
    );
    const [, sentCiphertext] = vi.mocked(aliceRelay.inviaMessaggioGruppo).mock
      .calls[0];

    // When: Bob riceve il messaggio cifrato
    memorizzaIdentitaLocale(bob);
    bobStore.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        body: sentCiphertext,
      }),
    );

    // Then: Bob legge il messaggio in chiaro e partono notifica + suono
    await vi.waitFor(() => {
      expect(
        bobStore.getState().gruppi.perGruppo[groupId].messaggi,
      ).toHaveLength(1);
      expect(showGroupNotificationMock).toHaveBeenCalledTimes(1);
      expect(playNotificationSoundMock).toHaveBeenCalledTimes(1);
    });
    const bobMessages = bobStore.getState().gruppi.perGruppo[groupId].messaggi;
    expect(bobMessages[0]).toMatchObject({
      mittenteId: alice.tacitusId,
      mittenteNickname: alice.nickname,
      direzione: 'ricevuto',
      testo: 'salve!',
    });

    // When: Bob blocca Alice
    bobStore.dispatch(contattoBloccato(alice.tacitusId));
    expect(bobStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(false);

    // Cleanup
    aliceSessioni.eliminaTutti();
    bobSessioni.eliminaTutti();

    // Ensure notificaGruppoRichiesta action creator is exercised cleanly
    expect(notificaGruppoRichiesta.type).toBe(
      'notifiche/notificaGruppoRichiesta',
    );
  });

  it('ferma auto-rejoin e libera sessioni quando group.join riceve errore group_member_revoked o group_dissolved', async () => {
    // Given
    const revokedGroupId = parseGroupId(generateGroupId());
    const dissolvedGroupId = parseGroupId(generateGroupId());
    const { store, relay, sessioniGruppo } = setupStore(bob);
    const eliminaSpy = vi.spyOn(sessioniGruppo, 'eliminaGruppo');
    const baseCert = {
      creatoreNickname: alice.nickname,
      creatorePublicKey: toBase64Url(alice.publicKey),
      epoca: 1,
      firma: 'sig',
    };
    store.dispatch(
      gruppoCreato({
        groupId: revokedGroupId,
        nome: 'Revocato',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: baseCert,
        membri: {
          [alice.tacitusId]: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
          [bob.tacitusId]: {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch(
      gruppoCreato({
        groupId: dissolvedGroupId,
        nome: 'Sciolto',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: baseCert,
        membri: {},
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    // When
    store.dispatch(
      erroreGruppoRelayRicevuto({
        codice: 'group_member_revoked',
        groupId: revokedGroupId,
        azione: 'join',
      }),
    );
    store.dispatch(
      erroreGruppoRelayRicevuto({
        codice: 'group_dissolved',
        groupId: dissolvedGroupId,
        azione: 'join',
      }),
    );
    vi.mocked(relay.uniscitiAlGruppo).mockClear();
    store.dispatch(relayConnesso());

    // Then
    expect(store.getState().gruppi.perGruppo[revokedGroupId].stato).toBe(
      'rimosso',
    );
    expect(store.getState().gruppi.perGruppo[dissolvedGroupId].stato).toBe(
      'eliminato',
    );
    expect(eliminaSpy).toHaveBeenCalledWith(revokedGroupId);
    expect(eliminaSpy).toHaveBeenCalledWith(dissolvedGroupId);
    expect(relay.uniscitiAlGruppo).not.toHaveBeenCalled();
  });

  it('rivaluta la prontezza a scadenza anche senza nuovi frame e annulla l’attesa alla disconnessione', () => {
    // Given: Alice attende la distribuzione in un gruppo attivo.
    vi.useFakeTimers();
    const groupId = parseGroupId(generateGroupId());
    const { store, sessioniGruppo } = setupStore(alice);
    try {
      store.dispatch(
        gruppoCreato({
          groupId,
          nome: 'Attesa',
          creatoreId: alice.tacitusId,
          stato: 'attivo',
          epocaCorrente: 1,
          certificatoMembro: {
            creatoreNickname: alice.nickname,
            creatorePublicKey: toBase64Url(alice.publicKey),
            epoca: 1,
            firma: 'sig',
          },
          membri: {},
          invitatiInAttesa: {},
          revoche: {},
          messaggi: [],
          bozza: '',
          nonLetti: 0,
        }),
      );
      const online = membroGruppoOnlineRicevuto({
        groupId,
        membro: { tacitusId: bob.tacitusId, nickname: bob.nickname, epoca: 1 },
      });
      const verifica = vi.spyOn(sessioniGruppo, 'pronto').mockReturnValue(true);
      // When: il secondo dispositivo non risponde e non arrivano altri frame.
      store.dispatch(online);
      vi.advanceTimersByTime(4_999);
      expect(store.getState().gruppi.prontiPerGruppo[groupId]).toBeFalsy();
      vi.advanceTimersByTime(1);
      // Then: il listener verifica nuovamente la sessione prima di sbloccare l'invio.
      expect(verifica).toHaveBeenCalledWith(groupId);
      expect(store.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
      sessioniGruppo.eliminaGruppo(groupId);
      store.dispatch(online);
      store.dispatch(relayDisconnesso());
      verifica.mockClear();
      vi.advanceTimersByTime(5_000);
      expect(verifica).not.toHaveBeenCalled();
      expect(store.getState().gruppi.prontiPerGruppo[groupId]).toBeFalsy();
    } finally {
      vi.useRealTimers();
      sessioniGruppo.eliminaTutti();
    }
  });

  it('ri-sincronizza prontiPerGruppo se riceviPairwise fallisce e azzera la prontezza', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const relay = createMockRelay();
    const sessioni = createSessioniGruppo((g, to, kind, body) =>
      relay.inviaPairwiseGruppo(g, to, kind, body),
    );
    const { store } = setupStore(alice, relay, sessioni);
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Sync',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: 'sig',
        },
        membri: {
          [alice.tacitusId]: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
          [bob.tacitusId]: {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'Sync',
        creatoreId: alice.tacitusId,
        membri: [
          { tacitusId: alice.tacitusId, nickname: alice.nickname, epoca: 1 },
          { tacitusId: bob.tacitusId, nickname: bob.nickname, epoca: 1 },
        ],
        revoche: [],
      }),
    );
    store.dispatch(prontezzaGruppoCambiata({ groupId, pronto: true }));
    vi.spyOn(sessioni, 'riceviPairwise').mockRejectedValueOnce(
      new Error('handshake fallito'),
    );
    vi.spyOn(sessioni, 'pronto').mockReturnValueOnce(false);

    // When
    store.dispatch(
      pairwiseGruppoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        kind: 'handshake',
        body: '{}',
      }),
    );

    // Then
    await vi.waitFor(() => {
      expect(store.getState().gruppi.prontiPerGruppo[groupId]).toBe(false);
      expect(store.getState().feedback.errore).toBe(
        'Impossibile completare la protezione del gruppo.',
      );
    });
    sessioni.eliminaTutti();
  });

  it('rifiuta group.state che tenta di resuscitare gruppi rimossi/eliminati o con creatore/nome/chiave incoerenti', () => {
    // Given
    const removedGroupId = parseGroupId(generateGroupId());
    const dissolvedGroupId = parseGroupId(generateGroupId());
    const activeGroupId = parseGroupId(generateGroupId());
    const badKeyGroupId = parseGroupId(generateGroupId());
    const { store } = setupStore(bob);
    const validCert = {
      creatoreNickname: alice.nickname,
      creatorePublicKey: toBase64Url(alice.publicKey),
      epoca: 1,
      firma: 'sig',
    };
    const baseGroup = (
      groupId: ReturnType<typeof parseGroupId>,
      stato: 'attivo' | 'rimosso' | 'eliminato',
      cert = validCert,
    ): Gruppo => ({
      groupId,
      nome: 'Originale',
      creatoreId: alice.tacitusId,
      stato,
      epocaCorrente: 1,
      certificatoMembro: cert,
      membri: {
        [alice.tacitusId]: {
          tacitusId: alice.tacitusId,
          nickname: alice.nickname,
          epoca: 1,
        },
        [bob.tacitusId]: {
          tacitusId: bob.tacitusId,
          nickname: bob.nickname,
          epoca: 1,
        },
      },
      invitatiInAttesa: {},
      revoche: {},
      messaggi: [],
      bozza: '',
      nonLetti: 0,
    });
    store.dispatch(gruppoCreato(baseGroup(removedGroupId, 'rimosso')));
    store.dispatch(gruppoCreato(baseGroup(dissolvedGroupId, 'eliminato')));
    store.dispatch(gruppoCreato(baseGroup(activeGroupId, 'attivo')));
    store.dispatch(
      gruppoCreato(
        baseGroup(badKeyGroupId, 'attivo', {
          ...validCert,
          creatorePublicKey: toBase64Url(mallory.publicKey),
        }),
      ),
    );

    // When: group.state su rimosso/eliminato senza nuovo invito pendente
    store.dispatch(
      statoGruppoRicevuto({
        groupId: removedGroupId,
        nome: 'Originale',
        creatoreId: alice.tacitusId,
        membri: [
          { tacitusId: alice.tacitusId, nickname: alice.nickname, epoca: 1 },
          { tacitusId: bob.tacitusId, nickname: bob.nickname, epoca: 1 },
        ],
        revoche: [],
      }),
    );
    store.dispatch(
      statoGruppoRicevuto({
        groupId: dissolvedGroupId,
        nome: 'Originale',
        creatoreId: alice.tacitusId,
        membri: [
          { tacitusId: alice.tacitusId, nickname: alice.nickname, epoca: 1 },
          { tacitusId: bob.tacitusId, nickname: bob.nickname, epoca: 1 },
        ],
        revoche: [],
      }),
    );

    // When: group.state con creatoreId errato, nome errato o chiave pubblica non corrispondente al creatore
    store.dispatch(
      statoGruppoRicevuto({
        groupId: activeGroupId,
        nome: 'Originale',
        creatoreId: mallory.tacitusId,
        membri: [],
        revoche: [],
      }),
    );
    store.dispatch(
      statoGruppoRicevuto({
        groupId: activeGroupId,
        nome: 'Nome Diverso',
        creatoreId: alice.tacitusId,
        membri: [],
        revoche: [],
      }),
    );
    store.dispatch(
      statoGruppoRicevuto({
        groupId: badKeyGroupId,
        nome: 'Originale',
        creatoreId: alice.tacitusId,
        membri: [],
        revoche: [],
      }),
    );

    // Then
    expect(store.getState().gruppi.perGruppo[removedGroupId].stato).toBe(
      'rimosso',
    );
    expect(store.getState().gruppi.perGruppo[dissolvedGroupId].stato).toBe(
      'eliminato',
    );
    expect(store.getState().gruppi.perGruppo[activeGroupId].creatoreId).toBe(
      alice.tacitusId,
    );
    expect(store.getState().gruppi.perGruppo[activeGroupId].nome).toBe(
      'Originale',
    );
    expect(
      store.getState().gruppi.presenzePerGruppo[activeGroupId],
    ).toBeUndefined();
    expect(
      store.getState().gruppi.presenzePerGruppo[badKeyGroupId],
    ).toBeUndefined();
  });

  it('non ruota la SenderKey quando un membro va offline o alla disconnessione, accoda sender_key su rimozione/uscita verso membri offline e salta chiavi mittente sconosciute senza toast', async () => {
    // Given: Alice, Bob e Mallory sono accoppiati nello stesso Gruppo
    const groupId = parseGroupId(generateGroupId());
    const aliceRelay = createMockRelay();
    const bobRelay = createMockRelay();
    const { store: aliceStore, sessioniGruppo: aliceSessioni } = setupStore(
      alice,
      aliceRelay,
    );
    const { store: bobStore, sessioniGruppo: bobSessioni } = setupStore(
      bob,
      bobRelay,
    );

    const pairwiseQueue: Array<{
      to: LocalIdentity;
      from: LocalIdentity;
      kind: 'handshake' | 'sender_key';
      body: string;
    }> = [];
    vi.mocked(aliceRelay.inviaPairwiseGruppo).mockImplementation(
      (_gid, toId, kind, body) => {
        if (toId === bob.tacitusId) {
          pairwiseQueue.push({ to: bob, from: alice, kind, body });
        }
      },
    );
    vi.mocked(bobRelay.inviaPairwiseGruppo).mockImplementation(
      (_gid, toId, kind, body) => {
        if (toId === alice.tacitusId) {
          pairwiseQueue.push({ to: alice, from: bob, kind, body });
        }
      },
    );

    const aliceCert = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          alice.tacitusId,
          1n,
          'Async',
        ),
      ),
    );
    const bobCert = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          bob.tacitusId,
          1n,
          'Async',
        ),
      ),
    );

    aliceStore.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Async',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: aliceCert,
        },
        membri: {},
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );
    bobStore.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Async',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: bobCert,
        },
        membri: {},
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    memorizzaIdentitaLocale(alice);
    aliceStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'Async',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    memorizzaIdentitaLocale(bob);
    bobStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'Async',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );

    await vi.waitFor(async () => {
      for (let step = 0; step < 20 && pairwiseQueue.length > 0; step += 1) {
        const next = pairwiseQueue.shift()!;
        memorizzaIdentitaLocale(next.to);
        (next.to === alice ? aliceStore : bobStore).dispatch(
          pairwiseGruppoRicevuto({
            groupId,
            fromId: next.from.tacitusId,
            kind: next.kind,
            body: next.body,
          }),
        );
        await flushAsync();
      }
      expect(aliceStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
      expect(bobStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
      expect(pairwiseQueue).toHaveLength(0);
    });
    expect(aliceStore.getState().feedback.errore).toBeUndefined();
    expect(bobStore.getState().feedback.errore).toBeUndefined();

    const keyBeforeOffline = aliceSessioni.chiaveMittenteId(groupId);
    vi.mocked(aliceRelay.inviaPairwiseGruppo).mockClear();

    // When: Bob va offline e il relay locale di Alice si disconnette/riconnette con Bob offline
    memorizzaIdentitaLocale(alice);
    aliceStore.dispatch(
      membroGruppoOfflineRicevuto({ groupId, tacitusId: bob.tacitusId }),
    );
    aliceStore.dispatch(relayDisconnesso());
    aliceStore.dispatch(relayConnesso());
    aliceStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'Async',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: false,
          },
        ],
        revoche: [],
      }),
    );

    // Then: SenderKey NON ruota, pairwise NON rigenerato, prontiPerGruppo resta true e si può inviare offline
    expect(aliceSessioni.chiaveMittenteId(groupId)).toBe(keyBeforeOffline);
    expect(aliceRelay.inviaPairwiseGruppo).not.toHaveBeenCalled();
    expect(aliceStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);

    aliceStore.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: 'per bob offline' }),
    );
    aliceStore.dispatch(invioMessaggioGruppoRichiesto(groupId));
    expect(aliceRelay.inviaMessaggioGruppo).toHaveBeenCalledTimes(1);

    // When: Mallory entra (mentre Bob è offline) poi esce -> SenderKey ruota e invia sender_key a Bob anche se offline
    aliceStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'Async',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: false,
          },
          {
            tacitusId: mallory.tacitusId,
            nickname: mallory.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    const keyAfterJoin = aliceSessioni.chiaveMittenteId(groupId);
    expect(keyAfterJoin).not.toBe(keyBeforeOffline);
    expect(aliceRelay.inviaPairwiseGruppo).toHaveBeenCalledWith(
      groupId,
      bob.tacitusId,
      'sender_key',
      expect.any(String),
    );

    // When: arriva un messaggio da Mallory (non accoppiata su Bob) con key_id sconosciuto
    memorizzaIdentitaLocale(bob);
    bobStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'Async',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: false,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: mallory.tacitusId,
            nickname: mallory.nickname,
            epoca: 1,
            online: false,
          },
        ],
        revoche: [],
      }),
    );
    bobStore.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: mallory.tacitusId,
        body: JSON.stringify({ header: { key_id: 'unknown-key' } }),
      }),
    );
    await flushAsync();

    // Then: scartato silenziosamente senza toast di errore
    expect(bobStore.getState().feedback.errore).toBeUndefined();

    // When: arriva il sender_key accodato di Alice (anche se Alice risulta offline su Bob) e Mallory esce
    const aliceSenderKeyPacket = pairwiseQueue.find(
      p => p.from.tacitusId === alice.tacitusId && p.kind === 'sender_key',
    )!;
    bobStore.dispatch(
      pairwiseGruppoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        kind: 'sender_key',
        body: aliceSenderKeyPacket.body,
      }),
    );
    await flushAsync();
    expect(bobStore.getState().feedback.errore).toBeUndefined();

    // When: Mallory esce su Alice -> ruota nuovamente
    memorizzaIdentitaLocale(alice);
    aliceStore.dispatch(
      membroGruppoUscitoRicevuto({ groupId, tacitusId: mallory.tacitusId }),
    );
    expect(aliceSessioni.chiaveMittenteId(groupId)).not.toBe(keyAfterJoin);

    // When: Alice invia con errore offline_queue_full -> rollback ottimistico e ripristino bozza
    vi.mocked(aliceRelay.inviaMessaggioGruppo).mockReturnValue('grp-req-full');
    aliceStore.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: 'non inviato in gruppo' }),
    );
    aliceStore.dispatch(invioMessaggioGruppoRichiesto(groupId));
    expect(
      aliceStore.getState().gruppi.perGruppo[groupId].messaggi,
    ).toHaveLength(2);
    aliceStore.dispatch(
      erroreMessaggioGruppoRelayRicevuto({
        richiesta: 'grp-req-full',
        codice: 'offline_queue_full',
      }),
    );
    expect(
      aliceStore.getState().gruppi.perGruppo[groupId].messaggi,
    ).toHaveLength(1);
    expect(aliceStore.getState().gruppi.perGruppo[groupId].bozza).toBe(
      'non inviato in gruppo',
    );

    aliceSessioni.eliminaTutti();
    bobSessioni.eliminaTutti();
  });

  it('recupera pairwise asimmetrico per ownId > peerId su membroGruppoOnlineRicevuto e su ChiaveRicezioneGruppoAssenteError senza toast', async () => {
    // Given: Alice (id minore) e Bob (id maggiore) nel Gruppo; Bob perde lo stato locale
    const groupId = parseGroupId(generateGroupId());
    const aliceRelay = createMockRelay();
    const bobRelay = createMockRelay();
    const { store: aliceStore, sessioniGruppo: aliceSessioni } = setupStore(
      alice,
      aliceRelay,
    );
    const { store: bobStore, sessioniGruppo: bobSessioni } = setupStore(
      bob,
      bobRelay,
    );
    const aliceCert = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          alice.tacitusId,
          1n,
          'Recovery',
        ),
      ),
    );
    const bobCert = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          bob.tacitusId,
          1n,
          'Recovery',
        ),
      ),
    );
    const pq: Array<{
      to: LocalIdentity;
      from: LocalIdentity;
      kind: 'handshake' | 'sender_key';
      body: string;
    }> = [];
    vi.mocked(aliceRelay.inviaPairwiseGruppo).mockImplementation(
      (_gid, toId, kind, body) =>
        pq.push({
          to: toId === bob.tacitusId ? bob : alice,
          from: alice,
          kind,
          body,
        }),
    );
    vi.mocked(bobRelay.inviaPairwiseGruppo).mockImplementation(
      (_gid, toId, kind, body) =>
        pq.push({
          to: toId === alice.tacitusId ? alice : bob,
          from: bob,
          kind,
          body,
        }),
    );
    const baseGroup = (certSig: string, own: LocalIdentity): Gruppo => ({
      groupId,
      nome: 'Recovery',
      creatoreId: alice.tacitusId,
      stato: 'attivo',
      epocaCorrente: 1,
      certificatoMembro: {
        creatoreNickname: alice.nickname,
        creatorePublicKey: toBase64Url(alice.publicKey),
        epoca: 1,
        firma: certSig,
      },
      membri: {
        [own.tacitusId]: {
          tacitusId: own.tacitusId,
          nickname: own.nickname,
          epoca: 1,
        },
      },
      invitatiInAttesa: {},
      revoche: {},
      messaggi: [],
      bozza: '',
      nonLetti: 0,
    });

    aliceStore.dispatch(gruppoCreato(baseGroup(aliceCert, alice)));
    bobStore.dispatch(gruppoCreato(baseGroup(bobCert, bob)));

    // Alice crea la sessione mentre Bob è offline (offline: false)
    memorizzaIdentitaLocale(alice);
    aliceStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'Recovery',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: false,
          },
        ],
        revoche: [],
      }),
    );

    // Bob si riconnette con Alice offline, poi Alice riceve i vecchi pacchetti -> Bob non ha pairwise con Alice
    memorizzaIdentitaLocale(bob);
    bobStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'Recovery',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: false,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    expect(bobSessioni.prontaPairwise(groupId, alice.tacitusId)).toBe(false);

    // Primo completa il pairwise su Alice, poi Bob resetta il proprio store simulando ripristino asimmetrico
    await vi.waitFor(async () => {
      for (let step = 0; step < 20 && pq.length > 0; step += 1) {
        const next = pq.shift()!;
        memorizzaIdentitaLocale(next.to);
        (next.to === alice ? aliceStore : bobStore).dispatch(
          pairwiseGruppoRicevuto({
            groupId,
            fromId: next.from.tacitusId,
            kind: next.kind,
            body: next.body,
          }),
        );
        await flushAsync();
      }
      expect(aliceStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
    });
    bobSessioni.eliminaTutti();
    bobSessioni.sincronizzaMembri(bob, groupId, [alice.tacitusId]);
    vi.mocked(bobRelay.inviaPairwiseGruppo).mockClear();

    // When: Alice invia messaggio con ChiaveRicezioneGruppoAssenteError mentre Alice risulta online su Bob senza pairwise -> riparaPairwise si attiva senza toast
    memorizzaIdentitaLocale(bob);
    bobStore.dispatch(
      membroGruppoOnlineRicevuto({
        groupId,
        membro: {
          tacitusId: alice.tacitusId,
          nickname: alice.nickname,
          epoca: 1,
        },
      }),
    );
    expect(bobRelay.inviaPairwiseGruppo).toHaveBeenCalledWith(
      groupId,
      alice.tacitusId,
      'handshake',
      expect.any(String),
    );
    expect(bobStore.getState().feedback.errore).toBeUndefined();

    await vi.waitFor(async () => {
      for (let step = 0; step < 20 && pq.length > 0; step += 1) {
        const next = pq.shift()!;
        memorizzaIdentitaLocale(next.to);
        (next.to === alice ? aliceStore : bobStore).dispatch(
          pairwiseGruppoRicevuto({
            groupId,
            fromId: next.from.tacitusId,
            kind: next.kind,
            body: next.body,
          }),
        );
        await flushAsync();
      }
      expect(bobSessioni.prontaPairwise(groupId, alice.tacitusId)).toBe(true);
      expect(bobStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
    });

    // When: in più verifica trigger diretto riparaPairwise da ChiaveRicezioneGruppoAssenteError
    bobSessioni.eliminaTutti();
    bobSessioni.sincronizzaMembri(bob, groupId, [alice.tacitusId]);
    vi.mocked(bobRelay.inviaPairwiseGruppo).mockClear();
    bobStore.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        body: JSON.stringify({ header: { key_id: 'missing-k' } }),
      }),
    );
    await flushAsync();
    expect(bobStore.getState().feedback.errore).toBeUndefined();
    expect(bobRelay.inviaPairwiseGruppo).toHaveBeenCalledWith(
      groupId,
      alice.tacitusId,
      'handshake',
      expect.any(String),
    );

    aliceSessioni.eliminaTutti();
    bobSessioni.eliminaTutti();
  });

  it('bufferizza pairwiseGruppoRicevuto e messaggioGruppoCifratoRicevuto durante pendingReconnectSync per nuovo membro C < B senza deadlock né toast', async () => {
    // Given: alice (creatore A), mallory (membro esistente B) e bob (nuovo membro C con C.tacitusId < B.tacitusId)
    expect(bob.tacitusId < mallory.tacitusId).toBe(true);
    const groupId = parseGroupId(generateGroupId());
    const aliceRelay = createMockRelay();
    const bRelay = createMockRelay();
    const cRelay = createMockRelay();
    const { store: aliceStore, sessioniGruppo: aliceSessioni } = setupStore(
      alice,
      aliceRelay,
    );
    const { store: bStore, sessioniGruppo: bSessioni } = setupStore(
      mallory,
      bRelay,
    );
    const { store: cStore, sessioniGruppo: cSessioni } = setupStore(
      bob,
      cRelay,
    );

    const resolveMember = (id: string) => {
      if (id === alice.tacitusId) return { id: alice, store: aliceStore };
      if (id === mallory.tacitusId) return { id: mallory, store: bStore };
      return { id: bob, store: cStore };
    };

    const pairwiseQueue: Array<{
      to: LocalIdentity;
      from: LocalIdentity;
      kind: 'handshake' | 'sender_key';
      body: string;
    }> = [];
    const registerRelayQueue = (from: LocalIdentity, relay: RelayCommands) => {
      vi.mocked(relay.inviaPairwiseGruppo).mockImplementation(
        (_gid, toId, kind, body) => {
          pairwiseQueue.push({
            to: resolveMember(toId).id,
            from,
            kind,
            body,
          });
        },
      );
    };
    registerRelayQueue(alice, aliceRelay);
    registerRelayQueue(mallory, bRelay);
    registerRelayQueue(bob, cRelay);

    const signCert = async (target: LocalIdentity) =>
      toBase64Url(
        await sign(
          alice,
          groupMemberPayload(
            groupId,
            alice.tacitusId,
            target.tacitusId,
            1n,
            'OfflineRace',
          ),
        ),
      );
    const [aliceCert, bCert, cCert] = await Promise.all([
      signCert(alice),
      signCert(mallory),
      signCert(bob),
    ]);
    const makeGroup = (certSig: string, own: LocalIdentity): Gruppo => ({
      groupId,
      nome: 'OfflineRace',
      creatoreId: alice.tacitusId,
      stato: 'attivo',
      epocaCorrente: 1,
      certificatoMembro: {
        creatoreNickname: alice.nickname,
        creatorePublicKey: toBase64Url(alice.publicKey),
        epoca: 1,
        firma: certSig,
      },
      membri: {
        [own.tacitusId]: {
          tacitusId: own.tacitusId,
          nickname: own.nickname,
          epoca: 1,
        },
      },
      invitatiInAttesa: {},
      revoche: {},
      messaggi: [],
      bozza: '',
      nonLetti: 0,
    });

    aliceStore.dispatch(gruppoCreato(makeGroup(aliceCert, alice)));
    bStore.dispatch(gruppoCreato(makeGroup(bCert, mallory)));

    memorizzaIdentitaLocale(alice);
    aliceStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'OfflineRace',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: mallory.tacitusId,
            nickname: mallory.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    memorizzaIdentitaLocale(mallory);
    bStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'OfflineRace',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: mallory.tacitusId,
            nickname: mallory.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );

    const drainQueue = async (skipRecipient?: LocalIdentity) => {
      for (let step = 0; step < 30; step += 1) {
        const index = pairwiseQueue.findIndex(
          item => item.to !== skipRecipient,
        );
        if (index === -1) break;
        const next = pairwiseQueue.splice(index, 1)[0];
        memorizzaIdentitaLocale(next.to);
        resolveMember(next.to.tacitusId).store.dispatch(
          pairwiseGruppoRicevuto({
            groupId,
            fromId: next.from.tacitusId,
            kind: next.kind,
            body: next.body,
          }),
        );
        await flushAsync();
      }
    };

    await vi.waitFor(async () => {
      await drainQueue();
      expect(aliceStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
      expect(bStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
      expect(pairwiseQueue).toHaveLength(0);
    });

    // Given: B (mallory) va offline mentre C (bob, C < B) entra nel Gruppo e invia offer pairwise + messaggio accodati per B
    memorizzaIdentitaLocale(mallory);
    bStore.dispatch(relayDisconnesso());
    cStore.dispatch(gruppoCreato(makeGroup(cCert, bob)));

    memorizzaIdentitaLocale(alice);
    aliceStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'OfflineRace',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: mallory.tacitusId,
            nickname: mallory.nickname,
            epoca: 1,
            online: false,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    memorizzaIdentitaLocale(bob);
    cStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'OfflineRace',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: mallory.tacitusId,
            nickname: mallory.nickname,
            epoca: 1,
            online: false,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );

    await vi.waitFor(async () => {
      await drainQueue(mallory);
      expect(cStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
    });

    const queuedToB = pairwiseQueue.filter(
      item => item.to === mallory && item.from === bob,
    );
    expect(queuedToB).toHaveLength(1);
    const offerBody = JSON.parse(queuedToB[0].body) as { type?: string };
    expect(offerBody.type).toBe('offer');

    // C invia anche un messaggio di gruppo mentre B è ancora offline (che arriverà in coda prima che B abbia SenderKey di C)
    memorizzaIdentitaLocale(bob);
    cStore.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: 'ciao da C offline' }),
    );
    cStore.dispatch(invioMessaggioGruppoRichiesto(groupId));
    expect(cRelay.inviaMessaggioGruppo).toHaveBeenCalledTimes(1);
    const [, queuedGroupMsgBody] = vi.mocked(cRelay.inviaMessaggioGruppo).mock
      .calls[0];

    // When: B si riconnette (relayConnesso -> pendingReconnectSync), riceve l'offer e il messaggio di C PRIMA di group.state
    vi.mocked(bRelay.inviaPairwiseGruppo).mockClear();
    memorizzaIdentitaLocale(mallory);
    bStore.dispatch(relayConnesso());
    expect(bRelay.uniscitiAlGruppo).toHaveBeenCalledTimes(1);

    const queuedOffer = pairwiseQueue.splice(
      pairwiseQueue.findIndex(item => item.to === mallory && item.from === bob),
      1,
    )[0];
    bStore.dispatch(
      pairwiseGruppoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        kind: queuedOffer.kind,
        body: queuedOffer.body,
      }),
    );
    bStore.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        body: queuedGroupMsgBody,
      }),
    );
    await flushAsync();

    // B non deve ancora inviare nulla né generare errori mentre attende group.state
    expect(bRelay.inviaPairwiseGruppo).not.toHaveBeenCalled();
    expect(bStore.getState().feedback.errore).toBeUndefined();

    // When: arriva group.state per B (con C online) -> B drena il buffer PRIMA di riparaPairwise
    bStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'OfflineRace',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: mallory.tacitusId,
            nickname: mallory.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );

    // Attende che B elabori l'offer di C e invii l'answer (NON un offer in collisione!)
    await vi.waitFor(() => {
      const bToC = vi
        .mocked(bRelay.inviaPairwiseGruppo)
        .mock.calls.filter(
          ([, toId, kind]) => toId === bob.tacitusId && kind === 'handshake',
        );
      expect(bToC).toHaveLength(1);
      const replyFrame = JSON.parse(bToC[0][3]) as { type?: string };
      expect(replyFrame.type).toBe('response');
    });

    // Then: completa handshake pairwise + scambio SenderKey bidirezionale senza deadlock né toast di errore
    await vi.waitFor(async () => {
      await drainQueue();
      expect(bSessioni.prontaPairwise(groupId, bob.tacitusId)).toBe(true);
      expect(cSessioni.prontaPairwise(groupId, mallory.tacitusId)).toBe(true);
      expect(bStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
      expect(cStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
      expect(pairwiseQueue).toHaveLength(0);
    });
    expect(bStore.getState().feedback.errore).toBeUndefined();
    expect(cStore.getState().feedback.errore).toBeUndefined();

    // And: C invia un nuovo messaggio che B decifra correttamente con la SenderKey appena ricevuta
    memorizzaIdentitaLocale(bob);
    cStore.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: 'messaggio dopo sync' }),
    );
    cStore.dispatch(invioMessaggioGruppoRichiesto(groupId));
    const [, afterSyncCipher] = vi.mocked(cRelay.inviaMessaggioGruppo).mock
      .calls[1];
    memorizzaIdentitaLocale(mallory);
    bStore.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        body: afterSyncCipher,
      }),
    );
    await vi.waitFor(() => {
      expect(
        bStore.getState().gruppi.perGruppo[groupId].messaggi.map(m => m.testo),
      ).toContain('messaggio dopo sync');
    });
    expect(bStore.getState().feedback.errore).toBeUndefined();

    // And: relayDisconnesso, cancellazione e uscita puliscono i frame bufferizzati pendenti senza farli rieseguire
    memorizzaIdentitaLocale(mallory);
    bStore.dispatch(relayConnesso());
    bStore.dispatch(
      pairwiseGruppoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        kind: 'handshake',
        body: '{invalid',
      }),
    );
    bStore.dispatch(relayDisconnesso());
    bStore.dispatch(relayConnesso());
    bStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'OfflineRace',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: mallory.tacitusId,
            nickname: mallory.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    await flushAsync();
    expect(bStore.getState().feedback.errore).toBeUndefined();

    bStore.dispatch(relayConnesso());
    bStore.dispatch(
      pairwiseGruppoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        kind: 'handshake',
        body: '{invalid',
      }),
    );
    bStore.dispatch(gruppoEliminatoLocalmente(groupId));
    bStore.dispatch(identitaLocaleAssente());
    await flushAsync();
    expect(bStore.getState().feedback.errore).toBeUndefined();

    aliceSessioni.eliminaTutti();
    bSessioni.eliminaTutti();
    cSessioni.eliminaTutti();
  });

  it('evita offerta legacy su invitoGruppoAccettatoRicevuto quando Alice < Bob e completa la protezione su membroGruppoOnlineRicevuto con deviceId reale', async () => {
    // Given: Alice (alice < bob) ha creato un gruppo e riceve group.invite.accepted immediatamente prima di group.member.online
    const groupId = parseGroupId(generateGroupId());
    const certPayload = groupMemberPayload(
      groupId,
      alice.tacitusId,
      alice.tacitusId,
      1n,
      'InviteRace',
    );
    const bobCertPayload = groupMemberPayload(
      groupId,
      alice.tacitusId,
      bob.tacitusId,
      1n,
      'InviteRace',
    );
    const [aliceCert, bobCert] = await Promise.all([
      sign(alice, certPayload).then(toBase64Url),
      sign(alice, bobCertPayload).then(toBase64Url),
    ]);

    const wireQueue: Array<{
      to: LocalIdentity;
      from: LocalIdentity;
      fromDeviceId: string;
      kind: 'handshake' | 'sender_key';
      body: string;
    }> = [];
    const aliceDev: LocalIdentity = {
      ...alice,
      deviceId: 'dev_a1',
      label: 'A',
    };
    const bobDev: LocalIdentity = { ...bob, deviceId: 'dev_b1', label: 'B' };

    const aliceRelay = createMockRelay();
    vi.mocked(aliceRelay.inviaPairwiseGruppo).mockImplementation(
      (_g, _to, kind, body) => {
        wireQueue.push({
          to: bobDev,
          from: aliceDev,
          fromDeviceId: 'dev_a1',
          kind,
          body,
        });
        return 'req-a';
      },
    );
    const bobRelay = createMockRelay();
    vi.mocked(bobRelay.inviaPairwiseGruppo).mockImplementation(
      (_g, _to, kind, body) => {
        wireQueue.push({
          to: aliceDev,
          from: bobDev,
          fromDeviceId: 'dev_b1',
          kind,
          body,
        });
        return 'req-b';
      },
    );

    const aliceSessioni = createSessioniGruppo((g, toId, kind, body, toDev) =>
      aliceRelay.inviaPairwiseGruppo(g, toId, kind, body, toDev),
    );
    const bobSessioni = createSessioniGruppo((g, toId, kind, body, toDev) =>
      bobRelay.inviaPairwiseGruppo(g, toId, kind, body, toDev),
    );

    const { store: aliceStore } = setupStore(
      aliceDev,
      aliceRelay,
      aliceSessioni,
    );
    const { store: bobStore } = setupStore(bobDev, bobRelay, bobSessioni);

    aliceStore.dispatch(
      gruppoCreato({
        groupId,
        nome: 'InviteRace',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: aliceCert,
        },
        membri: {
          [alice.tacitusId]: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {
          [bob.tacitusId]: {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            firma: bobCert,
          },
        },
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    bobStore.dispatch(
      gruppoCreato({
        groupId,
        nome: 'InviteRace',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: bobCert,
        },
        membri: {},
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    // When: arriva prima invitoGruppoAccettatoRicevuto senza deviceId su Alice
    memorizzaIdentitaLocale(aliceDev);
    aliceStore.dispatch(
      invitoGruppoAccettatoRicevuto({
        groupId,
        targetId: bob.tacitusId,
        epoca: 1,
      }),
    );

    // Then: Alice NON emette un'offerta verso bob::legacy prima che arrivi membroGruppoOnlineRicevuto
    expect(aliceRelay.inviaPairwiseGruppo).not.toHaveBeenCalled();

    // When: subito dopo arrivano statoGruppoRicevuto su Bob e membroGruppoOnlineRicevuto (dev_b1) su Alice
    memorizzaIdentitaLocale(bobDev);
    bobStore.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'InviteRace',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
            deviceIds: ['dev_a1'],
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
            deviceIds: ['dev_b1'],
          },
        ],
        revoche: [],
      }),
    );
    memorizzaIdentitaLocale(aliceDev);
    aliceStore.dispatch(
      membroGruppoOnlineRicevuto({
        groupId,
        membro: {
          tacitusId: bob.tacitusId,
          nickname: bob.nickname,
          epoca: 1,
        },
        deviceId: 'dev_b1',
        deviceIds: ['dev_b1'],
      }),
    );

    await vi.waitFor(async () => {
      for (let step = 0; step < 20 && wireQueue.length > 0; step += 1) {
        const next = wireQueue.shift()!;
        memorizzaIdentitaLocale(next.to);
        (next.to === aliceDev ? aliceStore : bobStore).dispatch(
          pairwiseGruppoRicevuto({
            groupId,
            fromId: next.from.tacitusId,
            fromDeviceId: next.fromDeviceId,
            kind: next.kind,
            body: next.body,
          }),
        );
        await flushAsync();
      }
      expect(aliceStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
      expect(bobStore.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
    });

    // Then: nessun errore "Impossibile completare la protezione del gruppo." su nessun dispositivo
    expect(aliceStore.getState().feedback.errore).toBeUndefined();
    expect(bobStore.getState().feedback.errore).toBeUndefined();

    aliceSessioni.eliminaTutti();
    bobSessioni.eliminaTutti();
  });
});

describe('risposte e reazioni E2EE nei Gruppi', () => {
  let alice: LocalIdentity;
  let bob: LocalIdentity;

  beforeAll(async () => {
    initProtocolForTest();
    const identities = await Promise.all([
      createIdentity('alicegrprr'),
      createIdentity('bobgrprr'),
    ]);
    identities.sort((a, b) => (a.tacitusId < b.tacitusId ? -1 : 1));
    [alice, bob] = identities;
  });

  afterEach(() => {
    rimuoviIdentitaLocale();
    vi.restoreAllMocks();
  });

  const setupMember = (identity: LocalIdentity, relay = createMockRelay()) => {
    memorizzaIdentitaLocale(identity);
    const middleware = createListenerMiddleware();
    const notifications: string[] = [];
    let cryptoUpdates = 0;
    middleware.startListening({
      actionCreator: notificaGruppoRichiesta,
      effect: ({ payload }) => {
        notifications.push(payload);
      },
    });
    middleware.startListening({
      actionCreator: statoCrittograficoAggiornato,
      effect: () => {
        cryptoUpdates += 1;
      },
    });
    const sessioniGruppo = createSessioniGruppo((groupId, toId, kind, body) =>
      relay.inviaPairwiseGruppo(groupId, toId, kind, body),
    );
    registerGruppiListeners(
      middleware.startListening as StartListening,
      sessioniGruppo,
      () => relay,
    );
    const store = configureStore({
      reducer: {
        album: albumReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        notifiche: notificheReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: identity.nickname,
        tacitusId: identity.tacitusId,
      }),
    );
    return {
      store,
      relay,
      sessioniGruppo,
      notifications,
      startListening: middleware.startListening as StartListening,
      getCryptoUpdates: () => cryptoUpdates,
    };
  };

  const establishGroupPair = async () => {
    const groupId = parseGroupId(generateGroupId());
    const aliceRelay = createMockRelay();
    const bobRelay = createMockRelay();
    const aliceMember = setupMember(alice, aliceRelay);
    const bobMember = setupMember(bob, bobRelay);

    const aliceCert = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          alice.tacitusId,
          1n,
          'RisposteGruppo',
        ),
      ),
    );
    const bobCert = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          bob.tacitusId,
          1n,
          'RisposteGruppo',
        ),
      ),
    );

    const pairwiseQueue: Array<{
      to: LocalIdentity;
      from: LocalIdentity;
      kind: 'handshake' | 'sender_key';
      body: string;
    }> = [];
    vi.mocked(aliceRelay.inviaPairwiseGruppo).mockImplementation(
      (_gid, toId, kind, body) => {
        if (toId === bob.tacitusId) {
          pairwiseQueue.push({ to: bob, from: alice, kind, body });
        }
      },
    );
    vi.mocked(bobRelay.inviaPairwiseGruppo).mockImplementation(
      (_gid, toId, kind, body) => {
        if (toId === alice.tacitusId) {
          pairwiseQueue.push({ to: alice, from: bob, kind, body });
        }
      },
    );

    const baseGroup = (sig: string): Gruppo => ({
      groupId,
      nome: 'RisposteGruppo',
      creatoreId: alice.tacitusId,
      stato: 'attivo',
      epocaCorrente: 1,
      certificatoMembro: {
        creatoreNickname: alice.nickname,
        creatorePublicKey: toBase64Url(alice.publicKey),
        epoca: 1,
        firma: sig,
      },
      membri: {},
      invitatiInAttesa: {},
      revoche: {},
      messaggi: [],
      bozza: '',
      nonLetti: 0,
    });

    aliceMember.store.dispatch(gruppoCreato(baseGroup(aliceCert)));
    bobMember.store.dispatch(gruppoCreato(baseGroup(bobCert)));

    const statePayload = {
      groupId,
      nome: 'RisposteGruppo',
      creatoreId: alice.tacitusId,
      membri: [
        {
          tacitusId: alice.tacitusId,
          nickname: alice.nickname,
          epoca: 1,
          online: true,
        },
        {
          tacitusId: bob.tacitusId,
          nickname: bob.nickname,
          epoca: 1,
          online: true,
        },
      ],
      revoche: [],
    };
    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(statoGruppoRicevuto(statePayload));
    memorizzaIdentitaLocale(bob);
    bobMember.store.dispatch(statoGruppoRicevuto(statePayload));

    await vi.waitFor(async () => {
      for (let step = 0; step < 20 && pairwiseQueue.length > 0; step += 1) {
        const next = pairwiseQueue.shift()!;
        memorizzaIdentitaLocale(next.to);
        (next.to === alice ? aliceMember.store : bobMember.store).dispatch(
          pairwiseGruppoRicevuto({
            groupId,
            fromId: next.from.tacitusId,
            kind: next.kind,
            body: next.body,
          }),
        );
        await flushAsync();
      }
      expect(aliceMember.store.getState().gruppi.prontiPerGruppo[groupId]).toBe(
        true,
      );
      expect(bobMember.store.getState().gruppi.prontiPerGruppo[groupId]).toBe(
        true,
      );
      expect(pairwiseQueue).toHaveLength(0);
    });
    aliceMember.notifications.length = 0;
    bobMember.notifications.length = 0;
    return { groupId, aliceMember, bobMember };
  };

  it('allinea message_id nei gruppi, invia/riceve chat.reply (sopprimendo notifiche in draining) e fa rollback su errore relay', async () => {
    // Given
    const { groupId, aliceMember, bobMember } = await establishGroupPair();
    vi.mocked(aliceMember.relay.inviaMessaggioGruppo).mockReturnValue(
      'grp-text-1',
    );

    // When: Alice invia un messaggio testuale nel gruppo
    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: 'Primo messaggio gruppo' }),
    );
    aliceMember.store.dispatch(invioMessaggioGruppoRichiesto(groupId));
    const aliceMsg =
      aliceMember.store.getState().gruppi.perGruppo[groupId].messaggi[0];
    const [, textCipher] = vi.mocked(aliceMember.relay.inviaMessaggioGruppo)
      .mock.calls[0];

    memorizzaIdentitaLocale(bob);
    bobMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        body: textCipher,
      }),
    );
    await flushAsync();

    // Then: id allineato
    const bobMsg =
      bobMember.store.getState().gruppi.perGruppo[groupId].messaggi[0];
    expect(aliceMsg.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(bobMsg.id).toBe(aliceMsg.id);
    expect(bobMember.notifications).toEqual([groupId]);
    bobMember.notifications.length = 0;

    // When: Bob risponde al messaggio di Alice
    const replyRef = {
      messageId: bobMsg.id,
      senderId: alice.tacitusId,
      excerpt: 'Primo messaggio gruppo',
    };
    vi.mocked(bobMember.relay.inviaMessaggioGruppo).mockReturnValue(
      'grp-reply-1',
    );
    bobMember.store.dispatch(
      rispostaGruppoImpostata({ groupId, rispostaA: replyRef }),
    );
    bobMember.store.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: 'Risposta in gruppo' }),
    );
    bobMember.store.dispatch(invioMessaggioGruppoRichiesto(groupId));

    // Then: rispostaInCorso azzerata e messaggio locale conserva rispostaA
    const bobGroup = bobMember.store.getState().gruppi.perGruppo[groupId];
    expect(bobGroup.rispostaInCorso).toBeUndefined();
    expect(bobGroup.bozza).toBe('');
    expect(bobGroup.messaggi[1].rispostaA).toEqual(replyRef);

    // When: Alice riceve la reply dal vivo
    const [, replyCipher] = vi.mocked(bobMember.relay.inviaMessaggioGruppo).mock
      .calls[0];
    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        body: replyCipher,
      }),
    );
    await flushAsync();

    const aliceReply =
      aliceMember.store.getState().gruppi.perGruppo[groupId].messaggi[1];
    expect(aliceReply).toMatchObject({
      id: bobGroup.messaggi[1].id,
      mittenteId: bob.tacitusId,
      direzione: 'ricevuto',
      testo: 'Risposta in gruppo',
      rispostaA: replyRef,
    });
    expect(aliceMember.notifications).toEqual([groupId]);

    // When: reply ricevuta durante drainingOfflineQueue (prima di codaDrenata) -> nessuna notifica
    aliceMember.notifications.length = 0;
    aliceMember.store.dispatch(relayConnesso());
    // Simula statoGruppoRicevuto post-join per sbloccare pendingReconnectSync restando in drainingOfflineQueue
    aliceMember.store.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'RisposteGruppo',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    memorizzaIdentitaLocale(bob);
    bobMember.store.dispatch(
      rispostaGruppoImpostata({ groupId, rispostaA: replyRef }),
    );
    bobMember.store.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: 'Reply accodata' }),
    );
    vi.mocked(bobMember.relay.inviaMessaggioGruppo).mockReturnValue(
      'grp-reply-2',
    );
    bobMember.store.dispatch(invioMessaggioGruppoRichiesto(groupId));
    const [, queuedReplyCipher] = vi.mocked(
      bobMember.relay.inviaMessaggioGruppo,
    ).mock.calls[1];
    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        body: queuedReplyCipher,
      }),
    );
    await flushAsync();
    expect(aliceMember.notifications).toEqual([]);
    aliceMember.store.dispatch(codaDrenata());

    // When: errore relay su reply di gruppo -> rollback messaggio e ripristino bozza + rispostaInCorso
    memorizzaIdentitaLocale(bob);
    bobMember.store.dispatch(
      erroreMessaggioGruppoRelayRicevuto({
        richiesta: 'grp-reply-2',
        codice: 'offline_queue_full',
      }),
    );
    const bobAfterRollback =
      bobMember.store.getState().gruppi.perGruppo[groupId];
    expect(bobAfterRollback.messaggi).toHaveLength(2);
    expect(bobAfterRollback.bozza).toBe('Reply accodata');
    expect(bobAfterRollback.rispostaInCorso).toEqual(replyRef);

    aliceMember.sessioniGruppo.eliminaTutti();
    bobMember.sessioniGruppo.eliminaTutti();
  });

  it('invia/riceve chat.reaction nei gruppi, ignora target mancante persistendo stato crittografico e fa rollback su errore relay', async () => {
    // Given
    const { groupId, aliceMember, bobMember } = await establishGroupPair();
    vi.mocked(aliceMember.relay.inviaMessaggioGruppo).mockReturnValue(
      'grp-msg-1',
    );
    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: 'Messaggio target' }),
    );
    aliceMember.store.dispatch(invioMessaggioGruppoRichiesto(groupId));
    const targetId =
      aliceMember.store.getState().gruppi.perGruppo[groupId].messaggi[0].id;
    const [, msgCipher] = vi.mocked(aliceMember.relay.inviaMessaggioGruppo).mock
      .calls[0];
    memorizzaIdentitaLocale(bob);
    bobMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        body: msgCipher,
      }),
    );
    await flushAsync();
    aliceMember.notifications.length = 0;

    // When: Bob reagisce con '🎉'
    vi.mocked(bobMember.relay.inviaMessaggioGruppo).mockReturnValue(
      'grp-react-1',
    );
    bobMember.store.dispatch(
      reazioneGruppoRichiesta({
        groupId,
        targetMessageId: targetId,
        emoji: '🎉',
      }),
    );
    expect(
      bobMember.store.getState().gruppi.perGruppo[groupId].messaggi[0].reazioni,
    ).toEqual({ [bob.tacitusId]: '🎉' });

    const [, reactAddCipher] = vi.mocked(bobMember.relay.inviaMessaggioGruppo)
      .mock.calls[0];
    memorizzaIdentitaLocale(alice);
    const unreadBefore =
      aliceMember.store.getState().gruppi.perGruppo[groupId].nonLetti;
    aliceMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        body: reactAddCipher,
      }),
    );
    await flushAsync();

    // Then
    const aliceGroup = aliceMember.store.getState().gruppi.perGruppo[groupId];
    expect(aliceGroup.messaggi[0].reazioni).toEqual({ [bob.tacitusId]: '🎉' });
    expect(aliceGroup.nonLetti).toBe(unreadBefore + 1);
    expect(aliceGroup.reazioniNonLette).toEqual([targetId]);
    expect(aliceMember.notifications).toEqual([groupId]);

    // When: Bob rimuove reazione (emoji: null)
    aliceMember.notifications.length = 0;
    memorizzaIdentitaLocale(bob);
    bobMember.store.dispatch(messaggioGruppoConfermatoRelay('grp-react-1'));
    vi.mocked(bobMember.relay.inviaMessaggioGruppo).mockReturnValue(
      'grp-react-2',
    );
    bobMember.store.dispatch(
      reazioneGruppoRichiesta({
        groupId,
        targetMessageId: targetId,
        emoji: null,
      }),
    );
    const [, reactRemoveCipher] = vi.mocked(
      bobMember.relay.inviaMessaggioGruppo,
    ).mock.calls[1];
    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        body: reactRemoveCipher,
      }),
    );
    await flushAsync();

    expect(
      aliceMember.store.getState().gruppi.perGruppo[groupId].messaggi[0]
        .reazioni,
    ).toBeUndefined();
    expect(
      aliceMember.store.getState().gruppi.perGruppo[groupId].nonLetti,
    ).toBe(unreadBefore + 1);
    expect(aliceMember.notifications).toEqual([]);

    // When: reazione su targetMessageId sconosciuto (Review Focus #2)
    const cryptoBeforeUnknown = aliceMember.getCryptoUpdates();
    memorizzaIdentitaLocale(bob);
    const unknownReactCipher = bobMember.sessioniGruppo.cifraContenuto(
      groupId,
      JSON.stringify({
        type: 'chat.reaction',
        targetMessageId: 'legacy-missing',
        emoji: '😮',
      }),
      Date.now(),
    );
    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        body: unknownReactCipher,
      }),
    );
    await flushAsync();

    expect(aliceMember.store.getState().feedback.errore).toBeUndefined();
    expect(aliceMember.notifications).toEqual([]);
    expect(
      aliceMember.store.getState().gruppi.perGruppo[groupId].nonLetti,
    ).toBe(unreadBefore + 1);
    expect(aliceMember.getCryptoUpdates()).toBeGreaterThan(cryptoBeforeUnknown);

    // When: errore relay su reazione inviata -> rollback allo stato precedente
    memorizzaIdentitaLocale(bob);
    bobMember.store.dispatch(messaggioGruppoConfermatoRelay('grp-react-2'));
    vi.mocked(bobMember.relay.inviaMessaggioGruppo).mockReturnValue(
      'grp-react-3',
    );
    bobMember.store.dispatch(
      reazioneGruppoRichiesta({
        groupId,
        targetMessageId: targetId,
        emoji: '❤️',
      }),
    );
    bobMember.store.dispatch(
      erroreMessaggioGruppoRelayRicevuto({
        richiesta: 'grp-react-3',
        codice: 'offline_queue_full',
      }),
    );
    expect(
      bobMember.store.getState().gruppi.perGruppo[groupId].messaggi[0].reazioni,
    ).toBeUndefined();

    // When: Bob invia un proprio messaggio nel gruppo e poi ci mette una reazione ->
    // per Alice quel messaggio ha direzione 'ricevuto', quindi niente notifica, cuore o nonLetti
    memorizzaIdentitaLocale(bob);
    vi.mocked(bobMember.relay.inviaMessaggioGruppo).mockReturnValue(
      'grp-bob-msg',
    );
    bobMember.store.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: 'Messaggio di Bob' }),
    );
    bobMember.store.dispatch(invioMessaggioGruppoRichiesto(groupId));
    const bobGroupMsgId =
      bobMember.store.getState().gruppi.perGruppo[groupId].messaggi[1].id;
    const bobGroupMsgCall = vi
      .mocked(bobMember.relay.inviaMessaggioGruppo)
      .mock.calls.at(-1)!;
    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        body: bobGroupMsgCall[1],
      }),
    );
    await flushAsync();
    aliceMember.notifications.length = 0;
    const unreadBeforePeerGroupReact =
      aliceMember.store.getState().gruppi.perGruppo[groupId].nonLetti;
    const unreadReactionsBeforePeerGroupReact =
      aliceMember.store.getState().gruppi.perGruppo[groupId].reazioniNonLette;

    memorizzaIdentitaLocale(bob);
    bobMember.store.dispatch(messaggioGruppoConfermatoRelay('grp-bob-msg'));
    vi.mocked(bobMember.relay.inviaMessaggioGruppo).mockReturnValue(
      'grp-bob-self-react',
    );
    bobMember.store.dispatch(
      reazioneGruppoRichiesta({
        groupId,
        targetMessageId: bobGroupMsgId,
        emoji: '👏',
      }),
    );
    const bobGroupSelfReactCall = vi
      .mocked(bobMember.relay.inviaMessaggioGruppo)
      .mock.calls.at(-1)!;
    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        body: bobGroupSelfReactCall[1],
      }),
    );
    await flushAsync();

    // Then: la reazione sul messaggio altrui viene applicata silenziosamente
    const aliceAfterPeerGroupReact =
      aliceMember.store.getState().gruppi.perGruppo[groupId];
    expect(aliceAfterPeerGroupReact.messaggi[1].reazioni).toEqual({
      [bob.tacitusId]: '👏',
    });
    expect(aliceAfterPeerGroupReact.nonLetti).toBe(unreadBeforePeerGroupReact);
    expect(aliceAfterPeerGroupReact.reazioniNonLette).toEqual(
      unreadReactionsBeforePeerGroupReact,
    );
    expect(aliceMember.notifications).toEqual([]);

    aliceMember.sessioniGruppo.eliminaTutti();
    bobMember.sessioniGruppo.eliminaTutti();
  });

  it('invia/riceve chat.pin cifrato nei gruppi, ignora target mancante, fa rollback su errore relay e drena gruppo.pin da outbox', async () => {
    // Given: coppia gruppo reale con un messaggio già scambiato
    const { groupId, aliceMember, bobMember } = await establishGroupPair();
    vi.mocked(aliceMember.relay.inviaMessaggioGruppo).mockReturnValue(
      'grp-pin-msg-1',
    );
    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: 'Avviso di gruppo' }),
    );
    aliceMember.store.dispatch(invioMessaggioGruppoRichiesto(groupId));
    const targetId =
      aliceMember.store.getState().gruppi.perGruppo[groupId].messaggi[0].id;
    const [, msgCipher] = vi.mocked(aliceMember.relay.inviaMessaggioGruppo).mock
      .calls[0];
    memorizzaIdentitaLocale(bob);
    bobMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        body: msgCipher,
      }),
    );
    await flushAsync();

    // When: Bob fissa il messaggio nel gruppo
    vi.mocked(bobMember.relay.inviaMessaggioGruppo).mockReturnValue(
      'grp-pin-1',
    );
    bobMember.store.dispatch(
      messaggioGruppoFissatoRichiesto({
        groupId,
        targetMessageId: targetId,
        fissato: true,
      }),
    );
    expect(
      bobMember.store.getState().gruppi.perGruppo[groupId].messaggiFissati,
    ).toHaveLength(1);
    const [, pinCipher] = vi.mocked(bobMember.relay.inviaMessaggioGruppo).mock
      .calls[0];

    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        body: pinCipher,
      }),
    );
    await flushAsync();

    // Then: Alice applica il pin del gruppo
    expect(
      aliceMember.store.getState().gruppi.perGruppo[groupId].messaggiFissati,
    ).toHaveLength(1);
    expect(
      aliceMember.store.getState().gruppi.perGruppo[groupId]
        .messaggiFissati?.[0],
    ).toMatchObject({ messageId: targetId, fissatoDa: bob.tacitusId });

    // When: arriva chat.pin per un target sconosciuto -> ignorato avanzando comunque la SenderKey
    const cryptoBefore = aliceMember.getCryptoUpdates();
    memorizzaIdentitaLocale(bob);
    bobMember.store.dispatch(messaggioGruppoConfermatoRelay('grp-pin-1'));
    const unknownPinCipher = bobMember.sessioniGruppo.cifraContenuto(
      groupId,
      JSON.stringify({
        type: 'chat.pin',
        targetMessageId: 'missing-group-msg',
        pinned: true,
        pinnedAt: Date.now(),
      }),
      Date.now(),
    );
    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        body: unknownPinCipher,
      }),
    );
    await flushAsync();
    expect(
      aliceMember.store.getState().gruppi.perGruppo[groupId].messaggiFissati,
    ).toHaveLength(1);
    expect(aliceMember.getCryptoUpdates()).toBeGreaterThan(cryptoBefore);

    // When: Bob tenta di rimuovere dai fissati e il relay rifiuta -> rollback ripristina il pin
    memorizzaIdentitaLocale(bob);
    const prevPin =
      bobMember.store.getState().gruppi.perGruppo[groupId].messaggiFissati![0];
    vi.mocked(bobMember.relay.inviaMessaggioGruppo).mockReturnValue(
      'grp-unpin-fail',
    );
    bobMember.store.dispatch(
      messaggioGruppoFissatoRichiesto({
        groupId,
        targetMessageId: targetId,
        fissato: false,
      }),
    );
    expect(
      bobMember.store.getState().gruppi.perGruppo[groupId].messaggiFissati,
    ).toEqual([]);
    bobMember.store.dispatch(
      erroreMessaggioGruppoRelayRicevuto({
        richiesta: 'grp-unpin-fail',
        codice: 'server_unavailable',
      }),
    );
    expect(
      bobMember.store.getState().gruppi.perGruppo[groupId].messaggiFissati,
    ).toEqual([prevPin]);

    aliceMember.sessioniGruppo.eliminaTutti();
    bobMember.sessioniGruppo.eliminaTutti();
  });

  it('instrada group.album.* dal vivo e ignora frame quando abilitate è false avanzando comunque SenderKey', async () => {
    // Given: coppia gruppo reale con listener album registrato su Bob e ricezione foto disabilitata
    const { groupId, aliceMember, bobMember } = await establishGroupPair();
    registerAlbumGruppoListeners(
      bobMember.startListening,
      bobMember.store,
      bobMember.sessioniGruppo,
      () => bobMember.relay,
    );
    bobMember.store.dispatch(ricezioneFotoCambiata(false));

    const albumId = crypto.randomUUID();
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 18, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
      0x38, 0x4c, 5, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0,
    ]);
    const startCipher = aliceMember.sessioniGruppo.cifraContenuto(
      groupId,
      serializeContenutoMessaggio({
        type: 'group.album.start',
        id: albumId,
        sizes: [webp.length],
      }),
      Date.now(),
    );
    const chunkCipher = aliceMember.sessioniGruppo.cifraContenuto(
      groupId,
      serializeContenutoMessaggio({
        type: 'group.album.chunk',
        id: albumId,
        index: 0,
        offset: 0,
        data: toBase64Url(webp),
      }),
      Date.now(),
    );

    // When: Bob riceve i frame album con preferenza foto disabilitata e poi un messaggio testuale normale
    const cryptoBefore = bobMember.getCryptoUpdates();
    memorizzaIdentitaLocale(bob);
    bobMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        body: startCipher,
      }),
    );
    bobMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        body: chunkCipher,
      }),
    );
    await flushAsync();

    // Then: nessun errore, nessun album in cronologia, stato crittografico avanzato
    expect(bobMember.store.getState().feedback.errore).toBeUndefined();
    expect(
      bobMember.store.getState().gruppi.perGruppo[groupId].messaggi,
    ).toEqual([]);
    expect(bobMember.notifications).toEqual([]);
    expect(bobMember.getCryptoUpdates()).toBeGreaterThanOrEqual(
      cryptoBefore + 2,
    );

    // And: il messaggio testuale successivo decifra normalmente sulla SenderKey avanzata
    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: 'Dopo album ignorato' }),
    );
    aliceMember.store.dispatch(invioMessaggioGruppoRichiesto(groupId));
    const [, afterCipher] = vi.mocked(aliceMember.relay.inviaMessaggioGruppo)
      .mock.calls[0];
    memorizzaIdentitaLocale(bob);
    bobMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        body: afterCipher,
      }),
    );
    await flushAsync();

    expect(
      bobMember.store
        .getState()
        .gruppi.perGruppo[groupId].messaggi.map(m => m.testo),
    ).toEqual(['Dopo album ignorato']);

    aliceMember.sessioniGruppo.eliminaTutti();
    bobMember.sessioniGruppo.eliminaTutti();
  });

  it('accoda messaggi gruppo in outbox quando offline/non pronto e li drena all’attivazione, e classifica i messaggi di gruppo da dispositivi gemelli come inviati', async () => {
    // Given: nodi Alice Alpha (dev_a1), Alice Beta (dev_a2) e Bob (dev_b1)
    const aliceAlpha = { ...alice, deviceId: 'dev_a1', label: 'Laptop' };
    const aliceBeta = { ...alice, deviceId: 'dev_a2', label: 'Telefono' };
    const bobNodeId = { ...bob, deviceId: 'dev_b1', label: 'Desktop' };

    const setupMultiGroupNode = (id: LocalIdentity, relay: RelayCommands) => {
      memorizzaIdentitaLocale(id);
      const middleware = createListenerMiddleware();
      const notifications: GroupId[] = [];
      middleware.startListening({
        actionCreator: notificaGruppoRichiesta,
        effect: ({ payload }) => {
          notifications.push(payload);
        },
      });
      const sessioniGruppo = createSessioniGruppo(
        (groupId, toId, kind, body, toDeviceId) =>
          relay.inviaPairwiseGruppo(groupId, toId, kind, body, toDeviceId),
      );
      registerGruppiListeners(
        middleware.startListening as StartListening,
        sessioniGruppo,
        () => relay,
      );
      const store = configureStore({
        reducer: {
          album: albumReducer,
          connessioneRelay: connessioneRelayReducer,
          dispositivi: dispositiviReducer,
          feedback: feedbackReducer,
          gruppi: gruppiReducer,
          identitaLocale: identitaLocaleReducer,
          notifiche: notificheReducer,
          outbox: outboxReducer,
          relazioni: relazioniReducer,
        },
        middleware: getDefault => getDefault().prepend(middleware.middleware),
      });
      store.dispatch(
        identitaLocaleDisponibile({
          nickname: id.nickname,
          tacitusId: id.tacitusId,
        }),
      );
      store.dispatch(dispositivoLocaleImpostato(id.deviceId ?? ''));
      return { store, relay, sessioniGruppo, notifications };
    };

    const groupId = parseGroupId(generateGroupId());
    const alphaRelay = createMockRelay();
    const betaRelay = createMockRelay();
    const bobRelay = createMockRelay();
    const alphaNode = setupMultiGroupNode(aliceAlpha, alphaRelay);
    const betaNode = setupMultiGroupNode(aliceBeta, betaRelay);
    const bobNode = setupMultiGroupNode(bobNodeId, bobRelay);

    const makeCert = async (target: TacitusId) =>
      toBase64Url(
        await sign(
          alice,
          groupMemberPayload(
            groupId,
            alice.tacitusId,
            target,
            1n,
            'MultiGroup',
          ),
        ),
      );
    const aliceCert = await makeCert(alice.tacitusId);
    const bobCert = await makeCert(bob.tacitusId);

    const seedGroupState = (
      node: ReturnType<typeof setupMultiGroupNode>,
      cert: string,
    ) => {
      node.store.dispatch(
        gruppoCreato({
          groupId,
          nome: 'MultiGroup',
          creatoreId: alice.tacitusId,
          stato: 'attivo',
          epocaCorrente: 1,
          certificatoMembro: {
            creatoreNickname: alice.nickname,
            creatoreIdentityNickname: alice.nickname,
            creatorePublicKey: toBase64Url(alice.publicKey),
            epoca: 1,
            firma: cert,
          },
          membri: {
            [alice.tacitusId]: {
              tacitusId: alice.tacitusId,
              nickname: alice.nickname,
              epoca: 1,
            },
            [bob.tacitusId]: {
              tacitusId: bob.tacitusId,
              nickname: bob.nickname,
              epoca: 1,
            },
          },
          invitatiInAttesa: {},
          revoche: {},
          messaggi: [],
          nonLetti: 0,
          bozza: '',
        }),
      );
    };

    seedGroupState(alphaNode, aliceCert);
    seedGroupState(betaNode, aliceCert);
    seedGroupState(bobNode, bobCert);

    // When: Alpha invia un messaggio gruppo mentre offline e senza SenderKey pronta -> 0ms outbox
    memorizzaIdentitaLocale(aliceAlpha);
    alphaNode.store.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: 'Gruppo offline' }),
    );
    alphaNode.store.dispatch(invioMessaggioGruppoRichiesto(groupId));

    expect(alphaNode.store.getState().outbox.items).toHaveLength(1);
    expect(
      alphaNode.store
        .getState()
        .gruppi.perGruppo[groupId].messaggi.map(m => m.testo),
    ).toEqual(['Gruppo offline']);
    expect(alphaNode.store.getState().gruppi.perGruppo[groupId].bozza).toBe('');
    expect(alphaRelay.inviaMessaggioGruppo).not.toHaveBeenCalled();

    // When: Alpha, Beta e Bob vanno online e negoziano pairwise + sibling SenderKey
    const statePayload = {
      groupId,
      nome: 'MultiGroup',
      creatoreId: alice.tacitusId,
      epoch: 1,
      membri: [
        {
          tacitusId: alice.tacitusId,
          nickname: alice.nickname,
          epoca: 1,
          deviceIds: ['dev_a1', 'dev_a2'],
        },
        {
          tacitusId: bob.tacitusId,
          nickname: bob.nickname,
          epoca: 1,
          deviceIds: ['dev_b1'],
        },
      ],
      invitati: [],
      revoche: [],
    };
    const pumpAllPairwise = async () => {
      const entries = [
        {
          node: alphaNode,
          id: aliceAlpha,
          mock: alphaRelay.inviaPairwiseGruppo,
        },
        { node: betaNode, id: aliceBeta, mock: betaRelay.inviaPairwiseGruppo },
        { node: bobNode, id: bobNodeId, mock: bobRelay.inviaPairwiseGruppo },
      ];
      for (let round = 0; round < 12; round += 1) {
        await flushAsync();
        let progressed = false;
        for (const sender of entries) {
          const calls = vi.mocked(sender.mock).mock.calls.splice(0);
          for (const [gId, toId, kind, body, toDeviceId] of calls) {
            progressed = true;
            const target = entries.find(
              e =>
                e.id.tacitusId === toId &&
                (toDeviceId === undefined || e.id.deviceId === toDeviceId),
            );
            if (!target) continue;
            memorizzaIdentitaLocale(target.id);
            target.node.store.dispatch(
              pairwiseGruppoRicevuto({
                groupId: gId,
                fromId: sender.id.tacitusId,
                fromDeviceId: sender.id.deviceId,
                kind,
                body,
              }),
            );
            await flushAsync();
          }
        }
        await flushAsync();
        if (!progressed) break;
      }
    };

    vi.mocked(alphaRelay.inviaMessaggioGruppo).mockReturnValue('req-grp-flush');
    memorizzaIdentitaLocale(aliceAlpha);
    alphaNode.store.dispatch(relayConnesso());
    memorizzaIdentitaLocale(aliceBeta);
    betaNode.store.dispatch(relayConnesso());
    memorizzaIdentitaLocale(bobNodeId);
    bobNode.store.dispatch(relayConnesso());
    memorizzaIdentitaLocale(aliceAlpha);
    alphaNode.store.dispatch(statoGruppoRicevuto(statePayload));
    await flushAsync();
    memorizzaIdentitaLocale(aliceBeta);
    betaNode.store.dispatch(statoGruppoRicevuto(statePayload));
    await flushAsync();
    memorizzaIdentitaLocale(bobNodeId);
    bobNode.store.dispatch(statoGruppoRicevuto(statePayload));
    await flushAsync();
    await pumpAllPairwise();

    // Then il messaggio resta nella coda di Alpha fino alla conferma
    expect(alphaNode.store.getState().outbox.items).toHaveLength(1);
    alphaNode.store.dispatch(messaggioGruppoConfermatoRelay('req-grp-flush'));
    expect(alphaNode.store.getState().outbox.items).toEqual([]);
    expect(alphaRelay.inviaMessaggioGruppo).toHaveBeenCalledTimes(1);

    // When: Alpha invia un messaggio dal vivo dopo la consegna della SenderKey al dispositivo gemello Beta
    vi.mocked(alphaRelay.inviaMessaggioGruppo).mockReturnValue('req-grp-live');
    memorizzaIdentitaLocale(aliceAlpha);
    alphaNode.store.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: 'Live da Alpha' }),
    );
    alphaNode.store.dispatch(invioMessaggioGruppoRichiesto(groupId));
    const [, sentFromAlphaCipher] = vi
      .mocked(alphaRelay.inviaMessaggioGruppo)
      .mock.calls.at(-1)!;

    // When: Beta (stesso tacitusId, diverso deviceId) riceve il messaggio da Alpha -> direzione 'inviato' e nonLetti=0
    memorizzaIdentitaLocale(aliceBeta);
    betaNode.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        fromDeviceId: 'dev_a1',
        body: sentFromAlphaCipher,
      }),
    );
    await flushAsync();

    const betaGroup = betaNode.store.getState().gruppi.perGruppo[groupId];
    expect(betaGroup.messaggi).toHaveLength(1);
    expect(betaGroup.messaggi[0].testo).toBe('Live da Alpha');
    expect(betaGroup.messaggi[0].direzione).toBe('inviato');
    expect(betaGroup.nonLetti).toBe(0);
    expect(betaNode.notifications).toEqual([]);

    alphaNode.sessioniGruppo.eliminaTutti();
    betaNode.sessioniGruppo.eliminaTutti();
    bobNode.sessioniGruppo.eliminaTutti();
  });

  it('non svuota l’outbox di gruppo su relayConnesso durante pendingReconnectSync, attende statoGruppoRicevuto e ri-accoda su errore dal vivo', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const relay = createMockRelay();
    vi.mocked(relay.inviaMessaggioGruppo).mockReturnValue('req-grp-ok');
    const middleware = createListenerMiddleware();
    const aliceDev = { ...alice, deviceId: 'dev_a1', label: 'A1' };
    const sessioniGruppo = createSessioniGruppo(
      (gId, toId, kind, body, toDeviceId) =>
        relay.inviaPairwiseGruppo(gId, toId, kind, body, toDeviceId),
    );
    memorizzaIdentitaLocale(aliceDev);
    registerGruppiListeners(
      middleware.startListening as StartListening,
      sessioniGruppo,
      () => relay,
    );
    const store = configureStore({
      reducer: {
        album: albumReducer,
        connessioneRelay: connessioneRelayReducer,
        dispositivi: dispositiviReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        notifiche: notificheReducer,
        outbox: outboxReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefault => getDefault().prepend(middleware.middleware),
    });
    const certSig = toBase64Url(
      await sign(
        aliceDev,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          alice.tacitusId,
          1n,
          'OutboxGroup',
        ),
      ),
    );
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: aliceDev.nickname,
        tacitusId: aliceDev.tacitusId,
      }),
    );
    store.dispatch(dispositivoLocaleImpostato('dev_a1'));
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'OutboxGroup',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatoreIdentityNickname: alice.nickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: certSig,
        },
        membri: {
          [alice.tacitusId]: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
          [bob.tacitusId]: {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch(prontezzaGruppoCambiata({ groupId, pronto: true }));
    vi.spyOn(sessioniGruppo, 'pronto').mockReturnValue(true);
    vi.spyOn(sessioniGruppo, 'sincronizzaMembri').mockReturnValue(true);
    const encryptSpy = vi
      .spyOn(sessioniGruppo, 'cifraMessaggio')
      .mockReturnValue('cipher-outbox-msg');
    vi.spyOn(sessioniGruppo, 'cifraContenuto').mockReturnValue(
      'cipher-outbox-content',
    );
    store.dispatch(
      outboxAccodata({
        id: 'queued-grp-1',
        kind: 'gruppo.messaggio',
        groupId,
        testo: 'messaggio accodato',
        creatoIl: 1_000,
      }),
    );

    // When: scatta relayConnesso -> entra in pendingReconnectSync senza drenare outbox
    store.dispatch(relayConnesso());
    await flushAsync();

    // Then: outbox ancora pendente prima di statoGruppoRicevuto
    expect(relay.inviaMessaggioGruppo).not.toHaveBeenCalled();
    expect(store.getState().outbox.items).toHaveLength(1);

    // When: arriva statoGruppoRicevuto -> drena l'outbox dopo group.join/sync
    store.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'OutboxGroup',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    await flushAsync();

    // Then il relay conferma il messaggio e la coda si svuota
    expect(relay.inviaMessaggioGruppo).toHaveBeenCalledTimes(1);
    expect(store.getState().outbox.items).toHaveLength(1);
    store.dispatch(messaggioGruppoConfermatoRelay('req-grp-ok'));
    expect(store.getState().outbox.items).toEqual([]);

    // When: invio dal vivo fallisce dentro cifraContenuto dopo l'inserimento ottimistico
    encryptSpy.mockImplementationOnce(() => {
      throw new Error('chiave non pronta');
    });
    store.dispatch(
      bozzaGruppoAggiornata({ groupId, bozza: 'fallback outbox live' }),
    );
    store.dispatch(invioMessaggioGruppoRichiesto(groupId));

    // And: condivisione contatto di gruppo fallisce durante inviaMessaggioGruppo
    vi.mocked(relay.inviaMessaggioGruppo).mockImplementationOnce(() => {
      throw new Error('rete assente');
    });
    store.dispatch(
      invioContattoCondivisoGruppoRichiesto({
        groupId,
        contatto: {
          tacitusId: bob.tacitusId,
          nickname: bob.nickname,
        },
      }),
    );

    // Then: entrambi vengono ri-accodati in outbox invece di restare messaggi fantasma
    expect(store.getState().outbox.items).toHaveLength(2);
    expect(
      store
        .getState()
        .gruppi.perGruppo[groupId].messaggi.slice(-2)
        .map(m => m.testo || m.contattoCondiviso?.nickname),
    ).toEqual(['fallback outbox live', bob.nickname]);
    sessioniGruppo.eliminaTutti();
  });

  it('rifiuta frame proprio con fromDeviceId mancante o legacy, mantiene pronto=false con soli gemelli e recupera su ChiaveRicezioneGruppoAssenteError anche a prontaPairwise=true', async () => {
    // Given: nodo locale con un dispositivo gemello noto offline
    const groupId = parseGroupId(generateGroupId());
    const relay = createMockRelay();
    const aliceDev = { ...alice, deviceId: 'dev_a1', label: 'Laptop' };
    const middleware = createListenerMiddleware();
    const sessioniGruppo = createSessioniGruppo(
      (gId, toId, kind, body, toDeviceId) =>
        relay.inviaPairwiseGruppo(gId, toId, kind, body, toDeviceId),
    );
    memorizzaIdentitaLocale(aliceDev);
    registerGruppiListeners(
      middleware.startListening as StartListening,
      sessioniGruppo,
      () => relay,
    );
    const store = configureStore({
      reducer: {
        album: albumReducer,
        connessioneRelay: connessioneRelayReducer,
        dispositivi: dispositiviReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        notifiche: notificheReducer,
        outbox: outboxReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefault => getDefault().prepend(middleware.middleware),
    });
    const certSig = toBase64Url(
      await sign(
        aliceDev,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          alice.tacitusId,
          1n,
          'RecoveryGroup',
        ),
      ),
    );
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: aliceDev.nickname,
        tacitusId: aliceDev.tacitusId,
      }),
    );
    store.dispatch(dispositivoLocaleImpostato('dev_a1'));
    store.dispatch(
      statoDispositiviAggiornato({
        dispositivi: [
          {
            deviceId: 'dev_a1',
            label: 'Laptop',
            devicePublicKey: toBase64Url(aliceDev.publicKey),
            epoch: 1,
            online: true,
          },
          {
            deviceId: 'dev_a2',
            label: 'Tablet',
            devicePublicKey: toBase64Url(aliceDev.publicKey),
            epoch: 1,
            online: false,
          },
        ],
        revoche: [],
      }),
    );
    store.dispatch(relayConnesso());
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'RecoveryGroup',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatoreIdentityNickname: alice.nickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: certSig,
        },
        membri: {
          [alice.tacitusId]: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    // When: solo il proprio dispositivo gemello è presente in statoGruppoRicevuto (zero peer remoti)
    store.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'RecoveryGroup',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    await flushAsync();

    // Then: pronto resta false ma invia offerta pairwise anche al gemello offline dev_a2
    await vi.waitFor(() => {
      expect(Boolean(store.getState().gruppi.prontiPerGruppo[groupId])).toBe(
        false,
      );
      expect(
        vi
          .mocked(relay.inviaPairwiseGruppo)
          .mock.calls.some(
            ([, toId, kind, , toDev]) =>
              toId === alice.tacitusId &&
              toDev === 'dev_a2' &&
              kind === 'handshake',
          ),
      ).toBe(true);
    });

    // When: arriva pairwise/messaggio con fromId === ownId e fromDeviceId mancante o 'legacy'
    vi.mocked(relay.inviaPairwiseGruppo).mockClear();
    const riceviSpy = vi.spyOn(sessioniGruppo, 'riceviPairwise');
    const decifraSpy = vi.spyOn(sessioniGruppo, 'decifraMessaggio');
    store.dispatch(
      pairwiseGruppoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        kind: 'handshake',
        body: '{}',
      }),
    );
    store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        fromDeviceId: 'legacy',
        body: '{}',
      }),
    );
    await flushAsync();

    // Then: ignorati da isActiveVerifiedPeer senza errori né riparazioni
    expect(riceviSpy).not.toHaveBeenCalled();
    expect(decifraSpy).not.toHaveBeenCalled();
    expect(store.getState().feedback.errore).toBeUndefined();

    // When: Bob entra online ed esiste una sessione con prontaPairwise === true ma manca receiverKey
    store.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'RecoveryGroup',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    vi.spyOn(sessioniGruppo, 'prontaPairwise').mockReturnValue(true);
    const repairSpy = vi
      .spyOn(sessioniGruppo, 'riparaPairwise')
      .mockReturnValue(true);
    decifraSpy.mockImplementation(() => {
      throw new ChiaveRicezioneGruppoAssenteError();
    });

    store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        body: 'cipher-missing-sender-key',
      }),
    );
    store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: bob.tacitusId,
        body: 'cipher-missing-sender-key-2',
      }),
    );
    await flushAsync();

    // Then: riparaPairwise(..., force=true) viene invocato 1 sola volta (rate-limited) anche con prontaPairwise === true
    expect(repairSpy).toHaveBeenCalledTimes(1);
    expect(repairSpy).toHaveBeenCalledWith(
      aliceDev,
      groupId,
      bob.tacitusId,
      undefined,
      true,
    );
    sessioniGruppo.eliminaTutti();
  });

  it('annulla il messaggio ottimistico di gruppo e ripristina la bozza se !canSend e state.outbox è assente', async () => {
    // Given: store privo di outbox con gruppo attivo ma relay disconnesso (canSend = false)
    const groupId = parseGroupId(generateGroupId());
    const aliceCert = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          alice.tacitusId,
          1n,
          'GruppoRollback',
        ),
      ),
    );
    memorizzaIdentitaLocale(alice);
    const middleware = createListenerMiddleware();
    const relay = createMockRelay();
    const sessioniGruppo = createSessioniGruppo((gid, toId, kind, body) =>
      relay.inviaPairwiseGruppo(gid, toId, kind, body),
    );
    registerGruppiListeners(
      middleware.startListening as StartListening,
      sessioniGruppo,
      () => relay,
    );
    const store = configureStore({
      reducer: {
        connessioneRelay: connessioneRelayReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefault => getDefault().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: alice.nickname,
        tacitusId: alice.tacitusId,
      }),
    );
    store.dispatch(relayDisconnesso());
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'GruppoRollback',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: aliceCert,
        },
        membri: {
          [alice.tacitusId]: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: 'messaggio gruppo non inviabile',
        nonLetti: 0,
      }),
    );

    // When: richiede l'invio del messaggio mentre il relay è offline e state.outbox è undefined
    store.dispatch(invioMessaggioGruppoRichiesto(groupId));

    // Then: il messaggio ottimistico viene rimosso e la bozza ripristinata senza toast spurio
    expect(store.getState().gruppi.perGruppo[groupId].messaggi).toEqual([]);
    expect(store.getState().gruppi.perGruppo[groupId].bozza).toBe(
      'messaggio gruppo non inviabile',
    );
    expect(store.getState().feedback.errore).toBeUndefined();
    expect(relay.inviaMessaggioGruppo).not.toHaveBeenCalled();
    sessioniGruppo.eliminaTutti();
  });

  it('invia/riceve chat.voice cifrato nei gruppi, notifica, fa rollback su errore relay e drena gruppo.vocale da outbox', async () => {
    // Given: coppia gruppo reale pronta con Sender Key tra Alice e Bob
    const vocale = {
      blobId: 'voice_grp_blob_0123456789abcdef',
      key: 'A'.repeat(43),
      iv: 'B'.repeat(16),
      sha256: 'C'.repeat(43),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 6_100,
      sizeBytes: 12_345,
      waveform: [20, 50, 85, 70, 35, 15],
    };
    const { groupId, aliceMember, bobMember } = await establishGroupPair();
    let reqCounter = 0;
    vi.mocked(aliceMember.relay.inviaMessaggioGruppo).mockImplementation(() => {
      reqCounter += 1;
      return `grp-voice-req-${reqCounter}`;
    });

    // When: Alice invia un messaggio vocale nel gruppo
    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(
      messaggioVocaleGruppoRichiesto({ groupId, vocale }),
    );
    await flushAsync();

    // Then: messaggio ottimistico salvato e frame cifrato chat.voice trasmesso
    const aliceMsgs =
      aliceMember.store.getState().gruppi.perGruppo[groupId].messaggi;
    expect(aliceMsgs).toHaveLength(1);
    expect(aliceMsgs[0]).toMatchObject({
      direzione: 'inviato',
      mittenteId: alice.tacitusId,
      testo: '',
      vocale,
    });
    expect(aliceMember.relay.inviaMessaggioGruppo).toHaveBeenCalledTimes(1);

    // When: Bob riceve il frame cifrato del gruppo
    const [, firstGroupVoiceCipher] = vi.mocked(
      aliceMember.relay.inviaMessaggioGruppo,
    ).mock.calls[0];
    memorizzaIdentitaLocale(bob);
    bobMember.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        body: firstGroupVoiceCipher,
      }),
    );
    await flushAsync();

    // Then: Bob riceve il vocale nel gruppo e scatta la notifica di gruppo
    const bobMsgs =
      bobMember.store.getState().gruppi.perGruppo[groupId].messaggi;
    expect(bobMsgs).toHaveLength(1);
    expect(bobMsgs[0]).toMatchObject({
      id: aliceMsgs[0].id,
      mittenteId: alice.tacitusId,
      mittenteNickname: alice.nickname,
      direzione: 'ricevuto',
      testo: '',
      vocale,
    });
    expect(bobMember.notifications).toEqual([groupId]);

    // When: il relay rifiuta un secondo invio vocale di gruppo -> rollback ottimistico
    memorizzaIdentitaLocale(alice);
    aliceMember.store.dispatch(
      messaggioVocaleGruppoRichiesto({ groupId, vocale }),
    );
    expect(
      aliceMember.store.getState().gruppi.perGruppo[groupId].messaggi,
    ).toHaveLength(2);
    aliceMember.store.dispatch(
      erroreMessaggioGruppoRelayRicevuto({
        richiesta: 'grp-voice-req-2',
        codice: 'group_unavailable',
      }),
    );
    // Then: il secondo vocale viene rimosso al rifiuto del relay
    expect(
      aliceMember.store.getState().gruppi.perGruppo[groupId].messaggi,
    ).toHaveLength(1);

    aliceMember.sessioniGruppo.eliminaTutti();
    bobMember.sessioniGruppo.eliminaTutti();

    // Given: store di gruppo con outbox abilitato temporaneamente disconnesso
    const outboxGroupId = parseGroupId(generateGroupId());
    const outboxRelay = createMockRelay();
    vi.mocked(outboxRelay.inviaMessaggioGruppo).mockReturnValue('voice-ack');
    const outboxMw = createListenerMiddleware();
    const outboxSessions = createSessioniGruppo(
      (gId, toId, kind, body, toDeviceId) =>
        outboxRelay.inviaPairwiseGruppo(gId, toId, kind, body, toDeviceId),
    );
    vi.spyOn(outboxSessions, 'pronto').mockReturnValue(true);
    vi.spyOn(outboxSessions, 'sincronizzaMembri').mockReturnValue(true);
    const encryptContentSpy = vi
      .spyOn(outboxSessions, 'cifraContenuto')
      .mockReturnValue('cipher-group-voice-outbox');
    memorizzaIdentitaLocale(alice);
    registerGruppiListeners(
      outboxMw.startListening as StartListening,
      outboxSessions,
      () => outboxRelay,
    );
    const outboxStore = configureStore({
      reducer: {
        album: albumReducer,
        connessioneRelay: connessioneRelayReducer,
        dispositivi: dispositiviReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        notifiche: notificheReducer,
        outbox: outboxReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefault => getDefault().prepend(outboxMw.middleware),
    });
    const certSig = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          outboxGroupId,
          alice.tacitusId,
          alice.tacitusId,
          1n,
          'VoiceOutboxGroup',
        ),
      ),
    );
    outboxStore.dispatch(
      identitaLocaleDisponibile({
        nickname: alice.nickname,
        tacitusId: alice.tacitusId,
      }),
    );
    outboxStore.dispatch(relayDisconnesso());
    outboxStore.dispatch(
      gruppoCreato({
        groupId: outboxGroupId,
        nome: 'VoiceOutboxGroup',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatoreIdentityNickname: alice.nickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: certSig,
        },
        membri: {
          [alice.tacitusId]: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
          [bob.tacitusId]: {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    // When: invia vocale mentre disconnesso -> accodato in outbox gruppo.vocale
    outboxStore.dispatch(
      messaggioVocaleGruppoRichiesto({ groupId: outboxGroupId, vocale }),
    );
    expect(outboxStore.getState().outbox.items).toEqual([
      expect.objectContaining({
        kind: 'gruppo.vocale',
        groupId: outboxGroupId,
        vocale,
      }),
    ]);
    expect(outboxRelay.inviaMessaggioGruppo).not.toHaveBeenCalled();

    // When: torna online e riceve statoGruppoRicevuto -> drena gruppo.vocale da outbox
    outboxStore.dispatch(relayConnesso());
    outboxStore.dispatch(
      statoGruppoRicevuto({
        groupId: outboxGroupId,
        nome: 'VoiceOutboxGroup',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    await flushAsync();

    // Then
    expect(outboxStore.getState().outbox.items).toHaveLength(1);
    outboxStore.dispatch(messaggioGruppoConfermatoRelay('voice-ack'));
    expect(outboxStore.getState().outbox.items).toEqual([]);
    expect(encryptContentSpy).toHaveBeenCalledTimes(1);
    expect(outboxRelay.inviaMessaggioGruppo).toHaveBeenCalledWith(
      outboxGroupId,
      'cipher-group-voice-outbox',
    );
    outboxSessions.eliminaTutti();
  });

  it('salva previousPinned in outbox gruppo.pin e ripristina lo stato pre-ottimistico su errore relay dopo il drain', async () => {
    // Given: gruppo attivo disconnesso con outbox e due messaggi (uno non fissato, uno già fissato da Bob)
    const outboxRelay = createMockRelay();
    const outboxSessions = createSessioniGruppo((gid, toId, body, toDeviceId) =>
      outboxRelay.inviaPairwiseGruppo(gid, toId, body, toDeviceId),
    );
    vi.spyOn(outboxSessions, 'pronto').mockReturnValue(true);
    vi.spyOn(outboxSessions, 'cifraContenuto').mockReturnValue(
      'cipher-group-pin-outbox',
    );
    const outboxMw = createListenerMiddleware();
    registerGruppiListeners(
      outboxMw.startListening as StartListening,
      outboxSessions,
      () => outboxRelay,
    );
    const outboxStore = configureStore({
      reducer: {
        connessioneRelay: connessioneRelayReducer,
        dispositivi: dispositiviReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        outbox: outboxReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefault => getDefault().prepend(outboxMw.middleware),
    });
    memorizzaIdentitaLocale(alice);
    const outboxGroupId = generateGroupId() as GroupId;
    const certSig = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          outboxGroupId,
          alice.tacitusId,
          alice.tacitusId,
          1n,
          'PinOutboxGroup',
        ),
      ),
    );
    outboxStore.dispatch(
      identitaLocaleDisponibile({
        nickname: alice.nickname,
        tacitusId: alice.tacitusId,
      }),
    );
    outboxStore.dispatch(relayDisconnesso());
    outboxStore.dispatch(
      gruppoCreato({
        groupId: outboxGroupId,
        nome: 'PinOutboxGroup',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatoreIdentityNickname: alice.nickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: certSig,
        },
        membri: {
          [alice.tacitusId]: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
          [bob.tacitusId]: {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [
          {
            id: 'gm-unpinned',
            mittenteId: bob.tacitusId,
            mittenteNickname: bob.nickname,
            direzione: 'ricevuto',
            testo: 'Nuovo messaggio',
            creatoIl: 2_000,
          },
          {
            id: 'gm-pinned',
            mittenteId: bob.tacitusId,
            mittenteNickname: bob.nickname,
            direzione: 'ricevuto',
            testo: 'Già fissato da Bob',
            creatoIl: 2_001,
          },
        ],
        messaggiFissati: [
          {
            messageId: 'gm-pinned',
            fissatoIl: 2_222,
            fissatoDa: bob.tacitusId,
          },
        ],
        bozza: '',
        nonLetti: 0,
      }),
    );

    // When: mentre disconnessa, Alice fissa gm-unpinned e rimuove dai fissati gm-pinned
    outboxStore.dispatch(
      messaggioGruppoFissatoRichiesto({
        groupId: outboxGroupId,
        targetMessageId: 'gm-unpinned',
        fissato: true,
      }),
    );
    outboxStore.dispatch(
      messaggioGruppoFissatoRichiesto({
        groupId: outboxGroupId,
        targetMessageId: 'gm-pinned',
        fissato: false,
      }),
    );

    // Then: outbox conserva previousPinned (null per gm-unpinned, pin originale di Bob per gm-pinned)
    expect(outboxStore.getState().outbox.items).toEqual([
      expect.objectContaining({
        kind: 'gruppo.pin',
        groupId: outboxGroupId,
        messageId: 'gm-unpinned',
        pinned: true,
        previousPinned: null,
      }),
      expect.objectContaining({
        kind: 'gruppo.pin',
        groupId: outboxGroupId,
        messageId: 'gm-pinned',
        pinned: false,
        previousPinned: { fissatoIl: 2_222, fissatoDa: bob.tacitusId },
      }),
    ]);

    // When: il gruppo torna online e riceve statoGruppoRicevuto, drena l'outbox e il relay rifiuta entrambi i frame
    vi.mocked(outboxRelay.inviaMessaggioGruppo)
      .mockReturnValueOnce('grp-drain-pin-1')
      .mockReturnValueOnce('grp-drain-pin-2');
    outboxStore.dispatch(relayConnesso());
    outboxStore.dispatch(
      statoGruppoRicevuto({
        groupId: outboxGroupId,
        nome: 'PinOutboxGroup',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    await flushAsync();
    expect(outboxStore.getState().outbox.items).toEqual([]);

    outboxStore.dispatch(
      erroreMessaggioGruppoRelayRicevuto({
        richiesta: 'grp-drain-pin-1',
        codice: 'server_unavailable',
      }),
    );
    outboxStore.dispatch(
      erroreMessaggioGruppoRelayRicevuto({
        richiesta: 'grp-drain-pin-2',
        codice: 'server_unavailable',
      }),
    );

    // Then: gm-unpinned torna sfissato e gm-pinned viene ripristinato esattamente col fissatoIl/fissatoDa originale di Bob
    expect(
      outboxStore.getState().gruppi.perGruppo[outboxGroupId].messaggiFissati,
    ).toEqual([
      {
        messageId: 'gm-pinned',
        fissatoIl: 2_222,
        fissatoDa: bob.tacitusId,
      },
    ]);
    outboxSessions.eliminaTutti();
  });

  it('pagina automaticamente le revoche del gruppo su group.state con totalRevocations > revoche.length e verifica tutte le pagine group.revocations.synced', async () => {
    // Given: Bob è membro attivo del gruppo creato da Alice e riceve group.state con 1 revoca ma totalRevocations = 3
    const groupId = parseGroupId(generateGroupId());
    const bobCertSig = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          bob.tacitusId,
          1n,
          'PagedGroup',
        ),
      ),
    );
    const rev1Target = (await createIdentity('mallory_rev')).tacitusId;
    const rev1Sig = toBase64Url(
      await sign(
        alice,
        groupRevokePayload(groupId, alice.tacitusId, rev1Target, 2n),
      ),
    );
    const rev2Target = (await createIdentity('carol_rev')).tacitusId;
    const rev2Sig = toBase64Url(
      await sign(
        alice,
        groupRevokePayload(groupId, alice.tacitusId, rev2Target, 3n),
      ),
    );
    const rev3Target = (await createIdentity('dave_rev')).tacitusId;
    const rev3Sig = toBase64Url(
      await sign(
        alice,
        groupRevokePayload(groupId, alice.tacitusId, rev3Target, 4n),
      ),
    );

    const relay = createMockRelay();
    const sessions = createSessioniGruppo(vi.fn());
    const listenerMw = createListenerMiddleware();
    registerGruppiListeners(
      listenerMw.startListening as StartListening,
      sessions,
      () => relay,
    );
    const store = configureStore({
      reducer: {
        connessioneRelay: connessioneRelayReducer,
        dispositivi: dispositiviReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        outbox: outboxReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefault => getDefault().prepend(listenerMw.middleware),
    });
    memorizzaIdentitaLocale(bob);
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: bob.nickname,
        tacitusId: bob.tacitusId,
      }),
    );
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'PagedGroup',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatoreIdentityNickname: alice.identityNickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: bobCertSig,
        },
        membri: {
          [alice.tacitusId]: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
          [bob.tacitusId]: {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    // When: arriva group.state con 1 revoca ma totalRevocations = 3
    store.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'PagedGroup',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [{ targetId: rev1Target, epoca: 2, firma: rev1Sig }],
        totalRevocations: 3,
      }),
    );

    // Then: richiede subito la pagina successiva a partire da offset = 1
    expect(relay.sincronizzaRevocheGruppo).toHaveBeenCalledTimes(1);
    expect(relay.sincronizzaRevocheGruppo).toHaveBeenLastCalledWith({
      groupId,
      offset: 1,
      revocations: [],
    });

    // When: arriva pagina 2 (offset: 1, haAltre: true) con una revoca valida
    store.dispatch(
      revocheGruppoSincronizzateRicevute({
        groupId,
        offset: 1,
        totale: 3,
        haAltre: true,
        revoche: [{ targetId: rev2Target, epoca: 3, firma: rev2Sig }],
      }),
    );

    // Then: fonde la revoca verificata e richiede pagina 3 (offset = 2)
    expect(
      store.getState().gruppi.perGruppo[groupId].revoche[rev2Target],
    ).toEqual({
      targetId: rev2Target,
      epoca: 3,
      firma: rev2Sig,
    });
    expect(relay.sincronizzaRevocheGruppo).toHaveBeenCalledTimes(2);
    expect(relay.sincronizzaRevocheGruppo).toHaveBeenLastCalledWith({
      groupId,
      offset: 2,
      revocations: [],
    });

    // When: arriva l'ultima pagina (offset: 2, haAltre: false) con revoca valida
    store.dispatch(
      revocheGruppoSincronizzateRicevute({
        groupId,
        offset: 2,
        totale: 3,
        haAltre: false,
        revoche: [{ targetId: rev3Target, epoca: 4, firma: rev3Sig }],
      }),
    );

    // Then: tutte e 3 le revoche verificate sono presenti nello stato e non partono altre richieste
    expect(
      Object.keys(store.getState().gruppi.perGruppo[groupId].revoche).sort(),
    ).toEqual([rev1Target, rev2Target, rev3Target].sort());
    expect(relay.sincronizzaRevocheGruppo).toHaveBeenCalledTimes(2);
    sessions.eliminaTutti();
  });

  it('inoltra fromDeviceId a riceviFrameAlbumGruppo e riceviFrameFileGruppo così gli allegati del proprio dispositivo gemello non vengono scartati', async () => {
    // Given: Alice sul dispositivo locale dev_alpha con listener album e file di gruppo registrati e ricezione foto di terzi disabilitata
    const groupId = parseGroupId(generateGroupId());
    const aliceLocal: LocalIdentity = { ...alice, deviceId: 'dev_alpha' };
    const selfSig = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          alice.tacitusId,
          1n,
          'MultiDevMedia',
        ),
      ),
    );
    const relay = createMockRelay();
    const fakeSessioni = {
      sincronizzaMembri: vi.fn(() => true),
      pronto: vi.fn(() => true),
      eliminaGruppo: vi.fn(),
      eliminaTutti: vi.fn(),
      riparaPairwise: vi.fn(() => false),
      riceviPairwise: vi.fn(),
      cifraMessaggio: vi.fn(),
      cifraContenuto: vi.fn(),
      esportaStati: vi.fn(() => ({})),
      ripristinaStati: vi.fn(() => []),
      decifraMessaggio: vi.fn(
        (_gid: GroupId, _fromId: TacitusId, body: string) => ({
          message_id: crypto.randomUUID(),
          text: '',
          content: body,
          created_at: Date.now(),
        }),
      ),
    } as unknown as GestoreSessioniGruppo;

    const listenerMw = createListenerMiddleware();
    const store = configureStore({
      reducer: {
        album: albumReducer,
        connessioneRelay: connessioneRelayReducer,
        dispositivi: dispositiviReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        outbox: outboxReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefault => getDefault().prepend(listenerMw.middleware),
    });
    memorizzaIdentitaLocale(aliceLocal);
    registerGruppiListeners(
      listenerMw.startListening as StartListening,
      fakeSessioni,
      () => relay,
    );
    registerAlbumGruppoListeners(
      listenerMw.startListening as StartListening,
      store,
      fakeSessioni,
      () => relay,
    );
    registerFileListeners(
      listenerMw.startListening as StartListening,
      store as never,
    );

    store.dispatch(
      identitaLocaleDisponibile({
        nickname: aliceLocal.nickname,
        tacitusId: aliceLocal.tacitusId,
      }),
    );
    store.dispatch(dispositivoLocaleImpostato('dev_alpha'));
    store.dispatch(ricezioneFotoCambiata(false));
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'MultiDevMedia',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: selfSig,
        },
        membri: {
          [alice.tacitusId]: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    // When: il proprio dispositivo gemello dev_beta invia group.album.start nel gruppo
    const albumId = crypto.randomUUID();
    store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        fromDeviceId: 'dev_beta',
        body: serializeContenutoMessaggio({
          type: 'group.album.start',
          id: albumId,
          sizes: [26],
        }),
      }),
    );
    await flushAsync();

    // Then: il frame album dal dispositivo gemello viene accettato (progresso attivo)
    expect(store.getState().album.progresso[groupId]).toBe(
      'Ricezione foto 1/1',
    );

    // Cleanup album transfer via cancel
    store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        fromDeviceId: 'dev_beta',
        body: serializeContenutoMessaggio({
          type: 'group.album.cancel',
          id: albumId,
        }),
      }),
    );
    await flushAsync();
    expect(store.getState().album.progresso[groupId]).toBeUndefined();

    // When: il proprio dispositivo gemello dev_beta invia group.file.start nel gruppo
    const fileId = crypto.randomUUID();
    store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        fromDeviceId: 'dev_beta',
        body: serializeContenutoMessaggio({
          type: 'group.file.start',
          id: fileId,
          name: 'report.pdf',
          mimeType: 'application/pdf',
          size: 1024,
        }),
      }),
    );
    await flushAsync();

    // Then: il frame file dal dispositivo gemello viene accettato (progresso attivo)
    expect(store.getState().album.progresso[groupId]).toBe(
      'Ricezione report.pdf…',
    );

    // Cleanup file transfer via cancel
    store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        fromDeviceId: 'dev_beta',
        body: serializeContenutoMessaggio({
          type: 'group.file.cancel',
          id: fileId,
        }),
      }),
    );
    await flushAsync();
    expect(store.getState().album.progresso[groupId]).toBeUndefined();
  });

  it('rimanda sincronizzaMembri (Sender Key) e flush outbox del gruppo finché tutte le pagine di revoche (haAltre === false) non sono state sincronizzate', async () => {
    // Given: Bob è membro attivo con un messaggio in outbox; Mallory è revocata solo nella pagina 2 delle revoche
    const groupId = parseGroupId(generateGroupId());
    const mallory = await createIdentity('mallory_paged');
    const bobCertSig = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          bob.tacitusId,
          1n,
          'GatedGroup',
        ),
      ),
    );
    const otherRevoked = (await createIdentity('other_rev')).tacitusId;
    const rev1Sig = toBase64Url(
      await sign(
        alice,
        groupRevokePayload(groupId, alice.tacitusId, otherRevoked, 2n),
      ),
    );
    const malloryRevSig = toBase64Url(
      await sign(
        alice,
        groupRevokePayload(groupId, alice.tacitusId, mallory.tacitusId, 3n),
      ),
    );

    const relay = createMockRelay();
    const sessions = createSessioniGruppo((gid, toId, kind, body) =>
      relay.inviaPairwiseGruppo(gid, toId, kind, body),
    );
    const syncMembersSpy = vi.spyOn(sessions, 'sincronizzaMembri');
    const listenerMw = createListenerMiddleware();
    registerGruppiListeners(
      listenerMw.startListening as StartListening,
      sessions,
      () => relay,
    );
    const store = configureStore({
      reducer: {
        connessioneRelay: connessioneRelayReducer,
        dispositivi: dispositiviReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        outbox: outboxReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefault => getDefault().prepend(listenerMw.middleware),
    });
    memorizzaIdentitaLocale(bob);
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: bob.nickname,
        tacitusId: bob.tacitusId,
      }),
    );
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'GatedGroup',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatoreIdentityNickname: alice.identityNickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: bobCertSig,
        },
        membri: {
          [alice.tacitusId]: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
          [bob.tacitusId]: {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
          },
          [mallory.tacitusId]: {
            tacitusId: mallory.tacitusId,
            nickname: mallory.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch(
      outboxAccodata({
        id: 'gated-outbox-1',
        kind: 'gruppo.messaggio',
        groupId,
        testo: 'Segreto dopo revoche',
        creatoIl: 5_000,
      }),
    );
    store.dispatch(relayConnesso());

    // When: arriva group.state con totalRevocations = 2 > revoche.length (1), dove Mallory non è ancora revocata
    store.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'GatedGroup',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: mallory.tacitusId,
            nickname: mallory.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [{ targetId: otherRevoked, epoca: 2, firma: rev1Sig }],
        totalRevocations: 2,
      }),
    );
    // Anche un evento intermedio membroGruppoOnlineRicevuto non deve sbloccare Sender Key prima della fine paginazione
    store.dispatch(
      membroGruppoOnlineRicevuto({
        groupId,
        membro: {
          tacitusId: mallory.tacitusId,
          nickname: mallory.nickname,
          epoca: 1,
        },
      }),
    );
    await flushAsync();

    // Then: sincronizzaMembri NON è ancora stata invocata e nessun pairwise/messaggio outbox è partito
    expect(syncMembersSpy).not.toHaveBeenCalled();
    expect(relay.inviaPairwiseGruppo).not.toHaveBeenCalled();
    expect(relay.inviaMessaggioGruppo).not.toHaveBeenCalled();
    expect(store.getState().outbox.items).toHaveLength(1);

    // When: arriva l'ultima pagina delle revoche (haAltre: false) che revoca Mallory
    store.dispatch(
      revocheGruppoSincronizzateRicevute({
        groupId,
        offset: 1,
        totale: 2,
        haAltre: false,
        revoche: [
          { targetId: mallory.tacitusId, epoca: 3, firma: malloryRevSig },
        ],
      }),
    );
    await flushAsync();

    // Then: sincronizzaMembri parte ora con solo Alice negli eligiblePeers (Mallory esclusa, mai pairwise a Mallory)
    expect(syncMembersSpy).toHaveBeenCalledTimes(1);
    const eligiblePeers = syncMembersSpy.mock.calls[0][2];
    expect(eligiblePeers).toEqual([alice.tacitusId]);
    expect(eligiblePeers).not.toContain(mallory.tacitusId);
    const pairwiseTargets = vi
      .mocked(relay.inviaPairwiseGruppo)
      .mock.calls.map(call => call[1]);
    expect(pairwiseTargets).not.toContain(mallory.tacitusId);

    sessions.eliminaTutti();
  });

  it('ignora pagine group.revocations.synced fuori offset e resta fail-closed se la richiesta della pagina successiva fallisce (I6)', async () => {
    // Given: Bob è membro attivo con 3 revoche totali e Mallory revocata solo nell'ultima pagina
    const groupId = parseGroupId(generateGroupId());
    const mallory = await createIdentity('mallory_offset_i6');
    const other1 = (await createIdentity('rev_i6_1')).tacitusId;
    const other2 = (await createIdentity('rev_i6_2')).tacitusId;
    const bobCertSig = toBase64Url(
      await sign(
        alice,
        groupMemberPayload(
          groupId,
          alice.tacitusId,
          bob.tacitusId,
          1n,
          'FailClosedGroup',
        ),
      ),
    );
    const rev1Sig = toBase64Url(
      await sign(
        alice,
        groupRevokePayload(groupId, alice.tacitusId, other1, 2n),
      ),
    );
    const rev2Sig = toBase64Url(
      await sign(
        alice,
        groupRevokePayload(groupId, alice.tacitusId, other2, 3n),
      ),
    );
    const malloryRevSig = toBase64Url(
      await sign(
        alice,
        groupRevokePayload(groupId, alice.tacitusId, mallory.tacitusId, 4n),
      ),
    );

    const relay = createMockRelay();
    const sessions = createSessioniGruppo((gid, toId, kind, body) =>
      relay.inviaPairwiseGruppo(gid, toId, kind, body),
    );
    const syncMembersSpy = vi.spyOn(sessions, 'sincronizzaMembri');
    const listenerMw = createListenerMiddleware();
    registerGruppiListeners(
      listenerMw.startListening as StartListening,
      sessions,
      () => relay,
    );
    const store = configureStore({
      reducer: {
        connessioneRelay: connessioneRelayReducer,
        dispositivi: dispositiviReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        outbox: outboxReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefault => getDefault().prepend(listenerMw.middleware),
    });
    memorizzaIdentitaLocale(bob);
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: bob.nickname,
        tacitusId: bob.tacitusId,
      }),
    );
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'FailClosedGroup',
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatoreIdentityNickname: alice.identityNickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: bobCertSig,
        },
        membri: {
          [alice.tacitusId]: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
          [bob.tacitusId]: {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
          },
          [mallory.tacitusId]: {
            tacitusId: mallory.tacitusId,
            nickname: mallory.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    // When: arriva group.state con 1 revoca su 3 (attende offset 1)
    store.dispatch(
      statoGruppoRicevuto({
        groupId,
        nome: 'FailClosedGroup',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
          },
          {
            tacitusId: mallory.tacitusId,
            nickname: mallory.nickname,
            epoca: 1,
            online: true,
          },
        ],
        revoche: [{ targetId: other1, epoca: 2, firma: rev1Sig }],
        totalRevocations: 3,
      }),
    );

    // And: arriva un frame fuori offset (offset: 0, haAltre: false) che tenta di chiudere prematuramente la paginazione
    store.dispatch(
      revocheGruppoSincronizzateRicevute({
        groupId,
        offset: 0,
        totale: 3,
        haAltre: false,
        revoche: [],
      }),
    );
    await flushAsync();

    // Then: il frame fuori offset viene ignorato e sincronizzaMembri NON viene avviata
    expect(syncMembersSpy).not.toHaveBeenCalled();
    expect(Boolean(store.getState().gruppi.prontiPerGruppo[groupId])).toBe(
      false,
    );

    // When: arriva la pagina attesa (offset: 1, haAltre: true), ma la richiesta della pagina 3 (offset: 2) lancia errore
    vi.mocked(relay.sincronizzaRevocheGruppo!).mockImplementationOnce(() => {
      throw new Error('Relay disconnesso durante paginazione');
    });
    store.dispatch(
      revocheGruppoSincronizzateRicevute({
        groupId,
        offset: 1,
        totale: 3,
        haAltre: true,
        revoche: [{ targetId: other2, epoca: 3, firma: rev2Sig }],
      }),
    );
    await flushAsync();

    // Then: fail-closed -> NON cade in finalizeGroupStateSync e NON distribuisce Sender Key a Mallory
    expect(syncMembersSpy).not.toHaveBeenCalled();
    expect(relay.inviaPairwiseGruppo).not.toHaveBeenCalled();
    expect(Boolean(store.getState().gruppi.prontiPerGruppo[groupId])).toBe(
      false,
    );

    // When: finalmente arriva la pagina 3 attesa (offset: 2, haAltre: false) che revoca Mallory
    store.dispatch(
      revocheGruppoSincronizzateRicevute({
        groupId,
        offset: 2,
        totale: 3,
        haAltre: false,
        revoche: [
          { targetId: mallory.tacitusId, epoca: 4, firma: malloryRevSig },
        ],
      }),
    );
    await flushAsync();

    // Then: solo ora finalizza escludendo Mallory
    expect(syncMembersSpy).toHaveBeenCalledTimes(1);
    expect(syncMembersSpy.mock.calls[0][2]).toEqual([alice.tacitusId]);

    sessions.eliminaTutti();
  });
});

describe('resilienza pairwise multi-dispositivo e reconnect nei Gruppi', () => {
  let alice: LocalIdentity;
  let bob: LocalIdentity;

  beforeAll(async () => {
    initProtocolForTest();
    const identities = await Promise.all([
      createIdentity('alicemultidev'),
      createIdentity('bobmultidev'),
    ]);
    identities.sort((a, b) => (a.tacitusId < b.tacitusId ? -1 : 1));
    [alice, bob] = identities;
  });

  afterEach(() => {
    rimuoviIdentitaLocale();
    vi.restoreAllMocks();
  });

  type WirePacket = {
    fromId: TacitusId;
    fromDeviceId: string;
    toId: TacitusId;
    toDeviceId?: string;
    kind: 'handshake' | 'sender_key';
    body: string;
  };

  const trackRiceviPairwise = (sessions: GestoreSessioniGruppo) => {
    const original = sessions.riceviPairwise.bind(sessions);
    let settledCount = 0;
    const spy = vi
      .spyOn(sessions, 'riceviPairwise')
      .mockImplementation((...args) =>
        original(...args).finally(() => {
          settledCount += 1;
        }),
      );
    return {
      spy,
      settledCount: () => settledCount,
    };
  };

  const createDeviceNode = (params: {
    identity: LocalIdentity;
    groupId: GroupId;
    groupName: string;
    certSig: string;
    ownDevices: string[];
    sessionsToClean: GestoreSessioniGruppo[];
    clock?: () => number;
    onPairwise?: (pkt: WirePacket) => void;
  }) => {
    const {
      identity,
      groupId,
      groupName,
      certSig,
      ownDevices,
      sessionsToClean,
      clock,
      onPairwise,
    } = params;
    const relay = createMockRelay();
    const sent: WirePacket[] = [];
    vi.mocked(relay.inviaPairwiseGruppo).mockImplementation(
      (_g, toId, kind, body, toDeviceId) => {
        const pkt: WirePacket = {
          fromId: identity.tacitusId,
          fromDeviceId: identity.deviceId!,
          toId,
          toDeviceId,
          kind,
          body,
        };
        sent.push(pkt);
        onPairwise?.(pkt);
      },
    );
    const sessions = createSessioniGruppo((g, toId, kind, body, toDev) =>
      relay.inviaPairwiseGruppo(g, toId, kind, body, toDev),
    );
    sessionsToClean.push(sessions);
    const listenerMw = createListenerMiddleware();
    registerGruppiListeners(
      listenerMw.startListening as StartListening,
      sessions,
      () => relay,
      {
        getIdentity: () => identity,
        ...(clock ? { clock } : {}),
      },
    );
    const store = configureStore({
      reducer: {
        connessioneRelay: connessioneRelayReducer,
        dispositivi: dispositiviReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        outbox: outboxReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefault => getDefault().prepend(listenerMw.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: identity.nickname,
        tacitusId: identity.tacitusId,
      }),
    );
    store.dispatch(dispositivoLocaleImpostato(identity.deviceId!));
    store.dispatch(
      statoDispositiviAggiornato({
        dispositivi: ownDevices.map(deviceId => ({
          deviceId,
          label: deviceId,
          devicePublicKey: '',
          epoch: 1,
          online: true,
        })),
        revoche: [],
      }),
    );
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: groupName,
        creatoreId: alice.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: alice.nickname,
          creatoreIdentityNickname: alice.identityNickname,
          creatorePublicKey: toBase64Url(alice.publicKey),
          epoca: 1,
          firma: certSig,
        },
        membri: {
          [alice.tacitusId]: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
          [bob.tacitusId]: {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );
    return { identity, relay, sent, sessions, store };
  };

  it('Scenario A: apertura browser dopo sessione mobile nello stesso gruppo con offerte incrociate e codaDrenata completa il canale sibling senza errori', async () => {
    // Given: due dispositivi della stessa identità (mobile dev_a1 e browser dev_a2) nel gruppo con Bob
    let currentNow = 1_000_000;
    const dateNowSpy = vi
      .spyOn(Date, 'now')
      .mockImplementation(() => currentNow);
    const sessionsToClean: GestoreSessioniGruppo[] = [];
    try {
      const mobileId: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
      const browserId: LocalIdentity = { ...alice, deviceId: 'dev_a2' };
      const groupId = parseGroupId(generateGroupId());
      const certSig = toBase64Url(
        await sign(
          alice,
          groupMemberPayload(
            groupId,
            alice.tacitusId,
            alice.tacitusId,
            1n,
            'GruppoMultiDev',
          ),
        ),
      );
      const wire: WirePacket[] = [];
      const pushSibling = (pkt: WirePacket) => {
        if (pkt.toId === alice.tacitusId && pkt.toDeviceId) {
          wire.push(pkt);
        }
      };

      const mobile = createDeviceNode({
        identity: mobileId,
        groupId,
        groupName: 'GruppoMultiDev',
        certSig,
        ownDevices: ['dev_a1', 'dev_a2'],
        sessionsToClean,
        clock: () => currentNow,
        onPairwise: pushSibling,
      });
      const browser = createDeviceNode({
        identity: browserId,
        groupId,
        groupName: 'GruppoMultiDev',
        certSig,
        ownDevices: ['dev_a1', 'dev_a2'],
        sessionsToClean,
        clock: () => currentNow,
        onPairwise: pushSibling,
      });
      const mobileTracker = trackRiceviPairwise(mobile.sessions);
      const browserTracker = trackRiceviPairwise(browser.sessions);

      mobile.store.dispatch(relayConnesso());
      browser.store.dispatch(relayConnesso());

      // Mobile è online mentre browser è chiuso -> mobile invia sibling.offer accodata offline per browser
      mobile.store.dispatch(
        statoGruppoRicevuto({
          groupId,
          nome: 'GruppoMultiDev',
          creatoreId: alice.tacitusId,
          membri: [
            {
              tacitusId: alice.tacitusId,
              nickname: alice.nickname,
              epoca: 1,
              online: true,
              deviceIds: ['dev_a1'],
            },
            {
              tacitusId: bob.tacitusId,
              nickname: bob.nickname,
              epoca: 1,
              online: false,
              deviceIds: [],
            },
          ],
          revoche: [],
        }),
      );
      mobile.store.dispatch(codaDrenata());
      await vi.waitFor(() => {
        expect(wire.some(pkt => pkt.toDeviceId === 'dev_a2')).toBe(true);
      });
      const offlineQueuedOfferForBrowser = wire.splice(0);

      // When: browser si apre dopo >150ms, riceve group.state (dev_a1 online), completa codaDrenata (percorso live) e scambia offerte incrociate con mobile
      currentNow += 200;
      browser.store.dispatch(
        statoGruppoRicevuto({
          groupId,
          nome: 'GruppoMultiDev',
          creatoreId: alice.tacitusId,
          membri: [
            {
              tacitusId: alice.tacitusId,
              nickname: alice.nickname,
              epoca: 1,
              online: true,
              deviceIds: ['dev_a1', 'dev_a2'],
            },
            {
              tacitusId: bob.tacitusId,
              nickname: bob.nickname,
              epoca: 1,
              online: false,
              deviceIds: [],
            },
          ],
          revoche: [],
        }),
      );
      browser.store.dispatch(codaDrenata());
      await vi.waitFor(() => {
        expect(wire.some(pkt => pkt.toDeviceId === 'dev_a1')).toBe(true);
      });
      const browserRepairPackets = wire.splice(0);

      // Consegna al browser la sibling.offer di mobile accodata offline
      let expectedBrowserCalls = 0;
      let expectedMobileCalls = 0;
      for (const pkt of offlineQueuedOfferForBrowser) {
        expectedBrowserCalls += 1;
        browser.store.dispatch(
          pairwiseGruppoRicevuto({
            groupId,
            fromId: alice.tacitusId,
            fromDeviceId: pkt.fromDeviceId,
            kind: pkt.kind,
            body: pkt.body,
          }),
        );
      }
      await vi.waitFor(() => {
        expect(browserTracker.settledCount()).toBe(expectedBrowserCalls);
        expect(wire.some(pkt => pkt.toDeviceId === 'dev_a1')).toBe(true);
      });
      const browserAnswerAndSk = wire.splice(0);

      // Consegna a mobile l'offerta di repair del browser PRIMA che mobile riceva la answer del browser
      for (const pkt of browserRepairPackets) {
        expectedMobileCalls += 1;
        mobile.store.dispatch(
          pairwiseGruppoRicevuto({
            groupId,
            fromId: alice.tacitusId,
            fromDeviceId: pkt.fromDeviceId,
            kind: pkt.kind,
            body: pkt.body,
          }),
        );
      }
      await vi.waitFor(() => {
        expect(mobileTracker.settledCount()).toBe(expectedMobileCalls);
        expect(wire.some(pkt => pkt.toDeviceId === 'dev_a2')).toBe(true);
      });

      // Drena in modo deterministico tutti i pacchetti rimanenti (answer/sk del browser + nuova offerta di mobile)
      const remaining = [...browserAnswerAndSk, ...wire.splice(0)];
      await vi.waitFor(async () => {
        const batch = [...remaining.splice(0), ...wire.splice(0)];
        for (const pkt of batch) {
          if (pkt.toDeviceId === 'dev_a2') {
            expectedBrowserCalls += 1;
            browser.store.dispatch(
              pairwiseGruppoRicevuto({
                groupId,
                fromId: alice.tacitusId,
                fromDeviceId: pkt.fromDeviceId,
                kind: pkt.kind,
                body: pkt.body,
              }),
            );
          } else {
            expectedMobileCalls += 1;
            mobile.store.dispatch(
              pairwiseGruppoRicevuto({
                groupId,
                fromId: alice.tacitusId,
                fromDeviceId: pkt.fromDeviceId,
                kind: pkt.kind,
                body: pkt.body,
              }),
            );
          }
        }
        await flushAsync();
        expect(remaining).toHaveLength(0);
        expect(wire).toHaveLength(0);
        expect(browserTracker.settledCount()).toBe(expectedBrowserCalls);
        expect(mobileTracker.settledCount()).toBe(expectedMobileCalls);
        expect(
          browser.sessions.prontaPairwise(groupId, alice.tacitusId, 'dev_a1'),
        ).toBe(true);
        expect(
          mobile.sessions.prontaPairwise(groupId, alice.tacitusId, 'dev_a2'),
        ).toBe(true);
      });
      await flushAsync();

      // Then: nessun errore "Impossibile completare la protezione del gruppo." e canale sibling pronto su entrambi
      expect(browser.store.getState().feedback.errore).toBeUndefined();
      expect(mobile.store.getState().feedback.errore).toBeUndefined();
      expect(
        browser.sessions.prontaPairwise(groupId, alice.tacitusId, 'dev_a1'),
      ).toBe(true);
      expect(
        mobile.sessions.prontaPairwise(groupId, alice.tacitusId, 'dev_a2'),
      ).toBe(true);
    } finally {
      dateNowSpy.mockRestore();
      sessionsToClean.forEach(s => s.eliminaTutti());
    }
  });

  it('Scenario B: browser riavviato drena sibling.sk accodata offline su relayConnesso senza toast di errore', async () => {
    // Given: browser riavviato (senza siblingPairwise in RAM) si riconnette al relay mentre ha una sibling.sk accodata offline
    const sessionsToClean: GestoreSessioniGruppo[] = [];
    try {
      const browserId: LocalIdentity = { ...alice, deviceId: 'dev_a2' };
      const groupId = parseGroupId(generateGroupId());
      const certSig = toBase64Url(
        await sign(
          alice,
          groupMemberPayload(
            groupId,
            alice.tacitusId,
            alice.tacitusId,
            1n,
            'GruppoMultiDev',
          ),
        ),
      );
      const freshBrowser = createDeviceNode({
        identity: browserId,
        groupId,
        groupName: 'GruppoMultiDev',
        certSig,
        ownDevices: ['dev_a1', 'dev_a2'],
        sessionsToClean,
      });
      const tracker = trackRiceviPairwise(freshBrowser.sessions);
      const riparaSpy = vi.spyOn(freshBrowser.sessions, 'riparaPairwise');
      const staleSiblingSk = JSON.stringify({
        v: 1,
        type: 'sibling.sk',
        iv: toBase64Url(new Uint8Array(12).fill(7)),
        ct: toBase64Url(new Uint8Array(32).fill(9)),
      });

      // When: relayConnesso attiva pendingReconnectSync/drainingOfflineQueue, arriva sibling.sk stale offline e poi group.state con dev_a1 offline
      freshBrowser.store.dispatch(relayConnesso());
      freshBrowser.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: alice.tacitusId,
          fromDeviceId: 'dev_a1',
          kind: 'sender_key',
          body: staleSiblingSk,
        }),
      );
      freshBrowser.store.dispatch(
        statoGruppoRicevuto({
          groupId,
          nome: 'GruppoMultiDev',
          creatoreId: alice.tacitusId,
          membri: [
            {
              tacitusId: alice.tacitusId,
              nickname: alice.nickname,
              epoca: 1,
              online: true,
              deviceIds: ['dev_a2'],
            },
            {
              tacitusId: bob.tacitusId,
              nickname: bob.nickname,
              epoca: 1,
              online: false,
              deviceIds: [],
            },
          ],
          revoche: [],
        }),
      );
      await vi.waitFor(() => {
        expect(tracker.settledCount()).toBe(1);
      });
      await flushAsync();

      // Then: riceviPairwise si è conclusa, nessun errore utente mostrato e nessuna riparazione verso sibling offline
      expect(tracker.spy).toHaveBeenCalledTimes(1);
      expect(freshBrowser.store.getState().feedback.errore).toBeUndefined();
      expect(riparaSpy).not.toHaveBeenCalled();
    } finally {
      sessionsToClean.forEach(s => s.eliminaTutti());
    }
  });

  it('Scenario C: browser riavviato drena sibling.answer e PeerSession response stale offline senza toast e auto-ripara i peer online anche su StalePairwiseFrameError diretto', async () => {
    // Given: gruppo con Alice (mobile dev_a1, browser dev_a2) e Bob (dev_b1), dove alice < bob
    let currentNow = 1_000_000;
    const dateNowSpy = vi
      .spyOn(Date, 'now')
      .mockImplementation(() => currentNow);
    const sessionsToClean: GestoreSessioniGruppo[] = [];
    try {
      const aliceMobileId: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
      const aliceBrowserId: LocalIdentity = { ...alice, deviceId: 'dev_a2' };
      const bobDevId: LocalIdentity = { ...bob, deviceId: 'dev_b1' };
      const groupId = parseGroupId(generateGroupId());
      const [aliceCert, bobCert] = await Promise.all([
        sign(
          alice,
          groupMemberPayload(
            groupId,
            alice.tacitusId,
            alice.tacitusId,
            1n,
            'StaleOffline',
          ),
        ).then(toBase64Url),
        sign(
          alice,
          groupMemberPayload(
            groupId,
            alice.tacitusId,
            bob.tacitusId,
            1n,
            'StaleOffline',
          ),
        ).then(toBase64Url),
      ]);

      // Costruisce una sibling.answer reale per una vecchia offer pre-riavvio di dev_a1 (iniziatore canonico)
      const oldBrowserSent: Array<{
        kind: 'handshake' | 'sender_key';
        body: string;
      }> = [];
      const oldMobileSent: Array<{
        kind: 'handshake' | 'sender_key';
        body: string;
      }> = [];
      const oldBrowserMgr = createSessioniGruppo((_g, toId, kind, body) => {
        if (toId === alice.tacitusId) oldBrowserSent.push({ kind, body });
      });
      const oldMobileMgr = createSessioniGruppo((_g, toId, kind, body) => {
        if (toId === alice.tacitusId) oldMobileSent.push({ kind, body });
      });
      sessionsToClean.push(oldBrowserMgr, oldMobileMgr);

      oldMobileMgr.sincronizzaMembri(
        aliceMobileId,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        { [alice.tacitusId]: ['dev_a1', 'dev_a2'] },
        ['dev_a2'],
      );
      oldBrowserMgr.sincronizzaMembri(
        aliceBrowserId,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        { [alice.tacitusId]: ['dev_a2'] },
        [],
      );
      await vi.waitFor(() => {
        expect(oldMobileSent.some(p => p.kind === 'handshake')).toBe(true);
      });
      const oldMobileOffer = oldMobileSent.find(p => p.kind === 'handshake')!;
      await oldBrowserMgr.riceviPairwise(
        aliceBrowserId,
        groupId,
        alice.tacitusId,
        oldMobileOffer.kind,
        oldMobileOffer.body,
        'dev_a1',
      );
      const staleSiblingAnswer = oldBrowserSent.find(
        p => p.kind === 'handshake',
      )!;
      expect(staleSiblingAnswer).toBeDefined();
      expect(
        (JSON.parse(staleSiblingAnswer.body) as { type: string }).type,
      ).toBe('sibling.answer');

      // Costruisce una PeerSession response valida per un vecchio offer pre-riavvio tra Bob (dev_b1) e Alice (dev_a1)
      let stalePeerResponseFromAlice: string;
      const oldPeerInitiator = PeerSession.start(
        identityDocument(bobDevId),
        alice.tacitusId,
      );
      try {
        const oldPeerOffer = oldPeerInitiator.takeOutbound()!;
        const oldPeerResponder = PeerSession.answer(
          identityDocument(aliceMobileId),
          bob.tacitusId,
          oldPeerOffer,
        );
        try {
          const oldPeerSig = await sign(
            aliceMobileId,
            oldPeerResponder.signaturePayload()!,
          );
          oldPeerResponder.completeSignature(oldPeerSig);
          stalePeerResponseFromAlice = oldPeerResponder.takeOutbound()!;
        } finally {
          oldPeerResponder.free();
        }
      } finally {
        oldPeerInitiator.free();
      }

      const freshAliceMobile = createDeviceNode({
        identity: aliceMobileId,
        groupId,
        groupName: 'StaleOffline',
        certSig: aliceCert,
        ownDevices: ['dev_a1', 'dev_a2'],
        sessionsToClean,
        clock: () => currentNow,
      });
      const freshBobBrowser = createDeviceNode({
        identity: bobDevId,
        groupId,
        groupName: 'StaleOffline',
        certSig: bobCert,
        ownDevices: ['dev_b1'],
        sessionsToClean,
        clock: () => currentNow,
      });
      const freshAliceTracker = trackRiceviPairwise(freshAliceMobile.sessions);
      const freshBobTracker = trackRiceviPairwise(freshBobBrowser.sessions);

      freshAliceMobile.store.dispatch(relayConnesso());
      freshBobBrowser.store.dispatch(relayConnesso());

      // When: entrambi ricevono frame stale accodati offline prima di group.state (peer online)
      freshAliceMobile.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: alice.tacitusId,
          fromDeviceId: 'dev_a2',
          kind: 'handshake',
          body: staleSiblingAnswer.body,
        }),
      );
      freshAliceMobile.store.dispatch(
        statoGruppoRicevuto({
          groupId,
          nome: 'StaleOffline',
          creatoreId: alice.tacitusId,
          membri: [
            {
              tacitusId: alice.tacitusId,
              nickname: alice.nickname,
              epoca: 1,
              online: true,
              deviceIds: ['dev_a1', 'dev_a2'],
            },
            {
              tacitusId: bob.tacitusId,
              nickname: bob.nickname,
              epoca: 1,
              online: false,
              deviceIds: [],
            },
          ],
          revoche: [],
        }),
      );

      freshBobBrowser.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: alice.tacitusId,
          fromDeviceId: 'dev_a1',
          kind: 'handshake',
          body: stalePeerResponseFromAlice,
        }),
      );
      freshBobBrowser.store.dispatch(
        statoGruppoRicevuto({
          groupId,
          nome: 'StaleOffline',
          creatoreId: alice.tacitusId,
          membri: [
            {
              tacitusId: alice.tacitusId,
              nickname: alice.nickname,
              epoca: 1,
              online: true,
              deviceIds: ['dev_a1'],
            },
            {
              tacitusId: bob.tacitusId,
              nickname: bob.nickname,
              epoca: 1,
              online: true,
              deviceIds: ['dev_b1'],
            },
          ],
          revoche: [],
        }),
      );

      // Then: entrambi completano riceviPairwise senza toast ed emettono un'offerta di auto-riparazione verso il peer online
      await vi.waitFor(() => {
        expect(freshAliceTracker.settledCount()).toBe(1);
        expect(freshBobTracker.settledCount()).toBe(1);
        expect(
          freshAliceMobile.sent.some(
            p =>
              p.toId === alice.tacitusId &&
              p.toDeviceId === 'dev_a2' &&
              p.kind === 'handshake',
          ),
        ).toBe(true);
        expect(
          freshBobBrowser.sent.some(
            p =>
              p.toId === alice.tacitusId &&
              p.toDeviceId === 'dev_a1' &&
              p.kind === 'handshake',
          ),
        ).toBe(true);
      });
      await flushAsync();
      expect(freshAliceMobile.store.getState().feedback.errore).toBeUndefined();
      expect(freshBobBrowser.store.getState().feedback.errore).toBeUndefined();

      // When: Bob completa il self-heal con un nodo Alice online (drain deterministico via vi.waitFor)
      const liveAliceNode = createDeviceNode({
        identity: aliceMobileId,
        groupId,
        groupName: 'StaleOffline',
        certSig: aliceCert,
        ownDevices: ['dev_a1', 'dev_a2'],
        sessionsToClean,
        clock: () => currentNow,
      });
      const liveAliceTracker = trackRiceviPairwise(liveAliceNode.sessions);
      liveAliceNode.store.dispatch(
        statoGruppoRicevuto({
          groupId,
          nome: 'StaleOffline',
          creatoreId: alice.tacitusId,
          membri: [
            {
              tacitusId: alice.tacitusId,
              nickname: alice.nickname,
              epoca: 1,
              online: true,
              deviceIds: ['dev_a1'],
            },
            {
              tacitusId: bob.tacitusId,
              nickname: bob.nickname,
              epoca: 1,
              online: false,
              deviceIds: [],
            },
          ],
          revoche: [],
        }),
      );
      liveAliceNode.sent.length = 0;

      let expectedAliceCalls = 0;
      let expectedBobCalls = 1;
      await vi.waitFor(async () => {
        for (const pkt of freshBobBrowser.sent.splice(0)) {
          if (pkt.toId === alice.tacitusId) {
            expectedAliceCalls += 1;
            liveAliceNode.store.dispatch(
              pairwiseGruppoRicevuto({
                groupId,
                fromId: bob.tacitusId,
                fromDeviceId: 'dev_b1',
                kind: pkt.kind,
                body: pkt.body,
              }),
            );
          }
        }
        await flushAsync();
        for (const pkt of liveAliceNode.sent.splice(0)) {
          if (pkt.toId === bob.tacitusId) {
            expectedBobCalls += 1;
            freshBobBrowser.store.dispatch(
              pairwiseGruppoRicevuto({
                groupId,
                fromId: alice.tacitusId,
                fromDeviceId: 'dev_a1',
                kind: pkt.kind,
                body: pkt.body,
              }),
            );
          }
        }
        await flushAsync();
        expect(liveAliceTracker.settledCount()).toBe(expectedAliceCalls);
        expect(freshBobTracker.settledCount()).toBe(expectedBobCalls);
        expect(freshBobBrowser.sent).toHaveLength(0);
        expect(liveAliceNode.sent).toHaveLength(0);
        expect(
          freshBobBrowser.sessions.prontaPairwise(
            groupId,
            alice.tacitusId,
            'dev_a1',
          ),
        ).toBe(true);
      });

      // Then: canale self-healed pronto senza errori
      expect(
        freshBobBrowser.sessions.prontaPairwise(
          groupId,
          alice.tacitusId,
          'dev_a1',
        ),
      ).toBe(true);
      expect(freshBobBrowser.store.getState().feedback.errore).toBeUndefined();
      expect(liveAliceNode.store.getState().feedback.errore).toBeUndefined();

      // When: StalePairwiseFrameError diretto su sessione in stallo (>5s) senza nuovo statoGruppoRicevuto
      const directBobNode = createDeviceNode({
        identity: bobDevId,
        groupId,
        groupName: 'StaleOffline',
        certSig: bobCert,
        ownDevices: ['dev_b1'],
        sessionsToClean,
        clock: () => currentNow,
      });
      directBobNode.store.dispatch(
        statoGruppoRicevuto({
          groupId,
          nome: 'StaleOffline',
          creatoreId: alice.tacitusId,
          membri: [
            {
              tacitusId: alice.tacitusId,
              nickname: alice.nickname,
              epoca: 1,
              online: true,
              deviceIds: ['dev_a1'],
            },
            {
              tacitusId: bob.tacitusId,
              nickname: bob.nickname,
              epoca: 1,
              online: true,
              deviceIds: ['dev_b1'],
            },
          ],
          revoche: [],
        }),
      );
      directBobNode.store.dispatch(codaDrenata());
      directBobNode.sent.length = 0;

      const directRiparaSpy = vi.spyOn(
        directBobNode.sessions,
        'riparaPairwise',
      );
      const directTracker = trackRiceviPairwise(directBobNode.sessions);
      currentNow += 6_000;
      directBobNode.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: alice.tacitusId,
          fromDeviceId: 'dev_a1',
          kind: 'handshake',
          body: stalePeerResponseFromAlice,
        }),
      );
      await vi.waitFor(() => {
        expect(directTracker.settledCount()).toBe(1);
        expect(directRiparaSpy).toHaveBeenCalledTimes(1);
      });
      await flushAsync();

      // Then: StalePairwiseFrameError attiva direttamente riparaPairwise(..., force=true) senza toast
      expect(directRiparaSpy).toHaveBeenCalledWith(
        bobDevId,
        groupId,
        alice.tacitusId,
        'dev_a1',
        true,
      );
      expect(
        directBobNode.sent.some(
          p =>
            p.toId === alice.tacitusId &&
            p.toDeviceId === 'dev_a1' &&
            p.kind === 'handshake',
        ),
      ).toBe(true);
      expect(directBobNode.store.getState().feedback.errore).toBeUndefined();
    } finally {
      dateNowSpy.mockRestore();
      sessionsToClean.forEach(s => s.eliminaTutti());
    }
  });

  it('Scenario D: errore decifratura sender_key dal vivo attiva auto-riparazione con cooldown senza toast, mentre handshake malformato dal vivo mostra errore', async () => {
    // Given: Alice (dev_a1) e Bob (dev_b1) con canale pairwise e SenderKey già attivi in sessione dal vivo (codaDrenata)
    const sessionsToClean: GestoreSessioniGruppo[] = [];
    try {
      const aliceDev: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
      const bobDev: LocalIdentity = { ...bob, deviceId: 'dev_b1' };
      const groupId = parseGroupId(generateGroupId());
      const [aliceCert, bobCert] = await Promise.all([
        sign(
          alice,
          groupMemberPayload(
            groupId,
            alice.tacitusId,
            alice.tacitusId,
            1n,
            'LiveRepair',
          ),
        ).then(toBase64Url),
        sign(
          alice,
          groupMemberPayload(
            groupId,
            alice.tacitusId,
            bob.tacitusId,
            1n,
            'LiveRepair',
          ),
        ).then(toBase64Url),
      ]);

      let now = 100_000;
      const wire: WirePacket[] = [];
      const aliceNode = createDeviceNode({
        identity: aliceDev,
        groupId,
        groupName: 'LiveRepair',
        certSig: aliceCert,
        ownDevices: ['dev_a1'],
        sessionsToClean,
        clock: () => now,
        onPairwise: pkt => wire.push(pkt),
      });
      const bobNode = createDeviceNode({
        identity: bobDev,
        groupId,
        groupName: 'LiveRepair',
        certSig: bobCert,
        ownDevices: ['dev_b1'],
        sessionsToClean,
        clock: () => now,
        onPairwise: pkt => wire.push(pkt),
      });
      const aliceTracker = trackRiceviPairwise(aliceNode.sessions);
      const bobTracker = trackRiceviPairwise(bobNode.sessions);

      const statePayload = {
        groupId,
        nome: 'LiveRepair',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
            deviceIds: ['dev_a1'],
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
            deviceIds: ['dev_b1'],
          },
        ],
        revoche: [],
      };
      aliceNode.store.dispatch(statoGruppoRicevuto(statePayload));
      bobNode.store.dispatch(statoGruppoRicevuto(statePayload));

      let expectedAliceCalls = 0;
      let expectedBobCalls = 0;
      await vi.waitFor(async () => {
        for (const pkt of wire.splice(0)) {
          if (pkt.toId === alice.tacitusId) {
            expectedAliceCalls += 1;
            aliceNode.store.dispatch(
              pairwiseGruppoRicevuto({
                groupId,
                fromId: pkt.fromId,
                fromDeviceId: pkt.fromDeviceId,
                kind: pkt.kind,
                body: pkt.body,
              }),
            );
          } else {
            expectedBobCalls += 1;
            bobNode.store.dispatch(
              pairwiseGruppoRicevuto({
                groupId,
                fromId: pkt.fromId,
                fromDeviceId: pkt.fromDeviceId,
                kind: pkt.kind,
                body: pkt.body,
              }),
            );
          }
        }
        await flushAsync();
        expect(wire).toHaveLength(0);
        expect(aliceTracker.settledCount()).toBe(expectedAliceCalls);
        expect(bobTracker.settledCount()).toBe(expectedBobCalls);
        expect(
          aliceNode.sessions.prontaPairwise(groupId, bob.tacitusId, 'dev_b1'),
        ).toBe(true);
        expect(
          bobNode.sessions.prontaPairwise(groupId, alice.tacitusId, 'dev_a1'),
        ).toBe(true);
      });
      aliceNode.store.dispatch(codaDrenata());
      bobNode.store.dispatch(codaDrenata());
      const riparaSpy = vi.spyOn(aliceNode.sessions, 'riparaPairwise');
      vi.mocked(aliceNode.relay.inviaPairwiseGruppo).mockClear();

      // When: arriva un sender_key dal vivo non decifrabile da Bob
      expectedAliceCalls += 1;
      aliceNode.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: bob.tacitusId,
          fromDeviceId: 'dev_b1',
          kind: 'sender_key',
          body: '{"corrupted_ratchet":true}',
        }),
      );

      // Then: nessun toast di errore e auto-riparazione forzata avviata
      await vi.waitFor(() => {
        expect(aliceTracker.settledCount()).toBe(expectedAliceCalls);
        expect(riparaSpy).toHaveBeenCalledTimes(1);
      });
      await flushAsync();
      expect(riparaSpy).toHaveBeenCalledWith(
        aliceDev,
        groupId,
        bob.tacitusId,
        'dev_b1',
        true,
      );
      expect(aliceNode.relay.inviaPairwiseGruppo).toHaveBeenCalledWith(
        groupId,
        bob.tacitusId,
        'handshake',
        expect.any(String),
        'dev_b1',
      );
      expect(aliceNode.store.getState().feedback.errore).toBeUndefined();

      // When: entro il cooldown (< 10s) arriva un secondo sender_key non decifrabile
      now += 1_000;
      expectedAliceCalls += 1;
      aliceNode.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: bob.tacitusId,
          fromDeviceId: 'dev_b1',
          kind: 'sender_key',
          body: '{"corrupted_ratchet":true}',
        }),
      );
      await vi.waitFor(() => {
        expect(aliceTracker.settledCount()).toBe(expectedAliceCalls);
      });
      await flushAsync();

      // Then: ancora nessun toast e nessuna seconda chiamata a riparaPairwise (cooldown rispettato)
      expect(riparaSpy).toHaveBeenCalledTimes(1);
      expect(aliceNode.store.getState().feedback.errore).toBeUndefined();

      // When: su una sessione non pronta dal vivo arriva un frame handshake genuinamente malformato
      const unreadyNode = createDeviceNode({
        identity: aliceDev,
        groupId,
        groupName: 'LiveRepair',
        certSig: aliceCert,
        ownDevices: ['dev_a1'],
        sessionsToClean,
        clock: () => now,
      });
      const unreadyTracker = trackRiceviPairwise(unreadyNode.sessions);
      unreadyNode.store.dispatch(
        statoGruppoRicevuto({
          ...statePayload,
          membri: [
            statePayload.membri[0],
            { ...statePayload.membri[1], online: false, deviceIds: [] },
          ],
        }),
      );
      unreadyNode.store.dispatch(codaDrenata());
      unreadyNode.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: bob.tacitusId,
          fromDeviceId: 'dev_b1',
          kind: 'handshake',
          body: '{}',
        }),
      );

      // Then: l'errore autentico dal vivo su canale non pronto mostra comunque il toast previsto
      await vi.waitFor(() => {
        expect(unreadyTracker.settledCount()).toBe(1);
        expect(unreadyNode.store.getState().feedback.errore).toBe(
          'Impossibile completare la protezione del gruppo.',
        );
      });
    } finally {
      sessionsToClean.forEach(s => s.eliminaTutti());
    }
  });

  it('regressione B1: sender_key dal vivo fallita entro 10s subito dopo handshake riuscito (senza sender_key precedente) attiva subito riparaPairwise', async () => {
    // Given: handshake completato con successo tra Alice e Bob ma nessuna sender_key ancora consegnata ad Alice
    const sessionsToClean: GestoreSessioniGruppo[] = [];
    try {
      const aliceDev: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
      const bobDev: LocalIdentity = { ...bob, deviceId: 'dev_b1' };
      const groupId = parseGroupId(generateGroupId());
      const [aliceCert, bobCert] = await Promise.all([
        sign(
          alice,
          groupMemberPayload(
            groupId,
            alice.tacitusId,
            alice.tacitusId,
            1n,
            'PostHandshakeRepair',
          ),
        ).then(toBase64Url),
        sign(
          alice,
          groupMemberPayload(
            groupId,
            alice.tacitusId,
            bob.tacitusId,
            1n,
            'PostHandshakeRepair',
          ),
        ).then(toBase64Url),
      ]);

      let now = 100_000;
      const wire: WirePacket[] = [];
      const aliceNode = createDeviceNode({
        identity: aliceDev,
        groupId,
        groupName: 'PostHandshakeRepair',
        certSig: aliceCert,
        ownDevices: ['dev_a1'],
        sessionsToClean,
        clock: () => now,
        onPairwise: pkt => wire.push(pkt),
      });
      const bobNode = createDeviceNode({
        identity: bobDev,
        groupId,
        groupName: 'PostHandshakeRepair',
        certSig: bobCert,
        ownDevices: ['dev_b1'],
        sessionsToClean,
        clock: () => now,
        onPairwise: pkt => wire.push(pkt),
      });
      const aliceTracker = trackRiceviPairwise(aliceNode.sessions);
      const bobTracker = trackRiceviPairwise(bobNode.sessions);

      const statePayload = {
        groupId,
        nome: 'PostHandshakeRepair',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
            deviceIds: ['dev_a1'],
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
            deviceIds: ['dev_b1'],
          },
        ],
        revoche: [],
      };
      aliceNode.store.dispatch(statoGruppoRicevuto(statePayload));
      bobNode.store.dispatch(statoGruppoRicevuto(statePayload));

      // Consegna SOLO i frame handshake, trattenendo tutte le sender_key
      let expectedAliceCalls = 0;
      let expectedBobCalls = 0;
      await vi.waitFor(async () => {
        for (const pkt of wire.splice(0)) {
          if (pkt.kind !== 'handshake') continue;
          if (pkt.toId === alice.tacitusId) {
            expectedAliceCalls += 1;
            aliceNode.store.dispatch(
              pairwiseGruppoRicevuto({
                groupId,
                fromId: pkt.fromId,
                fromDeviceId: pkt.fromDeviceId,
                kind: pkt.kind,
                body: pkt.body,
              }),
            );
          } else {
            expectedBobCalls += 1;
            bobNode.store.dispatch(
              pairwiseGruppoRicevuto({
                groupId,
                fromId: pkt.fromId,
                fromDeviceId: pkt.fromDeviceId,
                kind: pkt.kind,
                body: pkt.body,
              }),
            );
          }
        }
        await flushAsync();
        expect(wire.filter(p => p.kind === 'handshake')).toHaveLength(0);
        expect(aliceTracker.settledCount()).toBe(expectedAliceCalls);
        expect(bobTracker.settledCount()).toBe(expectedBobCalls);
        expect(
          aliceNode.sessions.prontaPairwise(groupId, bob.tacitusId, 'dev_b1'),
        ).toBe(true);
      });
      aliceNode.store.dispatch(codaDrenata());

      const riparaSpy = vi.spyOn(aliceNode.sessions, 'riparaPairwise');
      const decifraSpy = vi.spyOn(aliceNode.sessions, 'decifraMessaggio');
      vi.mocked(aliceNode.relay.inviaPairwiseGruppo).mockClear();

      // When: a 200ms dall'handshake un messaggio cifrato in volo genera ChiaveRicezioneGruppoAssenteError
      now += 200;
      aliceNode.store.dispatch(
        messaggioGruppoCifratoRicevuto({
          groupId,
          fromId: bob.tacitusId,
          fromDeviceId: 'dev_b1',
          body: JSON.stringify({ header: { key_id: 'in-flight-key' } }),
        }),
      );
      await vi.waitFor(() => {
        expect(decifraSpy).toHaveBeenCalledTimes(1);
      });
      await flushAsync();

      // Then: lastHandshakeGraceAt protegge l'handshake appena concluso finché la sender_key è in transito
      expect(riparaSpy).not.toHaveBeenCalled();

      // When: a 500ms dall'handshake (< 10s, ancora senza alcuna sender_key precedente) arriva una sender_key dal vivo fallita
      now += 300;
      expectedAliceCalls += 1;
      aliceNode.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: bob.tacitusId,
          fromDeviceId: 'dev_b1',
          kind: 'sender_key',
          body: '{"corrupted_after_handshake":true}',
        }),
      );
      await vi.waitFor(() => {
        expect(aliceTracker.settledCount()).toBe(expectedAliceCalls);
        expect(riparaSpy).toHaveBeenCalledTimes(1);
      });
      await flushAsync();

      // Then: riparaPairwise scatta subito senza blackout di 10s e senza toast di errore
      expect(riparaSpy).toHaveBeenCalledWith(
        aliceDev,
        groupId,
        bob.tacitusId,
        'dev_b1',
        true,
      );
      expect(aliceNode.relay.inviaPairwiseGruppo).toHaveBeenCalledWith(
        groupId,
        bob.tacitusId,
        'handshake',
        expect.any(String),
        'dev_b1',
      );
      expect(aliceNode.store.getState().feedback.errore).toBeUndefined();
    } finally {
      sessionsToClean.forEach(s => s.eliminaTutti());
    }
  });

  it('regressione B1: alternanza rogue di sender_key valida seguita da sender_key corrotta entro 10s rispetta comunque il cooldown su lastPairwiseRepairAt', async () => {
    // Given: sessione live pronta tra Alice e Bob con prima riparazione attivata a t=100_000
    const sessionsToClean: GestoreSessioniGruppo[] = [];
    try {
      const aliceDev: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
      const bobDev: LocalIdentity = { ...bob, deviceId: 'dev_b1' };
      const groupId = parseGroupId(generateGroupId());
      const [aliceCert, bobCert] = await Promise.all([
        sign(
          alice,
          groupMemberPayload(
            groupId,
            alice.tacitusId,
            alice.tacitusId,
            1n,
            'RogueCooldown',
          ),
        ).then(toBase64Url),
        sign(
          alice,
          groupMemberPayload(
            groupId,
            alice.tacitusId,
            bob.tacitusId,
            1n,
            'RogueCooldown',
          ),
        ).then(toBase64Url),
      ]);

      let now = 100_000;
      const wire: WirePacket[] = [];
      const aliceNode = createDeviceNode({
        identity: aliceDev,
        groupId,
        groupName: 'RogueCooldown',
        certSig: aliceCert,
        ownDevices: ['dev_a1'],
        sessionsToClean,
        clock: () => now,
        onPairwise: pkt => wire.push(pkt),
      });
      const bobNode = createDeviceNode({
        identity: bobDev,
        groupId,
        groupName: 'RogueCooldown',
        certSig: bobCert,
        ownDevices: ['dev_b1'],
        sessionsToClean,
        clock: () => now,
        onPairwise: pkt => wire.push(pkt),
      });
      const aliceTracker = trackRiceviPairwise(aliceNode.sessions);
      const bobTracker = trackRiceviPairwise(bobNode.sessions);

      const statePayload = {
        groupId,
        nome: 'RogueCooldown',
        creatoreId: alice.tacitusId,
        membri: [
          {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
            online: true,
            deviceIds: ['dev_a1'],
          },
          {
            tacitusId: bob.tacitusId,
            nickname: bob.nickname,
            epoca: 1,
            online: true,
            deviceIds: ['dev_b1'],
          },
        ],
        revoche: [],
      };
      aliceNode.store.dispatch(statoGruppoRicevuto(statePayload));
      bobNode.store.dispatch(statoGruppoRicevuto(statePayload));

      let expectedAliceCalls = 0;
      let expectedBobCalls = 0;
      const drainWire = async () => {
        await vi.waitFor(async () => {
          for (const pkt of wire.splice(0)) {
            if (pkt.toId === alice.tacitusId) {
              expectedAliceCalls += 1;
              aliceNode.store.dispatch(
                pairwiseGruppoRicevuto({
                  groupId,
                  fromId: pkt.fromId,
                  fromDeviceId: pkt.fromDeviceId,
                  kind: pkt.kind,
                  body: pkt.body,
                }),
              );
            } else {
              expectedBobCalls += 1;
              bobNode.store.dispatch(
                pairwiseGruppoRicevuto({
                  groupId,
                  fromId: pkt.fromId,
                  fromDeviceId: pkt.fromDeviceId,
                  kind: pkt.kind,
                  body: pkt.body,
                }),
              );
            }
          }
          await flushAsync();
          expect(wire).toHaveLength(0);
          expect(aliceTracker.settledCount()).toBe(expectedAliceCalls);
          expect(bobTracker.settledCount()).toBe(expectedBobCalls);
          expect(
            aliceNode.sessions.prontaPairwise(groupId, bob.tacitusId, 'dev_b1'),
          ).toBe(true);
          expect(
            bobNode.sessions.prontaPairwise(groupId, alice.tacitusId, 'dev_a1'),
          ).toBe(true);
        });
      };

      await drainWire();
      aliceNode.store.dispatch(codaDrenata());
      bobNode.store.dispatch(codaDrenata());

      const riparaSpy = vi.spyOn(aliceNode.sessions, 'riparaPairwise');

      // Primo sender_key corrotto a t=100_000 -> attiva riparazione #1 e imposta lastPairwiseRepairAt
      expectedAliceCalls += 1;
      aliceNode.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: bob.tacitusId,
          fromDeviceId: 'dev_b1',
          kind: 'sender_key',
          body: '{"rogue_corrupted":1}',
        }),
      );
      await vi.waitFor(() => {
        expect(aliceTracker.settledCount()).toBe(expectedAliceCalls);
        expect(riparaSpy).toHaveBeenCalledTimes(1);
      });

      // When: a t=101_000 il peer completa il re-handshake e consegna una sender_key VALIDA, poi a t=102_000 invia subito un'altra sender_key corrotta
      now = 101_000;
      const callsBeforeValidSk = aliceTracker.spy.mock.calls.length;
      await drainWire();
      const receivedValidSk = aliceTracker.spy.mock.calls
        .slice(callsBeforeValidSk)
        .some(call => call[3] === 'sender_key');
      expect(receivedValidSk).toBe(true);

      now = 102_000;
      expectedAliceCalls += 1;
      aliceNode.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: bob.tacitusId,
          fromDeviceId: 'dev_b1',
          kind: 'sender_key',
          body: '{"rogue_corrupted":2}',
        }),
      );
      await vi.waitFor(() => {
        expect(aliceTracker.settledCount()).toBe(expectedAliceCalls);
      });
      await flushAsync();

      // Then: la sender_key valida NON ha azzerato lastPairwiseRepairAt, quindi il cooldown di 10s blocca la riparazione #2
      expect(riparaSpy).toHaveBeenCalledTimes(1);
      expect(aliceNode.store.getState().feedback.errore).toBeUndefined();

      // When: scaduti i 10s (t=110_001), arriva un nuovo sender_key corrotto
      now = 110_001;
      expectedAliceCalls += 1;
      aliceNode.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: bob.tacitusId,
          fromDeviceId: 'dev_b1',
          kind: 'sender_key',
          body: '{"rogue_corrupted":3}',
        }),
      );
      await vi.waitFor(() => {
        expect(aliceTracker.settledCount()).toBe(expectedAliceCalls);
        expect(riparaSpy).toHaveBeenCalledTimes(2);
      });
      await flushAsync();

      // Then: dopo il cooldown la riparazione riprende normalmente
      expect(riparaSpy).toHaveBeenCalledTimes(2);
      expect(aliceNode.store.getState().feedback.errore).toBeUndefined();
    } finally {
      sessionsToClean.forEach(s => s.eliminaTutti());
    }
  });

  it('regressione I2: gemello proprio offline con dispositiviOnlinePerMembro[groupId][ownId] undefined non attiva riparaPairwise', async () => {
    // Given: dispositivo browser dev_a2 con presenzePerGruppo[groupId][ownId] === true ma dispositiviOnlinePerMembro[groupId][ownId] === undefined
    const sessionsToClean: GestoreSessioniGruppo[] = [];
    try {
      const browserId: LocalIdentity = { ...alice, deviceId: 'dev_a2' };
      const groupId = parseGroupId(generateGroupId());
      const certSig = toBase64Url(
        await sign(
          alice,
          groupMemberPayload(
            groupId,
            alice.tacitusId,
            alice.tacitusId,
            1n,
            'OfflineSibling',
          ),
        ),
      );
      const browser = createDeviceNode({
        identity: browserId,
        groupId,
        groupName: 'OfflineSibling',
        certSig,
        ownDevices: ['dev_a1', 'dev_a2'],
        sessionsToClean,
      });
      browser.sessions.sincronizzaMembri(
        browserId,
        groupId,
        [bob.tacitusId],
        undefined,
        ['dev_a1'],
      );
      browser.store.dispatch(presenzeGruppiAzzerate());
      browser.store.dispatch(
        gruppoSincronizzatoUnito({
          groupId,
          nome: 'OfflineSibling',
          creatoreId: alice.tacitusId,
          autorevole: true,
          presenze: {
            [alice.tacitusId]: true,
            [bob.tacitusId]: false,
          },
          messaggi: [],
        }),
      );
      expect(
        browser.store.getState().gruppi.dispositiviOnlinePerMembro[groupId]?.[
          alice.tacitusId
        ],
      ).toBeUndefined();
      expect(
        browser.store.getState().gruppi.presenzePerGruppo[groupId]?.[
          alice.tacitusId
        ],
      ).toBe(true);

      const tracker = trackRiceviPairwise(browser.sessions);
      const riparaSpy = vi.spyOn(browser.sessions, 'riparaPairwise');
      const staleSiblingSk = JSON.stringify({
        v: 1,
        type: 'sibling.sk',
        iv: toBase64Url(new Uint8Array(12).fill(3)),
        ct: toBase64Url(new Uint8Array(32).fill(6)),
      });

      // When: arriva una sibling.sk fallita dal gemello offline dev_a1 (messageHandlers)
      browser.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: alice.tacitusId,
          fromDeviceId: 'dev_a1',
          kind: 'sender_key',
          body: staleSiblingSk,
        }),
      );
      await vi.waitFor(() => {
        expect(tracker.settledCount()).toBe(1);
      });
      await flushAsync();

      // Then: il fallback su presenzePerGruppo[groupId][ownId] è bloccato e riparaPairwise non viene chiamato
      expect(riparaSpy).not.toHaveBeenCalled();
      expect(browser.store.getState().feedback.errore).toBeUndefined();

      // When: schedulePairwiseRepair (membershipHandlers) accoda una verifica dietro un task pairwise e allo scattare dispositiviOnlinePerMembro[groupId][ownId] è undefined con presenzePerGruppo[groupId][ownId] === true
      browser.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: alice.tacitusId,
          fromDeviceId: 'dev_a1',
          kind: 'sender_key',
          body: staleSiblingSk,
        }),
      );
      browser.store.dispatch(
        membroGruppoOnlineRicevuto({
          groupId,
          membro: {
            tacitusId: alice.tacitusId,
            nickname: alice.nickname,
            epoca: 1,
          },
          deviceId: 'dev_a1',
        }),
      );
      browser.store.dispatch(presenzeGruppiAzzerate());
      browser.store.dispatch(
        gruppoSincronizzatoUnito({
          groupId,
          nome: 'OfflineSibling',
          creatoreId: alice.tacitusId,
          autorevole: true,
          presenze: {
            [alice.tacitusId]: true,
            [bob.tacitusId]: false,
          },
          messaggi: [],
        }),
      );
      await vi.waitFor(() => {
        expect(tracker.settledCount()).toBe(2);
      });
      await flushAsync();

      // Then: nemmeno il task accodato di schedulePairwiseRepair considera online il gemello offline
      expect(riparaSpy).not.toHaveBeenCalled();
      expect(browser.store.getState().feedback.errore).toBeUndefined();
    } finally {
      sessionsToClean.forEach(s => s.eliminaTutti());
    }
  });

  it('regressione I4: frame pairwise bufferizzati [stale sibling.sk, valid sibling.offer] (pendingPairwiseTasks === 2) non attivano riparaPairwise prematuro sul primo frame', async () => {
    // Given: mobile dev_a1 emette una sibling.offer valida per browser dev_a2; browser si riconnette e bufferizza [stale sibling.sk, valid sibling.offer]
    const sessionsToClean: GestoreSessioniGruppo[] = [];
    try {
      const mobileId: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
      const browserId: LocalIdentity = { ...alice, deviceId: 'dev_a2' };
      const groupId = parseGroupId(generateGroupId());
      const certSig = toBase64Url(
        await sign(
          alice,
          groupMemberPayload(
            groupId,
            alice.tacitusId,
            alice.tacitusId,
            1n,
            'BufferedOrder',
          ),
        ),
      );
      const mobile = createDeviceNode({
        identity: mobileId,
        groupId,
        groupName: 'BufferedOrder',
        certSig,
        ownDevices: ['dev_a1', 'dev_a2'],
        sessionsToClean,
      });
      mobile.store.dispatch(
        statoGruppoRicevuto({
          groupId,
          nome: 'BufferedOrder',
          creatoreId: alice.tacitusId,
          membri: [
            {
              tacitusId: alice.tacitusId,
              nickname: alice.nickname,
              epoca: 1,
              online: true,
              deviceIds: ['dev_a1'],
            },
            {
              tacitusId: bob.tacitusId,
              nickname: bob.nickname,
              epoca: 1,
              online: false,
              deviceIds: [],
            },
          ],
          revoche: [],
        }),
      );
      await vi.waitFor(() => {
        expect(
          mobile.sent.some(
            p =>
              p.toId === alice.tacitusId &&
              p.toDeviceId === 'dev_a2' &&
              p.kind === 'handshake',
          ),
        ).toBe(true);
      });
      const validSiblingOffer = mobile.sent.find(
        p =>
          p.toId === alice.tacitusId &&
          p.toDeviceId === 'dev_a2' &&
          p.kind === 'handshake',
      )!;

      const freshBrowser = createDeviceNode({
        identity: browserId,
        groupId,
        groupName: 'BufferedOrder',
        certSig,
        ownDevices: ['dev_a1', 'dev_a2'],
        sessionsToClean,
      });
      const browserTracker = trackRiceviPairwise(freshBrowser.sessions);
      const riparaSpy = vi.spyOn(freshBrowser.sessions, 'riparaPairwise');
      const staleSiblingSk = JSON.stringify({
        v: 1,
        type: 'sibling.sk',
        iv: toBase64Url(new Uint8Array(12).fill(5)),
        ct: toBase64Url(new Uint8Array(32).fill(8)),
      });

      // When: browser bufferizza [stale sibling.sk, valid sibling.offer] durante pendingReconnectSync e poi riceve group.state con dev_a1 online
      freshBrowser.store.dispatch(relayConnesso());
      freshBrowser.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: alice.tacitusId,
          fromDeviceId: 'dev_a1',
          kind: 'sender_key',
          body: staleSiblingSk,
        }),
      );
      freshBrowser.store.dispatch(
        pairwiseGruppoRicevuto({
          groupId,
          fromId: alice.tacitusId,
          fromDeviceId: 'dev_a1',
          kind: 'handshake',
          body: validSiblingOffer.body,
        }),
      );
      freshBrowser.store.dispatch(
        statoGruppoRicevuto({
          groupId,
          nome: 'BufferedOrder',
          creatoreId: alice.tacitusId,
          membri: [
            {
              tacitusId: alice.tacitusId,
              nickname: alice.nickname,
              epoca: 1,
              online: true,
              deviceIds: ['dev_a1', 'dev_a2'],
            },
            {
              tacitusId: bob.tacitusId,
              nickname: bob.nickname,
              epoca: 1,
              online: false,
              deviceIds: [],
            },
          ],
          revoche: [],
        }),
      );
      await vi.waitFor(() => {
        expect(browserTracker.settledCount()).toBe(2);
        expect(
          freshBrowser.sessions.prontaPairwise(
            groupId,
            alice.tacitusId,
            'dev_a1',
          ),
        ).toBe(true);
      });
      await flushAsync();

      // Then: il primo frame (stale sibling.sk) non ha invocato riparaPairwise(..., force=true) né emesso una sibling.offer incrociata
      const forcedRepairs = riparaSpy.mock.calls.filter(
        call => call[4] === true,
      );
      expect(forcedRepairs).toHaveLength(0);
      const sentHandshakeTypes = freshBrowser.sent
        .filter(p => p.kind === 'handshake')
        .map(p => (JSON.parse(p.body) as { type: string }).type);
      expect(sentHandshakeTypes).toEqual(['sibling.answer']);
      expect(freshBrowser.store.getState().feedback.errore).toBeUndefined();
    } finally {
      sessionsToClean.forEach(s => s.eliminaTutti());
    }
  });
});

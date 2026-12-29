import { beforeAll, describe, expect, it, vi } from 'vitest';
import { initProtocolForTest } from '../../../infrastructure/protocol/initProtocolForTest';
import { createIdentity } from '../../../infrastructure/identity/identityProvider';
import { parseGroupId, type Gruppo } from '../../../domain/gruppi';
import { generateGroupId } from '../../../infrastructure/protocol/protocolAdapter';
import {
  leggiIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import { leggiRelay } from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import { createSessioniGruppo } from '../../../infrastructure/secure-session/sessioniGruppo';
import { createSessioniSicure } from '../../../infrastructure/secure-session/sessioniSicure';
import { bozzaAggiornata } from '../../store/conversazioniSlice';
import {
  codaDrenata,
  contattoAssociato,
  handshakeRicevuto,
  invioMessaggioRichiesto,
  messaggioCifratoRicevuto,
  messaggioGruppoCifratoRicevuto,
  relayConnesso,
} from '../../store/eventi';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import { gruppoCreato } from '../../store/gruppiSlice';
import { consensoFotoCambiato } from '../../store/albumSlice';
import {
  modificaRichiesta,
  sondaggioRichiesto,
  votoRichiesto,
} from '../../store/modifiche';
import { createAppStore, createTestStore } from '../../store/store';
import type { ApplicationPorts, PersistencePort } from '../applicationPorts';

const createStubRelay = (
  overrides: Partial<RelayCommands> = {},
): RelayCommands => ({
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
  inviaMessaggio: vi.fn(() => 'req-msg'),
  uniscitiAlGruppo: vi.fn(),
  inviaInvitoGruppo: vi.fn(),
  annullaInvitoGruppo: vi.fn(),
  rispondiInvitoGruppo: vi.fn(),
  rimuoviMembroGruppo: vi.fn(),
  eliminaGruppo: vi.fn(),
  abbandonaGruppo: vi.fn(),
  inviaPairwiseGruppo: vi.fn(),
  inviaMessaggioGruppo: vi.fn(() => 'req-group-msg'),
  iscriviPush: vi.fn(),
  disiscriviPush: vi.fn(),
  ...overrides,
});

const createStubPersistence = (): PersistencePort & {
  enqueueStateSave: ReturnType<typeof vi.fn>;
} => ({
  enqueueStateSave: vi.fn(async () => undefined),
  loadPendingMigration: vi.fn(async () => undefined),
  deletePendingMigration: vi.fn(async () => undefined),
  updateStoredIdentityNickname: vi.fn(async () => undefined),
});

describe('ApplicationPorts — isolamento multi-store senza singleton globali', () => {
  beforeAll(() => {
    initProtocolForTest();
    rimuoviIdentitaLocale();
  });

  it('isola le proposte private dagli allegati di gruppo con lo stesso ID in due store', async () => {
    // Given
    const [alice, bob] = await Promise.all([
      createIdentity('alice'),
      createIdentity('bob'),
    ]);
    const groupId = parseGroupId(generateGroupId());
    const id = crypto.randomUUID();
    const group: Gruppo = {
      groupId,
      nome: 'Viaggio',
      stato: 'attivo',
      creatoreId: alice.tacitusId,
      epocaCorrente: 1,
      certificatoMembro: {
        creatoreNickname: 'alice',
        creatorePublicKey: 'key',
        firma: 'sig',
        epoca: 1,
      },
      membri: Object.fromEntries(
        [alice, bob].map(({ tacitusId, nickname }) => [
          tacitusId,
          { tacitusId, nickname, epoca: 1 },
        ]),
      ),
      revoche: {},
      invitatiInAttesa: {},
      messaggi: [],
      bozza: '',
      nonLetti: 0,
    };
    const setup = (identity: typeof alice, peer: typeof bob, now: number) => {
      const relay = createStubRelay();
      const persistence = createStubPersistence();
      const secureSessions = createSessioniSicure(vi.fn());
      const groupSessions = createSessioniGruppo(vi.fn());
      const message = (caption: string) => ({
        message_id: crypto.randomUUID(),
        created_at: now,
        text: '',
        content: JSON.stringify({
          type: 'chat.attachment',
          id,
          caption,
          sizes: [26],
          blocks: [
            { sha256: 'a'.repeat(43), key: 'b'.repeat(43), iv: 'c'.repeat(16) },
          ],
        }),
      });
      vi.spyOn(secureSessions, 'decifra').mockReturnValue(message('Privato'));
      vi.spyOn(secureSessions, 'cifraContenuto').mockImplementation(
        (_, content) => content,
      );
      vi.spyOn(groupSessions, 'decifraMessaggio').mockReturnValue(
        message('Gruppo'),
      );
      const attachments = {
        canRestore: () => true,
        mediaReady: () => true,
        pendingAttachments: vi.fn(async () => []),
        commitAttachment: vi.fn(async () => undefined),
        deleteAttachment: vi.fn(async () => undefined),
        deleteContactAlbums: vi.fn(async () => undefined),
        announceLocalSyncedAsset: vi.fn(async () => true),
        hasLocalAttachment: vi.fn(async () => false),
        transferBlocks: vi.fn(async () => undefined),
        storeCompletedAttachment: vi.fn(async () => undefined),
        stageUpload: vi.fn(),
      };
      const seed = createTestStore({ connessioneRelay: 'online' });
      seed.dispatch(
        identitaLocaleDisponibile({
          tacitusId: identity.tacitusId,
          nickname: identity.nickname,
        }),
      );
      seed.dispatch(gruppoCreato(group));
      seed.dispatch(
        contattoAssociato({
          tacitusId: peer.tacitusId,
          nickname: peer.nickname,
          online: true,
        }),
      );
      const store = createAppStore(
        {
          getIdentity: () => identity,
          getRelay: () => relay,
          secureSessions,
          groupSessions,
          persistence,
          attachments,
          clock: () => now,
        },
        seed.getState(),
      );
      store.dispatch(codaDrenata());
      return { store, relay, attachments, secureSessions };
    };
    const a = setup(alice, bob, 111_000);
    const b = setup(bob, alice, 222_000);
    // When
    a.store.dispatch(
      messaggioCifratoRicevuto({ tacitusId: bob.tacitusId, body: 'privato' }),
    );
    b.store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        body: 'gruppo',
      }),
    );
    // Then
    await vi.waitFor(() => {
      expect(a.store.getState().album.offerte[bob.tacitusId]?.id).toBe(id);
      expect(
        b.store.getState().gruppi.perGruppo[groupId].messaggi,
      ).toMatchObject([{ id, testo: 'Gruppo' }]);
    });
    expect(a.attachments.transferBlocks).not.toHaveBeenCalled();
    expect(b.attachments.storeCompletedAttachment).toHaveBeenCalledWith(
      bob,
      expect.objectContaining({ scope: 'gruppo' }),
      expect.anything(),
    );
    expect(a.store.getState().gruppi.perGruppo[groupId].messaggi).toEqual([]);
    expect(b.store.getState().album.offerte).toEqual({});
    a.store.dispatch(
      consensoFotoCambiato({ tacitusId: bob.tacitusId, consenso: 'allow' }),
    );
    await vi.waitFor(() =>
      expect(
        a.store.getState().conversazioni.perContatto[bob.tacitusId]?.messaggi,
      ).toMatchObject([{ id, testo: 'Privato' }]),
    );
    expect(a.attachments.storeCompletedAttachment).toHaveBeenCalledWith(
      alice,
      expect.objectContaining({ scope: 'contatto' }),
      expect.anything(),
    );
    expect(a.secureSessions.cifraContenuto).toHaveBeenCalledWith(
      bob.tacitusId,
      expect.stringContaining('album.answer'),
      111_000,
    );
    expect(a.relay.inviaMessaggio).toHaveBeenCalledOnce();
    expect(b.relay.inviaMessaggio).not.toHaveBeenCalled();
    expect(a.attachments.deleteAttachment).toHaveBeenCalledOnce();
    expect(b.attachments.deleteAttachment).toHaveBeenCalledOnce();
    expect(() => leggiIdentitaLocale()).toThrow();
    expect(() => leggiRelay()).toThrow();
  });

  it('esegue due store indipendenti (Alice e Bob) in parallelo con porte iniettate e zero mutazioni globali', async () => {
    // Given: nessuna identità o relay globale registrato
    expect(() => leggiIdentitaLocale()).toThrow('Identità locale assente.');
    expect(() => leggiRelay()).toThrow(
      'Connessione non ancora pronta. Attendi un istante e riprova.',
    );

    const alice = await createIdentity('alice');
    const bob = await createIdentity('bob');

    let aliceRelayRef: RelayCommands;
    let bobRelayRef: RelayCommands;

    const alicePersistence = createStubPersistence();
    const bobPersistence = createStubPersistence();

    const aliceSecureSessions = createSessioniSicure(
      (tacitusId, body, toDeviceId) =>
        aliceRelayRef.inviaHandshake(tacitusId, body, toDeviceId),
    );
    const bobSecureSessions = createSessioniSicure(
      (tacitusId, body, toDeviceId) =>
        bobRelayRef.inviaHandshake(tacitusId, body, toDeviceId),
    );
    const aliceGroupSessions = createSessioniGruppo(
      (groupId, toId, kind, body, toDeviceId) =>
        aliceRelayRef.inviaPairwiseGruppo(
          groupId,
          toId,
          kind,
          body,
          toDeviceId,
        ),
    );
    const bobGroupSessions = createSessioniGruppo(
      (groupId, toId, kind, body, toDeviceId) =>
        bobRelayRef.inviaPairwiseGruppo(groupId, toId, kind, body, toDeviceId),
    );

    const alicePorts: ApplicationPorts = {
      getIdentity: () => alice,
      getRelay: () => aliceRelayRef,
      secureSessions: aliceSecureSessions,
      groupSessions: aliceGroupSessions,
      persistence: alicePersistence,
      messageVisibility: { isMessageVisibleInViewport: () => false },
      clock: () => 111_000,
    };
    const bobPorts: ApplicationPorts = {
      getIdentity: () => bob,
      getRelay: () => bobRelayRef,
      secureSessions: bobSecureSessions,
      groupSessions: bobGroupSessions,
      persistence: bobPersistence,
      messageVisibility: { isMessageVisibleInViewport: () => true },
      clock: () => 222_000,
    };

    const aliceStore = createAppStore(alicePorts);
    const bobStore = createAppStore(bobPorts);

    aliceRelayRef = createStubRelay({
      inviaHandshake: (_to, body) => {
        bobStore.dispatch(
          handshakeRicevuto({
            tacitusId: alice.tacitusId,
            body,
            fromDeviceId: alice.deviceId,
          }),
        );
      },
      inviaMessaggio: (_to, body) => {
        bobStore.dispatch(
          messaggioCifratoRicevuto({
            tacitusId: alice.tacitusId,
            body,
            fromDeviceId: alice.deviceId,
          }),
        );
        return 'alice-msg-req';
      },
    });
    bobRelayRef = createStubRelay({
      inviaHandshake: (_to, body) => {
        aliceStore.dispatch(
          handshakeRicevuto({
            tacitusId: bob.tacitusId,
            body,
            fromDeviceId: bob.deviceId,
          }),
        );
      },
      inviaMessaggio: (_to, body) => {
        aliceStore.dispatch(
          messaggioCifratoRicevuto({
            tacitusId: bob.tacitusId,
            body,
            fromDeviceId: bob.deviceId,
          }),
        );
        return 'bob-msg-req';
      },
    });

    // When: entrambi gli store si connettono, negoziano Double Ratchet e si scambiano messaggi cifrati
    aliceStore.dispatch(
      identitaLocaleDisponibile({
        tacitusId: alice.tacitusId,
        nickname: alice.nickname,
      }),
    );
    bobStore.dispatch(
      identitaLocaleDisponibile({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
      }),
    );

    aliceStore.dispatch(relayConnesso());
    bobStore.dispatch(relayConnesso());
    aliceStore.dispatch(codaDrenata());
    bobStore.dispatch(codaDrenata());

    aliceStore.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: true,
        devices: bob.deviceId ? [bob.deviceId] : [],
      }),
    );
    bobStore.dispatch(
      contattoAssociato({
        tacitusId: alice.tacitusId,
        nickname: alice.nickname,
        online: true,
        devices: alice.deviceId ? [alice.deviceId] : [],
      }),
    );

    await vi.waitFor(() => {
      expect(aliceStore.getState().sessioniSicure[bob.tacitusId]).toBe(
        'pronta',
      );
      expect(bobStore.getState().sessioniSicure[alice.tacitusId]).toBe(
        'pronta',
      );
    });

    aliceStore.dispatch(
      bozzaAggiornata({ tacitusId: bob.tacitusId, bozza: 'Ciao Bob da Alice' }),
    );
    aliceStore.dispatch(invioMessaggioRichiesto(bob.tacitusId));

    await vi.waitFor(() => {
      expect(
        bobStore.getState().conversazioni.perContatto[alice.tacitusId]
          ?.messaggi,
      ).toHaveLength(1);
    });

    bobStore.dispatch(
      bozzaAggiornata({
        tacitusId: alice.tacitusId,
        bozza: 'Ciao Alice da Bob',
      }),
    );
    bobStore.dispatch(invioMessaggioRichiesto(alice.tacitusId));

    await vi.waitFor(() => {
      expect(
        aliceStore.getState().conversazioni.perContatto[bob.tacitusId]
          ?.messaggi,
      ).toHaveLength(2);
    });

    // Then: messaggi scambiati con clock isolato per store, persistenza isolata e zero singleton globali toccati
    const aliceMsgs =
      aliceStore.getState().conversazioni.perContatto[bob.tacitusId].messaggi;
    const bobMsgs =
      bobStore.getState().conversazioni.perContatto[alice.tacitusId].messaggi;

    expect(aliceMsgs.map(m => [m.direzione, m.testo, m.creatoIl])).toEqual([
      ['inviato', 'Ciao Bob da Alice', 111_000],
      ['ricevuto', 'Ciao Alice da Bob', 222_000],
    ]);
    expect(bobMsgs.map(m => [m.direzione, m.testo, m.creatoIl])).toEqual([
      ['ricevuto', 'Ciao Bob da Alice', 111_000],
      ['inviato', 'Ciao Alice da Bob', 222_000],
    ]);

    // When
    aliceStore.dispatch(
      modificaRichiesta({
        target: { scope: 'contatto', tacitusId: bob.tacitusId },
        messageId: aliceMsgs[0].id,
        testo: 'Ciao Bob, a presto!',
      }),
    );

    // Then
    const updated =
      bobStore.getState().conversazioni.perContatto[alice.tacitusId].messaggi;
    expect(updated).toEqual([
      { ...bobMsgs[0], testo: 'Ciao Bob, a presto!', modificatoIl: 111_000 },
      bobMsgs[1],
    ]);

    await vi.waitFor(() => {
      expect(alicePersistence.enqueueStateSave).toHaveBeenCalled();
      expect(bobPersistence.enqueueStateSave).toHaveBeenCalled();
    });
    expect(alicePersistence.enqueueStateSave.mock.calls[0][0]).toBe(alice);
    expect(bobPersistence.enqueueStateSave.mock.calls[0][0]).toBe(bob);

    // Zero global singleton mutations
    expect(() => leggiIdentitaLocale()).toThrow('Identità locale assente.');
    expect(() => leggiRelay()).toThrow(
      'Connessione non ancora pronta. Attendi un istante e riprova.',
    );

    aliceSecureSessions.eliminaTutte();
    bobSecureSessions.eliminaTutte();
  });

  it('recapita il sondaggio e le variazioni di voto tra due store con Sender Key reali', async () => {
    // Given
    const [alice, bob] = await Promise.all([
      createIdentity('alice'),
      createIdentity('bob'),
    ]);
    const groupId = parseGroupId(generateGroupId());
    const pending: Array<() => Promise<unknown>> = [];
    const aliceKeys = createSessioniGruppo((gid, _, kind, body) => {
      pending.push(() =>
        bobKeys.riceviPairwise(bob, gid, alice.tacitusId, kind, body),
      );
    });
    const bobKeys = createSessioniGruppo((gid, _, kind, body) => {
      pending.push(() =>
        aliceKeys.riceviPairwise(alice, gid, bob.tacitusId, kind, body),
      );
    });
    aliceKeys.sincronizzaMembri(alice, groupId, [bob.tacitusId]);
    bobKeys.sincronizzaMembri(bob, groupId, [alice.tacitusId]);
    while (pending.length) await pending.shift()!();
    const group: Gruppo = {
      groupId,
      nome: 'Viaggio',
      stato: 'attivo',
      creatoreId: alice.tacitusId,
      epocaCorrente: 1,
      certificatoMembro: {
        creatoreNickname: 'alice',
        creatorePublicKey: 'key',
        firma: 'sig',
        epoca: 1,
      },
      membri: Object.fromEntries(
        [alice, bob].map(({ tacitusId, nickname }) => [
          tacitusId,
          { tacitusId, nickname, epoca: 1 },
        ]),
      ),
      revoche: {},
      invitatiInAttesa: {},
      messaggi: [],
      bozza: '',
      nonLetti: 0,
    };
    const aliceRelay = createStubRelay();
    const bobRelay = createStubRelay();
    const setup = (
      identity: typeof alice,
      groupSessions: typeof aliceKeys,
      relay: RelayCommands,
    ) => {
      const store = createTestStore(
        { connessioneRelay: 'online' },
        {
          getIdentity: () => identity,
          groupSessions,
          getRelay: () => relay,
          persistence: createStubPersistence(),
          clock: () => 100,
        },
      );
      store.dispatch(
        identitaLocaleDisponibile({
          tacitusId: identity.tacitusId,
          nickname: identity.nickname,
        }),
      );
      store.dispatch(gruppoCreato(group));
      return store;
    };
    const a = setup(alice, aliceKeys, aliceRelay);
    const b = setup(bob, bobKeys, bobRelay);
    const question = 'Quale destinazione?';
    const options = ['Berlino', 'Madrid'];

    // When
    a.dispatch(sondaggioRichiesto({ groupId, question, options }));
    const [, ciphertext] = vi.mocked(aliceRelay.inviaMessaggioGruppo).mock
      .calls[0];
    b.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: alice.tacitusId,
        body: ciphertext,
      }),
    );
    await vi.waitFor(() =>
      expect(b.getState().gruppi.perGruppo[groupId].messaggi).toHaveLength(1),
    );
    const messageId = b.getState().gruppi.perGruppo[groupId].messaggi[0].id;
    b.dispatch(votoRichiesto({ groupId, messageId, scelta: 1 }));
    b.dispatch(votoRichiesto({ groupId, messageId, scelta: 0 }));
    const votes = vi.mocked(bobRelay.inviaMessaggioGruppo).mock.calls;
    for (const [, body] of votes) {
      a.dispatch(
        messaggioGruppoCifratoRicevuto({
          groupId,
          fromId: bob.tacitusId,
          body,
        }),
      );
    }

    // Then
    expect(ciphertext).not.toContain(question);
    expect(ciphertext).not.toContain('Berlino');
    expect(votes).toHaveLength(2);
    for (const [, body] of votes) expect(body).not.toContain(messageId);
    await vi.waitFor(() =>
      expect(
        a.getState().gruppi.perGruppo[groupId].messaggi[0].sondaggio?.voti,
      ).toEqual({ [bob.tacitusId]: { scelta: 0, votatoIl: 101 } }),
    );
    expect(
      b.getState().gruppi.perGruppo[groupId].messaggi[0].sondaggio,
    ).toEqual(a.getState().gruppi.perGruppo[groupId].messaggi[0].sondaggio);
    aliceKeys.eliminaTutti();
    bobKeys.eliminaTutti();
  });

  it('mantiene retrocompatibilità per createTestStore(preloadedState?) e abilita porte iniettate con createTestStore(preloadedState, ports)', async () => {
    // Given / When: 0-arg e 1-arg createTestStore senza listener side-effects
    const plainStore = createTestStore();
    const preloadedStore = createTestStore({
      connessioneRelay: 'online',
    });

    // Then
    expect(plainStore.getState().connessioneRelay).toBe('offline');
    expect(preloadedStore.getState().connessioneRelay).toBe('online');

    // Given / When: 2-arg createTestStore con porte isolate (persistence + identity)
    const alice = await createIdentity('alice_test');
    const customPersistence = createStubPersistence();
    const wiredStore = createTestStore(
      { connessioneRelay: 'online' },
      {
        getIdentity: () => alice,
        persistence: customPersistence,
      },
    );
    wiredStore.dispatch(
      identitaLocaleDisponibile({
        tacitusId: alice.tacitusId,
        nickname: alice.nickname,
      }),
    );
    wiredStore.dispatch(
      contattoAssociato({
        tacitusId: alice.tacitusId,
        nickname: 'peer',
        online: true,
      }),
    );

    // Then: il listener di persistenza ha usato le porte iniettate senza toccare singleton globali
    await vi.waitFor(() => {
      expect(customPersistence.enqueueStateSave).toHaveBeenCalled();
    });
    expect(customPersistence.enqueueStateSave.mock.calls[0][0]).toBe(alice);
    expect(() => leggiIdentitaLocale()).toThrow('Identità locale assente.');
  });
});

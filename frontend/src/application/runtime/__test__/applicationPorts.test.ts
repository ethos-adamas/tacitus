import { beforeAll, describe, expect, it, vi } from 'vitest';
import { initProtocolForTest } from '../../../infrastructure/protocol/initProtocolForTest';
import { createIdentity } from '../../../infrastructure/identity/identityProvider';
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
  relayConnesso,
} from '../../store/eventi';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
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

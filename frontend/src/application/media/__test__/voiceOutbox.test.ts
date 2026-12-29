import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  HYBRID_PUBLIC_KEY_BYTES,
  HYBRID_SIGNATURE_BYTES,
} from '../../../infrastructure/protocol/protocolAdapter';
import { defaultApplicationPorts } from '../../runtime/applicationPorts';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import type { LocalIdentity } from '../../../infrastructure/identity/localIdentityTypes';
import {
  impostaMediaToken,
  azzeraMediaToken,
} from '../../../infrastructure/media/mediaSessionToken';
import * as voiceServer from '../../../infrastructure/media/voiceBlobClient';
import * as cache from '../../../infrastructure/persistence/voiceCache';
import * as persistence from '../../../infrastructure/persistence/localPersistence';
import { parsePersistedState } from '../../../infrastructure/persistence/snapshotCodec';
import { bozzaAggiornata } from '../../store/conversazioniSlice';
import {
  contattoAssociato,
  sessioneSicuraStabilita,
  messaggioConfermatoRelay,
  messaggioGruppoConfermatoRelay,
  erroreMessaggioGruppoRelayRicevuto,
  erroreMessaggioRelayRicevuto,
  invioMessaggioRichiesto,
  invioMessaggioGruppoRichiesto,
  relayConnesso,
  relayDisconnesso,
  statoApplicazioneBloccato,
} from '../../store/eventi';
import { gruppoCreato, prontezzaGruppoCambiata } from '../../store/gruppiSlice';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import { outboxCaricata, outboxRimossa } from '../../store/outboxSlice';
import { createAppStore, createTestStore } from '../../store/store';
import { sendVoiceMessage } from '../voiceOutbox';

const alice = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const bob = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
const clip = {
  mimeType: 'audio/webm',
  bytes: new Uint8Array([5, 8, 2, 1]),
  durationMs: 1200,
  waveform: [12, 81, 62, 4],
};
const serverBlobId = 'server_blob_id_0123456789abcdef';
const createOfflineStore = () => {
  const store = createTestStore();
  store.dispatch(
    identitaLocaleDisponibile({ nickname: 'Alice', tacitusId: alice }),
  );
  store.dispatch(
    contattoAssociato({
      tacitusId: bob,
      nickname: 'Bob',
      online: false,
      peerFeatures: ['offline_delivery'],
    }),
  );
  store.dispatch(
    bozzaAggiornata({ tacitusId: bob, bozza: 'prossimo messaggio' }),
  );
  store.dispatch(
    gruppoCreato({
      groupId,
      nome: 'Amici',
      creatoreId: alice,
      stato: 'attivo',
      epocaCorrente: 1,
      certificatoMembro: {
        creatoreNickname: 'Alice',
        creatorePublicKey: toBase64Url(new Uint8Array(HYBRID_PUBLIC_KEY_BYTES)),
        epoca: 1,
        firma: toBase64Url(new Uint8Array(HYBRID_SIGNATURE_BYTES)),
      },
      membri: {},
      invitatiInAttesa: {},
      revoche: {},
      messaggi: [],
      bozza: 'altra bozza',
      nonLetti: 0,
    }),
  );
  return store;
};

describe('coda dei messaggi vocali', () => {
  let identity: LocalIdentity;
  const recordings = new Map<string, Uint8Array>();
  beforeEach(async () => {
    const storageKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const { privateKey } = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
    identity = {
      provider: 'browser',
      nickname: 'Alice',
      tacitusId: alice,
      privateKey,
      storageKey,
      publicKey: new Uint8Array(65),
    };
    memorizzaIdentitaLocale(identity);
    vi.spyOn(cache, 'saveQueuedVoiceBlob').mockImplementation(
      async (_, id, bytes) => {
        recordings.set(id, new Uint8Array(bytes));
      },
    );
    vi.spyOn(cache, 'loadQueuedVoiceBlob').mockImplementation(async (_, id) =>
      recordings.get(id),
    );
    vi.spyOn(cache, 'deleteQueuedVoiceBlob').mockImplementation(
      async (_, id) => {
        recordings.delete(id);
      },
    );
    vi.spyOn(persistence, 'enqueueStateSave').mockResolvedValue();
  });
  afterEach(() => {
    vi.useRealTimers();
    recordings.clear();
    rimuoviIdentitaLocale();
    azzeraMediaToken();
    vi.restoreAllMocks();
  });

  it.each([
    { group: false, voice: true },
    { group: true, voice: true },
    { group: false, voice: false },
    { group: true, voice: false },
  ])(
    'mantiene lo stesso messaggio fino alla conferma dopo coda piena e riavvio senza ACK (%j)',
    async ({ group, voice }) => {
      // Given
      const offline = createAppStore(
        undefined,
        createOfflineStore().getState(),
      );
      if (voice)
        await sendVoiceMessage(
          identity,
          group ? { groupId } : { contattoId: bob },
          clip,
          offline.dispatch,
        );
      else
        offline.dispatch(
          group
            ? invioMessaggioGruppoRichiesto(groupId)
            : invioMessaggioRichiesto(bob),
        );
      const [item] = offline.getState().outbox.items;
      const ready = group
        ? prontezzaGruppoCambiata({ groupId, pronto: true })
        : sessioneSicuraStabilita(bob);
      const ack = group
        ? messaggioGruppoConfermatoRelay
        : messaggioConfermatoRelay;
      const reject = group
        ? erroreMessaggioGruppoRelayRicevuto
        : erroreMessaggioRelayRicevuto;
      let counter = 0;
      const send = vi.fn(() => 'req-' + ++counter);
      const relay = {
        inviaMessaggio: send,
        inviaMessaggioGruppo: send,
      } as unknown as RelayCommands;
      const ports = { getRelay: () => relay };
      const encrypt = vi.fn(
        (_id: string, _body: string, _time: number, messageId?: string) =>
          messageId!,
      );
      vi.spyOn(
        defaultApplicationPorts.secureSessions,
        'cifra',
      ).mockImplementation(encrypt);
      vi.spyOn(
        defaultApplicationPorts.secureSessions,
        'cifraContenuto',
      ).mockImplementation(encrypt);
      vi.spyOn(
        defaultApplicationPorts.groupSessions,
        'cifraMessaggio',
      ).mockImplementation(encrypt);
      vi.spyOn(
        defaultApplicationPorts.groupSessions,
        'cifraContenuto',
      ).mockImplementation(encrypt);
      const upload = vi
        .spyOn(voiceServer, 'uploadEncryptedVoiceBlob')
        .mockResolvedValue({
          blobId: serverBlobId,
          sizeBytes: 20,
          expiresAt: 100000,
        });
      const store = createAppStore(ports, {
        ...offline.getState(),
        connessioneRelay: 'online',
      });
      impostaMediaToken('session-token');
      store.dispatch(ready);
      if (voice) store.dispatch(outboxCaricata([item]));
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      store.dispatch(ready);
      expect(send).toHaveBeenCalledOnce();

      // When
      vi.useFakeTimers();
      store.dispatch(
        reject({ richiesta: 'req-1', codice: 'offline_queue_full' }),
      );

      // Then
      const state = store.getState();
      const chat = group
        ? state.gruppi.perGruppo[groupId]
        : state.conversazioni.perContatto[bob];
      expect(chat.messaggi).toHaveLength(1);
      expect(chat.messaggi[0].id).toBe(item.id);
      expect(chat.bozza).toBe(
        voice ? (group ? 'altra bozza' : 'prossimo messaggio') : '',
      );
      expect(state.outbox.items).toMatchObject([{ id: item.id }]);
      if (voice) expect(recordings.has(item.id)).toBe(true);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(send).toHaveBeenCalledTimes(2);

      // When
      store.dispatch(relayDisconnesso());
      const snapshot = vi
        .mocked(persistence.enqueueStateSave)
        .mock.calls.at(-1)![1];
      const pending = parsePersistedState(snapshot).outbox!;
      const restored = createAppStore(ports, {
        ...store.getState(),
        connessioneRelay: 'online',
        outbox: { items: pending },
      });
      restored.dispatch(ready);
      restored.dispatch(ack('req-2'));
      expect(restored.getState().outbox.items).toHaveLength(1);
      restored.dispatch(ack('req-3'));
      await vi.advanceTimersByTimeAsync(30_000);

      // Then
      expect(send).toHaveBeenCalledTimes(3);
      expect(encrypt.mock.calls.map(call => call[3])).toEqual([
        item.id,
        item.id,
        item.id,
      ]);
      expect(upload).toHaveBeenCalledTimes(voice ? 1 : 0);
      expect(restored.getState().outbox.items).toHaveLength(0);
      expect(recordings.has(item.id)).toBe(false);
    },
  );

  it.each([{ contattoId: bob }, { groupId }])(
    'invia una volta sola un vocale dopo il riavvio e conserva la bozza (%j)',
    async target => {
      // Given
      const offline = createOfflineStore();
      await sendVoiceMessage(identity, target, clip, offline.dispatch);
      const persisted = vi
        .mocked(persistence.enqueueStateSave)
        .mock.calls.at(-1)![1];
      const pending = parsePersistedState(persisted).outbox!;
      expect(pending).toHaveLength(1);
      expect(pending[0]).not.toHaveProperty('key');
      expect(pending[0]).not.toHaveProperty('bytes');
      const restarted = createAppStore(
        undefined,
        createOfflineStore().getState(),
      );
      restarted.dispatch(outboxCaricata(pending));
      const upload = vi
        .spyOn(voiceServer, 'uploadEncryptedVoiceBlob')
        .mockImplementation(async ciphertext => ({
          blobId: serverBlobId,
          sizeBytes: ciphertext.byteLength,
          expiresAt: 100000,
        }));

      // When
      impostaMediaToken('session-token');
      restarted.dispatch(relayConnesso());
      restarted.dispatch(relayConnesso());

      restarted.dispatch(
        contattoAssociato({
          tacitusId: bob,
          nickname: 'Bob',
          online: false,
          peerFeatures: ['offline_delivery'],
        }),
      );
      // Then
      await vi.waitFor(() =>
        expect(restarted.getState().outbox.items[0]?.kind).toBe(
          'contattoId' in target ? 'contatto.vocale' : 'gruppo.vocale',
        ),
      );
      expect(recordings.has(pending[0].id)).toBe(true);
      expect(upload).toHaveBeenCalledTimes(1);
      expect(upload.mock.calls[0][0]).not.toEqual(clip.bytes);
      const state = restarted.getState();
      const chat =
        'contattoId' in target
          ? state.conversazioni.perContatto[bob]
          : state.gruppi.perGruppo[groupId];
      expect(chat.bozza).toBe(
        'contattoId' in target ? 'prossimo messaggio' : 'altra bozza',
      );
      expect(chat.messaggi).toHaveLength(1);
      expect(chat.messaggi[0]).toMatchObject({
        id: pending[0].id,
        creatoIl: pending[0].creatoIl,
        vocale: { blobId: serverBlobId },
      });
      expect(state.outbox.items).toMatchObject([
        { kind: 'contattoId' in target ? 'contatto.vocale' : 'gruppo.vocale' },
      ]);
    },
  );

  it('conserva il vocale dopo un errore temporaneo e lo ritenta quando si riconnette', async () => {
    // Given
    const offline = createOfflineStore();
    await sendVoiceMessage(identity, { groupId }, clip, offline.dispatch);
    const store = createAppStore(undefined, offline.getState());
    impostaMediaToken('session-token');
    const upload = vi
      .spyOn(voiceServer, 'uploadEncryptedVoiceBlob')
      .mockRejectedValueOnce(new Error('Rete non disponibile'))
      .mockResolvedValue({
        blobId: serverBlobId,
        sizeBytes: 20,
        expiresAt: 100000,
      });

    // When
    store.dispatch(relayConnesso());
    await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce());
    store.dispatch(relayDisconnesso());

    // Then
    expect(recordings.size).toBe(1);
    expect(store.getState().outbox.items[0].kind).toBe('gruppo.registrazione');

    // When
    store.dispatch(relayConnesso());

    // Then
    await vi.waitFor(() =>
      expect(store.getState().outbox.items[0]?.kind).toBe('gruppo.vocale'),
    );
    expect(recordings.size).toBe(1);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(store.getState().gruppi.perGruppo[groupId].messaggi).toHaveLength(1);
  });

  it.each(['blocco', 'annullamento'])(
    'non consegna la registrazione in volo dopo %s',
    async operation => {
      // Given
      const offline = createOfflineStore();
      await sendVoiceMessage(identity, { groupId }, clip, offline.dispatch);
      const store = createAppStore(undefined, offline.getState());
      const id = store.getState().outbox.items[0].id;
      impostaMediaToken('session-token');
      let complete!: (result: voiceServer.UploadedVoiceBlob) => void;
      const upload = vi
        .spyOn(voiceServer, 'uploadEncryptedVoiceBlob')
        .mockImplementation(
          () =>
            new Promise(resolve => {
              complete = resolve;
            }),
        );
      store.dispatch(relayConnesso());
      await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce());

      // When
      store.dispatch(
        operation === 'blocco'
          ? statoApplicazioneBloccato()
          : outboxRimossa(id),
      );
      complete({ blobId: serverBlobId, sizeBytes: 20, expiresAt: 100000 });
      await new Promise(resolve => setTimeout(resolve, 0));

      // Then
      expect(recordings.has(id)).toBe(operation === 'blocco');
      expect(store.getState().outbox.items).toHaveLength(0);
      expect(
        store.getState().gruppi.perGruppo[groupId]?.messaggi ?? [],
      ).toHaveLength(0);
      expect(upload.mock.calls[0][1]?.signal?.aborted).toBe(true);
    },
  );

  it('se il salvataggio della coda fallisce non conferma un invio fantasma', async () => {
    // Given
    const store = createOfflineStore();
    vi.mocked(persistence.enqueueStateSave).mockRejectedValueOnce(
      new Error('Spazio esaurito'),
    );
    // When
    const sending = sendVoiceMessage(
      identity,
      { contattoId: bob },
      clip,
      store.dispatch,
    );
    // Then
    await expect(sending).rejects.toThrow('Spazio esaurito');
    expect(recordings.size).toBe(0);
    expect(store.getState().outbox.items).toEqual([]);
    expect(store.getState().conversazioni.perContatto[bob].bozza).toBe(
      'prossimo messaggio',
    );
  });
});

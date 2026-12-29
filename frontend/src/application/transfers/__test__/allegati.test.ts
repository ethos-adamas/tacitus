import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { parseGroupId } from '../../../domain/gruppi';
import { sessioniGruppoAttive } from '../../../infrastructure/secure-session/sessioniGruppoAttive';
import {
  gruppoCreato,
  prontezzaGruppoCambiata,
  membroGruppoRimossoLocalmente,
} from '../../store/gruppiSlice';
import {
  messaggioGruppoConfermatoRelay,
  messaggioRicevuto,
  presenzaContattoCambiata,
} from '../../store/eventi';
import { inviaAlbumGruppo } from '../../album/trasferimentiAlbumGruppo';
import { inviaAlbum, annullaAlbum } from '../../album/trasferimentiAlbum';
import { loadAlbum } from '../../../infrastructure/persistence/localPersistence';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import {
  impostaMediaToken,
  azzeraMediaToken,
} from '../../../infrastructure/media/mediaSessionToken';
import { pendingAttachments } from '../../../infrastructure/persistence/attachmentCheckpoints';
import { createMemoryIndexedDb } from '../../../infrastructure/persistence/__test__/memoryIndexedDb';
import {
  loadFile,
  saveFile,
  saveAlbum,
  resetDatabaseConnection,
} from '../../../infrastructure/persistence/localPersistence';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import { sessioniSicureAttive } from '../../../infrastructure/secure-session/sessioniSicureAttive';
import { annullaFile, inviaFileContatto } from '../../files/trasferimentiFile';
import { rootReducer } from '../../store/rootReducer';
import {
  codaDrenata,
  contattoAssociato,
  relayConnesso,
  relayDisconnesso,
  sessioneSicuraStabilita,
  statoApplicazioneBloccato,
} from '../../store/eventi';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import {
  annullaAllegato,
  registerAllegati,
  riprendiAllegato,
  type AttachmentInbox,
  usaAllegatiAsincroni,
} from '../allegati';
import type { AttachmentManifest } from '../../../infrastructure/messaging/attachmentManifest';
import { encryptVoiceBlob } from '../../../infrastructure/media/voiceCrypto';
import {
  preferenzeAlbumCaricate,
  consensoFotoCambiato,
} from '../../store/albumSlice';

const alice = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const bob = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const inviaMessaggio = vi.fn();
const inviaMessaggioGruppo = vi.fn();
const relay = {
  inviaMessaggio,
  inviaMessaggioGruppo,
} as unknown as RelayCommands;
const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
const webp = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 18, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38,
  0x4c, 6, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0,
]);
let riceviAllegato: AttachmentInbox['riceviAllegato'];
const setup = async (tacitusId = alice, awaitSave?: () => Promise<boolean>) => {
  const middleware = createListenerMiddleware();
  const store = configureStore({
    reducer: rootReducer,
    middleware: getDefault => getDefault().prepend(middleware.middleware),
  });
  const identity = {
    provider: 'browser' as const,
    tacitusId,
    nickname: tacitusId === alice ? 'alice' : 'bob',
    publicKey: new Uint8Array(65),
    privateKey: {} as CryptoKey,
    storageKey: await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    ),
  };
  const peer = tacitusId === alice ? bob : alice;
  vi.stubGlobal('indexedDB', createMemoryIndexedDb().indexedDB);
  registraRelay(relay);
  memorizzaIdentitaLocale(identity);
  impostaMediaToken('sessione');
  vi.spyOn(sessioniSicureAttive, 'pronta').mockReturnValue(true);
  vi.spyOn(sessioniSicureAttive, 'dispositiviPronti').mockReturnValue([
    'peer-dev',
  ]);
  vi.spyOn(sessioniSicureAttive, 'cifraContenuto').mockImplementation(
    (_peer, value) => value,
  );
  const connect = () => {
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId, nickname: identity.nickname }),
    );
    store.dispatch(relayConnesso());
    store.dispatch(
      contattoAssociato({
        tacitusId: peer,
        nickname: 'peer',
        online: false,
        peerFeatures: ['offline_delivery', 'async_attachments'],
      }),
    );
    store.dispatch(sessioneSicuraStabilita(peer));
    store.dispatch(codaDrenata());
  };
  riceviAllegato = registerAllegati(
    middleware.startListening as StartListening,
    store,
    awaitSave,
  ).riceviAllegato;
  connect();
  return { store, identity, connect };
};

afterEach(() => {
  rimuoviIdentitaLocale();
  rimuoviRelay(relay);
  azzeraMediaToken();
  resetDatabaseConnection();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  inviaMessaggio.mockReset();
  inviaMessaggioGruppo.mockReset();
});

const setupGroup = async (id = alice) => {
  const { store, identity } = await setup(id);
  vi.spyOn(sessioniGruppoAttive, 'pronto').mockReturnValue(true);
  vi.spyOn(sessioniGruppoAttive, 'cifraContenuto').mockImplementation(
    (_id, body) => body,
  );
  store.dispatch(
    gruppoCreato({
      groupId,
      nome: 'Gruppo',
      creatoreId: alice,
      stato: 'attivo',
      epocaCorrente: 1,
      certificatoMembro: {
        creatoreNickname: 'alice',
        creatorePublicKey: 'pk',
        epoca: 1,
        firma: 'sig',
      },
      membri: {
        [alice]: { nickname: 'alice', tacitusId: alice, epoca: 1 },
        [bob]: { nickname: 'bob', tacitusId: bob, epoca: 1 },
      },
      invitatiInAttesa: {},
      revoche: {},
      messaggi: [],
      bozza: '',
      nonLetti: 0,
    }),
  );
  store.dispatch(prontezzaGruppoCambiata({ groupId, pronto: true }));
  return { store, identity };
};

describe('allegati asincroni', () => {
  it('accoda due file inoltrati alla stessa chat offline e li consegna in ordine dopo il riavvio', async () => {
    // Given
    const { store, identity, connect } = await setup();
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    store.dispatch(relayDisconnesso());
    azzeraMediaToken();
    const names = ['primo.txt', 'secondo.txt'];
    // When
    for (const name of names) {
      expect(await inviaFileContatto(bob, new File([name], name))).toBe(true);
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(
      (await pendingAttachments(identity)).map(job => job.manifest.file?.name),
    ).toEqual(names);
    store.dispatch(statoApplicazioneBloccato());
    resetDatabaseConnection();
    impostaMediaToken('sessione');
    connect();
    // Then
    await vi.waitFor(() => expect(inviaMessaggio).toHaveBeenCalledTimes(2));
    expect(
      inviaMessaggio.mock.calls.map(([, body]) => JSON.parse(body).file.name),
    ).toEqual(names);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await pendingAttachments(identity)).toEqual([]);
    expect(store.getState().album.progresso[bob]).toBeUndefined();
  });
  it('accoda un secondo invio senza alterare la pausa e annulla solo il primo', async () => {
    // Given
    const { store, identity } = await setupGroup();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 507 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    expect(await inviaAlbumGruppo(groupId, [webp], 'primo')).toBe(true);
    const pausedLabel = store.getState().album.progresso[groupId];
    expect(store.getState().album.sospesi?.[groupId]).toBe(true);
    // When
    expect(await inviaAlbumGruppo(groupId, [webp], 'secondo')).toBe(true);
    expect(store.getState().album.sospesi?.[groupId]).toBe(true);
    expect(store.getState().album.progresso[groupId]).toBe(pausedLabel);
    expect(await pendingAttachments(identity)).toHaveLength(2);
    expect(fetch).toHaveBeenCalledOnce();
    annullaAllegato(groupId);
    // Then
    await vi.waitFor(() => expect(inviaMessaggioGruppo).toHaveBeenCalledOnce());
    expect(JSON.parse(inviaMessaggioGruppo.mock.calls[0][1]).caption).toBe(
      'secondo',
    );
    expect(await pendingAttachments(identity)).toEqual([]);
    expect(store.getState().album.progresso[groupId]).toBeUndefined();
  });
  it('con un contatto 5.2.3 usa il trasferimento classico online e attende l’aggiornamento offline', async () => {
    // Given
    const { store } = await setup();
    const contact = {
      tacitusId: bob,
      nickname: 'bob',
      peerFeatures: ['offline_delivery'],
    };
    store.dispatch(contattoAssociato({ ...contact, online: true }));
    expect(usaAllegatiAsincroni(bob)).toBe(false);
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    // When
    store.dispatch(contattoAssociato({ ...contact, online: false }));
    await inviaAlbum(bob, [webp]);
    // Then
    expect(fetch).not.toHaveBeenCalled();
    expect(store.getState().album.progresso[bob]).toContain(
      'aggiornare Tacitus',
    );
    store.dispatch(
      contattoAssociato({
        ...contact,
        online: false,
        peerFeatures: ['offline_delivery', 'async_attachments'],
      }),
    );
    await vi.waitFor(() => expect(inviaMessaggio).toHaveBeenCalledOnce());
  });
  it('conserva il punto di ripresa se lo storico non è ancora stato salvato', async () => {
    // Given
    const pending = vi.fn(async () => false);
    const { store, identity } = await setup(alice, pending);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    // When
    await inviaAlbum(bob, [webp]);
    // Then
    expect(
      store.getState().conversazioni.perContatto[bob].messaggi,
    ).toHaveLength(1);
    expect(pending).toHaveBeenCalledOnce();
    expect(await pendingAttachments(identity)).toMatchObject([
      { stored: true, announced: true },
    ]);
  });
  it('riprende in autonomia un upload interrotto per una breve perdita di rete', async () => {
    // Given
    const { store } = await setup();
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('rete'))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // When
      await inviaAlbum(bob, [webp]);
      expect(fetch).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(3000);
      // Then
      await vi.waitFor(() =>
        expect(
          store.getState().conversazioni.perContatto[bob].messaggi,
        ).toHaveLength(1),
      );
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls[0][0]).toBe(fetch.mock.calls[1][0]);
    } finally {
      vi.useRealTimers();
    }
  });
  it('annulla anche una ricezione accettata mentre non c’è rete', async () => {
    // Given
    const { store, identity } = await setup(bob);
    const { sha256, iv, key } = await encryptVoiceBlob(webp);
    const manifest: AttachmentManifest = {
      id: crypto.randomUUID(),
      type: 'chat.attachment',
      caption: '',
      sizes: [webp.length],
      blocks: [{ sha256, iv, key }],
    };
    store.dispatch(
      consensoFotoCambiato({ tacitusId: alice, consenso: 'allow' }),
    );
    store.dispatch(relayDisconnesso());
    await riceviAllegato({
      scope: 'contatto',
      scopeId: alice,
      fromId: alice,
      manifest,
      creatoIl: Date.now(),
      notify: false,
    });
    expect(store.getState().album.progresso[alice]).toBeDefined();
    // When
    annullaAllegato(alice);
    // Then
    expect(store.getState().album.progresso[alice]).toBeUndefined();
    expect(await pendingAttachments(identity)).toEqual([]);
  });
  it.each(['file', 'album'])(
    'conclude una sola volta il download %s se la sincronizzazione anticipa i blocchi',
    async kind => {
      // Given: il dispositivo ha già ricevuto il messaggio ma non il contenuto.
      const { store, identity } = await setup(bob);
      const id = crypto.randomUUID();
      const { ciphertext, ...block } = await encryptVoiceBlob(webp);
      const file = {
        id,
        name: 'foto.webp',
        size: webp.length,
        mimeType: 'image/webp',
      };
      const manifest: AttachmentManifest = {
        id,
        type: 'chat.attachment',
        caption: '',
        blocks: [block],
        ...(kind === 'file' ? { file } : { sizes: [webp.length] }),
      };
      store.dispatch(
        consensoFotoCambiato({ tacitusId: alice, consenso: 'allow' }),
      );
      store.dispatch(
        messaggioRicevuto({
          tacitusId: alice,
          messaggio: {
            id,
            creatoIl: Date.now(),
            testo: '',
            direzione: 'ricevuto',
            ...(kind === 'file' ? { file } : { album: { id, count: 1 } }),
          },
        }),
      );
      const fetch = vi.fn(async () => {
        if (kind === 'file') await saveFile(identity, alice, file, webp);
        else await saveAlbum(identity, alice, id, [webp]);
        return new Response(new Uint8Array(ciphertext));
      });
      vi.stubGlobal('fetch', fetch);
      // When: la copia sincronizzata arriva durante lo scaricamento dal relay.
      await riceviAllegato({
        scope: 'contatto',
        scopeId: alice,
        fromId: alice,
        manifest,
        creatoIl: Date.now(),
        notify: false,
      });
      // Then
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      await vi.waitFor(async () =>
        expect(await pendingAttachments(identity)).toEqual([]),
      );
      expect(store.getState().album.progresso[alice]).toBeUndefined();
      expect(
        store.getState().conversazioni.perContatto[alice].messaggi,
      ).toHaveLength(1);
      if (kind === 'file')
        expect((await loadFile(identity, alice, id)).bytes).toEqual(webp);
      else expect(await loadAlbum(identity, alice, id)).toHaveLength(1);
    },
  );
  it.each(['locale', 'sincronizzato'])(
    'annulla il download in corso e revoca il consenso %s senza scritture tardive',
    async source => {
      // Given
      const { store, identity } = await setup(bob);
      const { sha256, iv, key, ciphertext } = await encryptVoiceBlob(webp);
      const manifest: AttachmentManifest = {
        id: crypto.randomUUID(),
        type: 'chat.attachment',
        caption: '',
        sizes: [webp.length],
        blocks: [{ sha256, iv, key }],
      };
      store.dispatch(
        consensoFotoCambiato({ tacitusId: alice, consenso: 'allow' }),
      );
      let finish!: (response: Response) => void;
      const deferred = new Promise<Response>(resolve => {
        finish = resolve;
      });
      const fetch = vi.fn((_url: string, _options: RequestInit) => deferred);
      vi.stubGlobal('fetch', fetch);
      await riceviAllegato({
        scope: 'contatto',
        scopeId: alice,
        fromId: alice,
        manifest,
        creatoIl: Date.now(),
        notify: false,
      });
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      // When
      store.dispatch(
        source === 'locale'
          ? consensoFotoCambiato({ tacitusId: alice, consenso: 'ask' })
          : preferenzeAlbumCaricate({
              abilitate: true,
              contatti: { [alice]: 'ask' },
            }),
      );
      finish(new Response(new Uint8Array(ciphertext)));
      // Then
      expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
      expect(await pendingAttachments(identity)).toEqual([]);
      expect(store.getState().album.progresso[alice]).toBeUndefined();
      expect(
        store.getState().conversazioni.perContatto[alice].messaggi,
      ).toEqual([]);
    },
  );
  it('riprende un download da un blocco verificato e lo annulla senza ripartire da zero', async () => {
    // Given
    const { store, identity } = await setup(bob);
    const id = crypto.randomUUID();
    const { ciphertext, ...first } = await encryptVoiceBlob(
      new Uint8Array(1024 * 1024 - 16),
    );
    const second = await encryptVoiceBlob(new Uint8Array(17));
    const manifest: AttachmentManifest = {
      id,
      type: 'chat.attachment',
      caption: '',
      file: {
        id,
        name: 'prova.bin',
        size: 1024 * 1024 + 1,
        mimeType: 'application/octet-stream',
      },
      blocks: [first, second],
    };
    store.dispatch(
      consensoFotoCambiato({ tacitusId: alice, consenso: 'allow' }),
    );
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(new Uint8Array(ciphertext)))
      .mockRejectedValueOnce(new TypeError('rete'))
      .mockImplementationOnce(
        (_url, { signal }) =>
          new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason)),
          ),
      );
    vi.stubGlobal('fetch', fetch);
    await riceviAllegato({
      scope: 'contatto',
      scopeId: alice,
      fromId: alice,
      manifest,
      creatoIl: Date.now(),
      notify: false,
    });
    await vi.waitFor(() =>
      expect(store.getState().album.sospesi?.[alice]).toBe(true),
    );
    // When
    riprendiAllegato(alice);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(fetch.mock.calls[2][0]).toBe(fetch.mock.calls[1][0]);
    annullaAllegato(alice);
    // Then
    expect(fetch.mock.calls[2][1].signal.aborted).toBe(true);
    expect(await pendingAttachments(identity)).toEqual([]);
    expect(store.getState().conversazioni.perContatto[alice].messaggi).toEqual(
      [],
    );
  });
  it('consegna un album al Gruppo in una sola busta e mantiene ordine, didascalia e consenso', async () => {
    // Given
    const sender = await setupGroup();
    let uploaded: Uint8Array<ArrayBuffer>;
    const fetch = vi.fn(async (_url: string, options: RequestInit) => {
      if (options.method === 'PUT') {
        uploaded = new Uint8Array(options.body as Uint8Array);
        return new Response(null, { status: 204 });
      }
      return new Response(uploaded);
    });
    vi.stubGlobal('fetch', fetch);
    inviaMessaggioGruppo.mockImplementation(() => {
      queueMicrotask(() =>
        sender.store.dispatch(messaggioGruppoConfermatoRelay('ack')),
      );
      return 'ack';
    });
    // When
    expect(
      await inviaAlbumGruppo(groupId, [webp, webp], 'Album di gruppo'),
    ).toBe(true);
    expect(inviaMessaggioGruppo).toHaveBeenCalledTimes(1);
    const manifest = JSON.parse(
      inviaMessaggioGruppo.mock.calls[0][1],
    ) as AttachmentManifest;
    const receiver = await setupGroup(bob);
    const input = {
      scope: 'gruppo' as const,
      scopeId: groupId,
      fromId: alice,
      nickname: 'alice',
      manifest,
      creatoIl: Date.now(),
      notify: false,
    };
    await riceviAllegato(input);
    await vi.waitFor(() =>
      expect(
        receiver.store.getState().gruppi.perGruppo[groupId].messaggi,
      ).toHaveLength(1),
    );
    await riceviAllegato(input);
    // Then
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(
      await loadAlbum(receiver.identity, groupId, manifest.id),
    ).toHaveLength(2);
    expect(
      receiver.store.getState().gruppi.perGruppo[groupId].messaggi[0],
    ).toMatchObject({
      testo: 'Album di gruppo',
      mittenteId: alice,
      direzione: 'ricevuto',
    });
  });

  it('scarta un invio di gruppo preparato senza rete se nel frattempo cambia la composizione', async () => {
    // Given
    const { store, identity } = await setupGroup();
    azzeraMediaToken();
    store.dispatch(relayDisconnesso());
    await inviaAlbumGruppo(groupId, [webp]);
    // When
    store.dispatch(
      membroGruppoRimossoLocalmente({
        groupId,
        targetId: bob,
        epoca: 2,
        firma: 'firma',
      }),
    );
    // Then
    expect(await pendingAttachments(identity)).toEqual([]);
    expect(inviaMessaggioGruppo).not.toHaveBeenCalled();
  });

  it('annulla un album in attesa del consenso online anche sul dispositivo del destinatario', async () => {
    // Given
    const { store, identity } = await setup();
    store.dispatch(presenzaContattoCambiata({ tacitusId: bob, online: true }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    const pending = inviaAlbum(bob, [webp]);
    await vi.waitFor(() =>
      expect(store.getState().album.progresso[bob]).toContain(
        'In attesa del consenso',
      ),
    );
    // When
    annullaAlbum(bob);
    // Then
    expect(await pending).toBe(false);
    const frame = JSON.parse(inviaMessaggio.mock.calls[0][1]);
    expect(JSON.parse(inviaMessaggio.mock.calls[1][1])).toEqual({
      type: 'album.cancel',
      id: frame.id,
    });
    expect(await pendingAttachments(identity)).toEqual([]);
    expect(store.getState().conversazioni.perContatto[bob].messaggi).toEqual(
      [],
    );
  });
  it('accoda localmente anche senza rete e consente di annullare prima del primo blocco', async () => {
    // Given
    const { store, identity } = await setup();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    azzeraMediaToken();
    store.dispatch(relayDisconnesso());
    // When
    await inviaFileContatto(bob, new File(['riservato'], 'documento.txt'));
    expect(await pendingAttachments(identity)).toHaveLength(1);
    annullaFile(bob);
    // Then
    expect(await pendingAttachments(identity)).toEqual([]);
    expect(store.getState().album.progresso[bob]).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(inviaMessaggio).not.toHaveBeenCalled();
  });
  it('trasmette un solo messaggio a un contatto offline e riprende il blocco interrotto dopo la riapertura', async () => {
    // Given
    const { store, identity, connect } = await setup();
    const uploaded = new Map<string, Uint8Array>();
    const fetch = vi.fn(async (url: string, options: RequestInit) => {
      if (fetch.mock.calls.length === 2) throw new TypeError('rete');
      uploaded.set(url, options.body as Uint8Array);
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetch);
    const bytes = new Uint8Array(1024 * 1024 + 10).fill(93);
    const input = new File([bytes], 'privato.pdf', { type: 'application/pdf' });
    // When
    await inviaFileContatto(bob, input, 'Didascalia');
    expect(inviaMessaggio).not.toHaveBeenCalled();
    expect((await pendingAttachments(identity))[0].next).toBe(1);
    store.dispatch(statoApplicazioneBloccato());
    resetDatabaseConnection();
    connect();
    // Then
    await vi.waitFor(() =>
      expect(
        store.getState().conversazioni.perContatto[bob]?.messaggi,
      ).toHaveLength(1),
    );
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[2][0]).toBe(fetch.mock.calls[1][0]);
    expect(inviaMessaggio).toHaveBeenCalledTimes(1);
    const [recipient, body, device] = inviaMessaggio.mock.calls[0];
    const manifest = JSON.parse(body) as AttachmentManifest;
    expect([recipient, device, manifest.type]).toEqual([
      bob,
      'peer-dev',
      'chat.attachment',
    ]);
    expect(manifest.caption).toBe('Didascalia');
    expect(manifest.blocks).toHaveLength(2);
    expect(JSON.stringify(store.getState())).not.toContain(
      manifest.blocks[0].key,
    );
    expect((await loadFile(identity, bob, manifest.id)).bytes).toEqual(bytes);
    // When: Bob torna e riceve il PDF senza approvazione con Alice offline.
    const receiver = await setup(bob);
    const download = vi.fn(
      async (url: string) => new Response(new Uint8Array(uploaded.get(url)!)),
    );
    vi.stubGlobal('fetch', download);
    await riceviAllegato({
      scope: 'contatto',
      scopeId: alice,
      fromId: alice,
      manifest,
      creatoIl: Date.now(),
      notify: false,
    });
    expect(receiver.store.getState().album.offerteFile[alice]).toBeUndefined();
    // Then
    await vi.waitFor(() =>
      expect(
        receiver.store.getState().conversazioni.perContatto[alice]?.messaggi,
      ).toHaveLength(1),
    );
    expect(download).toHaveBeenCalledTimes(2);
    expect(
      receiver.store.getState().album.preferenze.contatti[alice],
    ).toBeUndefined();
    expect(
      receiver.store.getState().conversazioni.perContatto[alice].messaggi[0]
        .file?.name,
    ).toBe('privato.pdf');
    expect(
      (await loadFile(receiver.identity, alice, manifest.id)).bytes,
    ).toEqual(bytes);
    expect(
      receiver.store.getState().conversazioni.perContatto[alice].messaggi[0]
        .testo,
    ).toBe('Didascalia');
    expect(await pendingAttachments(receiver.identity)).toEqual([]);
  });
});

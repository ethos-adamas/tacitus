import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../../infrastructure/encoding/base64Url';
import { FILE_CHUNK_BYTES } from '../../../infrastructure/files/fileTransfer';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import {
  deleteContactAlbums,
  saveFile,
} from '../../../infrastructure/persistence/localPersistence';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import { sessioniGruppoAttive } from '../../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../../infrastructure/secure-session/sessioniSicureAttive';
import {
  albumReducer,
  consensoFotoCambiato,
  ricezioneFotoCambiata,
} from '../../store/albumSlice';
import { connessioneRelayReducer } from '../../store/connessioneRelaySlice';
import { conversazioniReducer } from '../../store/conversazioniSlice';
import {
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  erroreMessaggioGruppoRelayRicevuto,
  membroGruppoRimosso,
  messaggioGruppoConfermatoRelay,
  messaggioGruppoRicevuto,
  notificaGruppoRichiesta,
  notificaMessaggioRichiesta,
  presenzaContattoCambiata,
  relayConnesso,
  statoCrittograficoAggiornato,
} from '../../store/eventi';
import { feedbackReducer } from '../../store/feedbackSlice';
import {
  gruppiReducer,
  gruppoCreato,
  gruppoEliminatoLocalmente,
  prontezzaGruppoCambiata,
} from '../../store/gruppiSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../../store/identitaLocaleSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import { presenzeContattiReducer } from '../../store/presenzeContattiSlice';
import { relazioniReducer } from '../../store/relazioniSlice';
import {
  annullaFile,
  inviaFileContatto,
  inviaFileGruppo,
  registerFileListeners,
  riceviFrameFileContatto,
  riceviFrameFileGruppo,
  rifiutaFileContatto,
  rispondiFileContatto,
} from '../trasferimentiFile';

vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  saveFile: vi.fn(() => Promise.resolve()),
  deleteContactAlbums: vi.fn(() => Promise.resolve()),
}));

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');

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

describe('trasferimentiFile', () => {
  let activeRelay: RelayCommands | undefined;

  afterEach(() => {
    annullaFile();
    if (activeRelay) {
      rimuoviRelay(activeRelay);
      activeRelay = undefined;
    }
    rimuoviIdentitaLocale();
    vi.mocked(saveFile).mockReset().mockResolvedValue(undefined);
    vi.mocked(deleteContactAlbums).mockReset().mockResolvedValue(undefined);
    vi.restoreAllMocks();
  });

  const setup = () => {
    const relay = createMockRelay();
    activeRelay = relay;
    registraRelay(relay);
    memorizzaIdentitaLocale({
      provider: 'browser',
      nickname: 'alice',
      tacitusId: ALICE_ID,
      publicKey: new Uint8Array(65),
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
    });
    const middleware = createListenerMiddleware();
    let cryptoUpdates = 0;
    const directNotifications: string[] = [];
    const groupNotifications: string[] = [];
    middleware.startListening({
      actionCreator: statoCrittograficoAggiornato,
      effect: () => {
        cryptoUpdates += 1;
      },
    });
    middleware.startListening({
      actionCreator: notificaMessaggioRichiesta,
      effect: ({ payload }) => {
        directNotifications.push(payload);
      },
    });
    middleware.startListening({
      actionCreator: notificaGruppoRichiesta,
      effect: ({ payload }) => {
        groupNotifications.push(payload);
      },
    });
    const store = configureStore({
      reducer: {
        album: albumReducer,
        connessioneRelay: connessioneRelayReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        presenzeContatti: presenzeContattiReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefault => getDefault().prepend(middleware.middleware),
    });
    registerFileListeners(
      middleware.startListening as StartListening,
      store as never,
    );
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'alice', tacitusId: ALICE_ID }),
    );
    store.dispatch(relayConnesso());
    store.dispatch(
      contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
    );
    store.dispatch(
      gruppoCreato({
        groupId: GROUP_ID,
        nome: 'Files',
        creatoreId: ALICE_ID,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: 'alice',
          creatorePublicKey: 'pk',
          epoca: 1,
          firma: 'sig',
        },
        membri: {
          [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'alice', epoca: 1 },
          [BOB_ID]: { tacitusId: BOB_ID, nickname: 'bob', epoca: 1 },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch(
      prontezzaGruppoCambiata({ groupId: GROUP_ID, pronto: true }),
    );

    vi.spyOn(sessioniSicureAttive, 'pronta').mockReturnValue(true);
    vi.spyOn(sessioniSicureAttive, 'dispositiviPronti').mockReturnValue([]);
    vi.spyOn(sessioniSicureAttive, 'cifraContenuto').mockImplementation(
      (_peer, payload) => payload,
    );
    vi.spyOn(sessioniGruppoAttive, 'pronto').mockReturnValue(true);
    vi.spyOn(sessioniGruppoAttive, 'cifraContenuto').mockImplementation(
      (_gid, content) => content,
    );

    return {
      store,
      relay,
      directNotifications,
      groupNotifications,
      getCryptoUpdates: () => cryptoUpdates,
    };
  };

  it('dispatcha statoCrittograficoAggiornato una sola volta su inviaFileContatto multi-chunk', async () => {
    // Given: un file da 3 chunk (2.5 * FILE_CHUNK_BYTES)
    const { relay, getCryptoUpdates } = setup();
    vi.mocked(relay.inviaMessaggio).mockImplementation((_peer, body) => {
      const frame = JSON.parse(body) as {
        type: string;
        id: string;
        offset?: number;
        data?: string;
      };
      if (frame.type === 'file.offer') {
        queueMicrotask(() => {
          void riceviFrameFileContatto(
            BOB_ID,
            JSON.stringify({
              type: 'file.answer',
              id: frame.id,
              accepted: true,
            }),
          );
        });
      } else if (frame.type === 'file.chunk') {
        const chunkBytes = Math.floor(((frame.data?.length ?? 0) * 3) / 4);
        queueMicrotask(() => {
          void riceviFrameFileContatto(
            BOB_ID,
            JSON.stringify({
              type: 'file.ack',
              id: frame.id,
              offset: (frame.offset ?? 0) + chunkBytes,
            }),
          );
        });
      }
    });

    const bytes = new Uint8Array(FILE_CHUNK_BYTES * 2 + 1200);
    const rawFile = new File([bytes], 'archivio.bin', {
      type: 'application/octet-stream',
    });

    // When
    const ok = await inviaFileContatto(BOB_ID, rawFile);

    // Then: 1 offer + 3 chunk inviati, ma statoCrittograficoAggiornato solo 1 volta
    expect(ok).toBe(true);
    expect(relay.inviaMessaggio).toHaveBeenCalledTimes(4);
    expect(getCryptoUpdates()).toBe(1);
  });

  it('dispatcha statoCrittograficoAggiornato una sola volta su inviaFileGruppo multi-chunk', async () => {
    // Given
    const { store, relay, getCryptoUpdates } = setup();
    let seq = 0;
    vi.mocked(relay.inviaMessaggioGruppo).mockImplementation(() => {
      seq += 1;
      const reqId = `grp-file-${seq}`;
      queueMicrotask(() => {
        store.dispatch(messaggioGruppoConfermatoRelay(reqId));
      });
      return reqId;
    });

    const bytes = new Uint8Array(FILE_CHUNK_BYTES * 2 + 1200);
    const rawFile = new File([bytes], 'report.bin', {
      type: 'application/octet-stream',
    });

    // When
    const ok = await inviaFileGruppo(GROUP_ID, rawFile);

    // Then: 1 start + 3 chunk inviati, ma statoCrittograficoAggiornato solo 1 volta
    expect(ok).toBe(true);
    expect(relay.inviaMessaggioGruppo).toHaveBeenCalledTimes(4);
    expect(getCryptoUpdates()).toBe(1);
  });

  it('Bug 1 (persist-before-ACK): persiste il file su IndexedDB prima di inviare file.ack finale e invia file.cancel senza ACK se saveFile fallisce', async () => {
    // Given: ordine eventi tracciato tra saveFile e inviaMessaggio
    const { store, relay, directNotifications } = setup();
    const events: string[] = [];
    const fileId = crypto.randomUUID();
    const payload = new Uint8Array([1, 2, 3, 4, 5, 6]);

    vi.mocked(saveFile).mockImplementation(async () => {
      events.push('saveFile:start');
      await Promise.resolve();
      events.push('saveFile:done');
    });
    vi.mocked(relay.inviaMessaggio).mockImplementation((_peer, body) => {
      const frame = JSON.parse(body) as { type: string };
      events.push(`send:${frame.type}`);
    });

    // When: il documento viene accettato automaticamente e arriva l'unico chunk
    await riceviFrameFileContatto(
      BOB_ID,
      JSON.stringify({
        type: 'file.offer',
        id: fileId,
        name: 'contratto.pdf',
        mimeType: 'application/pdf',
        size: payload.length,
      }),
    );
    expect(events).toEqual(['send:file.answer']);
    expect(store.getState().album.offerteFile[BOB_ID]).toBeUndefined();
    await riceviFrameFileContatto(
      BOB_ID,
      JSON.stringify({
        type: 'file.chunk',
        id: fileId,
        offset: 0,
        data: toBase64Url(payload),
      }),
    );

    // Then: saveFile completa PRIMA che venga inviato file.ack
    expect(events).toEqual([
      'send:file.answer',
      'saveFile:start',
      'saveFile:done',
      'send:file.ack',
    ]);
    expect(
      store.getState().conversazioni.perContatto[BOB_ID].messaggi,
    ).toHaveLength(1);
    expect(directNotifications).toContain(BOB_ID);

    // Given: secondo file dove saveFile fallisce con QuotaExceededError
    events.length = 0;
    const failedFileId = crypto.randomUUID();
    vi.mocked(saveFile).mockRejectedValueOnce(
      new DOMException('Storage full', 'QuotaExceededError'),
    );

    // When
    await riceviFrameFileContatto(
      BOB_ID,
      JSON.stringify({
        type: 'file.offer',
        id: failedFileId,
        name: 'grande.pdf',
        mimeType: 'application/pdf',
        size: payload.length,
      }),
    );
    await riceviFrameFileContatto(
      BOB_ID,
      JSON.stringify({
        type: 'file.chunk',
        id: failedFileId,
        offset: 0,
        data: toBase64Url(payload),
      }),
    );

    // Then: NON viene inviato file.ack, viene inviato file.cancel, nessun messaggio aggiunto e errore mostrato
    expect(events).not.toContain('send:file.ack');
    expect(events).toContain('send:file.cancel');
    expect(
      store.getState().conversazioni.perContatto[BOB_ID].messaggi,
    ).toHaveLength(1);
    expect(store.getState().feedback.errore).toBe(
      'Spazio locale esaurito. File non salvato.',
    );
  });

  it('Bug 2 (zero eager heap allocation): non alloca il buffer del file su file.offer o group.file.start finché non arriva il primo chunk accettato', async () => {
    // Given
    setup();
    const OriginalUint8Array = globalThis.Uint8Array;
    const allocatedSizes: number[] = [];
    const TrackingUint8Array = new Proxy(OriginalUint8Array, {
      construct(target, args, newTarget) {
        if (typeof args[0] === 'number') {
          allocatedSizes.push(args[0]);
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    vi.stubGlobal('Uint8Array', TrackingUint8Array);

    const directSize = 2 * 1024 * 1024;
    const groupSize = 1024 * 1024;
    const directId = crypto.randomUUID();
    const groupFileId = crypto.randomUUID();

    try {
      // When: arrivano file.offer (non accettato) e group.file.start (senza chunk)
      await riceviFrameFileContatto(
        BOB_ID,
        JSON.stringify({
          type: 'file.offer',
          id: directId,
          name: 'video.mp4',
          mimeType: 'video/mp4',
          size: directSize,
        }),
      );
      await riceviFrameFileGruppo(
        GROUP_ID,
        BOB_ID,
        'bob',
        {
          type: 'group.file.start',
          id: groupFileId,
          name: 'archivio.zip',
          mimeType: 'application/zip',
          size: groupSize,
        },
        false,
      );

      // Then: nessuna allocazione da 2 MiB o 1 MiB è avvenuta
      expect(allocatedSizes).not.toContain(directSize);
      expect(allocatedSizes).not.toContain(groupSize);

      // When: l'offerta diretta viene accettata e arriva il primo chunk
      rispondiFileContatto(BOB_ID, true);
      expect(allocatedSizes).not.toContain(directSize);
      await riceviFrameFileContatto(
        BOB_ID,
        JSON.stringify({
          type: 'file.chunk',
          id: directId,
          offset: 0,
          data: toBase64Url(new OriginalUint8Array([1, 2, 3, 4])),
        }),
      );
      await riceviFrameFileGruppo(
        GROUP_ID,
        BOB_ID,
        'bob',
        {
          type: 'group.file.chunk',
          id: groupFileId,
          offset: 0,
          data: toBase64Url(new OriginalUint8Array([5, 6, 7, 8])),
        },
        false,
      );

      // Then: il buffer viene allocato solo all'arrivo del primo chunk
      expect(allocatedSizes).toContain(directSize);
      expect(allocatedSizes).toContain(groupSize);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('Bug 3 (sibling & duplicate-ID guard): ignora file di gruppo da dispositivo gemello proprio, ID duplicati e membri bloccati/revocati', async () => {
    // Given
    const { store, groupNotifications } = setup();
    const bytes = new Uint8Array([10, 20, 30, 40]);

    // When: un dispositivo gemello della stessa identità locale (fromId === ALICE_ID) invia un file nel gruppo
    const siblingFileId = crypto.randomUUID();
    await riceviFrameFileGruppo(
      GROUP_ID,
      ALICE_ID,
      'alice',
      {
        type: 'group.file.start',
        id: siblingFileId,
        name: 'mio.txt',
        mimeType: 'text/plain',
        size: bytes.length,
      },
      false,
    );
    await riceviFrameFileGruppo(
      GROUP_ID,
      ALICE_ID,
      'alice',
      {
        type: 'group.file.chunk',
        id: siblingFileId,
        offset: 0,
        data: toBase64Url(bytes),
      },
      false,
    );

    // Then: ignorato (non salvato e non registrato con direzione: 'ricevuto')
    expect(saveFile).not.toHaveBeenCalled();
    expect(store.getState().gruppi.perGruppo[GROUP_ID].messaggi).toHaveLength(
      0,
    );
    expect(groupNotifications).toEqual([]);

    // Given: un messaggio con ID già presente nel gruppo
    const existingId = crypto.randomUUID();
    store.dispatch(
      messaggioGruppoRicevuto({
        groupId: GROUP_ID,
        messaggio: {
          id: existingId,
          mittenteId: BOB_ID,
          mittenteNickname: 'bob',
          direzione: 'ricevuto',
          testo: '',
          creatoIl: 1_000,
          file: {
            id: existingId,
            name: 'duplicato.txt',
            mimeType: 'text/plain',
            size: bytes.length,
          },
        },
      }),
    );

    // When: Bob ripropone lo stesso ID
    await riceviFrameFileGruppo(
      GROUP_ID,
      BOB_ID,
      'bob',
      {
        type: 'group.file.start',
        id: existingId,
        name: 'duplicato.txt',
        mimeType: 'text/plain',
        size: bytes.length,
      },
      false,
    );
    await riceviFrameFileGruppo(
      GROUP_ID,
      BOB_ID,
      'bob',
      {
        type: 'group.file.chunk',
        id: existingId,
        offset: 0,
        data: toBase64Url(bytes),
      },
      false,
    );

    // Then: ignorato senza risalvare
    expect(saveFile).not.toHaveBeenCalled();
    expect(store.getState().gruppi.perGruppo[GROUP_ID].messaggi).toHaveLength(
      1,
    );

    // When: Bob invia un file legittimo nuovo
    const validId = crypto.randomUUID();
    await riceviFrameFileGruppo(
      GROUP_ID,
      BOB_ID,
      'bob',
      {
        type: 'group.file.start',
        id: validId,
        name: 'valido.txt',
        mimeType: 'text/plain',
        size: bytes.length,
      },
      false,
    );
    await riceviFrameFileGruppo(
      GROUP_ID,
      BOB_ID,
      'bob',
      {
        type: 'group.file.chunk',
        id: validId,
        offset: 0,
        data: toBase64Url(bytes),
      },
      false,
    );

    // Then: salvato e consegnato con notifica
    expect(saveFile).toHaveBeenCalledTimes(1);
    expect(store.getState().gruppi.perGruppo[GROUP_ID].messaggi).toHaveLength(
      2,
    );
    expect(groupNotifications).toEqual([GROUP_ID]);
  });

  it('Bug 4 (consensoFotoCambiato & ricezioneFotoCambiata): invia file.cancel al peer quando il consenso o la ricezione media vengono revocati', async () => {
    // Given: trasferimento diretto in entrata accettato da Bob
    const { store, relay, getCryptoUpdates } = setup();
    const sentTypes: string[] = [];
    vi.mocked(relay.inviaMessaggio).mockImplementation((_peer, body) => {
      sentTypes.push((JSON.parse(body) as { type: string }).type);
    });

    const id1 = crypto.randomUUID();
    await riceviFrameFileContatto(
      BOB_ID,
      JSON.stringify({
        type: 'file.offer',
        id: id1,
        name: 'uno.pdf',
        mimeType: 'application/pdf',
        size: 100,
      }),
    );
    rispondiFileContatto(BOB_ID, true);
    sentTypes.length = 0;

    // When: l'utente revoca il consenso del contatto
    store.dispatch(
      consensoFotoCambiato({ tacitusId: BOB_ID, consenso: 'block' }),
    );

    // Then: invia file.cancel e pulisce il progresso
    expect(sentTypes).toContain('file.cancel');
    expect(store.getState().album.progresso[BOB_ID]).toBeUndefined();

    // Given: secondo trasferimento diretto e trasferimento di gruppo attivi
    store.dispatch(
      consensoFotoCambiato({ tacitusId: BOB_ID, consenso: 'allow' }),
    );
    sentTypes.length = 0;
    const cryptoBefore = getCryptoUpdates();
    const id2 = crypto.randomUUID();
    await riceviFrameFileContatto(
      BOB_ID,
      JSON.stringify({
        type: 'file.offer',
        id: id2,
        name: 'due.pdf',
        mimeType: 'application/pdf',
        size: 100,
      }),
    );
    await riceviFrameFileGruppo(
      GROUP_ID,
      BOB_ID,
      'bob',
      {
        type: 'group.file.start',
        id: crypto.randomUUID(),
        name: 'gruppo.pdf',
        mimeType: 'application/pdf',
        size: 100,
      },
      false,
    );
    sentTypes.length = 0;

    // When: disabilita globalmente la ricezione media
    store.dispatch(ricezioneFotoCambiata(false));

    // Then: invia file.cancel al contatto, azzera progresso diretto e di gruppo e persiste stato crittografico
    expect(sentTypes).toContain('file.cancel');
    expect(store.getState().album.progresso[BOB_ID]).toBeUndefined();
    expect(store.getState().album.progresso[GROUP_ID]).toBeUndefined();
    expect(getCryptoUpdates()).toBeGreaterThan(cryptoBefore);
  });

  it('Bug 5 (teardown annullaFile & membroGruppoRimosso): annulla i file di gruppo in entrata sia su annullaFile(groupId) sia quando il mittente viene rimosso dal gruppo', async () => {
    // Given: file di gruppo in entrata da Bob
    const { store } = setup();
    const id1 = crypto.randomUUID();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    await riceviFrameFileGruppo(
      GROUP_ID,
      BOB_ID,
      'bob',
      {
        type: 'group.file.start',
        id: id1,
        name: 'doc1.bin',
        mimeType: 'application/octet-stream',
        size: bytes.length,
      },
      false,
    );
    expect(store.getState().album.progresso[GROUP_ID]).toBeDefined();

    // When: annullaFile(GROUP_ID) viene chiamato
    annullaFile(GROUP_ID);

    // Then: il progresso è pulito e i chunk successivi vengono ignorati
    expect(store.getState().album.progresso[GROUP_ID]).toBeUndefined();
    await riceviFrameFileGruppo(
      GROUP_ID,
      BOB_ID,
      'bob',
      {
        type: 'group.file.chunk',
        id: id1,
        offset: 0,
        data: toBase64Url(bytes),
      },
      false,
    );
    expect(saveFile).not.toHaveBeenCalled();

    // Given: nuovo file di gruppo in entrata da Bob
    const id2 = crypto.randomUUID();
    await riceviFrameFileGruppo(
      GROUP_ID,
      BOB_ID,
      'bob',
      {
        type: 'group.file.start',
        id: id2,
        name: 'doc2.bin',
        mimeType: 'application/octet-stream',
        size: bytes.length,
      },
      false,
    );
    expect(store.getState().album.progresso[GROUP_ID]).toBeDefined();

    // When: Bob viene rimosso dal gruppo (targetId !== proprioTacitusId)
    store.dispatch(
      membroGruppoRimosso({
        groupId: GROUP_ID,
        targetId: BOB_ID,
        epoca: 2,
        firma: 'sig',
        proprioTacitusId: ALICE_ID,
      }),
    );

    // Then: trasferimento di Bob annullato e chunk successivi ignorati
    expect(store.getState().album.progresso[GROUP_ID]).toBeUndefined();
    await riceviFrameFileGruppo(
      GROUP_ID,
      BOB_ID,
      'bob',
      {
        type: 'group.file.chunk',
        id: id2,
        offset: 0,
        data: toBase64Url(bytes),
      },
      false,
    );
    expect(saveFile).not.toHaveBeenCalled();
  });

  it('Bug 6 (explicit cleanup): elimina esplicitamente i file locali su contattoRimosso, contattoBloccato e gruppoEliminatoLocalmente', () => {
    // Given: solo registerFileListeners attivo (senza registerAlbumListeners)
    const { store } = setup();

    // When
    store.dispatch(contattoRimosso(BOB_ID));
    store.dispatch(contattoBloccato(BOB_ID));
    store.dispatch(gruppoEliminatoLocalmente(GROUP_ID));

    // Then
    expect(deleteContactAlbums).toHaveBeenCalledWith(BOB_ID);
    expect(deleteContactAlbums).toHaveBeenCalledWith(GROUP_ID);
  });

  it('gestisce rifiutaFileContatto, rifiuto offerta in uscita ed errore relay su inviaFileGruppo con pulizia e cancel', async () => {
    // Given
    const { store, relay } = setup();
    const sentDirect: Array<{ type: string; accepted?: boolean; id: string }> =
      [];
    vi.mocked(relay.inviaMessaggio).mockImplementation((_peer, body) => {
      const frame = JSON.parse(body) as {
        type: string;
        accepted?: boolean;
        id: string;
      };
      sentDirect.push(frame);
      if (frame.type === 'file.offer') {
        queueMicrotask(() => {
          void riceviFrameFileContatto(
            BOB_ID,
            JSON.stringify({
              type: 'file.answer',
              id: frame.id,
              accepted: false,
            }),
          );
        });
      }
    });

    // When: invio diretto rifiutato dal peer
    const directOk = await inviaFileContatto(
      BOB_ID,
      new File([new Uint8Array([1, 2, 3])], 'note.txt', { type: 'text/plain' }),
    );

    // Then
    expect(directOk).toBe(false);
    expect(deleteContactAlbums).toHaveBeenCalledWith(
      BOB_ID,
      expect.any(String),
    );
    expect(store.getState().feedback.errore).toBe(
      'File rifiutato dal contatto.',
    );

    // When: rifiutaFileContatto su offerta in entrata
    sentDirect.length = 0;
    const incomingId = crypto.randomUUID();
    await riceviFrameFileContatto(
      BOB_ID,
      JSON.stringify({
        type: 'file.offer',
        id: incomingId,
        name: 'clip.mp4',
        mimeType: 'video/mp4',
        size: 16,
      }),
    );
    expect(store.getState().album.offerteFile[BOB_ID]?.name).toBe('clip.mp4');
    expect(sentDirect).toEqual([]);
    rifiutaFileContatto(BOB_ID);

    // Then
    expect(sentDirect).toContainEqual({
      type: 'file.answer',
      id: incomingId,
      accepted: false,
    });
    expect(store.getState().album.preferenze.contatti[BOB_ID]).toBe('block');

    // When: inviaFileGruppo riceve offline_queue_full dal relay
    const sentGroupTypes: string[] = [];
    vi.mocked(relay.inviaMessaggioGruppo).mockImplementation((_gid, body) => {
      sentGroupTypes.push((JSON.parse(body) as { type: string }).type);
      return 'grp-err-1';
    });
    const sendPromise = inviaFileGruppo(
      GROUP_ID,
      new File([new Uint8Array([9, 8, 7])], 'doc.txt', { type: 'text/plain' }),
    );
    await vi.waitFor(() => expect(sentGroupTypes).toHaveLength(1));
    store.dispatch(
      erroreMessaggioGruppoRelayRicevuto({
        richiesta: 'grp-err-1',
        codice: 'offline_queue_full',
      }),
    );

    // Then
    await expect(sendPromise).resolves.toBe(false);
    expect(sentGroupTypes.at(-1)).toBe('group.file.cancel');
    expect(store.getState().feedback.errore).toContain(
      'Troppi messaggi in attesa',
    );
  });

  it('accetta file di gruppo inviato da un dispositivo gemello (fromId === ALICE_ID && fromDeviceId !== localDeviceId) con direzione inviato', async () => {
    // Given
    const { store, groupNotifications } = setup();
    const bytes = new Uint8Array([10, 20, 30, 40]);
    const siblingFileId = crypto.randomUUID();

    // When
    await riceviFrameFileGruppo(
      GROUP_ID,
      ALICE_ID,
      'alice',
      {
        type: 'group.file.start',
        id: siblingFileId,
        name: 'gemello.txt',
        mimeType: 'text/plain',
        size: bytes.length,
      },
      false,
      'dev_sibling_2',
    );
    await riceviFrameFileGruppo(
      GROUP_ID,
      ALICE_ID,
      'alice',
      {
        type: 'group.file.chunk',
        id: siblingFileId,
        offset: 0,
        data: toBase64Url(bytes),
      },
      false,
      'dev_sibling_2',
    );

    // Then: salvato in ASSET_STORE con direzione 'inviato' e zero notifiche
    expect(saveFile).toHaveBeenCalledTimes(1);
    const msgs = store.getState().gruppi.perGruppo[GROUP_ID].messaggi;
    expect(msgs).toHaveLength(1);
    expect(msgs[0].direzione).toBe('inviato');
    expect(msgs[0].file?.id).toBe(siblingFileId);
    expect(groupNotifications).toEqual([]);
  });

  it('verifica la prontezza Redux prontiPerGruppo in inviaFileGruppo oltre a sessioniGruppo.pronto', async () => {
    // Given: sessioniGruppoAttive.pronto restituisce true ma Redux prontiPerGruppo[GROUP_ID] è false
    const { store, relay } = setup();
    store.dispatch(
      prontezzaGruppoCambiata({ groupId: GROUP_ID, pronto: false }),
    );
    const rawFile = new File([new Uint8Array([1, 2, 3])], 'bloccato.txt', {
      type: 'text/plain',
    });

    // When / Then: inviaFileGruppo rifiuta il trasferimento prima di inviare alcun frame
    await expect(inviaFileGruppo(GROUP_ID, rawFile)).rejects.toThrow(
      'Connessione protetta del gruppo non pronta.',
    );
    expect(relay.inviaMessaggioGruppo).not.toHaveBeenCalled();
  });

  it('non invia file.cancel quando il contatto va offline durante un trasferimento file 1:1', async () => {
    // Given: file in uscita pendente verso Bob
    const { store, relay } = setup();
    const sentTypes: string[] = [];
    vi.mocked(relay.inviaMessaggio).mockImplementation((_peer, body) => {
      sentTypes.push((JSON.parse(body) as { type: string }).type);
    });
    const sendPromise = inviaFileContatto(
      BOB_ID,
      new File([new Uint8Array([1, 2, 3])], 'offline.txt', {
        type: 'text/plain',
      }),
    );
    await vi.waitFor(() => expect(sentTypes).toContain('file.offer'));
    sentTypes.length = 0;

    // When: Bob va offline
    store.dispatch(
      presenzaContattoCambiata({ tacitusId: BOB_ID, online: false }),
    );
    await expect(sendPromise).resolves.toBe(false);

    // Then: nessun frame file.cancel viene accodato offline
    expect(sentTypes).not.toContain('file.cancel');
  });
});

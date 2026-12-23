import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { CHUNK_BYTES } from '../../../infrastructure/album/album';
import { toBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import {
  deleteContactAlbums,
  saveAlbum,
} from '../../../infrastructure/persistence/localPersistence';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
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
  notificaMessaggioRichiesta,
  presenzaContattoCambiata,
  relazioneDisattivata,
  relayConnesso,
  relayDisconnesso,
  statoCrittograficoAggiornato,
} from '../../store/eventi';
import { feedbackReducer } from '../../store/feedbackSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../../store/identitaLocaleSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import { presenzeContattiReducer } from '../../store/presenzeContattiSlice';
import { relazioniReducer } from '../../store/relazioniSlice';
import {
  annullaAlbum,
  inviaAlbum,
  registerAlbumListeners,
  riceviAlbum,
  rifiutaFoto,
  rispondiAlbum,
} from '../trasferimentiAlbum';

vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  saveAlbum: vi.fn(() => Promise.resolve()),
  deleteContactAlbums: vi.fn(() => Promise.resolve()),
}));

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');

const makeValidWebP = (totalBytes = 26): Uint8Array => {
  const evenTotal = totalBytes % 2 === 0 ? totalBytes : totalBytes + 1;
  const bytes = new Uint8Array(evenTotal);
  const view = new DataView(bytes.buffer);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, evenTotal - 8, true);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x4c], 12); // VP8L
  const payloadSize = evenTotal - 20;
  view.setUint32(16, payloadSize, true);
  bytes[20] = 0x2f;
  return bytes;
};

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

describe('trasferimentiAlbum (1:1)', () => {
  let activeRelay: RelayCommands | undefined;

  afterEach(() => {
    annullaAlbum();
    if (activeRelay) {
      rimuoviRelay(activeRelay);
      activeRelay = undefined;
    }
    rimuoviIdentitaLocale();
    vi.mocked(saveAlbum).mockReset().mockResolvedValue(undefined);
    vi.mocked(deleteContactAlbums).mockReset().mockResolvedValue(undefined);
    vi.unstubAllGlobals();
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
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ close: vi.fn() })),
    );

    const middleware = createListenerMiddleware();
    let cryptoUpdates = 0;
    const notifications: string[] = [];
    middleware.startListening({
      actionCreator: statoCrittograficoAggiornato,
      effect: () => {
        cryptoUpdates += 1;
      },
    });
    middleware.startListening({
      actionCreator: notificaMessaggioRichiesta,
      effect: ({ payload }) => {
        notifications.push(payload);
      },
    });

    const store = configureStore({
      reducer: {
        album: albumReducer,
        connessioneRelay: connessioneRelayReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        identitaLocale: identitaLocaleReducer,
        presenzeContatti: presenzeContattiReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefault => getDefault().prepend(middleware.middleware),
    });

    registerAlbumListeners(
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

    vi.spyOn(sessioniSicureAttive, 'pronta').mockReturnValue(true);
    vi.spyOn(sessioniSicureAttive, 'dispositiviPronti').mockReturnValue([]);
    vi.spyOn(sessioniSicureAttive, 'cifraContenuto').mockImplementation(
      (_peer, payload) => payload,
    );

    return {
      store,
      relay,
      notifications,
      getCryptoUpdates: () => cryptoUpdates,
    };
  };

  it('invia un album multi-chunk attendendo album.answer e album.ack, salva localmente e registra messaggioInviato', async () => {
    // Given
    const { store, relay, getCryptoUpdates } = setup();
    const img1 = makeValidWebP(CHUNK_BYTES + 200); // 2 chunks
    const img2 = makeValidWebP(26); // 1 chunk

    vi.mocked(relay.inviaMessaggio).mockImplementation((_peer, body) => {
      const frame = JSON.parse(body) as {
        type: string;
        id: string;
        index?: number;
        offset?: number;
        data?: string;
      };
      if (frame.type === 'album.offer') {
        queueMicrotask(() => {
          void riceviAlbum(
            BOB_ID,
            JSON.stringify({
              type: 'album.answer',
              id: frame.id,
              accepted: true,
            }),
          );
        });
      } else if (frame.type === 'album.chunk') {
        const chunkLen = Math.floor(((frame.data?.length ?? 0) * 3) / 4);
        queueMicrotask(() => {
          void riceviAlbum(
            BOB_ID,
            JSON.stringify({
              type: 'album.ack',
              id: frame.id,
              index: frame.index,
              offset: (frame.offset ?? 0) + chunkLen,
            }),
          );
        });
      }
    });

    // When
    const ok = await inviaAlbum(BOB_ID, [img1, img2]);

    // Then: 1 offer + 3 chunks inviati, 1 statoCrittograficoAggiornato, messaggio registrato
    expect(ok).toBe(true);
    expect(saveAlbum).toHaveBeenCalledTimes(1);
    expect(relay.inviaMessaggio).toHaveBeenCalledTimes(4);
    expect(getCryptoUpdates()).toBe(1);
    const messages =
      store.getState().conversazioni.perContatto[BOB_ID].messaggi;
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      direzione: 'inviato',
      album: { count: 2 },
    });
  });

  it('riceve offerta, accetta, persiste su IndexedDB prima di inviare album.ack finale e invia album.cancel se saveAlbum fallisce', async () => {
    // Given
    const { store, relay, notifications } = setup();
    const events: string[] = [];
    const img = makeValidWebP(26);
    const albumId = crypto.randomUUID();

    vi.mocked(saveAlbum).mockImplementation(async () => {
      events.push('saveAlbum:start');
      await Promise.resolve();
      events.push('saveAlbum:done');
    });
    vi.mocked(relay.inviaMessaggio).mockImplementation((_peer, body) => {
      const frame = JSON.parse(body) as { type: string };
      events.push(`send:${frame.type}`);
    });

    // When: riceve offerta, accetta e riceve chunk valido
    await riceviAlbum(
      BOB_ID,
      JSON.stringify({
        type: 'album.offer',
        id: albumId,
        sizes: [img.length],
      }),
    );
    expect(store.getState().album.offerte[BOB_ID]).toEqual({
      id: albumId,
      count: 1,
    });
    rispondiAlbum(BOB_ID, true);
    await riceviAlbum(
      BOB_ID,
      JSON.stringify({
        type: 'album.chunk',
        id: albumId,
        index: 0,
        offset: 0,
        data: toBase64Url(img),
      }),
    );

    // Then: saveAlbum completa PRIMA di album.ack
    expect(events).toEqual([
      'send:album.answer',
      'saveAlbum:start',
      'saveAlbum:done',
      'send:album.ack',
    ]);
    expect(
      store.getState().conversazioni.perContatto[BOB_ID].messaggi,
    ).toHaveLength(1);
    expect(notifications).toContain(BOB_ID);

    // Given: secondo album con errore QuotaExceededError su saveAlbum
    events.length = 0;
    const failedId = crypto.randomUUID();
    vi.mocked(saveAlbum).mockRejectedValueOnce(
      new DOMException('Quota full', 'QuotaExceededError'),
    );

    // When: consenso già 'allow' -> auto-accetta e fallisce su saveAlbum
    await riceviAlbum(
      BOB_ID,
      JSON.stringify({
        type: 'album.offer',
        id: failedId,
        sizes: [img.length],
      }),
    );
    await riceviAlbum(
      BOB_ID,
      JSON.stringify({
        type: 'album.chunk',
        id: failedId,
        index: 0,
        offset: 0,
        data: toBase64Url(img),
      }),
    );

    // Then: nessun album.ack, inviato album.cancel, errore quota mostrato
    expect(events).not.toContain('send:album.ack');
    expect(events).toContain('send:album.cancel');
    expect(
      store.getState().conversazioni.perContatto[BOB_ID].messaggi,
    ).toHaveLength(1);
    expect(store.getState().feedback.errore).toBe(
      'Spazio locale esaurito. Album non salvato.',
    );
  });

  it('gestisce rifiutaFoto, annullaAlbum, consensoFotoCambiato, ricezioneFotoCambiata e pulizia su contattoRimosso/contattoBloccato', async () => {
    // Given
    const { store, relay } = setup();
    const sentFrames: Array<{ type: string; accepted?: boolean; id: string }> =
      [];
    vi.mocked(relay.inviaMessaggio).mockImplementation((_peer, body) => {
      sentFrames.push(
        JSON.parse(body) as { type: string; accepted?: boolean; id: string },
      );
    });

    // When: rifiutaFoto rifiuta l'offerta e blocca il consenso
    const id1 = crypto.randomUUID();
    await riceviAlbum(
      BOB_ID,
      JSON.stringify({ type: 'album.offer', id: id1, sizes: [26] }),
    );
    rifiutaFoto(BOB_ID);

    // Then
    expect(sentFrames).toContainEqual({
      type: 'album.answer',
      id: id1,
      accepted: false,
    });
    expect(store.getState().album.preferenze.contatti[BOB_ID]).toBe('block');

    // Given: nuova offerta accettata dopo riabilitazione consenso
    store.dispatch(
      consensoFotoCambiato({ tacitusId: BOB_ID, consenso: 'allow' }),
    );
    sentFrames.length = 0;
    const id2 = crypto.randomUUID();
    await riceviAlbum(
      BOB_ID,
      JSON.stringify({ type: 'album.offer', id: id2, sizes: [100] }),
    );
    sentFrames.length = 0;

    // When: disabilitazione globale ricezioneFotoCambiata(false)
    store.dispatch(ricezioneFotoCambiata(false));

    // Then: invia album.cancel
    expect(sentFrames).toContainEqual({ type: 'album.cancel', id: id2 });

    // When: annullaAlbum su invio in uscita pendente
    store.dispatch(ricezioneFotoCambiata(true));
    sentFrames.length = 0;
    const sendPromise = inviaAlbum(BOB_ID, [makeValidWebP(26)]);
    await vi.waitFor(() =>
      expect(sentFrames.some(f => f.type === 'album.offer')).toBe(true),
    );
    annullaAlbum(BOB_ID);
    await expect(sendPromise).resolves.toBe(false);
    expect(sentFrames.some(f => f.type === 'album.cancel')).toBe(true);
    expect(deleteContactAlbums).toHaveBeenCalledWith(
      BOB_ID,
      expect.any(String),
    );

    // When: contattoRimosso / contattoBloccato pulisce gli album salvati
    vi.mocked(deleteContactAlbums).mockClear();
    store.dispatch(contattoRimosso(BOB_ID));
    store.dispatch(contattoBloccato(BOB_ID));
    expect(deleteContactAlbums).toHaveBeenCalledWith(BOB_ID);
  });

  it('annulla e invia album.cancel se il chunk WebP ricevuto è corrotto o se consensoFotoCambiato revoca il consenso', async () => {
    // Given
    const { store, relay } = setup();
    const sentTypes: string[] = [];
    vi.mocked(relay.inviaMessaggio).mockImplementation((_peer, body) => {
      sentTypes.push((JSON.parse(body) as { type: string }).type);
    });

    // When: riceve chunk non-WebP
    const badId = crypto.randomUUID();
    const badBytes = new Uint8Array(26).fill(0x41);
    await riceviAlbum(
      BOB_ID,
      JSON.stringify({
        type: 'album.offer',
        id: badId,
        sizes: [badBytes.length],
      }),
    );
    rispondiAlbum(BOB_ID, true);
    sentTypes.length = 0;
    await riceviAlbum(
      BOB_ID,
      JSON.stringify({
        type: 'album.chunk',
        id: badId,
        index: 0,
        offset: 0,
        data: toBase64Url(badBytes),
      }),
    );

    // Then: album.cancel inviato, nessun album.ack, errore segnalato
    expect(sentTypes).toEqual(['album.cancel']);
    expect(saveAlbum).not.toHaveBeenCalled();
    expect(store.getState().feedback.errore).toBe('Album ricevuto non valido.');

    // When: nuova offerta auto-accettata e consenso revocato a 'ask'
    sentTypes.length = 0;
    const revokeId = crypto.randomUUID();
    await riceviAlbum(
      BOB_ID,
      JSON.stringify({ type: 'album.offer', id: revokeId, sizes: [100] }),
    );
    sentTypes.length = 0;
    store.dispatch(
      consensoFotoCambiato({ tacitusId: BOB_ID, consenso: 'ask' }),
    );

    // Then: album.cancel inviato e progresso pulito
    expect(sentTypes).toEqual(['album.cancel']);
    expect(store.getState().album.progresso[BOB_ID]).toBeUndefined();
  });

  it('rifiuta in uscita WebP contenenti chunk ICCP (allowIccp: false) garantendo zero metadati', async () => {
    // Given: WebP con VP8X + ICCP + VP8L
    setup();
    vi.spyOn(sessioniSicureAttive, 'pronta').mockReturnValue(true);
    const vp8x = new Uint8Array(10);
    vp8x[0] = 0x20;
    vp8x[4] = 15;
    vp8x[7] = 15;
    const iccp = new TextEncoder().encode('P3PROFILE!');
    const vp8l = new Uint8Array(8);
    vp8l[0] = 0x2f;
    new DataView(vp8l.buffer).setUint32(1, 15 | (15 << 14), true);
    const makeChunk = (tag: string, data: Uint8Array) => {
      const out = new Uint8Array(8 + data.length + (data.length % 2));
      out.set(new TextEncoder().encode(tag), 0);
      new DataView(out.buffer).setUint32(4, data.length, true);
      out.set(data, 8);
      return out;
    };
    const c1 = makeChunk('VP8X', vp8x);
    const c2 = makeChunk('ICCP', iccp);
    const c3 = makeChunk('VP8L', vp8l);
    const webpWithIccp = new Uint8Array(12 + c1.length + c2.length + c3.length);
    webpWithIccp.set(new TextEncoder().encode('RIFF'), 0);
    new DataView(webpWithIccp.buffer).setUint32(
      4,
      4 + c1.length + c2.length + c3.length,
      true,
    );
    webpWithIccp.set(new TextEncoder().encode('WEBP'), 8);
    webpWithIccp.set(c1, 12);
    webpWithIccp.set(c2, 12 + c1.length);
    webpWithIccp.set(c3, 12 + c1.length + c2.length);

    // When / Then
    await expect(inviaAlbum(BOB_ID, [webpWithIccp])).rejects.toThrow(
      'Album ricevuto non valido.',
    );
    expect(saveAlbum).not.toHaveBeenCalled();
  });

  it('non invia frame album.cancel spuri su peer offline, relayDisconnesso, relazioneDisattivata, contattoRimosso o contattoBloccato', async () => {
    // Given
    const { store, relay } = setup();
    const sentFrames: Array<{ type: string; id: string }> = [];
    vi.mocked(relay.inviaMessaggio).mockImplementation((_peer, body) => {
      sentFrames.push(JSON.parse(body) as { type: string; id: string });
    });

    const triggerEvents: Array<{ name: string; fire: () => void }> = [
      {
        name: 'presenzaContattoCambiata offline',
        fire: () =>
          store.dispatch(
            presenzaContattoCambiata({ tacitusId: BOB_ID, online: false }),
          ),
      },
      {
        name: 'relayDisconnesso',
        fire: () => store.dispatch(relayDisconnesso()),
      },
      {
        name: 'relazioneDisattivata',
        fire: () => store.dispatch(relazioneDisattivata(BOB_ID)),
      },
      {
        name: 'contattoRimosso',
        fire: () => store.dispatch(contattoRimosso(BOB_ID)),
      },
      {
        name: 'contattoBloccato',
        fire: () => store.dispatch(contattoBloccato(BOB_ID)),
      },
    ];

    for (const scenario of triggerEvents) {
      // Given: un trasferimento in uscita pendente e uno in entrata pendente
      store.dispatch(relayConnesso());
      store.dispatch(
        contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
      );
      sentFrames.length = 0;

      const outgoingPromise = inviaAlbum(BOB_ID, [makeValidWebP(26)]);
      await vi.waitFor(() =>
        expect(sentFrames.some(f => f.type === 'album.offer')).toBe(true),
      );
      await riceviAlbum(
        BOB_ID,
        JSON.stringify({
          type: 'album.offer',
          id: crypto.randomUUID(),
          sizes: [26],
        }),
      );
      sentFrames.length = 0;

      // When: si verifica l'evento di disconnessione / rimozione / blocco
      scenario.fire();
      await expect(outgoingPromise).resolves.toBe(false);

      // Then: nessun frame album.cancel viene accodato/inviato
      expect(
        sentFrames.filter(f => f.type === 'album.cancel'),
        `unexpected album.cancel on ${scenario.name}`,
      ).toEqual([]);
    }
  });
});

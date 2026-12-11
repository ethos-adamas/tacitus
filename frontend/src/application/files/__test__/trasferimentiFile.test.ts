import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { FILE_CHUNK_BYTES } from '../../../infrastructure/files/fileTransfer';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import { sessioniGruppoAttive } from '../../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../../infrastructure/secure-session/sessioniSicureAttive';
import { albumReducer } from '../../store/albumSlice';
import { connessioneRelayReducer } from '../../store/connessioneRelaySlice';
import {
  contattoAssociato,
  messaggioGruppoConfermatoRelay,
  relayConnesso,
  statoCrittograficoAggiornato,
} from '../../store/eventi';
import { feedbackReducer } from '../../store/feedbackSlice';
import { gruppiReducer, gruppoCreato } from '../../store/gruppiSlice';
import { identitaLocaleReducer } from '../../store/identitaLocaleSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import { presenzeContattiReducer } from '../../store/presenzeContattiSlice';
import { relazioniReducer } from '../../store/relazioniSlice';
import {
  inviaFileContatto,
  inviaFileGruppo,
  registerFileListeners,
  riceviFrameFileContatto,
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

describe('trasferimentiFile — persistenza crittografica una volta per trasferimento', () => {
  let activeRelay: RelayCommands | undefined;

  afterEach(() => {
    if (activeRelay) {
      rimuoviRelay(activeRelay);
      activeRelay = undefined;
    }
    rimuoviIdentitaLocale();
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
    middleware.startListening({
      actionCreator: statoCrittograficoAggiornato,
      effect: () => {
        cryptoUpdates += 1;
      },
    });
    const store = configureStore({
      reducer: {
        album: albumReducer,
        connessioneRelay: connessioneRelayReducer,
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
    return {
      store,
      relay,
      getCryptoUpdates: () => cryptoUpdates,
    };
  };

  it('dispatcha statoCrittograficoAggiornato una sola volta su inviaFileContatto multi-chunk', async () => {
    // Given: un file da 3 chunk (2.5 * FILE_CHUNK_BYTES)
    const { relay, getCryptoUpdates } = setup();
    vi.spyOn(sessioniSicureAttive, 'pronta').mockReturnValue(true);
    vi.spyOn(sessioniSicureAttive, 'dispositiviPronti').mockReturnValue([]);
    vi.spyOn(sessioniSicureAttive, 'cifraContenuto').mockImplementation(
      (_peer, payload) => payload,
    );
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
    vi.spyOn(sessioniGruppoAttive, 'pronto').mockReturnValue(true);
    vi.spyOn(sessioniGruppoAttive, 'cifraContenuto').mockImplementation(
      (_gid, content) => content,
    );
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
});

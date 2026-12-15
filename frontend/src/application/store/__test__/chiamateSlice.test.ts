import { describe, expect, it } from 'vitest';
import {
  chiavePartecipanteChiamata,
  type ChiamataAttiva,
} from '../../../domain/chiamate';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  chiamataAvviata,
  chiamataInArrivoAzzerata,
  chiamataInArrivoImpostata,
  chiamataTerminata,
  chiamateReducer,
  epocaChiaveAggiornata,
  erroreChiamataImpostato,
  iceServersImpostati,
  mediaLocaleAggiornato,
  partecipanteChiamataAggiornato,
  partecipanteChiamataGruppoEntrato,
  partecipanteChiamataGruppoUscito,
  partecipanteChiamataRimosso,
  statoChiamataAggiornato,
  statoChiamataGruppoImpostato,
  statoChiamateAzzerato,
  vistaEspansaMobileImpostata,
} from '../chiamateSlice';
import { relayDisconnesso } from '../eventi';

const ALICE_ID = parseTacitusId('01234-56789-ABCDE-FGHJK-MNPQR0');
const BOB_ID = parseTacitusId('11234-56789-ABCDE-FGHJK-MNPQR1');
const GROUP_ID = parseGroupId('21234-56789-ABCDE-FGHJK-MNPQR2');

const buildActiveCall = (
  overrides: Partial<ChiamataAttiva> = {},
): ChiamataAttiva => ({
  callId: 'call-1',
  scopeKind: 'contatto',
  scopeId: BOB_ID,
  stato: 'in-uscita',
  videoLocale: false,
  audioMuto: false,
  parlandoLocale: false,
  modalitaE2ee: 'sframe-dtls',
  epocaChiave: 0,
  iniziataIl: 1_000,
  partecipanti: {},
  vistaEspansaMobile: false,
  ...overrides,
});

describe('chiamateSlice', () => {
  it('gestisce il ciclo completo di una chiamata 1:1 in ingresso, attivazione, controlli media e chiusura', () => {
    // Given: una chiamata in arrivo e una configurazione ICE salvata
    let state = chiamateReducer(
      undefined,
      iceServersImpostati([
        { urls: ['stun:stun.tacitus.example:3478'], username: 'u' },
      ]),
    );
    state = chiamateReducer(
      state,
      chiamataInArrivoImpostata({
        callId: 'call-1',
        fromId: BOB_ID,
        fromDeviceId: 'dev-bob',
        video: true,
        body: 'cipher-offer',
        ricevutaIl: 1_000,
      }),
    );
    expect(state.chiamataInArrivo?.callId).toBe('call-1');

    // When: la chiamata viene avviata/accettata, aggiornata a attiva e si aggiornano media e partecipante
    state = chiamateReducer(
      state,
      chiamataAvviata(buildActiveCall({ stato: 'connessione' })),
    );
    expect(state.chiamataInArrivo).toBeUndefined();

    const peerKey = chiavePartecipanteChiamata(BOB_ID, 'dev-bob');
    state = chiamateReducer(
      state,
      statoChiamataAggiornato({
        callId: 'call-1',
        stato: 'attiva',
        connessaIl: 2_500,
        peerDeviceId: 'dev-bob',
      }),
    );
    state = chiamateReducer(
      state,
      partecipanteChiamataAggiornato({
        chiave: peerKey,
        tacitusId: BOB_ID,
        deviceId: 'dev-bob',
        video: true,
        connesso: true,
      }),
    );
    state = chiamateReducer(
      state,
      partecipanteChiamataAggiornato({
        chiave: peerKey,
        tacitusId: BOB_ID,
        parlando: true,
      }),
    );
    state = chiamateReducer(
      state,
      mediaLocaleAggiornato({
        audioMuto: true,
        videoLocale: true,
        parlandoLocale: false,
      }),
    );
    state = chiamateReducer(state, epocaChiaveAggiornata({ epocaChiave: 3 }));
    state = chiamateReducer(state, vistaEspansaMobileImpostata(true));

    // Then: tutti gli stati serializzabili riflettono la chiamata attiva
    expect(state.chiamataAttiva).toMatchObject({
      callId: 'call-1',
      stato: 'attiva',
      connessaIl: 2_500,
      peerDeviceId: 'dev-bob',
      audioMuto: true,
      videoLocale: true,
      epocaChiave: 3,
      vistaEspansaMobile: true,
    });
    expect(state.chiamataAttiva?.partecipanti[peerKey]).toEqual({
      chiave: peerKey,
      tacitusId: BOB_ID,
      deviceId: 'dev-bob',
      video: true,
      audioMuto: false,
      parlando: true,
      connesso: true,
    });

    // When: si termina la chiamata con un callId errato (ignorato) e poi con quello corretto
    state = chiamateReducer(state, chiamataTerminata('call-other'));
    expect(state.chiamataAttiva?.callId).toBe('call-1');

    state = chiamateReducer(state, chiamataTerminata('call-1'));

    // Then: la chiamata attiva è ripulita mentre gli iceServers restano disponibili
    expect(state.chiamataAttiva).toBeUndefined();
    expect(state.iceServers).toHaveLength(1);
  });

  it('mantiene deduplicati i partecipanti delle chiamate di gruppo attive e pulisce la voce quando resta vuota', () => {
    // Given: stato iniziale con un partecipante nel gruppo
    let state = chiamateReducer(
      undefined,
      statoChiamataGruppoImpostato({
        groupId: GROUP_ID,
        participants: [
          { tacitusId: ALICE_ID, deviceId: 'dev-a', video: false },
        ],
      }),
    );

    // When: lo stesso partecipante attiva il video e un secondo partecipante entra
    state = chiamateReducer(
      state,
      partecipanteChiamataGruppoEntrato({
        groupId: GROUP_ID,
        participant: { tacitusId: ALICE_ID, deviceId: 'dev-a', video: true },
      }),
    );
    state = chiamateReducer(
      state,
      partecipanteChiamataGruppoEntrato({
        groupId: GROUP_ID,
        participant: { tacitusId: BOB_ID, deviceId: 'dev-b', video: false },
      }),
    );

    // Then: ci sono 2 partecipanti deduplicati e il flag video di Alice è aggiornato
    expect(state.chiamateGruppoAttive[GROUP_ID]).toEqual([
      { tacitusId: ALICE_ID, deviceId: 'dev-a', video: true },
      { tacitusId: BOB_ID, deviceId: 'dev-b', video: false },
    ]);

    // When: entrambi i partecipanti escono
    state = chiamateReducer(
      state,
      partecipanteChiamataGruppoUscito({
        groupId: GROUP_ID,
        tacitusId: ALICE_ID,
        deviceId: 'dev-a',
      }),
    );
    expect(state.chiamateGruppoAttive[GROUP_ID]).toHaveLength(1);

    state = chiamateReducer(
      state,
      partecipanteChiamataGruppoUscito({
        groupId: GROUP_ID,
        tacitusId: BOB_ID,
        deviceId: 'dev-b',
      }),
    );

    // Then: la stanza vuota viene rimossa dalla mappa
    expect(state.chiamateGruppoAttive[GROUP_ID]).toBeUndefined();
  });

  it('gestisce errori, rimozione partecipanti, azzeramento chiamata in arrivo e disconnessione relay', () => {
    // Given: stato con chiamata attiva, partecipante, chiamata in arrivo, gruppo attivo ed errore
    const peerKey = chiavePartecipanteChiamata(BOB_ID);
    let state = chiamateReducer(
      undefined,
      chiamataAvviata(
        buildActiveCall({
          partecipanti: {
            [peerKey]: {
              chiave: peerKey,
              tacitusId: BOB_ID,
              video: false,
              audioMuto: false,
              parlando: false,
              connesso: true,
            },
          },
        }),
      ),
    );
    state = chiamateReducer(
      state,
      chiamataInArrivoImpostata({
        callId: 'call-in',
        fromId: ALICE_ID,
        video: false,
        body: 'enc',
        ricevutaIl: 2_000,
      }),
    );
    state = chiamateReducer(
      state,
      statoChiamataGruppoImpostato({
        groupId: GROUP_ID,
        participants: [{ tacitusId: ALICE_ID, video: false }],
      }),
    );
    state = chiamateReducer(
      state,
      erroreChiamataImpostato('Permesso microfono negato.'),
    );

    // When: si rimuove un partecipante e scatta relayDisconnesso
    state = chiamateReducer(state, partecipanteChiamataRimosso(peerKey));
    expect(state.chiamataAttiva?.partecipanti[peerKey]).toBeUndefined();

    state = chiamateReducer(state, chiamataInArrivoAzzerata('call-mismatch'));
    expect(state.chiamataInArrivo?.callId).toBe('call-in');

    state = chiamateReducer(state, relayDisconnesso());

    // Then: le presenze gruppo e lo squillo in arrivo stale vengono azzerati
    expect(state.chiamateGruppoAttive).toEqual({});
    expect(state.chiamataInArrivo).toBeUndefined();
    expect(state.erroreChiamata).toBe('Permesso microfono negato.');

    // When: si invoca statoChiamateAzzerato
    state = chiamateReducer(state, statoChiamateAzzerato());

    // Then: stato completo ripulito
    expect(state.chiamataAttiva).toBeUndefined();
    expect(state.erroreChiamata).toBeUndefined();
  });
});

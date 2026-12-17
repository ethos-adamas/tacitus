import { describe, expect, it } from 'vitest';
import {
  chiavePartecipanteChiamata,
  type ChiamataAttiva,
} from '../../../domain/chiamate';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  adattamentoVideoPartecipanteImpostato,
  chiamataAltroDispositivoAggiornata,
  chiamataAvviata,
  chiamataInArrivoAzzerata,
  chiamataInArrivoImpostata,
  chiamataTerminata,
  chiamateAltroDispositivoRipulite,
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
  volumePartecipanteImpostato,
} from '../chiamateSlice';
import {
  dispositivoRevocatoRegistrato,
  presenzaDispositivoAggiornata,
} from '../dispositiviSlice';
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
      condivisioneSchermo: false,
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
    expect(state.volumiPartecipanti).toEqual({});
  });

  it('clampa i volumi dei partecipanti, li mantiene durante riconnessioni e li azzera a chiusura chiamata o reset', () => {
    // Given: una chiamata attiva con un partecipante remoto
    const peerKey = chiavePartecipanteChiamata(BOB_ID, 'dev-bob');
    let state = chiamateReducer(
      undefined,
      chiamataAvviata(buildActiveCall({ callId: 'call-vol' })),
    );
    expect(state.volumiPartecipanti).toEqual({});

    // When: si impostano volumi oltre soglia, decimali, non finiti e si rimuove temporaneamente il partecipante
    state = chiamateReducer(
      state,
      volumePartecipanteImpostato({ chiave: peerKey, volume: 245 }),
    );
    expect(state.volumiPartecipanti[peerKey]).toBe(200);

    state = chiamateReducer(
      state,
      volumePartecipanteImpostato({ chiave: peerKey, volume: -15 }),
    );
    expect(state.volumiPartecipanti[peerKey]).toBe(0);

    state = chiamateReducer(
      state,
      volumePartecipanteImpostato({ chiave: peerKey, volume: Number.NaN }),
    );
    expect(state.volumiPartecipanti[peerKey]).toBe(100);

    state = chiamateReducer(
      state,
      volumePartecipanteImpostato({ chiave: peerKey, volume: 155.4 }),
    );
    expect(state.volumiPartecipanti[peerKey]).toBe(155);

    state = chiamateReducer(state, partecipanteChiamataRimosso(peerKey));

    // Then: la preferenza di volume resta preservata nella stessa chiamata anche se il peer si riconnette
    expect(state.volumiPartecipanti[peerKey]).toBe(155);

    // When: termina una chiamata con callId diverso (ignorato) e poi la chiamata corrente
    state = chiamateReducer(state, chiamataTerminata('call-other'));
    expect(state.volumiPartecipanti[peerKey]).toBe(155);

    state = chiamateReducer(state, chiamataTerminata('call-vol'));

    // Then: la mappa dei volumi è completamente azzerata
    expect(state.volumiPartecipanti).toEqual({});

    // When: si imposta un volume e si esegue statoChiamateAzzerato
    state = chiamateReducer(
      state,
      chiamataAvviata(buildActiveCall({ callId: 'call-vol-2' })),
    );
    state = chiamateReducer(
      state,
      volumePartecipanteImpostato({ chiave: peerKey, volume: 80 }),
    );
    state = chiamateReducer(state, statoChiamateAzzerato());

    // Then: anche lo stato azzerato svuota i volumi
    expect(state.volumiPartecipanti).toEqual({});
  });

  it('aggiorna condivisioneSchermoLocale e preserva condivisioneSchermo del partecipante negli aggiornamenti parziali', () => {
    // Given: una chiamata avviata senza flag esplicito di condivisione schermo locale
    const peerKey = chiavePartecipanteChiamata(BOB_ID, 'dev-bob');
    let state = chiamateReducer(
      undefined,
      chiamataAvviata(buildActiveCall({ callId: 'call-screen' })),
    );

    // Then: condivisioneSchermoLocale è inizializzato a false
    expect(state.chiamataAttiva?.condivisioneSchermoLocale).toBe(false);

    // When: si abilita la condivisione schermo locale e poi si aggiorna solo audioMuto
    state = chiamateReducer(
      state,
      mediaLocaleAggiornato({ condivisioneSchermoLocale: true }),
    );
    state = chiamateReducer(state, mediaLocaleAggiornato({ audioMuto: true }));

    // Then: condivisioneSchermoLocale rimane true finché non viene disattivata esplicitamente
    expect(state.chiamataAttiva?.condivisioneSchermoLocale).toBe(true);
    expect(state.chiamataAttiva?.audioMuto).toBe(true);

    state = chiamateReducer(
      state,
      mediaLocaleAggiornato({ condivisioneSchermoLocale: false }),
    );
    expect(state.chiamataAttiva?.condivisioneSchermoLocale).toBe(false);

    // When: un partecipante attiva la condivisione schermo e poi arrivano aggiornamenti parziali senza quel campo
    state = chiamateReducer(
      state,
      partecipanteChiamataAggiornato({
        chiave: peerKey,
        tacitusId: BOB_ID,
        deviceId: 'dev-bob',
        video: true,
        condivisioneSchermo: true,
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

    // Then: condivisioneSchermo resta preservato a true
    expect(state.chiamataAttiva?.partecipanti[peerKey]).toEqual({
      chiave: peerKey,
      tacitusId: BOB_ID,
      deviceId: 'dev-bob',
      video: true,
      condivisioneSchermo: true,
      audioMuto: false,
      parlando: true,
      connesso: true,
    });

    // When: si disattiva esplicitamente condivisioneSchermo sul partecipante
    state = chiamateReducer(
      state,
      partecipanteChiamataAggiornato({
        chiave: peerKey,
        tacitusId: BOB_ID,
        condivisioneSchermo: false,
      }),
    );

    // Then: condivisioneSchermo torna a false senza alterare gli altri flag
    expect(
      state.chiamataAttiva?.partecipanti[peerKey]?.condivisioneSchermo,
    ).toBe(false);
    expect(state.chiamataAttiva?.partecipanti[peerKey]?.video).toBe(true);
    expect(state.chiamataAttiva?.partecipanti[peerKey]?.parlando).toBe(true);
  });

  it('traccia chiamateAltriDispositivi, aggiorna remoteSupportsMultiDevice e ripulisce su offline, revoca e relayDisconnesso', () => {
    // Given: una chiamata attiva con remoteSupportsMultiDevice e due chiamate su altri dispositivi propri
    let state = chiamateReducer(
      undefined,
      chiamataAvviata(buildActiveCall({ callId: 'call-local' })),
    );
    state = chiamateReducer(
      state,
      statoChiamataAggiornato({
        callId: 'call-local',
        stato: 'attiva',
        remoteSupportsMultiDevice: true,
      }),
    );
    expect(state.chiamataAttiva?.remoteSupportsMultiDevice).toBe(true);

    state = chiamateReducer(
      state,
      chiamataAltroDispositivoAggiornata({
        ownerDeviceId: 'dev-phone',
        callId: 'call-other-1',
        scopeKind: 'contatto',
        scopeId: BOB_ID,
        remotePeerDevices: ['bob-dev-1'],
        remoteSupportsMultiDevice: true,
        videoActive: true,
        screenShareActive: false,
        iniziataIl: 1_000,
        connessaIl: 1_200,
      }),
    );
    state = chiamateReducer(
      state,
      chiamataAltroDispositivoAggiornata({
        ownerDeviceId: 'dev-tablet',
        callId: 'call-other-2',
        scopeKind: 'gruppo',
        scopeId: GROUP_ID,
        videoActive: false,
        iniziataIl: 2_000,
      }),
    );

    // Then: entrambi gli altri dispositivi sono tracciati
    expect(Object.keys(state.chiamateAltriDispositivi)).toEqual([
      'dev-phone',
      'dev-tablet',
    ]);
    expect(state.chiamateAltriDispositivi['dev-phone']?.videoActive).toBe(true);

    // When: active: false con callId errato viene ignorato, poi con callId corretto rimuove la voce
    state = chiamateReducer(
      state,
      chiamataAltroDispositivoAggiornata({
        ownerDeviceId: 'dev-phone',
        active: false,
        callId: 'call-stale',
      }),
    );
    expect(state.chiamateAltriDispositivi['dev-phone']).toBeDefined();

    state = chiamateReducer(
      state,
      chiamataAltroDispositivoAggiornata({
        ownerDeviceId: 'dev-phone',
        active: false,
        callId: 'call-other-1',
      }),
    );
    expect(state.chiamateAltriDispositivi['dev-phone']).toBeUndefined();

    // When: presenza offline rimuove il dispositivo, e dispositivoRevocatoRegistrato rimuove il revocato
    state = chiamateReducer(
      state,
      chiamataAltroDispositivoAggiornata({
        ownerDeviceId: 'dev-laptop',
        callId: 'call-other-3',
        scopeKind: 'contatto',
        scopeId: ALICE_ID,
        videoActive: false,
        iniziataIl: 3_000,
      }),
    );
    state = chiamateReducer(
      state,
      presenzaDispositivoAggiornata({
        deviceId: 'dev-tablet',
        label: 'Tablet',
        online: false,
      }),
    );
    expect(state.chiamateAltriDispositivi['dev-tablet']).toBeUndefined();
    expect(state.chiamateAltriDispositivi['dev-laptop']).toBeDefined();

    state = chiamateReducer(
      state,
      dispositivoRevocatoRegistrato({
        targetDeviceId: 'dev-laptop',
        epoch: 2,
        authKind: 'passkey',
        signature: 'sig',
      }),
    );
    expect(state.chiamateAltriDispositivi['dev-laptop']).toBeUndefined();

    // When: si ripopola e scattano chiamateAltroDispositivoRipulite e relayDisconnesso
    state = chiamateReducer(
      state,
      chiamataAltroDispositivoAggiornata({
        ownerDeviceId: 'dev-1',
        callId: 'c1',
        scopeKind: 'contatto',
        scopeId: BOB_ID,
        videoActive: false,
        iniziataIl: 4_000,
      }),
    );
    state = chiamateReducer(
      state,
      chiamataAltroDispositivoAggiornata({
        ownerDeviceId: 'dev-2',
        callId: 'c2',
        scopeKind: 'contatto',
        scopeId: ALICE_ID,
        videoActive: false,
        iniziataIl: 5_000,
      }),
    );
    state = chiamateReducer(state, chiamateAltroDispositivoRipulite('dev-1'));
    expect(Object.keys(state.chiamateAltriDispositivi)).toEqual(['dev-2']);

    state = chiamateReducer(state, relayDisconnesso());
    expect(state.chiamateAltriDispositivi).toEqual({});
  });

  it('memorizza adattamentoVideoPartecipanti per singolo riquadro e lo azzera su nuova chiamata, chiusura o reset (#34)', () => {
    // Given: una chiamata attiva con preferenze di adattamento su riquadri webcam e schermo
    let state = chiamateReducer(
      undefined,
      chiamataAvviata(buildActiveCall({ callId: 'call-fit-1' })),
    );
    expect(state.adattamentoVideoPartecipanti).toEqual({});

    // When: imposta contain su local e BOB_ID, cover su BOB_ID::screen e rimuove temporaneamente un partecipante
    state = chiamateReducer(
      state,
      adattamentoVideoPartecipanteImpostato({
        chiave: 'local',
        adattamento: 'contain',
      }),
    );
    state = chiamateReducer(
      state,
      adattamentoVideoPartecipanteImpostato({
        chiave: BOB_ID,
        adattamento: 'contain',
      }),
    );
    state = chiamateReducer(
      state,
      adattamentoVideoPartecipanteImpostato({
        chiave: `${BOB_ID}::screen`,
        adattamento: 'cover',
      }),
    );
    state = chiamateReducer(
      state,
      partecipanteChiamataRimosso(chiavePartecipanteChiamata(BOB_ID, 'dev-b')),
    );
    state = chiamateReducer(state, vistaEspansaMobileImpostata(true));

    // Then: le preferenze restano persistenti dentro la stessa chiamata anche in vista espansa
    expect(state.adattamentoVideoPartecipanti).toEqual({
      local: 'contain',
      [BOB_ID]: 'contain',
      [`${BOB_ID}::screen`]: 'cover',
    });

    // When: chiamataAvviata con stesso callId preserva le preferenze; con callId diverso le azzera
    state = chiamateReducer(
      state,
      chiamataAvviata(buildActiveCall({ callId: 'call-fit-1' })),
    );
    expect(state.adattamentoVideoPartecipanti[BOB_ID]).toBe('contain');

    state = chiamateReducer(
      state,
      chiamataAvviata(buildActiveCall({ callId: 'call-fit-2' })),
    );
    expect(state.adattamentoVideoPartecipanti).toEqual({});

    // When: imposta di nuovo e testa chiamataTerminata (callId errato ignorato, callId corretto azzera) e statoChiamateAzzerato
    state = chiamateReducer(
      state,
      adattamentoVideoPartecipanteImpostato({
        chiave: BOB_ID,
        adattamento: 'contain',
      }),
    );
    state = chiamateReducer(state, chiamataTerminata('call-mismatch'));
    expect(state.adattamentoVideoPartecipanti[BOB_ID]).toBe('contain');

    state = chiamateReducer(state, chiamataTerminata('call-fit-2'));
    expect(state.adattamentoVideoPartecipanti).toEqual({});

    state = chiamateReducer(
      state,
      chiamataAvviata(buildActiveCall({ callId: 'call-fit-3' })),
    );
    state = chiamateReducer(
      state,
      adattamentoVideoPartecipanteImpostato({
        chiave: 'local::screen',
        adattamento: 'cover',
      }),
    );
    state = chiamateReducer(state, statoChiamateAzzerato());
    expect(state.adattamentoVideoPartecipanti).toEqual({});
  });
});

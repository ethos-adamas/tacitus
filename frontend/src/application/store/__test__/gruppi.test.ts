import { describe, expect, it } from 'vitest';
import {
  parseGroupId,
  type Gruppo,
  type InvitoGruppoRicevuto,
} from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  anteprimaAlbumAggiornata,
  progressoAlbumCambiato,
} from '../albumSlice';
import { conversazioneSelezionata } from '../conversazioniSlice';
import {
  contattoAssociato,
  contattoBloccato,
  erroreGruppoRelayRicevuto,
  gruppoSciolto,
  invitoGruppoAccettatoRicevuto,
  invitoGruppoAnnullatoRicevuto,
  invitoGruppoRicevuto,
  invitoGruppoRifiutatoRicevuto,
  membroGruppoOfflineRicevuto,
  membroGruppoOnlineRicevuto,
  membroGruppoRimosso,
  membroGruppoUscitoRicevuto,
  messaggioGruppoInviato,
  messaggioGruppoNonInviato,
  messaggioGruppoRicevuto,
  reazioneGruppoApplicata,
  relayConnesso,
  relayDisconnesso,
  statoGruppoApplicato,
} from '../eventi';
import {
  bozzaGruppoAggiornata,
  gruppiCaricati,
  gruppoCreato,
  gruppoEliminatoLocalmente,
  gruppoSelezionato,
  gruppoSincronizzatoUnito,
  gruppoStatoCambiato,
  invitoGruppoAccettazioneInviata,
  invitoGruppoAnnullatoLocalmente,
  invitoGruppoInviatoLocale,
  membroGruppoRimossoLocalmente,
  prontezzaGruppoCambiata,
  reazioneGruppoNonLettaVisitata,
  rispostaGruppoImpostata,
} from '../gruppiSlice';
import { createTestStore } from '../store';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const CAROL_ID = parseTacitusId('4G4DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');

const createCreatorGroup = (): Gruppo => ({
  groupId: GROUP_ID,
  nome: 'Squadra',
  creatoreId: ALICE_ID,
  stato: 'attivo',
  epocaCorrente: 1,
  certificatoMembro: {
    creatoreNickname: 'alice',
    creatorePublicKey: 'pk-alice',
    epoca: 1,
    firma: 'sig-self',
  },
  membri: {
    [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'alice', epoca: 1 },
  },
  invitatiInAttesa: {
    [BOB_ID]: {
      tacitusId: BOB_ID,
      nickname: 'bob',
      epoca: 1,
      firma: 'sig-bob-1',
    },
  },
  revoche: {},
  messaggi: [],
  bozza: '',
  nonLetti: 0,
});

describe('Store Gruppi', () => {
  it('traccia Aggiunti vs In attesa del Creatore e aggiorna epoch su rimozione e re-invito', () => {
    // Given
    const store = createTestStore();
    store.dispatch(gruppoCreato(createCreatorGroup()));

    // When: Bob accetta l'invito ed entra online
    store.dispatch(
      invitoGruppoAccettatoRicevuto({
        groupId: GROUP_ID,
        targetId: BOB_ID,
        epoca: 1,
      }),
    );
    store.dispatch(
      membroGruppoOnlineRicevuto({
        groupId: GROUP_ID,
        membro: { tacitusId: BOB_ID, nickname: 'bob', epoca: 1 },
      }),
    );

    // Then: Bob passa da In attesa ad Aggiunti ed è online
    let gruppo = store.getState().gruppi.perGruppo[GROUP_ID];
    expect(gruppo.invitatiInAttesa[BOB_ID]).toBeUndefined();
    expect(gruppo.membri[BOB_ID]).toEqual({
      tacitusId: BOB_ID,
      nickname: 'bob',
      epoca: 1,
    });
    expect(store.getState().gruppi.presenzePerGruppo[GROUP_ID]?.[BOB_ID]).toBe(
      true,
    );

    // When: il Creatore rimuove Bob con epoca 2 e poi lo re-invita con epoca 3
    store.dispatch(
      membroGruppoRimossoLocalmente({
        groupId: GROUP_ID,
        targetId: BOB_ID,
        epoca: 2,
        firma: 'sig-revoke-2',
      }),
    );

    // Then
    gruppo = store.getState().gruppi.perGruppo[GROUP_ID];
    expect(gruppo.epocaCorrente).toBe(2);
    expect(gruppo.membri[BOB_ID]).toBeUndefined();
    expect(gruppo.revoche[BOB_ID]).toEqual({
      targetId: BOB_ID,
      epoca: 2,
      firma: 'sig-revoke-2',
    });
    expect(
      store.getState().gruppi.presenzePerGruppo[GROUP_ID]?.[BOB_ID],
    ).toBeUndefined();

    // When: Creatore re-invita Bob con epoca 3
    store.dispatch(
      invitoGruppoInviatoLocale({
        groupId: GROUP_ID,
        epocaCorrente: 3,
        invito: {
          tacitusId: BOB_ID,
          nickname: 'bob',
          epoca: 3,
          firma: 'sig-bob-3',
        },
      }),
    );

    // Then
    gruppo = store.getState().gruppi.perGruppo[GROUP_ID];
    expect(gruppo.epocaCorrente).toBe(3);
    expect(gruppo.invitatiInAttesa[BOB_ID]).toEqual({
      tacitusId: BOB_ID,
      nickname: 'bob',
      epoca: 3,
      firma: 'sig-bob-3',
    });
  });

  it('mantiene mutua esclusione tra Chat di Gruppo attiva e Conversazione 1-a-1 attiva', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
    );
    store.dispatch(gruppoCreato(createCreatorGroup()));

    // When
    store.dispatch(conversazioneSelezionata(BOB_ID));
    expect(store.getState().conversazioni.idConversazioneAttiva).toBe(BOB_ID);
    expect(store.getState().gruppi.idGruppoAttivo).toBeUndefined();

    store.dispatch(gruppoSelezionato(GROUP_ID));

    // Then
    expect(store.getState().gruppi.idGruppoAttivo).toBe(GROUP_ID);
    expect(
      store.getState().conversazioni.idConversazioneAttiva,
    ).toBeUndefined();

    // When
    store.dispatch(conversazioneSelezionata(BOB_ID));

    // Then
    expect(store.getState().conversazioni.idConversazioneAttiva).toBe(BOB_ID);
    expect(store.getState().gruppi.idGruppoAttivo).toBeUndefined();
  });

  it('passa a sola lettura rimosso preservando la cronologia e si riattiva su re-invito con epoca superiore', () => {
    // Given: Bob è membro del Gruppo di Alice e ha ricevuto un messaggio
    const store = createTestStore();
    const invito1: InvitoGruppoRicevuto = {
      groupId: GROUP_ID,
      nome: 'Squadra',
      creatoreId: ALICE_ID,
      creatoreNickname: 'alice',
      creatorePublicKey: 'pk-alice',
      epoca: 1,
      firma: 'sig-bob-1',
    };
    store.dispatch(invitoGruppoRicevuto(invito1));
    store.dispatch(invitoGruppoAccettazioneInviata(GROUP_ID));
    store.dispatch(
      statoGruppoApplicato({
        groupId: GROUP_ID,
        nome: 'Squadra',
        creatoreId: ALICE_ID,
        membri: [
          { tacitusId: ALICE_ID, nickname: 'alice', epoca: 1 },
          { tacitusId: BOB_ID, nickname: 'bob', epoca: 1 },
        ],
        revoche: [],
      }),
    );
    store.dispatch(
      messaggioGruppoRicevuto({
        groupId: GROUP_ID,
        messaggio: {
          id: 'm-1',
          mittenteId: ALICE_ID,
          mittenteNickname: 'alice',
          direzione: 'ricevuto',
          testo: 'ciao gruppo',
          creatoIl: 100,
        },
      }),
    );
    expect(store.getState().gruppi.perGruppo[GROUP_ID].nonLetti).toBe(1);

    // When: Bob viene rimosso dal Creatore
    store.dispatch(
      membroGruppoRimosso({
        groupId: GROUP_ID,
        targetId: BOB_ID,
        epoca: 2,
        firma: 'sig-rev-2',
        proprioTacitusId: BOB_ID,
      }),
    );

    // Then: stato rimosso e cronologia locale preservata
    let gruppo = store.getState().gruppi.perGruppo[GROUP_ID];
    expect(gruppo.stato).toBe('rimosso');
    expect(gruppo.messaggi).toHaveLength(1);
    expect(gruppo.messaggi[0].testo).toBe('ciao gruppo');

    // When: Bob viene re-invitato con epoca 3 e accetta
    const invito3: InvitoGruppoRicevuto = {
      ...invito1,
      epoca: 3,
      firma: 'sig-bob-3',
    };
    store.dispatch(invitoGruppoRicevuto(invito3));
    store.dispatch(invitoGruppoAccettazioneInviata(GROUP_ID));
    store.dispatch(
      statoGruppoApplicato({
        groupId: GROUP_ID,
        nome: 'Squadra',
        creatoreId: ALICE_ID,
        membri: [
          { tacitusId: ALICE_ID, nickname: 'alice', epoca: 1 },
          { tacitusId: BOB_ID, nickname: 'bob', epoca: 3 },
        ],
        revoche: [{ targetId: BOB_ID, epoca: 2, firma: 'sig-rev-2' }],
      }),
    );

    // Then: torna attivo con la vecchia cronologia intatta
    gruppo = store.getState().gruppi.perGruppo[GROUP_ID];
    expect(gruppo.stato).toBe('attivo');
    expect(gruppo.certificatoMembro.epoca).toBe(3);
    expect(gruppo.messaggi).toHaveLength(1);
    expect(gruppo.membri[BOB_ID]?.epoca).toBe(3);
  });

  it('passa a sola lettura eliminato su gruppoSciolto o errore group_dissolved e pulisce su eliminazione locale', () => {
    // Given
    const store = createTestStore();
    store.dispatch(gruppoCreato(createCreatorGroup()));
    store.dispatch(
      prontezzaGruppoCambiata({ groupId: GROUP_ID, pronto: true }),
    );
    store.dispatch(
      messaggioGruppoInviato({
        groupId: GROUP_ID,
        messaggio: {
          id: 'm-sent',
          mittenteId: ALICE_ID,
          mittenteNickname: 'alice',
          direzione: 'inviato',
          testo: 'ultimo messaggio',
          creatoIl: 200,
        },
      }),
    );

    // When
    store.dispatch(gruppoSciolto(GROUP_ID));

    // Then
    expect(store.getState().gruppi.perGruppo[GROUP_ID].stato).toBe('eliminato');
    expect(store.getState().gruppi.perGruppo[GROUP_ID].messaggi).toHaveLength(
      1,
    );
    expect(store.getState().gruppi.prontiPerGruppo[GROUP_ID]).toBeUndefined();

    // When: eliminazione cronologia locale
    store.dispatch(gruppoEliminatoLocalmente(GROUP_ID));

    // Then
    expect(store.getState().gruppi.perGruppo[GROUP_ID]).toBeUndefined();
  });

  it('gestisce errore group_member_revoked / group_dissolved su join e annullamento/rifiuto inviti', () => {
    // Given
    const store = createTestStore();
    store.dispatch(gruppoCreato(createCreatorGroup()));
    store.dispatch(
      invitoGruppoInviatoLocale({
        groupId: GROUP_ID,
        epocaCorrente: 1,
        invito: {
          tacitusId: CAROL_ID,
          nickname: 'carol',
          epoca: 1,
          firma: 'sig-carol',
        },
      }),
    );

    // When: Carol rifiuta, Creatore annulla Bob, poi join fallisce con group_member_revoked
    store.dispatch(
      invitoGruppoRifiutatoRicevuto({ groupId: GROUP_ID, targetId: CAROL_ID }),
    );
    store.dispatch(
      invitoGruppoAnnullatoLocalmente({ groupId: GROUP_ID, targetId: BOB_ID }),
    );

    // Then
    expect(
      store.getState().gruppi.perGruppo[GROUP_ID].invitatiInAttesa,
    ).toEqual({});

    // When: errore group_member_revoked su join
    store.dispatch(
      erroreGruppoRelayRicevuto({
        codice: 'group_member_revoked',
        groupId: GROUP_ID,
        azione: 'join',
      }),
    );

    // Then
    expect(store.getState().gruppi.perGruppo[GROUP_ID].stato).toBe('rimosso');

    // When: errore group_dissolved su join
    store.dispatch(gruppoStatoCambiato({ groupId: GROUP_ID, stato: 'attivo' }));
    store.dispatch(
      erroreGruppoRelayRicevuto({
        codice: 'group_dissolved',
        groupId: GROUP_ID,
        azione: 'join',
      }),
    );

    // Then
    expect(store.getState().gruppi.perGruppo[GROUP_ID].stato).toBe('eliminato');
  });

  it('azzera presenze e inviti volatili su disconnect/reconnect mantenendo perGruppo e prontiPerGruppo', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      gruppiCaricati({ perGruppo: { [GROUP_ID]: createCreatorGroup() } }),
    );
    store.dispatch(
      membroGruppoOnlineRicevuto({
        groupId: GROUP_ID,
        membro: { tacitusId: BOB_ID, nickname: 'bob', epoca: 1 },
      }),
    );
    store.dispatch(
      prontezzaGruppoCambiata({ groupId: GROUP_ID, pronto: true }),
    );
    store.dispatch(
      bozzaGruppoAggiornata({ groupId: GROUP_ID, bozza: 'bozza' }),
    );
    store.dispatch(
      invitoGruppoRicevuto({
        groupId: parseGroupId('6G6DX-6P175-0PJ6E-Q37T0-Q94YJC'),
        nome: 'Altro',
        creatoreId: BOB_ID,
        creatoreNickname: 'bob',
        creatorePublicKey: 'pk-bob',
        epoca: 1,
        firma: 'sig',
      }),
    );

    // When
    store.dispatch(
      membroGruppoOfflineRicevuto({ groupId: GROUP_ID, tacitusId: BOB_ID }),
    );
    expect(
      store.getState().gruppi.presenzePerGruppo[GROUP_ID]?.[BOB_ID],
    ).toBeUndefined();

    store.dispatch(
      membroGruppoUscitoRicevuto({ groupId: GROUP_ID, tacitusId: BOB_ID }),
    );
    store.dispatch(contattoBloccato(BOB_ID));
    store.dispatch(relayDisconnesso());
    store.dispatch(relayConnesso());
    store.dispatch(
      invitoGruppoAnnullatoRicevuto({
        groupId: parseGroupId('6G6DX-6P175-0PJ6E-Q37T0-Q94YJC'),
        targetId: ALICE_ID,
      }),
    );

    // Then
    expect(store.getState().gruppi.perGruppo[GROUP_ID].bozza).toBe('bozza');
    expect(store.getState().gruppi.presenzePerGruppo).toEqual({});
    expect(store.getState().gruppi.prontiPerGruppo[GROUP_ID]).toBe(true);
    expect(store.getState().gruppi.invitiRicevuti).toEqual({});
  });

  it('applica statoGruppoApplicato rispettando online: boolean per membro', () => {
    // Given
    const store = createTestStore();
    store.dispatch(gruppoCreato(createCreatorGroup()));

    // When
    store.dispatch(
      statoGruppoApplicato({
        groupId: GROUP_ID,
        nome: 'Squadra',
        creatoreId: ALICE_ID,
        membri: [
          {
            tacitusId: ALICE_ID,
            nickname: 'alice',
            epoca: 1,
            online: true,
          },
          {
            tacitusId: BOB_ID,
            nickname: 'bob',
            epoca: 1,
            online: false,
          },
        ],
        revoche: [],
      }),
    );

    // Then
    expect(store.getState().gruppi.perGruppo[GROUP_ID].membri[BOB_ID]).toEqual({
      tacitusId: BOB_ID,
      nickname: 'bob',
      epoca: 1,
    });
    expect(store.getState().gruppi.presenzePerGruppo[GROUP_ID]).toEqual({
      [ALICE_ID]: true,
      [BOB_ID]: false,
    });
  });

  it('gestisce rispostaInCorso nei gruppi, invio album vs risposta e rollback messaggioGruppoNonInviato', () => {
    // Given
    const store = createTestStore();
    store.dispatch(gruppoCreato(createCreatorGroup()));
    const replyRef = {
      messageId: 'gm-orig',
      senderId: BOB_ID,
      excerpt: 'messaggio nel gruppo',
    };
    store.dispatch(
      bozzaGruppoAggiornata({ groupId: GROUP_ID, bozza: 'risposta' }),
    );

    // When
    store.dispatch(
      rispostaGruppoImpostata({ groupId: GROUP_ID, rispostaA: replyRef }),
    );
    store.dispatch(
      messaggioGruppoInviato({
        groupId: GROUP_ID,
        messaggio: {
          id: 'ga-1',
          mittenteId: ALICE_ID,
          mittenteNickname: 'alice',
          direzione: 'inviato',
          testo: '',
          creatoIl: 10,
          album: { id: crypto.randomUUID(), count: 2 },
        },
      }),
    );

    // Then: album inviato non cancella bozza e rispostaInCorso
    expect(store.getState().gruppi.perGruppo[GROUP_ID].bozza).toBe('risposta');
    expect(store.getState().gruppi.perGruppo[GROUP_ID].rispostaInCorso).toEqual(
      replyRef,
    );

    // When: invio risposta testuale e poi rollback
    store.dispatch(
      messaggioGruppoInviato({
        groupId: GROUP_ID,
        messaggio: {
          id: 'gm-rep',
          mittenteId: ALICE_ID,
          mittenteNickname: 'alice',
          direzione: 'inviato',
          testo: 'risposta',
          creatoIl: 20,
          rispostaA: replyRef,
        },
      }),
    );
    expect(store.getState().gruppi.perGruppo[GROUP_ID].bozza).toBe('');
    expect(
      store.getState().gruppi.perGruppo[GROUP_ID].rispostaInCorso,
    ).toBeUndefined();

    store.dispatch(
      messaggioGruppoNonInviato({
        groupId: GROUP_ID,
        messageId: 'gm-rep',
        testo: 'risposta',
        rispostaA: replyRef,
      }),
    );

    // Then
    expect(store.getState().gruppi.perGruppo[GROUP_ID].bozza).toBe('risposta');
    expect(store.getState().gruppi.perGruppo[GROUP_ID].rispostaInCorso).toEqual(
      replyRef,
    );
    expect(
      store.getState().gruppi.perGruppo[GROUP_ID].messaggi.map(m => m.id),
    ).toEqual(['ga-1']);
  });

  it('applica, sostituisce e rimuove reazioni nei gruppi aggiornando nonLetti e reazioniNonLette solo per i propri messaggi', () => {
    // Given
    const store = createTestStore();
    store.dispatch(gruppoCreato(createCreatorGroup()));
    store.dispatch(
      messaggioGruppoInviato({
        groupId: GROUP_ID,
        messaggio: {
          id: 'gm-1',
          mittenteId: ALICE_ID,
          mittenteNickname: 'alice',
          direzione: 'inviato',
          testo: 'ciao a tutti',
          creatoIl: 100,
        },
      }),
    );
    store.dispatch(
      messaggioGruppoRicevuto({
        groupId: GROUP_ID,
        messaggio: {
          id: 'gm-other',
          mittenteId: BOB_ID,
          mittenteNickname: 'bob',
          direzione: 'ricevuto',
          testo: 'messaggio altrui',
          creatoIl: 101,
        },
      }),
    );
    expect(store.getState().gruppi.perGruppo[GROUP_ID].nonLetti).toBe(1);

    // When: reazione ricevuta sul proprio messaggio + reazione su messaggio altrui su gruppo non attivo
    store.dispatch(
      reazioneGruppoApplicata({
        groupId: GROUP_ID,
        targetMessageId: 'gm-1',
        autoreId: BOB_ID,
        emoji: '👍',
        ricevuta: true,
      }),
    );
    store.dispatch(
      reazioneGruppoApplicata({
        groupId: GROUP_ID,
        targetMessageId: 'gm-1',
        autoreId: CAROL_ID,
        emoji: '🎉',
        ricevuta: true,
      }),
    );
    store.dispatch(
      reazioneGruppoApplicata({
        groupId: GROUP_ID,
        targetMessageId: 'gm-other',
        autoreId: CAROL_ID,
        emoji: '❤️',
        ricevuta: true,
      }),
    );
    store.dispatch(
      reazioneGruppoApplicata({
        groupId: GROUP_ID,
        targetMessageId: 'gm-missing',
        autoreId: BOB_ID,
        emoji: '😮',
        ricevuta: true,
      }),
    );

    // Then: le reazioni su gm-other si vedono ma NON incrementano nonLetti né reazioniNonLette
    expect(
      store.getState().gruppi.perGruppo[GROUP_ID].messaggi[0].reazioni,
    ).toEqual({
      [BOB_ID]: '👍',
      [CAROL_ID]: '🎉',
    });
    expect(
      store.getState().gruppi.perGruppo[GROUP_ID].messaggi[1].reazioni,
    ).toEqual({
      [CAROL_ID]: '❤️',
    });
    expect(store.getState().gruppi.perGruppo[GROUP_ID].nonLetti).toBe(3);
    expect(
      store.getState().gruppi.perGruppo[GROUP_ID].reazioniNonLette,
    ).toEqual(['gm-1']);

    expect(
      store.getState().gruppi.perGruppo[GROUP_ID].reazioniNelContatore,
    ).toBe(2);
    // When: statoGruppoApplicato aggiorna il gruppo e poi si visita la reazione
    store.dispatch(
      statoGruppoApplicato({
        groupId: GROUP_ID,
        nome: 'Squadra',
        creatoreId: ALICE_ID,
        membri: [
          { tacitusId: ALICE_ID, nickname: 'alice', epoca: 1, online: true },
          { tacitusId: BOB_ID, nickname: 'bob', epoca: 1, online: true },
        ],
        revoche: [],
      }),
    );
    expect(
      store.getState().gruppi.perGruppo[GROUP_ID].reazioniNonLette,
    ).toEqual(['gm-1']);

    store.dispatch(
      reazioneGruppoNonLettaVisitata({ groupId: GROUP_ID, messageId: 'gm-1' }),
    );
    store.dispatch(
      reazioneGruppoApplicata({
        groupId: GROUP_ID,
        targetMessageId: 'gm-1',
        autoreId: BOB_ID,
        emoji: null,
        ricevuta: true,
      }),
    );

    // Then
    expect(
      store.getState().gruppi.perGruppo[GROUP_ID].reazioniNonLette,
    ).toBeUndefined();
    expect(
      store.getState().gruppi.perGruppo[GROUP_ID].messaggi[0].reazioni,
    ).toEqual({
      [CAROL_ID]: '🎉',
    });
  });

  it('pulisce anteprime e progresso di albumSlice quando il Gruppo viene eliminato, sciolto o si viene rimossi', () => {
    // Given
    const store = createTestStore();
    const seedAlbumState = () => {
      store.dispatch(
        anteprimaAlbumAggiornata({
          tacitusId: GROUP_ID,
          anteprima: { fotoIds: ['f1'], preparazione: false, invio: false },
        }),
      );
      store.dispatch(
        progressoAlbumCambiato({ tacitusId: GROUP_ID, testo: 'Invio…' }),
      );
    };

    // When / Then: gruppoEliminatoLocalmente
    seedAlbumState();
    store.dispatch(gruppoEliminatoLocalmente(GROUP_ID));
    expect(store.getState().album.anteprime[GROUP_ID]).toBeUndefined();
    expect(store.getState().album.progresso[GROUP_ID]).toBeUndefined();

    // When / Then: gruppoSciolto
    seedAlbumState();
    store.dispatch(gruppoSciolto(GROUP_ID));
    expect(store.getState().album.anteprime[GROUP_ID]).toBeUndefined();
    expect(store.getState().album.progresso[GROUP_ID]).toBeUndefined();

    // When / Then: membroGruppoRimosso su proprio ID vs altro membro
    seedAlbumState();
    store.dispatch(
      membroGruppoRimosso({
        groupId: GROUP_ID,
        targetId: BOB_ID,
        epoca: 2,
        firma: 'sig',
        proprioTacitusId: ALICE_ID,
      }),
    );
    expect(store.getState().album.anteprime[GROUP_ID]).toBeDefined();

    store.dispatch(
      membroGruppoRimosso({
        groupId: GROUP_ID,
        targetId: ALICE_ID,
        epoca: 2,
        firma: 'sig',
        proprioTacitusId: ALICE_ID,
      }),
    );
    expect(store.getState().album.anteprime[GROUP_ID]).toBeUndefined();
    expect(store.getState().album.progresso[GROUP_ID]).toBeUndefined();
  });

  it('sincronizza i metadati completi del Gruppo tra dispositivi e promuove a attivo un Gruppo prima archiviato', () => {
    // Given: un dispositivo collegato ha ricevuto prima uno stato parziale (rimosso)
    const store = createTestStore();
    store.dispatch(
      gruppoSincronizzatoUnito({
        groupId: GROUP_ID,
        nome: 'Gruppo Famiglia',
        creatoreId: ALICE_ID,
        messaggi: [],
      }),
    );
    expect(store.getState().gruppi.perGruppo[GROUP_ID].stato).toBe('rimosso');

    // When: arriva lo snapshot autorevole dal dispositivo principale con stato attivo, certificato, membri e presenze
    const fullGroup = createCreatorGroup();
    store.dispatch(
      gruppoSincronizzatoUnito({
        groupId: GROUP_ID,
        nome: fullGroup.nome,
        creatoreId: fullGroup.creatoreId,
        autorevole: true,
        stato: fullGroup.stato,
        epocaCorrente: fullGroup.epocaCorrente,
        certificatoMembro: fullGroup.certificatoMembro,
        membri: fullGroup.membri,
        invitatiInAttesa: fullGroup.invitatiInAttesa,
        revoche: fullGroup.revoche,
        presenze: { [ALICE_ID]: true, [BOB_ID]: true },
        messaggi: [],
      }),
    );

    // Then: il Gruppo diventa attivo con membri, presenze e certificato reale (non più "Rimosso")
    const synced = store.getState().gruppi.perGruppo[GROUP_ID];
    expect(synced.stato).toBe('attivo');
    expect(synced.certificatoMembro).toEqual(fullGroup.certificatoMembro);
    expect(Object.keys(synced.membri)).toEqual(Object.keys(fullGroup.membri));
    expect(store.getState().gruppi.presenzePerGruppo[GROUP_ID]).toEqual({
      [ALICE_ID]: true,
      [BOB_ID]: true,
    });

    // When: arriva uno snapshot NON autorevole (es. migrazione/delta) con stato rimosso
    store.dispatch(
      gruppoSincronizzatoUnito({
        groupId: GROUP_ID,
        nome: fullGroup.nome,
        creatoreId: fullGroup.creatoreId,
        autorevole: false,
        stato: 'rimosso',
        messaggi: [],
      }),
    );

    // Then: lo stato attivo e il certificato NON vengono mai sovrascritti
    expect(store.getState().gruppi.perGruppo[GROUP_ID].stato).toBe('attivo');
    expect(
      store.getState().gruppi.perGruppo[GROUP_ID].certificatoMembro,
    ).toEqual(fullGroup.certificatoMembro);
  });

  it('imposta e preserva creatoIl su gruppoCreato, statoGruppoApplicato e converge con Math.min su sync', () => {
    // Given: un gruppo creato con creatoIl
    const store = createTestStore();
    const initial = { ...createCreatorGroup(), creatoIl: 5_000 };
    store.dispatch(gruppoCreato(initial));
    expect(store.getState().gruppi.perGruppo[GROUP_ID].creatoIl).toBe(5_000);

    // When: arriva statoGruppoApplicato di riconnessione con un creatoIl più recente
    store.dispatch(
      statoGruppoApplicato({
        groupId: GROUP_ID,
        nome: initial.nome,
        creatoreId: initial.creatoreId,
        membri: Object.values(initial.membri),
        revoche: [],
        creatoIl: 9_000,
      }),
    );

    // Then: preserva creatoIl originale
    expect(store.getState().gruppi.perGruppo[GROUP_ID].creatoIl).toBe(5_000);

    // When: arriva gruppoSincronizzatoUnito con un creatoIl precedente
    store.dispatch(
      gruppoSincronizzatoUnito({
        groupId: GROUP_ID,
        nome: initial.nome,
        creatoreId: initial.creatoreId,
        autorevole: true,
        creatoIl: 3_500,
        messaggi: [],
      }),
    );

    // Then: converge al minimo tramite Math.min
    expect(store.getState().gruppi.perGruppo[GROUP_ID].creatoIl).toBe(3_500);
  });
});

it('conserva bozza e risposta del gruppo mentre inoltra un contatto', () => {
  // Given
  const store = createTestStore();
  store.dispatch(gruppoCreato(createCreatorGroup()));
  const rispostaA = { messageId: 'old', excerpt: 'ciao' };
  store.dispatch(
    bozzaGruppoAggiornata({ groupId: GROUP_ID, bozza: 'privata' }),
  );
  store.dispatch(rispostaGruppoImpostata({ groupId: GROUP_ID, rispostaA }));
  // When
  store.dispatch(
    messaggioGruppoInviato({
      groupId: GROUP_ID,
      messaggio: {
        id: 'shared',
        direzione: 'inviato',
        testo: '',
        creatoIl: 1000,
        mittenteId: ALICE_ID,
        mittenteNickname: 'alice',
        contattoCondiviso: { tacitusId: CAROL_ID, nickname: 'carol' },
      },
    }),
  );
  // Then
  expect(store.getState().gruppi.perGruppo[GROUP_ID]).toMatchObject({
    bozza: 'privata',
    rispostaInCorso: rispostaA,
  });
});

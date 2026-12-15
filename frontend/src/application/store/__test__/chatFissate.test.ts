import { describe, expect, it } from 'vitest';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
} from '../../../domain/elencoChat';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  chatFissataAlternata,
  chatFissateCaricate,
  chatFissateRiordinate,
  chatFissateSincronizzateApplicate,
} from '../chatFissateSlice';
import {
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  relayConnesso,
  statoApplicazioneBloccato,
} from '../eventi';
import { gruppoCreato, gruppoEliminatoLocalmente } from '../gruppiSlice';
import { identitaLocaleDisponibile } from '../identitaLocaleSlice';
import { selectChatFissate } from '../selectors';
import { createTestStore } from '../store';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const CAROL_ID = parseTacitusId('4G4DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_A_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_B_ID = parseGroupId('6G6DX-6P175-0PJ6E-Q37T0-Q94YJC');

const makeGroup = (groupId: ReturnType<typeof parseGroupId>, nome: string) => ({
  groupId,
  nome,
  creatoreId: ALICE_ID,
  stato: 'attivo' as const,
  epocaCorrente: 1,
  certificatoMembro: {
    creatoreNickname: 'alice',
    creatorePublicKey: 'pk',
    epoca: 1,
    firma: 'sig',
  },
  membri: {
    [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'alice', epoca: 1 },
  },
  invitatiInAttesa: {},
  revoche: {},
  messaggi: [],
  bozza: '',
  nonLetti: 0,
});

describe('chatFissateSlice', () => {
  it('fissa in testa (indice 0), rimuove il pin e riordina in modo deterministico con timestamp monotono', () => {
    // Given
    const store = createTestStore();
    const kBob = chiaveChatContatto(BOB_ID);
    const kCarol = chiaveChatContatto(CAROL_ID);
    const kGroup = chiaveChatGruppo(GROUP_A_ID);

    // When: fissa tre chat
    store.dispatch(chatFissataAlternata({ chiave: kBob, aggiornatoIl: 1_000 }));
    store.dispatch(
      chatFissataAlternata({ chiave: kGroup, aggiornatoIl: 1_000 }),
    );
    store.dispatch(
      chatFissataAlternata({ chiave: kCarol, aggiornatoIl: 2_000 }),
    );

    // Then: ordine LIFO in testa e aggiornatoIl monotono anche a parità di ms
    expect(selectChatFissate(store.getState())).toEqual([kCarol, kGroup, kBob]);
    expect(store.getState().chatFissate.aggiornatoIl).toBe(2_000);

    // When: riordina Bob in cima
    store.dispatch(
      chatFissateRiordinate({
        chiave: kBob,
        nuovoIndice: 0,
        aggiornatoIl: 2_500,
      }),
    );

    // Then
    expect(selectChatFissate(store.getState())).toEqual([kBob, kCarol, kGroup]);
    expect(store.getState().chatFissate.aggiornatoIl).toBe(2_500);

    // When: riordino no-op sullo stesso indice non avanza aggiornatoIl
    store.dispatch(
      chatFissateRiordinate({
        chiave: kBob,
        nuovoIndice: 0,
        aggiornatoIl: 9_999,
      }),
    );
    expect(store.getState().chatFissate.aggiornatoIl).toBe(2_500);

    // When: rimuove il pin da Carol
    store.dispatch(
      chatFissataAlternata({ chiave: kCarol, aggiornatoIl: 3_000 }),
    );
    expect(selectChatFissate(store.getState())).toEqual([kBob, kGroup]);
    expect(store.getState().chatFissate.aggiornatoIl).toBe(3_000);
  });

  it('applica LWW su chatFissateSincronizzateApplicate e normalizza su chatFissateCaricate', () => {
    // Given
    const store = createTestStore();
    const kBob = chiaveChatContatto(BOB_ID);
    const kCarol = chiaveChatContatto(CAROL_ID);
    const kGroup = chiaveChatGruppo(GROUP_A_ID);

    // When: carica snapshot con duplicati
    store.dispatch(
      chatFissateCaricate({
        ordine: [kBob, kBob, kGroup],
        aggiornatoIl: 5_000,
      }),
    );

    // Then
    expect(store.getState().chatFissate).toEqual({
      ordine: [kBob, kGroup],
      aggiornatoIl: 5_000,
    });

    // When: arriva sync remoto più vecchio o uguale -> ignorato
    store.dispatch(
      chatFissateSincronizzateApplicate({
        ordine: [kCarol],
        aggiornatoIl: 4_000,
      }),
    );
    store.dispatch(
      chatFissateSincronizzateApplicate({
        ordine: [kCarol],
        aggiornatoIl: 5_000,
      }),
    );
    expect(store.getState().chatFissate).toEqual({
      ordine: [kBob, kGroup],
      aggiornatoIl: 5_000,
    });

    // When: arriva sync remoto più recente -> applicato
    store.dispatch(
      chatFissateSincronizzateApplicate({
        ordine: [kCarol, kGroup],
        aggiornatoIl: 6_000,
      }),
    );
    expect(store.getState().chatFissate).toEqual({
      ordine: [kCarol, kGroup],
      aggiornatoIl: 6_000,
    });
  });

  it('pulisce automaticamente le chiavi fissate su contattoRimosso, contattoBloccato, relayConnesso(blockedIds) e gruppoEliminatoLocalmente', () => {
    // Given
    const store = createTestStore();
    const kBob = chiaveChatContatto(BOB_ID);
    const kCarol = chiaveChatContatto(CAROL_ID);
    const kGroupA = chiaveChatGruppo(GROUP_A_ID);
    const kGroupB = chiaveChatGruppo(GROUP_B_ID);

    store.dispatch(
      contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: CAROL_ID,
        nickname: 'carol',
        online: true,
      }),
    );
    store.dispatch(gruppoCreato(makeGroup(GROUP_A_ID, 'Gruppo A')));
    store.dispatch(gruppoCreato(makeGroup(GROUP_B_ID, 'Gruppo B')));
    store.dispatch(
      chatFissateCaricate({
        ordine: [kBob, kGroupA, kCarol, kGroupB],
        aggiornatoIl: 1_000,
      }),
    );

    // When
    store.dispatch(contattoRimosso(BOB_ID));
    store.dispatch(gruppoEliminatoLocalmente(GROUP_A_ID));
    store.dispatch(contattoBloccato(CAROL_ID));

    // Then: restano solo i validi e aggiornatoIl non viene alterato dalla pulizia in cascata
    expect(selectChatFissate(store.getState())).toEqual([kGroupB]);
    expect(store.getState().chatFissate.aggiornatoIl).toBe(1_000);

    // When: blocco sincronizzato dal relay su un contatto fissato
    store.dispatch(
      chatFissateCaricate({
        ordine: [kBob, kGroupB],
        aggiornatoIl: 2_000,
      }),
    );
    store.dispatch(relayConnesso({ blockedIds: [BOB_ID] }));

    // Then
    expect(selectChatFissate(store.getState())).toEqual([kGroupB]);
  });

  it('azzera chatFissate su statoApplicazioneBloccato', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
    store.dispatch(
      chatFissataAlternata({
        chiave: chiaveChatContatto(BOB_ID),
        aggiornatoIl: 1_000,
      }),
    );
    expect(selectChatFissate(store.getState())).toHaveLength(1);

    // When
    store.dispatch(statoApplicazioneBloccato());

    // Then
    expect(store.getState().chatFissate).toEqual({ ordine: [] });
  });

  it('chatFissateRiordinate mappa nuovoIndice sulle chiaviVisibili preservando le chiavi orfane', () => {
    // Given: stato con chiave orfana davanti a Bob e Carol
    const store = createTestStore();
    const kOrphan = chiaveChatGruppo(GROUP_B_ID);
    const kBob = chiaveChatContatto(BOB_ID);
    const kCarol = chiaveChatContatto(CAROL_ID);
    store.dispatch(
      chatFissateCaricate({
        ordine: [kOrphan, kBob, kCarol],
        aggiornatoIl: 1_000,
      }),
    );

    // When: sposta Bob da indice visibile 0 -> 1 passando chiaviVisibili = [kBob, kCarol]
    store.dispatch(
      chatFissateRiordinate({
        chiave: kBob,
        nuovoIndice: 1,
        chiaviVisibili: [kBob, kCarol],
        aggiornatoIl: 2_000,
      }),
    );

    // Then: kBob finisce dopo kCarol, kOrphan resta intatto e aggiornatoIl avanza
    expect(store.getState().chatFissate).toEqual({
      ordine: [kOrphan, kCarol, kBob],
      aggiornatoIl: 2_000,
    });

    // When: sposta Bob di nuovo in alto (indice visibile 0)
    store.dispatch(
      chatFissateRiordinate({
        chiave: kBob,
        nuovoIndice: 0,
        chiaviVisibili: [kCarol, kBob],
        aggiornatoIl: 3_000,
      }),
    );

    // Then
    expect(store.getState().chatFissate).toEqual({
      ordine: [kOrphan, kBob, kCarol],
      aggiornatoIl: 3_000,
    });
  });
});

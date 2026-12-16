import { describe, expect, it } from 'vitest';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
} from '../../../domain/elencoChat';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  chatArchiviataAlternata,
  chatArchiviateCaricate,
  chatArchiviateSincronizzateApplicate,
  chatRimossaDaArchivio,
  rimuoviArchivioSuMessaggioImpostato,
} from '../chatArchiviateSlice';
import { chatFissataAlternata } from '../chatFissateSlice';
import {
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  relayConnesso,
  statoApplicazioneBloccato,
} from '../eventi';
import { gruppoCreato, gruppoEliminatoLocalmente } from '../gruppiSlice';
import { identitaLocaleDisponibile } from '../identitaLocaleSlice';
import { vistaArchivioImpostata } from '../navigazioneSlice';
import {
  selectArchivioAperto,
  selectChatArchiviate,
  selectChatFissate,
  selectIsChatArchiviata,
  selectRimuoviArchivioSuMessaggio,
} from '../selectors';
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

describe('chatArchiviateSlice e navigazione archivio', () => {
  it('archivia, disarchivia, rimuove i pin in conflitto e gestisce rimuoviAllArrivoMessaggio con timestamp monotono', () => {
    // Given
    const store = createTestStore();
    const kBob = chiaveChatContatto(BOB_ID);
    const kGroup = chiaveChatGruppo(GROUP_A_ID);
    expect(selectChatArchiviate(store.getState())).toEqual([]);
    expect(selectRimuoviArchivioSuMessaggio(store.getState())).toBe(true);
    expect(selectArchivioAperto(store.getState())).toBe(false);

    // Fissa Bob prima di archiviarlo
    store.dispatch(chatFissataAlternata({ chiave: kBob, aggiornatoIl: 500 }));
    expect(selectChatFissate(store.getState())).toEqual([kBob]);

    // When: archivia Bob e GroupA
    store.dispatch(
      chatArchiviataAlternata({ chiave: kBob, aggiornatoIl: 1_000 }),
    );
    store.dispatch(
      chatArchiviataAlternata({ chiave: kGroup, aggiornatoIl: 1_000 }),
    );

    // Then: Bob viene rimosso dai pin, archivio aggiornato con timestamp monotono
    expect(selectChatFissate(store.getState())).toEqual([]);
    expect(selectChatArchiviate(store.getState())).toEqual([kGroup, kBob]);
    expect(selectIsChatArchiviata(store.getState(), kBob)).toBe(true);
    expect(store.getState().chatArchiviate.aggiornatoIl).toBe(1_001);

    // When: rimuove Bob con chatRimossaDaArchivio e ripete (no-op)
    store.dispatch(
      chatRimossaDaArchivio({ chiave: kBob, aggiornatoIl: 2_000 }),
    );
    expect(selectChatArchiviate(store.getState())).toEqual([kGroup]);
    expect(store.getState().chatArchiviate.aggiornatoIl).toBe(2_000);
    store.dispatch(
      chatRimossaDaArchivio({ chiave: kBob, aggiornatoIl: 9_000 }),
    );
    expect(store.getState().chatArchiviate.aggiornatoIl).toBe(2_000);

    // When: aggiorna preferenza rimuoviAllArrivoMessaggio e vistaArchivioImpostata
    store.dispatch(
      rimuoviArchivioSuMessaggioImpostato({
        valore: false,
        aggiornatoIl: 3_000,
      }),
    );
    store.dispatch(vistaArchivioImpostata(true));

    // Then
    expect(selectRimuoviArchivioSuMessaggio(store.getState())).toBe(false);
    expect(store.getState().chatArchiviate.aggiornatoIl).toBe(3_000);
    expect(selectArchivioAperto(store.getState())).toBe(true);
  });

  it('applica LWW su chatArchiviateSincronizzateApplicate e rimuove eventuali pin remoti archiviati', () => {
    // Given
    const store = createTestStore();
    const kBob = chiaveChatContatto(BOB_ID);
    const kCarol = chiaveChatContatto(CAROL_ID);
    const kGroup = chiaveChatGruppo(GROUP_A_ID);

    store.dispatch(chatFissataAlternata({ chiave: kCarol, aggiornatoIl: 100 }));
    store.dispatch(
      chatArchiviateCaricate({
        chiavi: [kBob, kBob, kGroup],
        rimuoviAllArrivoMessaggio: true,
        aggiornatoIl: 5_000,
      }),
    );
    expect(store.getState().chatArchiviate).toEqual({
      chiavi: [kBob, kGroup],
      rimuoviAllArrivoMessaggio: true,
      aggiornatoIl: 5_000,
    });

    // When: sync remoto più vecchio o uguale -> ignorato da chatArchiviate
    store.dispatch(
      chatArchiviateSincronizzateApplicate({
        chiavi: [kBob],
        rimuoviAllArrivoMessaggio: false,
        aggiornatoIl: 4_000,
      }),
    );
    store.dispatch(
      chatArchiviateSincronizzateApplicate({
        chiavi: [kBob],
        rimuoviAllArrivoMessaggio: false,
        aggiornatoIl: 5_000,
      }),
    );
    expect(store.getState().chatArchiviate).toEqual({
      chiavi: [kBob, kGroup],
      rimuoviAllArrivoMessaggio: true,
      aggiornatoIl: 5_000,
    });

    // When: sync remoto più recente che archivia Carol (prima fissata) -> applicato e depinnato
    store.dispatch(
      chatArchiviateSincronizzateApplicate({
        chiavi: [kCarol, kGroup],
        rimuoviAllArrivoMessaggio: false,
        aggiornatoIl: 6_000,
      }),
    );

    // Then
    expect(store.getState().chatArchiviate).toEqual({
      chiavi: [kCarol, kGroup],
      rimuoviAllArrivoMessaggio: false,
      aggiornatoIl: 6_000,
    });
    expect(selectChatFissate(store.getState())).toEqual([]);
  });

  it('pulisce in cascata su contattoRimosso, contattoBloccato, relayConnesso(blockedIds) e gruppoEliminatoLocalmente senza avanzare aggiornatoIl', () => {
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
      chatArchiviateCaricate({
        chiavi: [kBob, kGroupA, kCarol, kGroupB],
        aggiornatoIl: 1_500,
      }),
    );

    // When
    store.dispatch(contattoRimosso(BOB_ID));
    store.dispatch(gruppoEliminatoLocalmente(GROUP_A_ID));
    store.dispatch(contattoBloccato(CAROL_ID));

    // Then
    expect(selectChatArchiviate(store.getState())).toEqual([kGroupB]);
    expect(store.getState().chatArchiviate.aggiornatoIl).toBe(1_500);

    // When: relay segnala contatto bloccato
    store.dispatch(
      chatArchiviateCaricate({
        chiavi: [kBob, kGroupB],
        aggiornatoIl: 2_500,
      }),
    );
    store.dispatch(relayConnesso({ blockedIds: [BOB_ID] }));

    // Then
    expect(selectChatArchiviate(store.getState())).toEqual([kGroupB]);
    expect(store.getState().chatArchiviate.aggiornatoIl).toBe(2_500);
  });

  it('azzera chatArchiviate e navigazione.archivioAperto su statoApplicazioneBloccato', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
    store.dispatch(
      chatArchiviataAlternata({
        chiave: chiaveChatContatto(BOB_ID),
        aggiornatoIl: 1_000,
      }),
    );
    store.dispatch(rimuoviArchivioSuMessaggioImpostato(false));
    store.dispatch(vistaArchivioImpostata(true));

    // When
    store.dispatch(statoApplicazioneBloccato());

    // Then
    expect(store.getState().chatArchiviate).toEqual({
      chiavi: [],
      rimuoviAllArrivoMessaggio: true,
    });
    expect(selectArchivioAperto(store.getState())).toBe(false);
  });
});

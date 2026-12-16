import { describe, expect, it } from 'vitest';
import {
  alternaChatArchiviata,
  alternaChatFissata,
  chiaveChatContatto,
  chiaveChatGruppo,
  MAX_CHAT_ARCHIVIATE,
  MAX_CHAT_FISSATE,
  normalizzaChatArchiviate,
  normalizzaChatFissate,
  ordinaVociChat,
  parseChiaveChat,
  pulisciChatFissate,
  riordinaChatFissate,
  ultimoTimestampChat,
  type ChiaveChat,
} from '../elencoChat';
import { parseGroupId } from '../gruppi';
import { parseTacitusId } from '../tacitusId';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const CAROL_ID = parseTacitusId('4G4DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_A_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_B_ID = parseGroupId('6G6DX-6P175-0PJ6E-Q37T0-Q94YJC');

const makeId = (index: number): string => {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  let remaining = index;
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix = alphabet[remaining % 32] + suffix;
    remaining = Math.floor(remaining / 32);
  }
  return `2G2DX-6P175-0PJ6E-Q37T0-${suffix}`;
};

describe('elencoChat — chiavi chat, pin/riordino e ordinamento cronologico', () => {
  it('costruisce e valida chiavi chat per contatti e gruppi scartando input non validi', () => {
    // Given
    const keyContatto = chiaveChatContatto(ALICE_ID);
    const keyGruppo = chiaveChatGruppo(GROUP_A_ID);

    // When
    const parsedContatto = parseChiaveChat(keyContatto);
    const parsedContattoLower = parseChiaveChat(
      `contatto:${ALICE_ID.toLowerCase().replaceAll('-', '')}`,
    );
    const parsedGruppo = parseChiaveChat(keyGruppo);
    const invalidCases = [
      '',
      'contatto:',
      'gruppo:',
      'contatto:non-valido',
      'gruppo:non-valido',
      `salvati:${ALICE_ID}`,
      ` contatto:${ALICE_ID}`,
      ALICE_ID,
    ].map(parseChiaveChat);

    // Then
    expect(keyContatto).toBe(`contatto:${ALICE_ID}`);
    expect(keyGruppo).toBe(`gruppo:${GROUP_A_ID}`);
    expect(parsedContatto).toEqual({ tipo: 'contatto', id: ALICE_ID });
    expect(parsedContattoLower).toEqual({ tipo: 'contatto', id: ALICE_ID });
    expect(parsedGruppo).toEqual({ tipo: 'gruppo', id: GROUP_A_ID });
    expect(invalidCases.every(item => item === undefined)).toBe(true);
  });

  it('normalizza chatFissate canonicalizzando, deduplicando, scartando voci invalide e limitando a MAX_CHAT_FISSATE', () => {
    // Given
    const rawKeys = [
      `contatto:${ALICE_ID.toLowerCase().replaceAll('-', '')}`,
      'chiave:invalida',
      chiaveChatContatto(ALICE_ID),
      chiaveChatGruppo(GROUP_A_ID),
      'contatto:bad',
      chiaveChatContatto(BOB_ID),
    ];
    const overflowKeys: string[] = [];
    for (let i = 0; i < MAX_CHAT_FISSATE + 10; i += 1) {
      overflowKeys.push(`contatto:${makeId(i)}`);
    }

    // When
    const normalized = normalizzaChatFissate(rawKeys);
    const bounded = normalizzaChatFissate(overflowKeys);

    // Then
    expect(MAX_CHAT_FISSATE).toBe(64);
    expect(normalized).toEqual([
      chiaveChatContatto(ALICE_ID),
      chiaveChatGruppo(GROUP_A_ID),
      chiaveChatContatto(BOB_ID),
    ]);
    expect(bounded).toHaveLength(MAX_CHAT_FISSATE);
    expect(bounded[0]).toBe(`contatto:${makeId(0)}`);
    expect(bounded[MAX_CHAT_FISSATE - 1]).toBe(
      `contatto:${makeId(MAX_CHAT_FISSATE - 1)}`,
    );
  });

  it('calcola ultimoTimestampChat come massimo creatoIl valido o 0 se vuoto', () => {
    // Given
    const empty: Array<{ creatoIl: number }> = [];
    const outOfOrder = [
      { creatoIl: 1_000 },
      { creatoIl: 5_000 },
      { creatoIl: 3_000 },
    ];
    const invalidTimestamps = [
      { creatoIl: 0 },
      { creatoIl: -50 },
      { creatoIl: Number.NaN },
      { creatoIl: Number.POSITIVE_INFINITY },
    ];

    // When & Then
    expect(ultimoTimestampChat(empty)).toBe(0);
    expect(ultimoTimestampChat(outOfOrder)).toBe(5_000);
    expect(ultimoTimestampChat(invalidTimestamps)).toBe(0);
  });

  it('alternaChatFissata aggiunge in testa (indice 0) e rimuove se già fissata senza mutare input', () => {
    // Given
    const kAlice = chiaveChatContatto(ALICE_ID);
    const kBob = chiaveChatContatto(BOB_ID);
    const kGroup = chiaveChatGruppo(GROUP_A_ID);
    const initial: readonly ChiaveChat[] = [kAlice, kGroup];

    // When
    const pinnedBob = alternaChatFissata(initial, kBob);
    const unpinnedAlice = alternaChatFissata(pinnedBob, kAlice);

    // Then
    expect(initial).toEqual([kAlice, kGroup]);
    expect(pinnedBob).toEqual([kBob, kAlice, kGroup]);
    expect(unpinnedAlice).toEqual([kBob, kGroup]);
  });

  it('alternaChatFissata mantiene il limite MAX_CHAT_FISSATE quando si fissa oltre la capienza', () => {
    // Given
    const full: ChiaveChat[] = [];
    for (let i = 0; i < MAX_CHAT_FISSATE; i += 1) {
      full.push(chiaveChatContatto(parseTacitusId(makeId(i))));
    }
    const extra = chiaveChatGruppo(GROUP_A_ID);

    // When
    const next = alternaChatFissata(full, extra);

    // Then
    expect(next).toHaveLength(MAX_CHAT_FISSATE);
    expect(next[0]).toBe(extra);
    expect(next[MAX_CHAT_FISSATE - 1]).toBe(full[MAX_CHAT_FISSATE - 2]);
  });

  it('riordinaChatFissate sposta in modo deterministico con clamping sugli estremi e no-op se assente', () => {
    // Given
    const kAlice = chiaveChatContatto(ALICE_ID);
    const kBob = chiaveChatContatto(BOB_ID);
    const kCarol = chiaveChatContatto(CAROL_ID);
    const kGroup = chiaveChatGruppo(GROUP_A_ID);
    const list: readonly ChiaveChat[] = [kAlice, kBob, kCarol];

    // When & Then
    expect(riordinaChatFissate(list, kCarol, 0)).toEqual([
      kCarol,
      kAlice,
      kBob,
    ]);
    expect(riordinaChatFissate(list, kAlice, 2)).toEqual([
      kBob,
      kCarol,
      kAlice,
    ]);
    expect(riordinaChatFissate(list, kBob, -10)).toEqual([
      kBob,
      kAlice,
      kCarol,
    ]);
    expect(riordinaChatFissate(list, kBob, 99)).toEqual([kAlice, kCarol, kBob]);
    expect(riordinaChatFissate(list, kBob, 1)).toEqual([kAlice, kBob, kCarol]);
    expect(riordinaChatFissate(list, kGroup, 0)).toEqual([
      kAlice,
      kBob,
      kCarol,
    ]);
    expect(riordinaChatFissate(list, kBob, Number.NaN)).toEqual([
      kAlice,
      kBob,
      kCarol,
    ]);
    expect(list).toEqual([kAlice, kBob, kCarol]);
  });

  it('riordinaChatFissate riordina correttamente rispetto a chiaviVisibili preservando le chiavi orfane', () => {
    // Given: una lista con una chiave orfana in testa e due chat visibili [Bob, Carol]
    const kOrphan = chiaveChatContatto(
      parseTacitusId('7G7DX-6P175-0PJ6E-Q37T0-Q94YJC'),
    );
    const kOrphanMid = chiaveChatGruppo(GROUP_B_ID);
    const kBob = chiaveChatContatto(BOB_ID);
    const kCarol = chiaveChatContatto(CAROL_ID);
    const kAlice = chiaveChatContatto(ALICE_ID);
    const listWithLeadingOrphan: readonly ChiaveChat[] = [
      kOrphan,
      kBob,
      kCarol,
    ];
    const visibleTwo: readonly ChiaveChat[] = [kBob, kCarol];

    // When: sposta Bob da indice visibile 0 -> 1 e Carol da indice visibile 1 -> 0
    const movedDown = riordinaChatFissate(
      listWithLeadingOrphan,
      kBob,
      1,
      visibleTwo,
    );
    const movedUp = riordinaChatFissate(
      listWithLeadingOrphan,
      kCarol,
      0,
      visibleTwo,
    );
    const sameVisibleSlot = riordinaChatFissate(
      listWithLeadingOrphan,
      kBob,
      0,
      visibleTwo,
    );

    // Then: entrambi gli spostamenti invertono Bob e Carol preservando kOrphan
    expect(movedDown).toEqual([kOrphan, kCarol, kBob]);
    expect(movedUp).toEqual([kOrphan, kCarol, kBob]);
    expect(sameVisibleSlot).toEqual([kOrphan, kBob, kCarol]);

    // Given: orfani in testa e in mezzo con tre visibili [Bob, Carol, Alice]
    const mixed: readonly ChiaveChat[] = [
      kOrphan,
      kBob,
      kOrphanMid,
      kCarol,
      kAlice,
    ];
    const visibleThree: readonly ChiaveChat[] = [kBob, kCarol, kAlice];

    // When: sposta Alice in testa (0) e Bob in posizione centrale (1)
    const aliceTop = riordinaChatFissate(mixed, kAlice, 0, visibleThree);
    const bobMiddle = riordinaChatFissate(mixed, kBob, 1, visibleThree);

    // Then: tutti gli orfani restano intatti e l'ordine visibile corrisponde agli indici richiesti
    expect(aliceTop).toEqual([kOrphan, kAlice, kBob, kOrphanMid, kCarol]);
    expect(bobMiddle).toEqual([kOrphan, kOrphanMid, kCarol, kBob, kAlice]);
  });

  it('pulisciChatFissate rimuove chiavi orfane preservando ordine delle valide', () => {
    // Given
    const kAlice = chiaveChatContatto(ALICE_ID);
    const kBob = chiaveChatContatto(BOB_ID);
    const kGroup = chiaveChatGruppo(GROUP_A_ID);
    const valide = new Set<ChiaveChat>([kGroup, kAlice]);

    // When
    const cleaned = pulisciChatFissate([kBob, kAlice, kGroup], valide);

    // Then
    expect(cleaned).toEqual([kAlice, kGroup]);
  });

  it('ordinaVociChat mette fissate nell’ordine utente sopra recenti ordinate per ultimoMessaggioIl DESC con tie-breaker stabile', () => {
    // Given: gruppi prima dei contatti nell’ordine naturale di inserimento
    const kGroupA = chiaveChatGruppo(GROUP_A_ID);
    const kGroupB = chiaveChatGruppo(GROUP_B_ID);
    const kAlice = chiaveChatContatto(ALICE_ID);
    const kBob = chiaveChatContatto(BOB_ID);
    const kCarol = chiaveChatContatto(CAROL_ID);
    const orphan = chiaveChatGruppo(
      parseGroupId('7G7DX-6P175-0PJ6E-Q37T0-Q94YJC'),
    );

    const voci = [
      { chiave: kGroupA, ultimoMessaggioIl: 0, label: 'GroupA' },
      { chiave: kGroupB, ultimoMessaggioIl: 2_000, label: 'GroupB' },
      { chiave: kAlice, ultimoMessaggioIl: 0, label: 'Alice' },
      { chiave: kBob, ultimoMessaggioIl: 5_000, label: 'Bob' },
      { chiave: kCarol, ultimoMessaggioIl: 0, label: 'Carol' },
    ];
    const chatFissate: ChiaveChat[] = [kAlice, orphan, kGroupB];

    // When
    const { fissate, recenti } = ordinaVociChat(voci, chatFissate);

    // Then: fissate nell'ordine esatto dell'utente anche se Bob ha un messaggio più recente
    expect(fissate.map(v => v.label)).toEqual(['Alice', 'GroupB']);
    // recenti: Bob (5000) prima, poi pareggio a 0 preserva ordine di inserimento (GroupA prima di Carol)
    expect(recenti.map(v => v.label)).toEqual(['Bob', 'GroupA', 'Carol']);
  });

  it('normalizza e alterna chatArchiviate con deduplica, scarto invalidi e cap MAX_CHAT_ARCHIVIATE (512)', () => {
    // Given
    const rawKeys = [
      `contatto:${ALICE_ID.toLowerCase().replaceAll('-', '')}`,
      'invalida:chiave',
      chiaveChatContatto(ALICE_ID),
      chiaveChatGruppo(GROUP_A_ID),
    ];
    const overflowKeys: string[] = [];
    for (let i = 0; i < MAX_CHAT_ARCHIVIATE + 15; i += 1) {
      overflowKeys.push(`contatto:${makeId(i)}`);
    }

    // When
    const normalized = normalizzaChatArchiviate(rawKeys);
    const bounded = normalizzaChatArchiviate(overflowKeys);
    const kBob = chiaveChatContatto(BOB_ID);
    const added = alternaChatArchiviata(normalized, kBob);
    const removed = alternaChatArchiviata(added, chiaveChatContatto(ALICE_ID));

    // Then
    expect(MAX_CHAT_ARCHIVIATE).toBe(512);
    expect(normalized).toEqual([
      chiaveChatContatto(ALICE_ID),
      chiaveChatGruppo(GROUP_A_ID),
    ]);
    expect(bounded).toHaveLength(MAX_CHAT_ARCHIVIATE);
    expect(added).toEqual([
      kBob,
      chiaveChatContatto(ALICE_ID),
      chiaveChatGruppo(GROUP_A_ID),
    ]);
    expect(removed).toEqual([kBob, chiaveChatGruppo(GROUP_A_ID)]);
  });

  it('ordinaVociChat partiziona archiviate escludendole da fissate e recenti e ordinandole per ultimoMessaggioIl DESC', () => {
    // Given
    const kGroupA = chiaveChatGruppo(GROUP_A_ID);
    const kGroupB = chiaveChatGruppo(GROUP_B_ID);
    const kAlice = chiaveChatContatto(ALICE_ID);
    const kBob = chiaveChatContatto(BOB_ID);
    const kCarol = chiaveChatContatto(CAROL_ID);

    const voci = [
      { chiave: kGroupA, ultimoMessaggioIl: 1_000, label: 'GroupA' },
      { chiave: kGroupB, ultimoMessaggioIl: 6_000, label: 'GroupB' },
      { chiave: kAlice, ultimoMessaggioIl: 2_000, label: 'Alice' },
      { chiave: kBob, ultimoMessaggioIl: 5_000, label: 'Bob' },
      { chiave: kCarol, ultimoMessaggioIl: 9_000, label: 'Carol' },
    ];

    // When: Alice è fissata ma anche presente in archiviate, Carol è archiviata, GroupB è fissata
    const { fissate, recenti, archiviate } = ordinaVociChat(
      voci,
      [kAlice, kGroupB],
      [kAlice, kCarol],
    );

    // Then: archiviate vengono escluse da fissate/recenti e ordinate DESC
    expect(fissate.map(v => v.label)).toEqual(['GroupB']);
    expect(recenti.map(v => v.label)).toEqual(['Bob', 'GroupA']);
    expect(archiviate.map(v => v.label)).toEqual(['Carol', 'Alice']);
  });
});

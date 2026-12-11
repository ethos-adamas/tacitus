import { describe, expect, it, vi } from 'vitest';
import { parseGroupId } from '../gruppi';
import {
  calcolaContattiDaRichiedere,
  creaBundleMigrazione,
  parseBundleMigrazione,
  unisciMessaggiCronologici,
} from '../mergeIdentita';
import type { Messaggio } from '../messaggi';
import { parseTacitusId } from '../tacitusId';

const ID_PC = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const ID_PHONE = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
const ID_PIERO = parseTacitusId('4J4FZ-8R397-2RM8G-S59W2-S16AME');
const ID_MARIA = parseTacitusId('5K5GA-9S4A8-3SN9H-T6AX3-T27BNF');
const GROUP_ID = parseGroupId('6L6HB-AT5B9-4T0AJ-V7BY4-V38CPG');

describe('mergeIdentita', () => {
  it('unisce messaggi cronologicamente senza perdite deduplicando per id e fondendo le reazioni', () => {
    // Given
    const pcMessages: Messaggio[] = [
      {
        id: 'm1',
        direzione: 'inviato',
        testo: 'Primo da PC',
        creatoIl: 1_000,
        reazioni: { [ID_PC]: '👍' },
      },
      {
        id: 'm3',
        direzione: 'ricevuto',
        testo: 'Terzo da Piero',
        creatoIl: 3_000,
      },
    ];
    const phoneMessages: Messaggio[] = [
      {
        id: 'm1',
        direzione: 'inviato',
        testo: 'Primo da PC',
        creatoIl: 1_000,
        reazioni: { [ID_PIERO]: '🔥' },
      },
      {
        id: 'm2',
        direzione: 'inviato',
        testo: 'Secondo da Telefono',
        creatoIl: 2_000,
      },
    ];

    // When
    const { aggiunti, uniti } = unisciMessaggiCronologici(
      pcMessages,
      phoneMessages,
    );

    // Then
    expect(aggiunti).toBe(1);
    expect(uniti.map(m => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(uniti[0].reazioni).toEqual({ [ID_PC]: '👍', [ID_PIERO]: '🔥' });
  });

  it('crea e valida un bundle di migrazione ed elenca solo i contatti nuovi non bloccati da richiedere', () => {
    // Given
    const bundle = creaBundleMigrazione({
      sorgenteTacitusId: ID_PHONE,
      contatti: {
        [ID_PIERO]: { tacitusId: ID_PIERO, nickname: 'piero' },
        [ID_MARIA]: { tacitusId: ID_MARIA, nickname: 'maria' },
      },
      conversazioni: {
        [ID_PIERO]: {
          messaggi: [
            {
              id: 'p1',
              direzione: 'inviato',
              testo: 'Ciao Piero dal telefono',
              creatoIl: 1_500,
            },
          ],
        },
      },
      gruppi: {},
      messaggiSalvati: [
        {
          id: 's1',
          direzione: 'inviato',
          testo: 'Nota sul telefono',
          creatoIl: 1_200,
        },
      ],
      nowMs: 5_000,
    });

    // When
    const parsed = parseBundleMigrazione(JSON.parse(JSON.stringify(bundle)));
    const daRichiedere = calcolaContattiDaRichiedere(
      { [ID_PIERO]: { tacitusId: ID_PIERO, nickname: 'piero' } },
      {},
      ID_PC,
      bundle,
    );

    // Then
    expect(parsed).toEqual(bundle);
    expect(parseBundleMigrazione({ version: 2 })).toBeUndefined();
    expect(daRichiedere).toEqual([ID_MARIA]);
  });

  it('include i contatti già inseriti come da-riattivare quando vengono fornite le relazioni esistenti', () => {
    // Given: sync.migration_contacts ha già aggiunto entrambi i contatti, ma solo Piero ha una relazione attiva
    const bundle = {
      contatti: [
        { tacitusId: ID_PIERO, nickname: 'piero' },
        { tacitusId: ID_MARIA, nickname: 'maria' },
      ],
    };
    const contattiEsistenti = {
      [ID_PIERO]: { tacitusId: ID_PIERO, nickname: 'piero' },
      [ID_MARIA]: { tacitusId: ID_MARIA, nickname: 'maria' },
    };
    const relazioniEsistenti = {
      [ID_PIERO]: { tacitusId: ID_PIERO, stato: 'attiva' as const },
      [ID_MARIA]: { tacitusId: ID_MARIA, stato: 'da-riattivare' as const },
    };

    // When
    const daRichiedere = calcolaContattiDaRichiedere(
      contattiEsistenti,
      {},
      ID_PC,
      bundle,
      relazioniEsistenti,
    );

    // Then: Maria deve ricevere la richiesta di contatto automatica
    expect(daRichiedere).toEqual([ID_MARIA]);
  });

  it('rifiuta un bundle di migrazione con messaggi di conversazione, gruppo o salvati malformati', () => {
    // Given: un bundle base valido da corrompere sezione per sezione
    const baseBundle = {
      version: 1,
      sorgenteTacitusId: ID_PHONE,
      creatoIl: 5_000,
      contatti: [{ tacitusId: ID_PIERO, nickname: 'piero' }],
      conversazioni: {
        [ID_PIERO]: [
          {
            id: 'm-1',
            direzione: 'inviato',
            testo: 'Ciao',
            creatoIl: 1_500,
          },
        ],
      },
      gruppi: {
        [GROUP_ID]: {
          groupId: GROUP_ID,
          nome: 'Gruppo Test',
          creatoreId: ID_PC,
          messaggi: [
            {
              id: 'gm-1',
              mittenteId: ID_PIERO,
              mittenteNickname: 'piero',
              direzione: 'ricevuto',
              testo: 'Ciao gruppo',
              creatoIl: 2_000,
            },
          ],
        },
      },
      messaggiSalvati: [
        {
          id: 's-1',
          direzione: 'inviato',
          testo: 'Nota',
          creatoIl: 1_200,
        },
      ],
    };

    // When / Then: il bundle valido viene accettato
    expect(parseBundleMigrazione(baseBundle)).toBeDefined();

    // When / Then: messaggio malformato in conversazioni -> rifiutato
    expect(
      parseBundleMigrazione({
        ...baseBundle,
        conversazioni: {
          [ID_PIERO]: [{ id: 'm-bad', direzione: 'invalido', testo: 42 }],
        },
      }),
    ).toBeUndefined();

    // When / Then: messaggio malformato in gruppi (manca mittenteId valido) -> rifiutato
    expect(
      parseBundleMigrazione({
        ...baseBundle,
        gruppi: {
          [GROUP_ID]: {
            ...baseBundle.gruppi[GROUP_ID],
            messaggi: [
              {
                id: 'gm-bad',
                mittenteId: 'not-a-tacitus-id',
                mittenteNickname: 'piero',
                direzione: 'ricevuto',
                testo: 'Oops',
                creatoIl: 2_000,
              },
            ],
          },
        },
      }),
    ).toBeUndefined();

    // When / Then: messaggio malformato in messaggiSalvati -> rifiutato
    expect(
      parseBundleMigrazione({
        ...baseBundle,
        messaggiSalvati: [
          { id: '', direzione: 'inviato', testo: 'x', creatoIl: -1 },
        ],
      }),
    ).toBeUndefined();

    // When / Then: reazione corrotta su messaggio -> rifiutato
    expect(
      parseBundleMigrazione({
        ...baseBundle,
        messaggiSalvati: [
          {
            id: 's-bad-rx',
            direzione: 'inviato',
            testo: 'x',
            creatoIl: 1_000,
            reazioni: { 'non-valido': '👍' },
          },
        ],
      }),
    ).toBeUndefined();
  });

  it('usa il fast-path O(1) tail-append in unisciMessaggiCronologici senza sort per un singolo messaggio più recente', () => {
    // Given
    const esistenti: Messaggio[] = [
      { id: 'm1', direzione: 'inviato', testo: 'uno', creatoIl: 1_000 },
      { id: 'm2', direzione: 'ricevuto', testo: 'due', creatoIl: 2_000 },
    ];
    const nuovo: Messaggio = {
      id: 'm3',
      direzione: 'inviato',
      testo: 'tre',
      creatoIl: 3_000,
    };
    const sortSpy = vi.spyOn(Array.prototype, 'sort');

    try {
      // When
      const result = unisciMessaggiCronologici(esistenti, [nuovo]);

      // Then
      expect(sortSpy).not.toHaveBeenCalled();
      expect(result.aggiunti).toBe(1);
      expect(result.uniti).toEqual([...esistenti, nuovo]);
    } finally {
      sortSpy.mockRestore();
    }
  });
});

import { describe, expect, it } from 'vitest';
import {
  MAX_ACTIVE_GROUPS,
  MAX_GROUP_MEMBERS,
  MAX_GROUP_NAME_LENGTH,
  MAX_GROUP_PENDING_INVITES,
  MIN_GROUP_NAME_LENGTH,
  parseGroupId,
  parseNomeGruppo,
  riconciliaGruppoSincronizzato,
  type CertificatoMembroGruppo,
  type Gruppo,
  type MessaggioGruppo,
} from '../gruppi';
import { parseTacitusId } from '../tacitusId';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const GROUP_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');

const VALID_CERT: CertificatoMembroGruppo = {
  creatoreNickname: 'alice',
  creatorePublicKey: 'pk-valid',
  epoca: 2,
  firma: 'sig-valid',
};

const makeMessage = (
  id: string,
  direzione: 'ricevuto' | 'inviato',
  creatoIl: number,
  testo = id,
): MessaggioGruppo => ({
  id,
  mittenteId: direzione === 'inviato' ? ALICE_ID : BOB_ID,
  mittenteNickname: direzione === 'inviato' ? 'alice' : 'bob',
  direzione,
  testo,
  creatoIl,
});

describe('Gruppi domain', () => {
  it('normalizza un GroupId Crockford valido e rifiuta identificativi malformati', () => {
    // Given
    const rawId = '2g2dx-6p175-0pj6e-q37t0-q94yjc';

    // When
    const groupId = parseGroupId(rawId);

    // Then
    expect(groupId).toBe('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    expect(() => parseGroupId('ABC')).toThrow();
    expect(() => parseGroupId('UUUUU-UUUUU-UUUUU-UUUUU-UUUUUU')).toThrow();
    expect(() => parseGroupId('80000-00000-00000-00000-000000')).toThrow();
  });

  it('valida e normalizza il nome del Gruppo tra 3 e 32 caratteri stampabili', () => {
    // Given
    const rawName = '  Squadra Olivetti  ';
    const maxLenName = 'a'.repeat(MAX_GROUP_NAME_LENGTH);

    // When
    const normalized = parseNomeGruppo(rawName);
    const maxNormalized = parseNomeGruppo(maxLenName);

    // Then
    expect(MIN_GROUP_NAME_LENGTH).toBe(3);
    expect(MAX_GROUP_NAME_LENGTH).toBe(32);
    expect(MAX_ACTIVE_GROUPS).toBe(16);
    expect(MAX_GROUP_MEMBERS).toBe(32);
    expect(MAX_GROUP_PENDING_INVITES).toBe(32);
    expect(normalized).toBe('Squadra Olivetti');
    expect(maxNormalized).toBe(maxLenName);
    expect(() => parseNomeGruppo('ab')).toThrow();
    expect(() => parseNomeGruppo('   ab   ')).toThrow();
    expect(() => parseNomeGruppo('a'.repeat(33))).toThrow();
    expect(() => parseNomeGruppo('Gruppo\nNuovo')).toThrow();
    expect(() => parseNomeGruppo('Gruppo\tNuovo')).toThrow();
  });
});

describe('riconciliaGruppoSincronizzato', () => {
  it('crea un gruppo archiviato rimosso quando lo snapshot non è autorevole', () => {
    // Given
    const msg = makeMessage('m-1', 'ricevuto', 100);

    // When
    const result = riconciliaGruppoSincronizzato(
      undefined,
      {
        groupId: GROUP_ID,
        nome: 'Squadra',
        creatoreId: ALICE_ID,
        stato: 'attivo',
        certificatoMembro: VALID_CERT,
        messaggi: [msg],
        silenziatoFinoA: 'sempre',
        incrementaNonLetti: true,
      },
      false,
    );

    // Then
    expect(result.gruppo.stato).toBe('rimosso');
    expect(result.gruppo.certificatoMembro).toEqual(VALID_CERT);
    expect(result.gruppo.messaggi).toEqual([msg]);
    expect(result.gruppo.nonLetti).toBe(1);
    expect(result.gruppo.silenziatoFinoA).toBe('sempre');
    expect(result.presenze).toBeUndefined();
    expect(result.pulisciSessioneAttiva).toBe(false);
  });

  it('degrada a rimosso con certificato canonico un gruppo autorevole attivo privo di certificato valido', () => {
    // Given
    const invalidCert: CertificatoMembroGruppo = {
      creatoreNickname: '',
      creatorePublicKey: '',
      epoca: 3,
      firma: '',
    };

    // When
    const result = riconciliaGruppoSincronizzato(
      undefined,
      {
        groupId: GROUP_ID,
        nome: 'Squadra',
        creatoreId: ALICE_ID,
        autorevole: true,
        stato: 'attivo',
        epocaCorrente: 3,
        certificatoMembro: invalidCert,
        presenze: { [BOB_ID]: true },
        messaggi: [],
      },
      false,
    );

    // Then
    expect(result.gruppo.stato).toBe('rimosso');
    expect(result.gruppo.certificatoMembro).toEqual({
      creatoreNickname: '',
      creatorePublicKey: '',
      epoca: 3,
      firma: '',
    });
    expect(result.presenze).toBeUndefined();
  });

  it('crea un gruppo attivo autorevole con certificato valido e preserva presenze e mute', () => {
    // Given
    const membri = {
      [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'alice', epoca: 2 },
      [BOB_ID]: { tacitusId: BOB_ID, nickname: 'bob', epoca: 2 },
    };

    // When
    const result = riconciliaGruppoSincronizzato(
      undefined,
      {
        groupId: GROUP_ID,
        nome: 'Team',
        creatoreId: ALICE_ID,
        autorevole: true,
        stato: 'attivo',
        epocaCorrente: 2,
        certificatoMembro: VALID_CERT,
        membri,
        presenze: { [BOB_ID]: true },
        notificaMenzioniQuandoSilenziato: true,
        messaggi: [],
      },
      false,
    );

    // Then
    expect(result.gruppo.stato).toBe('attivo');
    expect(result.gruppo.epocaCorrente).toBe(2);
    expect(result.gruppo.membri).toEqual(membri);
    expect(result.gruppo.notificaMenzioniQuandoSilenziato).toBe(true);
    expect(result.presenze).toEqual({ [BOB_ID]: true });
    expect(result.pulisciSessioneAttiva).toBe(false);
  });

  it('aggiorna autorevolmente un gruppo esistente mantenendo epoca monotona, pulendo la sessione alla rimozione e senza mutare l’originale', () => {
    // Given
    const existing: Gruppo = {
      groupId: GROUP_ID,
      nome: 'Vecchio',
      creatoreId: ALICE_ID,
      stato: 'attivo',
      epocaCorrente: 5,
      certificatoMembro: VALID_CERT,
      membri: {
        [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'alice', epoca: 1 },
      },
      invitatiInAttesa: {},
      revoche: {},
      messaggi: [makeMessage('m-1', 'ricevuto', 10)],
      bozza: 'bozza',
      nonLetti: 1,
      silenziatoFinoA: 'sempre',
      rispostaInCorso: { messageId: 'm-1', excerpt: 'test' },
    };
    const snapshotBefore = structuredClone(existing);

    // When
    const result = riconciliaGruppoSincronizzato(
      existing,
      {
        groupId: GROUP_ID,
        nome: 'Nuovo',
        creatoreId: ALICE_ID,
        autorevole: true,
        stato: 'rimosso',
        epocaCorrente: 3,
        certificatoMembro: {
          creatoreNickname: '',
          creatorePublicKey: '',
          epoca: 5,
          firma: '',
        },
        silenziatoFinoA: null,
        messaggi: [
          makeMessage('m-1', 'ricevuto', 10),
          makeMessage('m-2', 'ricevuto', 20),
          makeMessage('m-3', 'inviato', 30),
        ],
        incrementaNonLetti: true,
      },
      false,
    );

    // Then
    expect(existing).toEqual(snapshotBefore);
    expect(result.gruppo.nome).toBe('Nuovo');
    expect(result.gruppo.stato).toBe('rimosso');
    expect(result.gruppo.epocaCorrente).toBe(5);
    expect(result.gruppo.silenziatoFinoA).toBeUndefined();
    expect(result.gruppo.rispostaInCorso).toBeUndefined();
    expect(result.gruppo.messaggi.map(m => m.id)).toEqual([
      'm-1',
      'm-2',
      'm-3',
    ]);
    expect(result.gruppo.nonLetti).toBe(2);
    expect(result.pulisciSessioneAttiva).toBe(true);
    expect(result.presenze).toBeUndefined();
  });

  it('non incrementa nonLetti quando il gruppo è attivo e applica solo mute mancante per aggiornamenti non autorevoli', () => {
    // Given
    const existing: Gruppo = {
      groupId: GROUP_ID,
      nome: 'Attuale',
      creatoreId: ALICE_ID,
      stato: 'attivo',
      epocaCorrente: 2,
      certificatoMembro: VALID_CERT,
      membri: {},
      invitatiInAttesa: {},
      revoche: {},
      messaggi: [],
      bozza: '',
      nonLetti: 0,
    };

    // When
    const result = riconciliaGruppoSincronizzato(
      existing,
      {
        groupId: GROUP_ID,
        nome: 'Ignorato',
        creatoreId: ALICE_ID,
        autorevole: false,
        silenziatoFinoA: 9_999,
        messaggi: [makeMessage('m-1', 'ricevuto', 50)],
        incrementaNonLetti: true,
      },
      true,
    );

    // Then
    expect(result.gruppo.nome).toBe('Attuale');
    expect(result.gruppo.silenziatoFinoA).toBe(9_999);
    expect(result.gruppo.nonLetti).toBe(0);
    expect(result.gruppo.messaggi).toHaveLength(1);
  });

  it('fonde creatoIl con Math.min in modo commutativo e ignora timestamp non validi', () => {
    // Given: un nuovo gruppo sincronizzato con creatoIl
    const created = riconciliaGruppoSincronizzato(
      undefined,
      {
        groupId: GROUP_ID,
        nome: 'Sync',
        creatoreId: ALICE_ID,
        autorevole: true,
        stato: 'attivo',
        certificatoMembro: VALID_CERT,
        creatoIl: 5_000,
        messaggi: [],
      },
      false,
    );
    expect(created.gruppo.creatoIl).toBe(5_000);

    // When: arriva un aggiornamento con creatoIl più vecchio e poi uno più recente o invalido
    const mergedEarlier = riconciliaGruppoSincronizzato(
      created.gruppo,
      {
        groupId: GROUP_ID,
        nome: 'Sync',
        creatoreId: ALICE_ID,
        autorevole: true,
        creatoIl: 2_000,
        messaggi: [],
      },
      false,
    );
    const mergedLater = riconciliaGruppoSincronizzato(
      mergedEarlier.gruppo,
      {
        groupId: GROUP_ID,
        nome: 'Sync',
        creatoreId: ALICE_ID,
        autorevole: false,
        creatoIl: 9_000,
        messaggi: [],
      },
      false,
    );
    const mergedInvalid = riconciliaGruppoSincronizzato(
      mergedLater.gruppo,
      {
        groupId: GROUP_ID,
        nome: 'Sync',
        creatoreId: ALICE_ID,
        autorevole: true,
        creatoIl: 0,
        messaggi: [],
      },
      false,
    );

    // Then: converge sempre al minimo timestamp valido
    expect(mergedEarlier.gruppo.creatoIl).toBe(2_000);
    expect(mergedLater.gruppo.creatoIl).toBe(2_000);
    expect(mergedInvalid.gruppo.creatoIl).toBe(2_000);
  });
});

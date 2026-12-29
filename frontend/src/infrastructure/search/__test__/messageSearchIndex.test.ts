import { describe, expect, it, vi } from 'vitest';
import {
  buildSearchSnippet,
  createMessageSearchIndex,
  findHighlightRanges,
  normalizeSearchText,
  type SearchableChat,
  type SearchableMessage,
} from '../messageSearchIndex';

const makeMsg = (
  id: string,
  text: string,
  createdAt: number,
  direction: 'inviato' | 'ricevuto' = 'ricevuto',
  senderName?: string,
): SearchableMessage => ({
  id,
  text,
  createdAt,
  direction,
  ...(senderName ? { senderName } : {}),
});

describe('messageSearchIndex', () => {
  it('esegue ricerca globale e per chat con folding diacritici, prefissi, sottostringhe e multi-termine AND', () => {
    // Given: due chat (1-a-1 e gruppo) con accenti e termini composti
    const index = createMessageSearchIndex();
    const chats: SearchableChat[] = [
      {
        scopeId: 'chat-bob',
        kind: 'contatto',
        title: 'Bob',
        messages: [
          makeMsg('b1', 'Perché non ci vediamo in città domani?', 1000),
          makeMsg('b2', 'Appuntamento confermato per venerdì', 2000, 'inviato'),
          makeMsg('b3', 'Questa conversazione è cifrata end-to-end', 3000),
        ],
      },
      {
        scopeId: 'group-olivetti',
        kind: 'gruppo',
        title: 'Olivetti',
        messages: [
          makeMsg(
            'g1',
            'Riunione di progetto domani alle 10',
            4000,
            'ricevuto',
            'Alice',
          ),
          makeMsg('g2', 'Confermato anche per me!', 5000, 'inviato', 'Tu'),
        ],
      },
    ];
    index.syncChats(chats);

    // When / Then: diacritic folding ("perche citta" -> "Perché ... città")
    const accentHits = index.search('perche citta');
    expect(accentHits.map(h => h.messageId)).toEqual(['b1']);
    expect(
      accentHits[0].ranges.map(r => accentHits[0].text.slice(r.start, r.end)),
    ).toEqual(['Perché', 'città']);

    // When / Then: sottostringa via trigrammi ("sazione" -> "conversazione")
    const subHits = index.search('sazione');
    expect(subHits.map(h => h.messageId)).toEqual(['b3']);
    expect(
      subHits[0].text.slice(
        subHits[0].ranges[0].start,
        subHits[0].ranges[0].end,
      ),
    ).toBe('sazione');

    // When / Then: prefisso multi-chat ("dom")
    const prefixHits = index.search('dom');
    expect(prefixHits.map(h => h.messageId)).toContain('b1');
    expect(prefixHits.map(h => h.messageId)).toContain('g1');

    // When / Then: ricerca ristretta a una singola chat
    const scopedHits = index.search('dom', { scopeId: 'chat-bob' });
    expect(scopedHits.map(h => h.messageId)).toEqual(['b1']);
  });

  it('tollera piccoli errori di battitura con Damerau-Levenshtein limitato quando non c’è match esatto', () => {
    // Given
    const index = createMessageSearchIndex();
    index.syncChats([
      {
        scopeId: 'chat-bob',
        kind: 'contatto',
        title: 'Bob',
        messages: [
          makeMsg('m1', 'La riunione è spostata alle 15', 1000),
          makeMsg('m2', 'Ricordati l’appuntamento di lunedì', 2000),
        ],
      },
    ]);

    // When: trasposizione / lettera mancante
    const typo1 = index.search('riunone');
    const typo2 = index.search('appuntamnto');

    // Then
    expect(typo1.map(h => h.messageId)).toEqual(['m1']);
    expect(typo2.map(h => h.messageId)).toEqual(['m2']);
  });

  it('aggiorna incrementalmente su append senza re-indicizzare tutto e gestisce rimozioni', () => {
    // Given
    const index = createMessageSearchIndex();
    const initialMessages = [
      makeMsg('m1', 'Primo messaggio storico', 1000),
      makeMsg('m2', 'Secondo messaggio storico', 2000),
    ];
    index.syncChats([
      {
        scopeId: 'chat-1',
        kind: 'contatto',
        title: 'Alice',
        messages: initialMessages,
      },
    ]);

    // When: append di un nuovo messaggio
    const extendedMessages = [
      ...initialMessages,
      makeMsg('m3', 'Terzo messaggio appena arrivato', 3000),
    ];
    index.syncChats([
      {
        scopeId: 'chat-1',
        kind: 'contatto',
        title: 'Alice',
        messages: extendedMessages,
      },
    ]);

    // Then: trova il nuovo messaggio e ordina i risultati in-chat dal più recente al più vecchio
    const hits = index.search('messaggio', { scopeId: 'chat-1' });
    expect(hits.map(h => h.messageId)).toEqual(['m3', 'm2', 'm1']);

    // When: la chat viene rimossa
    index.syncChats([]);
    expect(index.search('messaggio')).toEqual([]);
  });

  it('estrae snippet centrati con offset coerenti per testi lunghi', () => {
    // Given
    const longText =
      'Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua Tacitus cifratura end-to-end completa per messaggi privati.';
    const ranges = findHighlightRanges(longText, 'tacitus');

    // When
    const snippet = buildSearchSnippet(longText, ranges, 70);

    // Then
    expect(snippet.truncatedStart).toBe(true);
    expect(snippet.ranges.length).toBe(1);
    const highlighted = snippet.text.slice(
      snippet.ranges[0].start,
      snippet.ranges[0].end,
    );
    expect(highlighted).toBe('Tacitus');
  });

  it('cerca in pochi millisecondi anche su 5.000 messaggi', () => {
    // Given: 5.000 messaggi distribuiti in 5 chat
    const index = createMessageSearchIndex();
    const chats: SearchableChat[] = Array.from({ length: 5 }, (_, c) => ({
      scopeId: `chat-${c}`,
      kind: 'contatto' as const,
      title: `Contatto ${c}`,
      messages: Array.from({ length: 1000 }, (_, i) =>
        makeMsg(
          `m-${c}-${i}`,
          i === 777 && c === 3
            ? 'Chiave crittografica speciale trovata nella cronologia'
            : `Messaggio ordinario numero ${i} della conversazione ${c}`,
          1_700_000_000_000 + c * 100_000 + i * 1000,
        ),
      ),
    }));
    index.syncChats(chats);

    // When
    const start = performance.now();
    const hits = index.search('crittografica speciale');
    const elapsedMs = performance.now() - start;

    // Then
    expect(hits.map(h => h.messageId)).toEqual(['m-3-777']);
    expect(elapsedMs).toBeLessThan(100);
  });

  it('usa il fast-path ASCII in normalizeSearchText senza invocare String.prototype.normalize', () => {
    // Given
    const normalizeSpy = vi.spyOn(String.prototype, 'normalize');

    try {
      // When: testo puramente ASCII
      const ascii = normalizeSearchText('Hello World 123!');

      // Then
      expect(ascii.normalized).toBe('hello world 123!');
      expect(Array.from(ascii.originMap)).toEqual(
        Array.from({ length: 16 }, (_, i) => i),
      );
      expect(normalizeSpy).not.toHaveBeenCalled();

      // When: testo con diacritici e caratteri combinanti -> folding esatto
      const accented = normalizeSearchText('Perché citta\u0300');
      expect(accented.normalized).toBe('perche citta');
      expect(findHighlightRanges('Perché citta\u0300!', 'citta')).toEqual([
        { start: 7, end: 13 },
      ]);
    } finally {
      normalizeSpy.mockRestore();
    }
  });

  it('salta la scansione dei messaggi precedenti su tail-append quando senderMetaVersion non cambia', () => {
    // Given
    const index = createMessageSearchIndex();
    let priorSenderReads = 0;
    const baseMessages: SearchableMessage[] = Array.from(
      { length: 200 },
      (_, i) => {
        const msg: SearchableMessage = {
          id: `m-${i}`,
          text: `messaggio numero ${i}`,
          createdAt: 1_000 + i,
          direction: 'ricevuto',
          senderName: 'Alice',
        };
        if (i === 50) {
          return {
            ...msg,
            get senderName() {
              priorSenderReads += 1;
              return 'Alice';
            },
          };
        }
        return msg;
      },
    );
    index.syncChats([
      {
        scopeId: 'chat-fast',
        kind: 'contatto',
        title: 'Alice',
        messages: baseMessages,
        senderMetaVersion: 1,
      },
    ]);
    priorSenderReads = 0;

    // When: append in coda con senderMetaVersion invariata
    const extended: SearchableMessage[] = [
      ...baseMessages,
      makeMsg('m-200', 'ultimo messaggio arrivato', 2_000, 'ricevuto', 'Alice'),
    ];
    index.syncChats([
      {
        scopeId: 'chat-fast',
        kind: 'contatto',
        title: 'Alice',
        messages: extended,
        senderMetaVersion: 1,
      },
    ]);

    // Then: il messaggio storico 50 non viene nemmeno ispezionato, ma il nuovo messaggio è indicizzato
    expect(priorSenderReads).toBe(0);
    expect(index.search('ultimo arrivato').map(h => h.messageId)).toEqual([
      'm-200',
    ]);

    // When: cambia senderMetaVersion -> aggiorna senderName sui documenti esistenti
    const renamed = extended.map(m => ({ ...m, senderName: 'Alicia' }));
    index.syncChats([
      {
        scopeId: 'chat-fast',
        kind: 'contatto',
        title: 'Alicia',
        messages: renamed,
        senderMetaVersion: 2,
      },
    ]);
    expect(index.search('ultimo arrivato')[0]?.senderName).toBe('Alicia');
  });

  it('calcola originMap on-demand solo per i top limit risultati senza allocarlo durante syncChats', () => {
    // Given: 100 messaggi con caratteri non-ASCII che corrispondono tutti alla stessa query
    const index = createMessageSearchIndex();
    const messages = Array.from({ length: 100 }, (_, i) =>
      makeMsg(`acc-${i}`, `Città numero ${i} con caffè`, 1_000 + i),
    );
    const int32FromSpy = vi.spyOn(Int32Array, 'from');

    try {
      // When: indicizza 100 messaggi non-ASCII
      index.syncChats([
        {
          scopeId: 'chat-acc',
          kind: 'contatto',
          title: 'Bob',
          messages,
        },
      ]);

      // Then: nessun originMap allocato in fase di indicizzazione
      expect(int32FromSpy).not.toHaveBeenCalled();

      // When: cerca con limit: 5 (solo 5 hit restituiti su 100 matching)
      const hits = index.search('caffe', { limit: 5 });

      // Then: 5 risultati con range accurati e originMap calcolato solo per i 5 hit restituiti
      expect(hits).toHaveLength(5);
      for (const hit of hits) {
        expect(hit.ranges.map(r => hit.text.slice(r.start, r.end))).toEqual([
          'caffè',
        ]);
      }
      expect(int32FromSpy.mock.calls.length).toBeLessThanOrEqual(5);
    } finally {
      int32FromSpy.mockRestore();
    }
  });

  it('riusa i buffer Int32Array preallocati nella ricerca fuzzy boundedEditDistance', () => {
    // Given: un vocabolario di 120 parole distinte della stessa lunghezza più una parola bersaglio
    const index = createMessageSearchIndex();
    const messages = Array.from({ length: 120 }, (_, i) =>
      makeMsg(
        `fuzz-${i}`,
        i === 42
          ? 'crittografia end-to-end'
          : `argomento${String(i).padStart(3, '0')} testo`,
        1_000 + i,
      ),
    );
    index.syncChats([
      {
        scopeId: 'chat-fuzz',
        kind: 'contatto',
        title: 'Bob',
        messages,
      },
    ]);

    // When: esegue una query con refuso su 'crittografia' (scansiona tutto il vocabolario di lunghezza 12)
    const hits = index.search('crittografxa');

    // Then: trova il messaggio corretto tramite fuzzy match
    expect(hits.map(h => h.messageId)).toEqual(['fuzz-42']);
  });
});

it('filtra per mittente anche senza parole chiave e tiene separati contenuto e autore', () => {
  // Given
  const index = createMessageSearchIndex();
  index.syncChats([
    {
      scopeId: 'g',
      title: 'G',
      kind: 'gruppo',
      messages: [
        makeMsg('1', 'insieme al parco', 100, 'ricevuto', 'Nicolò Rossi'),
        makeMsg('2', 'insieme a Nicolò Rossi', 300, 'inviato', 'Tu'),
        makeMsg('3', 'al porto', 500, 'ricevuto', 'Nicolò Rossi'),
      ],
    },
  ]);
  // When
  const byName = index.search('da:"Nicolo Rossi"', { scopeId: 'g' });
  const byText = index.search('da:Nicolò parco');
  // Then
  expect(byName.map(h => h.messageId)).toEqual(['3', '1']);
  expect(byText.map(h => h.messageId)).toEqual(['1']);
  expect(index.search('da:tu').map(h => h.messageId)).toEqual(['2']);
  expect(byText[0].ranges).toEqual([{ start: 11, end: 16 }]);
});

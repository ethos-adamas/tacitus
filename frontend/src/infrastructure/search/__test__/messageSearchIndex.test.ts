import { describe, expect, it } from 'vitest';
import {
  buildSearchSnippet,
  createMessageSearchIndex,
  findHighlightRanges,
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
});

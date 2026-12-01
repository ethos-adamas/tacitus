import { useEffect, useMemo, useState } from 'react';
import type { GroupId, Gruppo, MessaggioGruppo } from '../../domain/gruppi';
import type { Messaggio } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  createMessageSearchIndex,
  normalizeSearchText,
  type MessageSearchIndex,
  type SearchableChat,
  type SearchableMessage,
  type SearchChatKind,
  type SearchHit,
  type SearchMatchRange,
} from '../../infrastructure/search/messageSearchIndex';
import { useStore } from '../store/hooks';

export type GlobalChatMatch = Readonly<{
  scopeId: string;
  kind: SearchChatKind;
  title: string;
}>;

type GlobalSearchCache = {
  index: MessageSearchIndex;
  direct: Map<
    TacitusId,
    { source: readonly Messaggio[]; mapped: SearchableMessage[] }
  >;
  groups: Map<
    GroupId,
    { source: readonly MessaggioGruppo[]; mapped: SearchableMessage[] }
  >;
  saved: Map<
    string,
    { source: readonly Messaggio[]; mapped: SearchableMessage[] }
  >;
};

const MAX_GLOBAL_MESSAGE_HITS = 50;
const EMPTY_HITS: readonly SearchHit[] = [];

const toSearchableDirectMessages = (
  messages: readonly Messaggio[],
  contactNickname: string,
): SearchableMessage[] =>
  messages.map(item => ({
    id: item.id,
    text: item.testo,
    createdAt: item.creatoIl,
    direction: item.direzione,
    senderName: item.direzione === 'inviato' ? 'Tu' : contactNickname,
  }));

const toSearchableGroupMessages = (
  messages: readonly MessaggioGruppo[],
): SearchableMessage[] =>
  messages.map(item => ({
    id: item.id,
    text: item.testo,
    createdAt: item.creatoIl,
    direction: item.direzione,
    senderName: item.direzione === 'inviato' ? 'Tu' : item.mittenteNickname,
  }));

const matchChatsByTitle = (
  chats: readonly SearchableChat[],
  query: string,
): GlobalChatMatch[] => {
  const { normalized } = normalizeSearchText(query.trim());
  if (!normalized) return [];
  const matches: GlobalChatMatch[] = [];
  for (const chat of chats) {
    if (normalizeSearchText(chat.title).normalized.includes(normalized)) {
      matches.push({
        scopeId: chat.scopeId,
        kind: chat.kind,
        title: chat.title,
      });
    }
  }
  return matches;
};

export const useRicercaGlobale = (
  query: string,
  active: boolean,
): {
  chatMatches: readonly GlobalChatMatch[];
  messageHits: readonly SearchHit[];
} => {
  const store = useStore();
  const [cache] = useState<GlobalSearchCache>(() => ({
    index: createMessageSearchIndex(),
    direct: new Map(),
    groups: new Map(),
    saved: new Map(),
  }));

  useEffect(() => {
    if (!active) {
      cache.index.clear();
      cache.direct.clear();
      cache.groups.clear();
      cache.saved.clear();
    }
  }, [active, cache]);

  return useMemo(() => {
    const trimmed = query.trim();
    if (!active || !trimmed) {
      return { chatMatches: [], messageHits: [] };
    }
    const state = store.getState();
    const chats: SearchableChat[] = [];
    const seenDirect = new Set<TacitusId>();
    for (const contatto of Object.values(state.relazioni.contatti)) {
      const conv = state.conversazioni.perContatto[contatto.tacitusId];
      if (!conv) continue;
      seenDirect.add(contatto.tacitusId);
      const cached = cache.direct.get(contatto.tacitusId);
      let mapped: SearchableMessage[];
      if (cached && cached.source === conv.messaggi) {
        mapped = cached.mapped;
      } else {
        mapped = toSearchableDirectMessages(conv.messaggi, contatto.nickname);
        cache.direct.set(contatto.tacitusId, {
          source: conv.messaggi,
          mapped,
        });
      }
      chats.push({
        scopeId: contatto.tacitusId,
        kind: 'contatto',
        title: contatto.nickname,
        messages: mapped,
      });
    }
    for (const id of Array.from(cache.direct.keys())) {
      if (!seenDirect.has(id)) cache.direct.delete(id);
    }

    const seenGroups = new Set<GroupId>();
    for (const gruppo of Object.values(state.gruppi.perGruppo) as Gruppo[]) {
      seenGroups.add(gruppo.groupId);
      const cached = cache.groups.get(gruppo.groupId);
      let mapped: SearchableMessage[];
      if (cached && cached.source === gruppo.messaggi) {
        mapped = cached.mapped;
      } else {
        mapped = toSearchableGroupMessages(gruppo.messaggi);
        cache.groups.set(gruppo.groupId, {
          source: gruppo.messaggi,
          mapped,
        });
      }
      chats.push({
        scopeId: gruppo.groupId,
        kind: 'gruppo',
        title: gruppo.nome,
        messages: mapped,
      });
    }
    for (const id of Array.from(cache.groups.keys())) {
      if (!seenGroups.has(id)) cache.groups.delete(id);
    }

    if (
      state.identitaLocale.stato === 'pronta' &&
      state.messaggiSalvati?.dati
    ) {
      const savedMessages = state.messaggiSalvati.dati.messaggi;
      const savedScopeId = state.identitaLocale.identita.tacitusId;
      const cachedSaved = cache.saved.get(savedScopeId);
      let mappedSaved: SearchableMessage[];
      if (cachedSaved && cachedSaved.source === savedMessages) {
        mappedSaved = cachedSaved.mapped;
      } else {
        mappedSaved = toSearchableDirectMessages(savedMessages, 'Tu');
        cache.saved.set(savedScopeId, {
          source: savedMessages,
          mapped: mappedSaved,
        });
      }
      chats.push({
        scopeId: savedScopeId,
        kind: 'salvati',
        title: 'Messaggi salvati',
        messages: mappedSaved,
      });
    }

    cache.index.syncChats(chats);
    const chatMatches = matchChatsByTitle(chats, trimmed);
    const messageHits = cache.index.search(trimmed, {
      limit: MAX_GLOBAL_MESSAGE_HITS,
    });
    return { chatMatches, messageHits };
  }, [active, cache, query, store]);
};

export const useRicercaInChat = (
  scopeId: string,
  kind: SearchChatKind,
  title: string,
  messages: readonly Messaggio[] | readonly MessaggioGruppo[],
  query: string,
  active: boolean,
): {
  hits: readonly SearchHit[];
  rangesByMessageId:
    ReadonlyMap<string, readonly SearchMatchRange[]> | undefined;
} => {
  const [index] = useState<MessageSearchIndex>(() =>
    createMessageSearchIndex(),
  );

  useEffect(() => {
    if (!active) {
      index.clear();
    }
  }, [active, index, scopeId]);

  const searchableMessages = useMemo(() => {
    if (!active) return undefined;
    if (kind === 'gruppo') {
      return toSearchableGroupMessages(messages as readonly MessaggioGruppo[]);
    }
    return toSearchableDirectMessages(messages as readonly Messaggio[], title);
  }, [active, kind, messages, title]);

  return useMemo(() => {
    const trimmed = query.trim();
    if (!active || !searchableMessages || !trimmed) {
      return { hits: EMPTY_HITS, rangesByMessageId: undefined };
    }
    index.syncChats([
      {
        scopeId,
        kind,
        title,
        messages: searchableMessages,
      },
    ]);
    const hits = index.search(trimmed, { scopeId });
    if (hits.length === 0) {
      return { hits: EMPTY_HITS, rangesByMessageId: undefined };
    }
    const rangesByMessageId = new Map<string, readonly SearchMatchRange[]>();
    for (const hit of hits) {
      if (hit.ranges.length > 0) {
        rangesByMessageId.set(hit.messageId, hit.ranges);
      }
    }
    return { hits, rangesByMessageId };
  }, [active, index, kind, query, scopeId, searchableMessages, title]);
};

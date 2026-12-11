import { useEffect, useMemo, useState } from 'react';
import type {
  GroupId,
  Gruppo,
  MembroGruppo,
  MessaggioGruppo,
} from '../../domain/gruppi';
import type { Messaggio } from '../../domain/messaggi';
import {
  haNicknameLocale,
  nomeVisualizzatoContatto,
  type Contatto,
} from '../../domain/relazioni';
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
import { useSelector } from '../store/hooks';

export type GlobalChatMatch = Readonly<{
  scopeId: string;
  kind: SearchChatKind;
  title: string;
  originalNickname?: string;
  renamed?: boolean;
}>;

type GlobalSearchCache = {
  index: MessageSearchIndex;
  direct: Map<
    TacitusId,
    {
      source: readonly Messaggio[];
      nickname: string;
      mapped: SearchableMessage[];
    }
  >;
  groups: Map<
    GroupId,
    {
      source: readonly MessaggioGruppo[];
      membri: Readonly<Record<TacitusId, MembroGruppo>>;
      contatti?: Readonly<Record<TacitusId, Contatto>>;
      ownId?: TacitusId;
      ownNickname?: string;
      mapped: SearchableMessage[];
    }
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
  membri?: Readonly<Record<TacitusId, MembroGruppo>>,
  ownId?: TacitusId,
  ownNickname?: string,
  contatti?: Readonly<Record<TacitusId, Contatto>>,
): SearchableMessage[] =>
  messages.map(item => ({
    id: item.id,
    text: item.testo,
    createdAt: item.creatoIl,
    direction: item.direzione,
    senderName:
      item.direzione === 'inviato'
        ? 'Tu'
        : ownId && item.mittenteId === ownId && ownNickname
          ? ownNickname
          : contatti?.[item.mittenteId]
            ? nomeVisualizzatoContatto(contatti[item.mittenteId])
            : (membri?.[item.mittenteId]?.nickname ?? item.mittenteNickname),
  }));

const matchChatsByTitle = (
  chats: readonly SearchableChat[],
  query: string,
  originalByScopeId: ReadonlyMap<string, string>,
): GlobalChatMatch[] => {
  const { normalized } = normalizeSearchText(query.trim());
  if (!normalized) return [];
  const matches: GlobalChatMatch[] = [];
  for (const chat of chats) {
    const originalNickname =
      chat.kind === 'contatto'
        ? originalByScopeId.get(chat.scopeId)
        : undefined;
    const titleMatches = normalizeSearchText(chat.title).normalized.includes(
      normalized,
    );
    const originalMatches =
      originalNickname !== undefined &&
      normalizeSearchText(originalNickname).normalized.includes(normalized);
    if (titleMatches || originalMatches) {
      matches.push({
        scopeId: chat.scopeId,
        kind: chat.kind,
        title: chat.title,
        ...(originalNickname !== undefined
          ? { originalNickname, renamed: true }
          : {}),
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
  const contatti = useSelector(state => state.relazioni?.contatti);
  const conversazioni = useSelector(state => state.conversazioni?.perContatto);
  const perGruppo = useSelector(state => state.gruppi?.perGruppo);
  const messaggiSalvati = useSelector(
    state => state.messaggiSalvati?.dati?.messaggi,
  );
  const identita = useSelector(state =>
    state.identitaLocale?.stato === 'pronta'
      ? state.identitaLocale.identita
      : undefined,
  );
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
    const chats: SearchableChat[] = [];
    const originalByScopeId = new Map<string, string>();
    const seenDirect = new Set<TacitusId>();
    for (const contatto of Object.values(contatti ?? {})) {
      const conv = conversazioni?.[contatto.tacitusId];
      if (!conv) continue;
      seenDirect.add(contatto.tacitusId);
      const displayName = nomeVisualizzatoContatto(contatto);
      if (haNicknameLocale(contatto)) {
        originalByScopeId.set(contatto.tacitusId, contatto.nickname);
      }
      const cached = cache.direct.get(contatto.tacitusId);
      let mapped: SearchableMessage[];
      if (
        cached &&
        cached.source === conv.messaggi &&
        cached.nickname === displayName
      ) {
        mapped = cached.mapped;
      } else {
        mapped = toSearchableDirectMessages(conv.messaggi, displayName);
        cache.direct.set(contatto.tacitusId, {
          source: conv.messaggi,
          nickname: displayName,
          mapped,
        });
      }
      chats.push({
        scopeId: contatto.tacitusId,
        kind: 'contatto',
        title: displayName,
        messages: mapped,
      });
    }
    for (const id of Array.from(cache.direct.keys())) {
      if (!seenDirect.has(id)) cache.direct.delete(id);
    }

    const seenGroups = new Set<GroupId>();
    for (const gruppo of Object.values(perGruppo ?? {}) as Gruppo[]) {
      seenGroups.add(gruppo.groupId);
      const cached = cache.groups.get(gruppo.groupId);
      let mapped: SearchableMessage[];
      if (
        cached &&
        cached.source === gruppo.messaggi &&
        cached.membri === gruppo.membri &&
        cached.contatti === contatti &&
        cached.ownId === identita?.tacitusId &&
        cached.ownNickname === identita?.nickname
      ) {
        mapped = cached.mapped;
      } else {
        mapped = toSearchableGroupMessages(
          gruppo.messaggi,
          gruppo.membri,
          identita?.tacitusId,
          identita?.nickname,
          contatti,
        );
        cache.groups.set(gruppo.groupId, {
          source: gruppo.messaggi,
          membri: gruppo.membri,
          contatti,
          ownId: identita?.tacitusId,
          ownNickname: identita?.nickname,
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

    if (identita && messaggiSalvati) {
      const savedScopeId = identita.tacitusId;
      const cachedSaved = cache.saved.get(savedScopeId);
      let mappedSaved: SearchableMessage[];
      if (cachedSaved && cachedSaved.source === messaggiSalvati) {
        mappedSaved = cachedSaved.mapped;
      } else {
        mappedSaved = toSearchableDirectMessages(messaggiSalvati, 'Tu');
        cache.saved.set(savedScopeId, {
          source: messaggiSalvati,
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
    const chatMatches = matchChatsByTitle(chats, trimmed, originalByScopeId);
    const messageHits = cache.index.search(trimmed, {
      limit: MAX_GLOBAL_MESSAGE_HITS,
    });
    return { chatMatches, messageHits };
  }, [
    active,
    cache,
    contatti,
    conversazioni,
    identita,
    messaggiSalvati,
    perGruppo,
    query,
  ]);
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

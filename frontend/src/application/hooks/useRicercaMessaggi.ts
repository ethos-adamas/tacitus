import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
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
  normalizeSearchString,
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

type DirectCacheEntry = {
  source: readonly Messaggio[];
  nickname: string;
  senderMetaVersion: number;
  mapped: SearchableMessage[];
};

type GroupCacheEntry = {
  source: readonly MessaggioGruppo[];
  membri: Readonly<Record<TacitusId, MembroGruppo>>;
  contatti?: Readonly<Record<TacitusId, Contatto>>;
  ownId?: TacitusId;
  ownNickname?: string;
  senderMetaVersion: number;
  mapped: SearchableMessage[];
};

type SavedCacheEntry = {
  source: readonly Messaggio[];
  senderMetaVersion: number;
  mapped: SearchableMessage[];
};

type GlobalSyncSnapshot = {
  chats: readonly SearchableChat[];
  originalByScopeId: ReadonlyMap<string, string>;
  version: number;
};

type GlobalSearchSyncInput = {
  contatti?: Readonly<Record<TacitusId, Contatto>>;
  conversazioni?: Readonly<
    Record<TacitusId, { messaggi: readonly Messaggio[] }>
  >;
  perGruppo?: Readonly<Record<GroupId, Gruppo>>;
  messaggiSalvati?: readonly Messaggio[];
  identita?: { tacitusId: TacitusId; nickname: string };
};

type GlobalSearchStore = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => GlobalSyncSnapshot;
  clear: () => void;
  sync: (input: GlobalSearchSyncInput) => void;
  search: (query: string, limit: number) => SearchHit[];
};

type InChatSyncSnapshot = {
  scopeId: string;
  version: number;
};

type InChatSearchStore = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => InChatSyncSnapshot;
  clear: () => void;
  sync: (
    scopeId: string,
    kind: SearchChatKind,
    title: string,
    messages: readonly Messaggio[] | readonly MessaggioGruppo[],
  ) => void;
  search: (query: string, scopeId: string) => SearchHit[];
};

const MAX_GLOBAL_MESSAGE_HITS = 50;
const EMPTY_CHAT_MATCHES: readonly GlobalChatMatch[] = [];
const EMPTY_HITS: readonly SearchHit[] = [];
const EMPTY_CHATS: readonly SearchableChat[] = [];
const EMPTY_ORIGINAL_MAP: ReadonlyMap<string, string> = new Map();
const INITIAL_GLOBAL_SNAPSHOT: GlobalSyncSnapshot = {
  chats: EMPTY_CHATS,
  originalByScopeId: EMPTY_ORIGINAL_MAP,
  version: 0,
};
const INITIAL_IN_CHAT_SNAPSHOT: InChatSyncSnapshot = {
  scopeId: '',
  version: 0,
};

const isTailAppend = <T extends { id: string; testo: string }>(
  prev: readonly T[],
  next: readonly T[],
): boolean =>
  prev.length > 0 &&
  next.length >= prev.length &&
  next[0]?.id === prev[0]?.id &&
  next[prev.length - 1]?.id === prev[prev.length - 1]?.id &&
  // An edit and an append can arrive in the same React update. Redux keeps
  // unchanged messages referentially stable, including across sibling sync.
  prev.every(
    (item, index) =>
      item === next[index] ||
      (item.id === next[index].id && item.testo === next[index].testo),
  );

const searchableText = (item: Messaggio): string => {
  const label =
    item.file?.name ??
    (item.album
      ? 'Foto'
      : item.vocale
        ? 'Messaggio vocale'
        : item.contattoCondiviso?.nickname);
  return label ? [item.testo, label].filter(Boolean).join(' · ') : item.testo;
};

const mapDirectMessage = (
  item: Messaggio,
  contactNickname: string,
): SearchableMessage => ({
  id: item.id,
  text: searchableText(item),
  createdAt: item.creatoIl,
  direction: item.direzione,
  senderName: item.direzione === 'inviato' ? 'Tu' : contactNickname,
});

const toSearchableDirectMessages = (
  messages: readonly Messaggio[],
  contactNickname: string,
): SearchableMessage[] =>
  messages.map(item => mapDirectMessage(item, contactNickname));

const mapGroupMessage = (
  item: MessaggioGruppo,
  membri?: Readonly<Record<TacitusId, MembroGruppo>>,
  ownId?: TacitusId,
  ownNickname?: string,
  contatti?: Readonly<Record<TacitusId, Contatto>>,
): SearchableMessage => ({
  id: item.id,
  text: searchableText(item),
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
});

const toSearchableGroupMessages = (
  messages: readonly MessaggioGruppo[],
  membri?: Readonly<Record<TacitusId, MembroGruppo>>,
  ownId?: TacitusId,
  ownNickname?: string,
  contatti?: Readonly<Record<TacitusId, Contatto>>,
): SearchableMessage[] =>
  messages.map(item =>
    mapGroupMessage(item, membri, ownId, ownNickname, contatti),
  );

const createGlobalSearchStore = (): GlobalSearchStore => {
  const index = createMessageSearchIndex();
  const direct = new Map<TacitusId, DirectCacheEntry>();
  const groups = new Map<GroupId, GroupCacheEntry>();
  const saved = new Map<string, SavedCacheEntry>();
  const listeners = new Set<() => void>();
  let snapshot: GlobalSyncSnapshot = INITIAL_GLOBAL_SNAPSHOT;

  const publish = (next: GlobalSyncSnapshot): void => {
    snapshot = next;
    listeners.forEach(listener => listener());
  };

  return {
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    clear: () => {
      index.clear();
      direct.clear();
      groups.clear();
      saved.clear();
      if (snapshot.version !== 0) {
        publish(INITIAL_GLOBAL_SNAPSHOT);
      }
    },
    sync: ({
      contatti,
      conversazioni,
      perGruppo,
      messaggiSalvati,
      identita,
    }) => {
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
        const cached = direct.get(contatto.tacitusId);
        let mapped: SearchableMessage[];
        let senderMetaVersion: number;
        if (
          cached &&
          cached.source === conv.messaggi &&
          cached.nickname === displayName
        ) {
          mapped = cached.mapped;
          senderMetaVersion = cached.senderMetaVersion;
        } else if (
          cached &&
          cached.nickname === displayName &&
          isTailAppend(cached.source, conv.messaggi)
        ) {
          const added = conv.messaggi
            .slice(cached.source.length)
            .map(item => mapDirectMessage(item, displayName));
          mapped =
            added.length > 0 ? [...cached.mapped, ...added] : cached.mapped;
          senderMetaVersion = cached.senderMetaVersion;
          direct.set(contatto.tacitusId, {
            source: conv.messaggi,
            nickname: displayName,
            senderMetaVersion,
            mapped,
          });
        } else {
          mapped = toSearchableDirectMessages(conv.messaggi, displayName);
          senderMetaVersion = (cached?.senderMetaVersion ?? 0) + 1;
          direct.set(contatto.tacitusId, {
            source: conv.messaggi,
            nickname: displayName,
            senderMetaVersion,
            mapped,
          });
        }
        chats.push({
          scopeId: contatto.tacitusId,
          kind: 'contatto',
          title: displayName,
          messages: mapped,
          senderMetaVersion,
        });
      }
      for (const id of Array.from(direct.keys())) {
        if (!seenDirect.has(id)) direct.delete(id);
      }

      const seenGroups = new Set<GroupId>();
      for (const gruppo of Object.values(perGruppo ?? {}) as Gruppo[]) {
        seenGroups.add(gruppo.groupId);
        const cached = groups.get(gruppo.groupId);
        const sameSenderMeta =
          cached !== undefined &&
          cached.membri === gruppo.membri &&
          cached.contatti === contatti &&
          cached.ownId === identita?.tacitusId &&
          cached.ownNickname === identita?.nickname;
        let mapped: SearchableMessage[];
        let senderMetaVersion: number;
        if (sameSenderMeta && cached.source === gruppo.messaggi) {
          mapped = cached.mapped;
          senderMetaVersion = cached.senderMetaVersion;
        } else if (
          sameSenderMeta &&
          isTailAppend(cached.source, gruppo.messaggi)
        ) {
          const added = gruppo.messaggi
            .slice(cached.source.length)
            .map(item =>
              mapGroupMessage(
                item,
                gruppo.membri,
                identita?.tacitusId,
                identita?.nickname,
                contatti,
              ),
            );
          mapped =
            added.length > 0 ? [...cached.mapped, ...added] : cached.mapped;
          senderMetaVersion = cached.senderMetaVersion;
          groups.set(gruppo.groupId, {
            source: gruppo.messaggi,
            membri: gruppo.membri,
            contatti,
            ownId: identita?.tacitusId,
            ownNickname: identita?.nickname,
            senderMetaVersion,
            mapped,
          });
        } else {
          mapped = toSearchableGroupMessages(
            gruppo.messaggi,
            gruppo.membri,
            identita?.tacitusId,
            identita?.nickname,
            contatti,
          );
          senderMetaVersion = (cached?.senderMetaVersion ?? 0) + 1;
          groups.set(gruppo.groupId, {
            source: gruppo.messaggi,
            membri: gruppo.membri,
            contatti,
            ownId: identita?.tacitusId,
            ownNickname: identita?.nickname,
            senderMetaVersion,
            mapped,
          });
        }
        chats.push({
          scopeId: gruppo.groupId,
          kind: 'gruppo',
          title: gruppo.nome,
          messages: mapped,
          senderMetaVersion,
        });
      }
      for (const id of Array.from(groups.keys())) {
        if (!seenGroups.has(id)) groups.delete(id);
      }

      if (identita && messaggiSalvati) {
        const savedScopeId = identita.tacitusId;
        const cachedSaved = saved.get(savedScopeId);
        let mappedSaved: SearchableMessage[];
        let senderMetaVersion: number;
        if (cachedSaved && cachedSaved.source === messaggiSalvati) {
          mappedSaved = cachedSaved.mapped;
          senderMetaVersion = cachedSaved.senderMetaVersion;
        } else if (
          cachedSaved &&
          isTailAppend(cachedSaved.source, messaggiSalvati)
        ) {
          const added = messaggiSalvati
            .slice(cachedSaved.source.length)
            .map(item => mapDirectMessage(item, 'Tu'));
          mappedSaved =
            added.length > 0
              ? [...cachedSaved.mapped, ...added]
              : cachedSaved.mapped;
          senderMetaVersion = cachedSaved.senderMetaVersion;
          saved.set(savedScopeId, {
            source: messaggiSalvati,
            senderMetaVersion,
            mapped: mappedSaved,
          });
        } else {
          mappedSaved = toSearchableDirectMessages(messaggiSalvati, 'Tu');
          senderMetaVersion = (cachedSaved?.senderMetaVersion ?? 0) + 1;
          saved.set(savedScopeId, {
            source: messaggiSalvati,
            senderMetaVersion,
            mapped: mappedSaved,
          });
        }
        chats.push({
          scopeId: savedScopeId,
          kind: 'salvati',
          title: 'Messaggi salvati',
          messages: mappedSaved,
          senderMetaVersion,
        });
      }

      index.syncChats(chats);
      publish({
        chats,
        originalByScopeId,
        version: snapshot.version + 1,
      });
    },
    search: (query, limit) => index.search(query, { limit }),
  };
};

const createInChatSearchStore = (): InChatSearchStore => {
  const index = createMessageSearchIndex();
  const listeners = new Set<() => void>();
  let snapshot: InChatSyncSnapshot = INITIAL_IN_CHAT_SNAPSHOT;
  let lastScopeId: string | undefined;
  let lastKind: SearchChatKind | undefined;
  let lastTitle: string | undefined;
  let lastSource: readonly Messaggio[] | readonly MessaggioGruppo[] | undefined;
  let senderMetaVersion = 0;
  let mapped: SearchableMessage[] = [];

  const publish = (next: InChatSyncSnapshot): void => {
    snapshot = next;
    listeners.forEach(listener => listener());
  };

  return {
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    clear: () => {
      index.clear();
      lastScopeId = undefined;
      lastKind = undefined;
      lastTitle = undefined;
      lastSource = undefined;
      mapped = [];
      if (snapshot.version !== 0) {
        publish(INITIAL_IN_CHAT_SNAPSHOT);
      }
    },
    sync: (scopeId, kind, title, messages) => {
      const sameScopeAndMeta =
        lastScopeId === scopeId && lastKind === kind && lastTitle === title;
      if (sameScopeAndMeta && lastSource === messages) {
        // Unchanged reference: keep existing mapped messages.
      } else if (
        sameScopeAndMeta &&
        lastSource &&
        isTailAppend(lastSource, messages)
      ) {
        const added =
          kind === 'gruppo'
            ? toSearchableGroupMessages(
                (messages as readonly MessaggioGruppo[]).slice(
                  lastSource.length,
                ),
              )
            : toSearchableDirectMessages(
                (messages as readonly Messaggio[]).slice(lastSource.length),
                title,
              );
        mapped = added.length > 0 ? [...mapped, ...added] : mapped;
        lastSource = messages;
      } else {
        mapped =
          kind === 'gruppo'
            ? toSearchableGroupMessages(messages as readonly MessaggioGruppo[])
            : toSearchableDirectMessages(
                messages as readonly Messaggio[],
                title,
              );
        senderMetaVersion += 1;
        lastScopeId = scopeId;
        lastKind = kind;
        lastTitle = title;
        lastSource = messages;
      }

      index.syncChats([
        {
          scopeId,
          kind,
          title,
          messages: mapped,
          senderMetaVersion,
        },
      ]);
      publish({
        scopeId,
        version: snapshot.version + 1,
      });
    },
    search: (query, scopeId) => index.search(query, { scopeId }),
  };
};

const matchChatsByTitle = (
  chats: readonly SearchableChat[],
  query: string,
  originalByScopeId: ReadonlyMap<string, string>,
): GlobalChatMatch[] => {
  const normalized = normalizeSearchString(query.trim());
  if (!normalized) return [];
  const matches: GlobalChatMatch[] = [];
  for (const chat of chats) {
    const originalNickname =
      chat.kind === 'contatto'
        ? originalByScopeId.get(chat.scopeId)
        : undefined;
    const titleMatches = normalizeSearchString(chat.title).includes(normalized);
    const originalMatches =
      originalNickname !== undefined &&
      normalizeSearchString(originalNickname).includes(normalized);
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
  const [searchStore] = useState<GlobalSearchStore>(createGlobalSearchStore);
  const syncSnapshot = useSyncExternalStore(
    searchStore.subscribe,
    searchStore.getSnapshot,
    searchStore.getSnapshot,
  );

  useEffect(() => {
    if (!active) {
      searchStore.clear();
      return;
    }
    searchStore.sync({
      contatti,
      conversazioni,
      perGruppo,
      messaggiSalvati,
      identita,
    });
  }, [
    active,
    contatti,
    conversazioni,
    identita,
    messaggiSalvati,
    perGruppo,
    searchStore,
  ]);

  return useMemo(() => {
    const trimmed = query.trim();
    if (!active || !trimmed || syncSnapshot.version === 0) {
      return { chatMatches: EMPTY_CHAT_MATCHES, messageHits: EMPTY_HITS };
    }
    const chatMatches = matchChatsByTitle(
      syncSnapshot.chats,
      trimmed,
      syncSnapshot.originalByScopeId,
    );
    const messageHits = searchStore.search(trimmed, MAX_GLOBAL_MESSAGE_HITS);
    return { chatMatches, messageHits };
  }, [active, query, searchStore, syncSnapshot]);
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
  const [searchStore] = useState<InChatSearchStore>(createInChatSearchStore);
  const syncState = useSyncExternalStore(
    searchStore.subscribe,
    searchStore.getSnapshot,
    searchStore.getSnapshot,
  );

  useEffect(() => {
    if (!active) {
      searchStore.clear();
      return;
    }
    searchStore.sync(scopeId, kind, title, messages);
  }, [active, kind, messages, scopeId, searchStore, title]);

  return useMemo(() => {
    const trimmed = query.trim();
    if (
      !active ||
      !trimmed ||
      syncState.version === 0 ||
      syncState.scopeId !== scopeId
    ) {
      return { hits: EMPTY_HITS, rangesByMessageId: undefined };
    }
    const hits = searchStore.search(trimmed, scopeId);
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
  }, [active, query, scopeId, searchStore, syncState]);
};

import type { Messaggio } from '../../domain/messaggi';
import { nomeVisualizzatoContatto } from '../../domain/relazioni';
import type { StorageInventory } from '../../infrastructure/persistence/localStorageUsage';
import {
  conversationPartitionKey,
  groupPartitionKey,
  SAVED_PARTITION_KEY,
} from '../../infrastructure/persistence/statePartitions';
import {
  describeAsset,
  physicalCopyId,
  type LabelledAsset,
} from './messageAsset';
export { categories, type Category } from './messageAsset';
import type { RootState } from '../store/rootReducer';

export type ChatHistory = {
  key: string;
  scopeId: string;
  title: string;
  messages: readonly Messaggio[];
};
export const storageChats = (state: RootState): ChatHistory[] => {
  if (state.identitaLocale.stato !== 'pronta') return [];
  const chats: ChatHistory[] = [];
  for (const { tacitusId, messaggi } of Object.values(
    state.conversazioni.perContatto,
  )) {
    const contact = state.relazioni.contatti[tacitusId];
    chats.push({
      key: conversationPartitionKey(tacitusId),
      scopeId: tacitusId,
      title: contact ? nomeVisualizzatoContatto(contact) : tacitusId,
      messages: messaggi,
    });
  }
  for (const group of Object.values(state.gruppi.perGruppo)) {
    chats.push({
      key: groupPartitionKey(group.groupId),
      scopeId: group.groupId,
      title: group.nome,
      messages: group.messaggi,
    });
  }
  chats.push({
    key: SAVED_PARTITION_KEY,
    scopeId: state.identitaLocale.identita.tacitusId,
    title: 'Messaggi salvati',
    messages: state.messaggiSalvati.dati.messaggi,
  });
  return chats;
};

export type StorageItem = LabelledAsset & {
  chat: string;
  bytes: number;
  date: number;
  owners: Set<string>;
};

export const storageReport = (
  chats: ChatHistory[],
  inventory: StorageInventory,
) => {
  const items = new Map<string, StorageItem>();
  let total = 0;
  const conversations = chats.map(chat => {
    let bytes = inventory.histories.get(chat.key) ?? 0;
    total += bytes;
    for (const message of chat.messages) {
      const asset = describeAsset(chat.scopeId, message);
      if (!asset) continue;
      const id = physicalCopyId(asset);
      const previous = items.get(id);
      if (previous) {
        if (!previous.owners.has(chat.key)) bytes += previous.bytes;
        previous.owners.add(chat.key);
        continue;
      }
      const stored = inventory.assets.get(asset.assetId);
      const size =
        asset.assetKind === 'voice'
          ? (inventory.voices.get(asset.assetId) ?? 0)
          : stored?.scopeId === asset.scopeId
            ? stored.bytes
            : 0;
      bytes += size;
      total += size;
      items.set(id, {
        ...asset,
        chat: chat.title,
        bytes: size,
        date: message.creatoIl,
        owners: new Set([chat.key]),
      });
    }
    return { key: chat.key, title: chat.title, bytes };
  });
  return {
    total,
    conversations: conversations.sort((a, b) => b.bytes - a.bytes),
    attachments: [...items.values()].sort(
      (a, b) => b.bytes - a.bytes || b.date - a.date,
    ),
  };
};

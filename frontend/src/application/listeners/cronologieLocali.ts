import { describeAsset, physicalCopyId } from '../storage/messageAsset';
import type { Messaggio } from '../../domain/messaggi';
import type { StorageReference } from '../../infrastructure/persistence/localStorageUsage';
import type { cronologieLocaliEliminate } from '../store/eventi';
import type { RootState } from '../store/rootReducer';

export const allegatiCronologie = (
  state: RootState,
  targets: ReturnType<typeof cronologieLocaliEliminate>['payload'],
): StorageReference[] => {
  const copies: StorageReference[] = [];
  const collect = (scopeId: string, messages: readonly Messaggio[]) => {
    for (const message of messages) {
      const asset = describeAsset(scopeId, message);
      if (asset)
        copies.push({
          assetKind: asset.assetKind,
          scopeId,
          assetId: asset.assetId,
        });
    }
  };
  for (const id of targets.contatti)
    collect(id, state.conversazioni.perContatto[id].messaggi);
  for (const id of targets.gruppi)
    collect(id, state.gruppi.perGruppo[id].messaggi);
  return copies;
};

// File and photo storage is scoped to the chat. A voice blob can also
// belong to another chat or a pending send, so keep every live reference.
export const allegatiSenzaRiferimenti = (
  state: RootState,
  copies: readonly StorageReference[],
): StorageReference[] => {
  const unused = new Map(copies.map(copy => [physicalCopyId(copy), copy]));
  const hasVoice = copies.some(copy => copy.assetKind === 'voice');
  const scopes = new Set(copies.map(copy => copy.scopeId));
  const protect = (scopeId: string, messages: readonly Messaggio[]) => {
    if (!hasVoice && !scopes.has(scopeId)) return;
    for (const message of messages) {
      const asset = describeAsset(scopeId, message);
      if (asset) unused.delete(physicalCopyId(asset));
    }
  };
  for (const chat of Object.values(state.conversazioni.perContatto))
    protect(chat.tacitusId, chat.messaggi);
  for (const chat of Object.values(state.gruppi.perGruppo))
    protect(chat.groupId, chat.messaggi);
  if (state.identitaLocale.stato === 'pronta')
    protect(
      state.identitaLocale.identita.tacitusId,
      state.messaggiSalvati.dati.messaggi,
    );
  for (const item of state.outbox.items) {
    if ('vocale' in item) unused.delete('voice:' + item.vocale.blobId);
  }
  return [...unused.values()];
};

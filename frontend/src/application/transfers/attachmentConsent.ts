import type { ConsensoFoto } from '../../domain/album';
import { requiresMediaConsent, type AllegatoFile } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import type { AttachmentTarget } from '../../infrastructure/persistence/attachmentRecord';
import type { RootState } from '../store/rootReducer';

// Each transport must authorize the original author, even when a sibling
// supplies the bytes. A group ID is never a contact ID.
export const attachmentConsent = (
  state: RootState,
  source: AttachmentTarget & { fromId: TacitusId },
  file?: AllegatoFile,
): ConsensoFoto => {
  if (state.identitaLocale.stato !== 'pronta') return 'block';
  const own = state.identitaLocale.identita.tacitusId;
  const { fromId } = source;
  const prefs = state.album.preferenze;
  if (
    fromId !== own &&
    (!prefs.abilitate ||
      state.relazioni.blocchi[fromId] ||
      prefs.contatti[fromId] === 'block')
  )
    return 'block';
  if (source.scope === 'gruppo') {
    const group = state.gruppi.perGruppo[source.scopeId];
    const member = group?.membri[fromId];
    const revoked = group?.revoche[fromId];
    if (
      group?.stato !== 'attivo' ||
      !member ||
      (revoked && revoked.epoca >= member.epoca)
    )
      return 'block';
    return 'allow';
  }
  const peer = source.scopeId;
  if (peer === own && fromId === own) return 'allow';
  if (!state.relazioni.contatti[peer] || state.relazioni.blocchi[peer])
    return 'block';
  if (fromId === own) return 'allow';
  if (fromId !== peer) return 'block';
  if (!requiresMediaConsent(file)) return 'allow';
  return prefs.contatti[peer] ?? 'ask';
};

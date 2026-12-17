import type { UnknownAction } from '@reduxjs/toolkit';
import {
  normalizzaNickname,
  validaNickname,
} from '../../domain/identitaLocale';
import {
  leggiIdentitaLocale,
  memorizzaIdentitaLocale,
} from '../../infrastructure/identity/identitaLocaleCorrente';
import { updateStoredIdentityNickname } from '../../infrastructure/identity/identityProvider';
import { saveIdentity } from '../../infrastructure/persistence/localPersistence';
import type { ApplicationPorts } from '../runtime/applicationPorts';
import { nicknameProprioInGruppiAggiornato } from '../store/gruppiSlice';
import { nicknameLocaleAggiornato } from '../store/identitaLocaleSlice';
import type { RootState } from '../store/rootReducer';

export type LocalNicknameUpdateParams = Readonly<{
  dispatch: (action: UnknownAction) => unknown;
  getState: () => Pick<RootState, 'identitaLocale'>;
  nickname?: string;
  aggiornatoIl?: number;
  identityNickname?: string;
  validateRemote?: boolean;
  awaitPersistence?: boolean;
  ports?: Pick<ApplicationPorts, 'getIdentity' | 'persistence'>;
}>;

export const applyLocalNicknameUpdate = async ({
  dispatch,
  getState,
  nickname,
  aggiornatoIl,
  identityNickname,
  validateRemote = false,
  awaitPersistence = false,
  ports,
}: LocalNicknameUpdateParams): Promise<boolean> => {
  const readIdentity = () => {
    if (ports) return ports.getIdentity();
    try {
      return leggiIdentitaLocale();
    } catch {
      return undefined;
    }
  };
  const persistNicknameUpdate = (nextNickname: string) =>
    ports
      ? ports.persistence.updateStoredIdentityNickname(nextNickname)
      : updateStoredIdentityNickname(nextNickname);
  const current = getState().identitaLocale;
  const currentUpdatedAt =
    current.stato === 'pronta' ? (current.nicknameUpdatedAt ?? 0) : 0;

  let effectiveNickname = nickname;
  if (validateRemote) {
    if (current.stato !== 'pronta') return false;
    if (
      aggiornatoIl === undefined ||
      !Number.isSafeInteger(aggiornatoIl) ||
      aggiornatoIl < 1 ||
      aggiornatoIl <= currentUpdatedAt
    ) {
      return false;
    }
    if (typeof nickname !== 'string') return false;
    const normalized = normalizzaNickname(nickname);
    if (validaNickname(normalized)) return false;
    effectiveNickname = normalized;
  }

  const hasAuthoritativeTs = aggiornatoIl !== undefined;
  const isNewerNickname =
    effectiveNickname !== undefined &&
    (hasAuthoritativeTs
      ? current.stato !== 'pronta' ||
        current.nicknameUpdatedAt === undefined ||
        aggiornatoIl > current.nicknameUpdatedAt
      : current.stato === 'pronta' &&
        current.identita.nickname !== effectiveNickname);

  const shouldPersistIdentityNickname = identityNickname !== undefined;
  if (!isNewerNickname && !shouldPersistIdentityNickname) {
    return false;
  }

  const persistIdentityChange = async (
    updatedLocal?: ReturnType<typeof leggiIdentitaLocale>,
    identityNicknameChanged = false,
  ): Promise<void> => {
    if (updatedLocal && identityNicknameChanged) {
      await saveIdentity(updatedLocal);
      return;
    }
    if (isNewerNickname && effectiveNickname !== undefined) {
      await persistNicknameUpdate(effectiveNickname);
    }
  };

  if (awaitPersistence) {
    let updatedLocal: ReturnType<typeof leggiIdentitaLocale> | undefined;
    let identityNicknameChanged = false;
    const local = readIdentity();
    if (local) {
      const nextNickname =
        isNewerNickname && effectiveNickname !== undefined
          ? effectiveNickname
          : local.nickname;
      const nextIdentityNickname =
        identityNickname ?? local.identityNickname ?? local.nickname;
      identityNicknameChanged =
        identityNickname !== undefined &&
        local.identityNickname !== nextIdentityNickname;
      updatedLocal = {
        ...local,
        nickname: nextNickname,
        ...(nextIdentityNickname
          ? { identityNickname: nextIdentityNickname }
          : {}),
      };
    }

    await persistIdentityChange(updatedLocal, identityNicknameChanged);

    if (updatedLocal && !ports) {
      memorizzaIdentitaLocale(updatedLocal);
    }
    if (
      current.stato === 'pronta' &&
      isNewerNickname &&
      effectiveNickname !== undefined
    ) {
      dispatch(
        nicknameLocaleAggiornato(
          hasAuthoritativeTs
            ? { nickname: effectiveNickname, aggiornatoIl }
            : effectiveNickname,
        ),
      );
      dispatch(
        nicknameProprioInGruppiAggiornato({
          tacitusId: current.identita.tacitusId,
          nickname: effectiveNickname,
        }),
      );
    }
    return true;
  }

  if (
    current.stato === 'pronta' &&
    isNewerNickname &&
    effectiveNickname !== undefined
  ) {
    dispatch(
      nicknameLocaleAggiornato(
        hasAuthoritativeTs
          ? { nickname: effectiveNickname, aggiornatoIl }
          : effectiveNickname,
      ),
    );
    if (hasAuthoritativeTs || current.identita.nickname !== effectiveNickname) {
      dispatch(
        nicknameProprioInGruppiAggiornato({
          tacitusId: current.identita.tacitusId,
          nickname: effectiveNickname,
        }),
      );
    }
  }

  let persistedViaSaveIdentity = false;
  let localMemoryChanged = false;
  const local = readIdentity();
  if (local) {
    const nextNickname =
      isNewerNickname && effectiveNickname !== undefined
        ? effectiveNickname
        : local.nickname;
    const nextIdentityNickname =
      identityNickname ??
      local.identityNickname ??
      (local.nickname !== nextNickname ? local.nickname : undefined);
    const identityNicknameChanged =
      identityNickname !== undefined &&
      local.identityNickname !== nextIdentityNickname;
    if (
      local.nickname !== nextNickname ||
      local.identityNickname !== nextIdentityNickname
    ) {
      localMemoryChanged = true;
      const updated = {
        ...local,
        nickname: nextNickname,
        ...(nextIdentityNickname
          ? { identityNickname: nextIdentityNickname }
          : {}),
      };
      if (!ports) {
        memorizzaIdentitaLocale(updated);
      }
      if (identityNicknameChanged) {
        persistedViaSaveIdentity = true;
        void saveIdentity(updated).catch(() => undefined);
      }
    }
  }

  if (
    !persistedViaSaveIdentity &&
    isNewerNickname &&
    effectiveNickname !== undefined &&
    (localMemoryChanged || hasAuthoritativeTs)
  ) {
    void persistNicknameUpdate(effectiveNickname).catch(() => undefined);
  }

  return isNewerNickname || localMemoryChanged;
};

import type { BundleMigrazione } from '../../domain/mergeIdentita';
import type { PersistedState } from '../../domain/persistenza';
import type {
  AttachmentPort,
  AttachmentInbox,
} from '../transfers/attachmentPort';
import * as identitaLocaleCorrente from '../../infrastructure/identity/identitaLocaleCorrente';
import type { LocalIdentity } from '../../infrastructure/identity/localIdentityTypes';
import * as localPersistence from '../../infrastructure/persistence/localPersistence';
import * as relayAttivo from '../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../infrastructure/relay/relayConnection';
import type { GestoreSessioniGruppo } from '../../infrastructure/secure-session/sessioniGruppo';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import type { GestoreSessioniSicure } from '../../infrastructure/secure-session/sessioniSicure';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';
import {
  isMessageVisibleInRealtime,
  type MessageVisibilityPort,
} from '../messaging/messageVisibility';

export type SessioniSicure = GestoreSessioniSicure;
export type SessioniGruppo = GestoreSessioniGruppo;

export type PersistencePort = Readonly<{
  enqueueStateSave: (
    identity: LocalIdentity,
    state: PersistedState,
  ) => Promise<void>;
  loadPendingMigration: (
    identity: LocalIdentity,
  ) => Promise<BundleMigrazione | undefined>;
  deletePendingMigration: () => Promise<void>;
  updateStoredIdentityNickname: (
    newNickname: string,
  ) => Promise<LocalIdentity | undefined>;
}>;

export type ApplicationPorts = Readonly<{
  getIdentity: () => LocalIdentity | undefined;
  getRelay: () => RelayCommands;
  secureSessions: SessioniSicure;
  groupSessions: SessioniGruppo;
  persistence: PersistencePort;
  attachments?: AttachmentPort;
  attachmentInbox?: AttachmentInbox;
  messageVisibility: MessageVisibilityPort;
  clock: () => number;
}>;

const readDefaultIdentity = (): LocalIdentity | undefined => {
  try {
    return identitaLocaleCorrente.leggiIdentitaLocale();
  } catch {
    return undefined;
  }
};

const defaultMessageVisibility: MessageVisibilityPort = {
  isMessageVisibleInViewport: (isActiveChat, targetMessageId) =>
    isMessageVisibleInRealtime(isActiveChat, targetMessageId),
};

export const createDefaultApplicationPorts = (): ApplicationPorts => ({
  getIdentity: readDefaultIdentity,
  getRelay: () => relayAttivo.leggiRelay(),
  secureSessions: sessioniSicureAttive,
  groupSessions: sessioniGruppoAttive,
  persistence: {
    enqueueStateSave: (identity, state) =>
      localPersistence.enqueueStateSave(identity, state),
    loadPendingMigration: identity =>
      localPersistence.loadPendingMigration(identity),
    deletePendingMigration: () => localPersistence.deletePendingMigration(),
    updateStoredIdentityNickname: newNickname =>
      localPersistence.updateStoredIdentityNickname(newNickname),
  },
  messageVisibility: defaultMessageVisibility,
  clock: () => Date.now(),
});

export const defaultApplicationPorts: ApplicationPorts =
  createDefaultApplicationPorts();

export const resolveApplicationPorts = (
  overrides?: Partial<ApplicationPorts>,
): ApplicationPorts =>
  overrides
    ? {
        ...defaultApplicationPorts,
        ...overrides,
      }
    : defaultApplicationPorts;

export const requireIdentity = (
  ports: Pick<ApplicationPorts, 'getIdentity'>,
): LocalIdentity => {
  const identity = ports.getIdentity();
  if (!identity) {
    throw new Error('Identità locale assente.');
  }
  return identity;
};

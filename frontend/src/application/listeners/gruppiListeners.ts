import type { RelayCommands } from '../../infrastructure/relay/relayConnection';
import type { GestoreSessioniGruppo } from '../../infrastructure/secure-session/sessioniGruppo';
import {
  resolveApplicationPorts,
  type ApplicationPorts,
} from '../runtime/applicationPorts';
import type { StartListening } from '../store/listenerMiddleware';
import { registerGroupMembershipListeners } from './gruppi/membershipHandlers';
import { registerGroupMessageListeners } from './gruppi/messageHandlers';
import { registerGroupOutboxListeners } from './gruppi/outboxCoordinator';
import { createGruppiListenerContext } from './gruppi/shared';

export const registerGruppiListeners = (
  startListening: StartListening,
  sessioniGruppo?: GestoreSessioniGruppo,
  relayAttivo?: () => RelayCommands,
  ports?: Partial<ApplicationPorts>,
): void => {
  const resolvedPorts = resolveApplicationPorts(ports);
  const activeGroupSessions = sessioniGruppo ?? resolvedPorts.groupSessions;
  const activeRelay = relayAttivo ?? resolvedPorts.getRelay;
  const ctx = createGruppiListenerContext(
    activeGroupSessions,
    activeRelay,
    resolvedPorts,
  );
  registerGroupMembershipListeners(startListening, ctx);
  registerGroupOutboxListeners(startListening, ctx);
  registerGroupMessageListeners(startListening, ctx);
};

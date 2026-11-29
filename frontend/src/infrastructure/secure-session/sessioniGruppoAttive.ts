import { leggiRelay } from '../relay/relayAttivo';
import { createSessioniGruppo } from './sessioniGruppo';

export const sessioniGruppoAttive = createSessioniGruppo(
  (groupId, toId, kind, body) =>
    leggiRelay().inviaPairwiseGruppo(groupId, toId, kind, body),
);

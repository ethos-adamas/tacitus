import { createAction } from '@reduxjs/toolkit';
import type {
  GroupId,
  InvitoGruppoRicevuto,
  MembroGruppo,
  MessaggioGruppo,
  RevocaGruppo,
} from '../../domain/gruppi';
import type { Messaggio } from '../../domain/messaggi';
import type { RicevutaRiconnessione } from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import type { ErroreGruppoRelay } from '../../infrastructure/relay/relayConnection';

export const intentoDiContattoCreato = createAction<TacitusId>(
  'relazioni/intentoDiContattoCreato',
);

export const intentoDiContattoAnnullato = createAction<TacitusId>(
  'relazioni/intentoDiContattoAnnullato',
);

export const contattoAssociato = createAction<{
  tacitusId: TacitusId;
  nickname: string;
  online: boolean;
  peerFeatures?: string[];
}>('relazioni/contattoAssociato');

export const ricevutaRiconnessioneSalvata = createAction<{
  tacitusId: TacitusId;
  ricevuta: RicevutaRiconnessione;
}>('relazioni/ricevutaRiconnessioneSalvata');

export const presenzaContattoCambiata = createAction<{
  tacitusId: TacitusId;
  online: boolean;
}>('presenze/presenzaContattoCambiata');

export const relazioneDisattivata = createAction<TacitusId>(
  'relazioni/relazioneDisattivata',
);

export const contattoRimosso = createAction<TacitusId>(
  'relazioni/contattoRimosso',
);

export const contattoBloccato = createAction<TacitusId>(
  'relazioni/contattoBloccato',
);

export const contattoSbloccato = createAction<TacitusId>(
  'relazioni/contattoSbloccato',
);

export const sessioneSicuraInNegoziazione = createAction<TacitusId>(
  'sessioniSicure/sessioneSicuraInNegoziazione',
);

export const sessioneSicuraStabilita = createAction<TacitusId>(
  'sessioniSicure/sessioneSicuraStabilita',
);

export const messaggioRicevuto = createAction<{
  tacitusId: TacitusId;
  messaggio: Messaggio;
}>('conversazioni/messaggioRicevuto');

export const messaggioInviato = createAction<{
  tacitusId: TacitusId;
  messaggio: Messaggio;
}>('conversazioni/messaggioInviato');

export const invioMessaggioRichiesto = createAction<TacitusId>(
  'conversazioni/invioMessaggioRichiesto',
);

export const handshakeRicevuto = createAction<{
  tacitusId: TacitusId;
  body: string;
}>('sessioniSicure/handshakeRicevuto');

export const messaggioCifratoRicevuto = createAction<{
  tacitusId: TacitusId;
  body: string;
}>('conversazioni/messaggioCifratoRicevuto');

export const notificaMessaggioRichiesta = createAction<TacitusId>(
  'notifiche/notificaMessaggioRichiesta',
);

export const notificaGruppoRichiesta = createAction<GroupId>(
  'notifiche/notificaGruppoRichiesta',
);

export const gruppoSelezionato = createAction<GroupId | undefined>(
  'gruppi/gruppoSelezionato',
);

export const invitoGruppoDaVerificare = createAction<InvitoGruppoRicevuto>(
  'gruppi/invitoGruppoDaVerificare',
);

export const invitoGruppoRicevuto = createAction<InvitoGruppoRicevuto>(
  'gruppi/invitoGruppoRicevuto',
);

export const invitoGruppoAnnullatoRicevuto = createAction<{
  groupId: GroupId;
  targetId: TacitusId;
  richiesta?: string;
}>('gruppi/invitoGruppoAnnullatoRicevuto');

export const invitoGruppoAccettatoRicevuto = createAction<{
  groupId: GroupId;
  targetId: TacitusId;
  epoca: number;
}>('gruppi/invitoGruppoAccettatoRicevuto');

export const invitoGruppoRifiutatoRicevuto = createAction<{
  groupId: GroupId;
  targetId: TacitusId;
  richiesta?: string;
}>('gruppi/invitoGruppoRifiutatoRicevuto');

export const statoGruppoRicevuto = createAction<{
  groupId: GroupId;
  nome: string;
  creatoreId: TacitusId;
  membri: MembroGruppo[];
  revoche: RevocaGruppo[];
}>('gruppi/statoGruppoRicevuto');

export const statoGruppoApplicato = createAction<{
  groupId: GroupId;
  nome: string;
  creatoreId: TacitusId;
  membri: MembroGruppo[];
  revoche: RevocaGruppo[];
}>('gruppi/statoGruppoApplicato');

export const membroGruppoOnlineRicevuto = createAction<{
  groupId: GroupId;
  membro: MembroGruppo;
}>('gruppi/membroGruppoOnlineRicevuto');

export const membroGruppoOfflineRicevuto = createAction<{
  groupId: GroupId;
  tacitusId: TacitusId;
}>('gruppi/membroGruppoOfflineRicevuto');

export const membroGruppoUscitoRicevuto = createAction<{
  groupId: GroupId;
  tacitusId: TacitusId;
}>('gruppi/membroGruppoUscitoRicevuto');

export const membroGruppoRimossoDaVerificare = createAction<{
  groupId: GroupId;
  targetId: TacitusId;
  epoca: number;
  firma: string;
}>('gruppi/membroGruppoRimossoDaVerificare');

export const membroGruppoRimosso = createAction<{
  groupId: GroupId;
  targetId: TacitusId;
  epoca: number;
  firma: string;
  proprioTacitusId: TacitusId;
}>('gruppi/membroGruppoRimosso');

export const gruppoScioltoDaVerificare = createAction<{
  groupId: GroupId;
  firma: string;
}>('gruppi/gruppoScioltoDaVerificare');

export const gruppoSciolto = createAction<GroupId>('gruppi/gruppoSciolto');

export const pairwiseGruppoRicevuto = createAction<{
  groupId: GroupId;
  fromId: TacitusId;
  kind: 'handshake' | 'sender_key';
  body: string;
}>('gruppi/pairwiseGruppoRicevuto');

export const messaggioGruppoCifratoRicevuto = createAction<{
  groupId: GroupId;
  fromId: TacitusId;
  body: string;
}>('gruppi/messaggioGruppoCifratoRicevuto');

export const messaggioGruppoRicevuto = createAction<{
  groupId: GroupId;
  messaggio: MessaggioGruppo;
}>('gruppi/messaggioGruppoRicevuto');

export const messaggioGruppoInviato = createAction<{
  groupId: GroupId;
  messaggio: MessaggioGruppo;
}>('gruppi/messaggioGruppoInviato');

export const invioMessaggioGruppoRichiesto = createAction<GroupId>(
  'gruppi/invioMessaggioGruppoRichiesto',
);

export const erroreGruppoRelayRicevuto = createAction<ErroreGruppoRelay>(
  'gruppi/erroreGruppoRelayRicevuto',
);

export type RelayConnessoPayload = {
  vapidPublicKey?: string | null;
};

export const relayInConnessione = createAction('relay/inConnessione');
export const relayConnesso = createAction<RelayConnessoPayload | undefined>(
  'relay/connesso',
);
export const relayDisconnesso = createAction('relay/disconnesso');

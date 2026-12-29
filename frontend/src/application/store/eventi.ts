import { createAction } from '@reduxjs/toolkit';
import type {
  GroupId,
  InvitoGruppoRicevuto,
  MembroGruppo,
  MessaggioGruppo,
  RevocaGruppo,
} from '../../domain/gruppi';
import type {
  ContattoCondiviso,
  Messaggio,
  MessaggioVocale,
  RiferimentoRisposta,
} from '../../domain/messaggi';
import type {
  RicevutaRiconnessione,
  RichiestaContattoRicevuta,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import type { ErroreGruppoRelay } from '../../infrastructure/relay/relayConnection';

export const intentoDiContattoCreato = createAction<TacitusId>(
  'relazioni/intentoDiContattoCreato',
);

export const intentoDiContattoAnnullato = createAction<TacitusId>(
  'relazioni/intentoDiContattoAnnullato',
);

export const richiestaContattoRicevuta =
  createAction<RichiestaContattoRicevuta>(
    'relazioni/richiestaContattoRicevuta',
  );

export const richiestaContattoRimossa = createAction<TacitusId>(
  'relazioni/richiestaContattoRimossa',
);

export const contattoAssociato = createAction<{
  tacitusId: TacitusId;
  nickname: string;
  online: boolean;
  peerFeatures?: string[];
  devices?: string[];
  associatoIl?: number;
}>('relazioni/contattoAssociato');

export const ricevutaRiconnessioneSalvata = createAction<{
  tacitusId: TacitusId;
  ricevuta: RicevutaRiconnessione;
}>('relazioni/ricevutaRiconnessioneSalvata');

export const presenzaContattoCambiata = createAction<{
  tacitusId: TacitusId;
  online: boolean;
  offlineCapable?: boolean;
  devices?: string[];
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

export const sessioneSicuraAzzerata = createAction<TacitusId>(
  'sessioniSicure/sessioneSicuraAzzerata',
);

export const sessioniSicureRipristinate = createAction<TacitusId[]>(
  'sessioniSicure/sessioniSicureRipristinate',
);

export const messaggioRicevuto = createAction<{
  tacitusId: TacitusId;
  messaggio: Messaggio;
}>('conversazioni/messaggioRicevuto');

export const messaggioInviato = createAction<{
  tacitusId: TacitusId;
  messaggio: Messaggio;
  conservaBozza?: boolean;
}>('conversazioni/messaggioInviato');

export const messaggioConfermatoRelay = createAction<string>(
  'conversazioni/messaggioConfermatoRelay',
);

export const erroreMessaggioRelayRicevuto = createAction<{
  richiesta: string;
  codice: string;
}>('conversazioni/erroreMessaggioRelayRicevuto');

export const messaggioNonInviato = createAction<{
  tacitusId: TacitusId;
  messageId: string;
  testo: string;
  rispostaA?: RiferimentoRisposta;
}>('conversazioni/messaggioNonInviato');

export const reazioneRichiesta = createAction<{
  tacitusId: TacitusId;
  targetMessageId: string;
  emoji: string | null;
}>('conversazioni/reazioneRichiesta');

export const reazioneApplicata = createAction<{
  tacitusId: TacitusId;
  targetMessageId: string;
  autoreId: TacitusId;
  emoji: string | null;
  ricevuta: boolean;
  vistaInTempoReale?: boolean;
}>('conversazioni/reazioneApplicata');

export const messaggioFissatoRichiesto = createAction<{
  tacitusId: TacitusId;
  targetMessageId: string;
  fissato: boolean;
}>('conversazioni/messaggioFissatoRichiesto');

export const messaggioFissatoApplicato = createAction<{
  tacitusId: TacitusId;
  targetMessageId: string;
  fissato: boolean;
  fissatoIl: number;
  fissatoDa: TacitusId;
}>('conversazioni/messaggioFissatoApplicato');

export const invioMessaggioRichiesto = createAction<TacitusId>(
  'conversazioni/invioMessaggioRichiesto',
);

export const inoltroTestoRichiesto = createAction<{
  tacitusId: TacitusId;
  testo: string;
}>('conversazioni/inoltroTestoRichiesto');

export const vocaleAscoltato = createAction<{
  scopeId: string;
  group: boolean;
  messageId: string;
  blobId: string;
}>('conversazioni/vocaleAscoltato');

export const messaggioVocaleRichiesto = createAction<{
  tacitusId: TacitusId;
  messageId?: string;
  creatoIl?: number;
  vocale: MessaggioVocale;
}>('conversazioni/messaggioVocaleRichiesto');

export const handshakeRicevuto = createAction<{
  tacitusId: TacitusId;
  fromDeviceId?: string;
  body: string;
}>('sessioniSicure/handshakeRicevuto');

export const messaggioCifratoRicevuto = createAction<{
  tacitusId: TacitusId;
  fromDeviceId?: string;
  body: string;
}>('conversazioni/messaggioCifratoRicevuto');

export const notificaMessaggioRichiesta = createAction<TacitusId>(
  'notifiche/notificaMessaggioRichiesta',
);

export const notificaGruppoRichiesta = createAction<GroupId>(
  'notifiche/notificaGruppoRichiesta',
);

export const notificaMenzioneGruppoRichiesta = createAction<GroupId>(
  'notifiche/notificaMenzioneGruppoRichiesta',
);

export const notificaRichiestaContattoRichiesta = createAction<TacitusId>(
  'notifiche/notificaRichiestaContattoRichiesta',
);

export const gruppoSelezionato = createAction<GroupId | undefined>(
  'gruppi/gruppoSelezionato',
);

export const messaggiSalvatiSelezionati = createAction<boolean>(
  'messaggiSalvati/selezionati',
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

export const ruoliGruppoRicevuti = createAction<{
  groupId: GroupId;
  cambi: import('../../domain/ruoliGruppo').CambioRuolo[];
}>('gruppi/ruoliGruppoRicevuti');
export const ruoliGruppoApplicati = createAction<{
  groupId: GroupId;
  annullaInviti: boolean;
  ruoli: import('../../domain/ruoliGruppo').RuoliGruppo;
}>('gruppi/ruoliGruppoApplicati');

export const statoGruppoRicevuto = createAction<{
  revisioneRuoli?: number;
  groupId: GroupId;
  nome: string;
  creatoreId: TacitusId;
  membri: Array<MembroGruppo & { online?: boolean; deviceIds?: string[] }>;
  membriAutoritativi?: boolean;
  revoche: RevocaGruppo[];
  totalRevocations?: number;
  creatoIl?: number;
}>('gruppi/statoGruppoRicevuto');

export const statoGruppoApplicato = createAction<{
  groupId: GroupId;
  nome: string;
  creatoreId: TacitusId;
  membri: Array<MembroGruppo & { online?: boolean; deviceIds?: string[] }>;
  membriAutoritativi?: boolean;
  revoche: RevocaGruppo[];
  creatoIl?: number;
}>('gruppi/statoGruppoApplicato');

export const revocheGruppoSincronizzateRicevute = createAction<{
  groupId: GroupId;
  offset: number;
  totale: number;
  haAltre: boolean;
  revoche: RevocaGruppo[];
}>('gruppi/revocheGruppoSincronizzateRicevute');

export const revocheGruppoApplicate = createAction<{
  groupId: GroupId;
  revoche: RevocaGruppo[];
}>('gruppi/revocheGruppoApplicate');

export const membroGruppoOnlineRicevuto = createAction<{
  groupId: GroupId;
  membro: MembroGruppo;
  deviceId?: string;
  deviceIds?: string[];
}>('gruppi/membroGruppoOnlineRicevuto');

export const membroGruppoOfflineRicevuto = createAction<{
  groupId: GroupId;
  tacitusId: TacitusId;
  deviceId?: string;
  online?: boolean;
  deviceIds?: string[];
}>('gruppi/membroGruppoOfflineRicevuto');

export const membroGruppoUscitoRicevuto = createAction<{
  groupId: GroupId;
  tacitusId: TacitusId;
}>('gruppi/membroGruppoUscitoRicevuto');

export const membroGruppoRimossoDaVerificare = createAction<{
  firmatarioId?: TacitusId;
  groupId: GroupId;
  targetId: TacitusId;
  epoca: number;
  firma: string;
}>('gruppi/membroGruppoRimossoDaVerificare');

export const membroGruppoRimosso = createAction<{
  firmatarioId?: TacitusId;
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
  fromDeviceId?: string;
  kind: 'handshake' | 'sender_key';
  body: string;
}>('gruppi/pairwiseGruppoRicevuto');

export const messaggioGruppoCifratoRicevuto = createAction<{
  groupId: GroupId;
  fromId: TacitusId;
  fromDeviceId?: string;
  body: string;
}>('gruppi/messaggioGruppoCifratoRicevuto');

export const messaggioGruppoRicevuto = createAction<{
  groupId: GroupId;
  messaggio: MessaggioGruppo;
}>('gruppi/messaggioGruppoRicevuto');

export const messaggioGruppoInviato = createAction<{
  groupId: GroupId;
  messaggio: MessaggioGruppo;
  conservaBozza?: boolean;
}>('gruppi/messaggioGruppoInviato');

export const invioMessaggioGruppoRichiesto = createAction<GroupId>(
  'gruppi/invioMessaggioGruppoRichiesto',
);

export const inoltroTestoGruppoRichiesto = createAction<{
  groupId: GroupId;
  testo: string;
}>('gruppi/inoltroTestoGruppoRichiesto');

export const messaggioVocaleGruppoRichiesto = createAction<{
  groupId: GroupId;
  messageId?: string;
  creatoIl?: number;
  vocale: MessaggioVocale;
}>('gruppi/messaggioVocaleGruppoRichiesto');

export const erroreGruppoRelayRicevuto = createAction<ErroreGruppoRelay>(
  'gruppi/erroreGruppoRelayRicevuto',
);

export const sessioniGruppoRipristinate = createAction<GroupId[]>(
  'gruppi/sessioniGruppoRipristinate',
);

export const messaggioGruppoConfermatoRelay = createAction<string>(
  'gruppi/messaggioGruppoConfermatoRelay',
);

export const erroreMessaggioGruppoRelayRicevuto = createAction<{
  richiesta: string;
  codice: string;
}>('gruppi/erroreMessaggioGruppoRelayRicevuto');

export const messaggioGruppoNonInviato = createAction<{
  groupId: GroupId;
  messageId: string;
  testo: string;
  rispostaA?: RiferimentoRisposta;
}>('gruppi/messaggioGruppoNonInviato');

export const reazioneGruppoRichiesta = createAction<{
  groupId: GroupId;
  targetMessageId: string;
  emoji: string | null;
}>('gruppi/reazioneGruppoRichiesta');

export const reazioneGruppoApplicata = createAction<{
  groupId: GroupId;
  targetMessageId: string;
  autoreId: TacitusId;
  emoji: string | null;
  ricevuta: boolean;
  vistaInTempoReale?: boolean;
}>('gruppi/reazioneGruppoApplicata');

export const messaggioGruppoFissatoRichiesto = createAction<{
  groupId: GroupId;
  targetMessageId: string;
  fissato: boolean;
}>('gruppi/messaggioGruppoFissatoRichiesto');

export const messaggioGruppoFissatoApplicato = createAction<{
  groupId: GroupId;
  targetMessageId: string;
  fissato: boolean;
  fissatoIl: number;
  fissatoDa: TacitusId;
}>('gruppi/messaggioGruppoFissatoApplicato');

export type RelayConnessoPayload = {
  vapidPublicKey?: string | null;
  blockedIds?: TacitusId[];
};

export const relayInConnessione = createAction('relay/inConnessione');
export const relayConnesso = createAction<RelayConnessoPayload | undefined>(
  'relay/connesso',
);
export const codaDrenata = createAction('relay/codaDrenata');
export const relayDisconnesso = createAction('relay/disconnesso');
export const statoCrittograficoAggiornato = createAction(
  'persistenza/statoCrittograficoAggiornato',
);
export const statoApplicazioneBloccato = createAction(
  'sicurezza/statoApplicazioneBloccato',
);
export const syncDispositivoRicevuto = createAction<{
  fromDeviceId: string;
  syncKind:
    'handshake' | 'delta' | 'webrtc.offer' | 'webrtc.answer' | 'webrtc.ice';
  body: string;
}>('dispositivi/syncDispositivoRicevuto');

export const invioContattoCondivisoRichiesto = createAction<{
  tacitusId: TacitusId;
  contatto: ContattoCondiviso;
}>('messaggi/invioContattoCondivisoRichiesto');

export const invioContattoCondivisoGruppoRichiesto = createAction<{
  groupId: GroupId;
  contatto: ContattoCondiviso;
}>('gruppi/invioContattoCondivisoGruppoRichiesto');

export const gruppoRecuperatoDaSync = createAction<GroupId>(
  'gruppi/gruppoRecuperatoDaSync',
);

export const sincronizzazioneManualeRichiesta = createAction(
  'dispositivi/sincronizzazioneManualeRichiesta',
);

export const assetSincronizzato = createAction<{
  assetKind: 'album' | 'file' | 'voice';
  scopeId: string;
  assetId: string;
}>('dispositivi/assetSincronizzato');

export const cronologieLocaliEliminate = createAction<{
  contatti: TacitusId[];
  gruppi: GroupId[];
}>('conversazioni/cronologieLocaliEliminate');

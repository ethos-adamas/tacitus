import type { TacitusId } from './tacitusId';

export const MAX_RECONNECT_RECEIPTS = 64;
export const RECONNECT_RECEIPT_FEATURE = 'reconnect_receipt';
export const OFFLINE_DELIVERY_FEATURE = 'offline_delivery';

export type IntentoDiContatto = { tacitusId: TacitusId };

export type RichiestaContattoRicevuta = {
  tacitusId: TacitusId;
  nickname: string;
  creatoIl: number;
};

export type RispostaRichiestaContatto = 'accept' | 'decline' | 'block';

export type Blocco = { tacitusId: TacitusId };

export type RicevutaRiconnessione = {
  nickname: string;
  publicKey: string;
  signature: string;
};

export type Contatto = {
  tacitusId: TacitusId;
  nickname: string;
  ricevutaRiconnessione?: RicevutaRiconnessione;
};

export type Relazione = {
  tacitusId: TacitusId;
  stato: 'attiva' | 'da-riattivare';
  offlineCapable?: boolean;
};

export type PresenzaContatto = 'online' | 'offline';

export type StatoSessioneSicura = 'assente' | 'negoziazione' | 'pronta';

export type StatoContatto =
  | 'in-attesa'
  | 'offline'
  | 'negoziazione'
  | 'riattivazione-necessaria'
  | 'sessione-sicura';

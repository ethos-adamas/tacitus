import { type AllegatoFile, type RiferimentoRisposta } from './messaggi';
import { parseTacitusId, type TacitusId } from './tacitusId';

declare const groupIdBrand: unique symbol;

export type GroupId = string & { readonly [groupIdBrand]: true };

export const MIN_GROUP_NAME_LENGTH = 3;
export const MAX_GROUP_NAME_LENGTH = 32;
export const MAX_ACTIVE_GROUPS = 16;
export const MAX_GROUP_MEMBERS = 32;
export const MAX_GROUP_PENDING_INVITES = 32;
export const MAX_GROUP_REVOCATIONS = 256;

export type StatoGruppo = 'attivo' | 'rimosso' | 'eliminato';

export type CertificatoMembroGruppo = {
  creatoreNickname: string;
  creatorePublicKey: string;
  epoca: number;
  firma: string;
};

export type MembroGruppo = {
  tacitusId: TacitusId;
  nickname: string;
  epoca: number;
};

export type MembroStatoGruppo = MembroGruppo & {
  online: boolean;
};

export type InvitoGruppoRicevuto = {
  groupId: GroupId;
  nome: string;
  creatoreId: TacitusId;
  creatoreNickname: string;
  creatorePublicKey: string;
  epoca: number;
  firma: string;
};

export type InvitoGruppoInviato = {
  tacitusId: TacitusId;
  nickname: string;
  epoca: number;
  firma: string;
};

export type RevocaGruppo = {
  targetId: TacitusId;
  epoca: number;
  firma: string;
};

export type MessaggioGruppo = {
  id: string;
  mittenteId: TacitusId;
  mittenteNickname: string;
  direzione: 'ricevuto' | 'inviato';
  testo: string;
  creatoIl: number;
  album?: { id: string; count: number };
  file?: AllegatoFile;
  rispostaA?: RiferimentoRisposta;
  reazioni?: Record<TacitusId, string>;
};

export type Gruppo = {
  groupId: GroupId;
  nome: string;
  creatoreId: TacitusId;
  stato: StatoGruppo;
  epocaCorrente: number;
  certificatoMembro: CertificatoMembroGruppo;
  membri: Record<TacitusId, MembroGruppo>;
  invitatiInAttesa: Record<TacitusId, InvitoGruppoInviato>;
  revoche: Record<TacitusId, RevocaGruppo>;
  messaggi: MessaggioGruppo[];
  bozza: string;
  nonLetti: number;
  rispostaInCorso?: RiferimentoRisposta;
  reazioniNonLette?: string[];
};

export const parseGroupId = (value: string): GroupId => {
  try {
    return parseTacitusId(value) as unknown as GroupId;
  } catch {
    throw new Error('Inserisci un Group ID valido di 26 caratteri.');
  }
};

export const parseNomeGruppo = (name: string): string => {
  const trimmed = name.trim();
  const chars = [...trimmed];
  if (
    chars.length < MIN_GROUP_NAME_LENGTH ||
    chars.length > MAX_GROUP_NAME_LENGTH ||
    chars.some(
      character =>
        /\p{Cc}/u.test(character) ||
        (/\s/u.test(character) && character !== ' '),
    )
  ) {
    throw new Error(
      'Inserisci un nome del Gruppo valido (3–32 caratteri stampabili).',
    );
  }
  return trimmed;
};

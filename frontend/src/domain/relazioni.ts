import type { TacitusId } from './tacitusId';

export const MAX_RECONNECT_RECEIPTS = 64;
export const MAX_RECONNECT_RECEIPTS_PER_FRAME = 8;
export const MASSIMO_BLOCCHI_PER_IDENTITA = 1_024;
export const MAX_LOCAL_NICKNAME_LENGTH = 32;
export const MAX_GROUP_CONTEXT_NICKNAME_LENGTH = 64;
export const RECONNECT_RECEIPT_FEATURE = 'reconnect_receipt';
export const OFFLINE_DELIVERY_FEATURE = 'offline_delivery';
export const ASYNC_ATTACHMENTS_FEATURE = 'async_attachments';

export type IntentoDiContatto = {
  tacitusId: TacitusId;
  nicknameContestoGruppo?: string;
};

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
  nicknameLocale?: string;
  ricevutaRiconnessione?: RicevutaRiconnessione;
  aggiuntoIl?: number;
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

const hasAsciiControlChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};

export const normalizzaNicknameLocale = (value: string): string =>
  value.trim().replace(/\s+/g, ' ');

export const validaNicknameLocale = (value: string): string | undefined => {
  if (hasAsciiControlChar(value)) {
    return 'Il nome locale contiene caratteri non validi.';
  }
  const normalized = normalizzaNicknameLocale(value);
  if (normalized.length === 0) {
    return undefined;
  }
  if (normalized.length > MAX_LOCAL_NICKNAME_LENGTH) {
    return 'Il nome locale può avere al massimo 32 caratteri.';
  }
  return undefined;
};

export const parseNicknameLocale = (value: string): string | undefined => {
  const error = validaNicknameLocale(value);
  if (error) {
    throw new Error(error);
  }
  const normalized = normalizzaNicknameLocale(value);
  return normalized.length > 0 ? normalized : undefined;
};

export const normalizzaNicknameContestoGruppo = (
  value: string | undefined,
): string | undefined => {
  if (value === undefined || hasAsciiControlChar(value)) {
    return undefined;
  }
  const normalized = normalizzaNicknameLocale(value);
  if (
    normalized.length === 0 ||
    normalized.length > MAX_GROUP_CONTEXT_NICKNAME_LENGTH
  ) {
    return undefined;
  }
  return normalized;
};

export const parseNicknameContestoGruppo = (value: string): string => {
  const normalized = normalizzaNicknameContestoGruppo(value);
  if (!normalized) {
    throw new Error('Il nickname di contesto gruppo non è valido.');
  }
  return normalized;
};

export const nomeVisualizzatoContatto = (
  contatto: Pick<Contatto, 'nickname' | 'nicknameLocale'>,
): string =>
  contatto.nicknameLocale && contatto.nicknameLocale !== contatto.nickname
    ? contatto.nicknameLocale
    : contatto.nickname;

export const haNicknameLocale = (
  contatto: Pick<Contatto, 'nickname' | 'nicknameLocale'>,
): boolean =>
  Boolean(
    contatto.nicknameLocale && contatto.nicknameLocale !== contatto.nickname,
  );

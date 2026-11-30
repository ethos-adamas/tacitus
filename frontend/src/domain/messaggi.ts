import type { TacitusId } from './tacitusId';

export const MAX_MESSAGE_LENGTH = 4_000;
export const MAX_REPLY_MESSAGE_ID_LENGTH = 64;
export const MAX_REPLY_EXCERPT_LENGTH = 160;
export const MAX_REACTION_EMOJI_LENGTH = 32;
const GENERATED_REPLY_EXCERPT_LENGTH = 120;

export type RiferimentoRisposta = {
  messageId: string;
  senderId?: TacitusId;
  excerpt: string;
};

export type Messaggio = {
  id: string;
  direzione: 'ricevuto' | 'inviato';
  testo: string;
  creatoIl: number;
  album?: { id: string; count: number };
  rispostaA?: RiferimentoRisposta;
  reazioni?: Record<TacitusId, string>;
};

export const isValidReplyMessageId = (value: string): boolean =>
  value.length > 0 &&
  value.length <= MAX_REPLY_MESSAGE_ID_LENGTH &&
  !/[\p{Cc}\s]/u.test(value);

export const isValidReplyExcerpt = (value: string): boolean =>
  value.length <= MAX_REPLY_EXCERPT_LENGTH && !/\p{Cc}/u.test(value);

export const isValidReactionEmoji = (value: string): boolean =>
  value.length > 0 &&
  value.length <= MAX_REACTION_EMOJI_LENGTH &&
  !/[\p{Cc}\s]/u.test(value);

export const estrattoRisposta = (messaggio: {
  testo: string;
  album?: { count: number };
}): string => {
  if (messaggio.album) {
    return messaggio.album.count > 1
      ? `Album (${messaggio.album.count} foto)`
      : 'Foto';
  }
  const normalized = messaggio.testo.replace(/\s+/g, ' ').trim();
  let excerpt = '';
  for (const char of normalized) {
    if (excerpt.length + char.length > GENERATED_REPLY_EXCERPT_LENGTH) break;
    excerpt += char;
  }
  return excerpt;
};

export const applicaReazione = (
  messaggi: ReadonlyArray<{
    id: string;
    direzione: 'ricevuto' | 'inviato';
    reazioni?: Record<TacitusId, string>;
  }>,
  targetMessageId: string,
  autoreId: TacitusId,
  emoji: string | null,
): 'ricevuto' | 'inviato' | undefined => {
  const messaggio = messaggi.find(item => item.id === targetMessageId);
  if (!messaggio) return undefined;
  if (emoji === null) {
    if (messaggio.reazioni) {
      delete messaggio.reazioni[autoreId];
      if (Object.keys(messaggio.reazioni).length === 0) {
        delete messaggio.reazioni;
      }
    }
    return messaggio.direzione;
  }
  messaggio.reazioni ??= {};
  messaggio.reazioni[autoreId] = emoji;
  return messaggio.direzione;
};

export const accodaReazioneNonLetta = (
  target: { reazioniNonLette?: string[] },
  messageId: string,
): void => {
  target.reazioniNonLette ??= [];
  if (!target.reazioniNonLette.includes(messageId)) {
    target.reazioniNonLette.push(messageId);
  }
};

export const rimuoviReazioneNonLetta = (
  target: { reazioniNonLette?: string[] },
  messageId: string,
): void => {
  if (!target.reazioniNonLette) return;
  const remaining = target.reazioniNonLette.filter(id => id !== messageId);
  if (remaining.length > 0) {
    target.reazioniNonLette = remaining;
  } else {
    delete target.reazioniNonLette;
  }
};

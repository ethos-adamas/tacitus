import { parseOrganizzazione } from './organizzazione';
import {
  isValidPinTargetMessageId,
  parseMessaggio,
  type Messaggio,
  type MessaggioFissato,
  type RiferimentoRisposta,
} from './messaggi';
import { parseTacitusId } from './tacitusId';

export type OrigineNota = Pick<Messaggio, 'id' | 'creatoIl'> & {
  origine: NonNullable<Messaggio['origine']>;
};

export const parseOrigineSalvata = (value: unknown): Messaggio['origine'] => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return undefined;
  const { tipo, scopeId, messageId } = value as Record<string, unknown>;
  if (
    (tipo !== 'contatto' && tipo !== 'gruppo') ||
    typeof scopeId !== 'string' ||
    typeof messageId !== 'string' ||
    !isValidPinTargetMessageId(messageId)
  )
    return undefined;
  try {
    // Both scope identifiers use the same Crockford Base32 encoding.
    return { tipo, scopeId: parseTacitusId(scopeId), messageId };
  } catch {
    return undefined;
  }
};

export const conDatiPersonali = (
  message: Messaggio,
  item: Record<string, unknown>,
): Messaggio | undefined => {
  const origine = parseOrigineSalvata(item.origine);
  if (item.origine !== undefined && !origine) return;
  const organizzazione = parseOrganizzazione(item.organizzazione);
  if (item.organizzazione !== undefined && !organizzazione) return;
  return {
    ...message,
    ...(origine ? { origine } : {}),
    ...(organizzazione ? { organizzazione } : {}),
  };
};
export const parseMessaggioSalvato = (
  value: unknown,
): Messaggio | undefined => {
  const parsed = parseMessaggio(value);
  return parsed && conDatiPersonali(parsed, value as Record<string, unknown>);
};

export type MessaggiSalvati = {
  bozza: string;
  messaggi: Messaggio[];
  rispostaInCorso?: RiferimentoRisposta;
  messaggiFissati?: MessaggioFissato[];
};

export const creaMessaggiSalvati = (): MessaggiSalvati => ({
  bozza: '',
  messaggi: [],
  messaggiFissati: [],
});

import type { TacitusId } from './tacitusId';

export const MAX_GROUP_ROLE_CHANGES_PER_FRAME = 8;
export const MAX_GROUP_ROLE_CHANGES = 128;
export type AzioneRuolo = 'promote' | 'demote' | 'transfer';
export type DocumentoRuolo = {
  id: TacitusId;
  nickname: string;
  publicKey: string;
};
export type CambioRuolo = {
  proprietario: DocumentoRuolo;
  destinatario: DocumentoRuolo;
  azione: AzioneRuolo;
  epocaMembro: number;
  revisione: number;
  firma: string;
};
export type RuoliGruppo = {
  revisione: number;
  proprietarioId: TacitusId;
  amministratori: Record<TacitusId, number>;
  // Le firme di ammissioni e revoche pregresse restano verificabili dopo il cambio.
  documenti: Record<TacitusId, DocumentoRuolo>;
  ultimeEpoche: Record<TacitusId, number>;
};

type GruppoConRuoli = {
  creatoreId: TacitusId;
  certificatoMembro: { fondatoreId?: TacitusId };
  ruoli?: RuoliGruppo;
  membri: Record<TacitusId, { epoca: number }>;
};

export const proprietarioGruppo = (gruppo: GruppoConRuoli): TacitusId =>
  gruppo.ruoli?.proprietarioId ??
  gruppo.certificatoMembro.fondatoreId ??
  gruppo.creatoreId;

export const amministratoreGruppo = (
  gruppo: GruppoConRuoli,
  id: TacitusId,
): boolean =>
  !!gruppo.membri[id] &&
  gruppo.ruoli?.amministratori[id] === gruppo.membri[id].epoca;

export const puoGestireMembri = (
  gruppo: GruppoConRuoli,
  id: TacitusId,
): boolean =>
  proprietarioGruppo(gruppo) === id || amministratoreGruppo(gruppo, id);

export const puoRimuovereMembro = (
  gruppo: GruppoConRuoli,
  id: TacitusId,
  targetId: TacitusId,
): boolean =>
  targetId !== id &&
  targetId !== proprietarioGruppo(gruppo) &&
  (proprietarioGruppo(gruppo) === id ||
    (amministratoreGruppo(gruppo, id) &&
      !!gruppo.membri[targetId] &&
      !amministratoreGruppo(gruppo, targetId)));

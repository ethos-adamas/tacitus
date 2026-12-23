import { useCallback } from 'react';
import { solveContactRequestPowAsync } from '../../infrastructure/protocol/powSolver';
import {
  haNicknameLocale,
  normalizzaNicknameContestoGruppo,
  parseNicknameLocale,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import { extractTacitusIdInput } from '../../infrastructure/contacts/contactLink';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import {
  contattoBloccato,
  contattoRimosso,
  contattoSbloccato,
  intentoDiContattoAnnullato,
  richiestaContattoRimossa,
} from '../store/eventi';
import { avvisoMostrato, erroreMostrato } from '../store/feedbackSlice';
import { useDispatch, useStore } from '../store/hooks';
import {
  contattoNicknameLocaleImpostato,
  intentoCreato,
} from '../store/relazioniSlice';

const formatRelazioniError = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message.trim().length > 0
    ? reason.message
    : fallback;

export const useRelazioni = () => {
  const dispatch = useDispatch();
  const store = useStore();

  const creaIntento = useCallback(
    async (
      tacitusIdInserito: string,
      options?: { nicknameContestoGruppo?: string },
    ): Promise<void> => {
      const tacitusId = extractTacitusIdInput(tacitusIdInserito);
      const identita = store.getState().identitaLocale;
      if (identita.stato !== 'pronta') {
        throw new Error('Identità non pronta.');
      }
      if (tacitusId === identita.identita.tacitusId) {
        throw new Error('Non puoi aggiungere te stesso tra i contatti.');
      }
      const powNonce = await solveContactRequestPowAsync(
        identita.identita.tacitusId,
        tacitusId,
      );
      leggiRelay().inviaRichiestaContatto(tacitusId, powNonce);
      const nicknameContestoGruppo = normalizzaNicknameContestoGruppo(
        options?.nicknameContestoGruppo,
      );
      if (nicknameContestoGruppo) {
        dispatch(intentoCreato({ tacitusId, nicknameContestoGruppo }));
      }
    },
    [dispatch, store],
  );

  const riattiva = useCallback(
    async (tacitusId: TacitusId): Promise<void> => {
      const identita = store.getState().identitaLocale;
      if (identita.stato === 'pronta') {
        const powNonce = await solveContactRequestPowAsync(
          identita.identita.tacitusId,
          tacitusId,
        );
        leggiRelay().inviaRichiestaContatto(tacitusId, powNonce);
        return;
      }
      leggiRelay().aggiungiContatto(tacitusId);
    },
    [store],
  );

  const annullaIntento = useCallback(
    (tacitusId: TacitusId) => {
      try {
        leggiRelay().annullaRichiestaContatto(tacitusId);
        dispatch(intentoDiContattoAnnullato(tacitusId));
      } catch (reason) {
        dispatch(
          erroreMostrato(
            formatRelazioniError(
              reason,
              'Impossibile annullare la richiesta di contatto.',
            ),
          ),
        );
      }
    },
    [dispatch],
  );

  const accettaRichiesta = useCallback(
    (tacitusId: TacitusId): boolean => {
      try {
        leggiRelay().rispondiRichiestaContatto(tacitusId, 'accept');
        return true;
      } catch (reason) {
        dispatch(
          erroreMostrato(
            formatRelazioniError(
              reason,
              'Impossibile accettare la richiesta di contatto.',
            ),
          ),
        );
        return false;
      }
    },
    [dispatch],
  );

  const rifiutaRichiesta = useCallback(
    (tacitusId: TacitusId) => {
      try {
        leggiRelay().rispondiRichiestaContatto(tacitusId, 'decline');
        dispatch(richiestaContattoRimossa(tacitusId));
      } catch (reason) {
        dispatch(
          erroreMostrato(
            formatRelazioniError(
              reason,
              'Impossibile rifiutare la richiesta di contatto.',
            ),
          ),
        );
      }
    },
    [dispatch],
  );

  const bloccaRichiesta = useCallback(
    (tacitusId: TacitusId) => {
      dispatch(contattoBloccato(tacitusId));
      try {
        leggiRelay().rispondiRichiestaContatto(tacitusId, 'block');
      } catch {
        return;
      }
    },
    [dispatch],
  );

  const rimuoviContatto = useCallback(
    (tacitusId: TacitusId) => {
      try {
        leggiRelay().rimuoviContatto(tacitusId);
        dispatch(contattoRimosso(tacitusId));
      } catch (reason) {
        dispatch(
          erroreMostrato(
            formatRelazioniError(reason, 'Impossibile rimuovere il contatto.'),
          ),
        );
      }
    },
    [dispatch],
  );

  const bloccaContatto = useCallback(
    (tacitusId: TacitusId) => {
      dispatch(contattoBloccato(tacitusId));
      try {
        leggiRelay().bloccaContatto(tacitusId);
      } catch {
        return;
      }
    },
    [dispatch],
  );

  const sbloccaContatto = useCallback(
    (tacitusId: TacitusId) => {
      dispatch(contattoSbloccato(tacitusId));
      try {
        leggiRelay().sbloccaContatto(tacitusId);
      } catch {
        return;
      }
    },
    [dispatch],
  );

  const impostaNicknameLocale = useCallback(
    (tacitusId: TacitusId, nicknameLocale: string): void => {
      const parsed = parseNicknameLocale(nicknameLocale);
      const contatto = store.getState().relazioni?.contatti?.[tacitusId];
      if (!contatto) return;
      const nextEffective =
        parsed && parsed !== contatto.nickname ? parsed : undefined;
      dispatch(
        contattoNicknameLocaleImpostato({
          tacitusId,
          nicknameLocale: nextEffective,
        }),
      );
      if (nextEffective) {
        dispatch(avvisoMostrato('Nome locale salvato.'));
      } else if (haNicknameLocale(contatto)) {
        dispatch(avvisoMostrato('Nickname originale ripristinato.'));
      }
    },
    [dispatch, store],
  );

  return {
    accettaRichiesta,
    annullaIntento,
    bloccaContatto,
    bloccaRichiesta,
    creaIntento,
    impostaNicknameLocale,
    riattiva,
    rifiutaRichiesta,
    rimuoviContatto,
    sbloccaContatto,
  };
};

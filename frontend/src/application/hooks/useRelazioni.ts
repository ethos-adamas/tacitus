import { solveContactRequestPow } from '../../generated/tacitus_protocol';
import { haNicknameLocale, parseNicknameLocale } from '../../domain/relazioni';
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
import { avvisoMostrato } from '../store/feedbackSlice';
import { useDispatch, useSelector } from '../store/hooks';
import { contattoNicknameLocaleImpostato } from '../store/relazioniSlice';

export const useRelazioni = () => {
  const dispatch = useDispatch();
  const identita = useSelector(state => state.identitaLocale);
  const contatti = useSelector(state => state.relazioni?.contatti);

  const creaIntento = (tacitusIdInserito: string) => {
    const tacitusId = extractTacitusIdInput(tacitusIdInserito);
    if (identita.stato !== 'pronta') {
      throw new Error('Identità non pronta.');
    }
    if (tacitusId === identita.identita.tacitusId) {
      throw new Error('Non puoi aggiungere te stesso tra i contatti.');
    }
    const powNonce = solveContactRequestPow(
      identita.identita.tacitusId,
      tacitusId,
    );
    leggiRelay().inviaRichiestaContatto(tacitusId, powNonce);
  };

  const riattiva = (tacitusId: TacitusId) => {
    if (identita.stato === 'pronta') {
      const powNonce = solveContactRequestPow(
        identita.identita.tacitusId,
        tacitusId,
      );
      leggiRelay().inviaRichiestaContatto(tacitusId, powNonce);
      return;
    }
    leggiRelay().aggiungiContatto(tacitusId);
  };

  const annullaIntento = (tacitusId: TacitusId) => {
    leggiRelay().annullaRichiestaContatto(tacitusId);
    dispatch(intentoDiContattoAnnullato(tacitusId));
  };

  const accettaRichiesta = (tacitusId: TacitusId) => {
    leggiRelay().rispondiRichiestaContatto(tacitusId, 'accept');
  };

  const rifiutaRichiesta = (tacitusId: TacitusId) => {
    leggiRelay().rispondiRichiestaContatto(tacitusId, 'decline');
    dispatch(richiestaContattoRimossa(tacitusId));
  };

  const bloccaRichiesta = (tacitusId: TacitusId) => {
    dispatch(contattoBloccato(tacitusId));
    try {
      leggiRelay().rispondiRichiestaContatto(tacitusId, 'block');
    } catch {
      return;
    }
  };

  const rimuoviContatto = (tacitusId: TacitusId) => {
    leggiRelay().rimuoviContatto(tacitusId);
    dispatch(contattoRimosso(tacitusId));
  };

  const bloccaContatto = (tacitusId: TacitusId) => {
    dispatch(contattoBloccato(tacitusId));
    try {
      leggiRelay().bloccaContatto(tacitusId);
    } catch {
      return;
    }
  };

  const sbloccaContatto = (tacitusId: TacitusId) => {
    dispatch(contattoSbloccato(tacitusId));
    try {
      leggiRelay().sbloccaContatto(tacitusId);
    } catch {
      return;
    }
  };

  const impostaNicknameLocale = (
    tacitusId: TacitusId,
    nicknameLocale: string,
  ): void => {
    const parsed = parseNicknameLocale(nicknameLocale);
    const contatto = contatti?.[tacitusId];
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
  };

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

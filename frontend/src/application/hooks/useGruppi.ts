import { useCallback } from 'react';
import {
  generateGroupId,
  groupDissolvePayload,
  groupMemberPayload,
  groupRevokePayload,
} from '../../infrastructure/protocol/protocolAdapter';
import {
  MAX_ACTIVE_GROUPS,
  MAX_GROUP_PENDING_INVITES,
  parseGroupId,
  parseNomeGruppo,
  type GroupId,
  type Gruppo,
  type InvitoGruppoInviato,
  type MuteGruppo,
} from '../../domain/gruppi';
import type { RiferimentoRisposta } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { toBase64Url } from '../../infrastructure/encoding/base64Url';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { sign } from '../../infrastructure/identity/identityProvider';
import type { RecordedVoiceClip } from '../../infrastructure/media/voiceRecorder';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import { prepareAndUploadVoiceMessage } from '../media/voiceMessaging';
import {
  invioMessaggioGruppoRichiesto,
  messaggioGruppoFissatoRichiesto,
  messaggioVocaleGruppoRichiesto,
  reazioneGruppoRichiesta,
} from '../store/eventi';
import { erroreMostrato } from '../store/feedbackSlice';
import {
  bozzaGruppoAggiornata,
  gruppoCreato,
  gruppoEliminatoLocalmente,
  gruppoSelezionato,
  invitoGruppoAccettazioneInviata,
  invitoGruppoAnnullatoLocalmente,
  invitoGruppoInviatoLocale,
  invitoGruppoRifiutatoLocalmente,
  membroGruppoRimossoLocalmente,
  muteGruppoAggiornato,
  reazioneGruppoNonLettaVisitata,
  rispostaGruppoImpostata,
} from '../store/gruppiSlice';
import { useDispatch, useSelector, useStore } from '../store/hooks';
import {
  selectElencoGruppi,
  selectGruppoAttivo,
  selectInvitiGruppoRicevuti,
} from '../store/selectors';

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error ? reason.message : fallback;

export const useElencoGruppi = () => {
  const gruppi = useSelector(selectElencoGruppi);
  const invitiRicevuti = useSelector(selectInvitiGruppoRicevuti);
  return { gruppi, invitiRicevuti };
};

export const useGruppoAttivo = () => useSelector(selectGruppoAttivo);

export const useAzioniGruppi = () => {
  const dispatch = useDispatch();
  const store = useStore();

  const creaGruppo = useCallback(
    async (
      nomeInserito: string,
      contattiSelezionati: TacitusId[],
    ): Promise<GroupId> => {
      try {
        const identita = leggiIdentitaLocale();
        const nome = parseNomeGruppo(nomeInserito);
        const state = store.getState();
        const activeCount = Object.values(state.gruppi.perGruppo).filter(
          g => g.stato === 'attivo',
        ).length;
        if (activeCount >= MAX_ACTIVE_GROUPS) {
          throw new Error(
            `Puoi partecipare al massimo a ${MAX_ACTIVE_GROUPS} gruppi attivi.`,
          );
        }
        const unici = Array.from(new Set(contattiSelezionati)).filter(
          id => id !== identita.tacitusId,
        );
        if (unici.length === 0) {
          throw new Error(
            'Seleziona almeno un contatto in rubrica per creare un gruppo.',
          );
        }
        if (unici.length > MAX_GROUP_PENDING_INVITES) {
          throw new Error(
            `Puoi invitare al massimo ${MAX_GROUP_PENDING_INVITES} contatti per gruppo.`,
          );
        }
        const destinatari = unici.map(tacitusId => {
          if (state.relazioni.blocchi[tacitusId]) {
            throw new Error('Non puoi invitare un contatto bloccato.');
          }
          const contatto = state.relazioni.contatti[tacitusId];
          if (!contatto) {
            throw new Error('Seleziona soltanto contatti presenti in rubrica.');
          }
          return contatto;
        });

        const relay = leggiRelay();
        const groupId = parseGroupId(generateGroupId());
        const creatorePublicKey = toBase64Url(identita.publicKey);
        const selfSignature = toBase64Url(
          await sign(
            identita,
            groupMemberPayload(
              groupId,
              identita.tacitusId,
              identita.tacitusId,
              1n,
              nome,
            ),
          ),
        );
        const invitatiInAttesa: Record<TacitusId, InvitoGruppoInviato> = {};
        for (const contatto of destinatari) {
          const firma = toBase64Url(
            await sign(
              identita,
              groupMemberPayload(
                groupId,
                identita.tacitusId,
                contatto.tacitusId,
                1n,
                nome,
              ),
            ),
          );
          invitatiInAttesa[contatto.tacitusId] = {
            tacitusId: contatto.tacitusId,
            nickname: contatto.nickname,
            epoca: 1,
            firma,
          };
        }

        const creatorIdentityNickname =
          identita.identityNickname ?? identita.nickname;
        relay.uniscitiAlGruppo({
          groupId,
          groupName: nome,
          creatorId: identita.tacitusId,
          creatorNickname: identita.nickname,
          creatorIdentityNickname,
          creatorPublicKey: creatorePublicKey,
          memberEpoch: 1,
          memberSignature: selfSignature,
          revocations: [],
        });
        Object.values(invitatiInAttesa).forEach(invito => {
          relay.inviaInvitoGruppo({
            groupId,
            groupName: nome,
            targetId: invito.tacitusId,
            creatorNickname: identita.nickname,
            creatorIdentityNickname,
            creatorPublicKey: creatorePublicKey,
            memberEpoch: invito.epoca,
            memberSignature: invito.firma,
          });
        });

        const gruppo: Gruppo = {
          groupId,
          nome,
          creatoreId: identita.tacitusId,
          stato: 'attivo',
          epocaCorrente: 1,
          certificatoMembro: {
            creatoreNickname: identita.nickname,
            creatoreIdentityNickname: creatorIdentityNickname,
            creatorePublicKey,
            epoca: 1,
            firma: selfSignature,
          },
          membri: {
            [identita.tacitusId]: {
              tacitusId: identita.tacitusId,
              nickname: identita.nickname,
              epoca: 1,
            },
          },
          invitatiInAttesa,
          revoche: {},
          messaggi: [],
          bozza: '',
          nonLetti: 0,
          creatoIl: Date.now(),
        };
        dispatch(gruppoCreato(gruppo));
        dispatch(gruppoSelezionato(groupId));
        return groupId;
      } catch (reason) {
        dispatch(
          erroreMostrato(
            errorMessage(reason, 'Creazione del gruppo non riuscita.'),
          ),
        );
        throw reason;
      }
    },
    [dispatch, store],
  );

  const invitaContatto = useCallback(
    async (groupId: GroupId, targetId: TacitusId): Promise<boolean> => {
      try {
        const identita = leggiIdentitaLocale();
        const state = store.getState();
        const gruppo = state.gruppi.perGruppo[groupId];
        if (!gruppo || gruppo.stato !== 'attivo') {
          throw new Error('Il gruppo non è attivo.');
        }
        if (gruppo.creatoreId !== identita.tacitusId) {
          throw new Error('Solo il creatore può invitare nuovi contatti.');
        }
        if (
          targetId === identita.tacitusId ||
          state.relazioni.blocchi[targetId]
        ) {
          throw new Error('Non puoi invitare questo contatto.');
        }
        const contatto = state.relazioni.contatti[targetId];
        if (!contatto) {
          throw new Error('Puoi invitare soltanto contatti in rubrica.');
        }
        if (gruppo.membri[targetId] || gruppo.invitatiInAttesa[targetId]) {
          throw new Error('Il contatto è già stato invitato o aggiunto.');
        }
        if (
          Object.keys(gruppo.invitatiInAttesa).length >=
          MAX_GROUP_PENDING_INVITES
        ) {
          throw new Error('Hai raggiunto il limite di inviti in attesa.');
        }

        const prevRevokedEpoch = gruppo.revoche[targetId]?.epoca ?? 0;
        const nextEpoch =
          prevRevokedEpoch > 0
            ? Math.max(gruppo.epocaCorrente + 1, prevRevokedEpoch + 1)
            : Math.max(1, gruppo.epocaCorrente);
        const firma = toBase64Url(
          await sign(
            identita,
            groupMemberPayload(
              groupId,
              identita.tacitusId,
              targetId,
              BigInt(nextEpoch),
              gruppo.nome,
            ),
          ),
        );

        const latest = store.getState().gruppi.perGruppo[groupId];
        if (!latest || latest.stato !== 'attivo') return false;

        const creatorIdentityNickname =
          latest.certificatoMembro.creatoreIdentityNickname ??
          identita.identityNickname;
        leggiRelay().inviaInvitoGruppo({
          groupId,
          groupName: latest.nome,
          targetId,
          creatorNickname: latest.certificatoMembro.creatoreNickname,
          ...(creatorIdentityNickname ? { creatorIdentityNickname } : {}),
          creatorPublicKey: latest.certificatoMembro.creatorePublicKey,
          memberEpoch: nextEpoch,
          memberSignature: firma,
        });
        dispatch(
          invitoGruppoInviatoLocale({
            groupId,
            epocaCorrente: nextEpoch,
            invito: {
              tacitusId: targetId,
              nickname: contatto.nickname,
              epoca: nextEpoch,
              firma,
            },
          }),
        );
        return true;
      } catch (reason) {
        dispatch(
          erroreMostrato(errorMessage(reason, 'Invio invito non riuscito.')),
        );
        return false;
      }
    },
    [dispatch, store],
  );

  const annullaInvito = useCallback(
    (groupId: GroupId, targetId: TacitusId): void => {
      try {
        const identita = leggiIdentitaLocale();
        const gruppo = store.getState().gruppi.perGruppo[groupId];
        if (
          !gruppo ||
          gruppo.stato !== 'attivo' ||
          gruppo.creatoreId !== identita.tacitusId ||
          !gruppo.invitatiInAttesa[targetId]
        ) {
          return;
        }
        leggiRelay().annullaInvitoGruppo(groupId, targetId);
        dispatch(invitoGruppoAnnullatoLocalmente({ groupId, targetId }));
      } catch (reason) {
        dispatch(
          erroreMostrato(
            errorMessage(reason, 'Annullamento invito non riuscito.'),
          ),
        );
      }
    },
    [dispatch, store],
  );

  const accettaInvito = useCallback(
    (groupId: GroupId): void => {
      try {
        const state = store.getState();
        const invito = state.gruppi.invitiRicevuti[groupId];
        if (!invito) return;
        const otherActiveCount = Object.values(state.gruppi.perGruppo).filter(
          g => g.groupId !== groupId && g.stato === 'attivo',
        ).length;
        if (otherActiveCount >= MAX_ACTIVE_GROUPS) {
          throw new Error(
            `Puoi partecipare al massimo a ${MAX_ACTIVE_GROUPS} gruppi attivi.`,
          );
        }
        leggiRelay().rispondiInvitoGruppo(groupId, true);
        dispatch(invitoGruppoAccettazioneInviata(groupId));
      } catch (reason) {
        dispatch(
          erroreMostrato(
            errorMessage(reason, 'Accettazione invito non riuscita.'),
          ),
        );
      }
    },
    [dispatch, store],
  );

  const rifiutaInvito = useCallback(
    (groupId: GroupId): void => {
      try {
        if (!store.getState().gruppi.invitiRicevuti[groupId]) return;
        leggiRelay().rispondiInvitoGruppo(groupId, false);
        dispatch(invitoGruppoRifiutatoLocalmente(groupId));
      } catch (reason) {
        dispatch(
          erroreMostrato(errorMessage(reason, 'Rifiuto invito non riuscito.')),
        );
      }
    },
    [dispatch, store],
  );

  const rimuoviMembro = useCallback(
    async (groupId: GroupId, targetId: TacitusId): Promise<void> => {
      try {
        const identita = leggiIdentitaLocale();
        const gruppo = store.getState().gruppi.perGruppo[groupId];
        if (
          !gruppo ||
          gruppo.stato !== 'attivo' ||
          gruppo.creatoreId !== identita.tacitusId ||
          targetId === identita.tacitusId
        ) {
          return;
        }
        const nextEpoch = Math.max(
          gruppo.epocaCorrente + 1,
          (gruppo.membri[targetId]?.epoca ?? 0) + 1,
          (gruppo.revoche[targetId]?.epoca ?? 0) + 1,
        );
        const firma = toBase64Url(
          await sign(
            identita,
            groupRevokePayload(
              groupId,
              identita.tacitusId,
              targetId,
              BigInt(nextEpoch),
            ),
          ),
        );
        const latest = store.getState().gruppi.perGruppo[groupId];
        if (!latest || latest.stato !== 'attivo') return;

        leggiRelay().rimuoviMembroGruppo({
          groupId,
          targetId,
          epoch: nextEpoch,
          revocationSignature: firma,
        });
        dispatch(
          membroGruppoRimossoLocalmente({
            groupId,
            targetId,
            epoca: nextEpoch,
            firma,
          }),
        );
      } catch (reason) {
        dispatch(
          erroreMostrato(
            errorMessage(reason, 'Rimozione membro non riuscita.'),
          ),
        );
      }
    },
    [dispatch, store],
  );

  const eliminaGruppo = useCallback(
    async (groupId: GroupId): Promise<void> => {
      try {
        const identita = leggiIdentitaLocale();
        const gruppo = store.getState().gruppi.perGruppo[groupId];
        if (!gruppo || gruppo.creatoreId !== identita.tacitusId) return;
        if (gruppo.stato === 'attivo') {
          const dissolutionSignature = toBase64Url(
            await sign(
              identita,
              groupDissolvePayload(groupId, identita.tacitusId),
            ),
          );
          leggiRelay().eliminaGruppo(groupId, dissolutionSignature);
        }
        dispatch(gruppoEliminatoLocalmente(groupId));
      } catch (reason) {
        dispatch(
          erroreMostrato(
            errorMessage(reason, 'Eliminazione del gruppo non riuscita.'),
          ),
        );
      }
    },
    [dispatch, store],
  );

  const esciDalGruppo = useCallback(
    (groupId: GroupId): void => {
      try {
        const identita = leggiIdentitaLocale();
        const gruppo = store.getState().gruppi.perGruppo[groupId];
        if (!gruppo || gruppo.creatoreId === identita.tacitusId) return;
        if (gruppo.stato === 'attivo') {
          try {
            leggiRelay().abbandonaGruppo(groupId);
          } catch {
            // Consente l'uscita locale anche se la connessione è assente.
          }
        }
        dispatch(gruppoEliminatoLocalmente(groupId));
      } catch (reason) {
        dispatch(
          erroreMostrato(
            errorMessage(reason, 'Uscita dal gruppo non riuscita.'),
          ),
        );
      }
    },
    [dispatch, store],
  );

  const eliminaCronologiaLocale = useCallback(
    (groupId: GroupId): void => {
      if (!store.getState().gruppi.perGruppo[groupId]) return;
      dispatch(gruppoEliminatoLocalmente(groupId));
    },
    [dispatch, store],
  );

  const aggiornaBozzaGruppo = useCallback(
    (groupId: GroupId, bozza: string): void => {
      dispatch(bozzaGruppoAggiornata({ groupId, bozza }));
    },
    [dispatch],
  );

  const inviaMessaggioGruppo = useCallback(
    (groupId: GroupId): void => {
      dispatch(invioMessaggioGruppoRichiesto(groupId));
    },
    [dispatch],
  );

  const inviaMessaggioVocale = useCallback(
    async (groupId: GroupId, clip: RecordedVoiceClip): Promise<void> => {
      const identita = leggiIdentitaLocale();
      const gruppo = store.getState().gruppi.perGruppo[groupId];
      if (!gruppo || gruppo.stato !== 'attivo') {
        throw new Error('Il gruppo non è attivo.');
      }
      const vocale = await prepareAndUploadVoiceMessage(identita, clip);
      const latest = store.getState().gruppi.perGruppo[groupId];
      if (!latest || latest.stato !== 'attivo') {
        throw new Error('Il gruppo non è attivo.');
      }
      dispatch(messaggioVocaleGruppoRichiesto({ groupId, vocale }));
    },
    [dispatch, store],
  );

  const selezionaGruppo = useCallback(
    (groupId: GroupId | undefined): void => {
      dispatch(gruppoSelezionato(groupId));
    },
    [dispatch],
  );

  const impostaRispostaGruppo = useCallback(
    (groupId: GroupId, rispostaA?: RiferimentoRisposta): void => {
      dispatch(rispostaGruppoImpostata({ groupId, rispostaA }));
    },
    [dispatch],
  );

  const reagisciGruppo = useCallback(
    (groupId: GroupId, targetMessageId: string, emoji: string | null): void => {
      dispatch(reazioneGruppoRichiesta({ groupId, targetMessageId, emoji }));
    },
    [dispatch],
  );

  const fissaMessaggioGruppo = useCallback(
    (groupId: GroupId, targetMessageId: string, fissato: boolean): void => {
      dispatch(
        messaggioGruppoFissatoRichiesto({ groupId, targetMessageId, fissato }),
      );
    },
    [dispatch],
  );

  const visitaReazioneGruppo = useCallback(
    (groupId: GroupId, messageId: string): void => {
      dispatch(reazioneGruppoNonLettaVisitata({ groupId, messageId }));
    },
    [dispatch],
  );

  const aggiornaMuteGruppo = useCallback(
    (
      groupId: GroupId,
      silenziatoFinoA?: MuteGruppo,
      notificaMenzioniQuandoSilenziato?: boolean,
    ): void => {
      dispatch(
        muteGruppoAggiornato({
          groupId,
          silenziatoFinoA,
          notificaMenzioniQuandoSilenziato,
        }),
      );
    },
    [dispatch],
  );

  return {
    accettaInvito,
    aggiornaBozzaGruppo,
    aggiornaMuteGruppo,
    annullaInvito,
    creaGruppo,
    eliminaCronologiaLocale,
    eliminaGruppo,
    esciDalGruppo,
    fissaMessaggioGruppo,
    impostaRispostaGruppo,
    inviaMessaggioGruppo,
    inviaMessaggioVocale,
    invitaContatto,
    reagisciGruppo,
    rifiutaInvito,
    rimuoviMembro,
    selezionaGruppo,
    visitaReazioneGruppo,
  };
};

export const useGruppi = () => {
  const { gruppi, invitiRicevuti } = useElencoGruppi();
  const gruppoAttivo = useGruppoAttivo();
  const azioni = useAzioniGruppi();

  return {
    ...azioni,
    gruppi,
    gruppoAttivo,
    invitiRicevuti,
  };
};

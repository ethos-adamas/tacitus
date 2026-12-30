import { createAction } from '@reduxjs/toolkit';
import type { GroupId } from '../../domain/gruppi';
import type { OperazioneSync } from '../../domain/sincronizzazioneDispositivi';
import type { NuovoSondaggio } from '../../domain/sondaggi';
import type { TacitusId } from '../../domain/tacitusId';

export type EditTarget =
  | { scope: 'gruppo'; groupId: GroupId }
  | { scope: 'contatto'; tacitusId: TacitusId }
  | { scope: 'salvati' };

export const modificaRichiesta = createAction<{
  target: EditTarget;
  messageId: string;
  testo: string;
}>('messaggi/modificaRichiesta');

export const sondaggioRichiesto = createAction<
  NuovoSondaggio & { groupId: GroupId }
>('gruppi/sondaggioRichiesto');

export const votoRichiesto = createAction<{
  groupId: GroupId;
  messageId: string;
  scelta: number;
}>('gruppi/votoRichiesto');

export const messaggioAggiornato = createAction<{
  index: number;
  op: Extract<
    OperazioneSync,
    { kind: 'messaggio.contatto' | 'messaggio.gruppo' | 'messaggio.salvato' }
  >;
}>('messaggi/aggiornato');

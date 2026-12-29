import type { GroupId } from '../../domain/gruppi';
import {
  MAX_GROUP_ROLE_CHANGES,
  type AzioneRuolo,
  type CambioRuolo,
  type RuoliGruppo,
} from '../../domain/ruoliGruppo';
import type { TacitusId } from '../../domain/tacitusId';
import { fromBase64Url } from '../encoding/base64Url';
import {
  deriveIdentitySummary,
  verifyHybridSignature,
} from './protocolAdapter';

export const payloadRuoloGruppo = (
  groupId: GroupId,
  ownerId: TacitusId,
  targetId: TacitusId,
  action: AzioneRuolo,
  revision: number,
  memberEpoch: number,
): Uint8Array =>
  new TextEncoder().encode(
    [
      'tacitus/group-role/v5',
      groupId,
      ownerId,
      targetId,
      action,
      revision,
      memberEpoch,
    ].join('\0'),
  );

export const verificaCambiRuolo = (
  groupId: GroupId,
  fondatoreId: TacitusId,
  precedenti: RuoliGruppo | undefined,
  cambi: readonly CambioRuolo[],
): RuoliGruppo | undefined => {
  const ruoli: RuoliGruppo = {
    revisione: precedenti?.revisione ?? 0,
    proprietarioId: precedenti?.proprietarioId ?? fondatoreId,
    amministratori: { ...precedenti?.amministratori },
    documenti: { ...precedenti?.documenti },
    ultimeEpoche: { ...precedenti?.ultimeEpoche },
  };
  try {
    for (const {
      proprietario,
      destinatario,
      azione,
      revisione,
      epocaMembro,
      firma,
    } of cambi) {
      // Il relay ripete la sequenza alla riconnessione per i dispositivi nuovi.
      if (revisione <= (precedenti?.revisione ?? 0)) continue;
      if (
        revisione !== ruoli.revisione + 1 ||
        revisione > MAX_GROUP_ROLE_CHANGES ||
        proprietario.id !== ruoli.proprietarioId ||
        proprietario.id === destinatario.id
      )
        return;
      const ownerKey = fromBase64Url(proprietario.publicKey);
      if (
        deriveIdentitySummary(proprietario.nickname, ownerKey).tacitusId !==
          proprietario.id ||
        deriveIdentitySummary(
          destinatario.nickname,
          fromBase64Url(destinatario.publicKey),
        ).tacitusId !== destinatario.id
      )
        return;
      verifyHybridSignature(
        ownerKey,
        new Uint8Array(),
        payloadRuoloGruppo(
          groupId,
          proprietario.id,
          destinatario.id,
          azione,
          revisione,
          epocaMembro,
        ),
        fromBase64Url(firma),
      );
      ruoli.documenti[proprietario.id] = proprietario;
      ruoli.documenti[destinatario.id] = destinatario;
      ruoli.ultimeEpoche[destinatario.id] = epocaMembro;
      if (azione === 'promote')
        ruoli.amministratori[destinatario.id] = epocaMembro;
      else delete ruoli.amministratori[destinatario.id];
      if (azione === 'transfer') ruoli.proprietarioId = destinatario.id;
      ruoli.revisione = revisione;
    }
  } catch {
    return;
  }
  return ruoli.revisione === precedenti?.revisione ? precedenti : ruoli;
};

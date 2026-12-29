import type { PayloadAccoppiamentoDispositivo } from '../../domain/sincronizzazioneDispositivi';
import { parseCodiceAccoppiamento } from './pairingUri';

import { startQrScanner } from './qrScanner';

export const startPairingQrScanner = (
  video: HTMLVideoElement,
  onCode: (code: string, payload: PayloadAccoppiamentoDispositivo) => void,
  onError: (message: string) => void,
) => {
  const finish = (code: string) => {
    let payload: PayloadAccoppiamentoDispositivo;
    try {
      payload = parseCodiceAccoppiamento(code);
    } catch {
      onError(
        'QR non valido. Inquadra il codice generato dall’altro dispositivo.',
      );
      return;
    }
    onCode(code, payload);
  };

  return startQrScanner(video, finish, onError);
};

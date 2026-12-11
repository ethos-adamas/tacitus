import { toBase64Url } from '../encoding/base64Url';
import {
  createSymmetricIdentityFromKeyBundle,
  pairingAuthSignature,
  type BrowserIdentity,
  type PendingDevicePairing,
} from '../identity/identityProvider';
import { decryptPairingKeyBundle } from '../security/deviceSyncCrypto';
import {
  parseRelayFrame,
  RELAY_CLIENT_FEATURES,
  RELAY_ERROR_LABELS,
  resolveRelaySocketUrl,
} from './relayFrame';

const PROBE_TIMEOUT_MS = 8_000;

export type LinkedDeviceAuthProbe =
  | { authorized: true; identity: BrowserIdentity }
  | { authorized: false; reason: string };

export const probeLinkedDeviceAuthorization = (
  pairing: PendingDevicePairing,
): Promise<LinkedDeviceAuthProbe> =>
  new Promise(resolve => {
    let settled = false;
    const probeSocket = new WebSocket(resolveRelaySocketUrl());
    const finish = (result: LinkedDeviceAuthProbe) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        probeSocket.close();
      } catch {
        // Ignore close errors.
      }
      resolve(result);
    };
    const timer = window.setTimeout(
      () =>
        finish({
          authorized: false,
          reason: 'Connessione non riuscita. Riprova tra qualche secondo.',
        }),
      PROBE_TIMEOUT_MS,
    );
    probeSocket.onmessage = ({ data }) => {
      void (async () => {
        try {
          const frame = parseRelayFrame(String(data));
          if (frame.tipo === 'autenticazione-richiesta') {
            const signature = await pairingAuthSignature(pairing, frame.nonce);
            if (settled || probeSocket.readyState !== WebSocket.OPEN) return;
            probeSocket.send(
              JSON.stringify({
                v: 3,
                type: 'auth.respond',
                nickname: 'tacitus',
                public_key: toBase64Url(pairing.devicePublicKey),
                signature: toBase64Url(signature),
                features: [...RELAY_CLIENT_FEATURES],
                device_id: pairing.deviceId,
                label: pairing.label,
                tacitus_id: pairing.tacitusId,
              }),
            );
            probeSocket.send(
              JSON.stringify({
                v: 3,
                type: 'contact.blocks.sync',
                tacitus_ids: [],
              }),
            );
            return;
          }
          if (frame.tipo === 'autenticazione-completata') {
            if (!frame.keyBundle) {
              finish({
                authorized: false,
                reason:
                  'Questo dispositivo non ha ricevuto i dati di accesso. Usa un dispositivo aggiornato per approvare.',
              });
              return;
            }
            const bundle = await decryptPairingKeyBundle({
              ephPrivateKey: pairing.ephPrivateKey,
              tacitusId: pairing.tacitusId,
              deviceId: pairing.deviceId,
              keyBundleJson: frame.keyBundle,
            });
            const effectiveUpdatedAt =
              bundle.nicknameUpdatedAt ?? frame.nicknameUpdatedAt;
            const identity = await createSymmetricIdentityFromKeyBundle({
              pkcs8: bundle.identityPkcs8,
              tacitusId: bundle.tacitusId,
              identityNickname: bundle.identityNickname,
              nickname: bundle.nickname,
              ...(effectiveUpdatedAt !== undefined
                ? { nicknameUpdatedAt: effectiveUpdatedAt }
                : {}),
              deviceId: pairing.deviceId,
              label: pairing.label,
            });
            finish({ authorized: true, identity });
            return;
          }
          if (frame.tipo === 'errore') {
            finish({
              authorized: false,
              reason:
                frame.codice === 'authentication_failed'
                  ? 'Dispositivo non ancora autorizzato. Approva il codice sull’altro dispositivo e riprova.'
                  : (RELAY_ERROR_LABELS[frame.codice] ??
                    'Autorizzazione non completata.'),
            });
          }
        } catch {
          finish({
            authorized: false,
            reason: 'Risposta non valida.',
          });
        }
      })();
    };
    probeSocket.onerror = () =>
      finish({
        authorized: false,
        reason: 'Connessione non riuscita.',
      });
    probeSocket.onclose = () =>
      finish({
        authorized: false,
        reason: 'In attesa di autorizzazione sull’altro dispositivo.',
      });
  });

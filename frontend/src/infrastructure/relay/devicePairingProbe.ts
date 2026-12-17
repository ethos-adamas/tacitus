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
  PROTOCOL_VERSION,
  RELAY_CLIENT_FEATURES,
  RELAY_ERROR_LABELS,
  resolveRelaySocketUrl,
} from './relayFrame';

const PROBE_TIMEOUT_MS = 8_000;

export type LinkedDeviceAuthProbe =
  | { authorized: true; identity: BrowserIdentity }
  | { authorized: false; reason: string };

export type PublishedPairingPrekey = {
  commitment: string;
  expiresAt: number;
};

export const publishPairingPrekeyBundle = (
  pairing: PendingDevicePairing,
): Promise<PublishedPairingPrekey> =>
  new Promise((resolve, reject) => {
    let settled = false;
    const probeSocket = new WebSocket(resolveRelaySocketUrl());
    const finishResolve = (result: PublishedPairingPrekey) => {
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
    const finishReject = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        probeSocket.close();
      } catch {
        // Ignore close errors.
      }
      reject(new Error(message));
    };
    const timer = window.setTimeout(
      () =>
        finishReject(
          'Connessione non riuscita durante la preparazione del codice.',
        ),
      PROBE_TIMEOUT_MS,
    );
    probeSocket.onmessage = ({ data }) => {
      try {
        const frame = parseRelayFrame(String(data));
        if (frame.tipo === 'autenticazione-richiesta') {
          if (settled || probeSocket.readyState !== WebSocket.OPEN) return;
          probeSocket.send(
            JSON.stringify({
              v: PROTOCOL_VERSION,
              type: 'device.pairing.publish',
              request_id: crypto.randomUUID(),
              tacitus_id: pairing.tacitusId,
              device_id: pairing.deviceId,
              bundle: pairing.prekeyBundleJson,
            }),
          );
          return;
        }
        if (frame.tipo === 'prekey-pairing-pubblicata') {
          if (
            frame.deviceId !== pairing.deviceId ||
            frame.commitment !== pairing.commitment
          ) {
            finishReject(
              'Impronta crittografica del dispositivo non corrispondente.',
            );
            return;
          }
          finishResolve({
            commitment: frame.commitment,
            expiresAt: frame.scadeIl,
          });
          return;
        }
        if (frame.tipo === 'errore') {
          finishReject(
            RELAY_ERROR_LABELS[frame.codice] ??
              'Pubblicazione del codice di collegamento non riuscita.',
          );
        }
      } catch {
        finishReject('Risposta non valida durante la preparazione del codice.');
      }
    };
    probeSocket.onerror = () => finishReject('Connessione non riuscita.');
    probeSocket.onclose = () =>
      finishReject(
        'Connessione chiusa prima della conferma del codice di collegamento.',
      );
  });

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
                v: PROTOCOL_VERSION,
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
                v: PROTOCOL_VERSION,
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
            const bundle = decryptPairingKeyBundle({
              ephKemSkB64: pairing.ephKemSkB64,
              tacitusId: pairing.tacitusId,
              deviceId: pairing.deviceId,
              keyBundleJson: frame.keyBundle,
            });
            const effectiveUpdatedAt =
              bundle.nicknameUpdatedAt ?? frame.nicknameUpdatedAt;
            const identity = await createSymmetricIdentityFromKeyBundle({
              pkcs8: bundle.identityPkcs8,
              mldsa65Seed: bundle.identityMldsa65Seed,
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

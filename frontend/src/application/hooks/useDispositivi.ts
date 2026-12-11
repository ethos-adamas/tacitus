import { useCallback } from 'react';
import {
  deviceCertificatePayload,
  deviceRevocationPayload,
} from '../../infrastructure/protocol/protocolAdapter';
import { parseCodiceAccoppiamento } from '../../infrastructure/devices/pairingUri';
import {
  fromBase64Url,
  toBase64Url,
} from '../../infrastructure/encoding/base64Url';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import {
  canExportIdentityKey,
  sign,
  unsealIdentityPkcs8,
} from '../../infrastructure/identity/identityProvider';
import {
  isPasskeySupported,
  registerSyncedPasskey,
} from '../../infrastructure/identity/passkeyProvider';
import { encryptPairingKeyBundle } from '../../infrastructure/security/deviceSyncCrypto';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import { avvisoMostrato, erroreMostrato } from '../store/feedbackSlice';
import { sincronizzazioneManualeRichiesta } from '../store/eventi';
import { useDispatch, useSelector, useStore } from '../store/hooks';
import { selectDispositiviView } from '../store/selectors';

export const useDispositivi = () => {
  const dispatch = useDispatch();
  const store = useStore();
  const dispositiviState = useSelector(selectDispositiviView);

  const aggiornaDispositivi = useCallback(() => {
    try {
      leggiRelay().elencaDispositivi?.();
    } catch {
      dispatch(erroreMostrato('Connessione non disponibile.'));
    }
  }, [dispatch]);

  const registraPasskey = useCallback(async () => {
    const identita = leggiIdentitaLocale();
    const registration = await registerSyncedPasskey(
      identita.tacitusId,
      identita.nickname,
    );
    leggiRelay().registraPasskey?.({
      credentialId: registration.credentialId,
      publicKey: toBase64Url(registration.publicKey),
      rpId: registration.rpId,
    });
    dispatch(avvisoMostrato('Chiave di accesso registrata.'));
  }, [dispatch]);

  const autorizzaDispositivoDaCodice = useCallback(
    async (codice: string) => {
      const identita = leggiIdentitaLocale();
      const parsed = parseCodiceAccoppiamento(codice);
      const devicePubKey = fromBase64Url(parsed.devicePublicKey);
      const existing = store
        .getState()
        .dispositivi.dispositivi.find(d => d.deviceId === parsed.deviceId);
      const epoch = (existing?.epoch ?? 0) + 1;
      const payload = deviceCertificatePayload(
        identita.tacitusId,
        parsed.deviceId,
        devicePubKey,
        parsed.label,
        BigInt(epoch),
      );
      const currentIdentityState = store.getState().identitaLocale;
      const nicknameUpdatedAt =
        currentIdentityState.stato === 'pronta'
          ? currentIdentityState.nicknameUpdatedAt
          : undefined;
      let keyBundle: string | undefined;
      if ('v' in parsed && parsed.v === 2) {
        const pkcs8 = await unsealIdentityPkcs8(identita);
        try {
          keyBundle = await encryptPairingKeyBundle({
            tacitusId: identita.tacitusId,
            identityNickname: identita.identityNickname ?? identita.nickname,
            nickname: identita.nickname,
            ...(nicknameUpdatedAt !== undefined ? { nicknameUpdatedAt } : {}),
            identityPkcs8: pkcs8,
            deviceId: parsed.deviceId,
            peerEphPublicKeyB64: parsed.ephPublicKey,
          });
        } finally {
          pkcs8.fill(0);
        }
      }
      const signature = await sign(identita, payload);
      leggiRelay().autorizzaDispositivo?.({
        deviceId: parsed.deviceId,
        label: parsed.label,
        devicePublicKey: parsed.devicePublicKey,
        epoch,
        authKind: 'direct',
        signature: toBase64Url(signature),
        ...(keyBundle ? { keyBundle } : {}),
      });
      dispatch(avvisoMostrato(`Dispositivo “${parsed.label}” aggiunto.`));
    },
    [dispatch, store],
  );

  const revocaDispositivo = useCallback(
    async (targetDeviceId: string) => {
      const identita = leggiIdentitaLocale();
      const existing = store
        .getState()
        .dispositivi.dispositivi.find(d => d.deviceId === targetDeviceId);
      const epoch = (existing?.epoch ?? 1) + 1;
      const payload = deviceRevocationPayload(
        identita.tacitusId,
        targetDeviceId,
        BigInt(epoch),
      );
      const signature = await sign(identita, payload);
      leggiRelay().revocaDispositivo?.({
        targetDeviceId,
        epoch,
        authKind: 'direct',
        signature: toBase64Url(signature),
      });
      dispatch(avvisoMostrato('Dispositivo rimosso.'));
    },
    [dispatch, store],
  );

  const sincronizzaOra = useCallback(() => {
    dispatch(sincronizzazioneManualeRichiesta());
  }, [dispatch]);

  const canPairDevices = (() => {
    try {
      return canExportIdentityKey(leggiIdentitaLocale());
    } catch {
      return false;
    }
  })();

  return {
    aggiornaDispositivi,
    autorizzaDispositivoDaCodice,
    canPairDevices,
    dispositivi: dispositiviState.dispositivi,
    deviceIdLocale: dispositiviState.deviceIdLocale,
    passkey: dispositiviState.passkey,
    passkeySupportata: isPasskeySupported(),
    registraPasskey,
    revocaDispositivo,
    revoche: dispositiviState.revoche,
    sincronizzaOra,
    ultimoSyncIl: dispositiviState.ultimoSyncIl,
  };
};

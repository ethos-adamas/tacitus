import { useCallback } from 'react';
import type { PayloadAccoppiamentoDispositivo } from '../../domain/sincronizzazioneDispositivi';
import {
  deviceCertificatePayload,
  deviceRevocationPayload,
} from '../../infrastructure/protocol/protocolAdapter';
import {
  calcolaCommitmentPairingHex,
  parseBundlePrekeyPairing,
  parseCodiceAccoppiamento,
} from '../../infrastructure/devices/pairingUri';
import {
  fromBase64Url,
  toBase64Url,
} from '../../infrastructure/encoding/base64Url';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import {
  canExportIdentityKey,
  sign,
  unsealIdentityMaterial,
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
    async (codice: string | PayloadAccoppiamentoDispositivo) => {
      const identita = leggiIdentitaLocale();
      const parsed =
        typeof codice === 'string' ? parseCodiceAccoppiamento(codice) : codice;
      if (parsed.tacitusId !== identita.tacitusId) {
        throw new Error(
          'Il codice di collegamento appartiene a un’altra identità.',
        );
      }
      const relay = leggiRelay();
      if (!relay.recuperaPrekeyPairing) {
        throw new Error('Connessione non disponibile.');
      }
      const fetched = await relay.recuperaPrekeyPairing(parsed.deviceId);
      const computedCommitment = await calcolaCommitmentPairingHex(
        fetched.bundle,
      );
      if (
        fetched.deviceId !== parsed.deviceId ||
        fetched.commitment !== parsed.commitment ||
        computedCommitment !== parsed.commitment
      ) {
        throw new Error(
          'Verifica del codice di collegamento fallita: impronta non corrispondente.',
        );
      }
      const prekeyBundle = parseBundlePrekeyPairing(fetched.bundle);
      if (
        prekeyBundle.tacitusId !== identita.tacitusId ||
        prekeyBundle.deviceId !== parsed.deviceId ||
        prekeyBundle.label !== parsed.label
      ) {
        throw new Error(
          'Verifica del codice di collegamento fallita: dati non corrispondenti.',
        );
      }
      const devicePubKey = fromBase64Url(prekeyBundle.devicePublicKey);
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
      const { p256Pkcs8, mldsa65Seed } = await unsealIdentityMaterial(identita);
      let keyBundle: string;
      try {
        keyBundle = encryptPairingKeyBundle({
          tacitusId: identita.tacitusId,
          identityNickname: identita.identityNickname ?? identita.nickname,
          nickname: identita.nickname,
          ...(nicknameUpdatedAt !== undefined ? { nicknameUpdatedAt } : {}),
          identityPkcs8: p256Pkcs8,
          identityMldsa65Seed: mldsa65Seed,
          deviceId: parsed.deviceId,
          peerEphKemEkB64: prekeyBundle.ephKemEk,
        });
      } finally {
        p256Pkcs8.fill(0);
        mldsa65Seed.fill(0);
      }
      const signature = await sign(identita, payload);
      relay.autorizzaDispositivo?.({
        deviceId: parsed.deviceId,
        label: parsed.label,
        devicePublicKey: prekeyBundle.devicePublicKey,
        epoch,
        authKind: 'direct',
        signature: toBase64Url(signature),
        keyBundle,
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

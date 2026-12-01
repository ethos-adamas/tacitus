import { useCallback } from 'react';
import {
  deviceCertificatePayload,
  deviceRevocationPayload,
  generateDeviceId,
} from '../../generated/tacitus_protocol';
import {
  creaCodiceAccoppiamento,
  parseCodiceAccoppiamento,
} from '../../domain/sincronizzazioneDispositivi';
import {
  fromBase64Url,
  toBase64Url,
} from '../../infrastructure/encoding/base64Url';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { sign } from '../../infrastructure/identity/identityProvider';
import {
  isPasskeySupported,
  registerSyncedPasskey,
  signPayloadWithPasskey,
} from '../../infrastructure/identity/passkeyProvider';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import { avvisoMostrato, erroreMostrato } from '../store/feedbackSlice';
import { sincronizzazioneManualeRichiesta } from '../store/eventi';
import { useDispatch, useSelector, useStore } from '../store/hooks';

export const useDispositivi = () => {
  const dispatch = useDispatch();
  const store = useStore();
  const dispositiviState = useSelector(state => state.dispositivi);

  const aggiornaDispositivi = useCallback(() => {
    try {
      leggiRelay().elencaDispositivi?.();
    } catch {
      dispatch(erroreMostrato('Connessione al server non disponibile.'));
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
    dispatch(
      avvisoMostrato(
        'Passkey sincronizzata registrata per l’autorizzazione multi-device.',
      ),
    );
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
      const passkey = store.getState().dispositivi.passkey;
      if (passkey) {
        const assertion = await signPayloadWithPasskey(
          passkey.credentialId,
          payload,
        );
        leggiRelay().autorizzaDispositivo?.({
          deviceId: parsed.deviceId,
          label: parsed.label,
          devicePublicKey: parsed.devicePublicKey,
          epoch,
          authKind: 'webauthn',
          signature: toBase64Url(assertion.signature),
          authenticatorData: toBase64Url(assertion.authenticatorData),
          clientDataJson: toBase64Url(assertion.clientDataJson),
        });
      } else {
        if (identita.provider === 'linked-device') {
          throw new Error(
            'Registra una Passkey sincronizzata (oppure usa il dispositivo principale) per autorizzare o revocare dispositivi da questo device.',
          );
        }
        const signature = await sign(identita, payload);
        leggiRelay().autorizzaDispositivo?.({
          deviceId: parsed.deviceId,
          label: parsed.label,
          devicePublicKey: parsed.devicePublicKey,
          epoch,
          authKind: 'direct',
          signature: toBase64Url(signature),
        });
      }
      dispatch(
        avvisoMostrato(
          `Dispositivo “${parsed.label}” autorizzato sul tuo Tacitus ID.`,
        ),
      );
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
      const passkey = store.getState().dispositivi.passkey;
      if (passkey) {
        const assertion = await signPayloadWithPasskey(
          passkey.credentialId,
          payload,
        );
        leggiRelay().revocaDispositivo?.({
          targetDeviceId,
          epoch,
          authKind: 'webauthn',
          signature: toBase64Url(assertion.signature),
          authenticatorData: toBase64Url(assertion.authenticatorData),
          clientDataJson: toBase64Url(assertion.clientDataJson),
        });
      } else {
        if (identita.provider === 'linked-device') {
          throw new Error(
            'Registra una Passkey sincronizzata (oppure usa il dispositivo principale) per autorizzare o revocare dispositivi da questo device.',
          );
        }
        const signature = await sign(identita, payload);
        leggiRelay().revocaDispositivo?.({
          targetDeviceId,
          epoch,
          authKind: 'direct',
          signature: toBase64Url(signature),
        });
      }
      dispatch(avvisoMostrato('Dispositivo revocato e disconnesso.'));
    },
    [dispatch, store],
  );

  const generaCodiceAccoppiamentoLocale = useCallback(async (label: string) => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    );
    const pubKey = new Uint8Array(
      await crypto.subtle.exportKey('raw', pair.publicKey),
    );
    const deviceId = generateDeviceId();
    return creaCodiceAccoppiamento({
      version: 1,
      deviceId,
      devicePublicKey: toBase64Url(pubKey),
      label: label.trim() || 'Nuovo dispositivo',
    });
  }, []);

  const sincronizzaOra = useCallback(() => {
    dispatch(sincronizzazioneManualeRichiesta());
  }, [dispatch]);

  return {
    aggiornaDispositivi,
    autorizzaDispositivoDaCodice,
    dispositivi: dispositiviState.dispositivi,
    deviceIdLocale: dispositiviState.deviceIdLocale,
    generaCodiceAccoppiamentoLocale,
    passkey: dispositiviState.passkey,
    passkeySupportata: isPasskeySupported(),
    registraPasskey,
    revocaDispositivo,
    revoche: dispositiviState.revoche,
    sincronizzaOra,
    ultimoSyncIl: dispositiviState.ultimoSyncIl,
  };
};

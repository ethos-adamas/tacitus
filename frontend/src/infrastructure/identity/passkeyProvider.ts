import type { TacitusId } from '../../domain/tacitusId';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';

export type PasskeyRegistrazione = Readonly<{
  credentialId: string;
  publicKey: Uint8Array;
  rpId: string;
}>;

export type WebAuthnPasskeyFirma = Readonly<{
  signature: Uint8Array;
  authenticatorData: Uint8Array;
  clientDataJson: Uint8Array;
}>;

const P256_SPKI_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
  0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);

export const isPasskeySupported = (): boolean =>
  typeof window !== 'undefined' &&
  typeof PublicKeyCredential !== 'undefined' &&
  typeof navigator !== 'undefined' &&
  typeof navigator.credentials?.create === 'function' &&
  typeof navigator.credentials?.get === 'function';

export const extractRawP256FromSpki = (spki: ArrayBuffer): Uint8Array => {
  const bytes = new Uint8Array(spki);
  if (bytes.length === 65 && bytes[0] === 0x04) {
    return bytes;
  }
  if (
    bytes.length === P256_SPKI_PREFIX.length + 65 &&
    P256_SPKI_PREFIX.every((value, idx) => bytes[idx] === value) &&
    bytes[P256_SPKI_PREFIX.length] === 0x04
  ) {
    return bytes.slice(P256_SPKI_PREFIX.length);
  }
  throw new Error('La chiave di accesso scelta non è compatibile.');
};

export const registerSyncedPasskey = async (
  tacitusId: TacitusId,
  nickname: string,
): Promise<PasskeyRegistrazione> => {
  if (!isPasskeySupported()) {
    throw new Error(
      'Le chiavi di accesso rapide non sono supportate su questo browser.',
    );
  }
  const rpId = window.location.hostname || 'localhost';
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const userId = new TextEncoder().encode(tacitusId);

  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: {
        name: 'Tacitus',
        id: rpId,
      },
      user: {
        id: userId,
        name: nickname,
        displayName: nickname,
      },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'required',
      },
      attestation: 'none',
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;

  if (!credential) {
    throw new Error('Registrazione della chiave di accesso annullata.');
  }
  const response = credential.response as AuthenticatorAttestationResponse;
  if (typeof response.getPublicKey !== 'function') {
    throw new Error(
      'Questo browser non fornisce i dati della chiave di accesso.',
    );
  }
  const spki = response.getPublicKey();
  if (!spki) {
    throw new Error('Chiave di accesso non disponibile.');
  }
  return {
    credentialId: toBase64Url(new Uint8Array(credential.rawId)),
    publicKey: extractRawP256FromSpki(spki),
    rpId,
  };
};

export const signPayloadWithPasskey = async (
  credentialId: string,
  payload: Uint8Array,
): Promise<WebAuthnPasskeyFirma> => {
  if (!isPasskeySupported()) {
    throw new Error(
      'Le chiavi di accesso rapide non sono supportate su questo browser.',
    );
  }
  const challenge = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new Uint8Array(payload)),
  );
  const rawCredentialId = new Uint8Array(fromBase64Url(credentialId));
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge,
      allowCredentials: [{ type: 'public-key', id: rawCredentialId }],
      userVerification: 'required',
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;

  if (!assertion) {
    throw new Error('Autorizzazione con chiave di accesso annullata.');
  }
  const response = assertion.response as AuthenticatorAssertionResponse;
  return {
    signature: new Uint8Array(response.signature),
    authenticatorData: new Uint8Array(response.authenticatorData),
    clientDataJson: new Uint8Array(response.clientDataJSON),
  };
};

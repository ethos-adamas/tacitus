import type { TacitusId } from '../../domain/tacitusId';

export type SealedIdentityKey = {
  iv: Uint8Array;
  ciphertext: Uint8Array;
};

export type BrowserIdentity = {
  provider: 'browser';
  nickname: string;
  identityNickname?: string;
  nicknameUpdatedAt?: number;
  tacitusId: TacitusId;
  deviceId?: string;
  label?: string;
  publicKey: Uint8Array;
  privateKey: CryptoKey;
  storageKey: CryptoKey;
  sealedIdentityKey?: SealedIdentityKey;
};

export type PendingDevicePairing = {
  tacitusId: TacitusId;
  deviceId: string;
  label: string;
  devicePublicKey: Uint8Array;
  devicePrivateKey: CryptoKey;
  deviceMldsa65SeedB64: string;
  ephKemEkB64: string;
  ephKemSkB64: string;
  prekeyBundleJson: string;
  commitment: string;
};

export type LocalIdentity = BrowserIdentity;

import initWasm, {
  DeviceAuthProof,
  GroupReceiverKey,
  GroupSenderKey,
  IdentityDocument,
  PeerSession,
  authenticationPayload,
  composeHybridPublicKeyB64,
  composeHybridSignatureB64,
  decapsulateHybridKemB64,
  deviceAuthPayload,
  deviceCertificatePayload,
  deviceRevocationPayload,
  encapsulateHybridKemJson,
  encodeWebP,
  formatGroupId,
  generateDeviceId,
  generateGroupId,
  generateHybridKemKeypairJson,
  generateHybridKeypairJson,
  generateMldsa65SeedB64,
  groupDissolvePayload,
  groupMemberPayload,
  groupRevokePayload,
  initSync,
  nicknameUpdatePayload,
  normalizeGroupName,
  normalizeNickname,
  parseGroupId as parseProtocolGroupId,
  pqOpenPairingBundle,
  pqSealPairingBundle,
  readJpegExifOrientation as wasmReadJpegExifOrientation,
  reconnectReceiptPayload,
  signMldsa65WithSeedB64,
  solveContactRequestPow,
  stripImageMetadata as wasmStripImageMetadata,
  validateHybridPublicKey,
  verifyContactRequestPow,
  verifyDeviceCertificate,
  verifyDeviceRevocation,
  verifyGroupDissolve,
  verifyGroupMember,
  verifyGroupRevoke,
  verifyHybridSignature,
  verifyHybridSignatureB64,
  verifyNicknameUpdate,
  verifyReconnectReceipt,
  type InitInput,
  type InitOutput,
  type SyncInitInput,
} from '../../generated/tacitus_protocol';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';

export const CRYPTO_SUITE_V5 = 0x05;
export const P256_PUBLIC_KEY_BYTES = 65;
export const P256_SIGNATURE_BYTES = 64;
export const MLDSA65_SEED_BYTES = 32;
export const MLDSA65_VERIFYING_KEY_BYTES = 1_952;
export const MLDSA65_SIGNATURE_BYTES = 3_309;
export const HYBRID_PUBLIC_KEY_BYTES = 2_018;
export const HYBRID_SIGNATURE_BYTES = 3_374;
export const HYBRID_KEM_EK_BYTES = 1_217;
export const HYBRID_KEM_CT_BYTES = 1_121;
export const HYBRID_KEM_SK_BYTES = 96;
export const HYBRID_SHARED_SECRET_BYTES = 32;

export const isHybridPublicKeyBytes = (bytes: Uint8Array): boolean =>
  bytes.length === HYBRID_PUBLIC_KEY_BYTES && bytes[0] === CRYPTO_SUITE_V5;

export interface HybridSigningKeypairB64 {
  readonly publicKeyB64: string;
  readonly p256SecretB64: string;
  readonly mldsa65SeedB64: string;
}

export interface HybridKemKeypairB64 {
  readonly ekB64: string;
  readonly skB64: string;
}

export interface HybridKemEncapsulationB64 {
  readonly ctB64: string;
  readonly ssB64: string;
}

export {
  DeviceAuthProof,
  GroupReceiverKey,
  GroupSenderKey,
  PeerSession,
  authenticationPayload,
  composeHybridPublicKeyB64,
  composeHybridSignatureB64,
  decapsulateHybridKemB64,
  deviceAuthPayload,
  deviceCertificatePayload,
  deviceRevocationPayload,
  encapsulateHybridKemJson,
  encodeWebP,
  formatGroupId,
  generateDeviceId,
  generateGroupId,
  generateHybridKemKeypairJson,
  generateHybridKeypairJson,
  generateMldsa65SeedB64,
  groupDissolvePayload,
  groupMemberPayload,
  groupRevokePayload,
  nicknameUpdatePayload,
  normalizeGroupName,
  normalizeNickname,
  parseProtocolGroupId,
  pqOpenPairingBundle,
  pqSealPairingBundle,
  reconnectReceiptPayload,
  signMldsa65WithSeedB64,
  solveContactRequestPow,
  validateHybridPublicKey,
  verifyContactRequestPow,
  verifyDeviceCertificate,
  verifyDeviceRevocation,
  verifyHybridSignature,
  verifyHybridSignatureB64,
  verifyNicknameUpdate,
};

export type { IdentityDocument, InitInput, InitOutput, SyncInitInput };

export const generateHybridKeypair = (): HybridSigningKeypairB64 =>
  JSON.parse(generateHybridKeypairJson()) as HybridSigningKeypairB64;

export const generateHybridKemKeypair = (): HybridKemKeypairB64 =>
  JSON.parse(generateHybridKemKeypairJson()) as HybridKemKeypairB64;

export const encapsulateHybridKem = (
  peerEkB64: string,
  contextB64: string,
): HybridKemEncapsulationB64 =>
  JSON.parse(
    encapsulateHybridKemJson(peerEkB64, contextB64),
  ) as HybridKemEncapsulationB64;

export const initProtocol = (
  moduleOrPath?:
    | { module_or_path: InitInput | Promise<InitInput> }
    | InitInput
    | Promise<InitInput>,
): Promise<InitOutput> => initWasm(moduleOrPath);

export const initProtocolSync = (
  module: { module: SyncInitInput } | SyncInitInput,
): InitOutput => initSync(module);

export const stripImageMetadata = (bytes: Uint8Array): Uint8Array =>
  wasmStripImageMetadata(bytes);

export const readJpegExifOrientation = (bytes: Uint8Array): number =>
  wasmReadJpegExifOrientation(bytes);

/**
 * Allocates an owned WASM IdentityDocument for APIs that take ownership (e.g. PeerSession).
 * Callers that only need identity derivation or signature verification should use the
 * RAII helpers below so WASM memory is always freed automatically.
 */
export const createOwnedIdentityDocument = (
  nickname: string,
  publicKey: Uint8Array,
): IdentityDocument => new IdentityDocument(nickname, publicKey);

export const deriveIdentitySummary = (
  nickname: string,
  publicKey: Uint8Array,
): { nickname: string; tacitusId: TacitusId } => {
  const doc = new IdentityDocument(nickname, publicKey);
  try {
    return {
      nickname: doc.nickname,
      tacitusId: parseTacitusId(doc.id),
    };
  } finally {
    doc.free();
  }
};

export type GroupCreatorVerifier = Readonly<{
  verifyMember: (
    groupId: string,
    memberId: string,
    epoch: number | bigint,
    groupName: string,
    signature: Uint8Array,
  ) => void;
  verifyRevoke: (
    groupId: string,
    revokedMemberId: string,
    epoch: number | bigint,
    signature: Uint8Array,
  ) => void;
  verifyDissolve: (groupId: string, signature: Uint8Array) => void;
}>;

export const withVerifiedCreatorIdentity = <T>(
  creatorId: TacitusId,
  creatorNickname: string,
  creatorPublicKey: Uint8Array,
  run: (verifier: GroupCreatorVerifier) => T,
): T | undefined => {
  let doc: IdentityDocument | undefined;
  try {
    doc = new IdentityDocument(creatorNickname, creatorPublicKey);
    if (parseTacitusId(doc.id) !== creatorId) return undefined;
    const verifiedDoc = doc;
    return run({
      verifyMember: (groupId, memberId, epoch, groupName, signature) => {
        verifyGroupMember(
          groupId,
          verifiedDoc,
          memberId,
          typeof epoch === 'bigint' ? epoch : BigInt(epoch),
          groupName,
          signature,
        );
      },
      verifyRevoke: (groupId, revokedMemberId, epoch, signature) => {
        verifyGroupRevoke(
          groupId,
          verifiedDoc,
          revokedMemberId,
          typeof epoch === 'bigint' ? epoch : BigInt(epoch),
          signature,
        );
      },
      verifyDissolve: (groupId, signature) => {
        verifyGroupDissolve(groupId, verifiedDoc, signature);
      },
    });
  } catch {
    return undefined;
  } finally {
    doc?.free();
  }
};

export const verifyGroupMemberCertificate = (params: {
  groupId: string;
  creatorId: TacitusId;
  creatorNickname: string;
  creatorPublicKey: Uint8Array;
  memberId: string;
  epoch: number | bigint;
  groupName: string;
  signature: Uint8Array;
}): boolean =>
  withVerifiedCreatorIdentity(
    params.creatorId,
    params.creatorNickname,
    params.creatorPublicKey,
    verifier => {
      verifier.verifyMember(
        params.groupId,
        params.memberId,
        params.epoch,
        params.groupName,
        params.signature,
      );
      return true;
    },
  ) === true;

export const verifyGroupRevocationCertificate = (params: {
  groupId: string;
  creatorId: TacitusId;
  creatorNickname: string;
  creatorPublicKey: Uint8Array;
  revokedMemberId: string;
  epoch: number | bigint;
  signature: Uint8Array;
}): boolean =>
  withVerifiedCreatorIdentity(
    params.creatorId,
    params.creatorNickname,
    params.creatorPublicKey,
    verifier => {
      verifier.verifyRevoke(
        params.groupId,
        params.revokedMemberId,
        params.epoch,
        params.signature,
      );
      return true;
    },
  ) === true;

export const verifyGroupDissolveCertificate = (params: {
  groupId: string;
  creatorId: TacitusId;
  creatorNickname: string;
  creatorPublicKey: Uint8Array;
  signature: Uint8Array;
}): boolean =>
  withVerifiedCreatorIdentity(
    params.creatorId,
    params.creatorNickname,
    params.creatorPublicKey,
    verifier => {
      verifier.verifyDissolve(params.groupId, params.signature);
      return true;
    },
  ) === true;

export const verifyReconnectReceiptSignature = (params: {
  beneficiaryId: TacitusId;
  signerId: TacitusId;
  signerNickname: string;
  signerPublicKey: Uint8Array;
  signature: Uint8Array;
}): { nickname: string } => {
  const signer = new IdentityDocument(
    params.signerNickname,
    params.signerPublicKey,
  );
  try {
    if (parseTacitusId(signer.id) !== params.signerId) {
      throw new Error('Ricevuta di riconnessione non valida.');
    }
    verifyReconnectReceipt(params.beneficiaryId, signer, params.signature);
    return { nickname: signer.nickname };
  } finally {
    signer.free();
  }
};

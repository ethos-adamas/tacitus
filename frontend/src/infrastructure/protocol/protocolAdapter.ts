import initWasm, {
  GroupReceiverKey,
  GroupSenderKey,
  IdentityDocument,
  PeerSession,
  authenticationPayload,
  deviceAuthPayload,
  deviceCertificatePayload,
  deviceRevocationPayload,
  encodeWebP,
  formatGroupId,
  generateDeviceId,
  generateGroupId,
  groupDissolvePayload,
  groupMemberPayload,
  groupRevokePayload,
  initSync,
  nicknameUpdatePayload,
  normalizeGroupName,
  normalizeNickname,
  parseGroupId as parseProtocolGroupId,
  readJpegExifOrientation as wasmReadJpegExifOrientation,
  reconnectReceiptPayload,
  solveContactRequestPow,
  stripImageMetadata as wasmStripImageMetadata,
  verifyContactRequestPow,
  verifyDeviceCertificate,
  verifyDeviceRevocation,
  verifyGroupDissolve,
  verifyGroupMember,
  verifyGroupRevoke,
  verifyNicknameUpdate,
  verifyReconnectReceipt,
  type InitInput,
  type InitOutput,
  type SyncInitInput,
} from '../../generated/tacitus_protocol';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';

export {
  GroupReceiverKey,
  GroupSenderKey,
  PeerSession,
  authenticationPayload,
  deviceAuthPayload,
  deviceCertificatePayload,
  deviceRevocationPayload,
  encodeWebP,
  formatGroupId,
  generateDeviceId,
  generateGroupId,
  groupDissolvePayload,
  groupMemberPayload,
  groupRevokePayload,
  nicknameUpdatePayload,
  normalizeGroupName,
  normalizeNickname,
  parseProtocolGroupId,
  reconnectReceiptPayload,
  solveContactRequestPow,
  verifyContactRequestPow,
  verifyDeviceCertificate,
  verifyDeviceRevocation,
  verifyNicknameUpdate,
};

export type { IdentityDocument, InitInput, InitOutput, SyncInitInput };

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

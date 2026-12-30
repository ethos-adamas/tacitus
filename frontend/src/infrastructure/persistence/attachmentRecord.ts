import { parseGroupId, type GroupId } from '../../domain/gruppi';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import {
  parseAttachmentManifest,
  type AttachmentManifest,
} from '../messaging/attachmentManifest';
import { invalidData, record, string } from './snapshotCodec';
export type AttachmentTarget =
  | { scope: 'contatto'; scopeId: TacitusId }
  | { scope: 'gruppo'; scopeId: GroupId };

export type AttachmentCheckpoint = AttachmentTarget & {
  fromId: TacitusId;
  nickname: string;
  created: number;
  expires: number;
  upload: boolean;
  accepted: boolean;
  next: number;
  manifest: AttachmentManifest;
  stored?: boolean;
  announced?: boolean;
  replica?: true;
  groupAudience?: string;
};

export const checkpointPrefix = 'transfer:';
const positiveTime = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : invalidData();

export const parseCheckpoint = (
  raw: unknown,
  key: string,
): AttachmentCheckpoint => {
  const item = record(raw);
  const target: AttachmentTarget =
    item.scope === 'contatto'
      ? { scope: item.scope, scopeId: parseTacitusId(string(item.scopeId)) }
      : item.scope === 'gruppo'
        ? { scope: item.scope, scopeId: parseGroupId(string(item.scopeId)) }
        : invalidData();
  const manifest = parseAttachmentManifest(item.manifest);
  if (
    key !== checkpointPrefix + manifest.id ||
    typeof item.accepted !== 'boolean' ||
    typeof item.upload !== 'boolean' ||
    typeof item.next !== 'number' ||
    !Number.isSafeInteger(item.next) ||
    item.next < 0 ||
    item.next > manifest.blocks.length
  )
    return invalidData();
  return {
    ...target,
    manifest,
    fromId: parseTacitusId(string(item.fromId)),
    nickname: string(item.nickname),
    created: positiveTime(item.created),
    expires: positiveTime(item.expires),
    upload: item.upload,
    accepted: item.accepted,
    next: item.next,
    ...(item.stored === true ? { stored: true } : {}),
    ...(item.announced === true ? { announced: true } : {}),
    ...(item.replica === true && !item.upload ? { replica: true } : {}),
    ...(item.groupAudience !== undefined
      ? { groupAudience: string(item.groupAudience) }
      : {}),
  };
};

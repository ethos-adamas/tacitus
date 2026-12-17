const ID_EBML = 0x1a45dfa3;
const ID_SEGMENT = 0x18538067;
const ID_SEEK_HEAD = 0x114d9b74;
const ID_INFO = 0x1549a966;
const ID_TRACKS = 0x1654ae6b;
const ID_CHAPTERS = 0x1043a770;
const ID_CLUSTER = 0x1f43b675;
const ID_CUES = 0x1c53bb6b;
const ID_ATTACHMENTS = 0x1941a469;
const ID_TAGS = 0x1254c367;

const ID_TIMESTAMP_SCALE = 0x2ad7b1;
const ID_DURATION = 0x4489;
const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_NUMBER = 0xd7;
const ID_TRACK_TYPE = 0x83;
const ID_SIMPLE_BLOCK = 0xa3;

const TRACK_TYPE_VIDEO = 1;
const TRACK_TYPE_AUDIO = 2;
const DEFAULT_TIMESTAMP_SCALE_NS = 1_000_000;
const SIMPLE_BLOCK_KEYFRAME_FLAG = 0x80;

const LEVEL1_ELEMENT_IDS: ReadonlySet<number> = new Set([
  ID_CLUSTER,
  ID_SEEK_HEAD,
  ID_INFO,
  ID_TRACKS,
  ID_CUES,
  ID_ATTACHMENTS,
  ID_CHAPTERS,
  ID_TAGS,
]);

type ElementIdResult = {
  id: number;
  length: number;
};

type VintResult = {
  value: number;
  length: number;
  unknownSize: boolean;
};

type ElementHeader = {
  id: number;
  dataStart: number;
  dataEnd: number;
  unknownSize: boolean;
};

type DurationPatch = {
  offset: number;
  length: 4 | 8;
};

const readElementId = (
  bytes: Uint8Array,
  offset: number,
  limit: number,
): ElementIdResult | undefined => {
  if (offset >= limit) return undefined;
  const first = bytes[offset];
  if ((first & 0xf0) === 0) return undefined;

  if ((first & 0x80) !== 0) {
    if (first === 0xff) return undefined;
    return { id: first, length: 1 };
  }
  if ((first & 0x40) !== 0) {
    if (offset + 2 > limit) return undefined;
    const id = (first << 8) | bytes[offset + 1];
    if (id === 0x7fff) return undefined;
    return { id, length: 2 };
  }
  if ((first & 0x20) !== 0) {
    if (offset + 3 > limit) return undefined;
    const id = (first << 16) | (bytes[offset + 1] << 8) | bytes[offset + 2];
    if (id === 0x3fffff) return undefined;
    return { id, length: 3 };
  }
  if (offset + 4 > limit) return undefined;
  const id =
    ((first << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0;
  if (id === 0x1fffffff) return undefined;
  return { id, length: 4 };
};

const readVint = (
  bytes: Uint8Array,
  offset: number,
  limit: number,
): VintResult | undefined => {
  if (offset >= limit) return undefined;
  const first = bytes[offset];
  if (first === 0) return undefined;

  let mask = 0x80;
  let length = 1;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8 || offset + length > limit) return undefined;

  const dataMask = mask - 1;
  let value = first & dataMask;
  let allOnes = value === dataMask;

  for (let i = 1; i < length; i += 1) {
    const byte = bytes[offset + i];
    if (byte !== 0xff) {
      allOnes = false;
    }
    value = value * 256 + byte;
  }

  if (allOnes) {
    return { value: 0, length, unknownSize: true };
  }
  if (!Number.isSafeInteger(value)) {
    return undefined;
  }
  return { value, length, unknownSize: false };
};

const readElementHeader = (
  bytes: Uint8Array,
  offset: number,
  limit: number,
): ElementHeader | undefined => {
  const idResult = readElementId(bytes, offset, limit);
  if (!idResult) return undefined;
  const sizeResult = readVint(bytes, offset + idResult.length, limit);
  if (!sizeResult) return undefined;

  const dataStart = offset + idResult.length + sizeResult.length;
  if (sizeResult.unknownSize) {
    return {
      id: idResult.id,
      dataStart,
      dataEnd: limit,
      unknownSize: true,
    };
  }

  const dataEnd = dataStart + sizeResult.value;
  if (dataEnd > limit) return undefined;
  return {
    id: idResult.id,
    dataStart,
    dataEnd,
    unknownSize: false,
  };
};

const readUint = (
  bytes: Uint8Array,
  start: number,
  end: number,
): number | undefined => {
  const length = end - start;
  if (length < 0 || length > 8 || end > bytes.length) return undefined;
  let value = 0;
  for (let i = start; i < end; i += 1) {
    value = value * 256 + bytes[i];
  }
  return Number.isSafeInteger(value) ? value : undefined;
};

const isAllZero = (
  bytes: Uint8Array,
  start: number,
  length: 4 | 8,
): boolean => {
  for (let i = 0; i < length; i += 1) {
    if (bytes[start + i] !== 0) return false;
  }
  return true;
};

const isBoundaryId = (id: number): boolean =>
  LEVEL1_ELEMENT_IDS.has(id) || id === ID_EBML || id === ID_SEGMENT;

export const repairWebmAudioContainer = (
  bytes: Uint8Array,
  durationMs?: number,
): Uint8Array => {
  if (
    bytes.length < 4 ||
    bytes[0] !== 0x1a ||
    bytes[1] !== 0x45 ||
    bytes[2] !== 0xdf ||
    bytes[3] !== 0xa3
  ) {
    return bytes;
  }

  const limit = bytes.length;
  const ebmlHeader = readElementHeader(bytes, 0, limit);
  if (!ebmlHeader || ebmlHeader.id !== ID_EBML || ebmlHeader.unknownSize) {
    return bytes;
  }

  let output: Uint8Array | undefined;
  const ensureWritable = (): Uint8Array => {
    if (!output) {
      output = bytes.slice();
    }
    return output;
  };

  let offset = ebmlHeader.dataEnd;
  while (offset < limit) {
    const topElement = readElementHeader(bytes, offset, limit);
    if (!topElement) return bytes;

    if (topElement.id !== ID_SEGMENT) {
      if (topElement.unknownSize) return bytes;
      offset = topElement.dataEnd;
      continue;
    }

    const segEnd = topElement.dataEnd;
    let segOffset = topElement.dataStart;
    let timestampScale = DEFAULT_TIMESTAMP_SCALE_NS;
    let durationPatch: DurationPatch | undefined;
    const audioTrackNumbers = new Set<number>();
    const videoTrackNumbers = new Set<number>();

    while (segOffset < segEnd) {
      if (topElement.unknownSize) {
        const peekTop = readElementId(bytes, segOffset, segEnd);
        if (!peekTop) return bytes;
        if (peekTop.id === ID_EBML || peekTop.id === ID_SEGMENT) {
          break;
        }
      }

      const child = readElementHeader(bytes, segOffset, segEnd);
      if (!child) return bytes;

      if (child.id === ID_INFO) {
        let infoOffset = child.dataStart;
        const infoLimit = child.dataEnd;
        while (infoOffset < infoLimit) {
          if (child.unknownSize) {
            const peekInfo = readElementId(bytes, infoOffset, infoLimit);
            if (!peekInfo) return bytes;
            if (isBoundaryId(peekInfo.id)) break;
          }
          const infoEl = readElementHeader(bytes, infoOffset, infoLimit);
          if (!infoEl || infoEl.unknownSize) return bytes;

          if (infoEl.id === ID_TIMESTAMP_SCALE) {
            const scale = readUint(bytes, infoEl.dataStart, infoEl.dataEnd);
            if (scale === undefined) return bytes;
            if (scale > 0) {
              timestampScale = scale;
            }
          } else if (infoEl.id === ID_DURATION) {
            const durationLen = infoEl.dataEnd - infoEl.dataStart;
            if (
              (durationLen === 4 || durationLen === 8) &&
              isAllZero(bytes, infoEl.dataStart, durationLen)
            ) {
              durationPatch = {
                offset: infoEl.dataStart,
                length: durationLen,
              };
            }
          }
          infoOffset = infoEl.dataEnd;
        }
        segOffset = infoOffset;
      } else if (child.id === ID_TRACKS) {
        let tracksOffset = child.dataStart;
        const tracksLimit = child.dataEnd;
        while (tracksOffset < tracksLimit) {
          if (child.unknownSize) {
            const peekTracks = readElementId(bytes, tracksOffset, tracksLimit);
            if (!peekTracks) return bytes;
            if (isBoundaryId(peekTracks.id)) break;
          }
          const tracksEl = readElementHeader(bytes, tracksOffset, tracksLimit);
          if (!tracksEl || tracksEl.unknownSize) return bytes;

          if (tracksEl.id === ID_TRACK_ENTRY) {
            let entryOffset = tracksEl.dataStart;
            let trackNumber: number | undefined;
            let trackType: number | undefined;
            while (entryOffset < tracksEl.dataEnd) {
              const entryEl = readElementHeader(
                bytes,
                entryOffset,
                tracksEl.dataEnd,
              );
              if (!entryEl || entryEl.unknownSize) return bytes;

              if (entryEl.id === ID_TRACK_NUMBER) {
                trackNumber = readUint(
                  bytes,
                  entryEl.dataStart,
                  entryEl.dataEnd,
                );
                if (trackNumber === undefined) return bytes;
              } else if (entryEl.id === ID_TRACK_TYPE) {
                trackType = readUint(bytes, entryEl.dataStart, entryEl.dataEnd);
                if (trackType === undefined) return bytes;
              }
              entryOffset = entryEl.dataEnd;
            }

            if (trackNumber !== undefined) {
              if (trackType === TRACK_TYPE_AUDIO) {
                audioTrackNumbers.add(trackNumber);
              } else if (trackType === TRACK_TYPE_VIDEO) {
                videoTrackNumbers.add(trackNumber);
              }
            }
          }
          tracksOffset = tracksEl.dataEnd;
        }
        segOffset = tracksOffset;
      } else if (child.id === ID_CLUSTER) {
        let clusterOffset = child.dataStart;
        const clusterLimit = child.dataEnd;
        while (clusterOffset < clusterLimit) {
          if (child.unknownSize) {
            const peekCluster = readElementId(
              bytes,
              clusterOffset,
              clusterLimit,
            );
            if (!peekCluster) return bytes;
            if (isBoundaryId(peekCluster.id)) break;
          }
          const clusterEl = readElementHeader(
            bytes,
            clusterOffset,
            clusterLimit,
          );
          if (!clusterEl || clusterEl.unknownSize) return bytes;

          if (clusterEl.id === ID_SIMPLE_BLOCK) {
            const trackVint = readVint(
              bytes,
              clusterEl.dataStart,
              clusterEl.dataEnd,
            );
            if (!trackVint || trackVint.unknownSize) return bytes;

            const flagsPos = clusterEl.dataStart + trackVint.length + 2;
            if (
              flagsPos < clusterEl.dataEnd &&
              audioTrackNumbers.has(trackVint.value) &&
              !videoTrackNumbers.has(trackVint.value) &&
              (bytes[flagsPos] & SIMPLE_BLOCK_KEYFRAME_FLAG) === 0
            ) {
              const target = ensureWritable();
              target[flagsPos] |= SIMPLE_BLOCK_KEYFRAME_FLAG;
            }
          }
          clusterOffset = clusterEl.dataEnd;
        }
        segOffset = clusterOffset;
      } else {
        if (child.unknownSize) return bytes;
        segOffset = child.dataEnd;
      }
    }

    if (
      durationPatch !== undefined &&
      durationMs !== undefined &&
      Number.isFinite(durationMs) &&
      durationMs > 0 &&
      timestampScale > 0 &&
      (audioTrackNumbers.size > 0 || videoTrackNumbers.size === 0)
    ) {
      const scaledDuration = (durationMs * 1_000_000) / timestampScale;
      if (Number.isFinite(scaledDuration) && scaledDuration > 0) {
        const target = ensureWritable();
        const view = new DataView(
          target.buffer,
          target.byteOffset,
          target.byteLength,
        );
        if (durationPatch.length === 4) {
          view.setFloat32(durationPatch.offset, scaledDuration, false);
        } else {
          view.setFloat64(durationPatch.offset, scaledDuration, false);
        }
      }
    }

    offset = segOffset;
  }

  return output ?? bytes;
};

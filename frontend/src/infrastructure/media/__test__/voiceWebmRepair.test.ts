import { describe, expect, it } from 'vitest';
import { repairWebmAudioContainer } from '../voiceWebmRepair';

const UNKNOWN_SIZE_8 = new Uint8Array([
  0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
]);

const concatBytes = (...parts: readonly Uint8Array[]): Uint8Array => {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
};

const encodeId = (id: number): Uint8Array => {
  if (id <= 0xff) return new Uint8Array([id]);
  if (id <= 0xffff) return new Uint8Array([(id >> 8) & 0xff, id & 0xff]);
  if (id <= 0xffffff) {
    return new Uint8Array([(id >> 16) & 0xff, (id >> 8) & 0xff, id & 0xff]);
  }
  return new Uint8Array([
    (id >>> 24) & 0xff,
    (id >>> 16) & 0xff,
    (id >>> 8) & 0xff,
    id & 0xff,
  ]);
};

const encodeSize = (size: number): Uint8Array => {
  if (size < 0x7f) return new Uint8Array([0x80 | size]);
  if (size < 0x3fff) {
    return new Uint8Array([0x40 | ((size >> 8) & 0x3f), size & 0xff]);
  }
  return new Uint8Array([
    0x20 | ((size >> 16) & 0x1f),
    (size >> 8) & 0xff,
    size & 0xff,
  ]);
};

const ebmlElement = (id: number, payload: Uint8Array): Uint8Array =>
  concatBytes(encodeId(id), encodeSize(payload.byteLength), payload);

const ebmlUnknownSizeElement = (id: number, payload: Uint8Array): Uint8Array =>
  concatBytes(encodeId(id), UNKNOWN_SIZE_8, payload);

const encodeUint = (value: number): Uint8Array => {
  if (value === 0) return new Uint8Array([0]);
  const bytes: number[] = [];
  let remaining = value;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining = Math.floor(remaining / 256);
  }
  return new Uint8Array(bytes);
};

const encodeFloat32 = (value: number): Uint8Array => {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setFloat32(0, value, false);
  return new Uint8Array(buf);
};

const encodeFloat64 = (value: number): Uint8Array => {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, value, false);
  return new Uint8Array(buf);
};

const buildEbmlHeader = (): Uint8Array =>
  ebmlElement(
    0x1a45dfa3,
    ebmlElement(0x4282, new TextEncoder().encode('webm')),
  );

const buildTrackEntry = (trackNumber: number, trackType: number): Uint8Array =>
  ebmlElement(
    0xae,
    concatBytes(
      ebmlElement(0xd7, encodeUint(trackNumber)),
      ebmlElement(0x83, encodeUint(trackType)),
    ),
  );

const buildSimpleBlock = (
  trackNumber: number,
  timecode: number,
  flags: number,
  frameData: readonly number[],
): Uint8Array =>
  ebmlElement(
    0xa3,
    new Uint8Array([
      0x80 | trackNumber,
      (timecode >> 8) & 0xff,
      timecode & 0xff,
      flags,
      ...frameData,
    ]),
  );

describe('repairWebmAudioContainer', () => {
  it('ripara i SimpleBlock Firefox (flags 0x00 -> 0x80) e Duration 0.0 su più Cluster a dimensione sconosciuta', () => {
    // Given: un WebM audio stile Firefox con Segment/Cluster unknown-size, Duration float32 = 0.0 e SimpleBlock senza keyframe flag
    const ebml = buildEbmlHeader();
    const info = ebmlElement(
      0x1549a966,
      concatBytes(
        ebmlElement(0x2ad7b1, encodeUint(1_000_000)),
        ebmlElement(0x4489, encodeFloat32(0)),
      ),
    );
    const tracks = ebmlElement(0x1654ae6b, buildTrackEntry(1, 2));

    const cluster1Timestamp = ebmlElement(0xe7, encodeUint(0));
    const block1 = buildSimpleBlock(1, 0, 0x00, [0xfc, 0x01, 0x02]);
    const block2 = buildSimpleBlock(1, 20, 0x02, [0xfc, 0x03, 0x04]);
    const cluster1 = ebmlUnknownSizeElement(
      0x1f43b675,
      concatBytes(cluster1Timestamp, block1, block2),
    );

    const cluster2Timestamp = ebmlElement(0xe7, encodeUint(40));
    const block3 = buildSimpleBlock(1, 0, 0x00, [0xfc, 0x05, 0x06]);
    const cluster2 = ebmlUnknownSizeElement(
      0x1f43b675,
      concatBytes(cluster2Timestamp, block3),
    );
    const cues = ebmlElement(0x1c53bb6b, new Uint8Array([0x01, 0x02]));

    const input = concatBytes(
      ebml,
      ebmlUnknownSizeElement(
        0x18538067,
        concatBytes(info, tracks, cluster1, cluster2, cues),
      ),
    );
    const snapshotBefore = input.slice();

    // Calculate expected offsets of Duration and the three SimpleBlock flags bytes
    const segmentHeaderLen = 4 + UNKNOWN_SIZE_8.length;
    const durationOffset =
      ebml.length +
      segmentHeaderLen +
      4 +
      1 + // Info ID + size
      ebmlElement(0x2ad7b1, encodeUint(1_000_000)).length +
      2 +
      1; // Duration ID + size
    const cluster1DataStart =
      ebml.length + segmentHeaderLen + info.length + tracks.length + 4 + 8;
    const block1FlagsOffset =
      cluster1DataStart + cluster1Timestamp.length + 2 + 3;
    const block2FlagsOffset =
      cluster1DataStart + cluster1Timestamp.length + block1.length + 2 + 3;
    const cluster2DataStart =
      cluster1DataStart +
      cluster1Timestamp.length +
      block1.length +
      block2.length +
      4 +
      8;
    const block3FlagsOffset =
      cluster2DataStart + cluster2Timestamp.length + 2 + 3;

    // When
    const repaired = repairWebmAudioContainer(input, 3_500);

    // Then: ritorna una copia riparata senza mutare il buffer di input
    expect(repaired).not.toBe(input);
    expect(input).toEqual(snapshotBefore);

    const view = new DataView(
      repaired.buffer,
      repaired.byteOffset,
      repaired.byteLength,
    );
    expect(view.getFloat32(durationOffset, false)).toBeCloseTo(3_500, 3);
    expect(repaired[block1FlagsOffset]).toBe(0x80);
    expect(repaired[block2FlagsOffset]).toBe(0x82);
    expect(repaired[block3FlagsOffset]).toBe(0x80);
  });

  it('scala correttamente Duration float64 = 0.0 con TimestampScale personalizzato anche se Duration precede TimestampScale', () => {
    // Given: Info con Duration 8-byte float64 = 0.0 prima di TimestampScale = 500_000 ns
    const ebml = buildEbmlHeader();
    const durationEl = ebmlElement(0x4489, encodeFloat64(0));
    const scaleEl = ebmlElement(0x2ad7b1, encodeUint(500_000));
    const info = ebmlElement(0x1549a966, concatBytes(durationEl, scaleEl));
    const tracks = ebmlElement(0x1654ae6b, buildTrackEntry(1, 2));
    const cluster = ebmlElement(
      0x1f43b675,
      buildSimpleBlock(1, 0, 0x80, [0xaa, 0xbb]),
    );
    const padded = concatBytes(
      new Uint8Array([0xff, 0xff]),
      ebml,
      ebmlElement(0x18538067, concatBytes(info, tracks, cluster)),
    );
    // Use a subarray with non-zero byteOffset to verify DataView offset handling
    const input = padded.subarray(2);
    const durationOffset = ebml.length + 4 + 1 + 4 + 1 + 2 + 1;

    // When: 2_000 ms con scale 500_000 ns => 4_000 tick
    const repaired = repairWebmAudioContainer(input, 2_000);

    // Then
    expect(repaired).not.toBe(input);
    const view = new DataView(
      repaired.buffer,
      repaired.byteOffset,
      repaired.byteLength,
    );
    expect(view.getFloat64(durationOffset, false)).toBe(4_000);
  });

  it('restituisce identico senza copiare un WebM Chrome già valido con keyframe 0x80 e Duration valorizzata', () => {
    // Given: un WebM Chrome con keyframe già impostato e Duration positiva
    const ebml = buildEbmlHeader();
    const info = ebmlElement(
      0x1549a966,
      concatBytes(
        ebmlElement(0x2ad7b1, encodeUint(1_000_000)),
        ebmlElement(0x4489, encodeFloat32(4_200)),
      ),
    );
    const tracks = ebmlElement(0x1654ae6b, buildTrackEntry(1, 2));
    const cluster = ebmlUnknownSizeElement(
      0x1f43b675,
      concatBytes(
        ebmlElement(0xe7, encodeUint(0)),
        buildSimpleBlock(1, 0, 0x80, [0x10, 0x20]),
        buildSimpleBlock(1, 20, 0x80, [0x30, 0x40]),
      ),
    );
    const input = concatBytes(
      ebml,
      ebmlUnknownSizeElement(0x18538067, concatBytes(info, tracks, cluster)),
    );

    // When
    const result = repairWebmAudioContainer(input, 4_200);

    // Then: copy-on-write restituisce esattamente lo stesso riferimento
    expect(result).toBe(input);
  });

  it('non altera i SimpleBlock delle tracce video e patcha solo la traccia audio', () => {
    // Given: WebM con traccia 1 video (TrackType=1) e traccia 2 audio (TrackType=2)
    const ebml = buildEbmlHeader();
    const tracks = ebmlElement(
      0x1654ae6b,
      concatBytes(buildTrackEntry(1, 1), buildTrackEntry(2, 2)),
    );
    const videoBlock = buildSimpleBlock(1, 0, 0x00, [0xde, 0xad]);
    const audioBlock = buildSimpleBlock(2, 0, 0x00, [0xbe, 0xef]);
    const cluster = ebmlElement(
      0x1f43b675,
      concatBytes(videoBlock, audioBlock),
    );
    const input = concatBytes(
      ebml,
      ebmlElement(0x18538067, concatBytes(tracks, cluster)),
    );

    const clusterDataStart = ebml.length + 4 + 1 + tracks.length + 4 + 1;
    const videoFlagsOffset = clusterDataStart + 2 + 3;
    const audioFlagsOffset = clusterDataStart + videoBlock.length + 2 + 3;

    // When
    const repaired = repairWebmAudioContainer(input);

    // Then
    expect(repaired).not.toBe(input);
    expect(repaired[videoFlagsOffset]).toBe(0x00);
    expect(repaired[audioFlagsOffset]).toBe(0x80);
  });

  it('restituisce invariati file non-WebM, buffer vuoti e container EBML troncati o malformati', () => {
    // Given
    const empty = new Uint8Array(0);
    const shortBytes = new Uint8Array([0x1a, 0x45, 0xdf]);
    const oggBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02]);
    const truncatedHeader = new Uint8Array([
      0x1a, 0x45, 0xdf, 0xa3, 0x07, 0x08, 0x09,
    ]);

    const ebml = buildEbmlHeader();
    const tracks = ebmlElement(0x1654ae6b, buildTrackEntry(1, 2));
    const validBlock = buildSimpleBlock(1, 0, 0x00, [0x01, 0x02]);
    // SimpleBlock claiming 50 bytes of payload when only 2 bytes exist
    const truncatedBlock = new Uint8Array([0xa3, 0x80 | 50, 0x81, 0x00]);
    const truncatedWebm = concatBytes(
      ebml,
      ebmlUnknownSizeElement(
        0x18538067,
        concatBytes(
          tracks,
          ebmlUnknownSizeElement(
            0x1f43b675,
            concatBytes(validBlock, truncatedBlock),
          ),
        ),
      ),
    );

    // When / Then
    expect(repairWebmAudioContainer(empty, 1_000)).toBe(empty);
    expect(repairWebmAudioContainer(shortBytes, 1_000)).toBe(shortBytes);
    expect(repairWebmAudioContainer(oggBytes, 1_000)).toBe(oggBytes);
    expect(repairWebmAudioContainer(truncatedHeader, 1_000)).toBe(
      truncatedHeader,
    );
    expect(repairWebmAudioContainer(truncatedWebm, 1_000)).toBe(truncatedWebm);
  });
});

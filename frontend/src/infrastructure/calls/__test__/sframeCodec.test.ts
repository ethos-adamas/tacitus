import { afterEach, describe, expect, it, vi } from 'vitest';
import { toBase64Url } from '../../encoding/base64Url';
import {
  addEmulationPreventionBytes,
  createSFrameReceiver,
  createSFrameSender,
  decryptH264AnnexBFrame,
  decryptVp8Frame,
  deriveMediaKindEpochSecret,
  derivePerPeerEpochSecret,
  deriveSFrameEpochMaterial,
  detectVideoCodecKind,
  encryptH264AnnexBFrame,
  encryptVp8Frame,
  isH264AnnexBFrame,
  ratchetSFrameEpochSecret,
  removeEmulationPreventionBytes,
  SFRAME_HKDF_HASH,
  SFRAME_HKDF_SALT,
  SFRAME_IV_INFO,
  SFRAME_KEY_INFO,
  SFRAME_PEER_HKDF_SALT,
  SFRAME_PEER_SALT,
  SFRAME_RATCHET_INFO,
  SFRAME_RATCHET_SALT,
  SFrameError,
} from '../sframeCodec';
import {
  createSFrameWorkerRuntime,
  type EncodedRtcFrameLike,
  type RtcTransformTransformerLike,
} from '../sframeWorker';
import {
  compressTextDeflateB64,
  createBrowserWebRtcAdapter,
  decompressTextDeflateB64,
  DEFLATE_B64_PREFIX,
} from '../webrtcAdapter';

type FsModule = {
  existsSync: (filePath: string) => boolean;
  readFileSync: (filePath: string, encoding: 'utf8') => string;
};

type PathModule = {
  resolve: (...segments: string[]) => string;
};

type SFrameV5PeerMediaVector = {
  info: string;
  epochSecretHex: string;
  keyHex: string;
  baseIvHex: string;
  frameCounter0Hex: string;
};

type SFrameV5ContractVectors = {
  version: number;
  cipher: string;
  hkdfHash: string;
  salts: {
    epoch: string;
    ratchet: string;
    peer: string;
  };
  info: {
    key: string;
    iv: string;
    ratchet: string;
  };
  epochSecretHex: string;
  plaintextUtf8: string;
  keyId: number;
  epoch0: {
    keyHex: string;
    baseIvHex: string;
    frameCounter0Hex: string;
    frameCounter300Hex: string;
  };
  epoch1: {
    keyId: number;
    epochSecretHex: string;
    keyHex: string;
    baseIvHex: string;
    frameCounter0Hex: string;
  };
  peerMedia: {
    audio: SFrameV5PeerMediaVector;
    video: SFrameV5PeerMediaVector;
    screen: SFrameV5PeerMediaVector;
  };
};

const loadNodeModules = async (): Promise<{
  fs: FsModule;
  path: PathModule;
}> => {
  const fsSpecifier = 'node:fs';
  const pathSpecifier = 'node:path';
  const [fs, path] = (await Promise.all([
    import(/* @vite-ignore */ fsSpecifier),
    import(/* @vite-ignore */ pathSpecifier),
  ])) as [FsModule, PathModule];
  return { fs, path };
};

const loadSFrameV5Vectors = async (): Promise<SFrameV5ContractVectors> => {
  const { fs, path } = await loadNodeModules();
  const cwd = (
    globalThis as unknown as { process: { cwd: () => string } }
  ).process.cwd();
  const candidatePaths = [
    '../protocol/contracts/sframe_v5_vectors.json',
    'protocol/contracts/sframe_v5_vectors.json',
  ].map(relativePath => path.resolve(cwd, relativePath));
  const resolved = candidatePaths.find(candidate => fs.existsSync(candidate));
  if (!resolved) {
    throw new Error(
      `Could not locate protocol/contracts/sframe_v5_vectors.json from ${cwd}`,
    );
  }
  return JSON.parse(
    fs.readFileSync(resolved, 'utf8'),
  ) as SFrameV5ContractVectors;
};

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

const fromHex = (hex: string): Uint8Array => {
  expect(hex.length % 2).toBe(0);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
};

const utf8 = (text: string): Uint8Array =>
  Uint8Array.from(new TextEncoder().encode(text));

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
};

const collectStreamFrames = async (
  frames: EncodedRtcFrameLike[],
  runTransform: (
    readable: ReadableStream<EncodedRtcFrameLike>,
    writable: WritableStream<EncodedRtcFrameLike>,
  ) => Promise<void>,
): Promise<Uint8Array[]> => {
  const output: Uint8Array[] = [];
  const readable = new ReadableStream<EncodedRtcFrameLike>({
    start: controller => {
      for (const frame of frames) {
        controller.enqueue(frame);
      }
      controller.close();
    },
  });
  const writable = new WritableStream<EncodedRtcFrameLike>({
    write: frame => {
      output.push(new Uint8Array(frame.data));
    },
  });
  await runTransform(readable, writable);
  return output;
};

describe('sframeCodec — cross-language Rust/WebCrypto golden vectors & security invariants', () => {
  it('riproduce bit-per-bit tutti i golden vector SFrame v5 (AES-256-GCM + HKDF-SHA-384) di protocol/contracts/sframe_v5_vectors.json', async () => {
    // Given: il contratto condiviso protocol/contracts/sframe_v5_vectors.json letto da disco
    const vectors = await loadSFrameV5Vectors();
    expect(vectors.version).toBe(5);
    expect(vectors.cipher).toBe('AES-256-GCM');
    expect(vectors.hkdfHash).toBe('SHA-384');
    expect(SFRAME_HKDF_HASH).toBe(vectors.hkdfHash);
    expect(toHex(SFRAME_HKDF_SALT)).toBe(toHex(utf8(vectors.salts.epoch)));
    expect(toHex(SFRAME_RATCHET_SALT)).toBe(toHex(utf8(vectors.salts.ratchet)));
    expect(toHex(SFRAME_PEER_SALT)).toBe(toHex(utf8(vectors.salts.peer)));
    expect(toHex(SFRAME_PEER_HKDF_SALT)).toBe(toHex(utf8(vectors.salts.peer)));
    expect(toHex(SFRAME_KEY_INFO)).toBe(toHex(utf8(vectors.info.key)));
    expect(toHex(SFRAME_IV_INFO)).toBe(toHex(utf8(vectors.info.iv)));
    expect(toHex(SFRAME_RATCHET_INFO)).toBe(toHex(utf8(vectors.info.ratchet)));

    const epochSecret = fromHex(vectors.epochSecretHex);
    const plaintext = utf8(vectors.plaintextUtf8);

    // When: deriviamo epoca 0, cifriamo counter 0 e 300, ed eseguiamo ratchet a epoca 1
    const material0 = await deriveSFrameEpochMaterial(epochSecret);
    expect(material0.rawKey.byteLength).toBe(32);
    expect((material0.aesKey.algorithm as AesKeyAlgorithm).length).toBe(256);
    expect(toHex(material0.rawKey)).toBe(vectors.epoch0.keyHex);
    expect(toHex(material0.baseIv)).toBe(vectors.epoch0.baseIvHex);

    const sender1 = await createSFrameSender(epochSecret, vectors.keyId, 0n);
    const frameCounter0 = await sender1.encryptFrame(plaintext);

    const ratcheted = await sender1.ratchet();
    const frameEpoch1Counter0 = await sender1.encryptFrame(plaintext);

    const sender300 = await createSFrameSender(
      epochSecret,
      vectors.keyId,
      300n,
    );
    const frameCounter300 = await sender300.encryptFrame(plaintext);

    // Then: epoca 0 e epoca 1 corrispondono bit-per-bit al contratto JSON di Rust
    expect(toHex(frameCounter0)).toBe(vectors.epoch0.frameCounter0Hex);
    expect(toHex(frameCounter300)).toBe(vectors.epoch0.frameCounter300Hex);

    expect(ratcheted.keyId).toBe(vectors.epoch1.keyId);
    expect(toHex(ratcheted.epochSecret)).toBe(vectors.epoch1.epochSecretHex);
    expect(toHex(await ratchetSFrameEpochSecret(epochSecret))).toBe(
      vectors.epoch1.epochSecretHex,
    );

    const material1 = await deriveSFrameEpochMaterial(ratcheted.epochSecret);
    expect(material1.rawKey.byteLength).toBe(32);
    expect(toHex(material1.rawKey)).toBe(vectors.epoch1.keyHex);
    expect(toHex(material1.baseIv)).toBe(vectors.epoch1.baseIvHex);
    expect(toHex(frameEpoch1Counter0)).toBe(vectors.epoch1.frameCounter0Hex);

    // Then: il ricevitore decifra tutti i frame di epoca 0 ed epoca 1
    const receiver = await createSFrameReceiver(epochSecret, vectors.keyId);
    expect(await receiver.decryptFrame(frameCounter0)).toEqual(plaintext);
    expect(await receiver.decryptFrame(frameCounter300)).toEqual(plaintext);
    await receiver.setEpochKey(ratcheted.epochSecret, vectors.epoch1.keyId);
    expect(await receiver.decryptFrame(frameEpoch1Counter0)).toEqual(plaintext);
    sender1.dispose();
    sender300.dispose();
    receiver.dispose();

    // When / Then: i vettori per-peer media kind ('audio' | 'video' | 'screen') corrispondono bit-per-bit
    for (const kind of ['audio', 'video', 'screen'] as const) {
      const entry = vectors.peerMedia[kind];
      expect(entry.info).toBe(`peer:media:${kind}`);

      const mediaSecret = await deriveMediaKindEpochSecret(epochSecret, kind);
      const perPeerMediaSecret = await derivePerPeerEpochSecret(
        epochSecret,
        `media:${kind}`,
      );
      expect(toHex(mediaSecret)).toBe(entry.epochSecretHex);
      expect(toHex(perPeerMediaSecret)).toBe(entry.epochSecretHex);

      const mediaMaterial = await deriveSFrameEpochMaterial(mediaSecret);
      expect(mediaMaterial.rawKey.byteLength).toBe(32);
      expect(toHex(mediaMaterial.rawKey)).toBe(entry.keyHex);
      expect(toHex(mediaMaterial.baseIv)).toBe(entry.baseIvHex);

      const mediaSender = await createSFrameSender(
        mediaSecret,
        vectors.keyId,
        0n,
      );
      const mediaReceiver = await createSFrameReceiver(
        mediaSecret,
        vectors.keyId,
      );
      const mediaFrame = await mediaSender.encryptFrame(plaintext);
      expect(toHex(mediaFrame)).toBe(entry.frameCounter0Hex);
      expect(await mediaReceiver.decryptFrame(mediaFrame)).toEqual(plaintext);
      mediaSender.dispose();
      mediaReceiver.dispose();
    }
  });

  it('rifiuta header manomessi, tag corrotti e contatori non canonici senza inquinare la finestra anti-replay', async () => {
    // Given: un frame autentico a counter 0
    const secret = new Uint8Array(32).fill(0x22);
    const sender = await createSFrameSender(secret, 2);
    const receiver = await createSFrameReceiver(secret, 2);
    const valid = await sender.encryptFrame(utf8('vp8-keyframe-payload'));

    // When: manomettiamo counter, ciphertext, tag, bit riservati e keyId
    const badCtr = new Uint8Array(valid);
    badCtr[1] ^= 0x01;
    const badCt = new Uint8Array(valid);
    badCt[2] ^= 0x80;
    const badTag = new Uint8Array(valid);
    badTag[badTag.length - 1] ^= 0x01;
    const badReserved = new Uint8Array(valid);
    badReserved[0] |= 0x01;
    const badKeyId = new Uint8Array(valid);
    badKeyId[0] ^= 0x20;
    const nonCanonical = new Uint8Array(1 + 2 + 16);
    nonCanonical[0] = (2 - 1) << 2;
    nonCanonical[1] = 0x00;
    nonCanonical[2] = 0x05;

    // Then: ogni frame manomesso viene rifiutato con il codice esatto e il frame valido passa ancora
    await expect(receiver.decryptFrame(badCtr)).rejects.toMatchObject({
      code: 'DecryptionFailed',
    });
    await expect(receiver.decryptFrame(badCt)).rejects.toMatchObject({
      code: 'DecryptionFailed',
    });
    await expect(receiver.decryptFrame(badTag)).rejects.toMatchObject({
      code: 'DecryptionFailed',
    });
    await expect(receiver.decryptFrame(badReserved)).rejects.toMatchObject({
      code: 'InvalidHeader',
    });
    await expect(receiver.decryptFrame(badKeyId)).rejects.toMatchObject({
      code: 'UnknownKeyId',
    });
    await expect(receiver.decryptFrame(nonCanonical)).rejects.toMatchObject({
      code: 'InvalidHeader',
    });
    await expect(
      receiver.decryptFrame(new Uint8Array(0)),
    ).rejects.toBeInstanceOf(SFrameError);

    expect(await receiver.decryptFrame(valid)).toEqual(
      utf8('vp8-keyframe-payload'),
    );
  });

  it('applica la finestra anti-replay da 128 frame, gestisce pacchetti fuori ordine e mantiene la grace di 1 epoca', async () => {
    // Given: 130 frame sequenziali e una rotazione epoca con wrap 7 -> 0 -> 1
    const secret = new Uint8Array(32).fill(0x44);
    const sender = await createSFrameSender(secret, 7);
    const receiver = await createSFrameReceiver(secret, 7);
    const frames: Uint8Array[] = [];
    for (let i = 0; i < 130; i += 1) {
      frames.push(await sender.encryptFrame(utf8(`frame-${i}`)));
    }

    // When: riceve 128, poi 1 (al limite della finestra), 64, 0 (troppo vecchio) e replay di 128
    expect(await receiver.decryptFrame(frames[128])).toEqual(utf8('frame-128'));
    expect(await receiver.decryptFrame(frames[1])).toEqual(utf8('frame-1'));
    expect(await receiver.decryptFrame(frames[64])).toEqual(utf8('frame-64'));
    await expect(receiver.decryptFrame(frames[0])).rejects.toMatchObject({
      code: 'ReplayDetected',
    });
    await expect(receiver.decryptFrame(frames[128])).rejects.toMatchObject({
      code: 'ReplayDetected',
    });

    // When: il mittente esegue ratchet a keyId = 0 mentre un pacchetto dell'epoca 7 è ancora in volo
    const inflightEpoch7 = frames[129];
    const next1 = await sender.ratchet();
    expect(next1.keyId).toBe(0);
    await receiver.setEpochKey(next1.epochSecret, next1.keyId);
    const epoch0Frame = await sender.encryptFrame(utf8('epoch0-frame'));

    // Then: sia il nuovo frame che il pacchetto in volo dell'epoca precedente vengono decifrati
    expect(await receiver.decryptFrame(epoch0Frame)).toEqual(
      utf8('epoch0-frame'),
    );
    expect(await receiver.decryptFrame(inflightEpoch7)).toEqual(
      utf8('frame-129'),
    );
    await expect(receiver.decryptFrame(inflightEpoch7)).rejects.toMatchObject({
      code: 'ReplayDetected',
    });

    // When: un secondo ratchet porta a keyId = 1, espellendo lo slot di grazia di keyId = 7
    const next2 = await sender.ratchet();
    expect(next2.keyId).toBe(1);
    await receiver.setEpochKey(next2.epochSecret, next2.keyId);

    // Then: keyId = 7 ora viene rifiutato come UnknownKeyId
    await expect(receiver.decryptFrame(frames[120])).rejects.toMatchObject({
      code: 'UnknownKeyId',
    });
  });

  it('blocca il counter overflow a u64::MAX e ripristina il contatore dopo ratchet', async () => {
    // Given: un sender posizionato esattamente su u64::MAX
    const secret = new Uint8Array(32).fill(0x66);
    const sender = await createSFrameSender(secret, 0, 0xffff_ffff_ffff_ffffn);

    // When: cifra l'ultimo frame valido e poi tenta un ulteriore frame
    const lastFrame = await sender.encryptFrame(utf8('last'));
    expect(lastFrame[0]).toBe((8 - 1) << 2);
    await expect(sender.encryptFrame(utf8('overflow'))).rejects.toMatchObject({
      code: 'CounterOverflow',
    });

    // Then: dopo ratchet riparte da counter = 0 su keyId = 1
    const next = await sender.ratchet();
    expect(next.keyId).toBe(1);
    expect(sender.getNextCounter()).toBe(0n);
    const fresh = await sender.encryptFrame(utf8('fresh'));
    expect(fresh[0]).toBe(0x20);
  });

  it('cifra e decifra stream RTCEncodedFrame nel worker e scarta frame senza chiave senza esporre plaintext', async () => {
    // Given: un worker runtime senza chiavi installate
    const worker = createSFrameWorkerRuntime();
    const rawPayload = utf8('opus-media-packet');

    // When: prova a cifrare senza chiave mittente
    const droppedWithoutKey = await collectStreamFrames(
      [{ data: toArrayBuffer(rawPayload) }],
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'encrypt' },
        }),
    );

    // Then: il frame viene scartato, mai inoltrato in chiaro
    expect(droppedWithoutKey).toEqual([]);

    // When: si installano le chiavi sender e receiver e si esegue encrypt -> decrypt
    const secret = new Uint8Array(32).fill(0x42);
    await worker.handleMessage({
      type: 'set-sender-key',
      epochSecretB64: toBase64Url(secret),
      keyId: 1,
    });
    await worker.handleMessage({
      type: 'set-receiver-key',
      epochSecretB64: toBase64Url(secret),
      keyId: 1,
    });

    const encryptedFrames = await collectStreamFrames(
      [{ data: toArrayBuffer(rawPayload) }],
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'encrypt' },
        }),
    );
    expect(encryptedFrames).toHaveLength(1);
    expect(encryptedFrames[0]).not.toEqual(rawPayload);

    const tampered = new Uint8Array(encryptedFrames[0]);
    tampered[tampered.length - 1] ^= 0xff;

    const decryptedFrames = await collectStreamFrames(
      [
        { data: toArrayBuffer(tampered) },
        { data: toArrayBuffer(encryptedFrames[0]) },
      ],
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'decrypt' },
        }),
    );

    // Then: il frame manomesso viene scartato e il frame valido viene decifrato intatto
    expect(decryptedFrames).toEqual([rawPayload]);
    worker.dispose();
  });

  it('deriva segreti SFrame per-peer deterministici, da 32 byte e strettamente distinti per peerKey diversi (B1)', async () => {
    // Given: un segreto di epoca condiviso e due peer diversi nella stessa chiamata di gruppo
    const baseSecret = new Uint8Array(32).fill(0x7a);

    // When: deriviamo i segreti per peer A, peer B e ripetiamo peer A
    const peerASecret1 = await derivePerPeerEpochSecret(
      baseSecret,
      'PEER-A::dev-1',
    );
    const peerASecret2 = await derivePerPeerEpochSecret(
      baseSecret,
      'PEER-A::dev-1',
    );
    const peerBSecret = await derivePerPeerEpochSecret(
      baseSecret,
      'PEER-B::dev-2',
    );

    // Then: entrambi sono 32 byte, deterministici per lo stesso peerKey, distinti fra loro e dal baseSecret
    expect(peerASecret1).toHaveLength(32);
    expect(peerBSecret).toHaveLength(32);
    expect(toHex(peerASecret1)).toBe(toHex(peerASecret2));
    expect(toHex(peerASecret1)).not.toBe(toHex(peerBSecret));
    expect(toHex(peerASecret1)).not.toBe(toHex(baseSecret));
    expect(toHex(peerBSecret)).not.toBe(toHex(baseSecret));

    // And: derivazioni chiave/IV risultanti sono completamente indipendenti (nessun riutilizzo nonce AES-GCM)
    const matA = await deriveSFrameEpochMaterial(peerASecret1);
    const matB = await deriveSFrameEpochMaterial(peerBSecret);
    expect(toHex(matA.rawKey)).not.toBe(toHex(matB.rawKey));
    expect(toHex(matA.baseIv)).not.toBe(toHex(matB.baseIv));

    // And: rifiuta segreti di lunghezza errata o peerKey vuoto
    await expect(
      derivePerPeerEpochSecret(new Uint8Array(16), 'PEER-A'),
    ).rejects.toMatchObject({ code: 'InvalidSecret' });
    await expect(
      derivePerPeerEpochSecret(baseSecret, ''),
    ).rejects.toMatchObject({ code: 'InvalidSecret' });
  });

  it('preserva la finestra anti-replay se setEpochKey riceve la stessa coppia (epochSecret, keyId) durante rinegoziazione (H3)', async () => {
    // Given: mittente e ricevitore sulla stessa epoca con 2 frame cifrati
    const secret = new Uint8Array(32).fill(0x91);
    const sender = await createSFrameSender(secret, 3);
    const receiver = await createSFrameReceiver(secret, 3);
    const frame0 = await sender.encryptFrame(utf8('audio-frame-0'));
    const frame1 = await sender.encryptFrame(utf8('audio-frame-1'));

    expect(await receiver.decryptFrame(frame0)).toEqual(utf8('audio-frame-0'));

    // When: una rinegoziazione SDP reinstalla la medesima chiave e keyId sul ricevitore
    await receiver.setEpochKey(new Uint8Array(secret), 3);

    // Then: il replay del frame 0 continua a essere bloccato e il frame 1 nuovo viene decifrato
    await expect(receiver.decryptFrame(frame0)).rejects.toMatchObject({
      code: 'ReplayDetected',
    });
    expect(await receiver.decryptFrame(frame1)).toEqual(utf8('audio-frame-1'));

    // When: viene installata una chiave realmente diversa sullo stesso keyId
    const differentSecret = new Uint8Array(32).fill(0x92);
    const nextSender = await createSFrameSender(differentSecret, 3);
    const freshFrame0 = await nextSender.encryptFrame(utf8('rekeyed-frame-0'));
    await receiver.setEpochKey(differentSecret, 3);

    // Then: il nuovo slot accetta il counter 0 della nuova chiave
    expect(await receiver.decryptFrame(freshFrame0)).toEqual(
      utf8('rekeyed-frame-0'),
    );
    receiver.dispose();
  });

  it('supporta set-passthrough nel worker rimanendo fail-closed di default e dopo clear-keys (B2)', async () => {
    // Given: un worker senza chiavi (fail-closed per default)
    const worker = createSFrameWorkerRuntime();
    const plain = utf8('dtls-only-frame');

    // When: senza passthrough i frame in encrypt/decrypt vengono scartati
    const droppedEnc = await collectStreamFrames(
      [{ data: toArrayBuffer(plain) }],
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'encrypt' },
        }),
    );
    const droppedDec = await collectStreamFrames(
      [{ data: toArrayBuffer(plain) }],
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'decrypt' },
        }),
    );
    expect(droppedEnc).toEqual([]);
    expect(droppedDec).toEqual([]);

    // When: il peer autenticato negozia sframeSupported: false -> set-passthrough enabled: true
    await worker.handleMessage({ type: 'set-passthrough', enabled: true });
    const passedEnc = await collectStreamFrames(
      [{ data: toArrayBuffer(plain) }],
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'encrypt' },
        }),
    );
    const passedDec = await collectStreamFrames(
      [{ data: toArrayBuffer(plain) }],
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'decrypt' },
        }),
    );
    expect(passedEnc).toEqual([plain]);
    expect(passedDec).toEqual([plain]);

    // When: clear-keys viene invocato -> torna fail-closed
    await worker.handleMessage({ type: 'clear-keys' });
    const droppedAfterClear = await collectStreamFrames(
      [{ data: toArrayBuffer(plain) }],
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'encrypt' },
        }),
    );
    expect(droppedAfterClear).toEqual([]);
    worker.dispose();
  });

  it('mantiene finestre anti-replay indipendenti per ogni stream decrypt (audio e video) e aggiorna tutti gli stream su rotazione chiave (L1)', async () => {
    // Given: un worker con una chiave receiver e due stream decrypt concorrenti (audio Opus e video H.264)
    const worker = createSFrameWorkerRuntime();
    const secret = new Uint8Array(32).fill(0x5a);
    const audioSecret0 = await deriveMediaKindEpochSecret(secret, 'audio');
    const videoSecret0 = await deriveMediaKindEpochSecret(secret, 'video');
    const audioSender = await createSFrameSender(audioSecret0, 0);
    const videoSender = await createSFrameSender(videoSecret0, 0);

    await worker.handleMessage({
      type: 'set-receiver-key',
      epochSecretB64: toBase64Url(secret),
      keyId: 0,
    });

    const audioOut: Uint8Array[] = [];
    const videoOut: Uint8Array[] = [];
    let audioCtrl!: ReadableStreamDefaultController<EncodedRtcFrameLike>;
    let videoCtrl!: ReadableStreamDefaultController<EncodedRtcFrameLike>;

    const audioReadable = new ReadableStream<EncodedRtcFrameLike>({
      start: ctrl => {
        audioCtrl = ctrl;
      },
    });
    const videoReadable = new ReadableStream<EncodedRtcFrameLike>({
      start: ctrl => {
        videoCtrl = ctrl;
      },
    });
    const audioWritable = new WritableStream<EncodedRtcFrameLike>({
      write: frame => {
        audioOut.push(new Uint8Array(frame.data));
      },
    });
    const videoWritable = new WritableStream<EncodedRtcFrameLike>({
      write: frame => {
        videoOut.push(new Uint8Array(frame.data));
      },
    });

    const audioTask = worker.handleRtcTransform({
      readable: audioReadable,
      writable: audioWritable,
      options: { operation: 'decrypt', kind: 'audio' },
    });
    const videoTask = worker.handleRtcTransform({
      readable: videoReadable,
      writable: videoWritable,
      options: { operation: 'decrypt', kind: 'video' },
    });

    const makeIdr = (label: string): Uint8Array => {
      const payload = utf8(label);
      const out = new Uint8Array(5 + payload.length);
      out.set([0x00, 0x00, 0x00, 0x01, 0x65], 0);
      out.set(payload, 5);
      return out;
    };

    // When: lo stream audio riceve 150 frame (counter 0..149) mentre lo stream video riceve counter 0 e 1
    for (let i = 0; i < 150; i += 1) {
      const enc = await audioSender.encryptFrame(utf8(`a-${i}`));
      audioCtrl.enqueue({ data: toArrayBuffer(enc) });
    }
    const rawVideo0 = makeIdr('v-0');
    const rawVideo1 = makeIdr('v-1');
    const videoFrame0 = await encryptH264AnnexBFrame(videoSender, rawVideo0);
    const videoFrame1 = await encryptH264AnnexBFrame(videoSender, rawVideo1);
    videoCtrl.enqueue({ data: toArrayBuffer(videoFrame0), type: 'key' });
    // Replay dello stesso videoFrame0 sullo stream video deve essere scartato
    videoCtrl.enqueue({ data: toArrayBuffer(videoFrame0), type: 'key' });
    videoCtrl.enqueue({ data: toArrayBuffer(videoFrame1), type: 'delta' });

    // Attendi che i frame dell'epoca 0 vengano processati prima della rotazione chiave
    await new Promise(resolve => setTimeout(resolve, 30));

    // When: il mittente ruota chiave a keyId = 1 -> entrambi gli stream attivi ricevono la nuova chiave
    const nextBaseSecret = await ratchetSFrameEpochSecret(secret);
    await worker.handleMessage({
      type: 'set-receiver-key',
      epochSecretB64: toBase64Url(nextBaseSecret),
      keyId: 1,
    });
    const nextAudioSender = await createSFrameSender(
      await deriveMediaKindEpochSecret(nextBaseSecret, 'audio'),
      1,
    );
    const nextVideoSender = await createSFrameSender(
      await deriveMediaKindEpochSecret(nextBaseSecret, 'video'),
      1,
    );
    const rawVideoEpoch1 = makeIdr('v-epoch1');
    const audioEpoch1 = await nextAudioSender.encryptFrame(utf8('a-epoch1'));
    const videoEpoch1 = await encryptH264AnnexBFrame(
      nextVideoSender,
      rawVideoEpoch1,
    );
    audioCtrl.enqueue({ data: toArrayBuffer(audioEpoch1) });
    videoCtrl.enqueue({ data: toArrayBuffer(videoEpoch1), type: 'key' });

    audioCtrl.close();
    videoCtrl.close();
    await Promise.all([audioTask, videoTask]);

    // Then: audio ha 151 frame (150 + 1 epoca 1), video ha decifrato v-0, v-1 e v-epoch1 scartando il replay di v-0
    expect(audioOut).toHaveLength(151);
    expect(audioOut.at(-1)).toEqual(utf8('a-epoch1'));
    expect(videoOut).toEqual([rawVideo0, rawVideo1, rawVideoEpoch1]);
    worker.dispose();
  });
});

const hasForbiddenStartCodeSequence = (bytes: Uint8Array): boolean => {
  for (let i = 0; i + 2 < bytes.length; i += 1) {
    if (bytes[i] === 0x00 && bytes[i + 1] === 0x00 && bytes[i + 2] <= 0x02) {
      return true;
    }
  }
  return false;
};

const createSeededRandom = (initialSeed: number) => {
  let state = initialSeed >>> 0;
  return (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
};

const concatBytes = (...parts: Uint8Array[]): Uint8Array => {
  const total = parts.reduce((acc, part) => acc + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

describe('sframeCodec — codec-aware video framing (H.264 Annex-B EBSP, VP8, codec detection)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('esegue round-trip EBSP su tutti i casi limite e 200 payload casuali/critici senza alcuna sequenza 00 00 00/01/02 residua', () => {
    // Given: casi limite di start-code emulation + 200 payload casuali/bias-zero
    const edgeCases: Uint8Array[] = [
      new Uint8Array([]),
      new Uint8Array([0x00]),
      new Uint8Array([0x00, 0x00]),
      new Uint8Array([0x00, 0x00, 0x00]),
      new Uint8Array([0x00, 0x00, 0x01]),
      new Uint8Array([0x00, 0x00, 0x02]),
      new Uint8Array([0x00, 0x00, 0x03]),
      new Uint8Array([0x00, 0x00, 0x04]),
      new Uint8Array([0x00, 0x00, 0x00, 0x00]),
      new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x01]),
      new Uint8Array([0x00, 0x00, 0x03, 0x00, 0x00, 0x03, 0x03]),
      new Uint8Array([0xaa, 0x00, 0x00, 0x01, 0x00, 0x00, 0x02, 0x00, 0x00]),
    ];

    const rng = createSeededRandom(0x5441_4334);
    for (let i = 0; i < 200; i += 1) {
      const len = 1 + Math.floor(rng() * 128);
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j += 1) {
        // Bias verso 0x00..0x04 nella prima meta per stressare pesantemente le sequenze di emulazione
        buf[j] =
          i < 100 && rng() < 0.7
            ? Math.floor(rng() * 5)
            : Math.floor(rng() * 256);
      }
      edgeCases.push(buf);
    }

    // When / Then: ogni payload fa round-trip esatto e non produce MAI 00 00 00 / 00 00 01 / 00 00 02
    for (const raw of edgeCases) {
      const ebsp = addEmulationPreventionBytes(raw);
      expect(hasForbiddenStartCodeSequence(ebsp)).toBe(false);
      expect(removeEmulationPreventionBytes(ebsp)).toEqual(raw);
    }
  });

  it('cifra H.264 Annex-B preservando AUD/SPS/PPS/SEI e header NALU, proteggendo IDR e P-slice con EBSP e autenticazione SFrame', async () => {
    // Given: un frame H.264 completo con AUD (9), SPS (7), PPS (8), SEI (6), IDR (5) e P-slice (1)
    const secret = new Uint8Array(32).fill(0x31);
    const sender = await createSFrameSender(secret, 2);
    const receiver = await createSFrameReceiver(secret, 2);

    const sc4 = new Uint8Array([0x00, 0x00, 0x00, 0x01]);
    const aud = new Uint8Array([0x09, 0xf0]);
    const sps = new Uint8Array([0x67, 0x42, 0xe0, 0x1e, 0xda, 0x01, 0x40]);
    const pps = new Uint8Array([0x68, 0xce, 0x3c, 0x80]);
    const sei = new Uint8Array([0x06, 0x05, 0x04, 0xde, 0xad, 0xbe, 0xef]);
    const idrSlice = new Uint8Array([
      0x65, 0x88, 0x84, 0x00, 0x00, 0x03, 0x01, 0xaa, 0xbb, 0xcc, 0xdd,
    ]);
    const pSlice = new Uint8Array([
      0x41, 0x9a, 0x00, 0x00, 0x03, 0x02, 0x11, 0x22, 0x33,
    ]);

    const keyframe = concatBytes(
      sc4,
      aud,
      sc4,
      sps,
      sc4,
      pps,
      sc4,
      sei,
      sc4,
      idrSlice,
    );
    const deltaFrame = concatBytes(sc4, pSlice);

    // When: cifriamo sia il keyframe composito sia il P-slice
    const encryptedKeyframe = await encryptH264AnnexBFrame(sender, keyframe);
    const encryptedDelta = await encryptH264AnnexBFrame(sender, deltaFrame);

    // Then: AUD/SPS/PPS/SEI rimangono intatti in chiaro all'inizio del keyframe per il decoder hardware
    const nonVclPrefix = concatBytes(
      sc4,
      aud,
      sc4,
      sps,
      sc4,
      pps,
      sc4,
      sei,
      sc4,
    );
    expect(encryptedKeyframe.subarray(0, nonVclPrefix.length)).toEqual(
      nonVclPrefix,
    );
    // And: il byte header NALU IDR (0x65) e preservato, mentre il payload e cifrato e privo di start-code spurie
    expect(encryptedKeyframe[nonVclPrefix.length]).toBe(0x65);
    const encryptedIdrEbsp = encryptedKeyframe.subarray(
      nonVclPrefix.length + 1,
    );
    expect(encryptedIdrEbsp).not.toEqual(idrSlice.subarray(1));
    expect(hasForbiddenStartCodeSequence(encryptedIdrEbsp)).toBe(false);

    // And: il P-slice preserva 00 00 00 01 + 0x41 e cifra il payload
    expect(encryptedDelta.subarray(0, 5)).toEqual(
      new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x41]),
    );
    expect(hasForbiddenStartCodeSequence(encryptedDelta.subarray(5))).toBe(
      false,
    );

    // Then: manomissione prima della decifratura viene rifiutata con DecryptionFailed senza inquinare anti-replay
    const tamperedDelta = new Uint8Array(encryptedDelta);
    tamperedDelta[tamperedDelta.length - 1] ^= 0xff;
    await expect(
      decryptH264AnnexBFrame(receiver, tamperedDelta),
    ).rejects.toMatchObject({ code: 'DecryptionFailed' });

    // Then: decifratura ricostruisce entrambi i frame bit-per-bit
    expect(await decryptH264AnnexBFrame(receiver, encryptedKeyframe)).toEqual(
      keyframe,
    );
    expect(await decryptH264AnnexBFrame(receiver, encryptedDelta)).toEqual(
      deltaFrame,
    );

    // Then: replay e input non-Annex-B vengono rifiutati con SFrameError
    await expect(
      decryptH264AnnexBFrame(receiver, encryptedDelta),
    ).rejects.toMatchObject({ code: 'ReplayDetected' });
    await expect(
      encryptH264AnnexBFrame(sender, utf8('not-annex-b')),
    ).rejects.toMatchObject({ code: 'InvalidHeader' });
    await expect(
      decryptH264AnnexBFrame(receiver, utf8('not-annex-b')),
    ).rejects.toMatchObject({ code: 'InvalidHeader' });

    // And: 64 frame multi-slice consecutivi con start code 3B/4B fanno round-trip senza mai emulare start code
    const sc3 = new Uint8Array([0x00, 0x00, 0x01]);
    for (let i = 0; i < 64; i += 1) {
      const slice1 = new Uint8Array([0x65, 0x88, i & 0xff, (i * 7) & 0xff]);
      const slice2 = new Uint8Array([0x41, 0x9a, (i * 13) & 0xff, 0xfe]);
      const multi = concatBytes(sc4, sps, sc3, slice1, sc4, slice2);
      const enc = await encryptH264AnnexBFrame(sender, multi);
      const dec = await decryptH264AnnexBFrame(receiver, enc);
      expect(dec).toEqual(multi);
    }

    sender.dispose();
    receiver.dispose();
  });

  it('cifra e decifra VP8 preservando 10 byte di header su keyframe, 3 byte su delta e passando frame corti', async () => {
    // Given: un keyframe VP8 (bit 0 = 0) e un delta frame VP8 (bit 0 = 1)
    const secret = new Uint8Array(32).fill(0x73);
    const sender = await createSFrameSender(secret, 4);
    const receiver = await createSFrameReceiver(secret, 4);

    const vp8Key = new Uint8Array([
      0x10,
      0x00,
      0x00,
      0x9d,
      0x01,
      0x2a,
      0x80,
      0x02,
      0xe0,
      0x01,
      ...utf8('vp8-keyframe-secret-body'),
    ]);
    const vp8Delta = new Uint8Array([
      0x11,
      0x02,
      0x03,
      ...utf8('vp8-delta-secret-body'),
    ]);
    const tinyDelta = new Uint8Array([0x11, 0x02, 0x03]);

    // When: cifriamo keyframe, delta e frame corto
    const encKey = await encryptVp8Frame(sender, vp8Key, true);
    const encDelta = await encryptVp8Frame(sender, vp8Delta, false);
    const encTiny = await encryptVp8Frame(sender, tinyDelta, false);

    // Then: gli header VP8 sono preservati in chiaro e i payload sono cifrati
    expect(encKey.subarray(0, 10)).toEqual(vp8Key.subarray(0, 10));
    expect(encKey.subarray(10)).not.toEqual(vp8Key.subarray(10));
    expect(encDelta.subarray(0, 3)).toEqual(vp8Delta.subarray(0, 3));
    expect(encDelta.subarray(3)).not.toEqual(vp8Delta.subarray(3));
    expect(encTiny).toEqual(tinyDelta);

    // And: manomissione del payload VP8 viene rifiutata con DecryptionFailed senza sporcare il replay
    const tamperedKey = new Uint8Array(encKey);
    tamperedKey[tamperedKey.length - 1] ^= 0x01;
    await expect(
      decryptVp8Frame(receiver, tamperedKey, true),
    ).rejects.toMatchObject({ code: 'DecryptionFailed' });

    // Then: decifratura ricostruisce esattamente (anche con rilevamento automatico keyframe da bit 0)
    expect(await decryptVp8Frame(receiver, encKey)).toEqual(vp8Key);
    expect(await decryptVp8Frame(receiver, encDelta)).toEqual(vp8Delta);
    expect(await decryptVp8Frame(receiver, encTiny)).toEqual(tinyDelta);

    // And: replay del keyframe gia decifrato viene rifiutato
    await expect(decryptVp8Frame(receiver, encKey)).rejects.toMatchObject({
      code: 'ReplayDetected',
    });

    sender.dispose();
    receiver.dispose();
  });

  it('rileva correttamente H.264 Annex-B, VP8 tramite hint e passthrough sicuro per AV1/VP9/sconosciuti', () => {
    // Given: buffer H.264 4B, H.264 3B, VP8 e AV1 OBU
    const h264Four = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x67, 0x42]);
    const h264Three = new Uint8Array([0x00, 0x00, 0x01, 0x65, 0x88]);
    const vp8Like = new Uint8Array([0x10, 0x00, 0x00, 0x9d, 0x01, 0x2a]);
    const av1Obu = new Uint8Array([0x12, 0x00, 0x0a, 0x0a]);

    // When / Then
    expect(isH264AnnexBFrame(h264Four)).toBe(true);
    expect(isH264AnnexBFrame(h264Three)).toBe(true);
    expect(isH264AnnexBFrame(vp8Like)).toBe(false);

    expect(detectVideoCodecKind(h264Four)).toBe('h264');
    expect(detectVideoCodecKind(h264Three, 'video/VP8')).toBe('h264');
    expect(detectVideoCodecKind(vp8Like, 'video/H264')).toBe('passthrough');
    expect(detectVideoCodecKind(vp8Like, 'video/VP8')).toBe('vp8');
    expect(detectVideoCodecKind(av1Obu, 'video/AV1')).toBe('passthrough');
    expect(detectVideoCodecKind(av1Obu, 'video/VP9')).toBe('passthrough');
    expect(detectVideoCodecKind(av1Obu)).toBe('passthrough');
  });

  it('separa i contatori sender audio/video nel worker, invoca generateKeyFrame su set-sender-key e rate-limita sendKeyFrameRequest su set-receiver-key e UnknownKeyId', async () => {
    // Given: un worker runtime con orologio deterministico e stream encrypt/decrypt video + audio attivi
    let nowMs = 10_000;
    const worker = createSFrameWorkerRuntime({ now: () => nowMs });
    const secret = new Uint8Array(32).fill(0x88);

    const generateKeyFrameVideo = vi.fn().mockResolvedValue(1);
    const generateKeyFrameAudio = vi.fn().mockResolvedValue(1);
    const sendKeyFrameRequestVideo = vi.fn().mockResolvedValue(undefined);
    const sendKeyFrameRequestAudio = vi.fn().mockResolvedValue(undefined);

    let encVideoCtrl!: ReadableStreamDefaultController<EncodedRtcFrameLike>;
    let encAudioCtrl!: ReadableStreamDefaultController<EncodedRtcFrameLike>;
    let decVideoCtrl!: ReadableStreamDefaultController<EncodedRtcFrameLike>;
    const encVideoOut: Uint8Array[] = [];
    const encAudioOut: Uint8Array[] = [];
    const decVideoOut: Uint8Array[] = [];

    const encVideoTransformer: RtcTransformTransformerLike = {
      readable: new ReadableStream({
        start: c => {
          encVideoCtrl = c;
        },
      }),
      writable: new WritableStream({
        write: f => {
          encVideoOut.push(new Uint8Array(f.data));
        },
      }),
      options: { operation: 'encrypt', kind: 'video' },
      generateKeyFrame: generateKeyFrameVideo,
    };
    const encAudioTransformer: RtcTransformTransformerLike = {
      readable: new ReadableStream({
        start: c => {
          encAudioCtrl = c;
        },
      }),
      writable: new WritableStream({
        write: f => {
          encAudioOut.push(new Uint8Array(f.data));
        },
      }),
      options: { operation: 'encrypt', kind: 'audio' },
      generateKeyFrame: generateKeyFrameAudio,
    };
    const decVideoTransformer: RtcTransformTransformerLike = {
      readable: new ReadableStream({
        start: c => {
          decVideoCtrl = c;
        },
      }),
      writable: new WritableStream({
        write: f => {
          decVideoOut.push(new Uint8Array(f.data));
        },
      }),
      options: { operation: 'decrypt', kind: 'video' },
      sendKeyFrameRequest: sendKeyFrameRequestVideo,
    };
    const decAudioTransformer: RtcTransformTransformerLike = {
      readable: new ReadableStream({
        start: c => {
          c.close();
        },
      }),
      writable: new WritableStream({}),
      options: { operation: 'decrypt', kind: 'audio' },
      sendKeyFrameRequest: sendKeyFrameRequestAudio,
    };

    const encVideoTask = worker.handleRtcTransform(encVideoTransformer);
    const encAudioTask = worker.handleRtcTransform(encAudioTransformer);
    const decVideoTask = worker.handleRtcTransform(decVideoTransformer);
    await worker.handleRtcTransform(decAudioTransformer);

    // When: installiamo le chiavi sender e receiver (keyId = 1)
    await worker.handleMessage({
      type: 'set-sender-key',
      epochSecretB64: toBase64Url(secret),
      keyId: 1,
    });
    await worker.handleMessage({
      type: 'set-receiver-key',
      epochSecretB64: toBase64Url(secret),
      keyId: 1,
    });

    // Then: generateKeyFrame e invocato solo sul video encrypt e sendKeyFrameRequest sul video decrypt
    expect(generateKeyFrameVideo).toHaveBeenCalledTimes(1);
    expect(generateKeyFrameAudio).not.toHaveBeenCalled();
    expect(sendKeyFrameRequestVideo).toHaveBeenCalledTimes(1);
    expect(sendKeyFrameRequestAudio).not.toHaveBeenCalled();

    // When: inviamo 5 frame audio e 1 frame video H.264 -> i contatori video restano indipendenti (counter = 0!)
    for (let i = 0; i < 5; i += 1) {
      encAudioCtrl.enqueue({ data: toArrayBuffer(utf8(`audio-${i}`)) });
    }
    const rawH264 = new Uint8Array([
      0x00, 0x00, 0x00, 0x01, 0x65, 0x11, 0x22, 0x33, 0x44,
    ]);
    encVideoCtrl.enqueue({ data: toArrayBuffer(rawH264), type: 'key' });
    await new Promise(resolve => setTimeout(resolve, 25));

    expect(encAudioOut).toHaveLength(5);
    expect(encVideoOut).toHaveLength(1);
    // Dopo 00 00 00 01 65: marker first_mb_in_slice=0 (0x80), poi header SFrame keyId=1 (0x20), ctrLen=1, counter=0x00!
    expect(encVideoOut[0][5]).toBe(0x80);
    const videoEbsp = encVideoOut[0].subarray(6);
    const videoSframe = removeEmulationPreventionBytes(videoEbsp);
    expect(videoSframe[0]).toBe(0x20);
    expect(videoSframe[1]).toBe(0x00);

    // When: lo stream decrypt video riceve frame con UnknownKeyId (keyId=5) entro 1000ms -> rate-limited
    const unknownKeySender = await createSFrameSender(
      await deriveMediaKindEpochSecret(secret, 'video'),
      5,
    );
    const unknownKeyFrame = await encryptH264AnnexBFrame(
      unknownKeySender,
      rawH264,
    );
    nowMs += 400;
    decVideoCtrl.enqueue({ data: toArrayBuffer(unknownKeyFrame), type: 'key' });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(sendKeyFrameRequestVideo).toHaveBeenCalledTimes(1);

    // When: passano >= 1000ms dal precedente keyframe request e arriva un altro UnknownKeyId -> scatta una nuova richiesta
    nowMs += 700;
    const unknownKeyFrame2 = await encryptH264AnnexBFrame(
      unknownKeySender,
      rawH264,
    );
    decVideoCtrl.enqueue({
      data: toArrayBuffer(unknownKeyFrame2),
      type: 'key',
    });
    // Secondo frame fallito subito dopo (entro 1000ms) -> nuovamente rate-limited
    const unknownKeyFrame3 = await encryptH264AnnexBFrame(
      unknownKeySender,
      rawH264,
    );
    decVideoCtrl.enqueue({
      data: toArrayBuffer(unknownKeyFrame3),
      type: 'key',
    });
    // Frame valido cifrato dallo stesso worker -> decifrato correttamente
    decVideoCtrl.enqueue({ data: toArrayBuffer(encVideoOut[0]), type: 'key' });

    encVideoCtrl.close();
    encAudioCtrl.close();
    decVideoCtrl.close();
    await Promise.all([encVideoTask, encAudioTask, decVideoTask]);

    // Then: esattamente 2 richieste keyframe (1 su set-receiver-key + 1 dopo >=1000ms su UnknownKeyId) e frame valido decifrato
    expect(sendKeyFrameRequestVideo).toHaveBeenCalledTimes(2);
    expect(decVideoOut).toEqual([rawH264]);

    // And: dopo la chiusura dello stream, un successivo set-sender-key non chiama piu generateKeyFrame su stream chiusi
    await worker.handleMessage({
      type: 'set-sender-key',
      epochSecretB64: toBase64Url(new Uint8Array(32).fill(0x99)),
      keyId: 2,
    });
    expect(generateKeyFrameVideo).toHaveBeenCalledTimes(1);
    unknownKeySender.dispose();
    worker.dispose();
  });

  it('gestisce set-video-codec nel worker per VP8 e passthrough sicuro per AV1 rimanendo fail-closed prima della chiave', async () => {
    // Given: un worker configurato su VP8 e poi AV1
    const worker = createSFrameWorkerRuntime();
    const secret = new Uint8Array(32).fill(0x61);
    const vp8Key = new Uint8Array([
      0x10,
      0x00,
      0x00,
      0x9d,
      0x01,
      0x2a,
      0x80,
      0x02,
      0xe0,
      0x01,
      ...utf8('vp8-worker-frame'),
    ]);
    const av1Frame = new Uint8Array([0x12, 0x00, 0x0a, 0x0b, 0x0c, 0x0d]);

    await worker.handleMessage({ type: 'set-video-codec', codec: 'video/AV1' });

    // When: arriva un frame AV1 PRIMA che sia installata la chiave -> fail-closed (scartato!)
    const droppedAv1 = await collectStreamFrames(
      [{ data: toArrayBuffer(av1Frame), type: 'key' }],
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'encrypt', kind: 'video' },
        }),
    );
    expect(droppedAv1).toEqual([]);

    // When: installiamo le chiavi -> AV1 passa in passthrough sicuro (DTLS-SRTP), VP8 cifra/decifra preservando header
    await worker.handleMessage({
      type: 'set-sender-key',
      epochSecretB64: toBase64Url(secret),
      keyId: 0,
    });
    await worker.handleMessage({
      type: 'set-receiver-key',
      epochSecretB64: toBase64Url(secret),
      keyId: 0,
    });

    const passedAv1 = await collectStreamFrames(
      [{ data: toArrayBuffer(av1Frame), type: 'key' }],
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'encrypt', kind: 'video' },
        }),
    );
    expect(passedAv1).toEqual([av1Frame]);

    await worker.handleMessage({ type: 'set-video-codec', codec: 'video/VP8' });
    const encryptedVp8 = await collectStreamFrames(
      [{ data: toArrayBuffer(vp8Key), type: 'key' }],
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'encrypt', kind: 'video' },
        }),
    );
    expect(encryptedVp8).toHaveLength(1);
    expect(encryptedVp8[0].subarray(0, 10)).toEqual(vp8Key.subarray(0, 10));
    expect(encryptedVp8[0].subarray(10)).not.toEqual(vp8Key.subarray(10));

    const decryptedVp8 = await collectStreamFrames(
      [{ data: toArrayBuffer(encryptedVp8[0]), type: 'key' }],
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'decrypt', kind: 'video' },
        }),
    );
    expect(decryptedVp8).toEqual([vp8Key]);
    worker.dispose();
  });

  it('rende attachToSender e attachToReceiver idempotenti, passa kind e setVideoCodec al worker (RC-6)', () => {
    // Given: Worker e RTCRtpScriptTransform finti
    const postedMessages: unknown[] = [];
    const terminateSpy = vi.fn();
    class FakeWorker {
      postMessage = (msg: unknown) => {
        postedMessages.push(msg);
      };
      terminate = terminateSpy;
    }
    const transformCalls: Array<{
      worker: unknown;
      options: { operation: string; kind?: string } | undefined;
    }> = [];
    class FakeRtcRtpScriptTransform {
      constructor(
        worker: unknown,
        options?: { operation: string; kind?: string },
      ) {
        transformCalls.push({ worker, options });
      }
    }
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('RTCRtpScriptTransform', FakeRtcRtpScriptTransform);

    const adapter = createBrowserWebRtcAdapter();
    const handle = adapter.createSFrameTransform();
    expect(handle).toBeDefined();

    const audioSender = { track: { kind: 'audio' } } as unknown as RTCRtpSender;
    const emptyVideoSender = { track: null } as unknown as RTCRtpSender;
    const videoReceiver = {
      track: { kind: 'video' },
    } as unknown as RTCRtpReceiver;

    // When: colleghiamo lo stesso sender e receiver due volte e impostiamo il codec video
    expect(handle!.attachToSender(audioSender)).toBe(true);
    expect(handle!.attachToSender(audioSender)).toBe(true);
    expect(handle!.attachToSender(emptyVideoSender)).toBe(true);
    expect(handle!.attachToReceiver(videoReceiver)).toBe(true);
    expect(handle!.attachToReceiver(videoReceiver)).toBe(true);
    handle!.setVideoCodec?.('video/H264');

    // Then: il transform viene istanziato una sola volta per endpoint con il kind corretto
    expect(transformCalls).toHaveLength(3);
    expect(transformCalls[0].options).toEqual({
      operation: 'encrypt',
      kind: 'audio',
    });
    expect(transformCalls[1].options).toEqual({
      operation: 'encrypt',
      kind: 'video',
    });
    expect(transformCalls[2].options).toEqual({
      operation: 'decrypt',
      kind: 'video',
    });
    expect(postedMessages).toContainEqual({
      type: 'set-video-codec',
      codec: 'video/H264',
    });

    // When: chiudiamo l'handle
    handle!.close();

    // Then: ulteriori attach restituiscono false e il worker e terminato
    expect(handle!.attachToSender(audioSender)).toBe(false);
    expect(handle!.attachToReceiver(videoReceiver)).toBe(false);
    expect(terminateSpy).toHaveBeenCalledTimes(1);
  });

  it('comprime e decomprime SDP con deflate-raw (z1:) e degrada in identita se CompressionStream manca (RC-11)', async () => {
    // Given: un SDP WebRTC realistico con candidati e codec
    const sampleSdp = [
      'v=0',
      'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      'a=group:BUNDLE 0 1',
      'a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
      ...Array.from(
        { length: 18 },
        (_, i) =>
          `a=rtpmap:${96 + i} H264/90000\r\na=fmtp:${96 + i} level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f`,
      ),
    ].join('\r\n');

    // When: comprimiamo e decomprimiamo in runtime con CompressionStream
    const compressed = await compressTextDeflateB64(sampleSdp);
    const restored = await decompressTextDeflateB64(compressed);

    // Then: payload compresso inizia con z1:, e sensibilmente piu corto e fa round-trip esatto
    expect(compressed.startsWith(DEFLATE_B64_PREFIX)).toBe(true);
    expect(compressed.length).toBeLessThan(sampleSdp.length);
    expect(restored).toBe(sampleSdp);

    // And: payload non compresso legacy passa inalterato
    expect(await decompressTextDeflateB64(sampleSdp)).toBe(sampleSdp);

    // When: CompressionStream non e disponibile (es. JSDOM/runtime legacy)
    vi.stubGlobal('CompressionStream', undefined);
    const fallback = await compressTextDeflateB64(sampleSdp);

    // Then: fallback identita pulito senza errori
    expect(fallback).toBe(sampleSdp);
  });

  it('mappa NotAllowedError di getDisplayMedia al messaggio italiano atteso', async () => {
    // Given: navigator.mediaDevices.getDisplayMedia che rifiuta con NotAllowedError
    const denied = new Error('Permission denied by user');
    denied.name = 'NotAllowedError';
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getDisplayMedia: vi.fn().mockRejectedValue(denied),
      },
    });
    const adapter = createBrowserWebRtcAdapter();

    // When / Then
    expect(adapter.supportsDisplayMedia?.()).toBe(true);
    await expect(adapter.getDisplayMedia?.()).rejects.toThrow(
      'Condivisione schermo annullata o non consentita.',
    );
  });

  it('risolve il codec video per-frame tramite payloadType (PT 96 VP8, PT 98 VP9, PT 45 AV1, PT 102 H264) senza corrompere VP9/AV1 anche con primaryCodec VP8 (A3)', async () => {
    // Given: worker con chiavi sender/receiver e mappa PT completa con primaryCodec='VP8'
    const worker = createSFrameWorkerRuntime();
    const secret = new Uint8Array(32).fill(0x5c);

    await worker.handleMessage({
      type: 'set-sender-key',
      epochSecretB64: toBase64Url(secret),
      keyId: 2,
    });
    await worker.handleMessage({
      type: 'set-receiver-key',
      epochSecretB64: toBase64Url(secret),
      keyId: 2,
    });
    await worker.handleMessage({
      type: 'set-video-codec-map',
      codecMap: {
        96: 'VP8',
        98: 'VP9',
        45: 'AV1',
        102: 'H264',
      },
      primaryCodec: 'VP8',
    });

    const vp8Key = new Uint8Array([
      0x10,
      0x00,
      0x00,
      0x9d,
      0x01,
      0x2a,
      0x80,
      0x02,
      0xe0,
      0x01,
      ...utf8('vp8-pt96-keyframe-payload'),
    ]);
    const vp9Key = new Uint8Array([
      0x82,
      0x49,
      0x83,
      0x42,
      0x00,
      0x77,
      0xf0,
      0x43,
      0x71,
      0xaa,
      ...utf8('vp9-pt98-keyframe-untouched'),
    ]);
    const av1Key = new Uint8Array([
      0x12,
      0x00,
      0x0a,
      0x0b,
      0x00,
      0x00,
      0x00,
      0x42,
      ...utf8('av1-pt45-obu-untouched'),
    ]);
    const h264Key = concatBytes(
      new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xe0, 0x1e]),
      new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x3c, 0x80]),
      new Uint8Array([
        0x00,
        0x00,
        0x00,
        0x01,
        0x65,
        0x88,
        0x84,
        ...utf8('h264-pt102-idr-slice'),
      ]),
    );
    const vp8Delta = new Uint8Array([
      0x11,
      0x02,
      0x03,
      ...utf8('vp8-pt96-delta-payload'),
    ]);
    const vp9Delta = new Uint8Array([
      0x87,
      0x10,
      0x20,
      0x30,
      ...utf8('vp9-pt98-delta-untouched'),
    ]);
    const fallbackVp8UnmappedPt = new Uint8Array([
      0x11,
      0x04,
      0x05,
      ...utf8('vp8-fallback-unmapped-pt'),
    ]);
    const fallbackVp8NoMetadata = new Uint8Array([
      0x11,
      0x06,
      0x07,
      ...utf8('vp8-fallback-no-metadata'),
    ]);

    const makeFrame = (
      bytes: Uint8Array,
      type: 'key' | 'delta',
      payloadType?: number,
    ): EncodedRtcFrameLike => ({
      data: toArrayBuffer(bytes),
      type,
      ...(payloadType !== undefined
        ? { getMetadata: () => ({ payloadType }) }
        : {}),
    });

    const inputFrames: Array<{
      bytes: Uint8Array;
      type: 'key' | 'delta';
      pt?: number;
    }> = [
      { bytes: vp8Key, type: 'key', pt: 96 },
      { bytes: vp9Key, type: 'key', pt: 98 },
      { bytes: av1Key, type: 'key', pt: 45 },
      { bytes: h264Key, type: 'key', pt: 102 },
      { bytes: vp8Delta, type: 'delta', pt: 96 },
      { bytes: vp9Delta, type: 'delta', pt: 98 },
      { bytes: fallbackVp8UnmappedPt, type: 'delta', pt: 111 },
      { bytes: fallbackVp8NoMetadata, type: 'delta' },
    ];

    // When: tutti i frame misti attraversano encrypt e poi decrypt sullo stesso stream video
    const encrypted = await collectStreamFrames(
      inputFrames.map(entry => makeFrame(entry.bytes, entry.type, entry.pt)),
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'encrypt', kind: 'video' },
        }),
    );

    // Then: VP8 (PT 96 + fallback) e H.264 (PT 102) sono cifrati preservando gli header; VP9 (PT 98) e AV1 (PT 45) passano intatti
    expect(encrypted).toHaveLength(inputFrames.length);
    // PT 96 VP8 keyframe
    expect(encrypted[0].subarray(0, 10)).toEqual(vp8Key.subarray(0, 10));
    expect(encrypted[0].subarray(10)).not.toEqual(vp8Key.subarray(10));
    // PT 98 VP9 keyframe -> passthrough integrale (nessuna corruzione!)
    expect(encrypted[1]).toEqual(vp9Key);
    // PT 45 AV1 keyframe -> passthrough integrale (nessuna corruzione!)
    expect(encrypted[2]).toEqual(av1Key);
    // PT 102 H.264 Annex-B -> SPS/PPS + 0x65 preservati, payload IDR cifrato senza start-code spurie
    const h264PrefixLen = 8 + 8 + 5;
    expect(encrypted[3].subarray(0, h264PrefixLen)).toEqual(
      h264Key.subarray(0, h264PrefixLen),
    );
    expect(encrypted[3].subarray(h264PrefixLen)).not.toEqual(
      h264Key.subarray(h264PrefixLen),
    );
    expect(
      hasForbiddenStartCodeSequence(encrypted[3].subarray(h264PrefixLen)),
    ).toBe(false);
    // PT 96 VP8 delta
    expect(encrypted[4].subarray(0, 3)).toEqual(vp8Delta.subarray(0, 3));
    expect(encrypted[4].subarray(3)).not.toEqual(vp8Delta.subarray(3));
    // PT 98 VP9 delta -> passthrough integrale
    expect(encrypted[5]).toEqual(vp9Delta);
    // PT 111 non mappato -> fallback su primaryCodec='VP8'
    expect(encrypted[6].subarray(0, 3)).toEqual(
      fallbackVp8UnmappedPt.subarray(0, 3),
    );
    expect(encrypted[6].subarray(3)).not.toEqual(
      fallbackVp8UnmappedPt.subarray(3),
    );
    // Senza getMetadata -> fallback su primaryCodec='VP8'
    expect(encrypted[7].subarray(0, 3)).toEqual(
      fallbackVp8NoMetadata.subarray(0, 3),
    );
    expect(encrypted[7].subarray(3)).not.toEqual(
      fallbackVp8NoMetadata.subarray(3),
    );

    const decrypted = await collectStreamFrames(
      encrypted.map((bytes, index) =>
        makeFrame(bytes, inputFrames[index].type, inputFrames[index].pt),
      ),
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'decrypt', kind: 'video' },
        }),
    );

    // Then: il ricevitore decifra/ricostruisce bit-per-bit tutti e 8 i frame
    expect(decrypted).toEqual(inputFrames.map(entry => entry.bytes));

    // And: detectVideoCodecKind mantiene VP9 e AV1 in passthrough anche su buffer con prefisso 00 00 01
    const trickyBytes = new Uint8Array([0x00, 0x00, 0x01, 0x65, 0xaa]);
    expect(detectVideoCodecKind(trickyBytes, 'VP9')).toBe('passthrough');
    expect(detectVideoCodecKind(trickyBytes, 'AV1')).toBe('passthrough');

    // When: una rinegoziazione sostituisce la mappa PT (es. PT 96 ora è VP9) -> le vecchie voci non restano stale
    await worker.handleMessage({
      type: 'set-video-codec-map',
      codecMap: { 96: 'VP9' },
      primaryCodec: 'VP9',
    });
    const renegotiatedPt96 = await collectStreamFrames(
      [makeFrame(vp9Key, 'key', 96)],
      (readable, writable) =>
        worker.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'encrypt', kind: 'video' },
        }),
    );
    expect(renegotiatedPt96).toEqual([vp9Key]);
    worker.dispose();
  });

  it('applica set-video-codec-map in modo sincrono eliminando la race con set-sender-key e invocando generateKeyFrame in entrambi gli ordini (A3)', async () => {
    // Given (Ordine 1): set-sender-key avviato (HKDF async) e set-video-codec-map arrivato prima che HKDF completi
    const secret = new Uint8Array(32).fill(0x6d);
    const vp8Key = new Uint8Array([
      0x10,
      0x00,
      0x00,
      0x9d,
      0x01,
      0x2a,
      0x80,
      0x02,
      0xe0,
      0x01,
      ...utf8('first-keyframe-must-be-encrypted'),
    ]);

    const workerRaceFirst = createSFrameWorkerRuntime();
    let raceEncCtrl!: ReadableStreamDefaultController<EncodedRtcFrameLike>;
    const raceEncOut: Uint8Array[] = [];
    const generateKeyFrameRace = vi.fn(() => {
      // Simula l'encoder WebRTC che emette immediatamente il primo keyframe appena set-sender-key lo richiede
      raceEncCtrl.enqueue({
        data: toArrayBuffer(vp8Key),
        type: 'key',
        getMetadata: () => ({ payloadType: 96 }),
      });
    });

    const raceEncTask = workerRaceFirst.handleRtcTransform({
      readable: new ReadableStream({
        start: ctrl => {
          raceEncCtrl = ctrl;
        },
      }),
      writable: new WritableStream({
        write: frame => {
          raceEncOut.push(new Uint8Array(frame.data));
        },
      }),
      options: { operation: 'encrypt', kind: 'video' },
      generateKeyFrame: generateKeyFrameRace,
    });

    // When: set-sender-key parte senza await e subito dopo (stesso tick) arriva set-video-codec-map
    const pendingSenderKey = workerRaceFirst.handleMessage({
      type: 'set-sender-key',
      epochSecretB64: toBase64Url(secret),
      keyId: 3,
    });
    void workerRaceFirst.handleMessage({
      type: 'set-video-codec-map',
      codecMap: { 96: 'VP8', 98: 'VP9' },
      primaryCodec: 'VP8',
    });
    await pendingSenderKey;
    raceEncCtrl.close();
    await raceEncTask;

    // Then: generateKeyFrame è stato invocato 1 volta e il primo keyframe è già cifrato VP8 (mai passthrough in chiaro)
    expect(generateKeyFrameRace).toHaveBeenCalledTimes(1);
    expect(raceEncOut).toHaveLength(1);
    expect(raceEncOut[0].subarray(0, 10)).toEqual(vp8Key.subarray(0, 10));
    expect(raceEncOut[0].subarray(10)).not.toEqual(vp8Key.subarray(10));

    // And: un receiver con la stessa chiave e mappa codec decifra quel primo keyframe bit-per-bit
    await workerRaceFirst.handleMessage({
      type: 'set-receiver-key',
      epochSecretB64: toBase64Url(secret),
      keyId: 3,
    });
    const raceDecrypted = await collectStreamFrames(
      [
        {
          data: toArrayBuffer(raceEncOut[0]),
          type: 'key',
          getMetadata: () => ({ payloadType: 96 }),
        },
      ],
      (readable, writable) =>
        workerRaceFirst.handleRtcTransform({
          readable,
          writable,
          options: { operation: 'decrypt', kind: 'video' },
        }),
    );
    expect(raceDecrypted).toEqual([vp8Key]);
    workerRaceFirst.dispose();

    // Given (Ordine 2): set-sender-key completa PRIMA che arrivi alcun codec hint
    const workerKeyFirst = createSFrameWorkerRuntime();
    let lateEncCtrl!: ReadableStreamDefaultController<EncodedRtcFrameLike>;
    const generateKeyFrameLate = vi.fn().mockResolvedValue(1);
    const lateEncTask = workerKeyFirst.handleRtcTransform({
      readable: new ReadableStream({
        start: ctrl => {
          lateEncCtrl = ctrl;
        },
      }),
      writable: new WritableStream({}),
      options: { operation: 'encrypt', kind: 'video' },
      generateKeyFrame: generateKeyFrameLate,
    });

    await workerKeyFirst.handleMessage({
      type: 'set-sender-key',
      epochSecretB64: toBase64Url(secret),
      keyId: 4,
    });
    expect(generateKeyFrameLate).toHaveBeenCalledTimes(1);

    // When: set-video-codec-map transita da vuoto a codec reale con videoSender già installato
    void workerKeyFirst.handleMessage({
      type: 'set-video-codec-map',
      codecMap: { 96: 'VP8', 98: 'VP9' },
      primaryCodec: 'VP8',
    });

    // Then: generateKeyFrame viene invocato sincronamente per produrre un keyframe pulito sotto il nuovo codec
    expect(generateKeyFrameLate).toHaveBeenCalledTimes(2);

    // When: un secondo set-video-codec-map aggiorna una mappa già popolata -> nessuno spam di generateKeyFrame
    void workerKeyFirst.handleMessage({
      type: 'set-video-codec-map',
      codecMap: { 96: 'VP8', 98: 'VP9', 102: 'H264' },
      primaryCodec: 'VP8',
    });
    expect(generateKeyFrameLate).toHaveBeenCalledTimes(2);

    lateEncCtrl.close();
    await lateEncTask;
    workerKeyFirst.dispose();

    // Given (Ordine 3): legacy set-video-codec dopo set-sender-key
    const workerLegacyCodec = createSFrameWorkerRuntime();
    let legacyCtrl!: ReadableStreamDefaultController<EncodedRtcFrameLike>;
    const generateKeyFrameLegacy = vi.fn().mockResolvedValue(1);
    const legacyTask = workerLegacyCodec.handleRtcTransform({
      readable: new ReadableStream({
        start: ctrl => {
          legacyCtrl = ctrl;
        },
      }),
      writable: new WritableStream({}),
      options: { operation: 'encrypt', kind: 'video' },
      generateKeyFrame: generateKeyFrameLegacy,
    });
    await workerLegacyCodec.handleMessage({
      type: 'set-sender-key',
      epochSecretB64: toBase64Url(secret),
      keyId: 5,
    });
    expect(generateKeyFrameLegacy).toHaveBeenCalledTimes(1);

    // When: set-video-codec transita da undefined a 'VP8'
    void workerLegacyCodec.handleMessage({
      type: 'set-video-codec',
      codec: 'VP8',
    });

    // Then: generateKeyFrame scatta subito in modo sincrono
    expect(generateKeyFrameLegacy).toHaveBeenCalledTimes(2);
    legacyCtrl.close();
    await legacyTask;
    workerLegacyCodec.dispose();
  });

  it('inoltra event.transceiver come 4° argomento di onTrack, invia setVideoCodecMap e impedisce assegnazioni doppie su sender.transform (A3)', () => {
    // Given: RTCPeerConnection, Worker e RTCRtpScriptTransform finti (con sender.transform write-once come Chromium/Safari)
    const capturedConfigs: unknown[] = [];
    const pcCallbacks: {
      ontrack: ((event: RTCTrackEvent) => void) | null;
    } = { ontrack: null };
    class FakePeerConnection {
      connectionState: RTCPeerConnectionState = 'new';
      signalingState: RTCSignalingState = 'stable';
      onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null =
        null;
      onconnectionstatechange: (() => void) | null = null;
      onnegotiationneeded: (() => void) | null = null;
      set ontrack(handler: ((event: RTCTrackEvent) => void) | null) {
        pcCallbacks.ontrack = handler;
      }
      constructor(config: RTCConfiguration) {
        capturedConfigs.push(config);
      }
      close = vi.fn();
    }

    const postedMessages: unknown[] = [];
    class FakeWorker {
      postMessage = (msg: unknown) => {
        postedMessages.push(msg);
      };
      terminate = vi.fn();
    }
    class FakeRtcRtpScriptTransform {
      readonly worker: unknown;
      readonly options: { operation: string; kind?: string } | undefined;
      constructor(
        worker: unknown,
        options?: { operation: string; kind?: string },
      ) {
        this.worker = worker;
        this.options = options;
      }
    }

    vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('RTCRtpScriptTransform', FakeRtcRtpScriptTransform);

    const adapter = createBrowserWebRtcAdapter();
    const pcPort = adapter.createPeerConnection([]);
    const onTrackSpy = vi.fn();
    pcPort.onTrack(onTrackSpy);

    const fakeTrack = { kind: 'video', id: 'remote-v1' } as MediaStreamTrack;
    const fakeStreams = [{} as MediaStream];
    const fakeReceiver = { track: fakeTrack } as RTCRtpReceiver;
    let transformAssignments = 0;
    const writeOnceSender = {
      track: null as MediaStreamTrack | null,
      _transform: undefined as unknown,
      get transform() {
        return this._transform;
      },
      set transform(value: unknown) {
        if (transformAssignments > 0) {
          throw new DOMException(
            'Transform already set on RTCRtpSender',
            'InvalidStateError',
          );
        }
        transformAssignments += 1;
        this._transform = value;
      },
    };
    const fakeTransceiver = {
      mid: '1',
      sender: writeOnceSender as unknown as RTCRtpSender,
      receiver: fakeReceiver,
    } as unknown as RTCRtpTransceiver;

    // When: il browser emette ontrack con transceiver e attacchiamo SFrame prima e dopo replaceTrack
    pcCallbacks.ontrack?.({
      track: fakeTrack,
      streams: fakeStreams,
      receiver: fakeReceiver,
      transceiver: fakeTransceiver,
    } as unknown as RTCTrackEvent);

    const handle = adapter.createSFrameTransform();
    expect(handle).toBeDefined();
    handle!.setVideoCodecMap?.(
      { 96: 'VP8', 98: 'VP9', 45: 'AV1', 102: 'H264' },
      'VP8',
    );
    const firstAttach = handle!.attachToSender(fakeTransceiver.sender, 'video');
    // Simula replaceTrack tardivo seguito da un secondo attachToSender sullo stesso sender
    writeOnceSender.track = {
      kind: 'video',
      id: 'local-v1',
    } as MediaStreamTrack;
    const secondAttach = handle!.attachToSender(
      fakeTransceiver.sender,
      'video',
    );

    // Then: onTrack riceve transceiver come 4° argomento, encodedInsertableStreams NON è abilitato con RTCRtpScriptTransform,
    // set-video-codec-map viene postato al worker e sender.transform viene assegnato una sola volta senza InvalidStateError
    expect(onTrackSpy).toHaveBeenCalledTimes(1);
    expect(onTrackSpy).toHaveBeenCalledWith(
      fakeTrack,
      fakeStreams,
      fakeReceiver,
      fakeTransceiver,
    );
    expect(capturedConfigs[0]).not.toHaveProperty('encodedInsertableStreams');
    expect(postedMessages).toContainEqual({
      type: 'set-video-codec-map',
      codecMap: { 96: 'VP8', 98: 'VP9', 45: 'AV1', 102: 'H264' },
      primaryCodec: 'VP8',
    });
    expect(firstAttach).toBe(true);
    expect(secondAttach).toBe(true);
    expect(transformAssignments).toBe(1);

    handle!.close();
    pcPort.close();
  });

  it('supporta il fallback legacy createEncodedStreams in modo idempotente con setVideoCodecMap quando RTCRtpScriptTransform manca (A3)', async () => {
    // Given: ambiente senza RTCRtpScriptTransform ma con RTCRtpSender/Receiver.prototype.createEncodedStreams
    const capturedConfigs: unknown[] = [];
    class FakeLegacyPeerConnection {
      connectionState: RTCPeerConnectionState = 'new';
      signalingState: RTCSignalingState = 'stable';
      constructor(config: RTCConfiguration) {
        capturedConfigs.push(config);
      }
      close = vi.fn();
    }
    class FakeLegacyRtpSender {
      createEncodedStreams() {
        return {
          readable: new ReadableStream<EncodedRtcFrameLike>(),
          writable: new WritableStream<EncodedRtcFrameLike>(),
        };
      }
    }
    class FakeLegacyRtpReceiver {
      createEncodedStreams() {
        return {
          readable: new ReadableStream<EncodedRtcFrameLike>(),
          writable: new WritableStream<EncodedRtcFrameLike>(),
        };
      }
    }

    vi.stubGlobal('RTCPeerConnection', FakeLegacyPeerConnection);
    vi.stubGlobal('RTCRtpScriptTransform', undefined);
    vi.stubGlobal('RTCRtpSender', FakeLegacyRtpSender);
    vi.stubGlobal('RTCRtpReceiver', FakeLegacyRtpReceiver);

    const adapter = createBrowserWebRtcAdapter();
    expect(adapter.supportsSFrame()).toBe(true);
    const pcPort = adapter.createPeerConnection([]);
    expect(capturedConfigs[0]).toMatchObject({
      encodedInsertableStreams: true,
    });

    const handle = adapter.createSFrameTransform();
    expect(handle).toBeDefined();

    const secret = new Uint8Array(32).fill(0x7e);
    const vp8Key = new Uint8Array([
      0x10,
      0x00,
      0x00,
      0x9d,
      0x01,
      0x2a,
      0x80,
      0x02,
      0xe0,
      0x01,
      ...utf8('legacy-vp8-frame'),
    ]);
    const vp9Key = new Uint8Array([
      0x82,
      0x49,
      0x83,
      0x42,
      0x00,
      ...utf8('legacy-vp9-frame'),
    ]);

    let txCtrl!: ReadableStreamDefaultController<EncodedRtcFrameLike>;
    const wirePayloads: Uint8Array[] = [];
    let rxCtrl!: ReadableStreamDefaultController<EncodedRtcFrameLike>;
    const decodedPayloads: Uint8Array[] = [];

    const createSenderStreams = vi.fn(() => ({
      readable: new ReadableStream<EncodedRtcFrameLike>({
        start: ctrl => {
          txCtrl = ctrl;
        },
      }),
      writable: new WritableStream<EncodedRtcFrameLike>({
        write: frame => {
          const snapshot = new Uint8Array(frame.data).slice();
          wirePayloads.push(snapshot);
          rxCtrl.enqueue({
            data: toArrayBuffer(snapshot),
            type: frame.type,
            getMetadata: frame.getMetadata,
          });
        },
      }),
    }));
    const createReceiverStreams = vi.fn(() => ({
      readable: new ReadableStream<EncodedRtcFrameLike>({
        start: ctrl => {
          rxCtrl = ctrl;
        },
      }),
      writable: new WritableStream<EncodedRtcFrameLike>({
        write: frame => {
          decodedPayloads.push(new Uint8Array(frame.data));
        },
      }),
    }));

    const legacySender = {
      track: { kind: 'video' },
      createEncodedStreams: createSenderStreams,
    } as unknown as RTCRtpSender;
    const legacyReceiver = {
      track: { kind: 'video' },
      createEncodedStreams: createReceiverStreams,
    } as unknown as RTCRtpReceiver;

    // When: configuriamo chiavi, mappa codec e agganciamo sender/receiver due volte ciascuno
    handle!.setSenderKey(secret, 1);
    handle!.setReceiverKey(secret, 1);
    handle!.setVideoCodecMap?.({ 96: 'VP8', 98: 'VP9' }, 'VP8');
    expect(handle!.attachToSender(legacySender)).toBe(true);
    expect(handle!.attachToSender(legacySender)).toBe(true);
    expect(handle!.attachToReceiver(legacyReceiver)).toBe(true);
    expect(handle!.attachToReceiver(legacyReceiver)).toBe(true);

    // Attendi il completamento dell'HKDF async di setSenderKey/setReceiverKey
    await new Promise(resolve => setTimeout(resolve, 30));

    txCtrl.enqueue({
      data: toArrayBuffer(vp8Key),
      type: 'key',
      getMetadata: () => ({ payloadType: 96 }),
    });
    txCtrl.enqueue({
      data: toArrayBuffer(vp9Key),
      type: 'key',
      getMetadata: () => ({ payloadType: 98 }),
    });
    txCtrl.close();
    await new Promise(resolve => setTimeout(resolve, 30));
    rxCtrl.close();
    await new Promise(resolve => setTimeout(resolve, 20));

    // Then: createEncodedStreams è stato invocato 1 sola volta per endpoint, VP8 cifrato e decifrato, VP9 intatto
    expect(createSenderStreams).toHaveBeenCalledTimes(1);
    expect(createReceiverStreams).toHaveBeenCalledTimes(1);
    expect(wirePayloads).toHaveLength(2);
    expect(wirePayloads[0].subarray(0, 10)).toEqual(vp8Key.subarray(0, 10));
    expect(wirePayloads[0].subarray(10)).not.toEqual(vp8Key.subarray(10));
    expect(wirePayloads[1]).toEqual(vp9Key);
    expect(decodedPayloads).toEqual([vp8Key, vp9Key]);

    handle!.close();
    expect(handle!.attachToSender(legacySender)).toBe(false);
    expect(handle!.attachToReceiver(legacyReceiver)).toBe(false);
    pcPort.close();
  });

  it('isola crittograficamente i ruoli audio, video e screen in deriveMediaKindEpochSecret e sframeWorker concorrente (#33)', async () => {
    // Given: un segreto d'epoca condiviso da 32 byte
    const baseSecret = new Uint8Array(32).fill(0x5a);
    const [audioSecret, videoSecret, screenSecret] = await Promise.all([
      deriveMediaKindEpochSecret(baseSecret, 'audio'),
      deriveMediaKindEpochSecret(baseSecret, 'video'),
      deriveMediaKindEpochSecret(baseSecret, 'screen'),
    ]);

    // Then: le 3 sottochiavi derivate sono distinte a coppie e non decifrano frame di ruoli diversi
    expect(screenSecret).toHaveLength(32);
    expect(screenSecret).not.toEqual(audioSecret);
    expect(screenSecret).not.toEqual(videoSecret);
    expect(videoSecret).not.toEqual(audioSecret);

    const screenSender = await createSFrameSender(screenSecret, 2);
    const videoReceiver = await createSFrameReceiver(videoSecret, 2);
    const screenReceiver = await createSFrameReceiver(screenSecret, 2);
    const sampleScreenPayload = utf8('screen-frame-secret-0');
    const encryptedScreen =
      await screenSender.encryptFrame(sampleScreenPayload);
    await expect(videoReceiver.decryptFrame(encryptedScreen)).rejects.toThrow(
      SFrameError,
    );
    expect(await screenReceiver.decryptFrame(encryptedScreen)).toEqual(
      sampleScreenPayload,
    );
    screenSender.dispose();
    videoReceiver.dispose();
    screenReceiver.dispose();

    // Given: due runtime sframeWorker (mittente e destinatario) con 3 trasformazioni concorrenti: audio, video (camera) e screen
    const txRuntime = createSFrameWorkerRuntime();
    const rxRuntime = createSFrameWorkerRuntime();
    const b64Secret = toBase64Url(baseSecret);
    await txRuntime.handleMessage({
      type: 'set-sender-key',
      epochSecretB64: b64Secret,
      keyId: 3,
    });
    await rxRuntime.handleMessage({
      type: 'set-receiver-key',
      epochSecretB64: b64Secret,
      keyId: 3,
    });
    await txRuntime.handleMessage({ type: 'set-video-codec', codec: 'VP8' });
    await rxRuntime.handleMessage({ type: 'set-video-codec', codec: 'VP8' });

    const makeChannel = (kind: 'audio' | 'video' | 'screen') => {
      let txCtrl!: ReadableStreamDefaultController<EncodedRtcFrameLike>;
      let rxCtrl!: ReadableStreamDefaultController<EncodedRtcFrameLike>;
      const encryptedWire: Uint8Array[] = [];
      const decryptedOut: Uint8Array[] = [];
      const generateKeyFrame = vi.fn();
      const sendKeyFrameRequest = vi.fn();

      const txDone = txRuntime.handleRtcTransform({
        readable: new ReadableStream<EncodedRtcFrameLike>({
          start: ctrl => {
            txCtrl = ctrl;
          },
        }),
        writable: new WritableStream<EncodedRtcFrameLike>({
          write: frame => {
            const copy = new Uint8Array(frame.data).slice();
            encryptedWire.push(copy);
            rxCtrl.enqueue({
              data: toArrayBuffer(copy),
              type: frame.type,
              getMetadata: frame.getMetadata,
            });
          },
        }),
        options: { operation: 'encrypt', kind },
        generateKeyFrame,
      });

      const rxDone = rxRuntime.handleRtcTransform({
        readable: new ReadableStream<EncodedRtcFrameLike>({
          start: ctrl => {
            rxCtrl = ctrl;
          },
        }),
        writable: new WritableStream<EncodedRtcFrameLike>({
          write: frame => {
            decryptedOut.push(new Uint8Array(frame.data));
          },
        }),
        options: { operation: 'decrypt', kind },
        sendKeyFrameRequest,
      });

      return {
        txCtrl,
        rxCtrl,
        txDone,
        rxDone,
        encryptedWire,
        decryptedOut,
        generateKeyFrame,
        sendKeyFrameRequest,
      };
    };

    const audioCh = makeChannel('audio');
    const camCh = makeChannel('video');
    const screenCh = makeChannel('screen');

    const audioFrame = utf8('opus-packet-1');
    const camKey = new Uint8Array([
      0x10,
      0x00,
      0x00,
      0x9d,
      0x01,
      0x2a,
      0x80,
      0x02,
      0xe0,
      0x01,
      ...utf8('camera-vp8-keyframe'),
    ]);
    const camDelta = new Uint8Array([
      0x11,
      0x00,
      0x00,
      ...utf8('camera-vp8-delta'),
    ]);
    const screenKey = new Uint8Array([
      0x10,
      0x00,
      0x00,
      0x9d,
      0x01,
      0x2a,
      0x80,
      0x02,
      0xe0,
      0x01,
      ...utf8('screen-vp8-keyframe'),
    ]);
    const screenDelta = new Uint8Array([
      0x11,
      0x00,
      0x00,
      ...utf8('screen-vp8-delta'),
    ]);

    // When: inviamo simultaneamente frame audio, camera (type='key'/'delta') e screen (type='key'/'delta')
    // Nota: anche con frame.type === 'key' | 'delta', resolveFrameMediaKind DEVE rispettare optionKind === 'screen'
    audioCh.txCtrl.enqueue({ data: toArrayBuffer(audioFrame) });
    camCh.txCtrl.enqueue({ data: toArrayBuffer(camKey), type: 'key' });
    screenCh.txCtrl.enqueue({ data: toArrayBuffer(screenKey), type: 'key' });
    camCh.txCtrl.enqueue({ data: toArrayBuffer(camDelta), type: 'delta' });
    screenCh.txCtrl.enqueue({
      data: toArrayBuffer(screenDelta),
      type: 'delta',
    });

    // Rotazione chiave mittente deve richiedere keyframe sia al transformer camera sia a quello screen
    const nextSecret = toBase64Url(new Uint8Array(32).fill(0x9b));
    await txRuntime.handleMessage({
      type: 'set-sender-key',
      epochSecretB64: nextSecret,
      keyId: 4,
    });
    await rxRuntime.handleMessage({
      type: 'set-receiver-key',
      epochSecretB64: nextSecret,
      keyId: 4,
    });

    // Invia un ulteriore frame su camera e screen dopo la rotazione
    camCh.txCtrl.enqueue({ data: toArrayBuffer(camKey), type: 'key' });
    screenCh.txCtrl.enqueue({ data: toArrayBuffer(screenKey), type: 'key' });

    audioCh.txCtrl.close();
    camCh.txCtrl.close();
    screenCh.txCtrl.close();
    await Promise.all([audioCh.txDone, camCh.txDone, screenCh.txDone]);
    audioCh.rxCtrl.close();
    camCh.rxCtrl.close();
    screenCh.rxCtrl.close();
    await Promise.all([audioCh.rxDone, camCh.rxDone, screenCh.rxDone]);

    // Then: tutti i frame dei 3 flussi sono cifrati in transito con chiavi indipendenti (header VP8 intatto) e decifrati senza collisioni
    expect(audioCh.decryptedOut).toEqual([audioFrame]);
    expect(camCh.decryptedOut).toEqual([camKey, camDelta, camKey]);
    expect(screenCh.decryptedOut).toEqual([screenKey, screenDelta, screenKey]);
    expect(screenCh.encryptedWire[0].subarray(0, 10)).toEqual(
      screenKey.subarray(0, 10),
    );
    expect(screenCh.encryptedWire[0].subarray(10)).not.toEqual(
      screenKey.subarray(10),
    );
    expect(camCh.generateKeyFrame).toHaveBeenCalled();
    expect(screenCh.generateKeyFrame).toHaveBeenCalled();
    expect(camCh.sendKeyFrameRequest).toHaveBeenCalled();
    expect(screenCh.sendKeyFrameRequest).toHaveBeenCalled();

    await txRuntime.handleMessage({ type: 'clear-keys' });
    await rxRuntime.handleMessage({ type: 'clear-keys' });
    txRuntime.dispose();
    rxRuntime.dispose();
  });

  it('impone MSB 1 (first_mb_in_slice = 0) su ogni VCL NAL H.264 cifrato anche a keyId=0 e counter=0 e fa round-trip integro', async () => {
    // Given: mittente/destinatario con keyId=0 (header SFrame grezzo 0x00) e vari VCL NAL (1..5) con SPS/PPS non-VCL
    const secret = new Uint8Array(32).fill(0x42);
    const sc4 = new Uint8Array([0x00, 0x00, 0x00, 0x01]);
    const sc3 = new Uint8Array([0x00, 0x00, 0x01]);
    const sps = new Uint8Array([0x67, 0x42, 0xe0, 0x1f]);
    const pps = new Uint8Array([0x68, 0xce, 0x3c, 0x80]);

    const extractNalUnits = (buf: Uint8Array): Uint8Array[] => {
      const units: Uint8Array[] = [];
      const offsets: Array<{ payloadStart: number; startCodeStart: number }> =
        [];
      for (let i = 0; i + 2 < buf.length; i += 1) {
        if (buf[i] === 0x00 && buf[i + 1] === 0x00 && buf[i + 2] === 0x01) {
          const isFour = i > 0 && buf[i - 1] === 0x00;
          offsets.push({
            startCodeStart: isFour ? i - 1 : i,
            payloadStart: i + 3,
          });
          i += 2;
        }
      }
      for (let idx = 0; idx < offsets.length; idx += 1) {
        const start = offsets[idx].payloadStart;
        const end =
          idx + 1 < offsets.length
            ? offsets[idx + 1].startCodeStart
            : buf.length;
        units.push(buf.subarray(start, end));
      }
      return units;
    };

    // When / Then: per ogni keyId 0..7 e VCL NAL type 1..5, il primo byte dopo il NAL header ha MSB 1 (first_mb_in_slice === 0)
    for (let keyId = 0; keyId <= 7; keyId += 1) {
      const sender = await createSFrameSender(secret, keyId, 0n);
      const receiver = await createSFrameReceiver(secret, keyId);
      for (const nalHeader of [0x41, 0x42, 0x43, 0x44, 0x65]) {
        const vcl = new Uint8Array([
          nalHeader,
          0x00,
          0x00,
          0x03,
          0x01,
          0x00,
          0x00,
          0x03,
          keyId,
          0xaa,
        ]);
        const frame = concatBytes(sc4, sps, sc3, pps, sc4, vcl);
        const encrypted = await encryptH264AnnexBFrame(sender, frame);
        const units = extractNalUnits(encrypted);
        expect(units).toHaveLength(3);
        const encryptedVcl = units[2];
        expect(encryptedVcl[0]).toBe(nalHeader);
        const nalPayload = encryptedVcl.subarray(1);
        expect(nalPayload[0] & 0x80).toBe(0x80);
        expect(nalPayload[0]).toBe(0x80);
        expect(hasForbiddenStartCodeSequence(nalPayload)).toBe(false);
        expect(await decryptH264AnnexBFrame(receiver, encrypted)).toEqual(
          frame,
        );
      }

      // When: un VCL NAL privo del marker 0x80 viene passato a decryptH264AnnexBFrame
      const missingMarker = concatBytes(
        sc4,
        new Uint8Array([0x41, 0x00, 0x00, 0x11, 0x22]),
      );
      // Then: viene rifiutato con InvalidHeader
      await expect(
        decryptH264AnnexBFrame(receiver, missingMarker),
      ).rejects.toMatchObject({ code: 'InvalidHeader' });

      sender.dispose();
      receiver.dispose();
    }
  });

  it('gestisce request-keyframe nel worker sframeWorker su encrypt video/screen e decrypt video/screen (rate-limited) ignorando audio', async () => {
    // Given: un worker runtime con stream audio/video/screen encrypt e decrypt attivi
    let nowMs = 10_000;
    const worker = createSFrameWorkerRuntime({ now: () => nowMs });
    const genAudio = vi.fn(async () => 0);
    const genVideo = vi.fn(async () => 0);
    const genScreen = vi.fn(async () => 0);
    const reqAudio = vi.fn(async () => undefined);
    const reqVideo = vi.fn(async () => undefined);
    const reqScreen = vi.fn(async () => undefined);

    const openPipe = (
      operation: 'encrypt' | 'decrypt',
      kind: 'audio' | 'video' | 'screen',
      hooks: {
        generateKeyFrame?: () => Promise<number>;
        sendKeyFrameRequest?: () => Promise<void>;
      },
    ) => {
      let ctrl!: ReadableStreamDefaultController<EncodedRtcFrameLike>;
      const readable = new ReadableStream<EncodedRtcFrameLike>({
        start: c => {
          ctrl = c;
        },
      });
      const writable = new WritableStream<EncodedRtcFrameLike>({
        write: () => {},
      });
      const done = worker.handleRtcTransform({
        readable,
        writable,
        options: { operation, kind },
        ...hooks,
      });
      return { ctrl, done };
    };

    const pipes = [
      openPipe('encrypt', 'audio', { generateKeyFrame: genAudio }),
      openPipe('encrypt', 'video', { generateKeyFrame: genVideo }),
      openPipe('encrypt', 'screen', { generateKeyFrame: genScreen }),
      openPipe('decrypt', 'audio', { sendKeyFrameRequest: reqAudio }),
      openPipe('decrypt', 'video', { sendKeyFrameRequest: reqVideo }),
      openPipe('decrypt', 'screen', { sendKeyFrameRequest: reqScreen }),
    ];
    await new Promise(resolve => setTimeout(resolve, 10));

    // When: inviamo request-keyframe una prima volta, subito una seconda entro 1000ms e una terza dopo 1000ms
    await worker.handleMessage({ type: 'request-keyframe' });
    await worker.handleMessage({ type: 'request-keyframe' });
    nowMs += 1_000;
    await worker.handleMessage({ type: 'request-keyframe' });

    // Then: encrypt video & screen ricevono tutte e 3 le richieste; decrypt video & screen sono rate-limited a 2; audio mai toccato
    expect(genAudio).not.toHaveBeenCalled();
    expect(genVideo).toHaveBeenCalledTimes(3);
    expect(genScreen).toHaveBeenCalledTimes(3);
    expect(reqAudio).not.toHaveBeenCalled();
    expect(reqVideo).toHaveBeenCalledTimes(2);
    expect(reqScreen).toHaveBeenCalledTimes(2);

    for (const pipe of pipes) {
      pipe.ctrl.close();
    }
    await Promise.all(pipes.map(p => p.done));
    worker.dispose();
  });
});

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

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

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
  it('riproduce bit-per-bit i 3 golden vector di protocol/src/sframe.rs (chiave, IV, ratchet e frame)', async () => {
    // Given: epoch_secret = [0x42; 32], plaintext = "tacitus-sframe-vector"
    const epochSecret = new Uint8Array(32).fill(0x42);
    const plaintext = utf8('tacitus-sframe-vector');
    expect(toHex(plaintext)).toBe('746163697475732d736672616d652d766563746f72');

    const material0 = await deriveSFrameEpochMaterial(epochSecret);
    expect(toHex(material0.rawKey)).toBe('683491eafb9ebd9beeef2c2a9ac478b6');
    expect(toHex(material0.baseIv)).toBe('18eae1c69ec5aff5c7a5b692');

    // When: Vector 1 (keyId = 1, counter = 0)
    const sender1 = await createSFrameSender(epochSecret, 1, 0n);
    const vector1 = await sender1.encryptFrame(plaintext);

    // When: Vector 2 (1 HKDF ratchet -> keyId = 2, counter = 0)
    const ratcheted = await sender1.ratchet();
    const vector2 = await sender1.encryptFrame(plaintext);

    // When: Vector 3 (epoch_secret = [0x42; 32], keyId = 1, counter = 300)
    const sender3 = await createSFrameSender(epochSecret, 1, 300n);
    const vector3 = await sender3.encryptFrame(plaintext);

    // Then: tutti e tre i vettori corrispondono bit-per-bit ai test di Rust protocol/src/sframe.rs
    expect(toHex(vector1)).toBe(
      '20003fc293b09002b6201320514faa3d4cf2f95e67bd4fc0c7c6d5e7076b6e546af9a5ac4dc986',
    );
    expect(ratcheted.keyId).toBe(2);
    expect(toHex(ratcheted.epochSecret)).toBe(
      '18b22d17b2fe96775747d1a097d6239eb530fbefb5be9fb4a68f5f89f820d0c0',
    );
    const material1 = await deriveSFrameEpochMaterial(ratcheted.epochSecret);
    expect(toHex(material1.rawKey)).toBe('511ecbf9b7ce65acab8500f20356ace2');
    expect(toHex(material1.baseIv)).toBe('6436a16380b46f755f3bc6c5');
    expect(toHex(vector2)).toBe(
      '4000abc4e34bba0ffcd702b77a47a4ab6a5a0eda35be9230156e410285537ba776ce7949eb407e',
    );
    expect(toHex(vector3)).toBe(
      '24012c1b0e8e14ef5184e0e490d03ad049c71acd4b08fbf830186e4a98df6bc14bc473439d9826ea',
    );

    // Then: il ricevitore decifra tutti e tre i vettori correttamente
    const receiver = await createSFrameReceiver(epochSecret, 1);
    expect(await receiver.decryptFrame(vector1)).toEqual(plaintext);
    expect(await receiver.decryptFrame(vector3)).toEqual(plaintext);
    await receiver.setEpochKey(ratcheted.epochSecret, 2);
    expect(await receiver.decryptFrame(vector2)).toEqual(plaintext);

    // Verifica ratchet stand-alone
    expect(toHex(await ratchetSFrameEpochSecret(epochSecret))).toBe(
      '18b22d17b2fe96775747d1a097d6239eb530fbefb5be9fb4a68f5f89f820d0c0',
    );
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
    // Header SFrame del primo frame video (dopo 00 00 00 01 65): keyId=1 (0x20), ctrLen=1, counter=0x00!
    const videoEbsp = encVideoOut[0].subarray(5);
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
});

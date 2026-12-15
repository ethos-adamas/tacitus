import { describe, expect, it } from 'vitest';
import { toBase64Url } from '../../encoding/base64Url';
import {
  createSFrameReceiver,
  createSFrameSender,
  derivePerPeerEpochSecret,
  deriveSFrameEpochMaterial,
  ratchetSFrameEpochSecret,
  SFrameError,
} from '../sframeCodec';
import {
  createSFrameWorkerRuntime,
  type EncodedRtcFrameLike,
} from '../sframeWorker';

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
    // Given: un worker con una chiave receiver e due stream decrypt concorrenti (audio e video)
    const worker = createSFrameWorkerRuntime();
    const secret = new Uint8Array(32).fill(0x5a);
    const audioSender = await createSFrameSender(secret, 0);
    const videoSender = await createSFrameSender(secret, 0);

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
      options: { operation: 'decrypt' },
    });
    const videoTask = worker.handleRtcTransform({
      readable: videoReadable,
      writable: videoWritable,
      options: { operation: 'decrypt' },
    });

    // When: lo stream audio riceve 150 frame (counter 0..149) mentre lo stream video riceve poi counter 0 e 1
    for (let i = 0; i < 150; i += 1) {
      const enc = await audioSender.encryptFrame(utf8(`a-${i}`));
      audioCtrl.enqueue({ data: toArrayBuffer(enc) });
    }
    const videoFrame0 = await videoSender.encryptFrame(utf8('v-0'));
    const videoFrame1 = await videoSender.encryptFrame(utf8('v-1'));
    videoCtrl.enqueue({ data: toArrayBuffer(videoFrame0) });
    // Replay dello stesso videoFrame0 sullo stream video deve essere scartato
    videoCtrl.enqueue({ data: toArrayBuffer(videoFrame0) });
    videoCtrl.enqueue({ data: toArrayBuffer(videoFrame1) });

    // Attendi che i frame dell'epoca 0 vengano processati prima della rotazione chiave
    await new Promise(resolve => setTimeout(resolve, 30));

    // When: il mittente ruota chiave a keyId = 1 -> entrambi gli stream attivi ricevono la nuova chiave
    const nextAudio = await audioSender.ratchet();
    await worker.handleMessage({
      type: 'set-receiver-key',
      epochSecretB64: toBase64Url(nextAudio.epochSecret),
      keyId: nextAudio.keyId,
    });
    const nextVideoSender = await createSFrameSender(
      nextAudio.epochSecret,
      nextAudio.keyId,
    );
    const audioEpoch1 = await audioSender.encryptFrame(utf8('a-epoch1'));
    const videoEpoch1 = await nextVideoSender.encryptFrame(utf8('v-epoch1'));
    audioCtrl.enqueue({ data: toArrayBuffer(audioEpoch1) });
    videoCtrl.enqueue({ data: toArrayBuffer(videoEpoch1) });

    audioCtrl.close();
    videoCtrl.close();
    await Promise.all([audioTask, videoTask]);

    // Then: audio ha 151 frame (150 + 1 epoca 1), video ha decifrato v-0, v-1 e v-epoch1 scartando il replay di v-0
    expect(audioOut).toHaveLength(151);
    expect(audioOut.at(-1)).toEqual(utf8('a-epoch1'));
    expect(videoOut).toEqual([utf8('v-0'), utf8('v-1'), utf8('v-epoch1')]);
    worker.dispose();
  });
});

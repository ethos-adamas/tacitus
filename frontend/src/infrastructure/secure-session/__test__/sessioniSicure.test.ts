import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalIdentity } from '../../identity/identityProvider';
import { parseTacitusId } from '../../../domain/tacitusId';

class FakePeerSession {
  static instances: FakePeerSession[] = [];
  static decrypted = JSON.stringify({
    message_id: 'm1',
    created_at: 7,
    text: 'ciao',
  });
  peerNickname = 'bob';
  peerPublicKey: Uint8Array | undefined = new Uint8Array([4, 1, 2, 3]);
  ready = false;
  freed = false;
  outbound: string | undefined = 'offer';
  stateLabel = 'start';

  constructor(label = 'start') {
    this.stateLabel = label;
    FakePeerSession.instances.push(this);
  }

  static start = () => new FakePeerSession('initiator');
  static answer = (_own: unknown, _peer: string, body: string) => {
    const parsed = JSON.parse(body) as { type?: string; bad?: boolean };
    if (parsed.bad) throw new Error('Offerta non valida.');
    const session = new FakePeerSession('responder');
    session.outbound = 'response';
    return session;
  };
  static importStateJson = (
    _own: unknown,
    _expectedPeer: string,
    json: string,
  ) => {
    const parsed = JSON.parse(json) as { ready?: boolean; invalid?: boolean };
    if (parsed.invalid) throw new Error('Stato sessione non valido.');
    const session = new FakePeerSession('restored');
    session.ready = parsed.ready !== false;
    session.outbound = undefined;
    return session;
  };
  completeSignature = () => {
    this.ready = true;
    if (this.stateLabel === 'initiator') this.outbound = 'answer';
  };
  decrypt = () => FakePeerSession.decrypted;
  encrypt = (text: string) => `encrypted:${text}`;
  exportStateJson = () => {
    if (!this.ready) throw new Error('Sessione non pronta.');
    return JSON.stringify({ ready: true, label: this.stateLabel });
  };
  free = () => {
    this.freed = true;
  };
  receiveHandshake = () => undefined;
  signaturePayload = () => new Uint8Array([1]);
  takeOutbound = () => {
    const outbound = this.outbound;
    this.outbound = undefined;
    return outbound;
  };
}

vi.mock('../../../generated/tacitus_protocol', () => ({
  PeerSession: FakePeerSession,
}));
vi.mock('../../identity/identityProvider', () => ({
  identityDocument: vi.fn(() => ({})),
  sign: vi.fn(async () => new Uint8Array([2])),
}));

const identity: LocalIdentity = {
  provider: 'browser',
  nickname: 'alice',
  publicKey: new Uint8Array([1]),
  privateKey: {} as CryptoKey,
  storageKey: {} as CryptoKey,
  tacitusId: parseTacitusId('00000-00000-00000-00000-000000'),
};

describe('Sessioni sicure', () => {
  beforeEach(() => {
    FakePeerSession.instances = [];
    FakePeerSession.decrypted = JSON.stringify({
      message_id: 'm1',
      created_at: 7,
      text: 'ciao',
    });
  });

  it('possiede handshake, cifratura e rilascio delle risorse native', async () => {
    // Given
    const handshakes: string[] = [];
    const { createSessioniSicure } = await import('../sessioniSicure');
    const sessions = createSessioniSicure((_peerId, body) =>
      handshakes.push(body),
    );
    const peerId = parseTacitusId('10000-00000-00000-00000-000000');

    // When
    sessions.avvia(identity, peerId);
    const keyBeforeReady = sessions.chiavePubblicaPeer(peerId);
    const established = await sessions.ricevi(identity, peerId, 'answer');
    const keyAfterReady = sessions.chiavePubblicaPeer(peerId);
    const encrypted = sessions.cifra(peerId, 'ciao', 7);
    const decrypted = sessions.decifra(peerId, 'ciphertext');
    sessions.elimina(peerId);

    // Then
    expect(handshakes).toEqual(['offer', 'answer']);
    expect(keyBeforeReady).toBeUndefined();
    expect(keyAfterReady).toEqual(new Uint8Array([4, 1, 2, 3]));
    expect(established).toEqual({ nickname: 'bob', pronta: true });
    expect(encrypted).toBe('encrypted:ciao');
    expect(decrypted).toEqual({
      message_id: 'm1',
      created_at: 7,
      text: 'ciao',
    });
    expect(FakePeerSession.instances[0].freed).toBe(true);
  });

  it('rifiuta un Messaggio decifrato con struttura non valida', async () => {
    // Given
    const { createSessioniSicure } = await import('../sessioniSicure');
    const sessions = createSessioniSicure(() => undefined);
    const peerId = parseTacitusId('10000-00000-00000-00000-000000');
    sessions.avvia(identity, peerId);
    await sessions.ricevi(identity, peerId, 'answer');
    FakePeerSession.decrypted = JSON.stringify({
      text: 'senza identificativo',
    });

    // When
    const decrypt = () => sessions.decifra(peerId, 'ciphertext');

    // Then
    expect(decrypt).toThrow('Messaggio decifrato non valido.');
  });
});

it('una firma sospesa non ripristina né elimina una nuova Sessione dopo la disconnessione', async () => {
  // Given
  const { sign } = await import('../../identity/identityProvider');
  let complete!: (signature: Uint8Array) => void;
  vi.mocked(sign).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        complete = resolve;
      }),
  );
  const { createSessioniSicure } = await import('../sessioniSicure');
  const send = vi.fn();
  const sessions = createSessioniSicure(send);
  const peerId = parseTacitusId('10000-00000-00000-00000-000000');
  sessions.avvia(identity, peerId);
  const old = sessions.ricevi(identity, peerId, 'answer');
  // When
  sessions.eliminaTutte();
  sessions.avvia(identity, peerId);
  await sessions.ricevi(identity, peerId, 'answer');
  send.mockClear();
  complete(new Uint8Array([2]));
  const result = await old;
  // Then
  expect(result.pronta).toBe(false);
  expect(send).not.toHaveBeenCalled();
  expect(sessions.pronta(peerId)).toBe(true);
});

describe('persistenza stati e recupero SIGMA-I', () => {
  beforeEach(() => {
    FakePeerSession.instances = [];
  });

  it('esporta e ripristina le sessioni pronte e accetta una offer sostitutiva senza distruggere su offerta malformata', async () => {
    // Given
    const { createSessioniSicure } = await import('../sessioniSicure');
    const handshakes: string[] = [];
    const sessions = createSessioniSicure((_peerId, body) =>
      handshakes.push(body),
    );
    const peerId = parseTacitusId('10000-00000-00000-00000-000000');
    sessions.avvia(identity, peerId);
    await sessions.ricevi(identity, peerId, 'answer');
    const exported = sessions.esportaStati();
    sessions.eliminaTutte();

    // When: ripristina in un nuovo gestore e riceve prima una offer malformata poi una valida
    const restoredHandshakes: string[] = [];
    const restored = createSessioniSicure((_peerId, body) =>
      restoredHandshakes.push(body),
    );
    const restoredIds = restored.ripristinaStati(identity, {
      ...exported,
      [parseTacitusId('20000-00000-00000-00000-000000')]: JSON.stringify({
        invalid: true,
      }),
    });

    // Then: solo la sessione valida viene ripristinata
    expect(restoredIds).toEqual([peerId]);
    expect(restored.pronta(peerId)).toBe(true);

    // When: offerta sostitutiva malformata non distrugge la sessione pronta
    await expect(
      restored.ricevi(
        identity,
        peerId,
        JSON.stringify({ type: 'offer', bad: true }),
      ),
    ).rejects.toThrow('Offerta non valida.');
    expect(restored.pronta(peerId)).toBe(true);

    // When: offerta sostitutiva valida sostituisce la sessione pronta
    const replaced = await restored.ricevi(
      identity,
      peerId,
      JSON.stringify({ type: 'offer' }),
    );
    expect(replaced.pronta).toBe(true);
    expect(restoredHandshakes).toEqual(['response']);
  });

  it('risolve offer simultanee con tie-breaker ownId < peerId e consente avvio forzato per recupero', async () => {
    // Given: A < B e B > A entrambi in attesa di risposta
    const { createSessioniSicure } = await import('../sessioniSicure');
    const peerHigher = parseTacitusId('20000-00000-00000-00000-000000');
    const peerLower = parseTacitusId('00000-00000-00000-00000-000000');
    const bobIdentity: LocalIdentity = {
      ...identity,
      tacitusId: peerHigher,
    };
    const aliceOut: string[] = [];
    const bobOut: string[] = [];
    const aliceSessions = createSessioniSicure((_peerId, body) =>
      aliceOut.push(body),
    );
    const bobSessions = createSessioniSicure((_peerId, body) =>
      bobOut.push(body),
    );

    aliceSessions.avvia(identity, peerHigher);
    bobSessions.avvia(bobIdentity, peerLower, { forza: true });

    // When: entrambi ricevono la offer simultanea dell'altro
    const aliceRes = await aliceSessions.ricevi(
      identity,
      peerHigher,
      JSON.stringify({ type: 'offer' }),
    );
    const bobRes = await bobSessions.ricevi(
      bobIdentity,
      peerLower,
      JSON.stringify({ type: 'offer' }),
    );

    // Then: Alice (ID minore) ignora l'offer e conserva InitiatorWaiting; Bob (ID maggiore) cede e risponde
    expect(aliceRes).toEqual({ pronta: false });
    expect(aliceOut).toEqual(['offer']);
    expect(bobRes.pronta).toBe(true);
    expect(bobOut).toEqual(['offer', 'response']);
  });

  it('mantiene sessioni PeerSession isolate per singolo (peerId, deviceId) e ripristina chiavi composite e legacy', async () => {
    // Given
    const handshakes: Array<{ peerId: string; deviceId?: string }> = [];
    const { createSessioniSicure, LEGACY_DEVICE_ID } =
      await import('../sessioniSicure');
    const sessions = createSessioniSicure((peerId, _body, deviceId) => {
      handshakes.push({ peerId, deviceId });
    });
    const bobId = parseTacitusId('10000-00000-00000-00000-000000');

    // When: avvia e stabilisce due sessioni indipendenti per dev_b1 e dev_b2
    sessions.avvia(identity, bobId, { deviceId: 'dev_b1' });
    sessions.avvia(identity, bobId, { deviceId: 'dev_b2' });
    await sessions.ricevi(identity, bobId, 'answer-1', 'dev_b1');
    await sessions.ricevi(identity, bobId, 'answer-2', 'dev_b2');

    // Then: entrambi i dispositivi di Bob sono pronti e cifrano/esportano indipendentemente
    expect(sessions.dispositiviPronti(bobId).sort()).toEqual([
      'dev_b1',
      'dev_b2',
    ]);
    expect(sessions.pronta(bobId, 'dev_b1')).toBe(true);
    expect(sessions.pronta(bobId, 'dev_b2')).toBe(true);
    expect(sessions.cifra(bobId, 'uno', 100, undefined, 'dev_b1')).toBe(
      'encrypted:uno',
    );
    expect(sessions.cifra(bobId, 'due', 101, undefined, 'dev_b2')).toBe(
      'encrypted:due',
    );

    const exported = sessions.esportaStati();
    expect(sessions.elencaChiavi?.().sort()).toEqual([
      `${bobId}::dev_b1`,
      `${bobId}::dev_b2`,
    ]);
    expect(Object.keys(exported).sort()).toEqual([
      `${bobId}::dev_b1`,
      `${bobId}::dev_b2`,
    ]);

    // When: elimina solo dev_b1 -> dev_b2 rimane attivo
    sessions.elimina(bobId, 'dev_b1');
    expect(sessions.dispositiviPronti(bobId)).toEqual(['dev_b2']);

    // When: ripristina sia una chiave composita che una chiave legacy senza "::"
    const carolId = parseTacitusId('20000-00000-00000-00000-000000');
    const restored = sessions.ripristinaStati(identity, {
      [`${bobId}::dev_b1`]: JSON.stringify({ ready: true }),
      [carolId]: JSON.stringify({ ready: true }),
    });

    // Then: entrambe ripristinate correttamente
    expect(restored.sort()).toEqual([bobId, carolId].sort());
    expect(sessions.pronta(bobId, 'dev_b1')).toBe(true);
    expect(sessions.pronta(carolId, LEGACY_DEVICE_ID)).toBe(true);
    expect(handshakes).toEqual([
      { peerId: bobId, deviceId: 'dev_b1' },
      { peerId: bobId, deviceId: 'dev_b2' },
      { peerId: bobId, deviceId: 'dev_b1' },
      { peerId: bobId, deviceId: 'dev_b2' },
    ]);
    sessions.eliminaTutte();
  });
});

const loadWasmBytes = (): Uint8Array => {
  const proc = (
    globalThis as {
      process?: {
        cwd: () => string;
        getBuiltinModule: (id: string) => {
          existsSync: (path: string) => boolean;
          readFileSync: (path: string) => Uint8Array;
        };
      };
    }
  ).process;
  if (!proc) throw new Error('Node process unavailable in test.');
  const fs = proc.getBuiltinModule('node:fs');
  const localPath = `${proc.cwd()}/src/generated/tacitus_protocol_bg.wasm`;
  const wasmPath = fs.existsSync(localPath)
    ? localPath
    : `${proc.cwd()}/frontend/src/generated/tacitus_protocol_bg.wasm`;
  return fs.readFileSync(wasmPath);
};

describe('allineamento message_id e cifraContenuto su WASM reale', () => {
  it('mantiene lo stesso message_id per testo e contenuto strutturato in una sessione 1-a-1', async () => {
    // Given
    vi.doUnmock('../../../generated/tacitus_protocol');
    vi.doUnmock('../../identity/identityProvider');
    vi.resetModules();

    const { initSync } = await import('../../../generated/tacitus_protocol');
    initSync({ module: loadWasmBytes() });

    const { createIdentity } = await import('../../identity/identityProvider');
    const { createSessioniSicure, generaMessaggioId } =
      await import('../sessioniSicure');

    const identities = await Promise.all([
      createIdentity('alice'),
      createIdentity('bob'),
    ]);
    identities.sort((a, b) => (a.tacitusId < b.tacitusId ? -1 : 1));
    const [alice, bob] = identities;

    const queue: Array<{
      fromId: typeof alice.tacitusId;
      toId: typeof alice.tacitusId;
      body: string;
    }> = [];
    const aliceSessions = createSessioniSicure((toId, body) => {
      queue.push({ fromId: alice.tacitusId, toId, body });
    });
    const bobSessions = createSessioniSicure((toId, body) => {
      queue.push({ fromId: bob.tacitusId, toId, body });
    });

    aliceSessions.avvia(alice, bob.tacitusId);
    while (queue.length > 0) {
      const frame = queue.shift()!;
      if (frame.toId === bob.tacitusId) {
        await bobSessions.ricevi(bob, frame.fromId, frame.body);
      } else {
        await aliceSessions.ricevi(alice, frame.fromId, frame.body);
      }
    }

    const textId = generaMessaggioId();
    const contentId = generaMessaggioId();
    const contentPayload = JSON.stringify({
      type: 'chat.reply',
      replyTo: textId,
      text: 'risposta citata',
    });

    // When
    const sealedText = aliceSessions.cifra(
      bob.tacitusId,
      'messaggio originale',
      1_000,
      textId,
    );
    const sealedContent = aliceSessions.cifraContenuto(
      bob.tacitusId,
      contentPayload,
      1_001,
      contentId,
    );
    const sealedAutoContent = aliceSessions.cifraContenuto(
      bob.tacitusId,
      contentPayload,
      1_002,
    );
    const decryptedText = bobSessions.decifra(alice.tacitusId, sealedText);
    const decryptedContent = bobSessions.decifra(
      alice.tacitusId,
      sealedContent,
    );
    const decryptedAutoContent = bobSessions.decifra(
      alice.tacitusId,
      sealedAutoContent,
    );

    // Then
    expect(textId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(contentId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(textId).not.toBe(contentId);
    expect(decryptedText).toEqual({
      message_id: textId,
      created_at: 1_000,
      text: 'messaggio originale',
    });
    expect(decryptedContent).toEqual({
      message_id: contentId,
      created_at: 1_001,
      text: '',
      content: contentPayload,
    });
    expect(decryptedAutoContent.message_id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(decryptedAutoContent.content).toBe(contentPayload);
    expect(() =>
      aliceSessions.cifra(bob.tacitusId, 'invalido', 1_003, 'corto'),
    ).toThrow();
    expect(() =>
      aliceSessions.cifraContenuto(bob.tacitusId, contentPayload, 1_003, ''),
    ).toThrow();

    aliceSessions.eliminaTutte();
    bobSessions.eliminaTutte();
  });
});

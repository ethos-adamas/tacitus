import { beforeAll, describe, expect, it } from 'vitest';
import { generateGroupId, initSync } from '../../../generated/tacitus_protocol';
import { parseGroupId, type GroupId } from '../../../domain/gruppi';
import type { TacitusId } from '../../../domain/tacitusId';
import {
  createIdentity,
  type LocalIdentity,
} from '../../identity/identityProvider';
import {
  createSessioniGruppo,
  type GestoreSessioniGruppo,
} from '../sessioniGruppo';
import { generaMessaggioId } from '../sessioniSicure';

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

describe('Sessioni Gruppo (Sender Keys + Pairwise SIGMA-I)', () => {
  let alice: LocalIdentity;
  let bob: LocalIdentity;
  let carol: LocalIdentity;

  beforeAll(async () => {
    initSync({ module: loadWasmBytes() });
    const raw = await Promise.all([
      createIdentity('alice'),
      createIdentity('bob'),
      createIdentity('carol'),
    ]);
    raw.sort((a, b) => (a.tacitusId < b.tacitusId ? -1 : 1));
    [alice, bob, carol] = raw;
  });

  const setupNetwork = (identities: LocalIdentity[]) => {
    const queue: Array<{
      groupId: GroupId;
      fromId: TacitusId;
      toId: TacitusId;
      kind: 'handshake' | 'sender_key';
      body: string;
    }> = [];
    const managers = new Map<TacitusId, GestoreSessioniGruppo>();
    const identityById = new Map<TacitusId, LocalIdentity>();

    for (const id of identities) {
      identityById.set(id.tacitusId, id);
      managers.set(
        id.tacitusId,
        createSessioniGruppo((groupId, toId, kind, body) => {
          queue.push({ groupId, fromId: id.tacitusId, toId, kind, body });
        }),
      );
    }

    const drain = async () => {
      while (queue.length > 0) {
        const packet = queue.shift()!;
        const target = managers.get(packet.toId);
        const targetIdentity = identityById.get(packet.toId);
        if (!target || !targetIdentity) continue;
        await target.riceviPairwise(
          targetIdentity,
          packet.groupId,
          packet.fromId,
          packet.kind,
          packet.body,
        );
      }
    };

    return { managers, drain };
  };

  it('stabilisce sessioni pairwise di gruppo, distribuisce SenderKey, cifra una volta e decifra su più destinatari', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const { managers, drain } = setupNetwork([alice, bob, carol]);
    const aliceMgr = managers.get(alice.tacitusId)!;
    const bobMgr = managers.get(bob.tacitusId)!;
    const carolMgr = managers.get(carol.tacitusId)!;

    // When
    aliceMgr.sincronizzaMembri(alice, groupId, [
      bob.tacitusId,
      carol.tacitusId,
    ]);
    bobMgr.sincronizzaMembri(bob, groupId, [alice.tacitusId, carol.tacitusId]);
    carolMgr.sincronizzaMembri(carol, groupId, [
      alice.tacitusId,
      bob.tacitusId,
    ]);
    await drain();

    // Then
    expect(aliceMgr.pronto(groupId)).toBe(true);
    expect(bobMgr.pronto(groupId)).toBe(true);
    expect(carolMgr.pronto(groupId)).toBe(true);

    // When: Alice cifra una sola volta
    const ciphertext = aliceMgr.cifraMessaggio(groupId, 'ciao a tutti', 1_000);
    const decBob = bobMgr.decifraMessaggio(
      groupId,
      alice.tacitusId,
      ciphertext,
    );
    const decCarol = carolMgr.decifraMessaggio(
      groupId,
      alice.tacitusId,
      ciphertext,
    );

    // Then
    expect(decBob.text).toBe('ciao a tutti');
    expect(decCarol.text).toBe('ciao a tutti');
    expect(decBob.message_id).toBe(decCarol.message_id);

    aliceMgr.eliminaTutti();
    bobMgr.eliminaTutti();
    carolMgr.eliminaTutti();
  });

  it('ruota la SenderKey quando un membro esce o entra e impedisce al membro escluso di decifrare nuovi messaggi', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const { managers, drain } = setupNetwork([alice, bob, carol]);
    const aliceMgr = managers.get(alice.tacitusId)!;
    const bobMgr = managers.get(bob.tacitusId)!;
    const carolMgr = managers.get(carol.tacitusId)!;

    aliceMgr.sincronizzaMembri(alice, groupId, [
      bob.tacitusId,
      carol.tacitusId,
    ]);
    bobMgr.sincronizzaMembri(bob, groupId, [alice.tacitusId, carol.tacitusId]);
    carolMgr.sincronizzaMembri(carol, groupId, [
      alice.tacitusId,
      bob.tacitusId,
    ]);
    await drain();
    const initialKeyId = aliceMgr.chiaveMittenteId(groupId);

    // When: Carol esce/si disconnette -> Alice & Bob rimangono online
    aliceMgr.sincronizzaMembri(alice, groupId, [bob.tacitusId]);
    bobMgr.sincronizzaMembri(bob, groupId, [alice.tacitusId]);
    await drain();
    const rotatedKeyId = aliceMgr.chiaveMittenteId(groupId);
    const newCiphertext = aliceMgr.cifraMessaggio(
      groupId,
      'solo per noi due',
      2_000,
    );

    // Then
    expect(rotatedKeyId).toBeDefined();
    expect(rotatedKeyId).not.toBe(initialKeyId);
    expect(
      bobMgr.decifraMessaggio(groupId, alice.tacitusId, newCiphertext).text,
    ).toBe('solo per noi due');
    expect(() =>
      carolMgr.decifraMessaggio(groupId, alice.tacitusId, newCiphertext),
    ).toThrow();

    // When: Carol rientra -> Alice ruota di nuovo la SenderKey
    aliceMgr.sincronizzaMembri(alice, groupId, [
      bob.tacitusId,
      carol.tacitusId,
    ]);
    bobMgr.sincronizzaMembri(bob, groupId, [alice.tacitusId, carol.tacitusId]);
    carolMgr.sincronizzaMembri(carol, groupId, [
      alice.tacitusId,
      bob.tacitusId,
    ]);
    await drain();
    const rejoinedKeyId = aliceMgr.chiaveMittenteId(groupId);
    const postRejoinCipher = aliceMgr.cifraMessaggio(
      groupId,
      'bentornata',
      3_000,
    );

    // Then
    expect(rejoinedKeyId).toBeDefined();
    expect(rejoinedKeyId).not.toBe(rotatedKeyId);
    expect(
      carolMgr.decifraMessaggio(groupId, alice.tacitusId, postRejoinCipher)
        .text,
    ).toBe('bentornata');

    // When: Alice resta sola online -> pronto diventa false
    aliceMgr.sincronizzaMembri(alice, groupId, []);

    // Then
    expect(aliceMgr.pronto(groupId)).toBe(false);
    expect(aliceMgr.chiaveMittenteId(groupId)).toBeUndefined();
    expect(() => aliceMgr.cifraMessaggio(groupId, 'nessuno', 4_000)).toThrow();

    aliceMgr.eliminaTutti();
    bobMgr.eliminaTutti();
    carolMgr.eliminaTutti();
  });

  it('rifiuta frame pairwise da peer non ammessi nel Gruppo', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const { managers } = setupNetwork([alice, bob]);
    const aliceMgr = managers.get(alice.tacitusId)!;
    const bobMgr = managers.get(bob.tacitusId)!;
    const sent: string[] = [];
    const rogueMgr = createSessioniGruppo((_g, _to, _kind, body) =>
      sent.push(body),
    );
    rogueMgr.sincronizzaMembri(alice, groupId, [bob.tacitusId]);

    // When: Bob non ha Alice tra i membri online ammessi
    bobMgr.sincronizzaMembri(bob, groupId, []);

    // Then
    await expect(
      bobMgr.riceviPairwise(
        bob,
        groupId,
        alice.tacitusId,
        'handshake',
        sent[0],
      ),
    ).rejects.toThrow();

    aliceMgr.eliminaTutti();
    bobMgr.eliminaTutti();
    rogueMgr.eliminaTutti();
  });

  it('non distrugge sessioni pairwise pronte o in attesa su frame handshake malformati o inattesi', async () => {
    // Given: handshake in attesa tra Alice (iniziatore) e Bob
    const groupId = parseGroupId(generateGroupId());
    const { managers, drain } = setupNetwork([alice, bob]);
    const aliceMgr = managers.get(alice.tacitusId)!;
    const bobMgr = managers.get(bob.tacitusId)!;
    aliceMgr.sincronizzaMembri(alice, groupId, [bob.tacitusId]);
    bobMgr.sincronizzaMembri(bob, groupId, [alice.tacitusId]);

    // When: Alice in attesa riceve JSON malformato e una offer simultanea dal peer con ID maggiore
    await expect(
      aliceMgr.riceviPairwise(alice, groupId, bob.tacitusId, 'handshake', '{'),
    ).rejects.toThrow();
    await expect(
      aliceMgr.riceviPairwise(
        alice,
        groupId,
        bob.tacitusId,
        'handshake',
        JSON.stringify({ type: 'offer' }),
      ),
    ).resolves.toEqual({ prontaPairwise: false, pronto: false });

    // Then: l'handshake pendente prosegue e diventa pronto
    await drain();
    expect(aliceMgr.pronto(groupId)).toBe(true);
    expect(bobMgr.pronto(groupId)).toBe(true);

    // When: su sessione già pronta arrivano JSON malformato, offer illegittima da Bob e response fuori posto
    await expect(
      aliceMgr.riceviPairwise(alice, groupId, bob.tacitusId, 'handshake', '{'),
    ).rejects.toThrow();
    await expect(
      aliceMgr.riceviPairwise(
        alice,
        groupId,
        bob.tacitusId,
        'handshake',
        JSON.stringify({ type: 'offer' }),
      ),
    ).rejects.toThrow();
    await expect(
      aliceMgr.riceviPairwise(
        alice,
        groupId,
        bob.tacitusId,
        'handshake',
        JSON.stringify({ type: 'response' }),
      ),
    ).rejects.toThrow();
    await expect(
      bobMgr.riceviPairwise(
        bob,
        groupId,
        alice.tacitusId,
        'handshake',
        JSON.stringify({ type: 'confirm' }),
      ),
    ).rejects.toThrow();

    // Then: entrambi restano pronti e cifrano/decifrano normalmente
    expect(aliceMgr.pronto(groupId)).toBe(true);
    expect(bobMgr.pronto(groupId)).toBe(true);
    const cipher = aliceMgr.cifraMessaggio(groupId, 'ancora attiva', 5_000);
    expect(bobMgr.decifraMessaggio(groupId, alice.tacitusId, cipher).text).toBe(
      'ancora attiva',
    );

    aliceMgr.eliminaTutti();
    bobMgr.eliminaTutti();
  });

  it('esporta e ripristina SenderKey, ReceiverKey, pairwise e lastSyncedPeers senza ruotare su sincronizzazione invariata', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const { managers, drain } = setupNetwork([alice, bob]);
    const aliceMgr = managers.get(alice.tacitusId)!;
    const bobMgr = managers.get(bob.tacitusId)!;
    aliceMgr.sincronizzaMembri(alice, groupId, [bob.tacitusId]);
    bobMgr.sincronizzaMembri(bob, groupId, [alice.tacitusId]);
    await drain();
    const originalKeyId = aliceMgr.chiaveMittenteId(groupId);
    const exportedAlice = aliceMgr.esportaStati();
    const exportedBob = bobMgr.esportaStati();
    aliceMgr.eliminaTutti();
    bobMgr.eliminaTutti();

    // When: entrambi ripartono dallo snapshot persistito e sincronizzano gli stessi membri
    const outboundOnRestore: string[] = [];
    const restoredAlice = createSessioniGruppo((_g, _to, _kind, body) =>
      outboundOnRestore.push(body),
    );
    const restoredBob = createSessioniGruppo((_g, _to, _kind, body) =>
      outboundOnRestore.push(body),
    );
    const readyAlice = restoredAlice.ripristinaStati(alice, exportedAlice);
    const readyBob = restoredBob.ripristinaStati(bob, exportedBob);
    restoredAlice.sincronizzaMembri(alice, groupId, [bob.tacitusId]);
    restoredBob.sincronizzaMembri(bob, groupId, [alice.tacitusId]);

    // Then: chiavi e sessioni pairwise restano intatte, nessun nuovo handshake/rotazione
    expect(readyAlice).toEqual([groupId]);
    expect(readyBob).toEqual([groupId]);
    expect(outboundOnRestore).toEqual([]);
    expect(restoredAlice.chiaveMittenteId(groupId)).toBe(originalKeyId);
    const cipher = restoredAlice.cifraMessaggio(
      groupId,
      'dopo riavvio offline',
      6_000,
    );
    expect(
      restoredBob.decifraMessaggio(groupId, alice.tacitusId, cipher).text,
    ).toBe('dopo riavvio offline');

    restoredAlice.eliminaTutti();
    restoredBob.eliminaTutti();
  });

  it('lancia ChiaveRicezioneGruppoAssenteError se manca la receiver key di un membro non ancora accoppiato', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const { managers, drain } = setupNetwork([alice, bob, carol]);
    const aliceMgr = managers.get(alice.tacitusId)!;
    const carolMgr = managers.get(carol.tacitusId)!;
    aliceMgr.sincronizzaMembri(alice, groupId, [bob.tacitusId]);
    managers
      .get(bob.tacitusId)!
      .sincronizzaMembri(bob, groupId, [alice.tacitusId]);
    await drain();
    const cipherFromAlice = aliceMgr.cifraMessaggio(
      groupId,
      'solo alice-bob',
      7_000,
    );
    const { ChiaveRicezioneGruppoAssenteError } =
      await import('../sessioniGruppo');

    // When / Then
    expect(() =>
      carolMgr.decifraMessaggio(groupId, alice.tacitusId, cipherFromAlice),
    ).toThrow(ChiaveRicezioneGruppoAssenteError);

    aliceMgr.eliminaTutti();
    managers.get(bob.tacitusId)!.eliminaTutti();
    carolMgr.eliminaTutti();
  });

  it('risolve offer pairwise simultanee senza errore e filtra membri esclusi in ripristinaStati', async () => {
    // Given: Alice e Bob avviano entrambi un handshake pairwise nello stesso gruppo
    const groupId = parseGroupId(generateGroupId());
    const { managers, drain } = setupNetwork([alice, bob]);
    const aCol = managers.get(alice.tacitusId)!;
    const bCol = managers.get(bob.tacitusId)!;
    aCol.sincronizzaMembri(alice, groupId, [bob.tacitusId]);
    bCol.sincronizzaMembri(bob, groupId, [alice.tacitusId]);
    expect(bCol.riparaPairwise(bob, groupId, alice.tacitusId)).toBe(true);

    // When
    await drain();

    // Then: entrambi completano pairwise e SenderKey nonostante le offer simultanee
    expect(aCol.prontaPairwise(groupId, bob.tacitusId)).toBe(true);
    expect(bCol.prontaPairwise(groupId, alice.tacitusId)).toBe(true);
    expect(aCol.pronto(groupId)).toBe(true);
    expect(bCol.pronto(groupId)).toBe(true);

    // When: snapshot contiene una chiave pairwise per un peer non più in lastSyncedPeers
    const exportedWithExtra = { ...aCol.esportaStati()[groupId] };
    exportedWithExtra.pairwise = {
      ...exportedWithExtra.pairwise,
      [carol.tacitusId]: Object.values(exportedWithExtra.pairwise)[0],
    };
    const filteredRestore = createSessioniGruppo(() => undefined);
    filteredRestore.ripristinaStati(alice, { [groupId]: exportedWithExtra });

    // Then
    expect(filteredRestore.prontaPairwise(groupId, bob.tacitusId)).toBe(true);
    expect(filteredRestore.prontaPairwise(groupId, carol.tacitusId)).toBe(
      false,
    );

    aCol.eliminaTutti();
    bCol.eliminaTutti();
    filteredRestore.eliminaTutti();
  });

  it('mantiene message_id esplicito e supporta contenuto strutturato con cifraMessaggio e cifraContenuto', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const { managers, drain } = setupNetwork([alice, bob, carol]);
    const aliceMgr = managers.get(alice.tacitusId)!;
    const bobMgr = managers.get(bob.tacitusId)!;
    const carolMgr = managers.get(carol.tacitusId)!;

    aliceMgr.sincronizzaMembri(alice, groupId, [
      bob.tacitusId,
      carol.tacitusId,
    ]);
    bobMgr.sincronizzaMembri(bob, groupId, [alice.tacitusId, carol.tacitusId]);
    carolMgr.sincronizzaMembri(carol, groupId, [
      alice.tacitusId,
      bob.tacitusId,
    ]);
    await drain();

    const textId = generaMessaggioId();
    const contentId = generaMessaggioId();
    const contentPayload = JSON.stringify({
      type: 'chat.reply',
      replyTo: textId,
      text: 'risposta in gruppo',
    });

    // When
    const sealedText = aliceMgr.cifraMessaggio(
      groupId,
      'messaggio in gruppo',
      1_000,
      textId,
    );
    const sealedContent = aliceMgr.cifraContenuto(
      groupId,
      contentPayload,
      1_001,
      contentId,
    );
    const sealedAutoContent = aliceMgr.cifraContenuto(
      groupId,
      contentPayload,
      1_002,
    );

    const bobText = bobMgr.decifraMessaggio(
      groupId,
      alice.tacitusId,
      sealedText,
    );
    const carolText = carolMgr.decifraMessaggio(
      groupId,
      alice.tacitusId,
      sealedText,
    );
    const bobContent = bobMgr.decifraMessaggio(
      groupId,
      alice.tacitusId,
      sealedContent,
    );
    const carolContent = carolMgr.decifraMessaggio(
      groupId,
      alice.tacitusId,
      sealedContent,
    );
    const bobAutoContent = bobMgr.decifraMessaggio(
      groupId,
      alice.tacitusId,
      sealedAutoContent,
    );

    // Then
    expect(bobText).toEqual({
      message_id: textId,
      created_at: 1_000,
      text: 'messaggio in gruppo',
    });
    expect(carolText).toEqual(bobText);
    expect(bobContent).toEqual({
      message_id: contentId,
      created_at: 1_001,
      text: '',
      content: contentPayload,
    });
    expect(carolContent).toEqual(bobContent);
    expect(bobAutoContent.message_id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(bobAutoContent.content).toBe(contentPayload);
    expect(() =>
      aliceMgr.cifraMessaggio(groupId, 'invalido', 1_003, 'corto'),
    ).toThrow();
    expect(() =>
      aliceMgr.cifraContenuto(groupId, contentPayload, 1_003, ''),
    ).toThrow();

    aliceMgr.eliminaTutti();
    bobMgr.eliminaTutti();
    carolMgr.eliminaTutti();
  });
});

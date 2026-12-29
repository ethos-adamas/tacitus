import { beforeAll, describe, expect, it, vi } from 'vitest';
import { initProtocolForTest } from '../../protocol/initProtocolForTest';
import { generateGroupId, PeerSession } from '../../protocol/protocolAdapter';
import { parseGroupId, type GroupId } from '../../../domain/gruppi';
import type { TacitusId } from '../../../domain/tacitusId';
import {
  createIdentity,
  identityDocument,
  sign,
  type LocalIdentity,
} from '../../identity/identityProvider';
import {
  createSessioniGruppo,
  PairwiseChannelNotReadyError,
  StalePairwiseFrameError,
  type GestoreSessioniGruppo,
} from '../sessioniGruppo';
import { generaMessaggioId } from '../sessioniSicure';

describe('Sessioni Gruppo (Sender Keys + Pairwise SIGMA-I)', () => {
  let alice: LocalIdentity;
  let bob: LocalIdentity;
  let carol: LocalIdentity;

  beforeAll(async () => {
    initProtocolForTest();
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

    const drain = async (defer?: TacitusId) => {
      while (queue.length > 0) {
        const index = queue.findIndex(
          packet => packet.fromId !== defer && packet.toId !== defer,
        );
        if (index < 0) break;
        const packet = queue.splice(index, 1)[0];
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

  it('al rientro attende la distribuzione della nuova SenderKey anche al membro online più lento', async () => {
    // Given: Carol viene rimossa e riammessa, Alice e Bob sono online.
    const groupId = parseGroupId(generateGroupId());
    const { managers, drain } = setupNetwork([alice, bob, carol]);
    const a = managers.get(alice.tacitusId)!;
    const b = managers.get(bob.tacitusId)!;
    const c = managers.get(carol.tacitusId)!;
    const online = {
      [alice.tacitusId]: ['legacy'],
      [bob.tacitusId]: ['legacy'],
      [carol.tacitusId]: ['legacy'],
    };
    const sync = () => {
      a.sincronizzaMembri(
        alice,
        groupId,
        [bob.tacitusId, carol.tacitusId],
        online,
      );
      b.sincronizzaMembri(
        bob,
        groupId,
        [alice.tacitusId, carol.tacitusId],
        online,
      );
      c.sincronizzaMembri(
        carol,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
      );
    };
    sync();
    await drain();
    a.sincronizzaMembri(alice, groupId, [bob.tacitusId], online);
    b.sincronizzaMembri(bob, groupId, [alice.tacitusId], online);
    c.eliminaGruppo(groupId);
    await drain();
    // When: si completa per primo lo scambio tra Carol e Bob.
    sync();
    await drain(alice.tacitusId);
    expect(c.prontaPairwise(groupId, bob.tacitusId)).toBe(true);
    expect(c.prontaPairwise(groupId, alice.tacitusId)).toBe(false);
    // Then: la catena avanza solo dopo la distribuzione ad Alice.
    expect(c.pronto(groupId)).toBe(false);
    expect(() => c.cifraMessaggio(groupId, 'in anticipo', 1_000)).toThrow();
    await drain();
    expect(c.pronto(groupId)).toBe(true);
    const body = c.cifraMessaggio(groupId, 'rientrata', 2_000);
    for (const recipient of [a, b]) {
      expect(
        recipient.decifraMessaggio(groupId, carol.tacitusId, body).text,
      ).toBe('rientrata');
    }
    for (const manager of managers.values()) manager.eliminaTutti();
  });

  it('dopo cinque secondi un dispositivo fermo non blocca quelli verificati e la chiave resta obbligatoria', async () => {
    // Given: Alice non completa lo scambio, Bob e Carol hanno un canale verificato.
    vi.useFakeTimers();
    const groupId = parseGroupId(generateGroupId());
    const { managers, drain } = setupNetwork([alice, bob, carol]);
    try {
      const a = managers.get(alice.tacitusId)!;
      const b = managers.get(bob.tacitusId)!;
      const c = managers.get(carol.tacitusId)!;
      const online = {
        [alice.tacitusId]: ['legacy'],
        [bob.tacitusId]: ['legacy'],
        [carol.tacitusId]: ['legacy'],
      };
      a.sincronizzaMembri(
        alice,
        groupId,
        [bob.tacitusId, carol.tacitusId],
        online,
      );
      b.sincronizzaMembri(
        bob,
        groupId,
        [alice.tacitusId, carol.tacitusId],
        online,
      );
      c.sincronizzaMembri(
        carol,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
      );
      await drain(alice.tacitusId);
      // When: scade il tempo concesso alla distribuzione iniziale.
      vi.advanceTimersByTime(4_999);
      expect(c.pronto(groupId)).toBe(false);
      vi.advanceTimersByTime(1);
      // Then: Bob può leggere, Alice non può né inviare né decifrare.
      expect(c.pronto(groupId)).toBe(true);
      const body = c.cifraMessaggio(groupId, 'inviato', 5_000);
      expect(b.decifraMessaggio(groupId, carol.tacitusId, body).text).toBe(
        'inviato',
      );
      expect(a.pronto(groupId)).toBe(false);
      expect(() => a.cifraMessaggio(groupId, 'senza chiave', 5_000)).toThrow();
      expect(() =>
        a.decifraMessaggio(groupId, carol.tacitusId, body),
      ).toThrow();
    } finally {
      vi.useRealTimers();
      for (const manager of managers.values()) manager.eliminaTutti();
    }
  });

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

  it('isola le GroupReceiverKey per (senderId, deviceId), distribuisce SenderKey ai dispositivi gemelli e non ruota su cambi presenza', async () => {
    // Given: due dispositivi paritari di Alice (dev_a1 e dev_a2) e un dispositivo di Bob (dev_b1)
    const aliceAlpha: LocalIdentity = {
      ...alice,
      deviceId: 'dev_a1',
      label: 'Laptop',
    };
    const aliceBeta: LocalIdentity = {
      ...alice,
      deviceId: 'dev_a2',
      label: 'Telefono',
    };
    const bobLaptop: LocalIdentity = {
      ...bob,
      deviceId: 'dev_b1',
      label: 'Desktop',
    };

    const groupId = parseGroupId(generateGroupId());
    type MultiDevicePacket = {
      groupId: GroupId;
      fromId: TacitusId;
      fromDeviceId: string;
      toId: TacitusId;
      toDeviceId?: string;
      kind: 'handshake' | 'sender_key';
      body: string;
    };
    const queue: MultiDevicePacket[] = [];
    const nodes = new Map<
      string,
      { identity: LocalIdentity; mgr: GestoreSessioniGruppo }
    >();

    for (const id of [aliceAlpha, aliceBeta, bobLaptop]) {
      const nodeKey = `${id.tacitusId}::${id.deviceId}`;
      const mgr = createSessioniGruppo((gId, toId, kind, body, toDeviceId) => {
        queue.push({
          groupId: gId,
          fromId: id.tacitusId,
          fromDeviceId: id.deviceId!,
          toId,
          toDeviceId,
          kind,
          body,
        });
      });
      nodes.set(nodeKey, { identity: id, mgr });
    }

    const drainMultiDevice = async () => {
      for (let settle = 0; settle < 10; settle += 1) {
        while (queue.length > 0) {
          const pkt = queue.shift()!;
          const target = nodes.get(
            `${pkt.toId}::${pkt.toDeviceId ?? 'dev_b1'}`,
          );
          if (!target) continue;
          await target.mgr.riceviPairwise(
            target.identity,
            pkt.groupId,
            pkt.fromId,
            pkt.kind,
            pkt.body,
            pkt.fromDeviceId,
          );
        }
        await new Promise(resolve => setTimeout(resolve, 5));
        if (queue.length === 0) break;
      }
    };

    const onlineDevicesWithCarol = {
      [alice.tacitusId]: ['dev_a1', 'dev_a2'],
      [bob.tacitusId]: ['dev_b1'],
      [carol.tacitusId]: ['dev_c1'],
    };

    // When: sincronizza i membri su tutti i nodi inclusi i dispositivi gemelli e Carol iniziale
    const carolNode: LocalIdentity = {
      ...carol,
      deviceId: 'dev_c1',
      label: 'Carol',
    };
    const carolMgr = createSessioniGruppo(
      (gId, toId, kind, body, toDeviceId) => {
        queue.push({
          groupId: gId,
          fromId: carolNode.tacitusId,
          fromDeviceId: carolNode.deviceId!,
          toId,
          toDeviceId,
          kind,
          body,
        });
      },
    );
    nodes.set(`${carol.tacitusId}::dev_c1`, {
      identity: carolNode,
      mgr: carolMgr,
    });
    for (const { identity: id, mgr } of nodes.values()) {
      mgr.sincronizzaMembri(
        id,
        groupId,
        [alice.tacitusId, bob.tacitusId, carol.tacitusId],
        onlineDevicesWithCarol,
      );
    }
    await drainMultiDevice();

    // Then: entrambi i dispositivi di Alice hanno stabilito SenderKey verso Bob e tra loro (gemelli)
    const alphaMgr = nodes.get(`${alice.tacitusId}::dev_a1`)!.mgr;
    const betaMgr = nodes.get(`${alice.tacitusId}::dev_a2`)!.mgr;
    const bobMgr = nodes.get(`${bob.tacitusId}::dev_b1`)!.mgr;

    const cipherFromAlpha = alphaMgr.cifraMessaggio(groupId, 'da Alpha', 1_000);
    const cipherFromBeta = betaMgr.cifraMessaggio(groupId, 'da Beta', 1_001);

    // Bob decifra entrambi i dispositivi senza che la slot limit=2 sfratti il gemello; Beta decifra Alpha
    expect(
      bobMgr.decifraMessaggio(
        groupId,
        alice.tacitusId,
        cipherFromAlpha,
        'dev_a1',
      ).text,
    ).toBe('da Alpha');
    expect(
      bobMgr.decifraMessaggio(
        groupId,
        alice.tacitusId,
        cipherFromBeta,
        'dev_a2',
      ).text,
    ).toBe('da Beta');
    expect(
      betaMgr.decifraMessaggio(
        groupId,
        alice.tacitusId,
        cipherFromAlpha,
        'dev_a1',
      ).text,
    ).toBe('da Alpha');

    // When: presenza di Bob oscilla offline poi di nuovo online -> SenderKey di Alpha NON ruota
    const senderStateBefore = alphaMgr.esportaStati()[groupId]?.senderKey;
    alphaMgr.sincronizzaMembri(
      aliceAlpha,
      groupId,
      [alice.tacitusId, bob.tacitusId, carol.tacitusId],
      {
        [alice.tacitusId]: ['dev_a1', 'dev_a2'],
        [bob.tacitusId]: [],
        [carol.tacitusId]: ['dev_c1'],
      },
    );
    alphaMgr.sincronizzaMembri(
      aliceAlpha,
      groupId,
      [alice.tacitusId, bob.tacitusId, carol.tacitusId],
      onlineDevicesWithCarol,
    );
    expect(alphaMgr.esportaStati()[groupId]?.senderKey).toBe(senderStateBefore);

    // E quando Carol esce dal gruppo -> Alpha ruota la propria SenderKey ma su Bob NON viene sfrattata dev_a2
    alphaMgr.sincronizzaMembri(
      aliceAlpha,
      groupId,
      [alice.tacitusId, bob.tacitusId],
      {
        [alice.tacitusId]: ['dev_a1', 'dev_a2'],
        [bob.tacitusId]: ['dev_b1'],
      },
    );
    await drainMultiDevice();
    const cipherRotatedAlpha = alphaMgr.cifraMessaggio(
      groupId,
      'alpha ruotata',
      1_002,
    );
    const cipherAfterBeta = betaMgr.cifraMessaggio(
      groupId,
      'beta intatta',
      1_003,
    );
    expect(
      bobMgr.decifraMessaggio(
        groupId,
        alice.tacitusId,
        cipherRotatedAlpha,
        'dev_a1',
      ).text,
    ).toBe('alpha ruotata');
    expect(
      bobMgr.decifraMessaggio(
        groupId,
        alice.tacitusId,
        cipherAfterBeta,
        'dev_a2',
      ).text,
    ).toBe('beta intatta');

    alphaMgr.eliminaTutti();
    betaMgr.eliminaTutti();
    bobMgr.eliminaTutti();
    carolMgr.eliminaTutti();
  });

  it('mantiene pronto() a false se è presente solo un dispositivo gemello locale senza membri remoti e distribuisce a gemelli offline', async () => {
    // Given
    const alice = await createIdentity('alice');
    const bob = await createIdentity('bob');
    const aliceA: LocalIdentity = { ...alice, deviceId: 'dev_a1', label: 'A' };
    const aliceB: LocalIdentity = { ...alice, deviceId: 'dev_a2', label: 'B' };
    const bobA: LocalIdentity = { ...bob, deviceId: 'dev_b1', label: 'Bob' };
    const groupId = parseGroupId(generateGroupId());
    type Pkt = {
      fromId: TacitusId;
      fromDeviceId: string;
      toId: TacitusId;
      toDeviceId?: string;
      kind: 'handshake' | 'sender_key';
      body: string;
    };
    const queue: Pkt[] = [];
    const mk = (id: LocalIdentity) =>
      createSessioniGruppo((_gId, toId, kind, body, toDeviceId) => {
        queue.push({
          fromId: id.tacitusId,
          fromDeviceId: id.deviceId!,
          toId,
          toDeviceId,
          kind,
          body,
        });
      });
    const mgrA = mk(aliceA);
    const mgrB = mk(aliceB);
    const mgrBob = mk(bobA);

    const flushCrypto = () => new Promise(resolve => setTimeout(resolve, 10));

    // When: solo i gemelli di Alice sono sincronizzati (nessun peer remoto)
    const prontoSoloGemelli = mgrA.sincronizzaMembri(
      aliceA,
      groupId,
      [],
      { [alice.tacitusId]: ['dev_a1', 'dev_a2'] },
      ['dev_a2'],
    );
    mgrB.sincronizzaMembri(
      aliceB,
      groupId,
      [],
      { [alice.tacitusId]: ['dev_a1', 'dev_a2'] },
      ['dev_a1'],
    );

    for (let round = 0; round < 6; round += 1) {
      await flushCrypto();
      if (queue.length === 0) break;
      while (queue.length > 0) {
        const pkt = queue.shift()!;
        const dest =
          pkt.toDeviceId === 'dev_a2'
            ? { id: aliceB, mgr: mgrB }
            : { id: aliceA, mgr: mgrA };
        await dest.mgr.riceviPairwise(
          dest.id,
          groupId,
          pkt.fromId,
          pkt.kind,
          pkt.body,
          pkt.fromDeviceId,
        );
      }
    }

    // Then: pronto() resta false finché non ci sono membri remoti, anche se lo scambio gemelli è pronto
    expect(prontoSoloGemelli).toBe(false);
    expect(mgrA.pronto(groupId)).toBe(false);
    expect(mgrA.prontaPairwise(groupId, alice.tacitusId, 'dev_a2')).toBe(true);
    expect(() => mgrA.cifraMessaggio(groupId, 'bloccato', 1)).toThrow();

    // When: dev_a2 è offline (assente da onlineDevicesByMember) quando entra Bob, ma è passato in knownOwnSiblingDevices
    mgrA.sincronizzaMembri(
      aliceA,
      groupId,
      [alice.tacitusId, bob.tacitusId],
      { [alice.tacitusId]: ['dev_a1'], [bob.tacitusId]: ['dev_b1'] },
      ['dev_a2'],
    );
    mgrBob.sincronizzaMembri(bobA, groupId, [alice.tacitusId, bob.tacitusId], {
      [alice.tacitusId]: ['dev_a1'],
      [bob.tacitusId]: ['dev_b1'],
    });
    for (let step = 0; step < 8; step += 1) {
      await flushCrypto();
      if (queue.length === 0) break;
      while (queue.length > 0) {
        const pkt = queue.shift()!;
        const target =
          pkt.toId === bob.tacitusId
            ? { id: bobA, mgr: mgrBob }
            : pkt.toDeviceId === 'dev_a2'
              ? { id: aliceB, mgr: mgrB }
              : { id: aliceA, mgr: mgrA };
        await target.mgr.riceviPairwise(
          target.id,
          groupId,
          pkt.fromId,
          pkt.kind,
          pkt.body,
          pkt.fromDeviceId,
        );
      }
    }

    // Then: Alpha è pronto per Bob e ha accodato/consegnato la propria SenderKey anche al gemello offline dev_a2
    expect(mgrA.pronto(groupId)).toBe(true);
    const cipherFromAlpha = mgrA.cifraMessaggio(
      groupId,
      'ciao al gemello offline',
      2_000,
    );
    expect(
      mgrB.decifraMessaggio(groupId, alice.tacitusId, cipherFromAlpha, 'dev_a1')
        .text,
    ).toBe('ciao al gemello offline');

    mgrA.eliminaTutti();
    mgrB.eliminaTutti();
    mgrBob.eliminaTutti();
  });

  it('rifiuta offer gemelli ripetuti o con sessionTimestamp stantio senza sovrascrivere una sessione pronta e supporta riparaPairwise forzato', async () => {
    // Given
    const alice = await createIdentity('alice');
    const bob = await createIdentity('bob');
    const aliceA: LocalIdentity = { ...alice, deviceId: 'dev_a1', label: 'A' };
    const aliceB: LocalIdentity = { ...alice, deviceId: 'dev_a2', label: 'B' };
    const bobA: LocalIdentity = { ...bob, deviceId: 'dev_b1', label: 'Bob' };
    const groupId = parseGroupId(generateGroupId());
    const sentA: Array<{
      toId: TacitusId;
      kind: 'handshake' | 'sender_key';
      body: string;
      toDeviceId?: string;
    }> = [];
    const sentB: typeof sentA = [];
    const sentBob: typeof sentA = [];

    const mgrA = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      sentA.push({ toId, kind, body, toDeviceId });
    });
    const mgrStaleSender = createSessioniGruppo(
      (_g, toId, kind, body, toDeviceId) => {
        sentStale.push({ toId, kind, body, toDeviceId });
      },
    );
    const sentStale: typeof sentA = [];
    const mgrB = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      sentB.push({ toId, kind, body, toDeviceId });
    });
    const mgrBob = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      sentBob.push({ toId, kind, body, toDeviceId });
    });

    const online = {
      [alice.tacitusId]: ['dev_a1', 'dev_a2'],
      [bob.tacitusId]: ['dev_b1'],
    };
    const flushCrypto = () => new Promise(resolve => setTimeout(resolve, 10));

    // Cattura prima una offerta autentica con sessionTimestamp più vecchio da Alice
    mgrStaleSender.sincronizzaMembri(
      aliceA,
      groupId,
      [alice.tacitusId, bob.tacitusId],
      online,
      ['dev_a2'],
    );
    await flushCrypto();
    const staleSignedOffer = sentStale.find(
      p =>
        p.toId === alice.tacitusId &&
        p.toDeviceId === 'dev_a2' &&
        p.kind === 'handshake',
    );
    expect(staleSignedOffer).toBeDefined();
    mgrStaleSender.eliminaTutti();

    mgrA.sincronizzaMembri(
      aliceA,
      groupId,
      [alice.tacitusId, bob.tacitusId],
      online,
      ['dev_a2'],
    );
    mgrB.sincronizzaMembri(
      aliceB,
      groupId,
      [alice.tacitusId, bob.tacitusId],
      online,
      ['dev_a1'],
    );
    mgrBob.sincronizzaMembri(
      bobA,
      groupId,
      [alice.tacitusId, bob.tacitusId],
      online,
    );
    await flushCrypto();

    const deliverPending = async () => {
      for (let i = 0; i < 8; i += 1) {
        await flushCrypto();
        let moved = false;
        for (const [fromId, fromDev, list] of [
          [alice.tacitusId, 'dev_a1', sentA],
          [alice.tacitusId, 'dev_a2', sentB],
          [bob.tacitusId, 'dev_b1', sentBob],
        ] as const) {
          for (const pkt of list.splice(0)) {
            moved = true;
            const dest =
              pkt.toId === bob.tacitusId
                ? { id: bobA, mgr: mgrBob }
                : pkt.toDeviceId === 'dev_a2'
                  ? { id: aliceB, mgr: mgrB }
                  : { id: aliceA, mgr: mgrA };
            await dest.mgr.riceviPairwise(
              dest.id,
              groupId,
              fromId,
              pkt.kind,
              pkt.body,
              fromDev,
            );
          }
        }
        await flushCrypto();
        if (
          !moved &&
          sentA.length === 0 &&
          sentB.length === 0 &&
          sentBob.length === 0
        ) {
          break;
        }
      }
    };

    const capturedSiblingOffer = sentA.find(
      p =>
        p.toId === alice.tacitusId &&
        p.toDeviceId === 'dev_a2' &&
        p.kind === 'handshake',
    );
    expect(capturedSiblingOffer).toBeDefined();

    await deliverPending();
    expect(mgrB.prontaPairwise(groupId, alice.tacitusId, 'dev_a1')).toBe(true);
    const msgBeforeReplay = mgrA.cifraMessaggio(
      groupId,
      'prima del replay',
      100,
    );
    expect(
      mgrB.decifraMessaggio(groupId, alice.tacitusId, msgBeforeReplay, 'dev_a1')
        .text,
    ).toBe('prima del replay');

    // When: attaccante rigioca esattamente lo stesso offer gemello catturato
    await expect(
      mgrB.riceviPairwise(
        aliceB,
        groupId,
        alice.tacitusId,
        'handshake',
        capturedSiblingOffer!.body,
        'dev_a1',
      ),
    ).rejects.toThrow();

    // And: un'offerta autentica catturata precedentemente (sessionTimestamp <= ultimo accettato) viene comunque rifiutata
    await expect(
      mgrB.riceviPairwise(
        aliceB,
        groupId,
        alice.tacitusId,
        'handshake',
        staleSignedOffer!.body,
        'dev_a1',
      ),
    ).rejects.toThrow();

    // Then: la sessione pronta e la ricezione SenderKey restano intatte
    expect(mgrB.prontaPairwise(groupId, alice.tacitusId, 'dev_a1')).toBe(true);
    const msgAfterReplay = mgrA.cifraMessaggio(groupId, 'dopo replay', 101);
    expect(
      mgrB.decifraMessaggio(groupId, alice.tacitusId, msgAfterReplay, 'dev_a1')
        .text,
    ).toBe('dopo replay');

    // When: riparaPairwise(..., force = true) forza una nuova offerta anche con sessione già pronta
    sentBob.length = 0;
    const forced = mgrBob.riparaPairwise(
      bobA,
      groupId,
      alice.tacitusId,
      'dev_a1',
      true,
    );
    expect(forced).toBe(true);
    expect(
      sentBob.some(
        p =>
          p.toId === alice.tacitusId &&
          p.toDeviceId === 'dev_a1' &&
          p.kind === 'handshake',
      ),
    ).toBe(true);

    mgrA.eliminaTutti();
    mgrB.eliminaTutti();
    mgrBob.eliminaTutti();
  });

  it('non invia offerte legacy premature per peer in deferInitialPairwisePeers prima del suo deviceId reale', async () => {
    // Given: Alice < Bob e Bob ha deviceId reale dev_b1, non ancora noto a sincornizzazione iniziale
    const identities = await Promise.all([
      createIdentity('alice_first'),
      createIdentity('bob_second'),
    ]);
    identities.sort((a, b) => (a.tacitusId < b.tacitusId ? -1 : 1));
    const [alice, bob] = identities;
    const aliceDev: LocalIdentity = {
      ...alice,
      deviceId: 'dev_a1',
      label: 'A',
    };
    const bobDev: LocalIdentity = { ...bob, deviceId: 'dev_b1', label: 'B' };
    const groupId = parseGroupId(generateGroupId());

    const sentAlice: Array<{
      toId: TacitusId;
      kind: 'handshake' | 'sender_key';
      body: string;
      toDeviceId?: string;
    }> = [];
    const sentBob: typeof sentAlice = [];
    const aliceMgr = createSessioniGruppo(
      (_g, toId, kind, body, toDeviceId) => {
        sentAlice.push({ toId, kind, body, toDeviceId });
      },
    );
    const bobMgr = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      sentBob.push({ toId, kind, body, toDeviceId });
    });

    // When: sincronizzaMembri riceve Bob come membro accettato ma senza ancora dispositivi noti
    const deferred = new Set([bob.tacitusId]);
    aliceMgr.sincronizzaMembri(
      aliceDev,
      groupId,
      [alice.tacitusId, bob.tacitusId],
      undefined,
      [],
      deferred,
    );

    // Then: nessuna offerta legacy viene inviata prima di conoscere dev_b1
    expect(sentAlice).toHaveLength(0);
    expect(aliceMgr.pronto(groupId)).toBe(false);

    // When: arriva il dispositivo reale dev_b1 per Bob (e Alice per Bob) e i frame viaggiano con fromDeviceId reali
    aliceMgr.sincronizzaMembri(
      aliceDev,
      groupId,
      [alice.tacitusId, bob.tacitusId],
      {
        [alice.tacitusId]: ['dev_a1'],
        [bob.tacitusId]: ['dev_b1'],
      },
    );
    bobMgr.sincronizzaMembri(
      bobDev,
      groupId,
      [alice.tacitusId, bob.tacitusId],
      {
        [alice.tacitusId]: ['dev_a1'],
        [bob.tacitusId]: ['dev_b1'],
      },
    );
    expect(sentAlice.some(p => p.toDeviceId === 'dev_b1')).toBe(true);
    expect(sentAlice.some(p => p.toDeviceId === undefined)).toBe(false);

    for (let round = 0; round < 6; round += 1) {
      for (const pkt of sentAlice.splice(0)) {
        await bobMgr.riceviPairwise(
          bobDev,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a1',
        );
      }
      for (const pkt of sentBob.splice(0)) {
        await aliceMgr.riceviPairwise(
          aliceDev,
          groupId,
          bob.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_b1',
        );
      }
    }

    // Then: entrambi completano pairwise e SenderKey sul deviceId reale senza errori
    expect(aliceMgr.prontaPairwise(groupId, bob.tacitusId, 'dev_b1')).toBe(
      true,
    );
    expect(bobMgr.prontaPairwise(groupId, alice.tacitusId, 'dev_a1')).toBe(
      true,
    );
    expect(aliceMgr.pronto(groupId)).toBe(true);
    expect(bobMgr.pronto(groupId)).toBe(true);

    aliceMgr.eliminaTutti();
    bobMgr.eliminaTutti();
  });

  it('cifra e decifra segnali pairwise di chiamata con Double Ratchet per peer senza avanzare la SenderKey del gruppo', async () => {
    // Given: gruppo con Alice, Bob e Carol con sessioni pairwise e SenderKey pronte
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

    const senderKeyBeforeAlice = aliceMgr.esportaStati()[groupId].senderKey;
    const senderKeyBeforeBob = bobMgr.esportaStati()[groupId].senderKey;
    expect(senderKeyBeforeAlice).toBeDefined();
    expect(senderKeyBeforeBob).toBeDefined();

    // When: Alice invia un segnale SDP/media_key pairwise a Bob e Bob risponde ad Alice
    const offerPayload = JSON.stringify({
      kind: 'offer',
      sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n',
      keyId: 0,
    });
    const answerPayload = JSON.stringify({
      kind: 'answer',
      sdp: 'v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\n',
      keyId: 0,
    });
    const encryptedOffer = await aliceMgr.cifraSegnalePairwise(
      groupId,
      bob.tacitusId,
      offerPayload,
    );
    const decryptedOffer = await bobMgr.decifraSegnalePairwise(
      groupId,
      alice.tacitusId,
      encryptedOffer,
    );
    const encryptedAnswer = await bobMgr.cifraSegnalePairwise(
      groupId,
      alice.tacitusId,
      answerPayload,
    );
    const decryptedAnswer = await aliceMgr.decifraSegnalePairwise(
      groupId,
      bob.tacitusId,
      encryptedAnswer,
    );

    // Then: round-trip bidirezionale riuscito, Carol non può decifrare, e la SenderKey resta identica (iterazione invariata)
    expect(decryptedOffer).toBe(offerPayload);
    expect(decryptedAnswer).toBe(answerPayload);
    expect(() =>
      carolMgr.decifraSegnalePairwise(groupId, alice.tacitusId, encryptedOffer),
    ).toThrow();
    expect(aliceMgr.esportaStati()[groupId].senderKey).toBe(
      senderKeyBeforeAlice,
    );
    expect(bobMgr.esportaStati()[groupId].senderKey).toBe(senderKeyBeforeBob);

    // And: i normali messaggi di gruppo continuano a partire dall'iterazione 0 della SenderKey
    const broadcastCipher = aliceMgr.cifraMessaggio(
      groupId,
      'messaggio broadcast dopo chiamata',
      7_000,
    );
    expect(JSON.parse(broadcastCipher).header.iteration).toBe(0);
    expect(
      bobMgr.decifraMessaggio(groupId, alice.tacitusId, broadcastCipher).text,
    ).toBe('messaggio broadcast dopo chiamata');
    expect(
      carolMgr.decifraMessaggio(groupId, alice.tacitusId, broadcastCipher).text,
    ).toBe('messaggio broadcast dopo chiamata');

    aliceMgr.eliminaTutti();
    bobMgr.eliminaTutti();
    carolMgr.eliminaTutti();
  });

  it('richiede match esatto per deviceId esplicito, mantiene fallback solo se omesso e segnala errore se canale assente (H1)', async () => {
    // Given: Alice (dev_a1) e Bob (dev_b1) con sessione pairwise pronta sul deviceId reale
    const aliceDev: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
    const bobDev: LocalIdentity = { ...bob, deviceId: 'dev_b1' };
    const groupId = parseGroupId(generateGroupId());
    const sentAlice: Array<{
      toId: TacitusId;
      kind: 'handshake' | 'sender_key';
      body: string;
    }> = [];
    const sentBob: typeof sentAlice = [];
    const aliceMgr = createSessioniGruppo((_g, toId, kind, body) => {
      sentAlice.push({ toId, kind, body });
    });
    const bobMgr = createSessioniGruppo((_g, toId, kind, body) => {
      sentBob.push({ toId, kind, body });
    });

    // When: prima che la sessione pairwise esista -> errore esplicito
    expect(() =>
      aliceMgr.cifraSegnalePairwise(groupId, bob.tacitusId, 'ping', 'dev_b1'),
    ).toThrow('Canale cifrato del gruppo non pronto per questo partecipante.');
    expect(() =>
      bobMgr.decifraSegnalePairwise(groupId, alice.tacitusId, '{}', 'dev_a1'),
    ).toThrow('Canale cifrato del gruppo non pronto per questo partecipante.');

    // Given: sessione pairwise stabilita con deviceId espliciti
    const online = {
      [alice.tacitusId]: ['dev_a1'],
      [bob.tacitusId]: ['dev_b1'],
    };
    aliceMgr.sincronizzaMembri(
      aliceDev,
      groupId,
      [alice.tacitusId, bob.tacitusId],
      online,
    );
    bobMgr.sincronizzaMembri(
      bobDev,
      groupId,
      [alice.tacitusId, bob.tacitusId],
      online,
    );
    for (let round = 0; round < 6; round += 1) {
      for (const pkt of sentAlice.splice(0)) {
        await bobMgr.riceviPairwise(
          bobDev,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a1',
        );
      }
      for (const pkt of sentBob.splice(0)) {
        await aliceMgr.riceviPairwise(
          aliceDev,
          groupId,
          bob.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_b1',
        );
      }
    }

    // When: cifra con deviceId esplicito e decifra omettendo deviceId (fallback consentito solo quando deviceId è omesso)
    const ctExplicit = await aliceMgr.cifraSegnalePairwise(
      groupId,
      bob.tacitusId,
      '{"kind":"ice","candidate":"c1"}',
      'dev_b1',
    );
    const ptFallback = await bobMgr.decifraSegnalePairwise(
      groupId,
      alice.tacitusId,
      ctExplicit,
    );
    expect(ptFallback).toBe('{"kind":"ice","candidate":"c1"}');

    // Then: un deviceId esplicito diverso/sconosciuto DEVE fallire invece di cifrare o decifrare silenziosamente per un altro dispositivo
    expect(() =>
      aliceMgr.cifraSegnalePairwise(
        groupId,
        bob.tacitusId,
        '{"kind":"media_key","keyId":1}',
        'dev_b2_unready',
      ),
    ).toThrow('Canale cifrato del gruppo non pronto per questo partecipante.');
    expect(() =>
      bobMgr.decifraSegnalePairwise(
        groupId,
        alice.tacitusId,
        ctExplicit,
        'dev_a2_unknown',
      ),
    ).toThrow('Canale cifrato del gruppo non pronto per questo partecipante.');

    aliceMgr.eliminaTutti();
    bobMgr.eliminaTutti();
  });

  it('supporta cifraSegnalePairwise e decifraSegnalePairwise bidirezionali tra dispositivi gemelli della stessa identità con AAD separato per dominio (H1)', async () => {
    // Given: due dispositivi gemelli di Alice (dev_a1 e dev_a2) nello stesso gruppo con Bob
    const aliceDev1: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
    const aliceDev2: LocalIdentity = { ...alice, deviceId: 'dev_a2' };
    const groupId = parseGroupId(generateGroupId());
    const queue: Array<{
      fromDeviceId: string;
      toDeviceId: string;
      kind: 'handshake' | 'sender_key';
      body: string;
    }> = [];

    const dev1Mgr = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      if (toId === alice.tacitusId && toDeviceId) {
        queue.push({ fromDeviceId: 'dev_a1', toDeviceId, kind, body });
      }
    });
    const dev2Mgr = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      if (toId === alice.tacitusId && toDeviceId) {
        queue.push({ fromDeviceId: 'dev_a2', toDeviceId, kind, body });
      }
    });

    const online = {
      [alice.tacitusId]: ['dev_a1', 'dev_a2'],
      [bob.tacitusId]: ['dev_b1'],
    };
    dev1Mgr.sincronizzaMembri(
      aliceDev1,
      groupId,
      [alice.tacitusId, bob.tacitusId],
      online,
    );
    dev2Mgr.sincronizzaMembri(
      aliceDev2,
      groupId,
      [alice.tacitusId, bob.tacitusId],
      online,
    );

    // Attendi il completamento dell'handshake asincrono tra dispositivi gemelli
    for (let round = 0; round < 10; round += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
      const batch = queue.splice(0);
      for (const pkt of batch) {
        if (pkt.toDeviceId === 'dev_a2') {
          await dev2Mgr.riceviPairwise(
            aliceDev2,
            groupId,
            alice.tacitusId,
            pkt.kind,
            pkt.body,
            pkt.fromDeviceId,
          );
        } else if (pkt.toDeviceId === 'dev_a1') {
          await dev1Mgr.riceviPairwise(
            aliceDev1,
            groupId,
            alice.tacitusId,
            pkt.kind,
            pkt.body,
            pkt.fromDeviceId,
          );
        }
      }
    }

    expect(dev1Mgr.prontaPairwise(groupId, alice.tacitusId, 'dev_a2')).toBe(
      true,
    );
    expect(dev2Mgr.prontaPairwise(groupId, alice.tacitusId, 'dev_a1')).toBe(
      true,
    );

    // When: dev_a1 e dev_a2 scambiano segnali di chiamata cifrati sul canale sibling AES-GCM
    const offerPayload = JSON.stringify({
      kind: 'offer',
      sdp: 'v=0\r\n',
      keyId: 0,
    });
    const answerPayload = JSON.stringify({
      kind: 'answer',
      sdp: 'v=0\r\n',
      keyId: 0,
    });
    const ctOffer = await dev1Mgr.cifraSegnalePairwise(
      groupId,
      alice.tacitusId,
      offerPayload,
      'dev_a2',
    );
    const ptOffer = await dev2Mgr.decifraSegnalePairwise(
      groupId,
      alice.tacitusId,
      ctOffer,
      'dev_a1',
    );
    const ctAnswer = await dev2Mgr.cifraSegnalePairwise(
      groupId,
      alice.tacitusId,
      answerPayload,
      'dev_a1',
    );
    const ptAnswer = await dev1Mgr.decifraSegnalePairwise(
      groupId,
      alice.tacitusId,
      ctAnswer,
      'dev_a2',
    );

    // Then: round-trip bidirezionale riuscito e riflessione verso lo stesso mittente bloccata dall'AAD direzionale
    expect(ptOffer).toBe(offerPayload);
    expect(ptAnswer).toBe(answerPayload);
    await expect(
      Promise.resolve().then(() =>
        dev1Mgr.decifraSegnalePairwise(
          groupId,
          alice.tacitusId,
          ctOffer,
          'dev_a2',
        ),
      ),
    ).rejects.toThrow();

    // And: un sibling deviceId sconosciuto o omesso viene rifiutato
    expect(() =>
      dev1Mgr.cifraSegnalePairwise(
        groupId,
        alice.tacitusId,
        offerPayload,
        'dev_a3',
      ),
    ).toThrow('Canale cifrato del gruppo non pronto per questo partecipante.');
    expect(() =>
      dev1Mgr.cifraSegnalePairwise(groupId, alice.tacitusId, offerPayload),
    ).toThrow('Canale cifrato del gruppo non pronto per questo partecipante.');

    dev1Mgr.eliminaTutti();
    dev2Mgr.eliminaTutti();
  });

  it('non distrugge un handshake pairwise in corso con riparaPairwise(force=true) prima di 5s e lo sostituisce solo dopo stallo >= 5s (B2)', async () => {
    // Given: Alice (dev_a1) e Bob (dev_b1) avviano un handshake pairwise in corso (!ready)
    const identities = await Promise.all([
      createIdentity('b2_alice'),
      createIdentity('b2_bob'),
    ]);
    identities.sort((a, b) => (a.tacitusId < b.tacitusId ? -1 : 1));
    const [first, second] = identities;
    const firstDev: LocalIdentity = { ...first, deviceId: 'dev_a1' };
    const secondDev: LocalIdentity = { ...second, deviceId: 'dev_b1' };
    const groupId = parseGroupId(generateGroupId());

    const sentFirst: Array<{
      toId: TacitusId;
      kind: 'handshake' | 'sender_key';
      body: string;
      toDeviceId?: string;
    }> = [];
    const sentSecond: typeof sentFirst = [];
    const firstMgr = createSessioniGruppo(
      (_g, toId, kind, body, toDeviceId) => {
        sentFirst.push({ toId, kind, body, toDeviceId });
      },
    );
    const secondMgr = createSessioniGruppo(
      (_g, toId, kind, body, toDeviceId) => {
        sentSecond.push({ toId, kind, body, toDeviceId });
      },
    );

    let now = 100_000;
    const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const online = {
        [first.tacitusId]: ['dev_a1'],
        [second.tacitusId]: ['dev_b1'],
      };
      firstMgr.sincronizzaMembri(
        firstDev,
        groupId,
        [first.tacitusId, second.tacitusId],
        online,
      );
      secondMgr.sincronizzaMembri(
        secondDev,
        groupId,
        [first.tacitusId, second.tacitusId],
        online,
      );
      expect(sentFirst).toHaveLength(1);
      const initialOffer = sentFirst.shift()!;

      // When: riparaPairwise(..., force=true) viene chiamato mentre l'handshake è in volo (< 5000ms)
      now += 2_000;
      const repairedTooEarly = firstMgr.riparaPairwise(
        firstDev,
        groupId,
        second.tacitusId,
        'dev_b1',
        true,
      );

      // Then: NON distrugge l'handshake in corso e non reinvia offerte duplicate
      expect(repairedTooEarly).toBe(false);
      expect(sentFirst).toHaveLength(0);

      // When: la risposta di Bob torna per l'offerta originale -> l'handshake in volo completa pulito
      await secondMgr.riceviPairwise(
        secondDev,
        groupId,
        first.tacitusId,
        initialOffer.kind,
        initialOffer.body,
        'dev_a1',
      );
      for (const pkt of sentSecond.splice(0)) {
        await firstMgr.riceviPairwise(
          firstDev,
          groupId,
          second.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_b1',
        );
      }
      for (const pkt of sentFirst.splice(0)) {
        await secondMgr.riceviPairwise(
          secondDev,
          groupId,
          first.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a1',
        );
      }
      expect(firstMgr.prontaPairwise(groupId, second.tacitusId, 'dev_b1')).toBe(
        true,
      );

      // When: un altro handshake rimane in stallo >= 5000ms senza completarsi
      const staleGroupId = parseGroupId(generateGroupId());
      sentFirst.length = 0;
      firstMgr.sincronizzaMembri(
        firstDev,
        staleGroupId,
        [first.tacitusId, second.tacitusId],
        online,
      );
      expect(sentFirst).toHaveLength(1);
      sentFirst.length = 0;

      now += 5_500;
      const repairedAfterStall = firstMgr.riparaPairwise(
        firstDev,
        staleGroupId,
        second.tacitusId,
        'dev_b1',
        true,
      );

      // Then: dopo >= 5s di stallo riparaPairwise(force=true) sostituisce la sessione bloccata
      expect(repairedAfterStall).toBe(true);
      expect(sentFirst).toHaveLength(1);
    } finally {
      dateNowSpy.mockRestore();
      firstMgr.eliminaTutti();
      secondMgr.eliminaTutti();
    }
  });

  it('reinvia subito sibling.offer quando il gemello iniziatore riceve un offer di recovery dopo un invio precoce perso (evita stallo di 5s)', async () => {
    // Given: dev_a1 (< dev_a2, iniziatore) invia sibling.offer prima che dev_a2 abbia il gruppo sincronizzato (offerta persa)
    const aliceDev1: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
    const aliceDev2: LocalIdentity = { ...alice, deviceId: 'dev_a2' };
    const groupId = parseGroupId(generateGroupId());
    let now = 5_000_000;
    const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);

    const sentDev1: Array<{
      kind: 'handshake' | 'sender_key';
      body: string;
      toDeviceId?: string;
    }> = [];
    const sentDev2: typeof sentDev1 = [];
    const dev1Mgr = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      if (toId === alice.tacitusId) {
        sentDev1.push({ kind, body, toDeviceId });
      }
    });
    const dev2Mgr = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      if (toId === alice.tacitusId) {
        sentDev2.push({ kind, body, toDeviceId });
      }
    });

    try {
      const online = {
        [alice.tacitusId]: ['dev_a1', 'dev_a2'],
        [bob.tacitusId]: ['dev_b1'],
      };
      dev1Mgr.sincronizzaMembri(
        aliceDev1,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
        ['dev_a2'],
      );
      await vi.waitFor(() => {
        expect(sentDev1.some(p => p.kind === 'handshake')).toBe(true);
      });

      // Simula perdita della prima sibling.offer (dev_a2 non aveva ancora il gruppo)
      sentDev1.length = 0;

      // When: 300ms dopo dev_a2 sincronizza il gruppo e invia una sibling.offer forzata verso dev_a1
      now += 300;
      dev2Mgr.sincronizzaMembri(
        aliceDev2,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
        ['dev_a1'],
      );
      dev2Mgr.riparaPairwise(
        aliceDev2,
        groupId,
        alice.tacitusId,
        'dev_a1',
        true,
      );
      await vi.waitFor(() => {
        expect(sentDev2.some(p => p.kind === 'handshake')).toBe(true);
      });
      const dev2Offer = sentDev2.shift();
      expect(dev2Offer?.kind).toBe('handshake');

      await dev1Mgr.riceviPairwise(
        aliceDev1,
        groupId,
        alice.tacitusId,
        dev2Offer!.kind,
        dev2Offer!.body,
        'dev_a2',
      );

      // Then: dev_a1 reinvia immediatamente la propria sibling.offer (senza attendere 5s di stall timeout)
      const resentOffer = sentDev1.find(p => p.kind === 'handshake');
      expect(resentOffer).toBeDefined();

      // And: completando il round-trip entrambi i gemelli risultano subito pronti
      await dev2Mgr.riceviPairwise(
        aliceDev2,
        groupId,
        alice.tacitusId,
        resentOffer!.kind,
        resentOffer!.body,
        'dev_a1',
      );
      await vi.waitFor(() => {
        expect(sentDev2.some(p => p.kind === 'handshake')).toBe(true);
      });
      for (const pkt of sentDev2.splice(0)) {
        await dev1Mgr.riceviPairwise(
          aliceDev1,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a2',
        );
      }
      expect(dev1Mgr.prontaPairwise(groupId, alice.tacitusId, 'dev_a2')).toBe(
        true,
      );
      expect(dev2Mgr.prontaPairwise(groupId, alice.tacitusId, 'dev_a1')).toBe(
        true,
      );
    } finally {
      dateNowSpy.mockRestore();
      dev1Mgr.eliminaTutti();
      dev2Mgr.eliminaTutti();
    }
  });

  it('emette una nuova sibling.offer con handshakeNonce e sessionTimestamp freschi su recovery dell’iniziatore senza rigiocare il vecchio nonce', async () => {
    // Given: dev_a1 (< dev_a2, iniziatore) invia sibling.offer N_1 mentre dev_a2 è chiuso; dev_a2 poi riceve N_1 e invia una propria offer di recovery
    const aliceDev1: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
    const aliceDev2: LocalIdentity = { ...alice, deviceId: 'dev_a2' };
    const bobDev1: LocalIdentity = { ...bob, deviceId: 'dev_b1' };
    const groupId = parseGroupId(generateGroupId());
    let now = 6_000_000;
    const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);

    const sentDev1: Array<{
      toId: TacitusId;
      kind: 'handshake' | 'sender_key';
      body: string;
      toDeviceId?: string;
    }> = [];
    const sentDev2: typeof sentDev1 = [];
    const sentBob: typeof sentDev1 = [];

    const dev1Mgr = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      sentDev1.push({ toId, kind, body, toDeviceId });
    });
    const dev2Mgr = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      sentDev2.push({ toId, kind, body, toDeviceId });
    });
    const bobMgr = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      sentBob.push({ toId, kind, body, toDeviceId });
    });

    try {
      const online = {
        [alice.tacitusId]: ['dev_a1', 'dev_a2'],
        [bob.tacitusId]: ['dev_b1'],
      };
      dev1Mgr.sincronizzaMembri(
        aliceDev1,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
        ['dev_a2'],
      );
      dev2Mgr.sincronizzaMembri(
        aliceDev2,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
        ['dev_a1'],
      );
      bobMgr.sincronizzaMembri(
        bobDev1,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
      );
      await vi.waitFor(() => {
        expect(
          sentDev1.some(
            p => p.toId === alice.tacitusId && p.kind === 'handshake',
          ),
        ).toBe(true);
      });

      // Completa pairwise con Bob così entrambi i device di Alice possono cifrare
      for (let round = 0; round < 6; round += 1) {
        for (const pkt of sentDev1.splice(0)) {
          if (pkt.toId === bob.tacitusId) {
            await bobMgr.riceviPairwise(
              bobDev1,
              groupId,
              alice.tacitusId,
              pkt.kind,
              pkt.body,
              'dev_a1',
            );
          } else {
            // Conserva l'offerta sibling N_1 di dev_a1 per consegnarla separatamente
            sentDev1.push(pkt);
            continue;
          }
        }
        for (const pkt of sentDev2.splice(0)) {
          if (pkt.toId === bob.tacitusId) {
            await bobMgr.riceviPairwise(
              bobDev1,
              groupId,
              alice.tacitusId,
              pkt.kind,
              pkt.body,
              'dev_a2',
            );
          }
        }
        for (const pkt of sentBob.splice(0)) {
          if (pkt.toDeviceId === 'dev_a1') {
            await dev1Mgr.riceviPairwise(
              aliceDev1,
              groupId,
              bob.tacitusId,
              pkt.kind,
              pkt.body,
              'dev_b1',
            );
          } else if (pkt.toDeviceId === 'dev_a2') {
            await dev2Mgr.riceviPairwise(
              aliceDev2,
              groupId,
              bob.tacitusId,
              pkt.kind,
              pkt.body,
              'dev_b1',
            );
          }
        }
      }

      const initialOfferPkt = sentDev1.find(
        p => p.toId === alice.tacitusId && p.kind === 'handshake',
      )!;
      expect(initialOfferPkt).toBeDefined();
      const initialOffer = JSON.parse(initialOfferPkt.body) as {
        handshakeNonce: string;
        sessionTimestamp: number;
        ephKemEk: string;
      };
      sentDev1.length = 0;

      // dev_a2 invia una offer di recovery verso dev_a1 e nel frattempo accetta N_1 (dalla coda offline)
      now += 300;
      dev2Mgr.riparaPairwise(
        aliceDev2,
        groupId,
        alice.tacitusId,
        'dev_a1',
        true,
      );
      await vi.waitFor(() => {
        expect(
          sentDev2.some(
            p => p.toId === alice.tacitusId && p.kind === 'handshake',
          ),
        ).toBe(true);
      });
      const dev2RecoveryOffer = sentDev2.find(
        p => p.toId === alice.tacitusId && p.kind === 'handshake',
      )!;
      expect(dev2RecoveryOffer).toBeDefined();
      sentDev2.length = 0;

      await dev2Mgr.riceviPairwise(
        aliceDev2,
        groupId,
        alice.tacitusId,
        initialOfferPkt.kind,
        initialOfferPkt.body,
        'dev_a1',
      );
      const dev2AnswerForN1 = sentDev2.splice(0);
      expect(dev2AnswerForN1.some(p => p.kind === 'handshake')).toBe(true);

      // When: dev_a1 riceve l'offer di recovery di dev_a2 PRIMA di ricevere answer(N_1)
      await dev1Mgr.riceviPairwise(
        aliceDev1,
        groupId,
        alice.tacitusId,
        dev2RecoveryOffer.kind,
        dev2RecoveryOffer.body,
        'dev_a2',
      );

      // Then: dev_a1 emette una NUOVA sibling.offer con nonce, chiave KEM e timestamp strettamente nuovi (mai replay di N_1!)
      const freshOfferPkt = sentDev1.find(
        p => p.toId === alice.tacitusId && p.kind === 'handshake',
      )!;
      expect(freshOfferPkt).toBeDefined();
      const freshOffer = JSON.parse(freshOfferPkt.body) as {
        handshakeNonce: string;
        sessionTimestamp: number;
        ephKemEk: string;
      };
      expect(freshOffer.handshakeNonce).not.toBe(initialOffer.handshakeNonce);
      expect(freshOffer.ephKemEk).not.toBe(initialOffer.ephKemEk);
      expect(freshOffer.sessionTimestamp).toBeGreaterThan(
        initialOffer.sessionTimestamp,
      );
      sentDev1.length = 0;

      // When: dev_a2 accetta freshOffer senza errore di replay e dev_a1 riceve prima answer(N_1) e poi answer(N_1_fresh)
      await dev2Mgr.riceviPairwise(
        aliceDev2,
        groupId,
        alice.tacitusId,
        freshOfferPkt.kind,
        freshOfferPkt.body,
        'dev_a1',
      );
      const dev2AnswerForFresh = sentDev2.splice(0);

      for (const pkt of dev2AnswerForN1) {
        await dev1Mgr.riceviPairwise(
          aliceDev1,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a2',
        );
      }
      // Scarta la vecchia sender_key cifrata con N_1 e consegna answer(N_1_fresh) + sender_key fresca
      sentDev1.length = 0;
      for (const pkt of dev2AnswerForFresh) {
        await dev1Mgr.riceviPairwise(
          aliceDev1,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a2',
        );
      }
      for (const pkt of sentDev1.splice(0)) {
        if (pkt.toId === alice.tacitusId) {
          await dev2Mgr.riceviPairwise(
            aliceDev2,
            groupId,
            alice.tacitusId,
            pkt.kind,
            pkt.body,
            'dev_a1',
          );
        }
      }

      // Then: entrambi i dispositivi convergono puliti con decifratura bidirezionale funzionante
      expect(dev1Mgr.prontaPairwise(groupId, alice.tacitusId, 'dev_a2')).toBe(
        true,
      );
      expect(dev2Mgr.prontaPairwise(groupId, alice.tacitusId, 'dev_a1')).toBe(
        true,
      );
      const fromDev1 = dev1Mgr.cifraMessaggio(groupId, 'da mobile', 1_000);
      const fromDev2 = dev2Mgr.cifraMessaggio(groupId, 'da browser', 1_001);
      expect(
        dev2Mgr.decifraMessaggio(groupId, alice.tacitusId, fromDev1, 'dev_a1')
          .text,
      ).toBe('da mobile');
      expect(
        dev1Mgr.decifraMessaggio(groupId, alice.tacitusId, fromDev2, 'dev_a2')
          .text,
      ).toBe('da browser');

      // And: il replay di una sibling.answer già consumata continua a essere rifiutato (e non come StalePairwiseFrameError)
      const replayedAnswer = dev2AnswerForFresh.find(
        p => p.kind === 'handshake',
      )!;
      let replayErr: unknown;
      try {
        await dev1Mgr.riceviPairwise(
          aliceDev1,
          groupId,
          alice.tacitusId,
          replayedAnswer.kind,
          replayedAnswer.body,
          'dev_a2',
        );
      } catch (err) {
        replayErr = err;
      }
      expect(replayErr).toBeInstanceOf(Error);
      expect(replayErr).not.toBeInstanceOf(StalePairwiseFrameError);
      expect((replayErr as Error).message).toBe(
        'Risposta di verifica dispositivo già utilizzata.',
      );
    } finally {
      dateNowSpy.mockRestore();
      dev1Mgr.eliminaTutti();
      dev2Mgr.eliminaTutti();
      bobMgr.eliminaTutti();
    }
  });

  it('converge senza errori e con decifratura bidirezionale su sibling.offer e sibling.answer incrociate su dev_a1 < dev_a2 e dev_a2 > dev_a1', async () => {
    // Given: dev_a1 (< dev_a2) e dev_a2 (> dev_a1) emettono entrambi una sibling.offer in volo nello stesso gruppo con Bob
    const aliceDev1: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
    const aliceDev2: LocalIdentity = { ...alice, deviceId: 'dev_a2' };
    const bobDev1: LocalIdentity = { ...bob, deviceId: 'dev_b1' };
    const groupId = parseGroupId(generateGroupId());
    let now = 7_000_000;
    const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);

    const sentDev1: Array<{
      toId: TacitusId;
      kind: 'handshake' | 'sender_key';
      body: string;
      toDeviceId?: string;
    }> = [];
    const sentDev2: typeof sentDev1 = [];
    const sentBob: typeof sentDev1 = [];

    const dev1Mgr = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      sentDev1.push({ toId, kind, body, toDeviceId });
    });
    const dev2Mgr = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      sentDev2.push({ toId, kind, body, toDeviceId });
    });
    const bobMgr = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      sentBob.push({ toId, kind, body, toDeviceId });
    });

    try {
      const online = {
        [alice.tacitusId]: ['dev_a1', 'dev_a2'],
        [bob.tacitusId]: ['dev_b1'],
      };
      dev1Mgr.sincronizzaMembri(
        aliceDev1,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
        ['dev_a2'],
      );
      dev2Mgr.sincronizzaMembri(
        aliceDev2,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
        ['dev_a1'],
      );
      bobMgr.sincronizzaMembri(
        bobDev1,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
      );
      // dev_a2 forza anche la propria sibling.offer (offerte incrociate)
      dev2Mgr.riparaPairwise(
        aliceDev2,
        groupId,
        alice.tacitusId,
        'dev_a1',
        true,
      );
      await vi.waitFor(() => {
        expect(
          sentDev1.some(
            p => p.toId === alice.tacitusId && p.kind === 'handshake',
          ),
        ).toBe(true);
        expect(
          sentDev2.some(
            p => p.toId === alice.tacitusId && p.kind === 'handshake',
          ),
        ).toBe(true);
      });

      const siblingOfferFrom1 = sentDev1.splice(
        sentDev1.findIndex(
          p => p.toId === alice.tacitusId && p.kind === 'handshake',
        ),
        1,
      )[0];
      const siblingOfferFrom2 = sentDev2.splice(
        sentDev2.findIndex(
          p => p.toId === alice.tacitusId && p.kind === 'handshake',
        ),
        1,
      )[0];
      expect(siblingOfferFrom1).toBeDefined();
      expect(siblingOfferFrom2).toBeDefined();

      // Completa i canali pairwise con Bob per abilitare cifraMessaggio su entrambi i device
      for (let round = 0; round < 6; round += 1) {
        for (const pkt of sentDev1.splice(0)) {
          if (pkt.toId === bob.tacitusId) {
            await bobMgr.riceviPairwise(
              bobDev1,
              groupId,
              alice.tacitusId,
              pkt.kind,
              pkt.body,
              'dev_a1',
            );
          }
        }
        for (const pkt of sentDev2.splice(0)) {
          if (pkt.toId === bob.tacitusId) {
            await bobMgr.riceviPairwise(
              bobDev1,
              groupId,
              alice.tacitusId,
              pkt.kind,
              pkt.body,
              'dev_a2',
            );
          }
        }
        for (const pkt of sentBob.splice(0)) {
          const dest =
            pkt.toDeviceId === 'dev_a2'
              ? { id: aliceDev2, mgr: dev2Mgr }
              : { id: aliceDev1, mgr: dev1Mgr };
          await dest.mgr.riceviPairwise(
            dest.id,
            groupId,
            bob.tacitusId,
            pkt.kind,
            pkt.body,
            'dev_b1',
          );
        }
      }

      // When: dev_a2 accetta prima offer(N_1) di dev_a1 e dev_a1 completa answer(N_1)
      await dev2Mgr.riceviPairwise(
        aliceDev2,
        groupId,
        alice.tacitusId,
        siblingOfferFrom1.kind,
        siblingOfferFrom1.body,
        'dev_a1',
      );
      for (const pkt of sentDev2.splice(0)) {
        await dev1Mgr.riceviPairwise(
          aliceDev1,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a2',
        );
      }
      for (const pkt of sentDev1.splice(0)) {
        await dev2Mgr.riceviPairwise(
          aliceDev2,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a1',
        );
      }

      // And: 200ms dopo arriva su dev_a1 (iniziatore canonico già pronto) l'offerta incrociata N_2 di dev_a2
      // -> dev_a1 NON risponde con sibling.answer, mantiene la sessione attiva e invia una sibling.offer fresca
      now += 200;
      await dev1Mgr.riceviPairwise(
        aliceDev1,
        groupId,
        alice.tacitusId,
        siblingOfferFrom2.kind,
        siblingOfferFrom2.body,
        'dev_a2',
      );
      const recoveryFrom1 = sentDev1.splice(0);
      const recoveryOfferFrom1 = recoveryFrom1.find(
        p => p.kind === 'handshake',
      );
      expect(recoveryOfferFrom1).toBeDefined();
      expect(
        (JSON.parse(recoveryOfferFrom1!.body) as { type: string }).type,
      ).toBe('sibling.offer');

      // And: dev_a2 accetta la nuova sibling.offer e completa il round-trip verso dev_a1 senza errori
      for (const pkt of recoveryFrom1) {
        await dev2Mgr.riceviPairwise(
          aliceDev2,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a1',
        );
      }
      for (const pkt of sentDev2.splice(0)) {
        await dev1Mgr.riceviPairwise(
          aliceDev1,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a2',
        );
      }
      for (const pkt of sentDev1.splice(0)) {
        await dev2Mgr.riceviPairwise(
          aliceDev2,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a1',
        );
      }

      // Then: entrambi i dispositivi sono pronti e condividono la stessa chiave (SenderKey + segnali pairwise bidirezionali)
      expect(dev1Mgr.prontaPairwise(groupId, alice.tacitusId, 'dev_a2')).toBe(
        true,
      );
      expect(dev2Mgr.prontaPairwise(groupId, alice.tacitusId, 'dev_a1')).toBe(
        true,
      );
      const msg1 = dev1Mgr.cifraMessaggio(groupId, 'incrocio 1->2', 2_000);
      const msg2 = dev2Mgr.cifraMessaggio(groupId, 'incrocio 2->1', 2_001);
      expect(
        dev2Mgr.decifraMessaggio(groupId, alice.tacitusId, msg1, 'dev_a1').text,
      ).toBe('incrocio 1->2');
      expect(
        dev1Mgr.decifraMessaggio(groupId, alice.tacitusId, msg2, 'dev_a2').text,
      ).toBe('incrocio 2->1');
      const sig12 = await dev1Mgr.cifraSegnalePairwise(
        groupId,
        alice.tacitusId,
        'sig-1-to-2',
        'dev_a2',
      );
      const sig21 = await dev2Mgr.cifraSegnalePairwise(
        groupId,
        alice.tacitusId,
        'sig-2-to-1',
        'dev_a1',
      );
      expect(
        await dev2Mgr.decifraSegnalePairwise(
          groupId,
          alice.tacitusId,
          sig12,
          'dev_a1',
        ),
      ).toBe('sig-1-to-2');
      expect(
        await dev1Mgr.decifraSegnalePairwise(
          groupId,
          alice.tacitusId,
          sig21,
          'dev_a2',
        ),
      ).toBe('sig-2-to-1');
    } finally {
      dateNowSpy.mockRestore();
      dev1Mgr.eliminaTutti();
      dev2Mgr.eliminaTutti();
      bobMgr.eliminaTutti();
    }
  });

  it('classifica PairwiseChannelNotReadyError e StalePairwiseFrameError mantenendo il rifiuto stretto su firme invalide e frame malformati', async () => {
    // Given: alice (dev_a1, dev_a2) e bob (dev_b1) nello stesso gruppo
    const aliceDev1: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
    const aliceDev2: LocalIdentity = { ...alice, deviceId: 'dev_a2' };
    const bobDev1: LocalIdentity = { ...bob, deviceId: 'dev_b1' };
    const groupId = parseGroupId(generateGroupId());

    const sentDev1: Array<{
      toId: TacitusId;
      kind: 'handshake' | 'sender_key';
      body: string;
      toDeviceId?: string;
    }> = [];
    const sentDev2: typeof sentDev1 = [];
    const sentBob: typeof sentDev1 = [];

    const dev1Mgr = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      sentDev1.push({ toId, kind, body, toDeviceId });
    });
    const dev2Mgr = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      sentDev2.push({ toId, kind, body, toDeviceId });
    });
    const bobMgr = createSessioniGruppo((_g, toId, kind, body, toDeviceId) => {
      sentBob.push({ toId, kind, body, toDeviceId });
    });

    try {
      const online = {
        [alice.tacitusId]: ['dev_a1', 'dev_a2'],
        [bob.tacitusId]: ['dev_b1'],
      };
      dev2Mgr.sincronizzaMembri(
        aliceDev2,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
        ['dev_a1'],
      );
      bobMgr.sincronizzaMembri(
        bobDev1,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
      );

      // When/Then: sender_key su canale sibling o peer non pronto -> PairwiseChannelNotReadyError
      await expect(
        dev2Mgr.riceviPairwise(
          aliceDev2,
          groupId,
          alice.tacitusId,
          'sender_key',
          '{}',
          'dev_a1',
        ),
      ).rejects.toBeInstanceOf(PairwiseChannelNotReadyError);
      await expect(
        bobMgr.riceviPairwise(
          bobDev1,
          groupId,
          alice.tacitusId,
          'sender_key',
          '{}',
          'dev_a2',
        ),
      ).rejects.toBeInstanceOf(PairwiseChannelNotReadyError);

      // Given: costruisce una PeerSession response valida per un offer vecchio (S1) mentre dev2Mgr ne ha già aperto uno nuovo (S2)
      const oldInitiator = PeerSession.start(
        identityDocument(aliceDev2),
        bob.tacitusId,
      );
      const oldOfferBody = oldInitiator.takeOutbound()!;
      oldInitiator.free();
      const oldResponder = PeerSession.answer(
        identityDocument(bobDev1),
        alice.tacitusId,
        oldOfferBody,
      );
      const oldRespSig = await sign(bobDev1, oldResponder.signaturePayload()!);
      oldResponder.completeSignature(oldRespSig);
      const stalePeerResponse = oldResponder.takeOutbound()!;
      oldResponder.free();

      // When/Then: response strutturalmente valida con session_id vecchio su handshake in corso -> StalePairwiseFrameError SENZA distruggere S2!
      const liveOfferIdx = sentDev2.findIndex(
        p => p.toId === bob.tacitusId && p.kind === 'handshake',
      );
      expect(liveOfferIdx).toBeGreaterThanOrEqual(0);
      const liveOfferToBob = sentDev2.splice(liveOfferIdx, 1)[0];
      await expect(
        dev2Mgr.riceviPairwise(
          aliceDev2,
          groupId,
          bob.tacitusId,
          'handshake',
          stalePeerResponse,
          'dev_b1',
        ),
      ).rejects.toBeInstanceOf(StalePairwiseFrameError);

      // And: la sessione live S2 è rimasta intatta e completa pulita con la response corrispondente di Bob
      await bobMgr.riceviPairwise(
        bobDev1,
        groupId,
        alice.tacitusId,
        liveOfferToBob.kind,
        liveOfferToBob.body,
        'dev_a2',
      );
      for (const pkt of sentBob.splice(0)) {
        await dev2Mgr.riceviPairwise(
          aliceDev2,
          groupId,
          bob.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_b1',
        );
      }
      for (const pkt of sentDev2.splice(0)) {
        if (pkt.toId === bob.tacitusId) {
          await bobMgr.riceviPairwise(
            bobDev1,
            groupId,
            alice.tacitusId,
            pkt.kind,
            pkt.body,
            'dev_a2',
          );
        }
      }
      expect(dev2Mgr.prontaPairwise(groupId, bob.tacitusId, 'dev_b1')).toBe(
        true,
      );

      // When/Then: response strutturalmente valida su sessione già pronta -> StalePairwiseFrameError
      await expect(
        dev2Mgr.riceviPairwise(
          aliceDev2,
          groupId,
          bob.tacitusId,
          'handshake',
          stalePeerResponse,
          'dev_b1',
        ),
      ).rejects.toBeInstanceOf(StalePairwiseFrameError);

      // When/Then: frame peer malformato ('{}') NON è StalePairwiseFrameError
      let malformedErr: unknown;
      try {
        await dev2Mgr.riceviPairwise(
          aliceDev2,
          groupId,
          bob.tacitusId,
          'handshake',
          '{}',
          'dev_b1',
        );
      } catch (err) {
        malformedErr = err;
      }
      expect(malformedErr).toBeInstanceOf(Error);
      expect(malformedErr).not.toBeInstanceOf(StalePairwiseFrameError);

      // When/Then: sibling.offer con firma contraffatta NON è StalePairwiseFrameError
      dev1Mgr.sincronizzaMembri(
        aliceDev1,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
        ['dev_a2'],
      );
      await vi.waitFor(() => {
        expect(
          sentDev1.some(
            p => p.toId === alice.tacitusId && p.kind === 'handshake',
          ),
        ).toBe(true);
      });
      const realOffer = sentDev1.find(
        p => p.toId === alice.tacitusId && p.kind === 'handshake',
      )!;
      const forgedOfferObj = JSON.parse(realOffer.body) as {
        signature: string;
        sessionTimestamp: number;
      };
      forgedOfferObj.sessionTimestamp += 1;
      let forgedErr: unknown;
      try {
        await dev2Mgr.riceviPairwise(
          aliceDev2,
          groupId,
          alice.tacitusId,
          'handshake',
          JSON.stringify(forgedOfferObj),
          'dev_a1',
        );
      } catch (err) {
        forgedErr = err;
      }
      expect(forgedErr).toBeInstanceOf(Error);
      expect(forgedErr).not.toBeInstanceOf(StalePairwiseFrameError);

      // When/Then: sibling.answer con campo sconosciuto extra viene rifiutata come Error semplice (non StalePairwiseFrameError)
      sentDev2.length = 0;
      await dev2Mgr.riceviPairwise(
        aliceDev2,
        groupId,
        alice.tacitusId,
        'handshake',
        realOffer.body,
        'dev_a1',
      );
      const realAnswer = sentDev2.find(
        p => p.toId === alice.tacitusId && p.kind === 'handshake',
      )!;
      expect(realAnswer).toBeDefined();
      const extraFieldAnswer = JSON.stringify({
        ...(JSON.parse(realAnswer.body) as Record<string, unknown>),
        unknownExtraField: 'injected',
      });
      let extraKeyErr: unknown;
      try {
        await dev1Mgr.riceviPairwise(
          aliceDev1,
          groupId,
          alice.tacitusId,
          'handshake',
          extraFieldAnswer,
          'dev_a2',
        );
      } catch (err) {
        extraKeyErr = err;
      }
      expect(extraKeyErr).toBeInstanceOf(Error);
      expect(extraKeyErr).not.toBeInstanceOf(StalePairwiseFrameError);
    } finally {
      dev1Mgr.eliminaTutti();
      dev2Mgr.eliminaTutti();
      bobMgr.eliminaTutti();
    }
  });

  it('converge senza errori con round-trip bidirezionale cifraSegnalePairwise sotto clock skew incrociato (+5s dev_a1, +5s dev_a2, e dev_a2 prima di dev_a1)', async () => {
    // Given: helper per simulare uno scambio gemelli tra dev_a1 (< dev_a2, iniziatore canonico) e dev_a2 con clock indipendenti
    const aliceDev1: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
    const aliceDev2: LocalIdentity = { ...alice, deviceId: 'dev_a2' };

    const assertBidirectionalSignalRoundTrip = async (
      groupId: GroupId,
      dev1Mgr: GestoreSessioniGruppo,
      dev2Mgr: GestoreSessioniGruppo,
      tag: string,
    ) => {
      expect(dev1Mgr.prontaPairwise(groupId, alice.tacitusId, 'dev_a2')).toBe(
        true,
      );
      expect(dev2Mgr.prontaPairwise(groupId, alice.tacitusId, 'dev_a1')).toBe(
        true,
      );
      const ct12 = await dev1Mgr.cifraSegnalePairwise(
        groupId,
        alice.tacitusId,
        `${tag}:1->2`,
        'dev_a2',
      );
      const ct21 = await dev2Mgr.cifraSegnalePairwise(
        groupId,
        alice.tacitusId,
        `${tag}:2->1`,
        'dev_a1',
      );
      expect(
        await dev2Mgr.decifraSegnalePairwise(
          groupId,
          alice.tacitusId,
          ct12,
          'dev_a1',
        ),
      ).toBe(`${tag}:1->2`);
      expect(
        await dev1Mgr.decifraSegnalePairwise(
          groupId,
          alice.tacitusId,
          ct21,
          'dev_a2',
        ),
      ).toBe(`${tag}:2->1`);
    };

    const runSkewedCrossedOfferScenario = async (params: {
      dev1BaseClock: number;
      dev2BaseClock: number;
      tag: string;
    }) => {
      const groupId = parseGroupId(generateGroupId());
      let currentClock = params.dev1BaseClock;
      const dateNowSpy = vi
        .spyOn(Date, 'now')
        .mockImplementation(() => currentClock);
      const sentDev1: Array<{
        kind: 'handshake' | 'sender_key';
        body: string;
      }> = [];
      const sentDev2: typeof sentDev1 = [];
      const dev1Mgr = createSessioniGruppo((_g, toId, kind, body) => {
        if (toId === alice.tacitusId) sentDev1.push({ kind, body });
      });
      const dev2Mgr = createSessioniGruppo((_g, toId, kind, body) => {
        if (toId === alice.tacitusId) sentDev2.push({ kind, body });
      });

      try {
        const online = {
          [alice.tacitusId]: ['dev_a1', 'dev_a2'],
          [bob.tacitusId]: ['dev_b1'],
        };

        // dev_a1 emette offer1 con il proprio clock
        currentClock = params.dev1BaseClock;
        dev1Mgr.sincronizzaMembri(
          aliceDev1,
          groupId,
          [alice.tacitusId, bob.tacitusId],
          online,
          ['dev_a2'],
        );
        await vi.waitFor(() => {
          expect(sentDev1.some(p => p.kind === 'handshake')).toBe(true);
        });
        const offer1 = sentDev1.shift()!;

        // dev_a2 emette offer2 incrociata con il proprio clock sfasato di ±5s
        currentClock = params.dev2BaseClock;
        dev2Mgr.sincronizzaMembri(
          aliceDev2,
          groupId,
          [alice.tacitusId, bob.tacitusId],
          online,
          ['dev_a1'],
        );
        dev2Mgr.riparaPairwise(
          aliceDev2,
          groupId,
          alice.tacitusId,
          'dev_a1',
          true,
        );
        await vi.waitFor(() => {
          expect(sentDev2.some(p => p.kind === 'handshake')).toBe(true);
        });
        const offer2 = sentDev2.shift()!;

        // Prima handshake su offer1 completa
        currentClock = params.dev2BaseClock + 50;
        await dev2Mgr.riceviPairwise(
          aliceDev2,
          groupId,
          alice.tacitusId,
          offer1.kind,
          offer1.body,
          'dev_a1',
        );
        currentClock = params.dev1BaseClock + 50;
        for (const pkt of sentDev2.splice(0)) {
          await dev1Mgr.riceviPairwise(
            aliceDev1,
            groupId,
            alice.tacitusId,
            pkt.kind,
            pkt.body,
            'dev_a2',
          );
        }
        currentClock = params.dev2BaseClock + 100;
        for (const pkt of sentDev1.splice(0)) {
          await dev2Mgr.riceviPairwise(
            aliceDev2,
            groupId,
            alice.tacitusId,
            pkt.kind,
            pkt.body,
            'dev_a1',
          );
        }

        // Arriva offer2 incrociata su dev_a1 (con clock skew di ±5s) dopo >150ms
        currentClock = params.dev1BaseClock + 250;
        await dev1Mgr.riceviPairwise(
          aliceDev1,
          groupId,
          alice.tacitusId,
          offer2.kind,
          offer2.body,
          'dev_a2',
        );
        const freshFrom1 = sentDev1.splice(0);
        expect(
          freshFrom1.some(
            p =>
              p.kind === 'handshake' &&
              (JSON.parse(p.body) as { type: string }).type === 'sibling.offer',
          ),
        ).toBe(true);

        // Consegna il giro di recovery (dev_a1 -> dev_a2 -> dev_a1 -> dev_a2)
        currentClock = params.dev2BaseClock + 300;
        for (const pkt of freshFrom1) {
          await dev2Mgr.riceviPairwise(
            aliceDev2,
            groupId,
            alice.tacitusId,
            pkt.kind,
            pkt.body,
            'dev_a1',
          );
        }
        currentClock = params.dev1BaseClock + 350;
        for (const pkt of sentDev2.splice(0)) {
          await dev1Mgr.riceviPairwise(
            aliceDev1,
            groupId,
            alice.tacitusId,
            pkt.kind,
            pkt.body,
            'dev_a2',
          );
        }
        currentClock = params.dev2BaseClock + 400;
        for (const pkt of sentDev1.splice(0)) {
          await dev2Mgr.riceviPairwise(
            aliceDev2,
            groupId,
            alice.tacitusId,
            pkt.kind,
            pkt.body,
            'dev_a1',
          );
        }

        await assertBidirectionalSignalRoundTrip(
          groupId,
          dev1Mgr,
          dev2Mgr,
          params.tag,
        );
      } finally {
        dateNowSpy.mockRestore();
        dev1Mgr.eliminaTutti();
        dev2Mgr.eliminaTutti();
      }
    };

    // When / Then 1: dev_a1 avanti di +5s rispetto a dev_a2
    await runSkewedCrossedOfferScenario({
      dev1BaseClock: 10_005_000,
      dev2BaseClock: 10_000_000,
      tag: 'dev1-ahead-5s',
    });

    // When / Then 2: dev_a2 avanti di +5s rispetto a dev_a1
    await runSkewedCrossedOfferScenario({
      dev1BaseClock: 11_000_000,
      dev2BaseClock: 11_005_000,
      tag: 'dev2-ahead-5s',
    });

    // When / Then 3: dev_a2 (avanti di +5s) emette per primo prima che dev_a1 abbia alcuna sessione sibling (!existing)
    const groupId3 = parseGroupId(generateGroupId());
    let now3 = 12_005_000;
    const dateNowSpy3 = vi.spyOn(Date, 'now').mockImplementation(() => now3);
    const sent1Early: Array<{
      kind: 'handshake' | 'sender_key';
      body: string;
    }> = [];
    const sent2Early: typeof sent1Early = [];
    const dev1EarlyMgr = createSessioniGruppo((_g, toId, kind, body) => {
      if (toId === alice.tacitusId) sent1Early.push({ kind, body });
    });
    const dev2EarlyMgr = createSessioniGruppo((_g, toId, kind, body) => {
      if (toId === alice.tacitusId) sent2Early.push({ kind, body });
    });

    try {
      // dev_a2 parte per primo (+5s) e forza una sibling.offer verso dev_a1
      dev2EarlyMgr.sincronizzaMembri(
        aliceDev2,
        groupId3,
        [alice.tacitusId, bob.tacitusId],
        {
          [alice.tacitusId]: ['dev_a1', 'dev_a2'],
          [bob.tacitusId]: ['dev_b1'],
        },
        ['dev_a1'],
      );
      dev2EarlyMgr.riparaPairwise(
        aliceDev2,
        groupId3,
        alice.tacitusId,
        'dev_a1',
        true,
      );
      await vi.waitFor(() => {
        expect(sent2Early.some(p => p.kind === 'handshake')).toBe(true);
      });
      const dev2FirstOffer = sent2Early.shift()!;

      // dev_a1 (indietro di 5s) ha il gruppo ma nessuna sessione sibling verso dev_a2
      now3 = 12_000_000;
      dev1EarlyMgr.sincronizzaMembri(
        aliceDev1,
        groupId3,
        [alice.tacitusId, bob.tacitusId],
        {
          [alice.tacitusId]: ['dev_a1'],
          [bob.tacitusId]: ['dev_b1'],
        },
        [],
      );
      expect(sent1Early).toHaveLength(0);

      // dev_a1 riceve l'offerta precoce di dev_a2 -> crea la sessione da iniziatore canonico ed emette sibling.offer (NON answer)
      await dev1EarlyMgr.riceviPairwise(
        aliceDev1,
        groupId3,
        alice.tacitusId,
        dev2FirstOffer.kind,
        dev2FirstOffer.body,
        'dev_a2',
      );
      const dev1InitiatedOffer = sent1Early.shift();
      expect(dev1InitiatedOffer?.kind).toBe('handshake');
      expect(
        (JSON.parse(dev1InitiatedOffer!.body) as { type: string }).type,
      ).toBe('sibling.offer');

      // Completamento pulito del round-trip
      now3 = 12_005_100;
      await dev2EarlyMgr.riceviPairwise(
        aliceDev2,
        groupId3,
        alice.tacitusId,
        dev1InitiatedOffer!.kind,
        dev1InitiatedOffer!.body,
        'dev_a1',
      );
      now3 = 12_000_100;
      for (const pkt of sent2Early.splice(0)) {
        await dev1EarlyMgr.riceviPairwise(
          aliceDev1,
          groupId3,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a2',
        );
      }
      now3 = 12_005_200;
      for (const pkt of sent1Early.splice(0)) {
        await dev2EarlyMgr.riceviPairwise(
          aliceDev2,
          groupId3,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a1',
        );
      }

      await assertBidirectionalSignalRoundTrip(
        groupId3,
        dev1EarlyMgr,
        dev2EarlyMgr,
        'dev2-first',
      );
    } finally {
      dateNowSpy3.mockRestore();
      dev1EarlyMgr.eliminaTutti();
      dev2EarlyMgr.eliminaTutti();
    }
  });

  it('rifiuta il replay di una sibling.offer di recovery verso dev_a1 iniziatore senza riemettere offerte né sfrattare pendingOffers', async () => {
    // Given: dev_a1 (< dev_a2, iniziatore) ha emesso N_0 (in pendingOffers) e dev_a2 ha emesso una recovery offer autentica
    const aliceDev1: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
    const aliceDev2: LocalIdentity = { ...alice, deviceId: 'dev_a2' };
    const groupId = parseGroupId(generateGroupId());
    let now = 20_000_000;
    const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);

    const sentDev1: Array<{
      kind: 'handshake' | 'sender_key';
      body: string;
    }> = [];
    const sentDev2: typeof sentDev1 = [];
    const dev1Mgr = createSessioniGruppo((_g, toId, kind, body) => {
      if (toId === alice.tacitusId) sentDev1.push({ kind, body });
    });
    const dev2Mgr = createSessioniGruppo((_g, toId, kind, body) => {
      if (toId === alice.tacitusId) sentDev2.push({ kind, body });
    });

    try {
      const online = {
        [alice.tacitusId]: ['dev_a1', 'dev_a2'],
        [bob.tacitusId]: ['dev_b1'],
      };
      dev1Mgr.sincronizzaMembri(
        aliceDev1,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
        ['dev_a2'],
      );
      await vi.waitFor(() => {
        expect(sentDev1.some(p => p.kind === 'handshake')).toBe(true);
      });
      const originalOfferN0 = sentDev1.shift()!;

      dev2Mgr.sincronizzaMembri(
        aliceDev2,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
        ['dev_a1'],
      );
      dev2Mgr.riparaPairwise(
        aliceDev2,
        groupId,
        alice.tacitusId,
        'dev_a1',
        true,
      );
      await vi.waitFor(() => {
        expect(sentDev2.some(p => p.kind === 'handshake')).toBe(true);
      });
      const recoveryOfferFromDev2 = sentDev2.shift()!;

      // When: il 1° invio della recovery offer viene accettato ed emette una nuova sibling.offer
      now += 300;
      await dev1Mgr.riceviPairwise(
        aliceDev1,
        groupId,
        alice.tacitusId,
        recoveryOfferFromDev2.kind,
        recoveryOfferFromDev2.body,
        'dev_a2',
      );
      expect(sentDev1.filter(p => p.kind === 'handshake')).toHaveLength(1);
      sentDev1.length = 0;

      // And: un attaccante rigioca la stessa recovery offer 5 volte (> MAX_PENDING_SIBLING_OFFERS) oltre il rate-limit di 150ms
      for (let attempt = 0; attempt < 5; attempt += 1) {
        now += 300;
        await expect(
          dev1Mgr.riceviPairwise(
            aliceDev1,
            groupId,
            alice.tacitusId,
            recoveryOfferFromDev2.kind,
            recoveryOfferFromDev2.body,
            'dev_a2',
          ),
        ).rejects.toBeInstanceOf(StalePairwiseFrameError);
      }

      // Then: nessuna seconda sendFreshSiblingOffer viene emessa
      expect(sentDev1).toHaveLength(0);

      // And: N_0 è rimasta intatta in pendingOffers e completa pulita il canale bidirezionale
      await dev2Mgr.riceviPairwise(
        aliceDev2,
        groupId,
        alice.tacitusId,
        originalOfferN0.kind,
        originalOfferN0.body,
        'dev_a1',
      );
      for (const pkt of sentDev2.splice(0)) {
        await dev1Mgr.riceviPairwise(
          aliceDev1,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a2',
        );
      }
      for (const pkt of sentDev1.splice(0)) {
        await dev2Mgr.riceviPairwise(
          aliceDev2,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a1',
        );
      }
      expect(dev1Mgr.prontaPairwise(groupId, alice.tacitusId, 'dev_a2')).toBe(
        true,
      );
      expect(dev2Mgr.prontaPairwise(groupId, alice.tacitusId, 'dev_a1')).toBe(
        true,
      );
      const sig = await dev1Mgr.cifraSegnalePairwise(
        groupId,
        alice.tacitusId,
        'n0-still-pending',
        'dev_a2',
      );
      expect(
        await dev2Mgr.decifraSegnalePairwise(
          groupId,
          alice.tacitusId,
          sig,
          'dev_a1',
        ),
      ).toBe('n0-still-pending');
    } finally {
      dateNowSpy.mockRestore();
      dev1Mgr.eliminaTutti();
      dev2Mgr.eliminaTutti();
    }
  });

  it('rifiuta JSON malformato {}, ciphertext troncato e variante confirm errata su InitiatorWaiting senza distruggere la PeerSession live', async () => {
    // Given: Alice (dev_a1, iniziatore SIGMA-I in InitiatorWaiting) e Bob (dev_b1, responder)
    const aliceDev: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
    const bobDev: LocalIdentity = { ...bob, deviceId: 'dev_b1' };
    const groupId = parseGroupId(generateGroupId());

    const sentAlice: Array<{
      toId: TacitusId;
      kind: 'handshake' | 'sender_key';
      body: string;
    }> = [];
    const sentBob: typeof sentAlice = [];
    const aliceMgr = createSessioniGruppo((_g, toId, kind, body) => {
      sentAlice.push({ toId, kind, body });
    });
    const bobMgr = createSessioniGruppo((_g, toId, kind, body) => {
      sentBob.push({ toId, kind, body });
    });

    try {
      const online = {
        [alice.tacitusId]: ['dev_a1'],
        [bob.tacitusId]: ['dev_b1'],
      };
      aliceMgr.sincronizzaMembri(
        aliceDev,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
      );
      bobMgr.sincronizzaMembri(
        bobDev,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
      );
      const liveOffer = sentAlice.shift()!;
      expect(liveOffer.kind).toBe('handshake');
      const liveSessionId = (
        JSON.parse(liveOffer.body) as { session_id: string }
      ).session_id;

      // Costruisce una coppia reale response + confirm da una sessione parallela per testare varianti e campi
      const tmpInit = PeerSession.start(
        identityDocument(aliceDev),
        bob.tacitusId,
      );
      const tmpOffer = tmpInit.takeOutbound()!;
      const tmpResp = PeerSession.answer(
        identityDocument(bobDev),
        alice.tacitusId,
        tmpOffer,
      );
      const tmpRespSig = await sign(bobDev, tmpResp.signaturePayload()!);
      tmpResp.completeSignature(tmpRespSig);
      const validSampleResponse = tmpResp.takeOutbound()!;
      tmpInit.receiveHandshake(validSampleResponse);
      const tmpConfSig = await sign(aliceDev, tmpInit.signaturePayload()!);
      tmpInit.completeSignature(tmpConfSig);
      const validSampleConfirm = tmpInit.takeOutbound()!;
      tmpInit.free();
      tmpResp.free();

      const wrongVariantConfirmSameSession = JSON.stringify({
        ...(JSON.parse(validSampleConfirm) as Record<string, unknown>),
        session_id: liveSessionId,
      });
      const truncatedCiphertextResponse = JSON.stringify({
        ...(JSON.parse(validSampleResponse) as Record<string, unknown>),
        session_id: liveSessionId,
        ciphertext: 'AAAAAAAAAAAAAAAAAAAAAA',
      });
      const paddedNonceResponse = JSON.stringify({
        ...(JSON.parse(validSampleResponse) as Record<string, unknown>),
        session_id: liveSessionId,
        nonce: 'AAAAAAAAAAAAAAAA=',
      });

      const expectPlainError = async (promise: Promise<unknown>) => {
        let caught: unknown;
        try {
          await promise;
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(Error);
        expect(caught).not.toBeInstanceOf(StalePairwiseFrameError);
      };

      // When: Alice in InitiatorWaiting riceve '{}', confirm errata (stesso session_id), ciphertext troncato e nonce con padding '='
      await expectPlainError(
        aliceMgr.riceviPairwise(
          aliceDev,
          groupId,
          bob.tacitusId,
          'handshake',
          '{}',
          'dev_b1',
        ),
      );
      await expectPlainError(
        aliceMgr.riceviPairwise(
          aliceDev,
          groupId,
          bob.tacitusId,
          'handshake',
          wrongVariantConfirmSameSession,
          'dev_b1',
        ),
      );
      await expectPlainError(
        aliceMgr.riceviPairwise(
          aliceDev,
          groupId,
          bob.tacitusId,
          'handshake',
          truncatedCiphertextResponse,
          'dev_b1',
        ),
      );
      await expectPlainError(
        aliceMgr.riceviPairwise(
          aliceDev,
          groupId,
          bob.tacitusId,
          'handshake',
          paddedNonceResponse,
          'dev_b1',
        ),
      );
      // Confirm strutturalmente valida con session_id diverso -> StalePairwiseFrameError senza distruggere la sessione live
      await expect(
        aliceMgr.riceviPairwise(
          aliceDev,
          groupId,
          bob.tacitusId,
          'handshake',
          validSampleConfirm,
          'dev_b1',
        ),
      ).rejects.toBeInstanceOf(StalePairwiseFrameError);

      // When: Bob riceve la liveOffer (entra in ResponderWaiting) e subisce '{}' e una response errata con lo stesso session_id
      await bobMgr.riceviPairwise(
        bobDev,
        groupId,
        alice.tacitusId,
        liveOffer.kind,
        liveOffer.body,
        'dev_a1',
      );
      const realResponseFromBob = sentBob.shift()!;
      expect(realResponseFromBob.kind).toBe('handshake');
      await expectPlainError(
        bobMgr.riceviPairwise(
          bobDev,
          groupId,
          alice.tacitusId,
          'handshake',
          '{}',
          'dev_a1',
        ),
      );
      await expectPlainError(
        bobMgr.riceviPairwise(
          bobDev,
          groupId,
          alice.tacitusId,
          'handshake',
          realResponseFromBob.body,
          'dev_a1',
        ),
      );

      // Then: la vera response + confirm completano pulite su entrambe le PeerSession rimaste intatte
      await aliceMgr.riceviPairwise(
        aliceDev,
        groupId,
        bob.tacitusId,
        realResponseFromBob.kind,
        realResponseFromBob.body,
        'dev_b1',
      );
      for (const pkt of sentAlice.splice(0)) {
        await bobMgr.riceviPairwise(
          bobDev,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a1',
        );
      }
      for (const pkt of sentBob.splice(0)) {
        await aliceMgr.riceviPairwise(
          aliceDev,
          groupId,
          bob.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_b1',
        );
      }

      expect(aliceMgr.prontaPairwise(groupId, bob.tacitusId, 'dev_b1')).toBe(
        true,
      );
      expect(bobMgr.prontaPairwise(groupId, alice.tacitusId, 'dev_a1')).toBe(
        true,
      );
      expect(aliceMgr.pronto(groupId)).toBe(true);
      expect(bobMgr.pronto(groupId)).toBe(true);

      const sealed = aliceMgr.cifraMessaggio(
        groupId,
        'peer session intatta',
        9_000,
      );
      expect(
        bobMgr.decifraMessaggio(groupId, alice.tacitusId, sealed, 'dev_a1')
          .text,
      ).toBe('peer session intatta');
    } finally {
      aliceMgr.eliminaTutti();
      bobMgr.eliminaTutti();
    }
  });

  it('accetta una sibling sender_key in volo cifrata con K_1 subito dopo re-key K_1->K_2 e azzera previousAesKey alla prima sender_key sotto K_2', async () => {
    // Given: dev_a1 (< dev_a2) e dev_a2 stabiliscono K_1 e poi avviano un re-key sovrapposto K_2 mentre sk(K_1) di dev_a1 è in volo
    const aliceDev1: LocalIdentity = { ...alice, deviceId: 'dev_a1' };
    const aliceDev2: LocalIdentity = { ...alice, deviceId: 'dev_a2' };
    const groupId = parseGroupId(generateGroupId());
    let now = 30_000_000;
    const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);

    const sentDev1: Array<{
      kind: 'handshake' | 'sender_key';
      body: string;
    }> = [];
    const sentDev2: typeof sentDev1 = [];
    const dev1Mgr = createSessioniGruppo((_g, toId, kind, body) => {
      if (toId === alice.tacitusId) sentDev1.push({ kind, body });
    });
    const dev2Mgr = createSessioniGruppo((_g, toId, kind, body) => {
      if (toId === alice.tacitusId) sentDev2.push({ kind, body });
    });

    try {
      const online = {
        [alice.tacitusId]: ['dev_a1', 'dev_a2'],
        [bob.tacitusId]: ['dev_b1'],
      };
      dev1Mgr.sincronizzaMembri(
        aliceDev1,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
        ['dev_a2'],
      );
      dev2Mgr.sincronizzaMembri(
        aliceDev2,
        groupId,
        [alice.tacitusId, bob.tacitusId],
        online,
        ['dev_a1'],
      );
      await vi.waitFor(() => {
        expect(sentDev1.some(p => p.kind === 'handshake')).toBe(true);
      });
      const offer1 = sentDev1.shift()!;

      await dev2Mgr.riceviPairwise(
        aliceDev2,
        groupId,
        alice.tacitusId,
        offer1.kind,
        offer1.body,
        'dev_a1',
      );
      for (const pkt of sentDev2.splice(0)) {
        await dev1Mgr.riceviPairwise(
          aliceDev1,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a2',
        );
      }
      // Trattieni sk(K_1) di dev_a1 in volo prima di consegnarla a dev_a2
      const inFlightSkK1 = sentDev1.find(p => p.kind === 'sender_key')!;
      expect(inFlightSkK1).toBeDefined();
      sentDev1.length = 0;

      // Trigger re-key K_1 -> K_2 tramite recovery offer di dev_a2
      now += 250;
      const tmpDev2Sent: typeof sentDev2 = [];
      const tmpDev2Mgr = createSessioniGruppo((_g, toId, kind, body) => {
        if (toId === alice.tacitusId) tmpDev2Sent.push({ kind, body });
      });
      try {
        tmpDev2Mgr.sincronizzaMembri(
          aliceDev2,
          groupId,
          [alice.tacitusId, bob.tacitusId],
          online,
          ['dev_a1'],
        );
        tmpDev2Mgr.riparaPairwise(
          aliceDev2,
          groupId,
          alice.tacitusId,
          'dev_a1',
          true,
        );
        await vi.waitFor(() => {
          expect(tmpDev2Sent.some(p => p.kind === 'handshake')).toBe(true);
        });
        const recoveryOffer = tmpDev2Sent.shift()!;
        await dev1Mgr.riceviPairwise(
          aliceDev1,
          groupId,
          alice.tacitusId,
          recoveryOffer.kind,
          recoveryOffer.body,
          'dev_a2',
        );
      } finally {
        tmpDev2Mgr.eliminaTutti();
      }
      const offer2 = sentDev1.find(p => p.kind === 'handshake')!;
      expect(offer2).toBeDefined();
      sentDev1.length = 0;

      // dev_a2 installa K_2 prima di ricevere la sk(K_1) rimasta in volo
      await dev2Mgr.riceviPairwise(
        aliceDev2,
        groupId,
        alice.tacitusId,
        offer2.kind,
        offer2.body,
        'dev_a1',
      );

      // When: arriva la sk(K_1) rimasta in volo su dev_a2 già passato a K_2
      await expect(
        dev2Mgr.riceviPairwise(
          aliceDev2,
          groupId,
          alice.tacitusId,
          inFlightSkK1.kind,
          inFlightSkK1.body,
          'dev_a1',
        ),
      ).resolves.toEqual({ prontaPairwise: true, pronto: false });

      // And: completato K_2 su dev_a1, arriva sk(K_2) su dev_a2 -> previousAesKey viene subito azzerata
      for (const pkt of sentDev2.splice(0)) {
        await dev1Mgr.riceviPairwise(
          aliceDev1,
          groupId,
          alice.tacitusId,
          pkt.kind,
          pkt.body,
          'dev_a2',
        );
      }
      const skK2 = sentDev1.find(p => p.kind === 'sender_key')!;
      expect(skK2).toBeDefined();
      await dev2Mgr.riceviPairwise(
        aliceDev2,
        groupId,
        alice.tacitusId,
        skK2.kind,
        skK2.body,
        'dev_a1',
      );

      // Then: un replay successivo di sk(K_1) viene rifiutato perché previousAesKey è stata cancellata
      await expect(
        dev2Mgr.riceviPairwise(
          aliceDev2,
          groupId,
          alice.tacitusId,
          inFlightSkK1.kind,
          inFlightSkK1.body,
          'dev_a1',
        ),
      ).rejects.toThrow();
    } finally {
      dateNowSpy.mockRestore();
      dev1Mgr.eliminaTutti();
      dev2Mgr.eliminaTutti();
    }
  });
});

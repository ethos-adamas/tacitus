import { beforeAll, describe, expect, it, vi } from 'vitest';
import { initProtocolForTest } from '../../protocol/initProtocolForTest';
import { generateGroupId } from '../../protocol/protocolAdapter';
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
      await new Promise(resolve => setTimeout(resolve, 25));

      // Simula perdita della prima sibling.offer (dev_a2 non aveva ancora il gruppo)
      expect(sentDev1.some(p => p.kind === 'handshake')).toBe(true);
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
      await new Promise(resolve => setTimeout(resolve, 25));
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
      await new Promise(resolve => setTimeout(resolve, 25));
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
});

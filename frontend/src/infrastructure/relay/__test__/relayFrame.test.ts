import { describe, expect, it } from 'vitest';
import { toBase64Url } from '../../encoding/base64Url';
import { parseRelayFrame } from '../relayFrame';

describe('frame del Relay', () => {
  it('converte un frame wire valido in un evento tipizzato', () => {
    // Given
    const frame = JSON.stringify({
      v: 3,
      type: 'contact.matched',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'alice',
      online: true,
    });

    // When
    const event = parseRelayFrame(frame);

    // Then
    expect(event).toEqual({
      tipo: 'contatto-associato',
      tacitusId: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'alice',
      online: true,
      peerFeatures: [],
      devices: [],
    });
  });

  it('estrae peer_features e tratta contact.reconnect.synced come conferma', () => {
    // Given
    const matched = JSON.stringify({
      v: 3,
      type: 'contact.matched',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'alice',
      online: true,
      peer_features: ['reconnect_receipt', 'groups'],
    });
    const synced = JSON.stringify({
      v: 3,
      type: 'contact.reconnect.synced',
      request_id: 'req-1',
    });
    const invalidFeatures = JSON.stringify({
      v: 3,
      type: 'contact.matched',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'alice',
      online: true,
      peer_features: [42],
    });

    // When
    const matchedEvent = parseRelayFrame(matched);
    const syncedEvent = parseRelayFrame(synced);
    const parseInvalid = () => parseRelayFrame(invalidFeatures);

    // Then
    expect(matchedEvent).toEqual({
      tipo: 'contatto-associato',
      tacitusId: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'alice',
      online: true,
      peerFeatures: ['reconnect_receipt', 'groups'],
      devices: [],
    });
    expect(syncedEvent).toEqual({ tipo: 'conferma', richiesta: 'req-1' });
    expect(parseInvalid).toThrow('Frame ricevuto non valido.');
  });

  it('rifiuta il frame al trust boundary quando manca un campo richiesto', () => {
    // Given
    const frame = JSON.stringify({
      v: 3,
      type: 'message.received',
      from_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });

    // When
    const parse = () => parseRelayFrame(frame);

    // Then
    expect(parse).toThrow('Frame ricevuto non valido.');
  });

  it('valida anche i campi dei frame gestiti internamente dal Relay', () => {
    // Given
    const frame = JSON.stringify({ v: 3, type: 'auth.ready' });

    // When
    const parse = () => parseRelayFrame(frame);

    // Then
    expect(parse).toThrow('Frame ricevuto non valido.');
  });

  it('parsa tutti i frame group.* dal relay e rifiuta quelli con campi non validi', () => {
    // Given
    const groupState = JSON.stringify({
      v: 3,
      type: 'group.state',
      request_id: 'req-g1',
      group_id: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
      group_name: 'Radio Team',
      creator_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      members: [
        {
          tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
          nickname: 'alice',
          member_epoch: 1,
        },
      ],
      revocations: [],
    });
    const inviteReceived = JSON.stringify({
      v: 3,
      type: 'group.invite.received',
      group_id: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
      group_name: 'Radio Team',
      creator_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      creator_nickname: 'alice',
      creator_public_key:
        'BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      member_epoch: 1,
      member_signature:
        'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    });
    const groupSent = JSON.stringify({
      v: 3,
      type: 'group.message.sent',
      request_id: 'req-msg',
      group_id: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });
    const badEpoch = JSON.stringify({
      v: 3,
      type: 'group.member.online',
      group_id: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'alice',
      member_epoch: 0,
    });

    // When / Then
    expect(parseRelayFrame(groupState)).toMatchObject({
      tipo: 'gruppo-stato',
      richiesta: 'req-g1',
      groupId: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nome: 'Radio Team',
    });
    expect(parseRelayFrame(inviteReceived)).toMatchObject({
      tipo: 'invito-gruppo-ricevuto',
      groupId: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
      epoca: 1,
    });
    expect(parseRelayFrame(groupSent)).toEqual({
      tipo: 'conferma',
      richiesta: 'req-msg',
    });
    expect(() => parseRelayFrame(badEpoch)).toThrow(
      'Frame ricevuto non valido.',
    );
  });

  it('estrae vapid_public_key opzionale da auth.ready e parsa push.subscribed / push.unsubscribed', () => {
    // Given
    const validVapidBytes = new Uint8Array(65);
    validVapidBytes[0] = 0x04;
    validVapidBytes.fill(0x2a, 1);
    const vapidPublicKey = toBase64Url(validVapidBytes);
    const authReady = JSON.stringify({
      v: 3,
      type: 'auth.ready',
      nickname: 'alice',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      vapid_public_key: vapidPublicKey,
    });
    const authReadyNullVapid = JSON.stringify({
      v: 3,
      type: 'auth.ready',
      nickname: 'alice',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      vapid_public_key: null,
    });
    const invalidAuthReady = JSON.stringify({
      v: 3,
      type: 'auth.ready',
      nickname: 'alice',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      vapid_public_key: 'bad-key',
    });
    const subscribed = JSON.stringify({
      v: 3,
      type: 'push.subscribed',
      request_id: 'req-push-1',
    });
    const unsubscribed = JSON.stringify({
      v: 3,
      type: 'push.unsubscribed',
      request_id: 'req-push-2',
    });
    const blankSubscribed = JSON.stringify({
      v: 3,
      type: 'push.subscribed',
      request_id: '   ',
    });
    const emptyUnsubscribed = JSON.stringify({
      v: 3,
      type: 'push.unsubscribed',
      request_id: '',
    });

    // When
    const parsedAuthReady = parseRelayFrame(authReady);
    const parsedAuthReadyNullVapid = parseRelayFrame(authReadyNullVapid);
    const parsedSubscribed = parseRelayFrame(subscribed);
    const parsedUnsubscribed = parseRelayFrame(unsubscribed);

    // Then
    expect(parsedAuthReady).toEqual({
      tipo: 'autenticazione-completata',
      nickname: 'alice',
      tacitusId: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      vapidPublicKey,
    });
    expect(parsedAuthReadyNullVapid).toEqual({
      tipo: 'autenticazione-completata',
      nickname: 'alice',
      tacitusId: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });
    expect('vapidPublicKey' in parsedAuthReadyNullVapid).toBe(false);
    expect(() => parseRelayFrame(invalidAuthReady)).toThrow(
      'Frame ricevuto non valido.',
    );
    expect(parsedSubscribed).toEqual({
      tipo: 'push-iscritto',
      richiesta: 'req-push-1',
    });
    expect(parsedUnsubscribed).toEqual({
      tipo: 'push-disiscritto',
      richiesta: 'req-push-2',
    });
    expect(() => parseRelayFrame(blankSubscribed)).toThrow(
      'Frame ricevuto non valido.',
    );
    expect(() => parseRelayFrame(emptyUnsubscribed)).toThrow(
      'Frame ricevuto non valido.',
    );
  });

  it('parsa queue.drained, group.state.members[].online e queued/queued_count su conferme di invio', () => {
    // Given
    const drained = JSON.stringify({ v: 3, type: 'queue.drained' });
    const groupStateWithOnline = JSON.stringify({
      v: 3,
      type: 'group.state',
      request_id: 'req-g2',
      group_id: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
      group_name: 'Radio Team',
      creator_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      members: [
        {
          tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
          nickname: 'alice',
          member_epoch: 1,
          online: true,
        },
        {
          tacitus_id: '3G3DX-6P175-0PJ6E-Q37T0-Q94YJC',
          nickname: 'bob',
          member_epoch: 1,
          online: false,
        },
      ],
      revocations: [],
    });
    const invalidOnline = JSON.stringify({
      v: 3,
      type: 'group.state',
      request_id: 'req-g3',
      group_id: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
      group_name: 'Radio Team',
      creator_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      members: [
        {
          tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
          nickname: 'alice',
          member_epoch: 1,
          online: 'si',
        },
      ],
      revocations: [],
    });
    const queuedMessageSent = JSON.stringify({
      v: 3,
      type: 'message.sent',
      request_id: 'req-m1',
      queued: true,
    });
    const queuedGroupSent = JSON.stringify({
      v: 3,
      type: 'group.message.sent',
      request_id: 'req-gm1',
      group_id: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
      queued_count: 2,
    });
    const badQueuedCount = JSON.stringify({
      v: 3,
      type: 'group.message.sent',
      request_id: 'req-gm2',
      group_id: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
      queued_count: -1,
    });

    // When
    const parsedDrained = parseRelayFrame(drained);
    const parsedGroupState = parseRelayFrame(groupStateWithOnline);
    const parsedMessageSent = parseRelayFrame(queuedMessageSent);
    const parsedGroupSent = parseRelayFrame(queuedGroupSent);

    // Then
    expect(parsedDrained).toEqual({ tipo: 'coda-drenata' });
    expect(parsedGroupState).toMatchObject({
      tipo: 'gruppo-stato',
      membri: [
        {
          tacitusId: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
          nickname: 'alice',
          epoca: 1,
          online: true,
        },
        {
          tacitusId: '3G3DX-6P175-0PJ6E-Q37T0-Q94YJC',
          nickname: 'bob',
          epoca: 1,
          online: false,
        },
      ],
    });
    expect(parsedMessageSent).toEqual({
      tipo: 'conferma',
      richiesta: 'req-m1',
      queued: true,
    });
    expect(parsedGroupSent).toEqual({
      tipo: 'conferma',
      richiesta: 'req-gm1',
      queuedCount: 2,
    });
    expect(() => parseRelayFrame(invalidOnline)).toThrow(
      'Frame ricevuto non valido.',
    );
    expect(() => parseRelayFrame(badQueuedCount)).toThrow(
      'Frame ricevuto non valido.',
    );
  });

  it('parsa contact.request.sent, contact.request.received e contact.request.removed', () => {
    // Given
    const sent = JSON.stringify({
      v: 3,
      type: 'contact.request.sent',
      request_id: 'req-cr-1',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });
    const received = JSON.stringify({
      v: 3,
      type: 'contact.request.received',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'alice',
      created_at: 1_700_000_000,
    });
    const removed = JSON.stringify({
      v: 3,
      type: 'contact.request.removed',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });
    const invalidReceived = JSON.stringify({
      v: 3,
      type: 'contact.request.received',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'alice',
      created_at: 'now',
    });

    // When / Then
    expect(parseRelayFrame(sent)).toEqual({
      tipo: 'richiesta-contatto-inviata',
      tacitusId: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });
    expect(parseRelayFrame(received)).toEqual({
      tipo: 'richiesta-contatto-ricevuta',
      tacitusId: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'alice',
      creatoIl: 1_700_000_000,
    });
    expect(parseRelayFrame(removed)).toEqual({
      tipo: 'richiesta-contatto-rimossa',
      tacitusId: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });
    expect(() => parseRelayFrame(invalidReceived)).toThrow(
      'Frame ricevuto non valido.',
    );
  });

  it('parsa identity.nickname.updated, contact.nickname.updated e group.member.nickname.updated e rifiuta frame malformati', () => {
    // Given
    const identityUpdated = JSON.stringify({
      v: 3,
      type: 'identity.nickname.updated',
      request_id: 'req-nick-1',
      nickname: 'alice_nuova',
      updated_at: 12_345,
    });
    const identityBroadcast = JSON.stringify({
      v: 3,
      type: 'identity.nickname.updated',
      nickname: 'alice_nuova',
      updated_at: 12_345,
    });
    const contactUpdated = JSON.stringify({
      v: 3,
      type: 'contact.nickname.updated',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'bob_nuovo',
      updated_at: 22_000,
    });
    const groupMemberUpdated = JSON.stringify({
      v: 3,
      type: 'group.member.nickname.updated',
      group_id: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
      tacitus_id: '3G3DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'carol_nuova',
      updated_at: 33_000,
    });
    const zeroTimestamp = JSON.stringify({
      v: 3,
      type: 'identity.nickname.updated',
      nickname: 'alice_nuova',
      updated_at: 0,
    });

    // When / Then
    expect(parseRelayFrame(identityUpdated)).toEqual({
      tipo: 'nickname-identita-aggiornato',
      richiesta: 'req-nick-1',
      nickname: 'alice_nuova',
      aggiornatoIl: 12_345,
    });
    expect(parseRelayFrame(identityBroadcast)).toEqual({
      tipo: 'nickname-identita-aggiornato',
      nickname: 'alice_nuova',
      aggiornatoIl: 12_345,
    });
    expect(parseRelayFrame(contactUpdated)).toEqual({
      tipo: 'nickname-contatto-aggiornato',
      tacitusId: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'bob_nuovo',
      aggiornatoIl: 22_000,
    });
    expect(parseRelayFrame(groupMemberUpdated)).toEqual({
      tipo: 'nickname-membro-gruppo-aggiornato',
      groupId: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
      tacitusId: '3G3DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'carol_nuova',
      aggiornatoIl: 33_000,
    });
    expect(() => parseRelayFrame(zeroTimestamp)).toThrow(
      'Frame ricevuto non valido.',
    );
  });

  it('parsa blocked_ids e nickname_updated_at opzionali su auth.ready e valida contact.unblocked', () => {
    // Given
    const authReadyWithExtras = JSON.stringify({
      v: 3,
      type: 'auth.ready',
      nickname: 'alice',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname_updated_at: Number.MAX_SAFE_INTEGER,
      blocked_ids: ['3G3DX-6P175-0PJ6E-Q37T0-Q94YJC'],
    });
    const authReadyOverflowTs = JSON.stringify({
      v: 3,
      type: 'auth.ready',
      nickname: 'alice',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname_updated_at: Number.MAX_SAFE_INTEGER + 1,
    });
    const authReadyBadBlocked = JSON.stringify({
      v: 3,
      type: 'auth.ready',
      nickname: 'alice',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      blocked_ids: ['invalid-id'],
    });
    const contactUnblocked = JSON.stringify({
      v: 3,
      type: 'contact.unblocked',
      request_id: 'req-unblock-1',
      tacitus_id: '3G3DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });
    const contactUnblockedBroadcast = JSON.stringify({
      v: 3,
      type: 'contact.unblocked',
      tacitus_id: '3G3DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });

    // When / Then
    expect(parseRelayFrame(authReadyWithExtras)).toMatchObject({
      tipo: 'autenticazione-completata',
      nickname: 'alice',
      nicknameUpdatedAt: Number.MAX_SAFE_INTEGER,
      blockedIds: ['3G3DX-6P175-0PJ6E-Q37T0-Q94YJC'],
    });
    expect(parseRelayFrame(contactUnblocked)).toEqual({
      tipo: 'contatto-sbloccato',
      richiesta: 'req-unblock-1',
      tacitusId: '3G3DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });
    expect(parseRelayFrame(contactUnblockedBroadcast)).toEqual({
      tipo: 'contatto-sbloccato',
      tacitusId: '3G3DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });
    expect(() => parseRelayFrame(authReadyOverflowTs)).toThrow(
      'Frame ricevuto non valido.',
    );
    expect(() => parseRelayFrame(authReadyBadBlocked)).toThrow(
      'Frame ricevuto non valido.',
    );
  });

  it('preserva delivered su device.sync.sent e rifiuta valori non validi', () => {
    // Given
    const sent = JSON.stringify({
      v: 3,
      type: 'device.sync.sent',
      request_id: 'req-sync-1',
      delivered: 2,
    });
    const sentZero = JSON.stringify({
      v: 3,
      type: 'device.sync.sent',
      request_id: 'req-sync-2',
      delivered: 0,
    });
    const sentLegacy = JSON.stringify({
      v: 3,
      type: 'device.sync.sent',
      request_id: 'req-sync-3',
    });
    const sentBadDelivered = JSON.stringify({
      v: 3,
      type: 'device.sync.sent',
      request_id: 'req-sync-4',
      delivered: -1,
    });

    // When / Then
    expect(parseRelayFrame(sent)).toEqual({
      tipo: 'conferma',
      richiesta: 'req-sync-1',
      delivered: 2,
    });
    expect(parseRelayFrame(sentZero)).toEqual({
      tipo: 'conferma',
      richiesta: 'req-sync-2',
      delivered: 0,
    });
    expect(parseRelayFrame(sentLegacy)).toEqual({
      tipo: 'conferma',
      richiesta: 'req-sync-3',
    });
    expect(() => parseRelayFrame(sentBadDelivered)).toThrow(
      'Frame ricevuto non valido.',
    );
  });
});

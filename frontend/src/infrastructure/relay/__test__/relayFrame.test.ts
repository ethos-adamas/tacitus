import { describe, expect, it } from 'vitest';
import { toBase64Url } from '../../encoding/base64Url';
import {
  CRYPTO_SUITE_V5,
  HYBRID_PUBLIC_KEY_BYTES,
  HYBRID_SIGNATURE_BYTES,
} from '../../protocol/protocolAdapter';
import { parseRelayFrame } from '../relayFrame';

const SAMPLE_HYBRID_PUBLIC_KEY_B64 = toBase64Url(
  new Uint8Array([
    CRYPTO_SUITE_V5,
    ...new Array(HYBRID_PUBLIC_KEY_BYTES - 1).fill(1),
  ]),
);
const SAMPLE_HYBRID_SIGNATURE_B64 = toBase64Url(
  new Uint8Array([
    CRYPTO_SUITE_V5,
    ...new Array(HYBRID_SIGNATURE_BYTES - 1).fill(2),
  ]),
);

describe('frame del Relay', () => {
  it('converte un frame wire valido in un evento tipizzato', () => {
    // Given
    const frame = JSON.stringify({
      v: 5,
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
      v: 5,
      type: 'contact.matched',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'alice',
      online: true,
      peer_features: ['reconnect_receipt', 'groups'],
    });
    const synced = JSON.stringify({
      v: 5,
      type: 'contact.reconnect.synced',
      request_id: 'req-1',
    });
    const invalidFeatures = JSON.stringify({
      v: 5,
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
    expect(parseInvalid).toThrow('Risposta imprevista dal servizio. Riprova.');
  });

  it('rifiuta il frame al trust boundary quando manca un campo richiesto', () => {
    // Given
    const frame = JSON.stringify({
      v: 5,
      type: 'message.received',
      from_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });

    // When
    const parse = () => parseRelayFrame(frame);

    // Then
    expect(parse).toThrow('Risposta imprevista dal servizio. Riprova.');
  });

  it('valida anche i campi dei frame gestiti internamente dal Relay', () => {
    // Given
    const frame = JSON.stringify({ v: 5, type: 'auth.ready' });

    // When
    const parse = () => parseRelayFrame(frame);

    // Then
    expect(parse).toThrow('Risposta imprevista dal servizio. Riprova.');
  });

  it('parsa tutti i frame group.* dal relay e rifiuta quelli con campi non validi', () => {
    // Given
    const groupState = JSON.stringify({
      v: 5,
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
      v: 5,
      type: 'group.invite.received',
      group_id: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
      group_name: 'Radio Team',
      creator_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      creator_nickname: 'alice',
      creator_public_key: SAMPLE_HYBRID_PUBLIC_KEY_B64,
      member_epoch: 1,
      member_signature: SAMPLE_HYBRID_SIGNATURE_B64,
    });
    const groupSent = JSON.stringify({
      v: 5,
      type: 'group.message.sent',
      request_id: 'req-msg',
      group_id: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });
    const badEpoch = JSON.stringify({
      v: 5,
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
      'Risposta imprevista dal servizio. Riprova.',
    );
  });

  it('estrae vapid_public_key opzionale da auth.ready e parsa push.subscribed / push.unsubscribed', () => {
    // Given
    const validVapidBytes = new Uint8Array(65);
    validVapidBytes[0] = 0x04;
    validVapidBytes.fill(0x2a, 1);
    const vapidPublicKey = toBase64Url(validVapidBytes);
    const authReady = JSON.stringify({
      v: 5,
      type: 'auth.ready',
      nickname: 'alice',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      vapid_public_key: vapidPublicKey,
    });
    const authReadyNullVapid = JSON.stringify({
      v: 5,
      type: 'auth.ready',
      nickname: 'alice',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      vapid_public_key: null,
    });
    const invalidAuthReady = JSON.stringify({
      v: 5,
      type: 'auth.ready',
      nickname: 'alice',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      vapid_public_key: 'bad-key',
    });
    const subscribed = JSON.stringify({
      v: 5,
      type: 'push.subscribed',
      request_id: 'req-push-1',
    });
    const unsubscribed = JSON.stringify({
      v: 5,
      type: 'push.unsubscribed',
      request_id: 'req-push-2',
    });
    const blankSubscribed = JSON.stringify({
      v: 5,
      type: 'push.subscribed',
      request_id: '   ',
    });
    const emptyUnsubscribed = JSON.stringify({
      v: 5,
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
      'Risposta imprevista dal servizio. Riprova.',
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
      'Risposta imprevista dal servizio. Riprova.',
    );
    expect(() => parseRelayFrame(emptyUnsubscribed)).toThrow(
      'Risposta imprevista dal servizio. Riprova.',
    );
  });

  it('parsa queue.drained, group.state.members[].online e queued/queued_count su conferme di invio', () => {
    // Given
    const drained = JSON.stringify({ v: 5, type: 'queue.drained' });
    const groupStateWithOnline = JSON.stringify({
      v: 5,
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
      v: 5,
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
      v: 5,
      type: 'message.sent',
      request_id: 'req-m1',
      queued: true,
    });
    const queuedGroupSent = JSON.stringify({
      v: 5,
      type: 'group.message.sent',
      request_id: 'req-gm1',
      group_id: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
      queued_count: 2,
    });
    const badQueuedCount = JSON.stringify({
      v: 5,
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
      'Risposta imprevista dal servizio. Riprova.',
    );
    expect(() => parseRelayFrame(badQueuedCount)).toThrow(
      'Risposta imprevista dal servizio. Riprova.',
    );
  });

  it('parsa contact.request.sent, contact.request.received e contact.request.removed', () => {
    // Given
    const sent = JSON.stringify({
      v: 5,
      type: 'contact.request.sent',
      request_id: 'req-cr-1',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });
    const received = JSON.stringify({
      v: 5,
      type: 'contact.request.received',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'alice',
      created_at: 1_700_000_000,
    });
    const removed = JSON.stringify({
      v: 5,
      type: 'contact.request.removed',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });
    const invalidReceived = JSON.stringify({
      v: 5,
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
      'Risposta imprevista dal servizio. Riprova.',
    );
  });

  it('parsa identity.nickname.updated, contact.nickname.updated e group.member.nickname.updated e rifiuta frame malformati', () => {
    // Given
    const identityUpdated = JSON.stringify({
      v: 5,
      type: 'identity.nickname.updated',
      request_id: 'req-nick-1',
      nickname: 'alice_nuova',
      updated_at: 12_345,
    });
    const identityBroadcast = JSON.stringify({
      v: 5,
      type: 'identity.nickname.updated',
      nickname: 'alice_nuova',
      updated_at: 12_345,
    });
    const contactUpdated = JSON.stringify({
      v: 5,
      type: 'contact.nickname.updated',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'bob_nuovo',
      updated_at: 22_000,
    });
    const groupMemberUpdated = JSON.stringify({
      v: 5,
      type: 'group.member.nickname.updated',
      group_id: '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC',
      tacitus_id: '3G3DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname: 'carol_nuova',
      updated_at: 33_000,
    });
    const zeroTimestamp = JSON.stringify({
      v: 5,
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
      'Risposta imprevista dal servizio. Riprova.',
    );
  });

  it('parsa blocked_ids e nickname_updated_at opzionali su auth.ready e valida contact.unblocked', () => {
    // Given
    const authReadyWithExtras = JSON.stringify({
      v: 5,
      type: 'auth.ready',
      nickname: 'alice',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname_updated_at: Number.MAX_SAFE_INTEGER,
      blocked_ids: ['3G3DX-6P175-0PJ6E-Q37T0-Q94YJC'],
    });
    const authReadyOverflowTs = JSON.stringify({
      v: 5,
      type: 'auth.ready',
      nickname: 'alice',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      nickname_updated_at: Number.MAX_SAFE_INTEGER + 1,
    });
    const authReadyBadBlocked = JSON.stringify({
      v: 5,
      type: 'auth.ready',
      nickname: 'alice',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      blocked_ids: ['invalid-id'],
    });
    const contactUnblocked = JSON.stringify({
      v: 5,
      type: 'contact.unblocked',
      request_id: 'req-unblock-1',
      tacitus_id: '3G3DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });
    const contactUnblockedBroadcast = JSON.stringify({
      v: 5,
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
      'Risposta imprevista dal servizio. Riprova.',
    );
    expect(() => parseRelayFrame(authReadyBadBlocked)).toThrow(
      'Risposta imprevista dal servizio. Riprova.',
    );
  });

  it('preserva delivered su device.sync.sent e rifiuta valori non validi', () => {
    // Given
    const sent = JSON.stringify({
      v: 5,
      type: 'device.sync.sent',
      request_id: 'req-sync-1',
      delivered: 2,
    });
    const sentZero = JSON.stringify({
      v: 5,
      type: 'device.sync.sent',
      request_id: 'req-sync-2',
      delivered: 0,
    });
    const sentLegacy = JSON.stringify({
      v: 5,
      type: 'device.sync.sent',
      request_id: 'req-sync-3',
    });
    const sentBadDelivered = JSON.stringify({
      v: 5,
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
      'Risposta imprevista dal servizio. Riprova.',
    );
  });

  it('rifiuta frame con versione diversa da 5 (inclusi v: 4 e v: 6)', () => {
    // Given
    const v4Frame = JSON.stringify({ v: 4, type: 'queue.drained' });
    const v6Frame = JSON.stringify({ v: 6, type: 'queue.drained' });
    const missingVersion = JSON.stringify({ type: 'queue.drained' });

    // When / Then
    expect(() => parseRelayFrame(v4Frame)).toThrow(
      'Risposta imprevista dal servizio. Riprova.',
    );
    expect(() => parseRelayFrame(v6Frame)).toThrow(
      'Risposta imprevista dal servizio. Riprova.',
    );
    expect(() => parseRelayFrame(missingVersion)).toThrow(
      'Risposta imprevista dal servizio. Riprova.',
    );
  });

  it('estrae media_token e ice_servers opzionali da auth.ready e rifiuta configurazioni malformate', () => {
    // Given
    const iceServers = [
      { urls: ['stun:stun.tacitus.example:3478'] },
      {
        urls: [
          'turn:turn.tacitus.example:3478?transport=udp',
          'turns:turn.tacitus.example:5349?transport=tcp',
        ],
        username: '1740000000:alice',
        credential: 'hmac-secret-value',
      },
    ];
    const validAuthReady = JSON.stringify({
      v: 5,
      type: 'auth.ready',
      nickname: 'alice',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      media_token: 'eyJ0b2tlbiI6InYxIn0.signature_b64url',
      ice_servers: iceServers,
    });
    const nullExtras = JSON.stringify({
      v: 5,
      type: 'auth.ready',
      nickname: 'alice',
      tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      media_token: null,
      ice_servers: null,
    });
    const invalidPayloads = [
      { media_token: '' },
      { media_token: 'token with space' },
      { media_token: 42 },
      { ice_servers: 'stun:host:3478' },
      { ice_servers: [{ urls: [] }] },
      { ice_servers: [{ urls: ['http://evil.example'] }] },
      { ice_servers: [{ urls: ['stun:'] }] },
      { ice_servers: [{ urls: ['stun:host:3478'], username: '' }] },
      { ice_servers: [{ urls: ['stun:host:3478'], credential: '' }] },
      { ice_servers: [{ urls: ['stun:host:3478'], username: 'bad\nuser' }] },
      { ice_servers: [{ urls: ['stun:host with space:3478'] }] },
    ];

    // When
    const parsedValid = parseRelayFrame(validAuthReady);
    const parsedNull = parseRelayFrame(nullExtras);

    // Then
    expect(parsedValid).toEqual({
      tipo: 'autenticazione-completata',
      nickname: 'alice',
      tacitusId: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
      mediaToken: 'eyJ0b2tlbiI6InYxIn0.signature_b64url',
      iceServers,
    });
    expect(parsedNull).toEqual({
      tipo: 'autenticazione-completata',
      nickname: 'alice',
      tacitusId: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
    });
    for (const extra of invalidPayloads) {
      expect(() =>
        parseRelayFrame(
          JSON.stringify({
            v: 5,
            type: 'auth.ready',
            nickname: 'alice',
            tacitus_id: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
            ...extra,
          }),
        ),
      ).toThrow('Risposta imprevista dal servizio. Riprova.');
    }
  });

  it('parsa tutti i 6 frame server call.* 1:1 e rifiuta campi non validi', () => {
    // Given
    const aliceId = '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC';
    const bobId = '3G3DX-6P175-0PJ6E-Q37T0-Q94YJC';
    const devId = '01040-G2081-040G2-08104-0G2081';
    const reasons = [
      'hangup',
      'decline',
      'busy',
      'timeout',
      'answered_elsewhere',
    ] as const;

    // When
    const sent = parseRelayFrame(
      JSON.stringify({
        v: 5,
        type: 'call.sent',
        request_id: 'req-call-1',
        to_id: bobId,
        call_id: 'call-123',
      }),
    );
    const invited = parseRelayFrame(
      JSON.stringify({
        v: 5,
        type: 'call.invited',
        from_id: aliceId,
        from_device_id: devId,
        call_id: 'call-123',
        video: true,
        body: 'encrypted-offer',
      }),
    );
    const accepted = parseRelayFrame(
      JSON.stringify({
        v: 5,
        type: 'call.accepted',
        from_id: bobId,
        call_id: 'call-123',
        video: false,
        body: 'encrypted-answer',
      }),
    );
    const ice = parseRelayFrame(
      JSON.stringify({
        v: 5,
        type: 'call.ice',
        from_id: bobId,
        from_device_id: devId,
        call_id: 'call-123',
        body: 'encrypted-ice',
      }),
    );
    const mediaState = parseRelayFrame(
      JSON.stringify({
        v: 5,
        type: 'call.media_state',
        from_id: aliceId,
        call_id: 'call-123',
        body: 'encrypted-media-state',
      }),
    );
    const endedFrames = reasons.map(reason =>
      parseRelayFrame(
        JSON.stringify({
          v: 5,
          type: 'call.ended',
          from_id: bobId,
          from_device_id: devId,
          call_id: 'call-123',
          reason,
        }),
      ),
    );

    // Then
    expect(sent).toEqual({
      tipo: 'chiamata-inviata',
      richiesta: 'req-call-1',
      toId: bobId,
      callId: 'call-123',
    });
    expect(invited).toEqual({
      tipo: 'chiamata-ricevuta',
      fromId: aliceId,
      fromDeviceId: devId,
      callId: 'call-123',
      video: true,
      body: 'encrypted-offer',
    });
    expect(accepted).toEqual({
      tipo: 'chiamata-accettata',
      fromId: bobId,
      callId: 'call-123',
      video: false,
      body: 'encrypted-answer',
    });
    expect(ice).toEqual({
      tipo: 'chiamata-ice',
      fromId: bobId,
      fromDeviceId: devId,
      callId: 'call-123',
      body: 'encrypted-ice',
    });
    expect(mediaState).toEqual({
      tipo: 'chiamata-stato-media',
      fromId: aliceId,
      callId: 'call-123',
      body: 'encrypted-media-state',
    });
    reasons.forEach((reason, idx) => {
      expect(endedFrames[idx]).toEqual({
        tipo: 'chiamata-terminata',
        fromId: bobId,
        fromDeviceId: devId,
        callId: 'call-123',
        reason,
      });
    });

    const invalidFrames = [
      {
        v: 5,
        type: 'call.sent',
        request_id: '',
        to_id: bobId,
        call_id: 'call-1',
      },
      {
        v: 5,
        type: 'call.invited',
        from_id: aliceId,
        call_id: 'bad id',
        video: true,
        body: 'offer',
      },
      {
        v: 5,
        type: 'call.invited',
        from_id: aliceId,
        call_id: 'call-1',
        video: 'yes',
        body: 'offer',
      },
      {
        v: 5,
        type: 'call.accepted',
        from_id: bobId,
        call_id: 'call-1',
        video: true,
        body: '',
      },
      {
        v: 5,
        type: 'call.ice',
        from_id: bobId,
        from_device_id: '',
        call_id: 'call-1',
        body: 'ice',
      },
      {
        v: 5,
        type: 'call.ended',
        from_id: bobId,
        call_id: 'call-1',
        reason: 'dropped',
      },
      {
        v: 5,
        type: 'call.media_state',
        from_id: aliceId,
        call_id: 'call-1',
        body: '   ',
      },
    ];
    for (const bad of invalidFrames) {
      expect(() => parseRelayFrame(JSON.stringify(bad))).toThrow(
        'Risposta imprevista dal servizio. Riprova.',
      );
    }
  });

  it('parsa tutti i 4 frame server group.call.* e rifiuta campi non validi', () => {
    // Given
    const groupId = '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC';
    const aliceId = '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC';
    const bobId = '3G3DX-6P175-0PJ6E-Q37T0-Q94YJC';
    const devId = '01040-G2081-040G2-08104-0G2081';
    const signalKinds = [
      'offer',
      'answer',
      'ice',
      'media_key',
      'media_state',
    ] as const;

    // When
    const stateWithReq = parseRelayFrame(
      JSON.stringify({
        v: 5,
        type: 'group.call.state',
        request_id: 'req-gc-1',
        group_id: groupId,
        participants: [
          { tacitus_id: aliceId, device_id: devId, video: true },
          { tacitus_id: bobId, video: false },
        ],
      }),
    );
    const stateBroadcast = parseRelayFrame(
      JSON.stringify({
        v: 5,
        type: 'group.call.state',
        group_id: groupId,
        participants: [],
      }),
    );
    const joined = parseRelayFrame(
      JSON.stringify({
        v: 5,
        type: 'group.call.participant_joined',
        group_id: groupId,
        tacitus_id: bobId,
        device_id: devId,
        video: true,
      }),
    );
    const left = parseRelayFrame(
      JSON.stringify({
        v: 5,
        type: 'group.call.participant_left',
        group_id: groupId,
        tacitus_id: bobId,
      }),
    );
    const signals = signalKinds.map(signalKind =>
      parseRelayFrame(
        JSON.stringify({
          v: 5,
          type: 'group.call.signal',
          group_id: groupId,
          from_id: aliceId,
          from_device_id: devId,
          signal_kind: signalKind,
          body: `cipher-${signalKind}`,
        }),
      ),
    );

    // Then
    expect(stateWithReq).toEqual({
      tipo: 'stato-chiamata-gruppo',
      richiesta: 'req-gc-1',
      groupId,
      participants: [
        { tacitusId: aliceId, deviceId: devId, video: true },
        { tacitusId: bobId, video: false },
      ],
    });
    expect(stateBroadcast).toEqual({
      tipo: 'stato-chiamata-gruppo',
      groupId,
      participants: [],
    });
    expect(joined).toEqual({
      tipo: 'partecipante-chiamata-gruppo-entrato',
      groupId,
      tacitusId: bobId,
      deviceId: devId,
      video: true,
    });
    expect(left).toEqual({
      tipo: 'partecipante-chiamata-gruppo-uscito',
      groupId,
      tacitusId: bobId,
    });
    signalKinds.forEach((signalKind, idx) => {
      expect(signals[idx]).toEqual({
        tipo: 'segnale-chiamata-gruppo',
        groupId,
        fromId: aliceId,
        fromDeviceId: devId,
        signalKind,
        body: `cipher-${signalKind}`,
      });
    });

    const invalidFrames = [
      {
        v: 5,
        type: 'group.call.state',
        group_id: groupId,
        participants: 'not-array',
      },
      {
        v: 5,
        type: 'group.call.state',
        group_id: groupId,
        participants: [{ tacitus_id: aliceId, video: 'true' }],
      },
      {
        v: 5,
        type: 'group.call.participant_joined',
        group_id: groupId,
        tacitus_id: bobId,
        video: 1,
      },
      {
        v: 5,
        type: 'group.call.participant_left',
        group_id: groupId,
        tacitus_id: 'invalid-id',
      },
      {
        v: 5,
        type: 'group.call.signal',
        group_id: groupId,
        from_id: aliceId,
        signal_kind: 'renegotiate',
        body: 'x',
      },
      {
        v: 5,
        type: 'group.call.signal',
        group_id: groupId,
        from_id: aliceId,
        signal_kind: 'offer',
        body: '',
      },
    ];
    for (const bad of invalidFrames) {
      expect(() => parseRelayFrame(JSON.stringify(bad))).toThrow(
        'Risposta imprevista dal servizio. Riprova.',
      );
    }
  });

  it('parsa total_revocations su group.state, group.revocations.synced e i frame PQ device.pairing.published / fetched', () => {
    // Given
    const groupId = '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC';
    const aliceId = '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC';
    const bobId = '3G3DX-6P175-0PJ6E-Q37T0-Q94YJC';
    const commitment =
      '831d24a08fa6a9f5c8cc93f3225f74f3030c63a3bdcec03db31ecee85489541b';

    const stateFrame = JSON.stringify({
      v: 5,
      type: 'group.state',
      request_id: 'req-gs',
      group_id: groupId,
      group_name: 'Core',
      creator_id: aliceId,
      members: [
        {
          tacitus_id: aliceId,
          nickname: 'alice',
          member_epoch: 1,
          online: true,
        },
      ],
      revocations: [
        {
          target_id: bobId,
          epoch: 2,
          revocation_signature: SAMPLE_HYBRID_SIGNATURE_B64,
        },
      ],
      total_revocations: 20,
    });
    const revSynced = JSON.stringify({
      v: 5,
      type: 'group.revocations.synced',
      request_id: 'req-rs',
      group_id: groupId,
      offset: 16,
      total: 20,
      has_more: false,
      revocations: [
        {
          target_id: bobId,
          epoch: 3,
          revocation_signature: SAMPLE_HYBRID_SIGNATURE_B64,
        },
      ],
    });
    const published = JSON.stringify({
      v: 5,
      type: 'device.pairing.published',
      request_id: 'req-pp',
      device_id: '01234-56789-ABCDE-FGHJK-MNPQR0',
      commitment,
      expires_at: 1_740_000_600,
    });
    const fetched = JSON.stringify({
      v: 5,
      type: 'device.pairing.fetched',
      request_id: 'req-pf',
      device_id: '01234-56789-ABCDE-FGHJK-MNPQR0',
      bundle: '{"v":3}',
      commitment,
      expires_at: 1_740_000_600,
    });

    // When / Then
    expect(parseRelayFrame(stateFrame)).toMatchObject({
      tipo: 'gruppo-stato',
      totalRevocations: 20,
    });
    expect(parseRelayFrame(revSynced)).toEqual({
      tipo: 'revoche-gruppo-sincronizzate',
      richiesta: 'req-rs',
      groupId,
      offset: 16,
      totale: 20,
      haAltre: false,
      revoche: [
        {
          targetId: bobId,
          epoca: 3,
          firma: SAMPLE_HYBRID_SIGNATURE_B64,
        },
      ],
    });
    expect(parseRelayFrame(published)).toEqual({
      tipo: 'prekey-pairing-pubblicata',
      richiesta: 'req-pp',
      deviceId: '01234-56789-ABCDE-FGHJK-MNPQR0',
      commitment,
      scadeIl: 1_740_000_600,
    });
    expect(parseRelayFrame(fetched)).toEqual({
      tipo: 'prekey-pairing-ricevuta',
      richiesta: 'req-pf',
      deviceId: '01234-56789-ABCDE-FGHJK-MNPQR0',
      bundle: '{"v":3}',
      commitment,
      scadeIl: 1_740_000_600,
    });

    // And: rifiuta commitment malformati o firme legacy da 64 B
    expect(() =>
      parseRelayFrame(
        JSON.stringify({
          v: 5,
          type: 'device.pairing.published',
          request_id: 'req-bad',
          device_id: '01234-56789-ABCDE-FGHJK-MNPQR0',
          commitment: 'NOT_HEX_64',
          expires_at: 1_740_000_600,
        }),
      ),
    ).toThrow('Risposta imprevista dal servizio. Riprova.');
    expect(() =>
      parseRelayFrame(
        JSON.stringify({
          v: 5,
          type: 'group.dissolved',
          group_id: groupId,
          dissolution_signature: toBase64Url(new Uint8Array(64).fill(1)),
        }),
      ),
    ).toThrow('Risposta imprevista dal servizio. Riprova.');
  });
});

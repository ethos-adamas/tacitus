import { describe, expect, it } from 'vitest';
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
});

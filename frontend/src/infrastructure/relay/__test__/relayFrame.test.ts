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
});

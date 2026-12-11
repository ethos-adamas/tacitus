import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isMessageVisibleInRealtime,
  setMessageVisibilityPort,
} from '../messageVisibility';

describe('messageVisibility', () => {
  afterEach(() => {
    setMessageVisibilityPort(undefined);
    document.body.innerHTML = '';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    vi.restoreAllMocks();
  });

  it('restituisce false se la chat non è attiva o la scheda è nascosta', () => {
    // Given
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });

    // When / Then
    expect(isMessageVisibleInRealtime(false, 'm1')).toBe(false);
    expect(isMessageVisibleInRealtime(true, 'm1')).toBe(false);
  });

  it('verifica la visibilità del nodo messaggio dentro il viewport di .messages', () => {
    // Given
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    const container = document.createElement('div');
    container.className = 'messages';
    const visibleNode = document.createElement('div');
    visibleNode.dataset.messageId = 'msg-visible';
    const offscreenNode = document.createElement('div');
    offscreenNode.dataset.messageId = 'msg-offscreen';
    container.append(visibleNode, offscreenNode);
    document.body.append(container);

    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      bottom: 500,
      height: 400,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    });
    vi.spyOn(visibleNode, 'getBoundingClientRect').mockReturnValue({
      top: 200,
      bottom: 260,
      height: 60,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 200,
      toJSON: () => ({}),
    });
    vi.spyOn(offscreenNode, 'getBoundingClientRect').mockReturnValue({
      top: 20,
      bottom: 80,
      height: 60,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 20,
      toJSON: () => ({}),
    });

    // When / Then
    expect(isMessageVisibleInRealtime(true, 'msg-visible')).toBe(true);
    expect(isMessageVisibleInRealtime(true, 'msg-offscreen')).toBe(false);
    expect(isMessageVisibleInRealtime(true, 'msg-missing')).toBe(false);
  });

  it('consente di iniettare un MessageVisibilityPort personalizzato nei test o in adattatori alternativi', () => {
    // Given
    const customPort = {
      isMessageVisibleInViewport: vi.fn(() => true),
    };
    setMessageVisibilityPort(customPort);

    // When
    const visible = isMessageVisibleInRealtime(false, 'm-custom');

    // Then
    expect(visible).toBe(true);
    expect(customPort.isMessageVisibleInViewport).toHaveBeenCalledWith(
      false,
      'm-custom',
    );
  });
});

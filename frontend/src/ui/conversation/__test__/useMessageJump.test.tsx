import { renderHook, act } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { useMessageJump } from '../useMessageJump';

it('ritorna al messaggio e allo scarto verticale di partenza dopo un salto', () => {
  // Given
  const current = document.createElement('div');
  const start = document.createElement('article');
  start.dataset.messageId = 'start';
  const target = document.createElement('article');
  target.dataset.messageId = 'target';
  current.append(start, target);
  const bounds = () => new DOMRect(0, 20 - current.scrollTop, 20, 50);
  start.getBoundingClientRect = bounds;
  current.getBoundingClientRect = () => new DOMRect(0, 0, 20, 80);
  current.scrollTop = 25;
  target.scrollIntoView = vi.fn(() => {
    current.scrollTop = 100;
  });
  const { result } = renderHook(() => useMessageJump({ current }, 'a'));
  // When
  act(() => {
    result.current.jumpToMessage('target');
  });
  expect(current.scrollTop).toBe(100);
  act(() => result.current.returnToPosition?.());
  // Then
  expect(current.scrollTop).toBe(25);
  expect(result.current.returnToPosition).toBeUndefined();
});

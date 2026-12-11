import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import EmojiPicker from '../EmojiPicker';

const createdPickers: HTMLDivElement[] = [];

vi.mock('emoji-picker-element/picker', () => ({
  default: class FakePicker {
    constructor() {
      const element = document.createElement('div');
      element.dataset.testid = 'fake-emoji-picker';
      createdPickers.push(element);
      return element;
    }
  },
}));

describe('EmojiPicker', () => {
  afterEach(() => {
    cleanup();
    createdPickers.length = 0;
  });

  it('applica la classe dark per i temi scuri (dark, retro, evangelion) e light per il tema chiaro', async () => {
    // Given / When: monta EmojiPicker per ciascun tema supportato
    const themes = [
      { theme: 'light' as const, expectedClass: 'light' },
      { theme: 'dark' as const, expectedClass: 'dark' },
      { theme: 'retro' as const, expectedClass: 'dark' },
      { theme: 'evangelion' as const, expectedClass: 'dark' },
    ];

    for (const { expectedClass, theme } of themes) {
      createdPickers.length = 0;
      const { unmount } = render(
        <EmojiPicker
          theme={theme}
          dataSource="/emoji-data.json"
          onChoose={vi.fn()}
        />,
      );

      // Then: il picker riceve la classe corretta ('light' solo per light, 'dark' per tutti i temi scuri)
      await waitFor(() => {
        expect(createdPickers).toHaveLength(1);
      });
      expect(createdPickers[0].className).toBe(expectedClass);
      unmount();
    }
  });
});

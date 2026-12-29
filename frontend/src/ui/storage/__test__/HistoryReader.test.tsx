import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, it, expect } from 'vitest';
import { HistoryReader } from '../HistoryArchive';

afterEach(cleanup);
it('limita la lettura a 50 messaggi alla volta senza interpretare il testo come HTML', () => {
  // Given
  const messages = Array.from({ length: 501 }, (_, i) => ({
    sender: 'Bob',
    time: i,
    text: 'Messaggio ' + i,
  }));
  messages[50].text = '<img src="esempio">';
  render(<HistoryReader history={[{ title: 'Amici', messages }]} />);
  expect(screen.getAllByRole('listitem')).toHaveLength(50);
  expect(screen.getByText('Messaggio 0')).toBeDefined();

  // When
  fireEvent.click(screen.getByText('Successivi'));

  // Then
  expect(screen.getAllByRole('listitem')).toHaveLength(50);
  expect(screen.queryByText('Messaggio 0')).toBeNull();
  expect(
    screen.getByText('<img src="esempio">').closest('[data-private]'),
  ).not.toBeNull();
  expect(screen.queryByRole('img')).toBeNull();
});

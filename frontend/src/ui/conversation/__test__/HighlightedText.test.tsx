import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import HighlightedText from '../HighlightedText';

describe('HighlightedText linkification & search highlights', () => {
  afterEach(cleanup);

  it('rende cliccabili link http, https e www escludendo punteggiatura finale e bloccando schemi pericolosi', () => {
    // Given: testo con link sicuri, parentesi bilanciate, punteggiatura finale e schema javascript:
    const text =
      'Visita (https://tacitus.app/docs). Guarda www.example.com/test e https://en.wikipedia.org/wiki/Tacitus_(historian) ma non javascript:alert(1)';

    // When
    render(<HighlightedText text={text} />);

    // Then: solo i 3 link sicuri sono tag <a> con target="_blank" e rel="noopener noreferrer"
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(3);
    expect(links[0].getAttribute('href')).toBe('https://tacitus.app/docs');
    expect(links[0].getAttribute('target')).toBe('_blank');
    expect(links[0].getAttribute('rel')).toBe('noopener noreferrer');
    expect(links[1].getAttribute('href')).toBe('https://www.example.com/test');
    expect(links[2].getAttribute('href')).toBe(
      'https://en.wikipedia.org/wiki/Tacitus_(historian)',
    );
  });

  it('mantiene l evidenziazione di ricerca <mark> anche all interno dei link e rispetta linkify=false', () => {
    // Given
    const text = 'Link https://tacitus.app/guida qui';
    const ranges = [{ start: 13, end: 20 }]; // "tacitus"

    // When: linkify attivo (default)
    const { rerender } = render(
      <HighlightedText text={text} ranges={ranges} />,
    );

    // Then
    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe('https://tacitus.app/guida');
    const mark = link.querySelector('mark.search-highlight');
    expect(mark?.textContent).toBe('tacitus');

    // When: linkify disabilitato (es. snippet dentro bottoni di ricerca globale)
    rerender(<HighlightedText text={text} ranges={ranges} linkify={false} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(document.querySelector('mark.search-highlight')?.textContent).toBe(
      'tacitus',
    );
  });

  it('accetta un ReadonlySet pre-normalizzato di nickname per le menzioni evitando allocazioni per bolla', () => {
    // Given: un set pre-normalizzato in minuscolo di membri del gruppo
    const mentionSet: ReadonlySet<string> = new Set(['alice', 'bob']);

    // When
    const { container } = render(
      <HighlightedText
        text="Ciao @Alice, @bob e @sconosciuto e @all!"
        mentionNicknames={mentionSet}
        selfNickname="alice"
      />,
    );

    // Then: evidenzia @Alice (self), @bob e @all ma non @sconosciuto
    const mentions = Array.from(container.querySelectorAll('.mention-token'));
    expect(mentions.map(el => el.textContent)).toEqual([
      '@Alice',
      '@bob',
      '@all',
    ]);
    expect(mentions[0].classList.contains('mention-token-self')).toBe(true);
    expect(mentions[1].classList.contains('mention-token-self')).toBe(false);
    expect(mentions[2].classList.contains('mention-token-self')).toBe(true);
  });
});

it('formatta il testo con evidenziazione senza trasformare il codice in link o HTML', () => {
  // Given
  const text =
    '**forte** _corsivo_ ~~tolto~~ `https://example.com` <img src=a>';
  // When
  const { container } = render(
    <HighlightedText formatted text={text} ranges={[{ start: 2, end: 7 }]} />,
  );
  // Then
  expect(container.querySelector('strong mark')?.textContent).toBe('forte');
  expect(container.querySelector('em')?.textContent).toBe('corsivo');
  expect(container.querySelector('s')?.textContent).toBe('tolto');
  expect(container.querySelector('code')?.textContent).toBe(
    'https://example.com',
  );
  expect(container.querySelector('img, a')).toBeNull();
});

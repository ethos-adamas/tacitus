import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { QrCode } from '../QrCode';

afterEach(cleanup);

describe('QrCode', () => {
  it('renderizza un SVG accessibile con shapeRendering crispEdges e tracciato QR valido', () => {
    // Given / When
    render(
      <QrCode
        value="https://tacitus.app/#add=2G2DX-6P175-0PJ6E-Q37T0-Q94YJC"
        label="Codice QR di contatto"
        cardClassName="device-qr-card"
      />,
    );

    // Then
    const svg = screen.getByRole('img', { name: 'Codice QR di contatto' });
    expect(svg.tagName.toLowerCase()).toBe('svg');
    expect(svg.getAttribute('shape-rendering')).toBe('crispEdges');
    expect(svg.getAttribute('viewBox')).toMatch(/^0 0 \d+ \d+$/);
    expect(svg.querySelector('rect')?.getAttribute('fill')).toBe('#ffffff');
    expect(svg.querySelector('path')?.getAttribute('fill')).toBe('#111111');
    expect(svg.querySelector('path')?.getAttribute('d')).toMatch(/^M\d+,\d+/);
    expect(svg.parentElement?.classList.contains('share-qr-card')).toBe(true);
    expect(svg.parentElement?.classList.contains('device-qr-card')).toBe(true);
  });
});

import { fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { expect, it } from 'vitest';
import { progressoAlbumCambiato } from '../../../application/store/albumSlice';
import { createTestStore } from '../../../application/store/store';
import { parseTacitusId } from '../../../domain/tacitusId';
import TransferStatusIndicator from '../TransferStatusIndicator';

it('offre ripresa e annullamento per un download interrotto', () => {
  // Given
  const tacitusId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
  const store = createTestStore();
  store.dispatch(
    progressoAlbumCambiato({
      tacitusId,
      testo: 'Trasferimento in pausa · 73%',
      paused: true,
    }),
  );
  render(
    <Provider store={store}>
      <TransferStatusIndicator tacitusId={tacitusId} />
    </Provider>,
  );
  // When
  fireEvent.click(screen.getByRole('button', { name: /in pausa/ }));
  // Then
  expect(
    screen.getByRole('button', { name: 'Riprendi trasferimento' }),
  ).toBeDefined();
  expect(
    screen.getByRole('button', { name: 'Interrompi trasferimento' }),
  ).toBeDefined();
});

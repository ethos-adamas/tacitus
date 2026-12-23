import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { clearPendingContactLink } from '../../../infrastructure/contacts/contactLink';
import AppLockScreen from '../AppLockScreen';

const { cancellaMock, sbloccaMock } = vi.hoisted(() => ({
  cancellaMock: vi.fn(async () => undefined),
  sbloccaMock: vi.fn(async () => undefined),
}));

vi.mock('../../../application/hooks/useIdentitaLocale', () => ({
  useGestioneIdentitaLocale: () => ({
    cancella: cancellaMock,
    sblocca: sbloccaMock,
  }),
}));

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');

describe('AppLockScreen', () => {
  afterEach(() => {
    cleanup();
    clearPendingContactLink();
    window.history.replaceState(null, '', '/');
    cancellaMock.mockClear();
    sbloccaMock.mockReset();
    sbloccaMock.mockResolvedValue(undefined);
  });

  it('mostra il suggerimento se è stato aperto un link di contatto #add= e preserva l’hash fino allo sblocco', () => {
    // Given: un link di contatto #add= già presente nell'URL mentre l'app è bloccata
    window.history.replaceState(null, '', `/#add=${BOB_ID}`);

    // When
    render(
      <AppLockScreen identita={{ nickname: 'alice', tacitusId: ALICE_ID }} />,
    );

    // Then: mostra il suggerimento e non rimuove l'hash finché l'app resta bloccata
    expect(
      screen.getByText('Sblocca per aggiungere il contatto dal link aperto.'),
    ).toBeDefined();
    expect(window.location.hash).toBe(`#add=${BOB_ID}`);
  });

  it('aggiorna il suggerimento su hashchange e consente lo sblocco con passcode', async () => {
    // Given
    render(
      <AppLockScreen identita={{ nickname: 'alice', tacitusId: ALICE_ID }} />,
    );
    expect(
      screen.queryByText('Sblocca per aggiungere il contatto dal link aperto.'),
    ).toBeNull();

    // When: apre un link #add= mentre è sulla schermata di blocco
    act(() => {
      window.history.replaceState(null, '', `/#add=${BOB_ID}`);
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    // Then
    expect(
      screen.getByText('Sblocca per aggiungere il contatto dal link aperto.'),
    ).toBeDefined();

    // When: inserisce il passcode e invia
    const input = screen.getByLabelText('Passcode');
    fireEvent.change(input, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sblocca' }));

    // Then
    await waitFor(() => expect(sbloccaMock).toHaveBeenCalledWith('123456'));
  });

  it('espone un’intestazione h1 e ignora doppi invii mentre lo sblocco è in corso', async () => {
    // Given
    let resolveUnlock!: () => void;
    sbloccaMock.mockImplementationOnce(
      () =>
        new Promise<undefined>(resolve => {
          resolveUnlock = () => resolve(undefined);
        }),
    );
    render(
      <AppLockScreen identita={{ nickname: 'alice', tacitusId: ALICE_ID }} />,
    );

    // Then: presenta un heading h1 accessibile
    expect(
      screen.getByRole('heading', { level: 1, name: 'Sblocca Tacitus' }),
    ).toBeDefined();

    // When: digita il passcode e invia il form due volte rapidamente
    const input = screen.getByLabelText('Passcode');
    const form = input.closest('form')!;
    fireEvent.change(input, { target: { value: '123456' } });
    fireEvent.submit(form);
    fireEvent.submit(form);

    // Then: sblocca è invocato una sola volta mentre è in corso
    await waitFor(() => expect(sbloccaMock).toHaveBeenCalledTimes(1));
    expect(
      (screen.getByRole('button', { name: 'Sblocco…' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    await act(async () => {
      resolveUnlock();
      await Promise.resolve();
    });
  });
});

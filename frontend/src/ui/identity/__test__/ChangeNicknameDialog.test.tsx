import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  initSync,
  verifyNicknameUpdate,
} from '../../../generated/tacitus_protocol';
import {
  relayConnesso,
  relayDisconnesso,
} from '../../../application/store/eventi';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import { createTestStore } from '../../../application/store/store';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import {
  createIdentity,
  type BrowserIdentity,
  type LocalIdentity,
} from '../../../infrastructure/identity/identityProvider';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import ChangeNicknameDialog from '../ChangeNicknameDialog';

const { loadIdentityMock, saveIdentityMock } = vi.hoisted(() => ({
  loadIdentityMock: vi.fn<() => Promise<LocalIdentity | undefined>>(),
  saveIdentityMock: vi.fn<(identity: LocalIdentity) => Promise<void>>(
    async () => undefined,
  ),
}));

vi.mock('../../../infrastructure/persistence/localPersistence', async () => {
  const actual = await vi.importActual<
    typeof import('../../../infrastructure/persistence/localPersistence')
  >('../../../infrastructure/persistence/localPersistence');
  return {
    ...actual,
    enqueueStateSave: vi.fn(async () => undefined),
    loadIdentity: loadIdentityMock,
    saveIdentity: saveIdentityMock,
  };
});

const loadWasmBytes = (): Uint8Array => {
  const proc = (
    globalThis as {
      process?: {
        cwd: () => string;
        getBuiltinModule: (id: string) => {
          existsSync: (path: string) => boolean;
          readFileSync: (path: string) => Uint8Array;
        };
      };
    }
  ).process;
  if (!proc) throw new Error('Node process unavailable in test.');
  const fs = proc.getBuiltinModule('node:fs');
  const localPath = `${proc.cwd()}/src/generated/tacitus_protocol_bg.wasm`;
  const wasmPath = fs.existsSync(localPath)
    ? localPath
    : `${proc.cwd()}/frontend/src/generated/tacitus_protocol_bg.wasm`;
  return new Uint8Array(fs.readFileSync(wasmPath));
};

const makeRelayDouble = (
  aggiornaNickname: RelayCommands['aggiornaNickname'],
): RelayCommands => ({
  abbandonaGruppo: vi.fn(),
  aggiungiContatto: vi.fn(),
  aggiornaNickname,
  annullaIntento: vi.fn(),
  annullaInvitoGruppo: vi.fn(),
  annullaRichiestaContatto: vi.fn(),
  bloccaContatto: vi.fn(),
  disiscriviPush: vi.fn(),
  eliminaGruppo: vi.fn(),
  inviaHandshake: vi.fn(),
  inviaInvitoGruppo: vi.fn(),
  inviaMessaggio: vi.fn(),
  inviaMessaggioGruppo: vi.fn(),
  inviaPairwiseGruppo: vi.fn(),
  inviaRichiestaContatto: vi.fn(),
  iscriviPush: vi.fn(),
  rimuoviContatto: vi.fn(),
  rimuoviMembroGruppo: vi.fn(),
  rispondiInvitoGruppo: vi.fn(),
  rispondiRichiestaContatto: vi.fn(),
  sbloccaContatto: vi.fn(),
  sincronizzaRiconnessioni: vi.fn(),
  uniscitiAlGruppo: vi.fn(),
});

describe('ChangeNicknameDialog', () => {
  let aliceIdentity: BrowserIdentity;
  let activeRelay: RelayCommands | undefined;

  beforeAll(async () => {
    initSync({ module: loadWasmBytes() });
    aliceIdentity = (await createIdentity('alice')) as BrowserIdentity;
  });

  afterEach(() => {
    cleanup();
    if (activeRelay) {
      rimuoviRelay(activeRelay);
      activeRelay = undefined;
    }
    rimuoviIdentitaLocale();
    loadIdentityMock.mockReset();
    saveIdentityMock.mockReset();
  });

  it('precompila il nickname attuale, valida in locale e mostra errore inline se offline', async () => {
    // Given
    memorizzaIdentitaLocale(aliceIdentity);
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: aliceIdentity.nickname,
        tacitusId: aliceIdentity.tacitusId,
      }),
    );
    store.dispatch(relayDisconnesso());
    const onClose = vi.fn();

    render(
      <Provider store={store}>
        <ChangeNicknameDialog open onClose={onClose} />
      </Provider>,
    );

    const input = screen.getByLabelText('Nuovo nickname') as HTMLInputElement;
    const saveButton = screen.getByRole('button', {
      name: 'Salva',
    }) as HTMLButtonElement;
    expect(input.value).toBe('alice');
    expect(input.minLength).toBe(3);
    expect(input.maxLength).toBe(24);
    expect(input.pattern).toBe('[A-Za-z0-9_]+');
    expect(input.getAttribute('enterkeyhint')).toBe('done');
    expect(input.getAttribute('aria-invalid')).toBe('false');
    expect(saveButton.disabled).toBe(true);
    expect(
      screen.getByText(
        '3–24 caratteri (a–z, 0–9, _). I tuoi contatti e gruppi vedranno subito il nuovo nickname.',
      ),
    ).toBeDefined();

    // When: inserisce solo maiuscole o spazi equivalenti al nickname attuale -> Salva resta disabilitato
    fireEvent.change(input, { target: { value: ' ALICE ' } });
    expect(saveButton.disabled).toBe(true);

    // When: inserisce un nickname troppo corto e invia il form
    fireEvent.change(input, { target: { value: 'ab' } });
    expect(saveButton.disabled).toBe(false);
    saveButton.focus();
    fireEvent.click(saveButton);

    // Then: errore di validazione inline role="alert", aria-invalid, aria-describedby e focus riportato all'input
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(
      'Il nickname deve avere tra 3 e 24 caratteri.',
    );
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toContain(alert.id);
    expect(document.activeElement).toBe(input);

    // When: inserisce un nickname valido misto ma l'app è offline (preserva il valore digitato senza spostare il cursore)
    fireEvent.change(input, { target: { value: 'Alice_2' } });
    expect(input.value).toBe('Alice_2');
    expect(input.getAttribute('aria-invalid')).toBe('false');
    saveButton.focus();
    fireEvent.click(saveButton);

    // Then: errore offline inline, focus riportato all'input e dialog resta aperto
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'Connettiti alla rete per cambiare nickname e aggiornare i tuoi contatti.',
      ),
    );
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('firma, invia al relay, aggiorna stato/storage e chiude al successo o mostra errore se il relay rifiuta', async () => {
    // Given
    let stored: LocalIdentity = aliceIdentity;
    loadIdentityMock.mockImplementation(async () => stored);
    saveIdentityMock.mockImplementation(async next => {
      stored = next;
    });
    memorizzaIdentitaLocale(aliceIdentity);
    const aggiornaNickname = vi
      .fn<NonNullable<RelayCommands['aggiornaNickname']>>()
      .mockRejectedValueOnce(new Error('Richiesta non valida.'))
      .mockImplementationOnce(async (nick, updatedAt, sig) => {
        expect(
          verifyNicknameUpdate(
            aliceIdentity.tacitusId,
            nick,
            BigInt(updatedAt),
            aliceIdentity.publicKey,
            sig,
          ),
        ).toBe(nick);
        return { nickname: nick, updatedAt };
      });
    activeRelay = makeRelayDouble(aggiornaNickname);
    registraRelay(activeRelay);

    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: aliceIdentity.nickname,
        tacitusId: aliceIdentity.tacitusId,
      }),
    );
    store.dispatch(relayConnesso());
    const onClose = vi.fn();

    render(
      <Provider store={store}>
        <ChangeNicknameDialog open onClose={onClose} />
      </Provider>,
    );

    // When: primo invio rifiutato dal relay
    const input = screen.getByLabelText('Nuovo nickname') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Alice_Nuova' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salva' }));

    // Then: mostra errore inline dal relay e non chiude
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'Richiesta non valida.',
      ),
    );
    expect(onClose).not.toHaveBeenCalled();

    // When: secondo invio riuscito
    fireEvent.click(screen.getByRole('button', { name: 'Salva' }));

    // Then: firma verificabile, Redux + storage aggiornati, toast e chiusura
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(store.getState().identitaLocale).toMatchObject({
      stato: 'pronta',
      identita: {
        nickname: 'alice_nuova',
        tacitusId: aliceIdentity.tacitusId,
      },
    });
    expect(stored.nickname).toBe('alice_nuova');
    expect(stored.identityNickname).toBe('alice');
    expect(store.getState().feedback.avviso).toBe('Nickname aggiornato.');
  });

  it('annulla la modifica e ripristina il campo alla riapertura', () => {
    // Given
    memorizzaIdentitaLocale(aliceIdentity);
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: 'alice',
        tacitusId: aliceIdentity.tacitusId,
      }),
    );
    const onClose = vi.fn();
    const { rerender } = render(
      <Provider store={store}>
        <ChangeNicknameDialog open onClose={onClose} />
      </Provider>,
    );

    // When
    fireEvent.change(screen.getByLabelText('Nuovo nickname'), {
      target: { value: 'bozza_nick' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));

    // Then
    expect(onClose).toHaveBeenCalledTimes(1);

    // When: riapre la modale
    rerender(
      <Provider store={store}>
        <ChangeNicknameDialog open={false} onClose={onClose} />
      </Provider>,
    );
    rerender(
      <Provider store={store}>
        <ChangeNicknameDialog open onClose={onClose} />
      </Provider>,
    );

    // Then: campo ripristinato al nickname corrente
    expect(
      (screen.getByLabelText('Nuovo nickname') as HTMLInputElement).value,
    ).toBe('alice');
  });

  it('blocca la chiusura tramite pulsante header o Escape mentre il salvataggio è in corso', async () => {
    // Given
    memorizzaIdentitaLocale(aliceIdentity);
    let resolveUpdate:
      ((value: { nickname: string; updatedAt: number }) => void) | undefined;
    const aggiornaNickname = vi.fn(
      () =>
        new Promise<{ nickname: string; updatedAt: number }>(resolve => {
          resolveUpdate = resolve;
        }),
    );
    activeRelay = makeRelayDouble(aggiornaNickname);
    registraRelay(activeRelay);

    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: aliceIdentity.nickname,
        tacitusId: aliceIdentity.tacitusId,
      }),
    );
    store.dispatch(relayConnesso());
    const onClose = vi.fn();

    render(
      <Provider store={store}>
        <ChangeNicknameDialog open onClose={onClose} />
      </Provider>,
    );

    // When: avvia il salvataggio (busy = true) e prova a chiudere
    const input = screen.getByLabelText('Nuovo nickname') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'alice_busy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salva' }));

    // Then: pulsante Chiudi disabilitato e Escape non chiude la modale
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Chiudi' }) as HTMLButtonElement)
          .disabled,
      ).toBe(true),
    );
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    // Cleanup: completa la promise pendente
    resolveUpdate?.({ nickname: 'alice_busy', updatedAt: Date.now() });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});

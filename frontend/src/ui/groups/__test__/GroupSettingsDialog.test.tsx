import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { Provider } from 'react-redux';
import { contattoAssociato } from '../../../application/store/eventi';
import { createTestStore } from '../../../application/store/store';
import type { GroupId, Gruppo } from '../../../domain/gruppi';
import { parseTacitusId, type TacitusId } from '../../../domain/tacitusId';
import GroupSettingsDialog from '../GroupSettingsDialog';

const {
  annullaInvito,
  eliminaCronologiaLocale,
  eliminaGruppo,
  esciDalGruppo,
  invitaContatto,
  rimuoviMembro,
} = vi.hoisted(() => ({
  annullaInvito: vi.fn(),
  eliminaCronologiaLocale: vi.fn(),
  eliminaGruppo: vi.fn(),
  esciDalGruppo: vi.fn(),
  invitaContatto: vi.fn(),
  rimuoviMembro: vi.fn(),
}));

vi.mock('../../../application/hooks/useGruppi', () => ({
  useGruppi: () => ({
    annullaInvito,
    eliminaCronologiaLocale,
    eliminaGruppo,
    esciDalGruppo,
    invitaContatto,
    rimuoviMembro,
  }),
}));

const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
const daveId = parseTacitusId('4J4FZ-8R397-2RM8G-S59W2-S160ME');
const erinId = parseTacitusId('5K5G0-9S4A8-3SN9H-T6AX3-T271NF');
const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;

const baseGroup = (overrides?: Partial<Gruppo>): Gruppo => ({
  groupId,
  nome: 'Olivetti',
  creatoreId: aliceId,
  stato: 'attivo',
  epocaCorrente: 1,
  certificatoMembro: {
    creatoreNickname: 'alice',
    creatorePublicKey: 'pk-alice',
    epoca: 1,
    firma: 'sig-self',
  },
  membri: {
    [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
  },
  invitatiInAttesa: {},
  revoche: {},
  messaggi: [],
  bozza: '',
  nonLetti: 0,
  ...overrides,
});

const renderDialog = (options: {
  group: Gruppo;
  presences?: Record<TacitusId, boolean>;
  isCreator: boolean;
  contacts?: Array<{ tacitusId: TacitusId; nickname: string }>;
}) => {
  const store = createTestStore();
  options.contacts?.forEach(contact => {
    store.dispatch(
      contattoAssociato({
        tacitusId: contact.tacitusId,
        nickname: contact.nickname,
        online: true,
      }),
    );
  });

  const Harness = () => {
    const [open, setOpen] = useState(false);
    const openDialog = () => setOpen(true);
    return (
      <Provider store={store}>
        <GroupSettingsDialog
          group={options.group}
          presences={options.presences ?? {}}
          isCreator={options.isCreator}
          open={open}
          onOpenChange={setOpen}
          trigger={
            <button type="button" onClick={openDialog}>
              Impostazioni del Gruppo
            </button>
          }
        />
      </Provider>
    );
  };

  render(<Harness />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Impostazioni del Gruppo' }),
  );
  return { store };
};

describe('GroupSettingsDialog', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('mostra al Creatore solo gli invitati in attesa quando non ci sono ancora altri Membri aggiunti', () => {
    // Given
    const group = baseGroup({
      invitatiInAttesa: {
        [bobId]: {
          tacitusId: bobId,
          nickname: 'bob',
          epoca: 1,
          firma: 'sig-bob',
        },
      },
    });

    // When
    renderDialog({
      group,
      presences: { [aliceId]: true },
      isCreator: true,
      contacts: [{ tacitusId: bobId, nickname: 'bob' }],
    });

    // Then: nessun tab Aggiunti vuoto
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tab', { name: /Aggiunti/ })).toBeNull();
    expect(screen.getByText('bob')).toBeDefined();

    // When: annulla invito
    fireEvent.click(
      screen.getByRole('button', { name: 'Annulla invito per bob' }),
    );

    // Then
    expect(annullaInvito).toHaveBeenCalledWith(groupId, bobId);
  });

  it('mostra entrambi i tab Aggiunti e In attesa quando ci sono Membri aggiunti, incluso 0 contatti in attesa', () => {
    // Given
    const group = baseGroup({
      membri: {
        [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
        [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
      },
      invitatiInAttesa: {},
    });

    // When
    renderDialog({
      group,
      presences: { [aliceId]: true, [bobId]: true },
      isCreator: true,
    });

    // Then
    const addedTab = screen.getByRole('tab', { name: 'Aggiunti (1)' });
    const pendingTab = screen.getByRole('tab', { name: 'In attesa (0)' });
    expect(screen.getByRole('tablist')).toBeDefined();
    expect(addedTab.getAttribute('aria-selected')).toBe('true');
    expect(pendingTab.getAttribute('aria-selected')).toBe('false');
    expect(screen.getByText('bob')).toBeDefined();
    expect(screen.getByText('Online')).toBeDefined();

    // When: seleziona il tab In attesa
    fireEvent.click(pendingTab);

    // Then
    expect(pendingTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('0 contatti in attesa')).toBeDefined();
  });

  it('sposta sia aria-selected sia il focus DOM tra i tab con ArrowRight, ArrowLeft, Home ed End e rende raggiungibile il tabpanel', () => {
    // Given
    const group = baseGroup({
      membri: {
        [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
        [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
      },
      invitatiInAttesa: {},
    });
    renderDialog({
      group,
      presences: { [aliceId]: true, [bobId]: true },
      isCreator: true,
    });
    const addedTab = screen.getByRole('tab', { name: 'Aggiunti (1)' });
    const pendingTab = screen.getByRole('tab', { name: 'In attesa (0)' });

    // When: ArrowRight dal tab Aggiunti
    addedTab.focus();
    fireEvent.keyDown(addedTab, { key: 'ArrowRight' });

    // Then
    expect(pendingTab.getAttribute('aria-selected')).toBe('true');
    expect(addedTab.getAttribute('aria-selected')).toBe('false');
    expect(document.activeElement).toBe(pendingTab);
    expect(screen.getByRole('tabpanel').getAttribute('tabindex')).toBe('0');
    expect(screen.getByText('0 contatti in attesa')).toBeDefined();

    // When: ArrowLeft dal tab In attesa
    fireEvent.keyDown(pendingTab, { key: 'ArrowLeft' });

    // Then
    expect(addedTab.getAttribute('aria-selected')).toBe('true');
    expect(pendingTab.getAttribute('aria-selected')).toBe('false');
    expect(document.activeElement).toBe(addedTab);
    expect(screen.getByRole('tabpanel').getAttribute('tabindex')).toBe('0');

    // When: End e Home
    fireEvent.keyDown(addedTab, { key: 'End' });
    expect(pendingTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(pendingTab);

    fireEvent.keyDown(pendingTab, { key: 'Home' });
    expect(addedTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(addedTab);
  });

  it('consente al Creatore di invitare Contatti (inclusi i rimossi), rimuovere Membri ed eliminare il Gruppo con conferma', async () => {
    // Given
    invitaContatto.mockResolvedValue(undefined);
    rimuoviMembro.mockResolvedValue(undefined);
    eliminaGruppo.mockResolvedValue(undefined);
    const group = baseGroup({
      epocaCorrente: 2,
      membri: {
        [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
        [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
      },
      invitatiInAttesa: {
        [erinId]: {
          tacitusId: erinId,
          nickname: 'erin',
          epoca: 1,
          firma: 'sig-erin',
        },
      },
      revoche: {
        [carolId]: { targetId: carolId, epoca: 2, firma: 'rev-carol' },
      },
    });

    // When
    renderDialog({
      group,
      presences: { [aliceId]: true, [bobId]: false },
      isCreator: true,
      contacts: [
        { tacitusId: bobId, nickname: 'bob' },
        { tacitusId: carolId, nickname: 'carol' },
        { tacitusId: daveId, nickname: 'dave' },
        { tacitusId: erinId, nickname: 'erin' },
      ],
    });

    // Then: in Invita Contatto ci sono carol (rimossa in passato) e dave, non bob né erin
    expect(screen.getByRole('button', { name: 'Invita carol' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Invita dave' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Invita bob' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Invita erin' })).toBeNull();

    // When: re-invita carol
    fireEvent.click(screen.getByRole('button', { name: 'Invita carol' }));
    await waitFor(() =>
      expect(invitaContatto).toHaveBeenCalledWith(groupId, carolId),
    );

    // When: rimozione membro richiede conferma
    fireEvent.click(screen.getByRole('button', { name: 'Rimuovi bob' }));
    fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
    expect(rimuoviMembro).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Rimuovi bob' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rimuovi dal Gruppo' }));
    await waitFor(() =>
      expect(rimuoviMembro).toHaveBeenCalledWith(groupId, bobId),
    );

    // When: Elimina Gruppo richiede conferma con avviso scioglimento globale e locale
    fireEvent.click(screen.getByRole('button', { name: 'Elimina Gruppo' }));
    expect(screen.getByRole('alertdialog').textContent).toContain('sciolto');
    expect(screen.getByRole('alertdialog').textContent).toContain(
      'cronologia locale',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Elimina definitivamente' }),
    );
    await waitFor(() => expect(eliminaGruppo).toHaveBeenCalledWith(groupId));
  });

  it('nasconde al Membro non Creatore inviti in attesa e controlli di gestione, offrendo Esci dal Gruppo', () => {
    // Given
    const group = baseGroup({
      membri: {
        [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
        [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
      },
      invitatiInAttesa: {
        [carolId]: {
          tacitusId: carolId,
          nickname: 'carol',
          epoca: 1,
          firma: 'sig-carol',
        },
      },
    });

    // When
    renderDialog({
      group,
      presences: { [aliceId]: false, [bobId]: true },
      isCreator: false,
      contacts: [{ tacitusId: daveId, nickname: 'dave' }],
    });

    // Then: nessun tab In attesa, nessun invitato, nessun controllo Creatore
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByText(/In attesa/)).toBeNull();
    expect(screen.queryByText('carol')).toBeNull();
    expect(screen.queryByText('Invita Contatto')).toBeNull();
    expect(screen.queryByRole('button', { name: /Rimuovi/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Elimina Gruppo' })).toBeNull();

    expect(screen.getByText('alice')).toBeDefined();
    expect(screen.getByText('Creatore')).toBeDefined();
    expect(screen.getByText('Offline')).toBeDefined();
    expect(screen.getByText('bob')).toBeDefined();
    expect(screen.getByText('Online')).toBeDefined();

    // When: conferma uscita dal Gruppo
    fireEvent.click(screen.getByRole('button', { name: 'Esci dal Gruppo' }));
    const confirmButtons = screen.getAllByRole('button', {
      name: 'Esci dal Gruppo',
    });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    // Then
    expect(esciDalGruppo).toHaveBeenCalledWith(groupId);
  });

  it('offre al Membro non Creatore Elimina cronologia locale quando il Gruppo è rimosso o eliminato', () => {
    // Given
    const group = baseGroup({
      stato: 'rimosso',
      membri: {
        [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
        [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
      },
    });

    // When
    renderDialog({
      group,
      presences: {},
      isCreator: false,
    });

    // Then
    expect(
      screen.queryByRole('button', { name: 'Esci dal Gruppo' }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Elimina cronologia locale' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Elimina definitivamente' }),
    );
    expect(eliminaCronologiaLocale).toHaveBeenCalledWith(groupId);
  });
});

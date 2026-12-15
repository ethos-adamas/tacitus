import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_GROUP_PENDING_INVITES } from '../../../domain/gruppi';
import type { Contatto } from '../../../domain/relazioni';
import { parseTacitusId } from '../../../domain/tacitusId';
import AddGroupMembersDialog from '../AddGroupMembersDialog';

const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
const daveId = parseTacitusId('4J4FZ-8R397-2RM8G-S59W2-S160ME');

const makeContact = (
  tacitusId: ReturnType<typeof parseTacitusId>,
  nickname: string,
  nicknameLocale?: string,
): Contatto => ({
  tacitusId,
  nickname,
  ...(nicknameLocale ? { nicknameLocale } : {}),
});

describe('AddGroupMembersDialog', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('non monta alcun dialog quando open è falso', () => {
    // Given & When
    render(
      <AddGroupMembersDialog
        open={false}
        onOpenChange={vi.fn()}
        eligibleContacts={[makeContact(bobId, 'bob')]}
        pendingInvitesCount={0}
        onInvite={vi.fn()}
      />,
    );

    // Then
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('consente di selezionare più contatti (mostrando anche il nickname originale), li invita tutti e chiude al successo', async () => {
    // Given
    const onOpenChange = vi.fn();
    const onInvite = vi.fn().mockResolvedValue(undefined);
    const eligibleContacts = [
      makeContact(bobId, 'bob', 'Roberto Casa'),
      makeContact(carolId, 'carol'),
      makeContact(daveId, 'dave'),
    ];

    render(
      <AddGroupMembersDialog
        open={true}
        onOpenChange={onOpenChange}
        eligibleContacts={eligibleContacts}
        pendingInvitesCount={0}
        onInvite={onInvite}
      />,
    );

    // Then: dialog high-priority con pulsante Invita selezionati disabilitato finché la selezione è vuota
    const dialog = screen.getByRole('dialog', { name: 'Aggiungi membri' });
    expect(dialog.className).toContain('modal-priority-top');
    expect(
      screen.getByText(
        'Seleziona uno o più contatti dalla rubrica da invitare nel gruppo.',
      ),
    ).toBeDefined();
    expect(
      document.querySelector('fieldset.group-member-picker'),
    ).not.toBeNull();
    const initialSubmit = screen.getByRole('button', {
      name: 'Invita selezionati',
    }) as HTMLButtonElement;
    expect(initialSubmit.disabled).toBe(true);

    // When: seleziona Roberto Casa (originale: bob) e dave
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Roberto Casa (originale: bob)' }),
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'dave' }));

    // Then: il pulsante mostra il conteggio e diventa attivo
    const submitButton = screen.getByRole('button', {
      name: 'Invita (2)',
    }) as HTMLButtonElement;
    expect(submitButton.disabled).toBe(false);

    // When: invia il form
    fireEvent.click(submitButton);

    // Then: invita entrambi in sequenza e chiude la modale
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onInvite).toHaveBeenCalledTimes(2);
    expect(onInvite).toHaveBeenNthCalledWith(1, bobId);
    expect(onInvite).toHaveBeenNthCalledWith(2, daveId);
  });

  it('rispetta la capienza residua degli inviti in attesa disabilitando le caselle non selezionate', () => {
    // Given: rimane solo 1 slot libero prima di MAX_GROUP_PENDING_INVITES
    const eligibleContacts = [
      makeContact(bobId, 'bob'),
      makeContact(carolId, 'carol'),
      makeContact(daveId, 'dave'),
    ];

    render(
      <AddGroupMembersDialog
        open={true}
        onOpenChange={vi.fn()}
        eligibleContacts={eligibleContacts}
        pendingInvitesCount={MAX_GROUP_PENDING_INVITES - 1}
        onInvite={vi.fn()}
      />,
    );

    const bobCheckbox = screen.getByRole('checkbox', {
      name: 'bob',
    }) as HTMLButtonElement;
    const carolCheckbox = screen.getByRole('checkbox', {
      name: 'carol',
    }) as HTMLButtonElement;
    const daveCheckbox = screen.getByRole('checkbox', {
      name: 'dave',
    }) as HTMLButtonElement;

    // When: seleziona bob raggiungendo la capienza residua
    fireEvent.click(bobCheckbox);

    // Then: carol e dave risultano disabilitati mentre bob resta deselezionabile
    expect(bobCheckbox.getAttribute('aria-checked')).toBe('true');
    expect(bobCheckbox.disabled).toBe(false);
    expect(carolCheckbox.disabled).toBe(true);
    expect(daveCheckbox.disabled).toBe(true);

    // When: deseleziona bob
    fireEvent.click(bobCheckbox);

    // Then: le altre caselle tornano selezionabili
    expect(carolCheckbox.disabled).toBe(false);
    expect(daveCheckbox.disabled).toBe(false);
  });

  it('mantiene selezionati solo i contatti falliti e mostra l’errore inline senza chiudere se un invito fallisce', async () => {
    // Given: bob riesce, carol fallisce, dave riesce
    const onOpenChange = vi.fn();
    const onInvite = vi.fn().mockImplementation(async (targetId: string) => {
      if (targetId === carolId) {
        throw new Error('Contatto non raggiungibile.');
      }
    });
    const eligibleContacts = [
      makeContact(bobId, 'bob'),
      makeContact(carolId, 'carol'),
      makeContact(daveId, 'dave'),
    ];

    render(
      <AddGroupMembersDialog
        open={true}
        onOpenChange={onOpenChange}
        eligibleContacts={eligibleContacts}
        pendingInvitesCount={0}
        onInvite={onInvite}
      />,
    );

    // When: seleziona tutti e 3 e conferma
    fireEvent.click(screen.getByRole('checkbox', { name: 'bob' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'carol' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'dave' }));
    fireEvent.click(screen.getByRole('button', { name: 'Invita (3)' }));

    // Then: mostra errore inline, resta aperto, e mantiene selezionata solo carol
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByRole('alert').textContent).toBe(
      'Contatto non raggiungibile.',
    );
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(
      screen
        .getByRole('checkbox', { name: 'bob' })
        .getAttribute('aria-checked'),
    ).toBe('false');
    expect(
      screen
        .getByRole('checkbox', { name: 'carol' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      screen
        .getByRole('checkbox', { name: 'dave' })
        .getAttribute('aria-checked'),
    ).toBe('false');
    expect(screen.getByRole('button', { name: 'Invita (1)' })).toBeDefined();

    // When: annulla
    fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));

    // Then: richiama onOpenChange(false)
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('tratta onInvite che risolve a false come fallimento, mantenendo selezionati i soli contatti falliti e mostrando l’errore inline senza chiudere', async () => {
    // Given: bob -> true, carol -> false, dave -> true (flusso reale di useAzioniGruppi().invitaContatto)
    const onOpenChange = vi.fn();
    const onInvite = vi.fn().mockImplementation(async (targetId: string) => {
      return targetId !== carolId;
    });
    const eligibleContacts = [
      makeContact(bobId, 'bob'),
      makeContact(carolId, 'carol'),
      makeContact(daveId, 'dave'),
    ];

    render(
      <AddGroupMembersDialog
        open={true}
        onOpenChange={onOpenChange}
        eligibleContacts={eligibleContacts}
        pendingInvitesCount={0}
        onInvite={onInvite}
      />,
    );

    // When: seleziona tutti e 3 e conferma
    fireEvent.click(screen.getByRole('checkbox', { name: 'bob' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'carol' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'dave' }));
    fireEvent.click(screen.getByRole('button', { name: 'Invita (3)' }));

    // Then: non chiude, mostra alert inline e lascia selezionata solo carol
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(
      screen
        .getByRole('checkbox', { name: 'bob' })
        .getAttribute('aria-checked'),
    ).toBe('false');
    expect(
      screen
        .getByRole('checkbox', { name: 'carol' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      screen
        .getByRole('checkbox', { name: 'dave' })
        .getAttribute('aria-checked'),
    ).toBe('false');
    expect(screen.getByRole('button', { name: 'Invita (1)' })).toBeDefined();
  });

  it('ridimensiona la selezione e disabilita l’invio se pendingInvitesCount cresce mentre la modale è aperta', async () => {
    // Given: 2 slot disponibili inizialmente e 2 contatti selezionati
    const onOpenChange = vi.fn();
    const onInvite = vi.fn().mockResolvedValue(true);
    const eligibleContacts = [
      makeContact(bobId, 'bob'),
      makeContact(carolId, 'carol'),
      makeContact(daveId, 'dave'),
    ];

    const { rerender } = render(
      <AddGroupMembersDialog
        open={true}
        onOpenChange={onOpenChange}
        eligibleContacts={eligibleContacts}
        pendingInvitesCount={MAX_GROUP_PENDING_INVITES - 2}
        onInvite={onInvite}
      />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'bob' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'carol' }));
    expect(screen.getByRole('button', { name: 'Invita (2)' })).toBeDefined();

    // When: pendingInvitesCount sale lasciando 1 solo slot
    rerender(
      <AddGroupMembersDialog
        open={true}
        onOpenChange={onOpenChange}
        eligibleContacts={eligibleContacts}
        pendingInvitesCount={MAX_GROUP_PENDING_INVITES - 1}
        onInvite={onInvite}
      />,
    );

    // Then: la selezione si riduce a 1 slot coerente e il pulsante mostra Invita (1)
    expect(screen.getByRole('button', { name: 'Invita (1)' })).toBeDefined();
    expect(
      screen
        .getByRole('checkbox', { name: 'bob' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      screen
        .getByRole('checkbox', { name: 'carol' })
        .getAttribute('aria-checked'),
    ).toBe('false');
    expect(
      (screen.getByRole('checkbox', { name: 'carol' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    // When: pendingInvitesCount raggiunge MAX_GROUP_PENDING_INVITES (0 slot rimasti)
    rerender(
      <AddGroupMembersDialog
        open={true}
        onOpenChange={onOpenChange}
        eligibleContacts={eligibleContacts}
        pendingInvitesCount={MAX_GROUP_PENDING_INVITES}
        onInvite={onInvite}
      />,
    );

    // Then: il pulsante di invio è disabilitato e non può inviare inviti
    const submitWhenFull = screen.getByRole('button', {
      name: 'Invita selezionati',
    }) as HTMLButtonElement;
    expect(submitWhenFull.disabled).toBe(true);
    fireEvent.click(submitWhenFull);
    expect(onInvite).not.toHaveBeenCalled();
  });
});

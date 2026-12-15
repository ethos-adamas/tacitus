import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { Provider } from 'react-redux';
import { contattoAssociato } from '../../../application/store/eventi';
import { contattoNicknameLocaleImpostato } from '../../../application/store/relazioniSlice';
import { createTestStore } from '../../../application/store/store';
import { chiaveChatGruppo } from '../../../domain/elencoChat';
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
  useAzioniGruppi: () => ({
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
const frankId = parseTacitusId('6N7J2-BV6CA-5VQ1K-W8CY5-W493QH');
const graceId = parseTacitusId('7P8K3-CW7DB-6WR2M-X9DZ6-X5A4RJ');
const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;

const readOverlaysCss = async (): Promise<string> => {
  const fsSpecifier = 'node:fs';
  const pathSpecifier = 'node:path';
  const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
    existsSync: (filePath: string) => boolean;
    readFileSync: (filePath: string, encoding: 'utf8') => string;
  };
  const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
    resolve: (...segments: string[]) => string;
  };
  const cwd = (
    globalThis as unknown as { process: { cwd: () => string } }
  ).process.cwd();
  const candidates = [
    path.resolve(cwd, 'src/styles/overlays.css'),
    path.resolve(cwd, 'frontend/src/styles/overlays.css'),
  ];
  const filePath = candidates.find(candidate => fs.existsSync(candidate));
  if (!filePath) {
    throw new Error(`Could not locate src/styles/overlays.css from ${cwd}`);
  }
  return fs.readFileSync(filePath, 'utf8');
};

const extractCssRule = (css: string, selectorPattern: RegExp): string => {
  const match = css.match(selectorPattern);
  expect(match, `Regola CSS attesa per ${selectorPattern}`).not.toBeNull();
  return match?.[1] ?? '';
};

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
  contacts?: Array<{
    tacitusId: TacitusId;
    nickname: string;
    nicknameLocale?: string;
  }>;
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
    if (contact.nicknameLocale) {
      store.dispatch(
        contattoNicknameLocaleImpostato({
          tacitusId: contact.tacitusId,
          nicknameLocale: contact.nicknameLocale,
        }),
      );
    }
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
              Impostazioni del gruppo
            </button>
          }
        />
      </Provider>
    );
  };

  render(<Harness />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Impostazioni del gruppo' }),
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

  it('mostra entrambi i tab Aggiunti e In attesa quando ci sono membri aggiunti, incluso Nessun invito in attesa', () => {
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
    expect(screen.getByText('Nessun invito in attesa')).toBeDefined();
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
    expect(screen.getByText('Nessun invito in attesa')).toBeDefined();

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
    fireEvent.click(screen.getByRole('button', { name: 'Rimuovi dal gruppo' }));
    await waitFor(() =>
      expect(rimuoviMembro).toHaveBeenCalledWith(groupId, bobId),
    );

    // When: Elimina gruppo richiede conferma con avviso eliminazione per tutti e cronologia
    fireEvent.click(screen.getByRole('button', { name: 'Elimina gruppo' }));
    expect(screen.getByRole('alertdialog').textContent).toContain(
      'eliminato per tutti',
    );
    expect(screen.getByRole('alertdialog').textContent).toContain('cronologia');
    fireEvent.click(
      screen.getByRole('button', { name: 'Elimina definitivamente' }),
    );
    await waitFor(() => expect(eliminaGruppo).toHaveBeenCalledWith(groupId));
  });

  it('nasconde al membro non creatore inviti in attesa e controlli di gestione, offrendo Esci dal gruppo', () => {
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
    expect(screen.queryByText('Invita contatto')).toBeNull();
    expect(screen.queryByRole('button', { name: /Rimuovi/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Elimina gruppo' })).toBeNull();

    expect(screen.getByText('alice')).toBeDefined();
    expect(screen.getByText('Creatore')).toBeDefined();
    expect(screen.getByText('Offline')).toBeDefined();
    expect(screen.getByText('bob')).toBeDefined();
    expect(screen.getByText('Online')).toBeDefined();

    // When: conferma uscita dal gruppo
    fireEvent.click(screen.getByRole('button', { name: 'Esci dal gruppo' }));
    const confirmButtons = screen.getAllByRole('button', {
      name: 'Esci dal gruppo',
    });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    // Then
    expect(esciDalGruppo).toHaveBeenCalledWith(groupId);
  });

  it('offre al membro non creatore Elimina cronologia quando il gruppo è rimosso o eliminato', () => {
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
      screen.queryByRole('button', { name: 'Esci dal gruppo' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Elimina cronologia' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Elimina definitivamente' }),
    );
    expect(eliminaCronologiaLocale).toHaveBeenCalledWith(groupId);
  });

  it('mostra il nickname locale con icona di rinomina e originale per membri, inviti in attesa e contatti invitabili', () => {
    // Given: gruppo con membro bob, invito in attesa erin, e contatti invitabili dave (rinominato) e carol (non rinominato)
    const group = baseGroup({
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
    });

    // When: il creatore apre le impostazioni del gruppo
    renderDialog({
      group,
      presences: { [aliceId]: true, [bobId]: true },
      isCreator: true,
      contacts: [
        { tacitusId: bobId, nickname: 'bob', nicknameLocale: 'Roberto Casa' },
        { tacitusId: erinId, nickname: 'erin', nicknameLocale: 'Erika Lavoro' },
        {
          tacitusId: daveId,
          nickname: 'dave',
          nicknameLocale: 'Davide Studio',
        },
        { tacitusId: carolId, nickname: 'carol' },
      ],
    });

    // Then: il membro aggiunto mostra nome locale, icona e "originale: bob", con aria-label e conferma aggiornati
    const bobRow = screen
      .getByText('Roberto Casa')
      .closest('.group-member-row') as HTMLElement;
    expect(bobRow.querySelector('.contact-renamed-icon')).not.toBeNull();
    expect(within(bobRow).getByText('originale: bob').className).toContain(
      'group-member-original',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Rimuovi Roberto Casa' }),
    );
    expect(
      screen.getByText('Rimuovere Roberto Casa dal gruppo?'),
    ).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));

    // Then: il contatto invitabile rinominato mostra nome locale, icona e originale; quello non rinominato no
    const daveRow = screen
      .getByText('Davide Studio')
      .closest('.group-member-row') as HTMLElement;
    expect(daveRow.querySelector('.contact-renamed-icon')).not.toBeNull();
    expect(within(daveRow).getByText('originale: dave').className).toContain(
      'group-member-original',
    );
    expect(
      screen.getByRole('button', { name: 'Invita Davide Studio' }),
    ).toBeDefined();

    const carolRow = screen
      .getByText('carol')
      .closest('.group-member-row') as HTMLElement;
    expect(carolRow.querySelector('.contact-renamed-icon')).toBeNull();
    expect(carolRow.querySelector('.group-member-original')).toBeNull();
    expect(screen.getByRole('button', { name: 'Invita carol' })).toBeDefined();

    // When: passa al tab In attesa
    fireEvent.click(screen.getByRole('tab', { name: 'In attesa (1)' }));

    // Then: l'invito in attesa mostra nome locale, icona, originale e pulsante con aria-label aggiornato
    const erinRow = screen
      .getByText('Erika Lavoro')
      .closest('.group-member-row') as HTMLElement;
    expect(erinRow.querySelector('.contact-renamed-icon')).not.toBeNull();
    expect(within(erinRow).getByText('originale: erin').className).toContain(
      'group-member-original',
    );
    expect(
      screen.getByRole('button', { name: 'Annulla invito per Erika Lavoro' }),
    ).toBeDefined();

    // When: un membro non creatore apre la vista in sola lettura con creatore rinominato localmente
    cleanup();
    renderDialog({
      group,
      presences: { [aliceId]: true, [bobId]: true },
      isCreator: false,
      contacts: [
        { tacitusId: aliceId, nickname: 'alice', nicknameLocale: 'Alice Capo' },
      ],
    });

    // Then: la riga readonly del creatore mostra nome locale, icona, badge Creatore e originale
    const aliceRow = screen
      .getByText('Alice Capo')
      .closest('.group-member-row') as HTMLElement;
    expect(aliceRow.querySelector('.contact-renamed-icon')).not.toBeNull();
    expect(within(aliceRow).getByText('Creatore')).toBeDefined();
    expect(within(aliceRow).getByText('originale: alice').className).toContain(
      'group-member-original',
    );
  });

  it('impedisce la compressione e sovrapposizione verticale delle righe membro a 3 linee quando la lista supera max-height', async () => {
    // Given: un gruppo con 6 membri rinominati localmente (3 righe per ciascuno: nome + originale + stato)
    const overlaysCss = await readOverlaysCss();
    const renamedMembers = [
      { id: bobId, nickname: 'phat_nikker', locale: 'nicholas', online: true },
      { id: carolId, nickname: 'kryz_dev', locale: 'kristyan', online: true },
      { id: daveId, nickname: 'tobia_99', locale: 'tobia', online: false },
      {
        id: erinId,
        nickname: 'gazz_andre',
        locale: 'andrea gazz',
        online: true,
      },
      { id: frankId, nickname: 'erica_m', locale: 'erica', online: false },
      { id: graceId, nickname: 'marco_r', locale: 'marco rossi', online: true },
    ];
    const group = baseGroup({
      membri: {
        [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
        ...Object.fromEntries(
          renamedMembers.map(member => [
            member.id,
            { tacitusId: member.id, nickname: member.nickname, epoca: 1 },
          ]),
        ),
      },
    });
    const presences: Record<TacitusId, boolean> = {
      [aliceId]: true,
      ...Object.fromEntries(
        renamedMembers.map(member => [member.id, member.online]),
      ),
    };

    // When: il creatore apre le impostazioni del gruppo e si ispezionano le regole CSS delle liste scorrevoli
    renderDialog({
      group,
      presences,
      isCreator: true,
      contacts: renamedMembers.map(member => ({
        tacitusId: member.id,
        nickname: member.nickname,
        nicknameLocale: member.locale,
      })),
    });

    const memberList = screen.getByRole('tabpanel');
    const memberRows = memberList.querySelectorAll('.group-member-row');
    const memberListRule = extractCssRule(
      overlaysCss,
      /\.group-member-list\s*\{([^}]+)\}/,
    );
    const memberRowRule = extractCssRule(
      overlaysCss,
      /\n\.group-member-row\s*\{([^}]+)\}/,
    );
    const memberRowButtonRule = extractCssRule(
      overlaysCss,
      /\.group-member-row\s*>\s*\.ui-button\s*\{([^}]+)\}/,
    );
    const memberPickerRule = extractCssRule(
      overlaysCss,
      /\.group-member-picker\s*\{([^}]+)\}/,
    );
    const memberPickerCheckboxRule = extractCssRule(
      overlaysCss,
      /\.group-member-picker\s*>\s*\.checkbox-field\s*\{([^}]+)\}/,
    );

    // Then: tutte e 6 le righe mostrano le 3 linee complete (nome, originale, stato) dentro .group-member-list
    expect(memberList.className).toContain('group-member-list');
    expect(memberRows).toHaveLength(6);
    memberRows.forEach(row => {
      expect(row.querySelector('.group-member-name strong')).not.toBeNull();
      expect(row.querySelector('.group-member-original')).not.toBeNull();
      expect(row.querySelector('.contact-state')).not.toBeNull();
    });

    // Then: .group-member-list e .group-member-picker usano flex-column scorrevole (mai display: grid con righe auto e min-height: 44px)
    expect(memberListRule).toMatch(/display:\s*flex\s*;/);
    expect(memberListRule).toMatch(/flex-direction:\s*column\s*;/);
    expect(memberListRule).not.toMatch(/display:\s*grid\s*;/);
    expect(memberListRule).toMatch(/overflow-y:\s*auto\s*;/);
    expect(memberListRule).toMatch(/min-width:\s*0\s*;/);

    expect(memberRowRule).toMatch(/flex-shrink:\s*0\s*;/);
    expect(memberRowRule).toMatch(/min-width:\s*0\s*;/);
    expect(memberRowRule).toMatch(/min-height:\s*44px\s*;/);
    expect(memberRowButtonRule).toMatch(/flex-shrink:\s*0\s*;/);

    expect(memberPickerRule).toMatch(/display:\s*flex\s*;/);
    expect(memberPickerRule).toMatch(/flex-direction:\s*column\s*;/);
    expect(memberPickerRule).not.toMatch(/display:\s*grid\s*;/);
    expect(memberPickerRule).toMatch(/overflow-y:\s*auto\s*;/);
    expect(memberPickerRule).toMatch(/min-width:\s*0\s*;/);
    expect(memberPickerCheckboxRule).toMatch(/flex-shrink:\s*0\s*;/);
  });

  it('permette di fissare e rimuovere dai fissati il gruppo tramite Fissa chat in alto', () => {
    // Given
    const group = baseGroup();
    const { store } = renderDialog({
      group,
      presences: { [aliceId]: true },
      isCreator: true,
    });
    const chatKey = chiaveChatGruppo(groupId);
    const checkbox = screen.getByRole('checkbox', {
      name: 'Fissa chat in alto',
    });
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
    expect(store.getState().chatFissate.ordine).toEqual([]);

    // When: attiva Fissa chat in alto
    fireEvent.click(checkbox);

    // Then: il gruppo è fissato in Redux
    expect(checkbox.getAttribute('aria-checked')).toBe('true');
    expect(store.getState().chatFissate.ordine).toEqual([chatKey]);

    // When: disattiva Fissa chat in alto
    fireEvent.click(checkbox);

    // Then: rimosso dai fissati
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
    expect(store.getState().chatFissate.ordine).toEqual([]);
  });
});

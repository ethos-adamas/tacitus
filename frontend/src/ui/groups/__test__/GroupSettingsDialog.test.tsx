import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { Provider } from 'react-redux';
import {
  contattoAssociato,
  contattoBloccato,
  intentoDiContattoCreato,
  relayConnesso,
  richiestaContattoRicevuta,
} from '../../../application/store/eventi';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import { contattoNicknameLocaleImpostato } from '../../../application/store/relazioniSlice';
import { createTestStore } from '../../../application/store/store';
import { chiaveChatGruppo } from '../../../domain/elencoChat';
import type { GroupId, Gruppo } from '../../../domain/gruppi';
import { parseTacitusId, type TacitusId } from '../../../domain/tacitusId';
import GroupSettingsDialog from '../GroupSettingsDialog';

const {
  accettaRichiesta,
  aggiornaRuolo,
  aggiornaMuteGruppo,
  annullaInvito,
  creaIntento,
  eliminaCronologiaLocale,
  eliminaGruppo,
  esciDalGruppo,
  invitaContatto,
  rimuoviMembro,
} = vi.hoisted(() => ({
  accettaRichiesta: vi.fn(),
  aggiornaRuolo: vi.fn(),
  aggiornaMuteGruppo: vi.fn(),
  annullaInvito: vi.fn(),
  creaIntento: vi.fn(),
  eliminaCronologiaLocale: vi.fn(),
  eliminaGruppo: vi.fn(),
  esciDalGruppo: vi.fn(),
  invitaContatto: vi.fn(),
  rimuoviMembro: vi.fn(),
}));

vi.mock('../../../application/hooks/useGruppi', () => ({
  useAzioniGruppi: () => ({
    aggiornaRuolo,
    aggiornaMuteGruppo,
    annullaInvito,
    eliminaCronologiaLocale,
    eliminaGruppo,
    esciDalGruppo,
    invitaContatto,
    rimuoviMembro,
  }),
}));

vi.mock('../../../application/hooks/useRelazioni', () => ({
  useRelazioni: () => ({
    accettaRichiesta,
    creaIntento,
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
  ownId?: TacitusId;
  ownNickname?: string;
  online?: boolean;
  pendingIntentIds?: TacitusId[];
  incomingRequests?: Array<{ tacitusId: TacitusId; nickname: string }>;
  blockedIds?: TacitusId[];
  contacts?: Array<{
    tacitusId: TacitusId;
    nickname: string;
    nicknameLocale?: string;
  }>;
}) => {
  const store = createTestStore();
  const resolvedOwnId = options.ownId ?? (options.isCreator ? aliceId : bobId);
  const resolvedOwnNickname =
    options.ownNickname ?? (options.isCreator ? 'alice' : 'bob');
  store.dispatch(
    identitaLocaleDisponibile({
      tacitusId: resolvedOwnId,
      nickname: resolvedOwnNickname,
    }),
  );
  if (options.online) {
    store.dispatch(relayConnesso(undefined));
  }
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
  options.pendingIntentIds?.forEach(id => {
    store.dispatch(intentoDiContattoCreato(id));
  });
  options.incomingRequests?.forEach(request => {
    store.dispatch(richiestaContattoRicevuta({ ...request, creatoIl: 1_000 }));
  });
  options.blockedIds?.forEach(id => {
    store.dispatch(contattoBloccato(id));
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

  it('chiede conferma per trasferire la proprietà e protegge gli altri amministratori', async () => {
    // Given
    const group = baseGroup({
      membri: {
        [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
        [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
        [carolId]: { tacitusId: carolId, nickname: 'carol', epoca: 1 },
        [daveId]: { tacitusId: daveId, nickname: 'dave', epoca: 1 },
      },
      ruoli: {
        proprietarioId: aliceId,
        revisione: 2,
        amministratori: { [bobId]: 1, [carolId]: 1 },
        documenti: {},
        ultimeEpoche: {},
      },
    });
    renderDialog({ group, isCreator: true, online: true });
    // When
    expect(
      screen.getByRole('button', { name: 'Revoca amministratore bob' }),
    ).toBeDefined();
    expect(
      screen.getByRole('button', { name: 'Nomina amministratore dave' }),
    ).toBeDefined();
    fireEvent.click(
      screen.getByRole('button', { name: 'Trasferisci proprietà a bob' }),
    );
    expect(aggiornaRuolo).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Trasferisci proprietà' }),
    );
    // Then
    await waitFor(() =>
      expect(aggiornaRuolo).toHaveBeenCalledWith(groupId, bobId, 'transfer'),
    );
    cleanup();
    renderDialog({ group, isCreator: false, ownId: bobId, online: true });
    expect(
      screen.getByRole('button', { name: 'Aggiungi membro' }),
    ).toBeDefined();
    expect(screen.getByRole('button', { name: 'Rimuovi dave' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Rimuovi carol' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rimuovi alice' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Trasferisci proprietà/ }),
    ).toBeNull();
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

    // Then: presenti i tab principali ma nessun sotto-tab Aggiunti vuoto; Aggiungi membro disabilitato perché non ci sono altri contatti
    expect(
      screen.getByRole('tablist', { name: 'Sezioni impostazioni gruppo' }),
    ).toBeDefined();
    expect(
      screen.queryByRole('tablist', { name: 'Membri e inviti del gruppo' }),
    ).toBeNull();
    expect(screen.queryByRole('tab', { name: /Aggiunti/ })).toBeNull();
    expect(
      (
        screen.getByRole('button', {
          name: 'Aggiungi membro',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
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
      contacts: [{ tacitusId: bobId, nickname: 'bob' }],
    });

    // Then
    const addedTab = screen.getByRole('tab', { name: 'Aggiunti (1)' });
    const pendingTab = screen.getByRole('tab', { name: 'In attesa (0)' });
    expect(
      screen.getByRole('tablist', { name: 'Membri e inviti del gruppo' }),
    ).toBeDefined();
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
      contacts: [{ tacitusId: bobId, nickname: 'bob' }],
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
    expect(
      screen
        .getByRole('tabpanel', { name: 'In attesa (0)' })
        .getAttribute('tabindex'),
    ).toBe('0');
    expect(screen.getByText('Nessun invito in attesa')).toBeDefined();

    // When: ArrowLeft dal tab In attesa
    fireEvent.keyDown(pendingTab, { key: 'ArrowLeft' });

    // Then
    expect(addedTab.getAttribute('aria-selected')).toBe('true');
    expect(pendingTab.getAttribute('aria-selected')).toBe('false');
    expect(document.activeElement).toBe(addedTab);
    expect(
      screen
        .getByRole('tabpanel', { name: 'Aggiunti (1)' })
        .getAttribute('tabindex'),
    ).toBe('0');

    // When: End e Home
    fireEvent.keyDown(addedTab, { key: 'End' });
    expect(pendingTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(pendingTab);

    fireEvent.keyDown(pendingTab, { key: 'Home' });
    expect(addedTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(addedTab);
  });

  it('consente al Creatore di invitare più Contatti dalla modale Aggiungi membri (inclusi i rimossi), rimuovere Membri ed eliminare il Gruppo dal tab Impostazioni', async () => {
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

    // Then: nessuna sezione inline "Invita contatto"; apre la modale multi-selezione Aggiungi membri
    expect(screen.queryByText('Invita contatto')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi membro' }));

    const addDialog = screen.getByRole('dialog', { name: 'Aggiungi membri' });
    expect(
      within(addDialog).getByRole('checkbox', { name: 'carol' }),
    ).toBeDefined();
    expect(
      within(addDialog).getByRole('checkbox', { name: 'dave' }),
    ).toBeDefined();
    expect(
      within(addDialog).queryByRole('checkbox', { name: 'bob' }),
    ).toBeNull();
    expect(
      within(addDialog).queryByRole('checkbox', { name: 'erin' }),
    ).toBeNull();

    // When: seleziona carol (rimossa in passato) e dave e conferma l’invito multiplo
    fireEvent.click(within(addDialog).getByRole('checkbox', { name: 'carol' }));
    fireEvent.click(within(addDialog).getByRole('checkbox', { name: 'dave' }));
    fireEvent.click(
      within(addDialog).getByRole('button', { name: 'Invita (2)' }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Aggiungi membri' }),
      ).toBeNull(),
    );
    expect(invitaContatto).toHaveBeenCalledWith(groupId, carolId);
    expect(invitaContatto).toHaveBeenCalledWith(groupId, daveId);

    // When: rimozione membro richiede conferma
    fireEvent.click(screen.getByRole('button', { name: 'Rimuovi bob' }));
    fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
    expect(rimuoviMembro).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Rimuovi bob' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rimuovi dal gruppo' }));
    await waitFor(() =>
      expect(rimuoviMembro).toHaveBeenCalledWith(groupId, bobId),
    );

    // When: passa al tab Impostazioni ed elimina il gruppo con conferma
    fireEvent.click(screen.getByRole('tab', { name: 'Impostazioni' }));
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

  it('nasconde al membro non creatore inviti in attesa e controlli di gestione, offrendo Esci dal gruppo nel tab Impostazioni', () => {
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
      contacts: [
        { tacitusId: aliceId, nickname: 'alice' },
        { tacitusId: daveId, nickname: 'dave' },
      ],
    });

    // Then: presenti i tab principali ma nessun sotto-tab In attesa, nessun invitato, nessun controllo Creatore
    expect(
      screen.getByRole('tablist', { name: 'Sezioni impostazioni gruppo' }),
    ).toBeDefined();
    expect(
      screen.queryByRole('tablist', { name: 'Membri e inviti del gruppo' }),
    ).toBeNull();
    expect(screen.queryByText(/In attesa/)).toBeNull();
    expect(screen.queryByText('carol')).toBeNull();
    expect(screen.queryByText('Invita contatto')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Aggiungi membro' }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: /Rimuovi/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Elimina gruppo' })).toBeNull();

    expect(screen.getByText('alice')).toBeDefined();
    expect(screen.getByText('Creatore')).toBeDefined();
    expect(screen.getByText('Offline')).toBeDefined();
    expect(screen.getByText('bob')).toBeDefined();
    expect(screen.getByText('Online')).toBeDefined();

    // When: passa al tab Impostazioni e conferma uscita dal gruppo
    fireEvent.click(screen.getByRole('tab', { name: 'Impostazioni' }));
    expect(screen.queryByRole('button', { name: 'Elimina gruppo' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Esci dal gruppo' }));
    const confirmButtons = screen.getAllByRole('button', {
      name: 'Esci dal gruppo',
    });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    // Then
    expect(esciDalGruppo).toHaveBeenCalledWith(groupId);
  });

  it('offre al membro non creatore Elimina cronologia nel tab Impostazioni quando il gruppo è rimosso o eliminato', () => {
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
    fireEvent.click(screen.getByRole('tab', { name: 'Impostazioni' }));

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

    // When: apre la modale Aggiungi membri
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi membro' }));

    // Then: il contatto invitabile rinominato mostra nome locale e originale; quello non rinominato no
    const addDialog = screen.getByRole('dialog', { name: 'Aggiungi membri' });
    expect(
      within(addDialog).getByRole('checkbox', {
        name: 'Davide Studio (originale: dave)',
      }),
    ).toBeDefined();
    expect(
      within(addDialog).getByRole('checkbox', { name: 'carol' }),
    ).toBeDefined();
    fireEvent.click(within(addDialog).getByRole('button', { name: 'Annulla' }));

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

    const memberList = screen.getByRole('tabpanel', { name: 'Aggiunti (6)' });
    const memberRows = memberList.querySelectorAll('.group-member-row');
    // L'altezza del pannello determina se scorre la lista o l'intero dialogo.
    const listRules = (selector: string) =>
      Array.from(
        overlaysCss.matchAll(/([^{}]+)\{([^{}]+)\}/g),
        ([, selectors, properties]) =>
          selectors?.split(',').some(rule => rule.trim().endsWith(selector))
            ? properties
            : '',
      ).join('\n');
    const memberListRule = listRules('.group-member-list');
    const memberRowRule = extractCssRule(
      overlaysCss,
      /\n\.group-member-row\s*\{([^}]+)\}/,
    );
    const memberRowButtonRule = extractCssRule(
      overlaysCss,
      /\.group-member-row\s*>\s*\.ui-button\s*\{([^}]+)\}/,
    );
    const memberRowActionsRule = extractCssRule(
      overlaysCss,
      /\.group-member-row-actions\s*\{([^}]+)\}/,
    );
    const memberPickerRule = listRules('.group-member-picker');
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
    expect(memberRowActionsRule).toMatch(/display:\s*flex\s*;/);
    expect(memberRowActionsRule).toMatch(/flex-shrink:\s*0\s*;/);

    expect(memberPickerRule).toMatch(/display:\s*flex\s*;/);
    expect(memberPickerRule).toMatch(/flex-direction:\s*column\s*;/);
    expect(memberPickerRule).not.toMatch(/display:\s*grid\s*;/);
    expect(memberPickerRule).toMatch(/overflow-y:\s*auto\s*;/);
    expect(memberPickerRule).toMatch(/min-width:\s*0\s*;/);
    expect(memberPickerCheckboxRule).toMatch(/flex-shrink:\s*0\s*;/);

    // Then: .group-tab tronca su una riga dentro i 40px fissi e .chat-media-section nel tab Media non mostra separatore superiore
    const groupTabRule = extractCssRule(
      overlaysCss,
      /\n\.group-tab\s*\{([^}]+)\}/,
    );
    expect(groupTabRule).toMatch(/min-width:\s*0\s*;/);
    expect(groupTabRule).toMatch(/overflow:\s*hidden\s*;/);
    expect(groupTabRule).toMatch(/text-overflow:\s*ellipsis\s*;/);
    expect(groupTabRule).toMatch(/white-space:\s*nowrap\s*;/);

    const tabPanelFirstChildRule = extractCssRule(
      overlaysCss,
      /\.settings-tab-panel\s*>\s*\.chat-media-section:first-child\s*\{([^}]+)\}/,
    );
    expect(tabPanelFirstChildRule).toMatch(/border-top:\s*0\s*;/);
    expect(tabPanelFirstChildRule).toMatch(/padding-top:\s*0\s*;/);
    expect(tabPanelFirstChildRule).toMatch(/margin-top:\s*0\s*;/);
    expect(overlaysCss).not.toContain('.changelog-github-link');
  });

  it('permette di fissare e rimuovere dai fissati il gruppo tramite Fissa chat in alto nel tab Impostazioni', () => {
    // Given
    const group = baseGroup();
    const { store } = renderDialog({
      group,
      presences: { [aliceId]: true },
      isCreator: true,
    });
    const chatKey = chiaveChatGruppo(groupId);
    fireEvent.click(screen.getByRole('tab', { name: 'Impostazioni' }));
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

  it('organizza le impostazioni del gruppo nei tab Membri, Media e Impostazioni montando Media solo quando attivo', () => {
    // Given
    const group = baseGroup({
      membri: {
        [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
        [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
      },
    });
    renderDialog({
      group,
      presences: { [aliceId]: true, [bobId]: true },
      isCreator: true,
      contacts: [{ tacitusId: bobId, nickname: 'bob' }],
    });

    // Then: Membri è attivo, Media e Impostazioni non sono montati
    const membersTab = screen.getByRole('tab', { name: 'Membri' });
    const mediaTab = screen.getByRole('tab', { name: 'Media' });
    const settingsTab = screen.getByRole('tab', { name: 'Impostazioni' });
    expect(membersTab.getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('.chat-media-section')).toBeNull();
    expect(screen.queryByText('Notifiche del gruppo')).toBeNull();
    expect(screen.queryByText('Gestione del gruppo')).toBeNull();

    // When: passa al tab Media
    fireEvent.click(mediaTab);

    // Then: monta Media
    expect(mediaTab.getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('.chat-media-section')).not.toBeNull();
    expect(
      screen.getByText('Nessuna foto condivisa in questa conversazione.'),
    ).toBeDefined();

    // When: passa al tab Impostazioni
    fireEvent.click(settingsTab);

    // Then: smonta Media e mostra Fissa chat, Notifiche e Gestione del gruppo
    expect(settingsTab.getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('.chat-media-section')).toBeNull();
    expect(
      screen.getByRole('checkbox', { name: 'Fissa chat in alto' }),
    ).toBeDefined();
    expect(screen.getByText('Notifiche del gruppo')).toBeDefined();
    expect(screen.getByText('Gestione del gruppo')).toBeDefined();
  });

  it('permette di inviare richieste di contatto ai membri assenti in rubrica gestendo stato offline, richiesta inviata, bloccati, se stessi ed errori', async () => {
    // Given: membro non creatore (bob) online in un gruppo con alice (in rubrica), carol (mancante), dave (intento già inviato), erin (bloccato)
    creaIntento.mockResolvedValueOnce(undefined);
    const group = baseGroup({
      membri: {
        [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
        [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
        [carolId]: { tacitusId: carolId, nickname: 'carol', epoca: 1 },
        [daveId]: { tacitusId: daveId, nickname: 'dave', epoca: 1 },
        [erinId]: { tacitusId: erinId, nickname: 'erin', epoca: 1 },
      },
    });
    const { store } = renderDialog({
      group,
      presences: {
        [aliceId]: true,
        [bobId]: true,
        [carolId]: true,
        [daveId]: false,
        [erinId]: false,
      },
      isCreator: false,
      ownId: bobId,
      ownNickname: 'bob',
      online: true,
      contacts: [{ tacitusId: aliceId, nickname: 'alice' }],
      pendingIntentIds: [daveId],
      blockedIds: [erinId],
    });

    // Then: solo carol ha il pulsante Aggiungi; dave mostra Richiesta inviata; alice, bob (self) ed erin (bloccato) non mostrano Aggiungi
    expect(
      screen.queryByRole('button', { name: 'Aggiungi contatto alice' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Aggiungi contatto bob' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Aggiungi contatto erin' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Aggiungi contatto dave' }),
    ).toBeNull();
    const daveRow = screen
      .getByText('dave')
      .closest('.group-member-row') as HTMLElement;
    expect(within(daveRow).getByText('Richiesta inviata')).toBeDefined();

    const addCarolButton = screen.getByRole('button', {
      name: 'Aggiungi contatto carol',
    }) as HTMLButtonElement;
    expect(addCarolButton.disabled).toBe(false);

    // When: clicca Aggiungi su carol
    fireEvent.click(addCarolButton);

    // Then: chiama creaIntento con il nickname di contesto gruppo e mostra avviso di conferma nello store
    await waitFor(() =>
      expect(creaIntento).toHaveBeenCalledWith(carolId, {
        nicknameContestoGruppo: 'carol',
      }),
    );
    await waitFor(() =>
      expect(store.getState().feedback.avviso).toBe(
        'Richiesta di contatto inviata a carol.',
      ),
    );

    // Given: errore nell’invio della richiesta per un altro clic
    creaIntento.mockRejectedValueOnce(new Error('Relay non pronto'));

    // When
    fireEvent.click(addCarolButton);

    // Then: mostra errore in feedback e alert inline
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByRole('alert').textContent).toBe('Relay non pronto');

    // Given: vista creatore con membro carol assente in rubrica e relay offline
    cleanup();
    renderDialog({
      group: baseGroup({
        membri: {
          [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
          [carolId]: { tacitusId: carolId, nickname: 'carol', epoca: 1 },
        },
      }),
      presences: { [aliceId]: true, [carolId]: true },
      isCreator: true,
      ownId: aliceId,
      online: false,
      contacts: [],
    });

    // Then: mostra sia Aggiungi (disabilitato offline) sia Rimuovi affiancati in .group-member-row-actions
    const carolRow = screen
      .getByText('carol')
      .closest('.group-member-row') as HTMLElement;
    const actionsContainer = carolRow.querySelector(
      '.group-member-row-actions',
    );
    expect(actionsContainer).not.toBeNull();
    const creatorAddCarol = within(actionsContainer as HTMLElement).getByRole(
      'button',
      { name: 'Aggiungi contatto carol' },
    ) as HTMLButtonElement;
    expect(creatorAddCarol.disabled).toBe(true);
    expect(
      within(actionsContainer as HTMLElement).getByRole('button', {
        name: 'Rimuovi carol',
      }),
    ).toBeDefined();
  });

  it('mostra Accetta richiesta per membri con richiesta ricevuta e gestisce clic concorrenti indipendenti su più membri', async () => {
    // Given: bob (online) vede carol con richiesta in arrivo, più dave ed erin assenti in rubrica
    let resolveDave!: () => void;
    let resolveErin!: () => void;
    creaIntento.mockImplementation((targetId: TacitusId) => {
      if (targetId === daveId) {
        return new Promise<void>(resolve => {
          resolveDave = resolve;
        });
      }
      return new Promise<void>(resolve => {
        resolveErin = resolve;
      });
    });

    const group = baseGroup({
      membri: {
        [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
        [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
        [carolId]: { tacitusId: carolId, nickname: 'carol', epoca: 1 },
        [daveId]: { tacitusId: daveId, nickname: 'dave', epoca: 1 },
        [erinId]: { tacitusId: erinId, nickname: 'erin', epoca: 1 },
      },
    });

    const { store } = renderDialog({
      group,
      presences: {
        [aliceId]: true,
        [bobId]: true,
        [carolId]: true,
        [daveId]: true,
        [erinId]: true,
      },
      isCreator: false,
      ownId: bobId,
      ownNickname: 'bob',
      online: true,
      contacts: [{ tacitusId: aliceId, nickname: 'alice' }],
      incomingRequests: [{ tacitusId: carolId, nickname: 'carol' }],
    });

    // Then: carol espone Accetta richiesta invece di Aggiungi
    expect(
      screen.queryByRole('button', { name: 'Aggiungi contatto carol' }),
    ).toBeNull();
    const acceptCarolButton = screen.getByRole('button', {
      name: 'Accetta richiesta di carol',
    }) as HTMLButtonElement;
    expect(acceptCarolButton.textContent).toContain('Accetta richiesta');

    // When: accetta la richiesta di carol
    fireEvent.click(acceptCarolButton);

    // Then: chiama accettaRichiesta (non creaIntento) e mostra il toast di conferma
    expect(accettaRichiesta).toHaveBeenCalledWith(carolId);
    expect(creaIntento).not.toHaveBeenCalled();
    expect(store.getState().feedback.avviso).toBe(
      'Richiesta di contatto accettata.',
    );

    // When: clicca Aggiungi su dave ed erin in parallelo prima che dave completi
    const addDaveButton = screen.getByRole('button', {
      name: 'Aggiungi contatto dave',
    }) as HTMLButtonElement;
    const addErinButton = screen.getByRole('button', {
      name: 'Aggiungi contatto erin',
    }) as HTMLButtonElement;

    fireEvent.click(addDaveButton);
    fireEvent.click(addErinButton);

    // Then: entrambe le richieste partono col rispettivo nickname di contesto gruppo e ciascun pulsante traccia il proprio stato pendente in modo indipendente
    expect(creaIntento).toHaveBeenCalledTimes(2);
    expect(creaIntento).toHaveBeenNthCalledWith(1, daveId, {
      nicknameContestoGruppo: 'dave',
    });
    expect(creaIntento).toHaveBeenNthCalledWith(2, erinId, {
      nicknameContestoGruppo: 'erin',
    });
    expect(addDaveButton.disabled).toBe(true);
    expect(addErinButton.disabled).toBe(true);

    // When: completa dave mentre erin è ancora in corso
    resolveDave();
    await waitFor(() => expect(addDaveButton.disabled).toBe(false));
    expect(addErinButton.disabled).toBe(true);

    // When: completa anche erin
    resolveErin();
    await waitFor(() => expect(addErinButton.disabled).toBe(false));
  });

  it('non mostra il toast di successo quando accettaRichiesta restituisce false', () => {
    // Given: accettaRichiesta segnala fallimento restituendo false
    accettaRichiesta.mockReturnValueOnce(false);
    const group = baseGroup({
      membri: {
        [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
        [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
        [carolId]: { tacitusId: carolId, nickname: 'carol', epoca: 1 },
      },
    });
    const { store } = renderDialog({
      group,
      presences: { [aliceId]: true, [bobId]: true, [carolId]: true },
      isCreator: false,
      ownId: bobId,
      ownNickname: 'bob',
      online: true,
      contacts: [{ tacitusId: aliceId, nickname: 'alice' }],
      incomingRequests: [{ tacitusId: carolId, nickname: 'carol' }],
    });

    // When: clicca Accetta richiesta su carol
    fireEvent.click(
      screen.getByRole('button', { name: 'Accetta richiesta di carol' }),
    );

    // Then: nessun avviso di successo viene emesso nello store
    expect(accettaRichiesta).toHaveBeenCalledWith(carolId);
    expect(store.getState().feedback.avviso).toBeUndefined();
  });

  it('riporta il focus dentro GroupSettingsDialog quando Aggiungi membri si chiude dopo aver invitato l’ultimo contatto disponibile', async () => {
    // Given: un solo contatto invitabile (dave) che diventa invitato in attesa al submit
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: aliceId, nickname: 'alice' }),
    );
    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'bob', online: true }),
    );
    store.dispatch(
      contattoAssociato({ tacitusId: daveId, nickname: 'dave', online: true }),
    );

    const Harness = () => {
      const [open, setOpen] = useState(true);
      const [group, setGroup] = useState<Gruppo>(() =>
        baseGroup({
          membri: {
            [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
            [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
          },
        }),
      );

      invitaContatto.mockImplementation(
        async (_gId: GroupId, id: TacitusId) => {
          setGroup(current => ({
            ...current,
            invitatiInAttesa: {
              ...current.invitatiInAttesa,
              [id]: {
                tacitusId: id,
                nickname: 'dave',
                epoca: 1,
                firma: 'sig-dave',
              },
            },
          }));
          return true;
        },
      );

      return (
        <Provider store={store}>
          <GroupSettingsDialog
            group={group}
            presences={{ [aliceId]: true, [bobId]: true }}
            isCreator={true}
            open={open}
            onOpenChange={setOpen}
          />
        </Provider>
      );
    };

    render(<Harness />);

    // When: apre Aggiungi membri e invita l'unico contatto rimasto (dave)
    const addMemberButton = screen.getByRole('button', {
      name: 'Aggiungi membro',
    }) as HTMLButtonElement;
    addMemberButton.focus();
    fireEvent.click(addMemberButton);

    const addDialog = screen.getByRole('dialog', { name: 'Aggiungi membri' });
    fireEvent.click(within(addDialog).getByRole('checkbox', { name: 'dave' }));
    fireEvent.click(
      within(addDialog).getByRole('button', { name: 'Invita (1)' }),
    );

    // Then: Aggiungi membro diventa disabilitato e il focus torna in sicurezza dentro GroupSettingsDialog (mai su document.body)
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Aggiungi membri' }),
      ).toBeNull(),
    );
    expect(addMemberButton.disabled).toBe(true);
    const groupDialog = screen.getByRole('dialog', {
      name: 'Impostazioni del gruppo',
    });
    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
      expect(groupDialog.contains(document.activeElement)).toBe(true);
    });
  });

  it('permette di archiviare e rimuovere dall archivio il gruppo tramite Archivia chat nel tab Impostazioni', () => {
    // Given
    const group = baseGroup();
    const { store } = renderDialog({
      group,
      presences: { [aliceId]: true },
      isCreator: true,
    });
    const chatKey = chiaveChatGruppo(groupId);
    fireEvent.click(screen.getByRole('tab', { name: 'Impostazioni' }));
    const checkbox = screen.getByRole('checkbox', { name: 'Archivia chat' });
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
    expect(store.getState().chatArchiviate.chiavi).toEqual([]);

    // When: attiva Archivia chat
    fireEvent.click(checkbox);

    // Then: il gruppo è archiviato in Redux
    expect(checkbox.getAttribute('aria-checked')).toBe('true');
    expect(store.getState().chatArchiviate.chiavi).toEqual([chatKey]);

    // When: disattiva Archivia chat
    fireEvent.click(checkbox);

    // Then: rimosso dall'archivio
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
    expect(store.getState().chatArchiviate.chiavi).toEqual([]);
  });
});

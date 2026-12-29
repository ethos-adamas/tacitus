import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import {
  registerCallManager,
  unregisterCallManager,
} from '../../../application/hooks/useChiamate';
import {
  chiamataAvviata,
  statoChiamataGruppoImpostato,
} from '../../../application/store/chiamateSlice';
import {
  dispositivoCollegatoAggiunto,
  dispositivoLocaleImpostato,
} from '../../../application/store/dispositiviSlice';
import {
  contattoAssociato,
  relayConnesso,
  relayDisconnesso,
} from '../../../application/store/eventi';
import { gruppoCreato } from '../../../application/store/gruppiSlice';
import {
  identitaLocaleDisponibile,
  nicknameLocaleAggiornato,
} from '../../../application/store/identitaLocaleSlice';
import { contattoNicknameLocaleImpostato } from '../../../application/store/relazioniSlice';
import { createTestStore } from '../../../application/store/store';
import { chiavePartecipanteChiamata } from '../../../domain/chiamate';
import type { GroupId, Gruppo } from '../../../domain/gruppi';
import { parseTacitusId, type TacitusId } from '../../../domain/tacitusId';
import type { CallCoordinator } from '../../../infrastructure/calls/callCoordinator';
import { contactField } from '../../contacts/contactField';
import GroupConversation from '../GroupConversation';

const { loadAlbum, mockAlbumHook, mockUseGruppi } = vi.hoisted(() => ({
  loadAlbum: vi.fn(),
  mockAlbumHook: {
    foto: [] as { id: string; src: string }[],
    preparing: false,
    sending: false,
    photosDisabled: false,
    sendDisabled: false,
    onFiles: vi.fn(),
    onFilesError: vi.fn(),
    onRemove: vi.fn(),
    onCancel: vi.fn(),
    onSend: vi.fn(),
  },
  mockUseGruppi: {
    aggiornaBozzaGruppo: vi.fn(),
    annullaInvito: vi.fn(),
    eliminaCronologiaLocale: vi.fn(),
    eliminaGruppo: vi.fn(),
    esciDalGruppo: vi.fn(),
    fissaMessaggioGruppo: vi.fn(),
    gruppoAttivo: undefined as
      | {
          gruppo: Gruppo;
          presenze: Record<TacitusId, boolean>;
          onlineCount: number;
          pronto: boolean;
          sonoCreatore: boolean;
        }
      | undefined,
    impostaRispostaGruppo: vi.fn(),
    inviaMessaggioGruppo: vi.fn(),
    inviaMessaggioVocale: vi.fn(async () => undefined),
    invitaContatto: vi.fn(),
    reagisciGruppo: vi.fn(),
    rimuoviMembro: vi.fn(),
    selezionaGruppo: vi.fn(),
    visitaReazioneGruppo: vi.fn(),
  },
}));

vi.mock('../../../application/hooks/useGruppi', () => ({
  useGruppoAttivo: () => mockUseGruppi.gruppoAttivo,
  useAzioniGruppi: () => mockUseGruppi,
}));
vi.mock('../../../application/hooks/useAnteprimaAlbum', () => ({
  useAnteprimaAlbum: (_scopeId: unknown, disabled: boolean) => ({
    ...mockAlbumHook,
    photosDisabled: disabled || mockAlbumHook.photosDisabled,
  }),
}));
vi.mock(
  '../../../infrastructure/persistence/localPersistence',
  async importOriginal => ({
    ...(await importOriginal()),
    loadAlbum,
  }),
);
vi.mock('../../../infrastructure/identity/identitaLocaleCorrente', () => ({
  leggiIdentitaLocale: vi.fn(() => ({
    nickname: 'bob',
    tacitusId: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
  })),
}));

const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;

const makeGroup = (overrides?: Partial<Gruppo>): Gruppo => ({
  groupId,
  nome: 'Olivetti',
  creatoreId: aliceId,
  stato: 'attivo',
  epocaCorrente: 1,
  certificatoMembro: {
    creatoreNickname: 'alice',
    creatorePublicKey: 'pk-alice',
    epoca: 1,
    firma: 'sig',
  },
  membri: {
    [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
    [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
    [carolId]: { tacitusId: carolId, nickname: 'carol', epoca: 1 },
  },
  invitatiInAttesa: {},
  revoche: {},
  messaggi: [],
  bozza: '',
  nonLetti: 0,
  ...overrides,
});

const renderGroupConversation = (
  active: NonNullable<typeof mockUseGruppi.gruppoAttivo>,
  relayOnline = false,
) => {
  mockUseGruppi.gruppoAttivo = active;
  const store = createTestStore();
  store.dispatch(
    identitaLocaleDisponibile({ nickname: 'bob', tacitusId: bobId }),
  );
  if (relayOnline) {
    store.dispatch(relayConnesso());
  } else {
    store.dispatch(relayDisconnesso());
  }
  return {
    store,
    ...render(
      <Provider store={store}>
        <GroupConversation />
      </Provider>,
    ),
  };
};

describe('GroupConversation', () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    });
  });

  afterEach(() => {
    cleanup();
    unregisterCallManager();
    mockUseGruppi.gruppoAttivo = undefined;
    mockAlbumHook.foto = [];
    mockAlbumHook.photosDisabled = false;
    loadAlbum.mockReset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('mostra il nickname del mittente sulle bolle in ingresso solo al cambio di mittente con contactField', () => {
    // Given
    const gruppo = makeGroup({
      messaggi: [
        {
          id: 'm1',
          mittenteId: aliceId,
          mittenteNickname: 'alice',
          direzione: 'ricevuto',
          testo: 'Ciao a tutti',
          creatoIl: 1000,
        },
        {
          id: 'm2',
          mittenteId: aliceId,
          mittenteNickname: 'alice',
          direzione: 'ricevuto',
          testo: 'Siete pronti?',
          creatoIl: 2000,
        },
        {
          id: 'm3',
          mittenteId: bobId,
          mittenteNickname: 'bob',
          direzione: 'inviato',
          testo: 'Pronto!',
          creatoIl: 3000,
        },
        {
          id: 'm4',
          mittenteId: carolId,
          mittenteNickname: 'carol',
          direzione: 'ricevuto',
          testo: 'Eccomi',
          creatoIl: 4000,
        },
        {
          id: 'm5',
          mittenteId: aliceId,
          mittenteNickname: 'alice',
          direzione: 'ricevuto',
          testo: 'Perfetto',
          creatoIl: 5000,
        },
      ],
    });

    // When
    const { container } = renderGroupConversation({
      gruppo,
      presenze: { [aliceId]: true, [bobId]: true, [carolId]: true },
      onlineCount: 3,
      pronto: true,
      sonoCreatore: false,
    });

    // Then
    const titleBand = container.querySelector('.conversation-title')!;
    expect(titleBand.getAttribute('data-field')).toBe(
      String(contactField(groupId)),
    );
    expect(screen.getByText('3 online')).toBeDefined();

    const senderLabels = Array.from(
      container.querySelectorAll('.group-message-sender'),
    );
    expect(senderLabels.map(el => el.textContent)).toEqual([
      'alice',
      'carol',
      'alice',
    ]);
    expect(senderLabels[0].getAttribute('data-field')).toBe(
      String(contactField(aliceId)),
    );
    expect(senderLabels[1].getAttribute('data-field')).toBe(
      String(contactField(carolId)),
    );
    expect(screen.queryByText('bob')).toBeNull();
  });

  it('apre GroupSettingsDialog cliccando sia il nome del Gruppo sia il pulsante 3 puntini e gestisce Indietro', async () => {
    // Given
    const { container } = renderGroupConversation({
      gruppo: makeGroup(),
      presenze: { [bobId]: true },
      onlineCount: 1,
      pronto: false,
      sonoCreatore: false,
    });
    expect(container.querySelector('h2.group-title-heading')).not.toBeNull();

    // When: click sul nome del Gruppo
    fireEvent.click(screen.getByRole('button', { name: 'Olivetti' }));

    // Then
    expect(await screen.findByRole('dialog')).toBeDefined();
    expect(screen.getByText('Impostazioni del gruppo')).toBeDefined();

    // When: chiude e clicca i 3 puntini
    fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'Impostazioni del gruppo' }),
    );

    // Then
    expect(await screen.findByRole('dialog')).toBeDefined();

    // When: chiude e preme Indietro
    fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
    fireEvent.click(
      screen.getByRole('button', { name: 'Torna alle conversazioni' }),
    );

    // Then
    expect(mockUseGruppi.selezionaGruppo).toHaveBeenCalledWith(undefined);
  });

  it('disabilita il controllo foto ma mantiene abilitato il compositore locale quando non pronto', () => {
    // Given / When
    renderGroupConversation(
      {
        gruppo: makeGroup(),
        presenze: { [bobId]: true },
        onlineCount: 1,
        pronto: false,
        sonoCreatore: false,
      },
      true,
    );

    // Then
    expect(screen.getByText('Solo tu online')).toBeDefined();
    const attachButton = screen.getByRole('button', {
      name: 'Allega',
    }) as HTMLButtonElement;
    expect(attachButton.disabled).toBe(false);
    fireEvent.click(attachButton);
    const photoButton = screen.getByRole('menuitem', {
      name: 'Aggiungi foto',
    }) as HTMLButtonElement;
    expect(photoButton.disabled).toBe(true);
    const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
    expect(textarea.placeholder).toBe('Scrivi un messaggio…');
  });

  it('mostra il banner in sola lettura e disabilita il compositore quando il Gruppo è rimosso', () => {
    // Given / When
    renderGroupConversation({
      gruppo: makeGroup({ stato: 'rimosso' }),
      presenze: {},
      onlineCount: 0,
      pronto: false,
      sonoCreatore: false,
    });

    // Then
    expect(screen.getByText('Sei stato rimosso dal gruppo')).toBeDefined();
    expect(screen.getByRole('status').textContent).toContain(
      'Sei stato rimosso dal gruppo: puoi solo leggere i messaggi.',
    );
    expect(
      (screen.getByLabelText('Messaggio') as HTMLTextAreaElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Allega' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it('mostra il banner in sola lettura e disabilita il compositore quando il Gruppo è eliminato', () => {
    // Given / When
    renderGroupConversation({
      gruppo: makeGroup({ stato: 'eliminato' }),
      presenze: {},
      onlineCount: 0,
      pronto: false,
      sonoCreatore: false,
    });

    // Then
    expect(screen.getByText('Gruppo eliminato')).toBeDefined();
    expect(screen.getByRole('status').textContent).toContain(
      'Il gruppo è stato eliminato: puoi solo leggere i messaggi.',
    );
    expect(
      (screen.getByLabelText('Messaggio') as HTMLTextAreaElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Allega' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it('mantiene abilitato il compositore locale del gruppo sia online sia offline e accoda le foto quando disconnesso', () => {
    // Given / When: solo noi online con SenderKey pronta e relay online
    renderGroupConversation(
      {
        gruppo: makeGroup(),
        presenze: { [aliceId]: true, [bobId]: false, [carolId]: false },
        onlineCount: 1,
        pronto: true,
        sonoCreatore: true,
      },
      true,
    );

    // Then
    const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
    expect(textarea.placeholder).toBe('Scrivi un messaggio…');

    cleanup();

    // When: relay non connesso -> compositore locale resta abilitato, foto accodabili
    renderGroupConversation(
      {
        gruppo: makeGroup(),
        presenze: { [aliceId]: true, [bobId]: false },
        onlineCount: 1,
        pronto: true,
        sonoCreatore: true,
      },
      false,
    );

    // Then
    const offlineTextarea = screen.getByLabelText(
      'Messaggio',
    ) as HTMLTextAreaElement;
    expect(offlineTextarea.disabled).toBe(false);
    expect(offlineTextarea.placeholder).toBe('Scrivi un messaggio…');
    fireEvent.click(screen.getByRole('button', { name: 'Allega' }));
    expect(
      (
        screen.getByRole('menuitem', {
          name: 'Aggiungi foto',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it('abilita foto, anteprima, AlbumGallery e PhotoViewer nei gruppi', async () => {
    // Given
    mockAlbumHook.foto = [{ id: 'prev-1', src: 'data:image/webp;base64,AAAA' }];
    loadAlbum.mockResolvedValue([
      'data:image/webp;base64,BBBB',
      'data:image/webp;base64,CCCC',
    ]);
    const gruppo = makeGroup({
      messaggi: [
        {
          id: 'alb-1',
          mittenteId: aliceId,
          mittenteNickname: 'alice',
          direzione: 'ricevuto',
          testo: '',
          creatoIl: 1000,
          album: { id: 'alb-1', count: 2 },
        },
      ],
    });

    // When
    renderGroupConversation(
      {
        gruppo,
        presenze: { [aliceId]: true, [bobId]: true },
        onlineCount: 2,
        pronto: true,
        sonoCreatore: false,
      },
      true,
    );

    // Then: picker abilitato, anteprima visibile, AlbumGallery caricato
    fireEvent.click(screen.getByRole('button', { name: 'Allega' }));
    const photoButton = screen.getByRole('menuitem', {
      name: 'Aggiungi foto',
    }) as HTMLButtonElement;
    expect(photoButton.disabled).toBe(false);
    expect(
      screen.getByRole('region', { name: 'Anteprima album' }),
    ).toBeDefined();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Apri foto 1' })).toBeDefined(),
    );

    // When: apre una foto dell'album
    fireEvent.click(screen.getByRole('button', { name: 'Apri foto 1' }));

    // Then: si apre PhotoViewer lightbox
    expect(await screen.findByRole('dialog', { name: 'Foto 1' })).toBeDefined();
  });

  it('supporta menu contestuale, ReplyBanner, ReplyQuote, reazioni, UnreadReactionButton, sola lettura e scroll focus nei gruppi', () => {
    // Given
    vi.useFakeTimers();
    const gruppo = makeGroup({
      rispostaInCorso: {
        messageId: 'gm-1',
        senderId: aliceId,
        excerpt: 'Messaggio di Alice',
      },
      reazioniNonLette: ['missing-gm', 'gm-1'],
      messaggi: [
        {
          id: 'gm-1',
          mittenteId: aliceId,
          mittenteNickname: 'alice',
          direzione: 'ricevuto',
          testo: 'Messaggio di Alice',
          creatoIl: 1000,
          reazioni: { [aliceId]: '👍', [bobId]: '👍' },
        },
        {
          id: 'gm-2',
          mittenteId: bobId,
          mittenteNickname: 'bob',
          direzione: 'inviato',
          testo: 'Mia risposta',
          creatoIl: 2000,
          rispostaA: {
            messageId: 'gm-1',
            senderId: aliceId,
            excerpt: 'Messaggio di Alice',
          },
        },
      ],
    });

    const { container } = renderGroupConversation(
      {
        gruppo,
        presenze: { [aliceId]: true, [bobId]: true },
        onlineCount: 2,
        pronto: true,
        sonoCreatore: false,
      },
      true,
    );
    const targetArticle = document.querySelector(
      '[data-message-id="gm-1"]',
    ) as HTMLElement;
    const scrollIntoView = vi.fn();
    targetArticle.scrollIntoView = scrollIntoView;

    // Then: ReplyBanner visibile con autore alice
    expect(screen.getByText('Rispondi a alice')).toBeDefined();

    // When: annulla risposta dal banner
    fireEvent.click(screen.getByRole('button', { name: 'Annulla risposta' }));
    expect(mockUseGruppi.impostaRispostaGruppo).toHaveBeenCalledWith(
      groupId,
      undefined,
    );

    // When: tasto destro su gm-2 e click Rispondi
    fireEvent.contextMenu(screen.getByText('Mia risposta'), {
      clientX: 100,
      clientY: 120,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Rispondi' }));
    expect(mockUseGruppi.impostaRispostaGruppo).toHaveBeenLastCalledWith(
      groupId,
      {
        messageId: 'gm-2',
        senderId: bobId,
        excerpt: 'Mia risposta',
      },
    );

    // When: click su ReplyQuote dentro gm-2
    fireEvent.click(document.querySelector('.reply-quote')!);
    expect(scrollIntoView).toHaveBeenCalledWith({
      behavior: 'smooth',
      block: 'center',
    });
    expect(targetArticle.classList.contains('message-highlighted')).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(targetArticle.classList.contains('message-highlighted')).toBe(false);

    // When: click sulla pillola reazione attiva 👍 2 -> apre popover con gli autori e toggle interno rimuove con null
    fireEvent.click(screen.getByRole('button', { name: '👍 2' }));
    expect(mockUseGruppi.reagisciGruppo).not.toHaveBeenCalled();
    const activePopover = within(
      document.querySelector('.reaction-details-popover') as HTMLElement,
    );
    expect(activePopover.getByText('Tu')).toBeDefined();
    expect(activePopover.getByText('alice')).toBeDefined();
    fireEvent.click(
      activePopover.getByRole('button', { name: 'Rimuovi la tua reazione' }),
    );
    expect(mockUseGruppi.reagisciGruppo).toHaveBeenCalledWith(
      groupId,
      'gm-1',
      null,
    );

    // When: click su UnreadReactionButton -> scarta missing-gm e visita gm-1
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Vai al messaggio con nuova reazione',
      }),
    );
    expect(mockUseGruppi.visitaReazioneGruppo).toHaveBeenCalledWith(
      groupId,
      'missing-gm',
    );
    expect(mockUseGruppi.visitaReazioneGruppo).toHaveBeenCalledWith(
      groupId,
      'gm-1',
    );
    expect(targetArticle.classList.contains('message-highlighted')).toBe(true);

    // When: focus sul compositore scorre in fondo
    const messagesBox = container.querySelector('.messages') as HTMLDivElement;
    Object.defineProperty(messagesBox, 'scrollHeight', {
      configurable: true,
      value: 800,
    });
    messagesBox.scrollTop = 50;
    fireEvent.focus(screen.getByLabelText('Messaggio'));
    expect(messagesBox.scrollTop).toBe(800);

    // When: gruppo in sola lettura (rimosso) -> menu contestuale chiuso, pillola ispezionabile ma toggle interno disabilitato
    cleanup();
    renderGroupConversation(
      {
        gruppo: makeGroup({
          stato: 'rimosso',
          messaggi: gruppo.messaggi,
        }),
        presenze: {},
        onlineCount: 0,
        pronto: false,
        sonoCreatore: false,
      },
      true,
    );
    fireEvent.contextMenu(screen.getAllByText('Messaggio di Alice')[0], {
      clientX: 40,
      clientY: 40,
    });
    expect(document.querySelector('.message-context-popover')).toBeNull();
    const readonlyPill = screen.getByRole('button', {
      name: '👍 2',
    }) as HTMLButtonElement;
    expect(readonlyPill.disabled).toBe(false);
    fireEvent.click(readonlyPill);
    const readonlyPopover = within(
      document.querySelector('.reaction-details-popover') as HTMLElement,
    );
    expect(readonlyPopover.getByText('Tu')).toBeDefined();
    expect(readonlyPopover.getByText('alice')).toBeDefined();
    expect(
      (
        readonlyPopover.getByRole('button', {
          name: 'Rimuovi la tua reazione',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('risolve gli autori delle reazioni con fallback (Tu, membri, cronologia, Membro) e impila NewMessagesButton nei gruppi', () => {
    // Given
    const formerMemberId = parseTacitusId('4J4FZ-8R397-2RL8G-S59W2-S160LE');
    const unknownId = parseTacitusId('5K5G0-9S4A8-3SM9H-T6AX3-T271MF');
    const initialGroup = makeGroup({
      reazioniNonLette: ['gm-1'],
      messaggi: [
        {
          id: 'gm-1',
          mittenteId: formerMemberId,
          mittenteNickname: 'ex-membro',
          direzione: 'ricevuto',
          testo: 'Messaggio storico',
          creatoIl: 1000,
          reazioni: {
            [bobId]: '👍',
            [aliceId]: '👍',
            [formerMemberId]: '🔥',
            [unknownId]: '🎉',
          },
        },
      ],
    });
    const active = {
      gruppo: initialGroup,
      presenze: { [aliceId]: true, [bobId]: true },
      onlineCount: 2,
      pronto: true,
      sonoCreatore: false,
    };
    const { container, rerender, store } = renderGroupConversation(
      active,
      true,
    );

    // When: apre il popover delle reazioni
    fireEvent.click(screen.getByRole('button', { name: '👍 2' }));

    // Then: risolve Tu, membro presente, mittente storico non più in membri, e fallback Membro
    const detailsPopover = within(
      document.querySelector('.reaction-details-popover') as HTMLElement,
    );
    expect(detailsPopover.getByText('Tu')).toBeDefined();
    expect(detailsPopover.getByText('alice')).toBeDefined();
    expect(detailsPopover.getByText('ex-membro')).toBeDefined();
    expect(detailsPopover.getByText('Membro')).toBeDefined();
    fireEvent.keyDown(document, { key: 'Escape' });

    // Given: utente scrollato in alto (> 80px)
    const messagesBox = container.querySelector('.messages') as HTMLDivElement;
    Object.defineProperty(messagesBox, 'clientHeight', {
      configurable: true,
      value: 500,
    });
    Object.defineProperty(messagesBox, 'scrollHeight', {
      configurable: true,
      value: 1000,
    });
    messagesBox.scrollTop = 100;
    fireEvent.scroll(messagesBox);

    // When: arriva un nuovo messaggio nel gruppo
    Object.defineProperty(messagesBox, 'scrollHeight', {
      configurable: true,
      value: 1140,
    });
    mockUseGruppi.gruppoAttivo = {
      ...active,
      gruppo: {
        ...initialGroup,
        messaggi: [
          ...initialGroup.messaggi,
          {
            id: 'gm-2',
            mittenteId: aliceId,
            mittenteNickname: 'alice',
            direzione: 'ricevuto',
            testo: 'Nuovo messaggio di gruppo',
            creatoIl: 2000,
          },
        ],
      },
    };
    rerender(
      <Provider store={store}>
        <GroupConversation />
      </Provider>,
    );

    // Then: mantiene scrollTop, impila UnreadReactionButton e NewMessagesButton in .chat-jump-stack
    expect(messagesBox.scrollTop).toBe(100);
    const stackButtons = Array.from(
      container.querySelectorAll('.chat-jump-stack button'),
    );
    expect(
      stackButtons.map(button => button.getAttribute('aria-label')),
    ).toEqual(['Vai al messaggio con nuova reazione', 'Vai ai nuovi messaggi']);
    expect(stackButtons[1].textContent).toContain('1');

    // When: click su NewMessagesButton
    fireEvent.click(
      screen.getByRole('button', { name: 'Vai ai nuovi messaggi' }),
    );

    // Then: scorre in fondo e nasconde NewMessagesButton
    expect(messagesBox.scrollTop).toBe(1140);
    expect(
      screen.queryByRole('button', { name: 'Vai ai nuovi messaggi' }),
    ).toBeNull();
  });

  it('risolve dinamicamente il nickname dei messaggi esistenti quando un membro o l’utente cambia nickname', () => {
    // Given
    const initialGroup = makeGroup({
      messaggi: [
        {
          id: 'm1',
          mittenteId: aliceId,
          mittenteNickname: 'alice',
          direzione: 'ricevuto',
          testo: 'Messaggio prima del cambio',
          creatoIl: 1000,
        },
        {
          id: 'm2',
          mittenteId: bobId,
          mittenteNickname: 'bob',
          direzione: 'inviato',
          testo: 'Risposta prima del cambio',
          creatoIl: 2000,
        },
      ],
    });
    const active = {
      gruppo: initialGroup,
      presenze: { [aliceId]: true, [bobId]: true },
      onlineCount: 2,
      pronto: true,
      sonoCreatore: false,
    };
    const { container, rerender, store } = renderGroupConversation(active);
    expect(container.querySelector('.group-message-sender')?.textContent).toBe(
      'alice',
    );

    // When: Alice aggiorna il proprio nickname in group.membri e Bob aggiorna il proprio in identitaLocale
    mockUseGruppi.gruppoAttivo = {
      ...active,
      gruppo: {
        ...initialGroup,
        membri: {
          ...initialGroup.membri,
          [aliceId]: { tacitusId: aliceId, nickname: 'alice_nuova', epoca: 1 },
        },
      },
    };
    act(() => {
      store.dispatch(nicknameLocaleAggiornato('bob_nuovo'));
    });
    rerender(
      <Provider store={store}>
        <GroupConversation />
      </Provider>,
    );

    // Then: la bolla già renderizzata mostra subito il nuovo nickname di Alice
    expect(container.querySelector('.group-message-sender')?.textContent).toBe(
      'alice_nuova',
    );
  });

  it('usa i messaggi vuoti in sentence-case, aria-label minuscolo nelle menzioni e lookup O(1) su ownSenderIds e senderNicknameById', () => {
    // Given: nessun gruppo attivo selezionato
    mockUseGruppi.gruppoAttivo = undefined;
    const store = createTestStore();
    const { rerender } = render(
      <Provider store={store}>
        <GroupConversation />
      </Provider>,
    );

    // Then
    expect(screen.getByText('Scegli una conversazione.')).toBeDefined();

    // Given: gruppo attivo senza messaggi
    const emptyGroup = makeGroup({ messaggi: [] });
    mockUseGruppi.gruppoAttivo = {
      gruppo: emptyGroup,
      presenze: {},
      onlineCount: 1,
      pronto: true,
      sonoCreatore: false,
    };
    rerender(
      <Provider store={store}>
        <GroupConversation />
      </Provider>,
    );

    // Then
    expect(screen.getByText('La conversazione è vuota.')).toBeDefined();

    // When: gruppo con menzione aperta e messaggio inviato storico senza identitaLocale pronta
    const formerId = parseTacitusId('4J4FZ-8R397-2RL8G-S59W2-S160LE');
    const mentionGroup = makeGroup({
      bozza: '@al',
      messaggi: [
        {
          id: 'own-1',
          mittenteId: bobId,
          mittenteNickname: 'bob',
          direzione: 'inviato',
          testo: 'Mio messaggio',
          creatoIl: 1000,
          reazioni: {
            [bobId]: '👍',
            [formerId]: '👍',
          },
        },
        {
          id: 'former-1',
          mittenteId: formerId,
          mittenteNickname: 'ex_alice',
          direzione: 'ricevuto',
          testo: 'Ciao',
          creatoIl: 2000,
        },
      ],
    });
    act(() => {
      store.dispatch(gruppoCreato(mentionGroup));
    });
    mockUseGruppi.gruppoAttivo = {
      gruppo: mentionGroup,
      presenze: {},
      onlineCount: 1,
      pronto: true,
      sonoCreatore: false,
    };
    rerender(
      <Provider store={store}>
        <GroupConversation />
      </Provider>,
    );

    // Then: listbox menzioni usa "Menziona un membro del gruppo"
    expect(
      screen.getByRole('listbox', { name: 'Menziona un membro del gruppo' }),
    ).toBeDefined();

    // When: apre il dettaglio reazioni
    fireEvent.click(screen.getByRole('button', { name: '👍 2' }));

    // Then: effectiveOwnId (via messageLookup.ownSenderIds) risolve "Tu" e senderNicknameById risolve "ex_alice"
    const popover = within(
      document.querySelector('.reaction-details-popover') as HTMLElement,
    );
    expect(popover.getByText('Tu')).toBeDefined();
    expect(popover.getByText('ex_alice')).toBeDefined();
  });

  it('mostra il nickname locale con indicatore e originale su mittenti, risposte e reazioni, ma inserisce sempre la @menzione canonica', () => {
    // Given: Alice è rinominata localmente in "Alice Ufficio", Carol mantiene il nickname originale
    const gruppo = makeGroup({
      bozza: 'Ciao @uff',
      rispostaInCorso: {
        messageId: 'gm-1',
        senderId: aliceId,
        excerpt: 'Messaggio di Alice',
      },
      messaggi: [
        {
          id: 'gm-1',
          mittenteId: aliceId,
          mittenteNickname: 'alice',
          direzione: 'ricevuto',
          testo: 'Messaggio di Alice',
          creatoIl: 1000,
          reazioni: { [aliceId]: '👍', [bobId]: '👍' },
        },
        {
          id: 'gm-2',
          mittenteId: bobId,
          mittenteNickname: 'bob',
          direzione: 'inviato',
          testo: 'Risposta a Alice',
          creatoIl: 2000,
          rispostaA: {
            messageId: 'gm-1',
            senderId: aliceId,
            excerpt: 'Messaggio di Alice',
          },
        },
        {
          id: 'gm-3',
          mittenteId: carolId,
          mittenteNickname: 'carol',
          direzione: 'ricevuto',
          testo: 'Messaggio di Carol',
          creatoIl: 3000,
        },
      ],
    });

    const { container, store } = renderGroupConversation(
      {
        gruppo,
        presenze: { [aliceId]: true, [bobId]: true, [carolId]: true },
        onlineCount: 3,
        pronto: true,
        sonoCreatore: false,
      },
      true,
    );

    // When: registra i contatti con nickname locale per Alice e carica la bozza del gruppo
    act(() => {
      store.dispatch(
        contattoAssociato({
          tacitusId: aliceId,
          nickname: 'alice',
          online: true,
        }),
      );
      store.dispatch(
        contattoNicknameLocaleImpostato({
          tacitusId: aliceId,
          nicknameLocale: 'Alice Ufficio',
        }),
      );
      store.dispatch(
        contattoAssociato({
          tacitusId: carolId,
          nickname: 'carol',
          online: true,
        }),
      );
      store.dispatch(gruppoCreato(gruppo));
    });

    // Then: bolla di Alice mostra il nome locale, l'icona di rinomina e il title con l'originale; Carol no
    const senderLabels = Array.from(
      container.querySelectorAll('.group-message-sender'),
    );
    expect(senderLabels).toHaveLength(2);
    expect(
      senderLabels[0].querySelector('.group-message-sender-name')?.textContent,
    ).toBe('Alice Ufficio');
    expect(senderLabels[0].getAttribute('title')).toBe(
      'Alice Ufficio (originale: alice)',
    );
    expect(
      senderLabels[0].querySelector('.contact-renamed-icon'),
    ).not.toBeNull();

    expect(
      senderLabels[1].querySelector('.group-message-sender-name')?.textContent,
    ).toBe('carol');
    expect(senderLabels[1].getAttribute('title')).toBeNull();
    expect(senderLabels[1].querySelector('.contact-renamed-icon')).toBeNull();

    // Then: ReplyBanner e ReplyQuote risolvono il nickname locale di Alice
    expect(screen.getByText('Rispondi a Alice Ufficio')).toBeDefined();
    expect(document.querySelector('.reply-quote-author')?.textContent).toBe(
      'Alice Ufficio',
    );

    // When: apre il popover delle reazioni su gm-1
    fireEvent.click(screen.getByRole('button', { name: '👍 2' }));

    // Then: l'autore della reazione mostra il nickname locale
    const reactionPopover = within(
      document.querySelector('.reaction-details-popover') as HTMLElement,
    );
    expect(reactionPopover.getByText('Tu')).toBeDefined();
    expect(reactionPopover.getByText('Alice Ufficio')).toBeDefined();
    expect(reactionPopover.queryByText('alice')).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });

    // Then: la query @uff nel compositore trova Alice tramite nickname locale, mostra @alice con sottotitolo locale
    const mentionList = screen.getByRole('listbox', {
      name: 'Menziona un membro del gruppo',
    });
    const options = within(mentionList).getAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0].textContent).toContain('@alice');
    expect(
      options[0].querySelector('.mention-suggestion-sub')?.textContent,
    ).toBe('Alice Ufficio');

    // When: seleziona il suggerimento
    fireEvent.click(options[0]);

    // Then: inserisce nel testo la menzione canonica di protocollo (@alice ), mai il nickname locale
    expect(mockUseGruppi.aggiornaBozzaGruppo).toHaveBeenCalledWith(
      groupId,
      'Ciao @alice ',
    );
  });

  it('mostra PinnedMessageBanner e indicatore pin nei gruppi e invoca fissaMessaggioGruppo dal menu contestuale', () => {
    // Given: gruppo attivo e pronto con un messaggio fissato e uno non fissato
    mockUseGruppi.fissaMessaggioGruppo.mockClear();
    const gruppo = makeGroup({
      messaggi: [
        {
          id: 'gpin-1',
          mittenteId: aliceId,
          mittenteNickname: 'alice',
          direzione: 'ricevuto',
          testo: 'Regole del gruppo',
          creatoIl: 1_000,
        },
        {
          id: 'gpin-2',
          mittenteId: bobId,
          mittenteNickname: 'bob',
          direzione: 'inviato',
          testo: 'Nuova proposta',
          creatoIl: 2_000,
        },
      ],
      messaggiFissati: [
        { messageId: 'gpin-1', fissatoIl: 1_500, fissatoDa: aliceId },
      ],
    });
    renderGroupConversation(
      {
        gruppo,
        presenze: { [aliceId]: true, [bobId]: true },
        onlineCount: 2,
        pronto: true,
        sonoCreatore: false,
      },
      true,
    );

    // Then: banner fissato visibile e indicatore pin sulla bolla fissata
    expect(screen.getByText('Messaggio fissato')).toBeDefined();
    expect(document.querySelectorAll('.message-pin-indicator')).toHaveLength(1);

    // When: apre menu contestuale sul secondo messaggio e clicca "Fissa messaggio"
    fireEvent.contextMenu(
      document.querySelector('[data-message-id="gpin-2"]') as HTMLElement,
      { clientX: 80, clientY: 80 },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fissa messaggio' }));

    // Then
    expect(mockUseGruppi.fissaMessaggioGruppo).toHaveBeenCalledWith(
      groupId,
      'gpin-2',
      true,
    );
  });

  it('collega il pulsante microfono vocale nei gruppi attivi anche offline e lo disabilita in sola lettura', () => {
    // Given: gruppo attivo e relay online
    const { store } = renderGroupConversation(
      {
        gruppo: makeGroup(),
        presenze: { [aliceId]: true, [bobId]: true },
        onlineCount: 2,
        pronto: true,
        sonoCreatore: false,
      },
      true,
    );

    // Then: microfono vocale visibile e abilitato
    const micBtn = screen.getByRole('button', {
      name: 'Registra messaggio vocale',
    }) as HTMLButtonElement;
    expect(micBtn.disabled).toBe(false);

    // When il relay si disconnette
    act(() => {
      store.dispatch(relayDisconnesso());
    });
    // Then
    expect(micBtn.disabled).toBe(false);

    // When: gruppo in sola lettura (rimosso) anche con relay online -> disabilitato
    cleanup();
    renderGroupConversation(
      {
        gruppo: makeGroup({ stato: 'rimosso' }),
        presenze: {},
        onlineCount: 0,
        pronto: false,
        sonoCreatore: false,
      },
      true,
    );
    expect(
      (
        screen.getByRole('button', {
          name: 'Registra messaggio vocale',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('mostra pulsanti chiamata di gruppo, GroupCallActiveBar per unirsi e CallStage con nomi risolti quando nella chiamata', () => {
    // Given: CallManager mock registrato e gruppo attivo pronto con relay online
    const entraChiamataGruppo = vi.fn(async () => true);
    const alternaMicrofono = vi.fn(async () => undefined);
    const terminaChiamata = vi.fn();
    registerCallManager({
      entraChiamataGruppo,
      alternaMicrofono,
      alternaWebcam: vi.fn(async () => undefined),
      cambiaDispositivoAudio: vi.fn(async () => undefined),
      cambiaDispositivoVideo: vi.fn(async () => undefined),
      elencaDispositivi: vi.fn(async () => ({
        audioInputs: [],
        videoInputs: [],
      })),
      impostaVistaEspansaMobile: vi.fn(),
      terminaChiamata,
      subscribeStreams: () => () => {},
      getStreamsVersion: () => 0,
      getLocalStream: () => undefined,
      getRemoteStream: () => undefined,
    } as unknown as CallCoordinator);

    const { store } = renderGroupConversation(
      {
        gruppo: makeGroup(),
        presenze: { [aliceId]: true, [bobId]: true },
        onlineCount: 2,
        pronto: true,
        sonoCreatore: false,
      },
      true,
    );

    // Then: pulsanti intestazione abilitati
    const headerAudioBtn = screen.getByRole('button', {
      name: 'Avvia chiamata vocale di gruppo',
    }) as HTMLButtonElement;
    const headerVideoBtn = screen.getByRole('button', {
      name: 'Avvia videochiamata di gruppo',
    }) as HTMLButtonElement;
    expect(headerAudioBtn.disabled).toBe(false);
    expect(headerVideoBtn.disabled).toBe(false);

    // When: clicca i pulsanti nell'intestazione
    fireEvent.click(headerAudioBtn);
    fireEvent.click(headerVideoBtn);
    expect(entraChiamataGruppo).toHaveBeenNthCalledWith(1, groupId, {
      video: false,
    });
    expect(entraChiamataGruppo).toHaveBeenNthCalledWith(2, groupId, {
      video: true,
    });

    // When: arriva uno stato stanza di gruppo attiva (Alice già in chiamata)
    act(() => {
      store.dispatch(
        contattoAssociato({
          tacitusId: aliceId,
          nickname: 'alice',
          online: true,
        }),
      );
      store.dispatch(
        contattoNicknameLocaleImpostato({
          tacitusId: aliceId,
          nicknameLocale: 'Alice Progetto',
        }),
      );
      store.dispatch(
        statoChiamataGruppoImpostato({
          groupId,
          participants: [
            { tacitusId: aliceId, deviceId: 'dev-alice', video: false },
          ],
        }),
      );
    });

    // Then: GroupCallActiveBar appare e permette di unirsi in audio o video
    const activeBar = screen.getByRole('region', {
      name: 'Chiamata vocale attiva nel gruppo',
    });
    expect(activeBar.textContent).toContain('1 partecipante');
    fireEvent.click(
      within(activeBar).getByRole('button', { name: 'Unisciti' }),
    );
    fireEvent.click(
      within(activeBar).getByRole('button', { name: 'Con video' }),
    );
    expect(entraChiamataGruppo).toHaveBeenNthCalledWith(3, groupId, {
      video: false,
    });
    expect(entraChiamataGruppo).toHaveBeenNthCalledWith(4, groupId, {
      video: true,
    });

    // When: l'utente entra nella chiamata di gruppo
    const aliceKey = chiavePartecipanteChiamata(aliceId, 'dev-alice');
    act(() => {
      store.dispatch(
        chiamataAvviata({
          callId: 'grp-call-1',
          scopeKind: 'gruppo',
          scopeId: groupId,
          stato: 'attiva',
          videoLocale: false,
          audioMuto: false,
          parlandoLocale: false,
          modalitaE2ee: 'sframe-dtls',
          epocaChiave: 0,
          iniziataIl: 1_000,
          connessaIl: 1_000,
          partecipanti: {
            [aliceKey]: {
              chiave: aliceKey,
              tacitusId: aliceId,
              deviceId: 'dev-alice',
              video: false,
              audioMuto: false,
              parlando: false,
              connesso: true,
            },
          },
          vistaEspansaMobile: false,
        }),
      );
    });

    // Then: CallStage sostituisce GroupCallActiveBar, risolve il nome locale di Alice e collega i controlli
    expect(
      screen.queryByRole('region', {
        name: 'Chiamata vocale attiva nel gruppo',
      }),
    ).toBeNull();
    const stage = screen.getByRole('region', { name: 'Chiamata con Olivetti' });
    expect(stage.textContent).toContain('Alice Progetto');
    expect(stage.textContent).toContain('bob (Tu)');
    expect(headerAudioBtn.disabled).toBe(true);
    fireEvent.click(
      screen.getByRole('button', { name: 'Disattiva microfono' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Termina chiamata' }));
    expect(alternaMicrofono).toHaveBeenCalledTimes(1);
    expect(terminaChiamata).toHaveBeenCalledWith('hangup');

    // When: regola il volume di Alice Progetto dal riquadro remoto del gruppo
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Regola volume di Alice Progetto (100%)',
      }),
    );
    fireEvent.change(
      screen.getByRole('slider', { name: 'Volume di Alice Progetto' }),
      { target: { value: '170' } },
    );

    // Then: aggiorna volumiPartecipanti nello store Redux (indicizzato per identità tacitusId)
    expect(store.getState().chiamate.volumiPartecipanti[aliceId]).toBe(170);

    // When: apre il menu contestuale sul riquadro remoto nel gruppo e sceglie Adatta al riquadro
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Opzioni riquadro di Alice Progetto',
      }),
    );
    fireEvent.click(
      screen.getByRole('menuitem', { name: 'Adatta al riquadro' }),
    );

    // Then: aggiorna adattamentoVideoPartecipanti nello store Redux
    expect(
      store.getState().chiamate.adattamentoVideoPartecipanti[aliceId],
    ).toBe('contain');
  });

  it('mostra SiblingCallBanner al posto di GroupCallActiveBar quando un proprio dispositivo gemello è già nella chiamata di gruppo', () => {
    // Given: Bob è già nella chiamata di gruppo da un altro proprio dispositivo ("Desktop")
    const uniscitiChiamataAltroDispositivo = vi.fn(async () => true);
    registerCallManager({
      entraChiamataGruppo: vi.fn(async () => true),
      uniscitiChiamataAltroDispositivo,
      alternaMicrofono: vi.fn(async () => undefined),
      alternaWebcam: vi.fn(async () => undefined),
      terminaChiamata: vi.fn(),
      subscribeStreams: () => () => {},
      getStreamsVersion: () => 0,
      getLocalStream: () => undefined,
      getRemoteStream: () => undefined,
    } as unknown as CallCoordinator);

    const { store } = renderGroupConversation(
      {
        gruppo: makeGroup(),
        presenze: { [aliceId]: true, [bobId]: true },
        onlineCount: 2,
        pronto: true,
        sonoCreatore: false,
      },
      true,
    );

    // When: il roster di gruppo include un dispositivo gemello di Bob + Alice
    act(() => {
      store.dispatch(dispositivoLocaleImpostato('dev-phone'));
      store.dispatch(
        dispositivoCollegatoAggiunto({
          deviceId: 'dev-desktop',
          label: 'Desktop',
          devicePublicKey: 'pk-desktop',
          epoch: 1,
          online: true,
        }),
      );
      store.dispatch(
        statoChiamataGruppoImpostato({
          groupId,
          participants: [
            { tacitusId: bobId, deviceId: 'dev-desktop', video: false },
            { tacitusId: aliceId, deviceId: 'dev-alice', video: true },
          ],
        }),
      );
    });

    // Then: mostra SiblingCallBanner (non GroupCallActiveBar) con 2 partecipanti e disabilita i pulsanti chiamata header
    expect(
      screen.queryByRole('region', {
        name: 'Chiamata vocale attiva nel gruppo',
      }),
    ).toBeNull();
    expect(
      screen.getByText('Chiamata attiva su Desktop · 2 partecipanti'),
    ).toBeDefined();
    expect(
      (
        screen.getByRole('button', {
          name: 'Avvia chiamata vocale di gruppo',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    // When: clicca Trasferisci e Aggiungi questo dispositivo
    fireEvent.click(
      screen.getByRole('button', { name: 'Trasferisci su questo dispositivo' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Aggiungi questo dispositivo' }),
    );

    // Then: invoca uniscitiChiamataAltroDispositivo con deviceId del gemello e modalità transfer/companion
    expect(uniscitiChiamataAltroDispositivo).toHaveBeenNthCalledWith(
      1,
      'dev-desktop',
      'transfer',
    );
    expect(uniscitiChiamataAltroDispositivo).toHaveBeenNthCalledWith(
      2,
      'dev-desktop',
      'companion',
    );
  });
});

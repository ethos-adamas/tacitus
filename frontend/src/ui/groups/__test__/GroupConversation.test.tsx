import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import {
  relayConnesso,
  relayDisconnesso,
} from '../../../application/store/eventi';
import { createTestStore } from '../../../application/store/store';
import type { GroupId, Gruppo } from '../../../domain/gruppi';
import { parseTacitusId, type TacitusId } from '../../../domain/tacitusId';
import { contactField } from '../../contacts/contactField';
import GroupConversation from '../GroupConversation';

const mockUseGruppi = vi.hoisted(() => ({
  aggiornaBozzaGruppo: vi.fn(),
  annullaInvito: vi.fn(),
  eliminaCronologiaLocale: vi.fn(),
  eliminaGruppo: vi.fn(),
  esciDalGruppo: vi.fn(),
  gruppoAttivo: undefined as
    | {
        gruppo: Gruppo;
        presenze: Record<TacitusId, boolean>;
        onlineCount: number;
        pronto: boolean;
        sonoCreatore: boolean;
      }
    | undefined,
  inviaMessaggioGruppo: vi.fn(),
  invitaContatto: vi.fn(),
  rimuoviMembro: vi.fn(),
  selezionaGruppo: vi.fn(),
}));

vi.mock('../../../application/hooks/useGruppi', () => ({
  useGruppi: () => mockUseGruppi,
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
  if (relayOnline) {
    store.dispatch(relayConnesso());
  } else {
    store.dispatch(relayDisconnesso());
  }
  return render(
    <Provider store={store}>
      <GroupConversation />
    </Provider>,
  );
};

describe('GroupConversation', () => {
  afterEach(() => {
    cleanup();
    mockUseGruppi.gruppoAttivo = undefined;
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

  it('apre GroupSettingsDialog cliccando sia il nome del Gruppo sia il pulsante 3 puntini e gestisce Indietro', () => {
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
    expect(screen.getByRole('dialog')).toBeDefined();
    expect(screen.getByText('Impostazioni del Gruppo')).toBeDefined();

    // When: chiude e clicca i 3 puntini
    fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'Impostazioni del Gruppo' }),
    );

    // Then
    expect(screen.getByRole('dialog')).toBeDefined();

    // When: chiude e preme Indietro
    fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
    fireEvent.click(
      screen.getByRole('button', { name: 'Torna alle Conversazioni' }),
    );

    // Then
    expect(mockUseGruppi.selezionaGruppo).toHaveBeenCalledWith(undefined);
  });

  it('nasconde il controllo foto e disabilita il compositore quando si è soli online', () => {
    // Given / When
    const { container } = renderGroupConversation({
      gruppo: makeGroup(),
      presenze: { [bobId]: true },
      onlineCount: 1,
      pronto: false,
      sonoCreatore: false,
    });

    // Then
    expect(screen.getByText('Solo tu online')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Aggiungi foto' })).toBeNull();
    expect(container.querySelector('[data-photo-dropzone]')).toBeNull();
    const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(true);
    expect(textarea.placeholder).toBe('In attesa di altri membri online');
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
    expect(screen.getByText('Sei stato rimosso dal Gruppo')).toBeDefined();
    expect(screen.getByRole('status').textContent).toContain(
      'Sei stato rimosso dal Gruppo',
    );
    expect(
      (screen.getByLabelText('Messaggio') as HTMLTextAreaElement).disabled,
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
    expect(
      screen.getByText('Il Gruppo è stato eliminato dal Creatore'),
    ).toBeDefined();
    expect(screen.getByRole('status').textContent).toContain(
      'Il Gruppo è stato eliminato dal Creatore',
    );
    expect(
      (screen.getByLabelText('Messaggio') as HTMLTextAreaElement).disabled,
    ).toBe(true);
  });

  it('abilita il compositore del Gruppo quando il relay è online e SenderKey è distribuita anche se gli altri membri sono offline', () => {
    // Given / When: solo noi online ma SenderKey già distribuita e relay online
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
    expect(textarea.placeholder).toBe(
      'Scrivi un messaggio (consegna al rientro dei membri)',
    );

    cleanup();

    // When: relay non connesso -> compositore disabilitato anche se pronto è true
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
    expect(offlineTextarea.disabled).toBe(true);
  });
});

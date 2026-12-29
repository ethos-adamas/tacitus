import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contattoAssociato } from '../../../application/store/eventi';
import { createTestStore } from '../../../application/store/store';
import { parseTacitusId } from '../../../domain/tacitusId';
import AttachmentMenu from '../AttachmentMenu';

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;

  constructor(
    type: string,
    init: MouseEventInit & {
      pointerId?: number;
      pointerType?: string;
      isPrimary?: boolean;
    } = {},
  ) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? 'mouse';
    this.isPrimary = init.isPrimary ?? true;
  }
}

const ALICE_ID = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const BOB_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

const renderAttachmentMenu = (
  props: Partial<React.ComponentProps<typeof AttachmentMenu>> = {},
) => {
  const store = createTestStore();
  store.dispatch(
    contattoAssociato({
      tacitusId: ALICE_ID,
      nickname: 'alice',
      online: true,
      peerFeatures: ['reconnect_receipt'],
    }),
  );
  const onFiles = vi.fn();
  const onFile = vi.fn();
  const view = render(
    <Provider store={store}>
      <AttachmentMenu
        photosDisabled={false}
        onFiles={onFiles}
        filesDisabled={false}
        onFile={onFile}
        shareContact={{
          scope: 'contatto',
          targetId: BOB_ID,
          disabled: false,
        }}
        {...props}
      />
    </Provider>,
  );
  return { onFile, onFiles, store, ...view };
};

describe('AttachmentMenu', () => {
  beforeEach(() => {
    vi.stubGlobal('PointerEvent', TestPointerEvent);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('mantiene sempre montati gli input file, apre Foto/File senza smontarli e apre la modale Contatto fuori dal popover', () => {
    // Given
    const { onFile, onFiles } = renderAttachmentMenu();
    const trigger = screen.getByRole('button', { name: 'Allega' });
    const photoInput = screen.getByLabelText('Scegli foto') as HTMLInputElement;
    const fileInput = screen.getByLabelText('Scegli file') as HTMLInputElement;
    const photoClickSpy = vi.spyOn(photoInput, 'click');
    const fileClickSpy = vi.spyOn(fileInput, 'click');

    // Then: menu chiuso di default ma gli input nascosti sono già nel DOM
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('title')).toBe('Allega');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(photoInput.isConnected).toBe(true);
    expect(fileInput.isConnected).toBe(true);

    // When: apre il menu e clicca Foto
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('menu')).toBeDefined();
    const photoItem = screen.getByRole('menuitem', { name: 'Aggiungi foto' });
    expect(photoItem.textContent).toBe('Foto');
    fireEvent.click(photoItem);

    // Then: chiude il popover, invoca click sull'input senza smontarlo e consegna i file selezionati
    expect(screen.queryByRole('menu')).toBeNull();
    expect(photoClickSpy).toHaveBeenCalledTimes(1);
    expect(photoInput.isConnected).toBe(true);
    const photo = new File(['img'], 'vacanza.png', { type: 'image/png' });
    fireEvent.change(photoInput, { target: { files: [photo] } });
    expect(onFiles).toHaveBeenCalledWith([photo]);

    // When: riapre il menu e clicca File
    fireEvent.click(trigger);
    const fileItem = screen.getByRole('menuitem', { name: 'Allega file' });
    expect(fileItem.textContent).toBe('File');
    fireEvent.click(fileItem);

    // Then: chiude il popover, invoca click sull'input file senza smontarlo e consegna il file
    expect(screen.queryByRole('menu')).toBeNull();
    expect(fileClickSpy).toHaveBeenCalledTimes(1);
    expect(fileInput.isConnected).toBe(true);
    const doc = new File(['pdf'], 'contratto.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [doc] } });
    expect(onFile).toHaveBeenCalledWith(doc);

    // When: riapre il menu e clicca Contatto
    fireEvent.click(trigger);
    const contactItem = screen.getByRole('menuitem', {
      name: 'Condividi contatto',
    });
    expect(contactItem.textContent).toBe('Contatto');
    fireEvent.click(contactItem);

    // Then: il popover si chiude e la modale Condividi un contatto resta aperta e fruibile
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('dialog')).toBeDefined();
    expect(screen.getByText('Condividi un contatto')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Inoltra alice' })).toBeDefined();
  });

  it('controlla i video selezionati e invia in ordine con didascalia sul primo', async () => {
    // Given
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:clip');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const onFile = vi.fn();
    renderAttachmentMenu({ onFile });
    const file = new File(['clip'], 'prova.mp4', { type: 'video/mp4' });
    const second = new File(['altra clip'], 'secondo.mp4', {
      type: 'video/mp4',
    });
    const picker = screen.getByLabelText('Scegli video') as HTMLInputElement;
    expect(picker.multiple).toBe(true);
    // When
    fireEvent.change(picker, {
      target: { files: [file, second] },
    });
    expect(onFile).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Didascalia'), {
      target: { value: 'Da vedere' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Invia' }));
    // Then
    await waitFor(() => expect(onFile).toHaveBeenCalledTimes(2));
    expect(onFile).toHaveBeenNthCalledWith(1, file, 'Da vedere', 'video');
    expect(onFile).toHaveBeenNthCalledWith(2, second, undefined, 'video');
  });

  it('omette Contatto quando shareContact non è passato e rispetta photoTitle/fileTitle (Messaggi salvati)', () => {
    // Given
    renderAttachmentMenu({
      shareContact: undefined,
      photoTitle: 'Salva foto',
      fileTitle: 'Salva file',
    });

    // When
    fireEvent.click(screen.getByRole('button', { name: 'Allega' }));

    // Then
    const items = screen.getAllByRole('menuitem');
    expect(screen.getByRole('menuitem', { name: 'Video' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Fotocamera' })).toBeDefined();
    expect(
      screen.getByRole('menuitem', { name: 'Adesivi e GIF' }),
    ).toBeDefined();
    expect(items[0].getAttribute('title')).toBe('Salva foto');
    expect(items[1].getAttribute('title')).toBe('Salva file');
    expect(
      screen.queryByRole('menuitem', { name: 'Condividi contatto' }),
    ).toBeNull();
  });

  it('su desktop (mouse) apre al passaggio, resta aperto spostandosi sul popover, attende 140ms prima di chiudere e annulla su rientro/focus/unmount', () => {
    // Given
    vi.useFakeTimers();
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
    const { container, unmount } = renderAttachmentMenu();
    const menuRoot = container.querySelector('.attachment-menu')!;
    const trigger = screen.getByRole('button', { name: 'Allega' });

    // When: il puntatore mouse entra su .attachment-menu
    fireEvent.pointerEnter(menuRoot, { pointerType: 'mouse' });

    // Then: il menu si apre
    expect(screen.getByRole('menu')).toBeDefined();

    // When: il puntatore lascia momentaneamente il contenitore
    fireEvent.pointerLeave(menuRoot, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(100);
    });

    // Then: ancora aperto entro la finestra di grazia di 140ms
    expect(screen.getByRole('menu')).toBeDefined();

    // When: il puntatore rientra prima dei 140ms (es. passando al popover)
    fireEvent.pointerEnter(menuRoot, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(200);
    });

    // Then: resta aperto perché il timer di chiusura è stato annullato
    expect(screen.getByRole('menu')).toBeDefined();

    // When: lascia di nuovo e riceve focus prima della scadenza dei 140ms
    fireEvent.pointerLeave(menuRoot, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(80);
    });
    fireEvent.focus(trigger);
    act(() => {
      vi.advanceTimersByTime(200);
    });

    // Then: resta aperto perché onFocus ha annullato il timer
    expect(screen.getByRole('menu')).toBeDefined();

    // When: lascia e attende gli interi 140ms
    fireEvent.pointerLeave(menuRoot, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(139);
    });
    expect(screen.getByRole('menu')).toBeDefined();
    act(() => {
      vi.advanceTimersByTime(1);
    });

    // Then: il menu si chiude
    expect(screen.queryByRole('menu')).toBeNull();

    // When: riapre con hover, avvia timer di chiusura e smonta il componente
    fireEvent.pointerEnter(menuRoot, { pointerType: 'mouse' });
    fireEvent.pointerLeave(menuRoot, { pointerType: 'mouse' });
    clearTimeoutSpy.mockClear();
    unmount();

    // Then: il timer pendente viene pulito all'unmount
    expect(clearTimeoutSpy).toHaveBeenCalled();
  });

  it('su desktop fissa il menu aperto al primo click dopo hover e lo chiude al click successivo', () => {
    // Given
    vi.useFakeTimers();
    const { container } = renderAttachmentMenu();
    const menuRoot = container.querySelector('.attachment-menu')!;
    const trigger = screen.getByRole('button', { name: 'Allega' });

    // When: il menu si apre su hover e l'utente clicca subito la graffetta con il mouse
    fireEvent.pointerEnter(menuRoot, { pointerType: 'mouse' });
    expect(screen.getByRole('menu')).toBeDefined();
    fireEvent.pointerDown(trigger, { pointerType: 'mouse' });
    fireEvent.click(trigger);

    // Then: il menu resta fissato aperto anche se il puntatore si sposta via
    fireEvent.pointerLeave(menuRoot, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByRole('menu')).toBeDefined();

    // When: l'utente clicca una seconda volta la graffetta
    fireEvent.pointerDown(trigger, { pointerType: 'mouse' });
    fireEvent.click(trigger);

    // Then: il menu si chiude
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('su mobile (touch) ignora pointerEnter/pointerLeave, alterna con tap e chiude con pointerdown esterno', () => {
    // Given
    vi.useFakeTimers();
    const { container } = renderAttachmentMenu();
    const menuRoot = container.querySelector('.attachment-menu')!;
    const trigger = screen.getByRole('button', { name: 'Allega' });

    // When: eventi pointerEnter touch (sintetici)
    fireEvent.pointerEnter(menuRoot, { pointerType: 'touch' });

    // Then: non apre il menu
    expect(screen.queryByRole('menu')).toBeNull();

    // When: tap touch sul pulsante graffetta
    fireEvent.pointerDown(trigger, { pointerType: 'touch' });
    fireEvent.click(trigger);

    // Then: il menu si apre e ignora pointerLeave touch
    expect(screen.getByRole('menu')).toBeDefined();
    fireEvent.pointerLeave(menuRoot, { pointerType: 'touch' });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByRole('menu')).toBeDefined();

    // When: secondo tap sul pulsante graffetta
    fireEvent.pointerDown(trigger, { pointerType: 'touch' });
    fireEvent.click(trigger);

    // Then: il menu si chiude
    expect(screen.queryByRole('menu')).toBeNull();

    // When: riapre con tap e tocca fuori dal menu
    fireEvent.pointerDown(trigger, { pointerType: 'touch' });
    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeDefined();
    fireEvent.pointerDown(document.body, { pointerType: 'touch' });

    // Then: il menu si chiude
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('mantiene abilitata la graffetta con contatto offline se Contatto è attivo, e la disabilita quando tutte le voci sono disabilitate', () => {
    // Given: contatto 1:1 offline (Foto e File disabilitati, Contatto abilitato)
    const offlineTitle =
      'Le foto possono essere inviate quando il contatto è online';
    const { container } = renderAttachmentMenu({
      photosDisabled: true,
      filesDisabled: true,
      photoTitle: offlineTitle,
      fileTitle: offlineTitle,
      shareContact: {
        scope: 'contatto',
        targetId: BOB_ID,
        disabled: false,
      },
    });
    const trigger = screen.getByRole('button', {
      name: 'Allega',
    }) as HTMLButtonElement;

    // Then: la graffetta è abilitata
    expect(trigger.disabled).toBe(false);

    // When: apre il menu
    fireEvent.click(trigger);

    // Then: Foto e File sono disabilitati con tooltip, Contatto resta abilitato e apre la modale
    const photoItem = screen.getByRole('menuitem', {
      name: 'Aggiungi foto',
    }) as HTMLButtonElement;
    const fileItem = screen.getByRole('menuitem', {
      name: 'Allega file',
    }) as HTMLButtonElement;
    const contactItem = screen.getByRole('menuitem', {
      name: 'Condividi contatto',
    }) as HTMLButtonElement;
    expect(photoItem.disabled).toBe(true);
    expect(photoItem.title).toBe(offlineTitle);
    expect(fileItem.disabled).toBe(true);
    expect(fileItem.title).toBe(offlineTitle);
    expect(contactItem.disabled).toBe(false);

    fireEvent.click(contactItem);
    expect(screen.getByRole('dialog')).toBeDefined();

    // Given: tutte le voci disabilitate (es. gruppo rimosso o contatto da riattivare)
    cleanup();
    const disabledView = renderAttachmentMenu({
      photosDisabled: true,
      filesDisabled: true,
      shareContact: {
        scope: 'contatto',
        targetId: BOB_ID,
        disabled: true,
      },
    });
    const disabledTrigger = screen.getByRole('button', {
      name: 'Allega',
    }) as HTMLButtonElement;

    // Then: la graffetta è disabilitata e non si apre né con hover né con click
    expect(disabledTrigger.disabled).toBe(true);
    fireEvent.pointerEnter(
      disabledView.container.querySelector('.attachment-menu')!,
      { pointerType: 'mouse' },
    );
    fireEvent.click(disabledTrigger);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(container.isConnected).toBe(false);
  });

  it('supporta navigazione da tastiera (Enter, Space, ArrowDown, ArrowUp, Home, End, Escape con ritorno focus) e salta voci disabilitate', () => {
    // Given
    renderAttachmentMenu();
    const trigger = screen.getByRole('button', { name: 'Allega' });
    trigger.focus();

    // When: Enter sul trigger apre il menu, Enter di nuovo lo chiude
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(screen.getByRole('menu')).toBeDefined();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(screen.queryByRole('menu')).toBeNull();

    // When: Space apre il menu, poi ArrowDown/ArrowUp/End/Home navigano le voci
    fireEvent.keyDown(trigger, { key: ' ' });
    expect(screen.getByRole('menu')).toBeDefined();

    const photoItem = screen.getByRole('menuitem', { name: 'Aggiungi foto' });
    const fileItem = screen.getByRole('menuitem', { name: 'Allega file' });
    const contactItem = screen.getByRole('menuitem', {
      name: 'Condividi contatto',
    });

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(photoItem);

    fireEvent.keyDown(photoItem, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(fileItem);

    fireEvent.keyDown(fileItem, { key: 'End' });
    expect(document.activeElement).toBe(contactItem);

    fireEvent.keyDown(contactItem, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(photoItem);

    fireEvent.keyDown(photoItem, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(contactItem);

    fireEvent.keyDown(contactItem, { key: 'Home' });
    expect(document.activeElement).toBe(photoItem);

    // When: Escape chiude il menu e riporta il focus sulla graffetta
    fireEvent.keyDown(photoItem, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Given: con Foto e File disabilitati, ArrowDown salta direttamente a Contatto
    cleanup();
    renderAttachmentMenu({
      photosDisabled: true,
      filesDisabled: true,
      shareContact: {
        scope: 'contatto',
        targetId: BOB_ID,
        disabled: false,
      },
    });
    const offlineTrigger = screen.getByRole('button', { name: 'Allega' });
    offlineTrigger.focus();

    // When: ArrowDown sul trigger chiuso apre e focalizza la sola voce abilitata (Contatto)
    fireEvent.keyDown(offlineTrigger, { key: 'ArrowDown' });
    const enabledContact = screen.getByRole('menuitem', {
      name: 'Condividi contatto',
    });
    expect(document.activeElement).toBe(enabledContact);
  });

  it('ripristina il focus sulla graffetta alla chiusura della modale Contatto e chiude la modale se shareContact diventa disabilitato', async () => {
    // Given: menu aperto e modale Condividi un contatto aperta
    const { rerender, store } = renderAttachmentMenu();
    const trigger = screen.getByRole('button', { name: 'Allega' });

    fireEvent.click(trigger);
    fireEvent.click(
      screen.getByRole('menuitem', { name: 'Condividi contatto' }),
    );
    expect(screen.getByRole('dialog')).toBeDefined();

    // When: chiude la modale tramite il pulsante Chiudi
    fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);

    // Then: la modale si chiude e il focus torna alla graffetta (non a document.body)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    // When: riapre la modale Contatto e shareContact.disabled diventa true (es. gruppo rimosso)
    fireEvent.click(trigger);
    fireEvent.click(
      screen.getByRole('menuitem', { name: 'Condividi contatto' }),
    );
    expect(screen.getByRole('dialog')).toBeDefined();

    rerender(
      <Provider store={store}>
        <AttachmentMenu
          photosDisabled={false}
          onFiles={vi.fn()}
          filesDisabled={false}
          onFile={vi.fn()}
          shareContact={{
            scope: 'contatto',
            targetId: BOB_ID,
            disabled: true,
          }}
        />
      </Provider>,
    );

    // Then: la modale si chiude subito e non si riapre se shareContact torna abilitato
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(
      <Provider store={store}>
        <AttachmentMenu
          photosDisabled={false}
          onFiles={vi.fn()}
          filesDisabled={false}
          onFile={vi.fn()}
          shareContact={{
            scope: 'contatto',
            targetId: BOB_ID,
            disabled: false,
          }}
        />
      </Provider>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('non ruba il focus dalla textarea quando il menu aperto con hover viene chiuso con Escape', () => {
    // Given: una textarea focalizzata fuori dal menu allegati
    const store = createTestStore();
    const { container } = render(
      <Provider store={store}>
        <div>
          <AttachmentMenu
            photosDisabled={false}
            onFiles={vi.fn()}
            filesDisabled={false}
            onFile={vi.fn()}
            shareContact={{
              scope: 'contatto',
              targetId: BOB_ID,
              disabled: false,
            }}
          />
          <textarea aria-label="Messaggio" />
        </div>
      </Provider>,
    );
    const textarea = screen.getByLabelText('Messaggio');
    const menuRoot = container.querySelector('.attachment-menu')!;
    textarea.focus();
    expect(document.activeElement).toBe(textarea);

    // When: il menu viene aperto via mouse hover mentre la textarea ha focus, poi si preme Escape
    fireEvent.pointerEnter(menuRoot, { pointerType: 'mouse' });
    expect(screen.getByRole('menu')).toBeDefined();
    fireEvent.keyDown(document, { key: 'Escape' });

    // Then: il menu si chiude e il focus resta nella textarea
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(textarea);
  });
});

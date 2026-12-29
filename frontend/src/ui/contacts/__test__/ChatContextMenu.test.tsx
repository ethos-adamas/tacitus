import { type MouseEvent as ReactMouseEvent } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VoceChatElenco } from '../../../application/store/selectors';
import { chiaveChatContatto } from '../../../domain/elencoChat';
import { parseTacitusId } from '../../../domain/tacitusId';
import ChatContextMenu, { type ChatContextTarget } from '../ChatContextMenu';
import { useChatContextTrigger } from '../useChatContextTrigger';

const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const bobKey = chiaveChatContatto(bobId);

describe('ChatContextMenu', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('mostra Fissa in alto per una chat non fissata e chiude dopo il click restituendo il focus alla riga', () => {
    // Given
    const triggerButton = document.createElement('button');
    triggerButton.textContent = 'Bob';
    document.body.appendChild(triggerButton);
    const onTogglePin = vi.fn();
    const onReorder = vi.fn();
    const onClose = vi.fn();
    const target: ChatContextTarget = {
      chiave: bobKey,
      label: 'Bob',
      fissata: false,
      pinnedIndex: -1,
      pinnedCount: 0,
      x: 120,
      y: 140,
      triggerEl: triggerButton,
    };

    try {
      // When
      render(
        <ChatContextMenu
          target={target}
          onTogglePin={onTogglePin}
          onReorder={onReorder}
          onClose={onClose}
        />,
      );

      // Then
      const menu = screen.getByRole('menu', { name: 'Azioni per Bob' });
      expect(menu).toBeDefined();
      const pinItem = screen.getByRole('menuitem', { name: 'Fissa in alto' });
      expect(screen.queryByRole('menuitem', { name: 'Sposta su' })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: 'Sposta giù' })).toBeNull();

      // When: clicca Fissa in alto
      fireEvent.click(pinItem);

      // Then
      expect(onTogglePin).toHaveBeenCalledWith(bobKey);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(triggerButton);
    } finally {
      triggerButton.remove();
    }
  });

  it('mostra Rimuovi dai fissati e Sposta su/giù con stati disabilitati ai bordi e chiude su Escape, scroll e pointerdown esterno', () => {
    // Given
    const triggerButton = document.createElement('button');
    triggerButton.textContent = 'Bob';
    document.body.appendChild(triggerButton);
    const onTogglePin = vi.fn();
    const onReorder = vi.fn();
    const onClose = vi.fn();
    const firstPinnedTarget: ChatContextTarget = {
      chiave: bobKey,
      label: 'Bob',
      fissata: true,
      pinnedIndex: 0,
      pinnedCount: 2,
      x: 40,
      y: 60,
      triggerEl: triggerButton,
    };

    try {
      // When: chat fissata in prima posizione (0 di 2)
      const { rerender } = render(
        <ChatContextMenu
          target={firstPinnedTarget}
          onTogglePin={onTogglePin}
          onReorder={onReorder}
          onClose={onClose}
        />,
      );

      // Then: Sposta su disabilitato, Sposta giù abilitato
      const moveUp = screen.getByRole('menuitem', {
        name: 'Sposta su',
      }) as HTMLButtonElement;
      const moveDown = screen.getByRole('menuitem', {
        name: 'Sposta giù',
      }) as HTMLButtonElement;
      expect(
        screen.getByRole('menuitem', { name: 'Rimuovi dai fissati' }),
      ).toBeDefined();
      expect(moveUp.disabled).toBe(true);
      expect(moveDown.disabled).toBe(false);

      // When: clicca Sposta giù
      fireEvent.click(moveDown);
      expect(onReorder).toHaveBeenCalledWith(bobKey, 1);
      expect(onClose).toHaveBeenCalledTimes(1);

      // When: riapre in ultima posizione (1 di 2) e preme Escape
      onClose.mockClear();
      rerender(
        <ChatContextMenu
          target={{ ...firstPinnedTarget, pinnedIndex: 1 }}
          onTogglePin={onTogglePin}
          onReorder={onReorder}
          onClose={onClose}
        />,
      );
      expect(
        (
          screen.getByRole('menuitem', {
            name: 'Sposta giù',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
      expect(
        (
          screen.getByRole('menuitem', {
            name: 'Sposta su',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false);

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(triggerButton);

      // When: scroll esterno
      onClose.mockClear();
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(onClose).toHaveBeenCalledTimes(1);

      // When: pointerdown esterno
      onClose.mockClear();
      fireEvent.pointerDown(document.body);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      triggerButton.remove();
    }
  });

  it('mantiene il menu dentro i margini del viewport (12px)', () => {
    // Given
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(320);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(240);
    const target: ChatContextTarget = {
      chiave: bobKey,
      label: 'Bob',
      fissata: false,
      pinnedIndex: -1,
      pinnedCount: 0,
      x: 315,
      y: 235,
      triggerEl: null,
    };

    // When
    render(
      <ChatContextMenu
        target={target}
        onTogglePin={vi.fn()}
        onReorder={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Then: coordinate clampate dentro [12, viewport - dimensione - 12]
    const menu = screen.getByRole('menu', { name: 'Azioni per Bob' });
    const left = Number.parseFloat(menu.style.left);
    const top = Number.parseFloat(menu.style.top);
    expect(left).toBeGreaterThanOrEqual(12);
    expect(top).toBeGreaterThanOrEqual(12);
    expect(left).toBeLessThanOrEqual(320 - 12);
    expect(top).toBeLessThanOrEqual(240 - 12);
  });

  it('non ruba il focus da un menuitem quando target si aggiorna per eventi in background della sidebar', () => {
    // Given
    const triggerButton = document.createElement('button');
    triggerButton.textContent = 'Bob';
    document.body.appendChild(triggerButton);
    const onClose = vi.fn();
    const initialTarget: ChatContextTarget = {
      chiave: bobKey,
      label: 'Bob',
      fissata: true,
      pinnedIndex: 0,
      pinnedCount: 2,
      x: 40,
      y: 60,
      triggerEl: triggerButton,
    };

    try {
      const { rerender } = render(
        <ChatContextMenu
          target={initialTarget}
          onTogglePin={vi.fn()}
          onReorder={vi.fn()}
          onClose={onClose}
        />,
      );

      // When: l'utente sposta il focus sul menuitem "Sposta giù"
      const moveDownItem = screen.getByRole('menuitem', { name: 'Sposta giù' });
      moveDownItem.focus();
      expect(document.activeElement).toBe(moveDownItem);

      // When: arriva un aggiornamento in background (nuovo oggetto target con stessa chiave)
      rerender(
        <ChatContextMenu
          target={{ ...initialTarget }}
          onTogglePin={vi.fn()}
          onReorder={vi.fn()}
          onClose={onClose}
        />,
      );

      // Then: il focus resta su "Sposta giù" e NON viene rubato dal contenitore del menu
      expect(document.activeElement).toBe(moveDownItem);

      // When: preme Escape -> chiude e ripristina il focus alla riga di origine
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(triggerButton);
    } finally {
      triggerButton.remove();
    }
  });

  it('ancora il menu al rettangolo della riga quando contextmenu è aperto da tastiera (clientX=0, clientY=0)', () => {
    // Given
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1024);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(768);
    const bobVoce: VoceChatElenco = {
      tipo: 'conversazione',
      tacitusId: bobId,
      chiave: bobKey,
      nickname: 'Bob',
      nicknameOriginale: 'Bob',
      rinominato: false,
      nonLetti: 0,
      attiva: false,
      stato: 'sessione-sicura',
      ultimoMessaggioIl: 1_000,
      fissata: false,
    };

    const onLongPress = vi.fn();
    const TriggerHarness = () => {
      const { activeTarget, closeMenu, handleRowContextMenu } =
        useChatContextTrigger({ fissate: [], recenti: [bobVoce], onLongPress });
      const onContextMenu = (event: ReactMouseEvent<HTMLButtonElement>) =>
        handleRowContextMenu(bobKey, event);
      return (
        <>
          <button type="button" onContextMenu={onContextMenu}>
            Bob
          </button>
          <ChatContextMenu
            target={activeTarget}
            onTogglePin={vi.fn()}
            onReorder={vi.fn()}
            onClose={closeMenu}
          />
        </>
      );
    };

    render(<TriggerHarness />);
    const rowButton = screen.getByRole('button', { name: 'Bob' });
    vi.spyOn(rowButton, 'getBoundingClientRect').mockReturnValue({
      x: 20,
      y: 180,
      left: 20,
      top: 180,
      width: 300,
      height: 60,
      right: 320,
      bottom: 240,
      toJSON: () => ({}),
    });

    // When: apre il menu contestuale da tastiera (clientX = 0, clientY = 0)
    fireEvent.contextMenu(rowButton, { clientX: 0, clientY: 0 });

    // Then: ancorato a (rect.left + 24, rect.bottom) = (44px, 240px), non (12px, 12px)
    const menu = screen.getByRole('menu', { name: 'Azioni per Bob' });
    expect(onLongPress).not.toHaveBeenCalled();
    expect(menu.style.left).toBe('44px');
    expect(menu.style.top).toBe('240px');
  });

  it('mostra Archivia chat su chat non archiviate e Rimuovi dall archivio (nascondendo Fissa/Sposta) su chat archiviate', () => {
    // Given: una chat non archiviata e callback onToggleArchive
    const onTogglePin = vi.fn();
    const onToggleArchive = vi.fn();
    const onReorder = vi.fn();
    const onClose = vi.fn();
    const normalTarget: ChatContextTarget = {
      chiave: bobKey,
      label: 'Bob',
      fissata: false,
      archiviata: false,
      pinnedIndex: -1,
      pinnedCount: 0,
      x: 80,
      y: 90,
      triggerEl: null,
    };

    // When: renderizza per chat non archiviata
    const { rerender } = render(
      <ChatContextMenu
        target={normalTarget}
        onTogglePin={onTogglePin}
        onToggleArchive={onToggleArchive}
        onReorder={onReorder}
        onClose={onClose}
      />,
    );

    // Then: mostra sia Fissa in alto sia Archivia chat
    expect(
      screen.getByRole('menuitem', { name: 'Fissa in alto' }),
    ).toBeDefined();
    const archiveItem = screen.getByRole('menuitem', {
      name: 'Archivia chat',
    });
    fireEvent.click(archiveItem);
    expect(onToggleArchive).toHaveBeenCalledWith(bobKey);
    expect(onClose).toHaveBeenCalledTimes(1);

    // When: renderizza per chat archiviata
    onToggleArchive.mockClear();
    onClose.mockClear();
    rerender(
      <ChatContextMenu
        target={{
          ...normalTarget,
          fissata: true,
          archiviata: true,
          pinnedIndex: 0,
          pinnedCount: 2,
        }}
        onTogglePin={onTogglePin}
        onToggleArchive={onToggleArchive}
        onReorder={onReorder}
        onClose={onClose}
      />,
    );

    // Then: nasconde Fissa/Rimuovi dai fissati/Sposta e mostra solo Rimuovi dall'archivio
    expect(
      screen.queryByRole('menuitem', { name: 'Fissa in alto' }),
    ).toBeNull();
    expect(
      screen.queryByRole('menuitem', { name: 'Rimuovi dai fissati' }),
    ).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Sposta su' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Sposta giù' })).toBeNull();

    fireEvent.click(
      screen.getByRole('menuitem', { name: "Rimuovi dall'archivio" }),
    );
    expect(onToggleArchive).toHaveBeenCalledWith(bobKey);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

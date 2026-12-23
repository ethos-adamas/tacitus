import { describe, expect, it } from 'vitest';
import {
  formatSendingFallbackLabel,
  parseAlbumSendingProgress,
  reconcileAlbumDockState,
  type AlbumDockSnapshot,
  type AlbumDockSyncState,
} from '../albumDockState';

describe('albumDockState', () => {
  it('non assegna un indice foto attivo prima di ricevere "Invio foto X/Y" durante consenso o preparazione', () => {
    // Given: stringhe di progresso prive di indice foto o assenti
    const totalPhotos = 2;

    // When: si interpreta il progresso in fase di attesa consenso, preparazione o stato vuoto
    const emptyProgress = parseAlbumSendingProgress(undefined, 3);
    const waitingConsent = parseAlbumSendingProgress(
      'In attesa del consenso…',
      totalPhotos,
    );
    const preparingAlbum = parseAlbumSendingProgress(
      'Preparazione album…',
      totalPhotos,
    );
    const preparingPhotos = parseAlbumSendingProgress(
      'Preparazione foto…',
      totalPhotos,
    );
    const percentOnly = parseAlbumSendingProgress('Invio · 75%', totalPhotos);

    // Then: activePhotoIndex resta undefined finché non arriva "Invio foto X/Y"
    expect(emptyProgress).toEqual({
      activePhotoIndex: undefined,
      overallPercent: undefined,
    });
    expect(waitingConsent).toEqual({
      activePhotoIndex: undefined,
      overallPercent: undefined,
    });
    expect(preparingAlbum).toEqual({
      activePhotoIndex: undefined,
      overallPercent: undefined,
    });
    expect(preparingPhotos).toEqual({
      activePhotoIndex: undefined,
      overallPercent: undefined,
    });
    expect(percentOnly).toEqual({
      activePhotoIndex: undefined,
      overallPercent: 75,
    });
  });

  it('calcola indice foto attivo e percentuale complessiva da "Invio foto X/Y · Z%" con clamp sui limiti', () => {
    // Given: stringhe di progresso multi-foto, singola foto e valori fuori scala
    // When: parseAlbumSendingProgress estrae indice e avanzamento complessivo
    const twoOfThree = parseAlbumSendingProgress('Invio foto 2/3 · 50%', 3);
    const threeOfFour = parseAlbumSendingProgress('Invio foto 3/4 · 60%', 4);
    const singlePhoto = parseAlbumSendingProgress('Invio foto 1/1 · 40%', 1);
    const outOfBounds = parseAlbumSendingProgress('Invio foto 9/2 · 140%', 2);

    // Then: indice zero-based e percentuale complessiva sono deterministici e limitati
    expect(twoOfThree).toEqual({
      activePhotoIndex: 1,
      overallPercent: 50,
    });
    expect(threeOfFour).toEqual({
      activePhotoIndex: 2,
      overallPercent: 65,
    });
    expect(singlePhoto).toEqual({
      activePhotoIndex: 0,
      overallPercent: 40,
    });
    expect(outOfBounds).toEqual({
      activePhotoIndex: 1,
      overallPercent: 100,
    });
  });

  it('restituisce lo stesso riferimento in reconcileAlbumDockState quando tutti i campi dello snapshot sono invariati', () => {
    // Given: uno stato sincronizzato della dock in staging collassato
    const prev: AlbumDockSyncState = {
      scopeKey: 'chat-a',
      visible: true,
      sending: false,
      preparing: false,
      fotoCount: 2,
      collapsed: true,
    };
    const unchangedSnapshot: AlbumDockSnapshot = {
      scopeKey: 'chat-a',
      visible: true,
      sending: false,
      preparing: false,
      fotoCount: 2,
    };

    // When: si riconcilia con uno snapshot equivalente
    const next = reconcileAlbumDockState(prev, unchangedSnapshot);

    // Then: restituisce esattamente il riferimento precedente senza riallocare stato
    expect(next).toBe(prev);
  });

  it('gestisce le transizioni di collasso ed espansione in reconcileAlbumDockState tra staging, invio, cambio chat e visibilità', () => {
    // Given: uno stato iniziale collassato in staging su chat-a
    const stagingCollapsed: AlbumDockSyncState = {
      scopeKey: 'chat-a',
      visible: true,
      sending: false,
      preparing: false,
      fotoCount: 1,
      collapsed: true,
    };

    // When: si verificano aggiunta foto, inizio preparazione, avvio invio, fine invio, cambio chat e chiusura/riapertura
    const afterAddPhoto = reconcileAlbumDockState(stagingCollapsed, {
      scopeKey: 'chat-a',
      visible: true,
      sending: false,
      preparing: false,
      fotoCount: 2,
    });
    const afterStartPreparing = reconcileAlbumDockState(stagingCollapsed, {
      scopeKey: 'chat-a',
      visible: true,
      sending: false,
      preparing: true,
      fotoCount: 1,
    });
    const afterStartSending = reconcileAlbumDockState(
      { ...stagingCollapsed, collapsed: false },
      {
        scopeKey: 'chat-a',
        visible: true,
        sending: true,
        preparing: false,
        fotoCount: 1,
      },
    );
    const afterStopSending = reconcileAlbumDockState(
      { ...stagingCollapsed, sending: true, collapsed: true },
      {
        scopeKey: 'chat-a',
        visible: true,
        sending: false,
        preparing: false,
        fotoCount: 1,
      },
    );
    const afterScopeChangeStaging = reconcileAlbumDockState(stagingCollapsed, {
      scopeKey: 'chat-b',
      visible: true,
      sending: false,
      preparing: false,
      fotoCount: 1,
    });
    const afterScopeChangeSending = reconcileAlbumDockState(stagingCollapsed, {
      scopeKey: 'chat-b',
      visible: true,
      sending: true,
      preparing: false,
      fotoCount: 1,
    });
    const afterHide = reconcileAlbumDockState(stagingCollapsed, {
      scopeKey: 'chat-a',
      visible: false,
      sending: false,
      preparing: false,
      fotoCount: 0,
    });
    const afterReopenStaging = reconcileAlbumDockState(afterHide, {
      scopeKey: 'chat-a',
      visible: true,
      sending: false,
      preparing: false,
      fotoCount: 1,
    });

    // Then: ogni transizione produce lo stato di collasso previsto dal contratto
    expect(afterAddPhoto.collapsed).toBe(false);
    expect(afterStartPreparing.collapsed).toBe(false);
    expect(afterStartSending.collapsed).toBe(true);
    expect(afterStopSending.collapsed).toBe(false);
    expect(afterScopeChangeStaging.collapsed).toBe(false);
    expect(afterScopeChangeSending.collapsed).toBe(true);
    expect(afterHide.collapsed).toBe(false);
    expect(afterReopenStaging.collapsed).toBe(false);
  });

  it('formatta correttamente l etichetta di fallback dell invio in base al numero di foto', () => {
    // Given: conteggi foto pari a 0, 1 e multipli
    // When: si genera l'etichetta di fallback
    const zeroLabel = formatSendingFallbackLabel(0);
    const singleLabel = formatSendingFallbackLabel(1);
    const multiLabel = formatSendingFallbackLabel(2);

    // Then: restituisce la forma grammaticale compatta senza "/10"
    expect(zeroLabel).toBe('Invio foto…');
    expect(singleLabel).toBe('Invio 1 foto…');
    expect(multiLabel).toBe('Invio 2 foto…');
  });
});

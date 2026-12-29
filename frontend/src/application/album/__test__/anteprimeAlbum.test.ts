import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestStore } from '../../store/store';
import {
  contattoAssociato,
  gruppoSciolto,
  relayConnesso,
  sessioneSicuraStabilita,
} from '../../store/eventi';
import {
  gruppoCreato,
  gruppoEliminatoLocalmente,
  prontezzaGruppoCambiata,
} from '../../store/gruppiSlice';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import { type StartListening } from '../../store/listenerMiddleware';
import {
  aggiungiFoto,
  annullaAnteprima,
  inviaAnteprima,
  leggiFotoAnteprima,
  registerAnteprimeAlbum,
  rimuoviFoto,
  sostituisciFoto,
  svuotaAnteprime,
} from '../anteprimeAlbum';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';

const { prepareImages, inviaAlbum, inviaAlbumGruppo } = vi.hoisted(() => ({
  prepareImages: vi.fn(),
  inviaAlbum: vi.fn(),
  inviaAlbumGruppo: vi.fn(),
}));
vi.mock('../../../infrastructure/album/album', () => ({
  MAX_IMAGES: 10,
  prepareImages,
}));
vi.mock('../trasferimentiAlbum', () => ({
  inviaAlbum,
  registerAlbumListeners: vi.fn(),
}));
vi.mock('../trasferimentiAlbumGruppo', () => ({
  inviaAlbumGruppo,
  registerAlbumGruppoListeners: vi.fn(),
  riceviFrameAlbumGruppo: vi.fn(),
}));

const startListening = (() => undefined) as unknown as StartListening;
const alice = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const bob = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');

const file = (name: string) => new File(['foto'], name, { type: 'image/png' });

const setup = () => {
  const store = createTestStore();
  registerAnteprimeAlbum(startListening, store);
  store.dispatch(
    identitaLocaleDisponibile({
      nickname: 'local',
      tacitusId: parseTacitusId('4G4DX-6P175-0PJ6E-Q37T0-Q94YJC'),
    }),
  );
  for (const [tacitusId, nickname] of [
    [alice, 'alice'],
    [bob, 'bob'],
  ] as const) {
    store.dispatch(contattoAssociato({ tacitusId, nickname, online: true }));
    store.dispatch(sessioneSicuraStabilita(tacitusId));
  }
  return store;
};

beforeEach(() => {
  prepareImages.mockResolvedValue([new Uint8Array([1, 2, 3])]);
  inviaAlbum.mockResolvedValue(true);
  inviaAlbumGruppo.mockResolvedValue(true);
});

afterEach(() => {
  svuotaAnteprime();
  vi.clearAllMocks();
});

describe('anteprime Album per Contatto', () => {
  it('invia un album con didascalia a un contatto offline con sessione asincrona pronta', async () => {
    // Given
    const store = setup();
    store.dispatch(
      contattoAssociato({
        tacitusId: alice,
        nickname: 'alice',
        online: false,
        peerFeatures: ['offline_delivery'],
      }),
    );
    // When
    await aggiungiFoto(alice, [file('uno.png')]);
    await inviaAnteprima(alice, 'contatto', 'Il mare');
    // Then
    expect(inviaAlbum).toHaveBeenCalledWith(
      alice,
      [new Uint8Array([1, 2, 3])],
      'Il mare',
    );
    expect(leggiFotoAnteprima(alice)).toEqual([]);
  });
  it('accumula i gruppi nell’ordine e prepara solo i nuovi File', async () => {
    // Given
    setup();
    prepareImages
      .mockResolvedValueOnce([new Uint8Array([1])])
      .mockResolvedValueOnce([new Uint8Array([2])]);

    // When
    await aggiungiFoto(alice, [file('uno.png')]);
    await aggiungiFoto(alice, [file('due.png')]);

    // Then
    expect(prepareImages).toHaveBeenNthCalledWith(1, [expect.any(File)]);
    expect(prepareImages).toHaveBeenNthCalledWith(2, [expect.any(File)]);
    expect(leggiFotoAnteprima(alice)).toHaveLength(2);
    expect(leggiFotoAnteprima(bob)).toEqual([]);
  });

  it('rifiuta un gruppo oltre il limite senza convertirlo', async () => {
    // Given
    const store = setup();
    prepareImages.mockResolvedValue(new Array(9).fill(new Uint8Array([1])));
    await aggiungiFoto(alice, [file('uno.png')]);
    prepareImages.mockClear();

    // When
    await aggiungiFoto(alice, [file('a.png'), file('b.png'), file('c.png')]);

    // Then
    expect(leggiFotoAnteprima(alice)).toHaveLength(9);
    expect(prepareImages).not.toHaveBeenCalled();
    expect(store.getState().feedback.errore).toContain(
      'Puoi aggiungere ancora 1 foto.',
    );
  });

  it('annulla una preparazione pendente e ignora il risultato tardivo', async () => {
    // Given
    setup();
    let resolve: ((value: Uint8Array[]) => void) | undefined;
    prepareImages.mockReturnValue(new Promise(done => (resolve = done)));
    const pending = aggiungiFoto(alice, [file('vecchia.png')]);

    // When
    annullaAnteprima(alice);
    resolve?.([new Uint8Array([9])]);
    await pending;

    // Then
    expect(leggiFotoAnteprima(alice)).toEqual([]);
  });

  it('non perde una foto incollata durante la conversione di quella scelta dal picker', async () => {
    // Given
    setup();
    let done: ((bytes: Uint8Array[]) => void) | undefined;
    prepareImages
      .mockReturnValueOnce(
        new Promise(resolve => {
          done = resolve;
        }),
      )
      .mockResolvedValueOnce([new Uint8Array([2])]);
    const first = aggiungiFoto(alice, [file('picker.png')]);
    // When
    await aggiungiFoto(alice, [file('incollata.png')]);
    done?.([new Uint8Array([1])]);
    await first;
    // Then
    expect(leggiFotoAnteprima(alice)).toHaveLength(2);
  });

  it('sostituisce solo la foto modificata e consegna le immagini in ordine con la didascalia', async () => {
    // Given
    setup();
    const last = new Uint8Array([2]);
    const edited = new Uint8Array([5]);
    prepareImages.mockResolvedValueOnce([new Uint8Array([1]), last]);
    await aggiungiFoto(alice, [file('a.png'), file('b.png')]);
    const [first, second] = leggiFotoAnteprima(alice);
    // When
    sostituisciFoto(alice, first.id, edited);
    expect(leggiFotoAnteprima(alice)[1]).toEqual(second);
    await inviaAnteprima(alice, 'contatto', 'Foto corrette');
    // Then
    expect(inviaAlbum).toHaveBeenCalledWith(
      alice,
      [edited, last],
      'Foto corrette',
    );
  });

  it('svuota solo il destinatario inviato dopo un esito positivo', async () => {
    // Given
    setup();
    prepareImages
      .mockResolvedValueOnce([new Uint8Array([1])])
      .mockResolvedValueOnce([new Uint8Array([2])]);
    await aggiungiFoto(alice, [file('alice.png')]);
    await aggiungiFoto(bob, [file('bob.png')]);

    // When
    await inviaAnteprima(alice);

    // Then
    expect(inviaAlbum).toHaveBeenCalledTimes(1);
    expect(leggiFotoAnteprima(alice)).toEqual([]);
    expect(leggiFotoAnteprima(bob)).toHaveLength(1);
  });

  it('conserva le foto quando il trasferimento gestito fallisce', async () => {
    // Given
    setup();
    await aggiungiFoto(alice, [file('alice.png')]);
    inviaAlbum.mockResolvedValue(false);

    // When
    await inviaAnteprima(alice);

    // Then
    expect(leggiFotoAnteprima(alice)).toHaveLength(1);
  });

  it('supporta anteprime album per i Gruppi, instrada a inviaAlbumGruppo e pulisce su eliminazione o scioglimento', async () => {
    // Given
    const store = setup();
    const localId = parseTacitusId('4G4DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const listeners: Array<{
      matcher?: (action: unknown) => boolean;
      actionCreator?: { match: (action: unknown) => boolean };
      effect: (action: unknown) => void;
    }> = [];
    const customStartListening = ((config: (typeof listeners)[number]) => {
      listeners.push(config);
      return () => undefined;
    }) as unknown as StartListening;
    registerAnteprimeAlbum(customStartListening, store);
    store.dispatch(relayConnesso());
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'GruppoFoto',
        creatoreId: localId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: 'local',
          creatorePublicKey: 'pk',
          epoca: 1,
          firma: 'sig',
        },
        membri: {
          [localId]: { tacitusId: localId, nickname: 'local', epoca: 1 },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch(prontezzaGruppoCambiata({ groupId, pronto: true }));

    // When
    await aggiungiFoto(groupId, [file('gruppo.png')], 'gruppo');
    expect(leggiFotoAnteprima(groupId)).toHaveLength(1);
    await inviaAnteprima(groupId, 'gruppo');

    // Then
    expect(inviaAlbumGruppo).toHaveBeenCalledWith(groupId, [
      new Uint8Array([1, 2, 3]),
    ]);
    expect(inviaAlbum).not.toHaveBeenCalled();
    expect(leggiFotoAnteprima(groupId)).toEqual([]);

    // When: gruppo sciolto o eliminato localmente -> pulisce eventuale anteprima residua
    await aggiungiFoto(groupId, [file('altra.png')], 'gruppo');
    expect(leggiFotoAnteprima(groupId)).toHaveLength(1);
    const cleanupAction = gruppoSciolto(groupId);
    for (const listener of listeners) {
      if (
        listener.matcher?.(cleanupAction) ||
        listener.actionCreator?.match(cleanupAction)
      ) {
        listener.effect(cleanupAction);
      }
    }
    expect(leggiFotoAnteprima(groupId)).toEqual([]);

    await aggiungiFoto(groupId, [file('terza.png')], 'gruppo');
    expect(leggiFotoAnteprima(groupId)).toHaveLength(1);
    const deleteAction = gruppoEliminatoLocalmente(groupId);
    for (const listener of listeners) {
      if (
        listener.matcher?.(deleteAction) ||
        listener.actionCreator?.match(deleteAction)
      ) {
        listener.effect(deleteAction);
      }
    }
    expect(leggiFotoAnteprima(groupId)).toEqual([]);
  });

  it('usa URL.createObjectURL per le anteprime e chiama URL.revokeObjectURL su rimozione, annullamento, invio completato e svuotamento', async () => {
    // Given
    setup();
    let urlCounter = 0;
    const createObjectURL = vi.fn(() => {
      urlCounter += 1;
      return `blob:tacitus-preview-${urlCounter}`;
    });
    const revokeObjectURL = vi.fn();
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: revokeObjectURL,
    });

    try {
      prepareImages
        .mockResolvedValueOnce([new Uint8Array([1, 2]), new Uint8Array([3, 4])])
        .mockResolvedValueOnce([new Uint8Array([5, 6])])
        .mockResolvedValueOnce([new Uint8Array([7, 8])]);

      // When: aggiungi 2 foto per alice e 1 per bob
      await aggiungiFoto(alice, [file('a1.png'), file('a2.png')]);
      await aggiungiFoto(bob, [file('b1.png')]);

      // Then: tutte usano blob URL, non data URL base64
      const alicePhotos = leggiFotoAnteprima(alice);
      const bobPhotos = leggiFotoAnteprima(bob);
      expect(alicePhotos.map(p => p.src)).toEqual([
        'blob:tacitus-preview-1',
        'blob:tacitus-preview-2',
      ]);
      expect(bobPhotos.map(p => p.src)).toEqual(['blob:tacitus-preview-3']);
      expect(createObjectURL).toHaveBeenCalledTimes(3);

      // When: rimuovi una singola foto
      rimuoviFoto(alice, alicePhotos[0].id);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:tacitus-preview-1');
      expect(revokeObjectURL).toHaveBeenCalledTimes(1);

      // When: annulla anteprima alice -> revoca la seconda foto
      annullaAnteprima(alice);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:tacitus-preview-2');
      expect(revokeObjectURL).toHaveBeenCalledTimes(2);

      // When: invia anteprima bob completata -> revoca la foto inviata
      await inviaAnteprima(bob);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:tacitus-preview-3');
      expect(revokeObjectURL).toHaveBeenCalledTimes(3);

      // When: aggiungi e svuota tutto -> revoca tutte le foto residue
      await aggiungiFoto(alice, [file('a3.png')]);
      expect(leggiFotoAnteprima(alice)[0].src).toBe('blob:tacitus-preview-4');
      svuotaAnteprime();
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:tacitus-preview-4');
      expect(revokeObjectURL).toHaveBeenCalledTimes(4);
    } finally {
      Object.defineProperty(URL, 'createObjectURL', {
        configurable: true,
        writable: true,
        value: originalCreate,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        configurable: true,
        writable: true,
        value: originalRevoke,
      });
    }
  });

  it('consente URL blob: nella direttiva img-src di ogni header Content-Security-Policy in frontend/nginx.conf', async () => {
    // Given: la configurazione nginx di produzione usata per servire il frontend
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
      path.resolve(cwd, 'nginx.conf'),
      path.resolve(cwd, 'frontend', 'nginx.conf'),
    ];
    const nginxPath = candidates.find(candidate => fs.existsSync(candidate));
    expect(nginxPath, `Impossibile trovare nginx.conf da ${cwd}`).toBeDefined();
    const nginxConfig = fs.readFileSync(nginxPath ?? '', 'utf8');

    // When: si estraggono tutti gli header Content-Security-Policy dichiarati in nginx.conf
    const cspHeaders = [
      ...nginxConfig.matchAll(
        /add_header\s+Content-Security-Policy\s+"([^"]+)"/g,
      ),
    ].map(match => match[1]);

    // Then: ogni policy CSP include 'self', data: e blob: in img-src per le anteprime create con URL.createObjectURL
    expect(cspHeaders.length).toBeGreaterThanOrEqual(5);
    for (const policy of cspHeaders) {
      const imgSrcMatch = policy.match(/(?:^|;\s*)img-src\s+([^;]+)/);
      expect(
        imgSrcMatch,
        `Direttiva img-src assente in: ${policy}`,
      ).not.toBeNull();
      const sources = (imgSrcMatch?.[1] ?? '').trim().split(/\s+/);
      expect(sources).toContain("'self'");
      expect(sources).toContain('data:');
      expect(sources).toContain('blob:');
    }
  });
});

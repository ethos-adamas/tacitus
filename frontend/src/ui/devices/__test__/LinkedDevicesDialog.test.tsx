import { configureStore } from '@reduxjs/toolkit';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { creaCodiceAccoppiamento } from '../../../infrastructure/devices/pairingUri';
import { parseTacitusId } from '../../../domain/tacitusId';
import { albumReducer } from '../../../application/store/albumSlice';
import { connessioneRelayReducer } from '../../../application/store/connessioneRelaySlice';
import { conversazioniReducer } from '../../../application/store/conversazioniSlice';
import {
  dispositiviReducer,
  dispositivoLocaleImpostato,
  statoDispositiviAggiornato,
} from '../../../application/store/dispositiviSlice';
import { feedbackReducer } from '../../../application/store/feedbackSlice';
import { gruppiReducer } from '../../../application/store/gruppiSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../../../application/store/identitaLocaleSlice';
import { messaggiSalvatiReducer } from '../../../application/store/messaggiSalvatiSlice';
import { navigazioneReducer } from '../../../application/store/navigazioneSlice';
import { outboxReducer } from '../../../application/store/outboxSlice';
import { presenzeContattiReducer } from '../../../application/store/presenzeContattiSlice';
import { relazioniReducer } from '../../../application/store/relazioniSlice';
import { sessioniSicureReducer } from '../../../application/store/sessioniSicureSlice';
import { temaReducer } from '../../../application/store/temaSlice';
import LinkedDevicesDialog from '../LinkedDevicesDialog';

const {
  aggiornaDispositiviMock,
  autorizzaDispositivoDaCodiceMock,
  dispositiviState,
  migraSuDispositivoCollegatoMock,
  revocaDispositivoMock,
  sincronizzaOraMock,
} = vi.hoisted(() => ({
  aggiornaDispositiviMock: vi.fn(),
  autorizzaDispositivoDaCodiceMock: vi.fn(async () => undefined),
  dispositiviState: { canPairDevices: true },
  migraSuDispositivoCollegatoMock: vi.fn(async () => undefined),
  revocaDispositivoMock: vi.fn(async () => undefined),
  sincronizzaOraMock: vi.fn(),
}));

vi.mock('../../../application/hooks/useDispositivi', () => ({
  useDispositivi: () => ({
    aggiornaDispositivi: aggiornaDispositiviMock,
    autorizzaDispositivoDaCodice: autorizzaDispositivoDaCodiceMock,
    canPairDevices: dispositiviState.canPairDevices,
    deviceIdLocale: '01234-56789-ABCDE-FGHJK-MNPQR0',
    dispositivi: [
      {
        deviceId: '01234-56789-ABCDE-FGHJK-MNPQR0',
        label: 'Laptop',
        devicePublicKey: 'KEY_LAPTOP',
        epoch: 1,
        online: true,
      },
      {
        deviceId: '12345-6789A-BCDEF-GHJKM-NPQRS1',
        label: 'Telefono',
        devicePublicKey: 'KEY_PHONE',
        epoch: 1,
        online: false,
      },
    ],
    revocaDispositivo: revocaDispositivoMock,
    sincronizzaOra: sincronizzaOraMock,
    ultimoSyncIl: undefined,
  }),
}));

vi.mock('../../../application/hooks/useIdentitaLocale', () => ({
  useGestioneIdentitaLocale: () => ({
    migraSuDispositivoCollegato: migraSuDispositivoCollegatoMock,
  }),
}));

const aliceId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const tablet = {
  v: 3 as const,
  tacitusId: aliceId,
  deviceId: '12345-6789A-BCDEF-GHJKM-NPQRS1',
  label: 'Tablet',
  commitment:
    '831d24a08fa6a9f5c8cc93f3225f74f3030c63a3bdcec03db31ecee85489541b',
};

const cameraWithQr = async (code: string) => {
  const { encode } = await import('uqr');
  const qr = encode(code, { ecc: 'L', border: 2 });
  const size = qr.size * 5;
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (qr.data[Math.floor(y / 5)][Math.floor(x / 5)]) {
        const offset = (y * size + x) * 4;
        data.fill(0, offset, offset + 3);
      }
    }
  }
  const stop = vi.fn();
  const getUserMedia = vi.fn(async () => ({
    active: true,
    getTracks: () => [{ stop }],
  }));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(
    size,
  );
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(
    size,
  );
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
    getImageData: () => ({ data }),
  } as unknown as CanvasRenderingContext2D);
  return { getUserMedia, stop };
};

const renderDialog = () => {
  const store = configureStore({
    reducer: {
      album: albumReducer,
      connessioneRelay: connessioneRelayReducer,
      conversazioni: conversazioniReducer,
      dispositivi: dispositiviReducer,
      feedback: feedbackReducer,
      gruppi: gruppiReducer,
      identitaLocale: identitaLocaleReducer,
      messaggiSalvati: messaggiSalvatiReducer,
      navigazione: navigazioneReducer,
      outbox: outboxReducer,
      presenzeContatti: presenzeContattiReducer,
      relazioni: relazioniReducer,
      sessioniSicure: sessioniSicureReducer,
      tema: temaReducer,
    },
  });
  store.dispatch(
    identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
  );
  store.dispatch(dispositivoLocaleImpostato('01234-56789-ABCDE-FGHJK-MNPQR0'));
  store.dispatch(
    statoDispositiviAggiornato({
      dispositivi: [
        {
          deviceId: '01234-56789-ABCDE-FGHJK-MNPQR0',
          label: 'Laptop',
          devicePublicKey: 'KEY_LAPTOP',
          epoch: 1,
          online: true,
        },
        {
          deviceId: '12345-6789A-BCDEF-GHJKM-NPQRS1',
          label: 'Telefono',
          devicePublicKey: 'KEY_PHONE',
          epoch: 1,
          online: false,
        },
      ],
      revoche: [],
    }),
  );
  return render(
    <Provider store={store}>
      <LinkedDevicesDialog open onClose={vi.fn()} />
    </Provider>,
  );
};

describe('LinkedDevicesDialog — UI paritaria e pulizia microcopy', () => {
  afterEach(() => {
    cleanup();
    dispositiviState.canPairDevices = true;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('mostra i dispositivi paritari senza gerarchia primaria né gergo tecnico e permette di revocare qualsiasi altro dispositivo', async () => {
    // Given / When
    renderDialog();

    // Then: copy pulito, nessuna parola proibita, pulsante Aggiorna senza "Sincronizza", nessun pulsante Rimuovi sul dispositivo locale
    expect(screen.getByText('Dispositivi')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Aggiorna' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Sincronizza' })).toBeNull();
    expect(screen.getByText('Laptop')).toBeDefined();
    expect(screen.getByText('Questo dispositivo')).toBeDefined();
    expect(screen.getByText('Telefono')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Rimuovi Laptop' })).toBeNull();
    expect(
      screen.queryByText(/Principale|Passkey|E2EE|delta-sync|secondary/i),
    ).toBeNull();

    // When: revoca Telefono tramite conferma
    fireEvent.click(screen.getByRole('button', { name: 'Rimuovi Telefono' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Rimuovi dispositivo' }),
    );

    // Then
    await waitFor(() => {
      expect(revocaDispositivoMock).toHaveBeenCalledWith(
        '12345-6789A-BCDEF-GHJKM-NPQRS1',
      );
    });
  });

  it('autorizza un codice tacitus-pair://v3 direttamente senza Passkey', async () => {
    // Given
    renderDialog();
    const v3Code = creaCodiceAccoppiamento(tablet);

    // When
    fireEvent.change(
      screen.getByPlaceholderText(
        'Incolla il codice generato dall’altro dispositivo',
      ),
      { target: { value: v3Code } },
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Aggiungi dispositivo' }),
    );

    // Then
    await waitFor(() => {
      expect(autorizzaDispositivoDaCodiceMock).toHaveBeenCalledWith(v3Code);
    });
  });

  it('legge il QR del dispositivo, spegne la fotocamera e attende la conferma', async () => {
    // Given
    const code = creaCodiceAccoppiamento(tablet);
    const { getUserMedia, stop } = await cameraWithQr(code);
    renderDialog();
    expect(getUserMedia).not.toHaveBeenCalled();

    // When
    fireEvent.click(
      screen.getByRole('button', { name: 'Scansiona codice QR' }),
    );

    // Then
    await screen.findByDisplayValue(code);
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: false,
      video: { facingMode: { ideal: 'environment' } },
    });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toContain('Tablet');
    expect(autorizzaDispositivoDaCodiceMock).not.toHaveBeenCalled();

    // When
    fireEvent.click(
      screen.getByRole('button', { name: 'Aggiungi dispositivo' }),
    );

    // Then
    await waitFor(() => {
      expect(autorizzaDispositivoDaCodiceMock).toHaveBeenCalledWith(tablet);
    });
  });

  it.each([
    ['QR non valido', 'tacitus-pair://v3/eyJ2IjozfQ'],
    [
      'altro Tacitus ID',
      creaCodiceAccoppiamento({
        ...tablet,
        tacitusId: parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC'),
      }),
    ],
  ])(
    'rifiuta un QR errato (%s) e non consente di confermare un codice precedente',
    async (message, code) => {
      // Given
      const { stop } = await cameraWithQr(code);
      renderDialog();
      const input = screen.getByLabelText('Codice dispositivo');
      fireEvent.change(input, {
        target: { value: creaCodiceAccoppiamento(tablet) },
      });

      // When
      fireEvent.click(
        screen.getByRole('button', { name: 'Scansiona codice QR' }),
      );

      // Then
      expect((await screen.findByRole('alert')).textContent).toContain(message);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(input).toHaveProperty('value', '');
      expect(
        screen.getByRole('button', { name: 'Aggiungi dispositivo' }),
      ).toHaveProperty('disabled', true);
      expect(autorizzaDispositivoDaCodiceMock).not.toHaveBeenCalled();
    },
  );

  it('usa solo il codice incollato dopo una scansione', async () => {
    // Given
    const scannedCode = creaCodiceAccoppiamento(tablet);
    const pastedCode = creaCodiceAccoppiamento({ ...tablet, label: 'PC' });
    await cameraWithQr(scannedCode);
    renderDialog();
    fireEvent.click(
      screen.getByRole('button', { name: 'Scansiona codice QR' }),
    );
    const input = await screen.findByDisplayValue(scannedCode);

    // When
    fireEvent.change(input, { target: { value: pastedCode } });
    fireEvent.click(
      screen.getByRole('button', { name: 'Aggiungi dispositivo' }),
    );

    // Then
    await waitFor(() => {
      expect(autorizzaDispositivoDaCodiceMock).toHaveBeenCalledExactlyOnceWith(
        pastedCode,
      );
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('permette di incollare il codice se la fotocamera è bloccata', async () => {
    // Given
    const getUserMedia = vi
      .fn()
      .mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    renderDialog();

    // When
    fireEvent.click(
      screen.getByRole('button', { name: 'Scansiona codice QR' }),
    );

    // Then
    expect((await screen.findByRole('alert')).textContent).toContain(
      'incolla il codice',
    );
    expect(screen.queryByLabelText('Anteprima fotocamera')).toBeNull();
    const code = creaCodiceAccoppiamento(tablet);
    fireEvent.change(screen.getByLabelText('Codice dispositivo'), {
      target: { value: code },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Aggiungi dispositivo' }),
    );
    await waitFor(() => {
      expect(autorizzaDispositivoDaCodiceMock).toHaveBeenCalledExactlyOnceWith(
        code,
      );
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('rilascia la fotocamera anche se il permesso arriva dopo l’annullamento', async () => {
    // Given
    const stop = vi.fn();
    const stream = { getTracks: () => [{ stop }] };
    let grantPermission!: (camera: typeof stream) => void;
    const getUserMedia = vi.fn(
      () =>
        new Promise(resolve => {
          grantPermission = resolve;
        }),
    );
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    renderDialog();
    fireEvent.click(
      screen.getByRole('button', { name: 'Scansiona codice QR' }),
    );

    // When
    fireEvent.click(screen.getByRole('button', { name: 'Annulla scansione' }));
    grantPermission(stream);

    // Then
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(screen.queryByLabelText('Anteprima fotocamera')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('spegne la fotocamera quando la finestra si chiude mentre attende il primo fotogramma', async () => {
    // Given
    const stop = vi.fn();
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop }] }));
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockReturnValue(new Promise(() => {}));
    const { unmount } = renderDialog();
    fireEvent.click(
      screen.getByRole('button', { name: 'Scansiona codice QR' }),
    );
    await waitFor(() => expect(play).toHaveBeenCalled());

    // When
    unmount();

    // Then
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('spiega senza gergo tecnico quando il dispositivo non può approvare altri dispositivi', () => {
    // Given
    dispositiviState.canPairDevices = false;

    // When
    renderDialog();

    // Then
    expect(
      screen.getByText(
        'Questo dispositivo non può approvare altri dispositivi.',
      ),
    ).toBeDefined();
    expect(screen.queryByText(/chiave locale non esportabile/i)).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Scansiona codice QR' }),
    ).toBeNull();
  });
});

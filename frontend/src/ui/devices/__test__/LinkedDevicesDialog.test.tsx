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
  render(
    <Provider store={store}>
      <LinkedDevicesDialog open onClose={vi.fn()} />
    </Provider>,
  );
};

describe('LinkedDevicesDialog — UI paritaria e pulizia microcopy', () => {
  afterEach(() => {
    cleanup();
    dispositiviState.canPairDevices = true;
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
    const v3Code = creaCodiceAccoppiamento({
      v: 3,
      tacitusId: aliceId,
      deviceId: '12345-6789A-BCDEF-GHJKM-NPQRS1',
      label: 'Tablet',
      commitment:
        '831d24a08fa6a9f5c8cc93f3225f74f3030c63a3bdcec03db31ecee85489541b',
    });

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
  });
});

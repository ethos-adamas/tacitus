import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
} from 'react';
import {
  useDispatch as useReduxDispatch,
  useSelector as useReduxSelector,
} from 'react-redux';
import type { GroupId } from '../../domain/gruppi';
import type {
  AdattamentoVideoChiamata,
  DiagnosticaChiamata,
  ModalitaAccessoChiamata,
  MotivoFineChiamata,
} from '../../domain/chiamate';
import type { TacitusId } from '../../domain/tacitusId';
import { resumeSharedAudioContext } from '../../infrastructure/calls/callAudioMixer';
import type {
  CallCoordinator,
  CallCryptoPort,
} from '../../infrastructure/calls/callCoordinator';
import {
  isDisplayMediaSupported,
  type AvailableMediaDevices,
} from '../../infrastructure/calls/webrtcAdapter';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { LEGACY_DEVICE_ID } from '../../infrastructure/secure-session/compositePeerKey';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';
import {
  adattamentoVideoPartecipanteImpostato,
  erroreChiamataImpostato,
  INITIAL_CHIAMATE_STATE,
  vistaEspansaMobileImpostata,
  volumePartecipanteImpostato,
  type ChiamateState,
} from '../store/chiamateSlice';

type StateWithChiamate = {
  chiamate?: ChiamateState;
};

let registeredCallManager: CallCoordinator | undefined;

export const registerCallManager = (manager: CallCoordinator): void => {
  registeredCallManager = manager;
};

export const unregisterCallManager = (manager?: CallCoordinator): void => {
  if (manager === undefined || registeredCallManager === manager) {
    registeredCallManager = undefined;
  }
};

export const getRegisteredCallManager = (): CallCoordinator | undefined =>
  registeredCallManager;

export const CallManagerContext = createContext<CallCoordinator | undefined>(
  undefined,
);

export type DefaultCallCryptoPortOptions = {
  onCryptoStateMutated?: () => void;
};

type MultiDeviceCallEnvelope = {
  v: 1;
  tacitusMultiDeviceCall: true;
  envelopes: Record<string, string>;
};

const parseMultiDeviceCallEnvelope = (
  body: string,
): MultiDeviceCallEnvelope | undefined => {
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      !('v' in parsed) ||
      parsed.v !== 1 ||
      !('tacitusMultiDeviceCall' in parsed) ||
      parsed.tacitusMultiDeviceCall !== true ||
      !('envelopes' in parsed) ||
      typeof parsed.envelopes !== 'object' ||
      parsed.envelopes === null ||
      Array.isArray(parsed.envelopes)
    ) {
      return undefined;
    }
    const envelopes: Record<string, string> = {};
    for (const [deviceId, ciphertext] of Object.entries(parsed.envelopes)) {
      if (typeof ciphertext === 'string' && ciphertext.length > 0) {
        envelopes[deviceId] = ciphertext;
      }
    }
    if (Object.keys(envelopes).length === 0) return undefined;
    return {
      v: 1,
      tacitusMultiDeviceCall: true,
      envelopes,
    };
  } catch {
    return undefined;
  }
};

const readLocalCallDeviceId = (): string => {
  try {
    return leggiIdentitaLocale().deviceId || LEGACY_DEVICE_ID;
  } catch {
    return LEGACY_DEVICE_ID;
  }
};

export const createDefaultCallCryptoPort = (
  options?: DefaultCallCryptoPortOptions,
): CallCryptoPort => {
  const notifyMutated = options?.onCryptoStateMutated;

  return {
    encrypt1to1: (peerId, payload, peerDeviceId) => {
      if (peerDeviceId !== undefined) {
        const ciphertext = sessioniSicureAttive.cifraContenuto(
          peerId,
          payload,
          Date.now(),
          undefined,
          peerDeviceId,
        );
        notifyMutated?.();
        return ciphertext;
      }

      const readyDevices = sessioniSicureAttive.dispositiviPronti(peerId);
      if (readyDevices.length > 1) {
        const now = Date.now();
        const envelopes: Record<string, string> = {};
        let encryptedCount = 0;
        try {
          for (const deviceId of readyDevices) {
            envelopes[deviceId] = sessioniSicureAttive.cifraContenuto(
              peerId,
              payload,
              now,
              undefined,
              deviceId,
            );
            encryptedCount += 1;
          }
        } finally {
          if (encryptedCount > 0) {
            notifyMutated?.();
          }
        }
        const wrapped: MultiDeviceCallEnvelope = {
          v: 1,
          tacitusMultiDeviceCall: true,
          envelopes,
        };
        return JSON.stringify(wrapped);
      }

      const ciphertext = sessioniSicureAttive.cifraContenuto(
        peerId,
        payload,
        Date.now(),
      );
      notifyMutated?.();
      return ciphertext;
    },
    decrypt1to1: (peerId, body, peerDeviceId) => {
      const multiDevice = parseMultiDeviceCallEnvelope(body);
      if (multiDevice) {
        const localDeviceId = readLocalCallDeviceId();
        const directEnvelope = multiDevice.envelopes[localDeviceId];
        if (directEnvelope !== undefined) {
          const decrypted = sessioniSicureAttive.decifra(
            peerId,
            directEnvelope,
            peerDeviceId,
          );
          notifyMutated?.();
          return decrypted.content ?? decrypted.text;
        }
        const fallbackKeys = [
          ...(localDeviceId !== LEGACY_DEVICE_ID &&
          multiDevice.envelopes[LEGACY_DEVICE_ID] !== undefined
            ? [LEGACY_DEVICE_ID]
            : []),
          ...Object.keys(multiDevice.envelopes).filter(
            key => key !== localDeviceId && key !== LEGACY_DEVICE_ID,
          ),
        ];
        let lastError: unknown;
        for (const key of fallbackKeys) {
          try {
            const decrypted = sessioniSicureAttive.decifra(
              peerId,
              multiDevice.envelopes[key],
              peerDeviceId,
            );
            notifyMutated?.();
            return decrypted.content ?? decrypted.text;
          } catch (reason) {
            lastError = reason;
          }
        }
        throw (
          lastError ??
          new Error('Invito chiamata non decifrabile per questo dispositivo.')
        );
      }
      const decrypted = sessioniSicureAttive.decifra(
        peerId,
        body,
        peerDeviceId,
      );
      notifyMutated?.();
      return decrypted.content ?? decrypted.text;
    },
    encryptGroupSignal: (groupId, peerId, peerDeviceId, payload) => {
      const result = sessioniGruppoAttive.cifraSegnalePairwise(
        groupId,
        peerId,
        payload,
        peerDeviceId,
      );
      if (typeof result === 'string') {
        notifyMutated?.();
        return result;
      }
      return result.then(ciphertext => {
        notifyMutated?.();
        return ciphertext;
      });
    },
    decryptGroupSignal: (groupId, peerId, peerDeviceId, body) => {
      const result = sessioniGruppoAttive.decifraSegnalePairwise(
        groupId,
        peerId,
        body,
        peerDeviceId,
      );
      if (typeof result === 'string') {
        notifyMutated?.();
        return result;
      }
      return result.then(plaintext => {
        notifyMutated?.();
        return plaintext;
      });
    },
  };
};

const EMPTY_SUBSCRIBE = () => () => {};
const ZERO_SNAPSHOT = () => 0;

export const useChiamate = (managerOverride?: CallCoordinator) => {
  const dispatch = useReduxDispatch();
  const contextManager = useContext(CallManagerContext);
  const manager = managerOverride ?? contextManager ?? registeredCallManager;

  const chiamate = useReduxSelector(
    (state: StateWithChiamate) => state.chiamate ?? INITIAL_CHIAMATE_STATE,
  );

  const subscribeStreams = useCallback(
    (listener: () => void) =>
      manager ? manager.subscribeStreams(listener) : EMPTY_SUBSCRIBE(),
    [manager],
  );
  const getStreamsSnapshot = useCallback(
    () => (manager ? manager.getStreamsVersion() : ZERO_SNAPSHOT()),
    [manager],
  );

  const streamsVersion = useSyncExternalStore(
    subscribeStreams,
    getStreamsSnapshot,
    ZERO_SNAPSHOT,
  );

  const avviaChiamataContatto = useCallback(
    async (
      peerId: TacitusId,
      options: { video: boolean },
    ): Promise<boolean> => {
      void resumeSharedAudioContext();
      if (!manager) return false;
      return manager.avviaChiamataContatto(peerId, options);
    },
    [manager],
  );

  const accettaChiamataInArrivo = useCallback(
    async (options: { video: boolean }): Promise<boolean> => {
      void resumeSharedAudioContext();
      if (!manager) return false;
      return manager.accettaChiamataInArrivo(options);
    },
    [manager],
  );

  const rifiutaChiamataInArrivo = useCallback((): void => {
    manager?.rifiutaChiamataInArrivo();
  }, [manager]);

  const entraChiamataGruppo = useCallback(
    async (
      groupId: GroupId,
      options: {
        video: boolean;
        initialAudioMuted?: boolean;
        mode?: ModalitaAccessoChiamata;
      },
    ): Promise<boolean> => {
      void resumeSharedAudioContext();
      if (!manager) return false;
      return manager.entraChiamataGruppo(groupId, options);
    },
    [manager],
  );

  const trasferisciChiamataSuQuestoDispositivo = useCallback(
    async (ownerDeviceId: string): Promise<boolean> => {
      void resumeSharedAudioContext();
      if (!manager?.uniscitiChiamataAltroDispositivo) return false;
      return manager.uniscitiChiamataAltroDispositivo(
        ownerDeviceId,
        'transfer',
      );
    },
    [manager],
  );

  const aggiungiQuestoDispositivoAChiamata = useCallback(
    async (ownerDeviceId: string): Promise<boolean> => {
      void resumeSharedAudioContext();
      if (!manager?.uniscitiChiamataAltroDispositivo) return false;
      return manager.uniscitiChiamataAltroDispositivo(
        ownerDeviceId,
        'companion',
      );
    },
    [manager],
  );

  const alternaMicrofono = useCallback(async (): Promise<void> => {
    await manager?.alternaMicrofono();
  }, [manager]);

  const alternaWebcam = useCallback(async (): Promise<void> => {
    await manager?.alternaWebcam();
  }, [manager]);

  const alternaCondivisioneSchermo = useCallback(async (): Promise<void> => {
    await manager?.alternaCondivisioneSchermo?.();
  }, [manager]);

  const impostaVolumePartecipante = useCallback(
    (chiave: string, volume: number): void => {
      dispatch(volumePartecipanteImpostato({ chiave, volume }));
    },
    [dispatch],
  );

  const impostaAdattamentoVideoPartecipante = useCallback(
    (chiave: string, adattamento: AdattamentoVideoChiamata): void => {
      dispatch(adattamentoVideoPartecipanteImpostato({ chiave, adattamento }));
    },
    [dispatch],
  );

  const ottieniDiagnosticaChiamata = useCallback(async (): Promise<
    DiagnosticaChiamata | undefined
  > => {
    if (!manager?.ottieniDiagnosticaChiamata) return undefined;
    return manager.ottieniDiagnosticaChiamata();
  }, [manager]);

  const cambiaDispositivoAudio = useCallback(
    async (deviceId: string): Promise<void> => {
      await manager?.cambiaDispositivoAudio(deviceId);
    },
    [manager],
  );

  const cambiaDispositivoVideo = useCallback(
    async (deviceId: string): Promise<void> => {
      await manager?.cambiaDispositivoVideo(deviceId);
    },
    [manager],
  );

  const elencaDispositivi =
    useCallback(async (): Promise<AvailableMediaDevices> => {
      if (!manager) return { audioInputs: [], videoInputs: [] };
      return manager.elencaDispositivi();
    }, [manager]);

  const terminaChiamata = useCallback(
    (reason?: MotivoFineChiamata): void => {
      manager?.terminaChiamata(reason);
    },
    [manager],
  );

  const impostaVistaEspansaMobile = useCallback(
    (expanded: boolean): void => {
      if (manager) {
        manager.impostaVistaEspansaMobile(expanded);
        return;
      }
      dispatch(vistaEspansaMobileImpostata(expanded));
    },
    [dispatch, manager],
  );

  const chiudiErroreChiamata = useCallback((): void => {
    dispatch(erroreChiamataImpostato(undefined));
  }, [dispatch]);

  const getRemoteStream = useCallback(
    (participantKey: string): MediaStream | undefined =>
      manager?.getRemoteStream(participantKey),
    [manager],
  );

  const getRemoteScreenStream = useCallback(
    (participantKey: string): MediaStream | undefined =>
      manager?.getRemoteScreenStream?.(participantKey),
    [manager],
  );

  const localStream = manager?.getLocalStream();
  const localScreenStream = manager?.getLocalScreenStream?.();
  const supportsScreenShare =
    typeof manager?.supportsDisplayMedia === 'function'
      ? manager.supportsDisplayMedia()
      : isDisplayMediaSupported();

  return {
    chiamataAttiva: chiamate.chiamataAttiva,
    chiamataInArrivo: chiamate.chiamataInArrivo,
    chiamateGruppoAttive: chiamate.chiamateGruppoAttive,
    chiamateAltriDispositivi: chiamate.chiamateAltriDispositivi,
    iceServers: chiamate.iceServers,
    volumiPartecipanti: chiamate.volumiPartecipanti,
    adattamentoVideoPartecipanti: chiamate.adattamentoVideoPartecipanti,
    erroreChiamata: chiamate.erroreChiamata,
    streamsVersion,
    localStream,
    localScreenStream,
    supportsScreenShare,
    getRemoteStream,
    getRemoteScreenStream,
    avviaChiamataContatto,
    accettaChiamataInArrivo,
    rifiutaChiamataInArrivo,
    entraChiamataGruppo,
    trasferisciChiamataSuQuestoDispositivo,
    aggiungiQuestoDispositivoAChiamata,
    alternaMicrofono,
    alternaWebcam,
    alternaCondivisioneSchermo,
    impostaVolumePartecipante,
    impostaAdattamentoVideoPartecipante,
    ottieniDiagnosticaChiamata,
    cambiaDispositivoAudio,
    cambiaDispositivoVideo,
    elencaDispositivi,
    terminaChiamata,
    impostaVistaEspansaMobile,
    chiudiErroreChiamata,
  };
};

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  useDispatch as useReduxDispatch,
  useSelector as useReduxSelector,
} from 'react-redux';
import { useChiamate } from '../../application/hooks/useChiamate';
import {
  volumePartecipanteImpostato,
  type ChiamateState,
} from '../../application/store/chiamateSlice';
import type { AvailableMediaDevices } from '../../infrastructure/calls/webrtcAdapter';

type StateWithChiamate = {
  chiamate?: ChiamateState;
};

type ChiamateHookExtensions = ReturnType<typeof useChiamate> & {
  volumiPartecipanti?: Readonly<Record<string, number>>;
  impostaVolumePartecipante?: (chiave: string, volume: number) => void;
  alternaCondivisioneSchermo?: () => Promise<void>;
  supportsScreenShare?: boolean;
};

const EMPTY_VOLUMES: Readonly<Record<string, number>> = {};

export const useCallStageControls = () => {
  const dispatch = useReduxDispatch();
  const storeVolumes = useReduxSelector(
    (state: StateWithChiamate) => state.chiamate?.volumiPartecipanti,
  );
  const chiamate = useChiamate() as ChiamateHookExtensions;
  const {
    alternaCondivisioneSchermo,
    alternaMicrofono,
    alternaWebcam,
    cambiaDispositivoAudio,
    cambiaDispositivoVideo,
    chiamataAttiva,
    elencaDispositivi,
    impostaVistaEspansaMobile,
    impostaVolumePartecipante,
    terminaChiamata,
  } = chiamate;

  const volumiPartecipanti =
    chiamate.volumiPartecipanti ?? storeVolumes ?? EMPTY_VOLUMES;
  const supportsScreenShare = Boolean(chiamate.supportsScreenShare);

  const [availableDevices, setAvailableDevices] = useState<
    AvailableMediaDevices | undefined
  >(undefined);
  const [selectedAudioDeviceId, setSelectedAudioDeviceId] = useState<
    string | undefined
  >(undefined);
  const [selectedVideoDeviceId, setSelectedVideoDeviceId] = useState<
    string | undefined
  >(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleToggleMute = useCallback(() => {
    void alternaMicrofono();
  }, [alternaMicrofono]);

  const handleToggleVideo = useCallback(() => {
    void alternaWebcam();
  }, [alternaWebcam]);

  const handleToggleScreenShare = useCallback(() => {
    void alternaCondivisioneSchermo?.();
  }, [alternaCondivisioneSchermo]);

  const handleChangeParticipantVolume = useCallback(
    (chiave: string, volume: number) => {
      if (impostaVolumePartecipante) {
        impostaVolumePartecipante(chiave, volume);
        return;
      }
      dispatch(volumePartecipanteImpostato({ chiave, volume }));
    },
    [dispatch, impostaVolumePartecipante],
  );

  const handleHangUp = useCallback(() => {
    terminaChiamata('hangup');
  }, [terminaChiamata]);

  const handleToggleExpand = useCallback(() => {
    impostaVistaEspansaMobile(!chiamataAttiva?.vistaEspansaMobile);
  }, [chiamataAttiva?.vistaEspansaMobile, impostaVistaEspansaMobile]);

  const handleRequestDevices = useCallback(() => {
    void elencaDispositivi()
      .then(devices => {
        if (mountedRef.current) {
          setAvailableDevices(devices);
        }
      })
      .catch(() => {});
  }, [elencaDispositivi]);

  const handleSelectAudioDevice = useCallback(
    (deviceId: string) => {
      setSelectedAudioDeviceId(deviceId);
      void cambiaDispositivoAudio(deviceId);
    },
    [cambiaDispositivoAudio],
  );

  const handleSelectVideoDevice = useCallback(
    (deviceId: string) => {
      setSelectedVideoDeviceId(deviceId);
      void cambiaDispositivoVideo(deviceId);
    },
    [cambiaDispositivoVideo],
  );

  return {
    ...chiamate,
    volumiPartecipanti,
    supportsScreenShare,
    availableDevices,
    selectedAudioDeviceId,
    selectedVideoDeviceId,
    handleToggleMute,
    handleToggleVideo,
    handleToggleScreenShare,
    handleChangeParticipantVolume,
    handleHangUp,
    handleToggleExpand,
    handleRequestDevices,
    handleSelectAudioDevice,
    handleSelectVideoDevice,
  };
};

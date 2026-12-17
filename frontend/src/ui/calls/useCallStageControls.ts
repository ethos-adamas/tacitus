import { useCallback, useEffect, useRef, useState } from 'react';
import { useChiamate } from '../../application/hooks/useChiamate';
import type { AvailableMediaDevices } from '../../infrastructure/calls/webrtcAdapter';

export const useCallStageControls = () => {
  const chiamate = useChiamate();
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
    supportsScreenShare,
    terminaChiamata,
    volumiPartecipanti,
  } = chiamate;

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
    void alternaCondivisioneSchermo();
  }, [alternaCondivisioneSchermo]);

  const handleChangeParticipantVolume = useCallback(
    (chiave: string, volume: number) => {
      impostaVolumePartecipante(chiave, volume);
    },
    [impostaVolumePartecipante],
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

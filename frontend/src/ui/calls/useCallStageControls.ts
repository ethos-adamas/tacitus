import { useCallback, useEffect, useRef, useState } from 'react';
import { useChiamate } from '../../application/hooks/useChiamate';
import type { AdattamentoVideoChiamata } from '../../domain/chiamate';
import type { AvailableMediaDevices } from '../../infrastructure/calls/webrtcAdapter';

export const useCallStageControls = () => {
  const chiamate = useChiamate();
  const {
    adattamentoVideoPartecipanti,
    alternaCondivisioneSchermo,
    alternaMicrofono,
    alternaWebcam,
    cambiaDispositivoAudio,
    cambiaDispositivoVideo,
    chiamataAttiva,
    elencaDispositivi,
    impostaAdattamentoVideoPartecipante,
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
  const deviceRequestRef = useRef(0);

  useEffect(() => {
    return () => {
      deviceRequestRef.current += 1;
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

  const handleChangeParticipantVideoFit = useCallback(
    (chiave: string, adattamento: AdattamentoVideoChiamata) => {
      impostaAdattamentoVideoPartecipante(chiave, adattamento);
    },
    [impostaAdattamentoVideoPartecipante],
  );

  const handleHangUp = useCallback(() => {
    terminaChiamata('hangup');
  }, [terminaChiamata]);

  const handleToggleExpand = useCallback(() => {
    impostaVistaEspansaMobile(!chiamataAttiva?.vistaEspansaMobile);
  }, [chiamataAttiva?.vistaEspansaMobile, impostaVistaEspansaMobile]);

  const handleRequestDevices = useCallback(() => {
    const request = ++deviceRequestRef.current;
    setAvailableDevices(undefined);
    void elencaDispositivi()
      .catch(() => ({ audioInputs: [], videoInputs: [] }))
      .then(devices => {
        if (request === deviceRequestRef.current) {
          setAvailableDevices(devices);
        }
      });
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
    adattamentoVideoPartecipanti,
    supportsScreenShare,
    availableDevices,
    selectedAudioDeviceId,
    selectedVideoDeviceId,
    handleToggleMute,
    handleToggleVideo,
    handleToggleScreenShare,
    handleChangeParticipantVolume,
    handleChangeParticipantVideoFit,
    handleHangUp,
    handleToggleExpand,
    handleRequestDevices,
    handleSelectAudioDevice,
    handleSelectVideoDevice,
  };
};

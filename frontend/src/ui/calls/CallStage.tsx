import {
  type CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, Users } from 'lucide-react';
import {
  clampVolumePartecipante,
  contaPartecipantiChiamata,
  DEFAULT_VOLUME_PARTECIPANTE,
  formatDurataChiamata,
  raggruppaPartecipantiPerIdentita,
  type AdattamentoVideoChiamata,
  type ChiamataAttiva,
} from '../../domain/chiamate';
import type { TacitusId } from '../../domain/tacitusId';
import type { AvailableMediaDevices } from '../../infrastructure/calls/webrtcAdapter';
import type { AvatarComponent } from '../identity/AvatarInitial';
import { Button } from '../kit/Button';
import { CallControlsBar } from './CallControlsBar';
import {
  CallParticipantTile,
  type CallParticipantTileData,
} from './CallParticipantTile';
import { CallTileContextMenu } from './CallTileContextMenu';
import { pickLiveVideoTrack } from './callVideoTracks';
import { useCallStageResizer } from './useCallStageResizer';
import { useCallTileContextTrigger } from './useCallTileContextTrigger';

export type { CallParticipantTileData };

const MOBILE_MAX_WIDTH_PX = 720;

const readIsMobileViewport = (): boolean =>
  typeof window !== 'undefined' && window.innerWidth <= MOBILE_MAX_WIDTH_PX;

export type CallStageProps = {
  Avatar?: AvatarComponent;
  chiamata: ChiamataAttiva;
  titolo: string;
  localTacitusId: TacitusId;
  localNome: string;
  localStream?: MediaStream;
  localScreenStream?: MediaStream;
  streamsVersion?: number;
  resolveParticipantName: (tacitusId: TacitusId) => string;
  getRemoteStream: (chiave: string) => MediaStream | undefined;
  getRemoteScreenStream?: (chiave: string) => MediaStream | undefined;
  availableDevices?: AvailableMediaDevices;
  selectedAudioDeviceId?: string;
  selectedVideoDeviceId?: string;
  supportsScreenShare?: boolean;
  volumiPartecipanti?: Readonly<Record<string, number>>;
  adattamentoVideoPartecipanti?: Readonly<
    Record<string, AdattamentoVideoChiamata>
  >;
  onToggleMute: () => void;
  onToggleVideo: () => void;
  onToggleScreenShare?: () => void;
  onHangUp: () => void;
  onToggleExpand: () => void;
  onRequestDevices?: () => void;
  onSelectAudioDevice?: (deviceId: string) => void;
  onSelectVideoDevice?: (deviceId: string) => void;
  onChangeParticipantVolume?: (chiave: string, volume: number) => void;
  onChangeParticipantVideoFit?: (
    chiave: string,
    adattamento: AdattamentoVideoChiamata,
  ) => void;
  nowMs?: number;
};

const CallStage = ({
  Avatar,
  adattamentoVideoPartecipanti,
  availableDevices,
  chiamata,
  getRemoteScreenStream,
  getRemoteStream,
  localNome,
  localScreenStream,
  localStream,
  localTacitusId,
  nowMs,
  onChangeParticipantVideoFit,
  onChangeParticipantVolume,
  onHangUp,
  onRequestDevices,
  onSelectAudioDevice,
  onSelectVideoDevice,
  onToggleExpand,
  onToggleMute,
  onToggleScreenShare,
  onToggleVideo,
  resolveParticipantName,
  selectedAudioDeviceId,
  selectedVideoDeviceId,
  streamsVersion = 0,
  supportsScreenShare = false,
  titolo,
  volumiPartecipanti,
}: CallStageProps) => {
  const stageRef = useRef<HTMLElement | null>(null);
  const [spotlight, setSpotlight] = useState<
    | {
        callId: string;
        chiave: string;
        fitOverride?: AdattamentoVideoChiamata;
      }
    | undefined
  >(undefined);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [openVolumeKey, setOpenVolumeKey] = useState<string | undefined>(
    undefined,
  );
  const [localFitState, setLocalFitState] = useState<{
    callId: string;
    fits: Record<string, AdattamentoVideoChiamata>;
  }>({ callId: chiamata.callId, fits: {} });
  const [tickNow, setTickNow] = useState<number>(() => Date.now());
  const [isMobile, setIsMobile] = useState<boolean>(readIsMobileViewport);

  const isDualStreamMode =
    localScreenStream !== undefined || getRemoteScreenStream !== undefined;

  const handleBeforeOpenContextMenu = useCallback(() => {
    setDevicesOpen(false);
    setOpenVolumeKey(undefined);
  }, []);

  const contextTrigger = useCallTileContextTrigger({
    scopeKey: chiamata.callId,
    onBeforeOpen: handleBeforeOpenContextMenu,
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleViewportResize = () => {
      const next = readIsMobileViewport();
      setIsMobile(current => (current === next ? current : next));
    };
    window.addEventListener('resize', handleViewportResize);
    return () => {
      window.removeEventListener('resize', handleViewportResize);
    };
  }, []);

  const resizer = useCallStageResizer({
    stageRef,
    enabled: !chiamata.vistaEspansaMobile,
    isMobile,
  });

  useEffect(() => {
    if (
      nowMs !== undefined ||
      chiamata.stato !== 'attiva' ||
      chiamata.connessaIl === undefined
    ) {
      return;
    }
    const timer = setInterval(() => {
      setTickNow(Date.now());
    }, 1_000);
    return () => {
      clearInterval(timer);
    };
  }, [chiamata.connessaIl, chiamata.stato, nowMs]);

  const { ownSiblings, remoteGroups } = useMemo(() => {
    const entries = Object.values(chiamata.partecipanti);
    const own: typeof entries = [];
    const remote: typeof entries = [];
    for (const entry of entries) {
      if (entry.tacitusId === localTacitusId) {
        own.push(entry);
      } else {
        remote.push(entry);
      }
    }
    return {
      ownSiblings: own,
      remoteGroups: raggruppaPartecipantiPerIdentita(remote),
    };
  }, [chiamata.partecipanti, localTacitusId]);

  const [prevScreenShareMap, setPrevScreenShareMap] = useState<
    ReadonlyMap<string, boolean>
  >(() => {
    const initial = new Map<string, boolean>();
    for (const group of remoteGroups) {
      initial.set(group.tacitusId, group.haCondivisioneSchermo);
    }
    return initial;
  });

  let screenShareChanged = prevScreenShareMap.size !== remoteGroups.length;
  let newlySharingKey: string | undefined;
  for (const group of remoteGroups) {
    const prev = prevScreenShareMap.get(group.tacitusId);
    if (prev !== group.haCondivisioneSchermo) {
      screenShareChanged = true;
    }
    if (group.haCondivisioneSchermo && prev !== true) {
      newlySharingKey = group.tacitusId;
    }
  }
  if (screenShareChanged) {
    const next = new Map<string, boolean>();
    for (const group of remoteGroups) {
      next.set(group.tacitusId, group.haCondivisioneSchermo);
    }
    setPrevScreenShareMap(next);
    if (newlySharingKey !== undefined) {
      setSpotlight({
        callId: chiamata.callId,
        chiave: isDualStreamMode
          ? `${newlySharingKey}::screen`
          : newlySharingKey,
      });
    }
  }

  const participants = useMemo<CallParticipantTileData[]>(() => {
    const list: CallParticipantTileData[] = [];
    const aggregatedLocalAudioMuted =
      chiamata.audioMuto && ownSiblings.every(sibling => sibling.audioMuto);
    const aggregatedLocalSpeaking =
      chiamata.parlandoLocale || ownSiblings.some(sibling => sibling.parlando);

    if (isDualStreamMode) {
      let selfVideo = chiamata.videoLocale;
      let selfStream = localStream;
      let selfIsLocalPreview = true;
      let selfMirrorVideo = true;

      if (!selfVideo && ownSiblings.length > 0) {
        const siblingWithCamera = ownSiblings.find(sibling => {
          if (!sibling.video) return false;
          return (
            pickLiveVideoTrack(getRemoteStream(sibling.chiave)) !== undefined
          );
        });
        if (siblingWithCamera) {
          selfVideo = true;
          selfStream = getRemoteStream(siblingWithCamera.chiave);
          selfIsLocalPreview = false;
          selfMirrorVideo = false;
        }
      }

      list.push({
        chiave: 'local',
        ownerKey: 'local',
        tileKind: 'camera',
        tacitusId: localTacitusId,
        nome: `${localNome} (Tu)`,
        isLocale: true,
        isLocalPreview: selfIsLocalPreview,
        mirrorVideo: selfMirrorVideo,
        video: selfVideo,
        condivisioneSchermo: false,
        audioMuto: aggregatedLocalAudioMuted,
        parlando: aggregatedLocalSpeaking,
        connesso: true,
        stream: selfStream,
        streamVersion: streamsVersion,
      });

      const localScreenActive = Boolean(chiamata.condivisioneSchermoLocale);
      const siblingScreenDevice = !localScreenActive
        ? ownSiblings.find(sibling => sibling.condivisioneSchermo === true)
        : undefined;
      if (localScreenActive || siblingScreenDevice) {
        let resolvedLocalScreenStream: MediaStream | undefined =
          localScreenActive ? localScreenStream : undefined;
        if (!localScreenActive && siblingScreenDevice) {
          const dedicated = getRemoteScreenStream?.(siblingScreenDevice.chiave);
          resolvedLocalScreenStream =
            pickLiveVideoTrack(dedicated) !== undefined
              ? dedicated
              : !siblingScreenDevice.video
                ? getRemoteStream(siblingScreenDevice.chiave)
                : dedicated;
        }
        list.push({
          chiave: 'local::screen',
          ownerKey: 'local',
          tileKind: 'screen',
          tacitusId: localTacitusId,
          nome: 'Il tuo schermo',
          isLocale: true,
          isLocalPreview: localScreenActive,
          mirrorVideo: false,
          video: false,
          condivisioneSchermo: true,
          audioMuto: false,
          parlando: false,
          connesso: true,
          stream: resolvedLocalScreenStream,
          streamVersion: streamsVersion,
        });
      }

      for (const group of remoteGroups) {
        const remoteName = resolveParticipantName(group.tacitusId);
        const orderedDevices = [
          group.principale,
          ...group.dispositivi.filter(device => device !== group.principale),
        ];
        const cameraDevices = orderedDevices.filter(device => device.video);
        const cameraDeviceWithTrack = cameraDevices.find(
          device =>
            pickLiveVideoTrack(getRemoteStream(device.chiave)) !== undefined,
        );
        const cameraStream =
          cameraDeviceWithTrack !== undefined
            ? getRemoteStream(cameraDeviceWithTrack.chiave)
            : cameraDevices[0]
              ? getRemoteStream(cameraDevices[0].chiave)
              : getRemoteStream(group.principale.chiave);

        list.push({
          chiave: group.tacitusId,
          ownerKey: group.tacitusId,
          tileKind: 'camera',
          tacitusId: group.tacitusId,
          nome: remoteName,
          isLocale: false,
          isLocalPreview: false,
          mirrorVideo: false,
          video: group.haVideo,
          condivisioneSchermo: false,
          audioMuto: group.audioMuto,
          parlando: group.parlando,
          connesso: group.connesso,
          stream: cameraStream,
          streamVersion: streamsVersion,
          fallbackVolumeKeys: group.dispositivi.map(device => device.chiave),
        });

        if (group.haCondivisioneSchermo) {
          const screenDevices = orderedDevices.filter(
            device => device.condivisioneSchermo === true,
          );
          let remoteScreenStream: MediaStream | undefined;
          for (const device of screenDevices) {
            const dedicated = getRemoteScreenStream?.(device.chiave);
            if (pickLiveVideoTrack(dedicated) !== undefined) {
              remoteScreenStream = dedicated;
              break;
            }
          }
          if (!remoteScreenStream) {
            for (const device of screenDevices) {
              if (!device.video) {
                const legacyStream = getRemoteStream(device.chiave);
                if (pickLiveVideoTrack(legacyStream) !== undefined) {
                  remoteScreenStream = legacyStream;
                  break;
                }
              }
            }
          }
          if (!remoteScreenStream && screenDevices[0]) {
            remoteScreenStream = getRemoteScreenStream?.(
              screenDevices[0].chiave,
            );
          }

          list.push({
            chiave: `${group.tacitusId}::screen`,
            ownerKey: group.tacitusId,
            tileKind: 'screen',
            tacitusId: group.tacitusId,
            nome: `Schermo di ${remoteName}`,
            isLocale: false,
            isLocalPreview: false,
            mirrorVideo: false,
            video: false,
            condivisioneSchermo: true,
            audioMuto: false,
            parlando: false,
            connesso: group.connesso,
            stream: remoteScreenStream,
            streamVersion: streamsVersion,
          });
        }
      }

      return list;
    }

    const localHasOwnVideo =
      chiamata.videoLocale || Boolean(chiamata.condivisioneSchermoLocale);
    let selfVideo = chiamata.videoLocale;
    let selfScreenShare = Boolean(chiamata.condivisioneSchermoLocale);
    let selfStream = localStream;
    let selfIsLocalPreview = true;
    let selfMirrorVideo = !selfScreenShare;

    if (!localHasOwnVideo && ownSiblings.length > 0) {
      const ownGroup = raggruppaPartecipantiPerIdentita(ownSiblings)[0];
      const orderedSiblings = ownGroup
        ? [
            ownGroup.principale,
            ...ownGroup.dispositivi.filter(
              item => item !== ownGroup.principale,
            ),
          ]
        : ownSiblings;
      const siblingWithVideo = orderedSiblings.find(sibling => {
        if (!sibling.video && !sibling.condivisioneSchermo) return false;
        const siblingStream = getRemoteStream(sibling.chiave);
        return pickLiveVideoTrack(siblingStream) !== undefined;
      });
      if (siblingWithVideo) {
        selfVideo = siblingWithVideo.video;
        selfScreenShare = Boolean(siblingWithVideo.condivisioneSchermo);
        selfStream = getRemoteStream(siblingWithVideo.chiave);
        selfIsLocalPreview = false;
        selfMirrorVideo = false;
      }
    }

    list.push({
      chiave: 'local',
      tacitusId: localTacitusId,
      nome: `${localNome} (Tu)`,
      isLocale: true,
      isLocalPreview: selfIsLocalPreview,
      mirrorVideo: selfMirrorVideo,
      video: selfVideo,
      condivisioneSchermo: selfScreenShare,
      audioMuto: aggregatedLocalAudioMuted,
      parlando: aggregatedLocalSpeaking,
      connesso: true,
      stream: selfStream,
      streamVersion: streamsVersion,
    });

    for (const group of remoteGroups) {
      const orderedDevices = [
        group.principale,
        ...group.dispositivi.filter(device => device !== group.principale),
      ];
      let selectedStream = getRemoteStream(group.principale.chiave);
      if (
        (group.haVideo || group.haCondivisioneSchermo) &&
        pickLiveVideoTrack(selectedStream) === undefined
      ) {
        const deviceWithVideo = orderedDevices.find(device => {
          if (!device.video && !device.condivisioneSchermo) return false;
          return (
            pickLiveVideoTrack(getRemoteStream(device.chiave)) !== undefined
          );
        });
        if (deviceWithVideo) {
          selectedStream = getRemoteStream(deviceWithVideo.chiave);
        }
      }

      list.push({
        chiave: group.tacitusId,
        tacitusId: group.tacitusId,
        nome: resolveParticipantName(group.tacitusId),
        isLocale: false,
        isLocalPreview: false,
        mirrorVideo: false,
        video: group.haVideo,
        condivisioneSchermo: group.haCondivisioneSchermo,
        audioMuto: group.audioMuto,
        parlando: group.parlando,
        connesso: group.connesso,
        stream: selectedStream,
        streamVersion: streamsVersion,
        fallbackVolumeKeys: group.dispositivi.map(device => device.chiave),
      });
    }
    return list;
  }, [
    chiamata.audioMuto,
    chiamata.condivisioneSchermoLocale,
    chiamata.parlandoLocale,
    chiamata.videoLocale,
    getRemoteScreenStream,
    getRemoteStream,
    isDualStreamMode,
    localNome,
    localScreenStream,
    localStream,
    localTacitusId,
    ownSiblings,
    remoteGroups,
    resolveParticipantName,
    streamsVersion,
  ]);

  const effectiveFitMap = useMemo<
    Readonly<Record<string, AdattamentoVideoChiamata>>
  >(() => {
    if (adattamentoVideoPartecipanti !== undefined) {
      return adattamentoVideoPartecipanti;
    }
    return localFitState.callId === chiamata.callId ? localFitState.fits : {};
  }, [adattamentoVideoPartecipanti, chiamata.callId, localFitState]);

  const activeSpotlight =
    spotlight &&
    spotlight.callId === chiamata.callId &&
    participants.some(p => p.chiave === spotlight.chiave)
      ? spotlight.chiave
      : undefined;

  const handleChangeVideoFit = useCallback(
    (chiave: string, adattamento: AdattamentoVideoChiamata) => {
      if (chiave === activeSpotlight) {
        setSpotlight(current =>
          current &&
          current.callId === chiamata.callId &&
          current.chiave === chiave
            ? { ...current, fitOverride: adattamento }
            : {
                callId: chiamata.callId,
                chiave,
                fitOverride: adattamento,
              },
        );
        return;
      }
      if (onChangeParticipantVideoFit) {
        onChangeParticipantVideoFit(chiave, adattamento);
        return;
      }
      setLocalFitState(current => ({
        callId: chiamata.callId,
        fits: {
          ...(current.callId === chiamata.callId ? current.fits : {}),
          [chiave]: adattamento,
        },
      }));
    },
    [activeSpotlight, chiamata.callId, onChangeParticipantVideoFit],
  );

  const resolveTileVideoFit = useCallback(
    (
      tile: CallParticipantTileData,
      isSpotlight: boolean,
    ): AdattamentoVideoChiamata => {
      if (isSpotlight) {
        return spotlight?.callId === chiamata.callId &&
          spotlight.chiave === tile.chiave &&
          spotlight.fitOverride !== undefined
          ? spotlight.fitOverride
          : 'contain';
      }
      return (
        effectiveFitMap[tile.chiave] ??
        (tile.condivisioneSchermo ? 'contain' : 'cover')
      );
    },
    [chiamata.callId, effectiveFitMap, spotlight],
  );

  const activeOpenVolumeKey =
    openVolumeKey &&
    participants.some(p => !p.isLocale && p.chiave === openVolumeKey)
      ? openVolumeKey
      : undefined;

  const activeContextParticipant = contextTrigger.activeTarget
    ? participants.find(p => p.chiave === contextTrigger.activeTarget?.chiave)
    : undefined;
  const activeContextTarget = activeContextParticipant
    ? contextTrigger.activeTarget
    : undefined;

  useEffect(() => {
    if (!chiamata.vistaEspansaMobile) return;
    const handleEscapeKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented) return;
      if (
        devicesOpen ||
        activeOpenVolumeKey !== undefined ||
        activeContextTarget !== undefined
      ) {
        return;
      }
      event.preventDefault();
      onToggleExpand();
    };
    window.addEventListener('keydown', handleEscapeKey);
    return () => {
      window.removeEventListener('keydown', handleEscapeKey);
    };
  }, [
    activeContextTarget,
    activeOpenVolumeKey,
    chiamata.vistaEspansaMobile,
    devicesOpen,
    onToggleExpand,
  ]);

  const handleToggleSpotlight = useCallback(
    (chiave: string) => {
      setSpotlight(current =>
        current?.callId === chiamata.callId && current.chiave === chiave
          ? undefined
          : { callId: chiamata.callId, chiave },
      );
    },
    [chiamata.callId],
  );

  const handleVolumePopoverOpenChange = useCallback(
    (chiave: string, open: boolean) => {
      if (open) {
        contextTrigger.closeMenu();
      }
      setOpenVolumeKey(current => {
        if (open) return chiave;
        return current === chiave ? undefined : current;
      });
    },
    [contextTrigger],
  );

  const handleDevicesOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        contextTrigger.closeMenu();
        setOpenVolumeKey(undefined);
      }
      setDevicesOpen(open);
      if (open) {
        onRequestDevices?.();
      }
    },
    [contextTrigger, onRequestDevices],
  );

  const handleSelectAudio = useCallback(
    (deviceId: string) => {
      onSelectAudioDevice?.(deviceId);
      setDevicesOpen(false);
    },
    [onSelectAudioDevice],
  );

  const handleSelectVideo = useCallback(
    (deviceId: string) => {
      onSelectVideoDevice?.(deviceId);
      setDevicesOpen(false);
    },
    [onSelectVideoDevice],
  );

  const participantCount = contaPartecipantiChiamata(chiamata, localTacitusId);
  const elapsedMs =
    chiamata.stato === 'attiva' && chiamata.connessaIl !== undefined
      ? Math.max(0, (nowMs ?? tickNow) - chiamata.connessaIl)
      : 0;
  const statusLabel =
    chiamata.stato === 'in-uscita'
      ? 'Chiamata in corso…'
      : chiamata.stato === 'connessione'
        ? 'Connessione…'
        : formatDurataChiamata(elapsedMs);

  const audioInputs = availableDevices?.audioInputs ?? [];
  const videoInputs = availableDevices?.videoInputs ?? [];
  const hasDevicesMenu =
    (onSelectAudioDevice !== undefined || onSelectVideoDevice !== undefined) &&
    (audioInputs.length > 0 ||
      videoInputs.length > 0 ||
      onRequestDevices !== undefined);

  const spotlightParticipant = activeSpotlight
    ? participants.find(p => p.chiave === activeSpotlight)
    : undefined;

  const stripParticipants = useMemo(() => {
    if (!spotlightParticipant) return [];
    const others = participants.filter(
      p => p.chiave !== spotlightParticipant.chiave,
    );
    if (
      spotlightParticipant.tileKind === 'screen' &&
      spotlightParticipant.ownerKey !== undefined
    ) {
      const ownerKey = spotlightParticipant.ownerKey;
      const presenterIndex = others.findIndex(p => p.chiave === ownerKey);
      if (presenterIndex > 0) {
        const [presenter] = others.splice(presenterIndex, 1);
        others.unshift(presenter);
      }
    }
    return others;
  }, [participants, spotlightParticipant]);

  const stageStyle = !chiamata.vistaEspansaMobile
    ? ({ '--call-grid-height': `${resizer.height}px` } as CSSProperties)
    : undefined;

  const stageClasses = [
    'call-stage',
    chiamata.vistaEspansaMobile ? 'expanded' : '',
    resizer.resizing ? 'resizing' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const renderTile = (
    participant: CallParticipantTileData,
    isSpotlight: boolean,
  ) => {
    const resolvedVolume =
      volumiPartecipanti?.[participant.chiave] ??
      participant.fallbackVolumeKeys
        ?.map(key => volumiPartecipanti?.[key])
        .find(value => value !== undefined) ??
      DEFAULT_VOLUME_PARTECIPANTE;
    return (
      <CallParticipantTile
        key={participant.chiave}
        Avatar={Avatar}
        participant={participant}
        isSpotlight={isSpotlight}
        videoFit={resolveTileVideoFit(participant, isSpotlight)}
        contextMenuOpen={activeContextTarget?.chiave === participant.chiave}
        volume={clampVolumePartecipante(resolvedVolume)}
        volumePopoverOpen={activeOpenVolumeKey === participant.chiave}
        onToggleSpotlight={handleToggleSpotlight}
        onVolumePopoverOpenChange={handleVolumePopoverOpenChange}
        onChangeVolume={onChangeParticipantVolume}
        onTileContextMenu={contextTrigger.handleTileContextMenu}
        onTilePointerDown={contextTrigger.handleTilePointerDown}
        onTilePointerMove={contextTrigger.handleTilePointerMove}
        onTilePointerUp={contextTrigger.handleTilePointerUp}
        onTilePointerCancel={contextTrigger.handleTilePointerCancel}
        onTriggerKeyDown={contextTrigger.handleTriggerKeyDown}
        onOpenContextMenuButton={contextTrigger.handleOpenContextMenuButton}
      />
    );
  };

  const stageMarkup = (
    <section
      ref={stageRef}
      className={stageClasses}
      style={stageStyle}
      aria-label={`Chiamata con ${titolo}`}>
      <header className="call-stage-header">
        <div className="call-stage-status">
          <time className="call-stage-duration" aria-live="off">
            {statusLabel}
          </time>
          <span
            className="call-stage-count"
            aria-label={`${participantCount} partecipanti`}>
            <Users size={14} aria-hidden="true" />
            <span>{participantCount}</span>
          </span>
        </div>

        <Button
          type="button"
          variant="ghost"
          className="icon-button call-expand-button"
          aria-label={
            chiamata.vistaEspansaMobile
              ? 'Riduci schermata chiamata'
              : 'Espandi schermata chiamata'
          }
          title={chiamata.vistaEspansaMobile ? 'Riduci' : 'Espandi'}
          onClick={onToggleExpand}>
          {chiamata.vistaEspansaMobile ? (
            <Minimize2 size={18} aria-hidden="true" />
          ) : (
            <Maximize2 size={18} aria-hidden="true" />
          )}
        </Button>
      </header>

      <div
        className={`call-grid-scroll ${spotlightParticipant ? 'is-spotlight' : ''}`.trim()}>
        {spotlightParticipant ? (
          <div className="call-spotlight-layout">
            <div className="call-spotlight-main">
              {renderTile(spotlightParticipant, true)}
            </div>
            {stripParticipants.length > 0 && (
              <div
                className="call-spotlight-strip"
                aria-label="Altri partecipanti">
                {stripParticipants.map(participant =>
                  renderTile(participant, false),
                )}
              </div>
            )}
          </div>
        ) : (
          <div
            className="call-grid"
            data-count={Math.min(participants.length, 8)}>
            {participants.map(participant => renderTile(participant, false))}
          </div>
        )}
      </div>

      <CallControlsBar
        audioMuto={chiamata.audioMuto}
        videoLocale={chiamata.videoLocale}
        condivisioneSchermoLocale={Boolean(chiamata.condivisioneSchermoLocale)}
        supportsScreenShare={supportsScreenShare}
        hasDevicesMenu={hasDevicesMenu}
        devicesOpen={devicesOpen}
        devicesLoading={
          onRequestDevices !== undefined && availableDevices === undefined
        }
        audioInputs={audioInputs}
        videoInputs={videoInputs}
        selectedAudioDeviceId={selectedAudioDeviceId}
        selectedVideoDeviceId={selectedVideoDeviceId}
        onToggleMute={onToggleMute}
        onToggleVideo={onToggleVideo}
        onToggleScreenShare={onToggleScreenShare}
        onDevicesOpenChange={handleDevicesOpenChange}
        onSelectAudioDevice={
          onSelectAudioDevice ? handleSelectAudio : undefined
        }
        onSelectVideoDevice={
          onSelectVideoDevice ? handleSelectVideo : undefined
        }
        onHangUp={onHangUp}
      />

      {!chiamata.vistaEspansaMobile && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="horizontal"
          aria-label="Ridimensiona finestra video"
          aria-valuemin={resizer.minHeight}
          aria-valuemax={resizer.maxHeight}
          aria-valuenow={resizer.height}
          data-dragging={resizer.resizing ? 'true' : undefined}
          className="call-stage-resizer"
          onPointerDown={resizer.handlers.onPointerDown}
          onPointerMove={resizer.handlers.onPointerMove}
          onPointerUp={resizer.handlers.onPointerUp}
          onPointerCancel={resizer.handlers.onPointerCancel}
          onKeyDown={resizer.handlers.onKeyDown}
          onDoubleClick={resizer.handlers.onDoubleClick}
          onTouchStart={resizer.handlers.onTouchStart}
        />
      )}

      <CallTileContextMenu
        target={activeContextTarget}
        participantName={activeContextParticipant?.nome}
        effectiveFit={
          activeContextParticipant
            ? resolveTileVideoFit(
                activeContextParticipant,
                activeContextParticipant.chiave === activeSpotlight,
              )
            : 'cover'
        }
        stageRef={stageRef}
        onChangeFit={handleChangeVideoFit}
        onClose={contextTrigger.closeMenu}
      />
    </section>
  );

  return chiamata.vistaEspansaMobile
    ? createPortal(stageMarkup, document.body)
    : stageMarkup;
};

export default CallStage;

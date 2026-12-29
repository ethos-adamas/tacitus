import { disposizioneMessaggio, stessoBlocco } from '../../domain/cronologia';
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import { Ellipsis, Phone, Users, Video } from 'lucide-react';
import {
  useAzioniGruppi,
  useGruppoAttivo,
} from '../../application/hooks/useGruppi';
import { useSelector } from '../../application/store/hooks';
import {
  selectBozzaGruppo,
  selectChiamateAltriDispositivi,
  type GruppoAttivoView,
} from '../../application/store/selectors';
import {
  contaPartecipantiGruppoUnici,
  type PartecipanteGruppoOnlineChiamata,
} from '../../domain/chiamate';
import type {
  GroupId,
  MembroGruppo,
  MessaggioGruppo,
} from '../../domain/gruppi';
import {
  estrattoRisposta,
  MAX_MESSAGE_LENGTH,
  type Messaggio,
  type MessaggioFissato,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import type { Tema } from '../../domain/preferenze';
import {
  haNicknameLocale,
  nomeVisualizzatoContatto,
  type Contatto,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import type { RecordedVoiceClip } from '../../infrastructure/media/voiceRecorder';
import CallStage from '../calls/CallStage';
import GroupCallActiveBar from '../calls/GroupCallActiveBar';
import SiblingCallBanner from '../calls/SiblingCallBanner';
import { useCallStageControls } from '../calls/useCallStageControls';
import { contactField } from '../contacts/contactField';
import { groupStatusPresentation } from '../contacts/statusLabels';
import ConversationShell from '../conversation/ConversationShell';
import MessageBubbleRow from '../conversation/MessageBubbleRow';
import { PendingVoiceRecordings } from '../conversation/PendingVoiceRecordings';
import MessageComposer, {
  type MentionCandidate,
} from '../conversation/MessageComposer';
import PinnedMessageBanner from '../conversation/PinnedMessageBanner';
import { useConversationTimeline } from '../conversation/useConversationTimeline';
import { Button } from '../kit/Button';

const EMPTY_PINNED_MESSAGES: readonly MessaggioFissato[] = [];
const EMPTY_GROUP_CALL_ROSTER: readonly PartecipanteGruppoOnlineChiamata[] = [];

const GroupSettingsDialog = lazy(() => import('./GroupSettingsDialog'));

type GroupMessageLookup = Readonly<{
  byId: ReadonlyMap<string, MessaggioGruppo>;
  ownSenderIds: ReadonlySet<TacitusId>;
  senderNicknameById: ReadonlyMap<TacitusId, string>;
}>;

const buildGroupMessageLookup = (
  messages: readonly MessaggioGruppo[],
): GroupMessageLookup => {
  const byId = new Map<string, MessaggioGruppo>();
  const ownSenderIds = new Set<TacitusId>();
  const senderNicknameById = new Map<TacitusId, string>();
  for (const item of messages) {
    byId.set(item.id, item);
    if (item.direzione === 'inviato') {
      ownSenderIds.add(item.mittenteId);
    }
    if (!senderNicknameById.has(item.mittenteId)) {
      senderNicknameById.set(item.mittenteId, item.mittenteNickname);
    }
  }
  return { byId, ownSenderIds, senderNicknameById };
};

const isOwnGroupSender = (
  senderId: TacitusId,
  ownId: TacitusId | undefined,
  lookup: GroupMessageLookup,
): boolean => {
  if (ownId && senderId === ownId) return true;
  return lookup.ownSenderIds.has(senderId);
};

const resolveContactDisplayName = (
  tacitusId: TacitusId,
  fallbackNickname: string,
  contatti: Readonly<Record<TacitusId, Contatto>>,
): string => {
  const contatto = contatti[tacitusId];
  return contatto ? nomeVisualizzatoContatto(contatto) : fallbackNickname;
};

const resolveContactOriginalNickname = (
  tacitusId: TacitusId,
  contatti: Readonly<Record<TacitusId, Contatto>>,
): string | undefined => {
  const contatto = contatti[tacitusId];
  return contatto && haNicknameLocale(contatto) ? contatto.nickname : undefined;
};

const resolveGroupSenderName = (
  message: MessaggioGruppo,
  members: Readonly<Record<TacitusId, MembroGruppo>>,
  contatti: Readonly<Record<TacitusId, Contatto>>,
  ownId: TacitusId | undefined,
  selfNickname: string | undefined,
): string => {
  if (ownId && message.mittenteId === ownId) {
    return (
      selfNickname ??
      members[message.mittenteId]?.nickname ??
      message.mittenteNickname
    );
  }
  const fallbackNickname =
    members[message.mittenteId]?.nickname ?? message.mittenteNickname;
  return resolveContactDisplayName(
    message.mittenteId,
    fallbackNickname,
    contatti,
  );
};

const resolveGroupReplyQuoteAuthor = (
  replyTo: RiferimentoRisposta,
  lookup: GroupMessageLookup,
  members: Readonly<Record<TacitusId, MembroGruppo>>,
  contatti: Readonly<Record<TacitusId, Contatto>>,
  ownId: TacitusId | undefined,
): string => {
  if (!replyTo.senderId) {
    const target = lookup.byId.get(replyTo.messageId);
    if (!target) return 'Membro';
    if (target.direzione === 'inviato') return 'Tu';
    const fallbackNickname =
      members[target.mittenteId]?.nickname ?? target.mittenteNickname;
    return resolveContactDisplayName(
      target.mittenteId,
      fallbackNickname,
      contatti,
    );
  }
  if (isOwnGroupSender(replyTo.senderId, ownId, lookup)) return 'Tu';
  const fallbackNickname =
    members[replyTo.senderId]?.nickname ??
    lookup.senderNicknameById.get(replyTo.senderId) ??
    'Membro';
  return resolveContactDisplayName(
    replyTo.senderId,
    fallbackNickname,
    contatti,
  );
};

const resolveGroupReplyBannerAuthor = (
  replyTo: RiferimentoRisposta,
  lookup: GroupMessageLookup,
  members: Readonly<Record<TacitusId, MembroGruppo>>,
  contatti: Readonly<Record<TacitusId, Contatto>>,
  ownId: TacitusId | undefined,
): string => {
  const quoteAuthor = resolveGroupReplyQuoteAuthor(
    replyTo,
    lookup,
    members,
    contatti,
    ownId,
  );
  return quoteAuthor === 'Tu' ? 'te stesso' : quoteAuthor;
};

type GroupConversationComposerProps = {
  groupId: GroupId;
  placeholder: string;
  disabled: boolean;
  photosDisabled: boolean;
  photosDisabledTitle?: string;
  theme: Tema;
  replyTo?: RiferimentoRisposta;
  replyAuthor?: string;
  mentionCandidates: readonly MentionCandidate[];
  onCancelReply: () => void;
  onFocusInput: () => void;
  focusSignal: number;
  onChange: (value: string) => void;
  onSend: () => void;
  onSendVoice: (clip: RecordedVoiceClip) => Promise<void>;
  voiceDisabled: boolean;
};

// Isolated draft subscriber: keystrokes only re-render the composer, never the group chat or history.
const GroupConversationComposer = memo(
  ({
    disabled,
    focusSignal,
    groupId,
    mentionCandidates,
    onCancelReply,
    onChange,
    onFocusInput,
    onSend,
    onSendVoice,
    photosDisabled,
    photosDisabledTitle,
    placeholder,
    replyAuthor,
    replyTo,
    theme,
    voiceDisabled,
  }: GroupConversationComposerProps) => {
    const draft = useSelector(state => selectBozzaGruppo(state, groupId));
    return (
      <MessageComposer
        scope="gruppo"
        tacitusId={groupId}
        value={draft}
        maxLength={MAX_MESSAGE_LENGTH}
        placeholder={placeholder}
        disabled={disabled}
        photosDisabled={photosDisabled}
        photosDisabledTitle={photosDisabledTitle}
        theme={theme}
        replyTo={replyTo}
        replyAuthor={replyAuthor}
        mentionCandidates={mentionCandidates}
        onCancelReply={onCancelReply}
        onFocusInput={onFocusInput}
        focusSignal={focusSignal}
        onChange={onChange}
        onSend={onSend}
        onSendVoice={onSendVoice}
        voiceDisabled={voiceDisabled}
      />
    );
  },
);

type GroupConversationContentProps = {
  group: GruppoAttivoView;
  presences: Record<TacitusId, boolean>;
  onlineCount: number;
  ready: boolean;
  isCreator: boolean;
  onBack: () => void;
  onDraftChange: (bozza: string) => void;
  onSend: () => void;
  onSendVoice: (clip: RecordedVoiceClip) => Promise<void>;
  onSetReply: (rispostaA?: RiferimentoRisposta) => void;
  onReact: (targetMessageId: string, emoji: string | null) => void;
  onVisitReaction: (messageId: string) => void;
  onTogglePin: (targetMessageId: string, fissato: boolean) => void;
};

const GroupConversationContent = ({
  group,
  isCreator,
  onBack,
  onDraftChange,
  onReact,
  onSend,
  onSendVoice,
  onSetReply,
  onTogglePin,
  onVisitReaction,
  onlineCount,
  presences,
  ready,
}: GroupConversationContentProps) => {
  const connection = useSelector(state => state.connessioneRelay);
  const privacy = useSelector(state => state.preferenzeChat.ultraPrivacy);
  const theme = useSelector(state => state.tema.effettivo);
  const contatti = useSelector(state => state.relazioni.contatti);
  const ownId = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : undefined,
  );
  const ownNickname = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.nickname
      : undefined,
  );
  const messageLookup = useMemo(
    () => buildGroupMessageLookup(group.messaggi),
    [group.messaggi],
  );
  const effectiveOwnId = useMemo(
    () => ownId ?? messageLookup.ownSenderIds.values().next().value,
    [messageLookup, ownId],
  );
  const mentionCandidates = useMemo<MentionCandidate[]>(
    () =>
      Object.values(group.membri)
        .filter(member => member.tacitusId !== effectiveOwnId)
        .map(member => {
          const contatto = contatti[member.tacitusId];
          const hasLocal = Boolean(contatto && haNicknameLocale(contatto));
          const localName = contatto
            ? nomeVisualizzatoContatto(contatto)
            : undefined;
          return {
            id: member.tacitusId,
            nickname: member.nickname,
            ...(hasLocal && localName ? { displayName: localName } : {}),
          };
        })
        .sort((a, b) =>
          (a.displayName ?? a.nickname).localeCompare(
            b.displayName ?? b.nickname,
          ),
        ),
    [contatti, effectiveOwnId, group.membri],
  );
  const mentionNicknames = useMemo<ReadonlySet<string>>(
    () =>
      new Set(
        Object.values(group.membri).map(member =>
          member.nickname.toLowerCase(),
        ),
      ),
    [group.membri],
  );

  const { label: subtitle, stateClass } = groupStatusPresentation(
    group.stato,
    onlineCount,
    connection,
    'header',
  );
  const composerDisabled = group.stato !== 'attivo';
  const composerPlaceholder = composerDisabled
    ? 'Solo lettura'
    : 'Scrivi un messaggio…';
  const photosDisabled =
    composerDisabled ||
    (connection === 'online' && !ready) ||
    Object.keys(group.membri).length < 2;
  const photosDisabledTitle =
    !composerDisabled && photosDisabled
      ? 'Le foto possono essere inviate quando la connessione è pronta'
      : undefined;
  const headerField = contactField(group.groupId);
  const {
    adattamentoVideoPartecipanti,
    aggiungiQuestoDispositivoAChiamata,
    availableDevices,
    chiamataAttiva,
    chiamateGruppoAttive,
    entraChiamataGruppo,
    getRemoteScreenStream,
    getRemoteStream,
    handleChangeParticipantVideoFit,
    handleChangeParticipantVolume,
    handleHangUp,
    handleRequestDevices,
    handleSelectAudioDevice,
    handleSelectVideoDevice,
    handleToggleExpand,
    handleToggleMute,
    handleToggleScreenShare,
    handleToggleVideo,
    localScreenStream,
    localStream,
    selectedAudioDeviceId,
    selectedVideoDeviceId,
    streamsVersion,
    supportsScreenShare,
    trasferisciChiamataSuQuestoDispositivo,
    volumiPartecipanti,
  } = useCallStageControls();
  const chiamateAltriDispositivi = useSelector(selectChiamateAltriDispositivi);
  const dispositivi = useSelector(state => state.dispositivi.dispositivi);
  const localDeviceId = useSelector(state => state.dispositivi.deviceIdLocale);
  const isInThisGroupCall =
    chiamataAttiva?.scopeKind === 'gruppo' &&
    chiamataAttiva.scopeId === group.groupId;
  const activeGroupRoster =
    chiamateGruppoAttive[group.groupId] ?? EMPTY_GROUP_CALL_ROSTER;
  const siblingCall = useMemo(
    () =>
      !chiamataAttiva
        ? Object.values(chiamateAltriDispositivi).find(
            item =>
              item.scopeKind === 'gruppo' && item.scopeId === group.groupId,
          )
        : undefined,
    [chiamataAttiva, chiamateAltriDispositivi, group.groupId],
  );
  const ownSiblingInRoster = useMemo(
    () =>
      !chiamataAttiva && effectiveOwnId !== undefined
        ? activeGroupRoster.find(
            participant =>
              participant.tacitusId === effectiveOwnId &&
              participant.deviceId !== undefined &&
              participant.deviceId !== localDeviceId,
          )
        : undefined,
    [activeGroupRoster, chiamataAttiva, effectiveOwnId, localDeviceId],
  );
  const siblingOwnerDeviceId =
    siblingCall?.ownerDeviceId ?? ownSiblingInRoster?.deviceId;
  const hasSiblingGroupCall =
    !chiamataAttiva &&
    (siblingCall !== undefined || ownSiblingInRoster !== undefined);
  const siblingDeviceName = useMemo(
    () =>
      siblingOwnerDeviceId
        ? dispositivi.find(item => item.deviceId === siblingOwnerDeviceId)
            ?.label
        : undefined,
    [dispositivi, siblingOwnerDeviceId],
  );
  const callDisabledReason = (() => {
    if (chiamataAttiva) return 'Hai già una chiamata attiva';
    if (hasSiblingGroupCall) {
      return 'Chiamata già attiva su un altro dispositivo';
    }
    if (connection !== 'online') return 'Connessione al server assente';
    if (!ready) return 'Connessione protetta in corso…';
    return undefined;
  })();
  const callDisabled = callDisabledReason !== undefined;
  const pinnedMessages = group.messaggiFissati ?? EMPTY_PINNED_MESSAGES;
  const pinnedMessageIds = useMemo(
    () => new Set(pinnedMessages.map(item => item.messageId)),
    [pinnedMessages],
  );
  const pinDisabled = composerDisabled || (!ready && connection !== 'online');

  const timeline = useConversationTimeline({
    scopeId: group.groupId,
    kind: 'gruppo',
    title: group.nome,
    messages: group.messaggi,
    ownId: effectiveOwnId,
    contextDisabled: composerDisabled,
    onReact,
  });

  const handleReplyFromMenu = useCallback(
    (message: Messaggio | MessaggioGruppo) => {
      const senderId =
        'mittenteId' in message ? message.mittenteId : effectiveOwnId;
      onSetReply({
        messageId: message.id,
        ...(senderId ? { senderId } : {}),
        excerpt: estrattoRisposta(message),
      });
      timeline.bumpComposerFocus();
    },
    [effectiveOwnId, onSetReply, timeline],
  );

  const handleCancelReply = useCallback(
    () => onSetReply(undefined),
    [onSetReply],
  );

  const handleJumpUnreadReaction = useCallback(() => {
    timeline.jumpToNextUnreadReaction(
      group.reazioniNonLette ?? [],
      onVisitReaction,
    );
  }, [group.reazioniNonLette, onVisitReaction, timeline]);

  const handleTogglePinFromMenu = useCallback(
    (message: Messaggio | MessaggioGruppo) => {
      onTogglePin(message.id, !pinnedMessageIds.has(message.id));
    },
    [onTogglePin, pinnedMessageIds],
  );

  const handleUnpinMessage = useCallback(
    (messageId: string) => {
      onTogglePin(messageId, false);
    },
    [onTogglePin],
  );

  const handleJumpToPinned = useCallback(
    (messageId: string) => {
      timeline.cancelPendingRestore();
      timeline.jumpToMessage(messageId);
    },
    [timeline],
  );

  const handleStartGroupAudioCall = useCallback(() => {
    void entraChiamataGruppo(group.groupId, { video: false });
  }, [entraChiamataGruppo, group.groupId]);

  const handleStartGroupVideoCall = useCallback(() => {
    void entraChiamataGruppo(group.groupId, { video: true });
  }, [entraChiamataGruppo, group.groupId]);

  const handleTransferSiblingGroupCall = useCallback(() => {
    if (!siblingOwnerDeviceId) return;
    void trasferisciChiamataSuQuestoDispositivo(siblingOwnerDeviceId);
  }, [siblingOwnerDeviceId, trasferisciChiamataSuQuestoDispositivo]);

  const handleJoinSiblingGroupCallCompanion = useCallback(() => {
    if (!siblingOwnerDeviceId) return;
    void aggiungiQuestoDispositivoAChiamata(siblingOwnerDeviceId);
  }, [aggiungiQuestoDispositivoAChiamata, siblingOwnerDeviceId]);

  const resolveCallParticipantName = useCallback(
    (tacitusId: TacitusId): string => {
      const fallbackNickname =
        group.membri[tacitusId]?.nickname ??
        messageLookup.senderNicknameById.get(tacitusId) ??
        tacitusId;
      return resolveContactDisplayName(tacitusId, fallbackNickname, contatti);
    },
    [contatti, group.membri, messageLookup],
  );

  const resolvePinnedAuthorName = useCallback(
    (message: Messaggio | MessaggioGruppo) => {
      if (message.direzione === 'inviato') return 'Tu';
      if ('mittenteId' in message) {
        return resolveGroupSenderName(
          message,
          group.membri,
          contatti,
          effectiveOwnId,
          ownNickname,
        );
      }
      return 'Membro';
    },
    [contatti, effectiveOwnId, group.membri, ownNickname],
  );

  const resolveReactionAuthorName = useCallback(
    (tacitusId: TacitusId): string => {
      if (effectiveOwnId && tacitusId === effectiveOwnId) return 'Tu';
      const fallbackNickname =
        group.membri[tacitusId]?.nickname ??
        messageLookup.senderNicknameById.get(tacitusId) ??
        'Membro';
      return resolveContactDisplayName(tacitusId, fallbackNickname, contatti);
    },
    [contatti, effectiveOwnId, group.membri, messageLookup],
  );
  const resolveReactionAuthorNameRef = useRef(resolveReactionAuthorName);
  useEffect(() => {
    resolveReactionAuthorNameRef.current = resolveReactionAuthorName;
  }, [resolveReactionAuthorName]);
  const stableResolveReactionAuthorName = useCallback(
    (tacitusId: TacitusId) => resolveReactionAuthorNameRef.current(tacitusId),
    [],
  );

  const focusedSenderLabel =
    timeline.focusedMessage && timeline.focusedMessage.direzione === 'ricevuto'
      ? resolveGroupSenderName(
          timeline.focusedMessage,
          group.membri,
          contatti,
          effectiveOwnId,
          ownNickname,
        )
      : undefined;
  const focusedReplyQuote = timeline.focusedMessage?.rispostaA
    ? {
        replyTo: timeline.focusedMessage.rispostaA,
        authorName: resolveGroupReplyQuoteAuthor(
          timeline.focusedMessage.rispostaA,
          messageLookup,
          group.membri,
          contatti,
          effectiveOwnId,
        ),
      }
    : undefined;
  const replyAuthor = useMemo(
    () =>
      group.rispostaInCorso
        ? resolveGroupReplyBannerAuthor(
            group.rispostaInCorso,
            messageLookup,
            group.membri,
            contatti,
            effectiveOwnId,
          )
        : undefined,
    [
      contatti,
      effectiveOwnId,
      group.membri,
      group.rispostaInCorso,
      messageLookup,
    ],
  );

  return (
    <ConversationShell
      headerField={headerField}
      onBack={onBack}
      avatar={<Users size={20} />}
      titleTrigger={
        <button
          type="button"
          className="group-title-trigger"
          onClick={timeline.openSettings}
          title="Impostazioni del gruppo">
          {group.nome}
        </button>
      }
      subtitle={
        <small className={`contact-state ${stateClass}`}>{subtitle}</small>
      }
      headerExtraActions={
        group.stato === 'attivo' ? (
          <>
            <Button
              type="button"
              variant="ghost"
              className="chat-call-trigger icon-button"
              disabled={callDisabled}
              onClick={handleStartGroupAudioCall}
              aria-label="Avvia chiamata vocale di gruppo"
              title={callDisabledReason ?? 'Avvia chiamata vocale di gruppo'}>
              <Phone size={20} aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="chat-call-trigger icon-button"
              disabled={callDisabled}
              onClick={handleStartGroupVideoCall}
              aria-label="Avvia videochiamata di gruppo"
              title={callDisabledReason ?? 'Avvia videochiamata di gruppo'}>
              <Video size={20} aria-hidden="true" />
            </Button>
          </>
        ) : undefined
      }
      settingsTrigger={
        <Button
          type="button"
          variant="ghost"
          className="contact-settings-trigger icon-button"
          onClick={timeline.openSettings}
          aria-label="Impostazioni del gruppo"
          title={privacy ? 'Opzioni chat' : `Opzioni di ${group.nome}`}>
          <Ellipsis size={22} aria-hidden="true" />
        </Button>
      }
      settingsDialog={
        timeline.settingsOpen ? (
          <Suspense fallback={null}>
            <GroupSettingsDialog
              key={group.groupId}
              group={group}
              presences={presences}
              isCreator={isCreator}
              open={timeline.settingsOpen}
              onOpenChange={timeline.setSettingsOpen}
              onJumpToMessage={timeline.handleJumpFromSettings}
            />
          </Suspense>
        ) : undefined
      }
      emptyText="La conversazione è vuota."
      isEmpty={group.messaggi.length === 0}
      callStage={
        isInThisGroupCall && chiamataAttiva ? (
          <CallStage
            chiamata={chiamataAttiva}
            titolo={group.nome}
            localTacitusId={effectiveOwnId ?? group.creatoreId}
            localNome={ownNickname ?? 'Io'}
            localStream={localStream}
            localScreenStream={localScreenStream}
            streamsVersion={streamsVersion}
            resolveParticipantName={resolveCallParticipantName}
            getRemoteStream={getRemoteStream}
            getRemoteScreenStream={getRemoteScreenStream}
            availableDevices={availableDevices}
            selectedAudioDeviceId={selectedAudioDeviceId}
            selectedVideoDeviceId={selectedVideoDeviceId}
            supportsScreenShare={supportsScreenShare}
            volumiPartecipanti={volumiPartecipanti}
            adattamentoVideoPartecipanti={adattamentoVideoPartecipanti}
            onToggleMute={handleToggleMute}
            onToggleVideo={handleToggleVideo}
            onToggleScreenShare={handleToggleScreenShare}
            onHangUp={handleHangUp}
            onToggleExpand={handleToggleExpand}
            onRequestDevices={handleRequestDevices}
            onSelectAudioDevice={handleSelectAudioDevice}
            onSelectVideoDevice={handleSelectVideoDevice}
            onChangeParticipantVolume={handleChangeParticipantVolume}
            onChangeParticipantVideoFit={handleChangeParticipantVideoFit}
          />
        ) : hasSiblingGroupCall && group.stato === 'attivo' ? (
          <SiblingCallBanner
            nomeDispositivo={siblingDeviceName}
            numeroPartecipanti={
              activeGroupRoster.length > 0
                ? contaPartecipantiGruppoUnici(activeGroupRoster)
                : undefined
            }
            disabled={connection !== 'online' || !ready}
            onTransfer={handleTransferSiblingGroupCall}
            onJoinCompanion={handleJoinSiblingGroupCallCompanion}
          />
        ) : activeGroupRoster.length > 0 && group.stato === 'attivo' ? (
          <GroupCallActiveBar
            partecipanti={activeGroupRoster}
            disabled={callDisabled}
            onJoinAudio={handleStartGroupAudioCall}
            onJoinVideo={handleStartGroupVideoCall}
          />
        ) : undefined
      }
      pinnedBanner={
        pinnedMessages.length > 0 ? (
          <PinnedMessageBanner
            headerField={headerField}
            pinnedMessages={pinnedMessages}
            messagesById={timeline.messagesById}
            disabled={pinDisabled}
            onJumpToMessage={handleJumpToPinned}
            onUnpin={handleUnpinMessage}
            resolveAuthorName={resolvePinnedAuthorName}
          />
        ) : undefined
      }
      timeline={timeline}
      unreadReactionCount={group.reazioniNonLette?.length ?? 0}
      onJumpUnreadReaction={handleJumpUnreadReaction}
      history={timeline.visibleMessages.map((message, index) => {
        const prev =
          timeline.visibleMessages[index - 1] ??
          timeline.previousBoundaryMessage;
        const next =
          timeline.visibleMessages[index + 1] ?? timeline.nextBoundaryMessage;
        const layout = disposizioneMessaggio(
          prev,
          message,
          next,
          timeline.firstUnreadId,
        );
        const showSender =
          message.direzione === 'ricevuto' &&
          (!stessoBlocco(prev, message) || layout.firstUnread);
        return (
          <MessageBubbleRow
            key={message.id}
            message={message}
            scopeId={group.groupId}
            ownId={effectiveOwnId}
            defaultReplyAuthor="Membro"
            senderName={
              showSender
                ? resolveGroupSenderName(
                    message,
                    group.membri,
                    contatti,
                    effectiveOwnId,
                    ownNickname,
                  )
                : undefined
            }
            senderField={
              showSender ? contactField(message.mittenteId) : undefined
            }
            senderOriginalNickname={
              showSender &&
              !(effectiveOwnId && message.mittenteId === effectiveOwnId)
                ? resolveContactOriginalNickname(message.mittenteId, contatti)
                : undefined
            }
            replyAuthor={
              message.rispostaA
                ? resolveGroupReplyQuoteAuthor(
                    message.rispostaA,
                    messageLookup,
                    group.membri,
                    contatti,
                    effectiveOwnId,
                  )
                : undefined
            }
            {...layout}
            selected={timeline.actions.selected.has(message.id)}
            onSelect={
              timeline.actions.selected.size
                ? timeline.actions.toggle
                : undefined
            }
            pinned={pinnedMessageIds.has(message.id)}
            highlighted={timeline.highlightedMessageId === message.id}
            highlightRanges={timeline.rangesByMessageId?.get(message.id)}
            mentionNicknames={mentionNicknames}
            selfNickname={ownNickname}
            reactionsDisabled={composerDisabled}
            resolveReactionAuthorName={stableResolveReactionAuthorName}
            handlers={timeline.bubbleHandlers}
          />
        );
      })}
      contextMenu={{
        message: timeline.focusedMessage,
        senderLabel: focusedSenderLabel,
        replyQuote: focusedReplyQuote,
        albumImages: timeline.focusedAlbumImages,
        ownReaction: timeline.focusedOwnReaction,
        theme,
        onReact,
        onReply: handleReplyFromMenu,
        isPinned: timeline.focusedMessage
          ? pinnedMessageIds.has(timeline.focusedMessage.id)
          : false,
        pinDisabled,
        onTogglePin: handleTogglePinFromMenu,
      }}
      composerPrefix={
        group.stato === 'rimosso' ? (
          <p role="status" className="group-readonly-banner">
            Sei stato rimosso dal gruppo: puoi solo leggere i messaggi.
          </p>
        ) : group.stato === 'eliminato' ? (
          <p role="status" className="group-readonly-banner">
            Il gruppo è stato eliminato: puoi solo leggere i messaggi.
          </p>
        ) : (
          <PendingVoiceRecordings scopeId={group.groupId} group />
        )
      }
      composer={
        <GroupConversationComposer
          key={group.groupId}
          groupId={group.groupId}
          placeholder={composerPlaceholder}
          disabled={composerDisabled}
          photosDisabled={photosDisabled}
          photosDisabledTitle={photosDisabledTitle}
          theme={theme}
          replyTo={group.rispostaInCorso}
          replyAuthor={replyAuthor}
          mentionCandidates={mentionCandidates}
          onCancelReply={handleCancelReply}
          onFocusInput={timeline.handleComposerFocus}
          focusSignal={timeline.focusSignal}
          onChange={onDraftChange}
          onSend={onSend}
          onSendVoice={onSendVoice}
          voiceDisabled={composerDisabled}
        />
      }
    />
  );
};

const GroupConversation = () => {
  const gruppoAttivo = useGruppoAttivo();
  const {
    aggiornaBozzaGruppo,
    fissaMessaggioGruppo,
    impostaRispostaGruppo,
    inviaMessaggioGruppo,
    inviaMessaggioVocale,
    reagisciGruppo,
    selezionaGruppo,
    visitaReazioneGruppo,
  } = useAzioniGruppi();

  const activeGroupId = gruppoAttivo?.gruppo.groupId;
  const closeGroup = useCallback(
    () => selezionaGruppo(undefined),
    [selezionaGruppo],
  );
  const updateDraft = useCallback(
    (bozza: string) => {
      if (activeGroupId) aggiornaBozzaGruppo(activeGroupId, bozza);
    },
    [activeGroupId, aggiornaBozzaGruppo],
  );
  const sendMessage = useCallback(() => {
    if (activeGroupId) inviaMessaggioGruppo(activeGroupId);
  }, [activeGroupId, inviaMessaggioGruppo]);
  const handleSendVoice = useCallback(
    async (clip: RecordedVoiceClip): Promise<void> => {
      if (activeGroupId) {
        await inviaMessaggioVocale(activeGroupId, clip);
      }
    },
    [activeGroupId, inviaMessaggioVocale],
  );
  const setReply = useCallback(
    (rispostaA?: RiferimentoRisposta) => {
      if (activeGroupId) impostaRispostaGruppo(activeGroupId, rispostaA);
    },
    [activeGroupId, impostaRispostaGruppo],
  );
  const reactToMessage = useCallback(
    (targetMessageId: string, emoji: string | null) => {
      if (activeGroupId) reagisciGruppo(activeGroupId, targetMessageId, emoji);
    },
    [activeGroupId, reagisciGruppo],
  );
  const visitReaction = useCallback(
    (messageId: string) => {
      if (activeGroupId) visitaReazioneGruppo(activeGroupId, messageId);
    },
    [activeGroupId, visitaReazioneGruppo],
  );
  const togglePinMessage = useCallback(
    (targetMessageId: string, fissato: boolean) => {
      if (activeGroupId) {
        fissaMessaggioGruppo?.(activeGroupId, targetMessageId, fissato);
      }
    },
    [activeGroupId, fissaMessaggioGruppo],
  );

  return (
    <section className="conversation">
      {gruppoAttivo ? (
        <GroupConversationContent
          key={gruppoAttivo.gruppo.groupId}
          group={gruppoAttivo.gruppo}
          presences={gruppoAttivo.presenze}
          onlineCount={gruppoAttivo.onlineCount}
          ready={gruppoAttivo.pronto}
          isCreator={gruppoAttivo.sonoCreatore}
          onBack={closeGroup}
          onDraftChange={updateDraft}
          onSend={sendMessage}
          onSendVoice={handleSendVoice}
          onSetReply={setReply}
          onReact={reactToMessage}
          onVisitReaction={visitReaction}
          onTogglePin={togglePinMessage}
        />
      ) : (
        <p className="empty">Scegli una conversazione.</p>
      )}
    </section>
  );
};

export default GroupConversation;

import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowLeft,
  BellOff,
  Check,
  GripVertical,
  PanelLeftClose,
  PenLine,
  Pin,
  Plus,
  QrCode,
  Search,
  ShieldBan,
  ShieldCheck,
  UserRound,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import { useChatArchiviate } from '../../application/hooks/useChatArchiviate';
import { useChatFissate } from '../../application/hooks/useChatFissate';
import { useElencoConversazioni } from '../../application/hooks/useElencoConversazioni';
import { useAzioniGruppi } from '../../application/hooks/useGruppi';
import { useRelazioni } from '../../application/hooks/useRelazioni';
import { useDispatch, useSelector } from '../../application/store/hooks';
import type { ConnessioneRelay } from '../../application/store/connessioneRelaySlice';
import { conversazioneSelezionata } from '../../application/store/conversazioniSlice';
import {
  gruppoSelezionato,
  messaggiSalvatiSelezionati,
} from '../../application/store/eventi';
import {
  avvisoMostrato,
  erroreMostrato,
} from '../../application/store/feedbackSlice';
import {
  navigazioneMessaggioRichiesta,
  pannelloContattiAlternato,
  pannelloContattiImpostato,
  selezioneChatAvviata,
  selezioneChatChiusa,
} from '../../application/store/navigazioneSlice';
import {
  selectBozzaConversazione,
  selectBozzaGruppo,
  selectIdentitaBloccate,
  selectInvitiGruppoRicevuti,
  selectRichiesteContattoRicevute,
  type VoceChatElenco,
} from '../../application/store/selectors';
import { contaPartecipantiGruppoUnici } from '../../domain/chiamate';
import type { ChiaveChat } from '../../domain/elencoChat';
import {
  parseGroupId,
  type GroupId,
  type InvitoGruppoRicevuto,
} from '../../domain/gruppi';
import {
  nomeVisualizzatoContatto,
  type RichiestaContattoRicevuta,
} from '../../domain/relazioni';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import {
  capturePendingContactLinkResult,
  clearPendingContactLink,
} from '../../infrastructure/contacts/contactLink';
import {
  readArchiveRowCollapsed,
  writeArchiveRowCollapsed,
} from '../../infrastructure/layout/archiveRowPreference';
import type { SearchChatKind } from '../../infrastructure/search/messageSearchIndex';
import GlobalSearchPanel from '../conversation/GlobalSearchPanel';
import { ProfilePhoto } from '../identity/ProfilePhoto';
import { Button } from '../kit/Button';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { CheckboxField } from '../kit/Fields';
import ArchivedChatsRow from './ArchivedChatsRow';
import ChatContextMenu from './ChatContextMenu';
import { useChatSelection } from './useChatSelection';
import { ChatSelection } from './ChatSelection';
import { useMuteStatus } from './useMuteStatus';
import { ChatPreview } from './ChatPreview';
import { useDraftPreview } from './useDraftPreview';
import { contactField } from './contactField';
import { contactStatusLabel, groupStatusPresentation } from './statusLabels';
import { useArchivePullReveal } from './useArchivePullReveal';
import { useChatContextTrigger } from './useChatContextTrigger';
import { usePinnedChatDrag } from './usePinnedChatDrag';

const MOBILE_MAX_WIDTH_PX = 720;

const preventRowMenu = (event: ReactMouseEvent<HTMLButtonElement>) =>
  event.preventDefault();

const readIsMobileViewport = (): boolean =>
  typeof window !== 'undefined' && window.innerWidth <= MOBILE_MAX_WIDTH_PX;

const CreateGroupDialog = lazy(() => import('../groups/CreateGroupDialog'));
const AddContactDialog = lazy(() => import('./AddContactDialog'));
const ShareIdentityDialog = lazy(() => import('./ShareIdentityDialog'));

type RowContextHandlers = {
  onContextMenu: (
    chiave: ChiaveChat,
    event: ReactMouseEvent<HTMLElement>,
  ) => void;
  onRowPointerDown: (
    chiave: ChiaveChat,
    event: ReactPointerEvent<HTMLElement>,
  ) => void;
  onRowPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onRowPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onRowPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
};

type IntentRowProps = {
  isOnline: boolean;
  tacitusId: TacitusId;
};

const IntentRow = memo(({ isOnline, tacitusId }: IntentRowProps) => {
  const { annullaIntento } = useRelazioni();
  const nicknameContestoGruppo = useSelector(
    state => state.relazioni.intenti[tacitusId]?.nicknameContestoGruppo,
  );
  const cancel = () => annullaIntento(tacitusId);
  const cancelLabel = nicknameContestoGruppo
    ? `Annulla richiesta a ${nicknameContestoGruppo}`
    : 'Annulla richiesta';
  const initial = nicknameContestoGruppo
    ? (Array.from(nicknameContestoGruppo)[0]?.toUpperCase() ?? '?')
    : undefined;
  return (
    <div data-private className="contact contact-intent">
      {nicknameContestoGruppo ? (
        <span
          className="avatar"
          data-field={contactField(tacitusId)}
          aria-hidden="true">
          {initial}
        </span>
      ) : (
        <span className="avatar" aria-hidden="true">
          <UserRound size={22} />
        </span>
      )}
      <span>
        {nicknameContestoGruppo ? (
          <>
            <strong>{nicknameContestoGruppo}</strong>
            <small>Richiesta inviata · In attesa</small>
          </>
        ) : (
          <>
            <strong>Richiesta inviata</strong>
            <small>In attesa di risposta</small>
          </>
        )}
        <code title={tacitusId}>{tacitusId}</code>
      </span>
      <Button
        type="button"
        variant="ghost"
        className="icon-button"
        disabled={!isOnline}
        onClick={cancel}
        aria-label={cancelLabel}
        title={cancelLabel}>
        <X size={20} aria-hidden="true" />
      </Button>
    </div>
  );
});

type ConversationRowProps = Extract<VoceChatElenco, { tipo: 'conversazione' }> &
  RowContextHandlers & {
    onSelect: (tacitusId: TacitusId) => void;
  };

const ConversationRow = memo(
  ({
    attiva,
    chiave,
    fissata,
    nickname,
    nicknameOriginale,
    nonLetti,
    onContextMenu,
    onRowPointerCancel,
    onRowPointerDown,
    onRowPointerMove,
    onRowPointerUp,
    onSelect,
    rinominato,
    stato,
    tacitusId,
  }: ConversationRowProps) => {
    const draft = useDraftPreview(tacitusId, selectBozzaConversazione);
    const silenziato = useMuteStatus(
      useSelector(state => state.preferenzeChat.silenziaContatti[tacitusId]),
    );
    const fotoInAttesa = useSelector(state => !!state.album.offerte[tacitusId]);
    const fileInAttesa = useSelector(
      state => !!state.album.offerteFile[tacitusId],
    );
    const offertaInAttesaLabel =
      fotoInAttesa && fileInAttesa
        ? 'Allegati da accettare'
        : fotoInAttesa
          ? 'Foto da accettare'
          : fileInAttesa
            ? 'File da accettare'
            : undefined;
    const { checked, handleSelectionKey, toggle } = useChatSelection(chiave);
    const select = () => onSelect(tacitusId);
    const handleContextMenu = (event: ReactMouseEvent<HTMLButtonElement>) =>
      onContextMenu(chiave, event);
    const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) =>
      onRowPointerDown(chiave, event);
    const accessibleName = rinominato
      ? `${nickname} (originale: ${nicknameOriginale})`
      : nickname;
    const label = contactStatusLabel(stato);
    return (
      <Button
        type="button"
        variant="ghost"
        className={`contact ${stato} ${attiva ? 'selected' : ''}`}
        data-private
        data-chat-row={chiave}
        aria-pressed={checked}
        aria-keyshortcuts="Control+Space"
        onKeyDown={handleSelectionKey}
        aria-current={attiva ? 'true' : undefined}
        aria-description={draft ? 'Bozza' : undefined}
        aria-label={`${accessibleName}, ${label}${fissata ? ', fissata' : ''}${silenziato ? ', silenziato' : ''}${offertaInAttesaLabel ? `, ${offertaInAttesaLabel.toLowerCase()}` : ''}${nonLetti > 0 ? `, ${nonLetti} non letti` : ''}`}
        title={`${accessibleName} · ${label}${fissata ? ' · fissata' : ''}${silenziato ? ' · silenziato' : ''}`}
        onClick={checked === undefined ? select : toggle}
        onContextMenu={
          checked === undefined ? handleContextMenu : preventRowMenu
        }
        onPointerDown={checked === undefined ? handlePointerDown : undefined}
        onPointerMove={onRowPointerMove}
        onPointerLeave={onRowPointerCancel}
        onPointerUp={onRowPointerUp}
        onPointerCancel={onRowPointerCancel}>
        <span
          className="avatar"
          data-field={contactField(tacitusId)}
          aria-hidden="true">
          {checked ? (
            <Check size={20} />
          ) : (
            <ProfilePhoto tacitusId={tacitusId} name={nickname} />
          )}
        </span>
        <span>
          <span className="contact-name-row">
            <strong className="contact-name-title">{nickname}</strong>
            {rinominato && (
              <PenLine
                size={13}
                className="contact-renamed-icon"
                aria-hidden="true"
              />
            )}
            {silenziato && (
              <BellOff
                size={13}
                className="group-muted-icon"
                aria-hidden="true"
              />
            )}
            {fissata && (
              <Pin size={13} className="chat-pin-icon" aria-hidden="true" />
            )}
          </span>
          <ChatPreview
            draft={draft}
            source={{ tacitusId }}
            stateClass={stato}
            status={label}
          />
          {offertaInAttesaLabel && <small>{offertaInAttesaLabel}</small>}
        </span>
        {nonLetti > 0 && (
          <b className={silenziato ? 'unread muted' : 'unread'}>{nonLetti}</b>
        )}
      </Button>
    );
  },
);

type GroupInviteRowProps = {
  collapsed: boolean;
  invito: InvitoGruppoRicevuto;
  onAccept: (groupId: GroupId) => void;
  onDecline: (groupId: GroupId) => void;
  onExpand: () => void;
};

const GroupInviteRow = memo(
  ({
    collapsed,
    invito,
    onAccept,
    onDecline,
    onExpand,
  }: GroupInviteRowProps) => {
    const creatorContact = useSelector(
      state => state.relazioni.contatti[invito.creatoreId],
    );
    const creatorName = creatorContact
      ? nomeVisualizzatoContatto(creatorContact)
      : invito.creatoreNickname;
    const accept = () => onAccept(invito.groupId);
    const decline = () => onDecline(invito.groupId);
    const content = (
      <>
        <span
          className="avatar"
          data-field={contactField(invito.groupId)}
          aria-hidden="true">
          <Users size={22} />
        </span>
        <span className="group-invite-info">
          <strong>{invito.nome}</strong>
          <small>Invito da {creatorName}</small>
        </span>
      </>
    );
    if (collapsed) {
      const expandLabel = `Invito al gruppo ${invito.nome} da ${creatorName}, espandi per rispondere`;
      return (
        <Button
          type="button"
          variant="ghost"
          data-private
          className="contact group-invite"
          aria-label={expandLabel}
          title={expandLabel}
          onClick={onExpand}>
          {content}
          <b className="unread invite-badge" aria-hidden="true">
            !
          </b>
        </Button>
      );
    }
    return (
      <div
        data-private
        className="contact group-invite"
        title={`Invito a ${invito.nome} da ${creatorName}`}>
        {content}
        <div className="group-invite-actions">
          <Button type="button" variant="primary" onClick={accept}>
            Accetta
          </Button>
          <Button type="button" onClick={decline}>
            Rifiuta
          </Button>
        </div>
      </div>
    );
  },
);

type GroupRowProps = Extract<VoceChatElenco, { tipo: 'gruppo' }> &
  RowContextHandlers & {
    connection: ConnessioneRelay;
    onSelect: (groupId: GroupId) => void;
  };

const GroupRow = memo(
  ({
    attiva,
    chiave,
    connection,
    fissata,
    groupId,
    nome,
    nonLetti,
    onContextMenu,
    onRowPointerCancel,
    onRowPointerDown,
    onRowPointerMove,
    onRowPointerUp,
    onSelect,
    onlineCount,
    stato,
  }: GroupRowProps) => {
    const draft = useDraftPreview(groupId, selectBozzaGruppo);
    const silenziato = useMuteStatus(
      useSelector(state => state.gruppi.perGruppo[groupId]?.silenziatoFinoA),
    );
    const callParticipantsCount = useSelector(state => {
      const roster = state.chiamate?.chiamateGruppoAttive[groupId];
      return roster ? contaPartecipantiGruppoUnici(roster) : 0;
    });
    const { label, stateClass } = groupStatusPresentation(
      stato,
      onlineCount,
      connection,
      'list',
    );
    const { checked, handleSelectionKey, toggle } = useChatSelection(chiave);
    const select = () => onSelect(groupId);
    const handleContextMenu = (event: ReactMouseEvent<HTMLButtonElement>) =>
      onContextMenu(chiave, event);
    const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) =>
      onRowPointerDown(chiave, event);
    const callActiveSuffix =
      callParticipantsCount > 0
        ? `, chiamata attiva (${callParticipantsCount})`
        : '';
    return (
      <Button
        type="button"
        variant="ghost"
        className={`contact ${stateClass} ${attiva ? 'selected' : ''}`}
        data-private
        data-chat-row={chiave}
        aria-pressed={checked}
        aria-keyshortcuts="Control+Space"
        onKeyDown={handleSelectionKey}
        aria-current={attiva ? 'true' : undefined}
        aria-description={draft ? 'Bozza' : undefined}
        aria-label={`${nome}, ${label}${fissata ? ', fissata' : ''}${silenziato ? ', silenziato' : ''}${callActiveSuffix}${nonLetti > 0 ? `, ${nonLetti} non letti` : ''}`}
        title={`${nome} · ${label}${fissata ? ' · fissata' : ''}${silenziato ? ' · silenziato' : ''}${callActiveSuffix}`}
        onClick={checked === undefined ? select : toggle}
        onContextMenu={
          checked === undefined ? handleContextMenu : preventRowMenu
        }
        onPointerDown={checked === undefined ? handlePointerDown : undefined}
        onPointerMove={onRowPointerMove}
        onPointerLeave={onRowPointerCancel}
        onPointerUp={onRowPointerUp}
        onPointerCancel={onRowPointerCancel}>
        <span
          className="avatar"
          data-field={contactField(groupId)}
          aria-hidden="true">
          {checked ? <Check size={20} /> : <Users size={20} />}
        </span>
        <span>
          <strong className="group-row-name">
            <span className="group-row-title">{nome}</span>
            {callParticipantsCount > 0 && (
              <Volume2
                size={13}
                className="group-call-active-icon"
                aria-hidden="true"
              />
            )}
            {silenziato && (
              <BellOff
                size={13}
                className="group-muted-icon"
                aria-hidden="true"
              />
            )}
            {fissata && (
              <Pin size={13} className="chat-pin-icon" aria-hidden="true" />
            )}
          </strong>
          <ChatPreview
            draft={draft}
            source={{ groupId }}
            stateClass={stateClass}
            status={label}
          />
        </span>
        {nonLetti > 0 && (
          <b className={`unread${silenziato ? ' muted' : ''}`}>{nonLetti}</b>
        )}
      </Button>
    );
  },
);

type PinnedChatItemProps = RowContextHandlers & {
  voce: VoceChatElenco;
  connection: ConnessioneRelay;
  collapsed: boolean;
  canReorder: boolean;
  onSelectContact: (tacitusId: TacitusId) => void;
  onSelectGroup: (groupId: GroupId) => void;
  registerItemRef: (chiave: ChiaveChat, element: HTMLElement | null) => void;
  onItemPointerDown: (
    chiave: ChiaveChat,
    event: ReactPointerEvent<HTMLElement>,
  ) => void;
  onItemKeyDown: (
    chiave: ChiaveChat,
    event: ReactKeyboardEvent<HTMLElement>,
  ) => void;
};

const PinnedChatItem = memo(
  ({
    canReorder,
    collapsed,
    connection,
    onContextMenu,
    onItemKeyDown,
    onItemPointerDown,
    onRowPointerCancel,
    onRowPointerDown,
    onRowPointerMove,
    onRowPointerUp,
    onSelectContact,
    onSelectGroup,
    registerItemRef,
    voce,
  }: PinnedChatItemProps) => {
    const chiave = voce.chiave;
    const setRef = useCallback(
      (element: HTMLDivElement | null) => registerItemRef(chiave, element),
      [chiave, registerItemRef],
    );
    const handlePointerDown = useCallback(
      (event: ReactPointerEvent<HTMLDivElement>) =>
        onItemPointerDown(chiave, event),
      [chiave, onItemPointerDown],
    );
    const handleKeyDown = useCallback(
      (event: ReactKeyboardEvent<HTMLDivElement>) =>
        onItemKeyDown(chiave, event),
      [chiave, onItemKeyDown],
    );
    const displayLabel = voce.tipo === 'gruppo' ? voce.nome : voce.nickname;

    return (
      <div
        ref={setRef}
        className="pinned-chat-item"
        role="listitem"
        data-chat-key={chiave}
        onPointerDown={handlePointerDown}
        onKeyDown={handleKeyDown}>
        {voce.tipo === 'gruppo' ? (
          <GroupRow
            {...voce}
            connection={connection}
            onSelect={onSelectGroup}
            onContextMenu={onContextMenu}
            onRowPointerDown={onRowPointerDown}
            onRowPointerMove={onRowPointerMove}
            onRowPointerUp={onRowPointerUp}
            onRowPointerCancel={onRowPointerCancel}
          />
        ) : (
          <ConversationRow
            {...voce}
            onSelect={onSelectContact}
            onContextMenu={onContextMenu}
            onRowPointerDown={onRowPointerDown}
            onRowPointerMove={onRowPointerMove}
            onRowPointerUp={onRowPointerUp}
            onRowPointerCancel={onRowPointerCancel}
          />
        )}
        {canReorder && !collapsed && (
          <Button
            type="button"
            variant="ghost"
            className="pinned-drag-handle icon-button"
            aria-label={`Riordina chat fissata ${displayLabel}`}
            title="Trascina per riordinare">
            <GripVertical size={15} aria-hidden="true" />
          </Button>
        )}
      </div>
    );
  },
);

type BlockedRowProps = { tacitusId: TacitusId };

const BlockedRow = memo(({ tacitusId }: BlockedRowProps) => {
  const { sbloccaContatto } = useRelazioni();
  const unblock = () => sbloccaContatto(tacitusId);
  return (
    <div data-private className="contact blocked-contact">
      <span className="avatar" aria-hidden="true">
        <ShieldBan size={22} />
      </span>
      <span className="blocked-contact-info">
        <strong>Identità bloccata</strong>
        <code title={tacitusId}>{tacitusId}</code>
      </span>
      <div className="blocked-contact-actions">
        <Button
          type="button"
          onClick={unblock}
          aria-label="Sblocca"
          title="Sblocca">
          <ShieldCheck className="unblock-icon" size={22} aria-hidden="true" />
          <span>Sblocca</span>
        </Button>
      </div>
    </div>
  );
});

type ContactRequestRowProps = {
  collapsed: boolean;
  isOnline: boolean;
  richiesta: RichiestaContattoRicevuta;
  onAccept: (tacitusId: TacitusId) => boolean;
  onDecline: (tacitusId: TacitusId) => void;
  onBlock: (tacitusId: TacitusId) => void;
  onExpand: () => void;
};

const ContactRequestRow = memo(
  ({
    collapsed,
    isOnline,
    onAccept,
    onBlock,
    onDecline,
    onExpand,
    richiesta,
  }: ContactRequestRowProps) => {
    const [accepting, setAccepting] = useState(false);
    const acceptingRef = useRef(false);

    useEffect(() => {
      if (!isOnline && acceptingRef.current) {
        acceptingRef.current = false;
        setAccepting(false);
      }
    }, [isOnline]);

    const accept = () => {
      if (acceptingRef.current || !isOnline) return;
      acceptingRef.current = true;
      setAccepting(true);
      if (!onAccept(richiesta.tacitusId)) {
        acceptingRef.current = false;
        setAccepting(false);
      }
    };
    const decline = () => onDecline(richiesta.tacitusId);
    const block = () => onBlock(richiesta.tacitusId);
    const initial = richiesta.nickname[0]?.toUpperCase() ?? '?';
    const content = (
      <>
        <span
          className="avatar"
          data-field={contactField(richiesta.tacitusId)}
          aria-hidden="true">
          {initial}
        </span>
        <span className="contact-request-info">
          <strong>{richiesta.nickname}</strong>
          <small>Richiesta di contatto</small>
          <code className="contact-request-code" title={richiesta.tacitusId}>
            {richiesta.tacitusId}
          </code>
        </span>
      </>
    );
    if (collapsed) {
      const expandLabel = `Richiesta di contatto da ${richiesta.nickname}, espandi per rispondere`;
      return (
        <Button
          type="button"
          variant="ghost"
          data-private
          className="contact contact-request"
          data-request-id={richiesta.tacitusId}
          aria-label={expandLabel}
          title={expandLabel}
          onClick={onExpand}>
          {content}
          <b className="unread invite-badge" aria-hidden="true">
            !
          </b>
        </Button>
      );
    }
    return (
      <div
        data-private
        className="contact contact-request"
        data-request-id={richiesta.tacitusId}
        title={`Richiesta di contatto da ${richiesta.nickname}`}>
        {content}
        <div className="contact-request-actions">
          <Button
            type="button"
            variant="primary"
            disabled={!isOnline || accepting}
            onClick={accept}>
            Accetta
          </Button>
          <Button type="button" disabled={!isOnline} onClick={decline}>
            Rifiuta
          </Button>
          <ConfirmDialog
            trigger={
              <Button type="button" variant="danger">
                Blocca
              </Button>
            }
            title="Bloccare questa identità?"
            sensitive="description"
            description={`Bloccare ${richiesta.nickname}? Non potrà più inviarti richieste di contatto.`}
            confirmLabel="Blocca definitivamente"
            onConfirm={block}
          />
        </div>
      </div>
    );
  },
);

const ConversationList = () => {
  const dispatch = useDispatch();
  const selecting = useSelector(
    state => state.navigazione.selezioneChat !== undefined,
  );
  const collapsed = useSelector(state => state.navigazione.contattiRidotti);
  const connection = useSelector(state => state.connessioneRelay);
  const isOnline = connection === 'online';
  const localIdentity = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita
      : undefined,
  );
  const mioTacitusId = localIdentity?.tacitusId;
  const contattiMap = useSelector(state => state.relazioni.contatti);
  const blocchiMap = useSelector(state => state.relazioni.blocchi);
  const intentiMap = useSelector(state => state.relazioni.intenti);
  const richiesteRicevuteMap = useSelector(
    state => state.relazioni.richiesteRicevute,
  );
  const { seleziona, voci } = useElencoConversazioni();
  const invitiRicevuti = useSelector(selectInvitiGruppoRicevuti);
  const { accettaInvito, rifiutaInvito, selezionaGruppo } = useAzioniGruppi();
  const { accettaRichiesta, bloccaRichiesta, rifiutaRichiesta } =
    useRelazioni();
  const pendingAutoOpenIdRef = useRef<TacitusId | undefined>(undefined);
  const { alternaFissaChat, fissate, recenti, riordinaChatFissate } =
    useChatFissate();
  const {
    alternaArchiviaChat,
    archiviate,
    archivioAperto,
    impostaRimuoviSuMessaggio,
    impostaVistaArchivio,
    riepilogo: riepilogoArchivio,
    rimuoviAllArrivoMessaggio,
  } = useChatArchiviate();
  const richiesteRicevute = useSelector(selectRichiesteContattoRicevute);
  const blocchi = useSelector(selectIdentitaBloccate);

  const listRef = useRef<HTMLElement | null>(null);
  const [archivioRidotto, setArchivioRidotto] = useState<boolean>(
    readArchiveRowCollapsed,
  );
  const [isMobile, setIsMobile] = useState<boolean>(readIsMobileViewport);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => {
      const next = readIsMobileViewport();
      setIsMobile(current => (current === next ? current : next));
    };
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  useEffect(() => {
    if (archivioAperto && archiviate.length === 0) {
      impostaVistaArchivio(false);
    }
  }, [archiviate.length, archivioAperto, impostaVistaArchivio]);

  const showArchivedView = archivioAperto && archiviate.length > 0;
  const mobilePullEnabled =
    isMobile && archivioRidotto && !showArchivedView && archiviate.length > 0;

  const {
    pulling: archivePulling,
    readyToReveal: archiveReadyToReveal,
    resetReveal: resetArchivePullReveal,
    revealed: archiveMobileRevealed,
  } = useArchivePullReveal({
    containerRef: listRef,
    enabled: mobilePullEnabled,
  });

  const intenti = useMemo(
    () => voci.filter(voce => voce.tipo === 'intento'),
    [voci],
  );
  const allChats = useMemo(
    () => [...fissate, ...recenti, ...archiviate],
    [archiviate, fissate, recenti],
  );
  const pinnedKeys = useMemo(() => fissate.map(voce => voce.chiave), [fissate]);

  const isDraggingRef = useRef<() => boolean>(() => false);
  const isDragActive = useCallback(() => isDraggingRef.current(), []);
  const startSelection = useCallback(
    (key: ChiaveChat) => dispatch(selezioneChatAvviata(key)),
    [dispatch],
  );

  const {
    activeTarget: contextMenuTarget,
    cancelLongPress,
    closeMenu: closeContextMenu,
    handleRowContextMenu,
    handleRowPointerCancel,
    handleRowPointerDown,
    handleRowPointerMove,
    handleRowPointerUp,
  } = useChatContextTrigger({
    archiviate,
    fissate,
    isDragActive,
    onLongPress: startSelection,
    recenti,
  });

  const {
    announcement,
    handleItemKeyDown,
    handleItemPointerDown,
    isDragging,
    listRef: pinnedListRef,
    registerItemRef,
  } = usePinnedChatDrag({
    keys: pinnedKeys,
    disabled: selecting || collapsed || fissate.length < 2,
    onReorder: riordinaChatFissate,
    onDragStart: cancelLongPress,
  });

  useLayoutEffect(() => {
    isDraggingRef.current = isDragging;
  }, [isDragging]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [prefilledTacitusId, setPrefilledTacitusId] = useState<
    TacitusId | undefined
  >(undefined);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [globalSearchFocusTrigger, setGlobalSearchFocusTrigger] = useState(0);
  const focusFrameRef = useRef<number | undefined>(undefined);

  const handleAcceptRequest = useCallback(
    (tacitusId: TacitusId): boolean => {
      if (accettaRichiesta(tacitusId)) {
        pendingAutoOpenIdRef.current = tacitusId;
        return true;
      }
      return false;
    },
    [accettaRichiesta],
  );

  useEffect(() => {
    const targetId = pendingAutoOpenIdRef.current;
    if (!targetId) return;
    if (contattiMap[targetId]) {
      pendingAutoOpenIdRef.current = undefined;
      seleziona(targetId);
      return;
    }
    if (!richiesteRicevuteMap[targetId]) {
      pendingAutoOpenIdRef.current = undefined;
    }
  }, [contattiMap, richiesteRicevuteMap, seleziona]);

  const focusIncomingRequestRow = useCallback((targetId: TacitusId) => {
    if (focusFrameRef.current !== undefined) {
      window.cancelAnimationFrame(focusFrameRef.current);
    }
    focusFrameRef.current = window.requestAnimationFrame(() => {
      focusFrameRef.current = undefined;
      const list = listRef.current;
      if (!list || !list.isConnected) return;
      const row = list.querySelector<HTMLElement>(
        `[data-request-id="${targetId}"]`,
      );
      if (!row) return;
      row.scrollIntoView?.({ block: 'nearest' });
      const target =
        row.querySelector<HTMLButtonElement>('button:not(:disabled)') ??
        (row.matches('button:not(:disabled)') ? row : null);
      target?.focus();
    });
  }, []);

  const openGlobalSearch = useCallback(() => {
    if (collapsed) {
      dispatch(pannelloContattiImpostato(false));
    }
    setGlobalSearchOpen(true);
    setGlobalSearchFocusTrigger(count => count + 1);
  }, [collapsed, dispatch]);

  const closeGlobalSearch = useCallback(() => {
    setGlobalSearchOpen(false);
  }, []);

  const selectSearchScope = useCallback(
    (scopeId: string, kind: SearchChatKind) => {
      if (kind === 'salvati') {
        dispatch(messaggiSalvatiSelezionati(true));
      } else if (kind === 'gruppo') {
        const matchedGroup = allChats.find(
          (voce): voce is Extract<VoceChatElenco, { tipo: 'gruppo' }> =>
            voce.tipo === 'gruppo' && voce.groupId === scopeId,
        );
        selezionaGruppo(matchedGroup?.groupId ?? parseGroupId(scopeId));
      } else {
        const matchedContact = allChats.find(
          (voce): voce is Extract<VoceChatElenco, { tipo: 'conversazione' }> =>
            voce.tipo === 'conversazione' && voce.tacitusId === scopeId,
        );
        seleziona(matchedContact?.tacitusId ?? parseTacitusId(scopeId));
      }
    },
    [allChats, dispatch, seleziona, selezionaGruppo],
  );

  const handleGlobalSelectChat = useCallback(
    (scopeId: string, kind: SearchChatKind) => {
      selectSearchScope(scopeId, kind);
    },
    [selectSearchScope],
  );

  const handleGlobalSelectMessage = useCallback(
    (scopeId: string, kind: SearchChatKind, messageId: string) => {
      selectSearchScope(scopeId, kind);
      dispatch(navigazioneMessaggioRichiesta({ scopeId, messageId }));
    },
    [dispatch, selectSearchScope],
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (selecting && event.key === 'Escape') {
        dispatch(selezioneChatChiusa());
        return;
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === 'k'
      ) {
        event.preventDefault();
        openGlobalSearch();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [dispatch, openGlobalSearch, selecting]);

  const linkContextRef = useRef({
    allChats,
    blocchiMap,
    collapsed,
    contattiMap,
    intentiMap,
    isMobile,
    mioTacitusId,
    richiesteRicevuteMap,
  });
  useLayoutEffect(() => {
    linkContextRef.current = {
      allChats,
      blocchiMap,
      collapsed,
      contattiMap,
      intentiMap,
      isMobile,
      mioTacitusId,
      richiesteRicevuteMap,
    };
  }, [
    allChats,
    blocchiMap,
    collapsed,
    contattiMap,
    intentiMap,
    isMobile,
    mioTacitusId,
    richiesteRicevuteMap,
  ]);

  const processPendingContactLink = useCallback(() => {
    const result = capturePendingContactLinkResult();
    if (result.kind === 'none') return;
    if (result.kind === 'invalid') {
      dispatch(erroreMostrato('Link di contatto non valido.'));
      return;
    }
    const targetId = result.tacitusId;
    clearPendingContactLink();
    const current = linkContextRef.current;
    if (targetId === current.mioTacitusId) {
      dispatch(erroreMostrato('Questo è il tuo link di contatto.'));
      return;
    }
    if (
      current.contattiMap[targetId] ||
      current.allChats.some(
        voce => voce.tipo === 'conversazione' && voce.tacitusId === targetId,
      )
    ) {
      seleziona(targetId);
      return;
    }
    if (current.blocchiMap[targetId]) {
      dispatch(
        erroreMostrato(
          'Hai bloccato questo contatto. Sbloccalo dall’elenco per aggiungerlo.',
        ),
      );
      return;
    }
    if (current.intentiMap[targetId]) {
      dispatch(avvisoMostrato('Richiesta già inviata a questo contatto.'));
      return;
    }
    if (current.richiesteRicevuteMap[targetId]) {
      impostaVistaArchivio(false);
      if (current.collapsed) {
        dispatch(pannelloContattiImpostato(false));
      }
      if (current.isMobile) {
        dispatch(conversazioneSelezionata(undefined));
        dispatch(gruppoSelezionato(undefined));
        dispatch(messaggiSalvatiSelezionati(false));
      }
      dispatch(avvisoMostrato('Hai già una richiesta da questo contatto.'));
      focusIncomingRequestRow(targetId);
      return;
    }
    setPrefilledTacitusId(targetId);
    setDialogOpen(true);
  }, [dispatch, focusIncomingRequestRow, impostaVistaArchivio, seleziona]);

  useEffect(() => {
    processPendingContactLink();
    window.addEventListener('hashchange', processPendingContactLink);
    return () =>
      window.removeEventListener('hashchange', processPendingContactLink);
  }, [processPendingContactLink]);

  const openDialog = useCallback(() => {
    setPrefilledTacitusId(undefined);
    setDialogOpen(true);
  }, []);
  const closeDialog = useCallback(() => {
    setDialogOpen(false);
    setPrefilledTacitusId(undefined);
  }, []);
  const openShareDialog = useCallback(() => setShareDialogOpen(true), []);
  const closeShareDialog = useCallback(() => setShareDialogOpen(false), []);
  const openGroupDialog = useCallback(() => setGroupDialogOpen(true), []);
  const closeGroupDialog = useCallback(() => setGroupDialogOpen(false), []);
  const toggleContacts = useCallback(
    () => dispatch(pannelloContattiAlternato()),
    [dispatch],
  );
  const handleOpenArchiveView = useCallback(() => {
    if (collapsed) {
      dispatch(pannelloContattiImpostato(false));
    }
    resetArchivePullReveal();
    impostaVistaArchivio(true);
  }, [collapsed, dispatch, impostaVistaArchivio, resetArchivePullReveal]);
  const handleCloseArchiveView = useCallback(() => {
    impostaVistaArchivio(false);
  }, [impostaVistaArchivio]);
  const handleToggleArchiveRowCollapsed = useCallback(() => {
    setArchivioRidotto(current => {
      const next = !current;
      writeArchiveRowCollapsed(next);
      return next;
    });
    resetArchivePullReveal();
  }, [resetArchivePullReveal]);

  const isEmpty =
    richiesteRicevute.length === 0 &&
    invitiRicevuti.length === 0 &&
    intenti.length === 0 &&
    fissate.length === 0 &&
    recenti.length === 0 &&
    archiviate.length === 0;

  const canReorderPinned = !selecting && fissate.length >= 2;

  return (
    <aside
      ref={listRef}
      id="conversation-list"
      className="conversation-list"
      aria-label={showArchivedView ? 'Chat archiviate' : 'Conversazioni'}>
      {showArchivedView ? (
        <>
          {selecting ? (
            <ChatSelection archived />
          ) : (
            <div className="panel-title archived-panel-title">
              <Button
                type="button"
                variant="ghost"
                className="archive-back icon-button"
                onClick={handleCloseArchiveView}
                aria-label="Torna alle conversazioni"
                title="Torna alle conversazioni">
                <ArrowLeft size={20} aria-hidden="true" />
              </Button>
              <h1>Chat archiviate</h1>
            </div>
          )}
          <div className="archived-settings-bar">
            <CheckboxField
              id="archive-unarchive-on-message"
              label="Rimuovi dall'archivio all'arrivo di un messaggio"
              checked={rimuoviAllArrivoMessaggio}
              onCheckedChange={impostaRimuoviSuMessaggio}
            />
          </div>
          {archiviate.map(voce =>
            voce.tipo === 'gruppo' ? (
              <GroupRow
                key={voce.chiave}
                {...voce}
                connection={connection}
                onSelect={selezionaGruppo}
                onContextMenu={handleRowContextMenu}
                onRowPointerDown={handleRowPointerDown}
                onRowPointerMove={handleRowPointerMove}
                onRowPointerUp={handleRowPointerUp}
                onRowPointerCancel={handleRowPointerCancel}
              />
            ) : (
              <ConversationRow
                key={voce.chiave}
                {...voce}
                onSelect={seleziona}
                onContextMenu={handleRowContextMenu}
                onRowPointerDown={handleRowPointerDown}
                onRowPointerMove={handleRowPointerMove}
                onRowPointerUp={handleRowPointerUp}
                onRowPointerCancel={handleRowPointerCancel}
              />
            ),
          )}
        </>
      ) : (
        <>
          {selecting ? (
            <ChatSelection archived={false} />
          ) : (
            <div className="panel-title">
              <h1>Conversazioni</h1>
              <Button
                variant="ghost"
                className="sidebar-toggle icon-button"
                onClick={toggleContacts}
                aria-controls="conversation-list"
                aria-expanded={!collapsed}
                aria-label={collapsed ? 'Espandi contatti' : 'Riduci contatti'}
                title={collapsed ? 'Espandi contatti' : 'Riduci contatti'}>
                <PanelLeftClose size={22} aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                className="global-search-trigger icon-button"
                onClick={openGlobalSearch}
                aria-label="Cerca in tutte le chat"
                title="Cerca in tutte le chat (Ctrl+K)">
                <Search size={20} aria-hidden="true" />
              </Button>
              <Button
                className="create-group icon-button"
                variant="ghost"
                onClick={openGroupDialog}
                aria-label="Crea gruppo"
                title="Crea gruppo">
                <Users size={22} aria-hidden="true" />
              </Button>
              <Button
                className="add icon-button"
                variant="ghost"
                onClick={openDialog}
                aria-label="Aggiungi contatto"
                title="Aggiungi contatto">
                <Plus size={24} aria-hidden="true" />
              </Button>
            </div>
          )}
          {groupDialogOpen && (
            <Suspense fallback={null}>
              <CreateGroupDialog
                open={groupDialogOpen}
                onClose={closeGroupDialog}
              />
            </Suspense>
          )}
          {dialogOpen && (
            <Suspense fallback={null}>
              <AddContactDialog
                key={prefilledTacitusId ?? 'manual'}
                initialTacitusId={prefilledTacitusId}
                open={dialogOpen}
                onClose={closeDialog}
              />
            </Suspense>
          )}
          {shareDialogOpen && localIdentity && (
            <Suspense fallback={null}>
              <ShareIdentityDialog
                open={shareDialogOpen}
                onClose={closeShareDialog}
                nickname={localIdentity.nickname}
                tacitusId={localIdentity.tacitusId}
              />
            </Suspense>
          )}
          {!collapsed && globalSearchOpen && (
            <GlobalSearchPanel
              open={globalSearchOpen}
              focusTrigger={globalSearchFocusTrigger}
              onClose={closeGlobalSearch}
              onSelectChat={handleGlobalSelectChat}
              onSelectMessage={handleGlobalSelectMessage}
            />
          )}
          {archiviate.length > 0 && (
            <ArchivedChatsRow
              riepilogo={riepilogoArchivio}
              archivioRidotto={archivioRidotto}
              isMobile={isMobile}
              mobileRevealed={archiveMobileRevealed}
              pulling={archivePulling}
              readyToReveal={archiveReadyToReveal}
              onOpenArchive={handleOpenArchiveView}
              onToggleCollapsed={handleToggleArchiveRowCollapsed}
            />
          )}
          {isEmpty ? (
            <div className="empty conversation-list-empty">
              <p>
                Condividi il tuo QR o aggiungi il Tacitus ID di una persona.
              </p>
              <div className="empty-quick-actions">
                {localIdentity && (
                  <Button
                    type="button"
                    variant="primary"
                    onClick={openShareDialog}>
                    <QrCode size={16} aria-hidden="true" />
                    Condividi il mio link
                  </Button>
                )}
                <Button type="button" onClick={openDialog}>
                  <Plus size={16} aria-hidden="true" />
                  Aggiungi contatto
                </Button>
              </div>
            </div>
          ) : (
            <>
              {richiesteRicevute.map(richiesta => (
                <ContactRequestRow
                  key={richiesta.tacitusId}
                  collapsed={collapsed}
                  isOnline={isOnline}
                  richiesta={richiesta}
                  onAccept={handleAcceptRequest}
                  onDecline={rifiutaRichiesta}
                  onBlock={bloccaRichiesta}
                  onExpand={toggleContacts}
                />
              ))}
              {invitiRicevuti.map(invito => (
                <GroupInviteRow
                  key={invito.groupId}
                  collapsed={collapsed}
                  invito={invito}
                  onAccept={accettaInvito}
                  onDecline={rifiutaInvito}
                  onExpand={toggleContacts}
                />
              ))}
              {intenti.map(voce => (
                <IntentRow
                  key={voce.tacitusId}
                  isOnline={isOnline}
                  tacitusId={voce.tacitusId}
                />
              ))}
              {fissate.length > 0 && (
                <div
                  ref={pinnedListRef}
                  className={`pinned-chat-list${recenti.length > 0 ? ' has-recent' : ''}`}
                  role="list"
                  aria-label="Chat fissate">
                  {fissate.map(voce => (
                    <PinnedChatItem
                      key={voce.chiave}
                      voce={voce}
                      connection={connection}
                      collapsed={collapsed}
                      canReorder={canReorderPinned}
                      onSelectContact={seleziona}
                      onSelectGroup={selezionaGruppo}
                      onContextMenu={handleRowContextMenu}
                      onRowPointerDown={handleRowPointerDown}
                      onRowPointerMove={handleRowPointerMove}
                      onRowPointerUp={handleRowPointerUp}
                      onRowPointerCancel={handleRowPointerCancel}
                      registerItemRef={registerItemRef}
                      onItemPointerDown={handleItemPointerDown}
                      onItemKeyDown={handleItemKeyDown}
                    />
                  ))}
                </div>
              )}
              {recenti.map(voce =>
                voce.tipo === 'gruppo' ? (
                  <GroupRow
                    key={voce.chiave}
                    {...voce}
                    connection={connection}
                    onSelect={selezionaGruppo}
                    onContextMenu={handleRowContextMenu}
                    onRowPointerDown={handleRowPointerDown}
                    onRowPointerMove={handleRowPointerMove}
                    onRowPointerUp={handleRowPointerUp}
                    onRowPointerCancel={handleRowPointerCancel}
                  />
                ) : (
                  <ConversationRow
                    key={voce.chiave}
                    {...voce}
                    onSelect={seleziona}
                    onContextMenu={handleRowContextMenu}
                    onRowPointerDown={handleRowPointerDown}
                    onRowPointerMove={handleRowPointerMove}
                    onRowPointerUp={handleRowPointerUp}
                    onRowPointerCancel={handleRowPointerCancel}
                  />
                ),
              )}
            </>
          )}
          {blocchi.length > 0 && (
            <section className="blocked-identities">
              <h2>Identità bloccate</h2>
              {blocchi.map(({ tacitusId }) => (
                <BlockedRow key={tacitusId} tacitusId={tacitusId} />
              ))}
            </section>
          )}
        </>
      )}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
      <ChatContextMenu
        target={contextMenuTarget}
        onTogglePin={alternaFissaChat}
        onToggleArchive={alternaArchiviaChat}
        onReorder={riordinaChatFissate}
        onClose={closeContextMenu}
      />
    </aside>
  );
};

export default ConversationList;

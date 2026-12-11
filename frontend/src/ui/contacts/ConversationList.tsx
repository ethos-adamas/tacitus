import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  BellOff,
  PanelLeftClose,
  PenLine,
  Plus,
  Search,
  ShieldBan,
  ShieldCheck,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import { useElencoConversazioni } from '../../application/hooks/useElencoConversazioni';
import {
  useAzioniGruppi,
  useElencoGruppi,
} from '../../application/hooks/useGruppi';
import { useRelazioni } from '../../application/hooks/useRelazioni';
import { useDispatch, useSelector } from '../../application/store/hooks';
import type { ConnessioneRelay } from '../../application/store/connessioneRelaySlice';
import { messaggiSalvatiSelezionati } from '../../application/store/eventi';
import { erroreMostrato } from '../../application/store/feedbackSlice';
import {
  navigazioneMessaggioRichiesta,
  pannelloContattiAlternato,
  pannelloContattiImpostato,
} from '../../application/store/navigazioneSlice';
import {
  selectIdentitaBloccate,
  selectRichiesteContattoRicevute,
  type VoceElencoConversazioni,
  type VoceElencoGruppo,
} from '../../application/store/selectors';
import {
  parseGroupId,
  type GroupId,
  type InvitoGruppoRicevuto,
} from '../../domain/gruppi';
import {
  nomeVisualizzatoContatto,
  type RichiestaContattoRicevuta,
  type StatoContatto,
} from '../../domain/relazioni';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import {
  capturePendingContactLink,
  clearPendingContactLink,
  readPendingContactLink,
} from '../../infrastructure/contacts/contactLink';
import type { SearchChatKind } from '../../infrastructure/search/messageSearchIndex';
import GlobalSearchPanel from '../conversation/GlobalSearchPanel';
import { Button } from '../kit/Button';
import { contactField } from './contactField';

const CreateGroupDialog = lazy(() => import('../groups/CreateGroupDialog'));
const AddContactDialog = lazy(() => import('./AddContactDialog'));

const statusLabel: Record<StatoContatto, string> = {
  'in-attesa': 'In attesa del contatto',
  offline: 'Offline',
  negoziazione: 'Connessione…',
  'riattivazione-necessaria': 'Riattivazione necessaria',
  'sessione-sicura': 'Online',
};

type IntentRowProps = {
  tacitusId: TacitusId;
};

const IntentRow = memo(({ tacitusId }: IntentRowProps) => {
  const { annullaIntento } = useRelazioni();
  const cancel = () => annullaIntento(tacitusId);
  return (
    <div className="contact contact-intent">
      <span className="avatar" aria-hidden="true">
        <UserRound size={22} />
      </span>
      <span>
        <strong>Richiesta inviata</strong>
        <small>In attesa di risposta</small>
        <code title={tacitusId}>{tacitusId}</code>
      </span>
      <Button
        type="button"
        variant="ghost"
        className="icon-button"
        onClick={cancel}
        aria-label="Annulla richiesta"
        title="Annulla richiesta">
        <X size={20} aria-hidden="true" />
      </Button>
    </div>
  );
});

type ConversationRowProps = Extract<
  VoceElencoConversazioni,
  { tipo: 'conversazione' }
> & {
  onSelect: (tacitusId: TacitusId) => void;
};

const ConversationRow = memo(
  ({
    attiva,
    nickname,
    nicknameOriginale,
    nonLetti,
    onSelect,
    rinominato,
    stato,
    tacitusId,
  }: ConversationRowProps) => {
    const fotoInAttesa = useSelector(state => !!state.album.offerte[tacitusId]);
    const select = () => onSelect(tacitusId);
    const accessibleName = rinominato
      ? `${nickname} (originale: ${nicknameOriginale})`
      : nickname;
    return (
      <Button
        type="button"
        variant="ghost"
        className={`contact ${stato} ${attiva ? 'selected' : ''}`}
        aria-current={attiva ? 'true' : undefined}
        aria-label={`${accessibleName}, ${statusLabel[stato]}${fotoInAttesa ? ', foto da accettare' : ''}${nonLetti > 0 ? `, ${nonLetti} non letti` : ''}`}
        title={`${accessibleName} · ${statusLabel[stato]}`}
        onClick={select}>
        <span
          className="avatar"
          data-field={contactField(tacitusId)}
          aria-hidden="true">
          {Array.from(nickname)[0]?.toUpperCase() ?? '?'}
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
          </span>
          <small className={`contact-state ${stato}`}>
            {statusLabel[stato]}
          </small>
          {fotoInAttesa && <small>Foto da accettare</small>}
        </span>
        {nonLetti > 0 && <b className="unread">{nonLetti}</b>}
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

const groupRowStatus = (
  stato: VoceElencoGruppo['stato'],
  onlineCount: number,
  connection: ConnessioneRelay,
): { label: string; stateClass: string } => {
  if (stato === 'rimosso') return { label: 'Rimosso', stateClass: 'offline' };
  if (stato === 'eliminato') {
    return { label: 'Eliminato', stateClass: 'offline' };
  }
  if (onlineCount === 0 && connection === 'offline') {
    return { label: 'Offline', stateClass: 'offline' };
  }
  if (onlineCount === 0) {
    return { label: 'Connessione…', stateClass: 'negoziazione' };
  }
  if (onlineCount === 1) {
    return { label: 'Solo tu online', stateClass: 'solo' };
  }
  return { label: `${onlineCount} online`, stateClass: 'sessione-sicura' };
};

type GroupRowProps = VoceElencoGruppo & {
  connection: ConnessioneRelay;
  onSelect: (groupId: GroupId) => void;
};

const GroupRow = memo(
  ({
    attiva,
    connection,
    groupId,
    nome,
    nonLetti,
    onSelect,
    onlineCount,
    silenziato,
    stato,
  }: GroupRowProps) => {
    const { label, stateClass } = groupRowStatus(
      stato,
      onlineCount,
      connection,
    );
    const select = () => onSelect(groupId);
    return (
      <Button
        type="button"
        variant="ghost"
        className={`contact ${stateClass} ${attiva ? 'selected' : ''}`}
        aria-current={attiva ? 'true' : undefined}
        aria-label={`${nome}, ${label}${silenziato ? ', silenziato' : ''}${nonLetti > 0 ? `, ${nonLetti} non letti` : ''}`}
        title={`${nome} · ${label}${silenziato ? ' · silenziato' : ''}`}
        onClick={select}>
        <span
          className="avatar"
          data-field={contactField(groupId)}
          aria-hidden="true">
          <Users size={20} />
        </span>
        <span>
          <strong className="group-row-name">
            <span className="group-row-title">{nome}</span>
            {silenziato && (
              <BellOff
                size={13}
                className="group-muted-icon"
                aria-hidden="true"
              />
            )}
          </strong>
          <small className={`contact-state ${stateClass}`}>{label}</small>
        </span>
        {nonLetti > 0 && (
          <b className={`unread${silenziato ? ' muted' : ''}`}>{nonLetti}</b>
        )}
      </Button>
    );
  },
);

type BlockedRowProps = { tacitusId: TacitusId };

const BlockedRow = memo(({ tacitusId }: BlockedRowProps) => {
  const { sbloccaContatto } = useRelazioni();
  const unblock = () => sbloccaContatto(tacitusId);
  return (
    <div className="contact blocked-contact">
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
  richiesta: RichiestaContattoRicevuta;
  onAccept: (tacitusId: TacitusId) => void;
  onDecline: (tacitusId: TacitusId) => void;
  onBlock: (tacitusId: TacitusId) => void;
  onExpand: () => void;
};

const ContactRequestRow = memo(
  ({
    collapsed,
    onAccept,
    onBlock,
    onDecline,
    onExpand,
    richiesta,
  }: ContactRequestRowProps) => {
    const accept = () => onAccept(richiesta.tacitusId);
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
          className="contact contact-request"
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
        className="contact contact-request"
        title={`Richiesta di contatto da ${richiesta.nickname}`}>
        {content}
        <div className="contact-request-actions">
          <Button type="button" variant="primary" onClick={accept}>
            Accetta
          </Button>
          <Button type="button" onClick={decline}>
            Rifiuta
          </Button>
          <Button type="button" variant="danger" onClick={block}>
            Blocca
          </Button>
        </div>
      </div>
    );
  },
);

const ConversationList = () => {
  const dispatch = useDispatch();
  const collapsed = useSelector(state => state.navigazione.contattiRidotti);
  const connection = useSelector(state => state.connessioneRelay);
  const mioTacitusId = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : undefined,
  );
  const { seleziona, voci } = useElencoConversazioni();
  const { gruppi, invitiRicevuti } = useElencoGruppi();
  const { accettaInvito, rifiutaInvito, selezionaGruppo } = useAzioniGruppi();
  const { accettaRichiesta, bloccaRichiesta, rifiutaRichiesta } =
    useRelazioni();
  const richiesteRicevute = useSelector(selectRichiesteContattoRicevute);
  const blocchi = useSelector(selectIdentitaBloccate);

  const intenti = useMemo(
    () => voci.filter(voce => voce.tipo === 'intento'),
    [voci],
  );
  const conversazioni = useMemo(
    () => voci.filter(voce => voce.tipo === 'conversazione'),
    [voci],
  );

  const [initialLinkId] = useState<TacitusId | undefined>(
    () => capturePendingContactLink() ?? readPendingContactLink(),
  );
  const [initialLinkIsContact] = useState(
    () =>
      !!initialLinkId &&
      conversazioni.some(voce => voce.tacitusId === initialLinkId),
  );
  const shouldOpenInitialDialog =
    !!initialLinkId && initialLinkId !== mioTacitusId && !initialLinkIsContact;

  const [dialogOpen, setDialogOpen] = useState(() => shouldOpenInitialDialog);
  const [prefilledTacitusId, setPrefilledTacitusId] = useState<
    TacitusId | undefined
  >(() => (shouldOpenInitialDialog ? initialLinkId : undefined));
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [globalSearchFocusTrigger, setGlobalSearchFocusTrigger] = useState(0);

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
        const matchedGroupId =
          gruppi.find(gruppo => gruppo.groupId === scopeId)?.groupId ??
          parseGroupId(scopeId);
        selezionaGruppo(matchedGroupId);
      } else {
        const matchedContactId =
          conversazioni.find(voce => voce.tacitusId === scopeId)?.tacitusId ??
          parseTacitusId(scopeId);
        seleziona(matchedContactId);
      }
    },
    [conversazioni, dispatch, gruppi, seleziona, selezionaGruppo],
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
  }, [openGlobalSearch]);

  useEffect(() => {
    if (!initialLinkId) return;
    clearPendingContactLink();
    if (initialLinkId === mioTacitusId) {
      dispatch(erroreMostrato('Questo è il tuo link di contatto.'));
      return;
    }
    if (initialLinkIsContact) {
      seleziona(initialLinkId);
    }
  }, [dispatch, initialLinkId, initialLinkIsContact, mioTacitusId, seleziona]);

  const conversazioniRef = useRef(conversazioni);
  useEffect(() => {
    conversazioniRef.current = conversazioni;
  }, [conversazioni]);

  useEffect(() => {
    const handleHashChange = () => {
      const targetId = capturePendingContactLink();
      if (!targetId) return;
      clearPendingContactLink();
      if (targetId === mioTacitusId) {
        dispatch(erroreMostrato('Questo è il tuo link di contatto.'));
        return;
      }
      if (conversazioniRef.current.some(voce => voce.tacitusId === targetId)) {
        seleziona(targetId);
        return;
      }
      setPrefilledTacitusId(targetId);
      setDialogOpen(true);
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, [dispatch, mioTacitusId, seleziona]);

  const openDialog = useCallback(() => {
    setPrefilledTacitusId(undefined);
    setDialogOpen(true);
  }, []);
  const closeDialog = useCallback(() => {
    setDialogOpen(false);
    setPrefilledTacitusId(undefined);
  }, []);
  const openGroupDialog = useCallback(() => setGroupDialogOpen(true), []);
  const closeGroupDialog = useCallback(() => setGroupDialogOpen(false), []);
  const toggleContacts = useCallback(
    () => dispatch(pannelloContattiAlternato()),
    [dispatch],
  );

  const isEmpty =
    richiesteRicevute.length === 0 &&
    invitiRicevuti.length === 0 &&
    gruppi.length === 0 &&
    voci.length === 0;

  return (
    <aside
      id="conversation-list"
      className="conversation-list"
      aria-label="Conversazioni">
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
      {!collapsed && globalSearchOpen && (
        <GlobalSearchPanel
          open={globalSearchOpen}
          focusTrigger={globalSearchFocusTrigger}
          onClose={closeGlobalSearch}
          onSelectChat={handleGlobalSelectChat}
          onSelectMessage={handleGlobalSelectMessage}
        />
      )}
      {isEmpty ? (
        <p className="empty">
          Condividi il tuo QR o aggiungi il Tacitus ID di una persona.
        </p>
      ) : (
        <>
          {richiesteRicevute.map(richiesta => (
            <ContactRequestRow
              key={richiesta.tacitusId}
              collapsed={collapsed}
              richiesta={richiesta}
              onAccept={accettaRichiesta}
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
            <IntentRow key={voce.tacitusId} tacitusId={voce.tacitusId} />
          ))}
          {gruppi.map(gruppo => (
            <GroupRow
              key={gruppo.groupId}
              {...gruppo}
              connection={connection}
              onSelect={selezionaGruppo}
            />
          ))}
          {conversazioni.map(voce => (
            <ConversationRow
              key={voce.tacitusId}
              {...voce}
              onSelect={seleziona}
            />
          ))}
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
    </aside>
  );
};

export default ConversationList;

import type { PreferenzeChat } from './preferenze';
import type { ConsensoFoto, PreferenzeAlbum } from './album';
import type { Conversazione } from './conversazioni';
import type { ArchivioFotoProfilo } from './fotoProfilo';
import type { ChiaveChat } from './elencoChat';
import type { GroupId, Gruppo } from './gruppi';
import type {
  ContattoCondiviso,
  MessaggioVocale,
  RegistrazioneVocale,
  RiferimentoRisposta,
} from './messaggi';
import type { MessaggiSalvati } from './messaggiSalvati';
import type {
  Blocco,
  Contatto,
  IntentoDiContatto,
  Relazione,
} from './relazioni';
import type {
  EventoLogSync,
  HlcTimestamp,
  VettoreStatoSync,
} from './sincronizzazioneDispositivi';
import type { TacitusId } from './tacitusId';

export type { ConsensoFoto, PreferenzeAlbum };

export type AggiornamentoInAttesa = {
  id: string;
  messageId: string;
  creatoIl: number;
} & (
  | { kind: 'contatto.modifica'; contattoId: TacitusId }
  | {
      kind: 'gruppo.modifica' | 'gruppo.sondaggio' | 'gruppo.voto';
      groupId: GroupId;
    }
);

export type RegistrazioneInAttesa = RegistrazioneVocale & {
  id: string;
  creatoIl: number;
} & (
    | { kind: 'contatto.registrazione'; contattoId: TacitusId }
    | { kind: 'gruppo.registrazione'; groupId: GroupId }
  );

export const isQueuedRecording = (
  item: OutboxItem,
): item is RegistrazioneInAttesa =>
  item.kind === 'contatto.registrazione' ||
  item.kind === 'gruppo.registrazione';

export type OutboxItem =
  | RegistrazioneInAttesa
  | AggiornamentoInAttesa
  | {
      id: string;
      kind: 'contatto.messaggio';
      contattoId: TacitusId;
      testo: string;
      creatoIl: number;
      rispostaA?: RiferimentoRisposta;
      contattoCondiviso?: ContattoCondiviso;
    }
  | {
      id: string;
      kind: 'contatto.reazione';
      contattoId: TacitusId;
      messageId: string;
      emoji: string | null;
      creatoIl: number;
    }
  | {
      id: string;
      kind: 'contatto.pin';
      contattoId: TacitusId;
      messageId: string;
      pinned: boolean;
      pinnedAt: number;
      creatoIl: number;
      previousPinned?: { fissatoIl: number; fissatoDa: TacitusId } | null;
    }
  | {
      id: string;
      kind: 'contatto.vocale';
      contattoId: TacitusId;
      vocale: MessaggioVocale;
      creatoIl: number;
    }
  | {
      id: string;
      kind: 'gruppo.messaggio';
      groupId: GroupId;
      testo: string;
      creatoIl: number;
      rispostaA?: RiferimentoRisposta;
      menzioni?: TacitusId[];
      contattoCondiviso?: ContattoCondiviso;
    }
  | {
      id: string;
      kind: 'gruppo.reazione';
      groupId: GroupId;
      messageId: string;
      emoji: string | null;
      creatoIl: number;
    }
  | {
      id: string;
      kind: 'gruppo.pin';
      groupId: GroupId;
      messageId: string;
      pinned: boolean;
      pinnedAt: number;
      creatoIl: number;
      previousPinned?: { fissatoIl: number; fissatoDa: TacitusId } | null;
    }
  | {
      id: string;
      kind: 'gruppo.vocale';
      groupId: GroupId;
      vocale: MessaggioVocale;
      creatoIl: number;
    };

export type PersistedConversazioni = {
  perContatto: Record<TacitusId, Conversazione>;
};

export type PersistedGruppi = {
  perGruppo: Record<GroupId, Gruppo>;
};

export type PersistedMessaggiSalvati = Pick<
  MessaggiSalvati,
  'bozza' | 'messaggi' | 'messaggiFissati'
>;

export type PersistedRelazioni = {
  blocchi: Record<TacitusId, Blocco>;
  intenti: Record<TacitusId, IntentoDiContatto>;
  contatti: Record<TacitusId, Contatto>;
  relazioni: Record<TacitusId, Relazione>;
};

export type PersistedGroupSession = {
  pairwise: Record<string, string>;
  senderKey?: string;
  distributedKeyIds: Record<string, string>;
  receiverKeys: Record<string, Record<string, string>>;
  lastSyncedPeers: TacitusId[];
};

export type PersistedDeviceSyncState = {
  vettoreSync: VettoreStatoSync;
  minSeqPerOrigine?: VettoreStatoSync;
  logSync: EventoLogSync[];
  hlc?: HlcTimestamp;
  ultimoSyncIl?: number;
};

export type PersistedChatFissate = {
  ordine: ChiaveChat[];
  aggiornatoIl?: number;
};

export type PersistedChatArchiviate = {
  chiavi: ChiaveChat[];
  rimuoviAllArrivoMessaggio: boolean;
  aggiornatoIl?: number;
};

export type PersistedState = {
  fotoProfilo?: ArchivioFotoProfilo;
  preferenzeChat?: PreferenzeChat;
  album?: PreferenzeAlbum;
  chatArchiviate?: PersistedChatArchiviate;
  chatFissate?: PersistedChatFissate;
  conversazioni: PersistedConversazioni;
  gruppi?: PersistedGruppi;
  messaggiSalvati?: PersistedMessaggiSalvati;
  outbox?: OutboxItem[];
  relazioni: PersistedRelazioni;
  sessioniSicure?: Record<string, string>;
  sessioniGruppo?: Record<GroupId, PersistedGroupSession>;
  syncDispositivi?: PersistedDeviceSyncState;
  nicknameUpdatedAt?: number;
};

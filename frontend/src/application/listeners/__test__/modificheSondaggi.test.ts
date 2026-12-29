import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { describe, expect, it, vi } from 'vitest';
import { parseGroupId, type Gruppo } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { defaultApplicationPorts } from '../../runtime/applicationPorts';
import type { StartListening } from '../../store/listenerMiddleware';
import {
  MAX_OUTBOX_ITEMS,
  outboxCaricata,
  type OutboxItem,
} from '../../store/outboxSlice';
import { rootReducer } from '../../store/rootReducer';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import {
  contattoAssociato,
  invioMessaggioRichiesto,
  invioMessaggioGruppoRichiesto,
  messaggioConfermatoRelay,
  erroreMessaggioRelayRicevuto,
  erroreMessaggioGruppoRelayRicevuto,
  messaggioInviato,
  messaggioCifratoRicevuto,
  messaggioRicevuto,
  relayConnesso,
  messaggioGruppoCifratoRicevuto,
  messaggioGruppoConfermatoRelay,
  inoltroTestoGruppoRichiesto,
  inoltroTestoRichiesto,
} from '../../store/eventi';
import {
  messaggioSalvatoAggiunto,
  bozzaSalvatiAggiornata,
  rispostaSalvatiImpostata,
} from '../../store/messaggiSalvatiSlice';
import {
  modificaRichiesta,
  sondaggioRichiesto,
  votoRichiesto,
} from '../../store/modifiche';
import { registerMessaggiListeners } from '../messaggiListeners';
import { registerGroupMessageListeners } from '../gruppi/messageHandlers';
import { createGruppiListenerContext } from '../gruppi/shared';
import { registerGroupOutboxListeners } from '../gruppi/outboxCoordinator';
import {
  gruppoCreato,
  prontezzaGruppoCambiata,
  rispostaGruppoImpostata,
} from '../../store/gruppiSlice';
import {
  bozzaAggiornata,
  rispostaImpostata,
} from '../../store/conversazioniSlice';
import { parseDecryptedEnvelope } from '../dispositiviSync/envelopeCodec';

const alice = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const bob = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const groupId = parseGroupId('6L6HB-AT5B9-4T0AJ-V7BY4-V38CPG');
const original = {
  id: 'm',
  testo: 'Oggi',
  creatoIl: 10,
  direzione: 'inviato' as const,
};

const setup = () => {
  const middleware = createListenerMiddleware();
  const inviaMessaggio = vi.fn(() => 'request-1');
  const cifraContenuto = vi.fn(() => 'encrypted');
  const decifra = vi.fn();
  const relay = { inviaMessaggio } as unknown as ReturnType<
    typeof defaultApplicationPorts.getRelay
  >;
  registerMessaggiListeners(
    middleware.startListening as StartListening,
    {
      ...defaultApplicationPorts.secureSessions,
      cifraContenuto,
      decifra,
      pronta: () => true,
      dispositiviPronti: () => [],
    },
    () => relay,
    { clock: () => 100 },
  );
  const store = configureStore({
    reducer: rootReducer,
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware().prepend(middleware.middleware),
  });
  store.dispatch(
    identitaLocaleDisponibile({ tacitusId: alice, nickname: 'alice' }),
  );
  store.dispatch(
    contattoAssociato({ tacitusId: bob, nickname: 'bob', online: true }),
  );
  return { store, inviaMessaggio, cifraContenuto, decifra };
};

describe('Modifiche ai Messaggi cifrati', () => {
  it('limita le modifiche locali ai propri testi e quelle ricevute al mittente autenticato senza nuovi messaggi', () => {
    // Given
    const { store, decifra } = setup();
    const target = { scope: 'contatto' as const, tacitusId: bob };
    store.dispatch(messaggioInviato({ tacitusId: bob, messaggio: original }));
    store.dispatch(
      messaggioRicevuto({
        tacitusId: bob,
        messaggio: { ...original, id: 'theirs', direzione: 'ricevuto' },
      }),
    );
    store.dispatch(messaggioSalvatoAggiunto(original));
    const incoming = (
      targetMessageId: string,
      text: string,
      created_at = 110,
    ) => {
      decifra.mockReturnValueOnce({
        message_id: 'incoming',
        created_at,
        content: JSON.stringify({ type: 'chat.edit', targetMessageId, text }),
      });
      store.dispatch(
        messaggioCifratoRicevuto({ tacitusId: bob, body: 'encrypted' }),
      );
    };

    // When
    store.dispatch(
      modificaRichiesta({ target, messageId: 'm', testo: 'Domani' }),
    );
    store.dispatch(
      modificaRichiesta({ target, messageId: 'theirs', testo: 'Falso' }),
    );
    store.dispatch(
      modificaRichiesta({
        target: { scope: 'salvati' },
        messageId: 'm',
        testo: 'Nota',
      }),
    );
    incoming('m', 'Falso');
    incoming('theirs', 'Dopo');
    incoming('theirs', 'Prima', 70);

    // Then
    const chat = store.getState().conversazioni.perContatto[bob];
    expect(chat.messaggi).toEqual([
      { ...original, testo: 'Domani', modificatoIl: 100 },
      {
        ...original,
        id: 'theirs',
        direzione: 'ricevuto',
        testo: 'Dopo',
        modificatoIl: 110,
      },
    ]);
    expect(chat.nonLetti).toBe(1);
    expect(store.getState().messaggiSalvati.dati.messaggi).toEqual([
      { ...original, testo: 'Nota', modificatoIl: 100 },
    ]);
  });
});

it('accoda solo l’ultima modifica da offline e la recapita cifrata al ritorno della connessione', () => {
  // Given
  const { store, cifraContenuto, inviaMessaggio } = setup();
  const target = { scope: 'contatto' as const, tacitusId: bob };
  store.dispatch(messaggioInviato({ tacitusId: bob, messaggio: original }));
  store.dispatch(
    modificaRichiesta({ target, messageId: 'm', testo: 'Stasera' }),
  );
  store.dispatch(
    modificaRichiesta({ target, messageId: 'm', testo: 'Domani' }),
  );

  // When
  const offline = store.getState().outbox.items;
  store.dispatch(relayConnesso());
  store.dispatch(
    contattoAssociato({
      tacitusId: bob,
      nickname: 'bob',
      online: false,
      peerFeatures: ['offline_delivery'],
    }),
  );

  // Then
  expect(offline).toHaveLength(1);
  expect(cifraContenuto).toHaveBeenCalledOnce();
  expect(cifraContenuto).toHaveBeenCalledWith(
    bob,
    JSON.stringify({ type: 'chat.edit', targetMessageId: 'm', text: 'Domani' }),
    101,
    expect.any(String),
  );
  expect(inviaMessaggio).toHaveBeenCalledWith(bob, 'encrypted');
});

const group: Gruppo = {
  groupId,
  nome: 'Amici',
  creatoreId: alice,
  stato: 'attivo',
  epocaCorrente: 1,
  certificatoMembro: {
    creatoreNickname: 'alice',
    creatorePublicKey: 'key',
    firma: 'sig',
    epoca: 1,
  },
  membri: {
    [alice]: { tacitusId: alice, nickname: 'alice', epoca: 1 },
    [bob]: { tacitusId: bob, nickname: 'bob', epoca: 1 },
  },
  revoche: {},
  invitatiInAttesa: {},
  nonLetti: 0,
  bozza: 'Bozza',
  messaggi: [{ ...original, mittenteId: alice, mittenteNickname: 'alice' }],
};

const setupGruppo = () => {
  const middleware = createListenerMiddleware();
  let requests = 0;
  const inviaMessaggioGruppo = vi.fn(() => 'request-' + ++requests);
  const cifraContenuto = vi.fn(
    (_group: string, _content: string, _now: number, _messageId?: string) =>
      'encrypted',
  );
  const decifraMessaggio = vi.fn();
  const relay = { inviaMessaggioGruppo } as unknown as ReturnType<
    typeof defaultApplicationPorts.getRelay
  >;
  const ctx = createGruppiListenerContext(
    {
      ...defaultApplicationPorts.groupSessions,
      cifraContenuto,
      decifraMessaggio,
      pronto: () => true,
    },
    () => relay,
    { ...defaultApplicationPorts, clock: () => 100 },
  );
  registerGroupOutboxListeners(
    middleware.startListening as StartListening,
    ctx,
  );
  registerGroupMessageListeners(
    middleware.startListening as StartListening,
    ctx,
  );
  const store = configureStore({
    reducer: rootReducer,
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware().prepend(middleware.middleware),
  });
  store.dispatch(
    identitaLocaleDisponibile({ tacitusId: alice, nickname: 'alice' }),
  );
  store.dispatch(gruppoCreato(group));
  const receive = async (id: string, content: object, created_at = 110) => {
    decifraMessaggio.mockReturnValueOnce({
      message_id: id,
      created_at,
      content: JSON.stringify(content),
    });
    store.dispatch(
      messaggioGruppoCifratoRicevuto({
        groupId,
        fromId: bob,
        body: 'ciphertext',
      }),
    );
    await new Promise(resolve => setTimeout(resolve, 0));
  };
  return { store, cifraContenuto, inviaMessaggioGruppo, receive };
};

describe('Sondaggi e modifiche nei Gruppi', () => {
  it('accetta una sola scelta valida per mittente, senza poter alterare il sondaggio o testi di terzi', async () => {
    // Given
    const { store, receive } = setupGruppo();
    const vote = {
      type: 'group.vote',
      targetMessageId: 'p',
      option: 1,
      autoreId: alice,
    };
    await receive('p', {
      type: 'group.poll',
      question: 'Quando?',
      options: ['Oggi', 'Domani'],
      voti: { [alice]: 0 },
    });

    // When
    await receive('vote1', vote);
    await receive('vote2', { ...vote, option: 0 }, 120);
    await receive('vote3', vote);
    await receive('vote4', { ...vote, option: 2 }, 130);
    await receive('edit', {
      type: 'chat.edit',
      targetMessageId: 'm',
      text: 'Falso',
    });
    await receive('edit2', {
      type: 'chat.edit',
      targetMessageId: 'p',
      text: 'Falso',
    });

    // Then
    const chat = store.getState().gruppi.perGruppo[groupId];
    expect(chat.messaggi).toHaveLength(2);
    expect(chat.nonLetti).toBe(1);
    expect(chat.messaggi[0]).toEqual(group.messaggi[0]);
    expect(chat.messaggi[1]).toMatchObject({
      testo: 'Quando?',
      mittenteId: bob,
      sondaggio: {
        opzioni: ['Oggi', 'Domani'],
        voti: { [bob]: { scelta: 0, votatoIl: 120 } },
      },
    });
    expect(Object.keys(chat.messaggi[1].sondaggio!.voti)).toEqual([bob]);
  });
});

it('invia il sondaggio, il voto aggiornato e la modifica dopo la riconnessione mantenendo la bozza', () => {
  // Given
  const { store, cifraContenuto, inviaMessaggioGruppo } = setupGruppo();
  store.dispatch(
    sondaggioRichiesto({
      groupId,
      question: 'Quando?',
      options: ['Oggi', 'Domani'],
    }),
  );
  const poll = store.getState().gruppi.perGruppo[groupId].messaggi.at(-1)!;
  store.dispatch(votoRichiesto({ groupId, messageId: poll.id, scelta: 0 }));
  store.dispatch(votoRichiesto({ groupId, messageId: poll.id, scelta: 1 }));
  store.dispatch(
    modificaRichiesta({
      target: { scope: 'gruppo', groupId },
      messageId: 'm',
      testo: 'Aggiornato',
    }),
  );

  // When
  const offline = store.getState().outbox.items;
  store.dispatch(relayConnesso());
  store.dispatch(prontezzaGruppoCambiata({ groupId, pronto: true }));
  for (const id of ['request-1', 'request-2', 'request-3'])
    store.dispatch(messaggioGruppoConfermatoRelay(id));

  // Then
  expect(offline).toHaveLength(3);
  expect(store.getState().outbox.items).toEqual([]);
  expect(cifraContenuto.mock.calls.map(call => JSON.parse(call[1]))).toEqual([
    { type: 'group.poll', question: 'Quando?', options: ['Oggi', 'Domani'] },
    { type: 'group.vote', targetMessageId: poll.id, option: 1 },
    { type: 'chat.edit', targetMessageId: 'm', text: 'Aggiornato' },
  ]);
  expect(cifraContenuto.mock.calls[0][3]).toBe(poll.id);
  expect(inviaMessaggioGruppo).toHaveBeenCalledWith(groupId, 'encrypted');
  const chat = store.getState().gruppi.perGruppo[groupId];
  expect(chat.bozza).toBe('Bozza');
  expect(chat.messaggi[0]).toMatchObject({
    testo: 'Aggiornato',
    modificatoIl: 100,
  });
  expect(chat.messaggi[1].sondaggio?.voti).toEqual({
    [alice]: { scelta: 1, votatoIl: 101 },
  });
});

it('inoltra il testo senza includere la bozza o la risposta in corso, conserva l’origine solo nei Messaggi salvati', () => {
  // Given
  const { store } = setup();
  const { store: groups } = setupGruppo();
  const rispostaA = { messageId: 'ref', excerpt: 'Privato' };
  const saved = {
    ...original,
    origine: { tipo: 'contatto' as const, scopeId: bob, messageId: 'm' },
  };
  store.dispatch(bozzaAggiornata({ tacitusId: bob, bozza: 'Bozza' }));
  store.dispatch(rispostaImpostata({ tacitusId: bob, rispostaA }));
  groups.dispatch(rispostaGruppoImpostata({ groupId, rispostaA }));
  store.dispatch(bozzaSalvatiAggiornata('Bozza'));
  store.dispatch(rispostaSalvatiImpostata(rispostaA));

  // When
  store.dispatch(inoltroTestoRichiesto({ tacitusId: bob, testo: 'Inoltrato' }));
  groups.dispatch(inoltroTestoGruppoRichiesto({ groupId, testo: 'Inoltrato' }));
  store.dispatch(messaggioSalvatoAggiunto(saved));
  const privateSync = parseDecryptedEnvelope({
    kind: 'sync.snapshot_saved',
    messaggi: [saved],
  });
  const conversationSync = parseDecryptedEnvelope({
    kind: 'sync.snapshot_conv',
    tacitusId: bob,
    messaggi: [saved],
  });

  // Then
  const contact = store.getState().conversazioni.perContatto[bob];
  const chat = groups.getState().gruppi.perGruppo[groupId];
  for (const target of [contact, chat, store.getState().messaggiSalvati.dati]) {
    expect(target.bozza).toBe('Bozza');
    expect(target.rispostaInCorso).toEqual(rispostaA);
  }
  for (const target of [contact, chat]) {
    expect(target.messaggi.at(-1)?.testo).toBe('Inoltrato');
    expect(target.messaggi.at(-1)?.rispostaA).toBeUndefined();
  }
  expect(privateSync).toMatchObject({ messaggi: [saved] });
  expect(
    conversationSync?.kind === 'sync.snapshot_conv' &&
      conversationSync.messaggi[0].origine,
  ).toBeUndefined();
});

const codaPiena = (): OutboxItem[] =>
  Array.from({ length: MAX_OUTBOX_ITEMS }, (_, id) => ({
    kind: 'contatto.messaggio',
    id: 'pending-' + id,
    creatoIl: 1,
    testo: 'messaggio ' + id,
    contattoId: bob,
  }));

it('se la coda è piena avvisa e mantiene intatti la bozza, il testo e i precedenti invii 1:1', () => {
  // Given
  const { store } = setup();
  store.dispatch(messaggioInviato({ tacitusId: bob, messaggio: original }));
  store.dispatch(bozzaAggiornata({ tacitusId: bob, bozza: 'nuova' }));
  const pending = codaPiena();
  store.dispatch(outboxCaricata(pending));

  // When
  store.dispatch(invioMessaggioRichiesto(bob));
  store.dispatch(
    modificaRichiesta({
      target: { scope: 'contatto', tacitusId: bob },
      messageId: 'm',
      testo: 'nuovo',
    }),
  );

  // Then
  expect(store.getState().feedback.errore).toMatch(
    /troppi messaggi in attesa/i,
  );
  expect(store.getState().conversazioni.perContatto[bob]).toMatchObject({
    messaggi: [original],
    bozza: 'nuova',
  });
  expect(store.getState().outbox.items).toEqual(pending);
});

it('a coda piena impedisce nuovi invii di gruppo e consente di sostituire il voto già accodato', () => {
  // Given
  const { store } = setupGruppo();
  const poll = sondaggioRichiesto({
    groupId,
    question: 'Quando?',
    options: ['Oggi', 'Domani'],
  });
  store.dispatch(poll);
  const pollId = store.getState().gruppi.perGruppo[groupId].messaggi.at(-1)!.id;
  store.dispatch(votoRichiesto({ groupId, messageId: pollId, scelta: 0 }));
  const pending = [...codaPiena().slice(2), ...store.getState().outbox.items];
  store.dispatch(outboxCaricata(pending));

  // When
  store.dispatch(poll);
  store.dispatch(invioMessaggioGruppoRichiesto(groupId));
  store.dispatch(
    modificaRichiesta({
      target: { scope: 'gruppo', groupId },
      messageId: 'm',
      testo: 'nuovo',
    }),
  );
  store.dispatch(votoRichiesto({ groupId, messageId: pollId, scelta: 1 }));

  // Then
  expect(store.getState().feedback.errore).toMatch(
    /troppi messaggi in attesa/i,
  );
  const chat = store.getState().gruppi.perGruppo[groupId];
  expect(chat.bozza).toBe('Bozza');
  expect(chat.messaggi).toHaveLength(2);
  expect(chat.messaggi[0].testo).toBe(original.testo);
  expect(chat.messaggi[1].sondaggio?.voti[alice].scelta).toBe(1);
  expect(store.getState().outbox.items.map(item => item.id)).toEqual(
    pending.map(item => item.id),
  );
});

it('ritenta una modifica 1:1 dopo la saturazione e attende la conferma', async () => {
  // Given
  const { store, inviaMessaggio } = setup();
  store.dispatch(relayConnesso());
  store.dispatch(
    contattoAssociato({ tacitusId: bob, nickname: 'bob', online: true }),
  );
  store.dispatch(messaggioInviato({ tacitusId: bob, messaggio: original }));
  store.dispatch(
    modificaRichiesta({
      target: { scope: 'contatto', tacitusId: bob },
      messageId: 'm',
      testo: 'nuovo',
    }),
  );
  vi.useFakeTimers();
  try {
    // When
    store.dispatch(
      erroreMessaggioRelayRicevuto({
        richiesta: 'request-1',
        codice: 'offline_queue_full',
      }),
    );
    inviaMessaggio.mockReturnValue('request-2');
    await vi.advanceTimersByTimeAsync(30_000);
    // Then
    expect(inviaMessaggio).toHaveBeenCalledTimes(2);
    expect(store.getState().outbox.items).toHaveLength(1);
    store.dispatch(messaggioConfermatoRelay('request-2'));
    expect(store.getState().outbox.items).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it('ritenta modifica, sondaggio e voto dopo un errore temporaneo del relay senza duplicare le richieste', async () => {
  // Given
  const { store, inviaMessaggioGruppo } = setupGruppo();
  store.dispatch(relayConnesso());
  store.dispatch(
    sondaggioRichiesto({
      groupId,
      question: 'Quando?',
      options: ['Oggi', 'Domani'],
    }),
  );
  const pollId = store.getState().gruppi.perGruppo[groupId].messaggi.at(-1)!.id;
  store.dispatch(votoRichiesto({ groupId, messageId: pollId, scelta: 1 }));
  store.dispatch(
    modificaRichiesta({
      target: { scope: 'gruppo', groupId },
      messageId: 'm',
      testo: 'nuovo',
    }),
  );
  vi.useFakeTimers();
  try {
    // When
    for (const richiesta of ['request-1', 'request-2', 'request-3'])
      store.dispatch(
        erroreMessaggioGruppoRelayRicevuto({
          richiesta,
          codice: 'server_busy',
        }),
      );
    await vi.advanceTimersByTimeAsync(30_000);
    // Then
    expect(inviaMessaggioGruppo).toHaveBeenCalledTimes(6);
    expect(store.getState().outbox.items).toHaveLength(3);
    for (const id of ['request-4', 'request-5', 'request-6'])
      store.dispatch(messaggioGruppoConfermatoRelay(id));
    expect(store.getState().outbox.items).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

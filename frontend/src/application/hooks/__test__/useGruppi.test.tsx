import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { initProtocolForTest } from '../../../infrastructure/protocol/initProtocolForTest';
import {
  verifyGroupDissolveCertificate,
  verifyGroupMemberCertificate,
  verifyGroupRevocationCertificate,
} from '../../../infrastructure/protocol/protocolAdapter';
import { fromBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import {
  createIdentity,
  type LocalIdentity,
} from '../../../infrastructure/identity/identityProvider';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import {
  contattoAssociato,
  invitoGruppoRicevuto,
  messaggioGruppoRicevuto,
  reazioneGruppoApplicata,
  reazioneGruppoRichiesta,
  statoGruppoApplicato,
} from '../../store/eventi';
import {
  bozzaGruppoAggiornata,
  invitoGruppoAccettazioneInviata,
} from '../../store/gruppiSlice';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import { createTestStore } from '../../store/store';
import {
  useAzioniGruppi,
  useElencoGruppi,
  useGruppi,
  useGruppoAttivo,
} from '../useGruppi';

const createMockRelay = (): RelayCommands => ({
  aggiungiContatto: vi.fn(),
  annullaIntento: vi.fn(),
  inviaRichiestaContatto: vi.fn(),
  annullaRichiestaContatto: vi.fn(),
  rispondiRichiestaContatto: vi.fn(),
  bloccaContatto: vi.fn(),
  rimuoviContatto: vi.fn(),
  sbloccaContatto: vi.fn(),
  sincronizzaRiconnessioni: vi.fn(),
  inviaHandshake: vi.fn(),
  inviaMessaggio: vi.fn(),
  uniscitiAlGruppo: vi.fn(),
  inviaInvitoGruppo: vi.fn(),
  annullaInvitoGruppo: vi.fn(),
  rispondiInvitoGruppo: vi.fn(),
  rimuoviMembroGruppo: vi.fn(),
  eliminaGruppo: vi.fn(),
  abbandonaGruppo: vi.fn(),
  inviaPairwiseGruppo: vi.fn(),
  inviaMessaggioGruppo: vi.fn(),
  iscriviPush: vi.fn(),
  disiscriviPush: vi.fn(),
});

describe('useGruppi hook', () => {
  let alice: LocalIdentity;
  let bob: LocalIdentity;
  let carol: LocalIdentity;
  let relay: RelayCommands;

  beforeAll(async () => {
    initProtocolForTest();
    alice = await createIdentity('alice');
    bob = await createIdentity('bob');
    carol = await createIdentity('carol');
  });

  beforeEach(() => {
    memorizzaIdentitaLocale(alice);
    relay = createMockRelay();
    registraRelay(relay);
  });

  afterEach(() => {
    cleanup();
    rimuoviRelay(relay);
    rimuoviIdentitaLocale();
  });

  it('crea gruppo, invita, annulla, rimuove membro con revoca firmata, re-invita e scioglie globalmente', async () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: alice.nickname,
        tacitusId: alice.tacitusId,
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: true,
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: carol.tacitusId,
        nickname: carol.nickname,
        online: true,
      }),
    );
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useGruppi(), { wrapper });

    // When: crea Gruppo con Bob
    let groupId!: ReturnType<typeof useGruppi>['gruppi'][number]['groupId'];
    await act(async () => {
      groupId = await result.current.creaGruppo('  Olivetti  ', [
        bob.tacitusId,
      ]);
    });

    // Then: self cert e invito validi crittograficamente + selezionaGruppo attivo
    expect(store.getState().gruppi.idGruppoAttivo).toBe(groupId);
    expect(relay.uniscitiAlGruppo).toHaveBeenCalledTimes(1);
    expect(relay.inviaInvitoGruppo).toHaveBeenCalledTimes(1);
    const joinArgs = vi.mocked(relay.uniscitiAlGruppo).mock.calls[0][0];
    expect(
      verifyGroupMemberCertificate({
        groupId,
        creatorId: alice.tacitusId,
        creatorNickname: alice.nickname,
        creatorPublicKey: alice.publicKey,
        memberId: alice.tacitusId,
        epoch: 1,
        groupName: 'Olivetti',
        signature: fromBase64Url(joinArgs.memberSignature),
      }),
    ).toBe(true);

    // When: invita Carol poi annulla
    await act(async () => {
      await result.current.invitaContatto(groupId, carol.tacitusId);
    });
    expect(
      store.getState().gruppi.perGruppo[groupId].invitatiInAttesa[
        carol.tacitusId
      ],
    ).toBeDefined();
    act(() => {
      result.current.annullaInvito(groupId, carol.tacitusId);
    });
    expect(
      store.getState().gruppi.perGruppo[groupId].invitatiInAttesa[
        carol.tacitusId
      ],
    ).toBeUndefined();

    // When: rimuove Bob -> firma revoca epoca 2 e poi lo re-invita con epoca 3
    await act(async () => {
      await result.current.rimuoviMembro(groupId, bob.tacitusId);
    });
    const removeArgs = vi.mocked(relay.rimuoviMembroGruppo).mock.calls[0][0];
    expect(removeArgs.epoch).toBe(2);
    expect(
      verifyGroupRevocationCertificate({
        groupId,
        creatorId: alice.tacitusId,
        creatorNickname: alice.nickname,
        creatorPublicKey: alice.publicKey,
        revokedMemberId: bob.tacitusId,
        epoch: 2,
        signature: fromBase64Url(removeArgs.revocationSignature),
      }),
    ).toBe(true);

    await act(async () => {
      await result.current.invitaContatto(groupId, bob.tacitusId);
    });
    const reinviteArgs = vi.mocked(relay.inviaInvitoGruppo).mock.calls[2][0];
    expect(reinviteArgs.memberEpoch).toBe(3);
    expect(
      verifyGroupMemberCertificate({
        groupId,
        creatorId: alice.tacitusId,
        creatorNickname: alice.nickname,
        creatorPublicKey: alice.publicKey,
        memberId: bob.tacitusId,
        epoch: 3,
        groupName: 'Olivetti',
        signature: fromBase64Url(reinviteArgs.memberSignature),
      }),
    ).toBe(true);

    // When: bozza e invio + scioglimento globale
    act(() => {
      result.current.aggiornaBozzaGruppo(groupId, 'bozza');
      result.current.inviaMessaggioGruppo(groupId);
    });
    await act(async () => {
      await result.current.eliminaGruppo(groupId);
    });
    const [, dissolveSig] = vi.mocked(relay.eliminaGruppo).mock.calls[0];
    expect(
      verifyGroupDissolveCertificate({
        groupId,
        creatorId: alice.tacitusId,
        creatorNickname: alice.nickname,
        creatorPublicKey: alice.publicKey,
        signature: fromBase64Url(dissolveSig),
      }),
    ).toBe(true);
    expect(store.getState().gruppi.perGruppo[groupId]).toBeUndefined();
  });

  it('gestisce accetta, rifiuta, uscita dal gruppo ed eliminaCronologiaLocale lato Membro', async () => {
    // Given
    memorizzaIdentitaLocale(bob);
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: bob.nickname,
        tacitusId: bob.tacitusId,
      }),
    );
    const groupId1 = (await (async () => {
      memorizzaIdentitaLocale(alice);
      store.dispatch(
        contattoAssociato({
          tacitusId: bob.tacitusId,
          nickname: bob.nickname,
          online: true,
        }),
      );
      memorizzaIdentitaLocale(bob);
      return '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC';
    })()) as ReturnType<typeof useGruppi>['gruppi'][number]['groupId'];
    const groupId2 = '6G6DX-6P175-0PJ6E-Q37T0-Q94YJC' as ReturnType<
      typeof useGruppi
    >['gruppi'][number]['groupId'];

    store.dispatch(
      invitoGruppoRicevuto({
        groupId: groupId1,
        nome: 'Uno',
        creatoreId: alice.tacitusId,
        creatoreNickname: alice.nickname,
        creatorePublicKey: 'pk',
        epoca: 1,
        firma: 'sig1',
      }),
    );
    store.dispatch(
      invitoGruppoRicevuto({
        groupId: groupId2,
        nome: 'Due',
        creatoreId: alice.tacitusId,
        creatoreNickname: alice.nickname,
        creatorePublicKey: 'pk',
        epoca: 1,
        firma: 'sig2',
      }),
    );

    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useGruppi(), { wrapper });

    // When
    act(() => {
      result.current.accettaInvito(groupId1);
      result.current.rifiutaInvito(groupId2);
    });
    expect(relay.rispondiInvitoGruppo).toHaveBeenCalledWith(groupId1, true);
    expect(relay.rispondiInvitoGruppo).toHaveBeenCalledWith(groupId2, false);

    act(() => {
      store.dispatch(
        statoGruppoApplicato({
          groupId: groupId1,
          nome: 'Uno',
          creatoreId: alice.tacitusId,
          membri: [
            { tacitusId: alice.tacitusId, nickname: alice.nickname, epoca: 1 },
            { tacitusId: bob.tacitusId, nickname: bob.nickname, epoca: 1 },
          ],
          revoche: [],
        }),
      );
      result.current.selezionaGruppo(groupId1);
    });
    expect(result.current.gruppoAttivo?.gruppo.groupId).toBe(groupId1);

    act(() => {
      result.current.esciDalGruppo(groupId1);
    });
    expect(relay.abbandonaGruppo).toHaveBeenCalledWith(groupId1);
    expect(store.getState().gruppi.perGruppo[groupId1]).toBeUndefined();
  });

  it('espone impostaRispostaGruppo, reagisciGruppo e visitaReazioneGruppo', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: bob.nickname,
        tacitusId: bob.tacitusId,
      }),
    );
    const groupId = '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC' as ReturnType<
      typeof useGruppi
    >['gruppi'][number]['groupId'];
    store.dispatch(
      invitoGruppoRicevuto({
        groupId,
        nome: 'Uno',
        creatoreId: alice.tacitusId,
        creatoreNickname: alice.nickname,
        creatorePublicKey: 'pk',
        epoca: 1,
        firma: 'sig1',
      }),
    );
    store.dispatch(invitoGruppoAccettazioneInviata(groupId));
    store.dispatch(
      statoGruppoApplicato({
        groupId,
        nome: 'Uno',
        creatoreId: alice.tacitusId,
        membri: [
          { tacitusId: alice.tacitusId, nickname: alice.nickname, epoca: 1 },
          { tacitusId: bob.tacitusId, nickname: bob.nickname, epoca: 1 },
        ],
        revoche: [],
      }),
    );
    store.dispatch(
      messaggioGruppoRicevuto({
        groupId,
        messaggio: {
          id: 'gm-1',
          mittenteId: alice.tacitusId,
          mittenteNickname: alice.nickname,
          direzione: 'ricevuto',
          testo: 'salve',
          creatoIl: 1_000,
        },
      }),
    );
    store.dispatch(
      reazioneGruppoApplicata({
        groupId,
        targetMessageId: 'gm-1',
        autoreId: alice.tacitusId,
        emoji: '👍',
        ricevuta: true,
      }),
    );
    const dispatchSpy = vi.spyOn(store, 'dispatch');
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useGruppi(), { wrapper });
    const replyRef = {
      messageId: 'gm-1',
      senderId: alice.tacitusId,
      excerpt: 'salve',
    };

    // When
    act(() => {
      result.current.impostaRispostaGruppo(groupId, replyRef);
      result.current.reagisciGruppo(groupId, 'gm-1', '🔥');
      result.current.visitaReazioneGruppo(groupId, 'gm-1');
    });

    // Then
    expect(store.getState().gruppi.perGruppo[groupId].rispostaInCorso).toEqual(
      replyRef,
    );
    expect(dispatchSpy).toHaveBeenCalledWith(
      reazioneGruppoRichiesta({
        groupId,
        targetMessageId: 'gm-1',
        emoji: '🔥',
      }),
    );
    expect(
      store.getState().gruppi.perGruppo[groupId].reazioniNonLette,
    ).toBeUndefined();
  });

  it('esporta hook mirati useAzioniGruppi (zero subscription), useElencoGruppi e useGruppoAttivo', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: alice.nickname,
        tacitusId: alice.tacitusId,
      }),
    );
    const groupId = '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC' as ReturnType<
      typeof useGruppi
    >['gruppi'][number]['groupId'];
    store.dispatch(
      invitoGruppoRicevuto({
        groupId,
        nome: 'Mirato',
        creatoreId: alice.tacitusId,
        creatoreNickname: alice.nickname,
        creatorePublicKey: 'pk',
        epoca: 1,
        firma: 'sig1',
      }),
    );
    store.dispatch(invitoGruppoAccettazioneInviata(groupId));
    store.dispatch(
      statoGruppoApplicato({
        groupId,
        nome: 'Mirato',
        creatoreId: alice.tacitusId,
        membri: [
          { tacitusId: alice.tacitusId, nickname: alice.nickname, epoca: 1 },
        ],
        revoche: [],
      }),
    );

    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    let actionsRenders = 0;
    let listRenders = 0;

    const actionsHook = renderHook(
      () => {
        actionsRenders += 1;
        return useAzioniGruppi();
      },
      { wrapper },
    );
    const listHook = renderHook(
      () => {
        listRenders += 1;
        return useElencoGruppi();
      },
      { wrapper },
    );
    const activeHook = renderHook(() => useGruppoAttivo(), { wrapper });

    const initialActionsRenders = actionsRenders;
    const initialListRenders = listRenders;

    // When: aggiorna bozza e riceve messaggi nel gruppo
    act(() => {
      actionsHook.result.current.selezionaGruppo(groupId);
    });
    const rendersAfterSelect = listRenders;
    act(() => {
      store.dispatch(bozzaGruppoAggiornata({ groupId, bozza: 'digitazione' }));
      store.dispatch(
        messaggioGruppoRicevuto({
          groupId,
          messaggio: {
            id: 'gm-2',
            mittenteId: bob.tacitusId,
            mittenteNickname: bob.nickname,
            direzione: 'ricevuto',
            testo: 'ciao',
            creatoIl: 2_000,
          },
        }),
      );
    });

    // Then: useAzioniGruppi non si ri-renderizza MAI, useElencoGruppi non si ri-renderizza su bozza/messaggio del gruppo attivo (nonLetti invariati)
    expect(actionsRenders).toBe(initialActionsRenders);
    expect(rendersAfterSelect).toBeGreaterThanOrEqual(initialListRenders);
    expect(listRenders).toBe(rendersAfterSelect);
    expect(listHook.result.current.gruppi).toHaveLength(1);
    expect(activeHook.result.current?.gruppo.messaggi).toHaveLength(1);
  });

  it('invitaContatto restituisce true quando l’invito riesce e false quando fallisce (mostrando l’errore nello store)', async () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: alice.nickname,
        tacitusId: alice.tacitusId,
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: true,
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: carol.tacitusId,
        nickname: carol.nickname,
        online: true,
      }),
    );
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useGruppi(), { wrapper });

    let groupId!: ReturnType<typeof useGruppi>['gruppi'][number]['groupId'];
    await act(async () => {
      groupId = await result.current.creaGruppo('Studio', [bob.tacitusId]);
    });

    // When: invita un contatto valido (carol)
    let okResult: unknown;
    await act(async () => {
      okResult = await result.current.invitaContatto(groupId, carol.tacitusId);
    });

    // Then: restituisce true
    expect(okResult).toBe(true);

    // When: ritenta di invitare un contatto già in attesa (carol) -> fallisce
    let duplicateResult: unknown;
    await act(async () => {
      duplicateResult = await result.current.invitaContatto(
        groupId,
        carol.tacitusId,
      );
    });

    // Then: restituisce false e segnala errore nello store
    expect(duplicateResult).toBe(false);
    expect(store.getState().feedback.errore).toContain('già stato invitato');
  });

  it('inviaMessaggioVocale prepara/carica il clip e dispatcha messaggioVocaleGruppoRichiesto per gruppi attivi', async () => {
    // Given
    const voiceMessaging = await import('../../media/voiceMessaging');
    const eventi = await import('../../store/eventi');
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: alice.nickname,
        tacitusId: alice.tacitusId,
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: true,
      }),
    );
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const dispatchSpy = vi.spyOn(store, 'dispatch');
    const { result } = renderHook(() => useGruppi(), { wrapper });
    let groupId!: ReturnType<typeof useGruppi>['gruppi'][number]['groupId'];
    await act(async () => {
      groupId = await result.current.creaGruppo('VocaleGroup', [bob.tacitusId]);
    });

    const vocale = {
      blobId: 'group_hook_voice_blob_0123456789',
      key: 'A'.repeat(43),
      iv: 'B'.repeat(16),
      sha256: 'C'.repeat(43),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 3_100,
      sizeBytes: 4_096,
      waveform: [12, 48, 88, 30],
    };
    const uploadSpy = vi
      .spyOn(voiceMessaging, 'prepareAndUploadVoiceMessage')
      .mockResolvedValue(vocale);
    dispatchSpy.mockClear();
    const clip = {
      bytes: new Uint8Array([9, 8, 7, 6]),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 3_100,
      waveform: [12, 48, 88, 30],
    };

    // When
    await act(async () => {
      await result.current.inviaMessaggioVocale(groupId, clip);
    });

    // Then
    expect(uploadSpy).toHaveBeenCalledWith(alice, clip);
    expect(dispatchSpy).toHaveBeenCalledWith(
      eventi.messaggioVocaleGruppoRichiesto({ groupId, vocale }),
    );
  });
});

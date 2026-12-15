import { describe, expect, it } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  codaDrenata,
  contattoAssociato,
  intentoDiContattoAnnullato,
  intentoDiContattoCreato,
  relayConnesso,
  richiestaContattoRimossa,
} from '../eventi';
import { intentoCreato, relazioniCaricate } from '../relazioniSlice';
import { createTestStore } from '../store';

const CAROL_ID = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
const DAVE_ID = parseTacitusId('4J4FZ-8R397-2RM8G-S59W2-S160ME');

describe('relazioniSlice — nicknameContestoGruppo sugli intenti di contatto', () => {
  it('memorizza nicknameContestoGruppo sanitizzato su intentoCreato e lo omette per richieste manuali', () => {
    // Given
    const store = createTestStore();

    // When: richiesta da gruppo con spazi extra e richiesta manuale senza nickname
    store.dispatch(
      intentoCreato({
        tacitusId: CAROL_ID,
        nicknameContestoGruppo: '  Carol   Studio  ',
      }),
    );
    store.dispatch(intentoCreato(DAVE_ID));

    // Then
    expect(store.getState().relazioni.intenti[CAROL_ID]).toEqual({
      tacitusId: CAROL_ID,
      nicknameContestoGruppo: 'Carol Studio',
    });
    expect(store.getState().relazioni.intenti[DAVE_ID]).toEqual({
      tacitusId: DAVE_ID,
    });
    expect(
      'nicknameContestoGruppo' in store.getState().relazioni.intenti[DAVE_ID],
    ).toBe(false);
  });

  it('scarta valori vuoti, con caratteri di controllo o oltre 64 caratteri su intentoCreato', () => {
    // Given
    const store = createTestStore();

    // When
    store.dispatch(
      intentoCreato({ tacitusId: CAROL_ID, nicknameContestoGruppo: '   ' }),
    );
    store.dispatch(
      intentoCreato({
        tacitusId: DAVE_ID,
        nicknameContestoGruppo: 'bad\nname',
      }),
    );

    // Then
    expect(store.getState().relazioni.intenti[CAROL_ID]).toEqual({
      tacitusId: CAROL_ID,
    });
    expect(store.getState().relazioni.intenti[DAVE_ID]).toEqual({
      tacitusId: DAVE_ID,
    });
  });

  it('preserva nicknameContestoGruppo quando arriva la conferma server contact.pending / contact.request.sent', () => {
    // Given: intento creato dal contesto gruppo
    const store = createTestStore();
    store.dispatch(
      intentoCreato({
        tacitusId: CAROL_ID,
        nicknameContestoGruppo: 'Carol',
      }),
    );

    // When: il relay conferma l'intento tramite intentoDiContattoCreato(tacitusId)
    store.dispatch(intentoDiContattoCreato(CAROL_ID));

    // Then: il nickname di contesto gruppo viene preservato
    expect(store.getState().relazioni.intenti[CAROL_ID]).toEqual({
      tacitusId: CAROL_ID,
      nicknameContestoGruppo: 'Carol',
    });
  });

  it('preserva nicknameContestoGruppo tra reload/riconnessione relayConnesso -> intentoDiContattoCreato e lo ripulisce su codaDrenata o annullamento', () => {
    // Given: stato caricato da persistenza con due intenti originati da gruppo
    const store = createTestStore();
    store.dispatch(
      relazioniCaricate({
        blocchi: {},
        intenti: {
          [CAROL_ID]: {
            tacitusId: CAROL_ID,
            nicknameContestoGruppo: 'Carol',
          },
          [DAVE_ID]: {
            tacitusId: DAVE_ID,
            nicknameContestoGruppo: 'Dave',
          },
        },
        contatti: {},
        relazioni: {},
      }),
    );

    // When: il relay si connette (azzerando gli intenti in attesa di replay server) e poi conferma solo Carol
    store.dispatch(relayConnesso(undefined));
    expect(store.getState().relazioni.intenti).toEqual({});

    store.dispatch(intentoDiContattoCreato(CAROL_ID));
    store.dispatch(codaDrenata());

    // Then: Carol conserva nicknameContestoGruppo; Dave (non confermato dal server) non riappare e la cache viene svuotata
    expect(store.getState().relazioni.intenti[CAROL_ID]).toEqual({
      tacitusId: CAROL_ID,
      nicknameContestoGruppo: 'Carol',
    });
    expect(store.getState().relazioni.intenti[DAVE_ID]).toBeUndefined();

    // When: in seguito l'utente aggiunge manualmente Dave fuori dai gruppi
    store.dispatch(intentoDiContattoCreato(DAVE_ID));

    // Then: nessun vecchio nickname di gruppo viene mai riutilizzato per Dave
    expect(store.getState().relazioni.intenti[DAVE_ID]).toEqual({
      tacitusId: DAVE_ID,
    });
    expect(
      'nicknameContestoGruppo' in store.getState().relazioni.intenti[DAVE_ID],
    ).toBe(false);

    // When: Carol viene annullata, rimossa o associata
    store.dispatch(intentoDiContattoAnnullato(CAROL_ID));
    expect(store.getState().relazioni.intenti[CAROL_ID]).toBeUndefined();

    store.dispatch(
      intentoCreato({ tacitusId: CAROL_ID, nicknameContestoGruppo: 'Carol' }),
    );
    store.dispatch(richiestaContattoRimossa(CAROL_ID));
    expect(store.getState().relazioni.intenti[CAROL_ID]).toBeUndefined();

    store.dispatch(
      intentoCreato({ tacitusId: CAROL_ID, nicknameContestoGruppo: 'Carol' }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: CAROL_ID,
        nickname: 'carol_canonico',
        online: true,
      }),
    );
    expect(store.getState().relazioni.intenti[CAROL_ID]).toBeUndefined();
  });
});

use crate::domain::{
    dispositivi::{
        CertificatoDispositivo, DeviceId, PasskeyIdentita, RevocaDispositivo, TipoSyncDispositivo,
    },
    gruppi::{GroupId, NomeGruppo, RevocaGruppo, TipoPayloadPairwiseGruppo},
    identita::TacitusId,
    relay::{CorpoCifrato, RichiestaId, TipoPayload},
    relazioni::{RicevutaRiconnessione, RispostaRichiestaContatto},
    sessioni::SessionId,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ComandoRelay {
    Disconnetti {
        sessione: SessionId,
    },
    ScadenzaSessione {
        identita: TacitusId,
        sessione: SessionId,
    },
    CreaIntento {
        sessione: SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    SincronizzaRiconnessioni {
        sessione: SessionId,
        richiesta: RichiestaId,
        contatti: Vec<RicevutaRiconnessione>,
    },
    AnnullaIntento {
        sessione: SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    InviaRichiestaContatto {
        sessione: SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
        pow_nonce: u64,
    },
    AnnullaRichiestaContatto {
        sessione: SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    RispondiRichiestaContatto {
        sessione: SessionId,
        richiesta: RichiestaId,
        mittente_richiesta: TacitusId,
        azione: RispostaRichiestaContatto,
    },
    RimuoviRelazione {
        sessione: SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    Blocca {
        sessione: SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    Sblocca {
        sessione: SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    Instrada {
        sessione: SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
        tipo: TipoPayload,
        corpo: CorpoCifrato,
    },
    UniscitiAlGruppo {
        sessione: SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        nome: NomeGruppo,
        creatore_id: TacitusId,
        creatore_nickname: String,
        creatore_chiave_pubblica: Vec<u8>,
        epoca: u64,
        firma: Vec<u8>,
        revoche: Vec<RevocaGruppo>,
    },
    InviaInvitoGruppo {
        sessione: SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        nome: NomeGruppo,
        destinatario: TacitusId,
        creatore_nickname: String,
        creatore_chiave_pubblica: Vec<u8>,
        epoca: u64,
        firma: Vec<u8>,
    },
    AnnullaInvitoGruppo {
        sessione: SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
    },
    RispondiInvitoGruppo {
        sessione: SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        accettato: bool,
    },
    RimuoviMembroGruppo {
        sessione: SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        epoca: u64,
        firma: Vec<u8>,
    },
    EliminaGruppo {
        sessione: SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        firma: Vec<u8>,
    },
    AbbandonaGruppo {
        sessione: SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
    },
    InstradaPairwiseGruppo {
        sessione: SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        tipo: TipoPayloadPairwiseGruppo,
        corpo: CorpoCifrato,
    },
    InstradaMessaggioGruppo {
        sessione: SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        corpo: CorpoCifrato,
    },
    RegistraPasskey {
        sessione: SessionId,
        richiesta: RichiestaId,
        passkey: PasskeyIdentita,
    },
    AutorizzaDispositivo {
        sessione: SessionId,
        richiesta: RichiestaId,
        certificato: CertificatoDispositivo,
    },
    RevocaDispositivo {
        sessione: SessionId,
        richiesta: RichiestaId,
        revoca: RevocaDispositivo,
    },
    ElencaDispositivi {
        sessione: SessionId,
        richiesta: RichiestaId,
    },
    InstradaSyncDispositivo {
        sessione: SessionId,
        richiesta: RichiestaId,
        destinatario_device_id: Option<DeviceId>,
        tipo: TipoSyncDispositivo,
        corpo: CorpoCifrato,
    },
}

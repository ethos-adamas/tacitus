//! Reazioni prodotte o selezionate offline e distribuite con il solo relay.
use super::{Animazione, MAX_MEDIA_BYTES, MAX_RISULTATI};

struct Reazione {
    id: &'static str,
    titolo: &'static str,
    parole: &'static str,
    mime: &'static str,
    dati: &'static [u8],
}

macro_rules! reazione {
    ($nome:literal, $titolo:literal, $parole:literal) => {
        reazione!(
            concat!("tc-", $nome),
            concat!($nome, ".mp4"),
            "video/mp4",
            $titolo,
            $parole
        )
    };
    ($nome:literal, $id:literal, $titolo:literal, $parole:literal) => {
        reazione!(
            $id,
            concat!("commons/", $nome, ".gif"),
            "image/gif",
            $titolo,
            $parole
        )
    };
    ($id:expr, $file:expr, $mime:literal, $titolo:literal, $parole:literal) => {{
        const DATI: &[u8] =
            include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/media/gif/", $file));
        const _: () = assert!(!DATI.is_empty() && DATI.len() <= MAX_MEDIA_BYTES);
        Reazione {
            id: $id,
            titolo: $titolo,
            parole: $parole,
            mime: $mime,
            dati: DATI,
        }
    }};
}

// Per le GIF selezionate da Commons l'ID lega la pagina al checksum dei byte
// distribuiti. Le fonti, licenze e trasformazioni sono in media/gif/commons/.
const REAZIONI: &[Reazione] = &[
    reazione!("gatto", "Miao!", "cat hello love happy cute animal salute"),
    reazione!(
        "gatto-gioca",
        "wm-99462733-94eddff599bcb5c03605a11d219e941e55f8db7c",
        "Gatto che dà il cinque",
        "cat animal play paw cute funny laugh happy hello high five"
    ),
    reazione!(
        "gattino",
        "wm-152651093-2f2062b8069af4f6ce30792452ce08719cbab9c7",
        "Gattino bianco",
        "cat animal white cute grooming love sleep"
    ),
    reazione!(
        "gatto-beve",
        "wm-33259892-7b438d98df93cf2734ee4b6717faec9ac8aa6042",
        "Gatto che beve",
        "cat animal drink thirsty water"
    ),
    reazione!(
        "gatto-corre",
        "wm-31230847-b78251975e26da7e8c93e414c817d27a38e2fff0",
        "Gatto al galoppo",
        "cat animal run gallop jump"
    ),
    reazione!(
        "gatto-salta",
        "wm-1338338-d665103a0c73809563708c7f702973151862b6cc",
        "Gatto che salta",
        "cat animal yellow jump dance funny laugh happy"
    ),
    reazione!("cane", "Bau!", "dog ball cute happy animal"),
    reazione!(
        "cane-bacio",
        "wm-27167984-8ef93d2051a9373fe53349d59930f176f86456f1",
        "Un bacino dal cane",
        "dog animal kiss cute funny laugh tongue love"
    ),
    reazione!(
        "husky",
        "wm-72606895-a3de9d3e6fc698dca48e36e7dc095b22917215c6",
        "L’ululato dell’husky",
        "dog animal husky howl funny laugh music"
    ),
    reazione!(
        "cane-corre",
        "wm-3851219-2362f384b6767c79b86823cc4052d44ee6ba5f28",
        "Cane di corsa",
        "dog animal run gallop"
    ),
    reazione!(
        "festa",
        "Tanti auguri!",
        "party birthday cake candles happy"
    ),
    reazione!(
        "fuochi",
        "wm-98821388-a0ffc347e02c7440347c276ea5b25a6c4f425729",
        "Fuochi d’artificio",
        "party birthday fireworks celebration happy wow congratulations bravo applause"
    ),
    reazione!(
        "felice",
        "Evviva!",
        "happy party sun smile wow congratulations bravo"
    ),
    reazione!("risata", "Che risata!", "laugh funny happy smile tears"),
    reazione!("amore", "Ti amo", "love heart kiss"),
    reazione!(
        "amore",
        "wm-15545915-0184f4871647e0c34eca4c7806aae289f676d557",
        "Cuori per te",
        "love heart kiss thanks"
    ),
    reazione!(
        "cuore",
        "wm-98831501-d93303dadad5b1429f808aef6ffe560f821d1e9d",
        "Cuore a mille",
        "heart love scare surprise"
    ),
    reazione!("cin", "Cin cin!", "party beer cheers weekend friday"),
    reazione!("musica", "Si balla!", "party disco music dance vinyl"),
    reazione!(
        "musica",
        "wm-98831489-0f6f3157ac1090305da00223e29eb8d49d60f64f",
        "Alza il volume!",
        "music speakers sound party disco dance"
    ),
    reazione!("triste", "Sigh…", "sad tears rain cloud cry"),
    reazione!("caffe", "Buongiorno!", "good morning coffee breakfast"),
    reazione!("notte", "Buonanotte", "good night sleep moon"),
    reazione!(
        "luna",
        "wm-98831496-a9c6d817b95eb2ca9b88014ca14a3eefd8b4259c",
        "La Luna e la Terra",
        "good night moon earth planet space"
    ),
    reazione!("grazie", "Grazie!", "thanks flower daisy"),
    reazione!(
        "spazio",
        "Si parte!",
        "travel departure rocket space go launch"
    ),
    reazione!(
        "viaggio",
        "wm-98831490-362bda05c0f7d9863d652e2dce95e278cbe816fa",
        "Aerei di carta",
        "travel departure plane holiday flight go paper"
    ),
    reazione!("wow", "Incredibile!", "wow surprise"),
    reazione!("ciao", "Ciao!", "hello bye salute sea whale"),
    reazione!("pizza", "Pizza?", "food pizza lunch dinner hungry"),
];

pub(super) fn cerca(parole: &[&str]) -> Vec<Animazione> {
    if parole.is_empty() {
        return Vec::new();
    }
    let mut corrispondenze: Vec<_> = REAZIONI
        .iter()
        .filter(|clip| {
            parole.iter().all(|termine| {
                clip.parole
                    .split_whitespace()
                    .any(|tag| tag.starts_with(termine))
            })
        })
        .collect();
    // Il primo tag descrive il soggetto. Anteponiamo i risultati diretti
    // alle associazioni secondarie, conservando l'ordine del catalogo a parità.
    corrispondenze.sort_by_key(|clip| {
        !clip
            .parole
            .split_whitespace()
            .next()
            .is_some_and(|soggetto| parole.contains(&soggetto))
    });
    corrispondenze
        .into_iter()
        .take(MAX_RISULTATI)
        .map(|clip| Animazione {
            id: clip.id.to_owned(),
            title: clip.titolo.to_owned(),
        })
        .collect()
}

pub(super) fn contenuto(id: &str) -> Option<(&'static str, &'static [u8])> {
    REAZIONI
        .iter()
        .find(|clip| clip.id == id)
        .map(|clip| (clip.mime, clip.dati))
}

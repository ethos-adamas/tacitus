//! Le reazioni Tacitus sono prodotte offline e distribuite con il solo relay.
use super::{Animazione, MAX_MEDIA_BYTES, MAX_RISULTATI};

struct Reazione {
    id: &'static str,
    titolo: &'static str,
    parole: &'static str,
    mp4: &'static [u8],
}

macro_rules! reazione {
    ($nome:literal, $titolo:literal, $parole:literal) => {{
        const VIDEO: &[u8] = include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/media/gif/",
            $nome,
            ".mp4"
        ));
        const _: () = assert!(!VIDEO.is_empty() && VIDEO.len() <= MAX_MEDIA_BYTES);
        Reazione {
            id: concat!("tc-", $nome),
            titolo: $titolo,
            parole: $parole,
            mp4: VIDEO,
        }
    }};
}

const REAZIONI: &[Reazione] = &[
    reazione!(
        "festa",
        "Tanti auguri!",
        "festa party birthday compleanno buon torta candeline auguri happy cake 🎂 🥳"
    ),
    reazione!(
        "felice",
        "Evviva!",
        "felice felicità festa gioia sole evviva happy smile joy sun wow sorriso ☀️"
    ),
    reazione!(
        "gatto",
        "Miao!",
        "gatto gatti gattino ciao miao amore micetto cat cats kitten kitty love happy cute animal animale saluto 🐈 🐱"
    ),
    reazione!(
        "cane",
        "Bau!",
        "cane cani cagnolino cucciolo palla bau dog dogs puppy happy cute animal animale 🐕 🐶"
    ),
    reazione!(
        "risata",
        "Che risata!",
        "risata ridere rido risate ahaha lol laugh laughing funny happy sorriso lacrime divertente 😂 🤣"
    ),
    reazione!(
        "amore",
        "Ti amo",
        "amore cuore cuori ti amo bacio love heart kiss ❤️ 💕"
    ),
    reazione!(
        "cin",
        "Cin cin!",
        "festa birra brindisi cin salute cheers party beer weekend venerdì 🍻"
    ),
    reazione!(
        "musica",
        "Si balla!",
        "festa party disco musica ballo si balla dance music vinile 🎵"
    ),
    reazione!(
        "triste",
        "Sigh…",
        "triste tristezza lacrime pianto piango piangere pioggia nuvola sad rain cry 😢 😭"
    ),
    reazione!(
        "caffe",
        "Buongiorno!",
        "buongiorno buon giorno mattina caffè caffe coffee good morning colazione ☕"
    ),
    reazione!(
        "notte",
        "Buonanotte",
        "buonanotte buona notte nanna sonno luna good night sleep moon 🌙 😴"
    ),
    reazione!(
        "grazie",
        "Grazie!",
        "grazie fiore fiori margherita thank you thanks flower 💐 🌼"
    ),
    reazione!(
        "spazio",
        "Si parte!",
        "partenza si parte viaggio razzo spazio via andiamo rocket go launch 🚀"
    ),
    reazione!(
        "wow",
        "Incredibile!",
        "wow incredibile stupore sorpresa sorpreso amazing surprise 😮"
    ),
    reazione!(
        "ciao",
        "Ciao!",
        "ciao arrivederci saluto mare balena hello hi whale bye 👋 🐳"
    ),
    reazione!("pizza", "Pizza?", "cibo cena fame pizza pranzo food 🍕"),
];

pub(super) fn cerca(termini: &str) -> Vec<Animazione> {
    let parole: Vec<_> = termini.split_whitespace().collect();
    REAZIONI
        .iter()
        .filter(|clip| {
            parole.iter().all(|termine| {
                clip.parole
                    .split_whitespace()
                    .any(|tag| tag.starts_with(termine))
            })
        })
        .take(MAX_RISULTATI)
        .map(|clip| Animazione {
            id: clip.id.to_owned(),
            title: clip.titolo.to_owned(),
        })
        .collect()
}

pub(super) fn contenuto(id: &str) -> Option<&'static [u8]> {
    REAZIONI
        .iter()
        .find(|clip| clip.id == id)
        .map(|clip| clip.mp4)
}

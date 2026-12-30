//! Un solo vocabolario per le parole del catalogo e per la ricerca su Commons.
pub(super) fn parole(testo: &str) -> Vec<&str> {
    let frase = match testo.trim_matches(|c: char| c.is_whitespace() || c.is_ascii_punctuation()) {
        "buon compleanno" | "tanti auguri" | "festa di compleanno" | "happy birthday" => "birthday",
        "buon giorno" | "buona giornata" | "good morning" => "morning",
        "buona notte" | "good night" | "sogni d'oro" => "night",
        "ti amo" | "ti voglio bene" | "i love you" => "love",
        "grazie mille" | "thank you" => "thanks",
        "cin cin" => "cheers",
        "si balla" => "dance",
        "si parte" => "departure",
        "fuochi d'artificio" | "fuochi d’artificio" => "fireworks",
        altro => altro,
    };
    frase
        .split(|c: char| c.is_whitespace() || c.is_ascii_punctuation() || c == '’')
        .filter(|p| !p.is_empty() && !matches!(*p, "che" | "di" | "del" | "il" | "the"))
        .map(sinonimo)
        .collect()
}

fn sinonimo(parola: &str) -> &str {
    match parola {
        "gatto" | "gatta" | "gatti" | "gatte" | "gattino" | "gattini" | "gattina" | "gattine"
        | "micio" | "mici" | "micetto" | "micetti" | "miao" | "cats" | "kitten" | "kittens"
        | "kitty" | "kitties" | "🐈" | "🐱" => "cat",
        "cane" | "cani" | "cucciolo" | "cuccioli" | "cagnolino" | "cagnolini" | "bau" | "puppy"
        | "puppies" | "dogs" | "🐶" | "🐕" => "dog",
        "animale" | "animali" | "animals" => "animal",
        "carino" | "carini" | "dolce" | "tenero" | "teneri" => "cute",
        "gioca" | "giocano" | "giocare" | "gioco" | "playing" => "play",
        "zampa" | "zampetta" => "paw",
        "palla" => "ball",
        "lingua" => "tongue",
        "salta" | "saltano" | "salto" | "jumping" => "jump",
        "corre" | "corrono" | "corsa" | "running" => "run",
        "beve" | "bere" | "drinking" => "drink",
        "bianco" | "bianchi" => "white",
        "ulula" | "ululato" => "howl",
        "risata" | "risate" | "ridere" | "rido" | "lol" | "ahaha" | "laughing" | "😂" | "🤣" => {
            "laugh"
        }
        "divertente" | "divertenti" | "buffo" | "buffi" => "funny",
        "felice" | "felici" | "gioia" | "evviva" | "felicità" | "felicita" | "joy" => "happy",
        "sorriso" | "sorridere" => "smile",
        "amore" | "amo" | "💕" => "love",
        "cuore" | "cuori" | "hearts" | "❤" | "❤️" => "heart",
        "bacio" | "baci" | "bacino" | "kisses" | "😘" => "kiss",
        "mare" => "sea",
        "balena" | "🐳" => "whale",
        "festa" | "feste" | "festeggiare" | "🥳" | "🎉" => "party",
        "fuochi" | "🎆" => "fireworks",
        "auguri" | "compleanno" | "🎂" => "birthday",
        "applausi" | "👏" => "applause",
        "torta" => "cake",
        "candeline" => "candles",
        "brindisi" | "cin" | "salute" | "🍻" => "cheers",
        "birra" => "beer",
        "venerdì" | "venerdi" => "friday",
        "ciao" | "hi" | "👋" => "hello",
        "arrivederci" => "bye",
        "saluto" | "saluti" => "salute",
        "grazie" | "thank" => "thanks",
        "musica" | "🎵" => "music",
        "ballo" | "balla" | "ballare" | "dancing" => "dance",
        "triste" | "tristezza" | "😢" => "sad",
        "piango" | "piangere" | "pianto" | "😭" => "cry",
        "lacrime" => "tears",
        "pioggia" => "rain",
        "nuvola" => "cloud",
        "fiore" | "fiori" | "flowers" | "💐" | "🌼" => "flower",
        "buongiorno" | "giorno" | "mattina" => "morning",
        "caffè" | "caffe" | "☕" => "coffee",
        "colazione" => "breakfast",
        "notte" | "buonanotte" => "night",
        "sonno" | "dormire" | "nanna" | "😴" => "sleep",
        "sole" | "☀️" => "sun",
        "luna" | "🌙" => "moon",
        "terra" | "mondo" | "world" | "🌍" => "earth",
        "spazio" => "space",
        "razzo" | "🚀" => "rocket",
        "partenza" | "partire" => "departure",
        "viaggio" | "viaggiare" => "travel",
        "andiamo" | "via" => "go",
        "vacanza" | "vacanze" => "holiday",
        "vinile" => "vinyl",
        "margherita" => "daisy",
        "aereo" | "aerei" | "airplane" => "plane",
        "sorpresa" | "sorpreso" | "stupore" | "😮" => "surprise",
        "incredibile" | "amazing" => "wow",
        "fame" => "hungry",
        "cibo" => "food",
        "pranzo" => "lunch",
        "cena" => "dinner",
        "🍕" => "pizza",
        _ => parola,
    }
}

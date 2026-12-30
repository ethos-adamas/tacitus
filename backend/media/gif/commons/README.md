# GIF distribuite con il relay

Queste animazioni restano disponibili quando il server non raggiunge Wikimedia Commons. Le fonti sono file in pubblico dominio o con [dedica CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/deed.it). Il 30 dicembre 2026 abbiamo verificato per ogni pagina la licenza pubblicata, l'assenza di restrizioni indicate nei metadati e il checksum della sorgente prima della conversione.

| File | Fonte su Wikimedia Commons | Autore indicato | Licenza | Elaborazione |
|---|---|---|---|---|
| `gatto-gioca.gif` | [Moomin1.webm](https://commons.wikimedia.org/wiki/File:Moomin1.webm) | Tet | CC0 | Ritaglio da 12,95 a 14,05 s |
| `gattino.gif` | [Kitten jumping on bamboo mat.webm](https://commons.wikimedia.org/wiki/File:Kitten_jumping_on_bamboo_mat.webm) | Fumikas Sagisavas | CC0 | Ritaglio da 2,10 a 3,45 s |
| `gatto-beve.gif` | [Katze trinkt aus einer Pfütze.gif](https://commons.wikimedia.org/wiki/File:Katze_trinkt_aus_einer_Pf%C3%BCtze.gif) | Mattes | Pubblico dominio | Estratto da 0,40 a 1,50 s |
| `gatto-corre.gif` | [Cat trotting, changing to a gallop.gif](https://commons.wikimedia.org/wiki/File:Cat_trotting,_changing_to_a_gallop.gif) | Eadweard Muybridge | Pubblico dominio | Dimensioni e durata ridotte |
| `gatto-salta.gif` | [Mura.gif](https://commons.wikimedia.org/wiki/File:Mura.gif) | Mura Šántová | Pubblico dominio | Originale |
| `cane-bacio.gif` | [Miss Oreo (O-Dog).webm](https://commons.wikimedia.org/wiki/File:Miss_Oreo_%28O-Dog%29.webm) | Fancibaer | CC0 | Ritaglio da 32,18 a 32,98 s |
| `husky.gif` | [Howling Husky Dog.webm](https://commons.wikimedia.org/wiki/File:Howling_Husky_Dog.webm) | Klaudya Teodora | CC0 | Ritaglio da 33,4 a 34,9 s |
| `cane-corre.gif` | [Dog galloping.gif](https://commons.wikimedia.org/wiki/File:Dog_galloping.gif) | Eadweard Muybridge e Waugsberg | Pubblico dominio | Originale |
| `amore.gif` | [Animation love.gif](https://commons.wikimedia.org/wiki/File:Animation_love.gif) | Attribuito a Matheus ssa2 | CC0 | Originale |
| `cuore.gif` | [Wikipedia20 animated Scared Heart.gif](https://commons.wikimedia.org/wiki/File:Wikipedia20_animated_Scared_Heart.gif) | Gruppo Wikipedia20 | CC0 | Primi 1,4 s |
| `fuochi.gif` | [Wikipedia20 animated Fireworks 1MB.gif](https://commons.wikimedia.org/wiki/File:Wikipedia20_animated_Fireworks_1MB.gif) | Gruppo Wikipedia20 | CC0 | Dimensioni ridotte |
| `musica.gif` | [Wikipedia20 animated Speakers.gif](https://commons.wikimedia.org/wiki/File:Wikipedia20_animated_Speakers.gif) | Gruppo Wikipedia20 | CC0 | Dimensioni ridotte |
| `viaggio.gif` | [Wikipedia20 animated Plane.gif](https://commons.wikimedia.org/wiki/File:Wikipedia20_animated_Plane.gif) | Gruppo Wikipedia20 | CC0 | Dimensioni ridotte |
| `luna.gif` | [Wikipedia20 animated Moon Circle.gif](https://commons.wikimedia.org/wiki/File:Wikipedia20_animated_Moon_Circle.gif) | Gruppo Wikipedia20 | CC0 | Dimensioni e durata ridotte |

Per Wikipedia20, Jasmina El Bouamraoui e Karabo Poppy Moletsane hanno realizzato le illustrazioni, Kunal Sen e Tisha Pillai le animazioni.

Le elaborazioni sono state eseguite offline con FFmpeg. Le clip sono mute, in ciclo, con tavolozza ridotta e frequenza tra 10 e 12 fotogrammi al secondo. I file originali indicati in tabella restano invariati. Il relay serve direttamente i byte inclusi nella compilazione. In [catalogo.rs](../../../src/infrastructure/websocket/gif/catalogo.rs) ogni identificativo `wm-` contiene il numero della pagina e il checksum SHA-1 del file GIF distribuito, che per gli estratti differisce da quello della sorgente. In caso di sostituzione aggiornare entrambi i riferimenti e verificare la riproduzione.

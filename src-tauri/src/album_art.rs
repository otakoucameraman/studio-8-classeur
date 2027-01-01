//! Album de livraison dessiné par Claude : il regarde les photos et choisit le caractère de l'album de ce client.
//! Il ne rend que des choix dans des listes fermées, des petits dessins au trait et des mots. La mise en page, les
//! mouvements et le téléchargement restent ceux de `cloud/album.html` : un mauvais choix ne peut rien casser.

use crate::models;
use anthropic::types::beta::messages::{
    BetaBase64ImageSourceMediaType, BetaContentBlockParam, BetaEffortLevel, BetaFallbacksParam, BetaImageBlockParam, BetaMessageParam,
    BetaOutputConfig, BetaStopReason, MessageCreateParams,
};
use serde::{Deserialize, Serialize};
use std::{path::Path, time::Duration};

/// Les valeurs que la page connaît (CHOICE et TYPE dans `cloud/album.html` ; un essai vérifie qu'elles sont les mêmes).
const LETTRES: [&str; 10] = ["Bodoni", "Gloock", "Cormorant", "Italiana", "Syne", "Big Shoulders", "Garamond", "Jost", "Pinyon", "Fredoka"];
const FOND: [&str; 3] = ["nuit", "vif", "clair"];
const TEINTE: [&str; 3] = ["photo", "seconde", "opposee"];
const FORME: [&str; 4] = ["carte", "arche", "tirage", "miroir"];
const LEVER: [&str; 4] = ["rideau", "iris", "envol", "volet"];
const RUBAN: [&str; 3] = ["tourne", "paquet", "roue"];
const ARRIVEE: [&str; 4] = ["monte", "bascule", "cote", "loupe"];
const TOUCHER: [&str; 4] = ["eclat", "pluie", "anneau", "bulles"];
const FIN: [&str; 3] = ["eventail", "pile", "fil"];
const SEMIS: [&str; 3] = ["seme", "rangs", "diagonale"];
const COIN: [u32; 4] = [4, 14, 22, 38];

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Motif {
    /// Ce que c'est, en un à trois mots.
    pub nom: String,
    /// Attribut « d » d'un tracé SVG au trait, dans un cadre de 24 sur 24.
    pub d: String,
}

/// Le caractère d'un album. Une valeur vide (ou inconnue) est tirée au sort.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Style {
    pub lettres: String,
    pub fond: String,
    pub teinte: String,
    pub forme: String,
    pub lever: String,
    pub ruban: String,
    pub arrivee: String,
    pub toucher: String,
    pub fin: String,
    pub semis: String,
    pub coin: u32,
    pub motifs: Vec<Motif>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Row {
    pub style: String,
    pub photos: Vec<u32>,
    pub say: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Design {
    /// L'idée de cet album en une phrase simple, pour le photographe.
    pub concept: String,
    /// Mot d'ouverture (une ou deux phrases).
    pub message: String,
    /// Texte après le grand « Merci » (deux phrases, un retour à la ligne entre elles).
    pub thanks: String,
    pub style: Style,
    /// Graine de l'application : le même tirage dans l'aperçu, en ligne et à chaque visite.
    pub seed: String,
    /// Albums dessinés avant le style : leur propre feuille de style, leurs traits et leurs rangées. Affichés tels quels.
    pub motif: Vec<String>,
    pub rows: Vec<Row>,
    pub css: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Ask {
    /// Photos dans l'ordre de l'album, la couverture d'abord.
    pub photos: Vec<String>,
    pub occasion: String,
    pub client: String,
    pub date: String,
    pub studio: String,
    /// Mots écrits par le photographe : à garder tels quels.
    pub message: String,
    pub thanks: String,
    /// Ce que le photographe demande en plus.
    pub wish: String,
    /// Les derniers albums (idée, choix, sujets des dessins), pour ne rien refaire.
    pub past: Vec<String>,
    pub previous: Option<Design>,
}

#[derive(Serialize)]
pub struct Drawn {
    pub design: Design,
    /// Coût réel de l'appel, en dollars.
    pub usd: f64,
}

const SYSTEM: &str = "Tu es directeur artistique dans un studio photo haut de gamme en Côte d'Ivoire. Chaque client reçoit ses photos sur une page animée : \
un papier peint de petits dessins au trait sur un fond coloré, la photo de couverture, son nom en grand, puis ses photos. \
Tu choisis le caractère de cette page pour ce client. Regarde d'abord les photos : lumière, couleurs, tenue, bijoux, coiffure, décor, humeur. Trouve une idée qui n'appartient qu'à cette séance, et accorde tous tes choix avec elle.

style
- lettres (le nom en très grand) : Bodoni mode et contraste ; Gloock titres épais de magazine ; Cormorant fine et romantique ; Italiana capitales fines ; Syne large, artistique ; Big Shoulders hautes capitales d'affiche ; \
Garamond livre classique ; Jost géométrique ; Pinyon calligraphie (nom de 8 lettres au plus) ; Fredoka ronde (naissance ou anniversaire seulement).
- fond : nuit (couleur profonde), vif (couleur franche), clair (couleur pastel). teinte : photo (la couleur dominante de chaque photo), seconde (la deuxième couleur), opposee (la couleur complémentaire).
- forme de la couverture : carte (flottante), arche (haut arrondi), tirage (papier à bord blanc), miroir (inversée : photo à gauche, nom à droite). coin : arrondi des photos, 4 net à 38 très rond.
- lever (ouverture de la page) : rideau, iris, envol, volet. arrivee (chaque photo qui apparaît) : monte, bascule, cote, loupe. ruban (photos à faire glisser) : tourne, paquet, roue. \
toucher (sous le doigt) : eclat, pluie, anneau, bulles. fin (les dernières photos) : eventail, pile, fil. semis (papier peint) : seme (au hasard), rangs, diagonale.
- motifs : 6 à 9 petits dessins inventés pour ce client, d'après ce que tu VOIS sur ses photos : un bijou, une plante, un instrument, un plat, un détail de la tenue ou du décor, un accessoire. nom : le sujet. \
d : l'attribut d d'un tracé SVG, cadre 0 0 24 24, dessin entre 2 et 22, trait de 1,5 sans remplissage, 300 caractères au plus. Une seule silhouette simple, reconnaissable à 30 pixels, avec un ou deux détails. Commence par M. \
Jamais une personne, un visage, une marque, un texte.

message et thanks : français simple et chaleureux, vouvoiement, sans cliché ni emoji. Si le photographe a écrit ses mots, recopie-les exactement.
concept : une phrase simple que le photographe comprend, sans les noms techniques ci-dessus.

Jamais deux fois le même album : écarte-toi nettement des derniers albums cités (lettres, fond, forme, mouvements et sujets des dessins).

Réponds uniquement par un objet JSON complet, sans un mot autour, de cette forme :
{\"concept\":\"…\",\"message\":\"…\",\"thanks\":\"…\",\"style\":{\"lettres\":\"Bodoni\",\"fond\":\"nuit\",\"teinte\":\"photo\",\"forme\":\"carte\",\"lever\":\"rideau\",\"ruban\":\"tourne\",\"arrivee\":\"monte\",\"toucher\":\"eclat\",\"fin\":\"eventail\",\"semis\":\"seme\",\"coin\":14,\"motifs\":[{\"nom\":\"…\",\"d\":\"M…\"}]}}";

/// La réponse, même entourée d'un mot ou de ```json. Pas de schéma imposé : Claude refuse celui-ci (« Schema is too complex »),
/// et `clean` vérifie déjà chaque valeur.
fn read(said: &str) -> Result<Design, String> {
    let json = said.find('{').zip(said.rfind('}')).filter(|(a, b)| a < b).map(|(a, b)| &said[a..=b]).ok_or("pas de dessin dans la réponse")?;
    serde_json::from_str(json).map_err(|e| e.to_string())
}

fn cut(s: &str, n: usize) -> String {
    s.trim().chars().take(n).collect()
}

/// Ne garde que ce que la page sait afficher sans risque ; l'application tire au sort ce qui manque.
fn clean(mut d: Design) -> Design {
    let s = &mut d.style;
    let lists: [(&mut String, &[&str]); 10] = [
        (&mut s.lettres, &LETTRES), (&mut s.fond, &FOND), (&mut s.teinte, &TEINTE), (&mut s.forme, &FORME), (&mut s.lever, &LEVER),
        (&mut s.ruban, &RUBAN), (&mut s.arrivee, &ARRIVEE), (&mut s.toucher, &TOUCHER), (&mut s.fin, &FIN), (&mut s.semis, &SEMIS),
    ];
    for (v, l) in lists {
        if !l.contains(&v.as_str()) {
            v.clear();
        }
    }
    if !COIN.contains(&s.coin) {
        s.coin = 0;
    }
    for m in &mut s.motifs {
        (m.nom, m.d) = (cut(&m.nom, 40), m.d.trim().to_string());
    }
    s.motifs.retain(|m| (8..=1200).contains(&m.d.len()) && m.d.starts_with(['M', 'm']) && m.d.chars().all(|c| c.is_ascii_digit() || " \n,.-+eEMmLlHhVvCcSsQqTtAaZz".contains(c)));
    s.motifs.truncate(9);
    Design { concept: cut(&d.concept, 300), message: cut(&d.message, 600), thanks: cut(&d.thanks, 1200), style: d.style, ..Default::default() }
}

/// Photos montrées à Claude, prises dans tout l'album : assez pour trouver l'idée, au-delà ce serait long et cher.
const SHOWN: usize = 24;

/// La couverture d'abord, puis des photos réparties jusqu'à la fin.
fn shown(n: usize) -> Vec<usize> {
    let k = n.min(SHOWN);
    (0..k).map(|i| if k < 2 { 0 } else { i * (n - 1) / (k - 1) }).collect()
}

fn brief(a: &Ask) -> String {
    let or = |s: &str, d: &str| if s.trim().is_empty() { d.to_string() } else { s.trim().to_string() };
    let mut t = format!(
        "Client : {}\nDate : {}\nStudio : {}\nOccasion : {}\nMot d'ouverture : {}\nAprès « Merci » : {}\n",
        or(&a.client, "(sans nom)"), or(&a.date, "(non précisée)"), or(&a.studio, "(sans nom)"), or(&a.occasion, "à toi de voir d'après les photos"),
        or(&a.message, "à écrire"), or(&a.thanks, "à écrire")
    );
    if !a.wish.trim().is_empty() {
        t += &format!("Demande du photographe, à suivre avant tout : {}\n", a.wish.trim());
    }
    if !a.past.is_empty() {
        t += &format!("Derniers albums du studio, à ne pas refaire :\n- {}\n", a.past.join("\n- "));
    }
    if let Some(p) = &a.previous {
        t += &format!("L'album actuel : {}\n{}\nChange ce qui est demandé et garde le reste.\n", p.concept, serde_json::to_string(&p.style).unwrap_or_default());
    }
    let n = a.photos.len();
    t + &if n > SHOWN { format!("L'album compte {n} photos. En voici {SHOWN}, prises du début à la fin ; la première est la couverture.") } else { format!("Voici les {n} photos ; la première est la couverture.") }
}

pub async fn draw(key: &str, a: Ask) -> Result<Drawn, String> {
    if key.trim().is_empty() {
        return Err("ajoutez votre clé Claude dans Réglages → Claude".into());
    }
    let mut content = vec![BetaContentBlockParam::text(brief(&a))];
    for i in shown(a.photos.len()) {
        let (bytes, _) = crate::render::render(crate::render::Kind::Thumb, Path::new(&a.photos[i])).map_err(|e| format!("photo illisible : {e}"))?;
        content.push(BetaImageBlockParam::from_bytes(bytes, BetaBase64ImageSourceMediaType::Jpeg).into());
    }
    let params = MessageCreateParams::new(models::OPUS, [BetaMessageParam::user(content)], 16000)
        .system(SYSTEM)
        .output_config(BetaOutputConfig::new().effort(BetaEffortLevel::Medium))
        .add_beta(models::FALLBACK_BETA)
        .fallbacks(BetaFallbacksParam::Default);
    let client = anthropic::Client::new(key.trim()).map_err(|e| e.to_string())?;
    let m = client.beta().messages().create(params).timeout(Duration::from_secs(600)).await.map_err(|e| match e {
        anthropic::CallError::Timeout(_) => "Claude met trop de temps à répondre. Réessayez.".to_string(),
        anthropic::CallError::Connection(_) => "pas de connexion à Claude. Vérifiez internet, puis réessayez.".to_string(),
        e => e.to_string(),
    })?;
    if models::refused(&m) || m.stop_reason == Some(BetaStopReason::MaxTokens) {
        return Err("Claude n'a pas pu finir ce dessin. Réessayez.".into());
    }
    let (i, o) = models::price_per_mtok(models::OPUS);
    let usd = (m.usage.input_tokens as f64 * i + m.usage.output_tokens as f64 * o) / 1e6;
    let d = read(&m.text()).map_err(|e| format!("réponse de Claude inutilisable, réessayez ({e})"))?;
    Ok(Drawn { design: clean(d), usd })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Une valeur ajoutée ou retirée dans la page doit l'être aussi ici : Claude ne doit proposer que ce qui existe.
    #[test]
    fn the_page_knows_every_choice() {
        let page = include_str!("../../cloud/album.html");
        let line = |start: &str| page.lines().find(|l| l.starts_with(start)).unwrap().to_string();
        let (choice, types) = (line("const CHOICE = "), line("const TYPE = "));
        for (k, l) in [("fond", &FOND[..]), ("teinte", &TEINTE), ("forme", &FORME), ("lever", &LEVER), ("ruban", &RUBAN), ("arrivee", &ARRIVEE), ("toucher", &TOUCHER), ("fin", &FIN), ("semis", &SEMIS)] {
            assert!(choice.contains(&format!("{k}: [\"{}\"]", l.join("\", \""))), "{k}");
            assert!(l.iter().all(|v| SYSTEM.contains(v)), "{k} : expliqué à Claude");
        }
        assert!(choice.contains(&format!("coin: {COIN:?}")) && choice.matches(": [").count() == 10);
        assert!(types.matches(": [").count() == LETTRES.len() && LETTRES.iter().all(|t| (types.contains(&format!("{t}: [")) || types.contains(&format!("\"{t}\": ["))) && SYSTEM.contains(t)));
    }

    /// L'exemple donné à Claude se relit et passe entier, même entouré de mots ; une réponse sans dessin est dite.
    #[test]
    fn the_example_is_read() {
        let d = read(&format!("Voici :\n```json\n{}\n```", &SYSTEM[SYSTEM.find("{\"concept").unwrap()..])).unwrap();
        let style = d.style.clone();
        assert_eq!((clean(d).style, style.motifs.len()), (Style { motifs: vec![], ..style }, 1));
        assert!(read("Je ne peux pas.").is_err() && read("} {").is_err());
    }

    #[test]
    fn only_safe_drawings_pass() {
        let m = |d: &str| Motif { nom: "x".into(), d: d.into() };
        let d = clean(Design {
            concept: "a".repeat(999),
            css: "a{}".into(),
            style: Style { lettres: "Comic Sans".into(), fond: "vif".into(), forme: "url(x)".into(), coin: 7, motifs: [vec![m(" M0 0L10 10z "), m("\"/><script>"), m("M1 1\"onload"), m("L10 10L4 4"), m("")], vec![m("M2 2L20 20"); 12]].concat(), ..Default::default() },
            ..Default::default()
        });
        assert_eq!((d.style.lettres.as_str(), d.style.fond.as_str(), d.style.forme.as_str(), d.style.coin, d.css.as_str()), ("", "vif", "", 0, ""));
        assert!(d.style.motifs.len() == 9 && d.style.motifs[0].d == "M0 0L10 10z" && d.style.motifs[1].d == "M2 2L20 20" && d.concept.len() == 300);
    }

    /// La fiche d'un album d'avant le style se relit, avec sa feuille de style.
    #[test]
    fn older_albums_are_read() {
        let d: Design = serde_json::from_str(r#"{"concept":"c","message":"m","thanks":"t","motif":["M0 0L1 1"],"rows":[{"style":"solo","photos":[2],"say":""}],"css":"a{}"}"#).unwrap();
        assert!(d.css == "a{}" && d.rows[0].photos == [2] && d.style == Style::default() && d.seed.is_empty());
    }

    #[test]
    fn brief_says_what_matters() {
        let t = brief(&Ask { client: "Awa".into(), wish: "plus coloré".into(), past: vec!["Noir et or".into()], photos: vec!["a".into()], ..Default::default() });
        assert!(t.contains("Awa") && t.contains("plus coloré") && t.contains("Noir et or") && !t.contains("album actuel"));
        let t = brief(&Ask { previous: Some(Design { concept: "Un bal".into(), style: Style { fond: "vif".into(), ..Default::default() }, ..Default::default() }), photos: vec!["a".into(); 400], ..Default::default() });
        assert!(t.contains("400 photos. En voici 24") && t.contains("Un bal") && t.contains("\"fond\":\"vif\""));
        assert!(shown(1) == [0] && shown(0).is_empty() && shown(5) == [0, 1, 2, 3, 4] && shown(400).len() == 24 && shown(400)[23] == 399);
    }
}

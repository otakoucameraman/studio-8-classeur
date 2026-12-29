//! Album de livraison dessiné par Claude : il regarde les photos et invente la page de ce client.
//! Il ne rend que du style (CSS), des traits de dessin, l'ordre des photos et des mots. Le fonctionnement
//! (téléchargement, code, photos en grand) reste celui de `cloud/album.html` : un dessin raté ne peut pas le casser.

use crate::models;
use anthropic::types::beta::messages::{
    BetaBase64ImageSourceMediaType, BetaContentBlockParam, BetaEffortLevel, BetaFallbacksParam, BetaImageBlockParam, BetaJsonOutputFormat, BetaMessageParam,
    BetaOutputConfig, BetaStopReason, MessageCreateParams,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::Path, time::Duration};

#[derive(Serialize, Deserialize, JsonSchema, Clone, Debug, Default)]
#[serde(default)]
pub struct Row {
    /// Mise en page de ce groupe : une classe de la page (« wide », « inset », « pair », « pair flip », « trio », « solo », « solo right »)
    /// ou une classe à toi, qui commence par « x- » et que ton CSS définit.
    pub style: String,
    /// Numéros des photos du groupe, dans l'ordre. Vide pour une phrase seule.
    pub photos: Vec<u32>,
    /// Phrase courte affichée avec le groupe, ou vide (presque toujours vide).
    pub say: String,
}

#[derive(Serialize, Deserialize, JsonSchema, Clone, Debug, Default)]
#[serde(default)]
pub struct Design {
    /// L'idée de cet album en une phrase simple, pour le photographe.
    pub concept: String,
    /// Mot d'ouverture (une ou deux phrases).
    pub message: String,
    /// Texte après le grand « Merci » (deux phrases, un retour à la ligne entre elles).
    pub thanks: String,
    /// Dessin au trait : attributs « d » de chemins SVG, dans un cadre de 200 sur 300. Vide si l'album n'en a pas besoin.
    pub motif: Vec<String>,
    pub rows: Vec<Row>,
    /// Feuille de style ajoutée après celle de la page.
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
    /// Idées des derniers albums, pour ne pas refaire le même.
    pub past: Vec<String>,
    pub previous: Option<Design>,
    /// Défauts mesurés sur la page après un premier dessin.
    pub defects: Vec<String>,
}

#[derive(Serialize)]
pub struct Drawn {
    pub design: Design,
    /// Coût réel de l'appel, en dollars.
    pub usd: f64,
}

const SYSTEM: &str = "Tu es directeur artistique dans un studio photo haut de gamme en Côte d'Ivoire. Pour chaque client, tu dessines \
la page web qui lui livre ses photos finies. Regarde d'abord les photos : lumière, couleurs, matières, tenue, décor, humeur, occasion. \
Trouve une idée qui n'appartient qu'à cette séance, puis pousse-la jusqu'au bout : couverture, lettres, couleurs, rythme des photos, dessin au trait.

Ce que tu rends
- css : une feuille de style ajoutée après celle de la page, donnée plus bas. Tu peux tout redessiner : composition de la couverture, colonnes, échelles, marges, fonds, filets, cadres, animations. \
Fixe toujours toi-même les variables de :root (--paper, --ink, --soft, --line, --hold, --mark, --glow, --serif, --sans), avec des couleurs prises dans les photos.
- rows : toutes les photos sauf la première (la couverture), chacune une seule fois. Compose un vrai rythme : des pleines pages, des silences, des rapprochements qui ont un sens (un détail près d'un portrait, deux regards). \
Tu peux changer l'ordre. style vaut wide, inset, pair, pair flip, trio, solo, solo right, ou une classe à toi qui commence par x- et que ton CSS définit (compositions à toi, bienvenues). Une photo large a besoin de largeur, une photo en hauteur ne remplit jamais tout un écran d'ordinateur.
- motif : les attributs d de chemins SVG, dans un cadre de 200 de large sur 300 de haut (viewBox 0 0 200 300, trait de 1.1, sans remplissage) : un dessin au trait lié à l'occasion ou au décor, précis et reconnaissable, ou rien. Il apparaît près du mot d'ouverture ; il existe aussi dans la couverture et le merci, caché, que tu peux montrer (.cover .motif, .thanks .motif).
- message et thanks : en français simple et chaleureux, vouvoiement, sans cliché. Si le photographe a écrit ses mots, recopie-les exactement.

Polices disponibles (aucune autre) : Bodoni (contraste, mode ; italique), Cormorant (fine, romantique ; italique), Garamond (livre ; italique), Gloock (titres épais, magazine), Italiana (capitales fines), \
Pinyon (calligraphie, seulement pour un mot court et grand), Jost (géométrique ; italique), DM Sans (sobre, lisible), Syne (artistique, large), Fredoka (ronde, enfants), Big Shoulders (hautes capitales étroites, affiche). Deux au plus par album.

Règles
- La page est lue surtout sur téléphone (390 px), puis sur ordinateur : prévois les deux avec @media.
- Les photos sont les héroïnes : jamais de filtre, de voile, de texte ni de dessin dessus (sauf sur la couverture), jamais coupées : garde leur proportion, sauf la couverture qui peut être recadrée sans couper un visage.
- Rien ne se superpose et rien ne sort de l'écran sur les côtés. Texte toujours lisible : contraste fort, 15 px au moins.
- Le nom du client est entier et lisible sur la couverture ; il peut être long : prévois h1.long et h1.short.
- Les boutons .big et .go restent visibles, et le bloc .dl reste clair et simple. Ne touche pas à dialog, .lb, .rail, .gate, [hidden].
- Animations discrètes, en CSS, et l'état de départ sans animation doit être visible.
- Pas d'adresse : ni url(), ni @import, ni @font-face. Pas d'emoji.
- Évite ce que tout le monde fait : fond crème avec accent terracotta, dégradés, cartes arrondies avec ombre, petites capitales espacées au-dessus de chaque titre, or sur noir par réflexe.
- 60 à 180 lignes de CSS, sans commentaire.

La structure de la page :
<main id=album> <header class='cover port|land'> .im>img · svg.motif · .tx > .studio, div > h1 + .foot > span, a.go </header>
<section class=open> p · svg.motif </section>
<section class=plates> un <div class='(style du groupe)'> par groupe, avec un <button class=pl><img></button> par photo (--r = largeur/hauteur) et, s'il y a une phrase, <p class=say> </section>
<section class=thanks> .in > h2 (« Merci ») + div > p, .studio · svg.motif </section>
<section class=dl> h2, .sub, .until, .acts > .big, .txt · .note · ul.sheet > li > button > .th>img, .n · .keep · footer.end </section> </main>

La feuille de style de départ :
";

/// Le style de la page, pris dans la page elle-même : Claude voit toujours la version en service.
fn base_css() -> &'static str {
    let page = include_str!("../../cloud/album.html");
    page.split_once("<style>").and_then(|(_, r)| r.split_once("</style>")).map_or("", |(css, _)| css)
}

fn cut(s: &str, n: usize) -> String {
    s.trim().chars().take(n).collect()
}

/// Ne garde que ce que la page sait afficher sans risque. `n` : nombre de photos.
fn clean(mut d: Design, n: usize) -> Result<Design, String> {
    let low = d.css.to_lowercase();
    if d.css.len() > 40_000 || ["</", "@import", "url(", "@font-face", "\\"].iter().any(|x| low.contains(x)) || d.css.matches('{').count() != d.css.matches('}').count() || !d.css.contains('{') {
        return Err("le dessin de Claude est inutilisable. Réessayez.".into());
    }
    d.motif.retain(|p| p.len() <= 6000 && p.trim_start().starts_with(['M', 'm']) && p.chars().all(|c| c.is_ascii_digit() || " \n,.-+eEMmLlHhVvCcSsQqTtAaZz".contains(c)));
    d.motif.truncate(80);
    let mut seen = HashSet::from([1u32]); // la photo 1 est la couverture
    for r in &mut d.rows {
        r.photos.retain(|&p| p >= 1 && p as usize <= n && seen.insert(p));
        r.style = r.style.split_whitespace().filter(|c| c.chars().all(|x| x.is_ascii_lowercase() || x.is_ascii_digit() || x == '-')).collect::<Vec<_>>().join(" ");
        r.say = cut(&r.say, 200);
    }
    d.rows.retain(|r| !r.photos.is_empty() || !r.say.is_empty());
    (d.concept, d.message, d.thanks) = (cut(&d.concept, 300), cut(&d.message, 600), cut(&d.thanks, 1200));
    Ok(d)
}

/// Photos montrées à Claude : assez pour trouver l'idée de l'album, au-delà ce serait long et cher.
const SHOWN: usize = 60;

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
        t += &format!("Derniers albums du studio, à ne pas refaire (idée, polices, couleurs, composition) :\n- {}\n", a.past.join("\n- "));
    }
    if let Some(p) = &a.previous {
        t += &format!("Le dessin actuel de cet album :\n{}\n", serde_json::to_string(p).unwrap_or_default());
        t += if a.defects.is_empty() { "Change ce qui est demandé et garde le reste.\n" } else { "Garde l'idée et corrige seulement ces défauts, mesurés sur la page :\n" };
        for d in &a.defects {
            t += &format!("- {d}\n");
        }
    }
    if a.photos.len() > SHOWN {
        return t + &format!("L'album compte {} photos. Voici les {SHOWN} premières ; la première est la couverture. Compose les rangées avec celles-ci seulement : la page range les autres à la suite, dans le même style.", a.photos.len());
    }
    t + &format!("Voici les {} photos ; la première est la couverture.", a.photos.len())
}

pub async fn draw(key: &str, a: Ask) -> Result<Drawn, String> {
    if key.trim().is_empty() {
        return Err("ajoutez votre clé Claude dans Réglages → Claude".into());
    }
    let mut content = vec![BetaContentBlockParam::text(brief(&a))];
    for (i, p) in a.photos.iter().enumerate().take(SHOWN) {
        let (bytes, _) = crate::render::render(crate::render::Kind::Thumb, Path::new(p)).map_err(|e| format!("photo illisible : {e}"))?;
        let turned = image::ImageReader::new(std::io::Cursor::new(&bytes)).with_guessed_format().ok().and_then(|r| r.into_dimensions().ok());
        let shape = turned.map_or("", |(w, h)| if w >= h { "large" } else { "en hauteur" });
        content.push(BetaContentBlockParam::text(format!("Photo {} ({shape})", i + 1)));
        content.push(BetaImageBlockParam::from_bytes(bytes, BetaBase64ImageSourceMediaType::Jpeg).into());
    }
    let effort = if a.defects.is_empty() { BetaEffortLevel::Medium } else { BetaEffortLevel::Low };
    let params = MessageCreateParams::new(models::OPUS, [BetaMessageParam::user(content)], 32000)
        .system(format!("{SYSTEM}{}", base_css()))
        .output_config(BetaOutputConfig::new().format(BetaJsonOutputFormat::for_type::<Design>()).effort(effort))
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
    let d = m.parse_output::<Design>().map_err(|e| format!("réponse de Claude inutilisable : {e}"))?;
    Ok(Drawn { design: clean(d, a.photos.len().min(SHOWN))?, usd })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_style_reaches_claude() {
        assert!(base_css().contains(".cover") && base_css().contains(".plates") && !base_css().contains("<script"));
    }

    #[test]
    fn only_safe_drawings_pass() {
        let ok = Design {
            css: ":root{--ink:#123}".into(),
            motif: vec!["M0 0L10 10z".into(), "\"/><script>".into(), "javascript".into()],
            rows: vec![
                Row { style: "x-duo <b>".into(), photos: vec![1, 2, 2, 9], say: String::new() },
                Row { style: "solo".into(), photos: vec![2], say: String::new() },
                Row { style: "wide".into(), photos: vec![3], say: String::new() },
            ],
            ..Default::default()
        };
        let d = clean(ok.clone(), 3).unwrap();
        assert_eq!(d.motif.len(), 1);
        assert_eq!(d.rows.iter().map(|r| (r.style.as_str(), r.photos.clone())).collect::<Vec<_>>(), vec![("x-duo", vec![2]), ("wide", vec![3])]);
        for bad in ["a{background:url(//x)}", "@import 'x';a{}", "</style><script>{}", "a{color:red", ""] {
            assert!(clean(Design { css: bad.into(), ..ok.clone() }, 3).is_err(), "{bad}");
        }
    }

    #[test]
    fn brief_says_what_matters() {
        let t = brief(&Ask { client: "Awa".into(), wish: "plus coloré".into(), past: vec!["Noir et or".into()], photos: vec!["a".into()], ..Default::default() });
        assert!(t.contains("Awa") && t.contains("plus coloré") && t.contains("Noir et or") && !t.contains("dessin actuel"));
        let t = brief(&Ask { previous: Some(Design::default()), defects: vec!["le nom sort de l'écran".into()], ..Default::default() });
        assert!(brief(&Ask { photos: vec!["a".into(); 400], ..Default::default() }).contains("400 photos. Voici les 60 premières"));
        assert!(t.contains("corrige seulement") && t.contains("le nom sort"));
    }
}

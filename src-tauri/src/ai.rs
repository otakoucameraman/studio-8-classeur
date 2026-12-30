//! Assistant Claude : propose un classement à l'import et aide à la sélection.
//! Rien n'est appliqué sans l'accord du photographe : l'interface affiche des propositions.

use crate::render::{self, Kind};
use anthropic::types::beta::messages::{
    BetaBase64ImageSourceMediaType, BetaContentBlockParam, BetaEffortLevel, BetaFallbacksParam, BetaImageBlockParam,
    BetaJsonOutputFormat, BetaMessage, BetaMessageParam, BetaOutputConfig, BetaStopReason, MessageCreateParams,
};
use anthropic::Client;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::path::Path;

const MODEL: &str = "claude-opus-5-5";

const SYSTEM: &str = "Tu assistes un photographe et vidéaste professionnel (Côte d'Ivoire). \
Il range ses travaux en quatre types : « perso » (projets et shootings personnels, \
souvent avec un modèle : de vrais projets, avec un délai et le nom du modèle), « client » \
(commandes : portraits, studio, entreprise, produits), « evenement » (anniversaires, baptêmes, fêtes, \
cérémonies et tout événement qui n'est pas un mariage) et « mariage ». \
Réponds en français, de façon concise et concrète.";

#[derive(Serialize, Deserialize, JsonSchema, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Perso,
    Client,
    Mariage,
    Evenement,
}

#[derive(Serialize, Deserialize, JsonSchema, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImportSuggestion {
    pub category: Category,
    /// Nom de dossier court, par exemple « Shooting studio Awa » ou « Mariage Kouamé & Ama ».
    pub project_name: String,
    /// Une phrase qui justifie la proposition.
    pub reason: String,
}

#[derive(Serialize, Deserialize, JsonSchema, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PhotoReview {
    /// Numéro de la photo tel qu'indiqué avant chaque image (à partir de 1).
    pub index: u32,
    /// Note proposée : 0 à 5 étoiles, ou -1 pour une photo à rejeter.
    pub rating: i32,
    /// Problèmes repérés, par exemple « flou », « yeux fermés », « doublon de 3 ».
    pub issues: Vec<String>,
    /// Remarque courte.
    pub note: String,
}

#[derive(Serialize, Deserialize, JsonSchema, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub photos: Vec<PhotoReview>,
    /// Résumé de la série en deux ou trois phrases.
    pub summary: String,
}

pub(crate) fn client(key: &str) -> Result<Client, String> {
    if key.trim().is_empty() {
        return Err("Ajoutez votre clé API Anthropic dans les réglages (onglet Claude).".into());
    }
    Client::new(key.trim()).map_err(|e| e.to_string())
}

pub(crate) fn image_block(path: &str) -> Option<BetaContentBlockParam> {
    let (bytes, _) = render::render(Kind::Thumb, Path::new(path)).ok()?;
    Some(BetaImageBlockParam::from_bytes(bytes, BetaBase64ImageSourceMediaType::Jpeg).into())
}

async fn ask<T: JsonSchema + serde::de::DeserializeOwned>(
    key: &str,
    content: Vec<BetaContentBlockParam>,
    effort: BetaEffortLevel,
) -> Result<T, String> {
    let client = client(key)?;
    let params = MessageCreateParams::new(MODEL, [BetaMessageParam::user(content)], 16000)
        .system(SYSTEM)
        .output_config(BetaOutputConfig::new().format(BetaJsonOutputFormat::for_type::<T>()).effort(effort))
        .add_beta("server-side-fallback-2026-07-01")
        .fallbacks(BetaFallbacksParam::Default);
    let message = client.beta().messages().create(params).await.map_err(|e| e.to_string())?;
    message.parse_output::<T>().map_err(|e| format!("Réponse de Claude inutilisable : {e}"))
}

/// Propose un type et un nom de projet à partir des fichiers d'une carte.
pub async fn suggest_import(key: &str, files: &[String], hint: &str) -> Result<ImportSuggestion, String> {
    let photos: Vec<&String> = files
        .iter()
        .filter(|f| {
            let e = Path::new(f).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
            matches!(crate::scan::kind_of(&e), Some("raw") | Some("image"))
        })
        .collect();
    let videos = files.len() - photos.len();
    let mut cameras: Vec<String> = Vec::new();
    for f in photos.iter().step_by((photos.len() / 4).max(1)).take(4) {
        if let Some((_, v)) = crate::exifinfo::info(Path::new(f)).into_iter().find(|(k, _)| k == "Appareil") {
            if !cameras.contains(&v) {
                cameras.push(v);
            }
        }
    }
    let mut content: Vec<BetaContentBlockParam> = vec![BetaContentBlockParam::text(format!(
        "Fichiers à importer : {} photos et {} vidéos. Appareils : {}.\n\
         Indication du photographe : {}\n\
         Voici quelques vignettes de la série. Propose le type de projet et un nom de dossier.",
        photos.len(),
        videos,
        if cameras.is_empty() { "inconnus".into() } else { cameras.join(", ") },
        if hint.trim().is_empty() { "aucune" } else { hint }
    ))];
    let n = photos.len();
    for i in 0..n.min(8) {
        if let Some(b) = image_block(photos[i * n / n.min(8)]) {
            content.push(b);
        }
    }
    ask(key, content, BetaEffortLevel::Low).await
}

#[derive(Serialize, Deserialize, JsonSchema, Debug)]
pub struct PlaceName {
    /// Numéro de la photo tel qu'indiqué avant chaque image (à partir de 1).
    pub index: u32,
    /// Deux à quatre mots : « Chambre blanche », « Studio fond gris », « Jardin de l'hôtel ». Le même nom exactement
    /// pour deux photos prises au même endroit.
    pub name: String,
}
#[derive(Serialize, Deserialize, JsonSchema, Debug)]
pub struct PlaceNames {
    pub places: Vec<PlaceName>,
}

/// Nomme des décors d'après une petite photo de chacun. Rien n'est appliqué ici.
pub async fn places(key: &str, covers: &[String]) -> Result<PlaceNames, String> {
    let mut content = vec![BetaContentBlockParam::text(
        "Voici une photo par décor d'une même série. Donne à chaque décor un nom court et concret en français, \
         d'après le lieu seulement (pièce, mur, meubles, couleur, extérieur), jamais d'après la personne. \
         Si deux photos montrent clairement le même endroit, donne-leur exactement le même nom.",
    )];
    for (i, p) in covers.iter().enumerate().take(30) {
        if let Some(b) = image_block(p) {
            content.push(BetaContentBlockParam::text(format!("Décor {}", i + 1)));
            content.push(b);
        }
    }
    let mut r: PlaceNames = ask(key, content, BetaEffortLevel::Low).await?;
    r.places.retain(|p| (1..=covers.len()).contains(&(p.index as usize)) && !p.name.trim().is_empty());
    Ok(r)
}

/// Regarde une série de photos et propose des notes (sans rien appliquer).
pub async fn review(key: &str, paths: &[String], brief: &str) -> Result<Review, String> {
    if paths.is_empty() {
        return Err("Sélectionnez des photos à faire analyser.".into());
    }
    let mut content: Vec<BetaContentBlockParam> = vec![BetaContentBlockParam::text(format!(
        "Aide-moi à trier ces {} photos. Repère les photos floues, les yeux fermés, les doublons \
         et les meilleures images, puis propose une note pour chacune (5 = à livrer absolument, \
         -1 = à rejeter). Consigne du photographe : {}",
        paths.len(),
        if brief.trim().is_empty() { "aucune" } else { brief }
    ))];
    for (i, p) in paths.iter().take(60).enumerate() {
        if let Some(b) = image_block(p) {
            content.push(BetaContentBlockParam::text(format!("Photo {}", i + 1)));
            content.push(b);
        }
    }
    ask(key, content, BetaEffortLevel::Medium).await
}

// ---------- tri par lots (séries de toutes tailles) ----------
// L'interface découpe la série en lots de 40 photos au plus et en lance plusieurs à la fois.

/// Modèle économique et rapide, conseillé pour les grandes séries.
pub const MODEL_HAIKU: &str = crate::models::HAIKU;
/// Modèle précis, plus cher.
pub const MODEL_OPUS: &str = crate::models::OPUS;
/// Nombre maximal de photos dans un lot.
pub const BATCH_MAX: usize = 40;

/// Ce que Claude doit renvoyer pour un lot.
#[derive(Serialize, Deserialize, JsonSchema, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BatchAnswer {
    pub photos: Vec<PhotoReview>,
}

/// Résultat d'un lot pour l'interface. `index` de chaque photo = position dans `paths` (à partir de 1).
#[derive(Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct BatchReview {
    pub photos: Vec<PhotoReview>,
    /// Vrai si Claude a refusé d'analyser ce lot : il est alors « non analysé ».
    pub refused: bool,
    /// Message à afficher (vide si tout va bien).
    pub message: String,
}

/// N'accepte que les deux modèles proposés dans l'interface.
fn check_model(model: &str) -> Result<&'static str, String> {
    match model.trim() {
        MODEL_HAIKU => Ok(MODEL_HAIKU),
        MODEL_OPUS => Ok(MODEL_OPUS),
        _ => Err(format!("Modèle inconnu : « {model} ». Choisissez Économique ou Précis.")),
    }
}

/// Passe du mode mixte : la consigne change selon le rôle du modèle.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Pass {
    /// Tri simple (un seul modèle).
    Single,
    /// Mixte, 1re passe (Haiku) : écarter seulement le raté évident.
    Sort,
    /// Mixte, 2e passe (Opus) : choisir les meilleures parmi les photos gardées.
    Pick,
}

impl Pass {
    pub fn parse(s: Option<&str>) -> Pass {
        match s.map(|x| x.trim()) {
            Some("tri") => Pass::Sort,
            Some("choix") => Pass::Pick,
            _ => Pass::Single,
        }
    }
}

/// Texte de consigne + pour chaque photo : son numéro, l'analyse locale, puis la vignette.
fn batch_content(
    paths: &[String],
    brief: &str,
    local_flags: &[String],
    pass: Pass,
    image: impl Fn(&str) -> Option<BetaContentBlockParam>,
) -> Vec<BetaContentBlockParam> {
    let role = match pass {
        Pass::Single => "Pour chaque photo, propose une note : 5 = à livrer absolument, 0 = sans intérêt, -1 = à rejeter. \
             Repère le flou, les yeux fermés, les expressions ratées, les problèmes de cadrage ou d'exposition.",
        Pass::Sort => "Ceci est un premier tri rapide : écarte seulement le raté évident (flou franc, yeux fermés, \
             sujet coupé, exposition ratée, photo vide) avec la note -1. Toute photo exploitable reçoit au moins 0 \
             (une note de 0 à 5 selon ton impression) : une seconde passe choisira ensuite les meilleures. \
             En cas de doute, garde la photo (0 ou plus).",
        Pass::Pick => "Ces photos ont déjà passé un premier tri : le raté évident a été écarté. Choisis maintenant les meilleures. \
             Compare les photos d'une même rafale et garde la meilleure (expression, regard, geste, netteté sur les yeux), \
             regarde les détails (mains, cheveux, vêtements, arrière-plan). 5 = à livrer absolument, 4 = très bonne, \
             3 = correcte, 1-2 = faible, 0 = sans intérêt, -1 = nettement moins bonne qu'une voisine de la même rafale ou ratée.",
    };
    let mut content = vec![BetaContentBlockParam::text(format!(
        "Aide-moi à trier ce lot de {} photos (il fait partie d'une série plus grande). {role} \
         L'analyse locale indiquée sous chaque numéro est automatique (netteté, exposition, rafales) : \
         sers-t'en comme indice, mais fie-toi à l'image. Réponds pour chaque photo, avec une remarque très courte. \
         Consigne du photographe : {}",
        paths.len(),
        if brief.trim().is_empty() { "aucune" } else { brief.trim() }
    ))];
    for (i, p) in paths.iter().enumerate() {
        let Some(img) = image(p) else { continue };
        let flags = local_flags.get(i).map(|s| s.trim()).unwrap_or("");
        content.push(BetaContentBlockParam::text(if flags.is_empty() {
            format!("Photo {}", i + 1)
        } else {
            format!("Photo {} — analyse locale : {}", i + 1, flags)
        }));
        content.push(img);
    }
    content
}

/// Paramètres de la requête : effort bas pour Haiku, moyen pour Opus ;
/// solutions de repli côté serveur seulement pour Opus.
fn batch_params(model: &'static str, content: Vec<BetaContentBlockParam>) -> MessageCreateParams {
    let opus = model == MODEL_OPUS;
    let effort = if opus { BetaEffortLevel::Medium } else { BetaEffortLevel::Low };
    let params = MessageCreateParams::new(model, [BetaMessageParam::user(content)], 12000)
        .system(SYSTEM)
        .output_config(BetaOutputConfig::new().format(BetaJsonOutputFormat::for_type::<BatchAnswer>()).effort(effort));
    if opus {
        params.add_beta("server-side-fallback-2026-07-01").fallbacks(BetaFallbacksParam::Default)
    } else {
        params
    }
}

/// Lit la réponse : un refus devient un lot « non analysé » (pas une erreur), les numéros hors lot sont ignorés.
fn read_batch(message: &BetaMessage, n: usize) -> Result<BatchReview, String> {
    if message.stop_reason == Some(BetaStopReason::Refusal) {
        return Ok(BatchReview {
            photos: Vec::new(),
            refused: true,
            message: "Lot non analysé : Claude a refusé d'examiner ces photos. Triez-les à la main ou essayez le modèle Précis.".into(),
        });
    }
    if message.stop_reason == Some(BetaStopReason::MaxTokens) {
        return Err("Réponse de Claude coupée (trop longue). Relancez ce lot.".into());
    }
    let answer: BatchAnswer = message.parse_output().map_err(|e| format!("Réponse de Claude inutilisable : {e}"))?;
    let mut photos: Vec<PhotoReview> = Vec::new();
    for mut p in answer.photos {
        if p.index == 0 || p.index as usize > n || photos.iter().any(|q| q.index == p.index) {
            continue;
        }
        p.rating = p.rating.clamp(-1, 5);
        photos.push(p);
    }
    photos.sort_by_key(|p| p.index);
    let missing = n - photos.len();
    let message = if missing > 0 { format!("{missing} photo(s) de ce lot sans avis de Claude.") } else { String::new() };
    Ok(BatchReview { photos, refused: false, message })
}

/// Analyse un lot de 40 photos au plus. `local_flags[i]` = résultat de l'analyse locale de `paths[i]`
/// (texte court, peut être vide). Rien n'est appliqué : l'interface affiche des propositions.
pub async fn review_batch(
    key: &str,
    model: &str,
    paths: &[String],
    brief: &str,
    local_flags: &[String],
    pass: Pass,
) -> Result<BatchReview, String> {
    let model = check_model(model)?;
    if paths.is_empty() {
        return Err("Aucune photo dans ce lot.".into());
    }
    if paths.len() > BATCH_MAX {
        return Err(format!("Lot trop grand : {BATCH_MAX} photos au plus."));
    }
    let client = client(key)?;
    // Vignettes (lecture RAW, décodage JPEG) dans un thread à part : on ne bloque pas les autres commandes.
    let (p, b, f) = (paths.to_vec(), brief.to_string(), local_flags.to_vec());
    let content = tauri::async_runtime::spawn_blocking(move || batch_content(&p, &b, &f, pass, image_block))
        .await
        .map_err(|e| e.to_string())?;
    if content.len() < 3 {
        return Err("Impossible de lire les photos de ce lot.".into());
    }
    let message = client.beta().messages().create(batch_params(model, content)).await.map_err(|e| e.to_string())?;
    read_batch(&message, paths.len())
}

// ---------- mode mixte : fusion des deux passes ----------
// 1re passe Haiku sur toutes les photos (écarte le raté évident), 2e passe Opus seulement sur
// les photos gardées par Haiku. La note finale vient d'Opus pour les photos qu'il a vues,
// de Haiku pour les autres.

/// Avis d'une passe sur une photo, repérée par son chemin.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PathReview {
    pub path: String,
    pub rating: i32,
    #[serde(default)]
    pub issues: Vec<String>,
    #[serde(default)]
    pub note: String,
}

/// Note finale d'une photo en mode mixte.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MixedReview {
    pub path: String,
    pub rating: i32,
    pub issues: Vec<String>,
    pub note: String,
    /// « opus » ou « haiku » : le modèle dont vient la note.
    pub source: String,
    /// Gardée par Haiku mais pas (encore) vue par Opus (lot en échec ou arrêté).
    pub opus_missing: bool,
}

/// Note minimale de Haiku pour qu'une photo passe à Opus (-1 = raté évident, écarté).
pub const MIXED_KEEP_MIN: i32 = 0;

/// Haiku garde-t-il cette photo pour la 2e passe ?
pub fn mixed_keep(rating: i32) -> bool {
    rating >= MIXED_KEEP_MIN
}

/// Fusion pure des deux passes, dans l'ordre de la 1re passe (photos vues seulement par Opus à la fin).
pub fn merge_mixed(haiku: &[PathReview], opus: &[PathReview]) -> Vec<MixedReview> {
    let by_path: std::collections::HashMap<&str, &PathReview> = opus.iter().map(|o| (o.path.as_str(), o)).collect();
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(haiku.len());
    for h in haiku {
        if !seen.insert(h.path.as_str()) {
            continue;
        }
        out.push(match by_path.get(h.path.as_str()) {
            Some(o) => MixedReview {
                path: h.path.clone(),
                rating: o.rating.clamp(-1, 5),
                issues: o.issues.clone(),
                note: o.note.clone(),
                source: "opus".into(),
                opus_missing: false,
            },
            None => MixedReview {
                path: h.path.clone(),
                rating: h.rating.clamp(-1, 5),
                issues: h.issues.clone(),
                note: h.note.clone(),
                source: "haiku".into(),
                opus_missing: mixed_keep(h.rating),
            },
        });
    }
    for o in opus {
        if seen.insert(o.path.as_str()) {
            out.push(MixedReview {
                path: o.path.clone(),
                rating: o.rating.clamp(-1, 5),
                issues: o.issues.clone(),
                note: o.note.clone(),
                source: "opus".into(),
                opus_missing: false,
            });
        }
    }
    out
}

/// Fusion des deux passes du mode mixte (appelée par l'interface à la fin du tri).
#[tauri::command]
pub fn ai_merge_mixed(haiku: Vec<PathReview>, opus: Vec<PathReview>) -> Vec<MixedReview> {
    merge_mixed(&haiku, &opus)
}

#[cfg(test)]
mod mixed_tests {
    use super::*;

    fn r(path: &str, rating: i32, note: &str) -> PathReview {
        PathReview { path: path.into(), rating, issues: if rating < 0 { vec!["flou".into()] } else { vec![] }, note: note.into() }
    }

    #[test]
    fn keep_threshold() {
        assert!(!mixed_keep(-1));
        assert!(mixed_keep(0));
        assert!(mixed_keep(5));
    }

    #[test]
    fn opus_wins_for_photos_it_saw() {
        let haiku = vec![r("a", -1, "ratée"), r("b", 3, "ok"), r("c", 2, "moyenne")];
        let opus = vec![r("b", 5, "la meilleure de la rafale"), r("c", -1, "moins bonne que b")];
        let m = merge_mixed(&haiku, &opus);
        assert_eq!(m.iter().map(|x| (x.path.as_str(), x.rating, x.source.as_str())).collect::<Vec<_>>(),
            vec![("a", -1, "haiku"), ("b", 5, "opus"), ("c", -1, "opus")]);
        assert_eq!(m[1].note, "la meilleure de la rafale");
        assert_eq!(m[0].issues, vec!["flou".to_string()]);
        assert!(m.iter().all(|x| !x.opus_missing));
    }

    #[test]
    fn kept_but_unseen_by_opus_is_flagged() {
        let haiku = vec![r("a", 4, ""), r("b", -1, "")];
        let m = merge_mixed(&haiku, &[]);
        assert_eq!(m[0].source, "haiku");
        assert!(m[0].opus_missing);
        assert!(!m[1].opus_missing, "écartée par Haiku : Opus n'avait pas à la voir");
    }

    #[test]
    fn ratings_clamped_duplicates_and_extras() {
        let haiku = vec![r("a", 9, ""), r("a", 1, "doublon")];
        let opus = vec![r("z", -7, "")];
        let m = merge_mixed(&haiku, &opus);
        assert_eq!(m.len(), 2);
        assert_eq!((m[0].path.as_str(), m[0].rating), ("a", 5));
        assert_eq!((m[1].path.as_str(), m[1].rating, m[1].source.as_str()), ("z", -1, "opus"));
    }

    #[test]
    fn pass_prompts_differ() {
        let p = vec!["/x/1.jpg".to_string()];
        let img = |_: &str| None;
        let text = |pass| serde_json::to_value(batch_content(&p, "", &[], pass, img)).unwrap()[0]["text"].as_str().unwrap().to_string();
        assert!(text(Pass::Sort).contains("raté évident"));
        assert!(text(Pass::Pick).contains("meilleures"));
        assert!(!text(Pass::Single).contains("premier tri"));
        assert_eq!(Pass::parse(Some("tri")), Pass::Sort);
        assert_eq!(Pass::parse(Some("choix")), Pass::Pick);
        assert_eq!(Pass::parse(None), Pass::Single);
    }
}

#[cfg(test)]
mod batch_tests {
    use super::*;

    fn fake_image(_: &str) -> Option<BetaContentBlockParam> {
        Some(BetaImageBlockParam::from_bytes(vec![0xff, 0xd8, 0xff, 0xd9], BetaBase64ImageSourceMediaType::Jpeg).into())
    }

    /// Réponse simulée de l'API (sans réseau).
    fn reply(text: &str, stop: &str) -> BetaMessage {
        serde_json::from_value(serde_json::json!({
            "id": "msg_test", "type": "message", "role": "assistant", "model": "claude-haiku-5-5",
            "content": [{ "type": "text", "text": text }],
            "stop_reason": stop, "stop_sequence": null,
            "usage": { "input_tokens": 0, "output_tokens": 0 },
        }))
        .unwrap()
    }

    fn paths(n: usize) -> Vec<String> {
        (0..n).map(|i| format!("/photos/IMG_{i}.CR3")).collect()
    }

    #[test]
    fn only_two_models() {
        assert_eq!(check_model("claude-haiku-5-5"), Ok(MODEL_HAIKU));
        assert_eq!(check_model("claude-opus-5-5"), Ok(MODEL_OPUS));
        assert!(check_model("claude-sonnet-4-5").is_err());
        assert!(check_model("").is_err());
    }

    #[test]
    fn content_numbers_photos_with_flags() {
        let flags = vec!["flou".to_string(), String::new()];
        let c = batch_content(&paths(3), "mariage", &flags, Pass::Single, fake_image);
        let json = serde_json::to_value(&c).unwrap();
        // 1 consigne + 3 × (numéro + image)
        assert_eq!(json.as_array().unwrap().len(), 7);
        assert!(json[0]["text"].as_str().unwrap().contains("mariage"));
        assert_eq!(json[1]["text"], "Photo 1 — analyse locale : flou");
        assert_eq!(json[2]["type"], "image");
        assert_eq!(json[3]["text"], "Photo 2");
        assert_eq!(json[5]["text"], "Photo 3");
    }

    #[test]
    fn unreadable_photo_keeps_numbering() {
        let c = batch_content(&paths(3), "", &[], Pass::Single, |p: &str| if p.ends_with("1.CR3") { None } else { fake_image(p) });
        let json = serde_json::to_value(&c).unwrap();
        assert_eq!(json[1]["text"], "Photo 1");
        assert_eq!(json[3]["text"], "Photo 3");
    }

    #[test]
    fn haiku_low_effort_no_fallback() {
        let p = serde_json::to_value(batch_params(MODEL_HAIKU, batch_content(&paths(1), "", &[], Pass::Single, fake_image))).unwrap();
        assert_eq!(p["model"], "claude-haiku-5-5");
        assert_eq!(p["output_config"]["effort"], "low");
        assert_eq!(p["output_config"]["format"]["type"], "json_schema");
        assert!(p.get("fallbacks").is_none());
    }

    #[test]
    fn opus_medium_effort_with_fallback() {
        let p = serde_json::to_value(batch_params(MODEL_OPUS, batch_content(&paths(1), "", &[], Pass::Single, fake_image))).unwrap();
        assert_eq!(p["model"], "claude-opus-5-5");
        assert_eq!(p["output_config"]["effort"], "medium");
        assert!(p.get("fallbacks").is_some());
    }

    #[test]
    fn refusal_marks_batch_not_analysed() {
        let m = reply("", "refusal");
        let r = read_batch(&m, 5).unwrap();
        assert!(r.refused);
        assert!(r.photos.is_empty());
        assert!(r.message.contains("non analysé"));
    }

    #[test]
    fn answer_is_cleaned() {
        let m = reply(
            r#"{"photos":[{"index":2,"rating":9,"issues":[],"note":"belle"},{"index":7,"rating":3,"issues":[],"note":"hors lot"},{"index":1,"rating":-1,"issues":["flou"],"note":""},{"index":1,"rating":4,"issues":[],"note":"doublon"}]}"#,
            "end_turn",
        );
        let r = read_batch(&m, 3).unwrap();
        assert!(!r.refused);
        assert_eq!(r.photos.iter().map(|p| (p.index, p.rating)).collect::<Vec<_>>(), vec![(1, -1), (2, 5)]);
        assert!(r.message.contains("1 photo"));
    }

    #[test]
    fn cut_answer_is_an_error() {
        assert!(read_batch(&reply("{\"photos\":[", "max_tokens"), 3).is_err());
    }
}

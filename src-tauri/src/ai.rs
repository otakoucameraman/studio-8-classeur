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

fn client(key: &str) -> Result<Client, String> {
    if key.trim().is_empty() {
        return Err("Ajoutez votre clé API Anthropic dans les réglages (onglet Claude).".into());
    }
    Client::new(key.trim()).map_err(|e| e.to_string())
}

fn image_block(path: &str) -> Option<BetaContentBlockParam> {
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
pub const MODEL_HAIKU: &str = "claude-haiku-5-5";
/// Modèle précis, plus cher.
pub const MODEL_OPUS: &str = "claude-opus-5-5";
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

/// Texte de consigne + pour chaque photo : son numéro, l'analyse locale, puis la vignette.
fn batch_content(
    paths: &[String],
    brief: &str,
    local_flags: &[String],
    image: impl Fn(&str) -> Option<BetaContentBlockParam>,
) -> Vec<BetaContentBlockParam> {
    let mut content = vec![BetaContentBlockParam::text(format!(
        "Aide-moi à trier ce lot de {} photos (il fait partie d'une série plus grande). \
         Pour chaque photo, propose une note : 5 = à livrer absolument, 0 = sans intérêt, -1 = à rejeter. \
         Repère le flou, les yeux fermés, les expressions ratées, les problèmes de cadrage ou d'exposition. \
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
    let content = tauri::async_runtime::spawn_blocking(move || batch_content(&p, &b, &f, image_block))
        .await
        .map_err(|e| e.to_string())?;
    if content.len() < 3 {
        return Err("Impossible de lire les photos de ce lot.".into());
    }
    let message = client.beta().messages().create(batch_params(model, content)).await.map_err(|e| e.to_string())?;
    read_batch(&message, paths.len())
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
        let c = batch_content(&paths(3), "mariage", &flags, fake_image);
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
        let c = batch_content(&paths(3), "", &[], |p: &str| if p.ends_with("1.CR3") { None } else { fake_image(p) });
        let json = serde_json::to_value(&c).unwrap();
        assert_eq!(json[1]["text"], "Photo 1");
        assert_eq!(json[3]["text"], "Photo 3");
    }

    #[test]
    fn haiku_low_effort_no_fallback() {
        let p = serde_json::to_value(batch_params(MODEL_HAIKU, batch_content(&paths(1), "", &[], fake_image))).unwrap();
        assert_eq!(p["model"], "claude-haiku-5-5");
        assert_eq!(p["output_config"]["effort"], "low");
        assert_eq!(p["output_config"]["format"]["type"], "json_schema");
        assert!(p.get("fallbacks").is_none());
    }

    #[test]
    fn opus_medium_effort_with_fallback() {
        let p = serde_json::to_value(batch_params(MODEL_OPUS, batch_content(&paths(1), "", &[], fake_image))).unwrap();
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

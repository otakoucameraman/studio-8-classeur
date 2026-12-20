//! Assistant Claude : propose un classement à l'import et aide à la sélection.
//! Rien n'est appliqué sans l'accord du photographe : l'interface affiche des propositions.

use crate::render::{self, Kind};
use anthropic::types::beta::messages::{
    BetaBase64ImageSourceMediaType, BetaContentBlockParam, BetaEffortLevel, BetaFallbacksParam, BetaImageBlockParam,
    BetaJsonOutputFormat, BetaMessageParam, BetaOutputConfig, MessageCreateParams,
};
use anthropic::Client;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::path::Path;

const MODEL: &str = "claude-opus-5-5";

const SYSTEM: &str = "Tu assistes un photographe et vidéaste professionnel (Côte d'Ivoire). \
Il range ses travaux en quatre types : « perso » (projets et shootings personnels), « client » \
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

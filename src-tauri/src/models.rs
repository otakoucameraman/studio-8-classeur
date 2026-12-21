//! Choix des modèles Claude de l'application (décidé avec le photographe).
//! - Tri des photos : Haiku 5.5 / Opus 5.5 / mixte (voir ai.rs).
//! - Rangement (« Ranger avec Claude », « Ranger tout le disque ») : Fable 5.2 par défaut,
//!   Opus 5.5 au choix (réglage « Claude » de l'interface, transmis par `set_ai_prefs`).
//! - Assistant (agent.rs) : Opus 5.5, inchangé.
//!
//! Règles de l'API pour Fable 5.2 : pas de paramètre `thinking` (réflexion toujours active),
//! pas de `tool_choice` forcé, pas de temperature/top_p/top_k ; sorties structurées permises.
//! Repli côté serveur (refus) : beta « server-side-fallback-2026-07-01 » + `fallbacks: "default"`.
//! Si le compte n'a pas accès à Fable (rétention des données, modèle introuvable…),
//! l'appel est refait automatiquement avec Opus 5.5 et on le signale en une phrase.

use anthropic::types::beta::messages::{
    BetaContentBlockParam, BetaEffortLevel, BetaFallbacksParam, BetaJsonOutputFormat, BetaMessage, BetaMessageParam,
    BetaOutputConfig, BetaStopReason, MessageCreateParams,
};
use anthropic::types::shared::ErrorType;
use anthropic::{CallError, Client};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::time::Duration;

pub const FABLE: &str = "claude-fable-5-2";
pub const OPUS: &str = "claude-opus-5-5";
pub const HAIKU: &str = "claude-haiku-5-5";

/// Beta du repli côté serveur quand un modèle refuse.
pub const FALLBACK_BETA: &str = "server-side-fallback-2026-07-01";

/// Phrase ajoutée au résultat quand Fable n'est pas accessible sur le compte.
pub const FABLE_DOWN_NOTE: &str = "Fable indisponible sur votre compte : rangement fait avec Opus 5.5.";

/// Modèle utilisé pour ranger les dossiers et les disques.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OrganizeModel {
    Fable,
    Opus,
}

impl OrganizeModel {
    pub fn id(self) -> &'static str {
        match self {
            OrganizeModel::Fable => FABLE,
            OrganizeModel::Opus => OPUS,
        }
    }
    /// Nom affiché à l'utilisateur.
    pub fn label(self) -> &'static str {
        match self {
            OrganizeModel::Fable => "Fable 5.2",
            OrganizeModel::Opus => "Opus 5.5",
        }
    }
    /// Accepte « fable » / « opus » ou l'identifiant complet du modèle.
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_lowercase().as_str() {
            "fable" | FABLE => Some(OrganizeModel::Fable),
            "opus" | OPUS => Some(OrganizeModel::Opus),
            _ => None,
        }
    }
}

// Préférence gardée en mémoire côté Rust (l'interface la renvoie au démarrage et à chaque changement).
// 0 = Fable (par défaut), 1 = Opus.
static ORGANIZE: AtomicU8 = AtomicU8::new(0);
/// Vrai quand un appel Fable a échoué faute d'accès : les appels suivants passent directement par Opus.
static FABLE_DOWN: AtomicBool = AtomicBool::new(false);

pub fn organize_model() -> OrganizeModel {
    if ORGANIZE.load(Ordering::Relaxed) == 1 { OrganizeModel::Opus } else { OrganizeModel::Fable }
}

pub fn set_organize_model(m: OrganizeModel) {
    ORGANIZE.store(if m == OrganizeModel::Opus { 1 } else { 0 }, Ordering::Relaxed);
    // Nouveau réglage : on redonne sa chance à Fable.
    FABLE_DOWN.store(false, Ordering::Relaxed);
}

/// Vrai si le dernier rangement demandé avec Fable a dû passer par Opus (phrase à afficher : FABLE_DOWN_NOTE).
pub fn fable_fell_back() -> bool {
    organize_model() == OrganizeModel::Fable && FABLE_DOWN.load(Ordering::Relaxed)
}

/// Prix en dollars par million de jetons (entrée, sortie).
/// Fable 5.2 : 8 / 40 ; Opus 5.5 : 4 / 20 ; Haiku 5.5 : 0,10 / 0,50.
pub fn price_per_mtok(model: &str) -> (f64, f64) {
    match model {
        FABLE => (8.0, 40.0),
        HAIKU => (0.10, 0.50),
        _ => (4.0, 20.0),
    }
}

/// Modèle qui servira vraiment au prochain rangement (Opus si Fable est tombé en panne d'accès).
pub fn organize_model_in_use() -> OrganizeModel {
    if fable_fell_back() { OrganizeModel::Opus } else { organize_model() }
}

/// Préférences envoyées par l'interface.
#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct AiPrefs {
    /// « fable » ou « opus ».
    #[serde(default)]
    pub organize_model: Option<String>,
}

/// Reçoit les préférences de l'interface (au chargement des réglages et à chaque changement).
/// Renvoie le modèle de rangement retenu (« fable » ou « opus »).
#[tauri::command]
pub fn set_ai_prefs(prefs: AiPrefs) -> Result<OrganizeModel, String> {
    if let Some(m) = prefs.organize_model.as_deref() {
        let m = OrganizeModel::parse(m).ok_or_else(|| format!("Modèle de rangement inconnu : « {m} ». Choisissez Fable ou Opus."))?;
        set_organize_model(m);
    }
    Ok(organize_model())
}

/// Paramètres d'une requête de rangement : effort élevé, sortie structurée, repli serveur « default ».
/// Jamais de `thinking`, de `tool_choice` ni de temperature/top_p/top_k (refusés par Fable 5.2).
#[cfg(test)]
pub fn organize_params<T: JsonSchema>(
    model: OrganizeModel,
    system: &str,
    content: Vec<BetaContentBlockParam>,
    max_tokens: i64,
) -> MessageCreateParams {
    organize_params_effort::<T>(model, system, content, max_tokens, BetaEffortLevel::High)
}

/// Même chose avec un effort choisi : le classement d'un disque par paquets se contente d'un effort
/// moyen (réponses plus courtes et moins chères, la réflexion de Fable comptant dans `max_tokens`).
pub fn organize_params_effort<T: JsonSchema>(
    model: OrganizeModel,
    system: &str,
    content: Vec<BetaContentBlockParam>,
    max_tokens: i64,
    effort: BetaEffortLevel,
) -> MessageCreateParams {
    MessageCreateParams::new(model.id(), [BetaMessageParam::user(content)], max_tokens)
        .system(system)
        .output_config(BetaOutputConfig::new().format(BetaJsonOutputFormat::for_type::<T>()).effort(effort))
        .add_beta(FALLBACK_BETA)
        .fallbacks(BetaFallbacksParam::Default)
}

/// Le compte n'a pas accès au modèle (et non une erreur de la requête elle-même) ?
/// - 404 : modèle introuvable ;
/// - 400 invalid_request_error : rétention des données, ou le modèle cité comme inaccessible
///   (« not available », « does not have access »…). Un 400 qui cite le modèle pour une autre raison
///   (paramètre, taille non pris en charge) n'en est pas un : Opus échouerait de la même façon ;
/// - 403 permission_error : rétention, accès refusé, ou le modèle cité (« … access to claude-fable-5-2 »).
pub fn unavailable(status: u16, error_type: &str, message: &str) -> bool {
    let m = message.to_lowercase();
    let has = |ks: &[&str]| ks.iter().any(|k| m.contains(k));
    let retention = has(&["retention", "rétention", "zero data", "zdr"]);
    let names_model = has(&["fable", "this model", "the model", "model:", "model `", "model '", "model \"", "ce modèle", "le modèle"]);
    let no_access = has(&[
        "access", "accès", "not available", "unavailable", "indisponible", "not found", "introuvable", "not enabled",
        "not permitted", "does not exist", "n'existe pas", "is not allowed to use",
    ]);
    match status {
        404 => true,
        400 => error_type == "invalid_request_error" && (retention || (names_model && no_access)),
        403 => error_type == "permission_error" && (retention || names_model || no_access),
        _ => false,
    }
}

fn call_unavailable(e: &CallError) -> bool {
    let CallError::Api(a) = e else { return false };
    let t = match a.error_type() {
        Some(ErrorType::InvalidRequest) => "invalid_request_error",
        Some(ErrorType::NotFound) => "not_found_error",
        Some(ErrorType::Permission) => "permission_error",
        _ => "",
    };
    unavailable(a.status().as_u16(), t, a.message().unwrap_or(""))
}

/// Envoie une requête de rangement avec le modèle choisi. Si Fable n'est pas accessible sur le
/// compte, refait l'appel avec Opus 5.5 (même requête) et retient l'échec pour la suite.
/// Le refus (stop_reason « refusal ») est à vérifier par l'appelant avec `refused` avant de lire le contenu.
pub async fn send_organize<T: JsonSchema>(
    client: &Client,
    system: &str,
    content: Vec<BetaContentBlockParam>,
    max_tokens: i64,
    timeout: Duration,
) -> Result<BetaMessage, CallError> {
    send_organize_effort::<T>(client, system, content, max_tokens, timeout, BetaEffortLevel::High).await
}

/// `send_organize` avec un effort choisi. Fable n'est noté « indisponible » pour la session que si le
/// nouvel essai avec Opus réussit (sinon l'erreur venait de la requête, pas de l'accès au modèle).
pub async fn send_organize_effort<T: JsonSchema>(
    client: &Client,
    system: &str,
    content: Vec<BetaContentBlockParam>,
    max_tokens: i64,
    timeout: Duration,
    effort: BetaEffortLevel,
) -> Result<BetaMessage, CallError> {
    let mut model = organize_model();
    if model == OrganizeModel::Fable && FABLE_DOWN.load(Ordering::Relaxed) {
        model = OrganizeModel::Opus;
    }
    let params = organize_params_effort::<T>(model, system, content, max_tokens, effort);
    match client.beta().messages().create(params.clone()).timeout(timeout).await {
        Err(e) if model == OrganizeModel::Fable && call_unavailable(&e) => {
            let r = client.beta().messages().create(params.model(OPUS)).timeout(timeout).await;
            if r.is_ok() {
                FABLE_DOWN.store(true, Ordering::Relaxed);
            }
            r
        }
        r => r,
    }
}

/// Claude a refusé de répondre (classificateurs de sécurité) : ne pas lire le contenu.
pub fn refused(m: &BetaMessage) -> bool {
    m.stop_reason == Some(BetaStopReason::Refusal)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(JsonSchema)]
    #[allow(dead_code)]
    struct Answer {
        ok: bool,
    }

    fn json(m: OrganizeModel) -> serde_json::Value {
        serde_json::to_value(organize_params::<Answer>(m, "sys", vec![BetaContentBlockParam::text("bonjour")], 32000)).unwrap()
    }

    #[test]
    fn fable_params_follow_api_rules() {
        let p = json(OrganizeModel::Fable);
        assert_eq!(p["model"], "claude-fable-5-2");
        assert!(p.get("thinking").is_none(), "pas de thinking pour Fable : {p}");
        assert!(p.get("tool_choice").is_none());
        for k in ["temperature", "top_p", "top_k"] {
            assert!(p.get(k).is_none(), "{k} interdit");
        }
        assert_eq!(p["output_config"]["effort"], "high");
        assert_eq!(p["output_config"]["format"]["type"], "json_schema");
        assert_eq!(p["fallbacks"], "default");
        assert_eq!(p["max_tokens"], 32000);
    }

    #[test]
    fn opus_params_high_effort_with_fallbacks() {
        let p = json(OrganizeModel::Opus);
        assert_eq!(p["model"], "claude-opus-5-5");
        assert_eq!(p["output_config"]["effort"], "high");
        assert_eq!(p["fallbacks"], "default");
        assert!(p.get("thinking").is_none());
    }

    #[test]
    fn effort_can_be_lowered() {
        let p = organize_params_effort::<Answer>(OrganizeModel::Fable, "sys", vec![BetaContentBlockParam::text("x")], 1000, BetaEffortLevel::Medium);
        let p = serde_json::to_value(p).unwrap();
        assert_eq!(p["output_config"]["effort"], "medium");
        assert!(p.get("thinking").is_none());
    }

    #[test]
    fn retry_keeps_request_but_changes_model() {
        let p = organize_params::<Answer>(OrganizeModel::Fable, "sys", vec![BetaContentBlockParam::text("x")], 1000);
        let p = serde_json::to_value(p.model(OPUS)).unwrap();
        assert_eq!(p["model"], "claude-opus-5-5");
        assert_eq!(p["fallbacks"], "default");
        assert_eq!(p["output_config"]["effort"], "high");
    }

    #[test]
    fn parse_model_names() {
        assert_eq!(OrganizeModel::parse("fable"), Some(OrganizeModel::Fable));
        assert_eq!(OrganizeModel::parse(" Opus "), Some(OrganizeModel::Opus));
        assert_eq!(OrganizeModel::parse("claude-fable-5-2"), Some(OrganizeModel::Fable));
        assert_eq!(OrganizeModel::parse("claude-opus-5-5"), Some(OrganizeModel::Opus));
        assert_eq!(OrganizeModel::parse("haiku"), None);
    }

    #[test]
    fn account_errors_trigger_opus_retry() {
        assert!(unavailable(404, "not_found_error", "model: claude-fable-5-2"));
        assert!(unavailable(400, "invalid_request_error", "This model requires 30-day data retention"));
        assert!(unavailable(400, "invalid_request_error", "Model not available under zero data retention"));
        assert!(unavailable(403, "permission_error", "Your organization does not have access to this model"));
        assert!(unavailable(403, "permission_error", "Your organization does not have access to claude-fable-5-2"));
        assert!(unavailable(400, "invalid_request_error", "model: claude-fable-5-2 is not available for your organization"));
        // Un 400 qui cite le modèle pour une autre raison : pas de repli (Opus échouerait pareil).
        assert!(!unavailable(400, "invalid_request_error", "max_tokens: 64000 > 32000, which is the maximum allowed number of output tokens for this model"));
        assert!(!unavailable(400, "invalid_request_error", "temperature is not supported for this model"));
        // Autres erreurs : pas de nouvel essai avec Opus.
        assert!(!unavailable(400, "invalid_request_error", "messages: at least one message is required"));
        assert!(!unavailable(429, "rate_limit_error", "model overloaded"));
        assert!(!unavailable(529, "overloaded_error", "Overloaded"));
        assert!(!unavailable(401, "authentication_error", "invalid x-api-key"));
    }

    #[test]
    fn prices_per_model() {
        assert_eq!(price_per_mtok(FABLE), (8.0, 40.0));
        assert_eq!(price_per_mtok(OPUS), (4.0, 20.0));
        assert_eq!(price_per_mtok(HAIKU), (0.10, 0.50));
        assert_eq!(OrganizeModel::Fable.label(), "Fable 5.2");
        assert_eq!(OrganizeModel::Opus.label(), "Opus 5.5");
    }
}

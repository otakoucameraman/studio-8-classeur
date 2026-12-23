//! Retouche IA : appels directs à Google (« Nano Banana ») avec la clé du photographe.
//!
//! La clé ne part que dans l'en-tête de la demande envoyée à Google. Elle n'est jamais écrite à
//! côté des photos, ni dans un message d'erreur, ni dans un journal.

use serde_json::Value;
use std::time::Duration;

type R<T> = Result<T, String>;

const BASE: &str = "https://generativelanguage.googleapis.com/v1beta";

fn http(secs: u64) -> R<reqwest::blocking::Client> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(secs))
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())
}

/// Retire la clé d'un message, où qu'elle se trouve.
fn scrub(msg: &str, key: &str) -> String {
    if key.len() >= 8 {
        msg.replace(key, "***")
    } else {
        msg.to_string()
    }
}

/// Un nom de modèle ne contient que des minuscules, chiffres, points et tirets : rien qui change l'adresse appelée.
fn model_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-')
}

fn net_err(e: reqwest::Error, key: &str) -> String {
    if e.is_timeout() {
        return "Pas de réponse de Google. Vérifiez la connexion Internet.".into();
    }
    if e.is_connect() {
        return "Pas de connexion Internet (ou Google injoignable).".into();
    }
    scrub(&format!("Connexion à Google impossible : {}", e.without_url()), key)
}

/// Refus de Google, dit simplement. `body` : la réponse reçue (JSON `{"error":{"message":…}}` en général).
fn refusal(status: u16, body: &str) -> String {
    let msg = serde_json::from_str::<Value>(body).ok().and_then(|v| v["error"]["message"].as_str().map(String::from)).unwrap_or_default();
    let low = msg.to_lowercase();
    match status {
        400 if low.contains("api key") => "La clé Google n'est pas valide. Recopiez-la depuis Google AI Studio.".into(),
        401 | 403 => "Clé refusée par Google : clé fausse, désactivée, ou paiement non activé sur le compte Google.".into(),
        404 => "Google ne connaît pas ce modèle avec cette clé. Choisissez-en un autre dans la liste.".into(),
        402 | 429 => "Crédit Google épuisé ou limite atteinte. Rechargez le compte Google ou attendez une minute.".into(),
        500..=599 => "Le service de Google est surchargé. Réessayez dans un moment.".into(),
        _ => {
            let m: String = msg.chars().take(200).collect();
            format!("Google a refusé la demande (erreur {status}). {m}").trim().to_string()
        }
    }
}

/// Vérifie la clé sans envoyer de photo et sans rien dépenser : demande à Google la fiche du modèle.
/// Renvoie le nom du modèle tel que Google l'affiche.
pub fn key_test(key: &str, model: &str) -> R<String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("Collez d'abord votre clé Google.".into());
    }
    if !model_ok(model) {
        return Err("Nom de modèle invalide.".into());
    }
    let r = http(30)?.get(format!("{BASE}/models/{model}")).header("x-goog-api-key", key).send().map_err(|e| net_err(e, key))?;
    let st = r.status().as_u16();
    let body = r.text().unwrap_or_default();
    if st == 200 {
        let v: Value = serde_json::from_str(&body).unwrap_or_default();
        return Ok(v["displayName"].as_str().unwrap_or(model).to_string());
    }
    Err(scrub(&refusal(st, &body), key))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn noms_de_modeles() {
        assert!(model_ok("gemini-nano-banana-3"));
        assert!(model_ok("gemini-3.1-flash-image"));
        for bad in ["", "a/b", "a?key=1", "../x", "A", "a b", "a:generateContent"] {
            assert!(!model_ok(bad), "{bad}");
        }
    }

    #[test]
    fn la_cle_ne_sort_jamais_dans_un_message() {
        let key = "AIzaSyD-EXEMPLE-0123456789";
        let body = format!(r#"{{"error":{{"code":418,"message":"bad key {key} given"}}}}"#);
        let m = scrub(&refusal(418, &body), key);
        assert!(!m.contains(key) && m.contains("***"), "{m}");
        assert_eq!(scrub("rien", ""), "rien");
    }

    #[test]
    fn refus_dits_simplement() {
        assert!(refusal(400, r#"{"error":{"message":"API key not valid. Please pass a valid API key."}}"#).contains("n'est pas valide"));
        assert!(refusal(403, "").contains("refusée"));
        assert!(refusal(404, "pas du json").contains("modèle"));
        assert!(refusal(429, "").contains("limite"));
        assert!(refusal(503, "").contains("surchargé"));
        assert!(refusal(400, r#"{"error":{"message":"Invalid value at 'x'"}}"#).contains("Invalid value"));
        assert!(key_test("  ", "gemini-nano-banana-3").is_err());
        assert!(key_test("abc", "a/b").unwrap_err().contains("invalide"));
    }
}

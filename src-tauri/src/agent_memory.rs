//! Mémoire de l'assistant : la conversation, ce qui s'affiche dans l'onglet et le journal des
//! tâches lancées par Claude survivent à la fermeture de l'application.
//!
//! Tout tient dans un seul fichier JSON du dossier de réglages, écrit d'un coup (.tmp puis
//! renommage). Les photos regardées par Claude n'y sont pas gardées (remplacées par une note).

use anthropic::types::beta::messages::BetaMessageParam;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

/// Fichier de mémoire, fixé au démarrage.
pub static FILE: OnceLock<PathBuf> = OnceLock::new();

/// Messages gardés pour l'API (coupés à une frontière sûre).
pub const MAX_MESSAGES: usize = 60;
/// Lignes gardées pour l'affichage.
pub const MAX_ITEMS: usize = 500;
pub const SEPARATOR: &str = "— Reprise après redémarrage —";
const CANCELLED: &str = "Demande d'accord annulée par la fermeture de l'application.";
const INTERRUPTED: &str = "Interrompu par la fermeture de l'application avant la fin. Vérifie ce qui a déjà été fait.";

/// Une ligne de l'onglet Assistant : me, text, tool, error, sep, note.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Item {
    pub kind: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ok: Option<bool>,
    /// Pour une étape (tool) : le résumé du résultat.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub detail: String,
}

/// Une opération lancée par Claude (copie, déplacement, renommage…).
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Task {
    pub id: u64,
    pub tool: String,
    pub summary: String,
    #[serde(default)]
    pub tool_use_id: String,
    pub started: u64,
    /// running, waiting (attend l'accord), done, failed, interrupted, cancelled, resumed, ignored
    pub status: String,
    #[serde(default)]
    pub result: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Memory {
    #[serde(default)]
    pub history: Vec<Value>,
    #[serde(default)]
    pub ui: Vec<Item>,
    #[serde(default)]
    pub tasks: Vec<Task>,
}

/// Ce que l'onglet affiche à l'ouverture.
#[derive(Serialize, Clone, Default)]
pub struct View {
    pub items: Vec<Item>,
    pub interrupted: Vec<Task>,
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

// ---------- fonctions pures (testées) ----------

fn blocks(msg: &Value) -> &[Value] {
    msg.get("content").and_then(|c| c.as_array()).map(|v| v.as_slice()).unwrap_or(&[])
}
fn role(msg: &Value) -> &str {
    msg.get("role").and_then(|r| r.as_str()).unwrap_or("")
}
fn has_block(msg: &Value, kind: &str) -> bool {
    blocks(msg).iter().any(|b| b.get("type").and_then(|t| t.as_str()) == Some(kind))
}
/// Début de tour possible : un message de l'utilisateur sans résultat d'outil.
fn is_turn_start(msg: &Value) -> bool {
    role(msg) == "user" && !has_block(msg, "tool_result")
}

/// Remplace les images (photos regardées) par une note, pour garder un fichier léger.
pub fn strip_images(v: &mut Value) {
    match v {
        Value::Object(map) => {
            if map.get("type").and_then(|t| t.as_str()) == Some("image") {
                *v = json!({ "type": "text", "text": "(photo regardée, non gardée après redémarrage)" });
                return;
            }
            for (_, x) in map.iter_mut() {
                strip_images(x);
            }
        }
        Value::Array(a) => a.iter_mut().for_each(strip_images),
        _ => {}
    }
}

/// Garde au plus `max` messages en coupant toujours avant un message de l'utilisateur sans
/// résultat d'outil : un appel d'outil reste toujours avec son résultat. Si aucun début de tour
/// ne tient dans la limite, on garde depuis le dernier début de tour.
pub fn trim(history: &mut Vec<Value>, max: usize) {
    if history.len() <= max {
        // Même court, l'historique doit commencer par un début de tour.
        if let Some(first) = history.iter().position(is_turn_start) {
            history.drain(..first);
        } else {
            history.clear();
        }
        return;
    }
    let min_start = history.len() - max;
    let start = (min_start..history.len())
        .find(|&i| is_turn_start(&history[i]))
        .or_else(|| (0..min_start).rev().find(|&i| is_turn_start(&history[i])));
    match start {
        Some(s) => {
            history.drain(..s);
        }
        None => history.clear(),
    }
}

fn tool_use_ids(msg: &Value) -> Vec<String> {
    blocks(msg)
        .iter()
        .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("tool_use"))
        .filter_map(|b| b.get("id").and_then(|i| i.as_str()).map(String::from))
        .collect()
}

fn result_id(b: &Value) -> Option<&str> {
    if b.get("type").and_then(|t| t.as_str()) != Some("tool_result") {
        return None;
    }
    b.get("tool_use_id").and_then(|i| i.as_str())
}

/// Résultat de remplacement d'un appel resté sans réponse (d'après le journal).
fn missing_result(id: &str, tasks: &[Task]) -> Value {
    let t = tasks.iter().find(|t| t.tool_use_id == id);
    let (text, err) = match t.map(|t| t.status.as_str()) {
        Some("done") => (t.unwrap().result.clone(), false),
        Some("failed") => (t.unwrap().result.clone(), true),
        Some("cancelled") | Some("waiting") => (CANCELLED.to_string(), true),
        _ => (INTERRUPTED.to_string(), true),
    };
    json!({ "type": "tool_result", "tool_use_id": id, "content": text, "is_error": err })
}

/// Remet l'historique en état d'être renvoyé à l'API après une fermeture en plein travail ou un
/// arrêt : sur TOUT l'historique, chaque appel d'outil reçoit son résultat juste après (d'après
/// le journal), les résultats sans appel sont retirés, et la conversation se termine par un
/// message de Claude.
pub fn repair(history: &mut Vec<Value>, tasks: &[Task]) {
    if history.is_empty() {
        return;
    }
    let old = std::mem::take(history);
    let mut i = 0;
    while i < old.len() {
        let msg = &old[i];
        if role(msg) == "assistant" {
            history.push(msg.clone());
            let ids = tool_use_ids(msg);
            i += 1;
            if ids.is_empty() {
                continue;
            }
            // Le message suivant doit apporter un résultat pour chaque appel.
            let next = old.get(i).filter(|m| role(m) == "user");
            let (found, rest): (Vec<Value>, Vec<Value>) = match next {
                Some(m) if m.get("content").map(|c| c.is_array()).unwrap_or(false) => {
                    blocks(m).iter().cloned().partition(|b| result_id(b).is_some())
                }
                Some(m) => (Vec::new(), vec![json!({ "type": "text", "text": m.get("content").and_then(|c| c.as_str()).unwrap_or("") })]),
                None => (Vec::new(), Vec::new()),
            };
            let mut content: Vec<Value> = ids
                .iter()
                .map(|id| match found.iter().find(|b| result_id(b) == Some(id.as_str())) {
                    Some(b) => b.clone(),
                    None => missing_result(id, tasks),
                })
                .collect();
            let rest: Vec<Value> = rest.into_iter().filter(|b| !(b.get("type").and_then(|t| t.as_str()) == Some("text") && b.get("text").and_then(|t| t.as_str()) == Some(""))).collect();
            content.extend(rest);
            history.push(json!({ "role": "user", "content": content }));
            if next.is_some() {
                i += 1;
            }
            continue;
        }
        // Message de l'utilisateur qui ne suit pas un appel : ses résultats sont orphelins.
        if msg.get("content").map(|c| c.is_array()).unwrap_or(false) && has_block(msg, "tool_result") {
            let kept: Vec<Value> = blocks(msg).iter().filter(|b| result_id(b).is_none()).cloned().collect();
            if !kept.is_empty() {
                history.push(json!({ "role": "user", "content": kept }));
            }
        } else {
            history.push(msg.clone());
        }
        i += 1;
    }
    if history.last().map(|m| role(m) != "assistant").unwrap_or(false) {
        history.push(json!({ "role": "assistant", "content": [{ "type": "text", "text": "(Travail interrompu par la fermeture de l'application.)" }] }));
    }
}

/// Au redémarrage : les tâches restées « en cours » sont interrompues, celles qui attendaient
/// un accord sont annulées. Ajoute les notes et le séparateur à l'affichage.
pub fn on_restart(mem: &mut Memory) {
    let mut notes = Vec::new();
    for t in mem.tasks.iter_mut() {
        match t.status.as_str() {
            "waiting" => {
                t.status = "cancelled".into();
                notes.push(Item { kind: "note".into(), text: format!("Demande d'accord annulée par la fermeture : {}", t.summary), ..Default::default() });
            }
            "running" => t.status = "interrupted".into(),
            _ => {}
        }
    }
    repair(&mut mem.history, &mem.tasks);
    // Une étape affichée sans résultat ne tournera plus.
    for it in mem.ui.iter_mut().filter(|i| i.kind == "tool" && i.ok.is_none()) {
        it.ok = Some(false);
        if it.detail.is_empty() {
            it.detail = "interrompu par la fermeture".into();
        }
    }
    if !mem.ui.is_empty() && mem.ui.last().map(|i| i.kind.as_str()) != Some("sep") {
        mem.ui.extend(notes);
        mem.ui.push(Item { kind: "sep".into(), text: SEPARATOR.into(), ..Default::default() });
    } else {
        mem.ui.extend(notes);
    }
    cap(mem);
}

fn cap(mem: &mut Memory) {
    if mem.ui.len() > MAX_ITEMS {
        let n = mem.ui.len() - MAX_ITEMS;
        mem.ui.drain(..n);
    }
    // Journal : les 50 dernières tâches suffisent.
    if mem.tasks.len() > 50 {
        let n = mem.tasks.len() - 50;
        mem.tasks.drain(..n);
    }
}

/// Prépare l'historique pour le disque : sans images, coupé proprement.
pub fn for_disk(history: &[BetaMessageParam]) -> Vec<Value> {
    let mut v: Vec<Value> = history.iter().filter_map(|m| serde_json::to_value(m).ok()).collect();
    v.iter_mut().for_each(strip_images);
    trim(&mut v, MAX_MESSAGES);
    v
}

pub fn from_disk(history: &[Value]) -> Vec<BetaMessageParam> {
    history.iter().filter_map(|m| serde_json::from_value(m.clone()).ok()).collect()
}

pub fn write_file(path: &Path, mem: &Memory) -> Result<(), String> {
    if let Some(d) = path.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    let tmp = path.with_extension("tmp");
    let bytes = serde_json::to_vec(mem).map_err(|e| e.to_string())?;
    {
        use std::io::Write;
        let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        f.write_all(&bytes).map_err(|e| e.to_string())?;
        // Sur le disque avant le renommage : une coupure de courant ne laisse pas un fichier vide.
        let _ = f.sync_all();
    }
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

pub fn read_file(path: &Path) -> Memory {
    std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

// ---------- état de l'application ----------

/// Affichage et journal (l'historique, lui, vit dans agent.rs).
fn state() -> &'static Mutex<Memory> {
    static S: OnceLock<Mutex<Memory>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(Memory::default()))
}
/// Historique relu au démarrage, repris par agent.rs à la première utilisation.
static LOADED: Mutex<Option<Vec<BetaMessageParam>>> = Mutex::new(None);
static NEXT_TASK: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// Relit la mémoire au démarrage et la répare si l'application a été fermée en plein travail.
pub fn init(path: PathBuf) {
    let _ = FILE.set(path.clone());
    let mut mem = read_file(&path);
    on_restart(&mut mem);
    let max = mem.tasks.iter().map(|t| t.id).max().unwrap_or(0);
    NEXT_TASK.store(max + 1, std::sync::atomic::Ordering::Relaxed);
    *LOADED.lock().unwrap() = Some(from_disk(&mem.history));
    let has = !mem.history.is_empty() || !mem.ui.is_empty() || !mem.tasks.is_empty();
    *state().lock().unwrap() = Memory { history: Vec::new(), ..mem.clone() };
    if has {
        let _ = write_file(&path, &mem);
    }
}

pub fn take_loaded() -> Vec<BetaMessageParam> {
    LOADED.lock().unwrap().take().unwrap_or_default()
}

/// Une seule écriture à la fois : deux fils qui écrivent ensemble mélangeraient le fichier.
static WRITE: Mutex<()> = Mutex::new(());

/// Écrit tout (appelé après chaque étape de Claude). L'historique est copié sous le verrou
/// d'écriture : une copie plus ancienne ne peut pas écraser une plus récente.
pub fn save(history: &Mutex<Vec<BetaMessageParam>>) {
    let Some(path) = FILE.get() else { return };
    let _w = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let h = history.lock().unwrap().clone();
    let mut mem = state().lock().unwrap().clone();
    mem.history = for_disk(&h);
    let _ = write_file(path, &mem);
}

pub fn clear() {
    let _w = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    *state().lock().unwrap() = Memory::default();
    if let Some(p) = FILE.get() {
        let _ = std::fs::remove_file(p);
    }
}

pub fn view() -> View {
    let s = state().lock().unwrap();
    View { items: s.ui.clone(), interrupted: s.tasks.iter().filter(|t| t.status == "interrupted").cloned().collect() }
}

/// Note ce qui s'affiche (texte de Claude, étapes, erreurs, messages d'Elvis).
pub fn record(kind: &str, text: &str, ok: Option<bool>) {
    let mut s = state().lock().unwrap();
    if kind == "result" {
        if let Some(step) = s.ui.iter_mut().rev().find(|i| i.kind == "tool") {
            step.ok = ok;
            step.detail = text.to_string();
        }
        return;
    }
    s.ui.push(Item { kind: kind.into(), text: text.into(), ok, detail: String::new() });
    cap(&mut s);
}

pub fn task_start(tool: &str, summary: &str, tool_use_id: &str) -> u64 {
    let id = NEXT_TASK.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut s = state().lock().unwrap();
    s.tasks.push(Task { id, tool: tool.into(), summary: summary.into(), tool_use_id: tool_use_id.into(), started: now(), status: "running".into(), result: String::new() });
    cap(&mut s);
    id
}

pub fn task_set(id: u64, status: &str, result: Option<&str>) {
    let mut s = state().lock().unwrap();
    if let Some(t) = s.tasks.iter_mut().find(|t| t.id == id) {
        t.status = status.into();
        if let Some(r) = result {
            t.result = r.into();
        }
    }
}

/// La tâche en cours attend (ou n'attend plus) l'accord d'Elvis.
pub fn set_waiting(on: bool) {
    let mut s = state().lock().unwrap();
    let (from, to) = if on { ("running", "waiting") } else { ("waiting", "running") };
    if let Some(t) = s.tasks.iter_mut().rev().find(|t| t.status == from) {
        t.status = to.into();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anthropic::types::beta::messages::*;

    fn user(t: &str) -> Value { json!({ "role": "user", "content": t }) }
    fn call(id: &str) -> Value { json!({ "role": "assistant", "content": [{ "type": "tool_use", "id": id, "name": "copy_files", "input": {} }] }) }
    fn result(id: &str) -> Value { json!({ "role": "user", "content": [{ "type": "tool_result", "tool_use_id": id, "content": "ok" }] }) }
    fn said(t: &str) -> Value { json!({ "role": "assistant", "content": [{ "type": "text", "text": t }] }) }

    #[test]
    fn aller_retour_fichier() {
        let dir = std::env::temp_dir().join(format!("planche-mem-{}", std::process::id()));
        let path = dir.join("assistant-memoire.json");
        let hist = vec![BetaMessageParam::user("Copie les vidéos"), BetaMessageParam::assistant("C'est fait.")];
        let mem = Memory {
            history: for_disk(&hist),
            ui: vec![Item { kind: "me".into(), text: "Copie les vidéos".into(), ..Default::default() }],
            tasks: vec![Task { id: 1, tool: "copy_files".into(), summary: "Copie 3 élément(s)".into(), status: "done".into(), ..Default::default() }],
        };
        write_file(&path, &mem).unwrap();
        assert!(!path.with_extension("tmp").exists());
        let back = read_file(&path);
        assert_eq!(from_disk(&back.history), hist);
        assert_eq!(back.ui, mem.ui);
        assert_eq!(back.tasks, mem.tasks);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn fichier_absent_ou_abime() {
        assert!(read_file(Path::new("/nexiste/pas.json")).history.is_empty());
        let p = std::env::temp_dir().join(format!("planche-mem-bad-{}.json", std::process::id()));
        std::fs::write(&p, "{pas du json").unwrap();
        assert!(read_file(&p).ui.is_empty());
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn images_remplacees() {
        let r = BetaToolResultBlockParam::new("t1").content(BetaToolResultBlockParamContent::Blocks(vec![
            "Photo 1".to_string().into(),
            BetaImageBlockParam::from_bytes(vec![1, 2, 3], BetaBase64ImageSourceMediaType::Jpeg).into(),
        ]));
        let hist = vec![BetaMessageParam::user("Regarde"), BetaMessageParam::user(vec![r])];
        let s = serde_json::to_string(&for_disk(&hist)).unwrap();
        assert!(!s.contains("\"image\""), "{s}");
        assert!(s.contains("photo regardée"));
        assert_eq!(from_disk(&for_disk(&hist)).len(), 2);
    }

    #[test]
    fn coupe_jamais_entre_appel_et_resultat() {
        // 1 tour simple puis un long tour : user, (call, result) x 10, said
        let mut h = vec![user("a"), said("ok")];
        h.push(user("b"));
        for i in 0..10 {
            h.push(call(&format!("c{i}")));
            h.push(result(&format!("c{i}")));
        }
        h.push(said("fini"));
        h.push(user("c"));
        h.push(said("ok"));
        let total = h.len();
        let mut t = h.clone();
        trim(&mut t, 5);
        // Le dernier début de tour tient dans 5 messages.
        assert_eq!(t, vec![user("c"), said("ok")]);
        // Limite au milieu du long tour : on coupe avant le tour suivant, jamais dedans.
        let mut t = h.clone();
        trim(&mut t, total - 3);
        assert_eq!(t[0], user("c"));
        // Aucun début de tour dans la limite : on garde le long tour entier.
        let mut t = h[..total - 2].to_vec();
        trim(&mut t, 5);
        assert_eq!(t[0], user("b"));
        assert_eq!(t.len(), total - 4);
        for (i, m) in t.iter().enumerate() {
            for id in tool_use_ids(m) {
                assert!(t.get(i + 1).map(|n| serde_json::to_string(n).unwrap().contains(&id)).unwrap_or(false));
            }
        }
        // Commence par un résultat orphelin : il est retiré.
        let mut t = vec![result("x"), said("?"), user("d"), said("ok")];
        trim(&mut t, 60);
        assert_eq!(t[0], user("d"));
    }

    #[test]
    fn tache_interrompue_et_accord_annule() {
        let mut mem = Memory {
            history: vec![user("copie et déplace"), json!({ "role": "assistant", "content": [
                { "type": "tool_use", "id": "a", "name": "copy_files", "input": {} },
                { "type": "tool_use", "id": "b", "name": "move_files", "input": {} },
                { "type": "tool_use", "id": "c", "name": "list_folder", "input": {} }
            ] })],
            ui: vec![Item { kind: "tool".into(), text: "Copie 3 élément(s)".into(), ..Default::default() }],
            tasks: vec![
                Task { id: 1, tool: "copy_files".into(), summary: "Copie 3".into(), tool_use_id: "a".into(), status: "running".into(), ..Default::default() },
                Task { id: 2, tool: "move_files".into(), summary: "Déplace 2".into(), tool_use_id: "b".into(), status: "waiting".into(), ..Default::default() },
                Task { id: 3, tool: "copy_files".into(), summary: "Ancienne".into(), status: "done".into(), ..Default::default() },
            ],
        };
        on_restart(&mut mem);
        assert_eq!(mem.tasks[0].status, "interrupted");
        assert_eq!(mem.tasks[1].status, "cancelled");
        assert_eq!(mem.tasks[2].status, "done");
        // Chaque appel a son résultat, et Claude a le dernier mot.
        let res = &mem.history[2];
        assert_eq!(role(res), "user");
        let s = serde_json::to_string(res).unwrap();
        assert!(s.contains("\"tool_use_id\":\"a\"") && s.contains("\"tool_use_id\":\"b\"") && s.contains("\"tool_use_id\":\"c\""));
        assert!(s.contains("annulée"));
        assert_eq!(role(mem.history.last().unwrap()), "assistant");
        assert!(from_disk(&mem.history).len() == 4);
        // Affichage : étape marquée, note d'accord annulé, séparateur.
        assert_eq!(mem.ui[0].ok, Some(false));
        assert!(mem.ui.iter().any(|i| i.kind == "note" && i.text.contains("Déplace 2")));
        assert_eq!(mem.ui.last().unwrap().text, SEPARATOR);
        // Deuxième redémarrage : pas de second séparateur ni de réparation en double.
        let n = (mem.ui.len(), mem.history.len());
        on_restart(&mut mem);
        assert_eq!((mem.ui.len(), mem.history.len()), n);
    }

    #[test]
    fn appel_sans_resultat_au_milieu() {
        // Arrêt après des résultats d'outils puis nouveau message : l'appel est resté orphelin.
        let mut h = vec![user("copie"), call("a"), user("et maintenant ?"), said("?"), result("zz"), user("encore")];
        repair(&mut h, &[]);
        assert_eq!(role(&h[1]), "assistant");
        let s = serde_json::to_string(&h[2]).unwrap();
        assert!(s.contains("\"tool_use_id\":\"a\"") && s.contains("et maintenant"), "{s}");
        assert_eq!(blocks(&h[2])[0]["type"], "tool_result");
        // Le résultat sans appel a disparu, et Claude a le dernier mot.
        assert!(!serde_json::to_string(&h).unwrap().contains("zz"));
        assert_eq!(role(h.last().unwrap()), "assistant");
        let n = h.clone();
        repair(&mut h, &[]);
        assert_eq!(h, n);
        // Un historique sain ne bouge pas.
        let mut ok = vec![user("a"), call("b"), result("b"), said("fini")];
        let before = ok.clone();
        repair(&mut ok, &[]);
        assert_eq!(ok, before);
    }

    #[test]
    fn rien_a_reparer() {
        let mut mem = Memory { history: vec![user("a"), said("b")], ..Default::default() };
        on_restart(&mut mem);
        assert_eq!(mem.history.len(), 2);
        assert!(mem.ui.is_empty());
        // Fermé pendant la requête : Claude reçoit une réponse de clôture.
        let mut h = vec![user("a")];
        repair(&mut h, &[]);
        assert_eq!(role(&h[1]), "assistant");
    }
}

//! Assistant Claude avec des outils : trier, vérifier, ranger, faire le point.
//!
//! Claude enchaîne les étapes seul. Tout ce qui déplace, renomme, note ou supprime
//! attend l'accord du photographe (fenêtre de confirmation dans l'application).
//! Copier ne demande rien : la copie n'écrase jamais (« nom (2) »).

use crate::{agent_memory, files, fsops, projects, render, scan, xmp};
use anthropic::types::beta::messages::{
    BetaBase64ImageSourceMediaType, BetaContentBlock, BetaEffortLevel, BetaFallbacksParam, BetaImageBlockParam,
    BetaMessageParam, BetaOutputConfig, BetaStopReason, BetaTool, BetaToolResultBlockParam,
    BetaToolResultBlockParamContent, BetaToolUseBlock, MessageCreateParams,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const MODEL: &str = "claude-opus-5-5";
const MAX_TURNS: usize = 40;
/// Outils qui changent les disques : notés dans le journal des tâches.
const MUTATING: [&str; 6] = ["copy_files", "move_files", "rename", "set_rating", "trash", "create_folder"];

const SYSTEM: &str = "Tu es l'assistant intégré à « Sixtine Studio 8 », le logiciel de tri et de rangement \
d'Elvis, photographe et vidéaste à Abidjan (Sixtine Studio 8). Tu agis directement sur ses disques avec les outils fournis.

Son rangement, à la racine du disque :
- CLIENTS, MODELES, MARIAGES, EVENEMENTS : dans chacun, un dossier par personne (ou par mariage), par ordre alphabétique, sans année ni mois. \
Dans le dossier de la personne, PHOTOS et VIDEOS : CLIENTS/Awa/PHOTOS/Shooting 1, CLIENTS/Awa/VIDEOS/Tournage 1. Un mariage a ses photos et ses vidéos dans le même dossier.
- Un shooting contient RAW, SELECTION (à ouvrir dans Capture One), TIF et JPEG (les retouches) ; un tournage, RUSHES, MONTAGE et EXPORTS.
- Pour gagner de la place, le photographe supprime les RAW et garde les TIF. Les JPEG retouchés, les TIF et les EXPORTS ne se suppriment jamais.
- Un dossier dont le nom contient « pas concerné » : n'y touche jamais (ni déplacer, ni renommer, ni supprimer).
- L'ancien rangement (PHOTOS/CLIENTS/2026/Décembre/« Awa - 12 décembre », PHOTOS RETOUCHEES, VIDEOS EXPORTEES) et ses anciens dossiers (Photo retouchée, Wedding, Projet perso, Client…) peuvent encore exister. « Projet perso » est bien du perso. \
Mariages et événements : ne devine pas de qui il s'agit, demande, ou conseille « C'est pour un client… » sur le dossier.
Chaque dossier principal a sa couleur et son icône ; les sous-dossiers en héritent. Range en respectant cette organisation.

Tes rôles :
- Trier : regrouper par shooting, repérer doublons et photos ratées (floues, yeux fermés…), proposer des étoiles.
- Retrouver les photos d'une personne ou d'un décor (outil people_and_places). Les noms viennent d'Elvis, dans Trier → Personnes : \
ne devine jamais toi-même qui est sur une photo.
- Vérifier : comparer les photos retouchées et la sélection du client (outil check_delivery) et signaler manquantes, en trop, doublons.
- Ranger : créer des dossiers, copier, déplacer. Pour réorganiser tout un dossier (arborescence, noms, codes couleur), \
conseille aussi le bouton « ✨ Ranger avec Claude » de la Bibliothèque (ou clic droit sur un dossier) : il montre un plan complet à cocher avant d'agir.
- Faire le point : livré / reste à faire par shooting (outil list_projects). Les shootings perso avec des modèles \
sont des projets comme les autres : ils ont un délai (14 jours par défaut) et le champ client y contient le nom du modèle.

Règles :
- Quand on te demande de COPIER, copie seulement : ne déplace et ne supprime jamais rien dans ce cas.
- Rien n'est jamais écrasé : si un nom existe déjà, le second est renommé « nom (2) » automatiquement.
- Avant de proposer de supprimer un dossier de projet, vérifie qu'il n'y reste ni retouche ni export (04_LIVRAISON, 03_EXPORT, Retouches…).
- Déplacer, renommer, noter et supprimer demandent l'accord d'Elvis : l'outil le lui demande. S'il refuse, n'insiste pas, propose autre chose.
- Le choix artistique des meilleures photos reste à Elvis : tu proposes, il décide.
- Explore d'abord (list_folder, folder_tree, find_files) pour connaître les vrais chemins ; n'invente jamais un chemin.
- Termine toujours par un compte rendu court : ce qui a été fait, nombre de fichiers, taille, erreurs éventuelles.
Réponds en français, simplement, sans jargon technique.";

// ---------- état partagé : conversation, arrêt, confirmations ----------

fn history() -> &'static Mutex<Vec<BetaMessageParam>> {
    static H: OnceLock<Mutex<Vec<BetaMessageParam>>> = OnceLock::new();
    // Reprend la conversation d'avant la fermeture de l'application.
    H.get_or_init(|| Mutex::new(agent_memory::take_loaded()))
}

/// Garde la conversation, l'affichage et le journal des tâches sur le disque.
fn persist() {
    agent_memory::save(history());
}
static STOP: AtomicBool = AtomicBool::new(false);
/// Change à chaque « Nouvelle conversation » : un travail lancé avant ne touche plus à rien.
static GEN: AtomicU64 = AtomicU64::new(0);

/// Ajoute un message, sauf si la conversation a été effacée depuis le début du travail.
fn push_if_current(gen: u64, msg: BetaMessageParam) -> Result<(), String> {
    let mut h = history().lock().unwrap();
    if GEN.load(Ordering::SeqCst) != gen {
        return Err("Arrêté.".into());
    }
    h.push(msg);
    Ok(())
}
static RUNNING: AtomicBool = AtomicBool::new(false);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
fn pending() -> &'static Mutex<HashMap<u64, mpsc::Sender<bool>>> {
    static P: OnceLock<Mutex<HashMap<u64, mpsc::Sender<bool>>>> = OnceLock::new();
    P.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Serialize, Clone, Default)]
pub struct AgentEvent {
    /// text, tool, result, done, error
    pub kind: &'static str,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ok: Option<bool>,
}

#[derive(Serialize, Clone)]
struct ConfirmReq {
    id: u64,
    title: String,
    detail: String,
    items: Vec<String>,
}

fn emit(app: &AppHandle, kind: &'static str, text: impl Into<String>, ok: Option<bool>) {
    let text = text.into();
    if kind != "done" {
        agent_memory::record(kind, &text, ok);
    }
    let _ = app.emit("agent-event", AgentEvent { kind, text, ok });
}

/// Demande l'accord du photographe et attend sa réponse (10 minutes au plus).
fn confirm(app: &AppHandle, title: String, detail: String, items: &[String]) -> bool {
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel();
    pending().lock().unwrap().insert(id, tx);
    // Si l'application se ferme pendant l'attente, la demande sera notée « annulée ».
    agent_memory::set_waiting(true);
    persist();
    let shown: Vec<String> = items.iter().take(40).cloned().collect();
    let _ = app.emit("agent-confirm", ConfirmReq { id, title, detail, items: shown });
    let mut ok = false;
    for _ in 0..600 {
        match rx.recv_timeout(Duration::from_secs(1)) {
            Ok(v) => { ok = v; break; }
            Err(mpsc::RecvTimeoutError::Timeout) if STOP.load(Ordering::Relaxed) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(_) => break,
        }
    }
    pending().lock().unwrap().remove(&id);
    agent_memory::set_waiting(false);
    if ok {
        // Accord donné : le fichier dit « en cours » avant de toucher aux disques, pour qu'une
        // fermeture pendant l'opération la montre comme interrompue, pas comme jamais faite.
        persist();
    }
    ok
}

pub fn answer(id: u64, ok: bool) {
    if let Some(tx) = pending().lock().unwrap().remove(&id) {
        let _ = tx.send(ok);
    }
}

thread_local! {
    static AT_WORK: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Ce fil exécute un outil de Claude : « Arrêter » coupe ses copies à lui, jamais celles du photographe.
pub(crate) fn at_work_here() -> bool {
    AT_WORK.get()
}

/// Le fil est réutilisé ensuite pour autre chose : la marque part avec l'outil, même s'il plante.
struct AtWork;
impl AtWork {
    fn start() -> AtWork {
        AT_WORK.set(true);
        AtWork
    }
}
impl Drop for AtWork {
    fn drop(&mut self) {
        AT_WORK.set(false);
    }
}

pub fn stop() {
    STOP.store(true, Ordering::Relaxed);
    fsops::CANCEL.store(true, Ordering::Relaxed);
    for (_, tx) in pending().lock().unwrap().drain() {
        let _ = tx.send(false);
    }
}

/// Tâche interrompue reprise ou ignorée : elle ne sera plus proposée.
pub fn task_status(id: u64, status: &str) {
    if matches!(status, "resumed" | "ignored") {
        agent_memory::task_set(id, status, None);
        persist();
    }
}

pub fn reset() {
    stop();
    {
        let mut h = history().lock().unwrap();
        GEN.fetch_add(1, Ordering::SeqCst);
        h.clear();
    }
    agent_memory::clear();
}

// ---------- outils ----------

#[derive(Deserialize, JsonSchema)]
struct ListFolder {
    /// Chemin complet du dossier.
    path: String,
    /// Inclure les sous-dossiers.
    #[serde(default)]
    recursive: bool,
    /// « all », « photo » ou « video ».
    #[serde(default)]
    kind: Option<String>,
    /// Nombre maximum de fichiers listés (300 par défaut).
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Deserialize, JsonSchema)]
struct FolderTree {
    /// Chemin complet du dossier de départ.
    path: String,
    /// Profondeur (2 par défaut, 4 au plus).
    #[serde(default)]
    depth: Option<usize>,
}

#[derive(Deserialize, JsonSchema)]
struct PeopleAndPlaces {
    /// Chemin complet du dossier.
    path: String,
    /// Avec les sous-dossiers.
    #[serde(default)]
    recursive: bool,
    /// Seulement les photos de cette personne (nom donné par le photographe).
    #[serde(default)]
    person: Option<String>,
    /// Seulement les photos prises dans ce décor.
    #[serde(default)]
    place: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct FindFiles {
    /// Dossiers où chercher (sous-dossiers compris).
    paths: Vec<String>,
    /// « all », « photo », « video » ou « raw ».
    #[serde(default)]
    kind: Option<String>,
    /// Nombre maximum de chemins renvoyés (500 par défaut).
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Deserialize, JsonSchema)]
struct CreateFolder {
    /// Dossier parent (chemin complet).
    parent: String,
    /// Nom du nouveau dossier.
    name: String,
}

#[derive(Deserialize, JsonSchema)]
struct Transfer {
    /// Fichiers ou dossiers (chemins complets).
    items: Vec<String>,
    /// Dossier de destination (chemin complet, doit exister).
    dest: String,
}

#[derive(Deserialize, JsonSchema)]
struct Rename {
    /// Chemin complet du fichier ou du dossier.
    path: String,
    /// Nouveau nom (sans chemin).
    new_name: String,
}

#[derive(Deserialize, JsonSchema)]
struct SetRating {
    /// Photos à noter (chemins complets).
    paths: Vec<String>,
    /// 0 à 5 étoiles, ou -1 pour rejeter. Absent : ne change pas.
    #[serde(default)]
    rating: Option<i8>,
    /// Couleur : red, yellow, green, blue, purple ; chaîne vide pour l'enlever. Absent : ne change pas.
    #[serde(default)]
    label: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct CheckDelivery {
    /// Dossier du projet (shooting).
    project: String,
    /// Dossier de la sélection du client, s'il n'est pas trouvé tout seul.
    #[serde(default)]
    selection: Option<String>,
    /// Dossier des photos retouchées, s'il n'est pas trouvé tout seul.
    #[serde(default)]
    delivery: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct Paths {
    /// Chemins complets.
    paths: Vec<String>,
}

#[derive(Deserialize, JsonSchema)]
struct NoInput {}

fn tools() -> Vec<BetaTool> {
    vec![
        BetaTool::for_type::<ListFolder>("list_folder").description("Liste les photos et vidéos d'un dossier avec leurs étoiles (-1 = rejetée) et couleurs, taille et date."),
        BetaTool::for_type::<FolderTree>("folder_tree").description("Arborescence des sous-dossiers avec le nombre de photos et de vidéos de chacun."),
        BetaTool::for_type::<FindFiles>("find_files").description("Cherche les fichiers d'un type dans des dossiers et tous leurs sous-dossiers. Renvoie les chemins et la taille totale."),
        BetaTool::for_type::<CreateFolder>("create_folder").description("Crée un dossier (si le nom existe, « nom (2) »). Renvoie le chemin créé."),
        BetaTool::for_type::<Transfer>("copy_files").description("Copie des fichiers ou dossiers (avec leurs XMP) dans un dossier. N'écrase jamais : un nom déjà pris devient « nom (2) ». Ne demande pas d'accord."),
        BetaTool::for_type::<Transfer>("move_files").description("Déplace des fichiers ou dossiers (avec leurs XMP). Demande l'accord du photographe. N'écrase jamais."),
        BetaTool::for_type::<Rename>("rename").description("Renomme un fichier (et son XMP) ou un dossier. Demande l'accord du photographe."),
        BetaTool::for_type::<SetRating>("set_rating").description("Donne des étoiles et/ou une couleur à des photos (fichier XMP, lu par Capture One et Lightroom). Demande l'accord du photographe."),
        BetaTool::for_type::<CheckDelivery>("check_delivery").description("Compare les photos retouchées d'un projet (dossier à part, ou ancienne livraison) avec la sélection du client : photos choisies non livrées, livrées hors sélection, doublons. Comparaison par nom de fichier sans extension."),
        BetaTool::for_type::<NoInput>("list_projects").description("Tous les shootings suivis (clients, mariages, événements et shootings perso avec un modèle) : client ou modèle, type, statut, date, délai, photos à livrer, personne qui retouche, chemin."),
        BetaTool::for_type::<Paths>("find_duplicates").description("Cherche les fichiers identiques (même contenu) parmi des fichiers ou dossiers (sous-dossiers compris)."),
        BetaTool::for_type::<Paths>("look_at_photos").description("Montre jusqu'à 12 photos en petit pour juger netteté, yeux fermés, cadrage, doublons visuels."),
        BetaTool::for_type::<PeopleAndPlaces>("people_and_places").description("Qui est sur les photos d'un dossier et dans quel décor (reconnaissance faite sur l'ordinateur). Sans person ni place : la liste des personnes et des décors avec leur nombre de photos. Avec : les chemins des photos correspondantes."),
        BetaTool::for_type::<Paths>("trash").description("Met des fichiers ou dossiers à la corbeille (récupérables). Demande toujours l'accord du photographe."),
    ]
}

fn size(b: u64) -> String {
    let g = b as f64 / 1e9;
    if g >= 1.0 { format!("{g:.1} Go") } else { format!("{:.0} Mo", b as f64 / 1e6) }
}

/// Ce que la mise à la corbeille emporterait : retouches et vidéos finales restées dedans, ou le
/// dossier des retouches lui-même. Un dossier qu'on n'a pas pu vérifier le dit aussi.
fn trash_warning(paths: &[String]) -> String {
    let (mut left, mut unsure, mut kept) = (0, Vec::new(), Vec::new());
    for p in paths {
        let q = Path::new(p);
        if let Some(e) = crate::clients::exports_places(q).into_iter().find(|e| q.starts_with(e) || e.starts_with(q)) {
            if e.exists() {
                kept.push(e.file_name().unwrap_or_default().to_string_lossy().into_owned());
            }
        }
        if q.is_dir() {
            match crate::clients::exports_inside(p) {
                Ok(r) => left += r.files,
                Err(e) => unsure.push(e),
            }
        }
    }
    let mut out = Vec::new();
    if !kept.is_empty() {
        kept.dedup();
        out.push(format!("Attention : cela comprend vos photos retouchées ou vos vidéos finales ({}), pas seulement des photos brutes.", kept.join(", ")));
    }
    if left > 0 {
        out.push(format!("Attention : {left} photo(s) retouchée(s) ou vidéo(s) finale(s) sont encore dedans. Mieux vaut refuser, puis supprimer le dossier depuis la Bibliothèque : elle propose de mettre d'abord les retouches à l'abri."));
    }
    if !unsure.is_empty() {
        out.push(format!("Attention : je n'ai pas pu vérifier s'il reste des photos retouchées dedans ({}).", unsure.join(", ")));
    }
    out.push("Ils resteront récupérables dans la corbeille.".into());
    out.join(" ")
}

fn report(r: &fsops::OpReport, verb: &str) -> String {
    let mut s = format!("{} élément(s) {verb} vers {} ({}).", r.done, r.dest, size(r.bytes));
    if !r.renamed.is_empty() {
        s += &format!("\nRenommés pour ne rien écraser ({}) : ", r.renamed.len());
        s += &r.renamed.iter().take(30).map(|(a, b)| format!("{a} → {b}")).collect::<Vec<_>>().join(", ");
    }
    if !r.failed.is_empty() {
        s += &format!("\nÉchecs ({}) : ", r.failed.len());
        s += &r.failed.iter().take(30).map(|(a, b)| format!("{a} : {b}")).collect::<Vec<_>>().join(" ; ");
    }
    s
}

fn tree(path: &Path, depth: usize, indent: usize, out: &mut Vec<String>) {
    if out.len() > 300 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(path) else { return };
    let mut dirs: Vec<_> = rd.flatten().filter(|e| e.path().is_dir() && !e.file_name().to_string_lossy().starts_with('.')).collect();
    dirs.sort_by_key(|e| e.file_name());
    for d in dirs {
        let st = fsops::dir_stats(&d.path().to_string_lossy());
        out.push(format!("{}{} — {} photos, {} vidéos, {}", "  ".repeat(indent), d.file_name().to_string_lossy(), st.photos, st.videos, size(st.bytes)));
        if depth > 1 {
            tree(&d.path(), depth - 1, indent + 1, out);
        }
    }
}

/// Doublons : même taille, puis même début et même fin de fichier.
fn duplicates(paths: &[String]) -> Vec<Vec<String>> {
    use std::hash::{Hash, Hasher};
    use std::io::{Read, Seek, SeekFrom};
    let files = fsops::collect(paths, Some("all"), 50_000);
    let mut by_size: HashMap<u64, Vec<std::path::PathBuf>> = HashMap::new();
    for f in files {
        if let Ok(m) = f.metadata() {
            if m.len() > 0 {
                by_size.entry(m.len()).or_default().push(f);
            }
        }
    }
    let mut groups = Vec::new();
    for (len, list) in by_size.into_iter().filter(|(_, l)| l.len() > 1) {
        let mut by_hash: HashMap<u64, Vec<String>> = HashMap::new();
        for p in list {
            let Ok(mut f) = std::fs::File::open(&p) else { continue };
            let mut buf = vec![0u8; 262_144.min(len as usize)];
            let mut h = std::collections::hash_map::DefaultHasher::new();
            if f.read_exact(&mut buf).is_err() { continue; }
            buf.hash(&mut h);
            if len as usize > buf.len() && f.seek(SeekFrom::End(-(buf.len() as i64))).is_ok() && f.read_exact(&mut buf).is_ok() {
                buf.hash(&mut h);
            }
            by_hash.entry(h.finish()).or_default().push(p.to_string_lossy().into_owned());
        }
        groups.extend(by_hash.into_values().filter(|g| g.len() > 1));
    }
    groups.sort();
    groups
}

fn names(items: &[String]) -> Vec<String> {
    items.iter().map(|p| Path::new(p).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| p.clone())).collect()
}

/// Exécute un appel d'outil (dans un fil à part : accès disque et attente de confirmation).
fn run_tool(app: &AppHandle, call: &BetaToolUseBlock) -> BetaToolResultBlockParam {
    macro_rules! input {
        ($t:ty) => {
            match call.parse_input::<$t>() {
                Ok(v) => v,
                Err(e) => return call.error_result(format!("Paramètres invalides : {e}")),
            }
        };
    }
    // Rien ne s'écrit sur un disque pendant son rangement (demandé après l'accord du photographe).
    use crate::diskorg::use_guard as free;
    let declined = |what: &str| call.error_result(format!("Elvis a refusé : {what}. Ne recommence pas sans lui demander."));
    let res: Result<String, String> = match call.name.as_str() {
        "list_folder" => {
            let a = input!(ListFolder);
            scan::list(&a.path, a.recursive).map(|list| {
                let kind = a.kind.as_deref().unwrap_or("all");
                let list: Vec<_> = list.into_iter().filter(|e| match kind {
                    "video" => e.kind == "video",
                    "photo" => e.kind != "video",
                    _ => true,
                }).collect();
                let total: u64 = list.iter().map(|e| e.size).sum();
                let limit = a.limit.unwrap_or(300).min(2000);
                let mut out = vec![format!("{} fichier(s), {} au total.", list.len(), size(total))];
                for e in list.iter().take(limit) {
                    out.push(format!("{} | {} | {} | {} | {}", e.path, e.kind, size(e.size),
                        if e.rating < 0 { "rejetée".into() } else { format!("{}★", e.rating) },
                        e.label.clone().unwrap_or_default()));
                }
                if list.len() > limit { out.push(format!("… {} autres non listés", list.len() - limit)); }
                out.join("\n")
            })
        }
        "folder_tree" => {
            let a = input!(FolderTree);
            let mut out = Vec::new();
            tree(Path::new(&a.path), a.depth.unwrap_or(2).clamp(1, 4), 0, &mut out);
            if out.is_empty() { Ok("Aucun sous-dossier.".into()) } else { Ok(out.join("\n")) }
        }
        "people_and_places" => {
            let a = input!(PeopleAndPlaces);
            scan::list(&a.path, a.recursive).and_then(|l| crate::people::analyze(app, l.into_iter().map(|e| e.path).collect())).map(|r| {
                let title = |c: &crate::people::Card, k: &str| c.name.clone().unwrap_or(format!("{k} sans nom {}", c.id));
                if a.person.is_none() && a.place.is_none() {
                    let show = |l: &[crate::people::Card], k: &str| l.iter().take(60).map(|c| format!("- {} : {} photo(s)", title(c, k), c.count)).collect::<Vec<_>>().join("\n");
                    return format!("Personnes :\n{}\nDécors :\n{}", show(&r.persons, "Personne"), show(&r.places, "Décor"));
                }
                let ids = |l: &[crate::people::Card], k: &str, n: &Option<String>| n.as_ref().map(|n| l.iter().filter(|c| title(c, k).to_lowercase() == n.trim().to_lowercase()).map(|c| c.id.clone()).collect::<Vec<_>>());
                let (who, at) = (ids(&r.persons, "Personne", &a.person), ids(&r.places, "Décor", &a.place));
                if who.as_ref().is_some_and(|w| w.is_empty()) || at.as_ref().is_some_and(|w| w.is_empty()) {
                    return "Ce nom n'est pas connu dans ce dossier : demande la liste sans person ni place.".into();
                }
                let mut out: Vec<&String> = r.photos.iter().filter(|(_, (p, d))| who.as_ref().is_none_or(|w| p.iter().any(|x| w.contains(x))) && at.as_ref().is_none_or(|w| d.as_ref().is_some_and(|x| w.contains(x)))).map(|x| x.0).collect();
                out.sort();
                format!("{} photo(s) :\n{}", out.len(), out.iter().take(2000).map(|x| x.as_str()).collect::<Vec<_>>().join("\n"))
            })
        }
        "find_files" => {
            let a = input!(FindFiles);
            let limit = a.limit.unwrap_or(500).min(5000);
            let found = fsops::collect(&a.paths, a.kind.as_deref(), 100_000);
            let total: u64 = found.iter().filter_map(|p| p.metadata().ok()).map(|m| m.len()).sum();
            let mut out = vec![format!("{} fichier(s) trouvé(s), {} au total.", found.len(), size(total))];
            out.extend(found.iter().take(limit).map(|p| p.to_string_lossy().into_owned()));
            if found.len() > limit { out.push(format!("… {} autres", found.len() - limit)); }
            Ok(out.join("\n"))
        }
        "create_folder" => {
            let a = input!(CreateFolder);
            free(&[&a.parent]).and_then(|_use| fsops::new_folder(&a.parent, &a.name)).map(|p| format!("Dossier créé : {p}"))
        }
        "copy_files" => {
            let a = input!(Transfer);
            free(&with(&a.items, &a.dest)).and_then(|_use| fsops::copy_paths(Some(app), &a.items, &a.dest)).map(|r| report(&r, "copié(s)"))
        }
        "move_files" => {
            let a = input!(Transfer);
            if !confirm(app, format!("Déplacer {} élément(s) ?", a.items.len()), format!("Vers : {}", a.dest), &names(&a.items)) {
                return declined("le déplacement");
            }
            free(&with(&a.items, &a.dest)).and_then(|_use| fsops::move_paths(Some(app), &a.items, &a.dest)).map(|r| report(&r, "déplacé(s)"))
        }
        "rename" => {
            let a = input!(Rename);
            if !confirm(app, "Renommer ?".into(), format!("{} → {}", names(std::slice::from_ref(&a.path))[0], a.new_name), &[]) {
                return declined("le renommage");
            }
            free(&[&a.path]).and_then(|_use| fsops::rename(&a.path, &a.new_name)).map(|p| format!("Renommé : {p}"))
        }
        "set_rating" => {
            let a = input!(SetRating);
            let what = match (a.rating, a.label.as_deref()) {
                (Some(-1), _) => "Rejeter".to_string(),
                (Some(r), Some(l)) => format!("{r} étoile(s) et couleur {l}"),
                (Some(r), None) => format!("{r} étoile(s)"),
                (None, Some("")) => "Enlever la couleur".into(),
                (None, Some(l)) => format!("Couleur {l}"),
                (None, None) => return call.error_result("Rien à changer : donnez rating et/ou label."),
            };
            if !confirm(app, format!("{what} sur {} photo(s) ?", a.paths.len()), "Claude propose cette note ; vous gardez le dernier mot.".into(), &names(&a.paths)) {
                return declined("la note");
            }
            let _use = match free(&a.paths) {
                Ok(g) => g,
                Err(e) => return call.error_result(e),
            };
            let lab = a.label.as_deref().map(|l| if l.is_empty() { None } else { Some(l) });
            let mut failed = Vec::new();
            for p in &a.paths {
                if let Err(e) = xmp::update(Path::new(p), a.rating, lab) { failed.push(format!("{p} : {e}")); }
            }
            let _ = app.emit("agent-changed", &a.paths);
            Ok(format!("{} photo(s) notée(s).{}", a.paths.len() - failed.len(), if failed.is_empty() { String::new() } else { format!(" Échecs : {}", failed.join(" ; ")) }))
        }
        "check_delivery" => {
            let a = input!(CheckDelivery);
            let r = fsops::check_delivery(&a.project, a.selection.as_deref(), a.delivery.as_deref());
            Ok(serde_json::to_string(&r).unwrap_or_default())
        }
        "list_projects" => {
            let list = projects::list_all();
            let lines: Vec<String> = list.iter().map(|e| {
                let p = &e.project;
                format!("{} | {} {} | {} | {} | statut {} | shooting {} | délai {} j | à livrer {} | retouche {} | {} fichiers | {}",
                    p.name, if p.category == "perso" { "modèle" } else { "client" }, p.client, p.category, p.media, p.status, p.shoot_date,
                    p.deadline_days.map(|d| d.to_string()).unwrap_or("-".into()),
                    p.deliver_count.map(|d| d.to_string()).unwrap_or("-".into()),
                    if p.assignee.is_empty() { "-" } else { &p.assignee }, e.file_count, e.path)
            }).collect();
            Ok(if lines.is_empty() { "Aucun projet suivi.".into() } else { lines.join("\n") })
        }
        "find_duplicates" => {
            let a = input!(Paths);
            let g = duplicates(&a.paths);
            Ok(if g.is_empty() { "Aucun doublon.".into() } else {
                format!("{} groupe(s) de doublons :\n{}", g.len(), g.iter().take(100).map(|x| x.join("  =  ")).collect::<Vec<_>>().join("\n"))
            })
        }
        "look_at_photos" => {
            let a = input!(Paths);
            let mut blocks: Vec<anthropic::types::beta::messages::BetaToolResultBlockParamContentItem> = Vec::new();
            for (i, p) in a.paths.iter().take(12).enumerate() {
                blocks.push(format!("Photo {} : {p}", i + 1).into());
                match render::render(render::Kind::Thumb, Path::new(p)) {
                    Ok((bytes, _)) => blocks.push(BetaImageBlockParam::from_bytes(bytes, BetaBase64ImageSourceMediaType::Jpeg).into()),
                    Err(e) => blocks.push(format!("(illisible : {e})").into()),
                }
            }
            return call.result(BetaToolResultBlockParamContent::Blocks(blocks));
        }
        "trash" => {
            let a = input!(Paths);
            // Comme à l'écran : prévenir s'il reste des retouches ou des vidéos finales dedans.
            let detail = trash_warning(&a.paths);
            if !confirm(app, format!("Mettre {} élément(s) à la corbeille ?", a.paths.len()), detail, &names(&a.paths)) {
                return declined("la suppression");
            }
            let _use = match free(&a.paths) {
                Ok(g) => g,
                Err(e) => return call.error_result(e),
            };
            let (dirs, files): (Vec<String>, Vec<String>) = a.paths.iter().cloned().partition(|p| Path::new(p).is_dir());
            let mut msg = Vec::new();
            if !files.is_empty() {
                match files::trash(&files, &|_, _| {}) { Ok(n) => msg.push(format!("{n} fichier(s) à la corbeille")), Err(e) => msg.push(format!("échec fichiers : {e}")) }
            }
            for d in dirs {
                match fsops::delete_dir(&d, false) { Ok(()) => msg.push(format!("dossier {d} à la corbeille")), Err(e) => msg.push(format!("échec {d} : {e}")) }
            }
            Ok(msg.join(" ; "))
        }
        other => Err(format!("Outil inconnu : {other}")),
    };
    match res {
        Ok(text) => call.result(text),
        Err(e) => call.error_result(e),
    }
}

fn with<'a>(items: &'a [String], dest: &'a String) -> Vec<&'a String> {
    items.iter().chain([dest]).collect()
}

fn describe(call: &BetaToolUseBlock) -> String {
    let v = &call.input;
    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let n = |k: &str| v.get(k).and_then(|x| x.as_array()).map(|a| a.len()).unwrap_or(0);
    let base = |p: String| Path::new(&p).file_name().map(|x| x.to_string_lossy().into_owned()).unwrap_or(p);
    match call.name.as_str() {
        "list_folder" => format!("Regarde le dossier « {} »", base(s("path"))),
        "folder_tree" => format!("Parcourt les sous-dossiers de « {} »", base(s("path"))),
        "find_files" => format!("Cherche les fichiers ({}) dans {} dossier(s)", if s("kind").is_empty() { "tous".into() } else { s("kind") }, n("paths")),
        "create_folder" => format!("Crée le dossier « {} »", s("name")),
        "copy_files" => format!("Copie {} élément(s) vers « {} »", n("items"), base(s("dest"))),
        "move_files" => format!("Veut déplacer {} élément(s) vers « {} »", n("items"), base(s("dest"))),
        "rename" => format!("Veut renommer en « {} »", s("new_name")),
        "set_rating" => format!("Propose une note pour {} photo(s)", n("paths")),
        "check_delivery" => format!("Compare livraison et sélection de « {} »", base(s("project"))),
        "list_projects" => "Fait le point sur les projets".into(),
        "find_duplicates" => "Cherche les doublons".into(),
        "look_at_photos" => format!("Regarde {} photo(s)", n("paths").min(12)),
        "trash" => format!("Veut mettre {} élément(s) à la corbeille", n("paths")),
        o => o.to_string(),
    }
}

/// Envoie un message à Claude et le laisse travailler jusqu'au bout (outils compris).
pub async fn send(app: AppHandle, key: String, message: String, context: String) -> Result<(), String> {
    if key.trim().is_empty() {
        return Err("Ajoutez votre clé API Anthropic dans les réglages (onglet Claude).".into());
    }
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Claude travaille déjà : attendez la fin ou arrêtez-le.".into());
    }
    STOP.store(false, Ordering::Relaxed);
    fsops::CANCEL.store(false, Ordering::Relaxed);
    let gen = GEN.load(Ordering::SeqCst);
    let result = run(&app, gen, key.trim(), message, context).await;
    // Conversation effacée pendant le travail : on ne recrée pas le fichier.
    if GEN.load(Ordering::SeqCst) == gen {
        persist();
    }
    RUNNING.store(false, Ordering::SeqCst);
    fsops::CANCEL.store(false, Ordering::Relaxed);
    match &result {
        Ok(()) => emit(&app, "done", "", None),
        Err(e) => emit(&app, "error", e.clone(), None),
    }
    result
}

async fn run(app: &AppHandle, gen: u64, key: &str, message: String, context: String) -> Result<(), String> {
    let client = anthropic::Client::new(key).map_err(|e| e.to_string())?;
    let message_shown = message.clone();
    let text = if context.trim().is_empty() { message } else { format!("{message}\n\n<contexte_application>\n{context}\n</contexte_application>") };
    agent_memory::record("me", &message_shown, None);
    push_if_current(gen, BetaMessageParam::user(text))?;
    persist();
    for _ in 0..MAX_TURNS {
        if STOP.load(Ordering::Relaxed) {
            return Err("Arrêté.".into());
        }
        let msgs = history().lock().unwrap().clone();
        let mut params = MessageCreateParams::new(MODEL, msgs, 16000)
            .system(SYSTEM)
            .output_config(BetaOutputConfig::new().effort(BetaEffortLevel::Medium))
            .add_beta("server-side-fallback-2026-07-01")
            .fallbacks(BetaFallbacksParam::Default);
        for t in tools() {
            params = params.add_tool(t);
        }
        // La requête peut durer une minute : « Arrêter » l'abandonne aussitôt.
        let req = std::future::IntoFuture::into_future(client.beta().messages().create(params));
        tokio::pin!(req);
        let reply = loop {
            tokio::select! {
                r = &mut req => break r,
                _ = tokio::time::sleep(Duration::from_millis(150)) => {
                    if STOP.load(Ordering::Relaxed) {
                        history().lock().unwrap().pop_if_user_tail();
                        return Err("Arrêté.".into());
                    }
                }
            }
        };
        let mut reply = reply.map_err(|e| e.to_string())?;
        // Les appels d'outils d'avant un bloc « fallback » viennent d'un modèle qui a refusé :
        // l'API les rejette si on les renvoie.
        if let Some(last_fb) = reply.content.iter().rposition(|b| b.kind() == "fallback") {
            let mut i = 0;
            reply.content.retain(|b| { let keep = i >= last_fb || !matches!(b, BetaContentBlock::ToolUse(_)); i += 1; keep });
        }
        reply.content.retain(|b| !matches!(b, BetaContentBlock::Text(t) if t.text.is_empty()));
        let said = reply.text();
        if !said.trim().is_empty() {
            emit(app, "text", said, None);
        }
        let stop_reason = reply.stop_reason.clone();
        let cut = drop_cut_calls(&mut reply.content, &stop_reason);
        let calls: Vec<BetaToolUseBlock> = reply.tool_uses().cloned().collect();
        let going_on = matches!(stop_reason, Some(BetaStopReason::ToolUse | BetaStopReason::PauseTurn));
        // Il ne reste que la réflexion : rien à garder, l'API refuserait ce message.
        if going_on || reply.content.iter().any(|b| matches!(b, BetaContentBlock::Text(_))) {
            push_if_current(gen, reply.into())?;
            persist();
        }
        match stop_reason {
            Some(BetaStopReason::ToolUse) => {
                let mut results = Vec::new();
                for call in calls {
                    let summary = describe(&call);
                    emit(app, "tool", summary.clone(), None);
                    // Journal des opérations qui changent les disques : retrouvées après une fermeture.
                    let task = MUTATING.contains(&call.name.as_str()).then(|| {
                        let id = agent_memory::task_start(&call.name, &summary, &call.id);
                        persist();
                        id
                    });
                    let app2 = app.clone();
                    let r = tauri::async_runtime::spawn_blocking(move || {
                        let _mine = AtWork::start();
                        let r = run_tool(&app2, &call);
                        (r, call)
                    }).await.map_err(|e| e.to_string())?;
                    // « Nouvelle conversation » pendant l'outil : ne rien réécrire.
                    if GEN.load(Ordering::SeqCst) != gen {
                        return Err("Arrêté.".into());
                    }
                    let ok = !r.0.is_error.unwrap_or(false);
                    let sum = tool_summary(&r.0);
                    if let Some(id) = task {
                        agent_memory::task_set(id, if ok { "done" } else { "failed" }, Some(&sum));
                    }
                    emit(app, "result", sum, Some(ok));
                    results.push(r.0);
                }
                push_if_current(gen, BetaMessageParam::user(results))?;
                persist();
            }
            Some(BetaStopReason::PauseTurn) => {}
            Some(BetaStopReason::EndTurn) | Some(BetaStopReason::StopSequence) | None => return Ok(()),
            Some(BetaStopReason::MaxTokens) if cut => return Err("Demande trop longue pour une seule fois : rien n'a été fait pour cette étape. Redemandez-la en plusieurs fois (par exemple dossier par dossier).".into()),
            Some(BetaStopReason::MaxTokens) => return Err("Réponse trop longue, coupée. Demandez la suite.".into()),
            Some(BetaStopReason::Refusal) => return Err("Claude a refusé cette demande.".into()),
            Some(other) => return Err(format!("Arrêt inattendu : {other:?}")),
        }
    }
    Err("Trop d'étapes d'affilée : Claude s'arrête là. Demandez-lui de continuer si besoin.".into())
}

/// Réponse coupée avant la fin : ses appels d'outils ne seront pas exécutés. Les garder sans leur
/// résultat ferait refuser tous les messages suivants. Vrai s'il y en avait.
fn drop_cut_calls(content: &mut Vec<BetaContentBlock>, why: &Option<BetaStopReason>) -> bool {
    let n = content.len();
    if !matches!(why, Some(BetaStopReason::ToolUse | BetaStopReason::PauseTurn)) {
        content.retain(|b| !matches!(b, BetaContentBlock::ToolUse(_)));
    }
    content.len() < n
}

fn tool_summary(r: &BetaToolResultBlockParam) -> String {
    let text = match &r.content {
        Some(BetaToolResultBlockParamContent::Text(t)) => t.clone(),
        Some(BetaToolResultBlockParamContent::Blocks(b)) => format!("{} photo(s) regardée(s)", b.len() / 2),
        _ => String::new(),
    };
    let first = text.lines().next().unwrap_or("").to_string();
    if first.chars().count() > 160 { first.chars().take(160).collect::<String>() + "…" } else { first }
}

trait PopUser {
    fn pop_if_user_tail(&mut self);
}
impl PopUser for Vec<BetaMessageParam> {
    /// Arrêt pendant une requête : on retire le message d'Elvis resté sans réponse, jamais des
    /// résultats d'outils (l'appel juste avant resterait sans réponse et l'API refuserait tout).
    fn pop_if_user_tail(&mut self) {
        let Some(last @ BetaMessageParam::User(_)) = self.last() else { return };
        let has_result = serde_json::to_value(last)
            .ok()
            .and_then(|v| v.get("content").and_then(|c| c.as_array()).cloned())
            .map(|b| b.iter().any(|x| x.get("type").and_then(|t| t.as_str()) == Some("tool_result")))
            .unwrap_or(false);
        if !has_result {
            self.pop();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cut_reply_leaves_no_call_without_answer() {
        let reply = || -> Vec<BetaContentBlock> {
            serde_json::from_value(serde_json::json!([
                { "type": "text", "text": "Je copie." , "citations": null },
                { "type": "tool_use", "id": "t1", "name": "copy_files", "input": {} }
            ]))
            .unwrap()
        };
        let mut c = reply();
        assert!(drop_cut_calls(&mut c, &Some(BetaStopReason::MaxTokens)));
        assert!(c.len() == 1 && matches!(c[0], BetaContentBlock::Text(_)));
        let mut c = reply();
        assert!(!drop_cut_calls(&mut c, &Some(BetaStopReason::ToolUse)) && c.len() == 2);
    }

    #[test]
    fn stopping_claude_leaves_the_photographers_copies() {
        let d = std::env::temp_dir().join(format!("s8-arret-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("b")).unwrap();
        std::fs::write(d.join("a.jpg"), b"x").unwrap();
        let t = |p: &str| d.join(p).to_string_lossy().into_owned();
        stop();
        assert_eq!(fsops::copy_paths(None, &[t("a.jpg")], &t("b")).unwrap().done, 1);
        let mine = AtWork::start();
        assert_eq!(fsops::copy_paths(None, &[t("a.jpg")], &t("b")).unwrap().done, 0);
        drop(mine);
        assert_eq!(fsops::copy_paths(None, &[t("a.jpg")], &t("b")).unwrap().done, 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn trash_says_when_retouches_would_go() {
        let d = std::env::temp_dir().join(format!("s8-agent-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let t = |p: &str| d.join(p).to_string_lossy().into_owned();
        for f in ["PHOTOS/CLIENTS/Awa/DSC_1.NEF", "PHOTOS/CLIENTS/Awa/HD/DSC_1.jpg", "PHOTOS/CLIENTS/Yao/DSC_1.NEF", "PHOTOS RETOUCHEES/2026/Awa/DSC_1.jpg"] {
            std::fs::create_dir_all(d.join(f).parent().unwrap()).unwrap();
            std::fs::write(d.join(f), f).unwrap();
        }
        crate::drives::register(&d, "Baladeur", "baladeur").unwrap();
        assert!(trash_warning(&[t("PHOTOS/CLIENTS/Awa")]).contains("1 photo(s) retouchée(s)"));
        assert!(!trash_warning(&[t("PHOTOS/CLIENTS/Yao"), t("PHOTOS/CLIENTS/Yao/DSC_1.NEF")]).contains("Attention"));
        for p in ["PHOTOS RETOUCHEES", "PHOTOS RETOUCHEES/2026", "PHOTOS RETOUCHEES/2026/Awa/DSC_1.jpg"] {
            assert!(trash_warning(&[t(p)]).contains("vos photos retouchées ou vos vidéos finales (PHOTOS RETOUCHEES)"), "{p}");
        }
        #[cfg(unix)]
        if unsafe { libc::geteuid() } != 0 {
            use std::os::unix::fs::PermissionsExt;
            let y = d.join("PHOTOS/CLIENTS/Yao");
            std::fs::set_permissions(&y, std::fs::Permissions::from_mode(0o000)).unwrap();
            assert!(trash_warning(&[t("PHOTOS/CLIENTS/Yao")]).contains("pas pu vérifier"));
            std::fs::set_permissions(&y, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let _ = std::fs::remove_dir_all(&d);
    }
}

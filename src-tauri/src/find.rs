//! Barre « Chercher » : retrouver un dossier ou un fichier par son nom sur tous les disques branchés,
//! et une photo par sa description (« une femme en rouge à la plage, en 2025 »).
//! Pour la description, Claude regarde une fois un échantillon de chaque dossier (petites vignettes) et
//! écrit une phrase par photo, gardée sur l'ordinateur. Aucun fichier du photographe n'est modifié.

use crate::shoots::fold;
use crate::{ai, drives, files, models, preview, scan};
use anthropic::types::beta::messages::{
    BetaContentBlockParam, BetaEffortLevel, BetaJsonOutputFormat, BetaMessageParam, BetaOutputConfig, BetaStopReason, MessageCreateParams,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

type R<T> = Result<T, String>;

// ---------- noms ----------

/// Minuscules, sans accents ni ponctuation : « 01_RAW-Awa » → « 01 raw awa ».
fn plain(s: &str) -> String {
    fold(s).chars().map(|c| if c.is_alphanumeric() { c } else { ' ' }).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}
fn words(q: &str) -> Vec<String> {
    plain(q).split(' ').filter(|w| !w.is_empty()).map(String::from).collect()
}
/// Le mot est au début d'un mot du texte (déjà passé par `plain`).
fn starts_word(hay: &str, w: &str) -> bool {
    hay.starts_with(w) || hay.contains(&format!(" {w}"))
}

/// Rang d'un nom : 0 = exactement ça … 4 = une partie des mots est dans le chemin. None : ne correspond pas.
fn rank(q: &[String], name: &str, rel: &str) -> Option<u8> {
    let n = plain(name);
    if !q.iter().any(|w| n.contains(w.as_str())) {
        return None;
    }
    let all = q.join(" ");
    if n == all {
        Some(0)
    } else if n.starts_with(&all) {
        Some(1)
    } else if q.iter().all(|w| starts_word(&n, w)) {
        Some(2)
    } else if q.iter().all(|w| n.contains(w.as_str())) {
        Some(3)
    } else {
        let p = plain(rel);
        q.iter().all(|w| p.contains(w.as_str())).then_some(4)
    }
}

/// Dossiers où il n'y a rien à chercher : caches des logiciels, système.
pub(crate) fn skip_dir(name: &str, depth: usize) -> bool {
    let l = name.to_lowercase();
    scan::is_hidden(name)
        || crate::sauvegarde::is_home(name)
        || ["captureone", "appdata", "thmbnl"].contains(&l.as_str())
        || [".lrdata", ".app", ".photoslibrary", ".fcpbundle", ".cocatalog"].iter().any(|e| l.ends_with(e))
        || (depth == 0 && ["windows", "program files", "program files (x86)", "programdata", "recovery", "perflogs"].contains(&l.as_str()))
}

/// Parcourt étage par étage : les dossiers proches de la racine sortent en premier.
pub(crate) fn walk(root: &Path, stop: &dyn Fn() -> bool, visit: &mut dyn FnMut(&Path, &[(String, bool)])) {
    let mut todo = VecDeque::from([(root.to_path_buf(), 0usize)]);
    while let Some((dir, depth)) = todo.pop_front() {
        if stop() {
            return;
        }
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        let mut items: Vec<(String, bool)> = Vec::new();
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            // Les raccourcis (liens) ne sont pas suivis : pas de boucle sans fin.
            let is_dir = e.file_type().is_ok_and(|t| t.is_dir());
            if scan::is_hidden(&name) || (is_dir && skip_dir(&name, depth)) {
                continue;
            }
            if is_dir && depth < 24 {
                todo.push_back((e.path(), depth + 1));
            }
            items.push((name, is_dir));
        }
        visit(&dir, &items);
    }
}

/// Sans les lieux déjà contenus dans un autre (« Images » dans C:\).
pub(crate) fn outer(roots: &[String]) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = roots.iter().map(PathBuf::from).filter(|p| p.is_dir()).collect();
    v.sort_by_key(|p| p.as_os_str().len());
    let mut out: Vec<PathBuf> = Vec::new();
    for p in v {
        if !out.iter().any(|o| p.starts_with(o)) {
            out.push(p);
        }
    }
    out
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    path: String,
    name: String,
    is_dir: bool,
    kind: Option<&'static str>,
    rank: u8,
}
#[derive(Serialize, Clone)]
struct Hits {
    job: u64,
    hits: Vec<Hit>,
}
#[derive(Serialize, Default, Debug)]
pub struct Names {
    /// Une autre recherche a pris la suite.
    stopped: bool,
    /// Trop de réponses : la liste est coupée.
    more: bool,
}

/// Au plus ce nombre de dossiers, et de fichiers, par disque.
const MAX_HITS: usize = 200;
static FIND: AtomicU64 = AtomicU64::new(0);

fn names_in(root: &Path, q: &[String], stop: &dyn Fn() -> bool, found: &mut dyn FnMut(Hit)) -> bool {
    let full = AtomicBool::new(false);
    let mut n = [0usize; 2];
    let mut more = false;
    walk(root, &|| stop() || full.load(Ordering::Relaxed), &mut |dir, items| {
        let rel = dir.strip_prefix(root).unwrap_or(dir).to_string_lossy();
        for (name, is_dir) in items {
            let ext = Path::new(name).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
            if !is_dir && ["xmp", "ini", "db"].contains(&ext.as_str()) {
                continue;
            }
            let Some(rank) = rank(q, name, &format!("{rel} {name}")) else { continue };
            let k = usize::from(!is_dir);
            if n[k] >= MAX_HITS {
                more = true;
                continue;
            }
            n[k] += 1;
            found(Hit { path: dir.join(name).to_string_lossy().into_owned(), name: name.clone(), is_dir: *is_dir, kind: if *is_dir { None } else { scan::kind_of(&ext) }, rank });
        }
        if n == [MAX_HITS; 2] {
            full.store(true, Ordering::Relaxed);
        }
    });
    more
}

/// Cherche partout à la fois ; les réponses arrivent au fil de l'eau (« find-hits »).
/// shortcut: relit les dossiers à chaque recherche, sans index ; en ajouter un si un gros disque lent dépasse la minute.
#[tauri::command]
pub async fn find_names(app: AppHandle, job: u64, query: String, roots: Vec<String>) -> R<Names> {
    FIND.store(job, Ordering::SeqCst);
    let q = words(&query);
    if q.is_empty() {
        return Ok(Names::default());
    }
    work(move || {
        let stop = || FIND.load(Ordering::Relaxed) != job;
        let more = AtomicBool::new(false);
        std::thread::scope(|sc| {
            for root in outer(&roots) {
                let (app, q, stop, more) = (&app, &q, &stop, &more);
                sc.spawn(move || {
                    let (mut buf, mut last) = (Vec::new(), Instant::now());
                    let m = names_in(&root, q, stop, &mut |h| {
                        buf.push(h);
                        if last.elapsed() > Duration::from_millis(120) {
                            let _ = app.emit("find-hits", Hits { job, hits: std::mem::take(&mut buf) });
                            last = Instant::now();
                        }
                    });
                    let _ = app.emit("find-hits", Hits { job, hits: buf });
                    if m {
                        more.store(true, Ordering::Relaxed);
                    }
                });
            }
        });
        Ok(Names { stopped: stop(), more: more.into_inner() })
    })
    .await
}
#[tauri::command]
pub fn find_stop() {
    FIND.store(0, Ordering::SeqCst);
}

async fn work<T: Send + 'static>(f: impl FnOnce() -> R<T> + Send + 'static) -> R<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

// ---------- photos décrites ----------

/// Une photo décrite. Le disque est noté par sa fiche : la lettre ou le nom peuvent changer.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct Scene {
    vol: String,
    disk: String,
    /// Chemin depuis la racine du disque, avec des « / ».
    rel: String,
    size: u64,
    /// AAAA-MM-JJ, vide si inconnue.
    date: String,
    /// Vide : Claude n'a pas voulu décrire cette photo (on ne redemande pas).
    text: String,
}
impl Scene {
    fn id(&self) -> (String, String) {
        (self.vol.clone(), self.rel.clone())
    }
    fn hay(&self) -> String {
        plain(&format!("{} {} {} {} {}", self.text, self.rel, self.disk, self.date, self.date.get(5..7).and_then(|m| m.parse::<u32>().ok()).filter(|m| (1..=12).contains(m)).map(|m| drives::month_folder(m)).unwrap_or_default()))
    }
}

pub(crate) struct Vol {
    pub id: String,
    pub disk: String,
    pub root: PathBuf,
    /// Carte mémoire d'appareil : ses photos n'y restent pas.
    pub card: bool,
}
pub(crate) fn vols() -> Vec<Vol> {
    drives::volumes().into_iter().map(|v| Vol { card: v.is_card && v.config.is_none(), id: v.config.as_ref().map(|c| c.id.clone()).unwrap_or_else(|| v.name.clone()), disk: v.config.map(|c| c.name).unwrap_or(v.name), root: v.path.into() }).collect()
}
/// Disque et chemin d'un fichier ; hors des disques externes : « Cet ordinateur », chemin complet.
pub(crate) fn place(vs: &[Vol], p: &Path) -> (String, String, String) {
    let v = vs.iter().filter(|v| p.starts_with(&v.root)).max_by_key(|v| v.root.as_os_str().len());
    let rel = |r: &Path| r.to_string_lossy().replace('\\', "/");
    match v {
        Some(v) => (v.id.clone(), v.disk.clone(), rel(p.strip_prefix(&v.root).unwrap_or(p))),
        None => (String::new(), "Cet ordinateur".into(), rel(p)),
    }
}
/// Où est ce fichier maintenant ; None : son disque est débranché.
pub(crate) fn at(vs: &[Vol], vol: &str, rel: &str) -> Option<PathBuf> {
    if vol.is_empty() {
        return Some(PathBuf::from(rel));
    }
    vs.iter().find(|v| v.id == vol).map(|v| rel.split('/').filter(|x| !x.is_empty()).fold(v.root.clone(), |p, x| p.join(x)))
}
fn locate(vs: &[Vol], s: &Scene) -> Option<PathBuf> {
    at(vs, &s.vol, &s.rel)
}

static STORE: Mutex<()> = Mutex::new(());
fn store(app: &AppHandle) -> R<PathBuf> {
    let d = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d.join("photos-decrites.jsonl"))
}
/// La dernière ligne d'une photo compte ; une ligne abîmée est ignorée.
fn load(p: &Path) -> Vec<Scene> {
    let _l = STORE.lock().unwrap_or_else(|e| e.into_inner());
    let mut at: HashMap<(String, String), usize> = HashMap::new();
    let mut out: Vec<Scene> = Vec::new();
    for s in std::fs::read_to_string(p).unwrap_or_default().lines().filter_map(|l| serde_json::from_str::<Scene>(l).ok()) {
        match at.get(&s.id()) {
            Some(&i) => out[i] = s,
            None => {
                at.insert(s.id(), out.len());
                out.push(s);
            }
        }
    }
    out
}
fn lines(v: &[Scene]) -> String {
    v.iter().filter_map(|s| serde_json::to_string(s).ok()).map(|l| l + "\n").collect()
}
fn append(p: &Path, v: &[Scene]) -> R<()> {
    let _l = STORE.lock().unwrap_or_else(|e| e.into_inner());
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(p).map_err(|e| e.to_string())?;
    // Retour à la ligne d'abord : une ligne coupée par une panne n'abîme pas la suivante.
    f.write_all(format!("\n{}", lines(v)).as_bytes()).map_err(|e| e.to_string())
}
fn rewrite(p: &Path, v: &[Scene]) -> R<()> {
    let _l = STORE.lock().unwrap_or_else(|e| e.into_inner());
    let tmp = p.with_extension("tmp");
    std::fs::write(&tmp, lines(v)).and_then(|_| std::fs::rename(&tmp, p)).map_err(|e| e.to_string())
}

/// Photos regardées dans un dossier : toutes jusqu'à 4, puis une sur dix (4 à 150). Assez pour retrouver
/// une séance, où les photos voisines se ressemblent.
fn wanted(n: usize) -> usize {
    if n <= 4 { n } else { n.div_ceil(10).clamp(4, 150) }
}

struct Todo {
    path: PathBuf,
    vol: String,
    disk: String,
    rel: String,
}
#[derive(Default)]
struct Plan {
    photos: usize,
    known: usize,
    todo: Vec<Todo>,
}
/// Nom sans extension, pour réunir le RAW et le JPEG de la même photo.
pub(crate) fn stem(n: &str) -> String {
    fold(n.rsplit_once('.').map_or(n, |x| x.0))
}
/// Les photos d'un dossier. RAW + JPEG du même nom : une seule photo.
pub(crate) fn shots(items: &[(String, bool)]) -> Vec<&str> {
    let mut stems = HashSet::new();
    let mut v: Vec<&str> = items.iter().filter(|(_, d)| !d).map(|(n, _)| n.as_str())
        .filter(|n| matches!(Path::new(n).extension().and_then(|x| scan::kind_of(&x.to_string_lossy().to_lowercase())), Some("raw" | "image" | "psd")))
        .collect();
    v.sort_unstable();
    v.retain(|n| stems.insert(stem(n)));
    v
}
fn plan(vs: &[Vol], roots: &[String], known: &[Scene], stop: &dyn Fn() -> bool) -> Plan {
    let mut seen: HashMap<(&str, &str), HashSet<&str>> = HashMap::new();
    for s in known {
        let (d, n) = s.rel.rsplit_once('/').unwrap_or(("", &s.rel));
        seen.entry((&s.vol, d)).or_default().insert(n);
    }
    let mut out = Plan::default();
    for root in outer(roots) {
        walk(&root, stop, &mut |dir, items| {
            let shots = shots(items);
            if shots.is_empty() {
                return;
            }
            let (vol, disk, rel) = place(vs, dir);
            let done = seen.get(&(vol.as_str(), rel.as_str()));
            let have = shots.iter().filter(|n| done.is_some_and(|d| d.contains(**n))).count();
            out.photos += shots.len();
            out.known += have;
            let need = wanted(shots.len()).saturating_sub(have);
            let left: Vec<&str> = shots.into_iter().filter(|n| !done.is_some_and(|d| d.contains(n))).collect();
            for i in 0..need.min(left.len()) {
                let n = left[(i * 2 + 1) * left.len() / (need * 2)];
                out.todo.push(Todo { path: dir.join(n), vol: vol.clone(), disk: disk.clone(), rel: if rel.is_empty() { n.into() } else { format!("{rel}/{n}") } });
            }
        });
    }
    out
}

#[derive(Serialize)]
pub struct Estimate {
    photos: usize,
    known: usize,
    todo: usize,
    usd: f64,
}
static STOP: AtomicBool = AtomicBool::new(false);

/// Compte les photos à regarder et le prix, sans rien envoyer.
#[tauri::command]
pub async fn scene_estimate(app: AppHandle, roots: Vec<String>) -> R<Estimate> {
    // Un nouveau compte arrête le précédent, jamais un travail en cours.
    static TURN: AtomicU64 = AtomicU64::new(0);
    let mine = TURN.fetch_add(1, Ordering::SeqCst) + 1;
    work(move || {
        let p = plan(&vols(), &roots, &load(&store(&app)?), &|| TURN.load(Ordering::Relaxed) != mine);
        let (i, o) = models::price_per_mtok(models::HAIKU);
        // ≈ 350 jetons envoyés (vignette 512 px + consigne) et 150 reçus par photo.
        Ok(Estimate { photos: p.photos, known: p.known, todo: p.todo.len(), usd: p.todo.len() as f64 * (350.0 * i + 150.0 * o) / 1e6 })
    })
    .await
}
#[tauri::command]
pub fn scene_stop() {
    STOP.store(true, Ordering::SeqCst);
}

#[derive(Serialize, Deserialize, JsonSchema, Debug)]
struct Line {
    /// Numéro de la photo tel qu'indiqué avant chaque image (à partir de 1).
    index: u32,
    text: String,
}
#[derive(Serialize, Deserialize, JsonSchema, Debug)]
struct Lines {
    photos: Vec<Line>,
}
const LOOK: &str = "Un photographe veut retrouver ses photos plus tard en les décrivant. Décris chaque photo en français, en une phrase de \
15 à 35 mots : qui (femme, homme, enfant, bébé, couple, groupe et combien), les vêtements et leurs couleurs, coiffure et accessoires marquants, \
la pose ou l'action, le lieu ou le décor (studio et couleur du fond, plage, rue, église, jardin, chambre…), et le type de photo si c'est clair \
(mariage, dot, grossesse, portrait, produit, événement). Mots simples et concrets, couleurs courantes. Pour un objet ou un paysage, décris-le. \
Ne devine jamais l'identité d'une personne.";
const BATCH: usize = 20;

/// Un appel à Haiku avec réponse structurée. None : Claude a refusé.
async fn ask<T: JsonSchema + serde::de::DeserializeOwned>(key: &str, system: &str, content: Vec<BetaContentBlockParam>) -> R<Option<T>> {
    let params = MessageCreateParams::new(models::HAIKU, [BetaMessageParam::user(content)], 12000)
        .system(system)
        .output_config(BetaOutputConfig::new().format(BetaJsonOutputFormat::for_type::<T>()).effort(BetaEffortLevel::Low));
    let m = ai::client(key)?.beta().messages().create(params).await.map_err(|e| e.to_string())?;
    match m.stop_reason {
        Some(BetaStopReason::Refusal) => Ok(None),
        Some(BetaStopReason::MaxTokens) => Err("Réponse de Claude coupée (trop longue).".into()),
        _ => m.parse_output::<T>().map(Some).map_err(|e| format!("Réponse de Claude inutilisable : {e}")),
    }
}

fn day_of(p: &Path) -> String {
    let d: String = preview::capture_time(p).unwrap_or_default().chars().take(10).collect::<String>().replace(':', "-");
    if d.len() == 10 && !d.starts_with("0000") { d } else { String::new() }
}

/// Décrit un lot et rend ses lignes ; les photos illisibles sont laissées de côté.
fn describe(key: &str, lot: &[Todo]) -> R<Vec<Scene>> {
    let mut content = vec![BetaContentBlockParam::text("Voici les photos à décrire.")];
    let mut sent: Vec<&Todo> = Vec::new();
    for t in lot {
        if let Some(b) = ai::image_block(&t.path.to_string_lossy()) {
            sent.push(t);
            content.push(BetaContentBlockParam::text(format!("Photo {}", sent.len())));
            content.push(b);
        }
    }
    if sent.is_empty() {
        return Ok(Vec::new());
    }
    let r = tauri::async_runtime::block_on(ask::<Lines>(key, LOOK, content))?;
    let refused = r.is_none();
    let mut text: HashMap<usize, String> = r.map(|r| r.photos.into_iter().map(|l| (l.index as usize, l.text.trim().to_string())).collect()).unwrap_or_default();
    Ok(sent.iter().enumerate().filter_map(|(i, t)| {
        let text = text.remove(&(i + 1)).unwrap_or_default();
        (refused || !text.is_empty()).then(|| Scene { vol: t.vol.clone(), disk: t.disk.clone(), rel: t.rel.clone(), size: size(&t.path), date: day_of(&t.path), text })
    }).collect())
}
fn size(p: &Path) -> u64 {
    std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

#[derive(Serialize, Default)]
pub struct Prepared {
    described: usize,
    /// Reprises sans rien payer : photos déplacées ou copiées depuis la dernière fois.
    reused: usize,
    refused: usize,
    stopped: bool,
    /// Arrêt sur une erreur (clé, réseau) : ce qui était fait est gardé.
    error: Option<String>,
}

/// Fait décrire les photos par Claude. On peut arrêter et reprendre : chaque lot est gardé aussitôt.
#[tauri::command]
pub async fn scene_prepare(app: AppHandle, key: String, roots: Vec<String>, job: String) -> R<Prepared> {
    static ONE: AtomicBool = AtomicBool::new(false);
    ai::client(&key)?;
    if ONE.swap(true, Ordering::SeqCst) {
        return Err("Claude regarde déjà des photos. Attendez la fin ou arrêtez-le.".into());
    }
    STOP.store(false, Ordering::SeqCst);
    let r = work(move || prepare(&app, &key, &roots, &job)).await;
    ONE.store(false, Ordering::SeqCst);
    r
}
fn prepare(app: &AppHandle, key: &str, roots: &[String], job: &str) -> R<Prepared> {
    let file = store(app)?;
    let vs = vols();
    let known = load(&file);
    let stop = || STOP.load(Ordering::Relaxed);
    let p = plan(&vs, roots, &known, &stop);
    let mut out = Prepared::default();
    // Même nom et même taille : la photo a seulement changé de place.
    let same: HashMap<(&str, u64), &Scene> = known.iter().filter(|s| !s.text.is_empty()).map(|s| ((s.rel.rsplit('/').next().unwrap_or(""), s.size), s)).collect();
    let (mut again, mut todo) = (Vec::new(), Vec::new());
    for t in p.todo {
        let old = same.get(&(t.rel.rsplit('/').next().unwrap_or(""), size(&t.path))).copied();
        match old {
            Some(s) => again.push(Scene { vol: t.vol, disk: t.disk, rel: t.rel, ..s.clone() }),
            None => todo.push(t),
        }
    }
    if !again.is_empty() {
        append(&file, &again)?;
    }
    out.reused = again.len();
    let (next, done, errors) = (AtomicUsize::new(0), AtomicUsize::new(0), AtomicUsize::new(0));
    let (ok, refused, last) = (AtomicUsize::new(0), AtomicUsize::new(0), Mutex::new(None::<String>));
    let lots: Vec<&[Todo]> = todo.chunks(BATCH).collect();
    std::thread::scope(|sc| {
        for _ in 0..3 {
            sc.spawn(|| {
                while !stop() && errors.load(Ordering::Relaxed) < 3 {
                    let Some(lot) = lots.get(next.fetch_add(1, Ordering::Relaxed)) else { break };
                    match describe(key, lot).and_then(|v| append(&file, &v).map(|_| v)) {
                        Ok(v) => {
                            errors.store(0, Ordering::Relaxed);
                            let no = v.iter().filter(|s| s.text.is_empty()).count();
                            refused.fetch_add(no, Ordering::Relaxed);
                            ok.fetch_add(v.len() - no, Ordering::Relaxed);
                        }
                        Err(e) => {
                            errors.fetch_add(1, Ordering::Relaxed);
                            *last.lock().unwrap_or_else(|e| e.into_inner()) = Some(e);
                        }
                    }
                    let n = done.fetch_add(lot.len(), Ordering::Relaxed) + lot.len();
                    let name = lot[0].rel.rsplit_once('/').map(|x| x.0).unwrap_or("").to_string();
                    let _ = app.emit("copy-progress", files::Progress { done: n, total: todo.len(), name, job: job.into() });
                }
            });
        }
    });
    (out.described, out.refused, out.stopped, out.error) = (ok.into_inner(), refused.into_inner(), stop(), last.into_inner().unwrap_or(None));
    // Tout a été revu : on oublie les photos qui ne sont plus à leur place dans ces dossiers.
    let roots = outer(roots);
    if !out.stopped && out.error.is_none() && !roots.is_empty() {
        let all = load(&file);
        let kept: Vec<Scene> = all.iter().filter(|s| locate(&vs, s).is_none_or(|p| !roots.iter().any(|r| p.starts_with(r)) || p.exists())).cloned().collect();
        // Le disque a pu être débranché entre-temps : dans ce cas on ne touche à rien.
        if kept.len() < all.len() && roots.iter().all(|r| r.is_dir()) {
            rewrite(&file, &kept)?;
        }
    }
    Ok(out)
}

#[derive(Serialize)]
pub struct Disk {
    name: String,
    count: usize,
}
/// Ce qui est déjà décrit, disque par disque.
#[tauri::command]
pub async fn scene_state(app: AppHandle) -> R<Vec<Disk>> {
    work(move || {
        let mut out: Vec<Disk> = Vec::new();
        for s in load(&store(&app)?).into_iter().filter(|s| !s.text.is_empty()) {
            match out.iter_mut().find(|d| d.name == s.disk) {
                Some(d) => d.count += 1,
                None => out.push(Disk { name: s.disk, count: 1 }),
            }
        }
        Ok(out)
    })
    .await
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    /// Vide : le disque est débranché.
    path: String,
    disk: String,
    rel: String,
    date: String,
    text: String,
    /// Faux : seulement proche de la demande.
    sure: bool,
}
#[derive(Serialize, Default, Debug)]
pub struct Scenes {
    photos: Vec<Found>,
    /// Photos qui ne sont plus à leur place : une mise à jour (gratuite) les retrouve.
    moved: usize,
}
fn found(vs: &[Vol], list: Vec<(&Scene, bool)>) -> Scenes {
    let mut out = Scenes::default();
    for (s, sure) in list {
        let path = locate(vs, s);
        if path.as_ref().is_some_and(|p| !p.exists()) {
            out.moved += 1;
            continue;
        }
        out.photos.push(Found { path: path.map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(), disk: s.disk.clone(), rel: s.rel.clone(), date: s.date.clone(), text: s.text.clone(), sure });
    }
    out
}

/// Tous les mots dans la description, le chemin ou la date. Gratuit, sans Claude ; les mots de liaison ne comptent pas.
fn by_words<'a>(all: &'a [Scene], query: &str) -> Vec<&'a Scene> {
    const SMALL: &[&str] = &["a", "au", "aux", "avec", "d", "dans", "de", "des", "du", "en", "et", "l", "la", "le", "les", "ma", "mes", "mon", "photo", "photos", "qui", "sur", "un", "une"];
    let q: Vec<String> = words(query).into_iter().filter(|w| !SMALL.contains(&w.as_str())).collect();
    if q.is_empty() {
        return Vec::new();
    }
    all.iter().filter(|s| !s.text.is_empty()).filter(|s| { let h = s.hay(); q.iter().all(|w| starts_word(&h, w)) }).collect()
}
#[tauri::command]
pub async fn scene_words(app: AppHandle, query: String) -> R<Scenes> {
    work(move || {
        let all = load(&store(&app)?);
        Ok(found(&vols(), by_words(&all, &query).into_iter().take(60).map(|s| (s, true)).collect()))
    })
    .await
}

#[derive(Serialize, Deserialize, JsonSchema, Debug, Default)]
struct Wish {
    /// Une liste par idée importante de la demande (personne, vêtement, couleur, lieu, action…), avec ses synonymes et
    /// mots proches en français, au singulier, un mot chacun si possible.
    ideas: Vec<Vec<String>>,
    /// Années demandées (vide si aucune).
    years: Vec<i32>,
    /// Mois demandés, de 1 à 12 (vide si aucun).
    months: Vec<u32>,
}
#[derive(Serialize, Deserialize, JsonSchema, Debug)]
struct Pick {
    /// Numéro au début de la ligne.
    line: u32,
    /// Vrai si la photo correspond vraiment à la demande, faux si elle s'en approche seulement.
    exact: bool,
}
#[derive(Serialize, Deserialize, JsonSchema, Debug)]
struct Picks {
    photos: Vec<Pick>,
}

/// La date demandée est respectée ; sans date dans la photo, on se fie aux dossiers.
fn in_time(s: &Scene, w: &Wish) -> bool {
    let h = plain(&s.rel);
    let year = w.years.is_empty() || w.years.iter().any(|y| if s.date.is_empty() { h.contains(&y.to_string()) } else { s.date.starts_with(&y.to_string()) });
    let month = w.months.is_empty() || s.date.is_empty() || w.months.iter().any(|m| s.date.get(5..7) == Some(&format!("{m:02}")));
    year && month
}
/// Les photos qui touchent le plus d'idées d'abord.
fn shortlist<'a>(all: &'a [Scene], w: &Wish, max: usize) -> Vec<&'a Scene> {
    let ideas: Vec<Vec<String>> = w.ideas.iter().map(|g| g.iter().map(|x| plain(x)).filter(|x| !x.is_empty()).collect::<Vec<_>>()).filter(|g: &Vec<String>| !g.is_empty()).collect();
    let mut v: Vec<(usize, &Scene)> = all.iter().filter(|s| !s.text.is_empty() && in_time(s, w)).map(|s| { let h = s.hay(); (ideas.iter().filter(|g| g.iter().any(|x| starts_word(&h, x))).count(), s) })
        .filter(|(n, _)| *n > 0 || ideas.is_empty()).collect();
    v.sort_by(|a, b| b.0.cmp(&a.0));
    v.into_iter().take(max).map(|x| x.1).collect()
}

/// Cherche une scène décrite avec les mots du photographe.
#[tauri::command]
pub async fn scene_search(app: AppHandle, key: String, query: String, today: String) -> R<Scenes> {
    let file = store(&app)?;
    let all = work(move || Ok(load(&file))).await?;
    if all.is_empty() {
        return Ok(Scenes::default());
    }
    const NO: &str = "Claude n'a pas voulu traiter cette recherche. Essayez avec d'autres mots.";
    let w: Wish = ask(&key, "Tu aides un photographe à retrouver ses photos dans une liste de descriptions en français.",
        vec![BetaContentBlockParam::text(format!("Aujourd'hui : {today}. Demande du photographe : « {query} ». Donne les idées à chercher, et les années et mois demandés."))]).await?.ok_or(NO)?;
    let list = shortlist(&all, &w, 300);
    if list.is_empty() {
        return Ok(Scenes::default());
    }
    let text: String = list.iter().enumerate().map(|(i, s)| format!("{} | {} | {} | {}\n", i + 1, s.date, s.rel, s.text)).collect();
    let picks: Picks = ask(&key, "Tu aides un photographe à retrouver ses photos. Chaque ligne : numéro | date | dossier et fichier | description.",
        vec![BetaContentBlockParam::text(format!("{text}\nDemande du photographe : « {query} ».\nRends les photos qui correspondent, les meilleures d'abord, 60 au plus. \
            Une couleur demandée pour un vêtement doit être celle du vêtement, pas du décor. Si rien ne correspond vraiment, rends les plus proches avec exact = faux ; rien du tout si aucune n'a de rapport."))]).await?.ok_or(NO)?;
    let mut seen = HashSet::new();
    let out: Vec<(Scene, bool)> = picks.photos.iter().filter(|p| seen.insert(p.line)).filter_map(|p| Some(((*list.get((p.line as usize).checked_sub(1)?)?).clone(), p.exact))).collect();
    work(move || Ok(found(&vols(), out.iter().map(|(s, e)| (s, *e)).collect()))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("s8-find-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn put(p: PathBuf) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, b"x").unwrap();
    }
    fn scene(rel: &str, date: &str, text: &str) -> Scene {
        Scene { vol: "d".into(), disk: "Kobayashi".into(), rel: rel.into(), size: 1, date: date.into(), text: text.into() }
    }

    #[test]
    fn names_ignore_accents_case_and_use_the_path() {
        let d = tmp("noms");
        put(d.join("PHOTOS/2025/Mariage Kouamé & Ama/DSC_0001.NEF"));
        put(d.join("PHOTOS/2025/Mariage Kouamé & Ama/DSC_0001.xmp"));
        put(d.join("PHOTOS/2024/Kouame portrait/CaptureOne/Cache/kouame.cop"));
        let look = |q: &str| {
            let mut v = Vec::new();
            names_in(&d, &words(q), &|| false, &mut |h| v.push(h));
            v.sort_by_key(|h| h.rank);
            v.into_iter().map(|h| (h.name, h.is_dir)).collect::<Vec<_>>()
        };
        assert_eq!(look("KOUAME"), [("Kouame portrait".to_string(), true), ("Mariage Kouamé & Ama".to_string(), true)]);
        assert_eq!(look("kouamé 2025"), [("Mariage Kouamé & Ama".to_string(), true)]);
        assert_eq!(look("dsc_0001"), [("DSC_0001.NEF".to_string(), false)]);
        assert!(look("stella").is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_folder_is_sampled_once() {
        let d = tmp("lot");
        for i in 0..100 {
            put(d.join(format!("Awa/A_{i:03}.NEF")));
            put(d.join(format!("Awa/A_{i:03}.JPG")));
        }
        put(d.join("Awa/film.MOV"));
        let vs = [Vol { id: "d".into(), disk: "D".into(), root: d.clone(), card: false }];
        let roots = [d.to_string_lossy().into_owned()];
        let p = plan(&vs, &roots, &[], &|| false);
        assert_eq!((p.photos, p.todo.len()), (100, 10));
        assert_eq!(p.todo.iter().map(|t| &t.rel).collect::<HashSet<_>>().len(), 10);
        let known: Vec<Scene> = p.todo.iter().map(|t| Scene { vol: t.vol.clone(), rel: t.rel.clone(), ..scene("", "", "x") }).collect();
        let p = plan(&vs, &roots, &known, &|| false);
        assert_eq!((p.known, p.todo.len()), (10, 0));
        assert!(locate(&vs, &known[0]).unwrap().exists());
        assert!(locate(&[], &known[0]).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn descriptions_survive_a_broken_line() {
        let d = tmp("fiche");
        let f = d.join("s.jsonl");
        append(&f, &[scene("a", "", "un")]).unwrap();
        std::fs::OpenOptions::new().append(true).open(&f).unwrap().write_all(b"{\"vol\":\"d\",\"re").unwrap();
        append(&f, &[scene("b", "", "deux"), scene("a", "", "trois")]).unwrap();
        let v = load(&f);
        assert_eq!(v.iter().map(|s| (s.rel.as_str(), s.text.as_str())).collect::<Vec<_>>(), [("a", "trois"), ("b", "deux")]);
        rewrite(&f, &v[1..]).unwrap();
        assert_eq!(load(&f).len(), 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_scene_is_found_by_words_and_by_date() {
        let all = [
            scene("PHOTOS/Awa/1.NEF", "2025-03-14", "Jeune femme en robe rouge debout sur la plage"),
            scene("PHOTOS/Awa/2.NEF", "2024-03-14", "Femme en robe rouge dans un studio à fond gris"),
            scene("PHOTOS/2025/Koffi/3.JPG", "", "Homme en costume bleu devant une église"),
            scene("PHOTOS/2025/Koffi/4.JPG", "", ""),
        ];
        let rel = |v: Vec<&Scene>| v.iter().map(|s| s.rel.rsplit('/').next().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(rel(by_words(&all, "une femme en rouge à la plage")), ["1.NEF"]);
        assert_eq!(rel(by_words(&all, "femme rouge mars 2024")), ["2.NEF"]);
        assert!(by_words(&all, "photo de la").is_empty());
        let w = |i: &[&[&str]], years: &[i32]| Wish { ideas: i.iter().map(|g| g.iter().map(|x| x.to_string()).collect()).collect(), years: years.to_vec(), months: vec![] };
        assert_eq!(rel(shortlist(&all, &w(&[&["femme", "fille"], &["mer", "plage"]], &[]), 9)), ["1.NEF", "2.NEF"]);
        assert_eq!(rel(shortlist(&all, &w(&[], &[2025]), 9)), ["1.NEF", "3.JPG"]);
    }
}

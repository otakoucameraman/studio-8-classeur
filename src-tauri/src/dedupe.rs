//! « Supprimer les doublons » : on cherche sur tout un disque les dossiers identiques et les
//! photos / vidéos présentes en plusieurs exemplaires, on montre la liste, puis on met les
//! exemplaires en trop à la corbeille.
//!
//! Règles de sécurité :
//! - rien n'est supprimé pendant la recherche ; la liste est d'abord montrée au photographe ;
//! - un doublon, c'est le même contenu (pas seulement le même nom) : juste avant la corbeille,
//!   chaque fichier est comparé OCTET PAR OCTET avec l'exemplaire gardé ;
//! - tout part à la corbeille (récupérable), jamais de suppression définitive ;
//! - un exemplaire est toujours gardé ; ceux d'une séance Capture One ou d'un catalogue
//!   Lightroom ne sont jamais retirés (leurs liens casseraient) ;
//! - les dossiers de travail (sélection, retouches, livraison, envoi) contiennent des copies
//!   voulues : leurs fichiers ne sont jamais retirés ni pris comme exemplaire à garder ;
//! - une photo dont les réglages (XMP…) diffèrent de ceux de l'exemplaire gardé reste en place ;
//! - Claude n'est pas appelé : la comparaison est exacte, locale et gratuite.

use crate::{diskorg, drives, projects, render};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// Début du fichier lu pour un premier tri (les petits fichiers sont lus en entier).
const HEAD: u64 = 64 * 1024;
/// Morceaux lus au milieu et à la fin pour les fichiers de même taille et même début.
const CHUNK: u64 = 256 * 1024;
/// Fichiers envoyés à la corbeille par paquet.
const TRASH_BATCH: usize = 100;
/// Lignes renvoyées à l'écran (les plus grosses d'abord) ; le reste est compté.
const MAX_ROWS: usize = 3000;
const MIB: u64 = 1024 * 1024;
const STOPPED: &str = "Arrêté.";

// ---------- parcours ----------

struct FRec {
    name: String,
    size: u64,
    /// Empreinte (taille + morceaux du contenu) : valable seulement si `known`.
    h: u64,
    known: bool,
    media: bool,
}

struct DRec {
    rel: String,
    parent: Option<usize>,
    kids: Vec<usize>,
    files: Vec<FRec>,
    /// Séance Capture One, catalogue ou dossier « CaptureOne » ici.
    managed: bool,
    /// Dossier « CaptureOne » ou plus bas.
    in_c1: bool,
    /// Contient quelque chose qu'on ne peut pas comparer (paquet de logiciel, dossier illisible
    /// ou caché avec des fichiers).
    opaque: bool,
    project: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    job: &'a str,
    phase: &'a str,
    done: usize,
    total: usize,
    current: String,
}

pub(crate) struct Prog<'a> {
    app: Option<&'a AppHandle>,
    job: &'a str,
    last: Instant,
}

impl<'a> Prog<'a> {
    pub(crate) fn new(app: Option<&'a AppHandle>, job: &'a str) -> Self {
        let now = Instant::now();
        Prog { app, job, last: now.checked_sub(Duration::from_secs(1)).unwrap_or(now) }
    }
    pub(crate) fn emit(&mut self, phase: &str, done: usize, total: usize, current: &str, force: bool) {
        let Some(app) = self.app else { return };
        if !force && self.last.elapsed() < Duration::from_millis(150) {
            return;
        }
        self.last = Instant::now();
        let _ = app.emit("dedupe-progress", Progress { job: self.job, phase, done, total, current: current.to_string() });
    }
}

fn hidden_file(name: &str) -> bool {
    diskorg::junk(name) || name.starts_with('.')
}

fn walk(root: &Path, job: &str, prog: &mut Prog, cats: &mut Vec<String>) -> Result<Vec<DRec>, String> {
    let cache = render::CACHE_DIR.get().cloned();
    let mut recs = vec![DRec { rel: String::new(), parent: None, kids: vec![], files: vec![], managed: false, in_c1: false, opaque: false, project: false }];
    let mut stack = vec![0usize];
    let (mut ndirs, mut nfiles) = (0usize, 0usize);
    while let Some(i) = stack.pop() {
        if diskorg::cancelled(job) {
            return Err(STOPPED.into());
        }
        let dir = diskorg::abs(root, &recs[i].rel);
        ndirs += 1;
        prog.emit("parcours", ndirs, 0, &recs[i].rel, false);
        let Ok(rd) = fs::read_dir(&dir) else {
            recs[i].opaque = true;
            continue;
        };
        let c1_here = diskorg::last_comp(&recs[i].rel).eq_ignore_ascii_case("CaptureOne");
        let mut subdirs: Vec<(String, bool)> = Vec::new();
        for e in rd {
            let Ok(e) = e else {
                recs[i].opaque = true;
                continue;
            };
            let name = e.file_name().to_string_lossy().into_owned();
            let Ok(t) = e.file_type() else {
                recs[i].opaque = true;
                continue;
            };
            if t.is_symlink() {
                continue;
            }
            if t.is_dir() {
                if cache.as_ref().is_some_and(|c| *c == e.path()) {
                    continue;
                }
                let ext = diskorg::ext_of(&name);
                if diskorg::PACKAGES.contains(&ext.as_str()) {
                    recs[i].opaque = true;
                    if ext == "cocatalog" || ext == "lrdata" {
                        recs[i].managed = true;
                    }
                    if ext == "cocatalog" {
                        let db = fs::read_dir(e.path()).into_iter().flatten().flatten().map(|x| x.file_name().to_string_lossy().into_owned()).find(|n| diskorg::ext_of(n) == "cocatalogdb");
                        cats.extend(db.map(|n| diskorg::join_rel(&diskorg::join_rel(&recs[i].rel, &name), &n)));
                    }
                    continue;
                }
                if diskorg::skip_dir(&name) {
                    // Dossier caché ou système : jamais lu. S'il contient des fichiers, le dossier
                    // parent ne peut pas être déclaré « identique » à un autre.
                    if i != 0 && diskorg::has_files(&e.path()) {
                        recs[i].opaque = true;
                    }
                    continue;
                }
                // Aperçus de Capture One : refaits tout seuls, jamais comparés.
                if c1_here && name.eq_ignore_ascii_case("Cache") {
                    continue;
                }
                let c1 = name.eq_ignore_ascii_case("CaptureOne");
                if c1 {
                    recs[i].managed = true;
                }
                subdirs.push((name, c1));
                continue;
            }
            if name == projects::FILE {
                recs[i].project = true;
                continue;
            }
            if hidden_file(&name) {
                continue;
            }
            let ext = diskorg::ext_of(&name);
            if ext == "lrcat" || ext == "cocatalogdb" {
                cats.push(diskorg::join_rel(&recs[i].rel, &name));
                recs[i].managed = true;
            } else if ext == "cosessiondb" {
                recs[i].managed = true;
            }
            let Ok(md) = e.metadata() else {
                recs[i].opaque = true;
                continue;
            };
            nfiles += 1;
            let media = !recs[i].in_c1 && diskorg::is_media(diskorg::kind_code(&name));
            recs[i].files.push(FRec { size: md.len(), h: 0, known: md.len() == 0, media, name });
        }
        subdirs.sort();
        for (name, c1) in subdirs {
            let k = recs.len();
            let in_c1 = recs[i].in_c1 || c1;
            recs.push(DRec { rel: diskorg::join_rel(&recs[i].rel, &name), parent: Some(i), kids: vec![], files: vec![], managed: false, in_c1, opaque: false, project: false });
            recs[i].kids.push(k);
            stack.push(k);
        }
    }
    prog.emit("parcours", ndirs, 0, &format!("{nfiles} fichiers"), true);
    Ok(recs)
}

// ---------- empreintes ----------

fn read_at(f: &mut fs::File, pos: u64, len: u64, buf: &mut Vec<u8>) -> std::io::Result<()> {
    buf.resize(len as usize, 0);
    f.seek(SeekFrom::Start(pos))?;
    f.read_exact(buf)
}

/// Empreinte du début (≤ 64 Ko). Un fichier plus petit est lu en entier.
fn head_hash(p: &Path, size: u64) -> Option<u64> {
    let mut f = fs::File::open(p).ok()?;
    let mut buf = Vec::new();
    read_at(&mut f, 0, size.min(HEAD), &mut buf).ok()?;
    Some(xxhash_rust::xxh3::xxh3_64(&buf))
}

/// Empreinte du milieu et de la fin (ou de tout le reste si le fichier est petit).
fn rest_hash(p: &Path, size: u64, head: u64) -> Option<u64> {
    let mut f = fs::File::open(p).ok()?;
    let mut buf = Vec::new();
    let mut h = xxhash_rust::xxh3::Xxh3::new();
    h.update(&head.to_le_bytes());
    if size <= HEAD + 2 * CHUNK {
        read_at(&mut f, HEAD, size - HEAD, &mut buf).ok()?;
        h.update(&buf);
    } else {
        let mid = HEAD + (size - HEAD - 2 * CHUNK) / 2;
        read_at(&mut f, mid, CHUNK, &mut buf).ok()?;
        h.update(&buf);
        read_at(&mut f, size - CHUNK, CHUNK, &mut buf).ok()?;
        h.update(&buf);
    }
    Some(h.digest())
}

/// Calcule `f(d, f)` pour chaque fichier de la liste, sur quelques fils. `None` : illisible.
fn hash_all(root: &Path, recs: &[DRec], todo: &[(usize, usize)], job: &str, prog: &mut Prog, done0: usize, total: usize, f: impl Fn(&Path, &FRec) -> Option<u64> + Sync) -> Result<Vec<Option<u64>>, String> {
    let next = AtomicUsize::new(0);
    let out: Vec<Mutex<Option<u64>>> = todo.iter().map(|_| Mutex::new(None)).collect();
    let stop = std::sync::atomic::AtomicBool::new(false);
    std::thread::scope(|s| {
        for _ in 0..4 {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                if i >= todo.len() || stop.load(Ordering::Relaxed) {
                    break;
                }
                let (d, fi) = todo[i];
                let fr = &recs[d].files[fi];
                let p = diskorg::abs(root, &recs[d].rel).join(&fr.name);
                *out[i].lock().unwrap_or_else(|e| e.into_inner()) = f(&p, fr);
            });
        }
        loop {
            let n = next.load(Ordering::Relaxed).min(todo.len());
            if n >= todo.len() {
                break;
            }
            if diskorg::cancelled(job) {
                stop.store(true, Ordering::Relaxed);
                break;
            }
            let (d, fi) = todo[n];
            prog.emit("comparaison", done0 + n, total, &diskorg::join_rel(&recs[d].rel, &recs[d].files[fi].name), false);
            std::thread::sleep(Duration::from_millis(60));
        }
    });
    if stop.load(Ordering::Relaxed) {
        return Err(STOPPED.into());
    }
    Ok(out.into_iter().map(|m| m.into_inner().unwrap_or_else(|e| e.into_inner())).collect())
}

fn fingerprints(root: &Path, recs: &mut [DRec], job: &str, prog: &mut Prog) -> Result<(), String> {
    // 1. Seuls les fichiers qui partagent leur taille avec un autre peuvent être des doublons.
    let mut by_size: HashMap<u64, Vec<(usize, usize)>> = HashMap::new();
    for (d, r) in recs.iter().enumerate() {
        for (f, fr) in r.files.iter().enumerate() {
            if fr.size > 0 {
                by_size.entry(fr.size).or_default().push((d, f));
            }
        }
    }
    let mut todo: Vec<(usize, usize)> = by_size.into_values().filter(|v| v.len() > 1).flatten().collect();
    todo.sort_unstable();
    let total = todo.len();
    let heads = hash_all(root, recs, &todo, job, prog, 0, total * 2, |p, fr| head_hash(p, fr.size))?;
    // 2. Même taille et même début : on lit aussi le milieu et la fin.
    let mut by_head: HashMap<(u64, u64), Vec<usize>> = HashMap::new();
    for (i, &(d, f)) in todo.iter().enumerate() {
        let Some(h) = heads[i] else { continue };
        let fr = &mut recs[d].files[f];
        fr.h = h;
        if fr.size <= HEAD {
            fr.known = true;
        } else {
            by_head.entry((fr.size, h)).or_default().push(i);
        }
    }
    let mut again: Vec<(usize, usize)> = by_head.into_values().filter(|v| v.len() > 1).flatten().map(|i| todo[i]).collect();
    again.sort_unstable();
    let rest = hash_all(root, recs, &again, job, prog, total, total + again.len(), |p, fr| rest_hash(p, fr.size, fr.h))?;
    for (&(d, f), h) in again.iter().zip(rest) {
        if let Some(h) = h {
            let fr = &mut recs[d].files[f];
            fr.h = h;
            fr.known = true;
        }
    }
    prog.emit("comparaison", 1, 1, "", true);
    Ok(())
}

// ---------- plan ----------

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DupFolder {
    pub id: u32,
    /// Dossier gardé.
    pub keep: String,
    /// Dossiers identiques, mis à la corbeille.
    pub remove: Vec<String>,
    /// Fichiers dans chaque exemplaire.
    pub files: usize,
    /// Place libérée (tous les exemplaires retirés).
    pub bytes: u64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DupBatch {
    pub id: u32,
    /// Dossier où sont les exemplaires en trop.
    pub dir: String,
    /// Dossier où sont les exemplaires gardés.
    pub keep_dir: String,
    pub files: usize,
    pub bytes: u64,
    pub samples: Vec<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub root: String,
    pub scanned_files: usize,
    pub scanned_bytes: u64,
    pub folders: Vec<DupFolder>,
    pub batches: Vec<DupBatch>,
    pub folders_total: usize,
    pub batches_total: usize,
    /// Fichiers à mettre à la corbeille (dossiers compris) et place libérée.
    pub files: usize,
    pub bytes: u64,
    /// Doublons laissés en place : tous les exemplaires servent à Capture One ou Lightroom.
    pub protected: usize,
    pub warnings: Vec<String>,
    pub ms: u64,
}

struct PFolder {
    id: u32,
    keep: String,
    remove: Vec<String>,
    files: usize,
    bytes: u64,
}

struct PBatch {
    id: u32,
    dir: String,
    keep_dir: String,
    /// (nom de l'exemplaire en trop, nom de l'exemplaire gardé).
    pairs: Vec<(String, String)>,
    bytes: u64,
}

struct Plan {
    root: PathBuf,
    folders: Vec<PFolder>,
    batches: Vec<PBatch>,
}

static LAST: Mutex<Option<Arc<Plan>>> = Mutex::new(None);

const COPY_WORDS: &[&str] = &["copie", "copy", "backup", "sauvegarde", "doublon", "duplicate", "ancien", "corbeille", "a trier", "à trier", "old", "tmp", "temp"];

/// Le nom fait penser à une copie : « X copie », « Backup », « IMG_1 (2) »…
fn copyish(name: &str) -> bool {
    let n = diskorg::fold(name);
    let stem = n.rsplit_once('.').map(|(s, _)| s).filter(|s| !s.is_empty()).unwrap_or(&n).trim_end();
    if stem.ends_with(')') {
        if let Some((_, num)) = stem.trim_end_matches(')').rsplit_once('(') {
            if !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()) {
                return true;
            }
        }
    }
    n.split(|c: char| !c.is_alphanumeric() && c != 'à').any(|w| COPY_WORDS.contains(&w)) || COPY_WORDS.iter().filter(|w| w.contains(' ')).any(|w| n.contains(w))
}

/// Note d'un dossier : plus elle est haute, plus on préfère y garder l'exemplaire.
/// Elle ne dépend que du chemin : deux dossiers ne se vident donc jamais l'un l'autre.
fn dir_score(l: &drives::Layout, rel: &str, project: bool) -> (bool, bool, bool) {
    let first = rel.split('/').next().unwrap_or("");
    let tree = !first.is_empty() && (diskorg::same(first, &l.photos) || diskorg::same(first, &l.videos));
    let copy = rel.split('/').any(copyish);
    (!copy, tree, project)
}

fn structural(l: &drives::Layout, rel: &str) -> bool {
    let c: Vec<&str> = rel.split('/').collect();
    c.len() <= 2 && (diskorg::same(c[0], &l.photos) || diskorg::same(c[0], &l.videos) || diskorg::same(c[0], diskorg::TRIAGE))
}

fn depth(rel: &str) -> usize {
    if rel.is_empty() { 0 } else { rel.split('/').count() }
}

fn build(root: &Path, recs: &[DRec], cats: &[String], warnings: &mut Vec<String>) -> (Plan, usize) {
    let n = recs.len();
    let l = diskorg::layout_of(root);

    // Dossiers utilisés par un catalogue (Lightroom / Capture One).
    let mut linked_set: HashSet<String> = HashSet::new();
    for cat in cats {
        let dir = diskorg::parent_rel(cat).to_string();
        match diskorg::catalog_folders(&diskorg::abs(root, cat)) {
            Ok(fs) => linked_set.extend(fs.iter().filter_map(|p| diskorg::catalog_rel(root, &dir, p)).map(|r| diskorg::fold(&r))),
            Err(_) => warnings.push(format!("Catalogue illisible : « {} ». Par prudence, vérifiez que les doublons listés ne lui servent pas.", diskorg::last_comp(cat))),
        }
    }

    // Vers le bas : dans une séance / un catalogue, utilisé par un catalogue, dans un projet.
    let mut managed = vec![false; n];
    let mut linked = vec![false; n];
    let mut project = vec![false; n];
    // Dans un dossier de travail (02_SELECTION…) ou dans le dossier à part des retouches et des vidéos
    // finales (PHOTOS RETOUCHEES, quel que soit son nom sur ce disque) : copies voulues.
    let mut work = vec![false; n];
    for d in 0..n {
        let apart = [&l.photo_exports, &l.video_exports].into_iter().any(|x| diskorg::same(x, &recs[d].rel));
        work[d] = (d != 0 && (apart || diskorg::is_work_copy(diskorg::last_comp(&recs[d].rel)))) || recs[d].parent.is_some_and(|p| work[p]);
        let p = recs[d].parent;
        managed[d] = recs[d].managed || p.is_some_and(|p| managed[p]);
        linked[d] = (d != 0 && linked_set.contains(&diskorg::fold(&recs[d].rel))) || p.is_some_and(|p| linked[p]);
        project[d] = recs[d].project || p.is_some_and(|p| project[p]);
    }
    // Vers le haut : contient de l'incomparable, contient un dossier utilisé par un catalogue.
    let mut opaque: Vec<bool> = recs.iter().map(|r| r.opaque).collect();
    let mut holds_linked = linked.clone();
    for d in (1..n).rev() {
        if let Some(p) = recs[d].parent {
            opaque[p] |= opaque[d];
            holds_linked[p] |= holds_linked[d];
        }
    }
    let score: Vec<(bool, bool, bool)> = (0..n).map(|d| dir_score(&l, &recs[d].rel, project[d])).collect();

    // Signature de chaque dossier (noms + contenu de tout ce qu'il contient).
    let mut sig: Vec<Option<(u64, usize, u64)>> = vec![None; n];
    for d in (0..n).rev() {
        if recs[d].opaque || recs[d].files.iter().any(|f| !f.known) {
            continue;
        }
        let mut items: Vec<(u8, String, u64, u64)> = recs[d].files.iter().map(|f| (0u8, diskorg::fold(&f.name), f.size, f.h)).collect();
        let (mut files, mut bytes) = (recs[d].files.len(), recs[d].files.iter().map(|f| f.size).sum::<u64>());
        let mut ok = true;
        for &k in &recs[d].kids {
            match sig[k] {
                None => {
                    ok = false;
                    break;
                }
                Some((_, 0, _)) => {} // sous-dossier vide : ne compte pas
                Some((h, f, b)) => {
                    items.push((1, diskorg::fold(diskorg::last_comp(&recs[k].rel)), b, h));
                    files += f;
                    bytes += b;
                }
            }
        }
        if !ok {
            continue;
        }
        items.sort();
        let mut h = xxhash_rust::xxh3::Xxh3::new();
        for (t, name, a, b) in &items {
            h.update(&[*t]);
            h.update(name.as_bytes());
            h.update(&[0]);
            h.update(&a.to_le_bytes());
            h.update(&b.to_le_bytes());
        }
        sig[d] = Some((h.digest(), files, bytes));
    }

    // --- dossiers identiques ---
    let mut groups: HashMap<(u64, usize, u64), Vec<usize>> = HashMap::new();
    for d in 1..n {
        if let Some(s) = sig[d] {
            if s.1 > 0 && s.2 > 0 && !recs[d].in_c1 && !work[d] {
                groups.entry(s).or_default().push(d);
            }
        }
    }
    let mut groups: Vec<((u64, usize, u64), Vec<usize>)> = groups.into_iter().filter(|(_, v)| v.len() > 1).collect();
    // Les plus gros d'abord : un dossier parent passe toujours avant ses sous-dossiers.
    groups.sort_by(|a, b| b.0 .2.cmp(&a.0 .2).then_with(|| a.1.iter().map(|&d| depth(&recs[d].rel)).min().cmp(&b.1.iter().map(|&d| depth(&recs[d].rel)).min())).then_with(|| a.1.cmp(&b.1)));
    // 0 : libre · 1 : dans un dossier gardé · 2 : dans un dossier retiré
    let mut state = vec![0u8; n];
    let mut member_below = vec![false; n];
    let mut folders: Vec<PFolder> = Vec::new();
    let inherit = |state: &[u8], d: usize| -> u8 {
        let mut cur = recs[d].parent;
        while let Some(p) = cur {
            if state[p] != 0 {
                return state[p];
            }
            cur = recs[p].parent;
        }
        0
    };
    for ((_, files, bytes), members) in groups {
        let mut keepers: Vec<usize> = Vec::new();
        let mut free: Vec<usize> = Vec::new();
        for &d in &members {
            if member_below[d] {
                continue;
            }
            match inherit(&state, d) {
                2 => {}
                1 => keepers.push(d),
                _ => {
                    let removable = !structural(&l, &recs[d].rel) && !holds_linked[d] && !recs[d].parent.is_some_and(|p| managed[p]);
                    if removable { free.push(d) } else { keepers.push(d) }
                }
            }
        }
        if keepers.len() + free.len() < 2 || free.is_empty() {
            continue;
        }
        let keep = match keepers.first() {
            Some(&k) => k,
            None => {
                let best = *free.iter().max_by(|&&a, &&b| score[a].cmp(&score[b]).then_with(|| diskorg::fold(&recs[b].rel).cmp(&diskorg::fold(&recs[a].rel)))).unwrap();
                free.retain(|&d| d != best);
                best
            }
        };
        if free.is_empty() {
            continue;
        }
        let mark = |state: &mut [u8], member_below: &mut [bool], d: usize, v: u8| {
            if state[d] == 0 {
                state[d] = v;
            }
            let mut cur = recs[d].parent;
            while let Some(p) = cur {
                member_below[p] = true;
                cur = recs[p].parent;
            }
        };
        if inherit(&state, keep) == 0 {
            mark(&mut state, &mut member_below, keep, 1);
        }
        for &d in &free {
            mark(&mut state, &mut member_below, d, 2);
        }
        free.sort_by_key(|&d| diskorg::fold(&recs[d].rel));
        folders.push(PFolder { id: folders.len() as u32, keep: recs[keep].rel.clone(), bytes: bytes * free.len() as u64, remove: free.iter().map(|&d| recs[d].rel.clone()).collect(), files });
    }
    // État hérité vers le bas (les fichiers d'un dossier retiré ne sont plus à traiter).
    let mut gone = vec![false; n];
    for d in 0..n {
        gone[d] = state[d] == 2 || recs[d].parent.is_some_and(|p| gone[p]);
    }

    // --- fichiers identiques ---
    let mut same: HashMap<(u64, u64), Vec<(usize, usize)>> = HashMap::new();
    for (d, r) in recs.iter().enumerate() {
        if gone[d] || work[d] {
            continue;
        }
        for (f, fr) in r.files.iter().enumerate() {
            if fr.media && fr.known && fr.size > 0 {
                same.entry((fr.size, fr.h)).or_default().push((d, f));
            }
        }
    }
    let mut protected = 0usize;
    let mut by_pair: BTreeMap<(usize, usize), (Vec<(String, String)>, u64)> = BTreeMap::new();
    for ((size, _), v) in same {
        if v.len() < 2 {
            continue;
        }
        let safe = |d: usize| managed[d] || linked[d];
        let name = |&(d, f): &(usize, usize)| &recs[d].files[f].name;
        let keep = match v.iter().find(|&&(d, _)| safe(d)) {
            Some(k) => *k,
            None => *v
                .iter()
                .max_by(|a, b| {
                    score[a.0]
                        .cmp(&score[b.0])
                        .then_with(|| diskorg::fold(&recs[b.0].rel).cmp(&diskorg::fold(&recs[a.0].rel)))
                        .then_with(|| copyish(name(b)).cmp(&copyish(name(a))))
                        .then_with(|| name(b).len().cmp(&name(a).len()))
                        .then_with(|| name(b).cmp(name(a)))
                })
                .unwrap(),
        };
        let extra: Vec<&(usize, usize)> = v.iter().filter(|&&x| x != keep && !safe(x.0)).collect();
        if extra.is_empty() {
            protected += 1;
            continue;
        }
        for &&(d, f) in &extra {
            let e = by_pair.entry((d, keep.0)).or_default();
            e.0.push((recs[d].files[f].name.clone(), recs[keep.0].files[keep.1].name.clone()));
            e.1 += size;
        }
    }
    let mut batches: Vec<PBatch> = by_pair
        .into_iter()
        .map(|((d, k), (mut pairs, bytes))| {
            pairs.sort();
            PBatch { id: 0, dir: recs[d].rel.clone(), keep_dir: recs[k].rel.clone(), pairs, bytes }
        })
        .collect();
    batches.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.dir.cmp(&b.dir)));
    for (i, b) in batches.iter_mut().enumerate() {
        b.id = i as u32;
    }
    folders.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.keep.cmp(&b.keep)));
    for (i, f) in folders.iter_mut().enumerate() {
        f.id = i as u32;
    }
    (Plan { root: root.to_path_buf(), folders, batches }, protected)
}

fn show(root: &Path, rel: &str) -> String {
    diskorg::abs(root, rel).to_string_lossy().into_owned()
}

/// Cherche les doublons du disque. Rien n'est modifié.
pub fn scan(app: Option<&AppHandle>, root: &Path, job: &str) -> Result<Report, String> {
    let started = Instant::now();
    if !root.is_dir() {
        return Err(format!("Disque introuvable : {}", root.display()));
    }
    let _work = diskorg::work_guard(root)?;
    let res = (|| {
        let mut prog = Prog::new(app, job);
        let mut cats = Vec::new();
        let mut recs = walk(root, job, &mut prog, &mut cats)?;
        fingerprints(root, &mut recs, job, &mut prog)?;
        let mut warnings = Vec::new();
        let (plan, protected) = build(root, &recs, &cats, &mut warnings);
        let rep = Report {
            root: root.to_string_lossy().into_owned(),
            scanned_files: recs.iter().map(|r| r.files.len()).sum(),
            scanned_bytes: recs.iter().flat_map(|r| r.files.iter()).map(|f| f.size).sum(),
            folders: plan.folders.iter().take(MAX_ROWS).map(|f| DupFolder { id: f.id, keep: show(root, &f.keep), remove: f.remove.iter().map(|r| show(root, r)).collect(), files: f.files, bytes: f.bytes }).collect(),
            batches: plan
                .batches
                .iter()
                .take(MAX_ROWS)
                .map(|b| DupBatch { id: b.id, dir: show(root, &b.dir), keep_dir: show(root, &b.keep_dir), files: b.pairs.len(), bytes: b.bytes, samples: b.pairs.iter().take(4).map(|p| p.0.clone()).collect() })
                .collect(),
            folders_total: plan.folders.len(),
            batches_total: plan.batches.len(),
            files: plan.folders.iter().map(|f| f.files * f.remove.len()).sum::<usize>() + plan.batches.iter().map(|b| b.pairs.len()).sum::<usize>(),
            bytes: plan.folders.iter().map(|f| f.bytes).sum::<u64>() + plan.batches.iter().map(|b| b.bytes).sum::<u64>(),
            protected,
            warnings,
            ms: started.elapsed().as_millis() as u64,
        };
        *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(plan));
        Ok(rep)
    })();
    diskorg::clear_cancel(job);
    res
}

// ---------- suppression ----------

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Skip {
    pub path: String,
    pub reason: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ApplyReport {
    /// Dossiers identiques mis à la corbeille.
    pub folders: usize,
    /// Fichiers mis à la corbeille (ceux des dossiers compris).
    pub files: usize,
    pub bytes: u64,
    /// Dossiers devenus vides, mis à la corbeille aussi.
    pub emptied: usize,
    /// Laissés en place, avec la raison (200 au plus).
    pub skipped: Vec<Skip>,
    pub skipped_count: usize,
    pub cancelled: bool,
}

/// Les deux chemins désignent-ils le même fichier (même emplacement, ou lien physique) ?
fn same_file(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let (Ok(x), Ok(y)) = (fs::metadata(a), fs::metadata(b)) {
            if x.dev() == y.dev() && x.ino() == y.ino() {
                return true;
            }
        }
    }
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => true, // dans le doute : on ne touche pas
    }
}

fn fill(f: &mut fs::File, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        match f.read(&mut buf[n..])? {
            0 => break,
            k => n += k,
        }
    }
    Ok(n)
}

struct Cx<'a> {
    root: &'a Path,
    job: &'a str,
    prog: Prog<'a>,
    done: u64,
    total: u64,
    buf_a: Vec<u8>,
    buf_b: Vec<u8>,
    rep: ApplyReport,
    journal: Option<fs::File>,
    trashed_any: bool,
}

impl Cx<'_> {
    fn skip(&mut self, path: &Path, reason: impl Into<String>) {
        self.rep.skipped_count += 1;
        if self.rep.skipped.len() < 200 {
            self.rep.skipped.push(Skip { path: path.to_string_lossy().into_owned(), reason: reason.into() });
        }
    }

    fn log(&mut self, removed: &Path, kept: &Path) {
        if let Some(j) = self.journal.as_mut() {
            let _ = writeln!(j, "{}\t{}\t{}", projects::now(), removed.display(), kept.display());
        }
    }

    /// Vrai si les deux fichiers ont exactement le même contenu. Erreur `STOPPED` si arrêté.
    fn identical(&mut self, a: &Path, b: &Path, count: bool) -> Result<(), String> {
        let (ma, mb) = match (fs::symlink_metadata(a), fs::symlink_metadata(b)) {
            (Ok(x), Ok(y)) => (x, y),
            (Err(_), _) => return Err("introuvable (déjà déplacé ou supprimé)".into()),
            (_, Err(_)) => return Err("l'exemplaire à garder est introuvable".into()),
        };
        if !ma.is_file() || !mb.is_file() {
            return Err("n'est plus un fichier ordinaire".into());
        }
        if ma.len() != mb.len() {
            return Err("a changé depuis la recherche (taille différente)".into());
        }
        if same_file(a, b) {
            return Err("c'est le même fichier que l'exemplaire gardé".into());
        }
        let mut fa = fs::File::open(a).map_err(|e| format!("illisible : {e}"))?;
        let mut fb = fs::File::open(b).map_err(|e| format!("exemplaire gardé illisible : {e}"))?;
        let name = a.strip_prefix(self.root).unwrap_or(a).to_string_lossy().into_owned();
        let mut since = 0u64;
        loop {
            let na = fill(&mut fa, &mut self.buf_a).map_err(|e| format!("illisible : {e}"))?;
            let nb = fill(&mut fb, &mut self.buf_b).map_err(|e| format!("exemplaire gardé illisible : {e}"))?;
            if na != nb || self.buf_a[..na] != self.buf_b[..nb] {
                return Err("contenu différent de l'exemplaire gardé".into());
            }
            if na == 0 {
                break;
            }
            if count {
                self.done += na as u64;
            }
            since += na as u64;
            if since >= 32 * MIB {
                since = 0;
                if diskorg::cancelled(self.job) {
                    return Err(STOPPED.into());
                }
            }
            self.prog.emit("suppression", (self.done / MIB) as usize, (self.total / MIB).max(1) as usize, &name, false);
        }
        Ok(())
    }
}

fn trash_paths(paths: &[PathBuf]) -> Result<(), String> {
    match trash::delete_all(paths) {
        Ok(()) => Ok(()),
        Err(e) => {
            #[cfg(target_os = "macos")]
            {
                // Le Finder a refusé (autorisation…) : on passe par le système, sans lui.
                use trash::macos::{DeleteMethod, TrashContextExtMacos};
                let mut c = trash::TrashContext::default();
                c.set_delete_method(DeleteMethod::NsFileManager);
                let left: Vec<&PathBuf> = paths.iter().filter(|p| p.exists()).collect();
                if c.delete_all(left).is_ok() {
                    return Ok(());
                }
            }
            Err(e.to_string())
        }
    }
}

/// Met à la corbeille ; rend les chemins qui y sont vraiment partis.
pub(crate) fn trash_checked(paths: &[PathBuf]) -> (Vec<PathBuf>, Option<String>) {
    if paths.is_empty() {
        return (vec![], None);
    }
    let mut err = trash_paths(paths).err();
    if err.is_some() && paths.len() > 1 {
        // Un élément bloque le paquet : on reprend un par un.
        for p in paths.iter().filter(|p| p.exists()) {
            if let Err(e) = trash_paths(std::slice::from_ref(p)) {
                err = Some(e);
            }
        }
    }
    let gone: Vec<PathBuf> = paths.iter().filter(|p| fs::symlink_metadata(p).is_err()).cloned().collect();
    let err = if gone.len() == paths.len() { None } else { err.or(Some("refusé par le système".into())) };
    (gone, err)
}

/// Tout ce que contient un dossier (noms relatifs comparables -> chemin, taille), selon les
/// mêmes règles que la recherche. Erreur s'il contient quelque chose qu'on ne peut pas comparer.
fn listing(dir: &Path) -> Result<BTreeMap<String, (PathBuf, u64)>, String> {
    fn go(dir: &Path, prefix: &str, c1: bool, out: &mut BTreeMap<String, (PathBuf, u64)>) -> Result<(), String> {
        let rd = fs::read_dir(dir).map_err(|_| "un sous-dossier est illisible".to_string())?;
        for e in rd {
            let e = e.map_err(|_| "un sous-dossier est illisible".to_string())?;
            let name = e.file_name().to_string_lossy().into_owned();
            let t = e.file_type().map_err(|_| "un élément est illisible".to_string())?;
            if t.is_symlink() {
                continue;
            }
            let key = diskorg::join_rel(prefix, &diskorg::fold(&name));
            if t.is_dir() {
                if diskorg::PACKAGES.contains(&diskorg::ext_of(&name).as_str()) {
                    return Err(format!("contient une bibliothèque de logiciel (« {name} »)"));
                }
                if diskorg::skip_dir(&name) {
                    if diskorg::has_files(&e.path()) {
                        return Err(format!("contient un dossier caché avec des fichiers (« {name} »)"));
                    }
                    continue;
                }
                if c1 && name.eq_ignore_ascii_case("Cache") {
                    continue;
                }
                go(&e.path(), &key, name.eq_ignore_ascii_case("CaptureOne"), out)?;
                continue;
            }
            if name == projects::FILE || hidden_file(&name) {
                continue;
            }
            let size = e.metadata().map_err(|_| "un fichier est illisible".to_string())?.len();
            if out.insert(key, (e.path(), size)).is_some() {
                return Err("deux fichiers portent le même nom".into());
            }
        }
        Ok(())
    }
    let mut out = BTreeMap::new();
    go(dir, "", dir.file_name().is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case("CaptureOne")), &mut out)?;
    Ok(out)
}

/// Chemin relatif sûr (pas de « .. », pas vide) -> chemin sur le disque.
pub(crate) fn safe_abs(root: &Path, rel: &str) -> Option<PathBuf> {
    if rel.is_empty() || rel.split('/').any(|c| c.is_empty() || c == "." || c == "..") {
        return None;
    }
    Some(diskorg::abs(root, rel))
}

fn nested(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x.starts_with(&y) || y.starts_with(&x),
        _ => true,
    }
}

/// Vérifie que `remove` est toujours la copie exacte de `keep` ; rend (fichiers, octets).
fn verify_folder(cx: &mut Cx, keep: &Path, remove: &Path) -> Result<(usize, u64), String> {
    let (mk, mr) = (fs::symlink_metadata(keep), fs::symlink_metadata(remove));
    if !mr.is_ok_and(|m| m.is_dir()) {
        return Err("introuvable (déjà déplacé ou supprimé)".into());
    }
    if !mk.is_ok_and(|m| m.is_dir()) {
        return Err("le dossier à garder est introuvable".into());
    }
    if nested(keep, remove) {
        return Err("les deux dossiers sont l'un dans l'autre".into());
    }
    let (a, b) = (listing(remove)?, listing(keep).map_err(|e| format!("le dossier gardé {e}"))?);
    if a.is_empty() || a.len() != b.len() || a.iter().zip(b.iter()).any(|((ka, (_, sa)), (kb, (_, sb)))| ka != kb || sa != sb) {
        return Err("n'est plus identique au dossier gardé".into());
    }
    let mut bytes = 0;
    for ((_, (pa, sa)), (_, (pb, _))) in a.iter().zip(b.iter()) {
        if *sa > 0 {
            cx.identical(pa, pb, true)?;
        }
        bytes += sa;
    }
    Ok((a.len(), bytes))
}

/// Les fichiers compagnons (XMP…) de `name` présents dans `names` (noms comparables -> vrai nom).
fn sidecars_of(name: &str, names: &HashMap<String, String>) -> Vec<(String, &'static str, bool)> {
    let full = diskorg::fold(name);
    let stem = full.rsplit_once('.').map(|(s, _)| s.to_string()).unwrap_or_else(|| full.clone());
    let mut out = Vec::new();
    for ext in diskorg::SIDECAR_EXT {
        for (base, on_full) in [(&stem, false), (&full, true)] {
            if let Some(real) = names.get(&format!("{base}{ext}")) {
                if !real.eq_ignore_ascii_case(name) {
                    out.push((real.clone(), *ext, on_full));
                }
            }
        }
    }
    out
}

fn names_in(dir: &Path) -> HashMap<String, String> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .map(|n| (diskorg::fold(&n), n))
        .collect()
}

fn stem_of(name: &str) -> String {
    let f = diskorg::fold(name);
    f.rsplit_once('.').map(|(s, _)| s.to_string()).unwrap_or(f)
}

fn is_sidecar(name: &str) -> bool {
    let f = diskorg::fold(name);
    diskorg::SIDECAR_EXT.iter().any(|e| f.ends_with(e))
}

fn apply_batch(cx: &mut Cx, b: &PBatch) -> Result<(), String> {
    let (Some(rd), Some(kd)) = (safe_abs_or_root(cx.root, &b.dir), safe_abs_or_root(cx.root, &b.keep_dir)) else { return Ok(()) };
    let rnames = names_in(&rd);
    let knames = names_in(&kd);
    let mut pending: Vec<(PathBuf, PathBuf, u64)> = Vec::new();
    // Compagnons vérifiés identiques : (nom dans le dossier, chemin gardé).
    let mut side_ok: Vec<(String, PathBuf)> = Vec::new();
    let mut removed: HashSet<String> = HashSet::new();
    let mut stopped = false;
    let flush = |cx: &mut Cx, pending: &mut Vec<(PathBuf, PathBuf, u64)>, removed: &mut HashSet<String>| -> Result<(), String> {
        let paths: Vec<PathBuf> = pending.iter().map(|p| p.0.clone()).collect();
        let (gone, err) = trash_checked(&paths);
        let gone: HashSet<&PathBuf> = gone.iter().collect();
        for (r, k, size) in pending.iter() {
            if gone.contains(r) {
                cx.rep.files += 1;
                cx.rep.bytes += size;
                cx.trashed_any = true;
                cx.log(r, k);
                removed.insert(diskorg::fold(&r.file_name().unwrap_or_default().to_string_lossy()));
            } else {
                cx.skip(r, format!("impossible de mettre à la corbeille : {}", err.clone().unwrap_or_default()));
            }
        }
        let failed_all = !pending.is_empty() && gone.is_empty();
        pending.clear();
        if failed_all && !cx.trashed_any {
            return Err(format!("Impossible de mettre à la corbeille sur ce disque : {}. Rien n'a été supprimé.", err.unwrap_or_default()));
        }
        Ok(())
    };
    for (rn, kn) in &b.pairs {
        if diskorg::cancelled(cx.job) {
            stopped = true;
            break;
        }
        let (rp, kp) = (rd.join(rn), kd.join(kn));
        let size = fs::symlink_metadata(&rp).map(|m| m.len()).unwrap_or(0);
        // Réglages : si la photo en trop a un compagnon que l'exemplaire gardé n'a pas à
        // l'identique, elle porte un travail unique : elle reste.
        let mut sides: Vec<(String, PathBuf)> = Vec::new();
        let mut keep_it = None;
        for (real, ext, on_full) in sidecars_of(rn, &rnames) {
            let kbase = if on_full { diskorg::fold(kn) } else { stem_of(kn) };
            match knames.get(&format!("{kbase}{ext}")) {
                Some(kreal) => match cx.identical(&rd.join(&real), &kd.join(kreal), false) {
                    Ok(()) => sides.push((real, kd.join(kreal))),
                    Err(e) if e == STOPPED => {
                        stopped = true;
                        break;
                    }
                    Err(_) => keep_it = Some(format!("gardé : ses réglages (« {real} ») diffèrent de ceux de l'exemplaire conservé")),
                },
                None => keep_it = Some(format!("gardé : ses réglages (« {real} ») n'existent pas à côté de l'exemplaire conservé")),
            }
        }
        if stopped {
            break;
        }
        if let Some(why) = keep_it {
            cx.done += size;
            cx.skip(&rp, why);
            continue;
        }
        match cx.identical(&rp, &kp, true) {
            Ok(()) => {
                pending.push((rp, kp, size));
                side_ok.extend(sides);
            }
            Err(e) if e == STOPPED => {
                stopped = true;
                break;
            }
            Err(e) => cx.skip(&rp, e),
        }
        if pending.len() >= TRASH_BATCH {
            flush(cx, &mut pending, &mut removed)?;
        }
    }
    flush(cx, &mut pending, &mut removed)?;
    // Compagnons devenus orphelins (plus aucune photo du même nom dans le dossier).
    if !removed.is_empty() && !side_ok.is_empty() {
        let left: HashSet<String> = rnames.iter().filter(|(k, v)| !removed.contains(*k) && !is_sidecar(v)).map(|(_, v)| stem_of(v)).collect();
        let mut seen = HashSet::new();
        let orphans: Vec<(PathBuf, PathBuf)> = side_ok
            .into_iter()
            .filter(|(real, _)| seen.insert(diskorg::fold(real)))
            .filter(|(real, _)| {
                let f = diskorg::fold(real);
                let base = diskorg::SIDECAR_EXT.iter().find_map(|e| f.strip_suffix(e)).unwrap_or(&f).to_string();
                // « DSC_1.xmp » sert à DSC_1.* ; « DSC_1.NEF.xmp » sert à DSC_1.NEF.
                !left.contains(&base) && !left.contains(&stem_of(&base)) && !rnames.iter().any(|(k, _)| *k == base && !removed.contains(k))
            })
            .map(|(real, k)| (rd.join(real), k))
            .collect();
        let (gone, _) = trash_checked(&orphans.iter().map(|o| o.0.clone()).collect::<Vec<_>>());
        for (r, k) in orphans.iter().filter(|o| gone.contains(&o.0)) {
            cx.log(r, k);
        }
    }
    if stopped {
        return Err(STOPPED.into());
    }
    Ok(())
}

fn safe_abs_or_root(root: &Path, rel: &str) -> Option<PathBuf> {
    if rel.is_empty() { Some(root.to_path_buf()) } else { safe_abs(root, rel) }
}

/// Dossiers vidés par la suppression (hors PHOTOS / VIDEOS) : à la corbeille eux aussi.
fn remove_emptied(root: &Path, dirs: &[String]) -> usize {
    let l = diskorg::layout_of(root);
    let mut tops: Vec<String> = Vec::new();
    for d in dirs {
        let mut cur = d.clone();
        let mut top: Option<String> = None;
        while !cur.is_empty() {
            let first = cur.split('/').next().unwrap_or("");
            if diskorg::same(first, &l.photos) || diskorg::same(first, &l.videos) || diskorg::same(first, diskorg::TRIAGE) || first == drives::MARKER_DIR {
                break;
            }
            let p = diskorg::abs(root, &cur);
            if !p.is_dir() || diskorg::has_files(&p) {
                break;
            }
            top = Some(cur.clone());
            cur = diskorg::parent_rel(&cur).to_string();
        }
        if let Some(t) = top {
            if !tops.iter().any(|o| *o == t || t.starts_with(&format!("{o}/"))) {
                tops.retain(|o| !o.starts_with(&format!("{t}/")));
                tops.push(t);
            }
        }
    }
    tops.iter().filter(|t| trash::delete(diskorg::abs(root, t)).is_ok()).count()
}

/// Met à la corbeille les doublons de la dernière recherche, sauf les lignes décochées.
pub fn apply(app: Option<&AppHandle>, store: Option<&Path>, root: &Path, job: &str, skip_folders: &[u32], skip_batches: &[u32]) -> Result<ApplyReport, String> {
    let plan = LAST.lock().unwrap_or_else(|e| e.into_inner()).clone().filter(|p| p.root == root).ok_or("La liste des doublons n'est plus à jour : relancez la recherche.")?;
    if !root.is_dir() {
        return Err(format!("Disque introuvable : {}", root.display()));
    }
    let _work = diskorg::work_guard(root)?;
    let _busy = diskorg::exclusive_guard(root, std::time::Duration::from_secs(5))?;
    // La liste ne sert qu'une fois : après, le disque a changé.
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = None;
    let (sf, sb): (HashSet<u32>, HashSet<u32>) = (skip_folders.iter().copied().collect(), skip_batches.iter().copied().collect());
    let folders: Vec<&PFolder> = plan.folders.iter().filter(|f| !sf.contains(&f.id)).collect();
    let batches: Vec<&PBatch> = plan.batches.iter().filter(|b| !sb.contains(&b.id)).collect();
    let journal = store.and_then(|s| {
        let dir = s.join(diskorg::drive_key(root));
        fs::create_dir_all(&dir).ok()?;
        fs::OpenOptions::new().create(true).append(true).open(dir.join("doublons.tsv")).ok()
    });
    let mut cx = Cx {
        root,
        job,
        prog: Prog::new(app, job),
        done: 0,
        total: folders.iter().map(|f| f.bytes).sum::<u64>() + batches.iter().map(|b| b.bytes).sum::<u64>(),
        buf_a: vec![0; MIB as usize],
        buf_b: vec![0; MIB as usize],
        rep: ApplyReport::default(),
        journal,
        trashed_any: false,
    };
    let res = (|| -> Result<(), String> {
        for f in &folders {
            let Some(keep) = safe_abs(root, &f.keep) else { continue };
            for r in &f.remove {
                if diskorg::cancelled(job) {
                    return Err(STOPPED.into());
                }
                let Some(rem) = safe_abs(root, r) else { continue };
                let before = cx.done;
                match verify_folder(&mut cx, &keep, &rem) {
                    Ok((n, bytes)) => match {
                        // Fiche du projet (notes, galerie en ligne) : passe au dossier gardé s'il n'en a pas.
                        let (a, b) = (rem.join(projects::FILE), keep.join(projects::FILE));
                        if a.is_file() && !b.exists() {
                            let _ = fs::copy(&a, &b);
                        }
                        trash_checked(std::slice::from_ref(&rem))
                    } {
                        (gone, _) if !gone.is_empty() => {
                            cx.rep.folders += 1;
                            cx.rep.files += n;
                            cx.rep.bytes += bytes;
                            cx.trashed_any = true;
                            cx.log(&rem, &keep);
                        }
                        (_, err) => {
                            let e = err.unwrap_or_default();
                            if !cx.trashed_any {
                                return Err(format!("Impossible de mettre à la corbeille sur ce disque : {e}. Rien n'a été supprimé."));
                            }
                            cx.skip(&rem, format!("impossible de mettre à la corbeille : {e}"));
                        }
                    },
                    Err(e) if e == STOPPED => return Err(e),
                    Err(e) => {
                        cx.done = before + f.bytes / f.remove.len().max(1) as u64;
                        cx.skip(&rem, e);
                    }
                }
            }
        }
        for b in &batches {
            if diskorg::cancelled(job) {
                return Err(STOPPED.into());
            }
            apply_batch(&mut cx, b)?;
        }
        Ok(())
    })();
    diskorg::clear_cancel(job);
    match res {
        Ok(()) => {}
        Err(e) if e == STOPPED => cx.rep.cancelled = true,
        Err(e) => return Err(e),
    }
    let dirs: Vec<String> = batches.iter().map(|b| b.dir.clone()).filter(|d| !d.is_empty()).collect();
    cx.rep.emptied = remove_emptied(root, &dirs);
    cx.prog.emit("suppression", 1, 1, "", true);
    Ok(cx.rep)
}

// ---------- commandes ----------

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// Cherche les doublons du disque (rien n'est modifié).
#[tauri::command]
pub async fn dedupe_scan(app: AppHandle, root: String, job: String) -> Result<Report, String> {
    blocking(move || scan(Some(&app), Path::new(&root), &job)).await
}

/// Met les doublons trouvés à la corbeille, sauf les lignes décochées.
#[tauri::command]
pub async fn dedupe_apply(app: AppHandle, root: String, job: String, skip_folders: Vec<u32>, skip_batches: Vec<u32>) -> Result<ApplyReport, String> {
    let store = diskorg::store(&app).ok();
    blocking(move || apply(Some(&app), store.as_deref(), Path::new(&root), &job, &skip_folders, &skip_batches)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("s8-dedupe-{tag}-{}", std::process::id())).join("disque");
        let _ = fs::remove_dir_all(d.parent().unwrap());
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// Contenu reproductible : `len` octets tirés de `seed`.
    fn bytes(seed: u8, len: usize) -> Vec<u8> {
        (0..len).map(|i| (i as u32).wrapping_mul(2654435761).wrapping_add(seed as u32 * 97).to_le_bytes()[(i % 3) + 1] ^ seed).collect()
    }

    fn put(root: &Path, rel: &str, data: &[u8]) {
        let p = diskorg::abs(root, rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, data).unwrap();
    }

    fn rels(root: &Path, v: &[String]) -> Vec<String> {
        v.iter().map(|p| Path::new(p).strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/")).collect()
    }

    fn rel(root: &Path, p: &str) -> String {
        Path::new(p).strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/")
    }

    #[test]
    fn copyish_names() {
        for n in ["Kone copie", "Backup 2024", "IMG_1 (2).JPG", "Sauvegarde iPhone", "à trier", "Dossier - Copy"] {
            assert!(copyish(n), "{n}");
        }
        for n in ["Kone & Sarah", "PHOTOS", "Temple", "Photocopies", "IMG_1.JPG", "Mariage (Assinie)"] {
            assert!(!copyish(n), "{n}");
        }
    }

    #[test]
    fn identical_folders_are_grouped_and_the_copy_goes() {
        let root = tmp("dossiers");
        for d in ["WEDDING/Kone", "WEDDING/Kone copie"] {
            put(&root, &format!("{d}/DSC_1.NEF"), &bytes(1, 300_000));
            put(&root, &format!("{d}/DSC_2.NEF"), &bytes(2, 1_200_000));
            put(&root, &format!("{d}/sel/DSC_2.xmp"), b"<x>5 etoiles</x>");
            put(&root, &format!("{d}/.DS_Store"), d.as_bytes()); // ignoré
        }
        // Même taille, même début, fin différente : pas un doublon.
        let mut other = bytes(2, 1_200_000);
        *other.last_mut().unwrap() ^= 0xff;
        put(&root, "Divers/DSC_2.NEF", &other);

        let r = scan(None, &root, "t1").unwrap();
        assert_eq!(r.folders_total, 1, "{r:#?}");
        assert_eq!(rel(&root, &r.folders[0].keep), "WEDDING/Kone");
        assert_eq!(rels(&root, &r.folders[0].remove), ["WEDDING/Kone copie"]);
        assert_eq!(r.folders[0].files, 3);
        assert_eq!(r.batches_total, 0, "{r:#?}");
        assert_eq!(r.files, 3);

        let a = apply(None, None, &root, "t1", &[], &[]).unwrap();
        assert_eq!((a.folders, a.files, a.skipped_count), (1, 3, 0), "{a:#?}");
        assert!(!root.join("WEDDING/Kone copie").exists());
        assert!(root.join("WEDDING/Kone/DSC_1.NEF").exists() && root.join("WEDDING/Kone/sel/DSC_2.xmp").exists());
        assert!(root.join("Divers/DSC_2.NEF").exists());
        // La liste ne sert qu'une fois.
        assert!(apply(None, None, &root, "t1", &[], &[]).is_err());
    }

    #[test]
    fn loose_files_go_and_the_tidy_copy_stays() {
        let root = tmp("fichiers");
        let (a, b, c) = (bytes(3, 90_000), bytes(4, 70_000), bytes(5, 10_000));
        put(&root, "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/IMG_1.JPG", &a);
        put(&root, "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/IMG_2.JPG", &b);
        put(&root, "Sauvegarde/IMG_1.JPG", &a);
        put(&root, "Sauvegarde/IMG_2.JPG", &b);
        put(&root, "Sauvegarde/IMG_3.JPG", &c); // unique : reste
        put(&root, "Vrac/autre nom.JPG", &a);
        put(&root, "Vrac/notes.txt", b"pas une photo");
        put(&root, "Vrac2/notes.txt", b"pas une photo"); // les documents ne sont pas traités fichier par fichier… mais le dossier identique, si
        let r = scan(None, &root, "t2").unwrap();
        assert_eq!(r.folders_total, 0, "{r:#?}");
        assert_eq!(r.batches_total, 2, "{r:#?}");
        for b in &r.batches {
            assert_eq!(rel(&root, &b.keep_dir), "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre");
        }
        assert_eq!(r.files, 3);
        // On décoche « Vrac ».
        let vrac = r.batches.iter().find(|b| rel(&root, &b.dir) == "Vrac").unwrap().id;
        let a = apply(None, None, &root, "t2", &[], &[vrac]).unwrap();
        assert_eq!((a.folders, a.files, a.skipped_count), (0, 2, 0), "{a:#?}");
        assert!(root.join("Vrac/autre nom.JPG").exists());
        assert!(!root.join("Sauvegarde/IMG_1.JPG").exists() && !root.join("Sauvegarde/IMG_2.JPG").exists());
        assert!(root.join("Sauvegarde/IMG_3.JPG").exists());
        assert!(root.join("PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/IMG_1.JPG").exists());
    }

    #[test]
    fn two_folders_never_empty_each_other() {
        let root = tmp("croise");
        for i in 0..6u8 {
            let d = bytes(10 + i, 5_000 + i as usize);
            put(&root, &format!("A/IMG_{i}.JPG"), &d);
            put(&root, &format!("B/IMG_{i}.JPG"), &d);
        }
        put(&root, "A/seul.JPG", &bytes(40, 999));
        put(&root, "B/unique.JPG", &bytes(41, 998));
        let r = scan(None, &root, "t3").unwrap();
        assert_eq!(r.batches_total, 1, "{r:#?}");
        assert_eq!((rel(&root, &r.batches[0].dir), rel(&root, &r.batches[0].keep_dir)), ("B".into(), "A".into()));
        assert_eq!(r.batches[0].files, 6);
    }

    #[test]
    fn capture_one_and_changed_files_are_left_alone() {
        let root = tmp("proteges");
        let (a, b) = (bytes(50, 80_000), bytes(51, 81_000));
        // Séance Capture One : jamais vidée, même si son nom ressemble à une copie.
        put(&root, "Session copie/Session.cosessiondb", b"db");
        put(&root, "Session copie/Capture/A.NEF", &a);
        put(&root, "Session copie/Capture/CaptureOne/Settings/A.NEF.cos", b"reglages");
        put(&root, "Autre/A.NEF", &a);
        // Deux séances avec la même photo : on ne touche à aucune.
        put(&root, "Session 2/S2.cosessiondb", b"db2");
        put(&root, "Session 2/Capture/B.NEF", &b);
        put(&root, "Session 3/S3.cosessiondb", b"db3");
        put(&root, "Session 3/Capture/B.NEF", &b);
        // Réglages différents : la photo en trop reste.
        let c = bytes(52, 60_000);
        put(&root, "Garde/C.NEF", &c);
        put(&root, "Garde/C.xmp", b"<x>3 etoiles</x>");
        put(&root, "Zone copie/C.NEF", &c);
        put(&root, "Zone copie/C.xmp", b"<x>5 etoiles</x>");
        // Réglages identiques : la photo part, son XMP orphelin aussi, le dossier vidé aussi.
        let d = bytes(53, 61_000);
        put(&root, "Garde/D.NEF", &d);
        put(&root, "Garde/D.xmp", b"<x>d</x>");
        put(&root, "Vide ensuite copie/D.NEF", &d);
        put(&root, "Vide ensuite copie/D.xmp", b"<x>d</x>");
        // Modifié après la recherche : reste.
        let e = bytes(54, 62_000);
        put(&root, "Garde/E.JPG", &e);
        put(&root, "Zone copie/E.JPG", &e);

        let r = scan(None, &root, "t4").unwrap();
        assert_eq!(r.folders_total, 0, "{r:#?}");
        assert_eq!(r.protected, 1, "{r:#?}");
        let dirs: Vec<String> = r.batches.iter().map(|b| rel(&root, &b.dir)).collect();
        assert!(dirs.contains(&"Autre".to_string()) && dirs.contains(&"Zone copie".to_string()) && dirs.contains(&"Vide ensuite copie".to_string()), "{dirs:?}");
        assert!(!dirs.iter().any(|d| d.starts_with("Session")), "{dirs:?}");

        let mut e2 = e.clone();
        e2[30_000] ^= 1;
        put(&root, "Zone copie/E.JPG", &e2);
        let a = apply(None, None, &root, "t4", &[], &[]).unwrap();
        assert!(root.join("Session copie/Capture/A.NEF").exists() && !root.join("Autre").exists(), "{a:#?}");
        assert!(root.join("Session 2/Capture/B.NEF").exists() && root.join("Session 3/Capture/B.NEF").exists());
        assert!(root.join("Zone copie/C.NEF").exists() && root.join("Zone copie/C.xmp").exists(), "{a:#?}");
        assert!(root.join("Zone copie/E.JPG").exists(), "{a:#?}");
        assert!(!root.join("Vide ensuite copie").exists(), "{a:#?}");
        assert!(root.join("Garde/D.NEF").exists() && root.join("Garde/D.xmp").exists() && root.join("Garde/E.JPG").exists());
        assert_eq!((a.files, a.skipped_count), (2, 2), "{a:#?}");
        assert!(a.emptied >= 1, "{a:#?}");
    }

    #[test]
    fn selection_and_delivery_copies_are_never_duplicates() {
        let root = tmp("travail");
        let p = "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre";
        for i in 0..3u8 {
            put(&root, &format!("{p}/DSC_{i}.NEF"), &bytes(70 + i, 9_000 + i as usize));
        }
        put(&root, &format!("{p}/02_SELECTION/DSC_1.NEF"), &bytes(71, 9_001));
        put(&root, &format!("{p}/04_LIVRAISON/DSC_1.jpg"), &bytes(80, 7_000));
        put(&root, &format!("{p}/Livraison HD/DSC_1.jpg"), &bytes(80, 7_000));
        let r = scan(None, &root, "t6").unwrap();
        assert_eq!((r.folders_total, r.batches_total), (0, 0), "{r:#?}");
        // Une copie complète du projet, dossiers de travail compris, reste un doublon ; sa fiche est reprise.
        for f in ["DSC_0.NEF", "DSC_1.NEF", "DSC_2.NEF", "02_SELECTION/DSC_1.NEF", "04_LIVRAISON/DSC_1.jpg", "Livraison HD/DSC_1.jpg"] {
            let data = fs::read(diskorg::abs(&root, &format!("{p}/{f}"))).unwrap();
            put(&root, &format!("Sauvegarde/Awa/{f}"), &data);
        }
        put(&root, &format!("Sauvegarde/Awa/{}", projects::FILE), b"{}");
        let r = scan(None, &root, "t6").unwrap();
        assert_eq!((r.folders_total, r.batches_total), (1, 0), "{r:#?}");
        let a = apply(None, None, &root, "t6", &[], &[]).unwrap();
        assert_eq!((a.folders, a.skipped_count), (1, 0), "{a:#?}");
        assert!(diskorg::abs(&root, &format!("{p}/02_SELECTION/DSC_1.NEF")).is_file() && diskorg::abs(&root, &format!("{p}/DSC_1.NEF")).is_file());
        assert!(diskorg::abs(&root, p).join(projects::FILE).is_file() && !root.join("Sauvegarde/Awa").exists());
    }

    /// Retouches et vidéos finales à part : jamais proposées, même si le même fichier traîne ailleurs.
    #[test]
    fn retouches_apart_are_never_duplicates() {
        for (i, (photo, video)) in [("PHOTOS RETOUCHEES", "VIDEOS EXPORTEES"), ("PRESTATIONS", "FILMS")].into_iter().enumerate() {
            let root = tmp(&format!("retouches{i}"));
            let mut c = crate::drives::register(&root, "B", "baladeur").unwrap();
            c.layout.photo_exports = photo.into();
            c.layout.video_exports = video.into();
            crate::drives::write_config(&root, &c).unwrap();
            let apart = format!("{photo}/2026/Décembre/Awa - 12 décembre");
            for k in 0..3u8 {
                let data = bytes(90 + k, 8_000 + k as usize);
                put(&root, &format!("{apart}/DSC_{k}.jpg"), &data);
                // Même dossier de retouches ailleurs, et les mêmes photos en vrac.
                put(&root, &format!("Bureau/Awa retouches/DSC_{k}.jpg"), &data);
                put(&root, &format!("Vrac/DSC_{k}.jpg"), &data);
            }
            put(&root, "Vrac/autre.jpg", &bytes(99, 3_000));
            put(&root, &format!("{video}/2026/Décembre/Awa - 12 décembre/film.mp4"), &bytes(95, 9_500));
            put(&root, "Bureau/film.mp4", &bytes(95, 9_500));
            let r = scan(None, &root, &format!("t7{i}")).unwrap();
            let gone: Vec<&String> = r.folders.iter().flat_map(|f| f.remove.iter()).chain(r.batches.iter().map(|b| &b.dir)).collect();
            assert!(gone.iter().all(|g| !g.contains(photo) && !g.contains(video)), "{gone:?}");
            apply(None, None, &root, &format!("t7{i}"), &[], &[]).unwrap();
            for k in 0..3 {
                assert!(diskorg::abs(&root, &format!("{apart}/DSC_{k}.jpg")).is_file());
            }
            assert!(diskorg::abs(&root, &format!("{video}/2026/Décembre/Awa - 12 décembre/film.mp4")).is_file());
        }
    }

    #[test]
    fn nested_identical_folders_keep_one_full_copy() {
        let root = tmp("imbriques");
        for d in ["M", "M copie"] {
            put(&root, &format!("{d}/X/1.JPG"), &bytes(60, 4_000));
            put(&root, &format!("{d}/X/2.JPG"), &bytes(61, 4_100));
            put(&root, &format!("{d}/3.JPG"), &bytes(62, 4_200));
        }
        put(&root, "Y/1.JPG", &bytes(60, 4_000));
        put(&root, "Y/2.JPG", &bytes(61, 4_100));
        let r = scan(None, &root, "t5").unwrap();
        let a = apply(None, None, &root, "t5", &[], &[]).unwrap();
        assert_eq!(a.skipped_count, 0, "{r:#?} {a:#?}");
        // Chaque photo existe encore exactement une fois.
        let count = |name: &str| ["M", "M copie", "M/X", "M copie/X", "Y"].iter().filter(|d| root.join(d).join(name).exists()).count();
        assert_eq!((count("1.JPG"), count("2.JPG"), count("3.JPG")), (1, 1, 1), "{r:#?} {a:#?}");
        assert!(root.join("M/3.JPG").exists());
    }

    /// La même photo dans « Output » ou « HD » et parmi les RAW : la copie livrée n'est jamais proposée.
    #[test]
    fn finished_copies_are_never_offered_for_removal() {
        for (i, dir) in ["Output", "HD", "Envoi client", "Photos traitées", "PSD"].into_iter().enumerate() {
            let root = tmp(&format!("livre{i}"));
            for k in 0..3u8 {
                put(&root, &format!("WEDDING/Kone/DSC_{k}.NEF"), &bytes(k, 200_000));
                for d in ["WEDDING/Kone".to_string(), format!("WEDDING/Kone/{dir}")] {
                    put(&root, &format!("{d}/DSC_{k}.jpg"), &bytes(k + 50, 150_000));
                }
            }
            let r = scan(None, &root, &format!("t-{i}")).unwrap();
            let gone = format!("{:?}", rels(&root, &r.folders.iter().flat_map(|f| f.remove.clone()).collect::<Vec<_>>()));
            assert!(!gone.contains(dir), "{dir} : {r:#?}");
            assert!(!format!("{:?}", r.batches).contains(&format!("/{dir}")), "{dir} : {r:#?}");
        }
    }
}

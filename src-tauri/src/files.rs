//! Copie vérifiée (empreinte xxh3 relue sur le disque de destination),
//! renommage, mise à la corbeille.

use crate::xmp;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, TryLockError};
use tauri::{AppHandle, Emitter};
use xxhash_rust::xxh3::Xxh3;

#[derive(Serialize, Clone)]
pub struct Progress {
    pub done: usize,
    pub total: usize,
    pub name: String,
    /// Tâche à laquelle appartient cette progression : plusieurs copies peuvent tourner en même temps.
    pub job: String,
}

thread_local! {
    static JOB: std::cell::RefCell<String> = const { std::cell::RefCell::new(String::new()) };
}

/// Tâche en cours sur ce fil (à reprendre dans chaque fil de travail lancé).
pub fn set_job(id: &str) {
    JOB.with(|j| *j.borrow_mut() = id.to_string());
}

pub fn job() -> String {
    JOB.with(|j| j.borrow().clone())
}

impl Progress {
    pub fn new(done: usize, total: usize, name: impl Into<String>) -> Self {
        Progress { done, total, name: name.into(), job: job() }
    }
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub copied: usize,
    pub skipped: usize,
    pub failed: Vec<(String, String)>,
    pub dest: String,
    pub bytes: u64,
}

/// Caractères interdits dans un nom de fichier sous Windows.
pub fn sanitize(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| if "<>:\"/\\|?*".contains(c) || c.is_control() { '-' } else { c })
        .collect();
    s.trim().trim_end_matches('.').to_string()
}

fn hash_file(p: &Path) -> std::io::Result<u64> {
    hash_watched(p, &mut |_| true)
}

/// Empreinte d'un fichier. `tick` reçoit les octets lus et rend faux pour arrêter.
pub(crate) fn hash_watched(p: &Path, tick: &mut dyn FnMut(u64) -> bool) -> std::io::Result<u64> {
    let mut f = File::open(p)?;
    let mut h = Xxh3::new();
    let mut buf = vec![0; 4 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        if !tick(n as u64) {
            return Err(std::io::Error::other(STOPPED));
        }
    }
    Ok(h.digest())
}

/// Ce que disent `hash_watched` et `copy_watched` quand `tick` a demandé l'arrêt.
pub(crate) const STOPPED: &str = "arrêté";

/// Copie puis relit la destination pour comparer les empreintes.
/// On écrit d'abord dans un fichier temporaire : un fichier déjà présent n'est
/// remplacé qu'une fois la copie vérifiée.
pub fn copy_verified(src: &Path, dst: &Path) -> Result<u64, String> {
    copy_watched(src, dst, &mut |_| true).map(|r| r.0)
}

/// Pareil, pour un long travail : `tick` reçoit les octets lus (à la copie, puis à la relecture) et rend
/// faux pour arrêter. Rend la taille et l'empreinte.
pub(crate) fn copy_watched(src: &Path, dst: &Path, tick: &mut dyn FnMut(u64) -> bool) -> Result<(u64, u64), String> {
    // Un nom à soi : deux copies en même temps n'écrivent jamais dans le même fichier temporaire.
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let part = {
        let mut n = dst.file_name().map(|s| s.to_os_string()).unwrap_or_default();
        n.push(format!(".{}.planche-part", NEXT.fetch_add(1, Ordering::Relaxed)));
        dst.with_file_name(n)
    };
    let mut run = || -> std::io::Result<Result<(u64, u64), String>> {
        let meta = fs::metadata(src)?;
        let mut r = File::open(src)?;
        let mut w = File::create(&part)?;
        let mut h = Xxh3::new();
        let mut buf = vec![0; 4 << 20];
        loop {
            let n = r.read(&mut buf)?;
            if n == 0 {
                break;
            }
            h.update(&buf[..n]);
            w.write_all(&buf[..n])?;
            if !tick(n as u64) {
                return Err(std::io::Error::other(STOPPED));
            }
        }
        crate::fsops::flush(&w)?;
        if let Ok(t) = meta.modified() {
            let _ = w.set_modified(t);
        }
        drop(w);
        if hash_watched(&part, tick)? != h.digest() {
            return Ok(Err("vérification échouée : la copie ne correspond pas à l'original".into()));
        }
        fs::rename(&part, dst)?;
        Ok(Ok((meta.len(), h.digest())))
    };
    match run() {
        Ok(Ok(n)) => Ok(n),
        Ok(Err(e)) => {
            let _ = fs::remove_file(&part);
            Err(e)
        }
        Err(e) => {
            let _ = fs::remove_file(&part);
            Err(e.to_string())
        }
    }
}

/// Même taille, même date et même contenu (empreinte) : déjà copié.
/// La taille et la date seules ne suffisent pas : des RAW non compressés d'une
/// même rafale ont souvent la même taille à la seconde près.
fn same_file(a: &Path, b: &Path) -> bool {
    let quick = match (fs::metadata(a), fs::metadata(b)) {
        (Ok(x), Ok(y)) => {
            x.len() == y.len()
                && match (x.modified(), y.modified()) {
                    (Ok(t1), Ok(t2)) => {
                        let d = if t1 > t2 { t1.duration_since(t2) } else { t2.duration_since(t1) };
                        d.map(|d| d.as_secs() < 2).unwrap_or(false)
                    }
                    _ => false,
                }
        }
        _ => false,
    };
    quick && matches!((hash_file(a), hash_file(b)), (Ok(x), Ok(y)) if x == y)
}

pub fn unique(p: PathBuf) -> PathBuf {
    if !p.exists() {
        return p;
    }
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = p.extension().map(|s| s.to_string_lossy().into_owned());
    let dir = p.parent().map(Path::to_path_buf).unwrap_or_default();
    for i in 1..10000 {
        let name = match &ext {
            Some(e) => format!("{stem}-{i}.{e}"),
            None => format!("{stem}-{i}"),
        };
        let c = dir.join(name);
        if !c.exists() {
            return c;
        }
    }
    p
}

/// Date AAAA-MM-JJ (UTC) à partir de millisecondes.
pub fn ymd(ms: u64) -> String {
    let days = (ms / 86_400_000) as i64;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}")
}

/// Motif de renommage : {nom} nom d'origine, {n} numéro (001), {date}, {projet}.
pub fn apply_pattern(pattern: &str, src: &Path, n: u32, project: &str) -> String {
    let stem = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let date = fs::metadata(src).map(|m| ymd(crate::scan::ms(m.modified()))).unwrap_or_default();
    let out = pattern
        .replace("{nom}", &stem)
        .replace("{nnnn}", &format!("{n:04}"))
        .replace("{n}", &format!("{n:03}"))
        .replace("{date}", &date)
        .replace("{projet}", project);
    sanitize(&out)
}

/// Noms (sans extension, en minuscules) déjà pris dans un dossier.
pub fn stems(dir: &Path) -> HashSet<String> {
    fs::read_dir(dir)
        .map(|rd| rd.flatten().filter_map(|e| e.path().file_stem().map(|s| s.to_string_lossy().to_lowercase())).collect())
        .unwrap_or_default()
}

/// Un seul travail à la fois écrit dans un dossier : le suivant attend la fin, sinon tous deux
/// choisissent le même nom libre.
static FOLDERS: Mutex<Vec<(PathBuf, Arc<Mutex<()>>)>> = Mutex::new(Vec::new());

/// Verrou de ce dossier (qui doit exister).
pub(crate) fn folder_lock(dir: &Path) -> Arc<Mutex<()>> {
    let k = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
    let mut v = FOLDERS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, m)) = v.iter().find(|(d, _)| *d == k) {
        return m.clone();
    }
    let m = Arc::new(Mutex::new(()));
    v.push((k, m.clone()));
    m
}

/// Prend le verrou, en disant qu'on attend s'il est déjà pris.
pub(crate) fn wait_turn<'a>(app: Option<&AppHandle>, lock: &'a Mutex<()>, done: usize, total: usize) -> std::sync::MutexGuard<'a, ()> {
    match lock.try_lock() {
        Ok(g) => return g,
        Err(TryLockError::Poisoned(e)) => return e.into_inner(),
        Err(TryLockError::WouldBlock) => {}
    }
    if let Some(app) = app {
        let _ = app.emit("copy-progress", Progress::new(done, total, "Attend la fin de l'autre copie dans ce dossier…"));
    }
    lock.lock().unwrap_or_else(|e| e.into_inner())
}

pub struct CopyJob<'a> {
    pub files: &'a [String],
    pub dest: &'a Path,
    pub pattern: Option<&'a str>,
    pub start: u32,
    pub project: &'a str,
}

/// Copie une liste de fichiers (et leurs XMP) dans `dest`. Les fichiers RAW+JPEG
/// de même nom gardent le même numéro.
pub fn copy_into(app: Option<&AppHandle>, job: CopyJob, done0: usize, total: usize, rep: &mut Report) {
    copy_into_with(app, job, &[], done0, total, rep)
}

/// Pareil. `known` : (fichier de la carte, son exemplaire déjà copié). Le JPEG d'un RAW déjà dans
/// `dest` prend le numéro de ce RAW.
pub fn copy_into_with(app: Option<&AppHandle>, job: CopyJob, known: &[(String, String)], done0: usize, total: usize, rep: &mut Report) {
    if let Err(e) = fs::create_dir_all(job.dest) {
        rep.failed.push((job.dest.display().to_string(), e.to_string()));
        return;
    }
    let lock = folder_lock(job.dest);
    let _turn = wait_turn(app, &lock, done0, total);
    let mut given: HashMap<(PathBuf, String), String> = HashMap::new();
    let real = |p: &Path| p.canonicalize().ok();
    let dest = real(job.dest);
    for (card, at) in known {
        let (card, at) = (Path::new(card), Path::new(at));
        let (Some(dir), Some(name), Some(to)) = (card.parent(), card.file_stem(), at.file_stem()) else { continue };
        if at.is_file() && dest.is_some() && at.parent().and_then(real) == dest {
            given.insert((dir.to_path_buf(), name.to_string_lossy().to_lowercase()), to.to_string_lossy().into_owned());
        }
    }
    let mut n = job.start;
    // Noms (sans extension) déjà présents : la numérotation continue après eux
    // au lieu de retomber sur « Projet_001 » d'un import précédent.
    let numbered = job.pattern.map(|p| p.contains("{n}") || p.contains("{nnnn}")).unwrap_or(false);
    let existing = self::stems(job.dest);
    for (i, f) in job.files.iter().enumerate() {
        let src = Path::new(f);
        let name = src.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        if let Some(app) = app {
            let _ = app.emit("copy-progress", Progress::new(done0 + i, total, name.clone()));
        }
        let ext = src.extension().map(|s| s.to_string_lossy().into_owned());
        let orig_stem = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let new_stem = match job.pattern.filter(|p| !p.trim().is_empty()) {
            Some(p) => {
                let k = (src.parent().map(Path::to_path_buf).unwrap_or_default(), orig_stem.to_lowercase());
                given
                    .entry(k)
                    .or_insert_with(|| loop {
                        let s = apply_pattern(p, src, n, job.project);
                        n += 1;
                        let t = job.dest.join(match &ext { Some(e) => format!("{s}.{e}"), None => s.clone() });
                        // Vérifié aussi sur le disque : le shooting en direct y écrit peut-être en même temps.
                        if !numbered || !(existing.contains(&s.to_lowercase()) || t.exists()) {
                            break s;
                        }
                        // Même fichier déjà copié sous ce nom : on le reconnaîtra plus bas.
                        if t.exists() && same_file(src, &t) {
                            break s;
                        }
                    })
                    .clone()
            }
            None => orig_stem.clone(),
        };
        let fname = match &ext {
            Some(e) => format!("{new_stem}.{e}"),
            None => new_stem.clone(),
        };
        let target0 = job.dest.join(&fname);
        if target0.exists() && same_file(src, &target0) {
            rep.skipped += 1;
            continue;
        }
        let target = unique(target0);
        match copy_verified(src, &target) {
            Ok(b) => {
                rep.copied += 1;
                rep.bytes += b;
                for (sc, tsc) in [(xmp::sidecar(src), xmp::sidecar(&target)), (crate::raw::sidecar(src), crate::raw::sidecar(&target)), (crate::raw::store_path(src), crate::raw::store_path(&target))] {
                    if sc.exists() && !tsc.exists() {
                        let _ = fs::copy(&sc, &tsc);
                    }
                }
            }
            Err(e) => rep.failed.push((name, e)),
        }
    }
    if let Some(app) = app {
        let _ = app.emit(
            "copy-progress",
            Progress::new(done0 + job.files.len(), total, String::new()),
        );
    }
}

/// Copie récursive d'une arborescence (archivage), vérifiée. Une photo ou une vidéo différente déjà là
/// n'est jamais remplacée ; un réglage (.xmp, session…) l'est seulement par une version plus récente.
/// La fiche d'une autre séance n'est jamais touchée.
pub fn copy_tree(app: Option<&AppHandle>, src: &Path, dst: &Path, rep: &mut Report) {
    copy_tree_with(app, src, dst, false, &[], rep)
}

/// Pareil, sans jamais remplacer un fichier différent déjà là : le nouveau devient « nom (2) ».
pub fn copy_tree_beside(app: Option<&AppHandle>, src: &Path, dst: &Path, rep: &mut Report) {
    copy_tree_with(app, src, dst, true, &[], rep)
}

/// Comme `copy_tree`, sans ces dossiers-là.
pub fn copy_rest(app: Option<&AppHandle>, src: &Path, dst: &Path, skip: &[PathBuf], rep: &mut Report) {
    copy_tree_with(app, src, dst, false, skip, rep)
}

fn copy_tree_with(app: Option<&AppHandle>, src: &Path, dst: &Path, beside: bool, skip: &[PathBuf], rep: &mut Report) {
    let mut all = Vec::new();
    collect(src, &mut all, &mut rep.failed);
    all.retain(|f| !skip.iter().any(|s| f.starts_with(s)));
    let total = all.len();
    for (i, f) in all.iter().enumerate() {
        let rel = f.strip_prefix(src).unwrap_or(f);
        let target = dst.join(rel);
        let name = rel.display().to_string();
        if let Some(app) = app {
            let _ = app.emit("copy-progress", Progress::new(i, total, name.clone()));
        }
        if let Some(parent) = target.parent() {
            if let Err(e) = fs::create_dir_all(parent) {
                rep.failed.push((name, e.to_string()));
                continue;
            }
        }
        let target = if beside {
            crate::fsops::free_slot(f, target)
        } else {
            let ext = target.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
            let time = |p: &Path| fs::metadata(p).and_then(|m| m.modified()).ok();
            if target.file_name().is_some_and(|n| n == crate::projects::FILE) {
                // Écrite par `projects::archive` après la copie.
                None
            } else if !target.exists() {
                Some(target)
            } else if same_file(f, &target) {
                None
            } else if crate::scan::kind_of(&ext).is_none() && time(f) > time(&target) {
                Some(target)
            } else {
                crate::fsops::free_slot(f, target)
            }
        };
        let Some(target) = target else {
            rep.skipped += 1;
            continue;
        };
        match copy_verified(f, &target) {
            Ok(b) => {
                rep.copied += 1;
                rep.bytes += b;
            }
            Err(e) => rep.failed.push((name, e)),
        }
    }
    if let Some(app) = app {
        let _ = app.emit("copy-progress", Progress::new(total, total, String::new()));
    }
    rep.dest = dst.display().to_string();
}

fn collect(dir: &Path, out: &mut Vec<PathBuf>, errs: &mut Vec<(String, String)>) {
    let rd = match fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(e) => {
            errs.push((dir.display().to_string(), format!("dossier illisible : {e}")));
            return;
        }
    };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name == ".DS_Store" || name == "Thumbs.db" || name.starts_with("._") {
            continue;
        }
        let p = e.path();
        if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            collect(&p, out, errs);
        } else {
            out.push(p);
        }
    }
}

pub(crate) fn is_xmp(p: &Path) -> bool {
    p.extension().is_some_and(|x| x.eq_ignore_ascii_case("xmp"))
}

/// Fichiers de chaque dossier déjà lu, par nom sans extension (en minuscules), .xmp exclus.
pub(crate) type Stems = HashMap<PathBuf, HashMap<String, Vec<PathBuf>>>;

fn low_stem(p: &Path) -> String {
    p.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default()
}

pub(crate) fn by_stem<'a>(dir: &Path, seen: &'a mut Stems) -> &'a mut HashMap<String, Vec<PathBuf>> {
    seen.entry(dir.to_path_buf()).or_insert_with(|| {
        let mut m: HashMap<String, Vec<PathBuf>> = HashMap::new();
        for e in fs::read_dir(dir).into_iter().flatten().flatten() {
            let p = e.path();
            if !is_xmp(&p) && !e.file_type().is_ok_and(|t| t.is_dir()) {
                m.entry(low_stem(&p)).or_default().push(p);
            }
        }
        m
    })
}

/// Le .xmp de `f` sert-il aussi à un fichier qui reste là (RAW dont on ne prend que le JPEG) ?
/// `leaving` : ceux qui partent.
pub(crate) fn shared_xmp(f: &Path, leaving: &HashSet<PathBuf>, seen: &mut Stems) -> bool {
    let Some(dir) = f.parent() else { return false };
    by_stem(dir, seen).get(&low_stem(f)).is_some_and(|v| v.iter().any(|p| !leaving.contains(p)))
}

/// Fichiers à retirer : les fichiers demandés et leur XMP s'il ne sert à aucun autre fichier.
fn with_sidecars(files: &[String]) -> (HashSet<PathBuf>, Vec<PathBuf>) {
    let set: HashSet<PathBuf> = files.iter().map(PathBuf::from).collect();
    let mut targets = set.clone();
    let mut seen = Stems::new();
    for f in &set {
        // Le développement est propre à ce fichier : il part toujours avec lui.
        for dev in [crate::raw::sidecar(f), crate::raw::store_path(f)] {
            if dev.exists() {
                targets.insert(dev);
            }
        }
        let sc = xmp::sidecar(f);
        if sc.exists() && !shared_xmp(f, &set, &mut seen) {
            targets.insert(sc);
        }
    }
    (set, targets.into_iter().collect())
}

/// Au-delà, la corbeille du Mac se remplit sans passer par le Finder : il traite les fichiers un par un, abandonne au
/// bout de deux minutes, puis tout recommence. En dessous, il garde son « Remettre » du clic droit.
#[cfg(target_os = "macos")]
const FINDER: usize = 20;
/// Un paquet : assez petit pour montrer l'avancement.
const PACK: usize = 50;

/// Met ces éléments à la corbeille ; rend ceux qui sont restés, et pourquoi. `said` : combien sont traités.
pub(crate) fn bin(paths: &[PathBuf], said: &dyn Fn(usize)) -> (Vec<PathBuf>, Option<String>) {
    #[cfg(target_os = "macos")]
    let ctx = {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        if paths.len() <= FINDER && trash::delete_all(paths).is_ok() {
            said(paths.len());
            return (vec![], None);
        }
        let mut c = trash::TrashContext::default();
        c.set_delete_method(DeleteMethod::NsFileManager);
        c
    };
    #[cfg(not(target_os = "macos"))]
    let ctx = trash::TrashContext::default();
    let here = |p: &&PathBuf| fs::symlink_metadata(p).is_ok();
    let mut why = None;
    for (i, part) in paths.chunks(PACK).enumerate() {
        let l: Vec<&PathBuf> = part.iter().filter(here).collect();
        if !l.is_empty() && ctx.delete_all(&l).is_err() {
            // Un élément bloque le paquet : les autres partent quand même.
            for p in l.into_iter().filter(here) {
                if let Err(e) = ctx.delete(p) {
                    why = Some(because(&e));
                }
            }
        }
        said((i * PACK + part.len()).min(paths.len()));
    }
    let left: Vec<PathBuf> = paths.iter().filter(here).cloned().collect();
    let why = if left.is_empty() { None } else { why.or(Some("refusé par le système".into())) };
    (left, why)
}

/// Windows laisse en place ce qui est trop gros pour sa corbeille, ou sur un disque qui n'en a pas.
pub(crate) fn because(e: &trash::Error) -> String {
    let s = e.to_string();
    if s.contains("Recycle Bin") {
        "trop gros pour la corbeille de Windows, ou disque sans corbeille".into()
    } else if s.contains("in use") {
        "ouvert dans un autre logiciel".into()
    } else {
        s
    }
}

/// Efface pour de bon des fichiers (avec leur XMP) et des dossiers entiers. `said` : fichiers effacés, total.
pub fn wipe(paths: &[String], said: &mut dyn FnMut(usize, usize)) -> Result<usize, String> {
    fn count(p: &Path) -> usize {
        if fs::symlink_metadata(p).is_ok_and(|m| m.is_dir()) { fs::read_dir(p).into_iter().flatten().flatten().map(|e| count(&e.path())).sum() } else { 1 }
    }
    for p in paths.iter().map(Path::new).filter(|p| p.is_dir()) {
        crate::fsops::can_delete(p)?;
    }
    crate::drives::check_off_limits(paths)?;
    let (set, targets) = with_sidecars(paths);
    let targets: Vec<PathBuf> = targets.into_iter().filter(|p| fs::symlink_metadata(p).is_ok()).collect();
    let total = targets.iter().map(|p| count(p)).sum::<usize>();
    let (mut n, mut why) = (0, None);
    for t in &targets {
        if let Err(e) = crate::corbeille::wipe(t, &mut || { n += 1; said(n, total.max(n)); true }) {
            why = Some(e.to_string());
        }
    }
    let stay = set.iter().filter(|p| fs::symlink_metadata(p).is_ok()).count();
    if stay > 0 { Err(format!("{stay} sur {} sont restés ({})", set.len(), why.unwrap_or_default())) } else { Ok(set.len()) }
}

/// Met des fichiers à la corbeille, avec leur XMP s'il ne sert à aucun autre fichier.
pub fn trash(files: &[String], said: &dyn Fn(usize, usize)) -> Result<usize, String> {
    crate::drives::check_off_limits(files)?;
    let (set, targets) = with_sidecars(files);
    let (left, why) = bin(&targets, &|n| said(n, targets.len()));
    let stay = left.iter().filter(|p| set.contains(*p)).count();
    match why {
        Some(w) if stay > 0 && stay < set.len() => Err(format!("{} sur {} sont partis, {stay} sont restés ({w})", set.len() - stay, set.len())),
        Some(w) if stay > 0 => Err(w),
        _ => Ok(set.len()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permanent_delete_takes_unshared_xmp_only() {
        let d = std::env::temp_dir().join(format!("planche-del-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        for n in ["A.NEF", "A.xmp", "B.NEF", "B.JPG", "B.xmp"] {
            fs::write(d.join(n), b"x").unwrap();
        }
        let f = |n: &str| d.join(n).to_string_lossy().into_owned();
        assert_eq!(wipe(&[f("A.NEF"), f("B.NEF")], &mut |_, _| {}), Ok(2));
        assert!(!d.join("A.NEF").exists() && !d.join("A.xmp").exists());
        assert!(!d.join("B.NEF").exists());
        assert!(d.join("B.JPG").exists() && d.join("B.xmp").exists(), "le XMP partagé avec le JPEG reste");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn dates_and_patterns() {
        assert_eq!(ymd(0), "1970-01-01");
        assert_eq!(ymd(1_766_188_800_000), "2025-12-20");
        assert_eq!(sanitize("Mariage: Kouamé/Yao?"), "Mariage- Kouamé-Yao-");
    }

    #[test]
    fn copy_verifies_and_skips_duplicates() {
        let base = std::env::temp_dir().join("planche_copy_test");
        let _ = fs::remove_dir_all(&base);
        let src = base.join("src");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("DSC_1.NEF"), vec![7u8; 100_000]).unwrap();
        fs::write(src.join("DSC_1.JPG"), vec![8u8; 5000]).unwrap();
        fs::write(src.join("DSC_1.xmp"), "<x/>").unwrap();
        fs::write(src.join("DSC_2.NEF"), vec![9u8; 3000]).unwrap();
        let files: Vec<String> = ["DSC_1.NEF", "DSC_1.JPG", "DSC_2.NEF"]
            .iter()
            .map(|f| src.join(f).to_string_lossy().into_owned())
            .collect();
        let dest = base.join("out");
        let mut rep = Report::default();
        copy_into(None, CopyJob { files: &files, dest: &dest, pattern: Some("Shoot_{n}"), start: 1, project: "P" }, 0, 3, &mut rep);
        assert_eq!(rep.copied, 3, "{:?}", rep.failed);
        assert!(dest.join("Shoot_001.NEF").exists());
        assert!(dest.join("Shoot_001.JPG").exists());
        assert!(dest.join("Shoot_001.xmp").exists());
        assert!(dest.join("Shoot_002.NEF").exists());
        let mut rep2 = Report::default();
        copy_into(None, CopyJob { files: &files, dest: &dest, pattern: Some("Shoot_{n}"), start: 1, project: "P" }, 0, 3, &mut rep2);
        assert_eq!((rep2.copied, rep2.skipped), (0, 3));
    }

    #[test]
    fn same_size_burst_is_not_skipped_and_numbering_continues() {
        let base = std::env::temp_dir().join("planche_burst_test");
        let _ = fs::remove_dir_all(&base);
        let src = base.join("src");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("A.ARW"), vec![1u8; 4000]).unwrap();
        fs::write(src.join("B.ARW"), vec![2u8; 4000]).unwrap();
        let t = std::time::SystemTime::now();
        for n in ["A.ARW", "B.ARW"] {
            File::options().write(true).open(src.join(n)).unwrap().set_modified(t).unwrap();
        }
        let dest = base.join("dst");
        let job = |f: &str| src.join(f).to_string_lossy().into_owned();
        let mut rep = Report::default();
        let a = [job("A.ARW")];
        copy_into(None, CopyJob { files: &a, dest: &dest, pattern: Some("{projet}_{n}"), start: 1, project: "P" }, 0, 1, &mut rep);
        let b = [job("B.ARW")];
        copy_into(None, CopyJob { files: &b, dest: &dest, pattern: Some("{projet}_{n}"), start: 1, project: "P" }, 0, 1, &mut rep);
        assert_eq!(rep.copied, 2);
        assert_eq!(fs::read(dest.join("P_002.ARW")).unwrap(), vec![2u8; 4000]);
        // Même fichier recopié : reconnu, pas de doublon.
        copy_into(None, CopyJob { files: &a, dest: &dest, pattern: Some("{projet}_{n}"), start: 1, project: "P" }, 0, 1, &mut rep);
        assert_eq!(rep.skipped, 1);
        assert!(!dest.join("P_003.ARW").exists());
        let _ = fs::remove_dir_all(&base);
    }

    fn base(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("planche-files-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// Deux cartes copiées en même temps dans le même projet : tout arrive, rien n'est mélangé.
    #[test]
    fn two_cards_copied_at_once_into_the_same_project() {
        let base = base("2cartes");
        let dest = base.join("projet");
        let cards: Vec<Vec<String>> = (0..2u8).map(|c| (0..40u8).map(|i| {
            let p = base.join(format!("carte{c}/DSC_{i:04}.NEF"));
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            let mut data = vec![i; 200_000];
            data[0] = c;
            fs::write(&p, data).unwrap();
            p.to_string_lossy().into_owned()
        }).collect()).collect();
        let start = std::sync::Barrier::new(2);
        std::thread::scope(|s| {
            for files in &cards {
                s.spawn(|| {
                    start.wait();
                    let mut rep = Report::default();
                    copy_into(None, CopyJob { files, dest: &dest, pattern: Some("Awa_{nnnn}"), start: 1, project: "Awa" }, 0, 40, &mut rep);
                    assert_eq!((rep.copied, rep.failed.len()), (40, 0), "{:?}", rep.failed);
                });
            }
        });
        let there: HashSet<(u8, u8)> = fs::read_dir(&dest).unwrap().flatten().map(|e| { let d = fs::read(e.path()).unwrap(); (d[0], d[1]) }).collect();
        assert_eq!((there.len(), fs::read_dir(&dest).unwrap().count()), (80, 80));
        let _ = fs::remove_dir_all(&base);
    }

    /// Les JPEG copiés après leurs RAW prennent leurs numéros.
    #[test]
    fn a_jpeg_copied_later_takes_the_number_of_its_raw() {
        let base = base("paire");
        let (card, dest) = (base.join("carte"), base.join("projet"));
        fs::create_dir_all(&card).unwrap();
        let path = |n: &str| card.join(n).to_string_lossy().into_owned();
        for i in 1..=3u8 {
            fs::write(card.join(format!("DSC_{i}.NEF")), vec![i; 900]).unwrap();
            fs::write(card.join(format!("DSC_{i}.JPG")), vec![i; 90]).unwrap();
        }
        let copy = |files: &[String], known: &[(String, String)]| {
            let mut rep = Report::default();
            copy_into_with(None, CopyJob { files, dest: &dest, pattern: Some("Awa_{nnnn}"), start: 1, project: "Awa" }, known, 0, files.len(), &mut rep);
            assert_eq!((rep.copied, rep.failed.len()), (files.len(), 0));
        };
        copy(&["DSC_1.NEF", "DSC_2.NEF", "DSC_3.NEF"].map(path), &[]);
        // DSC_1 : l'exemplaire connu est dans un autre dossier, son numéro ne vaut rien ici.
        fs::create_dir_all(base.join("ailleurs")).unwrap();
        fs::write(base.join("ailleurs/Awa_0002.NEF"), vec![1; 900]).unwrap();
        let at = |p: PathBuf| p.to_string_lossy().into_owned();
        let known = [(path("DSC_1.NEF"), at(base.join("ailleurs/Awa_0002.NEF"))), (path("DSC_3.NEF"), at(dest.join("Awa_0003.NEF"))), (path("DSC_2.NEF"), at(dest.join("Awa_0002.NEF")))];
        copy(&["DSC_2.JPG", "DSC_3.JPG", "DSC_1.JPG"].map(path), &known);
        for (n, i) in [("Awa_0002.JPG", 2), ("Awa_0003.JPG", 3), ("Awa_0004.JPG", 1)] {
            assert_eq!(fs::read(dest.join(n)).unwrap()[0], i, "{n}");
        }
        let _ = fs::remove_dir_all(&base);
    }
}

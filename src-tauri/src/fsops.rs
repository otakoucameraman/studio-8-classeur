//! Opérations sur les fichiers et dossiers : déplacer, copier, renommer, supprimer un
//! dossier, et contrôle d'une livraison (dossier Livraison comparé à la Sélection).
//! Règle commune : on n'écrase jamais rien. Si un nom existe déjà, le nouveau devient
//! « nom (2) », « nom (3) »…

use crate::files::Progress;
use crate::{scan, xmp};
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OpReport {
    pub done: usize,
    pub bytes: u64,
    /// (ancien chemin, nouveau chemin) : sert à annuler un déplacement.
    pub moves: Vec<(String, String)>,
    /// Fichiers renommés pour ne rien écraser : (nom d'origine, nouveau nom).
    pub renamed: Vec<(String, String)>,
    pub failed: Vec<(String, String)>,
    pub dest: String,
}

/// « photo.jpg » -> « photo (2).jpg » si besoin.
pub fn unique(target: PathBuf) -> PathBuf {
    if !target.exists() && fs::symlink_metadata(&target).is_err() {
        return target;
    }
    let dir = target.parent().map(Path::to_path_buf).unwrap_or_default();
    let name = target.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let is_dir = target.is_dir();
    let (stem, ext) = match (is_dir, name.rfind('.')) {
        (false, Some(i)) if i > 0 => (name[..i].to_string(), name[i..].to_string()),
        _ => (name.clone(), String::new()),
    };
    (2..100_000)
        .map(|i| dir.join(format!("{stem} ({i}){ext}")))
        .find(|c| !c.exists())
        .unwrap_or(target)
}

fn valid_name(name: &str) -> Result<&str, String> {
    let n = name.trim();
    if n.is_empty() || n == "." || n == ".." || n.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|']) || n.chars().any(char::is_control) {
        return Err("nom invalide (évitez / \\ : * ? \" < > |)".into());
    }
    Ok(n)
}

fn inside(child: &Path, parent: &Path) -> bool {
    let c = child.canonicalize().unwrap_or_else(|_| child.to_path_buf());
    let p = parent.canonicalize().unwrap_or_else(|_| parent.to_path_buf());
    c.starts_with(&p)
}

fn size_of(p: &Path) -> u64 {
    let Ok(md) = fs::symlink_metadata(p) else { return 0 };
    if !md.is_dir() {
        return md.len();
    }
    let mut total = 0;
    let mut stack = vec![p.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in fs::read_dir(&d).into_iter().flatten().flatten() {
            match e.file_type() {
                Ok(t) if t.is_dir() => stack.push(e.path()),
                Ok(_) => total += e.metadata().map(|m| m.len()).unwrap_or(0),
                Err(_) => {}
            }
        }
    }
    total
}

/// Mis à vrai par l'assistant quand on clique sur « Arrêter » : la copie en cours s'interrompt.
pub static CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
fn cancelled() -> bool {
    CANCEL.load(std::sync::atomic::Ordering::Relaxed)
}

/// Lecture qui s'arrête dès qu'on demande l'arrêt (gros fichiers vidéo).
struct Stoppable<R>(R);
impl<R: io::Read> io::Read for Stoppable<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if cancelled() {
            return Err(io::Error::other("arrêté"));
        }
        self.0.read(buf)
    }
}

/// Copie un fichier ou un dossier entier ; vérifie la taille de chaque fichier copié.
fn copy_any(src: &Path, dst: &Path) -> io::Result<u64> {
    let md = fs::symlink_metadata(src)?;
    if md.is_dir() {
        fs::create_dir(dst)?;
        let mut n = 0;
        for e in fs::read_dir(src)? {
            let e = e?;
            n += copy_any(&e.path(), &dst.join(e.file_name()))?;
        }
        Ok(n)
    } else {
        // Copie dans un fichier temporaire, puis renommage : jamais de fichier à moitié copié.
        let tmp = dst.with_file_name(format!(".{}.part", dst.file_name().map(|s| s.to_string_lossy()).unwrap_or_default()));
        if cancelled() {
            return Err(io::Error::other("arrêté"));
        }
        let n = (|| {
            let mut from = Stoppable(io::BufReader::with_capacity(4 << 20, fs::File::open(src)?));
            let mut to = io::BufWriter::with_capacity(4 << 20, fs::File::create(&tmp)?);
            let n = io::copy(&mut from, &mut to)?;
            io::Write::flush(&mut to)?;
            if let Ok(t) = md.modified() {
                let _ = to.get_ref().set_modified(t);
            }
            Ok::<u64, io::Error>(n)
        })();
        let n = match n {
            Ok(n) => n,
            Err(e) => {
                let _ = fs::remove_file(&tmp);
                return Err(e);
            }
        };
        if n != md.len() {
            let _ = fs::remove_file(&tmp);
            return Err(io::Error::other("copie incomplète"));
        }
        fs::rename(&tmp, dst)?;
        Ok(n)
    }
}

fn move_one(src: &Path, dst: &Path) -> io::Result<u64> {
    let bytes = size_of(src);
    match fs::rename(src, dst) {
        Ok(()) => Ok(bytes),
        // Autre disque : copie vérifiée, puis suppression de l'original.
        Err(_) if !dst.exists() => {
            let n = copy_any(src, dst).inspect_err(|_| {
                let _ = if dst.is_dir() { fs::remove_dir_all(dst) } else { fs::remove_file(dst) };
            })?;
            if size_of(dst) != bytes {
                return Err(io::Error::other("vérification de la copie échouée : l'original est gardé"));
            }
            if src.is_dir() { fs::remove_dir_all(src)? } else { fs::remove_file(src)? }
            Ok(n)
        }
        Err(e) => Err(e),
    }
}

fn emit(app: Option<&AppHandle>, done: usize, total: usize, name: &str) {
    if let Some(app) = app {
        let _ = app.emit("copy-progress", Progress::new(done, total, name));
    }
}

/// Fichiers et dossiers à traiter, avec le fichier .xmp de chaque photo (s'il existe et n'est pas déjà dans la liste).
fn with_sidecars(items: &[String]) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = items.iter().map(PathBuf::from).collect();
    let set: HashSet<PathBuf> = out.iter().cloned().collect();
    for p in items.iter().map(PathBuf::from) {
        if p.is_file() && p.extension().map(|e| !e.eq_ignore_ascii_case("xmp")).unwrap_or(true) {
            let sc = xmp::sidecar(&p);
            if sc.exists() && !set.contains(&sc) && !out.contains(&sc) {
                out.push(sc);
            }
        }
    }
    out
}

/// Déplace des fichiers et dossiers dans `dest` (glisser-déposer, couper-coller).
pub fn move_paths(app: Option<&AppHandle>, items: &[String], dest: &str) -> Result<OpReport, String> {
    let dest_p = Path::new(dest);
    if !dest_p.is_dir() {
        return Err(format!("dossier de destination introuvable : {dest}"));
    }
    let list = with_sidecars(items);
    let mut r = OpReport { dest: dest.into(), ..Default::default() };
    for (i, src) in list.iter().enumerate() {
        let name = src.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        emit(app, i, list.len(), &name);
        if cancelled() {
            r.failed.push((name, "arrêté avant la fin".into()));
            break;
        }
        if src.parent() == Some(dest_p) {
            continue; // déjà dans ce dossier
        }
        if src.is_dir() && inside(dest_p, src) {
            r.failed.push((name, "impossible de déplacer un dossier dans lui-même".into()));
            continue;
        }
        let target = unique(dest_p.join(&name));
        match move_one(src, &target) {
            Ok(n) => {
                r.done += 1;
                r.bytes += n;
                let new_name = target.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
                if new_name != name {
                    r.renamed.push((name, new_name));
                }
                r.moves.push((src.to_string_lossy().into_owned(), target.to_string_lossy().into_owned()));
            }
            Err(e) => r.failed.push((name, e.to_string())),
        }
    }
    emit(app, list.len(), list.len(), "");
    Ok(r)
}

/// Copie des fichiers et dossiers dans `dest` (copier-coller). Rien n'est écrasé.
pub fn copy_paths(app: Option<&AppHandle>, items: &[String], dest: &str) -> Result<OpReport, String> {
    let dest_p = Path::new(dest);
    fs::create_dir_all(dest_p).map_err(|e| e.to_string())?;
    let list = with_sidecars(items);
    let mut r = OpReport { dest: dest.into(), ..Default::default() };
    for (i, src) in list.iter().enumerate() {
        let name = src.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        emit(app, i, list.len(), &name);
        if cancelled() {
            r.failed.push((name, "arrêté avant la fin".into()));
            break;
        }
        if src.is_dir() && inside(dest_p, src) {
            r.failed.push((name, "impossible de copier un dossier dans lui-même".into()));
            continue;
        }
        let target = unique(dest_p.join(&name));
        match copy_any(src, &target) {
            Ok(n) => {
                r.done += 1;
                r.bytes += n;
                let new_name = target.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
                if new_name != name {
                    r.renamed.push((name, new_name));
                }
            }
            Err(e) => {
                let _ = if target.is_dir() { fs::remove_dir_all(&target) } else { fs::remove_file(&target) };
                r.failed.push((name, e.to_string()));
            }
        }
    }
    emit(app, list.len(), list.len(), "");
    Ok(r)
}

/// Annule un déplacement : chaque fichier revient à sa place (si elle est libre).
pub fn undo_moves(moves: &[(String, String)]) -> Result<usize, String> {
    let mut n = 0;
    for (from, to) in moves.iter().rev() {
        let (from, to) = (Path::new(from), Path::new(to));
        if from.exists() || !to.exists() {
            continue;
        }
        move_one(to, from).map_err(|e| e.to_string())?;
        n += 1;
    }
    Ok(n)
}

/// Renomme un fichier (avec son .xmp) ou un dossier. Renvoie le nouveau chemin.
pub fn rename(path: &str, new_name: &str) -> Result<String, String> {
    let src = Path::new(path);
    let name = valid_name(new_name)?;
    let dst = src.parent().ok_or("chemin invalide")?.join(name);
    if dst == src {
        return Ok(path.into());
    }
    // Seule la casse change (Photo.jpg -> photo.jpg) : autorisé.
    let case_only = dst.to_string_lossy().to_lowercase() == src.to_string_lossy().to_lowercase();
    if dst.exists() && !case_only {
        return Err(format!("« {name} » existe déjà ici"));
    }
    let sc = xmp::sidecar(src);
    fs::rename(src, &dst).map_err(|e| e.to_string())?;
    if src.extension().map(|e| !e.eq_ignore_ascii_case("xmp")).unwrap_or(false) && sc.exists() && sc != *src {
        let nsc = xmp::sidecar(&dst);
        if !nsc.exists() {
            let _ = fs::rename(&sc, nsc);
        }
    }
    Ok(dst.to_string_lossy().into_owned())
}

/// Crée « Nouveau dossier » (ou le nom donné) sans écraser : renvoie le chemin créé.
pub fn new_folder(parent: &str, name: &str) -> Result<String, String> {
    let name = valid_name(if name.trim().is_empty() { "Nouveau dossier" } else { name })?;
    let p = unique(Path::new(parent).join(name));
    fs::create_dir(&p).map_err(|e| e.to_string())?;
    Ok(p.to_string_lossy().into_owned())
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DirStats {
    pub files: usize,
    pub dirs: usize,
    pub bytes: u64,
    pub photos: usize,
    pub videos: usize,
}

pub fn dir_stats(path: &str) -> DirStats {
    let mut s = DirStats::default();
    let mut stack = vec![PathBuf::from(path)];
    while let Some(d) = stack.pop() {
        for e in fs::read_dir(&d).into_iter().flatten().flatten() {
            let Ok(t) = e.file_type() else { continue };
            if t.is_dir() {
                s.dirs += 1;
                stack.push(e.path());
            } else {
                s.files += 1;
                s.bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
                let ext = e.path().extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
                match scan::kind_of(&ext) {
                    Some("video") => s.videos += 1,
                    Some(_) => s.photos += 1,
                    None => {}
                }
            }
            if s.files + s.dirs > 500_000 {
                return s;
            }
        }
    }
    s
}

/// Dossier à la corbeille (récupérable), ou effacé définitivement.
pub fn delete_dir(path: &str, permanent: bool) -> Result<(), String> {
    let p = Path::new(path);
    if !p.is_dir() {
        return Err("dossier introuvable".into());
    }
    if p.parent().is_none() || p.ancestors().count() < 3 {
        return Err("par sécurité, un disque entier ou un dossier racine ne peut pas être supprimé".into());
    }
    if permanent {
        fs::remove_dir_all(p).map_err(|e| e.to_string())
    } else {
        trash::delete(p).map_err(|e| e.to_string())
    }
}

/// Tous les fichiers d'un type sous ces dossiers (sous-dossiers compris).
pub fn collect(paths: &[String], kind: Option<&str>, limit: usize) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
    while let Some(p) = stack.pop() {
        if p.is_dir() {
            let mut kids: Vec<PathBuf> = fs::read_dir(&p).into_iter().flatten().flatten().map(|e| e.path()).collect();
            kids.sort();
            kids.retain(|k| !k.file_name().map(|n| scan::is_hidden(&n.to_string_lossy())).unwrap_or(true));
            stack.extend(kids.into_iter().rev());
            continue;
        }
        let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        let k = scan::kind_of(&ext);
        let ok = match kind {
            None | Some("all") => k.is_some(),
            Some("photo") => matches!(k, Some("raw") | Some("image") | Some("psd")),
            Some(x) => k == Some(x),
        };
        if ok {
            out.push(p);
            if out.len() >= limit {
                break;
            }
        }
    }
    out
}

// ---------- livraison ----------

fn norm(s: &str) -> String {
    s.to_lowercase().replace(['é', 'è', 'ê'], "e")
}

pub fn is_delivery(name: &str) -> bool {
    norm(name).contains("livr") || norm(name).contains("deliver")
}

fn stem(name: &str) -> String {
    match name.rfind('.') {
        Some(i) if i > 0 => name[..i].to_string(),
        _ => name.to_string(),
    }
}

/// La photo `sel` (nom sans extension) est-elle ce fichier livré ? Même nom, ou nom
/// contenu dans le nom livré (« Awa - DSC_0012_v2 ») sans être un autre numéro (DSC_00123).
pub fn same_photo(sel: &str, delivered: &str) -> bool {
    let (s, d) = (sel.to_lowercase(), delivered.to_lowercase());
    if s == d {
        return true;
    }
    if s.len() < 4 {
        return false;
    }
    d.match_indices(&s).any(|(i, _)| {
        let before = d[..i].chars().last();
        let after = d[i + s.len()..].chars().next();
        !before.map(|c| c.is_ascii_alphanumeric()).unwrap_or(false) && !after.map(|c| c.is_ascii_digit()).unwrap_or(false)
    })
}

fn photos_in(dir: &Path, depth: u8) -> Vec<String> {
    let mut out = Vec::new();
    let mut stack = vec![(dir.to_path_buf(), 0u8)];
    while let Some((d, k)) = stack.pop() {
        for e in fs::read_dir(&d).into_iter().flatten().flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if scan::is_hidden(&n) {
                continue;
            }
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                if k < depth {
                    stack.push((e.path(), k + 1));
                }
                continue;
            }
            let ext = Path::new(&n).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
            if matches!(scan::kind_of(&ext), Some("raw") | Some("image") | Some("psd")) {
                out.push(n);
            }
        }
    }
    out.sort();
    out
}

/// Sous-dossier du projet dont le nom correspond (Sélection, Livraison).
fn subdir(root: &Path, pred: fn(&str) -> bool) -> Option<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(root)
        .ok()?
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false) && pred(&e.file_name().to_string_lossy()))
        .map(|e| e.path())
        .collect();
    v.sort();
    v.into_iter().next()
}

/// Mots significatifs d'un nom de dossier (sans accents, sans les mots courants).
fn name_tokens(s: &str) -> Vec<String> {
    let plain: String = s.to_lowercase().chars().map(|c| match c {
        'à' | 'â' | 'ä' => 'a', 'é' | 'è' | 'ê' | 'ë' => 'e', 'î' | 'ï' => 'i', 'ô' | 'ö' => 'o', 'ù' | 'û' | 'ü' => 'u', 'ç' => 'c',
        c if c.is_alphanumeric() => c,
        _ => ' ',
    }).collect();
    const COMMON: &[&str] = &["shooting", "photo", "photos", "client", "clients", "mariage", "wedding", "studio", "seance", "les", "des", "and", "livraison", "selection", "video", "videos"];
    plain.split_whitespace().filter(|w| w.len() >= 3 && !COMMON.contains(w) && !w.chars().all(|c| c.is_ascii_digit())).map(String::from).collect()
}

/// Livraison rangée ailleurs que dans le projet (ex. « LIVRAISON CLIENTS/Awa ») :
/// on cherche, près du projet, un dossier de livraison dont un sous-dossier porte le même nom.
fn delivery_elsewhere(root: &Path) -> Option<PathBuf> {
    let want = name_tokens(&root.file_name()?.to_string_lossy());
    if want.is_empty() {
        return None;
    }
    let dirs = |d: &Path| -> Vec<PathBuf> {
        fs::read_dir(d).into_iter().flatten().flatten()
            .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false) && !e.file_name().to_string_lossy().starts_with('.'))
            .map(|e| e.path()).collect()
    };
    let mut best: Option<(usize, PathBuf)> = None;
    for anc in root.ancestors().skip(1).take(4) {
        for liv in dirs(anc).into_iter().filter(|d| is_delivery(&d.file_name().unwrap_or_default().to_string_lossy())) {
            let mut stack: Vec<(PathBuf, u32)> = dirs(&liv).into_iter().map(|d| (d, 1)).collect();
            while let Some((d, depth)) = stack.pop() {
                let got = name_tokens(&d.file_name().unwrap_or_default().to_string_lossy());
                let score = got.iter().filter(|t| want.contains(t)).count();
                if score > 0 && best.as_ref().map_or(true, |(b, _)| score > *b) {
                    best = Some((score, d.clone()));
                }
                if depth < 3 {
                    stack.extend(dirs(&d).into_iter().map(|x| (x, depth + 1)));
                }
            }
        }
        if best.is_some() {
            break;
        }
    }
    best.map(|(_, p)| p)
}

/// Dossier de livraison d'un projet : dedans, sinon rangé à part sous le même nom.
fn delivery_of(root: &Path) -> Option<PathBuf> {
    subdir(root, is_delivery).or_else(|| delivery_elsewhere(root))
}

/// Dossier des photos retouchées à livrer du projet (celui qui existe, sinon créé : 04_LIVRAISON,
/// ou 03_EXPORT pour un projet vidéo).
pub fn delivery_folder(project: &str) -> Result<String, String> {
    let root = crate::projects::find_root(Path::new(project)).unwrap_or_else(|| PathBuf::from(project));
    if !root.is_dir() {
        return Err("Le dossier du projet est introuvable.".into());
    }
    let d = match subdir(&root, is_delivery) {
        Some(d) => d,
        None => {
            let video = crate::projects::load(&root).is_some_and(|p| p.media == "video");
            let d = root.join(if video { "03_EXPORT" } else { "04_LIVRAISON" });
            std::fs::create_dir_all(&d).map_err(|e| format!("Création du dossier impossible : {e}"))?;
            d
        }
    };
    Ok(d.to_string_lossy().into_owned())
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryCheck {
    pub selection_dir: Option<String>,
    pub delivery_dir: Option<String>,
    pub selected: usize,
    pub delivered: usize,
    /// Photos choisies et bien livrées.
    pub ok: Vec<String>,
    /// Choisies mais pas livrées.
    pub missing: Vec<String>,
    /// Livrées mais hors sélection.
    pub extra: Vec<String>,
    /// Une photo choisie livrée plusieurs fois : (photo choisie, fichiers livrés).
    pub duplicates: Vec<(String, Vec<String>)>,
}

/// Compare le dossier Livraison à la Sélection (dossiers trouvés dans le projet, ou donnés).
pub fn check_delivery(project: &str, selection: Option<&str>, delivery: Option<&str>) -> DeliveryCheck {
    let root = crate::projects::find_root(Path::new(project)).unwrap_or_else(|| PathBuf::from(project));
    let sel_dir = selection.map(PathBuf::from).or_else(|| subdir(&root, crate::captureone::is_selection));
    let liv_dir = delivery.map(PathBuf::from).or_else(|| delivery_of(&root));
    let mut r = DeliveryCheck {
        selection_dir: sel_dir.as_ref().map(|p| p.to_string_lossy().into_owned()),
        delivery_dir: liv_dir.as_ref().map(|p| p.to_string_lossy().into_owned()),
        ..Default::default()
    };
    let sel = sel_dir.as_deref().map(|d| photos_in(d, 0)).unwrap_or_default();
    let liv = liv_dir.as_deref().map(|d| photos_in(d, 2)).unwrap_or_default();
    r.selected = sel.len();
    r.delivered = liv.len();
    // Une même photo choisie en RAW + JPEG ne compte qu'une fois.
    let mut sel_stems: BTreeMap<String, String> = BTreeMap::new();
    for s in &sel {
        sel_stems.entry(stem(s).to_lowercase()).or_insert_with(|| s.clone());
    }
    r.selected = sel_stems.len();
    let mut used = vec![false; liv.len()];
    for (st, name) in &sel_stems {
        let hits: Vec<usize> = (0..liv.len()).filter(|&i| same_photo(st, &stem(&liv[i]))).collect();
        for &i in &hits {
            used[i] = true;
        }
        match hits.len() {
            0 => r.missing.push(name.clone()),
            1 => r.ok.push(name.clone()),
            _ => {
                // Même photo en JPEG et TIFF par exemple : ce n'est pas un doublon.
                let stems: HashSet<String> = hits.iter().map(|&i| stem(&liv[i]).to_lowercase()).collect();
                r.ok.push(name.clone());
                if stems.len() > 1 {
                    r.duplicates.push((name.clone(), hits.iter().map(|&i| liv[i].clone()).collect()));
                }
            }
        }
    }
    if sel_dir.is_some() {
        r.extra = liv.iter().zip(&used).filter(|(_, u)| !**u).map(|(n, _)| n.clone()).collect();
    }
    r
}

/// Noms des photos de `dir` déjà présentes dans le dossier Livraison du projet.
pub fn delivered_in(dir: &str) -> Vec<String> {
    let d = Path::new(dir);
    let Some(root) = crate::projects::find_root(d) else { return Vec::new() };
    let Some(liv) = delivery_of(&root) else { return Vec::new() };
    if d.starts_with(&liv) {
        return Vec::new();
    }
    let liv_stems: Vec<String> = photos_in(&liv, 2).iter().map(|n| stem(n)).collect();
    photos_in(d, 0).into_iter().filter(|n| { let s = stem(n); liv_stems.iter().any(|l| same_photo(&s, l)) }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delivery_found_in_separate_folder() {
        let t = tmp("liv-ailleurs");
        let proj = t.join("CLIENT").join("Shooting Awa Koné");
        let liv = t.join("LIVRAISON CLIENTS").join("Awa Kone 12-2026");
        fs::create_dir_all(&proj).unwrap();
        fs::create_dir_all(&liv).unwrap();
        fs::create_dir_all(t.join("LIVRAISON CLIENTS").join("Mariage Ama")).unwrap();
        assert_eq!(delivery_of(&proj), Some(liv));
        let _ = fs::remove_dir_all(&t);
    }

    fn tmp(tag: &str) -> PathBuf {
        let t = std::env::temp_dir().join(format!("planche-fsops-{tag}-{}", crate::projects::now()));
        let _ = fs::remove_dir_all(&t);
        fs::create_dir_all(&t).unwrap();
        t
    }

    #[test]
    fn move_never_overwrites_and_can_be_undone() {
        let t = tmp("move");
        let (a, b) = (t.join("A"), t.join("B"));
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&b).unwrap();
        fs::write(a.join("x.NEF"), b"new").unwrap();
        fs::write(a.join("x.xmp"), b"<x/>").unwrap();
        fs::write(b.join("x.NEF"), b"old").unwrap();
        let r = move_paths(None, &[a.join("x.NEF").to_string_lossy().into_owned()], b.to_str().unwrap()).unwrap();
        assert_eq!(r.done, 2);
        assert_eq!(fs::read(b.join("x.NEF")).unwrap(), b"old");
        assert_eq!(fs::read(b.join("x (2).NEF")).unwrap(), b"new");
        assert!(b.join("x.xmp").exists());
        assert!(!a.join("x.NEF").exists());
        assert_eq!(undo_moves(&r.moves).unwrap(), 2);
        assert!(a.join("x.NEF").exists() && a.join("x.xmp").exists());
        // Un dossier ne va pas dans lui-même.
        let r = move_paths(None, &[t.to_string_lossy().into_owned()], a.to_str().unwrap()).unwrap();
        assert_eq!((r.done, r.failed.len()), (0, 1));
        let _ = fs::remove_dir_all(&t);
    }

    #[test]
    fn copy_folder_rename_and_new_folder() {
        let t = tmp("copy");
        let src = t.join("Shooting");
        fs::create_dir_all(src.join("sub")).unwrap();
        fs::write(src.join("sub/a.jpg"), b"12345").unwrap();
        let dest = t.join("Dest");
        let r = copy_paths(None, &[src.to_string_lossy().into_owned()], dest.to_str().unwrap()).unwrap();
        assert_eq!((r.done, r.bytes), (1, 5));
        let r2 = copy_paths(None, &[src.to_string_lossy().into_owned()], dest.to_str().unwrap()).unwrap();
        assert_eq!(r2.renamed, vec![("Shooting".to_string(), "Shooting (2)".to_string())]);
        assert!(dest.join("Shooting (2)/sub/a.jpg").exists());
        let n = rename(dest.join("Shooting (2)").to_str().unwrap(), "Copie").unwrap();
        assert!(n.ends_with("Copie"));
        assert!(rename(&n, "Shooting").is_err());
        assert!(rename(&n, "a/b").is_err());
        let f1 = new_folder(dest.to_str().unwrap(), "").unwrap();
        let f2 = new_folder(dest.to_str().unwrap(), "").unwrap();
        assert!(f1.ends_with("Nouveau dossier") && f2.ends_with("Nouveau dossier (2)"));
        let st = dir_stats(dest.to_str().unwrap());
        assert_eq!((st.files, st.photos), (2, 2));
        delete_dir(&f2, true).unwrap();
        assert!(!Path::new(&f2).exists());
        let _ = fs::remove_dir_all(&t);
    }

    #[test]
    fn delivery_compared_with_selection() {
        let t = tmp("liv");
        fs::create_dir_all(t.join("02_SELECTION")).unwrap();
        fs::create_dir_all(t.join("04_LIVRAISON")).unwrap();
        for n in ["DSC_0001.NEF", "DSC_0002.NEF", "DSC_0003.NEF", "DSC_0003.JPG"] {
            fs::write(t.join("02_SELECTION").join(n), b"x").unwrap();
        }
        for n in ["Awa - DSC_0001.jpg", "DSC_0003.jpg", "DSC_0003_v2.jpg", "DSC_00012.jpg"] {
            fs::write(t.join("04_LIVRAISON").join(n), b"x").unwrap();
        }
        crate::projects::save(&t, &crate::projects::Project { id: "p".into(), ..Default::default() }).unwrap();
        let r = check_delivery(t.to_str().unwrap(), None, None);
        assert_eq!(r.selected, 3);
        assert_eq!(r.missing, vec!["DSC_0002.NEF"]);
        assert_eq!(r.extra, vec!["DSC_00012.jpg"]);
        assert_eq!(r.duplicates.len(), 1);
        assert_eq!(r.duplicates[0].0, "DSC_0003.JPG");
        let d = delivered_in(t.join("02_SELECTION").to_str().unwrap());
        assert_eq!(d, vec!["DSC_0001.NEF", "DSC_0003.JPG", "DSC_0003.NEF"]);
        let v = collect(&[t.to_string_lossy().into_owned()], Some("photo"), 100);
        assert_eq!(v.len(), 8);
        let _ = fs::remove_dir_all(&t);
    }

    #[test]
    fn delivery_folder_is_found_or_created() {
        let d = std::env::temp_dir().join(format!("s8-livr-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("A/Livraison finale")).unwrap();
        fs::create_dir_all(d.join("B")).unwrap();
        let get = |n: &str| delivery_folder(&d.join(n).to_string_lossy()).unwrap();
        assert!(get("A").ends_with("Livraison finale"));
        assert!(get("B").ends_with("04_LIVRAISON") && d.join("B/04_LIVRAISON").is_dir());
        assert!(delivery_folder(&d.join("absent").to_string_lossy()).is_err());
        let _ = fs::remove_dir_all(&d);
    }
}

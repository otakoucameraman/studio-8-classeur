//! Opérations sur les fichiers et dossiers : déplacer, copier, renommer, supprimer un
//! dossier, et contrôle d'une livraison (retouches comparées à la Sélection).
//! Règle commune : on n'écrase jamais rien. Si un nom existe déjà, le nouveau devient
//! « nom (2) », « nom (3) »…

use crate::files::Progress;
use crate::{drives, projects, scan, xmp};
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

/// Place de `src` à l'endroit voulu sans rien écraser : ce nom, sinon « nom (2) », « nom (3) »…
/// Aucune : le même fichier (contenu identique) y est déjà.
pub fn free_slot(src: &Path, target: PathBuf) -> Option<PathBuf> {
    let (stem, ext) = (stem(&target.file_name()?.to_string_lossy()), target.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default());
    let mut t = target.clone();
    let mut i = 1;
    while fs::symlink_metadata(&t).is_ok() {
        if t.is_file() && crate::online::same_content(src, &t) {
            return None;
        }
        i += 1;
        t = target.with_file_name(format!("{stem} ({i}){ext}"));
    }
    Some(t)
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
    crate::agent::at_work_here() && CANCEL.load(std::sync::atomic::Ordering::Relaxed)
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

/// Place libre sur le disque de `path` (ou du premier dossier existant au-dessus). None : inconnue.
fn free_space(path: &Path) -> Option<u64> {
    let dir = path.ancestors().find(|a| a.exists())?;
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let c = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
        #[cfg(target_os = "macos")]
        {
            let mut s: libc::statfs = unsafe { std::mem::zeroed() };
            let ok = unsafe { libc::statfs(c.as_ptr(), &mut s) } == 0;
            (ok && s.f_blocks > 0).then(|| s.f_bavail * s.f_bsize as u64)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
            let ok = unsafe { libc::statvfs(c.as_ptr(), &mut s) } == 0;
            #[allow(clippy::unnecessary_cast)]
            (ok && s.f_blocks > 0).then(|| s.f_bavail as u64 * s.f_frsize as u64)
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        extern "system" {
            fn GetDiskFreeSpaceExW(dir: *const u16, free: *mut u64, total: *mut u64, all_free: *mut u64) -> i32;
        }
        let w: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
        let (mut free, mut total) = (0u64, 0u64);
        let ok = unsafe { GetDiskFreeSpaceExW(w.as_ptr(), &mut free, &mut total, std::ptr::null_mut()) } != 0;
        (ok && total > 0).then_some(free)
    }
}

/// Assez de place pour copier `need` octets vers `dest` ? Dit avant de commencer, pas au milieu.
pub(crate) fn room(dest: &Path, need: u64) -> Result<(), String> {
    match free_space(dest) {
        Some(free) if need > free => {
            let go = |b: u64| if b >= 100_000_000 { format!("{:.1} Go", b as f64 / 1e9).replace('.', ",") } else { format!("{} Mo", b.div_ceil(1_000_000)) };
            Err(format!("pas assez de place sur le disque : il faut {}, il reste {}. Libérez de la place, puis recommencez", go(need), go(free)))
        }
        _ => Ok(()),
    }
}

/// Pareil pour des dossiers à copier : ce qui est déjà arrivé (même taille) ne compte pas.
pub(crate) fn room_for(from: &[&Path], to: &[&Path], disk: &Path) -> Result<(), String> {
    let mut need = 0;
    for (src, dst) in from.iter().zip(to) {
        let mut stack = vec![src.to_path_buf()];
        while let Some(d) = stack.pop() {
            for e in fs::read_dir(&d).into_iter().flatten().flatten() {
                let p = e.path();
                if e.file_type().is_ok_and(|t| t.is_dir()) {
                    stack.push(p);
                    continue;
                }
                let n = e.metadata().map(|m| m.len()).unwrap_or(0);
                let there = p.strip_prefix(src).ok().and_then(|r| fs::metadata(dst.join(r)).ok()).map(|m| m.len());
                need += if there == Some(n) { 0 } else { n };
            }
        }
    }
    room(disk, need)
}

/// Lit tout `from` : (nombre d'octets, empreinte).
fn pour(from: &mut dyn io::Read, to: &mut dyn FnMut(&[u8]) -> io::Result<()>) -> io::Result<(u64, u64)> {
    let (mut h, mut n) = (xxhash_rust::xxh3::Xxh3::new(), 0);
    let mut buf = vec![0; 4 << 20];
    loop {
        let k = from.read(&mut buf)?;
        if k == 0 {
            return Ok((n, h.digest()));
        }
        h.update(&buf[..k]);
        to(&buf[..k])?;
        n += k as u64;
    }
}

#[cfg(test)]
thread_local! {
    /// Essais : abîme la copie, comme un disque ou un câble défaillant.
    static SPOIL: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Écrit un fichier pour de bon sur le disque. Un disque partagé en réseau ne sait pas toujours le
/// faire à la demande : ce n'est pas un échec, la copie est relue juste après. Une vraie erreur, si.
pub(crate) fn flush(f: &fs::File) -> io::Result<()> {
    let e = match f.sync_all() {
        Err(e) if cannot_flush(&e) => e,
        r => return r,
    };
    // Mac : l'écriture complète (F_FULLFSYNC) est refusée, la simple passe.
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        if unsafe { libc::fsync(f.as_raw_fd()) } != 0 {
            let e = io::Error::last_os_error();
            return if cannot_flush(&e) { Ok(()) } else { Err(e) };
        }
    }
    let _ = e;
    Ok(())
}

/// « Ce disque ne sait pas faire ça », et non « l'écriture a échoué ».
fn cannot_flush(e: &io::Error) -> bool {
    #[cfg(unix)]
    let codes = [libc::ENOTSUP, libc::EOPNOTSUPP, libc::EINVAL, libc::ENOTTY, libc::ENOSYS];
    // ERROR_INVALID_FUNCTION, ERROR_NOT_SUPPORTED
    #[cfg(not(unix))]
    let codes = [1, 50];
    e.kind() == io::ErrorKind::Unsupported || e.raw_os_error().is_some_and(|c| codes.contains(&c))
}

/// Copie un fichier ou un dossier entier. Chaque fichier copié est écrit pour de bon sur le disque,
/// puis relu et comparé à l'original : un déplacement supprime l'original juste après.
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
            let mut from = Stoppable(fs::File::open(src)?);
            let mut to = fs::File::create(&tmp)?;
            let (n, sum) = pour(&mut from, &mut |b| io::Write::write_all(&mut to, b))?;
            #[cfg(test)]
            if SPOIL.get() {
                use std::io::{Seek, Write};
                to.rewind()?;
                to.write_all(b"?")?;
            }
            flush(&to)?;
            if let Ok(t) = md.modified() {
                let _ = to.set_modified(t);
            }
            drop(to);
            if pour(&mut Stoppable(fs::File::open(&tmp)?), &mut |_| Ok(()))? != (n, sum) {
                return Err(io::Error::other("la copie relue est différente de l'original : l'original est gardé"));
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

pub(crate) fn move_one(src: &Path, dst: &Path) -> io::Result<u64> {
    let bytes = size_of(src);
    match fs::rename(src, dst) {
        Ok(()) => Ok(bytes),
        // Autre disque : copie vérifiée, puis suppression de l'original.
        Err(_) if !dst.exists() => {
            room(dst, bytes).map_err(io::Error::other)?;
            let n = copy_any(src, dst).inspect_err(|_| {
                let _ = if dst.is_dir() { fs::remove_dir_all(dst) } else { fs::remove_file(dst) };
            })?;
            // `src` relu aussi : un fichier ajouté pendant la copie serait perdu.
            if size_of(dst) != bytes || size_of(src) != bytes {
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
            for sc in [sc, crate::raw::sidecar(&p), crate::raw::store_path(&p)] {
                if sc.exists() && !set.contains(&sc) && !out.contains(&sc) {
                    out.push(sc);
                }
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
        let exports = if src.is_dir() { projects::exports_under(src) } else { Vec::new() };
        match move_one(src, &target) {
            Ok(n) => {
                projects::keep_exports(&target, &exports);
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
    let list = with_sidecars(items);
    room(dest_p, list.iter().map(|p| size_of(p)).sum())?;
    fs::create_dir_all(dest_p).map_err(|e| e.to_string())?;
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

/// Annule un déplacement : chaque fichier revient à sa place (si elle est libre). Les dossiers vidés
/// puis retirés par le déplacement sont recréés.
///
/// Un fichier qui ne peut pas revenir n'arrête pas les autres : ils reviennent tous, puis on le dit.
pub fn undo_moves(moves: &[(String, String)]) -> Result<usize, String> {
    let mut n = 0;
    let mut stuck: Vec<(String, String)> = Vec::new();
    for (from, to) in moves.iter().rev() {
        let (from, to) = (Path::new(from), Path::new(to));
        if from.exists() || !to.exists() {
            // Déjà revenu lors d'un premier essai.
            n += (from.exists() && !to.exists()) as usize;
            continue;
        }
        match from.parent().map(fs::create_dir_all).unwrap_or(Ok(())).and_then(|_| move_one(to, from)) {
            Ok(_) => n += 1,
            Err(e) => stuck.push((to.to_string_lossy().into_owned(), e.to_string())),
        }
    }
    crate::clients::undone(moves);
    if let Some((p, e)) = stuck.first() {
        let k = stuck.len();
        let what = if k > 1 { format!("{k} éléments n'ont pas pu revenir et sont restés à leur place, dont") } else { "un élément n'a pas pu revenir et est resté à sa place :".into() };
        return Err(format!("{n} remis à leur place, mais {what} « {p} » ({e})"));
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
    // Le dossier des retouches porte le nom et la date du projet : il reste lié au projet renommé.
    let exports = if src.is_dir() { projects::exports_under(src) } else { Vec::new() };
    fs::rename(src, &dst).map_err(|e| e.to_string())?;
    projects::keep_exports(&dst, &exports);
    if src.extension().map(|e| !e.eq_ignore_ascii_case("xmp")).unwrap_or(false) && sc.exists() && sc != *src {
        let nsc = xmp::sidecar(&dst);
        if !nsc.exists() {
            let _ = fs::rename(&sc, nsc);
        }
    }
    for (dev, ndev) in [(crate::raw::sidecar(src), crate::raw::sidecar(&dst)), (crate::raw::store_path(src), crate::raw::store_path(&dst))] {
        if dev.exists() && !ndev.exists() {
            let _ = fs::rename(&dev, ndev);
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
    const COMMON: &[&str] = &["shooting", "photo", "photos", "client", "clients", "mariage", "wedding", "studio", "seance", "les", "des", "and", "livraison", "selection", "video", "videos",
        // Le mois d'« Awa - 12 décembre » ne dit rien du client.
        "janvier", "fevrier", "mars", "avril", "mai", "juin", "juillet", "aout", "septembre", "octobre", "novembre", "decembre"];
    plain.split_whitespace().filter(|w| w.len() >= 3 && !COMMON.contains(w) && !w.chars().all(|c| c.is_ascii_digit())).map(String::from).collect()
}

/// Livraison rangée ailleurs que dans le projet (ex. « LIVRAISON CLIENTS/Awa ») :
/// on cherche, près du projet, un dossier de livraison dont un sous-dossier porte le même nom.
/// Seulement pour ses anciens dossiers : dans PHOTOS RETOUCHEES, chaque projet a sa place exacte
/// (`export_dir`), et les retouches d'« Awa - 03 mars » ne sont pas celles d'« Awa - 12 décembre ».
fn delivery_elsewhere(root: &Path) -> Option<PathBuf> {
    let name = root.file_name()?.to_string_lossy().into_owned();
    let want = name_tokens(&name);
    if want.is_empty() {
        return None;
    }
    let day = |n: &str| crate::shoots::trailing_date(n).map(|t| (t.day, t.month));
    let mine = day(&name);
    let apart: Vec<PathBuf> = drives::drive_root_of(root)
        .and_then(|r| drives::read_config(&r).map(|c| vec![r.join(&c.layout.photo_exports), r.join(&c.layout.video_exports)]))
        .unwrap_or_default();
    let dirs = |d: &Path| -> Vec<PathBuf> {
        fs::read_dir(d).into_iter().flatten().flatten()
            .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false) && !e.file_name().to_string_lossy().starts_with('.'))
            .map(|e| e.path()).collect()
    };
    let mut best: Option<(usize, PathBuf)> = None;
    for anc in root.ancestors().skip(1).take(4) {
        for liv in dirs(anc).into_iter().filter(|d| is_delivery(&d.file_name().unwrap_or_default().to_string_lossy()) && !apart.contains(d)) {
            let mut stack: Vec<(PathBuf, u32)> = dirs(&liv).into_iter().map(|d| (d, 1)).collect();
            while let Some((d, depth)) = stack.pop() {
                let n = d.file_name().unwrap_or_default().to_string_lossy().into_owned();
                let other_day = matches!((mine, day(&n)), (Some(a), Some(b)) if a != b);
                let score = name_tokens(&n).iter().filter(|t| want.contains(t)).count();
                if score > 0 && !other_day && best.as_ref().map_or(true, |(b, _)| score > *b) {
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

/// Dossiers où sont les retouches d'un projet : son dossier à part, et l'ancien 04_LIVRAISON resté
/// dans le projet s'il contient des photos. Rien là : une ancienne livraison rangée ailleurs sous le
/// même nom (« LIVRAISON CLIENTS/Awa »).
fn deliveries_of(root: &Path) -> Vec<PathBuf> {
    let apart = crate::projects::export_dir(root);
    let old = subdir(root, drives::is_export_subdir);
    let mut out: Vec<PathBuf> = [Some(apart.clone()), old.clone()].into_iter().flatten().filter(|d| !photos_in(d, 2).is_empty()).collect();
    if out.is_empty() {
        // Encore vide : on montre quand même où arriveront les retouches.
        out.extend(delivery_elsewhere(root).or(Some(apart).filter(|d| d.is_dir())).or(old));
    }
    out
}

/// Photos livrées de tous ces dossiers ; un fichier présent dans les deux ne compte qu'une fois.
fn delivered_names(dirs: &[PathBuf]) -> Vec<String> {
    let mut seen = HashSet::new();
    dirs.iter().flat_map(|d| photos_in(d, 2)).filter(|n| dirs.len() < 2 || seen.insert(n.to_lowercase())).collect()
}

/// Séance à laquelle est un dossier ouvert : son projet, sinon le dossier au-dessus de « RAW », « DOT »
/// ou « Sélection » (Pictures/Awa/RAW -> Awa). Un dossier de retouches créé à côté de « RAW » serait DANS
/// la séance, et partirait avec elle.
fn shoot_root(dir: &Path) -> PathBuf {
    use crate::shoots::{classify, label, Kind};
    if let Some(p) = crate::projects::find_root(dir) {
        return p;
    }
    const HOME: &[&str] = &["desktop", "bureau", "downloads", "telechargements", "documents", "pictures", "images", "movies", "videos", "users", "home"];
    let up = dir.ancestors().take_while(|a| !crate::clients::is_disk(a)).find(|a| {
        let n = label(a);
        !(classify(&n) == Kind::Work || crate::clients::work_name(&n))
    });
    match up {
        Some(a) if a != dir && matches!(classify(&label(a)), Kind::Name | Kind::Mixed | Kind::Date | Kind::Day) && !HOME.contains(&crate::shoots::fold(&label(a)).as_str())
            && !a.parent().is_some_and(|p| ["users", "home"].contains(&crate::shoots::fold(&label(p)).as_str())) => a.to_path_buf(),
        _ => dir.to_path_buf(),
    }
}

/// Dossier des photos retouchées (ou vidéos finales) du projet, créé s'il manque : à part, hors du
/// projet, que le photographe supprime une fois fini.
pub fn delivery_folder(project: &str) -> Result<String, String> {
    let root = shoot_root(Path::new(project));
    if !root.is_dir() {
        return Err("Le dossier du projet est introuvable.".into());
    }
    let d = crate::projects::export_dir(&root);
    fs::create_dir_all(&d).map_err(|e| format!("Création du dossier impossible : {e}"))?;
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

/// Compare les retouches à la Sélection (dossiers du projet, ou donnés).
pub fn check_delivery(project: &str, selection: Option<&str>, delivery: Option<&str>) -> DeliveryCheck {
    let root = shoot_root(Path::new(project));
    let sel_dir = selection.map(PathBuf::from).or_else(|| subdir(&root, crate::captureone::is_selection));
    let liv_dirs = delivery.map(|d| vec![PathBuf::from(d)]).unwrap_or_else(|| deliveries_of(&root));
    let mut r = DeliveryCheck {
        selection_dir: sel_dir.as_ref().map(|p| p.to_string_lossy().into_owned()),
        delivery_dir: liv_dirs.first().map(|p| p.to_string_lossy().into_owned()),
        ..Default::default()
    };
    let sel = sel_dir.as_deref().map(|d| photos_in(d, 0)).unwrap_or_default();
    let liv = delivered_names(&liv_dirs);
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

/// Noms des photos de `dir` déjà retouchées (dossier à part ou ancienne livraison du projet).
pub fn delivered_in(dir: &str) -> Vec<String> {
    let d = Path::new(dir);
    let Some(root) = crate::projects::find_root(d) else { return Vec::new() };
    let liv = deliveries_of(&root);
    if liv.iter().any(|l| d.starts_with(l)) {
        return Vec::new();
    }
    let liv_stems: Vec<String> = delivered_names(&liv).iter().map(|n| stem(n)).collect();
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
        assert_eq!(deliveries_of(&proj), vec![liv.clone()]);
        // Anciennes livraisons d'un autre jour, ou rangées par mois : pas celles de cette séance.
        let dated = t.join("CLIENT").join("Yao - 12 décembre");
        fs::create_dir_all(&dated).unwrap();
        for n in ["Yao - 03 mars", "Décembre"] {
            fs::create_dir_all(t.join("LIVRAISON CLIENTS").join(n)).unwrap();
        }
        assert!(deliveries_of(&dated).is_empty());
        let same = t.join("LIVRAISON CLIENTS/Yao 12 décembre");
        fs::create_dir_all(&same).unwrap();
        assert_eq!(deliveries_of(&dated), vec![same]);
        let _ = fs::remove_dir_all(&t);
    }

    /// Disque enregistré : place exacte dans PHOTOS RETOUCHEES, réunie avec l'ancien 04_LIVRAISON.
    #[test]
    fn delivery_apart_is_exact_and_merged_with_the_old_one() {
        let t = tmp("liv-part");
        let mut c = drives::register(&t, "B", "baladeur").unwrap();
        // Même un nom de dossier à part qui contient « livraison » ne passe pas par la recherche floue.
        c.layout.photo_exports = "LIVRAISONS".into();
        drives::write_config(&t, &c).unwrap();
        let mk = |rel: &str, date: &str| {
            let p = t.join(rel);
            fs::create_dir_all(p.join("02_SELECTION")).unwrap();
            crate::projects::save(&p, &crate::projects::Project { id: rel.into(), shoot_date: date.into(), ..Default::default() }).unwrap();
            p
        };
        let dec = mk("PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre", "2026-12-12");
        let mars = mk("PHOTOS/CLIENTS/2026/Mars/Awa - 03 mars", "2026-03-03");
        for n in ["DSC_1000.NEF", "DSC_2000.NEF", "DSC_3000.NEF"] {
            fs::write(dec.join("02_SELECTION").join(n), b"x").unwrap();
        }
        let apart = PathBuf::from(delivery_folder(mars.to_str().unwrap()).unwrap());
        assert_eq!(apart, t.join("LIVRAISONS/2026/Mars/Awa - 03 mars"));
        assert!(apart.is_dir() && !mars.join("04_LIVRAISON").exists());
        fs::write(apart.join("DSC_1000.jpg"), b"x").unwrap();
        let r = check_delivery(dec.to_str().unwrap(), None, None);
        assert_eq!((r.delivered, r.missing.len()), (0, 3), "les retouches de mars ne sont pas celles de décembre");
        assert!(delivered_in(dec.join("02_SELECTION").to_str().unwrap()).is_empty());
        // Ancienne livraison dans le projet ET dossier à part : les deux comptent, sans doublon.
        fs::create_dir_all(dec.join("04_LIVRAISON")).unwrap();
        let apart = PathBuf::from(delivery_folder(dec.join("02_SELECTION").to_str().unwrap()).unwrap());
        assert_eq!(apart, t.join("LIVRAISONS/2026/Décembre/Awa - 12 décembre"));
        for f in [dec.join("04_LIVRAISON/DSC_1000.jpg"), dec.join("04_LIVRAISON/DSC_2000.jpg"), apart.join("DSC_2000.jpg")] {
            fs::write(f, b"x").unwrap();
        }
        let r = check_delivery(dec.to_str().unwrap(), None, None);
        assert_eq!((r.delivered, r.ok.len(), r.missing, r.duplicates.len()), (2, 2, vec!["DSC_3000.NEF".to_string()], 0));
        assert_eq!(r.delivery_dir.as_deref(), apart.to_str());
        assert_eq!(delivered_in(dec.join("02_SELECTION").to_str().unwrap()), vec!["DSC_1000.NEF", "DSC_2000.NEF"]);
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
        // Dossier d'origine retiré entre-temps : l'annulation le recrée.
        let r = move_paths(None, &[a.join("x.NEF").to_string_lossy().into_owned()], b.to_str().unwrap()).unwrap();
        fs::remove_dir(&a).unwrap();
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
        fs::create_dir_all(d.join("V")).unwrap();
        crate::projects::save(&d.join("V"), &crate::projects::Project { media: "video".into(), ..Default::default() }).unwrap();
        let get = |n: &str| PathBuf::from(delivery_folder(&d.join(n).to_string_lossy()).unwrap());
        // Disque pas enregistré : à côté du projet, jamais dedans, même s'il a une ancienne livraison.
        assert_eq!(get("A"), d.join("PHOTOS RETOUCHEES/A"));
        assert_eq!(get("V"), d.join("VIDEOS EXPORTEES/V"));
        assert!(get("A").is_dir() && get("V").is_dir() && !d.join("V/03_EXPORT").exists());
        assert_eq!(get("A"), d.join("PHOTOS RETOUCHEES/A"), "retrouvé la 2e fois");
        assert!(delivery_folder(&d.join("absent").to_string_lossy()).is_err());
        let _ = fs::remove_dir_all(&d);
    }

    /// Autre disque : si la copie relue n'est pas l'original, l'original reste.
    #[test]
    fn a_spoiled_copy_never_costs_the_original() {
        let t = tmp("abimee");
        fs::create_dir_all(t.join("a/sous")).unwrap();
        fs::write(t.join("a/sous/DSC_1.NEF"), b"photo brute").unwrap();
        SPOIL.set(true);
        let r = copy_any(&t.join("a"), &t.join("b"));
        SPOIL.set(false);
        assert!(r.unwrap_err().to_string().contains("différente"));
        assert!(!t.join("b/sous/DSC_1.NEF").exists() && fs::read_dir(t.join("b/sous")).unwrap().count() == 0, "pas de copie abîmée");
        fs::remove_dir_all(t.join("b")).unwrap();
        assert_eq!(copy_any(&t.join("a"), &t.join("b")).unwrap(), 11);
        assert_eq!(fs::read(t.join("b/sous/DSC_1.NEF")).unwrap(), b"photo brute");
        let _ = fs::remove_dir_all(&t);
    }

    #[test]
    fn retouches_of_an_open_raw_folder_are_made_outside_the_shooting() {
        let t = tmp("raw-ouvert");
        for d in ["Pictures/Awa/RAW", "Pictures/Awa/DOT/100NIKON", "Pictures/Awa/Sélection", "Pictures/RAW"] {
            fs::create_dir_all(t.join(d)).unwrap();
            fs::write(t.join(d).join("DSC_1.NEF"), b"x").unwrap();
        }
        let get = |d: &str| PathBuf::from(delivery_folder(t.join(d).to_str().unwrap()).unwrap());
        for d in ["Pictures/Awa/RAW", "Pictures/Awa/DOT/100NIKON", "Pictures/Awa/Sélection", "Pictures/Awa"] {
            assert_eq!(get(d), t.join("Pictures/PHOTOS RETOUCHEES/Awa"), "{d}");
        }
        assert_eq!(get("Pictures/RAW"), t.join("Pictures/PHOTOS RETOUCHEES/RAW"), "pas de séance au-dessus");
        // Disque enregistré : le nom de la séance, pas « RAW ».
        drives::register(&t, "B", "baladeur").unwrap();
        fs::create_dir_all(t.join("Copie Stella/RAW")).unwrap();
        fs::write(t.join("Copie Stella/RAW/DSC_1.NEF"), b"x").unwrap();
        let d = get("Copie Stella/RAW");
        assert!(d.starts_with(t.join("PHOTOS RETOUCHEES")) && crate::shoots::label(&d).starts_with("Copie Stella - "), "{d:?}");
        let _ = fs::remove_dir_all(&t);
    }

    /// Un disque qui ne sait pas « écrire pour de bon » n'empêche pas la copie ; une vraie panne, si.
    #[test]
    fn a_disk_that_cannot_flush_is_not_a_failure() {
        #[cfg(target_os = "linux")]
        {
            let f = fs::File::options().write(true).open("/dev/null").unwrap();
            assert!(f.sync_all().is_err(), "ce fichier refuse l'écriture forcée");
            flush(&f).unwrap();
        }
        #[cfg(unix)]
        {
            assert!([libc::ENOTSUP, libc::EINVAL].iter().all(|c| cannot_flush(&io::Error::from_raw_os_error(*c))));
            assert!([libc::EIO, libc::ENOSPC, libc::EBADF].iter().all(|c| !cannot_flush(&io::Error::from_raw_os_error(*c))));
        }
    }

    #[test]
    fn undo_goes_on_after_a_file_that_cannot_come_back() {
        let t = tmp("annuler");
        for n in ["1", "2", "3"] {
            fs::create_dir_all(t.join(format!("src{n}"))).unwrap();
            fs::write(t.join(format!("src{n}/a.NEF")), n).unwrap();
        }
        fs::create_dir_all(t.join("dest")).unwrap();
        let s = |p: &str| t.join(p).to_string_lossy().into_owned();
        let r = move_paths(None, &[s("src1/a.NEF"), s("src2/a.NEF"), s("src3/a.NEF")], &s("dest")).unwrap();
        // « src2 » est devenu un fichier : a.NEF ne peut plus y revenir.
        fs::remove_dir(t.join("src2")).unwrap();
        fs::write(t.join("src2"), b"x").unwrap();
        let e = undo_moves(&r.moves).unwrap_err();
        assert!(e.starts_with("2 remis à leur place") && e.contains("a (2).NEF"), "{e}");
        assert_eq!((fs::read(t.join("src1/a.NEF")).unwrap(), fs::read(t.join("src3/a.NEF")).unwrap()), (b"1".to_vec(), b"3".to_vec()));
        assert_eq!(fs::read(t.join("dest/a (2).NEF")).unwrap(), b"2", "resté où il était");
        // « Réessayer » une fois la place libre : tout est compté, aussi ce qui était déjà revenu.
        fs::remove_file(t.join("src2")).unwrap();
        assert_eq!(undo_moves(&r.moves).unwrap(), 3);
        assert_eq!(fs::read(t.join("src2/a.NEF")).unwrap(), b"2");
        let _ = fs::remove_dir_all(&t);
    }

    #[test]
    fn not_enough_room_is_said_before_copying() {
        let t = tmp("place");
        assert!(free_space(&t.join("pas/encore/créé")).is_some());
        assert!(room(&t, 1).is_ok());
        let e = room(&t, u64::MAX).unwrap_err();
        assert!(e.contains("pas assez de place") && e.contains("Go"), "{e}");
        // Ce qui est déjà arrivé ne compte pas.
        fs::create_dir_all(t.join("a")).unwrap();
        fs::write(t.join("a/x"), b"123").unwrap();
        assert!(room_for(&[&t.join("a")], &[&t.join("b")], &t).is_ok());
        let _ = fs::remove_dir_all(&t);
    }
}

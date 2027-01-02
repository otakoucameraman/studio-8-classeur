//! Opérations sur les fichiers et dossiers : déplacer, copier, renommer, supprimer un
//! dossier, et contrôle d'une livraison (retouches comparées à la Sélection).
//! Règle commune : on n'écrase jamais rien. Si un nom existe déjà, le nouveau devient
//! « nom (2) », « nom (3) »…

use crate::files::{self, is_xmp, Progress};
use crate::online::same_content;
use crate::{drives, projects, scan, xmp};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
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

/// Ce nom, puis « nom (2) », « nom (3) »…
pub fn names(target: &Path) -> impl Iterator<Item = PathBuf> {
    let dir = target.parent().map(Path::to_path_buf).unwrap_or_default();
    let name = target.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let is_dir = target.is_dir();
    let (stem, ext) = match (is_dir, name.rfind('.')) {
        (false, Some(i)) if i > 0 => (name[..i].to_string(), name[i..].to_string()),
        _ => (name.clone(), String::new()),
    };
    std::iter::once(target.to_path_buf()).chain((2..100_000).map(move |i| dir.join(format!("{stem} ({i}){ext}"))))
}

/// « photo.jpg » -> « photo (2).jpg » si besoin.
pub fn unique(target: PathBuf) -> PathBuf {
    let free = names(&target).find(|c| fs::symlink_metadata(c).is_err());
    free.unwrap_or(target)
}

/// Place de `src` à l'endroit voulu sans rien écraser : ce nom, sinon « nom (2) », « nom (3) »…
/// Aucune : le même fichier (contenu identique) y est déjà.
pub fn free_slot(src: &Path, target: PathBuf) -> Option<PathBuf> {
    let (stem, ext) = (stem(&target.file_name()?.to_string_lossy()), target.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default());
    let mut t = target.clone();
    let mut i = 1;
    while fs::symlink_metadata(&t).is_ok() {
        if t.is_file() && same_content(src, &t) {
            return None;
        }
        i += 1;
        t = target.with_file_name(format!("{stem} ({i}){ext}"));
    }
    Some(t)
}

fn valid_name(name: &str) -> Result<&str, String> {
    // Windows retire lui-même les points et les espaces de la fin : le nom affiché serait faux.
    let n = name.trim().trim_end_matches(['.', ' ']);
    if n.is_empty() || n.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|']) || n.chars().any(char::is_control) {
        return Err("nom invalide (évitez / \\ : * ? \" < > |)".into());
    }
    let stem = n.split('.').next().unwrap_or(n).trim_end().to_ascii_uppercase();
    let port = |p: &str| stem.strip_prefix(p).is_some_and(|x| matches!(x.as_bytes(), [b'1'..=b'9']));
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") || port("COM") || port("LPT") {
        return Err(format!("« {n} » est un nom réservé par Windows : choisissez-en un autre"));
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
pub(crate) fn free_space(path: &Path) -> Option<u64> {
    #[cfg(test)]
    if let Some(n) = FREE.get() {
        return Some(n);
    }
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
    /// Essais : place libre annoncée par le disque.
    pub(crate) static FREE: std::cell::Cell<Option<u64>> = const { std::cell::Cell::new(None) };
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
    match crate::corbeille::patient(src, dst) {
        Ok(()) => Ok(bytes),
        // Autre disque : copie vérifiée, puis suppression de l'original.
        Err(e) if !dst.exists() => {
            // Même disque, mais refusé (fichier ouvert sous Windows) : copier puis effacer viderait
            // le dossier à moitié. Rien ne bouge.
            if e.kind() != io::ErrorKind::CrossesDevices && crate::clients::same_disk(src, dst.parent().unwrap_or(dst)) {
                return Err(io::Error::new(e.kind(), format!("rien n'a bougé, un fichier est peut-être ouvert dans un autre logiciel ({e})")));
            }
            room(dst, bytes).map_err(io::Error::other)?;
            let n = copy_any(src, dst).inspect_err(|_| {
                let _ = if dst.is_dir() { fs::remove_dir_all(dst) } else { fs::remove_file(dst) };
            })?;
            // `src` relu aussi : un fichier ajouté pendant la copie serait perdu.
            if size_of(dst) != bytes || size_of(src) != bytes {
                return Err(io::Error::other("vérification de la copie échouée : l'original est gardé"));
            }
            // Lève la lecture seule des photos protégées dans l'appareil (Windows).
            crate::corbeille::wipe(src, &mut || true)
                .map_err(|e| io::Error::new(e.kind(), format!("tout est copié à destination, mais l'original n'a pas pu être entièrement effacé : un fichier est peut-être ouvert ({e})")))?;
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

/// Un fichier (ou un dossier entier) à déplacer ou copier.
struct Piece {
    src: PathBuf,
    /// Sous-dossier d'arrivée : « CaptureOne/Settings153 » pour un réglage Capture One, sinon vide.
    sub: PathBuf,
    /// Nom coupé là où s'ajoute « (2) » : « DSC_1 » et « .NEF.cos ».
    stem: String,
    rest: String,
    /// Réglage ajouté tout seul : la photo qu'il accompagne.
    of: Option<PathBuf>,
}

impl Piece {
    fn at(&self, dest: &Path, suffix: &str) -> PathBuf {
        dest.join(&self.sub).join(format!("{}{suffix}{}", self.stem, self.rest))
    }
}

/// Réglages Capture One des photos d'un dossier : (dossier de réglages, noms des fichiers).
fn c1_settings(dir: &Path) -> Vec<(PathBuf, Vec<String>)> {
    let list = |d: &Path| fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect::<Vec<_>>();
    let c1 = dir.join("CaptureOne");
    list(&c1).into_iter().filter(|n| n.starts_with("Settings")).map(|n| (Path::new("CaptureOne").join(&n), list(&c1.join(&n)))).collect()
}

/// Le fichier de réglages `f` est-il à la photo `photo` ? « DSC_1.NEF.cos » pour « DSC_1.NEF ».
fn belongs(f: &str, photo: &str) -> bool {
    f.get(..photo.len()).is_some_and(|p| p.eq_ignore_ascii_case(photo)) && f[photo.len()..].starts_with('.')
}

/// Fichiers et dossiers à traiter, avec les réglages de chaque photo (.xmp, Capture One…). Les fichiers
/// d'une même photo sont réunis : ils gardent toujours le même nom. Les réglages viennent après elle.
fn groups(items: &[String]) -> Vec<Vec<Piece>> {
    let set: HashSet<PathBuf> = items.iter().map(PathBuf::from).collect();
    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut c1: HashMap<PathBuf, Vec<(PathBuf, Vec<String>)>> = HashMap::new();
    let mut index: HashMap<(PathBuf, String), usize> = HashMap::new();
    let mut out: Vec<Vec<Piece>> = Vec::new();
    for p in items.iter().map(PathBuf::from) {
        if !seen.insert(p.clone()) {
            continue;
        }
        let name = p.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let dir = p.parent().map(Path::to_path_buf).unwrap_or_default();
        if p.is_dir() {
            out.push(vec![Piece { src: p, sub: PathBuf::new(), stem: name, rest: String::new(), of: None }]);
            continue;
        }
        // « DSC_1.NEF.s8dev » : même photo que « DSC_1.NEF ».
        let st = stem(name.strip_suffix(".s8dev").or(name.strip_suffix(".s8ia")).unwrap_or(&name));
        let k = *index.entry((dir.clone(), st.to_lowercase())).or_insert_with(|| {
            out.push(Vec::new());
            out.len() - 1
        });
        let piece = |src: PathBuf, sub: &Path, name: &str, of: Option<&PathBuf>| {
            let (a, b) = name.split_at(st.len());
            Piece { src, sub: sub.to_path_buf(), stem: a.into(), rest: b.into(), of: of.cloned() }
        };
        out[k].push(piece(p.clone(), Path::new(""), &name, None));
        if is_xmp(&p) || !p.is_file() {
            continue;
        }
        for sc in [xmp::sidecar(&p), crate::raw::sidecar(&p), crate::raw::store_path(&p)] {
            if sc.exists() && !set.contains(&sc) && seen.insert(sc.clone()) {
                let n = sc.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
                out[k].push(piece(sc, Path::new(""), &n, Some(&p)));
            }
        }
        for (sub, files) in c1.entry(dir.clone()).or_insert_with(|| c1_settings(&dir)) {
            for f in files.iter().filter(|f| belongs(f, &name)) {
                out[k].push(piece(dir.join(&*sub).join(f), sub, f, Some(&p)));
            }
        }
    }
    for g in &mut out {
        g.sort_by_key(|p| p.of.is_some());
    }
    out
}

/// « », « (2) », « (3) »… : le premier où tout le groupe a sa place dans `dest` sans rien écraser, et sans
/// donner son .xmp à une autre photo du même nom. Un .xmp identique déjà là convient : le RAW rejoint son JPEG.
fn free_suffix(group: &[Piece], dest: &Path, there: &HashMap<String, Vec<PathBuf>>) -> String {
    let photo = group.iter().any(|p| !is_xmp(&p.src));
    let fits = |s: &str| group.iter().all(|p| {
        let t = p.at(dest, s);
        match (fs::symlink_metadata(&t).is_err(), photo && is_xmp(&p.src)) {
            (free, false) => free,
            (true, true) => !there.contains_key(&format!("{}{s}", p.stem).to_lowercase()),
            (false, true) => same_content(&p.src, &t),
        }
    });
    let mut s = String::new();
    let mut i = 2;
    while !fits(&s) {
        s = format!(" ({i})");
        i += 1;
    }
    s
}

/// Déplace des fichiers et dossiers dans `dest` (glisser-déposer, couper-coller).
pub fn move_paths(app: Option<&AppHandle>, items: &[String], dest: &str) -> Result<OpReport, String> {
    if !Path::new(dest).is_dir() {
        return Err(format!("dossier de destination introuvable : {dest}"));
    }
    drives::check_off_limits(items)?;
    Ok(transfer(app, items, groups(items), dest, false))
}

/// Copie des fichiers et dossiers dans `dest` (copier-coller). Rien n'est écrasé.
pub fn copy_paths(app: Option<&AppHandle>, items: &[String], dest: &str) -> Result<OpReport, String> {
    let list = groups(items);
    room(Path::new(dest), list.iter().flatten().map(|p| size_of(&p.src)).sum())?;
    fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    Ok(transfer(app, items, list, dest, true))
}

fn transfer(app: Option<&AppHandle>, items: &[String], list: Vec<Vec<Piece>>, dest: &str, copy: bool) -> OpReport {
    let dest_p = Path::new(dest);
    let mut r = OpReport { dest: dest.into(), ..Default::default() };
    let total = list.iter().map(Vec::len).sum();
    let lock = files::folder_lock(dest_p);
    let _turn = files::wait_turn(app, &lock, 0, total);
    let chosen: HashSet<PathBuf> = items.iter().map(PathBuf::from).collect();
    let mut seen = files::Stems::new();
    let mut there = std::mem::take(files::by_stem(dest_p, &mut files::Stems::new()));
    let mut i = 0;
    for g in &list {
        let first = &g[0];
        let label = |p: &Path| p.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        emit(app, i, total, &label(&first.src));
        // Jamais entre une photo et ses réglages.
        if cancelled() {
            r.failed.push((label(&first.src), "arrêté avant la fin".into()));
            break;
        }
        if !copy && first.src.parent() == Some(dest_p) {
            i += g.len();
            continue; // déjà dans ce dossier
        }
        if first.src.is_dir() && inside(dest_p, &first.src) {
            r.failed.push((label(&first.src), format!("impossible de {} un dossier dans lui-même", if copy { "copier" } else { "déplacer" })));
            i += g.len();
            continue;
        }
        let suffix = free_suffix(g, dest_p, &there);
        // Photos qui n'ont pas pu partir : leurs réglages restent avec elles.
        let mut stayed: HashSet<&PathBuf> = HashSet::new();
        for p in g {
            let name = label(&p.src);
            emit(app, i, total, &name);
            i += 1;
            let auto_xmp = p.of.is_some() && is_xmp(&p.src);
            let alone = match &p.of {
                Some(_) if auto_xmp => g.iter().filter(|x| x.of.is_none()).all(|x| stayed.contains(&x.src)),
                Some(photo) => stayed.contains(photo),
                None => false,
            };
            if alone {
                continue;
            }
            let target = p.at(dest_p, &suffix);
            // Un .xmp qui sert aussi à une photo laissée là (RAW dont on ne prend que le JPEG) : elle garde le sien.
            let keep = copy || (auto_xmp && (!stayed.is_empty() || files::shared_xmp(&p.src, &chosen, &mut seen)));
            let twin = is_xmp(&p.src) && target.exists() && same_content(&p.src, &target);
            let exports = if !copy && p.src.is_dir() { projects::exports_under(&p.src) } else { Vec::new() };
            let ready = if p.sub.as_os_str().is_empty() { Ok(()) } else { fs::create_dir_all(dest_p.join(&p.sub)) };
            let done = ready.and_then(|_| match (keep, twin) {
                (true, true) => Ok(0),
                (false, true) => merge_twin(&p.src, &target).map(|_| 0),
                (true, false) => copy_any(&p.src, &target).inspect_err(|_| {
                    let _ = if target.is_dir() { fs::remove_dir_all(&target) } else { fs::remove_file(&target) };
                }),
                (false, false) => move_one(&p.src, &target),
            });
            match done {
                Ok(n) => {
                    projects::keep_exports(&target, &exports);
                    r.bytes += n;
                    let new_name = label(&target);
                    // Les réglages Capture One suivent sans être comptés : on ne les voit pas dans Trier.
                    if p.sub.as_os_str().is_empty() {
                        r.done += 1;
                        if new_name != name {
                            r.renamed.push((name, new_name));
                        }
                    }
                    if !is_xmp(&target) {
                        there.entry(format!("{}{suffix}", p.stem).to_lowercase()).or_default();
                    }
                    if !copy {
                        r.moves.push((p.src.to_string_lossy().into_owned(), target.to_string_lossy().into_owned()));
                    }
                }
                Err(e) => {
                    if p.of.is_none() {
                        stayed.insert(&p.src);
                    }
                    r.failed.push((name, e.to_string()));
                }
            }
        }
    }
    emit(app, total, total, "");
    r
}

/// Deux .xmp au contenu identique : il ne reste que `keep`. Un renommage plutôt qu'une suppression : si les
/// deux chemins désignent le même fichier (majuscules), rien n'est perdu.
fn merge_twin(gone: &Path, keep: &Path) -> io::Result<()> {
    fs::rename(gone, keep).or_else(|e| if crate::clients::same_disk(gone, keep) { Err(e) } else { fs::remove_file(gone) })
}

/// Annule un déplacement : chaque fichier revient à sa place (si elle est libre). Les dossiers vidés
/// puis retirés par le déplacement sont recréés.
///
/// Un fichier qui ne peut pas revenir n'arrête pas les autres : ils reviennent tous, puis on le dit.
pub fn undo_moves(moves: &[(String, String)]) -> Result<usize, String> {
    let mut n = 0;
    let mut stuck: Vec<(String, String)> = Vec::new();
    let leaving: HashSet<PathBuf> = moves.iter().map(|(_, to)| PathBuf::from(to)).collect();
    let mut seen = files::Stems::new();
    for (i, (from, to)) in moves.iter().enumerate().rev() {
        let (from, to) = (Path::new(from), Path::new(to));
        // Seules les majuscules changent : sur Mac et Windows, les deux noms désignent le même fichier.
        let same = from.to_string_lossy().to_lowercase() == to.to_string_lossy().to_lowercase() && (to.is_dir() || same_content(from, to));
        let xmp = is_xmp(to);
        let back = match (from.exists() && !same, to.exists()) {
            // Déjà revenu lors d'un premier essai.
            (true, false) => Ok(()),
            (false, false) if came_back(&moves[..i], from) => Ok(()),
            (false, false) => Err("introuvable : le disque est-il branché ?".into()),
            // Le .xmp partagé était resté aussi à l'origine : sa copie s'en va, sauf si une autre photo s'en sert.
            (true, true) if xmp && same_content(from, to) => {
                if files::shared_xmp(to, &leaving, &mut seen) { Ok(()) } else { merge_twin(to, from).map_err(|e| e.to_string()) }
            }
            (true, true) => Err("sa place d'origine est déjà prise".into()),
            (false, true) => from.parent().map(fs::create_dir_all).unwrap_or(Ok(())).and_then(|_| {
                if xmp && files::shared_xmp(to, &leaving, &mut seen) { copy_any(to, from) } else { move_one(to, from) }
            }).map(|_| ()).map_err(|e| e.to_string()),
        };
        match back {
            Ok(()) => n += 1,
            Err(e) => stuck.push((to.to_string_lossy().into_owned(), e)),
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

/// `p` était une étape (déplacé puis renommé, ou parti avec son dossier) : est-il déjà revenu plus loin,
/// là où les déplacements d'avant l'avaient pris ?
fn came_back(before: &[(String, String)], p: &Path) -> bool {
    let mut p = p.to_path_buf();
    before.iter().rev().any(|(from, to)| {
        let Ok(rest) = p.strip_prefix(to) else { return false };
        p = if rest.as_os_str().is_empty() { from.into() } else { Path::new(from).join(rest) };
        p.exists()
    })
}

/// Renomme un fichier (avec ses réglages) ou un dossier. Renvoie le nouveau chemin.
pub fn rename(path: &str, new_name: &str) -> Result<String, String> {
    rename_all(path, new_name).map(|(to, _)| to)
}

/// Pareil, avec tout ce qui a changé de nom (ancien, nouveau) : sert à annuler avec `undo_moves`.
pub(crate) fn rename_all(path: &str, new_name: &str) -> Result<(String, Vec<(String, String)>), String> {
    let src = Path::new(path);
    let name = valid_name(new_name)?;
    let dir = src.parent().ok_or("chemin invalide")?;
    let dst = dir.join(name);
    if dst == src {
        return Ok((path.into(), Vec::new()));
    }
    drives::check_off_limits(&[src])?;
    // Seule la casse change (Photo.jpg -> photo.jpg) : autorisé.
    let case_only = dst.to_string_lossy().to_lowercase() == src.to_string_lossy().to_lowercase();
    if dst.exists() && !case_only {
        return Err(format!("« {name} » existe déjà ici"));
    }
    let is_file = src.is_file();
    // Le dossier des retouches porte le nom et la date du projet : il reste lié au projet renommé.
    let exports = if is_file { Vec::new() } else { projects::exports_under(src) };
    crate::corbeille::rename(src, &dst)?;
    projects::keep_exports(&dst, &exports);
    let text = |p: &Path| p.to_string_lossy().into_owned();
    let mut moves = vec![(text(src), text(&dst))];
    if !is_file || is_xmp(src) {
        return Ok((text(&dst), moves));
    }
    let (sc, nsc) = (xmp::sidecar(src), xmp::sidecar(&dst));
    if sc.exists() && sc != nsc {
        // Le RAW garde le .xmp qu'il partageait avec ce JPEG. S'il prend le même nom juste après, il le retrouve.
        let shared = files::shared_xmp(src, &[src.to_path_buf(), dst.clone()].into(), &mut files::Stems::new());
        let r = match (shared, nsc.exists()) {
            (true, false) => copy_any(&sc, &nsc).map(|_| true),
            (false, false) => fs::rename(&sc, &nsc).map(|_| true),
            (false, true) if same_content(&sc, &nsc) => merge_twin(&sc, &nsc).map(|_| true),
            _ => Ok(false),
        };
        if r.unwrap_or(false) {
            moves.push((text(&sc), text(&nsc)));
        }
    }
    let mut own = vec![(crate::raw::sidecar(src), crate::raw::sidecar(&dst)), (crate::raw::store_path(src), crate::raw::store_path(&dst))];
    let old = src.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    for (sub, files) in c1_settings(dir) {
        for f in files.iter().filter(|f| belongs(f, &old)) {
            own.push((dir.join(&sub).join(f), dir.join(&sub).join(format!("{name}{}", &f[old.len()..]))));
        }
    }
    for (a, b) in own {
        if a.exists() && !b.exists() && fs::rename(&a, &b).is_ok() {
            moves.push((text(&a), text(&b)));
        }
    }
    Ok((text(&dst), moves))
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
    can_delete(p)?;
    drives::check_off_limits(&[p])?;
    if permanent {
        crate::corbeille::wipe(p, &mut || true).map_err(|e| e.to_string())
    } else {
        trash::delete(p).map_err(|e| crate::files::because(&e))
    }
}

/// Jamais un disque entier ni un dossier racine.
pub(crate) fn can_delete(p: &Path) -> Result<(), String> {
    if p.ancestors().count() < 3 || crate::clients::is_disk(p) {
        return Err("par sécurité, un disque entier ou un dossier racine ne peut pas être supprimé".into());
    }
    Ok(())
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
    let mine = crate::projects::finished_dirs(root);
    let apart = mine[0].clone();
    let old = subdir(root, drives::is_export_subdir).filter(|d| !mine.contains(d));
    let mut out: Vec<PathBuf> = mine.into_iter().chain(old.clone()).filter(|d| !photos_in(d, 2).is_empty()).collect();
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
        assert!(b.join("x (2).xmp").exists() && !b.join("x.xmp").exists(), "les étoiles suivent leur photo");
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

    /// Écrit des fichiers (nom, contenu) et rend le chemin en texte.
    fn put(dir: &Path, files: &[(&str, &str)]) {
        for (n, data) in files {
            let p = dir.join(n);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, data).unwrap();
        }
    }
    fn text(p: PathBuf) -> String {
        p.to_string_lossy().into_owned()
    }
    /// Tous les fichiers d'un dossier, triés : « nom=contenu ».
    fn list(dir: &Path) -> Vec<String> {
        let mut v = Vec::new();
        let mut stack = vec![dir.to_path_buf()];
        while let Some(d) = stack.pop() {
            for e in fs::read_dir(d).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() { stack.push(p) } else { v.push(format!("{}={}", p.strip_prefix(dir).unwrap().to_string_lossy().replace('\\', "/"), fs::read_to_string(&p).unwrap())) }
            }
        }
        v.sort();
        v
    }

    /// Nom déjà pris : la photo, ses étoiles et ses réglages Capture One prennent le même nouveau nom.
    #[test]
    fn a_taken_name_never_gives_the_stars_to_another_photo() {
        let t = tmp("groupe");
        let (a, b) = (t.join("A"), t.join("B"));
        let mine = [("D.NEF", "new"), ("D.xmp", "5"), ("D.NEF.s8dev", "dev"), ("CaptureOne/Settings153/D.NEF.cos", "cos"), ("CaptureOne/Settings153/D2.NEF.cos", "autre")];
        put(&a, &mine);
        put(&b, &[("D.NEF", "old")]);
        let before = list(&a);
        let there = ["CaptureOne/Settings153/D (2).NEF.cos=cos", "D (2).NEF.s8dev=dev", "D (2).NEF=new", "D (2).xmp=5", "D.NEF=old"];
        let r = copy_paths(None, &[text(a.join("D.NEF"))], &text(b.clone())).unwrap();
        assert_eq!((r.done, r.failed.len()), (3, 0), "les .cos suivent sans être comptés");
        assert_eq!(list(&b), there);
        fs::remove_dir_all(&b).unwrap();
        put(&b, &[("D.NEF", "old")]);
        let r = move_paths(None, &[text(a.join("D.NEF"))], &text(b.clone())).unwrap();
        assert_eq!(list(&b), there);
        assert_eq!(list(&a), ["CaptureOne/Settings153/D2.NEF.cos=autre"]);
        assert_eq!(undo_moves(&r.moves).unwrap(), 4);
        assert_eq!((list(&a), list(&b)), (before, vec!["D.NEF=old".to_string()]));
        // Une autre photo sans étoiles, seulement en JPEG : elle ne prend pas celles du RAW qui arrive.
        let c = t.join("C");
        put(&c, &[("D.JPG", "old")]);
        move_paths(None, &[text(a.join("D.NEF"))], &text(c.clone())).unwrap();
        assert!(c.join("D (2).NEF").exists() && c.join("D (2).xmp").exists() && !c.join("D.xmp").exists());
        let _ = fs::remove_dir_all(&t);
    }

    /// Le JPEG seul déplacé ou renommé : le RAW garde ses étoiles, et la paire peut se reformer.
    #[test]
    fn the_raw_keeps_its_stars_when_the_jpeg_leaves() {
        let t = tmp("partage");
        let (a, b) = (t.join("A"), t.join("B"));
        put(&a, &[("D.NEF", "raw"), ("D.JPG", "jpg"), ("D.xmp", "5")]);
        fs::create_dir_all(&b).unwrap();
        let before = list(&a);
        let r1 = move_paths(None, &[text(a.join("D.JPG"))], &text(b.clone())).unwrap();
        assert_eq!((list(&a), list(&b)), (vec!["D.NEF=raw".to_string(), "D.xmp=5".into()], vec!["D.JPG=jpg".to_string(), "D.xmp=5".into()]));
        // Le RAW rejoint son JPEG : même nom, un seul .xmp.
        let r2 = move_paths(None, &[text(a.join("D.NEF"))], &text(b.clone())).unwrap();
        assert!(list(&a).is_empty());
        assert_eq!(list(&b), ["D.JPG=jpg", "D.NEF=raw", "D.xmp=5"]);
        // Annuler l'un puis l'autre : personne ne perd ses étoiles.
        assert_eq!(undo_moves(&r2.moves).unwrap(), 2);
        assert_eq!((list(&a), list(&b)), (vec!["D.NEF=raw".to_string(), "D.xmp=5".into()], vec!["D.JPG=jpg".to_string(), "D.xmp=5".into()]));
        assert_eq!(undo_moves(&r1.moves).unwrap(), 2);
        assert_eq!((list(&a), list(&b).len()), (before.clone(), 0));
        // Les deux ensemble : le .xmp part, comme avant.
        let r = move_paths(None, &[text(a.join("D.JPG")), text(a.join("D.NEF"))], &text(b.clone())).unwrap();
        assert_eq!((r.done, list(&a).len(), list(&b)), (3, 0, before.clone()));
        assert_eq!(undo_moves(&r.moves).unwrap(), 3);
        assert_eq!(list(&a), before);
        // Renommer : pareil, puis la paire se reforme sans laisser de .xmp derrière.
        let z = rename(&text(a.join("D.JPG")), "Z.JPG").unwrap();
        assert_eq!(list(&a), ["D.NEF=raw", "D.xmp=5", "Z.JPG=jpg", "Z.xmp=5"]);
        rename(&text(a.join("D.NEF")), "Z.NEF").unwrap();
        assert_eq!(list(&a), ["Z.JPG=jpg", "Z.NEF=raw", "Z.xmp=5"]);
        rename(&z, "z.jpg").unwrap();
        assert!(a.join("Z.xmp").exists(), "le RAW garde le sien");
        let _ = fs::remove_dir_all(&t);
    }

    #[test]
    fn capture_one_settings_follow_a_renamed_photo() {
        let t = tmp("cos");
        put(&t, &[("D.NEF", "raw"), ("D.xmp", "5"), ("CaptureOne/Settings153/D.NEF.cos", "cos"), ("CaptureOne/Settings153/D.NEF2.cos", "autre")]);
        let before = list(&t);
        let (to, moves) = rename_all(&text(t.join("D.NEF")), "Awa_1.NEF").unwrap();
        assert!(to.ends_with("Awa_1.NEF"));
        assert_eq!(list(&t), ["Awa_1.NEF=raw", "Awa_1.xmp=5", "CaptureOne/Settings153/Awa_1.NEF.cos=cos", "CaptureOne/Settings153/D.NEF2.cos=autre"]);
        assert_eq!(undo_moves(&moves).unwrap(), 3);
        assert_eq!(list(&t), before);
        let _ = fs::remove_dir_all(&t);
    }

    /// Déplacement refusé sur le même disque (fichier ouvert sous Windows) : l'original reste entier.
    #[cfg(unix)]
    #[test]
    fn a_refused_move_on_the_same_disk_leaves_everything_in_place() {
        let t = tmp("refus");
        put(&t, &[("Awa/1.NEF", "1"), ("Awa/2.NEF", "2")]);
        // Le système refuse de renommer « Awa/. », alors qu'on peut le lire et le vider.
        let e = move_one(&t.join("Awa/."), &t.join("Ailleurs")).unwrap_err();
        assert!(e.to_string().contains("rien n'a bougé"), "{e}");
        assert_eq!(list(&t), ["Awa/1.NEF=1", "Awa/2.NEF=2"]);
        let _ = fs::remove_dir_all(&t);
    }

    /// Vers un autre disque : copié, vérifié, puis l'original s'en va.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_move_to_another_disk_still_works() {
        let t = tmp("autre-disque");
        let shm = PathBuf::from("/dev/shm");
        if !shm.is_dir() || crate::clients::same_disk(&t, &shm) {
            return;
        }
        let b = shm.join(t.file_name().unwrap());
        fs::create_dir_all(&b).unwrap();
        put(&t, &[("Awa/1.NEF", "1"), ("D.NEF", "raw"), ("D.JPG", "jpg"), ("D.xmp", "5")]);
        let before = list(&t);
        let r1 = move_paths(None, &[text(t.join("Awa")), text(t.join("D.JPG"))], &text(b.clone())).unwrap();
        assert_eq!((list(&t), list(&b)), (vec!["D.NEF=raw".to_string(), "D.xmp=5".into()], vec!["Awa/1.NEF=1".to_string(), "D.JPG=jpg".into(), "D.xmp=5".into()]));
        let r2 = move_paths(None, &[text(t.join("D.NEF"))], &text(b.clone())).unwrap();
        assert!(list(&t).is_empty() && list(&b) == before);
        undo_moves(&r2.moves).unwrap();
        undo_moves(&r1.moves).unwrap();
        assert_eq!((list(&t), list(&b).len()), (before, 0));
        for d in [t, b] {
            let _ = fs::remove_dir_all(d);
        }
    }

    #[test]
    fn a_whole_disk_is_never_deleted() {
        let t = tmp("disque");
        put(&t, &[("PHOTOS/D.NEF", "raw")]);
        drives::register(&t, "Baladeur", "baladeur").unwrap();
        for permanent in [true, false] {
            assert!(delete_dir(t.to_str().unwrap(), permanent).unwrap_err().contains("disque entier"));
        }
        assert!(t.join("PHOTOS/D.NEF").exists());
        delete_dir(t.join("PHOTOS").to_str().unwrap(), true).unwrap();
        let _ = fs::remove_dir_all(&t);
    }

    /// Disque débranché ou place reprise : on le dit, et l'annulation peut reprendre plus tard.
    #[test]
    fn undo_says_what_could_not_come_back() {
        let t = tmp("debranche");
        let (disk, off) = (t.join("disque"), t.join("parti"));
        put(&disk, &[("A/1.NEF", "1"), ("A/2.NEF", "2")]);
        for d in ["B", "C"] {
            fs::create_dir_all(disk.join(d)).unwrap();
        }
        // Déplacé puis déplacé encore, et un dossier renommé après coup.
        let mut moves = move_paths(None, &[text(disk.join("A/1.NEF")), text(disk.join("A/2.NEF"))], &text(disk.join("B"))).unwrap().moves;
        moves.extend(move_paths(None, &[text(disk.join("B/1.NEF"))], &text(disk.join("C"))).unwrap().moves);
        moves.extend(rename_all(&text(disk.join("C")), "D").unwrap().1);
        fs::rename(&disk, &off).unwrap();
        let e = undo_moves(&moves).unwrap_err();
        assert!(e.starts_with("0 remis") && e.contains("branché"), "{e}");
        fs::rename(&off, &disk).unwrap();
        put(&disk, &[("A/2.NEF", "une autre")]);
        let e = undo_moves(&moves).unwrap_err();
        assert!(e.contains("déjà prise") && e.contains("un élément"), "{e}");
        assert_eq!(list(&disk), ["A/1.NEF=1", "A/2.NEF=une autre", "B/2.NEF=2"]);
        fs::remove_file(disk.join("A/2.NEF")).unwrap();
        assert_eq!(undo_moves(&moves).unwrap(), 4, "les étapes déjà défaites ne bloquent pas");
        assert_eq!(list(&disk), ["A/1.NEF=1", "A/2.NEF=2"]);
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

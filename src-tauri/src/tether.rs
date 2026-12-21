//! Shooting en connecté : chaque photo prise arrive aussitôt dans le dossier du
//! projet, ouvert en parallèle dans Capture One, Lightroom ou Studio 8 Sélection.
//!
//! Deux sources :
//! - « camera » : l'appareil branché par câble, piloté par gphoto2 (Nikon, Canon,
//!   Sony, Fuji, Panasonic, Olympus… voir gphoto.org). Les photos sont reçues
//!   dans un dossier caché du disque de destination puis déplacées (instantané,
//!   aucune recopie).
//! - « folder » : un dossier surveillé, rempli par le logiciel de la marque
//!   (Nikon NX Tether, Canon EOS Utility, Sony Imaging Edge…). Studio 8 Sélection attend que
//!   chaque fichier soit complet, puis le copie avec vérification.
//!
//! Rien n'est décodé ici : on ne fait que déplacer des octets, l'ordinateur ne rame pas.

use crate::{files, projects, scan};
use notify::{RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const STAGING: &str = ".planche-tether";

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TetherReq {
    /// "camera" ou "folder".
    pub mode: String,
    /// Dossier surveillé (mode folder).
    pub watch: Option<String>,
    /// Dossier où ranger les photos (01_RAW du projet, dossier Capture d'une session…).
    pub dest: String,
    /// Seconde copie, sur un autre disque (facultatif).
    pub backup: Option<String>,
    /// Motif de renommage ({projet}_{n}…), vide = noms de l'appareil.
    pub pattern: Option<String>,
    #[serde(default)]
    pub project: String,
    /// Garder aussi les photos sur la carte de l'appareil (mode camera).
    #[serde(default = "yes")]
    pub keep_on_card: bool,
}

fn yes() -> bool {
    true
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Shot {
    pub path: String,
    pub name: String,
    pub kind: &'static str,
    pub size: u64,
    pub mtime: u64,
    pub count: usize,
    /// None : pas de seconde copie ; Some(false) : la seconde copie a échoué.
    pub backup: Option<bool>,
    pub error: Option<String>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CameraInfo {
    /// Chemin de gphoto2, s'il est installé.
    pub gphoto: Option<String>,
    pub cameras: Vec<String>,
    pub error: Option<String>,
}

struct Running {
    stop: Arc<AtomicBool>,
    child: Option<Arc<Mutex<Child>>>,
    _watcher: Option<notify::RecommendedWatcher>,
}

static RUN: Mutex<Option<Running>> = Mutex::new(None);

/// Nommage et rangement d'une photo reçue.
struct Ingest {
    dest: PathBuf,
    backup: Option<PathBuf>,
    pattern: Option<String>,
    project: String,
    n: u32,
    existing: HashSet<String>,
    /// Nom d'origine -> nouveau nom : le RAW et son JPEG gardent le même numéro.
    pairs: HashMap<String, String>,
    count: usize,
    last_touch: Option<Instant>,
}

impl Ingest {
    fn new(req: &TetherReq) -> Self {
        let dest = PathBuf::from(&req.dest);
        let existing = fs::read_dir(&dest)
            .map(|rd| rd.flatten().filter_map(|e| e.path().file_stem().map(|s| s.to_string_lossy().to_lowercase())).collect())
            .unwrap_or_default();
        Ingest {
            dest,
            backup: req.backup.as_ref().filter(|b| !b.trim().is_empty()).map(PathBuf::from),
            pattern: req.pattern.clone().filter(|p| !p.trim().is_empty()),
            project: req.project.clone(),
            n: 1,
            existing,
            pairs: HashMap::new(),
            count: 0,
            last_touch: None,
        }
    }

    fn target_for(&mut self, src: &Path) -> PathBuf {
        let ext = src.extension().map(|s| s.to_string_lossy().into_owned());
        let orig = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let stem = match self.pattern.clone() {
            Some(p) => {
                if let Some(s) = self.pairs.get(&orig.to_lowercase()) {
                    s.clone()
                } else {
                    let numbered = p.contains("{n}") || p.contains("{nnnn}");
                    let s = loop {
                        let s = files::apply_pattern(&p, src, self.n, &self.project);
                        self.n += 1;
                        if !numbered || !self.existing.contains(&s.to_lowercase()) {
                            break s;
                        }
                    };
                    self.pairs.insert(orig.to_lowercase(), s.clone());
                    s
                }
            }
            None => orig,
        };
        self.existing.insert(stem.to_lowercase());
        let name = match ext {
            Some(e) => format!("{stem}.{e}"),
            None => stem,
        };
        files::unique(self.dest.join(name))
    }

    /// `moved` : le fichier est dans notre dossier de réception, on peut le déplacer.
    fn take(&mut self, app: &AppHandle, src: &Path, moved: bool) {
        let target = self.target_for(src);
        let mut error = None;
        let ok = if moved {
            fs::rename(src, &target)
                .or_else(|_| files::copy_verified(src, &target).map(|_| ()).map_err(std::io::Error::other).and_then(|_| fs::remove_file(src)))
                .map_err(|e| e.to_string())
        } else {
            files::copy_verified(src, &target).map(|_| ())
        };
        if let Err(e) = ok {
            let _ = app.emit("tether-error", format!("{} : {e}", src.display()));
            return;
        }
        let backup = self.backup.as_ref().map(|b| {
            let r = fs::create_dir_all(b)
                .map_err(|e| e.to_string())
                .and_then(|_| files::copy_verified(&target, &files::unique(b.join(target.file_name().unwrap_or_default()))));
            if let Err(e) = &r {
                error = Some(format!("seconde copie : {e}"));
            }
            r.is_ok()
        });
        self.count += 1;
        let md = fs::metadata(&target).ok();
        let ext = target.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        let _ = app.emit(
            "tether-shot",
            Shot {
                path: target.to_string_lossy().into_owned(),
                name: target.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
                kind: scan::kind_of(&ext).unwrap_or("raw"),
                size: md.as_ref().map(|m| m.len()).unwrap_or(0),
                mtime: md.map(|m| scan::ms(m.modified())).unwrap_or(0),
                count: self.count,
                backup,
                error,
            },
        );
        // Le projet compte comme « touché » (au plus une écriture par minute).
        if self.last_touch.is_none_or(|t| t.elapsed() > Duration::from_secs(60)) {
            self.last_touch = Some(Instant::now());
            projects::touch(&self.dest);
        }
    }
}

fn is_media(p: &Path) -> bool {
    let name = p.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    if name.starts_with('.') || name.starts_with('~') {
        return false;
    }
    let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
    scan::kind_of(&ext).is_some()
}

// ---------- gphoto2 ----------

/// Dossier des ressources de l'app (gphoto2 y est livré sur Mac).
pub static RESOURCES: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// gphoto2 livré avec Studio 8 Sélection : (programme, dossier des pilotes d'appareils, dossier des ports).
fn bundled() -> Option<(PathBuf, PathBuf, PathBuf)> {
    let g = RESOURCES.get()?.join("gphoto");
    let exe = g.join("bin").join(if cfg!(windows) { "gphoto2.exe" } else { "gphoto2" });
    exe.is_file().then(|| (exe, g.join("camlibs"), g.join("iolibs")))
}

fn gphoto_path() -> Option<PathBuf> {
    if let Some((exe, _, _)) = bundled() {
        return Some(exe);
    }
    let exe = if cfg!(windows) { "gphoto2.exe" } else { "gphoto2" };
    // Une app lancée depuis le Finder n'a pas le PATH de Homebrew : on regarde aussi là.
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    for d in ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "C:\\msys64\\mingw64\\bin", "C:\\msys64\\ucrt64\\bin"] {
        dirs.push(PathBuf::from(d));
    }
    dirs.into_iter().map(|d| d.join(exe)).find(|p| p.is_file())
}

fn command(path: &Path) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(path);
    // Messages en anglais quelle que soit la langue du système.
    c.env("LC_ALL", "C").env("LANG", "C").env("LANGUAGE", "C");
    if let Some((exe, cam, io)) = bundled() {
        if exe == path {
            c.env("CAMLIBS", cam).env("IOLIBS", io);
        }
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);
    }
    c
}

/// Sur Mac, le service système d'import d'images s'empare de l'appareil dès qu'il
/// est branché : il faut le libérer pour que gphoto2 puisse lui parler.
fn free_camera() {
    #[cfg(target_os = "macos")]
    {
        for p in ["ptpcamerad", "PTPCamera", "mscamerad-xpc"] {
            let _ = Command::new("killall").arg(p).stdout(Stdio::null()).stderr(Stdio::null()).status();
        }
        // Le système relance son service aussitôt : on laisse gphoto2 passer avant lui.
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// Capture One ouvert garde l'appareil branché pour son propre mode connecté.
fn capture_one_running() -> bool {
    #[cfg(target_os = "macos")]
    {
        return Command::new("pgrep").arg("-x").arg("Capture One").stdout(Stdio::null()).stderr(Stdio::null())
            .status().map(|s| s.success()).unwrap_or(false);
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        return Command::new("tasklist").args(["/FI", "IMAGENAME eq CaptureOne.exe", "/NH"]).creation_flags(0x0800_0000)
            .output().map(|o| String::from_utf8_lossy(&o.stdout).to_lowercase().contains("captureone.exe")).unwrap_or(false);
    }
    #[allow(unreachable_code)]
    false
}

const BUSY: &str = "Capture One est ouvert : il garde l'appareil photo pour lui. Deux solutions : fermez Capture One puis relancez, ou choisissez la source « Dossier surveillé » (Capture One déclenche, Studio 8 Sélection range chaque photo).";

/// Traduit les erreurs de gphoto2 en phrases claires.
pub fn explain(msg: &str) -> String {
    let m = msg.to_lowercase();
    if m.contains("-53") || m.contains("could not claim") {
        if capture_one_running() { return BUSY.into(); }
        return "L'appareil est pris par un autre programme (Capture One, Transfert d'images, Photos, Lightroom…). Fermez-le, débranchez et rebranchez le câble, puis relancez le shooting.".into();
    }
    if m.contains("-52") || m.contains("could not find the requested device") || m.contains("no camera found") {
        return "Appareil introuvable : vérifiez qu'il est allumé, bien branché, et réglé en mode USB « PTP » ou « MTP » (pas « stockage de masse »).".into();
    }
    if m.contains("-7") && m.contains("i/o") || m.contains("i/o problem") {
        return "La liaison avec l'appareil a coupé (câble ou port USB). Rebranchez le câble, de préférence directement sur l'ordinateur, puis relancez.".into();
    }
    msg.to_string()
}

pub fn camera_info() -> CameraInfo {
    let Some(g) = gphoto_path() else { return CameraInfo::default() };
    let mut info = CameraInfo { gphoto: Some(g.to_string_lossy().into_owned()), ..Default::default() };
    free_camera();
    match command(&g).arg("--auto-detect").output() {
        Ok(o) => {
            let s = String::from_utf8_lossy(&o.stdout);
            // Modèle                   Port
            // ------------------------------
            // Nikon Z 6_2              usb:020,007
            info.cameras = s
                .lines()
                .skip_while(|l| !l.starts_with("---"))
                .skip(1)
                .filter_map(|l| {
                    let i = l.rfind("usb:").or_else(|| l.rfind("ptpip:"))?;
                    let m = l[..i].trim();
                    (!m.is_empty()).then(|| m.to_string())
                })
                .collect();
            if !o.status.success() {
                info.error = Some(explain(String::from_utf8_lossy(&o.stderr).trim()));
            }
        }
        Err(e) => info.error = Some(e.to_string()),
    }
    info
}

// ---------- démarrage / arrêt ----------

pub fn stop() {
    if let Some(r) = RUN.lock().unwrap_or_else(|e| e.into_inner()).take() {
        r.stop.store(true, Ordering::SeqCst);
        if let Some(c) = r.child {
            let mut c = c.lock().unwrap_or_else(|e| e.into_inner());
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

pub fn running() -> bool {
    RUN.lock().map(|r| r.is_some()).unwrap_or(false)
}

pub fn start(app: AppHandle, req: TetherReq) -> Result<(), String> {
    stop();
    let dest = PathBuf::from(&req.dest);
    fs::create_dir_all(&dest).map_err(|e| format!("dossier de destination : {e}"))?;
    let stop_flag = Arc::new(AtomicBool::new(false));
    let ingest = Arc::new(Mutex::new(Ingest::new(&req)));
    match req.mode.as_str() {
        "folder" => {
            let watch = PathBuf::from(req.watch.as_deref().filter(|w| !w.is_empty()).ok_or("choisissez le dossier à surveiller")?);
            if !watch.is_dir() {
                return Err("le dossier surveillé n'existe pas".into());
            }
            let (w, d) = (watch.canonicalize().unwrap_or(watch.clone()), dest.canonicalize().unwrap_or(dest.clone()));
            if d.starts_with(&w) || w.starts_with(&d) {
                return Err("le dossier surveillé et la destination doivent être deux dossiers séparés".into());
            }
            // Fichier en cours d'écriture : on attend que sa taille ne bouge plus.
            let pending: Arc<Mutex<HashMap<PathBuf, (u64, Instant)>>> = Arc::default();
            let p2 = pending.clone();
            let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
                if let Ok(ev) = res {
                    if matches!(ev.kind, notify::EventKind::Create(_) | notify::EventKind::Modify(_)) {
                        let mut p = p2.lock().unwrap_or_else(|e| e.into_inner());
                        for path in ev.paths.into_iter().filter(|x| is_media(x)) {
                            p.insert(path, (u64::MAX, Instant::now()));
                        }
                    }
                }
            })
            .map_err(|e| e.to_string())?;
            watcher.watch(&watch, RecursiveMode::Recursive).map_err(|e| e.to_string())?;
            let (stop2, ing, app2) = (stop_flag.clone(), ingest.clone(), app.clone());
            std::thread::spawn(move || {
                let mut done: HashMap<PathBuf, (u64, u64)> = HashMap::new();
                while !stop2.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(250));
                    let ready: Vec<PathBuf> = {
                        let mut p = pending.lock().unwrap_or_else(|e| e.into_inner());
                        let mut ready = Vec::new();
                        p.retain(|path, (size, since)| {
                            let Ok(md) = fs::metadata(path) else { return false };
                            let now = md.len();
                            if now != *size {
                                *size = now;
                                *since = Instant::now();
                                return true;
                            }
                            if now > 0 && since.elapsed() >= Duration::from_millis(400) {
                                ready.push(path.clone());
                                return false;
                            }
                            true
                        });
                        ready
                    };
                    for path in ready {
                        // Le logiciel de la marque peut toucher le fichier plusieurs fois.
                        let Some(key) = fs::metadata(&path).map(|m| (m.len(), scan::ms(m.modified()))).ok() else { continue };
                        if done.get(&path) == Some(&key) {
                            continue;
                        }
                        done.insert(path.clone(), key);
                        ing.lock().unwrap_or_else(|e| e.into_inner()).take(&app2, &path, false);
                    }
                }
            });
            *RUN.lock().unwrap_or_else(|e| e.into_inner()) =
                Some(Running { stop: stop_flag, child: None, _watcher: Some(watcher) });
        }
        "camera" => {
            let g = gphoto_path().ok_or("gphoto2 n'est pas installé sur cet ordinateur")?;
            if capture_one_running() {
                return Err(BUSY.into());
            }
            let staging = dest.join(STAGING);
            fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
            #[cfg(target_os = "windows")]
            {
                let _ = Command::new("attrib").arg("+h").arg(&staging).status();
            }
            free_camera();
            let mut cmd = command(&g);
            cmd.arg("--capture-tethered")
                .arg("--filename")
                .arg(staging.join("%f.%C"))
                .arg("--force-overwrite")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped());
            if req.keep_on_card {
                cmd.arg("--keep");
            }
            let mut child = cmd.spawn().map_err(|e| format!("gphoto2 : {e}"))?;
            let err = child.stderr.take();
            let child = Arc::new(Mutex::new(child));
            let last_err: Arc<Mutex<String>> = Arc::default();
            // On ne se fie pas aux messages de gphoto2 (mis en tampon quand ils
            // passent par un tube) : on regarde directement le dossier de réception.
            {
                let (ing, app2, staging2, stop2) = (ingest.clone(), app.clone(), staging.clone(), stop_flag.clone());
                std::thread::spawn(move || {
                    let mut seen: HashMap<PathBuf, (u64, u32)> = HashMap::new();
                    while !stop2.load(Ordering::SeqCst) {
                        std::thread::sleep(Duration::from_millis(150));
                        let Ok(rd) = fs::read_dir(&staging2) else { continue };
                        let mut present = HashSet::new();
                        for e in rd.flatten() {
                            let p = e.path();
                            if !is_media(&p) {
                                continue;
                            }
                            present.insert(p.clone());
                            let len = e.metadata().map(|m| m.len()).unwrap_or(0);
                            let st = seen.entry(p.clone()).or_insert((len, 0));
                            if st.0 != len || len == 0 {
                                *st = (len, 0);
                                continue;
                            }
                            st.1 += 1;
                            // Taille stable pendant ~300 ms : fichier complet.
                            if st.1 >= 2 {
                                ing.lock().unwrap_or_else(|e| e.into_inner()).take(&app2, &p, true);
                                seen.remove(&p);
                            }
                        }
                        seen.retain(|k, _| present.contains(k));
                    }
                });
            }
            if let Some(err) = err {
                let le = last_err.clone();
                std::thread::spawn(move || {
                    for line in BufReader::new(err).lines().map_while(Result::ok) {
                        let l = line.trim();
                        if !l.is_empty() {
                            *le.lock().unwrap_or_else(|e| e.into_inner()) = l.to_string();
                        }
                    }
                });
            }
            // Surveille la fin de gphoto2 (câble débranché, appareil éteint…).
            let (c2, stop2, app2) = (child.clone(), stop_flag.clone(), app.clone());
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_millis(500));
                if stop2.load(Ordering::SeqCst) {
                    return;
                }
                let st = c2.lock().unwrap_or_else(|e| e.into_inner()).try_wait();
                if let Ok(Some(_)) | Err(_) = st {
                    std::thread::sleep(Duration::from_millis(300));
                    let msg = last_err.lock().unwrap_or_else(|e| e.into_inner()).clone();
                    let mut run = RUN.lock().unwrap_or_else(|e| e.into_inner());
                    if run.as_ref().is_some_and(|r| Arc::ptr_eq(&r.stop, &stop2)) {
                        *run = None;
                    }
                    let _ = app2.emit("tether-stopped", if msg.is_empty() { "L'appareil s'est déconnecté.".to_string() } else { explain(&msg) });
                    return;
                }
            });
            *RUN.lock().unwrap_or_else(|e| e.into_inner()) =
                Some(Running { stop: stop_flag, child: Some(child), _watcher: None });
        }
        _ => return Err("source inconnue".into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_continue_and_pairs_share_number() {
        let base = std::env::temp_dir().join("planche_tether_test");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        fs::write(base.join("Awa_001.NEF"), b"x").unwrap();
        let req = TetherReq {
            mode: "folder".into(),
            watch: None,
            dest: base.to_string_lossy().into_owned(),
            backup: None,
            pattern: Some("{projet}_{n}".into()),
            project: "Awa".into(),
            keep_on_card: true,
        };
        let mut ing = Ingest::new(&req);
        let raw = ing.target_for(Path::new("/card/DSC_0100.NEF"));
        let jpg = ing.target_for(Path::new("/card/DSC_0100.JPG"));
        let next = ing.target_for(Path::new("/card/DSC_0101.NEF"));
        assert_eq!(raw.file_name().unwrap(), "Awa_002.NEF");
        assert_eq!(jpg.file_name().unwrap(), "Awa_002.JPG");
        assert_eq!(next.file_name().unwrap(), "Awa_003.NEF");
        assert!(is_media(Path::new("a/IMG_1.CR3")) && !is_media(Path::new("a/.tmp.NEF")) && !is_media(Path::new("a/x.txt")));
        let _ = fs::remove_dir_all(&base);
    }
}

//! Shooting en connecté : chaque photo prise arrive aussitôt dans le dossier du
//! projet, ouvert en parallèle dans Capture One, Lightroom ou Sixtine Studio 8.
//!
//! Deux sources :
//! - « camera » : l'appareil branché par câble, piloté par gphoto2 (Nikon, Canon,
//!   Sony, Fuji, Panasonic, Olympus… voir gphoto.org). Les photos sont reçues
//!   dans un dossier caché du disque de destination puis déplacées (instantané,
//!   aucune recopie).
//! - « folder » : un dossier surveillé, rempli par le logiciel de la marque
//!   (Nikon NX Tether, Canon EOS Utility, Sony Imaging Edge…). Sixtine Studio 8 attend que
//!   chaque fichier soit complet, puis le copie avec vérification.
//!
//! Mode « camera » (Mac) : un seul `gphoto2 --shell` tourne en continu dans un
//! pseudo-terminal (sortie non mise en tampon). Un fil « moteur » lui envoie les
//! commandes l'une après l'autre : déclencher, visée en direct, réglages, attente
//! des photos. Si l'appareil se débranche ou s'éteint, la séance continue et le
//! moteur se reconnecte tout seul ; seul « Arrêter » met fin au shooting.
//! Les photos arrivent toutes par le même chemin : le dossier de réception caché,
//! scruté, puis rangées (Ingest) → événement tether-shot.
//!
//! Rien n'est décodé ici : on ne fait que déplacer des octets, l'ordinateur ne rame pas.

// Sur Windows, le pilotage à distance n'existe pas : ses outils y restent inutilisés.
#![cfg_attr(not(unix), allow(dead_code))]

use crate::{files, projects, scan};
use notify::{RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const STAGING: &str = ".planche-tether";
/// Journal des photos reçues pendant les séances (dans le dossier de réception du projet) :
/// « nom sur la carte \t taille \t date (s) \t nom rangé ». Sert à « Récupérer les photos de
/// l'appareil » pour ignorer celles déjà reçues, même renommées par un motif.
const RECEIVED: &str = "recues.tsv";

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
    /// Moteur de l'appareil branché (mode camera).
    engine: Option<EngineHandle>,
    _watcher: Option<notify::RecommendedWatcher>,
    /// Mode camera : de quoi ranger les dernières photos du dossier de réception à l'arrêt.
    flush: Option<Flush>,
    /// Mode folder : fermé quand les dernières photos du dossier surveillé sont rangées.
    folder_done: Option<mpsc::Receiver<()>>,
    _in_use: crate::diskorg::UseGuard,
}

/// Dernier passage à l'arrêt : le scrutateur s'arrête (`watch_stop`), puis tout fichier média resté
/// dans le dossier de réception est rangé, sans attendre la stabilité (gphoto2 n'y crée le fichier
/// final qu'en renommant son fichier temporaire : un fichier présent est complet).
struct Flush {
    ingest: Arc<Mutex<Ingest>>,
    app: AppHandle,
    staging: PathBuf,
    watch_stop: Arc<AtomicBool>,
}

impl Flush {
    fn run(self) {
        self.watch_stop.store(true, Ordering::SeqCst);
        // Laisse le scrutateur finir son tour (il tient le verrou d'Ingest pendant un rangement).
        std::thread::sleep(Duration::from_millis(200));
        let Ok(rd) = fs::read_dir(&self.staging) else { return };
        let mut left: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.is_file() && is_media(p) && !is_preview(p)).collect();
        left.sort();
        let mut ing = lock(&self.ingest);
        // Dernière chance : un nouvel échec doit se voir.
        ing.failed.clear();
        for p in left {
            ing.take(&self.app, &p, true);
        }
    }
}

static RUN: Mutex<Option<Running>> = Mutex::new(None);
/// Tenu pendant tout start()/stop() : deux démarrages ne se chevauchent jamais.
static START: Mutex<()> = Mutex::new(());

/// Durée pendant laquelle un RAW et son JPEG sont associés (même numéro).
const PAIR_TTL: Duration = Duration::from_secs(60);

/// Nommage et rangement d'une photo reçue.
struct Ingest {
    dest: PathBuf,
    backup: Option<PathBuf>,
    pattern: Option<String>,
    project: String,
    n: u32,
    existing: HashSet<String>,
    /// Nom d'origine -> (nouveau nom, moment) : le RAW et son JPEG gardent le même numéro.
    /// Association courte (PAIR_TTL) et vidée à chaque connexion : certains appareils
    /// numérotent d'après un compteur de gphoto2 (capt0000…) qui repart à zéro.
    pairs: HashMap<String, (String, Instant)>,
    count: usize,
    last_touch: Option<Instant>,
    /// Photos dont la copie a échoué : réessayées, mais annoncées une seule fois.
    failed: HashSet<PathBuf>,
}

impl Ingest {
    fn new(req: &TetherReq) -> Self {
        let dest = PathBuf::from(&req.dest);
        let existing = files::stems(&dest);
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
            failed: HashSet::new(),
        }
    }

    fn target_for(&mut self, src: &Path) -> PathBuf {
        let ext = src.extension().map(|s| s.to_string_lossy().into_owned());
        let orig = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let stem = match self.pattern.clone() {
            Some(p) => {
                let key = orig.to_lowercase();
                // Photos arrivées entre-temps (récupération de la carte) : leurs numéros sont pris.
                self.existing.extend(files::stems(&self.dest));
                if let Some((s, _)) = self.pairs.get(&key).filter(|(_, t)| t.elapsed() < PAIR_TTL) {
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
                    self.pairs.retain(|_, (_, t)| t.elapsed() < PAIR_TTL);
                    self.pairs.insert(key, (s.clone(), Instant::now()));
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

    /// La photo n'a pas pu être rangée : son numéro reste libre pour le prochain essai (`n` : avant l'essai).
    fn give_back(&mut self, src: &Path, n: u32) {
        if self.n == n {
            return;
        }
        self.n = n;
        let key = src.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
        if let Some((s, _)) = self.pairs.remove(&key) {
            self.existing.remove(&s.to_lowercase());
        }
    }

    /// `moved` : le fichier est dans notre dossier de réception, on peut le déplacer.
    /// Rend faux si la photo n'a pas pu être rangée (à réessayer).
    fn take(&mut self, app: &AppHandle, src: &Path, moved: bool) -> bool {
        // Déjà rangé par un autre passage (dernier passage à l'arrêt) : rien à faire.
        if !src.is_file() {
            return true;
        }
        let orig = src.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let src_md = fs::metadata(src).ok();
        let n = self.n;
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
            self.give_back(src, n);
            if self.failed.insert(src.to_path_buf()) {
                let _ = app.emit("tether-error", format!("{} : {e}", src.display()));
            }
            return false;
        }
        self.failed.remove(src);
        if moved {
            if let Some(md) = &src_md {
                record_received(&self.dest, &orig, md, &target);
            }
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
        true
    }
}

/// Note une photo reçue dans le journal du projet (best effort).
fn record_received(dest: &Path, orig: &str, md: &fs::Metadata, target: &Path) {
    use std::io::Write;
    let secs = md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
    let tname = target.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let line = format!("{}\t{}\t{secs}\t{}\n", orig.replace(['\t', '\n'], " "), md.len(), tname.replace(['\t', '\n'], " "));
    let dir = dest.join(STAGING);
    let _ = fs::create_dir_all(&dir);
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(dir.join(RECEIVED)) {
        let _ = f.write_all(line.as_bytes());
    }
}

/// Photo reçue en séance : (nom sur la carte en minuscules, taille en octets, date en secondes).
type Received = Vec<(String, u64, u64)>;

fn read_received(dest: &Path) -> Received {
    fs::read_to_string(dest.join(STAGING).join(RECEIVED))
        .unwrap_or_default()
        .lines()
        .filter_map(|l| {
            let t: Vec<&str> = l.split('\t').collect();
            Some((t.first()?.to_lowercase(), t.get(1)?.parse().ok()?, t.get(2).and_then(|x| x.parse().ok()).unwrap_or(0)))
        })
        .collect()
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

/// gphoto2 livré avec Sixtine Studio 8 : (programme, dossier des pilotes d'appareils, dossier des ports).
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

/// Sur Mac, le service système d'import d'images s'empare de l'appareil dès qu'il est branché, et
/// revient aussitôt quand Capture One ou Lightroom est ouvert. On l'écarte tant que cette garde existe,
/// le temps que gphoto2 prenne l'appareil ; ensuite, il ne peut plus le reprendre.
struct Clear(#[cfg_attr(not(target_os = "macos"), allow(dead_code))] Arc<AtomicBool>);

impl Drop for Clear {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

fn free_camera() -> Clear {
    let off = Arc::new(AtomicBool::new(false));
    #[cfg(target_os = "macos")]
    {
        // Un gphoto2 à nous, orphelin d'une application fermée brutalement, garderait l'appareil pour toujours.
        let _ = Command::new("pkill").args(["-P", "1", "-f", "Contents/Resources/gphoto/bin/gphoto2"]).stdout(Stdio::null()).stderr(Stdio::null()).status();
        let o = off.clone();
        std::thread::spawn(move || {
            let end = Instant::now() + Duration::from_secs(60);
            while !o.load(Ordering::SeqCst) && Instant::now() < end {
                let _ = Command::new("killall").args(["-9", "ptpcamerad", "PTPCamera", "mscamerad-xpc"]).stdout(Stdio::null()).stderr(Stdio::null()).status();
                std::thread::sleep(Duration::from_millis(120));
            }
        });
        std::thread::sleep(Duration::from_millis(250));
    }
    Clear(off)
}

/// Logiciels de prise de vue ou d'import qui peuvent garder l'appareil.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const RIVALS: [&str; 11] = ["Capture One", "Adobe Lightroom", "EOS Utility", "NX Tether", "Camera Control Pro", "Imaging Edge", "Image Capture", "Photos", "Smart Shooter", "darktable", "digiKam"];

/// Qui tient l'appareil photo, d'après `ioreg -l -r -c IOUSBHostDevice` : le Mac note le numéro et le nom
/// du programme sous chaque interface USB ouverte.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn usb_holder(ioreg: &str) -> Option<i32> {
    let (mut camera, mut interface) = (false, false);
    for l in ioreg.lines() {
        if l.contains("+-o ") {
            // Un programme qui regarde seulement la liste des appareils (Chrome) ouvre l'appareil, pas l'interface.
            interface = l.contains("Interface") && l.contains("Client");
            if l.contains("<class IOUSBHostDevice,") {
                camera = false;
            }
        } else if l.contains("\"idVendor\" = ") {
            camera = usb_brand(l).is_some();
        } else if let Some((_, v)) = l.split_once("\"IOUserClientCreator\" = \"pid ").filter(|_| camera && interface) {
            let (pid, name) = v.split_once(", ")?;
            if !["gphoto2", "ptpcamerad", "PTPCamera", "mscamerad"].iter().any(|n| name.starts_with(n)) {
                return pid.parse().ok();
            }
        }
    }
    None
}

/// Application (numéro, « /Applications/X.app ») du programme `pid`, d'après `ps -axo pid=,comm=` ;
/// sans `pid`, le premier logiciel photo ouvert.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn app_of(ps: &str, pid: Option<i32>) -> Option<(i32, String)> {
    let rows: Vec<(i32, &str)> = ps.lines().filter_map(|l| l.trim().split_once(' ').and_then(|(p, c)| Some((p.parse().ok()?, c.trim())))).collect();
    let bundle = |c: &str| c.find(".app/Contents/").map(|i| c[..i + 4].to_string());
    // Le programme principal est directement dans « X.app/Contents/MacOS/ » (les aides sont dans des sous-dossiers).
    let main = |b: &str| rows.iter().find(|(_, c)| c.strip_prefix(b).and_then(|r| r.strip_prefix("/Contents/MacOS/")).is_some_and(|r| !r.contains('/'))).map(|(p, _)| *p);
    let found = match pid {
        Some(p) => bundle(rows.iter().find(|(q, _)| *q == p)?.1),
        None => RIVALS.iter().find_map(|r| rows.iter().filter_map(|(_, c)| bundle(c)).find(|b| app_name(b).starts_with(r) && main(b).is_some())),
    }?;
    Some((main(&found)?, found))
}

fn app_name(bundle: &str) -> &str {
    bundle.rsplit('/').next().unwrap_or(bundle).trim_end_matches(".app")
}

/// Le logiciel qui garde l'appareil : (numéro, application).
fn holder() -> Option<(i32, String)> {
    #[cfg(target_os = "macos")]
    {
        let read = |p: &str, a: &[&str]| Command::new(p).args(a).stderr(Stdio::null()).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
        let ps = read("ps", &["-axo", "pid=,comm="]);
        let pid = usb_holder(&read("ioreg", &["-l", "-w", "0", "-r", "-c", "IOUSBHostDevice"]));
        return pid.and_then(|p| app_of(&ps, Some(p))).or_else(|| app_of(&ps, None));
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        return Command::new("tasklist").args(["/FI", "IMAGENAME eq CaptureOne.exe", "/NH"]).creation_flags(0x0800_0000)
            .output().ok().filter(|o| String::from_utf8_lossy(&o.stdout).to_lowercase().contains("captureone.exe")).map(|_| (0, "Capture One".into()));
    }
    #[allow(unreachable_code)]
    None
}

const HELD: &str = " garde l'appareil photo pour lui.";

/// Logiciel fermé pour prendre l'appareil : rouvert dès que l'appareil est à nous.
static REOPEN: Mutex<Option<String>> = Mutex::new(None);

fn reopen(after: Duration) {
    if let Some(a) = lock(&REOPEN).take() {
        std::thread::spawn(move || {
            std::thread::sleep(after);
            // -g : derrière, sans passer devant le shooting.
            let _ = Command::new("open").args(["-g", "-a", &a]).status();
        });
    }
}

/// Bouton « Prendre l'appareil » : ferme normalement le logiciel qui le tient (comme Cmd + Q, il enregistre
/// et peut poser une question). La séance se connecte alors toute seule, puis le logiciel est rouvert.
#[cfg(target_os = "macos")]
pub fn take(app: &AppHandle) -> Result<(), String> {
    let (pid, bundle) = holder().ok_or("Aucun autre logiciel ne tient l'appareil. Éteignez-le et rallumez-le.")?;
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        use objc2::msg_send;
        use objc2::runtime::{AnyClass, AnyObject, Bool};
        let ok = (|| unsafe {
            let cls = AnyClass::get(c"NSRunningApplication")?;
            let a: *mut AnyObject = msg_send![cls, runningApplicationWithProcessIdentifier: pid];
            if a.is_null() {
                return None;
            }
            let sent: Bool = msg_send![a, terminate];
            Some(sent.as_bool())
        })()
        .unwrap_or(false);
        let _ = tx.send(ok);
    })
    .map_err(|e| e.to_string())?;
    let name = app_name(&bundle).to_string();
    if !rx.recv_timeout(Duration::from_secs(5)).unwrap_or(false) {
        return Err(format!("{name} ne se ferme pas : fermez-le vous-même (Cmd + Q)."));
    }
    let end = Instant::now() + Duration::from_secs(45);
    while unsafe { libc::kill(pid, 0) } == 0 {
        if Instant::now() > end {
            return Err(format!("{name} n'a pas fini de se fermer : regardez s'il vous pose une question."));
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    *lock(&REOPEN) = Some(bundle);
    // Arrêté entre-temps : personne ne prendra l'appareil, on rouvre tout de suite.
    if !running() {
        reopen(Duration::ZERO);
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn take(_app: &AppHandle) -> Result<(), String> {
    Err("Fermez vous-même l'autre logiciel.".into())
}

const NO_CARD: &str = "Pas de carte mémoire dans l'appareil (ou carte verrouillée). Mettez une carte, ou décochez « Garder aussi les photos sur la carte de l'appareil ».";

const CARD_FULL: &str = "La carte mémoire est pleine : videz-la ou changez de carte.";

/// Nikon bloqué en « transfert de fichiers » (vu sur un Z6 III après une coupure) : reconnu, mais plus rien ne se déclenche.
const FROZEN: &str = "L'appareil est reconnu, mais il refuse la prise de vue depuis l'ordinateur. Éteignez-le, rallumez-le : la connexion reprendra toute seule. Si cela continue, vérifiez son mode USB (Nikon : « MTP/PTP » ; Sony : « Prise de vue à distance ») et coupez son Wi-Fi.";

/// Aide affichée quand aucun appareil n'est trouvé, selon la marque.
pub const HELP_NOT_FOUND: &str = "Appareil introuvable. Vérifiez qu'il est allumé et branché directement sur l'ordinateur (pas via un écran ou un hub). Sony (A1 II…) : Menu › Réseau/Connexion › Mode connexion USB : « Prise de vue à distance (PC Remote) », et Destination d'enregistrement : « PC + Appareil ». Nikon Z : USB réglé sur « MTP/PTP ». Canon : coupez le Wi-Fi de l'appareil.";

/// Code d'erreur gphoto2 : « *** Error (-53: 'Could not claim the USB device') *** » → -53.
fn gp_code(msg: &str) -> Option<i32> {
    let i = msg.rfind("Error (-")?;
    let rest = &msg[i + 7..];
    let end = rest.find(':')?;
    rest[..end].trim().parse().ok()
}

/// Message d'erreur contenu dans une réponse de gphoto2 (None : pas d'erreur).
fn gp_error(out: &str) -> Option<String> {
    if !out.contains("*** Error") && !out.starts_with("ERROR:") {
        return None;
    }
    let lines: Vec<&str> = out
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && *l != "*** Error ***" && !l.starts_with("Waiting for ") && !l.starts_with("For debugging"))
        .collect();
    Some(lines.join(" "))
}

/// Erreur qui veut dire que la liaison avec l'appareil est coupée : il faut se reconnecter.
fn is_lost(msg: &str) -> bool {
    let m = msg.to_lowercase();
    matches!(gp_code(msg), Some(-7 | -31 | -34 | -35 | -51 | -52 | -53 | -105))
        || m.contains("could not find the requested device")
        || m.contains("could not detect any camera")
        || m.contains("i/o problem")
}

/// Traduit les erreurs de gphoto2 en phrases claires.
pub fn explain(msg: &str) -> String {
    let m = msg.to_lowercase();
    let code = gp_code(msg);
    if code == Some(-53) || m.contains("could not claim") {
        return match holder() {
            Some((_, a)) => format!("{}{HELD}", app_name(&a)),
            None => "L'appareil est pris par un autre programme (Transfert d'images, Photos…). Fermez-le, débranchez et rebranchez le câble.".into(),
        };
    }
    if code == Some(-52) || code == Some(-105) || m.contains("could not find the requested device") || m.contains("no camera found") || m.contains("could not detect any camera") {
        return HELP_NOT_FOUND.into();
    }
    if code == Some(-7) || m.contains("i/o problem") || code == Some(-34) || code == Some(-35) {
        return "La liaison avec l'appareil a coupé (câble ou port USB). Rebranchez le câble, de préférence directement sur l'ordinateur.".into();
    }
    if m.contains("out of focus") || m.contains("focus failed") || m.contains("af failed") {
        return "Mise au point impossible : l'appareil n'a pas trouvé le point.".into();
    }
    if m.contains("store full") || m.contains("card full") || m.contains("no space") || m.contains("storage full") || m.contains("memory on card") {
        return CARD_FULL.into();
    }
    if m.contains("store not available") || m.contains("no memory card") || m.contains("no card") || m.contains("storage not available") || m.contains("card read-only") {
        return NO_CARD.into();
    }
    if m.contains("device busy") || code == Some(-110) || m.contains("camera is busy") {
        return "L'appareil est occupé (il enregistre encore la photo précédente). Réessayez dans un instant.".into();
    }
    if m.contains("access denied") || m.contains("access_denied") {
        return "L'appareil refuse la commande : mettez-le en mode prise de vue (pas en lecture des photos) et vérifiez qu'aucun menu n'est ouvert.".into();
    }
    if code == Some(-10) || m.contains("timeout") {
        return "L'appareil met trop de temps à répondre.".into();
    }
    if code == Some(-6) || m.contains("unsupported operation") || m.contains("not supported") {
        return "Cet appareil ne permet pas cette commande depuis l'ordinateur.".into();
    }
    if code == Some(-108) || m.contains("file not found") {
        return "Fichier introuvable sur la carte de l'appareil.".into();
    }
    msg.to_string()
}

/// Sortie de `--auto-detect` : (modèle, port) des vrais appareils (USB ou réseau).
fn parse_auto_detect(s: &str) -> Vec<(String, String)> {
    s.lines()
        .skip_while(|l| !l.starts_with("---"))
        .skip(1)
        .filter_map(|l| {
            let i = l.rfind("usb:").or_else(|| l.rfind("ptpip:"))?;
            let m = l[..i].trim();
            (!m.is_empty()).then(|| (m.to_string(), l[i..].trim().to_string()))
        })
        .collect()
}

/// L'appareil photo parmi ce qui est branché : jamais un téléphone (un iPhone en charge passait devant),
/// et une marque connue avant un appareil « générique ».
fn pick_camera(found: Vec<(String, String)>) -> Option<(String, String)> {
    const PHONES: [&str; 9] = ["iphone", "ipad", "ipod", "galaxy", "android", "nexus", "pixel", "xperia", "directory browse"];
    let has = |m: &str, l: &[&str]| l.iter().any(|w| m.to_lowercase().contains(w));
    found.into_iter().filter(|(m, _)| !has(m, &PHONES)).min_by_key(|(m, _)| !has(m, &["nikon", "canon", "sony", "fuji", "panasonic", "olympus", "om system", "leica", "hasselblad", "pentax", "ricoh", "sigma"]))
}

/// Marques d'appareils photo vues par le Mac sur l'USB (sortie de `ioreg -p IOUSB -l`).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn usb_brand(ioreg: &str) -> Option<&'static str> {
    const VENDORS: [(&str, &str); 9] = [("1200", "Nikon"), ("1193", "Canon"), ("1356", "Sony"), ("1227", "Fujifilm"), ("1242", "Panasonic"), ("1972", "Olympus"), ("13218", "OM System"), ("6808", "Leica"), ("4099", "Sigma")];
    ioreg.lines().filter_map(|l| l.split_once("\"idVendor\" = ")).find_map(|(_, v)| VENDORS.iter().find(|(id, _)| *id == v.trim()).map(|(_, b)| *b))
}

/// Aucun appareil trouvé : dit si c'est le câble (l'ordinateur ne voit rien) ou le mode USB de l'appareil.
fn not_found() -> String {
    #[cfg(target_os = "macos")]
    if let Ok(o) = Command::new("ioreg").args(["-p", "IOUSB", "-l", "-w", "0"]).stderr(Stdio::null()).output() {
        return match usb_brand(&String::from_utf8_lossy(&o.stdout)) {
            Some(b) => format!("Le Mac voit un appareil {b} sur l'USB, mais pas en mode prise de vue. Éteignez-le et rallumez-le. Mode USB à choisir dans son menu : Sony « Prise de vue à distance (PC Remote) », Nikon « MTP/PTP », Canon « Photo » avec le Wi-Fi coupé."),
            None => "Le Mac ne voit aucun appareil photo sur l'USB. Vérifiez qu'il est allumé, branché directement (sans hub), et essayez un autre câble : certains ne font que la charge. Sur un MacBook, acceptez aussi la question « Autoriser l'accessoire à se connecter ? ».".into(),
        };
    }
    #[allow(unreachable_code)]
    HELP_NOT_FOUND.into()
}

/// Options `--camera … --port …` de l'appareil branché, d'après `--auto-detect`.
/// Sans elles, gphoto2 reprendrait l'appareil mémorisé dans ~/.gphoto/settings
/// (parfois un faux appareil « Directory Browse »).
fn detect_camera(g: &Path, slot: &Slot) -> Result<Vec<String>, String> {
    let mut c = command(g);
    c.arg("--auto-detect");
    let out = output_timeout(c, slot, Duration::from_secs(20))?;
    let (model, port) = pick_camera(parse_auto_detect(&out)).ok_or_else(not_found)?;
    Ok(vec!["--camera".into(), model, "--port".into(), port])
}

/// gphoto2 de « Détecter l'appareil » : avec un délai maximum, et arrêté par `stop()` (fermeture de l'app).
static INFO_SLOT: std::sync::LazyLock<Slot> = std::sync::LazyLock::new(Slot::default);

pub fn camera_info() -> CameraInfo {
    let Some(g) = gphoto_path() else { return CameraInfo::default() };
    let mut info = CameraInfo { gphoto: Some(g.to_string_lossy().into_owned()), ..Default::default() };
    let _clear = free_camera();
    let mut c = command(&g);
    c.arg("--auto-detect");
    // Port USB bloqué (câble douteux, hub) : gphoto2 ne rend pas la main ; on l'arrête au bout de 20 s.
    match output_timeout(c, &INFO_SLOT, Duration::from_secs(20)) {
        // Modèle                   Port
        // ------------------------------
        // Nikon Z 6_2              usb:020,007
        Ok(s) => info.cameras = parse_auto_detect(&s).into_iter().map(|(m, _)| m).collect(),
        Err(e) => info.error = Some(e),
    }
    info
}

// ---------- réglages de l'appareil ----------

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CamSetting {
    /// "iso" | "shutter" | "aperture" | "wb" | "exposure" | "quality" | "focus" | "drive"
    pub key: String,
    pub label: String,
    pub value: String,
    pub choices: Vec<String>,
    pub readonly: bool,
}

const SETTING_KEYS: [(&str, &str); 8] = [
    ("iso", "ISO"),
    ("shutter", "Vitesse"),
    ("aperture", "Ouverture"),
    ("wb", "Balance des blancs"),
    ("exposure", "Correction d'exposition"),
    ("quality", "Qualité"),
    ("focus", "Mise au point"),
    ("drive", "Mode d'entraînement"),
];

/// Noms gphoto possibles d'un réglage, dans l'ordre de préférence pour la marque.
fn setting_candidates(key: &str, brand: &str) -> &'static [&'static str] {
    let b = brand.to_lowercase();
    let (nikon, canon) = (b.contains("nikon"), b.contains("canon"));
    match key {
        "iso" => &["iso"],
        "shutter" if nikon => &["shutterspeed2", "shutterspeed"],
        "shutter" => &["shutterspeed", "shutterspeed2"],
        "aperture" if canon => &["aperture", "f-number"],
        "aperture" => &["f-number", "aperture"],
        "wb" => &["whitebalance"],
        "exposure" => &["exposurecompensation"],
        "quality" if canon => &["imageformat", "imagequality"],
        "quality" => &["imagequality", "imageformat"],
        "focus" => &["focusmode", "focusmode2"],
        "drive" if canon => &["drivemode", "capturemode", "stillcapturemode"],
        "drive" => &["capturemode", "drivemode", "stillcapturemode"],
        _ => &[],
    }
}

/// Chemin complet du réglage (tel que donné par list-config) à utiliser pour `key`.
fn pick_setting(key: &str, brand: &str, configs: &[String]) -> Option<String> {
    setting_candidates(key, brand).iter().find_map(|name| {
        configs.iter().find(|c| c.rsplit('/').next() == Some(*name)).cloned()
    })
}

/// Réponse de `get-config`.
#[derive(Debug, Default, PartialEq)]
struct GpConfig {
    label: String,
    readonly: bool,
    kind: String,
    current: String,
    /// (numéro gphoto, valeur)
    choices: Vec<(u32, String)>,
}

fn parse_get_config(out: &str) -> Option<GpConfig> {
    let mut c = GpConfig::default();
    let (mut bottom, mut top, mut step) = (None::<f64>, None::<f64>, None::<f64>);
    let mut seen = false;
    for l in out.lines().map(str::trim) {
        if let Some(v) = l.strip_prefix("Label:") {
            c.label = v.trim().into();
            seen = true;
        } else if let Some(v) = l.strip_prefix("Readonly:") {
            c.readonly = v.trim() == "1";
        } else if let Some(v) = l.strip_prefix("Type:") {
            c.kind = v.trim().into();
        } else if let Some(v) = l.strip_prefix("Current:") {
            c.current = v.trim().into();
        } else if let Some(v) = l.strip_prefix("Choice:") {
            let v = v.trim();
            let (n, val) = v.split_once(' ').unwrap_or((v, ""));
            if let Ok(n) = n.parse() {
                c.choices.push((n, val.trim().to_string()));
            }
        } else if let Some(v) = l.strip_prefix("Bottom:") {
            bottom = v.trim().parse().ok();
        } else if let Some(v) = l.strip_prefix("Top:") {
            top = v.trim().parse().ok();
        } else if let Some(v) = l.strip_prefix("Step:") {
            step = v.trim().parse().ok();
        }
    }
    if c.kind == "RANGE" {
        if let (Some(b), Some(t), Some(s)) = (bottom, top, step) {
            if s > 0.0 && (t - b) / s <= 200.0 {
                let fmt = |x: f64| {
                    let r = (x * 10.0).round() / 10.0;
                    if r == r.trunc() { format!("{}", r as i64) } else { format!("{r:.1}") }
                };
                let mut x = b;
                let mut i = 0;
                while x <= t + s / 2.0 {
                    c.choices.push((i, fmt(x)));
                    x += s;
                    i += 1;
                }
                if let Ok(cur) = c.current.parse::<f64>() {
                    c.current = fmt(cur);
                }
            }
        }
    }
    seen.then_some(c)
}

/// Sortie de `list-config` : un chemin par ligne (/main/imgsettings/iso…).
fn parse_list_config(out: &str) -> Vec<String> {
    out.lines().map(str::trim).filter(|l| l.starts_with('/') && !l.contains(' ')).map(String::from).collect()
}

/// (marque, modèle) d'après `summary`.
fn parse_summary(out: &str) -> (Option<String>, Option<String>) {
    let mut man = None;
    let mut model = None;
    for l in out.lines().map(str::trim) {
        if let Some(v) = l.strip_prefix("Manufacturer:") {
            man.get_or_insert_with(|| v.trim().to_string());
        } else if let Some(v) = l.strip_prefix("Model:") {
            model.get_or_insert_with(|| v.trim().to_string());
        }
    }
    (man.filter(|s| !s.is_empty()), model.filter(|s| !s.is_empty()))
}

/// Une carte utilisable est-elle dans l'appareil ? D'après `summary` : une mémoire non vide, et pas pleine.
/// Fiche refusée ou muette : non. Mieux vaut des photos sur le disque sans copie sur la carte qu'un appareil bloqué.
fn card_present(out: &str) -> bool {
    let Some((_, storage)) = out.split_once("Storage Devices Summary:") else { return false };
    let num = |st: &str, key: &str| st.lines().find_map(|l| l.trim().strip_prefix(key)).map(|v| v.split_whitespace().next().unwrap_or("0") != "0");
    storage.split("store_").skip(1).any(|st| num(st, "Maximum Capability:") == Some(true) && num(st, "Free Space (Bytes):") != Some(false))
}

/// Appareil branché en simple transfert de fichiers : aucune prise de vue possible.
fn cannot_shoot(out: &str) -> bool {
    out.contains("No Image Capture, No Open Capture, No vendor specific capture")
}

/// Nom lisible de l'appareil : « Nikon Z 6_2 », « Sony ILCE-1M2 », « Canon EOS R6m2 ».
fn camera_label(man: Option<&str>, model: Option<&str>) -> Option<String> {
    let brand = man.and_then(|m| m.split(|c: char| !c.is_alphanumeric()).find(|w| !w.is_empty())).map(|b| {
        let mut c = b.chars();
        match c.next() {
            Some(f) if b.chars().all(|x| x.is_uppercase()) => f.to_string() + &c.as_str().to_lowercase(),
            _ => b.to_string(),
        }
    });
    match (brand, model) {
        (Some(b), Some(m)) if m.to_lowercase().starts_with(&b.to_lowercase()) => Some(m.to_string()),
        (Some(b), Some(m)) => Some(format!("{b} {m}")),
        (None, Some(m)) => Some(m.to_string()),
        (Some(b), None) => Some(b),
        _ => None,
    }
}

// ---------- outils ----------

/// Aperçu de visée (capture-preview) : à ne jamais ranger comme une photo.
fn is_preview(p: &Path) -> bool {
    let n = p.file_name().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
    n.starts_with("capture_preview") || n.starts_with("preview")
}

/// Fin de réponse : la dernière ligne est l'invite « gphoto2: {dossier} /> ».
/// Renvoie la position où commence l'invite.
fn prompt_at(s: &str) -> Option<usize> {
    if !s.ends_with("> ") {
        return None;
    }
    let start = s.rfind(['\n', '\r']).map(|i| i + 1).unwrap_or(0);
    s[start..].contains("gphoto2: {").then_some(start)
}

/// Retire les retours chariot, barres de progression et séquences de terminal.
fn clean_output(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for d in chars.by_ref() {
                    if d.is_ascii_alphabetic() || d == '~' {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(c);
    }
    out.split(['\n', '\r'])
        .map(str::trim_end)
        .filter(|l| !l.trim().is_empty() && !l.contains("... |"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Chemins des fichiers écrits par gphoto2 (« Saving file as … »).
fn saved_files(out: &str) -> Vec<PathBuf> {
    out.lines().filter_map(|l| l.trim().strip_prefix("Saving file as ")).map(|p| PathBuf::from(p.trim())).collect()
}

fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        s.push(T[(n >> 18) as usize & 63] as char);
        s.push(T[(n >> 12) as usize & 63] as char);
        s.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        s.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    s
}

/// Réglages gphoto de l'autofocus et du déplacement du point (Nikon et Canon, puis Sony).
const AF: [&str; 2] = ["autofocusdrive", "autofocus"];
const MF: [&str; 2] = ["manualfocusdrive", "manualfocus"];

/// Suite de la commande `set-config` pour un pas de mise au point : « -index=3 » (Canon : « Near 1 », « Far 2 »)
/// ou « -value=-60 » (Nikon : grande plage ; Sony : -7 à 7).
fn focus_step(c: &GpConfig, step: i32) -> Option<String> {
    let far = step > 0;
    if c.kind != "RANGE" {
        let want = format!("{} {}", if far { "Far" } else { "Near" }, step.abs());
        return c.choices.iter().find(|(_, v)| *v == want).map(|(n, _)| format!("-index={n}"));
    }
    // Plage courte (Sony) : dépliée en valeurs ; grande plage (Nikon) : pas de choix.
    let n = match (c.choices.is_empty(), step.abs()) { (false, 1) => 1, (false, _) => 4, (true, 1) => 60, _ => 400 };
    Some(format!("-value={}", if far { n } else { -n }))
}

/// L'autre valeur d'un réglage oui/non.
fn other_choice(c: &GpConfig) -> Option<String> {
    c.choices.iter().map(|(_, v)| v).find(|v| !c.readonly && **v != c.current && !v.contains(char::is_whitespace)).cloned()
}

/// Luminosité des parties claires d'une image de visée : 98 % des points sont plus sombres.
fn highlights(jpeg: &[u8]) -> Option<u8> {
    let g = image::load_from_memory_with_format(jpeg, image::ImageFormat::Jpeg).ok()?.into_luma8();
    let mut n = [0u32; 256];
    g.as_raw().iter().for_each(|v| n[*v as usize] += 1);
    let (mut left, total) = (0, g.as_raw().len() as u32);
    (0..=255u8).find(|v| {
        left += n[*v as usize];
        left as u64 * 100 >= total as u64 * 98
    })
}

/// Largeur et hauteur d'un JPEG (lecture de l'en-tête SOF, sans décoder).
fn jpeg_size(d: &[u8]) -> Option<(u32, u32)> {
    if d.len() < 4 || d[0] != 0xFF || d[1] != 0xD8 {
        return None;
    }
    let mut i = 2;
    while i + 9 < d.len() {
        if d[i] != 0xFF {
            i += 1;
            continue;
        }
        let m = d[i + 1];
        if m == 0xFF {
            i += 1;
            continue;
        }
        if m == 0xD8 || m == 0x01 || (0xD0..=0xD7).contains(&m) {
            i += 2;
            continue;
        }
        let len = (d[i + 2] as usize) << 8 | d[i + 3] as usize;
        if (0xC0..=0xCF).contains(&m) && m != 0xC4 && m != 0xC8 && m != 0xCC {
            let h = (d[i + 5] as u32) << 8 | d[i + 6] as u32;
            let w = (d[i + 7] as u32) << 8 | d[i + 8] as u32;
            return Some((w, h));
        }
        i += 2 + len;
    }
    None
}

/// Un fichier sur la carte de l'appareil (sortie de --list-files).
#[derive(Debug, Clone, PartialEq)]
struct CardFile {
    /// Numéro global donné par gphoto2 (à passer à --get-file).
    idx: u32,
    folder: String,
    name: String,
    kb: u64,
    /// Date du fichier sur la carte (secondes), si gphoto2 la donne.
    mtime: Option<u64>,
}

fn parse_list_files(out: &str) -> Vec<CardFile> {
    let mut folder = String::new();
    let mut v = Vec::new();
    for l in out.lines().map(str::trim) {
        if l.starts_with("There ") && l.contains(" in folder '") {
            if let (Some(a), Some(b)) = (l.find('\''), l.rfind('\'')) {
                if b > a {
                    folder = l[a + 1..b].to_string();
                }
            }
            continue;
        }
        let Some(rest) = l.strip_prefix('#') else { continue };
        let t: Vec<&str> = rest.split_whitespace().collect();
        let Some(k) = t.iter().position(|x| *x == "KB") else { continue };
        if k < 4 {
            continue;
        }
        let (Ok(idx), Ok(kb)) = (t[0].parse(), t[k - 1].parse()) else { continue };
        let mtime = t.last().filter(|_| t.len() > k + 1).and_then(|x| x.parse::<u64>().ok()).filter(|&x| x > 100_000_000);
        v.push(CardFile { idx, folder: folder.clone(), name: t[1..k - 2].join(" "), kb, mtime });
    }
    v
}

/// Numéros consécutifs regroupés : [1,2,3,7,9,10] → ["1-3","7","9-10"].
fn to_ranges(idx: &[u32]) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < idx.len() {
        let mut j = i;
        while j + 1 < idx.len() && idx[j + 1] == idx[j] + 1 {
            j += 1;
        }
        out.push(if i == j { idx[i].to_string() } else { format!("{}-{}", idx[i], idx[j]) });
        i = j + 1;
    }
    out
}

/// Même date à l'heure près (décalage de fuseau ou d'heure d'été entre la carte et l'ordinateur).
fn same_time(a: u64, b: u64) -> bool {
    let d = a.abs_diff(b);
    d <= 2 || (d <= 14 * 3600 + 2 && (d % 3600 <= 2 || d % 3600 >= 3598))
}

/// Même nom, même taille (gphoto2 donne la taille en Ko arrondis au-dessus) et, si la
/// carte la donne, même date : deux DSC00001.ARW non compressés de dossiers différents
/// ont la même taille mais pas la même date.
/// Les variantes « nom-1.ext » créées lors d'une récupération précédente comptent aussi.
fn already_there(dest: &Path, f: &CardFile, received: &Received) -> bool {
    // Reçue pendant une séance, peut-être sous un autre nom (motif de renommage).
    let lname = f.name.to_lowercase();
    if received.iter().any(|(n, len, t)| {
        *n == lname && len.div_ceil(1024) == f.kb && (*t == 0 || f.mtime.is_none_or(|card| same_time(card, *t)))
    }) {
        return true;
    }
    let same = |p: PathBuf| {
        fs::metadata(p)
            .map(|m| {
                m.is_file()
                    && m.len().div_ceil(1024) == f.kb
                    && match (f.mtime, m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())) {
                        (Some(card), Some(local)) => same_time(card, local.as_secs()),
                        _ => true,
                    }
            })
            .unwrap_or(false)
    };
    if same(dest.join(&f.name)) {
        return true;
    }
    let p = Path::new(&f.name);
    let (stem, ext) = (p.file_stem().map(|s| s.to_string_lossy()).unwrap_or_default(), p.extension().map(|e| e.to_string_lossy()));
    (1..10).any(|i| same(dest.join(match &ext {
        Some(e) => format!("{stem}-{i}.{e}"),
        None => format!("{stem}-{i}"),
    })))
}

/// Deux fichiers au contenu identique (comparaison octet par octet).
fn same_content(a: &Path, b: &Path) -> bool {
    let (Ok(ma), Ok(mb)) = (fs::metadata(a), fs::metadata(b)) else { return false };
    if ma.len() != mb.len() {
        return false;
    }
    let (Ok(fa), Ok(fb)) = (fs::File::open(a), fs::File::open(b)) else { return false };
    let (mut ra, mut rb) = (std::io::BufReader::with_capacity(1 << 20, fa), std::io::BufReader::with_capacity(1 << 20, fb));
    let (mut ba, mut bb) = (vec![0u8; 1 << 20], vec![0u8; 1 << 20]);
    loop {
        let n = match ra.read(&mut ba) {
            Ok(n) => n,
            Err(_) => return false,
        };
        if n == 0 {
            return true;
        }
        if rb.read_exact(&mut bb[..n]).is_err() || ba[..n] != bb[..n] {
            return false;
        }
    }
}

type Slot = Arc<Mutex<Option<Child>>>;

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn kill_slot(slot: &Slot) {
    if let Some(mut c) = lock(slot).take() {
        let _ = c.kill();
        let _ = c.wait();
    }
}

/// Lance gphoto2 et rend sa sortie, en l'arrêtant s'il dépasse le délai.
fn output_timeout(mut cmd: Command, slot: &Slot, limit: Duration) -> Result<String, String> {
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("gphoto2 : {e}"))?;
    let (mut so, mut se) = (child.stdout.take(), child.stderr.take());
    let t_out = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(o) = so.as_mut() {
            let _ = o.read_to_string(&mut s);
        }
        s
    });
    let t_err = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(o) = se.as_mut() {
            let _ = o.read_to_string(&mut s);
        }
        s
    });
    *lock(slot) = Some(child);
    let t0 = Instant::now();
    let ok = loop {
        let st = match lock(slot).as_mut() {
            Some(c) => c.try_wait(),
            None => break None, // arrêté de l'extérieur
        };
        match st {
            Ok(Some(s)) => break Some(s.success()),
            Err(_) => break None,
            Ok(None) if t0.elapsed() > limit => {
                kill_slot(slot);
                return Err("L'appareil ne répond plus (délai dépassé). Débranchez et rebranchez le câble.".into());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
        }
    };
    lock(slot).take();
    let (out, err) = (t_out.join().unwrap_or_default(), t_err.join().unwrap_or_default());
    match ok {
        Some(true) => Ok(out),
        None => Err("Opération interrompue.".into()),
        Some(false) => Err(explain(gp_error(&err).or_else(|| gp_error(&out)).as_deref().unwrap_or(err.trim()))),
    }
}

// ---------- récupération des photos de la carte ----------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub done: u32,
    pub total: u32,
    pub name: String,
}

static DOWNLOADING: AtomicBool = AtomicBool::new(false);

const DL_STAGING: &str = ".planche-download";

/// Récupère les photos et vidéos de la carte de l'appareil vers `dest`.
/// `extra` : options gphoto2 en plus (choix de l'appareil, pour les tests).
/// `pattern` : motif des noms (« Awa_{nnnn} ») ; sans lui, les noms de l'appareil.
#[allow(clippy::too_many_arguments)]
fn run_download(
    g: &Path,
    extra: &[String],
    dest: &Path,
    only_new: bool,
    pattern: Option<&str>,
    slot: &Slot,
    stop: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(u32, u32, &str),
) -> Result<u32, String> {
    fs::create_dir_all(dest).map_err(|e| format!("dossier de destination : {e}"))?;
    let (detected, _clear);
    let extra = if extra.is_empty() {
        _clear = free_camera();
        detected = detect_camera(g, slot)?;
        if stop() {
            return Err("Récupération interrompue.".into());
        }
        &detected[..]
    } else {
        extra
    };
    let gp = |args: &[&str]| {
        let mut c = command(g);
        c.args(extra).args(args);
        c
    };
    let all = parse_list_files(&output_timeout(gp(&["--list-files"]), slot, Duration::from_secs(60))?);
    let received = read_received(dest);
    let new: Option<HashSet<(String, String)>> = if only_new {
        let l = parse_list_files(&output_timeout(gp(&["--list-files", "--new"]), slot, Duration::from_secs(60))?);
        Some(l.into_iter().map(|f| (f.folder, f.name)).collect())
    } else {
        None
    };
    let mut todo: Vec<CardFile> = all
        .into_iter()
        .filter(|f| is_media(Path::new(&f.name)))
        .filter(|f| new.as_ref().is_none_or(|n| n.contains(&(f.folder.clone(), f.name.clone()))))
        .filter(|f| !already_there(dest, f, &received))
        .collect();
    todo.sort_by_key(|f| f.idx);
    let total = todo.len() as u32;
    progress(0, total, "");
    if total == 0 {
        return Ok(0);
    }
    let stage = dest.join(DL_STAGING);
    let _ = fs::remove_dir_all(&stage);
    fs::create_dir_all(&stage).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("attrib").arg("+h").arg(&stage).creation_flags(0x0800_0000).status();
    }
    // Lots sans doublon de nom (deux dossiers de la carte peuvent avoir le même nom de fichier).
    let mut batches: Vec<Vec<CardFile>> = vec![Vec::new()];
    let mut names = HashSet::new();
    for f in todo {
        let key = f.name.to_lowercase();
        if names.contains(&key) || batches.last().is_some_and(|b| b.len() >= 300) {
            batches.push(Vec::new());
            names.clear();
        }
        names.insert(key);
        batches.last_mut().unwrap().push(f);
    }
    let (mut done, mut copied, mut failed) = (0u32, 0u32, 0u32);
    let mut last_err = String::new();
    // Rend le nom final du fichier rangé (None : échec). Un fichier déjà là n'est
    // écarté que s'il a exactement le même contenu (pas seulement la même taille).
    let (mut taken, mut n, mut pairs) = (files::stems(dest), 1u32, HashMap::<String, String>::new());
    let mut place = |staged: &Path, f: &CardFile, copied: &mut u32, failed: &mut u32| -> String {
        let name = f.name.as_str();
        if let Some(p) = pattern {
            let src = Path::new(name);
            // Le RAW et son JPEG gardent le même numéro.
            let key = format!("{}/{}", f.folder, src.file_stem().unwrap_or_default().to_string_lossy()).to_lowercase();
            let stem = pairs.entry(key).or_insert_with(|| loop {
                let s = files::apply_pattern(p, staged, n, "");
                n += 1;
                if taken.insert(s.to_lowercase()) || n > 99_999 {
                    break s;
                }
            });
            let target = files::unique(dest.join(match src.extension() {
                Some(e) => format!("{stem}.{}", e.to_string_lossy()),
                None => stem.clone(),
            }));
            let md = fs::metadata(staged).ok();
            let r = fs::rename(staged, &target).or_else(|_| files::copy_verified(staged, &target).map_err(std::io::Error::other).and_then(|_| fs::remove_file(staged)));
            if r.is_err() {
                *failed += 1;
            } else {
                *copied += 1;
                // Sous son nouveau nom, elle ne sera pas récupérée une seconde fois.
                if let Some(md) = md {
                    record_received(dest, name, &md, &target);
                }
            }
            return target.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        }
        let same = dest.join(name);
        if same_content(staged, &same) {
            let _ = fs::remove_file(staged);
            return name.to_string();
        }
        let p = Path::new(name);
        let (stem, ext) = (p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(), p.extension().map(|e| e.to_string_lossy().into_owned()));
        for i in 1..10 {
            let v = dest.join(match &ext {
                Some(e) => format!("{stem}-{i}.{e}"),
                None => format!("{stem}-{i}"),
            });
            if !v.exists() {
                break;
            }
            if same_content(staged, &v) {
                let _ = fs::remove_file(staged);
                return v.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            }
        }
        let target = files::unique(same);
        let r = fs::rename(staged, &target).or_else(|_| {
            files::copy_verified(staged, &target).map_err(std::io::Error::other).and_then(|_| fs::remove_file(staged))
        });
        if r.is_ok() {
            *copied += 1;
        } else {
            *failed += 1;
        }
        target.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
    };
    let result = (|| -> Result<(), String> {
        for batch in &batches {
            let idx: Vec<u32> = batch.iter().map(|f| f.idx).collect();
            let mut cmd = gp(&[]);
            cmd.arg("--filename").arg(stage.join("%f.%C")).arg("--force-overwrite");
            for r in to_ranges(&idx) {
                cmd.arg("--get-file").arg(r);
            }
            cmd.current_dir(&stage).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
            let mut child = cmd.spawn().map_err(|e| format!("gphoto2 : {e}"))?;
            let err_buf: Arc<Mutex<String>> = Arc::default();
            if let Some(e) = child.stderr.take() {
                let eb = err_buf.clone();
                std::thread::spawn(move || {
                    for line in BufReader::new(e).lines().map_while(Result::ok) {
                        let mut b = lock(&eb);
                        b.push_str(&line);
                        b.push('\n');
                    }
                });
            }
            *lock(slot) = Some(child);
            let mut next = 0;
            let mut last_change = Instant::now();
            let mut last_size = 0u64;
            loop {
                let exited = match lock(slot).as_mut() {
                    Some(c) => !matches!(c.try_wait(), Ok(None)),
                    None => true,
                };
                // Un fichier est complet quand le suivant apparaît (gphoto2 les écrit l'un après l'autre).
                while next < batch.len() {
                    let p = stage.join(&batch[next].name);
                    if !p.exists() {
                        if exited {
                            failed += 1;
                            done += 1;
                            progress(done, total, &batch[next].name);
                            next += 1;
                            continue;
                        }
                        break;
                    }
                    let following = batch.get(next + 1).is_some_and(|f| stage.join(&f.name).exists());
                    if !(following || exited) {
                        break;
                    }
                    let placed = place(&p, &batch[next], &mut copied, &mut failed);
                    done += 1;
                    progress(done, total, &placed);
                    next += 1;
                }
                if exited && next >= batch.len() {
                    break;
                }
                if stop() {
                    kill_slot(slot);
                    return Err("Récupération interrompue.".into());
                }
                let size: u64 = fs::read_dir(&stage)
                    .map(|rd| rd.flatten().filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum())
                    .unwrap_or(0)
                    + next as u64;
                if size != last_size {
                    last_size = size;
                    last_change = Instant::now();
                } else if last_change.elapsed() > Duration::from_secs(60) {
                    kill_slot(slot);
                    return Err("L'appareil ne répond plus pendant la récupération. Débranchez et rebranchez le câble, puis relancez.".into());
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            lock(slot).take();
            let e = lock(&err_buf).clone();
            if let Some(m) = gp_error(&e) {
                last_err = m;
            }
        }
        Ok(())
    })();
    let _ = fs::remove_dir_all(&stage);
    result?;
    if failed > 0 {
        let why = if last_err.is_empty() { String::new() } else { format!(" ({})", explain(&last_err)) };
        return Err(if copied == 0 {
            format!("Aucun fichier n'a pu être récupéré{why}. Ne formatez pas la carte.")
        } else {
            format!("Récupération incomplète : {failed} fichier(s) sur {total} n'ont pas pu être copiés{why}. {copied} fichier(s) copiés. Relancez la récupération avant de formater la carte.")
        });
    }
    Ok(copied)
}

// ---------- moteur de shooting ----------

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TetherStatus {
    /// "connecte" | "reconnexion" | "arrete"
    pub state: &'static str,
    pub camera: Option<String>,
    pub battery: Option<String>,
    pub message: Option<String>,
    /// Logiciel qui garde l'appareil (« Capture One »).
    pub holder: Option<String>,
    /// L'ordinateur peut lancer l'autofocus ; il peut avancer ou reculer le point.
    pub af: bool,
    pub mf: bool,
}

#[derive(Serialize, Clone)]
pub struct Preview {
    pub data: String,
    pub w: u32,
    pub h: u32,
    /// Luminosité des parties claires (0-255) : presque rien quand l'appareil montre l'exposition prévue pour un flash.
    pub light: u8,
}

enum Job {
    Trigger,
    Live(bool),
    Settings,
    Set(String, String),
    /// Mise au point : 0 = autofocus, sinon un petit (1) ou un grand (2) pas, vers l'avant si négatif.
    Focus(i32),
    Download(String, bool, Option<String>),
}

enum Reply {
    Done,
    Settings(Vec<CamSetting>),
    Count(u32),
}

struct Cmd {
    job: Job,
    reply: mpsc::Sender<Result<Reply, String>>,
    /// Au-delà, l'appelant a abandonné : la commande est jetée, jamais exécutée en retard.
    deadline: Instant,
}

/// Prochaine commande encore attendue ; les commandes périmées sont jetées.
fn next_cmd(rx: &mpsc::Receiver<Cmd>) -> Result<Cmd, mpsc::TryRecvError> {
    loop {
        let c = rx.try_recv()?;
        if Instant::now() < c.deadline {
            return Ok(c);
        }
    }
}

struct EngineHandle {
    tx: mpsc::Sender<Cmd>,
    slot: Slot,
    /// Fermé quand le fil du moteur se termine.
    done: mpsc::Receiver<()>,
}

const NOT_RUNNING: &str = "Aucun appareil en shooting : lancez d'abord le shooting avec la source « Appareil branché ».";
const NOT_CONNECTED: &str = "L'appareil n'est pas connecté (reconnexion en cours).";
#[cfg(not(unix))]
const WIN_NO_REMOTE: &str = "Sur Windows, déclenchez avec l'appareil : le pilotage à distance (déclencheur, visée, réglages) n'est disponible que sur Mac.";

/// Ce que fait la boucle après une séance.
enum Flow {
    Stop,
    Lost(String),
    Again,
}

/// Erreur d'une commande : la liaison est coupée, ou simple refus de l'appareil.
enum Fail {
    Lost(String),
    Msg(String),
}

impl From<Fail> for String {
    fn from(f: Fail) -> String {
        match f {
            Fail::Lost(m) | Fail::Msg(m) => m,
        }
    }
}

struct Engine {
    app: AppHandle,
    g: PathBuf,
    staging: PathBuf,
    keep: bool,
    stop: Arc<AtomicBool>,
    slot: Slot,
    live: bool,
    /// Images de visée sombres à la suite.
    dark: u32,
    /// « Effet du réglage sur la visée » changé par l'application : réglage et valeur d'origine.
    sim: Option<(String, String)>,
    /// Changement en cours d'essai : depuis quand, et luminosité d'avant.
    sim_try: Option<(Instant, u8)>,
    camera: Option<String>,
    brand: String,
    battery: Option<String>,
    configs: Vec<String>,
    /// Pas de carte dans l'appareil : les photos passent par sa mémoire interne, droit vers le disque.
    no_card: bool,
    last_status: Option<TetherStatus>,
    ingest: Arc<Mutex<Ingest>>,
}

impl Engine {
    fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    fn status(&mut self, state: &'static str, message: Option<String>) {
        let holder = message.as_deref().and_then(|m| m.strip_suffix(HELD)).map(String::from);
        let can = |names: &[&str]| state == "connecte" && names.iter().any(|n| self.has(n).is_some());
        let s = TetherStatus { state, camera: self.camera.clone(), battery: self.battery.clone(), message, holder, af: can(&AF), mf: can(&MF) };
        if self.last_status.as_ref() != Some(&s) {
            let _ = self.app.emit("tether-status", s.clone());
            self.last_status = Some(s);
        }
    }

    fn has(&self, name: &str) -> Option<String> {
        self.configs.iter().find(|c| c.rsplit('/').next() == Some(name)).cloned()
    }

    /// Nom, réglages et carte de l'appareil, d'après `summary` et `list-config`.
    fn identify(&mut self, which: &[String], summary: &str, configs: &str) -> Result<(), String> {
        if gp_error(summary).is_some() {
            // Fiche refusée (Nikon sans carte) : le nom vient de la détection.
            self.camera = which.iter().skip_while(|a| *a != "--camera").nth(1).cloned();
            self.brand = self.camera.clone().unwrap_or_default();
        } else {
            let (man, model) = parse_summary(summary);
            self.brand = format!("{} {}", man.as_deref().unwrap_or(""), model.as_deref().unwrap_or(""));
            self.camera = camera_label(man.as_deref(), model.as_deref());
        }
        let b = self.brand.to_lowercase();
        if cannot_shoot(summary) && ["nikon", "canon", "sony"].iter().any(|m| b.contains(m)) {
            return Err(FROZEN.into());
        }
        self.configs = if gp_error(configs).is_some() { Vec::new() } else { parse_list_config(configs) };
        // Nikon, Canon, Panasonic : sans carte utilisable, la photo passe par la mémoire interne, droit vers le disque.
        // Sony gère cela dans son propre menu et décrit mal ses cartes ; les autres envoient toujours à l'ordinateur.
        self.no_card = !b.contains("sony") && self.has("capturetarget").is_some() && !card_present(summary);
        Ok(())
    }

    fn connected(&mut self) {
        let note = self.no_card.then(|| "Pas de carte utilisable dans l'appareil : les photos vont directement sur le disque.".to_string());
        self.status("connecte", note);
        reopen(Duration::from_secs(4));
    }

    fn download(&mut self, dest: &str, only_new: bool, pattern: Option<&str>) -> Result<Reply, String> {
        let (app, stop) = (self.app.clone(), self.stop.clone());
        run_download(&self.g, &[], Path::new(dest), only_new, pattern, &self.slot, &|| stop.load(Ordering::SeqCst), &mut |done, total, name| {
            let _ = app.emit("tether-download", DownloadProgress { done, total, name: name.to_string() });
        })
        .map(Reply::Count)
    }

    /// Attend ~2 s avant de réessayer, en répondant aux demandes. false : arrêt demandé.
    fn wait_retry(&mut self, rx: &mpsc::Receiver<Cmd>) -> bool {
        for _ in 0..20 {
            if self.stopped() {
                return false;
            }
            match next_cmd(rx) {
                Ok(Cmd { job: Job::Download(dest, only_new, pattern), reply, .. }) => {
                    let _ = reply.send(self.download(&dest, only_new, pattern.as_deref()));
                    return !self.stopped();
                }
                Ok(Cmd { job: Job::Live(false), reply, .. }) => {
                    self.live = false;
                    let _ = reply.send(Ok(Reply::Done));
                }
                Ok(c) => {
                    let _ = c.reply.send(Err(NOT_CONNECTED.into()));
                }
                Err(mpsc::TryRecvError::Disconnected) => return false,
                Err(mpsc::TryRecvError::Empty) => std::thread::sleep(Duration::from_millis(100)),
            }
        }
        !self.stopped()
    }

    fn main(mut self, rx: mpsc::Receiver<Cmd>) {
        self.status("reconnexion", Some("Recherche de l'appareil…".into()));
        while !self.stopped() {
            // Nouvelle connexion = nouveau gphoto2 : ses compteurs (capt0000…) repartent à zéro.
            lock(&self.ingest).pairs.clear();
            let flow = self.connect_and_run(&rx);
            kill_slot(&self.slot);
            if self.stopped() {
                break;
            }
            match flow {
                Flow::Stop => break,
                Flow::Again => continue,
                Flow::Lost(msg) => {
                    self.live = false;
                    self.status("reconnexion", Some(msg));
                    if !self.wait_retry(&rx) {
                        break;
                    }
                }
            }
        }
        kill_slot(&self.slot);
        self.live = false;
        self.status("arrete", None);
        reopen(Duration::ZERO);
    }
}

// --- Mac / Linux : un seul gphoto2 --shell, piloté dans un pseudo-terminal ---

#[cfg(unix)]
#[allow(clippy::unnecessary_mut_passed)] // &mut requis sur Mac (pointeur *mut)
fn open_pty() -> std::io::Result<(fs::File, fs::File)> {
    use std::os::fd::FromRawFd;
    let (mut m, mut s) = (0, 0);
    let mut ws = libc::winsize { ws_row: 50, ws_col: 1000, ws_xpixel: 0, ws_ypixel: 0 };
    // SAFETY: openpty remplit deux descripteurs neufs, dont on prend aussitôt possession.
    let r = unsafe { libc::openpty(&mut m, &mut s, std::ptr::null_mut(), std::ptr::null_mut(), &mut ws) };
    if r != 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: descripteurs valides, appartenant à nous seuls.
    let (master, slave) = unsafe { (fs::File::from_raw_fd(m), fs::File::from_raw_fd(s)) };
    // SAFETY: appels termios/fcntl sur nos propres descripteurs.
    unsafe {
        let mut t: libc::termios = std::mem::zeroed();
        if libc::tcgetattr(s, &mut t) == 0 {
            t.c_lflag &= !(libc::ECHO | libc::ECHONL);
            libc::tcsetattr(s, libc::TCSANOW, &t);
        }
        libc::fcntl(m, libc::F_SETFD, libc::FD_CLOEXEC);
        libc::fcntl(s, libc::F_SETFD, libc::FD_CLOEXEC);
    }
    Ok((master, slave))
}

#[cfg(unix)]
struct Shell {
    w: fs::File,
    rx: mpsc::Receiver<Vec<u8>>,
    /// `quit` déjà appelé (pause pour une récupération de carte).
    closed: bool,
}

#[cfg(unix)]
impl Shell {
    /// Lance `cmd` (gphoto2 … --shell) dans un pseudo-terminal : sa sortie n'est pas
    /// mise en tampon, on sait donc exactement quand chaque commande est finie.
    fn spawn(mut cmd: Command, slot: &Slot, first: Duration) -> Result<Shell, String> {
        use std::os::unix::process::CommandExt;
        let (master, slave) = open_pty().map_err(|e| format!("terminal : {e}"))?;
        let io = |f: &fs::File| f.try_clone().map(Stdio::from).map_err(|e| e.to_string());
        cmd.env("TERM", "dumb").stdin(io(&slave)?).stdout(io(&slave)?).stderr(io(&slave)?);
        // SAFETY: setsid/ioctl sont permis entre fork et exec.
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                libc::ioctl(0, libc::TIOCSCTTY as _, 0);
                Ok(())
            });
        }
        let child = cmd.spawn().map_err(|e| format!("gphoto2 : {e}"));
        drop(cmd);
        drop(slave);
        let child = child?;
        *lock(slot) = Some(child);
        let mut r = master.try_clone().map_err(|e| e.to_string())?;
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut b = vec![0u8; 1 << 16];
            loop {
                match r.read(&mut b) {
                    Ok(0) => break,
                    Ok(n) => {
                        if tx.send(b[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        });
        let mut sh = Shell { w: master, rx, closed: false };
        sh.read_prompt(first)?;
        Ok(sh)
    }

    /// Lit jusqu'à la prochaine invite. Err : gphoto2 arrêté ou MUET plus de `limit`
    /// (délai d'inactivité : chaque morceau reçu, barres de progression comprises,
    /// relance l'échéance ; un long téléchargement n'est donc jamais coupé).
    fn read_prompt(&mut self, limit: Duration) -> Result<String, String> {
        let mut end = Instant::now() + limit;
        let mut buf: Vec<u8> = Vec::new();
        loop {
            let left = end.saturating_duration_since(Instant::now());
            match self.rx.recv_timeout(left) {
                Ok(chunk) => {
                    end = Instant::now() + limit;
                    buf.extend_from_slice(&chunk);
                    if buf.ends_with(b"> ") {
                        let s = String::from_utf8_lossy(&buf);
                        if let Some(i) = prompt_at(&s) {
                            return Ok(clean_output(&s[..i]));
                        }
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    return Err("L'appareil ne répond plus (délai dépassé).".into());
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    let s = clean_output(&String::from_utf8_lossy(&buf));
                    return Err(match gp_error(&s) {
                        Some(e) => explain(&e),
                        None => "L'appareil s'est déconnecté.".into(),
                    });
                }
            }
        }
    }

    /// Envoie une commande et rend sa réponse (sans l'invite). Err : liaison perdue.
    fn run(&mut self, line: &str, limit: Duration) -> Result<String, String> {
        use std::io::Write;
        self.w.write_all(format!("{line}\n").as_bytes()).map_err(|_| "L'appareil s'est déconnecté.".to_string())?;
        let out = self.read_prompt(limit)?;
        // Écho éventuel de la commande.
        Ok(match out.split_once('\n') {
            Some((first, rest)) if first.trim() == line => rest.to_string(),
            _ if out.trim() == line => String::new(),
            _ => out,
        })
    }

    /// Reçoit les photos encore dans l'appareil tant qu'il en arrive : `gap` au plus après la
    /// dernière, `max` en tout. Faux : il en reste peut-être.
    fn drain(&mut self, gap: Duration, max: Duration) -> bool {
        let last = Instant::now() + max;
        let mut end = last.min(Instant::now() + gap);
        let mut quiet = 0;
        while quiet < 2 && Instant::now() < end {
            let Ok(out) = self.run("wait-event-and-download 500ms", Duration::from_secs(10)) else { return false };
            if let Some(e) = gp_error(&out) {
                // Appareil sans événements (-6) : rien à attendre de lui.
                return gp_code(&e) == Some(-6);
            }
            if saved_files(&out).is_empty() {
                quiet += 1;
            } else {
                quiet = 0;
                end = last.min(Instant::now() + gap);
            }
        }
        quiet >= 2
    }

    fn quit(&mut self) {
        use std::io::Write;
        if self.closed {
            return;
        }
        self.closed = true;
        let _ = self.w.write_all(b"exit\n");
        let end = Instant::now() + Duration::from_secs(2);
        while Instant::now() < end {
            if let Err(mpsc::RecvTimeoutError::Disconnected) = self.rx.recv_timeout(Duration::from_millis(100)) {
                break;
            }
        }
    }
}

#[cfg(unix)]
const T_NORMAL: Duration = Duration::from_secs(10);
/// En dessous, l'image de visée est jugée noire.
#[cfg(any(unix, test))]
const DARK: u8 = 48;
#[cfg(unix)]
const T_LONG: Duration = Duration::from_secs(60);

#[cfg(unix)]
impl Engine {
    /// Commande gphoto2 + vérification de la réponse.
    fn gp(&self, sh: &mut Shell, line: &str, limit: Duration) -> Result<String, Fail> {
        let out = sh.run(line, limit).map_err(Fail::Lost)?;
        match gp_error(&out) {
            Some(e) if is_lost(&e) => Err(Fail::Lost(explain(&e))),
            Some(e) => Err(Fail::Msg(explain(&e))),
            None => Ok(out),
        }
    }

    fn read_battery(&mut self, sh: &mut Shell) -> Result<(), Fail> {
        if let Some(b) = self.has("batterylevel") {
            match self.gp(sh, &format!("get-config {b}"), T_NORMAL) {
                Ok(out) => self.battery = parse_get_config(&out).map(|c| c.current).filter(|s| !s.is_empty()),
                Err(Fail::Lost(m)) => return Err(Fail::Lost(m)),
                Err(_) => {}
            }
        }
        Ok(())
    }

    fn connect(&mut self) -> Result<Shell, Fail> {
        let clear = free_camera();
        let _ = fs::create_dir_all(&self.staging);
        // Toujours l'appareil réellement branché, jamais celui mémorisé par gphoto2.
        let which = detect_camera(&self.g, &self.slot).map_err(Fail::Lost)?;
        if self.stopped() {
            return Err(Fail::Lost(String::new()));
        }
        let mut cmd = command(&self.g);
        // Pas de --filename : avec « %f.%C », gphoto2 refuse l'image de visée (« capture_preview » n'a pas de suffixe).
        // Tout s'enregistre sous son nom d'origine dans le dossier courant (`current_dir`).
        cmd.args(&which).arg("--force-overwrite");
        if self.keep {
            cmd.arg("--keep");
        }
        cmd.arg("--shell").current_dir(&self.staging);
        let mut sh = Shell::spawn(cmd, &self.slot, Duration::from_secs(25)).map_err(Fail::Lost)?;
        if self.stopped() {
            return Err(Fail::Lost(String::new()));
        }
        let st = self.staging.to_string_lossy().into_owned();
        if !st.contains(char::is_whitespace) {
            let _ = self.gp(&mut sh, &format!("lcd {st}"), T_NORMAL);
        }
        // Un vrai appareil répond à summary et list-config ; -6 (« non pris en charge »)
        // veut dire que gphoto2 ne parle pas à un appareil photo.
        let not_camera = |out: &str| gp_error(out).and_then(|e| gp_code(&e)) == Some(-6);
        let out = sh.run("summary", T_NORMAL).map_err(Fail::Lost)?;
        if not_camera(&out) {
            return Err(Fail::Lost(HELP_NOT_FOUND.into()));
        }
        if let Some(e) = gp_error(&out).filter(|e| is_lost(e)) {
            return Err(Fail::Lost(explain(&e)));
        }
        drop(clear);
        let summary = out;
        let out = sh.run("list-config", T_NORMAL).map_err(Fail::Lost)?;
        if not_camera(&out) {
            return Err(Fail::Lost(HELP_NOT_FOUND.into()));
        }
        if let Some(e) = gp_error(&out).filter(|e| is_lost(e)) {
            return Err(Fail::Lost(explain(&e)));
        }
        self.identify(&which, &summary, &out).map_err(Fail::Lost)?;
        self.set_target(&mut sh)?;
        self.read_battery(&mut sh)?;
        Ok(sh)
    }

    /// Où l'appareil écrit la photo. `capturetarget` ne vaut que pour le bouton de l'application ;
    /// le déclencheur d'un Nikon suit `recordingmedia`, sur « carte » par défaut : sans carte il reste bloqué.
    fn set_target(&self, sh: &mut Shell) -> Result<(), Fail> {
        let mut lines = Vec::new();
        if self.brand.to_lowercase().contains("sony") {
            // « card » : la photo resterait dans l'appareil et n'arriverait jamais. Sinon, on respecte le menu de l'appareil.
            if let Some(ct) = self.has("capturetarget") {
                match self.gp(sh, &format!("get-config {ct}"), T_NORMAL) {
                    Ok(out) if parse_get_config(&out).is_some_and(|c| c.current == "card") => lines.push(format!("set-config {ct}={}", if self.keep { "card+sdram" } else { "sdram" })),
                    Err(Fail::Lost(m)) => return Err(Fail::Lost(m)),
                    _ => {}
                }
            }
        } else if let Some(ct) = self.has("capturetarget") {
            lines.push(format!("set-config-index {ct}={}", if self.keep && !self.no_card { 1 } else { 0 }));
        }
        if let Some(rm) = self.has("recordingmedia") {
            lines.push(format!("set-config {rm}={}", if self.no_card { "SDRAM" } else { "Card" }));
        }
        for l in lines {
            if let Err(Fail::Lost(m)) = self.gp(sh, &l, T_NORMAL) {
                return Err(Fail::Lost(m));
            }
        }
        Ok(())
    }

    /// Bouton « Déclencher ». Si l'appareil réclame une carte, on passe par sa mémoire interne et on réessaie.
    fn trigger(&mut self, sh: &mut Shell) -> Result<Reply, Fail> {
        let r = self.gp(sh, "capture-image-and-download", T_LONG);
        if !self.no_card && matches!(&r, Err(Fail::Msg(m)) if m == NO_CARD || m == CARD_FULL) && self.has("capturetarget").is_some() && !self.brand.to_lowercase().contains("sony") {
            self.no_card = true;
            self.set_target(sh)?;
            self.connected();
            return self.gp(sh, "capture-image-and-download", T_LONG).map(|_| Reply::Done);
        }
        r.map(|_| Reply::Done)
    }

    fn connect_and_run(&mut self, rx: &mpsc::Receiver<Cmd>) -> Flow {
        let mut sh = match self.connect() {
            Ok(sh) => sh,
            Err(Fail::Lost(m) | Fail::Msg(m)) => return if self.stopped() { Flow::Stop } else { Flow::Lost(m) },
        };
        self.connected();
        let flow = self.session(&mut sh, rx);
        if matches!(flow, Flow::Stop | Flow::Again) {
            self.end_live(&mut sh, Duration::from_secs(3));
            if matches!(flow, Flow::Stop) {
                self.drain(&mut sh);
            }
            // L'appareil retrouve son réglage normal (écrire sur la carte).
            if self.no_card {
                if let Some(rm) = self.has("recordingmedia") {
                    let _ = sh.run(&format!("set-config {rm}=Card"), Duration::from_secs(3));
                }
            }
            sh.quit();
        }
        flow
    }

    /// À l'arrêt : quelques `wait-event-and-download` courts jusqu'à ce que plus rien n'arrive
    /// (photos encore dans la mémoire tampon de l'appareil, ou en cours de transfert ; sans
    /// « Garder sur la carte » elles ne sont nulle part ailleurs). On continue tant que des photos
    /// arrivent (DRAIN_MAX au plus).
    fn drain(&mut self, sh: &mut Shell) {
        if sh.closed {
            return;
        }
        if !sh.drain(Duration::from_secs(8), DRAIN_MAX) {
            let _ = self.app.emit("tether-error", LEFT_IN_CAMERA);
        }
    }

    fn settings(&self, sh: &mut Shell) -> Result<Vec<CamSetting>, Fail> {
        let mut v = Vec::new();
        for (key, label) in SETTING_KEYS {
            let Some(name) = pick_setting(key, &self.brand, &self.configs) else { continue };
            match self.gp(sh, &format!("get-config {name}"), T_NORMAL) {
                Ok(out) => {
                    if let Some(c) = parse_get_config(&out) {
                        v.push(CamSetting {
                            key: key.into(),
                            label: label.into(),
                            value: c.current,
                            choices: c.choices.into_iter().map(|(_, s)| s).collect(),
                            readonly: c.readonly,
                        });
                    }
                }
                Err(Fail::Lost(m)) => return Err(Fail::Lost(m)),
                Err(_) => {}
            }
        }
        Ok(v)
    }

    fn set(&self, sh: &mut Shell, key: &str, value: &str) -> Result<(), Fail> {
        let name = pick_setting(key, &self.brand, &self.configs).ok_or_else(|| Fail::Msg("Ce réglage n'existe pas sur cet appareil.".into()))?;
        let c = parse_get_config(&self.gp(sh, &format!("get-config {name}"), T_NORMAL)?)
            .ok_or_else(|| Fail::Msg("Réglage illisible.".into()))?;
        if c.readonly {
            return Err(Fail::Msg("Ce réglage se change sur l'appareil (molette ou mode de prise de vue).".into()));
        }
        let line = if c.kind == "RANGE" || c.choices.is_empty() {
            if value.contains(char::is_whitespace) {
                return Err(Fail::Msg("Valeur non acceptée.".into()));
            }
            format!("set-config-value {name}={value}")
        } else {
            let (n, _) = c.choices.iter().find(|(_, v)| v == value).ok_or_else(|| Fail::Msg(format!("« {value} » n'est pas disponible pour ce réglage.")))?;
            format!("set-config-index {name}={n}")
        };
        self.gp(sh, &line, T_NORMAL).map(|_| ())
    }

    fn focus(&self, sh: &mut Shell, step: i32) -> Result<(), Fail> {
        const NO: &str = "Cet appareil ne laisse pas l'ordinateur faire le point.";
        let name = (if step == 0 { &AF } else { &MF }).iter().find_map(|n| self.has(n)).ok_or_else(|| Fail::Msg(NO.into()))?;
        if step == 0 {
            let r = self.gp(sh, &format!("set-config {name}=1"), T_LONG);
            // Canon et Sony gardent le déclencheur à mi-course tant qu'on ne le relâche pas.
            if !self.brand.to_lowercase().contains("nikon") {
                std::thread::sleep(Duration::from_millis(900));
                self.gp(sh, &format!("set-config {name}=0"), T_NORMAL)?;
            }
            return r.map(|_| ());
        }
        let c = parse_get_config(&self.gp(sh, &format!("get-config {name}"), T_NORMAL)?).ok_or_else(|| Fail::Msg(NO.into()))?;
        let line = focus_step(&c, step).ok_or_else(|| Fail::Msg(NO.into()))?;
        self.gp(sh, &format!("set-config{}", line.replacen('=', &format!(" {name}="), 1)), T_NORMAL).map(|_| ())
    }

    /// Fin de la visée : l'appareil retrouve son réglage et son écran.
    fn end_live(&mut self, sh: &mut Shell, limit: Duration) {
        if !self.live {
            return;
        }
        self.live = false;
        if let Some((name, old)) = self.sim.take() {
            let _ = sh.run(&format!("set-config {name}={old}"), limit);
        }
        if let Some(v) = self.has("viewfinder") {
            let _ = sh.run(&format!("set-config {v}=0"), limit);
        }
    }

    /// Au flash (petite ouverture, ISO bas), l'appareil montre une visée noire : il simule la photo
    /// sans l'éclair. On coupe cette simulation, et on la remet si l'image n'en est pas plus claire.
    fn unblind(&mut self, sh: &mut Shell, light: u8) -> Result<(), Fail> {
        if let Some((_, before)) = self.sim_try.filter(|(t, _)| t.elapsed() > Duration::from_millis(1500)) {
            self.sim_try = None;
            if light < before.saturating_add(12) {
                if let Some((name, old)) = self.sim.take() {
                    if let Err(Fail::Lost(m)) = self.gp(sh, &format!("set-config {name}={old}"), T_NORMAL) {
                        return Err(Fail::Lost(m));
                    }
                }
            }
        }
        self.dark = if light < DARK { self.dark + 1 } else { 0 };
        if self.dark != 8 || self.sim.is_some() {
            return Ok(());
        }
        // d1b7 : simulation d'exposition chez Canon (tout autre chose chez les autres marques).
        let canon = if self.brand.to_lowercase().contains("canon") { "d1b7" } else { "" };
        let Some(name) = ["liveviewsettingeffect", "liveviewexposurepreview", canon].iter().find_map(|n| self.has(n)) else { return Ok(()) };
        let c = match self.gp(sh, &format!("get-config {name}"), T_NORMAL) {
            Ok(out) => parse_get_config(&out),
            Err(Fail::Lost(m)) => return Err(Fail::Lost(m)),
            Err(_) => None,
        };
        let Some((old, new)) = c.and_then(|c| other_choice(&c).map(|n| (c.current.clone(), n))) else { return Ok(()) };
        match self.gp(sh, &format!("set-config {name}={new}"), T_NORMAL) {
            Ok(_) => (self.sim, self.sim_try) = (Some((name, old)), Some((Instant::now(), light))),
            Err(Fail::Lost(m)) => return Err(Fail::Lost(m)),
            Err(_) => {}
        }
        Ok(())
    }

    /// Une image de visée : capture-preview, lue, envoyée, effacée.
    fn preview(&mut self, sh: &mut Shell) -> Result<(), Fail> {
        let out = self.gp(sh, "capture-preview", T_NORMAL)?;
        let p = self.staging.join(saved_files(&out).into_iter().find(|p| is_preview(p)).unwrap_or_else(|| "capture_preview.jpg".into()));
        let data = fs::read(&p).map_err(|e| Fail::Msg(e.to_string()))?;
        let _ = fs::remove_file(&p);
        let (w, h) = jpeg_size(&data).ok_or_else(|| Fail::Msg("image de visée illisible".into()))?;
        let light = highlights(&data).unwrap_or(255);
        let _ = self.app.emit("tether-preview", Preview { data: format!("data:image/jpeg;base64,{}", base64(&data)), w, h, light });
        self.unblind(sh, light)
    }

    fn session(&mut self, sh: &mut Shell, rx: &mpsc::Receiver<Cmd>) -> Flow {
        let mut last_batt = Instant::now();
        let mut last_frame = Instant::now() - Duration::from_secs(1);
        let mut live_since = Instant::now();
        let (mut idle_errs, mut prev_errs) = (0u32, 0u32);
        loop {
            if self.stopped() {
                return Flow::Stop;
            }
            match next_cmd(rx) {
                Ok(Cmd { job, reply, .. }) => {
                    let r: Result<Reply, Fail> = match job {
                        Job::Download(dest, only_new, pattern) => {
                            // gphoto2 ne parle qu'à un programme à la fois : on met le shell en pause.
                            self.end_live(sh, Duration::from_secs(3));
                            sh.quit();
                            kill_slot(&self.slot);
                            let _ = reply.send(self.download(&dest, only_new, pattern.as_deref()));
                            return if self.stopped() { Flow::Stop } else { Flow::Again };
                        }
                        Job::Trigger => self.trigger(sh),
                        Job::Live(on) => {
                            if !on && self.live {
                                self.end_live(sh, T_NORMAL);
                                // La visée fait passer un Nikon sur sa mémoire interne : on remet la destination choisie.
                                let _ = self.set_target(sh);
                            }
                            // Nikon : visée en 1024 × 680 au lieu de 640 × 424.
                            if let Some(z) = self.has("liveviewsize").filter(|_| on && !self.live) {
                                let _ = self.gp(sh, &format!("set-config {z}=XGA"), T_NORMAL);
                            }
                            live_since = Instant::now();
                            self.live = on;
                            (self.dark, self.sim_try) = (0, None);
                            prev_errs = 0;
                            Ok(Reply::Done)
                        }
                        Job::Settings => self.settings(sh).map(Reply::Settings),
                        Job::Set(k, v) => self.set(sh, &k, &v).map(|_| Reply::Done),
                        Job::Focus(n) => self.focus(sh, n).map(|_| Reply::Done),
                    };
                    match r {
                        Ok(x) => {
                            let _ = reply.send(Ok(x));
                        }
                        Err(Fail::Msg(m)) => {
                            let _ = reply.send(Err(m));
                        }
                        Err(Fail::Lost(m)) => {
                            let _ = reply.send(Err(m.clone()));
                            return Flow::Lost(m);
                        }
                    }
                    continue;
                }
                Err(mpsc::TryRecvError::Disconnected) => return Flow::Stop,
                Err(mpsc::TryRecvError::Empty) => {}
            }
            let wait = if self.live {
                // Au plus ~15 images par seconde.
                let gap = Duration::from_millis(66).saturating_sub(last_frame.elapsed());
                if !gap.is_zero() {
                    std::thread::sleep(gap);
                }
                last_frame = Instant::now();
                match self.preview(sh) {
                    Ok(()) => prev_errs = 0,
                    Err(Fail::Lost(m)) => return Flow::Lost(m),
                    Err(Fail::Msg(m)) => {
                        prev_errs += 1;
                        // Un hybride met parfois quelques secondes à donner sa première image.
                        std::thread::sleep(Duration::from_millis(150));
                        if prev_errs >= 3 && live_since.elapsed() > Duration::from_secs(5) {
                            self.live = false;
                            let _ = self.app.emit("tether-error", format!("Visée en direct arrêtée : {m}"));
                        }
                    }
                }
                "wait-event-and-download 30ms"
            } else {
                "wait-event-and-download 400ms"
            };
            match self.gp(sh, wait, T_LONG) {
                Ok(_) => idle_errs = 0,
                Err(Fail::Lost(m)) => return Flow::Lost(m),
                Err(Fail::Msg(m)) => {
                    // Appareil sans événements (-6) : on patiente simplement.
                    if m != explain("Error (-6: 'Unsupported operation')") {
                        idle_errs += 1;
                        if idle_errs >= 5 {
                            return Flow::Lost(m);
                        }
                    }
                    std::thread::sleep(Duration::from_millis(300));
                }
            }
            if !self.live && last_batt.elapsed() > Duration::from_secs(60) {
                last_batt = Instant::now();
                if let Err(Fail::Lost(m)) = self.read_battery(sh) {
                    return Flow::Lost(m);
                }
                self.connected();
            }
        }
    }
}

// --- Windows : gphoto2 --capture-tethered (l'appareil déclenche, l'app range) ---

#[cfg(not(unix))]
impl Engine {
    fn connect_and_run(&mut self, rx: &mpsc::Receiver<Cmd>) -> Flow {
        let _clear = free_camera();
        let _ = fs::create_dir_all(&self.staging);
        let which = match detect_camera(&self.g, &self.slot) {
            Ok(w) => w,
            Err(m) => return Flow::Lost(m),
        };
        // Sans carte, un Nikon ou un Canon resterait bloqué : mêmes réglages que sur Mac, donnés avant de lancer l'attente.
        let ask = |what: &str| {
            let mut c = command(&self.g);
            c.args(&which).arg(what);
            output_timeout(c, &self.slot, Duration::from_secs(20)).unwrap_or_else(|e| format!("ERROR: {e}"))
        };
        let (summary, configs) = (ask("--summary"), ask("--list-config"));
        if self.stopped() {
            return Flow::Stop;
        }
        if let Err(m) = self.identify(&which, &summary, &configs) {
            return Flow::Lost(m);
        }
        let mut cmd = command(&self.g);
        cmd.args(&which);
        if self.no_card {
            if let Some(ct) = self.has("capturetarget") {
                cmd.arg("--set-config-index").arg(format!("{ct}=0"));
            }
            if let Some(rm) = self.has("recordingmedia") {
                cmd.arg("--set-config").arg(format!("{rm}=SDRAM"));
            }
        }
        cmd.arg("--capture-tethered")
            .arg("--filename")
            .arg(self.staging.join("%f.%C"))
            .arg("--force-overwrite")
            .current_dir(&self.staging)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        if self.keep {
            cmd.arg("--keep");
        }
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => return Flow::Lost(format!("gphoto2 : {e}")),
        };
        let last_err: Arc<Mutex<String>> = Arc::default();
        if let Some(err) = child.stderr.take() {
            let le = last_err.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(err).lines().map_while(Result::ok) {
                    let l = line.trim();
                    if !l.is_empty() {
                        *lock(&le) = l.to_string();
                    }
                }
            });
        }
        *lock(&self.slot) = Some(child);
        let t0 = Instant::now();
        let mut announced = false;
        loop {
            if self.stopped() {
                // --capture-tethered télécharge seul : on lui laisse le temps de vider l'appareil
                // (le dossier de réception ne bouge plus pendant ~1 s, DRAIN_MAX au plus) avant l'arrêt.
                let snap = |d: &Path| -> Vec<(String, u64)> {
                    let mut v: Vec<(String, u64)> = fs::read_dir(d)
                        .map(|rd| rd.flatten().map(|e| (e.file_name().to_string_lossy().into_owned(), e.metadata().map(|m| m.len()).unwrap_or(0))).collect())
                        .unwrap_or_default();
                    v.sort();
                    v
                };
                let end = Instant::now() + DRAIN_MAX;
                let (mut last, mut since) = (snap(&self.staging), Instant::now());
                while Instant::now() < end && since.elapsed() < Duration::from_millis(1200) {
                    if !matches!(lock(&self.slot).as_mut().map(|c| c.try_wait()), Some(Ok(None))) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(200));
                    let now = snap(&self.staging);
                    if now != last {
                        last = now;
                        since = Instant::now();
                    }
                }
                if since.elapsed() < Duration::from_millis(1200) {
                    let _ = self.app.emit("tether-error", LEFT_IN_CAMERA);
                }
                return Flow::Stop;
            }
            let alive = matches!(lock(&self.slot).as_mut().map(|c| c.try_wait()), Some(Ok(None)));
            if !alive {
                std::thread::sleep(Duration::from_millis(300));
                let msg = lock(&last_err).clone();
                return Flow::Lost(if msg.is_empty() { "L'appareil s'est déconnecté.".into() } else { explain(&msg) });
            }
            if !announced && t0.elapsed() > Duration::from_millis(1500) {
                announced = true;
                self.connected();
            }
            match next_cmd(rx) {
                Ok(Cmd { job: Job::Download(dest, only_new, pattern), reply, .. }) => {
                    kill_slot(&self.slot);
                    let _ = reply.send(self.download(&dest, only_new, pattern.as_deref()));
                    return if self.stopped() { Flow::Stop } else { Flow::Again };
                }
                Ok(Cmd { job: Job::Live(false), reply, .. }) => {
                    let _ = reply.send(Ok(Reply::Done));
                }
                Ok(c) => {
                    let _ = c.reply.send(Err(WIN_NO_REMOTE.into()));
                }
                Err(mpsc::TryRecvError::Disconnected) => return Flow::Stop,
                Err(mpsc::TryRecvError::Empty) => std::thread::sleep(Duration::from_millis(200)),
            }
        }
    }
}

/// Le scrutateur du dossier de réception : chaque fichier complet est rangé (Ingest),
/// sauf les images de visée.
/// `stop` : drapeau du scrutateur seul (levé par `Flush::run` une fois l'appareil vidé), pas celui
/// de la séance : les photos qui arrivent pendant le dernier vidage de l'appareil sont encore rangées.
fn watch_staging(ingest: Arc<Mutex<Ingest>>, app: AppHandle, staging: PathBuf, stop: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        let mut seen: HashMap<PathBuf, (u64, u32)> = HashMap::new();
        while !stop.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(150));
            let Ok(rd) = fs::read_dir(&staging) else { continue };
            let mut present = HashSet::new();
            for e in rd.flatten() {
                let p = e.path();
                if !is_media(&p) || is_preview(&p) {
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
                    lock(&ingest).take(&app, &p, true);
                    seen.remove(&p);
                }
            }
            seen.retain(|k, _| present.contains(k));
        }
    });
}

// ---------- démarrage / arrêt / commandes ----------

/// Arrête le shooting ET une récupération de carte faite hors séance
/// (bouton « Arrêter », fermeture de l'app).
pub fn stop() {
    kill_slot(&INFO_SLOT);
    let _g = lock(&START);
    stop_session();
    cancel_download();
}

/// Récupération hors séance : son gphoto2 et son drapeau d'arrêt.
static DL_RUN: Mutex<Option<(Slot, Arc<AtomicBool>)>> = Mutex::new(None);

fn cancel_download() {
    let r = lock(&DL_RUN).clone();
    if let Some((slot, stop)) = r {
        stop.store(true, Ordering::SeqCst);
        kill_slot(&slot);
        // Laisse le fil faire le ménage (dossier de réception caché).
        let end = Instant::now() + Duration::from_secs(3);
        while DOWNLOADING.load(Ordering::SeqCst) && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

/// Délai laissé au moteur pour vider l'appareil (photos en mémoire tampon ou en cours de transfert)
/// avant d'arrêter gphoto2 de force, compté depuis la dernière photo rangée.
const DRAIN_WAIT: Duration = Duration::from_secs(12);
/// Même si des photos arrivent encore, l'arrêt finit (la fermeture de l'application l'attend).
const DRAIN_MAX: Duration = Duration::from_secs(300);
const LEFT_IN_CAMERA: &str = "Des photos sont peut-être restées dans l'appareil : vérifiez s'il en manque avant de l'éteindre.";

fn stop_session() {
    let r = lock(&RUN).take();
    if let Some(r) = r {
        r.stop.store(true, Ordering::SeqCst);
        if let Some(e) = r.engine {
            drop(e.tx);
            // Le moteur voit l'arrêt, récupère ce qui reste dans l'appareil puis ferme gphoto2. Il
            // n'est tué que si plus rien n'arrive et qu'il ne rend pas la main (déclenchement long,
            // appareil figé).
            let received = || r.flush.as_ref().map_or(0, |f| lock(&f.ingest).count);
            let mut n = received();
            while let Err(mpsc::RecvTimeoutError::Timeout) = e.done.recv_timeout(DRAIN_WAIT) {
                let now = received();
                if now > n {
                    n = now;
                    continue;
                }
                kill_slot(&e.slot);
                let _ = e.done.recv_timeout(Duration::from_secs(5));
                break;
            }
            kill_slot(&e.slot);
        }
        if let Some(f) = r.flush {
            f.run();
        }
        // Le dossier surveillé (et son disque réservé) n'est lâché qu'une fois les dernières photos rangées.
        if let Some(d) = r.folder_done {
            let _ = d.recv_timeout(DRAIN_MAX);
        }
    }
}

// ---------- dossier surveillé ----------

/// Arrêt demandé : temps laissé aux dernières photos, repoussé tant que l'une d'elles s'écrit encore.
const FOLDER_WAIT: Duration = Duration::from_secs(15);
/// Copie échouée (fichier verrouillé, disque débranché) : nouvel essai après ce délai.
const RETRY: Duration = Duration::from_secs(5);

/// Fichier attendu : dernière taille vue, et depuis quand.
type Pending = HashMap<PathBuf, (u64, Instant)>;

/// Retire de `p` les fichiers complets (taille stable). Le booléen : un fichier s'écrit encore.
fn settled(p: &mut Pending) -> (Vec<PathBuf>, bool) {
    let (mut ready, mut moving) = (Vec::new(), false);
    p.retain(|path, (size, since)| {
        let Ok(md) = fs::metadata(path) else { return false };
        let now = md.len();
        if now != *size {
            *size = now;
            *since = Instant::now();
            moving = true;
            return true;
        }
        if now > 0 && since.elapsed() >= Duration::from_millis(400) {
            ready.push(path.clone());
            return false;
        }
        true
    });
    (ready, moving)
}

/// Photo du dossier surveillé déjà vue : là avant la séance, ou rangée pendant.
struct Known {
    size: u64,
    mtime: u64,
    at: Instant,
    /// Heure de prise de vue, lue au rangement seulement.
    shot: Option<String>,
}

impl Known {
    fn of(path: &Path, md: &fs::Metadata, read: bool) -> Known {
        Known { size: md.len(), mtime: scan::ms(md.modified()), at: Instant::now(), shot: if read { crate::preview::capture_time(path) } else { None } }
    }

    /// Le fichier a changé : est-ce une photo à ranger (la première copie était incomplète, ou une autre
    /// photo a pris ce nom), ou la même, étiquetée ou retouchée par un logiciel ?
    fn new_photo(&self, path: &Path, md: &fs::Metadata) -> bool {
        if (md.len(), scan::ms(md.modified())) == (self.size, self.mtime) {
            return false;
        }
        let ext = path.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        // Une vidéo peut mettre longtemps à s'écrire.
        let unfinished = md.len() > self.size && (scan::kind_of(&ext) == Some("video") || self.at.elapsed() < PAIR_TTL);
        unfinished || (self.shot.is_some() && crate::preview::capture_time(path).is_some_and(|t| Some(t) != self.shot))
    }
}

/// Le même chemin, que le système l'annonce en entier ou par un raccourci.
fn real(p: &Path) -> PathBuf {
    match (p.parent().and_then(|d| d.canonicalize().ok()), p.file_name()) {
        (Some(d), Some(n)) => d.join(n),
        _ => p.to_path_buf(),
    }
}

/// Les photos déjà dans le dossier surveillé : celles d'avant la séance ne sont pas à ranger.
fn known_in(dir: &Path, out: &mut HashMap<PathBuf, Known>) {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = e.path();
        match e.file_type() {
            Ok(t) if t.is_dir() => known_in(&p, out),
            Ok(t) if t.is_file() && is_media(&p) => {
                if let Ok(md) = fs::metadata(&p) {
                    let k = Known::of(&p, &md, false);
                    out.insert(p, k);
                }
            }
            _ => {}
        }
    }
}

/// Range chaque photo complète du dossier surveillé. À l'arrêt, attend celles qui s'écrivent encore.
/// `take` : range une photo, faux si elle est à réessayer.
fn follow_folder(mut take: impl FnMut(&Path) -> bool, warn: impl Fn(String), pending: Arc<Mutex<Pending>>, mut done: HashMap<PathBuf, Known>, stop: Arc<AtomicBool>) {
    // Arrêt demandé : (depuis quand, limite).
    let mut halt: Option<(Instant, Instant)> = None;
    loop {
        if halt.is_none() && stop.load(Ordering::SeqCst) {
            halt = Some((Instant::now(), Instant::now() + FOLDER_WAIT));
        }
        if let Some((since, end)) = halt {
            let left: Vec<String> = lock(&pending).keys().filter_map(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned()).collect();
            // Une demi-seconde au moins : le système annonce les fichiers avec un peu de retard.
            if left.is_empty() && since.elapsed() >= Duration::from_millis(500) {
                return;
            }
            if Instant::now() >= end || since.elapsed() >= DRAIN_MAX {
                warn(not_filed(left));
                return;
            }
        }
        std::thread::sleep(Duration::from_millis(250));
        let (ready, mut busy) = settled(&mut lock(&pending));
        for path in ready {
            let Ok(md) = fs::metadata(&path) else { continue };
            // Le logiciel de la marque peut toucher le fichier plusieurs fois.
            let id = real(&path);
            if done.get(&id).is_some_and(|k| !k.new_photo(&path, &md)) {
                continue;
            }
            if take(&path) {
                done.insert(id, Known::of(&path, &md, true));
                busy = true;
            } else {
                lock(&pending).entry(path).or_insert((md.len(), Instant::now() + RETRY));
            }
        }
        if let Some((_, end)) = halt.as_mut().filter(|_| busy) {
            *end = Instant::now() + FOLDER_WAIT;
        }
    }
}

fn not_filed(mut names: Vec<String>) -> String {
    names.sort();
    let more = if names.len() > 5 { "…" } else { "" };
    format!("Pas rangé dans le projet ({}) : {}{more}. Tout est encore dans le dossier surveillé.", names.len(), names[..names.len().min(5)].join(", "))
}

pub fn running() -> bool {
    RUN.lock().map(|r| r.is_some()).unwrap_or(false)
}

fn call(job: Job, wait: Duration) -> Result<Reply, String> {
    let tx = lock(&RUN).as_ref().and_then(|r| r.engine.as_ref().map(|e| e.tx.clone())).ok_or(NOT_RUNNING)?;
    let (rt, rr) = mpsc::channel();
    tx.send(Cmd { job, reply: rt, deadline: Instant::now() + wait }).map_err(|_| NOT_RUNNING.to_string())?;
    match rr.recv_timeout(wait) {
        Ok(r) => r,
        Err(mpsc::RecvTimeoutError::Timeout) => Err("L'appareil ne répond pas. Vérifiez le câble.".into()),
        Err(mpsc::RecvTimeoutError::Disconnected) => Err("Le shooting s'est arrêté.".into()),
    }
}

/// Déclenche : la photo arrive comme les autres (événement tether-shot).
pub fn trigger() -> Result<(), String> {
    call(Job::Trigger, Duration::from_secs(75)).map(|_| ())
}

/// Visée en direct (événements tether-preview).
pub fn live(on: bool) -> Result<(), String> {
    call(Job::Live(on), Duration::from_secs(20)).map(|_| ())
}

pub fn settings() -> Result<Vec<CamSetting>, String> {
    match call(Job::Settings, Duration::from_secs(60))? {
        Reply::Settings(v) => Ok(v),
        _ => Ok(Vec::new()),
    }
}

pub fn set(key: String, value: String) -> Result<(), String> {
    call(Job::Set(key, value), Duration::from_secs(20)).map(|_| ())
}

pub fn focus(step: i32) -> Result<(), String> {
    call(Job::Focus(step), Duration::from_secs(30)).map(|_| ())
}

/// Récupère les photos/vidéos de la carte de l'appareil branché vers `dest`.
/// Pendant un shooting, c'est le moteur qui s'en charge (pause puis reprise).
pub fn download(app: AppHandle, dest: String, only_new: bool, pattern: Option<String>) -> Result<u32, String> {
    let in_session = lock(&RUN).as_ref().is_some_and(|r| r.engine.is_some());
    if in_session {
        return match call(Job::Download(dest, only_new, pattern), Duration::from_secs(12 * 3600))? {
            Reply::Count(n) => Ok(n),
            _ => Ok(0),
        };
    }
    let g = gphoto_path().ok_or("gphoto2 n'est pas installé sur cet ordinateur")?;
    let slot: Slot = Arc::default();
    let halt = Arc::new(AtomicBool::new(false));
    {
        // Pas de shooting qui démarre entre la vérification et la réservation.
        let _g = lock(&START);
        if lock(&RUN).as_ref().is_some_and(|r| r.engine.is_some()) {
            drop(_g);
            return download(app, dest, only_new, pattern);
        }
        if DOWNLOADING.swap(true, Ordering::SeqCst) {
            return Err("Une récupération est déjà en cours.".into());
        }
        *lock(&DL_RUN) = Some((slot.clone(), halt.clone()));
    }
    let r = run_download(&g, &[], Path::new(&dest), only_new, pattern.as_deref(), &slot, &|| halt.load(Ordering::SeqCst), &mut |done, total, name| {
        let _ = app.emit("tether-download", DownloadProgress { done, total, name: name.to_string() });
    });
    kill_slot(&slot);
    *lock(&DL_RUN) = None;
    DOWNLOADING.store(false, Ordering::SeqCst);
    r
}

pub fn start(app: AppHandle, req: TetherReq) -> Result<(), String> {
    let _g = lock(&START);
    if DOWNLOADING.load(Ordering::SeqCst) {
        return Err("Une récupération des photos de l'appareil est en cours : attendez qu'elle se termine (ou arrêtez-la) avant de lancer le shooting.".into());
    }
    stop_session();
    // Tant que le shooting tourne, ses disques ne peuvent pas être rangés.
    let in_use = crate::diskorg::use_guard(&[req.dest.as_str(), req.backup.as_deref().unwrap_or("")])?;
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
            let pending: Arc<Mutex<Pending>> = Arc::default();
            let p2 = pending.clone();
            let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
                if let Ok(ev) = res {
                    // Une étiquette ou un autre attribut n'est pas une nouvelle photo.
                    let attr = matches!(ev.kind, notify::EventKind::Modify(notify::event::ModifyKind::Metadata(_)));
                    if !attr && matches!(ev.kind, notify::EventKind::Create(_) | notify::EventKind::Modify(_)) {
                        let mut p = p2.lock().unwrap_or_else(|e| e.into_inner());
                        for path in ev.paths.into_iter().filter(|x| is_media(x)) {
                            p.insert(path, (u64::MAX, Instant::now()));
                        }
                    }
                }
            })
            .map_err(|e| e.to_string())?;
            let mut known = HashMap::new();
            known_in(&w, &mut known);
            watcher.watch(&watch, RecursiveMode::Recursive).map_err(|e| e.to_string())?;
            let (stop2, ing, app2) = (stop_flag.clone(), ingest.clone(), app.clone());
            let (done_tx, done_rx) = mpsc::channel::<()>();
            std::thread::spawn(move || {
                let _done = done_tx;
                let warn = |m: String| {
                    let _ = app2.emit("tether-error", m);
                };
                follow_folder(|p| lock(&ing).take(&app2, p, false), warn, pending, known, stop2);
            });
            *lock(&RUN) = Some(Running { stop: stop_flag, engine: None, _watcher: Some(watcher), flush: None, folder_done: Some(done_rx), _in_use: in_use });
        }
        "camera" => {
            let g = gphoto_path().ok_or("gphoto2 n'est pas installé sur cet ordinateur")?;
            let staging = dest.join(STAGING);
            fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                let _ = Command::new("attrib").arg("+h").arg(&staging).creation_flags(0x0800_0000).status();
            }
            // Restes d'une séance précédente : aperçus de visée périmés.
            if let Ok(rd) = fs::read_dir(&staging) {
                for e in rd.flatten().filter(|e| is_preview(&e.path())) {
                    let _ = fs::remove_file(e.path());
                }
            }
            // On ne se fie pas aux messages de gphoto2 : on regarde directement le dossier de réception.
            let watch_stop = Arc::new(AtomicBool::new(false));
            watch_staging(ingest.clone(), app.clone(), staging.clone(), watch_stop.clone());
            let flush = Flush { ingest: ingest.clone(), app: app.clone(), staging: staging.clone(), watch_stop };
            let slot: Slot = Arc::default();
            let (tx, rx) = mpsc::channel();
            let (done_tx, done_rx) = mpsc::channel::<()>();
            let engine = Engine {
                app,
                g,
                staging,
                keep: req.keep_on_card,
                stop: stop_flag.clone(),
                slot: slot.clone(),
                live: false,
                dark: 0,
                sim: None,
                sim_try: None,
                camera: None,
                brand: String::new(),
                battery: None,
                configs: Vec::new(),
                no_card: false,
                last_status: None,
                ingest,
            };
            std::thread::spawn(move || {
                let _done = done_tx;
                engine.main(rx);
            });
            *lock(&RUN) = Some(Running {
                stop: stop_flag,
                engine: Some(EngineHandle { tx, slot, done: done_rx }),
                _watcher: None,
                flush: Some(flush),
                folder_done: None,
                _in_use: in_use,
            });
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

    #[test]
    fn failed_copy_gives_its_number_back() {
        let base = std::env::temp_dir().join("planche_tether_rendu");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let req = TetherReq { mode: "folder".into(), watch: None, dest: base.to_string_lossy().into_owned(), backup: None, pattern: Some("{projet}_{n}".into()), project: "Awa".into(), keep_on_card: true };
        let mut ing = Ingest::new(&req);
        let name = |ing: &mut Ingest, p: &str| ing.target_for(Path::new(p)).file_name().unwrap().to_string_lossy().into_owned();
        let n = ing.n;
        assert_eq!(name(&mut ing, "/w/DSC_1.NEF"), "Awa_001.NEF");
        ing.give_back(Path::new("/w/DSC_1.NEF"), n);
        assert_eq!(name(&mut ing, "/w/DSC_2.NEF"), "Awa_001.NEF");
        // Le JPEG échoue : le RAW, déjà rangé, garde son numéro.
        let n = ing.n;
        assert_eq!(name(&mut ing, "/w/DSC_2.JPG"), "Awa_001.JPG");
        ing.give_back(Path::new("/w/DSC_2.JPG"), n);
        assert_eq!(name(&mut ing, "/w/DSC_2.JPG"), "Awa_001.JPG");
        assert_eq!(name(&mut ing, "/w/DSC_1.NEF"), "Awa_002.NEF");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn known_photos_are_not_new_shots() {
        let d = std::env::temp_dir().join("planche_tether_connu");
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("hier")).unwrap();
        let (a, v) = (d.join("hier/DSC_1.NEF"), d.join("C0001.MP4"));
        fs::write(&a, b"photo").unwrap();
        fs::write(&v, b"debut").unwrap();
        let mut known = HashMap::new();
        known_in(&d.canonicalize().unwrap(), &mut known);
        assert_eq!(known.len(), 2);
        let md = |p: &Path| fs::metadata(p).unwrap();
        // Étiquette : ni la taille ni la date ne changent.
        assert!(!known[&real(&a)].new_photo(&a, &md(&a)));
        // Retouchée par un logiciel longtemps après.
        fs::write(&a, b"photo et ses reglages").unwrap();
        fs::write(&v, b"debut, suite et fin").unwrap();
        let old = |k: &Path| Known { at: Instant::now() - Duration::from_secs(120), shot: Some("2026:12:24 10:00:00".into()), ..known[&real(k)] };
        assert!(!old(&a).new_photo(&a, &md(&a)));
        // Première copie incomplète, ou longue vidéo : à reprendre.
        assert!(known[&real(&a)].new_photo(&a, &md(&a)));
        assert!(old(&v).new_photo(&v, &md(&v)));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn stopping_waits_for_the_last_photo() {
        let d = std::env::temp_dir().join("planche_tether_arret");
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        let p = d.join("DSC_9.NEF");
        fs::write(&p, b"deb").unwrap();
        let pending: Arc<Mutex<Pending>> = Arc::default();
        lock(&pending).insert(p.clone(), (u64::MAX, Instant::now()));
        // « Arrêter » pendant que la photo s'écrit encore ; la première copie échoue.
        let writer = std::thread::spawn({
            let p = p.clone();
            move || {
                std::thread::sleep(Duration::from_millis(300));
                fs::write(&p, b"debut et fin").unwrap();
            }
        });
        let mut tries = Vec::new();
        follow_folder(|x| { tries.push(fs::read(x).unwrap()); tries.len() > 1 }, |m| panic!("{m}"), pending.clone(), HashMap::new(), Arc::new(AtomicBool::new(true)));
        writer.join().unwrap();
        assert_eq!(tries, vec![b"debut et fin".to_vec(); 2]);
        assert!(lock(&pending).is_empty());
        assert_eq!(not_filed(vec!["b.NEF".into(), "a.NEF".into()]), "Pas rangé dans le projet (2) : a.NEF, b.NEF. Tout est encore dans le dossier surveillé.");
        let _ = fs::remove_dir_all(&d);
    }

    const NIKON_SUMMARY: &str = "Camera summary:\nManufacturer: Nikon Corporation\nModel: Z 6_2\n  Version: V1.60\n  Serial Number: 000006012345\nVendor Extension ID: 0xa (1.0)\n\nCapture Formats: JPEG\nDisplay Formats: Association/Directory, Defined Type, JPEG, DSC, Apple Quicktime, MS AVI\n";
    const SONY_SUMMARY: &str = "Camera summary:\nManufacturer: Sony Corporation\nModel: ILCE-1M2\n  Version: 1.00\n  Serial Number: 00000000000000003282933003539839\nVendor Extension ID: 0x11 (1.0)\n";
    const CANON_SUMMARY: &str = "Camera summary:\nManufacturer: Canon.Inc\nModel: Canon EOS R6m2\n  Version: 3-1.4.0\n  Serial Number: 0b5d8f2c3c8b4a0a\n";

    const NIKON_LIST: &str = "/main/actions/autofocusdrive\n/main/actions/viewfinder\n/main/settings/capturetarget\n/main/status/batterylevel\n/main/imgsettings/imagequality\n/main/imgsettings/iso\n/main/imgsettings/whitebalance\n/main/capturesettings/f-number\n/main/capturesettings/focusmode\n/main/capturesettings/shutterspeed\n/main/capturesettings/shutterspeed2\n/main/capturesettings/exposurecompensation\n/main/capturesettings/capturemode\n";
    const SONY_LIST: &str = "/main/actions/autofocus\n/main/actions/capture\n/main/status/batterylevel\n/main/imgsettings/imagequality\n/main/imgsettings/iso\n/main/imgsettings/whitebalance\n/main/capturesettings/f-number\n/main/capturesettings/focusmode\n/main/capturesettings/shutterspeed\n/main/capturesettings/exposurecompensation\n/main/capturesettings/capturemode\n";
    const CANON_LIST: &str = "/main/actions/viewfinder\n/main/settings/capturetarget\n/main/status/batterylevel\n/main/imgsettings/imageformat\n/main/imgsettings/iso\n/main/imgsettings/whitebalance\n/main/capturesettings/aperture\n/main/capturesettings/shutterspeed\n/main/capturesettings/exposurecompensation\n/main/capturesettings/drivemode\n/main/capturesettings/focusmode\n";

    #[test]
    fn prompt_detection() {
        assert_eq!(prompt_at("Local directory now '/tmp'.\r\ngphoto2: {/tmp} /> "), Some(29));
        assert_eq!(prompt_at("drivers... 95%\r      \rgphoto2: {/Users/a/b} /store_00010001/DCIM> "), Some(22));
        assert_eq!(prompt_at("gphoto2: {/tmp} /> "), Some(0));
        assert_eq!(prompt_at("Waiting for 400 milliseconds for events from camera."), None);
        assert_eq!(prompt_at("Choice: 3 >> "), None);
        let out = clean_output("Getting file... |-----| 100.0%   \r          \rSaving file as /tmp/a.NEF\r\n");
        assert_eq!(out, "Saving file as /tmp/a.NEF");
        assert_eq!(saved_files(&out), vec![PathBuf::from("/tmp/a.NEF")]);
    }

    #[test]
    fn summaries_and_brand_names() {
        let (m, md) = parse_summary(NIKON_SUMMARY);
        assert_eq!(camera_label(m.as_deref(), md.as_deref()).as_deref(), Some("Nikon Z 6_2"));
        let (m, md) = parse_summary(SONY_SUMMARY);
        assert_eq!(camera_label(m.as_deref(), md.as_deref()).as_deref(), Some("Sony ILCE-1M2"));
        let (m, md) = parse_summary(CANON_SUMMARY);
        assert_eq!(camera_label(m.as_deref(), md.as_deref()).as_deref(), Some("Canon EOS R6m2"));
        assert_eq!(camera_label(Some("FUJIFILM"), Some("X-T5")).as_deref(), Some("Fujifilm X-T5"));
    }

    #[test]
    fn camera_without_card() {
        let store = |cap: &str, free: &str| format!("{NIKON_SUMMARY}\nStorage Devices Summary:\nstore_00010001:\n\tStorageDescription: None\n\tStorage Type: Removable RAM (memory card)\n\tMaximum Capability: {cap}\n\tFree Space (Bytes): {free}\n\tFree Space (Images): 12\n\nDevice Property Summary:\n");
        assert!(card_present(&store("31914983424 (30436 MB)", "1600000000 (1525 MB)")));
        assert!(!card_present(&store("0 (0 MB)", "0 (0 MB)")) && !card_present(&store("31914983424 (30436 MB)", "0 (0 MB)")));
        // Deux fentes, la seconde seule a une carte.
        assert!(card_present(&(store("0 (0 MB)", "0 (0 MB)") + "store_00020001:\n\tMaximum Capability: 64 (0 MB)\n\tFree Space (Bytes): 60 (0 MB)\n")));
        // Relevé sur un vrai Nikon Z6 III sans carte : rubrique présente mais vide.
        assert!(!card_present("Camera summary:\nManufacturer: Nikon Corporation\nModel: Z6_3\n\nStorage Devices Summary:\n\nDevice Property Summary:\nBattery Level(0x5001):(read only) 60% (60)\n"));
        // Fiche refusée ou muette : la carte ne doit jamais bloquer la prise de vue.
        assert!(!card_present(NIKON_SUMMARY) && !card_present("*** Error ***\nPTP Store Not Available\n*** Error (-1: 'Unspecified error') ***"));
        assert_eq!(explain("PTP Store Not Available"), NO_CARD);
        assert_eq!(explain("Canon EOS Capture failed to release: Perhaps no more memory on card?"), CARD_FULL);
    }

    #[test]
    fn camera_stuck_in_file_transfer() {
        // Relevés sur le même Nikon : bloqué, puis en état de marche.
        assert!(cannot_shoot("Device Capabilities:\n\tFile Download, No File Deletion, No File Upload\n\tNo Image Capture, No Open Capture, No vendor specific capture\n"));
        assert!(!cannot_shoot("Device Capabilities:\n\tFile Download, File Deletion, No File Upload\n\tGeneric Image Capture, No Open Capture, Nikon Capture 1, Nikon Capture 2, Nikon Capture 3\n"));
    }

    #[test]
    fn camera_before_phone() {
        let l = |v: &[&str]| pick_camera(v.iter().map(|m| (m.to_string(), "usb:001,002".into())).collect()).map(|c| c.0);
        assert_eq!(l(&["Apple iPhone (PTP mode)", "Nikon Z6_3"]).as_deref(), Some("Nikon Z6_3"));
        assert_eq!(l(&["USB PTP Class Camera", "Canon EOS R5 C"]).as_deref(), Some("Canon EOS R5 C"));
        assert_eq!(l(&["USB PTP Class Camera"]).as_deref(), Some("USB PTP Class Camera"));
        assert_eq!(l(&["Apple iPhone (PTP mode)"]), None);
        assert_eq!(usb_brand("  |   \"idProduct\" = 1107\n  |   \"idVendor\" = 1200\n"), Some("Nikon"));
        assert_eq!(usb_brand("  |   \"idVendor\" = 12001\n"), None);
    }

    #[test]
    fn settings_names_by_brand() {
        let nikon = parse_list_config(NIKON_LIST);
        assert_eq!(nikon.len(), 13);
        let b = "Nikon Corporation Z 6_2";
        assert_eq!(pick_setting("shutter", b, &nikon).as_deref(), Some("/main/capturesettings/shutterspeed2"));
        assert_eq!(pick_setting("aperture", b, &nikon).as_deref(), Some("/main/capturesettings/f-number"));
        assert_eq!(pick_setting("quality", b, &nikon).as_deref(), Some("/main/imgsettings/imagequality"));
        assert_eq!(pick_setting("drive", b, &nikon).as_deref(), Some("/main/capturesettings/capturemode"));
        let sony = parse_list_config(SONY_LIST);
        let b = "Sony Corporation ILCE-1M2";
        assert_eq!(pick_setting("shutter", b, &sony).as_deref(), Some("/main/capturesettings/shutterspeed"));
        assert_eq!(pick_setting("aperture", b, &sony).as_deref(), Some("/main/capturesettings/f-number"));
        assert!(!sony.iter().any(|c| c.ends_with("/capturetarget")));
        let canon = parse_list_config(CANON_LIST);
        let b = "Canon.Inc Canon EOS R6m2";
        assert_eq!(pick_setting("aperture", b, &canon).as_deref(), Some("/main/capturesettings/aperture"));
        assert_eq!(pick_setting("quality", b, &canon).as_deref(), Some("/main/imgsettings/imageformat"));
        assert_eq!(pick_setting("drive", b, &canon).as_deref(), Some("/main/capturesettings/drivemode"));
        assert_eq!(pick_setting("wb", b, &canon).as_deref(), Some("/main/imgsettings/whitebalance"));
        // Réglage absent : rien.
        assert_eq!(pick_setting("focus", b, &[]), None);
        assert_eq!(SETTING_KEYS.iter().filter(|(k, _)| pick_setting(k, b, &canon).is_some()).count(), 8);
    }

    #[test]
    fn get_config_parsing() {
        let nikon_iso = "Label: ISO Speed\nReadonly: 0\nType: RADIO\nCurrent: 400\nChoice: 0 100\nChoice: 1 125\nChoice: 2 160\nChoice: 3 200\nChoice: 4 400\nChoice: 5 Hi 1.0\nEND\n";
        let c = parse_get_config(nikon_iso).unwrap();
        assert_eq!((c.label.as_str(), c.readonly, c.kind.as_str(), c.current.as_str()), ("ISO Speed", false, "RADIO", "400"));
        assert_eq!(c.choices.len(), 6);
        assert_eq!(c.choices[5], (5, "Hi 1.0".to_string()));
        let sony_shutter = "Label: Shutter Speed\nReadonly: 0\nType: RADIO\nCurrent: 1/250\nChoice: 0 30\nChoice: 1 25\nChoice: 2 1/250\nChoice: 3 1/8000\nChoice: 4 Bulb\nEND\n";
        let c = parse_get_config(sony_shutter).unwrap();
        assert_eq!(c.current, "1/250");
        assert_eq!(c.choices.iter().find(|(_, v)| v == "1/8000").map(|x| x.0), Some(3));
        let canon_ap = "Label: Aperture\nReadonly: 1\nType: RADIO\nCurrent: 2.8\nChoice: 0 2.8\nChoice: 1 3.2\nEND\n";
        assert!(parse_get_config(canon_ap).unwrap().readonly);
        let range = "Label: Exposure Compensation\nReadonly: 0\nType: RANGE\nCurrent: -0.333\nBottom: -5\nTop: 5\nStep: 0.333333\nEND\n";
        let c = parse_get_config(range).unwrap();
        assert_eq!(c.current, "-0.3");
        assert_eq!(c.choices.first().map(|x| x.1.as_str()), Some("-5"));
        assert_eq!(c.choices.last().map(|x| x.1.as_str()), Some("5"));
        assert!(c.choices.iter().any(|x| x.1 == "0"));
        let batt = "Label: Battery Level\nReadonly: 1\nType: TEXT\nCurrent: 85%\nEND\n";
        assert_eq!(parse_get_config(batt).unwrap().current, "85%");
        assert_eq!(parse_get_config("*** Error (-2: 'Bad parameters') ***"), None);
    }

    #[test]
    fn who_holds_the_camera() {
        // Vraie forme de la réponse du Mac : Chrome liste tous les appareils, Capture One ouvre l'interface.
        let io = |vendor: u32, who: &str| format!("+-o Canon Digital Camera@20140000  <class IOUSBHostDevice, id 0x1, registered>\n  |   \"idVendor\" = {vendor}\n  +-o IOUSBHostInterface@0  <class IOUSBHostInterface, id 0x2, registered>\n  | |   \"idVendor\" = {vendor}\n  | +-o {who}@20140000  <class AppleUSBHostFrameworkInterfaceClient, id 0x3>\n  |       \"IOUserClientCreator\" = \"pid 69446, {who}\"\n  +-o Google Chrome  <class AppleUSBHostDeviceUserClient, id 0x4>\n        \"IOUserClientCreator\" = \"pid 460, Google Chrome\"\n");
        assert_eq!(usb_holder(&io(1193, "Capture One")), Some(69446));
        assert_eq!(usb_holder(&io(1193, "ptpcamerad")), None);
        assert_eq!(usb_holder(&io(1086, "usbaudiod")), None, "un écran n'est pas un appareil photo");
        let ps = "  460 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome\n69446 /Applications/Capture One.app/Contents/MacOS/Capture One\n69447 /Applications/Capture One.app/Contents/Frameworks/A.framework/Versions/A/CODiagnosticsService\n  1246 /Applications/Utilities/Adobe Sync/CoreSync/Core Sync.app/Contents/MacOS/Core Sync\n";
        let c1 = Some((69446, "/Applications/Capture One.app".to_string()));
        assert_eq!(app_of(ps, Some(69447)), c1, "une aide de Capture One mène à Capture One");
        assert_eq!(app_of(ps, None), c1);
        assert_eq!(app_of("  460 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome", None), None);
        assert_eq!(app_name("/Applications/Adobe Lightroom Classic/Adobe Lightroom Classic.app"), "Adobe Lightroom Classic");
    }

    #[test]
    fn focus_steps_by_brand() {
        let canon = parse_get_config("Label: Drive Canon DSLR Manual focus\nReadonly: 0\nType: RADIO\nCurrent: None\nChoice: 0 Near 1\nChoice: 1 Near 2\nChoice: 2 Near 3\nChoice: 3 None\nChoice: 4 Far 1\nChoice: 5 Far 2\nChoice: 6 Far 3").unwrap();
        assert_eq!((focus_step(&canon, -1), focus_step(&canon, 2)), (Some("-index=0".into()), Some("-index=5".into())));
        let nikon = parse_get_config("Label: Drive Nikon DSLR Manual focus\nReadonly: 0\nType: RANGE\nCurrent: 0\nBottom: -32767\nTop: 32767\nStep: 1").unwrap();
        assert_eq!((focus_step(&nikon, -1), focus_step(&nikon, 2)), (Some("-value=-60".into()), Some("-value=400".into())));
        let sony = parse_get_config("Label: Manual Focus\nReadonly: 0\nType: RANGE\nCurrent: 0\nBottom: -7\nTop: 7\nStep: 1").unwrap();
        assert_eq!(focus_step(&sony, 1), Some("-value=1".into()));
    }

    #[test]
    fn errors_in_french() {
        let busy = "*** Error ***\nPTP Device Busy\n*** Error (-110: 'I/O in progress') ***";
        assert_eq!(gp_code(busy), Some(-110));
        assert!(explain(&gp_error(busy).unwrap()).contains("occupé"));
        let af = "New file is in location /capt0000.jpg on the camera\n*** Error ***\nOut of Focus\n*** Error (-1: 'Unspecified error') ***";
        assert_eq!(explain(&gp_error(af).unwrap()), "Mise au point impossible : l'appareil n'a pas trouvé le point.");
        let io = "*** Error (-7: 'I/O problem') ***";
        assert!(is_lost(io) && explain(io).contains("liaison"));
        let gone = "*** Error (-52: 'Could not find the requested device on the USB port') ***";
        assert!(is_lost(gone) && explain(gone).contains("PC Remote"));
        assert!(!is_lost("*** Error (-70: 'Hal error') ***"));
        assert!(explain("PTP Store Full").contains("pleine"));
        assert!(explain("PTP Store Not Available").contains("Pas de carte"));
        assert_eq!(gp_error("Waiting for 400 milliseconds for events from camera. Press Ctrl-C to abort."), None);
    }

    #[test]
    fn dark_live_view_is_recognised() {
        let jpeg = |v: u8, spot: u8| {
            let im = image::GrayImage::from_fn(100, 60, |x, _| image::Luma([if x < 10 { spot } else { v }]));
            let mut b = std::io::Cursor::new(Vec::new());
            im.write_to(&mut b, image::ImageFormat::Jpeg).unwrap();
            b.into_inner()
        };
        // Visée au flash : tout est presque noir. Portrait sur fond noir : une partie claire suffit.
        assert!(highlights(&jpeg(4, 20)).unwrap() < DARK);
        assert!(highlights(&jpeg(4, 170)).unwrap() > 150);
        assert_eq!(highlights(b"rien"), None);
        let c = |cur: &str| other_choice(&parse_get_config(&format!("Label: Live View Setting Effect\nReadonly: 0\nType: RADIO\nCurrent: {cur}\nChoice: 0 On\nChoice: 1 Off\nEND\n")).unwrap());
        assert_eq!((c("On").as_deref(), c("Off").as_deref()), (Some("Off"), Some("On")));
    }

    #[test]
    fn previews_are_never_filed() {
        assert!(is_preview(Path::new("/x/.planche-tether/capture_preview.jpg")));
        assert!(is_preview(Path::new("/x/preview.jpg")));
        assert!(!is_preview(Path::new("/x/DSC_0001.NEF")) && !is_preview(Path::new("/x/_DSC0001.ARW")));
    }

    #[test]
    fn card_listing_and_ranges() {
        let out = "There are 3 files in folder '/store_00010001/DCIM/100NZ6_2'.\n#1     DSC_0001.NEF               rd 24567 KB image/x-nikon-nef 1734567890\n#2     DSC_0001.JPG               rd  8123 KB 6048x4024 image/jpeg 1734567890\n#3     DSC_0002.MOV               rd 512000 KB video/quicktime 1734567999\nThere is no file in folder '/store_00010001/DCIM'.\nThere is 1 file in folder '/store_00020001/DCIM/100MSDCF'.\n#4     DSC00012.ARW               rd 50123 KB image/x-sony-arw 1734568000\n";
        let v = parse_list_files(out);
        assert_eq!(v.len(), 4);
        assert_eq!(v[1], CardFile { idx: 2, folder: "/store_00010001/DCIM/100NZ6_2".into(), name: "DSC_0001.JPG".into(), kb: 8123, mtime: Some(1734567890) });
        assert_eq!(v[3].folder, "/store_00020001/DCIM/100MSDCF");
        assert_eq!(to_ranges(&[1, 2, 3, 7, 9, 10]), vec!["1-3", "7", "9-10"]);
        // Même nom, même taille, mais pas la même date : pas « déjà là ».
        assert!(same_time(1734567890, 1734567890 + 3600) && same_time(1734567890, 1734567891));
        assert!(!same_time(1734567890, 1734567890 + 600));
        assert_eq!(parse_auto_detect("Model                          Port\n----------------------------------------------------------\nSony Alpha-A1 II               usb:020,011\n"), vec![("Sony Alpha-A1 II".to_string(), "usb:020,011".to_string())]);
        assert!(parse_auto_detect("Model    Port\n------\n").is_empty());
        assert_eq!(to_ranges(&[]), Vec::<String>::new());
    }

    #[test]
    fn renamed_shots_are_not_downloaded_twice() {
        let dest = std::env::temp_dir().join(format!("planche_tether_recues_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dest);
        fs::create_dir_all(&dest).unwrap();
        // Reçue en séance sous le nom du motif : Awa_001.NEF (2 500 octets).
        let src = dest.join("DSC_0100.NEF");
        fs::write(&src, vec![0u8; 2500]).unwrap();
        let md = fs::metadata(&src).unwrap();
        let secs = md.modified().unwrap().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
        fs::rename(&src, dest.join("Awa_001.NEF")).unwrap();
        record_received(&dest, "DSC_0100.NEF", &md, &dest.join("Awa_001.NEF"));
        let rec = read_received(&dest);
        assert_eq!(rec, vec![("dsc_0100.nef".to_string(), 2500, secs)]);
        let card = |name: &str, kb: u64, mtime: Option<u64>| CardFile { idx: 1, folder: "/DCIM".into(), name: name.into(), kb, mtime };
        assert!(already_there(&dest, &card("DSC_0100.NEF", 3, Some(secs)), &rec));
        assert!(already_there(&dest, &card("dsc_0100.nef", 3, None), &rec));
        // Autre photo, autre taille ou autre date : à récupérer.
        assert!(!already_there(&dest, &card("DSC_0101.NEF", 3, Some(secs)), &rec));
        assert!(!already_there(&dest, &card("DSC_0100.NEF", 9, Some(secs)), &rec));
        assert!(!already_there(&dest, &card("DSC_0100.NEF", 3, Some(secs + 600)), &rec));
        let _ = fs::remove_dir_all(&dest);
    }

    #[test]
    fn jpeg_header_and_base64() {
        // SOI, APP0 (taille 4), SOF0 : hauteur 480, largeur 640.
        let j = [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x01, 0xE0, 0x02, 0x80, 0x03, 0, 0, 0, 0];
        assert_eq!(jpeg_size(&j), Some((640, 480)));
        assert_eq!(jpeg_size(b"PNG"), None);
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"M"), "TQ==");
    }

    /// Faux appareil « Directory Browse » de gphoto2 : un dossier joue la carte.
    /// Faux gphoto2 : `n` photos encore en route, une par commande, puis plus rien.
    #[cfg(unix)]
    fn slow_camera(n: u32, end: &str) -> Shell {
        let mut c = Command::new("sh");
        c.arg("-c").arg(format!("stty -echo; i=0; printf 'gphoto2: {{/tmp}} /> '; while read l; do sleep 0.1; i=$((i+1)); if [ $i -le {n} ]; then echo \"Saving file as DSC_$i.NEF\"; else {end}; fi; printf 'gphoto2: {{/tmp}} /> '; done"));
        Shell::spawn(c, &Slot::default(), Duration::from_secs(5)).unwrap()
    }

    #[test]
    #[cfg(unix)]
    fn stopping_empties_the_camera() {
        let (gap, max) = (Duration::from_millis(500), Duration::from_secs(20));
        // Rafale plus longue que le délai : tout est reçu quand même.
        let t = Instant::now();
        assert!(slow_camera(12, ":").drain(gap, max));
        assert!(t.elapsed() > Duration::from_millis(1300), "{:?}", t.elapsed());
        // Encore des photos au plafond, ou erreur : on le dit.
        assert!(!slow_camera(100, ":").drain(gap, Duration::from_secs(1)));
        assert!(!slow_camera(1, "echo \"*** Error (-1: 'Unspecified error') ***\"").drain(gap, max));
        // Appareil sans événements : rien à signaler.
        assert!(slow_camera(0, "echo \"*** Error (-6: 'Unsupported operation') ***\"").drain(gap, max));
    }

    #[cfg(unix)]
    fn fake_card(name: &str) -> (PathBuf, Vec<String>) {
        let card = std::env::temp_dir().join(name);
        let _ = fs::remove_dir_all(&card);
        fs::create_dir_all(card.join("DCIM/101")).unwrap();
        fs::write(card.join("DSC_0001.JPG"), vec![1u8; 3000]).unwrap();
        fs::write(card.join("DSC_0002.NEF"), vec![2u8; 5000]).unwrap();
        fs::write(card.join("notes.txt"), b"x").unwrap();
        fs::write(card.join("DCIM/101/DSC_0001.JPG"), vec![3u8; 7000]).unwrap();
        let extra = vec!["--camera".into(), "Directory Browse".into(), "--port".into(), format!("disk:{}", card.display())];
        (card, extra)
    }

    /// Pilotage réel de gphoto2 --shell dans un pseudo-terminal (gphoto2 requis) :
    /// cargo test --lib tether -- --ignored
    #[cfg(unix)]
    #[test]
    #[ignore]
    fn gphoto2_shell_in_pty() {
        let (card, extra) = fake_card("planche_pty_card");
        let out = std::env::temp_dir().join("planche_pty_out");
        let _ = fs::remove_dir_all(&out);
        fs::create_dir_all(&out).unwrap();
        let mut cmd = Command::new("gphoto2");
        cmd.env("LC_ALL", "C").args(&extra).arg("--filename").arg(out.join("%f.%C")).arg("--force-overwrite").arg("--shell").current_dir(&out);
        let slot: Slot = Arc::default();
        let t0 = Instant::now();
        let mut sh = Shell::spawn(cmd, &slot, Duration::from_secs(20)).expect("invite gphoto2");
        eprintln!("invite en {:?}", t0.elapsed());
        let help = sh.run("help", Duration::from_secs(5)).unwrap();
        assert!(help.contains("capture-image-and-download") && help.contains("wait-event-and-download"));
        assert!(!help.contains("gphoto2: {"));
        let lcd = sh.run("lcd /tmp", Duration::from_secs(5)).unwrap();
        assert_eq!(lcd, "Local directory now '/tmp'.");
        let got = sh.run("get DSC_0002.NEF", Duration::from_secs(10)).unwrap();
        assert_eq!(saved_files(&got), vec![out.join("DSC_0002.NEF")]);
        assert_eq!(fs::metadata(out.join("DSC_0002.NEF")).unwrap().len(), 5000);
        let t1 = Instant::now();
        let w = sh.run("wait-event-and-download 30ms", Duration::from_secs(5)).unwrap();
        eprintln!("wait-event 30ms en {:?}", t1.elapsed());
        assert_eq!(gp_code(&gp_error(&w).unwrap()), Some(-6));
        let prev = sh.run("capture-preview", Duration::from_secs(5)).unwrap();
        assert!(explain(&gp_error(&prev).unwrap()).contains("ne permet pas"));
        sh.quit();
        let st = lock(&slot).as_mut().unwrap().wait().unwrap();
        assert!(st.success());
        let _ = fs::remove_dir_all(&out);
        let _ = fs::remove_dir_all(&card);
    }

    /// Récupération de la carte (gphoto2 requis) : cargo test --lib tether -- --ignored
    #[cfg(unix)]
    #[test]
    #[ignore]
    fn gphoto2_download_from_card() {
        let (card, extra) = fake_card("planche_dl_card");
        let dest = std::env::temp_dir().join("planche_dl_dest");
        let _ = fs::remove_dir_all(&dest);
        fs::create_dir_all(&dest).unwrap();
        // Déjà là (même nom, même taille) : ignoré.
        fs::write(dest.join("DSC_0002.NEF"), vec![2u8; 5000]).unwrap();
        let slot: Slot = Arc::default();
        let mut steps = Vec::new();
        let n = run_download(Path::new("gphoto2"), &extra, &dest, false, None, &slot, &|| false, &mut |d, t, name| steps.push((d, t, name.to_string()))).unwrap();
        // Deux DSC_0001.JPG (dossiers différents) : le second est renommé.
        assert_eq!(n, 2, "{steps:?}");
        assert_eq!(steps.last().map(|s| (s.0, s.1)), Some((2, 2)));
        assert_eq!(fs::metadata(dest.join("DSC_0001.JPG")).unwrap().len(), 3000);
        assert_eq!(fs::metadata(dest.join("DSC_0001-1.JPG")).unwrap().len(), 7000);
        assert!(!dest.join("notes.txt").exists() && !dest.join(DL_STAGING).exists());
        // Deuxième passage : tout est déjà là.
        let n = run_download(Path::new("gphoto2"), &extra, &dest, false, None, &slot, &|| false, &mut |_, _, _| {}).unwrap();
        assert_eq!(n, 0);
        let _ = fs::remove_dir_all(&dest);
        let _ = fs::remove_dir_all(&card);
    }

}

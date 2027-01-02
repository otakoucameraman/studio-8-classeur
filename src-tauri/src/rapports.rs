//! Rapports d'erreur : ce qui a cassé, sans rien qui parle des clients (nettoyer.rs), gardé sur l'ordinateur et,
//! si le studio est d'accord, envoyé à son propre serveur (`POST /rapports`, cloud/worker.js).
//!
//! Un fichier par erreur (`signature`) avec un compteur. Rien ici ne doit pouvoir faire tomber l'application :
//! aucune erreur n'est remontée, et le crochet de panique écrit depuis un autre fil.

mod nettoyer;

use crate::online;
use nettoyer::{lieu, nettoyer, pile, Connus};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{ipc::Invoke, AppHandle, Manager, Wry};

/// Rapports gardés : au-delà, le plus ancien s'en va.
const GARDES: usize = 50;
/// Envois par jour, et par appel.
const PAR_JOUR: u32 = 30;
const PAR_ENVOI: usize = 10;
const JOUR: u64 = 86_400_000;
const FIL: &str = "rapports";
const SESSION: &str = "session.ouverte";
const COMPTE: &str = "envois.compte";
/// Noms des disques déjà vus : ils servent à nettoyer, et ne partent jamais.
const DISQUES: &str = "disques.vus";
/// Secondes sans signe de vie de la page : figée ; et, au tout début, jamais affichée.
const SILENCE_MAX: u32 = 12;
const SILENCE_DEPART: u32 = 60;

static DOSSIER: OnceLock<PathBuf> = OnceLock::new();
/// Version de l'application et du système.
static ICI: OnceLock<(String, String)> = OnceLock::new();
static RANGEMENT: Mutex<()> = Mutex::new(());
static CONNUS: Mutex<Option<Connus>> = Mutex::new(None);
static ACTIONS: Mutex<VecDeque<(String, u32)>> = Mutex::new(VecDeque::new());
static ECRAN: Mutex<String> = Mutex::new(String::new());
/// Début de la session, tant qu'elle n'est pas finie proprement.
static OUVERTE: Mutex<Option<u64>> = Mutex::new(None);
/// Secondes, fenêtre principale devant, depuis la dernière commande venue de sa page.
static SILENCE: AtomicU32 = AtomicU32::new(0);
static VIVANTE: AtomicBool = AtomicBool::new(false);
/// Chemins et noms donnés aux dernières commandes, appris au prochain rapport.
static VENUS: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Rapport {
    pub sig: String,
    /// panique, js, alerte (message rouge), tache (travail échoué), fermeture, blocage
    pub kind: String,
    pub app: String,
    pub os: String,
    pub osv: String,
    pub ecran: String,
    pub cmd: String,
    pub message: String,
    pub stack: String,
    pub actions: Vec<String>,
    pub n: u32,
    pub first: u64,
    pub last: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
struct Fiche {
    #[serde(flatten)]
    r: Rapport,
    /// Combien de fois le serveur le sait déjà, et depuis quand.
    sent: u32,
    sent_at: u64,
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Un verrou abîmé par une panique reste utilisable.
fn pris<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Avant que l'application connaisse son dossier (démarrage raté), on écrit dans le dossier temporaire.
fn dossier() -> PathBuf {
    DOSSIER.get().cloned().unwrap_or_else(|| std::env::temp_dir().join("sixtine-studio-8-rapports"))
}

/// Nom court d'un écran ou d'une commande : jamais un texte libre.
fn mot(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric() || "_:|.-".contains(*c)).take(60).collect()
}

fn signature(r: &Rapport) -> String {
    let sans_chiffres: String = r.message.chars().map(|c| if c.is_ascii_digit() { '#' } else { c }).collect();
    let haut = r.stack.lines().next().unwrap_or("");
    // Écran : la fonction seule, les numéros de ligne changent à chaque version.
    let ou = match r.kind.as_str() {
        "panique" => haut,
        "js" => haut.split(" (").next().unwrap_or(""),
        _ => "",
    };
    format!("{:016x}", xxhash_rust::xxh3::xxh3_64(format!("{}|{}|{sans_chiffres}|{ou}", r.kind, r.cmd).as_bytes()))
}

fn connus() -> Connus {
    let venus = std::mem::take(&mut *pris(&VENUS));
    let mut k = pris(&CONNUS);
    let k = k.get_or_insert_default();
    venus.iter().for_each(|v| k.ajouter(v));
    k.clone()
}

/// Retient les chemins et les noms d'une commande : le client tout juste créé, le dossier jamais suivi.
fn retenir(v: &serde_json::Value) {
    fn voir(cle: &str, v: &serde_json::Value, reste: &mut u32, out: &mut Vec<String>) {
        use serde_json::Value::*;
        if *reste == 0 {
            return;
        }
        *reste -= 1;
        match v {
            String(s) if s.len() < 600 && !s.contains("://") && (s.contains(['/', '\\']) && !s.contains('\n') || ["name", "client", "nom", "person", "who", "studio", "title"].contains(&cle)) => {
                // Mille photos d'un même dossier : une fois suffit.
                let dossier = |s: &str| s.rsplit_once(['/', '\\']).filter(|(_, f)| f.rsplit_once('.').is_some_and(|(_, e)| (2..6).contains(&e.len()) && e.chars().all(|c| c.is_ascii_alphanumeric()))).map(|(d, _)| d.to_string());
                let s = dossier(s).unwrap_or_else(|| s.clone());
                if out.last() != Some(&s) {
                    out.push(s);
                }
            }
            Array(l) => l.iter().for_each(|x| voir(cle, x, reste, out)),
            Object(m) => m.iter().for_each(|(c, x)| voir(c, x, reste, out)),
            _ => {}
        }
    }
    let (mut reste, mut out) = (3000, Vec::new());
    voir("", v, &mut reste, &mut out);
    let mut l = pris(&VENUS);
    for s in out {
        if !l.contains(&s) {
            l.push(s);
        }
    }
    let trop = l.len().saturating_sub(300);
    l.drain(..trop);
}

/// Tout ce qui part ou s'écrit passe ici, à l'écriture et de nouveau avant l'envoi.
fn propre(r: &Rapport, k: &Connus) -> Rapport {
    Rapport {
        sig: mot(&r.sig),
        kind: mot(&r.kind),
        app: mot(&r.app),
        os: mot(&r.os),
        osv: mot(&r.osv),
        ecran: mot(&r.ecran),
        cmd: mot(&r.cmd),
        message: nettoyer(&r.message, k),
        stack: pile(&r.stack),
        actions: r.actions.iter().take(20).map(|a| mot(a)).collect(),
        ..*r
    }
}

// ---------- garder ----------

fn fiches(d: &Path) -> Vec<(PathBuf, Fiche)> {
    let mut l: Vec<_> = fs::read_dir(d)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .filter_map(|p| Some((p.clone(), serde_json::from_str(&fs::read_to_string(&p).ok()?).ok()?)))
        .collect();
    l.sort_by_key(|(_, f): &(PathBuf, Fiche)| std::cmp::Reverse(f.r.last));
    l
}

fn ecrire(d: &Path, f: &Fiche) -> Result<(), String> {
    let p = d.join(format!("{}.json", f.r.sig));
    crate::write_safe(&p.with_extension("tmp"), &p, &serde_json::to_vec_pretty(f).map_err(|e| e.to_string())?)
}

/// Range un rapport ; la même erreur ne fait qu'augmenter son compteur.
fn garder(d: &Path, brut: &Rapport, k: &Connus) -> Option<String> {
    let mut r = propre(brut, k);
    r.sig = signature(&r);
    r.n = r.n.max(1);
    let _verrou = pris(&RANGEMENT);
    fs::create_dir_all(d).ok()?;
    let p = d.join(format!("{}.json", r.sig));
    let vieux: Option<Fiche> = fs::read_to_string(&p).ok().and_then(|s| serde_json::from_str(&s).ok());
    let f = match vieux {
        Some(v) => Fiche { r: Rapport { n: v.r.n.saturating_add(r.n), first: v.r.first, last: r.last, ..r }, ..v },
        None => Fiche { r, ..Default::default() },
    };
    ecrire(d, &f).ok()?;
    for (p, _) in fiches(d).iter().skip(GARDES) {
        let _ = fs::remove_file(p);
    }
    Some(f.r.sig)
}

/// Ce que l'application faisait à cet instant.
fn instant(kind: &str, message: &str, stack: &str, cmd: &str) -> Rapport {
    let (app, osv) = ICI.get().cloned().unwrap_or_else(|| (env!("CARGO_PKG_VERSION").into(), String::new()));
    let t = now();
    Rapport {
        kind: kind.into(),
        app,
        os: std::env::consts::OS.into(),
        osv,
        ecran: pris(&ECRAN).clone(),
        cmd: cmd.into(),
        message: message.into(),
        stack: stack.into(),
        actions: actions(),
        n: 1,
        first: t,
        last: t,
        ..Default::default()
    }
}

// ---------- dernières actions ----------

fn actions() -> Vec<String> {
    pris(&ACTIONS).iter().map(|(a, n)| if *n > 1 { format!("{a}|{n}") } else { a.clone() }).collect()
}

fn action(nom: &str) {
    // Interrogées sans arrêt : elles chasseraient les vraies actions.
    if nom.starts_with("rapport") || ["folder_stamp", "ecran_image", "ecran_lire", "tether_running"].contains(&nom) {
        return;
    }
    let mut l = pris(&ACTIONS);
    if let Some(d) = l.back_mut().filter(|d| d.0 == nom) {
        d.1 = d.1.saturating_add(1);
        return;
    }
    l.push_back((mot(nom), 1));
    if l.len() > 20 {
        l.pop_front();
    }
}

/// Retient le nom de chaque commande, des deux fenêtres, avant de la laisser passer.
pub fn suivre(f: impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static) -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    move |i| {
        let nom = i.message.command();
        action(nom);
        // Toute commande prouve que la page vit.
        if i.message.webview_ref().label() == "main" {
            SILENCE.store(0, Ordering::Relaxed);
            VIVANTE.store(true, Ordering::Relaxed);
        }
        if let (false, tauri::ipc::InvokeBody::Json(v)) = (nom.starts_with("rapport") || nom == "save_settings", i.message.payload()) {
            retenir(v);
        }
        f(i)
    }
}

// ---------- paniques ----------

/// Au plus un rapport par minute et par endroit : un disque plein de photos abîmées peut paniquer mille fois, chaque
/// fois rattrapée. Rend combien de fois c'est arrivé depuis le dernier rapport.
fn a_noter(lieu: &str) -> Option<u32> {
    static VUES: Mutex<Option<HashMap<String, (Instant, u32)>>> = Mutex::new(None);
    let mut v = VUES.try_lock().ok()?;
    let v = v.get_or_insert_default();
    if let Some(x) = v.get_mut(lieu) {
        x.1 += 1;
        if x.0.elapsed() < Duration::from_secs(60) {
            return None;
        }
        x.0 = Instant::now();
        return Some(std::mem::take(&mut x.1));
    }
    (v.len() < 30).then(|| v.insert(lieu.into(), (Instant::now(), 0))).map(|_| 1)
}

/// Le crochet ne fait qu'attraper le texte ; un autre fil nettoie et écrit, deux secondes au plus. S'il paniquait
/// lui-même dans le crochet, l'application s'arrêterait net.
pub fn attraper_paniques() {
    let avant = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |i| {
        avant(i);
        if std::thread::current().name() == Some(FIL) {
            return;
        }
        let ou = i.location().map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column())).unwrap_or_default();
        let Some(n) = a_noter(&ou) else { return };
        let p = i.payload();
        let message = p.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| p.downcast_ref::<String>().cloned()).unwrap_or_default();
        let trace = std::backtrace::Backtrace::force_capture().to_string();
        let (fini, attendre) = std::sync::mpsc::channel();
        let fil = std::thread::Builder::new().name(FIL.into()).spawn(move || {
            let stack = format!("{} ({})\n{trace}", "panique", lieu(&ou).unwrap_or_else(|| "?".into()));
            garder(&dossier(), &Rapport { n, ..instant("panique", &message, &stack, "") }, &connus());
            let _ = fini.send(());
        });
        if fil.is_ok() {
            let _ = attendre.recv_timeout(Duration::from_secs(2));
        }
    }));
}

// ---------- session, blocage ----------

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Session {
    debut: u64,
    vu: u64,
    app: String,
    ecran: String,
    actions: Vec<String>,
}

fn noter_session(d: &Path) {
    let o = pris(&OUVERTE);
    let Some(debut) = *o else { return };
    let s = Session { debut, vu: now(), app: ICI.get().map(|i| i.0.clone()).unwrap_or_default(), ecran: pris(&ECRAN).clone(), actions: actions() };
    let _ = fs::write(d.join(SESSION), serde_json::to_vec(&s).unwrap_or_default());
}

/// La session d'avant n'a pas été fermée. Si l'ordinateur a redémarré entre-temps, c'est sans doute une coupure de
/// courant : noté à part (« coupure »), car un plantage suivi d'un redémarrage y ressemble ; jamais publié.
fn session_d_avant(d: &Path, demarrage: u64) -> Option<Rapport> {
    let p = d.join(SESSION);
    let s: Session = serde_json::from_str(&fs::read_to_string(&p).ok()?).unwrap_or_default();
    let _ = fs::remove_file(&p);
    if s.debut == 0 {
        return None;
    }
    if demarrage > s.debut + 5000 {
        return Some(Rapport { app: s.app, ecran: s.ecran, actions: s.actions, first: s.vu, last: s.vu, ..instant("coupure", "session non fermée, ordinateur redémarré depuis", "", "") });
    }
    let cmd = s.actions.last().map(|a| a.split('|').next().unwrap_or("").to_string()).unwrap_or_default();
    Some(Rapport { app: s.app, ecran: s.ecran, actions: s.actions, first: s.vu, last: s.vu, ..instant("fermeture", "application arrêtée sans fermeture normale", "", &cmd) })
}

/// Fermeture normale (ou arrêt voulu pour une mise à jour).
pub fn fin() {
    let ouverte = pris(&OUVERTE).take().is_some();
    // Une page figée qu'on ferme avant que surveiller() l'ait notée.
    if ouverte && VIVANTE.load(Ordering::Relaxed) && (8..SILENCE_MAX).contains(&SILENCE.load(Ordering::Relaxed)) {
        page_figee(&dossier(), true);
    }
    let _ = fs::remove_file(dossier().join(SESSION));
}

fn page_figee(d: &Path, vivante: bool) {
    garder(d, &instant("blocage", if vivante { "écran figé, ou page arrêtée" } else { "écran jamais affiché" }, "", ""), &connus());
}

/// La fenêtre principale est devant les autres : cachée, l'ordinateur peut endormir sa page. Sur Windows, tao croit la
/// fenêtre sans focus dès que la page l'a : on demande au système.
fn devant(app: &AppHandle) -> bool {
    let Some(w) = app.get_webview_window("main") else { return false };
    #[cfg(windows)]
    {
        #[link(name = "user32")]
        unsafe extern "system" {
            fn GetForegroundWindow() -> isize;
        }
        w.hwnd().is_ok_and(|h| h.0 as isize == unsafe { GetForegroundWindow() })
    }
    #[cfg(not(windows))]
    {
        w.is_focused().unwrap_or(false)
    }
}

/// Quand l'ordinateur a démarré (ms) ; 0 si on ne sait pas.
fn demarrage() -> u64 {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetTickCount64() -> u64;
        }
        now().saturating_sub(unsafe { GetTickCount64() })
    }
    #[cfg(target_os = "macos")]
    {
        let mut t = libc::timeval { tv_sec: 0, tv_usec: 0 };
        let mut n = std::mem::size_of::<libc::timeval>();
        let ok = unsafe { libc::sysctlbyname(c"kern.boottime".as_ptr(), (&raw mut t).cast(), &mut n, std::ptr::null_mut(), 0) };
        if ok == 0 { t.tv_sec as u64 * 1000 } else { 0 }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let s = fs::read_to_string("/proc/uptime").unwrap_or_default();
        s.split('.').next().and_then(|x| x.parse::<u64>().ok()).map_or(0, |x| now().saturating_sub(x * 1000))
    }
}

fn version_systeme() -> String {
    #[cfg(windows)]
    {
        #[repr(C)]
        struct Info {
            taille: u32,
            majeur: u32,
            mineur: u32,
            fabrication: u32,
            plateforme: u32,
            texte: [u16; 128],
        }
        #[link(name = "ntdll")]
        unsafe extern "system" {
            fn RtlGetVersion(i: *mut Info) -> i32;
        }
        let mut i = Info { taille: std::mem::size_of::<Info>() as u32, majeur: 0, mineur: 0, fabrication: 0, plateforme: 0, texte: [0; 128] };
        if unsafe { RtlGetVersion(&mut i) } == 0 { format!("{}.{}.{}", i.majeur, i.mineur, i.fabrication) } else { String::new() }
    }
    #[cfg(target_os = "macos")]
    {
        let mut b = [0u8; 64];
        let mut n = b.len();
        let ok = unsafe { libc::sysctlbyname(c"kern.osproductversion".as_ptr(), b.as_mut_ptr().cast(), &mut n, std::ptr::null_mut(), 0) };
        if ok == 0 { String::from_utf8_lossy(&b[..n.saturating_sub(1).min(64)]).into_owned() } else { String::new() }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default().trim().into()
    }
}

/// Relit ce que l'ordinateur sait être privé : disques branchés, projets suivis, chemins et clés des réglages.
/// S'ajoute à ce qu'on savait : une erreur parle souvent d'un disque qui vient d'être débranché.
fn apprendre(reglages: &Path, d: &Path) {
    let mut k = Connus::default();
    for nom in disques_vus(d, crate::drives::mounted().into_iter().map(|(n, _)| n)) {
        k.ajouter(&nom);
    }
    for p in crate::projects::registered() {
        k.ajouter(&p.to_string_lossy());
    }
    for v in ["USERNAME", "USER", "COMPUTERNAME", "USERPROFILE", "HOME"] {
        k.ajouter(&std::env::var(v).unwrap_or_default());
    }
    if let Some(s) = crate::valid_settings(reglages) {
        for c in ["/claudeKey", "/online/token"] {
            if let Some(v) = s.pointer(c).and_then(|v| v.as_str()).map(str::trim).filter(|v| !v.is_empty()) {
                k.secrets.push(v.into());
            }
        }
        for c in ["/team/people", "/team/name", "/online/studio", "/watermark/text", "/libIptcPreset", "/clientPhones", "/aArchiver"] {
            s.pointer(c).into_iter().for_each(|v| textes(v, &mut |t| k.ajouter(t)));
        }
        textes(&s, &mut |t| {
            if t.contains(['/', '\\']) && !t.contains("://") {
                k.ajouter(t);
            }
        });
    }
    let mut avant = pris(&CONNUS);
    let avant = avant.get_or_insert_default();
    avant.mots.extend(k.mots);
    for s in k.secrets {
        if !avant.secrets.contains(&s) {
            avant.secrets.push(s);
        }
    }
}

/// Tous les disques déjà branchés ici, gardés d'une fois sur l'autre.
fn disques_vus(d: &Path, branches: impl Iterator<Item = String>) -> Vec<String> {
    let p = d.join(DISQUES);
    let mut l: Vec<String> = fs::read_to_string(&p).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    let avant = l.len();
    for n in branches {
        if !l.contains(&n) {
            l.push(n);
        }
    }
    if l.len() > avant {
        let trop = l.len().saturating_sub(200);
        l.drain(..trop);
        let _ = crate::write_safe(&p.with_extension("tmp"), &p, &serde_json::to_vec(&l).unwrap_or_default());
    }
    l
}

fn textes(v: &serde_json::Value, f: &mut dyn FnMut(&str)) {
    match v {
        serde_json::Value::String(s) => f(s),
        serde_json::Value::Array(l) => l.iter().for_each(|x| textes(x, f)),
        serde_json::Value::Object(m) => m.iter().for_each(|(c, x)| {
            f(c);
            textes(x, f);
        }),
        _ => {}
    }
}

/// Au démarrage : la session d'avant, puis un fil qui tient la session à jour et surveille le fil principal.
pub fn demarrer(app: &AppHandle, config: &Path) {
    let d = config.join("rapports");
    let _ = fs::create_dir_all(&d);
    let secours = dossier();
    let _ = ICI.set((app.package_info().version.to_string(), format!("{}-{}", version_systeme(), std::env::consts::ARCH)));
    let _ = DOSSIER.set(d.clone());
    let avant = session_d_avant(&d, demarrage());
    *pris(&OUVERTE) = Some(now());
    noter_session(&d);
    let (app, reglages) = (app.clone(), config.join("reglages.json"));
    let _ = std::thread::Builder::new().name(FIL.into()).spawn(move || {
        apprendre(&reglages, &d);
        let k = connus();
        // Ce qui a cassé avant que le dossier soit connu.
        for (p, f) in fiches(&secours) {
            garder(&d, &f.r, &k);
            let _ = fs::remove_file(p);
        }
        if let Some(r) = avant {
            garder(&d, &r, &k);
        }
        surveiller(app, d, reglages);
    });
}

fn surveiller(app: AppHandle, d: PathBuf, reglages: PathBuf) {
    static DEMANDE: AtomicU64 = AtomicU64::new(0);
    static REPONSE: AtomicU64 = AtomicU64::new(0);
    static ATTENTE: AtomicU32 = AtomicU32::new(0);
    let (mut vues, mut figee) = (Vec::new(), false);
    for tour in 1u64.. {
        std::thread::sleep(Duration::from_secs(1));
        let n = DEMANDE.load(Ordering::Relaxed);
        if REPONSE.load(Ordering::Relaxed) == n {
            ATTENTE.store(0, Ordering::Relaxed);
            // Une seule question à la fois, sinon elles s'empileraient pendant un blocage.
            DEMANDE.store(n + 1, Ordering::Relaxed);
            let a = app.clone();
            let question = move || {
                if devant(&a) {
                    SILENCE.fetch_add(1, Ordering::Relaxed);
                }
                REPONSE.store(n + 1, Ordering::Relaxed);
            };
            if app.run_on_main_thread(question).is_err() {
                return;
            }
        // Compté en tours et non à l'horloge : un ordinateur en veille n'est pas bloqué.
        } else if ATTENTE.fetch_add(1, Ordering::Relaxed) == 10 && pris(&OUVERTE).is_some() {
            garder(&d, &instant("blocage", "application bloquée plus de 10 secondes", "", ""), &connus());
        }
        let (muette, vivante) = (SILENCE.load(Ordering::Relaxed), VIVANTE.load(Ordering::Relaxed));
        if muette < 8 {
            figee = false;
        } else if !figee && muette >= if vivante { SILENCE_MAX } else { SILENCE_DEPART } && pris(&OUVERTE).is_some() {
            figee = true;
            page_figee(&d, vivante);
        }
        if tour % 15 == 0 {
            let a = actions();
            if a != vues {
                noter_session(&d);
                vues = a;
            }
        }
        if tour % 60 == 0 {
            apprendre(&reglages, &d);
        }
    }
}

// ---------- envoyer ----------

/// Ce qui part : le rapport, nettoyé une deuxième fois, avec le nombre de fois que le serveur ne connaît pas encore.
fn a_envoyer(f: &Fiche, k: &Connus) -> Rapport {
    Rapport { n: f.r.n.saturating_sub(f.sent).max(1), ..propre(&f.r, k) }
}

/// Du plus ancien au plus récent : les nouvelles erreurs tout de suite, les autres une fois par jour.
fn file(d: &Path, t: u64) -> Vec<Fiche> {
    let mut l: Vec<Fiche> = fiches(d).into_iter().map(|(_, f)| f).filter(|f| f.r.n > f.sent && (f.sent == 0 || t.saturating_sub(f.sent_at) > JOUR)).collect();
    l.reverse();
    l
}

fn marquer(d: &Path, sig: &str, n: u32, t: u64) {
    let _verrou = pris(&RANGEMENT);
    let p = d.join(format!("{sig}.json"));
    if let Some(f) = fs::read_to_string(&p).ok().and_then(|s| serde_json::from_str::<Fiche>(&s).ok()) {
        let _ = ecrire(d, &Fiche { sent: f.sent.saturating_add(n).min(f.r.n), sent_at: t, ..f });
    }
}

fn envoyer(d: &Path, cfg: &online::Cfg, k: &Connus) -> Result<u32, String> {
    static ENVOI: Mutex<()> = Mutex::new(());
    let Ok(_seul) = ENVOI.try_lock() else { return Ok(0) };
    let t = now();
    let compte = d.join(COMPTE);
    let (jour, mut faits) = fs::read_to_string(&compte).ok().and_then(|s| serde_json::from_str::<(u64, u32)>(&s).ok()).unwrap_or_default();
    if jour != t / JOUR {
        faits = 0;
    }
    let reste = PAR_JOUR.saturating_sub(faits) as usize;
    let lot: Vec<Rapport> = file(d, t).iter().take(reste.min(PAR_ENVOI)).map(|f| a_envoyer(f, k)).collect();
    if lot.is_empty() {
        return Ok(0);
    }
    online::envoyer_rapports(cfg, &serde_json::json!({ "v": 1, "rapports": lot }))?;
    for r in &lot {
        marquer(d, &r.sig, r.n, t);
    }
    let _ = fs::write(compte, serde_json::to_vec(&(t / JOUR, faits + lot.len() as u32)).unwrap_or_default());
    Ok(lot.len() as u32)
}

// ---------- commandes ----------

#[derive(Serialize)]
pub struct Lu {
    kind: String,
    last: u64,
    n: u32,
    /// Déjà envoyé, en entier.
    envoye: bool,
    /// Exactement ce qui part, ou est parti.
    texte: String,
}

#[tauri::command]
pub async fn rapport_ajouter(kind: String, message: String, stack: String, cmd: String, ecran: String) -> Result<(), String> {
    if !["js", "alerte", "tache", "blocage"].contains(&kind.as_str()) {
        return Ok(());
    }
    crate::blocking(move || {
        let mut r = instant(&kind, &message, &stack, &cmd);
        if !ecran.is_empty() {
            r.ecran = ecran;
        }
        garder(&dossier(), &r, &connus());
        Ok(())
    })
    .await
}

/// La page de la fenêtre principale le dit toutes les trois secondes ; c'est `suivre` qui l'entend.
#[tauri::command]
pub fn rapport_vivant() {}

#[tauri::command]
pub async fn rapport_ecran(ecran: String) {
    *pris(&ECRAN) = mot(&ecran);
}

#[tauri::command]
pub async fn rapports_lire() -> Result<Vec<Lu>, String> {
    crate::blocking(|| {
        let k = connus();
        Ok(fiches(&dossier())
            .iter()
            .map(|(_, f)| lu(f, &k))
            .collect())
    })
    .await
}

fn lu(f: &Fiche, k: &Connus) -> Lu {
    let envoye = f.sent >= f.r.n;
    let mut r = a_envoyer(f, k);
    // Plus rien à envoyer : le nombre de fois en tout.
    if envoye {
        r.n = f.r.n;
    }
    Lu { kind: f.r.kind.clone(), last: f.r.last, n: f.r.n, envoye, texte: serde_json::to_string_pretty(&r).unwrap_or_default() }
}

/// Rend le nombre de rapports partis. Hors connexion : une erreur, et ils attendent la prochaine fois.
#[tauri::command]
pub async fn rapports_envoyer(cfg: online::Cfg) -> Result<u32, String> {
    crate::blocking(move || envoyer(&dossier(), &cfg, &connus())).await
}

#[tauri::command]
pub async fn rapports_effacer() -> Result<(), String> {
    crate::blocking(|| {
        let _verrou = pris(&RANGEMENT);
        for (p, _) in fiches(&dossier()) {
            let _ = fs::remove_file(p);
        }
        Ok(())
    })
    .await
}

/// Une mise à jour arrête l'application d'un coup (Windows) : ce n'est pas un plantage. `oui: false` : elle n'a pas pris.
#[tauri::command]
pub async fn rapport_arret_voulu(oui: bool) {
    if oui {
        fin();
    } else {
        *pris(&OUVERTE) = Some(now());
        noter_session(&dossier());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    fn coin(nom: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("s8-rapports-{nom}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn r(kind: &str, message: &str, last: u64) -> Rapport {
        Rapport { kind: kind.into(), message: message.into(), n: 1, first: last, last, app: "1.0.0".into(), os: "windows".into(), ..Default::default() }
    }

    #[test]
    fn groupes_bornes_et_nettoyes() {
        let d = coin("garder");
        let k = Connus::default();
        let a = garder(&d, &r("alerte", r"copie de D:\CLIENTS\Zoé Bamba\1.jpg : erreur 12", 10), &k).unwrap();
        assert_eq!(garder(&d, &r("alerte", r"copie de E:\Mes photos\Koffi\2.jpg : erreur 13", 20), &k).unwrap(), a);
        let l = fiches(&d);
        assert_eq!((l.len(), l[0].1.r.n, l[0].1.r.first, l[0].1.r.last), (1, 2, 10, 20));
        let ecrit = fs::read_to_string(&l[0].0).unwrap();
        assert!(!ecrit.contains("Zo") && !ecrit.contains("Koffi") && !ecrit.contains("CLIENTS"), "{ecrit}");
        // Les plus anciens s'en vont.
        for i in 0..70u8 {
            garder(&d, &Rapport { cmd: format!("cmd_{i}"), ..r("tache", "disque plein", 100 + i as u64) }, &k);
        }
        let l = fiches(&d);
        assert_eq!(l.len(), GARDES);
        assert!(l.iter().all(|(_, f)| f.r.last >= 120));
        // Un fichier abîmé (coupure de courant) ne gêne pas.
        fs::write(&l[0].0, b"{").unwrap();
        assert_eq!(fiches(&d).len(), GARDES - 1);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn session_interrompue() {
        let d = coin("session");
        let ecrire = |debut: u64| fs::write(d.join(SESSION), format!(r#"{{"debut":{debut},"vu":{},"app":"1.2.3","ecran":"trier","actions":["list_folder|3","export_jpeg"]}}"#, debut + 9)).unwrap();
        assert!(session_d_avant(&d, 0).is_none());
        ecrire(1_000_000);
        let x = session_d_avant(&d, 5_000).unwrap();
        assert_eq!((x.kind.as_str(), x.app.as_str(), x.ecran.as_str(), x.cmd.as_str(), x.last), ("fermeture", "1.2.3", "trier", "export_jpeg", 1_000_009));
        assert!(!d.join(SESSION).exists());
        // L'ordinateur a redémarré depuis : noté à part.
        ecrire(1_000_000);
        assert_eq!(session_d_avant(&d, 2_000_000).unwrap().kind, "coupure");
        fs::write(d.join(SESSION), b"").unwrap();
        assert!(session_d_avant(&d, 0).is_none());
        assert!(demarrage() > 0 && demarrage() < now());
        let _ = fs::remove_dir_all(&d);
    }

    /// Un petit serveur d'une réponse ; rend ce qu'il a reçu.
    fn serveur(reponse: &'static str) -> (String, std::thread::JoinHandle<String>) {
        let s = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", s.local_addr().unwrap());
        (url, std::thread::spawn(move || {
            let (mut c, _) = s.accept().unwrap();
            let (mut recu, mut b) = (Vec::new(), [0u8; 4096]);
            loop {
                let n = c.read(&mut b).unwrap();
                recu.extend_from_slice(&b[..n]);
                let t = String::from_utf8_lossy(&recu).into_owned();
                let taille = t.to_lowercase().split("content-length: ").nth(1).and_then(|x| x.split("\r\n").next()).and_then(|x| x.parse::<usize>().ok()).unwrap_or(0);
                if n == 0 || t.split_once("\r\n\r\n").is_some_and(|(_, corps)| corps.len() >= taille) {
                    c.write_all(format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reponse}", reponse.len()).as_bytes()).unwrap();
                    return t;
                }
            }
        }))
    }

    #[test]
    fn envoi_puis_reprise() {
        let d = coin("envoi");
        let k = Connus::default();
        let cfg = |url: &str| online::Cfg { url: url.into(), token: "cle".into() };
        let sig = garder(&d, &r("js", "TypeError: x is not a function", 10), &k).unwrap();
        // Hors connexion, puis serveur d'avant cette nouveauté (il répond « Espace client ») : tout reste à envoyer.
        assert!(envoyer(&d, &cfg("http://127.0.0.1:9"), &k).is_err());
        let (url, fil) = serveur("Espace client");
        assert!(envoyer(&d, &cfg(&url), &k).is_err());
        fil.join().unwrap();
        assert_eq!(file(&d, now()).len(), 1);
        // Un nom écrit dans la fiche par une version plus ancienne est encore arrêté à l'envoi.
        let p = d.join(format!("{sig}.json"));
        fs::write(&p, fs::read_to_string(&p).unwrap().replace("x is not", "Zoé is not")).unwrap();
        let (url, fil) = serveur(r#"{"ok":true,"recus":1}"#);
        assert_eq!(envoyer(&d, &cfg(&url), &k), Ok(1));
        let recu = fil.join().unwrap();
        assert!(recu.starts_with("POST /rapports ") && recu.to_lowercase().contains("authorization: bearer cle") && recu.contains(&sig) && !recu.contains("Zo"), "{recu}");
        assert!(file(&d, now()).is_empty());
        // Parti en entier : le texte montre le total.
        let f = Fiche { sent: 12, r: Rapport { n: 12, ..r("js", "x", 1) }, ..Default::default() };
        assert!(lu(&f, &k).texte.contains("\"n\": 12"));
        // La même erreur encore : le lendemain seulement, avec ce qui s'est ajouté.
        garder(&d, &r("js", "TypeError: x is not a function", now()), &k);
        garder(&d, &r("js", "TypeError: x is not a function", now()), &k);
        assert!(file(&d, now()).is_empty());
        let demain = file(&d, now() + JOUR + 10);
        assert_eq!((demain.len(), a_envoyer(&demain[0], &k).n), (1, 2));
        // Limite du jour.
        for i in 0..40 {
            garder(&d, &Rapport { cmd: format!("cmd_{i}"), ..r("tache", "disque plein", now()) }, &k);
        }
        fs::write(d.join(COMPTE), format!("[{},{PAR_JOUR}]", now() / JOUR)).unwrap();
        assert_eq!(envoyer(&d, &cfg("http://127.0.0.1:9"), &k), Ok(0));
        let _ = fs::remove_dir_all(&d);
    }

    /// Un fil qui panique laisse un rapport, et l'application continue. Seul essai qui pose le crochet.
    #[test]
    fn panique_attrapee() {
        let d = dossier();
        attraper_paniques();
        let fil = std::thread::Builder::new().name("essai-panique".into()).spawn(|| {
            for _ in 0..3 {
                let _ = std::panic::catch_unwind(|| panic!("essai-rapport sur /Volumes/Zoé Bamba/a.jpg"));
            }
        });
        fil.unwrap().join().unwrap();
        let _ = std::panic::take_hook();
        let l: Vec<_> = fiches(&d).into_iter().filter(|(_, f)| f.r.message.starts_with("essai-rapport")).collect();
        assert_eq!(l.len(), 1);
        let f = &l[0].1.r;
        assert_eq!((f.message.as_str(), f.kind.as_str()), ("essai-rapport sur [chemin]", "panique"));
        assert!(f.stack.starts_with("panique (src/rapports.rs:"), "{}", f.stack);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn deux_erreurs_d_ecran_au_meme_texte() {
        let avec = |stack: &str| signature(&Rapport { stack: stack.into(), ..r("js", "TypeError: x", 1) });
        assert_eq!(avec("Library.open (main-a.js:1:2)"), avec("Library.open (main-b.js:3:4)"));
        assert_ne!(avec("Library.open (main-a.js:1:2)"), avec("Export.run (main-a.js:1:2)"));
    }

    #[test]
    fn noms_appris_des_commandes_et_des_disques() {
        retenir(&serde_json::json!({ "req": { "name": "ouattara" }, "paths": ["D:\\Essais\\diomande plage\\a.jpg", "D:\\Essais\\diomande plage\\b.jpg"], "message": "texte libre" }));
        let k = connus();
        assert!(["ouattara", "diomande", "plage"].iter().all(|m| k.mots.contains(*m)), "{:?}", k.mots);
        assert!(!k.mots.contains("libre"));
        // Le disque débranché reste connu, même au prochain démarrage.
        let d = coin("disques");
        assert_eq!(disques_vus(&d, ["kobayashi".to_string()].into_iter()), ["kobayashi"]);
        assert_eq!(disques_vus(&d, ["autre".to_string()].into_iter()), ["kobayashi", "autre"]);
        assert_eq!(disques_vus(&d, std::iter::empty()).len(), 2);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn dernieres_actions() {
        pris(&ACTIONS).clear();
        for _ in 0..3 {
            action("list_folder");
        }
        action("folder_stamp");
        for i in 0..25 {
            action(&format!("a_{i}"));
        }
        action("nom avec é/espaces");
        let a = actions();
        assert_eq!((a.len(), a[19].as_str()), (20, "nomavecespaces"));
    }
}

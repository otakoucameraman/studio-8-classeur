//! Sauvegarde progressive d'un disque entier sur un autre, à la façon de Time Machine.
//!
//! Sur le disque qui reçoit, `SAUVEGARDES STUDIO 8/<nom du disque>/` contient :
//! - `Disque/` : le disque tel qu'il est, mêmes dossiers ; un fichier supprimé du disque y reste ;
//! - `Anciennes versions/<moment>/` : ce qu'un fichier changé a remplacé ;
//! - `Historique/<moment>.jsonl` : la liste exacte des fichiers du disque à chaque passage ;
//! - `empreintes.jsonl` : l'empreinte de chaque fichier gardé, et `sauvegarde.json`, la fiche ;
//! - `En cours/` : copies pas encore vérifiées, effacées au passage suivant.
//!
//! Un passage compare les deux disques tels qu'ils sont, jamais un souvenir : après une coupure, le suivant
//! voit ce qui est déjà là et continue. Aucun contenu ne quitte la sauvegarde, il change seulement de place ;
//! l'historique retrouve donc un fichier par son empreinte, pas par son chemin.

use crate::files::{self, copy_watched, hash_watched, sanitize, ymd};
use crate::{clients, corbeille, diskorg, drives, fsops, projects, scan};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// Un nom à nous : « SAUVEGARDES » tout court est souvent déjà un dossier du photographe, qui doit rester cherchable et rangeable.
pub const HOME: &str = "SAUVEGARDES STUDIO 8";
pub const KEEP: &str = "Ce dossier est une sauvegarde : l'application n'y change rien. Pour reprendre un fichier, ouvrez « Sauvegarde » dans le Menu.";
const CARD: &str = "sauvegarde.json";
const DISK: &str = "Disque";
const OLD: &str = "Anciennes versions";
const TEMP: &str = "En cours";
const RUNS: &str = "Historique";
const INDEX: &str = "empreintes.jsonl";
/// La fiche du disque change de nom dans la sauvegarde, sinon ce dossier passerait pour le disque lui-même.
const MARK_KEPT: &str = "disque.json.garde";
/// Place perdue par fichier sur un grand disque exFAT, et marge pour l'historique.
const CLUSTER: u64 = 128 << 10;
const SPARE: u64 = 100 << 20;
/// En dessous, on compare le contenu plutôt que de croire une date décalée : une fiche d'étoiles change
/// sans changer de taille.
const SMALL: u64 = 1 << 20;

/// Empreintes mises à l'abri sur le disque tous les tant de fichiers, ou d'octets : autant de moins à relire après une coupure.
const FLUSH: (usize, u64) = (200, 2_000_000_000);

type R<T> = Result<T, String>;

// ---------- chemins ----------

/// Chemin comparable entre Mac (accents décomposés) et PC.
fn key(rel: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    rel.nfc().collect::<String>().to_lowercase()
}

fn below(key: &str, dir: &str) -> bool {
    dir.is_empty() || key.strip_prefix(dir).is_some_and(|r| r.is_empty() || r.starts_with('/'))
}

/// Vrai fichier d'un chemin noté avec des « / ».
fn at(base: &Path, rel: &str) -> PathBuf {
    let mut p = rel.split('/').fold(base.to_path_buf(), |p, c| p.join(c));
    if is_marker(rel) {
        p.set_file_name(MARK_KEPT);
    }
    p
}

fn is_marker(rel: &str) -> bool {
    let mut c = rel.rsplit('/');
    c.next() == Some(drives::MARKER) && c.next() == Some(drives::MARKER_DIR)
}

/// Le même, même si l'historique a été écrit sur l'autre système (accents codés autrement).
fn resolve(base: &Path, rel: &str) -> Option<PathBuf> {
    let p = at(base, rel);
    if p.is_file() {
        return Some(p);
    }
    let kept = if is_marker(rel) { rel.replace(drives::MARKER, MARK_KEPT) } else { rel.to_string() };
    let mut p = base.to_path_buf();
    for c in kept.split('/') {
        let k = key(c);
        p = fs::read_dir(&p).ok()?.flatten().find(|e| key(&e.file_name().to_string_lossy()) == k)?.path();
    }
    p.is_file().then_some(p)
}

/// Le dossier des sauvegardes. Les disques ne distinguent pas les majuscules : il a pu en changer.
pub fn is_home(name: &str) -> bool {
    name.eq_ignore_ascii_case(HOME)
}

/// Ce chemin est-il le dossier des sauvegardes, ou dedans ?
pub fn inside(p: &Path) -> bool {
    p.ancestors().filter(|a| a.file_name().is_some_and(|n| is_home(&n.to_string_lossy()))).any(|a| {
        fs::read_dir(a).into_iter().flatten().flatten().any(|e| e.path().join(CARD).is_file())
    })
}

/// La sauvegarde d'un autre disque : deux disques qui se sauvegardent l'un l'autre grossiraient sans fin.
fn other_backup(parent: &Path, path: &Path) -> bool {
    parent.file_name().is_some_and(|n| is_home(&n.to_string_lossy())) && path.join(CARD).is_file()
}

/// Dossiers du système, et la corbeille de l'application.
fn skip_dir(parent: &Path, name: &str) -> bool {
    const SYS: &[&str] = &["$recycle.bin", "system volume information", "recycler", "recycled", "lost+found", ".trashes", ".spotlight-v100", ".fseventsd", ".temporaryitems", ".documentrevisions-v100"];
    let l = name.to_lowercase();
    SYS.contains(&l.as_str()) || l.starts_with(".trash-") || (name == "corbeille" && parent.file_name().is_some_and(|p| p == drives::MARKER_DIR))
}

fn skip_file(name: &str) -> bool {
    name.starts_with("._") || [".DS_Store", "Thumbs.db", "desktop.ini"].contains(&name) || name.ends_with(".planche-part") || name.ends_with(".s8tmp") || (name.starts_with('.') && name.ends_with(".part"))
}

// ---------- lecture des disques ----------

#[derive(Clone, Debug, PartialEq)]
struct Rec {
    rel: String,
    size: u64,
    time: u64,
    hash: Option<u64>,
}

impl Rec {
    fn line(&self) -> String {
        serde_json::to_string(&(&self.rel, self.size, self.time, self.hash)).unwrap_or_default() + "\n"
    }
    fn parse(l: &str) -> Option<Rec> {
        let (rel, size, time, hash) = serde_json::from_str(l).ok()?;
        Some(Rec { rel, size, time, hash })
    }
}

#[derive(Default)]
struct Seen {
    files: Vec<Rec>,
    /// Dossiers vides : recréés, pour garder les mêmes dossiers.
    empty: Vec<String>,
    unread: Vec<(String, String)>,
    links: usize,
    /// Sauvegardes d'autres disques trouvées ici, laissées de côté.
    others: Vec<String>,
}

/// Tous les fichiers sous `base/rel0`. Les liens ne sont pas suivis.
fn walk(base: &Path, rel0: &str, bar: &mut Bar, out: &mut Seen) -> R<()> {
    let mut todo = vec![(at(base, rel0), rel0.to_string())];
    while let Some((dir, rel)) = todo.pop() {
        let list = fs::read_dir(&dir).and_then(|rd| rd.collect::<std::io::Result<Vec<_>>>());
        let list = match list {
            Ok(l) => l,
            Err(e) if rel == rel0 => return Err(e.to_string()),
            Err(e) => {
                out.unread.push((rel, format!("dossier entier : {}", plain(&e.to_string()))));
                continue;
            }
        };
        let mut none = true;
        for e in list {
            let name = e.file_name().to_string_lossy().into_owned();
            let path = e.path();
            let r = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            let Ok(t) = e.file_type() else {
                out.unread.push((r, "illisible".into()));
                continue;
            };
            if t.is_symlink() {
                out.links += 1;
            } else if t.is_dir() {
                if other_backup(&dir, &path) {
                    out.others.push(name);
                } else if !skip_dir(&dir, &name) {
                    none = false;
                    todo.push((path, r));
                }
            } else if !skip_file(&name) {
                none = false;
                let r = if name == MARK_KEPT && rel.ends_with(drives::MARKER_DIR) { format!("{rel}/{}", drives::MARKER) } else { r };
                match e.metadata() {
                    Ok(m) => out.files.push(Rec { rel: r, size: m.len(), time: scan::ms(m.modified()), hash: None }),
                    Err(e) => out.unread.push((r, plain(&e.to_string()))),
                }
                bar.p.files = out.files.len();
                if out.files.len() % 256 == 0 && !bar.tick(0) {
                    return Err(files::STOPPED.into());
                }
            }
        }
        if none && rel != rel0 {
            out.empty.push(rel);
        }
    }
    Ok(())
}

/// Écart entre deux dates : Some(0) la même (l'exFAT arrondit à deux secondes), Some(n) décalée de n quarts
/// d'heure (le Mac et le PC ne lisent pas toujours le même fuseau), None si elle a changé.
fn gap(a: u64, b: u64) -> Option<i64> {
    let d = a as i64 - b as i64;
    let q = (d as f64 / 900_000.0).round() as i64;
    ((d - q * 900_000).abs() <= 2_000 && q.abs() <= 104).then_some(q)
}

fn index_path(home: &Path) -> PathBuf {
    home.join(INDEX)
}

/// Empreintes notées, la dernière ligne fait foi. Une ligne coupée par une panne est ignorée.
fn index(home: &Path) -> HashMap<String, Rec> {
    let Ok(f) = fs::File::open(index_path(home)) else { return HashMap::new() };
    std::io::BufReader::new(f).split(b'\n').map_while(Result::ok).filter_map(|l| Rec::parse(std::str::from_utf8(&l).ok()?)).map(|r| (key(&r.rel), r)).collect()
}

/// Ce que contient vraiment la sauvegarde, avec les empreintes connues.
fn kept(home: &Path, bar: &mut Bar) -> R<Vec<Rec>> {
    let mut s = Seen::default();
    for d in [DISK, OLD] {
        if home.join(d).is_dir() {
            walk(home, d, bar, &mut s)?;
        }
    }
    if let Some((d, e)) = s.unread.first() {
        return Err(format!("la sauvegarde est illisible par endroits (« {d} » : {e}). Vérifiez ce disque avant de continuer"));
    }
    let known = index(home);
    for r in &mut s.files {
        if let Some(k) = known.get(&key(&r.rel)).filter(|k| k.size == r.size && gap(k.time, r.time).is_some()) {
            // L'heure exacte lue sur le disque d'origine, pas celle que le disque de sauvegarde a arrondie.
            (r.hash, r.time) = (k.hash, k.time);
        }
    }
    Ok(s.files)
}

// ---------- avancement ----------

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// « regarde », « verifie », « range » ou « copie ».
    step: &'static str,
    files: usize,
    total_files: usize,
    /// En octets.
    done: u64,
    total: u64,
    name: String,
    job: String,
    octets: bool,
}

struct Bar<'a> {
    p: Progress,
    /// En demi-octets : une copie lit deux fois le fichier (écrire, puis relire).
    half: u64,
    say: &'a mut dyn FnMut(&Progress),
    stop: &'a AtomicBool,
}

impl<'a> Bar<'a> {
    fn new(say: &'a mut dyn FnMut(&Progress), stop: &'a AtomicBool) -> Self {
        Bar { p: Progress { step: "regarde", octets: true, job: files::job(), ..Default::default() }, half: 0, say, stop }
    }
    fn tick(&mut self, half: u64) -> bool {
        self.half += half;
        self.p.done = (self.half / 2).min(self.p.total);
        (self.say)(&self.p);
        !self.stop.load(Relaxed)
    }
    /// Un fichier fini (ou laissé) : l'avancement retombe juste.
    fn past(&mut self, from: u64, size: u64) {
        self.half = from + size * 2;
        self.p.files += 1;
        self.tick(0);
    }
    fn hash(&mut self, p: &Path) -> R<u64> {
        hash_watched(p, &mut |n| self.tick(n * 2)).map_err(|e| e.to_string())
    }
}

fn plain(e: &str) -> String {
    let os = |n: &[u32]| n.iter().any(|n| e.contains(&format!("(os error {n})")));
    if os(&[27, 223]) {
        "trop gros pour ce disque (4 Go au plus par fichier)".into()
    } else if cfg!(windows) && os(&[32, 33]) {
        "ouvert dans un autre logiciel".into()
    } else if os(&[1, 13]) || (cfg!(windows) && os(&[5])) {
        "l'ordinateur refuse de le lire".into()
    } else {
        e.to_string()
    }
}

fn go(b: u64) -> String {
    match b {
        1_000_000_000_000.. => format!("{:.2} To", b as f64 / 1e12).replace('.', ","),
        100_000_000.. => format!("{:.1} Go", b as f64 / 1e9).replace('.', ","),
        _ => format!("{} Mo", b.div_ceil(1_000_000)),
    }
}

fn room(home: &Path, need: u64) -> R<()> {
    match fsops::free_space(home) {
        Some(free) if need > free => Err(format!("Pas assez de place sur le disque de sauvegarde : il manque {} (il faut {}, il reste {}). Libérez de la place dans vos autres dossiers de ce disque, ou choisissez un disque plus grand, puis recommencez.", go(need - free), go(need), go(free))),
        _ => Ok(()),
    }
}

// ---------- fiche et historique ----------

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Head {
    pub id: String,
    pub date: u64,
    pub files: usize,
    pub bytes: u64,
    pub new: usize,
    pub changed: usize,
    pub moved: usize,
    /// Fichiers gardés ici et qui ne sont plus sur le disque.
    pub gone: usize,
    pub copied: u64,
    pub ms: u64,
    /// Faux : arrêté avant la fin.
    pub complete: bool,
    pub bad: usize,
    sum: u64,
    /// Rien n'a changé depuis ce passage : c'est sa liste qui sert.
    like: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
struct Card {
    id: String,
    name: String,
    created: u64,
    /// Un passage a commencé et n'est pas allé au bout.
    open: bool,
    runs: Vec<Head>,
}

#[derive(Serialize, Deserialize, Default)]
struct First {
    head: Head,
    failed: Vec<(String, String)>,
}

fn card(home: &Path) -> Option<Card> {
    serde_json::from_value::<Card>(crate::read_settings(&home.join(CARD))).ok().filter(|c| !c.id.is_empty())
}

fn save_card(home: &Path, c: &Card) -> R<()> {
    crate::write_settings(&home.join(CARD), &serde_json::to_value(c).map_err(|e| e.to_string())?)
}

fn homes(disk: &Path) -> Vec<(PathBuf, Card)> {
    fs::read_dir(disk.join(HOME)).into_iter().flatten().flatten().filter_map(|e| Some((e.path(), card(&e.path())?))).collect()
}

fn run_path(home: &Path, id: &str) -> PathBuf {
    home.join(RUNS).join(format!("{id}.jsonl"))
}

/// La première ligne d'un passage : ses chiffres, et ce qui n'a pas pu être copié.
fn first_line(home: &Path, id: &str) -> Option<First> {
    let mut l = String::new();
    std::io::BufReader::new(fs::File::open(run_path(home, id)).ok()?).read_line(&mut l).ok()?;
    serde_json::from_str::<First>(&l).ok().filter(|x| x.head.id == id)
}

/// Un passage écrit juste avant une coupure, pas encore dans la fiche.
fn missed_runs(home: &Path, c: &mut Card) {
    for e in fs::read_dir(home.join(RUNS)).into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        let Some(id) = n.strip_suffix(".jsonl").filter(|id| !n.starts_with("._") && !c.runs.iter().any(|r| r.id == *id)) else { continue };
        c.runs.extend(first_line(home, id).map(|x| x.head));
    }
    c.runs.sort_by_key(|r| r.date);
}

/// Les fichiers du disque à ce passage.
fn listed(home: &Path, run: &str) -> R<Arc<Vec<Rec>>> {
    static LAST: Mutex<Option<(PathBuf, Arc<Vec<Rec>>)>> = Mutex::new(None);
    let mut c = card(home).ok_or("sauvegarde introuvable : le disque est peut-être débranché")?;
    if !c.runs.iter().any(|r| r.id == run) {
        missed_runs(home, &mut c);
    }
    let id = c.runs.iter().find(|r| r.id == run).map(|r| r.like.clone().unwrap_or_else(|| r.id.clone())).ok_or("cette date n'est plus dans l'historique")?;
    let p = run_path(home, &id);
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, l)) = last.as_ref().filter(|x| x.0 == p) {
        return Ok(l.clone());
    }
    let text = fs::read_to_string(&p).map_err(|e| format!("historique illisible : {e}"))?;
    let fine = |r: &Rec| r.rel.split('/').all(|c| !matches!(c, "" | "." | "..") && !(cfg!(windows) && c.contains(['\\', ':'])));
    let l = Arc::new(text.lines().skip(1).filter_map(Rec::parse).filter(fine).collect::<Vec<_>>());
    *last = Some((p, l.clone()));
    Ok(l)
}

// ---------- un seul passage à la fois ----------

static BUSY: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());
static STOPS: Mutex<Vec<(String, Arc<AtomicBool>)>> = Mutex::new(Vec::new());

struct Turn(PathBuf);

impl Turn {
    fn take(dir: PathBuf) -> R<Turn> {
        let mut b = BUSY.lock().unwrap_or_else(|e| e.into_inner());
        if b.contains(&dir) {
            return Err("Cette sauvegarde est déjà en cours. Attendez la fin, ou mettez-la en pause.".into());
        }
        b.push(dir.clone());
        Ok(Turn(dir))
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        BUSY.lock().unwrap_or_else(|e| e.into_inner()).retain(|d| *d != self.0);
    }
}

/// L'ordinateur ne se met pas en veille pendant une première copie de plusieurs heures.
struct Awake(#[cfg(target_os = "macos")] Option<std::process::Child>);

#[cfg(windows)]
fn stay_awake(on: bool) {
    #[link(name = "kernel32")]
    extern "system" {
        fn SetThreadExecutionState(flags: u32) -> u32;
    }
    // ES_CONTINUOUS, avec ou sans ES_SYSTEM_REQUIRED : vaut pour ce fil, jusqu'au prochain appel.
    unsafe { SetThreadExecutionState(0x8000_0000 | on as u32) };
}

impl Awake {
    fn new() -> Awake {
        #[cfg(windows)]
        stay_awake(true);
        Awake(
            #[cfg(target_os = "macos")]
            std::process::Command::new("/usr/bin/caffeinate").args(["-i", "-m", "-w", &std::process::id().to_string()]).spawn().ok(),
        )
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        #[cfg(windows)]
        stay_awake(false);
        #[cfg(target_os = "macos")]
        if let Some(c) = &mut self.0 {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

// ---------- comparer ----------

#[derive(Clone, Copy, PartialEq, Debug)]
enum State {
    /// Déjà là, à sa place.
    Same(usize),
    /// Même nom, même taille, autre date : le contenu dira s'il a changé.
    Check(usize),
    Todo,
    /// Illisible, ou laissé : la dernière version connue reste dans la liste du passage.
    Left,
}

struct Both {
    src: Seen,
    have: Vec<Rec>,
    /// Chemin comparable sous `Disque/` -> sa place dans `have`.
    live: HashMap<String, usize>,
    state: Vec<State>,
    /// Ce fichier gardé est aussi sur le disque, au même endroit.
    used: Vec<bool>,
    by_size: HashMap<u64, Vec<usize>>,
    /// Fichiers du disque gardés sous un autre nom : le leur se confond avec celui d'un autre.
    alias: HashMap<usize, String>,
    failed: Vec<(String, String)>,
}

/// « photo.NEF » -> « photo [2].NEF »
fn numbered(rel: &str, n: usize) -> String {
    let name = rel.rfind('/').map_or(0, |i| i + 1);
    let dot = rel[name..].rfind('.').filter(|&i| i > 0).map_or(rel.len(), |i| name + i);
    format!("{} [{n}]{}", &rel[..dot], &rel[dot..])
}

fn compare(src: &Path, home: Option<&Path>, bar: &mut Bar) -> R<Both> {
    let mut seen = Seen::default();
    walk(src, "", bar, &mut seen)?;
    seen.files.sort_by(|a, b| a.rel.cmp(&b.rel));
    let have = home.map_or(Ok(vec![]), |h| kept(h, bar))?;
    // Deux noms qu'on croit pareils : « Éloïse » écrit par un Mac et par un PC, ou une majuscule. Le deuxième est gardé sous un nom à lui.
    let mut keys: Vec<String> = seen.files.iter().map(|f| key(&f.rel)).collect();
    let all: HashSet<String> = keys.iter().cloned().collect();
    let (mut taken, mut alias) = (HashSet::with_capacity(keys.len()), HashMap::new());
    for (i, k) in keys.iter_mut().enumerate() {
        if !taken.insert(k.clone()) {
            let name = (2..).map(|n| numbered(&seen.files[i].rel, n)).find(|n| !all.contains(&key(n)) && !taken.contains(&key(n))).unwrap_or_default();
            *k = key(&name);
            taken.insert(k.clone());
            alias.insert(i, name);
        }
    }
    let pre = key(DISK) + "/";
    let live: HashMap<String, usize> = have.iter().enumerate().filter_map(|(i, r)| Some((key(&r.rel).strip_prefix(&pre)?.to_string(), i))).collect();
    let mut by_size: HashMap<u64, Vec<usize>> = HashMap::new();
    for (i, r) in have.iter().enumerate() {
        by_size.entry(r.size).or_default().push(i);
    }
    // Un décalage d'heure se voit sur beaucoup de fichiers à la fois ; un seul fichier décalé a pu changer.
    let (mut shifts, mut pairs) = (HashMap::<i64, usize>::new(), 0);
    for (f, k) in seen.files.iter().zip(&keys) {
        if let Some(r) = live.get(k).map(|&i| &have[i]).filter(|r| r.size == f.size) {
            pairs += 1;
            if let Some(q) = gap(f.time, r.time) {
                *shifts.entry(q).or_default() += 1;
            }
        }
    }
    let shifted = |q: i64| q == 0 || shifts.get(&q).is_some_and(|&n| n >= 3 && n * 10 >= pairs);
    let mut used = vec![false; have.len()];
    let state = seen.files.iter().zip(&keys).map(|(f, k)| match live.get(k) {
        Some(&i) if have[i].size == f.size => match gap(f.time, have[i].time) {
            // Des étoiles changées deux fois en deux secondes : même taille, presque la même heure.
            _ if f.size <= SMALL => if f.time == have[i].time { State::Same(i) } else { State::Check(i) },
            Some(q) if shifted(q) => State::Same(i),
            _ => State::Check(i),
        },
        _ => State::Todo,
    }).collect::<Vec<_>>();
    for s in &state {
        if let State::Same(i) | State::Check(i) = s {
            used[*i] = true;
        }
    }
    Ok(Both { src: seen, have, live, state, used, by_size, alias, failed: vec![] })
}

impl Both {
    /// Où ce fichier du disque est rangé, sous `Disque/`.
    fn place(&self, i: usize) -> &str {
        self.alias.get(&i).unwrap_or(&self.src.files[i].rel)
    }
    /// Fichiers gardés qui pourraient être celui-ci, rangé ailleurs depuis : même taille, même date.
    fn candidates(&self, f: &Rec) -> Vec<usize> {
        self.by_size.get(&f.size).into_iter().flatten().copied().filter(|&i| !self.used[i] && gap(f.time, self.have[i].time).is_some()).collect()
    }
    /// Place qu'il faut pour ce qui n'est nulle part dans la sauvegarde.
    fn need(&self) -> u64 {
        let b: u64 = self.src.files.iter().zip(&self.state).filter(|(f, s)| **s == State::Todo && self.candidates(f).is_empty()).map(|(f, _)| f.size + CLUSTER).sum();
        if b > 0 { b + SPARE } else { 0 }
    }
}

// ---------- prévoir ----------

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    first: bool,
    files: usize,
    bytes: u64,
    /// À copier (nouveaux et changés).
    todo: usize,
    todo_bytes: u64,
    changed: usize,
    moved: usize,
    free: Option<u64>,
    /// Octets qui manquent sur le disque de sauvegarde.
    missing: u64,
    unread: usize,
    links: usize,
    /// Sauvegardes d'autres disques, qui ne seront pas copiées.
    others: Vec<String>,
    /// Octets par seconde, d'après le dernier passage.
    speed: Option<u64>,
}

/// Le disque à protéger et sa fiche ; refuse une sauvegarde d'un disque sur lui-même.
fn pair(src: &Path, dst: &Path) -> R<drives::DriveConfig> {
    // Certains disques (virtuels, réseau) ne savent pas donner leur vrai chemin sous Windows.
    let real = |p: &Path| p.canonicalize().or_else(|_| fs::metadata(p).map(|_| p.to_path_buf()));
    let (a, b) = (real(src).map_err(|_| "Le disque à protéger n'est plus branché.")?, real(dst).map_err(|_| "Le disque de sauvegarde n'est plus branché.")?);
    if a.starts_with(&b) || b.starts_with(&a) {
        return Err("Un disque ne peut pas se sauvegarder sur lui-même : choisissez un autre disque.".into());
    }
    let c = drives::read_config(src).ok_or("Ce disque n'est pas encore connu de l'application : donnez-lui d'abord un nom.")?;
    if drives::read_config(dst).is_some_and(|d| d.id == c.id) {
        return Err("Ces deux disques portent la même fiche (l'un est une copie de l'autre) : choisissez un autre disque.".into());
    }
    Ok(c)
}

fn plan(src: &Path, dst: &Path, say: &mut dyn FnMut(&Progress), stop: &AtomicBool) -> R<Plan> {
    let id = pair(src, dst)?.id;
    let home = homes(dst).into_iter().find(|h| h.1.id == id);
    let mut bar = Bar::new(say, stop);
    let b = compare(src, home.as_ref().map(|h| h.0.as_path()), &mut bar)?;
    let free = fsops::free_space(dst);
    let mut p = Plan { first: home.as_ref().is_none_or(|h| h.1.runs.is_empty()), files: b.src.files.len(), bytes: b.src.files.iter().map(|f| f.size).sum(), unread: b.src.unread.len() + b.failed.len(), links: b.src.links, others: b.src.others.clone(), ..Default::default() };
    for (i, (f, s)) in b.src.files.iter().zip(&b.state).enumerate() {
        let there = b.live.contains_key(&key(b.place(i)));
        match s {
            State::Todo if !b.candidates(f).is_empty() => p.moved += 1,
            State::Todo | State::Check(_) => {
                p.todo += 1;
                p.todo_bytes += f.size;
                p.changed += there as usize;
            }
            _ => {}
        }
    }
    p.missing = free.map_or(0, |f| b.need().saturating_sub(f));
    p.free = free;
    p.speed = home.and_then(|h| h.1.runs.iter().rev().find(|r| r.copied > 1_000_000_000 && r.ms > 0).map(|r| r.copied / r.ms * 1000));
    Ok(p)
}

// ---------- sauvegarder ----------

enum Halt {
    Pause,
    Fail(String),
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub head: Head,
    pub paused: bool,
    pub failed: Vec<(String, String)>,
    pub links: usize,
}

struct Run<'a> {
    src: PathBuf,
    id: String,
    name: String,
    home: PathBuf,
    when: String,
    b: Both,
    bar: Bar<'a>,
    /// Fermé avant de réécrire les empreintes : Windows ne remplace pas un fichier ouvert sur un disque exFAT.
    log: Option<fs::File>,
    /// Fichiers et octets notés depuis la dernière mise à l'abri des empreintes.
    unsaved: (usize, u64),
    head: Head,
    /// Numéro des copies dans « En cours ».
    temp: usize,
}

impl Run<'_> {
    /// Un fichier a échoué : lui seul (on continue), ou tout le passage ?
    fn because(&self, e: String, size: u64) -> Result<String, Halt> {
        if self.bar.stop.load(Relaxed) {
            return Err(Halt::Pause);
        }
        let gone = |n: &str| Halt::Fail(format!("« {n} » a été débranché. Rien n'est perdu : rebranchez-le, la sauvegarde continuera où elle s'est arrêtée."));
        if drives::read_config(&self.src).is_none_or(|c| c.id != self.id) {
            return Err(gone(&self.name));
        }
        if card(&self.home).is_none() {
            return Err(gone("Le disque de sauvegarde"));
        }
        room(&self.home, size + CLUSTER).map_err(Halt::Fail)?;
        Ok(plain(&e))
    }

    fn fail(&mut self, i: usize, why: String) {
        self.b.state[i] = State::Left;
        self.b.failed.push((self.b.src.files[i].rel.clone(), why));
    }

    fn note(&mut self, j: usize) {
        // Une ligne perdue se recalcule au prochain passage.
        let Some(log) = &mut self.log else { return };
        let _ = log.write_all(self.b.have[j].line().as_bytes());
        self.unsaved = (self.unsaved.0 + 1, self.unsaved.1 + self.b.have[j].size);
        if self.unsaved.0 >= FLUSH.0 || self.unsaved.1 >= FLUSH.1 {
            let _ = fsops::flush(log);
            self.unsaved = (0, 0);
        }
    }

    /// Change un fichier gardé de place dans la sauvegarde. La place visée est libre.
    fn shift(&mut self, j: usize, rel: String) -> std::io::Result<()> {
        let (from, to) = (at(&self.home, &self.b.have[j].rel), at(&self.home, &rel));
        if let Some(d) = to.parent() {
            fs::create_dir_all(d)?;
        }
        corbeille::patient(&from, &to)?;
        // Les dossiers que ce départ laisse vides ; `remove_dir` refuse les autres.
        let top = [self.home.join(DISK), self.home.join(OLD)];
        for d in from.ancestors().skip(1).take_while(|d| !top.iter().any(|t| t == d)) {
            if fs::remove_dir(d).is_err() {
                break;
            }
        }
        self.b.have[j].rel = rel;
        self.note(j);
        Ok(())
    }

    /// L'ancienne version va dans « Anciennes versions » : rien n'est écrasé.
    fn set_aside(&mut self, k: &str) -> std::io::Result<()> {
        let Some(j) = self.b.live.get(k).copied() else { return Ok(()) };
        let rel = self.b.have[j].rel.strip_prefix(DISK).unwrap_or_default().to_string();
        let want = at(&self.home, &format!("{OLD}/{}{rel}", self.when));
        let free = fsops::unique(want.clone());
        let mut to = format!("{OLD}/{}{rel}", self.when);
        if free != want {
            let n = free.file_name().unwrap_or_default().to_string_lossy().into_owned();
            to = format!("{}/{n}", to.rsplit_once('/').map_or("", |x| x.0));
        }
        self.shift(j, to)?;
        self.b.live.remove(k);
        Ok(())
    }

    /// Libère la place d'un fichier, même quand un dossier a pris le nom d'un fichier, ou l'inverse.
    fn make_way(&mut self, rel: &str) -> std::io::Result<()> {
        let k = key(rel);
        let mut way: Vec<String> = k.match_indices('/').map(|(i, _)| k[..i].to_string()).collect();
        way.push(k.clone());
        for d in way {
            self.set_aside(&d)?;
        }
        let dir = at(&self.home, &format!("{DISK}/{rel}"));
        if dir.is_dir() {
            let pre = k + "/";
            let under: Vec<String> = self.b.live.keys().filter(|x| x.starts_with(&pre)).cloned().collect();
            for x in under {
                self.set_aside(&x)?;
            }
            // Ne reste que des dossiers vides : `remove_dir` ne supprime rien d'autre.
            fn hollow(d: &Path) -> std::io::Result<()> {
                for e in fs::read_dir(d)?.flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())) {
                    hollow(&e.path())?;
                }
                fs::remove_dir(d)
            }
            if dir.is_dir() {
                hollow(&dir)?;
            }
        }
        Ok(())
    }

    fn settle(&mut self, i: usize, j: usize) {
        self.b.state[i] = State::Same(j);
        self.b.used[j] = true;
        self.b.live.insert(key(self.b.place(i)), j);
    }

    /// Même nom et même taille : le contenu dit s'il a changé. Empreinte perdue dans une coupure : recalculée,
    /// et comparée à l'original, car la coupure a pu abîmer la copie sans changer sa taille.
    fn check(&mut self, i: usize) -> Result<(), Halt> {
        let (f, st) = (self.b.src.files[i].clone(), self.b.state[i]);
        let j = match st {
            State::Check(j) => j,
            State::Same(j) if self.b.have[j].hash.is_none() => j,
            _ => return Ok(()),
        };
        let from = self.bar.half;
        self.bar.p.name = f.rel.clone();
        let kept = at(&self.home, &self.b.have[j].rel);
        if self.b.have[j].hash.is_none() {
            match self.bar.hash(&kept) {
                Ok(h) => self.b.have[j].hash = Some(h),
                // La copie ne se relit plus : elle sera refaite.
                Err(e) => {
                    self.because(e, 0)?;
                    self.b.used[j] = false;
                    self.b.state[i] = State::Todo;
                }
            }
            self.note(j);
        }
        if self.b.state[i] != State::Todo {
            match self.bar.hash(&at_source(&self.src, &f.rel)) {
                Ok(h) if Some(h) == self.b.have[j].hash => {
                    if let Ok(x) = fs::File::options().write(true).open(&kept) {
                        let _ = x.set_modified(std::time::UNIX_EPOCH + Duration::from_millis(f.time));
                    }
                    self.b.have[j].time = f.time;
                    self.note(j);
                    self.settle(i, j);
                }
                Ok(_) => {
                    self.b.used[j] = false;
                    self.b.state[i] = State::Todo;
                }
                Err(e) => {
                    let e = self.because(e, 0)?;
                    self.fail(i, e);
                }
            }
        }
        self.bar.past(from, f.size);
        Ok(())
    }

    /// Le même fichier est déjà gardé, sous un autre nom ou dans un autre dossier : on le change de place.
    fn moved(&mut self, i: usize) -> Result<(), Halt> {
        let f = self.b.src.files[i].clone();
        let from = self.bar.half;
        self.bar.p.name = f.rel.clone();
        let h = match self.bar.hash(&at_source(&self.src, &f.rel)) {
            Ok(h) => h,
            Err(e) => {
                let e = self.because(e, 0)?;
                self.fail(i, e);
                self.bar.past(from, f.size);
                return Ok(());
            }
        };
        let place = self.b.place(i).to_string();
        for j in self.b.candidates(&f) {
            if self.b.have[j].hash.is_none() {
                match self.bar.hash(&at(&self.home, &self.b.have[j].rel)) {
                    Ok(x) => self.b.have[j].hash = Some(x),
                    Err(e) => {
                        self.because(e, 0)?;
                        continue;
                    }
                }
                self.note(j);
            }
            if self.b.have[j].hash != Some(h) {
                continue;
            }
            let was = key(&self.b.have[j].rel);
            let done = self.make_way(&place).and_then(|_| self.shift(j, format!("{DISK}/{place}")));
            if let Err(e) = done {
                let e = self.because(e.to_string(), 0)?;
                self.fail(i, e);
                break;
            }
            if let Some(w) = was.strip_prefix(&(key(DISK) + "/")).filter(|w| self.b.live.get(*w) == Some(&j)) {
                self.b.live.remove(w);
            }
            self.settle(i, j);
            self.head.moved += 1;
            break;
        }
        self.bar.past(from, f.size);
        Ok(())
    }

    fn copy(&mut self, i: usize) -> Result<(), Halt> {
        let f = self.b.src.files[i].clone();
        let from = self.bar.half;
        self.bar.p.name = f.rel.clone();
        let src = at_source(&self.src, &f.rel);
        self.temp += 1;
        let tmp = self.home.join(TEMP).join(self.temp.to_string());
        let bar = &mut self.bar;
        let got = copy_watched(&src, &tmp, &mut |n| bar.tick(n)).and_then(|(n, h)| {
            // Un fichier en train de s'écrire (export, montage) : sa copie serait bancale.
            let now = fs::metadata(&src).map_err(|e| e.to_string())?;
            if n != f.size || now.len() != f.size || scan::ms(now.modified()) != f.time {
                return Err("il a changé pendant la copie : il sera repris au prochain passage".into());
            }
            Ok(h)
        });
        let place = self.b.place(i).to_string();
        let was = self.b.live.contains_key(&key(&place));
        let rel = format!("{DISK}/{place}");
        let done = got.and_then(|h| {
            // Vérifiée avant de toucher à l'ancienne version : une coupure ici laisse l'une ou l'autre.
            self.make_way(&place).and_then(|_| {
                let to = at(&self.home, &rel);
                fs::create_dir_all(to.parent().unwrap_or(&self.home))?;
                corbeille::patient(&tmp, &to)
            }).map_err(|e| e.to_string())?;
            Ok(h)
        });
        match done {
            Ok(h) => {
                let j = self.b.have.len();
                self.b.have.push(Rec { rel, hash: Some(h), ..f.clone() });
                self.b.used.push(true);
                self.note(j);
                self.settle(i, j);
                self.head.copied += f.size;
                if was { self.head.changed += 1 } else { self.head.new += 1 }
            }
            Err(e) => {
                let _ = fs::remove_file(&tmp);
                let e = self.because(e, f.size)?;
                self.fail(i, e);
            }
        }
        self.bar.past(from, f.size);
        Ok(())
    }

    fn work(&mut self) -> Result<(), Halt> {
        let n = self.b.src.files.len();
        let sum = |b: &Both, l: &[usize]| l.iter().map(|&i| b.src.files[i].size).sum::<u64>();
        let list: Vec<usize> = (0..n).filter(|&i| match self.b.state[i] {
            State::Check(_) => true,
            State::Same(j) => self.b.have[j].hash.is_none(),
            _ => false,
        }).collect();
        self.step("verifie", list.len(), sum(&self.b, &list));
        for i in list {
            self.check(i)?;
        }
        room(&self.home, self.b.need()).map_err(Halt::Fail)?;
        // Ce qui a seulement changé de place d'abord : c'est rapide, et rien n'est recopié.
        let list: Vec<usize> = (0..n).filter(|&i| self.b.state[i] == State::Todo && !self.b.candidates(&self.b.src.files[i]).is_empty()).collect();
        self.step("range", list.len(), sum(&self.b, &list));
        for i in list {
            self.moved(i)?;
        }
        let list: Vec<usize> = (0..n).filter(|&i| self.b.state[i] == State::Todo).collect();
        self.step("copie", list.len(), sum(&self.b, &list));
        for i in list {
            if self.bar.stop.load(Relaxed) {
                return Err(Halt::Pause);
            }
            self.copy(i)?;
        }
        for d in &self.b.src.empty {
            let _ = fs::create_dir_all(at(&self.home, &format!("{DISK}/{d}")));
        }
        Ok(())
    }

    fn step(&mut self, step: &'static str, files: usize, total: u64) {
        self.bar.half = 0;
        self.bar.p = Progress { step, total_files: files, total, name: String::new(), files: 0, done: 0, ..self.bar.p.clone() };
        self.bar.tick(0);
    }

    /// Écrit le passage dans l'historique, puis la fiche et les empreintes.
    fn finish(&mut self, complete: bool, t0: Instant) -> R<()> {
        self.log = None;
        let b = &self.b;
        let mut list: Vec<Rec> = Vec::with_capacity(b.src.files.len());
        let mut now = HashSet::new();
        for (i, (f, s)) in b.src.files.iter().zip(&b.state).enumerate() {
            let k = key(b.place(i));
            match s {
                State::Same(j) => list.push(Rec { hash: b.have[*j].hash, ..f.clone() }),
                // Pas (encore) copié : la dernière version connue.
                _ => list.extend(b.live.get(&k).map(|&j| Rec { rel: f.rel.clone(), ..b.have[j].clone() })),
            }
            now.insert(k);
        }
        for (d, _) in &b.src.unread {
            let d = key(d);
            for (k, &j) in b.live.iter().filter(|(k, _)| below(k, &d)) {
                list.push(Rec { rel: b.have[j].rel[DISK.len() + 1..].to_string(), ..b.have[j].clone() });
                now.insert(k.clone());
            }
        }
        list.sort_by(|a, b| a.rel.cmp(&b.rel));
        list.dedup_by(|a, b| a.rel == b.rel);
        let lines: String = list.iter().map(Rec::line).collect();
        let mut c = card(&self.home).ok_or("le disque de sauvegarde ne répond plus")?;
        let h = &mut self.head;
        h.files = list.len();
        h.bytes = list.iter().map(|r| r.size).sum();
        h.gone = b.live.keys().filter(|k| !now.contains(*k)).count();
        h.ms = t0.elapsed().as_millis() as u64;
        h.complete = complete;
        h.bad = b.failed.len() + b.src.unread.len();
        h.sum = xxhash_rust::xxh3::xxh3_64(lines.as_bytes());
        // Arrêté avant d'avoir rien fait : pas de ligne de plus dans l'historique.
        if complete || h.new + h.changed + h.moved > 0 {
            h.like = c.runs.last().filter(|l| l.sum == h.sum).map(|l| l.like.clone().unwrap_or_else(|| l.id.clone()));
            let first = First { head: h.clone(), failed: b.failed.iter().chain(&b.src.unread).take(2000).cloned().collect() };
            let text = serde_json::to_string(&first).map_err(|e| e.to_string())? + "\n" + if h.like.is_some() { "" } else { &lines };
            let p = run_path(&self.home, &h.id);
            crate::write_safe(&p.with_extension("s8tmp"), &p, text.as_bytes())?;
            c.runs.push(h.clone());
        }
        c.open = !complete;
        c.name = self.name.clone();
        save_card(&self.home, &c)?;
        // Seulement pour raccourcir ce fichier : ses lignes ajoutées au fil du passage suffisent.
        let all: String = b.have.iter().filter(|r| r.hash.is_some()).map(Rec::line).collect();
        let p = index_path(&self.home);
        let _ = crate::write_safe(&p.with_extension("s8tmp"), &p, all.as_bytes());
        Ok(())
    }
}

/// Sur le disque d'origine, la fiche garde son nom.
fn at_source(src: &Path, rel: &str) -> PathBuf {
    rel.split('/').fold(src.to_path_buf(), |p, c| p.join(c))
}

fn run(src: &Path, dst: &Path, when: &str, say: &mut dyn FnMut(&Progress), stop: &AtomicBool) -> R<Outcome> {
    let cfg = pair(src, dst)?;
    let _turn = Turn::take(dst.join(&cfg.id))?;
    let _awake = Awake::new();
    let t0 = Instant::now();
    let write = |e: std::io::Error| format!("Impossible d'écrire sur le disque de sauvegarde : {e}");
    let (home, mut c) = match homes(dst).into_iter().find(|h| h.1.id == cfg.id) {
        Some(h) => h,
        None => {
            let n = sanitize(&cfg.name);
            let home = fsops::unique(dst.join(HOME).join(if n.is_empty() { DISK } else { &n }));
            fs::create_dir_all(&home).map_err(write)?;
            (home, Card { id: cfg.id.clone(), created: projects::now(), ..Default::default() })
        }
    };
    missed_runs(&home, &mut c);
    c.open = true;
    c.name = cfg.name.clone();
    save_card(&home, &c)?;
    // Seulement des copies pas finies : ce qui est vérifié n'y reste jamais.
    let _ = fs::remove_dir_all(home.join(TEMP));
    for d in [DISK, TEMP, RUNS] {
        fs::create_dir_all(home.join(d)).map_err(write)?;
    }
    let base = Some(sanitize(when)).filter(|w| !w.is_empty()).unwrap_or_else(|| ymd(projects::now()));
    let free = |w: &String| !c.runs.iter().any(|r| r.id == *w) && !run_path(&home, w).exists() && !home.join(OLD).join(w).exists();
    let when = std::iter::once(base.clone()).chain((2..).map(|i| format!("{base} ({i})"))).find(free).unwrap_or(base);
    let mut bar = Bar::new(say, stop);
    let b = match compare(src, Some(&home), &mut bar) {
        Err(e) if e == files::STOPPED => return Ok(Outcome { paused: true, ..Default::default() }),
        x => x?,
    };
    // Débranché pendant la lecture : des dossiers entiers manqueraient à la liste.
    if drives::read_config(src).is_none_or(|x| x.id != cfg.id) {
        return Err(format!("« {} » a été débranché. Rien n'est perdu : rebranchez-le, puis recommencez.", cfg.name));
    }
    let mut log = fs::File::options().create(true).append(true).open(index_path(&home)).map_err(write)?;
    // Après une ligne coupée par une panne.
    log.write_all(b"\n").map_err(write)?;
    let head = Head { id: when.clone(), date: projects::now(), ..Default::default() };
    let mut r = Run { src: src.to_path_buf(), id: cfg.id, name: cfg.name, home, when, b, bar, log: Some(log), unsaved: (0, 0), head, temp: 0 };
    let end = r.work();
    // Débranché : rien à écrire, le prochain passage relit les disques.
    let noted = r.finish(end.is_ok(), t0);
    let _ = fs::remove_dir(r.home.join(TEMP));
    if let Err(Halt::Fail(e)) = end {
        return Err(e);
    }
    noted?;
    let mut failed = r.b.failed;
    failed.extend(r.b.src.unread);
    Ok(Outcome { head: r.head, paused: end.is_err(), failed, links: r.b.src.links })
}

// ---------- regarder et reprendre ----------

#[derive(Serialize, Debug)]
pub struct Item {
    name: String,
    path: String,
    dir: bool,
    files: usize,
    size: u64,
    time: u64,
}

/// Ce que le disque contenait dans ce dossier, à ce passage.
fn browse(home: &Path, run: &str, path: &str) -> R<Vec<Item>> {
    let (l, k) = (listed(home, run)?, key(path));
    let mut dirs: BTreeMap<String, Item> = BTreeMap::new();
    let mut out = Vec::new();
    for f in l.iter() {
        let fk = key(&f.rel);
        if fk == k || !below(&fk, &k) {
            continue;
        }
        let depth = if path.is_empty() { 0 } else { path.split('/').count() };
        let c: Vec<&str> = f.rel.split('/').collect();
        let (name, full) = (c[depth].to_string(), c[..=depth].join("/"));
        if c.len() == depth + 1 {
            out.push(Item { name, path: full, dir: false, files: 1, size: f.size, time: f.time });
            continue;
        }
        let d = dirs.entry(key(&name)).or_insert(Item { name, path: full, dir: true, files: 0, size: 0, time: 0 });
        d.files += 1;
        d.size += f.size;
        d.time = d.time.max(f.time);
    }
    out.sort_by_key(|i| key(&i.name));
    Ok(dirs.into_values().chain(out).collect())
}

#[derive(Serialize, Default, Debug)]
pub struct Restored {
    copied: usize,
    /// Déjà là, identiques.
    there: usize,
    /// Un autre fichier portait ce nom : remis à côté, sous « nom (2) ».
    beside: Vec<String>,
    failed: Vec<(String, String)>,
    bytes: u64,
    dest: String,
}

/// Remet un fichier ou un dossier (tout, si `path` est vide) tel qu'à ce passage. `whole` : à sa place depuis
/// la racine du disque ; sinon directement dans `dest`. Ne remplace jamais un fichier différent.
fn restore(home: &Path, run: &str, path: &str, dest: &Path, whole: bool, say: &mut dyn FnMut(&Progress), stop: &AtomicBool) -> R<Restored> {
    let cards = card(home).ok_or("sauvegarde introuvable : le disque est peut-être débranché")?;
    let _turn = Turn::take(home.parent().and_then(Path::parent).unwrap_or(home).join(&cards.id))?;
    let _awake = Awake::new();
    let k = key(path);
    let all = listed(home, run)?;
    let cut = if whole { 0 } else { path.rfind('/').map_or(0, |i| path[..i].split('/').count()) };
    // La fiche d'identité ne revient que sur un disque neuf, remis en entier : deux disques ne doivent pas avoir la même.
    let mark = path.is_empty() && clients::is_disk(dest) && !drives::marker_path(dest).exists();
    let list: Vec<(&Rec, PathBuf)> = all.iter().filter(|f| below(&key(&f.rel), &k) && (!is_marker(&f.rel) || (mark && f.rel.matches('/').count() == 1)))
        .map(|f| (f, f.rel.split('/').skip(cut).fold(dest.to_path_buf(), |p, c| p.join(c)))).collect();
    if list.is_empty() {
        return Err("rien à remettre ici".into());
    }
    let fits = |p: &Path, f: &Rec| fs::metadata(p).is_ok_and(|m| m.is_file() && m.len() == f.size);
    let taken = |p: &PathBuf| fs::symlink_metadata(p).is_ok();
    let need: u64 = list.iter().filter(|(f, to)| !fsops::names(to).take_while(taken).any(|p| fits(&p, f))).map(|(f, _)| f.size + CLUSTER).sum();
    fsops::room(dest, need)?;
    let mut by: HashMap<(u64, u64), Vec<String>> = HashMap::new();
    for r in index(home).into_values() {
        by.entry((r.size, r.hash.unwrap_or(0))).or_default().push(r.rel);
    }
    let mut out = Restored { dest: dest.to_string_lossy().into_owned(), ..Default::default() };
    let mut bar = Bar::new(say, stop);
    bar.p = Progress { step: "copie", total_files: list.len(), total: list.iter().map(|x| x.0.size).sum(), ..bar.p };
    let mut found: Option<Vec<Rec>> = None;
    for (f, to) in list {
        let from = bar.half;
        bar.p.name = f.rel.clone();
        let there = taken(&to);
        // Déjà là, ou déjà remis à côté (« nom (2) ») par un essai arrêté en route.
        if f.hash.is_some() && fsops::names(&to).take_while(taken).any(|p| !stop.load(Relaxed) && fits(&p, f) && bar.hash(&p).ok() == f.hash) {
            out.there += 1;
            bar.past(from, f.size);
            continue;
        }
        bar.half = from;
        let target = fsops::unique(to);
        let mut why = "introuvable dans la sauvegarde".to_string();
        let mut done = false;
        let mut places: Vec<String> = f.hash.and_then(|h| by.get(&(f.size, h))).cloned().unwrap_or_default();
        places.push(format!("{DISK}/{}", f.rel));
        // Deuxième essai, seulement si besoin : tous les fichiers gardés de cette taille, sans empreinte connue.
        for again in [false, true] {
            if again {
                if found.is_none() {
                    found = Some(kept(home, &mut Bar::new(&mut |_| {}, stop)).unwrap_or_default());
                }
                places = found.iter().flatten().filter(|r| r.size == f.size && (r.hash.is_none() || r.hash == f.hash)).map(|r| r.rel.clone()).filter(|r| !places.contains(r)).collect();
            }
            for p in &places {
                let Some(src) = resolve(home, p).filter(|s| fs::metadata(s).is_ok_and(|m| m.len() == f.size)) else { continue };
                let made = fs::create_dir_all(target.parent().unwrap_or(dest)).map_err(|e| e.to_string()).and_then(|_| copy_watched(&src, &target, &mut |n| bar.tick(n)));
                match made {
                    Ok((_, h)) if f.hash.is_none_or(|x| x == h) => done = true,
                    Ok(_) => {
                        let _ = fs::remove_file(&target);
                        why = "la copie gardée est abîmée".into();
                    }
                    Err(e) => why = plain(&e),
                }
                if done || stop.load(Relaxed) {
                    break;
                }
            }
            if done || stop.load(Relaxed) {
                break;
            }
        }
        if stop.load(Relaxed) && !done {
            return Err(format!("Arrêté : {} fichiers remis, le reste est toujours dans la sauvegarde.", out.copied));
        }
        if done {
            out.copied += 1;
            out.bytes += f.size;
            if there {
                out.beside.push(target.to_string_lossy().into_owned());
            }
        } else {
            out.failed.push((f.rel.clone(), why));
            // Disque débranché : inutile d'essayer les milliers d'autres.
            if card(home).is_none() || !dest.exists() {
                return Err(format!("Un disque a été débranché : {} fichiers remis. Rebranchez-le, puis recommencez : ce qui est déjà remis ne sera pas recopié.", out.copied));
            }
        }
        bar.past(from, f.size);
    }
    Ok(out)
}

// ---------- commandes ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    home: String,
    /// Le disque qui reçoit.
    archive: String,
    id: String,
    name: String,
    /// Le disque protégé, s'il est branché.
    source: Option<String>,
    open: bool,
    running: bool,
    runs: Vec<Head>,
}

#[tauri::command]
pub async fn sauvegarde_list() -> R<Vec<Backup>> {
    crate::blocking(|| {
        let vols = drives::volumes();
        let text = |p: &Path| p.to_string_lossy().into_owned();
        let mut out = Vec::new();
        for v in &vols {
            for (home, mut c) in homes(Path::new(&v.path)) {
                let running = BUSY.lock().unwrap_or_else(|e| e.into_inner()).contains(&Path::new(&v.path).join(&c.id));
                if c.open && !running {
                    missed_runs(&home, &mut c);
                }
                let source = vols.iter().find(|s| s.path != v.path && s.config.as_ref().is_some_and(|x| x.id == c.id)).map(|s| s.path.clone());
                out.push(Backup { home: text(&home), archive: v.path.clone(), id: c.id, name: c.name, source, open: c.open, running, runs: c.runs });
            }
        }
        Ok(out)
    })
    .await
}

/// Lance `f` avec son avancement et son bouton d'arrêt.
async fn job<T: Send + 'static>(app: AppHandle, id: String, f: impl FnOnce(&mut dyn FnMut(&Progress), &AtomicBool) -> R<T> + Send + 'static) -> R<T> {
    crate::blocking(move || {
        files::set_job(&id);
        let stop = Arc::new(AtomicBool::new(false));
        STOPS.lock().unwrap_or_else(|e| e.into_inner()).push((id.clone(), stop.clone()));
        let (mut last, mut step) = (Instant::now(), "");
        let r = f(&mut |p| {
            if p.step != step || last.elapsed().as_millis() > 150 {
                (last, step) = (Instant::now(), p.step);
                let _ = app.emit("copy-progress", p);
            }
        }, &stop);
        STOPS.lock().unwrap_or_else(|e| e.into_inner()).retain(|s| s.0 != id);
        r
    })
    .await
}

fn two_disks(src: &str, dst: &str) -> R<(PathBuf, PathBuf)> {
    let (a, b) = (PathBuf::from(src), PathBuf::from(dst));
    diskorg::refuse_system(&a)?;
    diskorg::refuse_system(&b)?;
    if clients::same_disk(&a, &b) {
        return Err("Un disque ne peut pas se sauvegarder sur lui-même : choisissez un autre disque.".into());
    }
    Ok((a, b))
}

#[tauri::command]
pub async fn sauvegarde_plan(app: AppHandle, source: String, archive: String, job: String) -> R<Plan> {
    self::job(app, job, move |say, stop| {
        let (a, b) = two_disks(&source, &archive)?;
        plan(&a, &b, say, stop)
    })
    .await
}

/// `when` : le moment, à l'heure de l'ordinateur ; c'est le nom du passage et du dossier des anciennes versions.
#[tauri::command]
pub async fn sauvegarde_run(app: AppHandle, source: String, archive: String, when: String, job: String) -> R<Outcome> {
    self::job(app, job, move |say, stop| {
        let (a, b) = two_disks(&source, &archive)?;
        // Un rangement du disque attend la fin : les fichiers ne bougent pas pendant qu'on les copie.
        let _use = diskorg::use_guard(&[&a, &b])?;
        run(&a, &b, &when, say, stop)
    })
    .await
}

#[tauri::command]
pub fn sauvegarde_stop(job: String) {
    for s in STOPS.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|s| s.0 == job) {
        s.1.store(true, Relaxed);
    }
}

#[tauri::command]
pub async fn sauvegarde_browse(home: String, run: String, path: String) -> R<Vec<Item>> {
    crate::blocking(move || browse(Path::new(&home), &run, &path)).await
}

/// Ce que ce passage n'a pas pu copier, et pourquoi.
#[tauri::command]
pub async fn sauvegarde_failed(home: String, run: String) -> R<Vec<(String, String)>> {
    crate::blocking(move || first_line(Path::new(&home), &run).map(|f| f.failed).ok_or("liste introuvable : le disque est peut-être débranché".into())).await
}

/// `dest` : un dossier choisi ; sans lui, à sa place sur le disque d'origine.
#[tauri::command]
pub async fn sauvegarde_restore(app: AppHandle, home: String, run: String, path: String, dest: Option<String>, job: String) -> R<Restored> {
    self::job(app, job, move |say, stop| {
        let home = Path::new(&home);
        let to = match &dest {
            Some(d) => PathBuf::from(d),
            None => {
                let id = card(home).ok_or("sauvegarde introuvable : le disque est peut-être débranché")?.id;
                drives::mounted().into_iter().map(|m| m.1).find(|p| !home.starts_with(p) && drives::read_config(p).is_some_and(|c| c.id == id)).ok_or("Le disque d'origine n'est pas branché : branchez-le, ou choisissez un dossier.")?
            }
        };
        let _use = diskorg::use_guard(&[&to])?;
        restore(home, &run, &path, &to, dest.is_none() || path.is_empty(), say, stop)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::UNIX_EPOCH;

    const T0: u64 = 1_780_000_000_000;

    struct Lab {
        dir: PathBuf,
        a: PathBuf,
        b: PathBuf,
    }

    impl Drop for Lab {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn lab(tag: &str) -> Lab {
        let dir = std::env::temp_dir().join(format!("s8-sauvegarde-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let (a, b) = (dir.join("travail"), dir.join("archive"));
        for d in [&a, &b] {
            fs::create_dir_all(d).unwrap();
        }
        drives::register(&a, "Mon Disque", "baladeur").unwrap();
        drives::register(&b, "Archive", "archive").unwrap();
        // Deux fiches créées dans la même milliseconde gardent deux numéros : le chemin en fait partie.
        assert_ne!(drives::read_config(&a).unwrap().id, drives::read_config(&b).unwrap().id);
        Lab { dir, a, b }
    }

    fn put(root: &Path, rel: &str, data: &str, time: u64) {
        let p = at_source(root, rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, data).unwrap();
        fs::File::options().write(true).open(&p).unwrap().set_modified(UNIX_EPOCH + Duration::from_millis(time)).unwrap();
    }

    fn read(p: &Path) -> Option<String> {
        fs::read_to_string(p).ok()
    }

    impl Lab {
        fn try_run(&self, when: &str) -> R<Outcome> {
            run(&self.a, &self.b, when, &mut |_| {}, &AtomicBool::new(false))
        }
        fn run(&self, when: &str) -> Outcome {
            let o = self.try_run(when).unwrap();
            assert!(!o.paused && o.head.complete, "{o:?}");
            o
        }
        fn home(&self) -> PathBuf {
            self.b.join(HOME).join("Mon Disque")
        }
        fn saved(&self, rel: &str) -> Option<String> {
            read(&at(&self.home().join(DISK), rel))
        }
        /// Tous les contenus gardés, où qu'ils soient.
        fn contents(&self) -> std::collections::BTreeSet<String> {
            let (stop, mut say) = (AtomicBool::new(false), |_: &Progress| {});
            kept(&self.home(), &mut Bar::new(&mut say, &stop)).unwrap().iter().filter_map(|r| read(&at(&self.home(), &r.rel))).collect()
        }
    }

    fn counts(o: &Outcome) -> (usize, usize, usize, usize) {
        (o.head.new, o.head.changed, o.head.moved, o.failed.len())
    }

    #[test]
    fn first_copy_then_nothing_to_do() {
        let l = lab("premiere");
        put(&l.a, "CLIENTS/Léa/PHOTOS/Shooting 1/RAW/Lea_0001.NEF", "brut 1", T0);
        put(&l.a, "CLIENTS/Léa/PHOTOS/Shooting 1/RAW/Lea_0001.xmp", "5 étoiles", T0 + 5);
        put(&l.a, "CLIENTS/Léa/PHOTOS/Shooting 1/.planche.json", "{}", T0);
        put(&l.a, "retouches pas concerné/a.tif", "tif", T0);
        for junk in ["$RECYCLE.BIN/x.NEF", "System Volume Information/x", ".Trashes/501/x", ".Spotlight-V100/x", ".fseventsd/x", ".planche/corbeille/17/x.NEF", "CLIENTS/._Lea", "CLIENTS/.DS_Store", "SAUVEGARDES studio 8/Autre/Disque/x.NEF"] {
            put(&l.a, junk, "à laisser", T0);
        }
        put(&l.a, "SAUVEGARDES studio 8/Autre/sauvegarde.json", "{}", T0);
        fs::create_dir_all(l.a.join("CLIENTS/Awa/SELECTION")).unwrap();

        let stop = AtomicBool::new(false);
        let p = plan(&l.a, &l.b, &mut |_| {}, &stop).unwrap();
        // Les quatre fichiers et la fiche du disque.
        assert_eq!((p.first, p.files, p.todo, p.moved, p.missing), (true, 5, 5, 0, 0));
        assert_eq!(p.others, ["Autre"], "et c'est dit");
        assert!(!l.b.join(HOME).exists(), "regarder n'écrit rien");

        let o = l.run("2027-01-02 18h30");
        assert_eq!(counts(&o), (5, 0, 0, 0));
        assert_eq!(l.saved("CLIENTS/Léa/PHOTOS/Shooting 1/RAW/Lea_0001.xmp").as_deref(), Some("5 étoiles"));
        assert!(l.saved("CLIENTS/Léa/PHOTOS/Shooting 1/.planche.json").is_some() && l.home().join("Disque/CLIENTS/Awa/SELECTION").is_dir());
        assert!(!l.contents().contains("à laisser"));
        // Ce dossier n'est jamais pris pour le disque lui-même, ni rangé, ni modifié.
        assert!(!drives::marker_path(&l.home().join(DISK)).exists());
        assert!(drives::check_off_limits(&[l.home()]).unwrap_err().contains("sauvegarde"));
        assert!(diskorg::skip_dir(HOME) && !crate::shoots::subdirs(&l.b).iter().any(|d| d.ends_with(HOME)));
        assert!(diskorg::use_guard(&[l.home().join("Disque/CLIENTS")]).is_err() && diskorg::use_guard(&[&l.b]).is_ok());

        let o = l.run("2027-01-03 09h00");
        assert_eq!((counts(&o), o.head.copied, o.head.files), ((0, 0, 0, 0), 0, 5));
        // Liste identique : elle n'est pas écrite deux fois, et se lit quand même.
        assert_eq!(fs::read_to_string(run_path(&l.home(), "2027-01-03 09h00")).unwrap().lines().count(), 1);
        assert_eq!(listed(&l.home(), "2027-01-03 09h00").unwrap().len(), 5);
        assert!(!l.home().join(TEMP).exists());
    }

    #[test]
    fn a_changed_file_keeps_its_old_version() {
        let l = lab("change");
        put(&l.a, "CLIENTS/Awa/a.tif", "version 1", T0);
        put(&l.a, "CLIENTS/Awa/a.xmp", "3", T0);
        put(&l.a, "CLIENTS/Awa/touché.tif", "pareil", T0);
        l.run("un");
        put(&l.a, "CLIENTS/Awa/a.tif", "version 2, plus longue", T0 + 60_000);
        // Même taille, et une date décalée d'une heure juste : ce n'est pas le fuseau horaire.
        put(&l.a, "CLIENTS/Awa/a.xmp", "4", T0 + 3_600_000);
        put(&l.a, "CLIENTS/Awa/touché.tif", "pareil", T0 + 77_000);
        let o = l.run("deux");
        assert_eq!(counts(&o), (0, 2, 0, 0));
        assert_eq!(l.saved("CLIENTS/Awa/a.tif").as_deref(), Some("version 2, plus longue"));
        assert_eq!(read(&l.home().join("Anciennes versions/deux/CLIENTS/Awa/a.tif")).as_deref(), Some("version 1"));
        assert_eq!(read(&l.home().join("Anciennes versions/deux/CLIENTS/Awa/a.xmp")).as_deref(), Some("3"));
        // Seule la date avait changé : pas relu une fois de plus.
        assert_eq!(counts(&l.run("trois")), (0, 0, 0, 0));
        assert_eq!(scan::ms(fs::metadata(l.home().join("Disque/CLIENTS/Awa/touché.tif")).unwrap().modified()), T0 + 77_000);
    }

    #[test]
    fn moved_and_renamed_files_are_not_copied_again() {
        let l = lab("bouge");
        // Une rafale : même taille, même seconde.
        for i in 1..=4 {
            put(&l.a, &format!("PHOTOS/CLIENTS/2026/Décembre/Awa/DSC_{i}.NEF"), &format!("photo {i}"), T0);
        }
        put(&l.a, "x.tif", "l'un", T0);
        put(&l.a, "y.tif", "l'autre", T0 + 9_000);
        l.run("un");
        #[cfg(unix)]
        let ids = || {
            use std::os::unix::fs::MetadataExt;
            let (stop, mut say) = (AtomicBool::new(false), |_: &Progress| {});
            kept(&l.home(), &mut Bar::new(&mut say, &stop)).unwrap().iter().map(|r| fs::metadata(at(&l.home(), &r.rel)).unwrap().ino()).collect::<std::collections::BTreeSet<_>>()
        };
        #[cfg(unix)]
        let before = ids();
        // Rangé par nom ; deux fichiers ont échangé leurs noms, et un numéro est repris par une autre photo.
        fs::create_dir_all(l.a.join("CLIENTS/Awa/PHOTOS/Shooting 1")).unwrap();
        fs::rename(l.a.join("PHOTOS/CLIENTS/2026/Décembre/Awa"), l.a.join("CLIENTS/Awa/PHOTOS/Shooting 1/RAW")).unwrap();
        let raw = l.a.join("CLIENTS/Awa/PHOTOS/Shooting 1/RAW");
        fs::rename(raw.join("DSC_1.NEF"), raw.join("t")).unwrap();
        fs::rename(raw.join("DSC_2.NEF"), raw.join("DSC_1.NEF")).unwrap();
        fs::rename(raw.join("t"), raw.join("DSC_2.NEF")).unwrap();
        fs::remove_dir_all(l.a.join("PHOTOS")).unwrap();
        fs::rename(l.a.join("x.tif"), l.a.join("t")).unwrap();
        fs::rename(l.a.join("y.tif"), l.a.join("x.tif")).unwrap();
        fs::rename(l.a.join("t"), l.a.join("y.tif")).unwrap();

        let p = plan(&l.a, &l.b, &mut |_| {}, &AtomicBool::new(false)).unwrap();
        assert_eq!(p.todo_bytes, 0, "{p:?}");
        let o = l.run("deux");
        assert_eq!((counts(&o), o.head.copied), ((0, 0, 6, 0), 0));
        #[cfg(unix)]
        assert_eq!(ids(), before, "les mêmes fichiers, à une autre place");
        assert_eq!(l.saved("CLIENTS/Awa/PHOTOS/Shooting 1/RAW/DSC_1.NEF").as_deref(), Some("photo 2"));
        assert_eq!((l.saved("x.tif"), l.saved("y.tif")), (Some("l'autre".into()), Some("l'un".into())));
        assert!(!l.home().join("Disque/PHOTOS").exists() && !l.home().join("Anciennes versions/deux").exists(), "pas d'anciens dossiers vides");
        // L'ancienne date se regarde et se reprend encore.
        let b = browse(&l.home(), "un", "PHOTOS/CLIENTS/2026/Décembre/Awa").unwrap();
        assert_eq!((b.len(), b[0].name.as_str()), (4, "DSC_1.NEF"));
        let to = l.dir.join("repris");
        let r = restore(&l.home(), "un", "PHOTOS/CLIENTS/2026/Décembre/Awa", &to, false, &mut |_| {}, &AtomicBool::new(false)).unwrap();
        assert_eq!((r.copied, r.failed.len()), (4, 0));
        assert_eq!(read(&to.join("Awa/DSC_1.NEF")).as_deref(), Some("photo 1"));
    }

    #[test]
    fn a_deleted_file_stays_in_the_backup() {
        let l = lab("supprime");
        put(&l.a, "CLIENTS/Awa/a.NEF", "a", T0);
        put(&l.a, "CLIENTS/Awa/b.NEF", "bb", T0);
        l.run("un");
        fs::remove_file(l.a.join("CLIENTS/Awa/a.NEF")).unwrap();
        // Un dossier prend la place d'un fichier.
        fs::remove_file(l.a.join("CLIENTS/Awa/b.NEF")).unwrap();
        put(&l.a, "CLIENTS/Awa/b.NEF/c.NEF", "ccc", T0);
        let o = l.run("deux");
        assert_eq!((counts(&o), o.head.gone, o.head.files), ((1, 0, 0, 0), 1, 2));
        assert_eq!(l.saved("CLIENTS/Awa/a.NEF").as_deref(), Some("a"));
        assert!(l.contents().contains("bb"));
        // Et l'inverse : le dossier redevient un fichier.
        fs::remove_dir_all(l.a.join("CLIENTS/Awa/b.NEF")).unwrap();
        put(&l.a, "CLIENTS/Awa/b.NEF", "dddd", T0);
        l.run("trois");
        assert_eq!(l.saved("CLIENTS/Awa/b.NEF").as_deref(), Some("dddd"));
        assert!(["a", "bb", "ccc", "dddd"].iter().all(|c| l.contents().contains(*c)));
        let names = |run: &str| browse(&l.home(), run, "CLIENTS/Awa").unwrap().into_iter().map(|i| (i.name, i.dir)).collect::<Vec<_>>();
        assert_eq!(names("un"), [("a.NEF".to_string(), false), ("b.NEF".to_string(), false)]);
        assert_eq!(names("deux"), [("b.NEF".to_string(), true)]);
    }

    #[test]
    fn paused_or_cut_in_the_middle_then_resumed() {
        let l = lab("coupure");
        for i in 0..20 {
            put(&l.a, &format!("CLIENTS/Awa/{i:02}.NEF"), &format!("photo {i}"), T0 + i * 10_000);
        }
        let at_file = |n: usize, f: &dyn Fn()| {
            let stop = AtomicBool::new(false);
            run(&l.a, &l.b, "x", &mut |p| if p.step == "copie" && p.files >= n { f(); stop.store(true, Relaxed) }, &stop)
        };
        let o = at_file(5, &|| {}).unwrap();
        assert!(o.paused && !o.head.complete && o.head.new < 20 && o.head.new >= 5, "{o:?}");
        assert_eq!(listed(&l.home(), &o.head.id).unwrap().len(), o.head.new);
        let first = o.head.new;

        // Coupure de courant : rien ne se termine proprement, une copie et une ligne restent à moitié écrites.
        let cut = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| at_file(4, &|| panic!("coupure"))));
        assert!(cut.is_err() && card(&l.home()).unwrap().open);
        fs::write(l.home().join("En cours/99.0.planche-part"), "phot").unwrap();
        let log = fs::read_to_string(index_path(&l.home())).unwrap();
        fs::write(index_path(&l.home()), &log[..log.len() - 9]).unwrap();
        for r in kept(&l.home(), &mut Bar::new(&mut |_| {}, &AtomicBool::new(false))).unwrap() {
            assert_eq!(read(&at(&l.home(), &r.rel)), read(&at_source(&l.a, &r.rel[DISK.len() + 1..])), "jamais un fichier à moitié copié");
        }

        // Débranché : message clair, rien d'abîmé.
        let gone = l.dir.join("ailleurs");
        let e = at_file(3, &|| { let _ = fs::rename(&l.a, &gone); });
        fs::rename(&gone, &l.a).unwrap();
        // L'arrêt et la coupure arrivent ensemble ici : l'un ou l'autre message, jamais « terminé ».
        assert!(e.as_ref().map_or_else(|e| e.contains("débranché"), |o| o.paused), "{e:?}");

        let o = l.run("fin");
        assert!(o.head.new + first < 21 - 4 && o.head.files == 21, "{o:?}");
        assert!((0..20).all(|i| l.saved(&format!("CLIENTS/Awa/{i:02}.NEF")) == Some(format!("photo {i}"))));
        assert!(!card(&l.home()).unwrap().open && !l.home().join(OLD).exists());
        assert!(listed(&l.home(), "fin").unwrap().iter().all(|r| r.hash.is_some()), "l'empreinte perdue est recalculée");
    }

    #[test]
    fn an_unplugged_source_stops_the_run() {
        let l = lab("debranche");
        for i in 0..6 {
            put(&l.a, &format!("{i}.NEF"), &format!("photo {i}"), T0);
        }
        let gone = l.dir.join("ailleurs");
        let e = run(&l.a, &l.b, "x", &mut |p| if p.step == "copie" && p.files == 3 { let _ = fs::rename(&l.a, &gone); }, &AtomicBool::new(false)).unwrap_err();
        assert!(e.contains("« Mon Disque » a été débranché"), "{e}");
        fs::rename(&gone, &l.a).unwrap();
        assert!(l.run("fin").head.new < 7);
        assert_eq!(l.contents().len(), 7);
    }

    #[test]
    fn restoring_never_overwrites() {
        let l = lab("remettre");
        put(&l.a, "CLIENTS/Awa/a.tif", "avant", T0);
        put(&l.a, "CLIENTS/Awa/b.tif", "pareil", T0);
        put(&l.a, "CLIENTS/Awa/c.tif", "perdu", T0);
        l.run("un");
        put(&l.a, "CLIENTS/Awa/a.tif", "après", T0 + 50_000);
        fs::remove_file(l.a.join("CLIENTS/Awa/c.tif")).unwrap();
        l.run("deux");
        let stop = AtomicBool::new(false);
        let r = restore(&l.home(), "un", "CLIENTS/Awa", &l.a, true, &mut |_| {}, &stop).unwrap();
        assert_eq!((r.copied, r.there, r.beside.len(), r.failed.len()), (2, 1, 1, 0), "{r:?}");
        assert_eq!(read(&l.a.join("CLIENTS/Awa/a.tif")).as_deref(), Some("après"));
        assert_eq!(read(&l.a.join("CLIENTS/Awa/a (2).tif")).as_deref(), Some("avant"));
        assert_eq!(read(&l.a.join("CLIENTS/Awa/c.tif")).as_deref(), Some("perdu"));
        // Recommencer (un disque débranché en route) n'ajoute pas « a (3) ».
        let r = restore(&l.home(), "un", "CLIENTS/Awa", &l.a, true, &mut |_| {}, &stop).unwrap();
        assert_eq!((r.copied, r.there, r.beside.len()), (0, 3, 0), "{r:?}");
        assert!(!l.a.join("CLIENTS/Awa/a (3).tif").exists());
        // Une copie abîmée n'est pas rendue comme si de rien n'était.
        put(&l.home(), "Disque/CLIENTS/Awa/b.tif", "PAREIL", T0);
        let to = l.dir.join("dossier");
        let r = restore(&l.home(), "un", "CLIENTS/Awa/b.tif", &to, false, &mut |_| {}, &stop).unwrap();
        assert!(r.copied == 0 && r.failed[0].1.contains("abîmée") && !to.join("b.tif").exists(), "{r:?}");
        // Le disque entier, sans sa fiche d'identité : ce dossier ne devient pas un disque.
        let r = restore(&l.home(), "deux", "", &to, true, &mut |_| {}, &stop).unwrap();
        assert!(to.join("CLIENTS/Awa/a.tif").exists() && !drives::marker_path(&to).exists(), "{r:?}");
    }

    #[test]
    fn not_enough_room_is_said_before_starting() {
        let l = lab("place");
        put(&l.a, "film.mov", "gros", T0);
        fsops::FREE.set(Some(50 << 20));
        let p = plan(&l.a, &l.b, &mut |_| {}, &AtomicBool::new(false)).unwrap();
        let e = l.try_run("un").unwrap_err();
        fsops::FREE.set(None);
        assert!(p.missing > 50 << 20 && e.contains("il manque 5") && e.contains("il reste 53 Mo"), "{e}");
        assert!(l.saved("film.mov").is_none());
        assert_eq!(l.run("deux").head.new, 2);
    }

    #[test]
    fn never_onto_itself_and_known_by_its_card() {
        let l = lab("lui-meme");
        put(&l.a, "a.NEF", "a", T0);
        let stop = AtomicBool::new(false);
        fs::create_dir_all(l.a.join("dedans")).unwrap();
        for d in [l.a.clone(), l.a.join("dedans"), l.dir.clone()] {
            assert!(run(&l.a, &d, "x", &mut |_| {}, &stop).unwrap_err().contains("lui-même"));
        }
        assert!(two_disks(&l.a.to_string_lossy(), &l.b.to_string_lossy()).is_err(), "le même disque");
        l.run("un");
        // Autre lettre, autre nom : le même disque.
        let e = l.dir.join("E");
        fs::rename(&l.a, &e).unwrap();
        drives::register(&e, "Nouveau nom", "baladeur").unwrap();
        let o = run(&e, &l.b, "deux", &mut |_| {}, &stop).unwrap();
        // Seule la fiche du disque a changé.
        assert_eq!((counts(&o), homes(&l.b).len()), ((0, 1, 0, 0), 1));
        // Un autre disque du même nom a son propre dossier.
        fs::create_dir_all(&l.a).unwrap();
        drives::register(&l.a, "Mon Disque", "baladeur").unwrap();
        assert_eq!(l.run("trois").head.files, 1);
        assert_eq!(homes(&l.b).len(), 2);
    }

    #[test]
    fn times_shifted_by_a_time_zone_are_not_changes() {
        assert_eq!((gap(T0, T0 + 1_900), gap(T0, T0 + 3_600_000), gap(T0, T0 + 5_000)), (Some(0), Some(-4), None));
        let l = lab("fuseau");
        let big = |i: usize| format!("{i}").repeat(SMALL as usize + 1);
        for i in 0..4 {
            put(&l.a, &format!("{i}.NEF"), &big(i), T0);
        }
        l.run("un");
        for i in 0..4 {
            put(&l.a, &format!("{i}.NEF"), &big(i), T0 + 3_600_000);
        }
        let mut read = 0;
        let o = run(&l.a, &l.b, "deux", &mut |p| if p.step == "verifie" { read = p.total }, &AtomicBool::new(false)).unwrap();
        assert_eq!((counts(&o), read), ((0, 0, 0, 0), 0), "rien n'est relu");
    }

    #[test]
    fn mac_and_pc_spell_accents_differently() {
        let l = lab("accents");
        put(&l.a, "CLIENTS/L\u{e9}a/a.NEF", "a", T0);
        l.run("un");
        fs::rename(l.a.join("CLIENTS/L\u{e9}a"), l.a.join("CLIENTS/Le\u{301}a")).unwrap();
        assert_eq!(counts(&l.run("deux")), (0, 0, 0, 0));
        assert!(resolve(&l.home(), "Disque/CLIENTS/Le\u{301}a/a.NEF").is_some());
    }

    /// Un disque exFAT passé du Mac au PC : deux dossiers qu'on croit identiques à l'écran.
    #[cfg(target_os = "linux")]
    #[test]
    fn two_names_that_look_the_same_are_both_kept() {
        let l = lab("jumeaux");
        let (mac, pc) = ("CLIENTS/E\u{301}loi/a.NEF", "CLIENTS/\u{c9}loi/a.NEF");
        put(&l.a, mac, "du Mac", T0);
        put(&l.a, pc, "du PC", T0);
        put(&l.a, "CLIENTS/\u{c9}loi/a [2].NEF", "déjà pris", T0);
        let o = l.run("un");
        assert_eq!((counts(&o), o.head.gone), ((4, 0, 0, 0), 0), "{o:?}");
        assert!(["du Mac", "du PC", "déjà pris"].iter().all(|c| l.contents().contains(*c)));
        let o = l.run("deux");
        assert_eq!((counts(&o), o.head.gone), ((0, 0, 0, 0), 0), "toujours les mêmes places : {o:?}");
        let to = l.dir.join("repris");
        restore(&l.home(), "deux", "", &to, true, &mut |_| {}, &AtomicBool::new(false)).unwrap();
        assert_eq!((read(&to.join(mac)).as_deref(), read(&to.join(pc)).as_deref()), (Some("du Mac"), Some("du PC")));
        // L'un des deux renommé : l'autre reprend le vrai nom, sans recopie.
        fs::rename(l.a.join("CLIENTS/E\u{301}loi"), l.a.join("CLIENTS/Autre")).unwrap();
        let o = l.run("trois");
        assert_eq!((o.head.copied, o.failed.len()), (0, 0), "{o:?}");
        assert_eq!(listed(&l.home(), "trois").unwrap().len(), 4);
        assert!(["du Mac", "du PC", "déjà pris"].iter().all(|c| l.contents().contains(*c)));
    }

    #[test]
    fn stars_changed_twice_within_two_seconds_are_saved() {
        let l = lab("etoiles");
        put(&l.a, "Awa.xmp", "3", T0);
        l.run("un");
        put(&l.a, "Awa.xmp", "4", T0 + 1_500);
        // Le disque de sauvegarde arrondit les dates à deux secondes : rien n'est relu pour autant.
        put(&l.a, "b.xmp", "5", T0 + 1_001);
        assert_eq!(counts(&l.run("deux")), (1, 1, 0, 0));
        assert_eq!(l.saved("Awa.xmp").as_deref(), Some("4"));
        put(&l.home(), "Disque/b.xmp", "5", T0);
        let mut read = 0;
        run(&l.a, &l.b, "trois", &mut |p| if p.step == "verifie" { read = p.total }, &AtomicBool::new(false)).unwrap();
        assert_eq!(read, 0);
    }

    #[test]
    fn a_copy_damaged_by_a_power_cut_is_made_again() {
        let l = lab("abimee");
        put(&l.a, "film.mov", "images", T0);
        l.run("un");
        // Bonne taille, bonne date, contenu perdu, et l'empreinte n'a pas eu le temps d'être écrite.
        put(&l.home(), "Disque/film.mov", "\0\0\0\0\0\0", T0);
        fs::remove_file(index_path(&l.home())).unwrap();
        assert_eq!(l.run("deux").failed.len(), 0);
        assert_eq!(l.saved("film.mov").as_deref(), Some("images"));
    }

    #[test]
    fn a_cut_before_the_card_or_the_index_loses_nothing() {
        let l = lab("fiche");
        put(&l.a, "a.NEF", "a", T0);
        let before = { l.run("un"); card(&l.home()).unwrap() };
        put(&l.a, "b.NEF", "bb", T0);
        // Empreintes impossibles à réécrire : la sauvegarde est bonne, et le dit.
        fs::create_dir(index_path(&l.home()).with_extension("s8tmp")).unwrap();
        l.run("deux");
        assert!(!card(&l.home()).unwrap().open);
        assert!(index(&l.home()).contains_key("disque/b.nef"));
        // Courant coupé entre l'historique et la fiche : la date se regarde et se reprend quand même.
        save_card(&l.home(), &before).unwrap();
        assert_eq!(browse(&l.home(), "deux", "").unwrap().iter().filter(|i| !i.dir).count(), 2);
        let to = l.dir.join("repris");
        assert_eq!(restore(&l.home(), "deux", "b.NEF", &to, false, &mut |_| {}, &AtomicBool::new(false)).unwrap().copied, 1);
        assert!(listed(&l.home(), "jamais").is_err());
    }

    #[test]
    fn a_folder_of_the_photographer_named_sauvegardes_stays_his() {
        let l = lab("sien");
        put(&l.b, "Sauvegardes/vieux téléphone/a.jpg", "à lui", T0);
        put(&l.a, "a.NEF", "a", T0);
        l.run("un");
        let his = l.b.join("Sauvegardes");
        assert!(crate::shoots::subdirs(&l.b).contains(&his) && drives::check_off_limits(&[&his]).is_ok() && !inside(&his));
        assert!(!drives::off_limits_name("SAUVEGARDES") && drives::off_limits_name("Sauvegardes Studio 8"));
        assert!(drives::check_off_limits(&[l.b.join(HOME)]).is_err() && inside(&l.home()));
    }

    #[test]
    fn an_unreadable_file_is_listed_and_the_rest_goes_on() {
        let l = lab("illisible");
        put(&l.a, "a.NEF", "a", T0);
        put(&l.a, "b.NEF", "bb", T0);
        l.run("un");
        put(&l.a, "a.NEF", "a, retouché", T0 + 9_000);
        put(&l.a, "c.NEF", "ccc", T0);
        // Illisible au moment de le copier.
        let o = run(&l.a, &l.b, "deux", &mut |p| if p.step == "copie" { let _ = fs::remove_file(l.a.join("a.NEF")); }, &AtomicBool::new(false)).unwrap();
        assert_eq!((counts(&o), o.failed[0].0.as_str()), ((1, 0, 0, 1), "a.NEF"));
        assert!(o.head.complete && o.head.bad == 1);
        assert_eq!(first_line(&l.home(), "deux").unwrap().failed, o.failed, "la liste se rouvre plus tard");
        // La version d'avant est intacte, et reste dans la liste de ce jour.
        assert_eq!(l.saved("a.NEF").as_deref(), Some("a"));
        assert!(listed(&l.home(), "deux").unwrap().iter().any(|r| r.rel == "a.NEF" && r.size == 1));
    }
}

//! Bibliothèque « Par mois » et « Par nom » : des dossiers qui n'existent que dans l'application.
//! L'ordinateur garde une liste des photos et vidéos de chaque disque, avec leur date. Sur les disques, rien
//! n'est créé, déplacé ni écrit. La liste répond tout de suite, même pour un disque débranché.

use crate::shoots::{self, fold, Kind};
use crate::{drives, files, find, preview, scan};
use rayon::prelude::*;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

type R<T> = Result<T, String>;
fn s(e: impl std::fmt::Display) -> String {
    e.to_string()
}

const SANS_DATE: &str = "sans-date";

// ---------- la liste gardée sur l'ordinateur ----------

fn db(dir: &Path) -> R<Connection> {
    std::fs::create_dir_all(dir).map_err(s)?;
    let c = Connection::open(dir.join("photos-par-mois.db")).map_err(s)?;
    c.busy_timeout(Duration::from_secs(10)).map_err(s)?;
    // `t` : AAAAMMJJhhmmss, 0 = inconnue ; `src` : 0 = prise de vue, 1 = date du fichier, 2 = aucune.
    c.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
         CREATE TABLE IF NOT EXISTS f(vol TEXT NOT NULL, dir TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL,
           video INTEGER NOT NULL, t INTEGER NOT NULL, src INTEGER NOT NULL, PRIMARY KEY(vol, dir, name)) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS vol(id TEXT PRIMARY KEY, disk TEXT NOT NULL, seen INTEGER NOT NULL);",
    )
    .map_err(s)?;
    Ok(c)
}

fn store(app: &AppHandle) -> R<PathBuf> {
    app.path().app_data_dir().map_err(s)
}

struct Row {
    vol: usize,
    dir: String,
    name: String,
    size: u64,
    video: bool,
    t: i64,
    src: u8,
}

/// Toutes les lignes, disques branchés d'abord. Une même photo sur deux disques (travail et archive) ne compte
/// qu'une fois, sur le disque branché ; deux copies sur un même disque restent visibles toutes les deux.
fn rows(c: &Connection, here: &dyn Fn(&str) -> bool) -> R<(Vec<(String, String)>, Vec<Row>)> {
    let mut vols: Vec<(String, String)> = c.prepare("SELECT id, disk FROM vol").map_err(s)?.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(s)?.flatten().collect();
    vols.sort_by_key(|v| (!here(&v.0), v.0.clone()));
    let mut out = Vec::new();
    let mut seen: HashMap<u64, usize> = HashMap::new();
    let mut q = c.prepare("SELECT dir, name, size, video, t, src FROM f WHERE vol = ?1").map_err(s)?;
    for (vol, (id, _)) in vols.iter().enumerate() {
        let all = q.query_map([id], |r| Ok(Row { vol, dir: r.get(0)?, name: r.get(1)?, size: r.get::<_, i64>(2)? as u64, video: r.get(3)?, t: r.get(4)?, src: r.get(5)? })).map_err(s)?;
        for r in all.flatten() {
            let mut h = xxhash_rust::xxh3::Xxh3::new();
            (r.name.to_lowercase(), r.size, r.t).hash(&mut h);
            if *seen.entry(h.finish()).or_insert(vol) == vol {
                out.push(r);
            }
        }
    }
    Ok((vols, out))
}

// ---------- à qui est ce dossier ----------

/// « CLIENTS/Awa/PHOTOS/Shooting 1/RAW » -> ("client", "Awa", "CLIENTS/Awa"). Marche aussi avec les anciens
/// rangements (PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre). Nom vide : personne n'est nommé.
fn owner(dir: &str) -> (&'static str, String, String) {
    let all: Vec<&str> = dir.split('/').filter(|x| !x.is_empty()).collect();
    // Dossiers de l'ordinateur : ce qui est avant « Images » ne nomme personne.
    let home = all.iter().take(2).position(|c| ["users", "home"].contains(&fold(c).as_str())).map_or(0, |i| (i + 3).min(all.len()));
    let kinds: Vec<Kind> = all.iter().map(|c| shoots::classify(c)).collect();
    let cat = (home..all.len()).find_map(|i| match kinds[i] { Kind::Category(k) => Some((i, k)), _ => None });
    let start = match cat {
        Some((i, _)) => i + 1,
        None => (home..all.len()).filter(|&i| kinds[i] == Kind::Generic && drives::is_export_subdir(all[i])).next_back().map_or(home, |i| i + 1),
    };
    let side = |n: &&str| ["photos", "videos"].contains(&fold(n).as_str());
    for i in start..all.len() {
        // « CLIENTS/Avril/PHOTOS » : Avril est une personne.
        let person = i == start && cat.is_some() && all.get(i + 1).is_some_and(side);
        if !person && (matches!(kinds[i], Kind::Category(_) | Kind::Generic | Kind::Year | Kind::Month | Kind::Week | Kind::Day | Kind::Date | Kind::Work) || drives::shoot_number(all[i]).is_some()) {
            continue;
        }
        let n = if person { all[i].trim().to_string() } else { drives::person_name(cat.map_or("", |c| c.1), all[i]) };
        if !n.is_empty() {
            return (cat.map_or("", |c| c.1), n, all[..=i].join("/"));
        }
    }
    (cat.map_or("", |c| c.1), String::new(), dir.to_string())
}

struct Owners(HashMap<String, (&'static str, String, String)>);
impl Owners {
    fn of(&mut self, dir: &str) -> &(&'static str, String, String) {
        if !self.0.contains_key(dir) {
            self.0.insert(dir.to_string(), owner(dir));
        }
        &self.0[dir]
    }
}

// ---------- ce que montre la Bibliothèque ----------

#[derive(Serialize, Debug, Default, Clone, PartialEq)]
pub struct Off {
    disk: String,
    count: usize,
}
#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Month {
    /// « 2026-12 », ou « sans-date ».
    id: String,
    photos: usize,
    videos: usize,
    /// Rangées d'après la date du fichier : la prise de vue n'est pas écrite dedans.
    by_file: usize,
    names: Vec<(String, usize)>,
    covers: Vec<String>,
    /// Ce qui est sur des disques débranchés.
    off: Vec<Off>,
}
#[derive(Serialize, Debug, Default)]
pub struct Place {
    /// Vide : disque débranché.
    path: String,
    disk: String,
}
#[derive(Serialize, Debug, Default)]
pub struct Person {
    cat: String,
    name: String,
    photos: usize,
    videos: usize,
    cover: Option<String>,
    places: Vec<Place>,
}
#[derive(Serialize, Debug, Default)]
pub struct View {
    months: Vec<Month>,
    people: Vec<Person>,
    /// Disques branchés jamais lus jusqu'au bout.
    unread: Vec<String>,
}

fn month_id(t: i64) -> String {
    if t == 0 { SANS_DATE.into() } else { format!("{:04}-{:02}", t / 10_000_000_000, t / 100_000_000 % 100) }
}

#[derive(Default)]
struct Sum {
    shots: HashSet<(usize, u64)>,
    videos: usize,
    by_file: usize,
    names: HashMap<String, (usize, String, Option<String>)>,
    off: HashMap<usize, usize>,
}

fn view(c: &Connection, vs: &[find::Vol]) -> R<View> {
    let (vols, all) = rows(c, &|v| find::at(vs, v, "").is_some())?;
    let here: Vec<bool> = vols.iter().map(|v| find::at(vs, &v.0, "").is_some()).collect();
    let mut own = Owners(HashMap::new());
    let hash = |a: &str, b: &str| { let mut h = xxhash_rust::xxh3::Xxh3::new(); (a, b).hash(&mut h); h.finish() };
    let mut months: HashMap<i64, Sum> = HashMap::new();
    struct Who { cat: &'static str, name: String, shots: HashSet<(usize, u64)>, videos: usize, cover: Option<(i64, String)>, places: BTreeSet<(usize, String)> }
    let mut people: HashMap<(&'static str, String), Who> = HashMap::new();
    for r in &all {
        let (cat, name, top) = own.of(&r.dir).clone();
        // RAW + JPEG du même nom, côte à côte : une seule photo.
        let shot = (r.vol, hash(&r.dir, &find::stem(&r.name)));
        let path = || find::at(vs, &vols[r.vol].0, &format!("{}/{}", r.dir, r.name)).map(|p| p.to_string_lossy().into_owned());
        let m = months.entry(r.t / 100_000_000).or_default();
        if r.video { m.videos += 1; } else { m.shots.insert(shot); }
        m.by_file += usize::from(r.src == 1);
        if !here[r.vol] {
            *m.off.entry(r.vol).or_default() += 1;
        }
        let e = m.names.entry(fold(&name)).or_insert_with(|| (0, name.clone(), None));
        e.0 += 1;
        if e.2.is_none() && here[r.vol] && !r.video {
            e.2 = path();
        }
        if name.is_empty() {
            continue;
        }
        let w = people.entry((cat, fold(&name))).or_insert_with(|| Who { cat, name: name.clone(), shots: HashSet::new(), videos: 0, cover: None, places: BTreeSet::new() });
        if r.video { w.videos += 1; } else { w.shots.insert(shot); }
        if here[r.vol] && !r.video && w.cover.as_ref().is_none_or(|x| x.0 < r.t) {
            w.cover = path().map(|p| (r.t, p));
        }
        w.places.insert((r.vol, top));
    }
    // « PHOTOS RETOUCHEES/2026/Décembre/Stella » ne dit pas le type : avec la Stella déjà connue, s'il n'y en a qu'une.
    for k in people.keys().filter(|k| k.0.is_empty()).cloned().collect::<Vec<_>>() {
        let same: Vec<_> = people.keys().filter(|x| !x.0.is_empty() && x.1 == k.1).cloned().collect();
        if let [one] = &same[..] {
            let x = people.remove(&k).unwrap();
            let to = people.get_mut(one).unwrap();
            to.shots.extend(x.shots);
            to.videos += x.videos;
            to.cover = to.cover.take().or(x.cover);
        }
    }
    let disk = |v: usize| vols[v].1.clone();
    let mut months: Vec<Month> = months.into_iter().map(|(t, m)| {
        let mut names: Vec<_> = m.names.into_values().collect();
        names.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        let mut off: Vec<Off> = m.off.into_iter().map(|(v, count)| Off { disk: disk(v), count }).collect();
        off.sort_by(|a, b| a.disk.cmp(&b.disk));
        Month {
            id: month_id(t * 100_000_000), photos: m.shots.len(), videos: m.videos, by_file: m.by_file, off,
            covers: names.iter().filter_map(|n| n.2.clone()).take(4).collect(),
            names: names.into_iter().filter(|n| !n.1.is_empty()).map(|n| (n.1, n.0)).collect(),
        }
    }).collect();
    // « sans-date » après les chiffres, mais tout à la fin.
    months.sort_by(|a, b| (a.id == SANS_DATE).cmp(&(b.id == SANS_DATE)).then_with(|| b.id.cmp(&a.id)));
    let mut people: Vec<Person> = people.into_values().map(|w| Person {
        cat: w.cat.into(), name: w.name, photos: w.shots.len(), videos: w.videos, cover: w.cover.map(|c| c.1),
        places: w.places.into_iter().map(|(v, rel)| Place { path: find::at(vs, &vols[v].0, &rel).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(), disk: disk(v) }).collect(),
    }).collect();
    add_empty(vs, &mut people);
    people.sort_by_cached_key(|p| (fold(&p.name), p.cat.clone()));
    let whole: HashSet<String> = c.prepare("SELECT id FROM vol WHERE seen > 0").map_err(s)?.query_map([], |r| r.get(0)).map_err(s)?.flatten().collect();
    let unread = vs.iter().filter(|v| !v.card && !whole.contains(&v.id) && !is_system(&v.root)).map(|v| v.disk.clone()).collect();
    Ok(View { months, people, unread })
}

/// Les dossiers de personnes qui n'ont pas encore de photos (nouveau client, disque pas encore lu).
fn add_empty(vs: &[find::Vol], people: &mut Vec<Person>) {
    let mut at: HashMap<(String, String), usize> = people.iter().enumerate().map(|(i, p)| ((p.cat.clone(), fold(&p.name)), i)).collect();
    for v in vs.iter().filter(|v| !v.card) {
        let Some(l) = drives::read_config(&v.root).map(|c| c.layout).filter(|l| l.tree() == drives::Tree::Nom) else { continue };
        for c in &l.categories {
            for d in shoots::subdirs(&v.root.join(&c.folder)) {
                let (name, path) = (shoots::label(&d), d.to_string_lossy().into_owned());
                let i = *at.entry((c.key.clone(), fold(&name))).or_insert_with(|| {
                    people.push(Person { cat: c.key.clone(), name: name.clone(), ..Default::default() });
                    people.len() - 1
                });
                if !people[i].places.iter().any(|p| Path::new(&p.path) == d) {
                    people[i].places.push(Place { path, disk: v.disk.clone() });
                }
            }
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Photo {
    #[serde(flatten)]
    entry: scan::Entry,
    who: String,
    by_file: bool,
}
#[derive(Serialize, Default)]
pub struct Photos {
    items: Vec<Photo>,
    off: Vec<Off>,
}

fn pool() -> &'static rayon::ThreadPool {
    static P: OnceLock<rayon::ThreadPool> = OnceLock::new();
    P.get_or_init(|| rayon::ThreadPoolBuilder::new().num_threads(4).build().expect("fils de lecture"))
}

/// Les photos d'un mois : relues sur les disques branchés (étoiles, couleurs), ce qui n'y est plus est laissé.
fn photos(c: &Connection, vs: &[find::Vol], month: &str) -> R<Photos> {
    let (vols, all) = rows(c, &|v| find::at(vs, v, "").is_some())?;
    let mut off: HashMap<usize, usize> = HashMap::new();
    let mut dirs: HashMap<(usize, String), HashMap<String, u8>> = HashMap::new();
    for r in all.into_iter().filter(|r| month_id(r.t) == month) {
        if find::at(vs, &vols[r.vol].0, "").is_some() {
            dirs.entry((r.vol, r.dir)).or_default().insert(r.name, r.src);
        } else {
            *off.entry(r.vol).or_default() += 1;
        }
    }
    let items = pool().install(|| dirs.into_par_iter().flat_map_iter(|((v, dir), names)| {
        let who = owner(&dir).1;
        let list = find::at(vs, &vols[v].0, &dir).and_then(|p| scan::list(&p.to_string_lossy(), false).ok()).unwrap_or_default();
        list.into_iter().filter_map(move |e| names.get(&e.name).map(|src| Photo { who: who.clone(), by_file: *src == 1, entry: e }))
    }).collect());
    let mut off: Vec<Off> = off.into_iter().map(|(v, count)| Off { disk: vols[v].1.clone(), count }).collect();
    off.sort_by(|a, b| a.disk.cmp(&b.disk));
    Ok(Photos { items, off })
}

// ---------- lecture des disques ----------

/// « 2026:12 :12 15:42:10 » -> 20261212154210. Une horloge jamais réglée ne compte pas.
fn stamp(t: &str, now: i64) -> Option<i64> {
    let d: String = t.chars().filter(char::is_ascii_digit).take(14).collect();
    if d.len() < 8 {
        return None;
    }
    let v: i64 = format!("{d:0<14}").parse().ok()?;
    let (y, m, j) = (v / 10_000_000_000, v / 100_000_000 % 100, v / 1_000_000 % 100);
    (y >= 1990 && (1..=12).contains(&m) && (1..=31).contains(&j) && v <= now).then_some(v)
}
/// Millisecondes -> AAAAMMJJhhmmss à l'heure de l'ordinateur (`tz` : minutes à ajouter).
/// shortcut: le décalage d'aujourd'hui vaut pour toutes les dates ; une heure d'écart au plus là où l'heure d'été existe.
fn local(ms: u64, tz: i64) -> i64 {
    let ms = (ms as i64 + tz * 60_000).max(0) as u64;
    let day: i64 = files::ymd(ms).replace('-', "").parse().unwrap_or(0);
    let x = ms / 1000 % 86_400;
    day * 1_000_000 + (x / 3600 * 10_000 + x / 60 % 60 * 100 + x % 60) as i64
}

/// Date de tournage d'un MP4 ou d'un MOV (secondes depuis 1904, dans « moov/mvhd »), en millisecondes.
fn film_ms(p: &Path) -> Option<u64> {
    let mut f = preview::Src::open(p).ok()?;
    let len = f.len;
    let (_, a, b) = preview::boxes(&mut f, 0, len).into_iter().find(|x| &x.0 == b"moov")?;
    let (_, a, _) = preview::boxes(&mut f, a, b).into_iter().find(|x| &x.0 == b"mvhd")?;
    let h = f.bytes(a, 12).ok().filter(|h| h.len() == 12)?;
    let sec = if h[0] == 1 { u64::from_be_bytes(h[4..12].try_into().ok()?) } else { u32::from_be_bytes(h[4..8].try_into().ok()?) as u64 };
    sec.checked_sub(2_082_844_800).map(|x| x * 1000)
}

/// (date, 0 = prise de vue / 1 = date du fichier / 2 = aucune). None : le fichier ne se lit pas en ce moment.
fn read_date(p: &Path, video: bool, mtime: u64, tz: i64, now: i64) -> Option<(i64, u8)> {
    std::fs::File::open(p).ok()?;
    let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
    // Un fichier abîmé ne doit pas arrêter la lecture du disque.
    let taken = std::panic::catch_unwind(|| match (video, ext.as_str()) {
        (true, "mp4" | "mov" | "m4v" | "3gp" | "360" | "insv") => film_ms(p).map(|ms| local(ms, tz).to_string()),
        (true, _) => None,
        (_, "heic" | "heif" | "hif" | "avif" | "png" | "webp") => crate::exifinfo::taken_at(p),
        _ => preview::capture_time(p),
    });
    Some(match taken.ok().flatten().and_then(|t| stamp(&t, now)) {
        Some(t) => (t, 0),
        None => stamp(&local(mtime, tz).to_string(), now).map_or((0, 2), |t| (t, 1)),
    })
}

/// Dates déjà lues, par nom, taille et date du fichier : un fichier rangé ailleurs, ou copié sur l'archive, n'est pas rouvert.
type Dates = HashMap<u64, i64>;
fn same_file(name: &str, size: u64, mtime: u64) -> u64 {
    let mut h = xxhash_rust::xxh3::Xxh3::new();
    (name, size, mtime).hash(&mut h);
    h.finish()
}
fn dates(c: &Connection) -> R<Dates> {
    let mut q = c.prepare("SELECT name, size, mtime, t FROM f WHERE src = 0").map_err(s)?;
    let all = q.query_map([], |r| Ok((same_file(&r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u64, r.get::<_, i64>(2)? as u64), r.get(3)?))).map_err(s)?;
    Ok(all.flatten().collect())
}

struct Scan<'a> {
    vol: &'a str,
    disk: &'a str,
    root: &'a Path,
    tz: i64,
    now: u64,
    stop: &'a (dyn Fn() -> bool + Sync),
}
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Done {
    /// Photos et vidéos trouvées, dont la date a été lue, et retirées de la liste.
    found: usize,
    read: usize,
    gone: usize,
    /// Arrêté avant la fin, ou déjà en cours.
    stopped: bool,
}

impl Scan<'_> {
    fn rel(&self, p: &Path) -> String {
        if self.vol.is_empty() { p.to_string_lossy().replace('\\', "/") } else { p.strip_prefix(self.root).unwrap_or(p).to_string_lossy().replace('\\', "/") }
    }

    /// Met la liste à jour pour `start` (et dessous si `deep`) : seuls les fichiers nouveaux ou changés sont ouverts.
    fn run(&self, c: &mut Connection, start: &Path, deep: bool, dates: &Dates, said: &mut dyn FnMut(&Done)) -> R<Done> {
        c.execute("INSERT INTO vol VALUES(?1, ?2, 0) ON CONFLICT(id) DO UPDATE SET disk = ?2", [self.vol, self.disk]).map_err(s)?;
        let alive = || self.root.read_dir().is_ok();
        let top = self.rel(start);
        let mut known: HashMap<String, HashMap<String, (u64, u64)>> = HashMap::new();
        {
            // « CLIENTS/Awa » et tout ce qui commence par « CLIENTS/Awa/ » (« 0 » vient juste après « / »).
            let mut q = c.prepare("SELECT dir, name, size, mtime FROM f WHERE vol = ?1 AND (?2 = '' OR dir = ?2 OR (?3 AND dir >= ?2 || '/' AND dir < ?2 || '0'))").map_err(s)?;
            let mut it = q.query(params![self.vol, top, deep]).map_err(s)?;
            while let Some(r) = it.next().map_err(s)? {
                known.entry(r.get(0).map_err(s)?).or_default().insert(r.get(1).map_err(s)?, (r.get::<_, i64>(2).map_err(s)? as u64, r.get::<_, i64>(3).map_err(s)? as u64));
            }
        }
        let limit = local(self.now + 2 * 86_400_000, self.tz);
        let mut done = Done::default();
        let mut todo = vec![(start.to_path_buf(), 0usize)];
        let mut gone: Vec<(String, String)> = Vec::new();
        let mut last = Instant::now();
        while let Some((dir, depth)) = todo.pop() {
            if (self.stop)() {
                done.stopped = true;
                break;
            }
            let Ok(rd) = std::fs::read_dir(&dir) else { continue };
            let (mut list, mut whole) = (Vec::new(), true);
            for e in rd {
                let Ok(e) = e else { whole = false; break };
                let name = e.file_name().to_string_lossy().into_owned();
                let Ok(ty) = e.file_type() else { whole = false; continue };
                if scan::is_hidden(&name) {
                    continue;
                }
                if ty.is_dir() {
                    if deep && depth < 24 && !find::skip_dir(&name, depth) {
                        todo.push((e.path(), depth + 1));
                    }
                    continue;
                }
                let Some(kind) = Path::new(&name).extension().and_then(|x| scan::kind_of(&x.to_string_lossy().to_lowercase())) else { continue };
                let Ok(md) = e.metadata() else { whole = false; continue };
                list.push((name, md.len(), scan::ms(md.modified()), kind == "video"));
            }
            let rel = self.rel(&dir);
            let old = known.remove(&rel).unwrap_or_default();
            done.found += list.len();
            if whole {
                let names: HashSet<&str> = list.iter().map(|x| x.0.as_str()).collect();
                gone.extend(old.keys().filter(|n| !names.contains(n.as_str())).map(|n| (rel.clone(), n.clone())));
            }
            let fresh: Vec<_> = list.into_iter().filter(|(n, size, mtime, _)| old.get(n) != Some(&(*size, *mtime))).collect();
            // Par petits lots : ce qui est lu est gardé même si le courant ou le disque lâche.
            for part in fresh.chunks(200) {
                if (self.stop)() {
                    done.stopped = true;
                    break;
                }
                let got: Vec<_> = pool().install(|| part.par_iter().filter_map(|(n, size, mtime, video)| {
                    let d = dates.get(&same_file(n, *size, *mtime)).map(|t| (*t, 0)).or_else(|| read_date(&dir.join(n), *video, *mtime, self.tz, limit))?;
                    Some((n, size, mtime, video, d))
                }).collect());
                // Disque débranché pendant la lecture : ce lot n'est pas sûr.
                if !alive() {
                    return Err(format!("le disque « {} » a été débranché", self.disk));
                }
                let tx = c.transaction().map_err(s)?;
                {
                    let mut q = tx.prepare_cached("INSERT OR REPLACE INTO f VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)").map_err(s)?;
                    for (n, size, mtime, video, (t, src)) in &got {
                        q.execute(params![self.vol, rel, n, **size as i64, **mtime as i64, video, t, src]).map_err(s)?;
                    }
                }
                tx.commit().map_err(s)?;
                done.read += got.len();
                if last.elapsed() > Duration::from_millis(400) {
                    last = Instant::now();
                    said(&done);
                }
            }
            if last.elapsed() > Duration::from_millis(400) {
                last = Instant::now();
                said(&done);
            }
        }
        // Un dossier qu'on n'a pas pu ouvrir garde ses photos ; un dossier qui n'existe plus les perd.
        if !done.stopped {
            for (dir, names) in known {
                let p = if self.vol.is_empty() { PathBuf::from(&dir) } else { self.root.join(&dir) };
                if matches!(p.try_exists(), Ok(false)) {
                    gone.extend(names.into_keys().map(|n| (dir.clone(), n)));
                }
            }
        }
        if !alive() {
            return Err(format!("le disque « {} » a été débranché", self.disk));
        }
        let tx = c.transaction().map_err(s)?;
        for (dir, n) in &gone {
            tx.prepare_cached("DELETE FROM f WHERE vol = ?1 AND dir = ?2 AND name = ?3").map_err(s)?.execute([self.vol, dir, n]).map_err(s)?;
        }
        tx.commit().map_err(s)?;
        done.gone = gone.len();
        Ok(done)
    }
}

fn studio_dirs(root: &Path) -> Vec<PathBuf> {
    let Some(l) = drives::read_config(root).map(|c| c.layout) else { return Vec::new() };
    let names: BTreeSet<&String> = l.categories.iter().map(|c| &c.folder).chain([&l.photos, &l.videos, &l.photo_exports, &l.video_exports]).collect();
    names.into_iter().filter(|n| !n.trim().is_empty()).map(|n| root.join(n)).filter(|d| d.is_dir()).collect()
}

fn is_system(root: &Path) -> bool {
    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).is_some_and(|h| Path::new(&h).starts_with(root))
}

static RUN: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);

async fn work<T: Send + 'static>(f: impl FnOnce() -> R<T> + Send + 'static) -> R<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(s)?
}

#[tauri::command]
pub async fn months_view(app: AppHandle) -> R<View> {
    work(move || view(&db(&store(&app)?)?, &find::vols())).await
}

#[tauri::command]
pub async fn months_photos(app: AppHandle, month: String) -> R<Photos> {
    work(move || photos(&db(&store(&app)?)?, &find::vols(), &month)).await
}

/// Relit tous les disques branchés (cartes mémoire à part) et les dossiers Images et Vidéos de l'ordinateur.
#[tauri::command]
pub async fn months_scan(app: AppHandle, tz: i64) -> R<Done> {
    if RUN.swap(true, Ordering::SeqCst) {
        return Ok(Done { stopped: true, ..Default::default() });
    }
    STOP.store(false, Ordering::SeqCst);
    struct Free;
    impl Drop for Free {
        fn drop(&mut self) { RUN.store(false, Ordering::SeqCst); }
    }
    let free = Free;
    work(move || {
        let _free = free;
        let (vs, now) = (find::vols(), crate::projects::now());
        let mut c = db(&store(&app)?)?;
        let read = dates(&c)?;
        let stop = || STOP.load(Ordering::Relaxed);
        let (mut all, mut err) = (Done::default(), None);
        let mut go = |c: &mut Connection, vol: &str, disk: &str, root: &Path, start: &Path| {
            let base = all.clone();
            let scan = Scan { vol, disk, root, tz, now, stop: &stop };
            match scan.run(c, start, true, &read, &mut |d| { let _ = app.emit("months-progress", (disk, base.found + d.found, base.read + d.read)); }) {
                Ok(d) => {
                    all = Done { found: base.found + d.found, read: base.read + d.read, gone: base.gone + d.gone, stopped: d.stopped };
                    if !d.stopped {
                        let _ = c.execute("UPDATE vol SET seen = ?2 WHERE id = ?1", params![vol, now as i64]);
                    }
                }
                // Ce qui a été lu avant la coupure est gardé.
                Err(e) => err = Some(e),
            }
            !all.stopped
        };
        // Deux disques avec la même fiche (l'un est la copie de l'autre) : le premier seulement.
        let mut ids = HashSet::new();
        'disks: for v in vs.iter().filter(|v| !v.card && ids.insert(v.id.clone())) {
            // Disque de l'ordinateur : les dossiers de Studio 8 s'il y en a, jamais les logiciels.
            let starts = if is_system(&v.root) { studio_dirs(&v.root) } else { vec![v.root.clone()] };
            for d in starts {
                if !go(&mut c, &v.id, &v.disk, &v.root, &d) {
                    break 'disks;
                }
            }
        }
        for d in [app.path().picture_dir(), app.path().video_dir()].into_iter().flatten().filter(|d| d.is_dir()) {
            if stop() {
                break;
            }
            let (vol, disk, _) = find::place(&vs, &d);
            let root = vs.iter().find(|v| v.id == vol && !vol.is_empty()).map(|v| v.root.clone()).unwrap_or_else(|| d.clone());
            go(&mut c, &vol, &disk, &root, &d);
        }
        match err {
            Some(e) => Err(e),
            None => Ok(all),
        }
    })
    .await
}

#[tauri::command]
pub fn months_stop() {
    STOP.store(true, Ordering::SeqCst);
}

/// Après une suppression, un déplacement ou un changement de nom : ces dossiers seulement.
#[tauri::command]
pub async fn months_update(app: AppHandle, dirs: Vec<String>, deep: bool, tz: i64) -> R<Done> {
    work(move || {
        let (vs, now) = (find::vols(), crate::projects::now());
        let mut c = db(&store(&app)?)?;
        update(&mut c, &vs, &dirs, deep, tz, now)
    })
    .await
}

fn update(c: &mut Connection, vs: &[find::Vol], dirs: &[String], deep: bool, tz: i64, now: u64) -> R<Done> {
    let mut all = Done::default();
    for d in dirs.iter().map(PathBuf::from) {
        let (vol, disk, _) = find::place(vs, &d);
        // Un disque jamais lu le sera en entier plus tard.
        if c.query_row("SELECT 1 FROM vol WHERE id = ?1", [&vol], |_| Ok(())).is_err() {
            continue;
        }
        // Sur l'ordinateur, le dossier lui-même peut avoir été supprimé : on regarde s'il reste celui du dessus.
        let root = vs.iter().find(|v| !vol.is_empty() && v.id == vol).map(|v| v.root.clone()).or_else(|| d.ancestors().skip(1).find(|p| p.is_dir()).map(Path::to_path_buf));
        let Some(root) = root else { continue };
        let r = Scan { vol: &vol, disk: &disk, root: &root, tz, now, stop: &|| false }.run(c, &d, deep, &Dates::new(), &mut |_| {})?;
        all = Done { found: all.found + r.found, read: all.read + r.read, gone: all.gone + r.gone, stopped: false };
    }
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::SystemTime;

    struct Tmp(PathBuf);
    impl Drop for Tmp {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }
    fn tmp(n: &str) -> Tmp {
        let d = std::env::temp_dir().join(format!("s8-par-mois-{n}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        Tmp(d)
    }

    /// 2027-01-02 12:00 UTC.
    const NOW: u64 = 1_798_891_200_000;

    /// Un RAW réduit à sa date de prise de vue (TIFF : IFD0 -> EXIF -> DateTimeOriginal).
    fn nef(at: &str) -> Vec<u8> {
        let mut b = b"II*\0\x08\0\0\0".to_vec();
        b.extend([1u16, 0x8769, 4].iter().flat_map(|x| x.to_le_bytes()));
        b.extend([1u32, 26, 0].iter().flat_map(|x| x.to_le_bytes()));
        b.extend([1u16, 0x9003, 2].iter().flat_map(|x| x.to_le_bytes()));
        b.extend([20u32, 44, 0].iter().flat_map(|x| x.to_le_bytes()));
        b.extend(at.as_bytes());
        b.push(0);
        b
    }
    fn mov(sec: u32) -> Vec<u8> {
        let mut b = b"\0\0\0\x10ftypqt  \0\0\0\0\0\0\0\x1cmoov\0\0\0\x14mvhd\0\0\0\0".to_vec();
        b.extend((sec + 2_082_844_800).to_be_bytes());
        b.extend([0; 4]);
        b
    }
    fn put(root: &Path, rel: &str, data: &[u8], day: u64) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, data).unwrap();
        fs::File::options().write(true).open(&p).unwrap().set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(day * 86_400)).unwrap();
    }
    fn vol(id: &str, root: &Path) -> find::Vol {
        find::Vol { id: id.into(), disk: format!("Disque {id}"), root: root.into(), card: false }
    }
    fn full(c: &mut Connection, v: &find::Vol) -> R<Done> {
        let d = dates(c)?;
        let r = Scan { vol: &v.id, disk: &v.disk, root: &v.root, tz: 0, now: NOW, stop: &|| false }.run(c, &v.root, true, &d, &mut |_| {});
        if r.is_ok() {
            c.execute("UPDATE vol SET seen = 1 WHERE id = ?1", [&v.id]).unwrap();
        }
        r
    }
    fn month<'a>(v: &'a View, id: &str) -> &'a Month {
        v.months.iter().find(|m| m.id == id).unwrap_or_else(|| panic!("{id} : {:?}", v.months))
    }

    #[test]
    fn a_folder_names_its_person() {
        for (dir, cat, name, top) in [
            ("CLIENTS/Awa/PHOTOS/Shooting 1/RAW", "client", "Awa", "CLIENTS/Awa"),
            ("CLIENTS/Avril/PHOTOS/Shooting 1", "client", "Avril", "CLIENTS/Avril"),
            ("MODELES/Binta/VIDEOS/Tournage 2/RUSHES", "perso", "Binta", "MODELES/Binta"),
            ("MARIAGES/Stella et Marc/PHOTOS/Shooting 1/JPEG", "mariage", "Stella et Marc", "MARIAGES/Stella et Marc"),
            ("EVENEMENTS/Gala", "evenement", "Gala", "EVENEMENTS/Gala"),
            ("PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/02_SELECTION", "client", "Awa", "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre"),
            ("PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre", "", "Stella", "PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre"),
            ("MR KOBAYASHY 2026/CLIENT/decembre/anya", "client", "anya", "MR KOBAYASHY 2026/CLIENT/decembre/anya"),
            ("MR KOBAYASHY 2026/PHOTO RETOUCHE /decembre/anya", "", "anya", "MR KOBAYASHY 2026/PHOTO RETOUCHE /decembre/anya"),
            ("/Users/moi/Pictures/Plage", "", "Plage", "Users/moi/Pictures/Plage"),
            ("Users/moi/Pictures", "", "", "Users/moi/Pictures"),
            ("DCIM/100NIKON", "", "", "DCIM/100NIKON"),
            ("", "", "", ""),
        ] {
            assert_eq!(owner(dir), (cat, name.to_string(), top.to_string()), "{dir}");
        }
    }

    #[test]
    fn months_come_from_the_shooting_date_then_the_file() {
        let t = tmp("dates");
        let (root, v) = (t.0.join("d"), vol("a", &t.0.join("d")));
        let day = |y: &str| match y { "nov" => 20_770, _ => 20_800 }; // 2026-11-13, 2026-12-13
        put(&root, "CLIENTS/Awa/PHOTOS/Shooting 1/RAW/DSC_1.NEF", &nef("2026:12:12 15:42:10"), day("nov"));
        put(&root, "CLIENTS/Awa/PHOTOS/Shooting 1/RAW/DSC_1.jpg", b"pas une vraie image", day("dec"));
        put(&root, "CLIENTS/Awa/VIDEOS/Tournage 1/RUSHES/C1.MOV", &mov(1_797_000_000), day("nov"));
        put(&root, "MODELES/Binta/PHOTOS/Shooting 1/RAW/DSC_9.NEF", &nef("2026:11:02 09:00:00"), day("dec"));
        put(&root, "Divers/vieux.jpg", b"x", 3_652); // 1980 : date vide d'un disque exFAT
        put(&root, "Divers/horloge.NEF", &nef("2099:01:01 00:00:00"), 3_652);
        put(&root, "CLIENTS/Awa/PHOTOS/Shooting 1/CaptureOne/Cache/DSC_1.jpg", b"x", day("dec"));
        put(&root, "CLIENTS/Awa/notes.txt", b"x", day("dec"));
        fs::create_dir_all(root.join("CLIENTS/Zoé/PHOTOS")).unwrap();
        drives::tests::register_named(&root, "baladeur");
        let mut c = db(&t.0.join("liste")).unwrap();
        let vs = [v];
        assert_eq!(view(&c, &vs).unwrap().unread, ["Disque a"]);
        assert_eq!(full(&mut c, &vs[0]).unwrap(), Done { found: 6, read: 6, gone: 0, stopped: false });
        let w = view(&c, &vs).unwrap();
        assert!(w.unread.is_empty());
        assert_eq!(w.months.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["2026-12", "2026-11", SANS_DATE]);
        let dec = month(&w, "2026-12");
        assert_eq!((dec.photos, dec.videos, dec.by_file), (1, 1, 1), "RAW et JPEG côte à côte : une photo ; le JPEG suit la date du fichier");
        assert_eq!(dec.names, [("Awa".to_string(), 3)]);
        assert_eq!(month(&w, SANS_DATE).photos, 2);
        assert_eq!(month(&w, SANS_DATE).by_file, 0);
        assert!(Path::new(&dec.covers[0]).is_file());
        assert_eq!(w.people.iter().map(|p| (p.cat.as_str(), p.name.as_str(), p.photos)).collect::<Vec<_>>(), [("client", "Awa", 1), ("perso", "Binta", 1), ("client", "Zoé", 0)]);
        let p = photos(&c, &vs, "2026-12").unwrap();
        let mut got: Vec<_> = p.items.iter().map(|x| (x.entry.name.as_str(), x.who.as_str(), x.by_file)).collect();
        got.sort();
        assert_eq!(got, [("C1.MOV", "Awa", false), ("DSC_1.NEF", "Awa", false), ("DSC_1.jpg", "Awa", true)]);
        // Rien n'a changé : aucun fichier n'est rouvert.
        assert_eq!(full(&mut c, &vs[0]).unwrap(), Done { found: 6, read: 0, gone: 0, stopped: false });
        // Rien n'est écrit sur le disque.
        assert_eq!(shoots::subdirs(&root).len(), 3);
    }

    #[test]
    fn the_list_follows_what_moves_and_disappears() {
        let t = tmp("bouge");
        let root = t.0.join("d");
        let vs = [vol("a", &root)];
        for i in 1..=3 {
            put(&root, &format!("CLIENTS/Awa/PHOTOS/Shooting 1/RAW/DSC_{i}.NEF"), &nef("2026:12:12 15:42:10"), 20_000);
        }
        put(&root, "CLIENTS/Awa Koné/DSC_7.NEF", &nef("2026:12:12 15:42:10"), 20_000);
        let mut c = db(&t.0.join("liste")).unwrap();
        full(&mut c, &vs[0]).unwrap();
        let raw = root.join("CLIENTS/Awa/PHOTOS/Shooting 1/RAW");
        // Supprimée hors de l'application : absente tout de suite, comptée juste après la mise à jour.
        fs::remove_file(raw.join("DSC_1.NEF")).unwrap();
        assert_eq!(photos(&c, &vs, "2026-12").unwrap().items.len(), 3);
        let dirs = [raw.to_string_lossy().into_owned()];
        assert_eq!(update(&mut c, &vs, &dirs, false, 0, NOW).unwrap(), Done { found: 2, read: 0, gone: 1, stopped: false });
        assert_eq!(month(&view(&c, &vs).unwrap(), "2026-12").photos, 3);
        // Le dossier d'Awa change de nom ; « Awa Koné » n'est pas emportée.
        fs::rename(root.join("CLIENTS/Awa"), root.join("CLIENTS/Awa Traoré")).unwrap();
        let dirs = ["CLIENTS/Awa", "CLIENTS/Awa Traoré"].map(|d| root.join(d).to_string_lossy().into_owned());
        let d = update(&mut c, &vs, &dirs, true, 0, NOW).unwrap();
        assert_eq!((d.read, d.gone), (2, 2));
        assert_eq!(month(&view(&c, &vs).unwrap(), "2026-12").names, [("Awa Traoré".to_string(), 2), ("Awa Koné".to_string(), 1)]);
        // Rangé ailleurs pendant que l'application est fermée : la date déjà lue sert.
        fs::rename(root.join("CLIENTS"), root.join("MODELES")).unwrap();
        let d = full(&mut c, &vs[0]).unwrap();
        assert_eq!((d.found, d.read, d.gone), (3, 3, 3));
        assert_eq!(month(&view(&c, &vs).unwrap(), "2026-12").photos, 3);
    }

    #[test]
    fn an_unplugged_disk_keeps_its_photos_and_a_copy_counts_once() {
        let t = tmp("debranche");
        let (a, b) = (t.0.join("a"), t.0.join("b"));
        for r in [&a, &b] {
            put(r, "CLIENTS/Awa/PHOTOS/Shooting 1/RAW/DSC_1.NEF", &nef("2026:12:12 15:42:10"), 20_000);
        }
        put(&b, "CLIENTS/Awa/PHOTOS/Shooting 1/RAW/DSC_2.NEF", &nef("2026:12:12 15:43:10"), 20_000);
        let vs = [vol("a", &a), vol("b", &b)];
        let mut c = db(&t.0.join("liste")).unwrap();
        full(&mut c, &vs[0]).unwrap();
        full(&mut c, &vs[1]).unwrap();
        assert_eq!(month(&view(&c, &vs).unwrap(), "2026-12").photos, 2);
        assert!(month(&view(&c, &vs).unwrap(), "2026-12").off.is_empty());
        // « b » débranché : sa photo de plus est annoncée, pas celle qu'on a aussi sur « a ».
        let w = view(&c, &vs[..1]).unwrap();
        let off = [Off { disk: "Disque b".into(), count: 1 }];
        assert_eq!((month(&w, "2026-12").photos, &month(&w, "2026-12").off[..]), (2, &off[..]));
        assert_eq!(w.people[0].places.iter().filter(|p| p.path.is_empty()).count(), 1);
        let p = photos(&c, &vs[..1], "2026-12").unwrap();
        assert_eq!((p.items.len(), &p.off[..]), (1, &off[..]));
        // Débranché en pleine lecture : erreur claire, rien n'est effacé de la liste.
        fs::rename(&b, t.0.join("parti")).unwrap();
        assert!(full(&mut c, &vs[1]).unwrap_err().contains("débranché"));
        assert_eq!(month(&view(&c, &vs[..1]).unwrap(), "2026-12").photos, 2);
    }

    #[test]
    fn dates_read_and_refused() {
        let now = 20270104120000;
        assert_eq!(stamp("2026:12:12 15:42:10", now), Some(20261212154210));
        assert_eq!(stamp("2026-12-12", now), Some(20261212000000));
        for bad in ["", "0000:00:00 00:00:00", "1980:01:01 00:00:00", "2026:13:12 00:00:00", "2099:01:01 00:00:00", "    :  :  "] {
            assert_eq!(stamp(bad, now), None, "{bad}");
        }
        assert_eq!(local(1_798_761_599_000, 0), 20261231235959);
        assert_eq!(local(1_798_761_599_000, 60), 20270101005959);
        assert_eq!((month_id(20261212154210), month_id(0)), ("2026-12".into(), SANS_DATE.into()));
    }

    /// cargo test --lib --release cent_mille -- --ignored --nocapture
    #[test]
    #[ignore]
    fn cent_mille_photos() {
        let t = tmp("cent-mille");
        let c = db(&t.0).unwrap();
        for (v, n) in [("a", 100_000), ("b", 50_000)] {
            c.execute("INSERT INTO vol VALUES(?1, ?1, 1)", [v]).unwrap();
            c.execute("BEGIN", []).unwrap();
            for i in 0..n {
                let (who, m) = (i / 500, i / 7000 % 12 + 1);
                c.prepare_cached("INSERT INTO f VALUES(?1, ?2, ?3, 30000000, 1, 0, ?4, 0)").unwrap()
                    .execute(params![v, format!("CLIENTS/Personne {who}/PHOTOS/Shooting 1/RAW"), format!("DSC_{i:06}.NEF"), 20260001000000i64 + m * 100_000_000 + i % 1_000_000]).unwrap();
            }
            c.execute("COMMIT", []).unwrap();
        }
        let vs = [vol("a", &t.0)];
        let at = Instant::now();
        let w = view(&c, &vs).unwrap();
        println!("vue : {:?} ({} mois, {} personnes)", at.elapsed(), w.months.len(), w.people.len());
        let at = Instant::now();
        let p = photos(&c, &vs, "2026-12").unwrap();
        println!("un mois : {:?} ({} à débrancher)", at.elapsed(), p.off.len());
        assert_eq!(w.months.iter().map(|m| m.photos).sum::<usize>(), 100_000);
    }
}

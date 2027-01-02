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
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

type R<T> = Result<T, String>;
fn s(e: impl std::fmt::Display) -> String {
    e.to_string()
}

const SANS_DATE: &str = "sans-date";

// ---------- la liste gardée sur l'ordinateur ----------

/// Abîmée (coupure de courant, disque qui lâche), la liste est mise de côté : la prochaine lecture la refait.
fn mend(p: &Path) -> R<()> {
    let sound = || -> rusqlite::Result<bool> {
        let c = Connection::open(p)?;
        c.busy_timeout(Duration::from_secs(10))?;
        Ok(c.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0))? == "ok")
    };
    let broken = match sound() {
        Ok(x) => !x,
        Err(e) => matches!(e.sqlite_error_code(), Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)),
    };
    if broken {
        std::fs::rename(p, p.with_extension("abimee")).map_err(s)?;
        for e in ["db-wal", "db-shm"] {
            let _ = std::fs::remove_file(p.with_extension(e));
        }
    }
    Ok(())
}

fn db(dir: &Path) -> R<Connection> {
    std::fs::create_dir_all(dir).map_err(s)?;
    let p = dir.join("photos-par-mois.db");
    // Contrôlée une fois par démarrage.
    static SEEN: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());
    {
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        if !seen.contains(&p) {
            mend(&p)?;
            seen.insert(p.clone());
        }
    }
    let c = Connection::open(&p).map_err(s)?;
    c.busy_timeout(Duration::from_secs(10)).map_err(s)?;
    // `t` : AAAAMMJJhhmmss, 0 = inconnue ; `src` : 0 = prise de vue, 1 = date du fichier, 2 = aucune, 3 = encore en ligne (date du fichier).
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
    /// La même photo a la même clé sur tous les disques.
    key: u64,
}
const ONLINE: u8 = 3;
fn by_file(t: i64, src: u8) -> bool {
    t != 0 && (src == 1 || src == ONLINE)
}

fn is_archive(v: &find::Vol) -> bool {
    drives::read_config(&v.root).is_some_and(|c| c.role == "archive")
}

struct All {
    /// (identifiant, nom) ; `Row::vol` est une place dans cette liste.
    vols: Vec<(String, String)>,
    rows: Vec<Row>,
    /// Les autres disques où se trouve aussi la photo.
    copies: HashMap<u64, BTreeSet<usize>>,
}

/// Toutes les lignes : disques branchés d'abord, l'archive après les disques de travail. Une même photo sur deux
/// disques ne compte qu'une fois, sur le premier ; deux copies sur un même disque restent visibles toutes les deux.
fn rows(c: &Connection, vs: &[find::Vol]) -> R<All> {
    let archives: HashSet<&str> = vs.iter().filter(|v| is_archive(v)).map(|v| v.id.as_str()).collect();
    let mut vols: Vec<(String, String)> = c.prepare("SELECT id, disk FROM vol").map_err(s)?.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(s)?.flatten().collect();
    vols.sort_by_key(|v| (find::at(vs, &v.0, "").is_none(), archives.contains(v.0.as_str()), v.0.clone()));
    let mut out = Vec::new();
    let mut copies: HashMap<u64, BTreeSet<usize>> = HashMap::new();
    let mut seen: HashMap<u64, usize> = HashMap::new();
    let mut q = c.prepare("SELECT dir, name, size, video, t, src FROM f WHERE vol = ?1").map_err(s)?;
    for (vol, (id, _)) in vols.iter().enumerate() {
        let all = q.query_map([id], |r| Ok(Row { vol, dir: r.get(0)?, name: r.get(1)?, size: r.get::<_, i64>(2)? as u64, video: r.get(3)?, t: r.get(4)?, src: r.get(5)?, key: 0 })).map_err(s)?;
        for mut r in all.flatten() {
            let mut h = xxhash_rust::xxh3::Xxh3::new();
            (r.name.to_lowercase(), r.size, r.t).hash(&mut h);
            r.key = h.finish();
            if *seen.entry(r.key).or_insert(vol) == vol {
                out.push(r);
            } else {
                copies.entry(r.key).or_default().insert(vol);
            }
        }
    }
    Ok(All { vols, rows: out, copies })
}

// ---------- reconnaître un disque ----------

/// Le numéro que le système donne à un disque : deux disques « Sans nom » ne se confondent pas.
#[cfg(windows)]
fn serial(root: &Path) -> Option<String> {
    use windows::{core::HSTRING, Win32::Storage::FileSystem::GetVolumeInformationW};
    let mut n = 0u32;
    unsafe { GetVolumeInformationW(&HSTRING::from(root), None, Some(&mut n), None, None, None) }.ok()?;
    (n != 0).then(|| format!("{n:08x}"))
}
#[cfg(target_os = "macos")]
fn serial(root: &Path) -> Option<String> {
    use std::os::unix::ffi::OsStrExt;
    #[repr(C, packed(4))]
    struct Got {
        len: u32,
        uuid: [u8; 16],
    }
    let p = std::ffi::CString::new(root.as_os_str().as_bytes()).ok()?;
    let mut want: libc::attrlist = unsafe { std::mem::zeroed() };
    want.bitmapcount = libc::ATTR_BIT_MAP_COUNT;
    want.volattr = libc::ATTR_VOL_INFO | libc::ATTR_VOL_UUID;
    let mut got = Got { len: 0, uuid: [0; 16] };
    let ok = unsafe { libc::getattrlist(p.as_ptr(), (&raw mut want).cast(), (&raw mut got).cast(), size_of::<Got>(), 0) } == 0;
    let (len, uuid) = (got.len as usize, got.uuid);
    (ok && len == size_of::<Got>() && uuid != [0; 16]).then(|| uuid.iter().map(|b| format!("{b:02x}")).collect())
}
#[cfg(not(any(windows, target_os = "macos")))]
fn serial(_: &Path) -> Option<String> {
    None
}

/// Disque du réseau ou d'internet : le lire en entier ferait tout télécharger.
fn remote(root: &Path, name: &str) -> bool {
    let n = fold(name);
    ["google drive", "googledrive", "onedrive", "dropbox", "pcloud", "icloud"].iter().any(|x| n.starts_with(x)) || on_network(root)
}
#[cfg(windows)]
fn on_network(root: &Path) -> bool {
    const REMOTE: u32 = 4;
    unsafe { windows::Win32::Storage::FileSystem::GetDriveTypeW(&windows::core::HSTRING::from(root)) == REMOTE }
}
#[cfg(target_os = "macos")]
fn on_network(root: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(p) = std::ffi::CString::new(root.as_os_str().as_bytes()) else { return false };
    let mut f: libc::statfs = unsafe { std::mem::zeroed() };
    unsafe { libc::statfs(p.as_ptr(), &mut f) == 0 && f.f_flags & libc::MNT_LOCAL as u32 == 0 }
}
#[cfg(not(any(windows, target_os = "macos")))]
fn on_network(_: &Path) -> bool {
    false
}

/// Fichier resté en ligne (OneDrive, iCloud, Google Drive) : l'ouvrir le télécharge.
#[cfg(windows)]
fn online(md: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    // OFFLINE, RECALL_ON_OPEN, RECALL_ON_DATA_ACCESS.
    md.file_attributes() & (0x1000 | 0x4_0000 | 0x40_0000) != 0
}
#[cfg(target_os = "macos")]
fn online(md: &std::fs::Metadata) -> bool {
    use std::os::macos::fs::MetadataExt;
    const SF_DATALESS: u32 = 0x4000_0000;
    md.st_flags() & SF_DATALESS != 0
}
#[cfg(not(any(windows, target_os = "macos")))]
fn online(_: &std::fs::Metadata) -> bool {
    false
}

/// Les disques branchés. Sans fiche, un disque est reconnu à son numéro ; une fois enregistré, il reprend ce qui
/// était déjà lu. Un disque du réseau sans fiche est traité comme une carte : jamais lu.
fn disks(c: &Connection) -> R<Vec<find::Vol>> {
    let mut vs = find::vols();
    for v in &mut vs {
        let known = drives::read_config(&v.root).is_some();
        if !known && remote(&v.root, &v.disk) {
            v.card = true;
            continue;
        }
        let plain = serial(&v.root).map(|n| format!("#{n}"));
        if known {
            if let Some(old) = plain.or_else(|| v.root.file_name().map(|n| n.to_string_lossy().into_owned())) {
                adopt(c, &old, &v.id)?;
            }
        } else if let Some(id) = plain {
            v.id = id;
        }
    }
    Ok(vs)
}

fn adopt(c: &Connection, old: &str, new: &str) -> R<()> {
    let any: bool = c.query_row("SELECT EXISTS(SELECT 1 FROM vol WHERE id = ?1) OR EXISTS(SELECT 1 FROM f WHERE vol = ?1)", [old], |r| r.get(0)).map_err(s)?;
    if old == new || !any {
        return Ok(());
    }
    let tx = c.unchecked_transaction().map_err(s)?;
    tx.execute("INSERT OR IGNORE INTO f SELECT ?2, dir, name, size, mtime, video, t, src FROM f WHERE vol = ?1", [old, new]).map_err(s)?;
    tx.execute("INSERT OR IGNORE INTO vol SELECT ?2, disk, seen FROM vol WHERE id = ?1", [old, new]).map_err(s)?;
    forget(&tx, old)?;
    tx.commit().map_err(s)
}
fn forget(c: &Connection, id: &str) -> R<()> {
    c.execute("DELETE FROM f WHERE vol = ?1", [id]).map_err(s)?;
    c.execute("DELETE FROM vol WHERE id = ?1", [id]).map_err(s)?;
    Ok(())
}

/// Un disque reconnu seulement à son nom, et dont aucun dossier connu n'existe : c'est un autre disque du même nom.
fn stranger(c: &Connection, v: &find::Vol) -> R<bool> {
    let mut q = c.prepare("SELECT DISTINCT dir FROM f WHERE vol = ?1").map_err(s)?;
    let tops: BTreeSet<String> = q.query_map([&v.id], |r| r.get::<_, String>(0)).map_err(s)?.flatten().map(|d| d.split('/').next().unwrap_or("").to_string()).collect();
    Ok(!tops.is_empty() && !tops.iter().any(|t| t.is_empty() || v.root.join(t).is_dir()))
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
    id: String,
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
    /// Nom, fichiers, dont sur des disques débranchés, et une photo.
    names: Vec<(String, usize, usize, Option<String>)>,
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
    names: HashMap<String, (String, usize, usize, Option<String>)>,
    off: HashMap<usize, usize>,
}

fn view(c: &Connection, vs: &[find::Vol]) -> R<View> {
    let All { vols, rows: all, .. } = rows(c, vs)?;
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
        m.by_file += usize::from(by_file(r.t, r.src));
        if !here[r.vol] {
            *m.off.entry(r.vol).or_default() += 1;
        }
        let e = m.names.entry(fold(&name)).or_insert_with(|| (name.clone(), 0, 0, None));
        e.1 += 1;
        e.2 += usize::from(!here[r.vol]);
        // Une photo restée en ligne ne sert pas d'image : la montrer la téléchargerait.
        let shows = here[r.vol] && !r.video && r.src != ONLINE;
        if e.3.is_none() && shows {
            e.3 = path();
        }
        if name.is_empty() {
            continue;
        }
        let w = people.entry((cat, fold(&name))).or_insert_with(|| Who { cat, name: name.clone(), shots: HashSet::new(), videos: 0, cover: None, places: BTreeSet::new() });
        if r.video { w.videos += 1; } else { w.shots.insert(shot); }
        if shows && w.cover.as_ref().is_none_or(|x| x.0 < r.t) {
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
    let off_of = |off: HashMap<usize, usize>| offs(&vols, off);
    let mut months: Vec<Month> = months.into_iter().map(|(t, m)| {
        let mut names: Vec<_> = m.names.into_values().collect();
        names.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        Month {
            id: month_id(t * 100_000_000), photos: m.shots.len(), videos: m.videos, by_file: m.by_file, off: off_of(m.off),
            covers: names.iter().filter_map(|n| n.3.clone()).take(4).collect(),
            names: names.into_iter().filter(|n| !n.0.is_empty()).collect(),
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

fn offs(vols: &[(String, String)], off: HashMap<usize, usize>) -> Vec<Off> {
    let mut l: Vec<Off> = off.into_iter().map(|(v, count)| Off { id: vols[v].0.clone(), disk: vols[v].1.clone(), count }).collect();
    l.sort_by(|a, b| a.disk.cmp(&b.disk));
    l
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
    /// Les autres disques où une copie a été vue.
    copies: Vec<String>,
    /// Montrée depuis l'archive : il n'y en a plus sur un disque de travail branché.
    on_archive: bool,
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
    let All { vols, rows: all, copies } = rows(c, vs)?;
    let archive: HashSet<&str> = vs.iter().filter(|v| is_archive(v)).map(|v| v.id.as_str()).collect();
    let mut off: HashMap<usize, usize> = HashMap::new();
    let mut dirs: HashMap<(usize, String), HashMap<String, (bool, u64)>> = HashMap::new();
    for r in all.into_iter().filter(|r| month_id(r.t) == month) {
        if find::at(vs, &vols[r.vol].0, "").is_some() {
            dirs.entry((r.vol, r.dir)).or_default().insert(r.name, (by_file(r.t, r.src), r.key));
        } else {
            *off.entry(r.vol).or_default() += 1;
        }
    }
    let (vols, copies) = (&vols, &copies);
    let items = pool().install(|| dirs.into_par_iter().flat_map_iter(|((v, dir), names)| {
        let who = owner(&dir).1;
        let on_archive = archive.contains(vols[v].0.as_str());
        let list = find::at(vs, &vols[v].0, &dir).and_then(|p| scan::list(&p.to_string_lossy(), false).ok()).unwrap_or_default();
        list.into_iter().filter_map(move |e| names.get(&e.name).map(|(by_file, key)| Photo {
            who: who.clone(), by_file: *by_file, on_archive,
            copies: copies.get(key).map(|l| l.iter().map(|&x| vols[x].1.clone()).collect()).unwrap_or_default(), entry: e,
        }))
    }).collect());
    Ok(Photos { items, off: offs(vols, off) })
}

/// À qui sont ces dossiers : (clé, nom). Même clé : même type, même dossier de personne, même disque.
fn owners(vs: &[find::Vol], dirs: &[String]) -> Vec<(String, String)> {
    dirs.iter().map(|d| {
        let (vol, _, rel) = find::place(vs, Path::new(d));
        let (cat, name, top) = owner(&rel);
        (format!("{vol}|{cat}|{}", fold(&top)), name)
    }).collect()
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
        None => file_date(mtime, tz, now).map_or((0, 2), |t| (t, 1)),
    })
}
fn file_date(mtime: u64, tz: i64, now: i64) -> Option<i64> {
    stamp(&local(mtime, tz).to_string(), now)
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
    /// Fichier resté en ligne : à ne pas ouvrir.
    online: fn(&std::fs::Metadata) -> bool,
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

/// La racine ne se lit plus : débranché, ou refusé par le système (l'écran sait alors aider).
fn lost(disk: &str, e: &std::io::Error) -> String {
    if e.kind() == std::io::ErrorKind::PermissionDenied { format!("accès refusé à « {disk} » : {e}") } else { format!("le disque « {disk} » a été débranché") }
}

impl Scan<'_> {
    fn rel(&self, p: &Path) -> String {
        if self.vol.is_empty() { p.to_string_lossy().replace('\\', "/") } else { p.strip_prefix(self.root).unwrap_or(p).to_string_lossy().replace('\\', "/") }
    }

    /// Met la liste à jour pour `start` (et dessous si `deep`) : seuls les fichiers nouveaux ou changés sont ouverts.
    fn run(&self, c: &mut Connection, start: &Path, deep: bool, dates: &Dates, said: &mut dyn FnMut(&Done)) -> R<Done> {
        c.execute("INSERT INTO vol VALUES(?1, ?2, 0) ON CONFLICT(id) DO UPDATE SET disk = ?2", [self.vol, self.disk]).map_err(s)?;
        let alive = || self.root.read_dir().map(drop).map_err(|e| lost(self.disk, &e));
        let top = self.rel(start);
        let mut known: HashMap<String, HashMap<String, (u64, u64, u8)>> = HashMap::new();
        {
            // « CLIENTS/Awa » et tout ce qui commence par « CLIENTS/Awa/ » (« 0 » vient juste après « / »).
            let mut q = c.prepare("SELECT dir, name, size, mtime, src FROM f WHERE vol = ?1 AND (?2 = '' OR dir = ?2 OR (?3 AND dir >= ?2 || '/' AND dir < ?2 || '0'))").map_err(s)?;
            let mut it = q.query(params![self.vol, top, deep]).map_err(s)?;
            while let Some(r) = it.next().map_err(s)? {
                known.entry(r.get(0).map_err(s)?).or_default().insert(r.get(1).map_err(s)?, (r.get::<_, i64>(2).map_err(s)? as u64, r.get::<_, i64>(3).map_err(s)? as u64, r.get(4).map_err(s)?));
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
                list.push((name, md.len(), scan::ms(md.modified()), kind == "video", (self.online)(&md)));
            }
            let rel = self.rel(&dir);
            let old = known.remove(&rel).unwrap_or_default();
            done.found += list.len();
            if whole {
                let names: HashSet<&str> = list.iter().map(|x| x.0.as_str()).collect();
                gone.extend(old.keys().filter(|n| !names.contains(n.as_str())).map(|n| (rel.clone(), n.clone())));
            }
            let fresh: Vec<_> = list.into_iter().filter(|(n, size, mtime, _, away)| old.get(n).is_none_or(|o| (o.0, o.1) != (*size, *mtime) || (o.2 == ONLINE && !away))).collect();
            // Par petits lots : ce qui est lu est gardé même si le courant ou le disque lâche.
            for part in fresh.chunks(200) {
                if (self.stop)() {
                    done.stopped = true;
                    break;
                }
                let got: Vec<_> = pool().install(|| part.par_iter().filter_map(|(n, size, mtime, video, away)| {
                    let d = match dates.get(&same_file(n, *size, *mtime)) {
                        Some(t) => (*t, 0),
                        None if *away => (file_date(*mtime, self.tz, limit).unwrap_or(0), ONLINE),
                        None => read_date(&dir.join(n), *video, *mtime, self.tz, limit)?,
                    };
                    Some((n, size, mtime, video, d))
                }).collect());
                // Disque débranché pendant la lecture : ce lot n'est pas sûr.
                alive()?;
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
        alive()?;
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
    work(move || {
        let c = db(&store(&app)?)?;
        view(&c, &disks(&c)?)
    })
    .await
}

#[tauri::command]
pub async fn months_photos(app: AppHandle, month: String) -> R<Photos> {
    work(move || {
        let c = db(&store(&app)?)?;
        photos(&c, &disks(&c)?, &month)
    })
    .await
}

/// Avant d'envoyer des photos à quelqu'un : à qui est chaque dossier.
#[tauri::command]
pub async fn months_owners(dirs: Vec<String>) -> R<Vec<(String, String)>> {
    work(move || Ok(owners(&find::vols(), &dirs))).await
}

/// Oublie un disque débranché (perdu, vendu, remis à neuf). Rien n'est effacé dessus : rebranché, il est relu.
#[tauri::command]
pub async fn months_forget(app: AppHandle, id: String) -> R<()> {
    work(move || {
        let c = db(&store(&app)?)?;
        if id.is_empty() || disks(&c)?.iter().any(|v| v.id == id) {
            return Err("ce disque est branché".into());
        }
        forget(&c, &id)
    })
    .await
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
        let mut c = db(&store(&app)?)?;
        let (vs, now) = (disks(&c)?, crate::projects::now());
        let read = dates(&c)?;
        let stop = || STOP.load(Ordering::Relaxed);
        let (mut all, mut err) = (Done::default(), None);
        let strangers: Vec<String> = vs.iter().filter(|v| !v.card && !v.id.starts_with('#') && drives::read_config(&v.root).is_none() && stranger(&c, v).unwrap_or(false)).map(|v| v.id.clone()).collect();
        let mut go = |c: &mut Connection, vol: &str, disk: &str, root: &Path, start: &Path| {
            let base = all.clone();
            let scan = Scan { vol, disk, root, tz, now, stop: &stop, online };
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
        'disks: for v in vs.iter().filter(|v| !v.card && ids.insert(v.id.clone()) && !strangers.contains(&v.id)) {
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
        match err.or_else(|| strangers.first().map(|n| format!("deux disques différents s'appellent « {n} ». Enregistrez celui-ci dans Réglages, Disques, pour voir ses photos"))) {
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

/// Après une suppression, un déplacement, une copie ou un changement de nom : ces dossiers seulement, et le
/// dossier des fichiers de la liste.
#[tauri::command]
pub async fn months_update(app: AppHandle, dirs: Vec<String>, deep: bool, tz: i64) -> R<Done> {
    work(move || {
        let mut c = db(&store(&app)?)?;
        let (vs, now) = (disks(&c)?, crate::projects::now());
        update(&mut c, &vs, &dirs, deep, tz, now)
    })
    .await
}

fn update(c: &mut Connection, vs: &[find::Vol], dirs: &[String], deep: bool, tz: i64, now: u64) -> R<Done> {
    let mut all = Done::default();
    // Dates déjà lues, avant que les anciennes places ne soient retirées : un fichier déplacé n'est pas rouvert.
    let read = if deep { dates(c)? } else { Dates::new() };
    let mut todo = BTreeSet::new();
    for d in dirs.iter().map(PathBuf::from) {
        let file = !d.is_dir() && d.extension().is_some_and(|x| scan::kind_of(&x.to_string_lossy().to_lowercase()).is_some());
        match d.parent() {
            Some(up) if file => todo.insert((up.to_path_buf(), false)),
            _ => todo.insert((d, deep)),
        };
    }
    for (d, deep) in todo {
        let (vol, disk, _) = find::place(vs, &d);
        // Un disque jamais lu le sera en entier plus tard.
        if c.query_row("SELECT 1 FROM vol WHERE id = ?1", [&vol], |_| Ok(())).is_err() {
            continue;
        }
        // Sur l'ordinateur, le dossier lui-même peut avoir été supprimé : on regarde s'il reste celui du dessus.
        let root = vs.iter().find(|v| !vol.is_empty() && v.id == vol).map(|v| v.root.clone()).or_else(|| d.ancestors().skip(1).find(|p| p.is_dir()).map(Path::to_path_buf));
        let Some(root) = root else { continue };
        let r = Scan { vol: &vol, disk: &disk, root: &root, tz, now, stop: &|| false, online }.run(c, &d, deep, &read, &mut |_| {})?;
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
        let r = Scan { vol: &v.id, disk: &v.disk, root: &v.root, tz: 0, now: NOW, stop: &|| false, online }.run(c, &v.root, true, &d, &mut |_| {});
        if r.is_ok() {
            c.execute("UPDATE vol SET seen = 1 WHERE id = ?1", [&v.id]).unwrap();
        }
        r
    }
    fn month<'a>(v: &'a View, id: &str) -> &'a Month {
        v.months.iter().find(|m| m.id == id).unwrap_or_else(|| panic!("{id} : {:?}", v.months))
    }

    fn names(m: &Month) -> Vec<(&str, usize, usize)> {
        m.names.iter().map(|n| (n.0.as_str(), n.1, n.2)).collect()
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
        assert_eq!(names(dec), [("Awa", 3, 0)]);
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
        assert_eq!(month(&view(&c, &vs).unwrap(), "2026-12").names.iter().map(|n| (n.0.as_str(), n.1)).collect::<Vec<_>>(), [("Awa Traoré", 2), ("Awa Koné", 1)]);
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
        assert_eq!(names(month(&w, "2026-12")), [("Awa", 2, 1)]);
        let off = [Off { id: "b".into(), disk: "Disque b".into(), count: 1 }];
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
    fn a_moved_file_changes_folder_in_the_list() {
        let t = tmp("fichier");
        let root = t.0.join("d");
        let vs = [vol("a", &root)];
        for i in 1..=3 {
            put(&root, &format!("CLIENTS/Awa/DSC_{i}.NEF"), &nef("2026:12:12 15:42:10"), 20_000);
        }
        let mut c = db(&t.0.join("liste")).unwrap();
        full(&mut c, &vs[0]).unwrap();
        fs::create_dir_all(root.join("CLIENTS/Fatou/TRI")).unwrap();
        let (from, to) = (root.join("CLIENTS/Awa/DSC_1.NEF"), root.join("CLIENTS/Fatou/TRI/DSC_1.NEF"));
        fs::rename(&from, &to).unwrap();
        let dirs = [&from, &to].map(|p| p.to_string_lossy().into_owned());
        let d = update(&mut c, &vs, &dirs, true, 0, NOW).unwrap();
        assert_eq!((d.read, d.gone), (1, 1));
        assert_eq!(names(month(&view(&c, &vs).unwrap(), "2026-12")), [("Awa", 2, 0), ("Fatou", 1, 0)]);
    }

    #[test]
    fn the_work_disk_comes_before_the_archive() {
        let t = tmp("archive");
        let (a, z) = (t.0.join("a"), t.0.join("z"));
        for r in [&a, &z] {
            put(r, "CLIENTS/Awa/DSC_1.NEF", &nef("2026:12:12 15:42:10"), 20_000);
        }
        drives::tests::register_named(&a, "archive");
        drives::tests::register_named(&z, "baladeur");
        let vs = [vol("a", &a), vol("z", &z)];
        let mut c = db(&t.0.join("liste")).unwrap();
        for v in &vs {
            full(&mut c, v).unwrap();
        }
        let p = photos(&c, &vs, "2026-12").unwrap().items;
        assert!(p.len() == 1 && Path::new(&p[0].entry.path).starts_with(&z) && !p[0].on_archive);
        assert_eq!(p[0].copies, ["Disque a"]);
        // Supprimée du disque de travail : la copie se présente comme telle.
        fs::remove_file(z.join("CLIENTS/Awa/DSC_1.NEF")).unwrap();
        update(&mut c, &vs, &[z.join("CLIENTS/Awa").to_string_lossy().into_owned()], false, 0, NOW).unwrap();
        let p = photos(&c, &vs, "2026-12").unwrap().items;
        assert!(p.len() == 1 && p[0].on_archive && p[0].copies.is_empty());
    }

    #[test]
    fn owners_keep_people_of_the_same_name_apart() {
        let t = tmp("qui");
        let vs = [vol("a", &t.0.join("a")), vol("b", &t.0.join("b"))];
        let of = |v: &str, d: &str| owners(&vs, &[t.0.join(v).join(d).to_string_lossy().into_owned()]).remove(0);
        let awa = of("a", "CLIENTS/Awa/PHOTOS/Shooting 1/RAW");
        assert!(awa.1 == "Awa" && awa.0 == of("a", "CLIENTS/AWA/PHOTOS/Shooting 2").0);
        for other in [of("a", "MODELES/Awa/PHOTOS"), of("b", "CLIENTS/Awa/PHOTOS")] {
            assert!(other.1 == "Awa" && other.0 != awa.0);
        }
        assert!(of("a", "DCIM/100NIKON").1.is_empty() && of("a", "DCIM/100NIKON").0 != of("a", "DCIM/101NIKON").0);
    }

    #[test]
    fn a_registered_disk_takes_back_what_was_read() {
        let t = tmp("adopte");
        let root = t.0.join("d");
        for i in 1..=2 {
            put(&root, &format!("CLIENTS/Awa/DSC_{i}.NEF"), &nef("2026:12:12 15:42:10"), 20_000);
        }
        let mut c = db(&t.0.join("liste")).unwrap();
        full(&mut c, &vol("#12ab", &root)).unwrap();
        adopt(&c, "#12ab", "fiche").unwrap();
        let vs = [vol("fiche", &root)];
        fs::remove_file(root.join("CLIENTS/Awa/DSC_1.NEF")).unwrap();
        assert_eq!(full(&mut c, &vs[0]).unwrap(), Done { found: 1, read: 0, gone: 1, stopped: false });
        let w = view(&c, &vs).unwrap();
        assert!(month(&w, "2026-12").photos == 1 && month(&w, "2026-12").off.is_empty() && w.unread.is_empty());
        forget(&c, "fiche").unwrap();
        assert!(view(&c, &[]).unwrap().months.is_empty());
    }

    #[test]
    fn another_disk_of_the_same_name_is_noticed() {
        let t = tmp("homonyme");
        let (a, b) = (t.0.join("a"), t.0.join("b"));
        put(&a, "CLIENTS/Awa/DSC_1.NEF", &nef("2026:12:12 15:42:10"), 20_000);
        put(&b, "Vacances/DSC_1.NEF", &nef("2026:12:12 15:42:10"), 20_000);
        let mut c = db(&t.0.join("liste")).unwrap();
        full(&mut c, &vol("NO NAME", &a)).unwrap();
        assert!(!stranger(&c, &vol("NO NAME", &a)).unwrap());
        assert!(stranger(&c, &vol("NO NAME", &b)).unwrap());
        assert!(!stranger(&c, &vol("neuf", &b)).unwrap());
    }

    #[test]
    fn a_file_kept_online_is_not_opened() {
        let t = tmp("en-ligne");
        let root = t.0.join("d");
        put(&root, "Plage/DSC_1.NEF", &nef("2026:11:02 09:00:00"), 20_800); // fichier de décembre
        let mut c = db(&t.0.join("liste")).unwrap();
        let v = vol("a", &root);
        let mut go = |online: fn(&fs::Metadata) -> bool| {
            Scan { vol: &v.id, disk: &v.disk, root: &v.root, tz: 0, now: NOW, stop: &|| false, online }.run(&mut c, &v.root, true, &Dates::new(), &mut |_| {}).unwrap();
            let w = view(&c, std::slice::from_ref(&v)).unwrap();
            (w.months[0].id.clone(), w.months[0].by_file, w.months[0].covers.len())
        };
        assert_eq!(go(|_| true), ("2026-12".into(), 1, 0));
        // Téléchargé depuis : la vraie date est lue, et elle reste s'il repart en ligne.
        assert_eq!(go(|_| false), ("2026-11".into(), 0, 1));
        assert_eq!(go(|_| true), ("2026-11".into(), 0, 1));
    }

    #[test]
    fn a_damaged_list_starts_again() {
        let t = tmp("abimee");
        fs::write(t.0.join("photos-par-mois.db"), vec![7u8; 9000]).unwrap();
        let c = db(&t.0).unwrap();
        assert!(view(&c, &[]).unwrap().months.is_empty());
        assert!(t.0.join("photos-par-mois.abimee").is_file());
    }

    #[test]
    fn a_refusal_is_not_an_unplugged_disk() {
        assert!(lost("X", &std::io::Error::from_raw_os_error(13)).contains("os error 13") || cfg!(windows));
        assert!(lost("X", &std::io::Error::from(std::io::ErrorKind::NotFound)).contains("débranché"));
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

//! Projets : une fiche `.planche.json` dans chaque dossier de projet (donc sur le disque
//! externe, visible depuis le Mac comme depuis le PC). Import depuis une carte, archivage.

use crate::drives::{self, Category, DriveConfig};
use crate::files::{self, CopyJob, Report};
use crate::{preview, scan};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

pub const FILE: &str = ".planche.json";

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub client: String,
    /// perso | client | mariage
    pub category: String,
    /// photo | video
    pub media: String,
    pub created: u64,
    pub shoot_date: String,
    /// Délai de livraison en jours (aucun pour les projets perso).
    pub deadline_days: Option<u32>,
    /// tri | retouche | a_livrer | livre
    pub status: String,
    pub delivered_at: Option<u64>,
    pub last_activity: u64,
    pub archived_at: Option<u64>,
    pub archive_path: String,
    pub notes: String,
    /// Nombre de photos choisies par le client, à livrer.
    pub deliver_count: Option<u32>,
    /// Personne qui s'occupe de la retouche.
    pub assignee: String,
    /// Galerie de sélection en ligne envoyée au client.
    pub gallery: Option<crate::online::Gallery>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectEntry {
    #[serde(flatten)]
    pub project: Project,
    pub path: String,
    pub drive_path: String,
    pub drive_name: String,
    pub last_file_change: u64,
    pub file_count: usize,
}

pub fn load(dir: &Path) -> Option<Project> {
    serde_json::from_str(&fs::read_to_string(dir.join(FILE)).ok()?).ok()
}

pub fn save(dir: &Path, p: &Project) -> Result<(), String> {
    // Écriture atomique : un disque débranché en plein enregistrement ne
    // laisse pas un fichier de projet à moitié écrit.
    let s = serde_json::to_string_pretty(p).map_err(|e| e.to_string())?;
    let tmp = dir.join(".planche.json.tmp");
    fs::write(&tmp, s).map_err(|e| e.to_string())?;
    fs::rename(&tmp, dir.join(FILE)).map_err(|e| e.to_string())
}

pub fn find_root(path: &Path) -> Option<PathBuf> {
    path.ancestors().take(8).find(|a| a.join(FILE).exists()).map(Path::to_path_buf)
}

/// Enregistre une activité (étoiles, couleurs, copie) sur le projet qui contient `path`.
pub fn touch(path: &Path) {
    if let Some(root) = find_root(path) {
        if let Some(mut p) = load(&root) {
            p.last_activity = now();
            let _ = save(&root, &p);
        }
    }
}

fn stats(dir: &Path, depth: u32, last: &mut u64, count: &mut usize) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name == FILE || name.starts_with('.') {
            continue;
        }
        let Ok(md) = e.metadata() else { continue };
        if md.is_dir() {
            if depth < 4 {
                stats(&e.path(), depth + 1, last, count);
            }
            continue;
        }
        let ext = Path::new(&name).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        if scan::kind_of(&ext).is_some() {
            *count += 1;
        }
        *last = (*last).max(scan::ms(md.modified()));
    }
}

fn find_projects(dir: &Path, depth: u32, out: &mut Vec<PathBuf>) {
    if dir.join(FILE).exists() {
        out.push(dir.to_path_buf());
        return;
    }
    if depth == 0 {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        if e.file_type().map(|t| t.is_dir()).unwrap_or(false) && !scan::is_hidden(&e.file_name().to_string_lossy()) {
            find_projects(&e.path(), depth - 1, out);
        }
    }
}

/// Type de projet d'un dossier principal d'après son nom (CLIENT, WEDDING, PROJET PERSO…).
pub fn main_category(name: &str) -> Option<&'static str> {
    let n: String = name.to_lowercase().chars().filter(|c| c.is_alphanumeric() || *c == ' ').collect();
    let n = n.trim_start_matches(|c: char| c.is_ascii_digit() || c == ' ');
    if n.contains("livr") || n.contains("retouch") {
        return None;
    }
    if n.contains("wedding") || n.contains("mariage") {
        Some("mariage")
    } else if n.contains("evenement") || n.contains("événement") || n.contains("event") || n.contains("anniv") {
        Some("evenement")
    } else if n.contains("perso") {
        Some("perso")
    } else if n == "client" || n == "clients" || n.starts_with("client ") || n.starts_with("clients ") {
        Some("client")
    } else {
        None
    }
}

/// Nombre de photos/vidéos, date du plus ancien et du plus récent fichier.
fn span(dir: &Path, depth: u32, acc: &mut (usize, u64, u64)) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(md) = e.metadata() else { continue };
        if md.is_dir() {
            if depth < 3 {
                span(&e.path(), depth + 1, acc);
            }
            continue;
        }
        let ext = Path::new(&name).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        if scan::kind_of(&ext).is_some() {
            let t = scan::ms(md.modified());
            acc.0 += 1;
            acc.1 = if acc.1 == 0 { t } else { acc.1.min(t) };
            acc.2 = acc.2.max(t);
        }
        if acc.0 > 5000 {
            return;
        }
    }
}

/// Jour du shooting d'un dossier, lu dans les photos elles-mêmes (date de prise de vue
/// enregistrée par l'appareil) : le jour où le plus de photos ont été prises. De vieilles
/// photos glissées dans le dossier ne changent donc pas la date. Sans photo lisible, on
/// prend le jour où le plus de fichiers ont été enregistrés. Format « AAAA-MM-JJ ».
pub fn shoot_day(dir: &Path) -> Option<String> {
    let list = scan::list(&dir.to_string_lossy(), true).ok()?;
    if list.is_empty() {
        return None;
    }
    let photos: Vec<&scan::Entry> = list.iter().filter(|e| e.kind != "video").collect();
    let mut days: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    // Au plus 120 photos lues, réparties dans tout le dossier : rapide même sur un gros mariage.
    let step = (photos.len() / 120).max(1);
    for e in photos.iter().step_by(step) {
        if let Some(t) = preview::capture_time(Path::new(&e.path)) {
            if t.len() >= 10 && !t.starts_with("0000") {
                *days.entry(t[..10].replace(':', "-")).or_default() += 1;
            }
        }
    }
    if days.is_empty() {
        for e in &list {
            *days.entry(files::ymd(e.mtime)).or_default() += 1;
        }
    }
    days.into_iter().max_by(|a, b| a.1.cmp(&b.1).then(a.0.cmp(&b.0))).map(|(d, _)| d)
}

/// « AAAA-MM-JJ » -> millisecondes (minuit UTC).
fn day_ms(d: &str) -> Option<u64> {
    let mut it = d.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, dd) = (it.next()??, it.next()??, it.next()??);
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + dd - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    u64::try_from(days * 86_400_000).ok()
}

/// Un dossier rangé dans CLIENT, WEDDING ou PROJET PERSO devient un projet tout seul.
/// Date du shooting = date de ses plus anciens fichiers. Un dossier sans nouveau
/// fichier depuis plus de 45 jours est considéré comme déjà livré (modifiable ensuite).
fn auto_track(dir: &Path, category: &str) -> Option<()> {
    if dir.join(FILE).exists() {
        return Some(());
    }
    let mut acc = (0usize, 0u64, 0u64);
    span(dir, 0, &mut acc);
    let n = now();
    let (first, last) = if acc.0 == 0 { (n, n) } else { (acc.1, acc.2) };
    let shoot = shoot_day(dir).unwrap_or_else(|| files::ymd(first));
    let shot_at = day_ms(&shoot).unwrap_or(first);
    let videos_only = acc.0 > 0 && {
        let list = scan::list(&dir.to_string_lossy(), true).unwrap_or_default();
        !list.is_empty() && list.iter().all(|e| e.kind == "video")
    };
    // Shooting de plus de 45 jours et plus rien de nouveau depuis : déjà livré.
    let old = n.saturating_sub(shot_at) > 45 * 86_400_000 && n.saturating_sub(last) > 45 * 86_400_000;
    let p = Project {
        id: format!("{:016x}", xxhash_rust::xxh3::xxh3_64(format!("{}{n}", dir.display()).as_bytes())),
        name: dir.file_name()?.to_string_lossy().into_owned(),
        category: category.into(),
        media: if videos_only { "video".into() } else { "photo".into() },
        created: shot_at,
        shoot_date: shoot,
        deadline_days: default_deadline(category),
        status: if old { "livre".into() } else { "tri".into() },
        delivered_at: if old { Some(last) } else { None },
        last_activity: last,
        ..Default::default()
    };
    save(dir, &p).ok()
}

/// Dossiers principaux d'un disque (à la racine ou un niveau en dessous) et leurs sous-dossiers = projets.
fn auto_projects(root: &Path, out: &mut Vec<PathBuf>) {
    let subdirs = |d: &Path| -> Vec<PathBuf> {
        fs::read_dir(d).into_iter().flatten().flatten()
            .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false) && !scan::is_hidden(&e.file_name().to_string_lossy()))
            .map(|e| e.path()).collect()
    };
    let mut mains: Vec<(PathBuf, &'static str)> = Vec::new();
    for a in subdirs(root) {
        let name = a.file_name().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default();
        if let Some(c) = main_category(&name) {
            mains.push((a, c));
            continue;
        }
        for b in subdirs(&a) {
            let name = b.file_name().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default();
            if let Some(c) = main_category(&name) {
                mains.push((b, c));
            }
        }
    }
    for (m, cat) in mains {
        for d in subdirs(&m) {
            if auto_track(&d, cat).is_some() {
                out.push(d);
            }
        }
    }
}

/// Une image disque d'installation (.dmg ouvert) n'est pas un disque de travail.
pub fn is_installer_volume(root: &Path) -> bool {
    fs::read_dir(root).into_iter().flatten().flatten().any(|e| e.file_name().to_string_lossy().ends_with(".app"))
}

/// Tous les projets des disques branchés : ceux des disques enregistrés, et les
/// dossiers rangés dans CLIENT / WEDDING / PROJET PERSO de n'importe quel disque.
pub fn list_all() -> Vec<ProjectEntry> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for v in drives::volumes() {
        if v.is_card {
            continue;
        }
        let root = PathBuf::from(&v.path);
        if is_installer_volume(&root) {
            continue;
        }
        let mut dirs = Vec::new();
        if let Some(c) = &v.config {
            for top in [&c.layout.photos, &c.layout.videos] {
                find_projects(&root.join(top), 6, &mut dirs);
            }
        }
        auto_projects(&root, &mut dirs);
        let drive_name = v.config.as_ref().map(|c| c.name.clone()).unwrap_or_else(|| v.name.clone());
        for d in dirs {
            if !seen.insert(d.clone()) {
                continue;
            }
            let Some(p) = load(&d) else { continue };
            let (mut last, mut count) = (0, 0);
            if p.status != "livre" {
                stats(&d, 0, &mut last, &mut count);
            }
            out.push(ProjectEntry {
                project: p,
                path: d.to_string_lossy().into_owned(),
                drive_path: v.path.clone(),
                drive_name: drive_name.clone(),
                last_file_change: last,
                file_count: count,
            });
        }
    }
    out
}

pub fn default_deadline(cat: &str) -> Option<u32> {
    match cat {
        "client" => Some(7),
        "mariage" => Some(30),
        "evenement" => Some(14),
        _ => None,
    }
}

/// Suit un dossier existant comme projet.
pub fn track(dir: &Path, category: &str, media: &str, name: Option<String>) -> Result<Project, String> {
    if let Some(p) = load(dir) {
        return Ok(p);
    }
    let n = now();
    let p = Project {
        id: format!("{:016x}", xxhash_rust::xxh3::xxh3_64(format!("{}{n}", dir.display()).as_bytes())),
        name: name.unwrap_or_else(|| dir.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()),
        category: category.into(),
        media: media.into(),
        created: n,
        shoot_date: shoot_day(dir).unwrap_or_else(|| files::ymd(n)),
        deadline_days: default_deadline(category),
        status: "tri".into(),
        last_activity: n,
        ..Default::default()
    };
    save(dir, &p)?;
    Ok(p)
}

// ---------- import ----------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SourceFile {
    pub path: String,
    pub name: String,
    pub kind: &'static str,
    pub size: u64,
    pub mtime: u64,
    /// Heure de prise de vue lue dans le fichier, « AAAA-MM-JJ HH:MM:SS » (heure de l'appareil).
    pub taken: Option<String>,
}

/// Liste une carte ou un dossier de capture, avec l'heure de prise de vue de chaque fichier.
pub fn scan_source(path: &str) -> Result<Vec<SourceFile>, String> {
    let entries = scan::list(path, true)?;
    let n = entries.len();
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 8);
    let chunk = n.div_ceil(threads).max(1);
    let mut out: Vec<SourceFile> = Vec::with_capacity(n);
    std::thread::scope(|sc| {
        let handles: Vec<_> = entries
            .chunks(chunk)
            .map(|part| {
                sc.spawn(move || {
                    part.iter()
                        .map(|e| SourceFile {
                            taken: if e.kind == "video" {
                                None
                            } else {
                                preview::capture_time(Path::new(&e.path)).map(|t| {
                                    // « 2026:12:20 15:04:05 » -> « 2026-12-20 15:04:05 »
                                    let mut t = t.into_bytes();
                                    if t.len() >= 10 {
                                        t[4] = b'-';
                                        t[7] = b'-';
                                    }
                                    String::from_utf8_lossy(&t).into_owned()
                                })
                            },
                            path: e.path.clone(),
                            name: e.name.clone(),
                            kind: e.kind,
                            size: e.size,
                            mtime: e.mtime,
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        for h in handles {
            if let Ok(v) = h.join() {
                out.extend(v);
            }
        }
    });
    Ok(out)
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ImportReq {
    pub files: Vec<String>,
    pub drive: String,
    pub category: String,
    pub name: String,
    #[serde(default)]
    pub client: String,
    /// AAAA-MM-JJ : choisit la semaine de rangement.
    pub date: String,
    pub deadline_days: Option<u32>,
    pub rename: Option<String>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub deliver_count: Option<u32>,
    #[serde(default)]
    pub assignee: String,
    /// Vidéos d'un autre shooting : leur propre nom de projet. Vide = même shooting, même nom.
    #[serde(default)]
    pub video_name: Option<String>,
    /// Dossiers choisis à la main par l'utilisateur (sinon rangement automatique par date).
    #[serde(default)]
    pub photo_dest: Option<String>,
    #[serde(default)]
    pub video_dest: Option<String>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub photo_dir: Option<String>,
    pub video_dir: Option<String>,
    pub report: Report,
}

fn parse_date(d: &str) -> Option<(i32, u32, u32)> {
    let mut it = d.split('-');
    let y = it.next()?.parse().ok()?;
    let m: u32 = it.next()?.parse().ok()?;
    let dd: u32 = it.next()?.parse().ok()?;
    ((1..=12).contains(&m) && dd >= 1 && dd <= drives::days_in_month(y, m)).then_some((y, m, dd))
}

pub fn import(app: Option<&AppHandle>, req: ImportReq) -> Result<ImportResult, String> {
    let root = PathBuf::from(&req.drive);
    // Dossiers choisis à la main : le disque n'a pas besoin d'être enregistré.
    let set = |d: &Option<String>| d.as_deref().is_some_and(|d| !d.trim().is_empty());
    let has_video = |f: &String| scan::kind_of(&Path::new(f).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default()) == Some("video");
    let all_custom = (set(&req.photo_dest) || !req.files.iter().any(|f| !has_video(f)))
        && (set(&req.video_dest) || !req.files.iter().any(|f| has_video(f)));
    let cfg: DriveConfig = match drives::read_config(&root) {
        Some(c) => c,
        None if all_custom => DriveConfig { id: String::new(), name: String::new(), role: String::new(), layout: Default::default(), created: 0 },
        None => return Err("dites d'abord si ce disque est un baladeur ou une archive, ou choisissez le dossier à la main".into()),
    };
    let cat: Category = cfg.layout.category(&req.category).ok_or("type de projet inconnu")?;
    let (y, m, d) = parse_date(&req.date).ok_or("date invalide")?;
    let (photos, videos): (Vec<String>, Vec<String>) = req.files.iter().cloned().partition(|f| {
        let ext = Path::new(f).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        scan::kind_of(&ext) != Some("video")
    });
    let total = req.files.len();
    let id = format!("{:016x}", xxhash_rust::xxh3::xxh3_64(format!("{}{}{}", req.name, req.date, now()).as_bytes()));
    let mut res = ImportResult::default();
    let mut done = 0;
    for (video, list) in [(false, &photos), (true, &videos)] {
        if list.is_empty() {
            continue;
        }
        let l = &cfg.layout;
        let separate = req.video_name.as_deref().map(str::trim).filter(|n| video && !n.is_empty() && *n != req.name.trim());
        let name = separate.unwrap_or(&req.name).to_string();
        let pid = if separate.is_some() { format!("{id}v") } else { id.clone() };
        let subdirs = if video { &l.video_subdirs } else { &l.photo_subdirs };
        let custom = if video { &req.video_dest } else { &req.photo_dest };
        let (pdir, dest) = match custom.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
            Some(c) => {
                let p = PathBuf::from(c);
                fs::create_dir_all(&p).map_err(|e| e.to_string())?;
                (p.clone(), p)
            }
            None => {
                let week = drives::week_dir(&root, l, video, &cat, y, m, d);
                let pdir = drives::project_dir(&week, &cat, &name, subdirs)?;
                let dest = subdirs.first().map(|s| pdir.join(s)).unwrap_or_else(|| pdir.clone());
                (pdir, dest)
            }
        };
        files::copy_into(
            app,
            CopyJob { files: list, dest: &dest, pattern: req.rename.as_deref(), start: 1, project: &name },
            done,
            total,
            &mut res.report,
        );
        done += list.len();
        let mut p = load(&pdir).unwrap_or_else(|| Project {
            id: pid.clone(),
            name: name.clone(),
            client: req.client.clone(),
            category: req.category.clone(),
            media: if video { "video" } else { "photo" }.into(),
            created: now(),
            shoot_date: req.date.clone(),
            deadline_days: req.deadline_days,
            status: "tri".into(),
            notes: req.notes.clone(),
            deliver_count: req.deliver_count,
            assignee: req.assignee.clone(),
            ..Default::default()
        });
        p.last_activity = p.last_activity.max(p.created);
        save(&pdir, &p)?;
        let s = Some(pdir.to_string_lossy().into_owned());
        if video {
            res.video_dir = s;
        } else {
            res.photo_dir = s;
        }
    }
    res.report.dest = res.photo_dir.clone().or(res.video_dir.clone()).unwrap_or_default();
    Ok(res)
}

/// Crée (ou retrouve) le dossier d'un projet photo sans rien copier : sert au
/// shooting en connecté. Renvoie (dossier du projet, dossier où arrivent les RAW).
pub fn prepare(req: &ImportReq) -> Result<(String, String), String> {
    let root = PathBuf::from(&req.drive);
    let cfg: DriveConfig = drives::read_config(&root).ok_or("ce disque n'est pas encore enregistré dans Studio 8 Sélection")?;
    let cat: Category = cfg.layout.category(&req.category).ok_or("type de projet inconnu")?;
    let (y, m, d) = parse_date(&req.date).ok_or("date invalide")?;
    let l = &cfg.layout;
    let week = drives::week_dir(&root, l, false, &cat, y, m, d);
    let pdir = drives::project_dir(&week, &cat, &req.name, &l.photo_subdirs)?;
    let dest = l.photo_subdirs.first().map(|s| pdir.join(s)).unwrap_or_else(|| pdir.clone());
    fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    if load(&pdir).is_none() {
        let n = now();
        let p = Project {
            id: format!("{:016x}", xxhash_rust::xxh3::xxh3_64(format!("{}{}{n}", req.name, req.date).as_bytes())),
            name: req.name.clone(),
            client: req.client.clone(),
            category: req.category.clone(),
            media: "photo".into(),
            created: n,
            shoot_date: req.date.clone(),
            deadline_days: req.deadline_days,
            status: "tri".into(),
            notes: req.notes.clone(),
            deliver_count: req.deliver_count,
            assignee: req.assignee.clone(),
            last_activity: n,
            ..Default::default()
        };
        save(&pdir, &p)?;
    }
    Ok((pdir.to_string_lossy().into_owned(), dest.to_string_lossy().into_owned()))
}

/// Copie (vérifiée) un projet vers le disque d'archive, au même emplacement relatif.
pub fn archive(app: Option<&AppHandle>, dir: &Path, archive_root: &Path) -> Result<Report, String> {
    let src_root = drives::drive_root_of(dir).ok_or("le projet n'est pas sur un disque Studio 8 Sélection")?;
    let rel = dir.strip_prefix(&src_root).map_err(|e| e.to_string())?;
    let dst = archive_root.join(rel);
    let mut rep = Report::default();
    files::copy_tree(app, dir, &dst, &mut rep);
    if rep.failed.is_empty() {
        if let Some(mut p) = load(dir) {
            p.archived_at = Some(now());
            p.archive_path = dst.to_string_lossy().into_owned();
            save(dir, &p)?;
            save(&dst, &p)?;
        }
    }
    Ok(rep)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn import_into_week_and_archive() {
        let base = std::env::temp_dir().join("planche_import_test");
        let _ = fs::remove_dir_all(&base);
        let card = base.join("card/DCIM/100NIKON");
        fs::create_dir_all(&card).unwrap();
        fs::write(card.join("DSC_0001.NEF"), vec![1u8; 2000]).unwrap();
        fs::write(card.join("DSC_0002.NEF"), vec![2u8; 2000]).unwrap();
        fs::write(card.join("DSC_0003.MOV"), vec![3u8; 4000]).unwrap();
        let drive = base.join("baladeur");
        fs::create_dir_all(&drive).unwrap();
        drives::register(&drive, "Baladeur 1", "baladeur").unwrap();
        drives::ensure_tree(&drive, 2026, 12, 15).unwrap();
        let src = scan_source(base.join("card").to_str().unwrap()).unwrap();
        assert_eq!(src.len(), 3);
        let res = import(
            None,
            ImportReq {
                files: src.iter().map(|f| f.path.clone()).collect(),
                drive: drive.to_string_lossy().into_owned(),
                category: "mariage".into(),
                name: "Mariage Kouamé & Awa".into(),
                client: "Kouamé".into(),
                date: "2026-12-19".into(),
                deadline_days: Some(30),
                rename: None,
                notes: String::new(),
                deliver_count: None,
                assignee: String::new(),
                video_name: None,
                photo_dest: None,
                video_dest: None,
            },
        )
        .unwrap();
        assert_eq!(res.report.copied, 3, "{:?}", res.report.failed);
        let pd = PathBuf::from(res.photo_dir.unwrap());
        assert!(pd.ends_with("PHOTOS/MARIAGES/2026/12 - Décembre/Semaine 3 - 15 au 21 déc/Mariage Kouamé & Awa"));
        assert!(pd.join("01_RAW/DSC_0001.NEF").exists());
        let vd = PathBuf::from(res.video_dir.unwrap());
        assert!(vd.join("01_RUSHES/DSC_0003.MOV").exists());
        assert_eq!(load(&pd).unwrap().id, load(&vd).unwrap().id);
        // Archive
        let arch = base.join("archive");
        fs::create_dir_all(&arch).unwrap();
        drives::register(&arch, "Kobayashi", "archive").unwrap();
        let rep = archive(None, &pd, &arch).unwrap();
        assert!(rep.failed.is_empty());
        assert!(arch
            .join("PHOTOS/MARIAGES/2026/12 - Décembre/Semaine 3 - 15 au 21 déc/Mariage Kouamé & Awa/01_RAW/DSC_0002.NEF")
            .exists());
        assert!(load(&pd).unwrap().archived_at.is_some());
    }
}

#[cfg(test)]
mod auto_tests {
    use super::*;

    #[test]
    fn shoot_day_dates() {
        assert_eq!(day_ms("1970-01-02"), Some(86_400_000));
        assert_eq!(files::ymd(day_ms("2026-12-20").unwrap()), "2026-12-20");
        assert_eq!(files::ymd(day_ms("2024-02-29").unwrap()), "2024-02-29");
    }

    #[test]
    fn folders_in_main_folders_become_projects() {
        assert_eq!(main_category("CLIENT"), Some("client"));
        assert_eq!(main_category("WEDDING"), Some("mariage"));
        assert_eq!(main_category("ÉVÉNEMENTS"), Some("evenement"));
        assert_eq!(main_category("Anniversaires"), Some("evenement"));
        assert_eq!(main_category("PROJÀET PERSO"), Some("perso"));
        assert_eq!(main_category("LIVRAISON CLIENTS"), None);
        assert_eq!(main_category("PHOTO RETOUCHE"), None);
        let t = std::env::temp_dir().join(format!("s8-auto-{}", now()));
        fs::create_dir_all(t.join("CLIENT").join("Awa")).unwrap();
        fs::write(t.join("CLIENT").join("Awa").join("DSC_0001.NEF"), b"x").unwrap();
        fs::create_dir_all(t.join("WEDDING").join("Kouame & Ama")).unwrap();
        fs::create_dir_all(t.join("LIVRAISON CLIENTS").join("Awa")).unwrap();
        let mut out = Vec::new();
        auto_projects(&t, &mut out);
        out.sort();
        assert_eq!(out.len(), 2);
        let p = load(&t.join("CLIENT").join("Awa")).unwrap();
        assert_eq!(p.category, "client");
        assert_eq!(p.status, "tri");
        assert_eq!(load(&t.join("WEDDING").join("Kouame & Ama")).unwrap().category, "mariage");
        let _ = fs::remove_dir_all(&t);
    }
}

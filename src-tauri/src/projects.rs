//! Projets : une fiche `.planche.json` dans chaque dossier de projet (donc sur le disque
//! externe, visible depuis le Mac comme depuis le PC). Import depuis une carte, archivage.

use crate::drives::{self, Category, DriveConfig};
use crate::files::{self, CopyJob, Report};
use crate::{habits, preview, scan, shoots};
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
    /// Client, ou modèle pour un shooting perso.
    pub client: String,
    /// perso | client | mariage | evenement
    pub category: String,
    /// photo | video
    pub media: String,
    pub created: u64,
    pub shoot_date: String,
    /// Délai en jours après le shooting (perso compris : photos à rendre au modèle).
    pub deadline_days: Option<u32>,
    /// tri | retouche | a_livrer | livre
    pub status: String,
    pub delivered_at: Option<u64>,
    pub last_activity: u64,
    pub archived_at: Option<u64>,
    pub archive_path: String,
    /// Dossier à part de ses retouches, quand ce n'est pas celui que donnent son nom et sa date :
    /// projet renommé, redaté, homonyme… Relatif au disque, ou complet s'il est sur un autre disque.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub exports: String,
    /// Fiche d'un album envoyé : projet dont viennent les photos, s'il y en a un.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub album_of: String,
    pub notes: String,
    /// Nombre de photos choisies par le client, à livrer.
    pub deliver_count: Option<u32>,
    /// Personne qui s'occupe de la retouche.
    pub assignee: String,
    /// Galerie de sélection en ligne envoyée au client.
    pub gallery: Option<crate::online::Gallery>,
    /// Envoi de galerie coupé en route : ce qui est déjà en ligne, pour reprendre au même endroit.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gallery_try: Option<crate::online::Gallery>,
    /// Album de livraison en ligne : photos finies, en haute définition.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<crate::online::Gallery>,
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
    /// Fiche posée sur un dossier de rangement (mois, catégorie…) gardée parce qu'elle porte
    /// des données à ne pas perdre (galerie en ligne, notes…) : à corriger.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub misplaced: Option<Misplaced>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Misplaced {
    pub reason: String,
    /// Séances rangées dessous (chemins), vers lesquelles déplacer les données.
    pub shoots: Vec<String>,
}

pub fn load(dir: &Path) -> Option<Project> {
    serde_json::from_str(&fs::read_to_string(dir.join(FILE)).ok()?).ok()
}

pub fn save(dir: &Path, p: &Project) -> Result<(), String> {
    // Écriture atomique : un disque débranché en plein enregistrement ne
    // laisse pas un fichier de projet à moitié écrit.
    let s = serde_json::to_string_pretty(p).map_err(|e| e.to_string())?;
    let tmp = dir.join(".planche.json.tmp");
    crate::write_safe(&tmp, &dir.join(FILE), s.as_bytes())
}

/// Lire puis réécrire une fiche : un seul à la fois, sinon le dernier efface le changement de l'autre.
static SHEET: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Projet qui contient `path`. Une fiche posée par erreur sur un dossier de rangement
/// (CLIENT, un mois…) ou de travail (CaptureOne…) n'est pas un projet.
pub fn find_root(path: &Path) -> Option<PathBuf> {
    path.ancestors().take(8).find(|a| a.join(FILE).exists() && !shoots::misplaced_quick(a)).map(Path::to_path_buf)
}

/// Enregistre une activité (étoiles, couleurs, copie) sur le projet qui contient `path`.
pub fn touch(path: &Path) {
    if let Some(root) = find_root(path) {
        let _one = SHEET.lock().unwrap_or_else(|e| e.into_inner());
        // Rafale d'étoiles : une écriture toutes les 5 secondes suffit (disque externe lent).
        if let Some(mut p) = load(&root).filter(|p| now().abs_diff(p.last_activity) >= 5_000) {
            p.last_activity = now();
            let _ = save(&root, &p);
        }
    }
}

/// Dossier à part des photos retouchées (ou vidéos finales) d'un projet : à la racine de son disque,
/// PHOTOS RETOUCHEES/2026/Décembre/« Awa - 12 décembre ». Sur un disque pas enregistré : à côté du
/// projet. Disque rangé par nom : dans le shooting, « JPEG » (ou « EXPORTS »), que l'application ne
/// supprime pas. Rien n'est créé ici.
pub fn export_dir(pdir: &Path) -> PathBuf {
    if let Some((_, l, video)) = drives::named_shoot_of(pdir) {
        return pdir.join(l.finished_dir(video));
    }
    let sheet = load(pdir);
    // Dossier pas encore suivi : la date est celle des photos.
    let day = if sheet.is_none() { shoot_day(pdir) } else { None };
    let p = sheet.unwrap_or_default();
    let name = pdir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let root = drives::drive_root_of(pdir);
    let l = root.as_deref().and_then(drives::read_config).map(|c| c.layout).unwrap_or_default();
    let in_videos = root.as_deref().and_then(|r| pdir.strip_prefix(r).ok()).and_then(|r| r.iter().next())
        .is_some_and(|t| shoots::fold(&t.to_string_lossy()) == shoots::fold(&l.videos));
    let video = in_videos || p.media == "video";
    // Posé à côté du projet, du temps où le disque n'était pas enregistré.
    let beside = pdir.parent().unwrap_or(pdir).join(l.exports(video)).join(&name);
    let kept = Path::new(&p.exports);
    if kept.is_absolute() && kept.is_dir() {
        return kept.to_path_buf();
    }
    let Some(root) = root else { return beside };
    if !p.exports.is_empty() && !kept.is_absolute() {
        return root.join(kept);
    }
    let (y, m, d) = parse_date(&p.shoot_date).or_else(|| day.as_deref().and_then(parse_date)).or_else(|| parse_date(&files::ymd(if p.created > 0 { p.created } else { now() }))).unwrap_or((2000, 1, 1));
    let usual = root.join(l.export_rel(video, &name, y, m, d));
    match (usual.is_dir(), beside.is_dir()) {
        (false, true) => beside,
        // Pas encore rangé par nom, et rien d'exporté : ce sera avec lui.
        (false, false) if l.tree() == drives::Tree::Nom => pdir.join(l.finished_dir(video)),
        _ => usual,
    }
}

/// Tous les dossiers de retouches d'un projet : le sien, et « TIF » à côté de « JPEG » dans un shooting rangé par nom.
pub fn finished_dirs(pdir: &Path) -> Vec<PathBuf> {
    let d = export_dir(pdir);
    let tif = (d.parent() == Some(pdir) && shoots::label(&d) == drives::JPEG).then(|| pdir.join(drives::TIF));
    std::iter::once(d).chain(tif).collect()
}

/// Projets sous `dir` (ou `dir` lui-même) qui ont déjà des retouches à part : (place sous `dir`, retouches).
/// À lire avant de déplacer ou de renommer `dir`, puis à passer à `keep_exports`.
pub(crate) fn exports_under(dir: &Path) -> Vec<(PathBuf, PathBuf)> {
    let mut dirs = Vec::new();
    find_projects(dir, 6, &mut dirs);
    dirs.into_iter()
        .map(|d| (d.strip_prefix(dir).map(Path::to_path_buf).unwrap_or_default(), export_dir(&d)))
        .filter(|(_, e)| e.is_dir() && !e.starts_with(dir))
        .collect()
}

/// Le dossier est maintenant `dir` : ses projets retrouvent leurs retouches là où elles sont restées.
pub(crate) fn keep_exports(dir: &Path, list: &[(PathBuf, PathBuf)]) {
    for (rel, e) in list {
        let d = if rel.as_os_str().is_empty() { dir.to_path_buf() } else { dir.join(rel) };
        if export_dir(&d) == *e {
            continue;
        }
        if let Some(mut p) = load(&d) {
            p.exports = match drives::drive_root_of(&d).and_then(|r| e.strip_prefix(r).ok().map(Path::to_path_buf)) {
                // Barres « / » : le disque passe d'un Mac à un PC.
                Some(r) => r.to_string_lossy().replace('\\', "/"),
                None => e.to_string_lossy().into_owned(),
            };
            let _ = save(&d, &p);
        }
    }
}

/// Nouveau projet : « Awa » client et « Awa » perso le même jour n'ont pas le même dossier de
/// retouches. Le second reçoit « Awa - 12 décembre (2) ». `p` : sa fiche, pas encore enregistrée.
pub(crate) fn own_exports(dir: &Path, p: &mut Project) {
    let Some(root) = drives::drive_root_of(dir) else { return };
    let Some(l) = drives::read_config(&root).map(|c| c.layout).filter(|l| l.tree() != drives::Tree::Nom) else { return };
    let Some((y, m, d)) = parse_date(&p.shoot_date) else { return };
    let video = p.media == "video";
    let mine = root.join(l.export_rel(video, &shoots::label(dir), y, m, d));
    let taken: Vec<PathBuf> = l.categories.iter()
        // "" : sous le mois, où étaient les modèles avant d'être réunis par nom.
        .flat_map(|c| [p.name.as_str(), ""].map(|n| drives::shoot_parent(&root, &l, video, c, n, y, m, d)))
        .flat_map(|p| shoots::subdirs(&p))
        .filter(|o| o != dir && load(o).is_some_and(|x| x.id != p.id))
        .map(|o| export_dir(&o))
        .collect();
    if taken.contains(&mine) {
        let free = (2..1000).map(|i| mine.with_file_name(format!("{} ({i})", shoots::label(&mine)))).find(|c| !c.exists() && !taken.contains(c));
        p.exports = free.and_then(|c| c.strip_prefix(&root).ok().map(|r| r.to_string_lossy().replace('\\', "/"))).unwrap_or_default();
    }
}

/// Champs modifiés à l'écran, fusionnés dans la fiche sur le disque. Une nouvelle date ne perd pas
/// les retouches déjà rangées sous l'ancienne.
pub fn update(dir: &Path, patch: serde_json::Map<String, serde_json::Value>) -> Result<(), String> {
    let _one = SHEET.lock().unwrap_or_else(|e| e.into_inner());
    let cur = load(dir).ok_or("projet introuvable (.planche.json)")?;
    let old = export_dir(dir);
    let mut v = serde_json::to_value(&cur).map_err(|e| e.to_string())?;
    if let Some(o) = v.as_object_mut() {
        for (k, x) in patch {
            o.insert(k, x);
        }
    }
    let p: Project = serde_json::from_value(v).map_err(|e| e.to_string())?;
    save(dir, &p)?;
    if old.is_dir() {
        keep_exports(dir, &[(PathBuf::new(), old)]);
    }
    Ok(())
}

/// MARIAGES/2026/Stella : un seul dossier par nom et par an. Une séance très éloignée de celle de la
/// fiche est sans doute celle d'une autre Stella : ses photos ne doivent pas s'y mélanger.
fn other_client(l: &drives::Layout, cat: &str, dir: &Path, date: &str) -> Result<(), String> {
    let day = |s: &str| parse_date(s).map(|(y, m, d)| y as i64 * 372 + m as i64 * 31 + d as i64);
    let Some(p) = load(dir).filter(|_| l.by_client(cat)) else { return Ok(()) };
    match (day(&p.shoot_date), day(date)) {
        // Dot en septembre, église en décembre : le même mariage s'étale parfois sur trois ou quatre mois.
        (Some(a), Some(b)) if a.abs_diff(b) > 4 * 31 => {
            let (y, m, d) = parse_date(&p.shoot_date).unwrap_or_default();
            Err(format!("« {} » existe déjà cette année (séance du {} {y}). Si c'est un autre client, écrivez un nom un peu différent. Si c'est le même, choisissez son dossier à la main", shoots::label(dir), drives::day_folder(m, d)))
        }
        _ => Ok(()),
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

/// Dernier fichier ajouté ou modifié et nombre de photos. Une retouche posée dans le dossier à part
/// compte comme du travail sur le projet, mais pas comme une photo du projet.
fn activity(dir: &Path) -> (u64, usize) {
    let (mut last, mut count) = (0, 0);
    stats(dir, 0, &mut last, &mut count);
    stats(&export_dir(dir), 0, &mut last, &mut 0);
    (last, count)
}

pub(crate) fn find_projects(dir: &Path, depth: u32, out: &mut Vec<PathBuf>) {
    // Une fiche sur un dossier de rangement ne cache pas les vrais projets rangés dessous.
    if dir.join(FILE).exists() && !shoots::misplaced_quick(dir) {
        out.push(dir.to_path_buf());
        // PERSO/Binta suivi comme un projet, puis PERSO/Binta/2026/Binta - 12 décembre : les deux comptent.
        for y in shoots::subdirs(dir).iter().filter(|s| depth > 1 && shoots::classify(&shoots::label(s)) == shoots::Kind::Year) {
            find_projects(y, depth - 1, out);
        }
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
    } else if n.contains("perso") || n == "modeles" || n == "modèles" {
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

/// Une séance rangée sous CLIENT, WEDDING ou PROJET PERSO devient un projet toute seule.
/// Date du shooting = date de ses plus anciens fichiers. Un dossier sans nouveau
/// fichier depuis plus de 45 jours est considéré comme déjà livré (modifiable ensuite).
fn auto_track(dir: &Path, category: &str) -> Option<()> {
    if dir.join(FILE).exists() {
        return Some(());
    }
    // Le photographe a choisi « Ne plus suivre » : on ne le recrée pas tout seul.
    if ignored().contains(&dir.to_path_buf()) || drives::off_limits(dir) {
        return None;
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
        name: shoots::title(dir).trim().to_string(),
        category: category.into(),
        media: if videos_only { "video".into() } else { "photo".into() },
        created: shot_at,
        shoot_date: shoot,
        // Ancien shooting : déjà livré, sans délai (pas de pluie de rappels).
        deadline_days: if old { None } else { default_deadline(category) },
        status: if old { "livre".into() } else { "tri".into() },
        delivered_at: if old { Some(last) } else { None },
        last_activity: last,
        ..Default::default()
    };
    save(dir, &p).ok()
}

/// Dossiers principaux d'un disque (CLIENT, WEDDING, PROJET PERSO…, à la racine ou un niveau
/// en dessous). Sous eux, seules les SÉANCES deviennent des projets : les mois, années, semaines
/// et dates sont traversés, les dossiers de travail (CaptureOne, Sélection…) ignorés
/// (voir `shoots`). Les fiches posées par erreur sur ces dossiers sont réparées au passage.
fn auto_projects(root: &Path, out: &mut Vec<PathBuf>, flagged: &mut Vec<(PathBuf, Misplaced)>) {
    let mut mains: Vec<(PathBuf, &'static str)> = Vec::new();
    for a in shoots::subdirs(root) {
        if let shoots::Kind::Category(c) = shoots::classify(&shoots::label(&a)) {
            mains.push((a, c));
            continue;
        }
        // « PHOTO RETOUCHE/CLIENT » : des retouches déjà faites, pas des séances à suivre.
        if drives::is_export_subdir(&shoots::label(&a)) {
            continue;
        }
        for b in shoots::subdirs(&a) {
            if let shoots::Kind::Category(c) = shoots::classify(&shoots::label(&b)) {
                mains.push((b, c));
            }
        }
    }
    for (m, cat) in mains {
        let mut f = shoots::Found::default();
        shoots::walk(&m, cat, false, false, 6, &mut f);
        // Rangements marqués « livré » (un mois entier livré) : leurs séances, créées
        // ci-dessous, restent livrées (pas de fausse alerte « à livrer »).
        let delivered: Vec<(PathBuf, Option<u64>)> = f.misplaced.iter()
            .filter_map(|d| load(d).filter(|p| p.status == "livre").map(|p| (d.clone(), p.delivered_at)))
            .collect();
        for d in &f.misplaced {
            if let Some(mp) = Some(d).filter(|d| !drives::off_limits(d)).and_then(|d| repair(d)) {
                flagged.push((d.clone(), mp));
            }
        }
        for (d, cat) in f.shoots {
            if d.join(FILE).exists() {
                out.push(d);
                continue;
            }
            // Un projet déjà suivi plus bas (sous-dossier choisi à la main) : on le garde.
            let mut below = Vec::new();
            find_projects(&d, 4, &mut below);
            if !below.is_empty() {
                out.extend(below);
            } else if auto_track(&d, cat).is_some() {
                if let Some((_, at)) = delivered.iter().find(|(c, _)| d.starts_with(c)) {
                    if let Some(mut p) = load(&d).filter(|p| p.status != "livre") {
                        p.status = "livre".into();
                        p.deadline_days = None;
                        p.delivered_at = Some(at.unwrap_or(p.last_activity));
                        let _ = save(&d, &p);
                    }
                }
                out.push(d);
            }
        }
    }
}

// ---------- réparation des fiches mal placées ----------

#[derive(Serialize, Default, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RepairSummary {
    /// Dossiers dont la fiche a été retirée (renommée « .planche.json.ancien »).
    pub retired: Vec<String>,
    /// Dossiers gardés (galerie en ligne, notes…) à corriger dans Projets.
    pub flagged: Vec<String>,
}

static REPAIRS: std::sync::Mutex<Option<RepairSummary>> = std::sync::Mutex::new(None);

/// Ce qui a été corrigé depuis la dernière lecture (affiché une fois dans Projets).
pub fn take_repairs() -> RepairSummary {
    let mut g = REPAIRS.lock().unwrap_or_else(|e| e.into_inner());
    let mut s = g.take().unwrap_or_default();
    s.flagged.sort();
    s.flagged.dedup();
    s
}

fn note_repair(dir: &Path, retired: bool) {
    let d = dir.to_string_lossy().into_owned();
    {
        let mut g = REPAIRS.lock().unwrap_or_else(|e| e.into_inner());
        let s = g.get_or_insert_with(Default::default);
        if retired { s.retired.push(d.clone()) } else { s.flagged.push(d.clone()) }
    }
    // Journal à côté de la liste des projets suivis.
    if let Some(f) = REGISTRY.get().map(|f| f.with_file_name("projets-corriges.log")) {
        use std::io::Write;
        if let Ok(mut fh) = fs::OpenOptions::new().create(true).append(true).open(f) {
            let _ = writeln!(fh, "{} {} {d}", files::ymd(now()), if retired { "retiré" } else { "à corriger" });
        }
    }
}

/// Données qu'on ne peut pas recréer : galerie en ligne, notes, client, retoucheur…
fn precious(p: &Project) -> bool {
    p.gallery.as_ref().is_some_and(|g| !g.id.is_empty())
        || !p.notes.trim().is_empty()
        || !p.assignee.trim().is_empty()
        || !p.client.trim().is_empty()
        || p.deliver_count.is_some()
}

/// Met la fiche de côté (« .planche.json.ancien », jamais supprimée).
fn retire(dir: &Path) -> Result<(), String> {
    let mut dst = dir.join(".planche.json.ancien");
    let mut i = 2;
    while dst.exists() {
        dst = dir.join(format!(".planche.json.ancien{i}"));
        i += 1;
    }
    fs::rename(dir.join(FILE), &dst).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(dir.join(".planche.json.tmp"));
    if let Some(reg) = REGISTRY.get() {
        let d = dir.to_string_lossy().into_owned();
        let list: Vec<String> = registered().into_iter().map(|x| x.to_string_lossy().into_owned()).filter(|x| *x != d).collect();
        write_list(reg, &list);
    }
    Ok(())
}

/// Fiche sur un dossier de rangement ou de travail : retirée, ou gardée et signalée si elle
/// porte des données à ne pas perdre. Renvoie le signalement dans ce dernier cas.
fn repair(dir: &Path) -> Option<Misplaced> {
    let p = load(dir)?;
    let name = shoots::label(dir);
    if !precious(&p) {
        if retire(dir).is_ok() {
            note_repair(dir, true);
        }
        return None;
    }
    // Annoncé une seule fois par lancement (il reste visible dans la liste ensuite).
    static ANNOUNCED: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());
    let first = {
        let mut g = ANNOUNCED.lock().unwrap_or_else(|e| e.into_inner());
        let new = !g.iter().any(|x| x == dir);
        if new {
            g.push(dir.to_path_buf());
        }
        new
    };
    if first {
        note_repair(dir, false);
    }
    let what = if matches!(shoots::classify(&name), shoots::Kind::Work) { "un dossier de travail" } else { "un dossier qui range plusieurs séances" };
    Some(Misplaced {
        reason: format!("« {name} » est {what}, pas une séance."),
        shoots: shoots::shoots_below(dir).iter().map(|x| x.to_string_lossy().into_owned()).collect(),
    })
}

/// « Corriger » : rattache les données (galerie, notes…) à la séance choisie, puis met la
/// fiche du dossier de rangement de côté. Sans séance choisie : la met seulement de côté.
pub fn fix_misplaced(dir: &Path, target: Option<&Path>) -> Result<(), String> {
    let p = load(dir).ok_or("ce dossier n'a pas de fiche de projet")?;
    let live = p.gallery.as_ref().is_some_and(|g| !g.id.is_empty());
    let Some(t) = target else {
        if live {
            return Err("Une galerie de ce dossier est en ligne : choisissez la séance à laquelle la rattacher.".into());
        }
        retire(dir)?;
        note_repair(dir, true);
        return Ok(());
    };
    if !t.starts_with(dir) || t == dir || !t.is_dir() {
        return Err("choisissez une séance rangée dans ce dossier".into());
    }
    if load(t).is_none() {
        auto_track(t, if p.category.is_empty() { "client" } else { &p.category }).ok_or("impossible de créer le projet de la séance")?;
    }
    let mut q = load(t).ok_or("projet de la séance introuvable")?;
    if live && q.gallery.as_ref().is_some_and(|g| !g.id.is_empty()) {
        return Err(format!("« {} » a déjà sa propre galerie en ligne", shoots::label(t)));
    }
    if let Some(mut g) = p.gallery.clone().filter(|_| live) {
        // Chemins des originaux : relatifs à la séance désormais.
        g.files = g.files.into_iter().map(|(k, v)| {
            let a = if Path::new(&v).is_absolute() { PathBuf::from(&v) } else { dir.join(&v) };
            let r = a.strip_prefix(t).map(|r| r.to_string_lossy().replace('\\', "/")).unwrap_or_else(|_| a.to_string_lossy().into_owned());
            (k, r)
        }).collect();
        q.gallery = Some(g);
        if q.status == "livre" && p.status != "livre" {
            q.status = p.status.clone();
            q.delivered_at = None;
        }
    }
    if q.client.trim().is_empty() { q.client = p.client.clone(); }
    if q.assignee.trim().is_empty() { q.assignee = p.assignee.clone(); }
    if q.deliver_count.is_none() { q.deliver_count = p.deliver_count; }
    if !p.notes.trim().is_empty() && !q.notes.contains(p.notes.trim()) {
        q.notes = if q.notes.trim().is_empty() { p.notes.clone() } else { format!("{}\n{}", q.notes, p.notes) };
    }
    q.last_activity = now();
    save(t, &q)?;
    remember(t);
    retire(dir)?;
    note_repair(dir, true);
    Ok(())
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
            let names = c.layout.categories.iter().map(|k| &k.folder).filter(|_| c.layout.tree() == drives::Tree::Nom);
            for top in [&c.layout.photos, &c.layout.videos].into_iter().chain(names) {
                find_projects(&root.join(top), 6, &mut dirs);
            }
        }
        let mut flagged = Vec::new();
        // Pendant un rangement, des dossiers changent de place : on lit, on n'écrit aucune fiche.
        if !crate::diskorg::organizing(&root) {
            auto_projects(&root, &mut dirs, &mut flagged);
        }
        let drive_name = v.config.as_ref().map(|c| c.name.clone()).unwrap_or_else(|| v.name.clone());
        for d in dirs {
            if !seen.insert(d.clone()) {
                continue;
            }
            let Some(p) = load(&d) else { continue };
            let (last, count) = if p.status != "livre" { activity(&d) } else { (0, 0) };
            out.push(ProjectEntry {
                project: p,
                path: d.to_string_lossy().into_owned(),
                drive_path: v.path.clone(),
                drive_name: drive_name.clone(),
                last_file_change: last,
                file_count: count,
                misplaced: None,
            });
        }
        for (d, mp) in flagged {
            if !seen.insert(d.clone()) {
                continue;
            }
            let Some(p) = load(&d) else { continue };
            out.push(ProjectEntry {
                project: p,
                path: d.to_string_lossy().into_owned(),
                drive_path: v.path.clone(),
                drive_name: drive_name.clone(),
                last_file_change: 0,
                file_count: 0,
                misplaced: Some(mp),
            });
        }
    }
    // Projets suivis à la main ailleurs (disque interne, dossier sans CLIENT…).
    let vols = drives::mounted();
    for d in registered() {
        if seen.contains(&d) {
            continue;
        }
        let Some(p) = load(&d) else { continue };
        seen.insert(d.clone());
        // Suivi à la main sur un dossier de rangement ou de travail : réparé aussi.
        let misplaced = if matches!(shoots::role(&d), shoots::Role::Shoot) || crate::diskorg::organizing(&d) { None } else {
            match repair(&d) {
                None => continue,
                some => some,
            }
        };
        let (last, count) = if p.status != "livre" { activity(&d) } else { (0, 0) };
        let vol = vols.iter().find(|(_, r)| d.starts_with(r));
        out.push(ProjectEntry {
            project: p,
            path: d.to_string_lossy().into_owned(),
            drive_path: vol.map(|(_, r)| r.to_string_lossy().into_owned()).unwrap_or_default(),
            drive_name: vol.map(|(n, _)| n.clone()).unwrap_or_else(|| "Cet ordinateur".into()),
            last_file_change: last,
            file_count: count,
            misplaced,
        });
    }
    out
}

pub fn default_deadline(cat: &str) -> Option<u32> {
    match cat {
        "client" => Some(7),
        "mariage" => Some(30),
        "evenement" => Some(14),
        // Perso : pas de délai imposé (série, paysages…). L'appli en propose un
        // (Réglages → Délais) seulement là où on le voit et le change.
        _ => None,
    }
}

/// Nom proposé quand seul le client (ou le modèle) est donné : son nom tel quel, « Awa », comme
/// le photographe nomme ses dossiers (le type se lit déjà dans PERSO, CLIENTS…). Sans nom : le type.
pub fn default_name(category: &str, who: &str) -> String {
    let who = who.trim();
    let base = match category {
        "perso" => "Shooting perso",
        "mariage" => "Mariage",
        "evenement" => "Événement",
        _ => "Shooting",
    };
    if who.is_empty() { base.into() } else { who.into() }
}

/// Nom du projet : celui tapé, sinon d'après le client ou le modèle.
fn project_name(req: &ImportReq) -> String {
    let n = req.name.trim();
    if !n.is_empty() {
        return n.into();
    }
    // Sans client : « Mariage du 12-12-2026 », jamais « Mariage » seul (nom de catégorie).
    match parse_date(&req.date) {
        Some((y, m, d)) if req.client.trim().is_empty() => format!("{} du {d:02}-{m:02}-{y}", default_name(&req.category, "")),
        _ => default_name(&req.category, &req.client),
    }
}

/// Nom mis devant la date du dossier (« Awa - 12 décembre ») : sans nom ni client, le type seul
/// (« Mariage - 12 décembre », pas « Mariage du 12-12-2026 - 12 décembre »).
fn folder_base(req: &ImportReq, name: &str, separate: bool) -> String {
    if !separate && req.name.trim().is_empty() && req.client.trim().is_empty() {
        default_name(&req.category, "")
    } else {
        name.to_string()
    }
}

/// Liste des projets suivis à la main ou importés (dans les réglages de l'app), pour les
/// retrouver dans l'onglet Projets même hors des dossiers CLIENT / WEDDING / PERSO.
pub static REGISTRY: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub fn registered() -> Vec<PathBuf> {
    REGISTRY.get()
        .and_then(|f| fs::read_to_string(f).ok())
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
        .into_iter()
        .map(PathBuf::from)
        .collect()
}

pub fn remember(dir: &Path) {
    let Some(f) = REGISTRY.get() else { return };
    let mut list: Vec<String> = registered().into_iter().map(|p| p.to_string_lossy().into_owned()).collect();
    let d = dir.to_string_lossy().into_owned();
    if list.contains(&d) {
        return;
    }
    list.push(d);
    if let Ok(s) = serde_json::to_string_pretty(&list) {
        let tmp = f.with_extension("tmp");
        if fs::write(&tmp, s).is_ok() {
            let _ = fs::rename(&tmp, f);
        }
    }
}

/// Dossiers que le photographe ne veut plus suivre (à côté de la liste des projets suivis).
fn ignored_file() -> Option<PathBuf> {
    REGISTRY.get().map(|f| f.with_file_name("projets-ignores.json"))
}

fn ignored() -> Vec<PathBuf> {
    ignored_file()
        .and_then(|f| fs::read_to_string(f).ok())
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
        .into_iter()
        .map(PathBuf::from)
        .collect()
}

fn write_list(f: &Path, list: &[String]) {
    if let Ok(s) = serde_json::to_string_pretty(list) {
        let tmp = f.with_extension("tmp");
        if fs::write(&tmp, s).is_ok() {
            let _ = fs::rename(&tmp, f);
        }
    }
}

/// Ajoute (true) ou retire (false) un dossier de la liste « ne plus suivre ».
fn set_ignored(dir: &Path, on: bool) {
    let Some(f) = ignored_file() else { return };
    let d = dir.to_string_lossy().into_owned();
    let mut list: Vec<String> = ignored().into_iter().map(|p| p.to_string_lossy().into_owned()).filter(|x| *x != d).collect();
    if on {
        list.push(d);
    }
    write_list(&f, &list);
}

/// « Ne plus suivre » : enlève seulement la fiche `.planche.json` (à la corbeille),
/// les photos et vidéos ne bougent pas. Refusé tant qu'une galerie est en ligne.
pub fn untrack(dir: &Path) -> Result<(), String> {
    let p = load(dir).ok_or("ce dossier n'est pas un projet suivi")?;
    if p.gallery.is_some() {
        return Err("Une galerie de ce projet est en ligne : supprimez d'abord la galerie, puis réessayez.".into());
    }
    let f = dir.join(FILE);
    if trash::delete(&f).is_err() {
        fs::remove_file(&f).map_err(|e| e.to_string())?;
    }
    let _ = fs::remove_file(dir.join(".planche.json.tmp"));
    // On l'enlève de la liste des projets suivis, et on évite qu'il revienne tout seul.
    if let Some(reg) = REGISTRY.get() {
        let d = dir.to_string_lossy().into_owned();
        let list: Vec<String> = registered().into_iter().map(|x| x.to_string_lossy().into_owned()).filter(|x| *x != d).collect();
        write_list(reg, &list);
    }
    set_ignored(dir, true);
    Ok(())
}

/// Refuse de faire un projet d'un disque entier, du dossier personnel, d'un dossier de
/// rangement (CLIENT, WEDDING, un mois, une année…), d'un dossier de travail (CaptureOne,
/// Sélection…) ou d'un dossier qui contient déjà des projets.
pub fn check_trackable(dir: &Path) -> Result<(), String> {
    let name = shoots::label(dir);
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from);
    let is_volume = dir.parent().is_none()
        || dir.parent().is_some_and(|p| p == Path::new("/Volumes"))
        || drives::mounted().iter().any(|(_, p)| p == dir);
    if is_volume || home.as_deref() == Some(dir) {
        return Err("c'est un disque ou un dossier principal. Ouvrez le dossier de la séance".into());
    }
    if let Some(top) = shoots::in_exports(dir) {
        return Err(format!("« {name} » contient des photos retouchées ou des vidéos finales (« {top} »), ce n'est pas une séance à suivre. Ouvrez le dossier des photos brutes"));
    }
    match shoots::role(dir) {
        shoots::Role::Shoot => {}
        shoots::Role::Work => {
            let parent = dir.parent().map(shoots::label).unwrap_or_default();
            let parent_is_shoot = dir.parent().is_some_and(|p| matches!(shoots::role(p), shoots::Role::Shoot));
            return Err(if parent_is_shoot {
                format!("« {name} » est un dossier de travail de la séance « {parent} » : choisissez plutôt « {parent} »")
            } else {
                format!("« {name} » est un dossier de travail rangé directement dans « {parent} ». Mettez-le dans un dossier au nom de la séance, puis suivez ce dossier")
            });
        }
        _ => {
            let below: Vec<String> = shoots::shoots_below(dir).iter().map(|p| shoots::label(p)).collect();
            return Err(if below.is_empty() {
                format!("« {name} » range plusieurs séances. Ouvrez le dossier de la séance, pas {name}")
            } else {
                let more = if below.len() > 4 { "…" } else { "" };
                format!("« {name} » range plusieurs séances : choisissez-en une : {}{more}", below.iter().take(4).cloned().collect::<Vec<_>>().join(", "))
            });
        }
    }
    if let Some(root) = dir.parent().and_then(find_root) {
        let n = shoots::label(&root);
        return Err(format!("ce dossier fait déjà partie du projet « {n} ». Ouvrez le dossier de la séance"));
    }
    let mut below = Vec::new();
    find_projects(dir, 6, &mut below);
    if !below.is_empty() {
        return Err("ce dossier contient déjà des projets. Ouvrez le dossier de la séance".into());
    }
    Ok(())
}

/// Suit un dossier existant comme projet.
pub fn track(dir: &Path, category: &str, media: &str, name: Option<String>) -> Result<Project, String> {
    if let Some(p) = load(dir) {
        remember(dir);
        return Ok(p);
    }
    check_trackable(dir)?;
    set_ignored(dir, false);
    let n = now();
    let p = Project {
        id: format!("{:016x}", xxhash_rust::xxh3::xxh3_64(format!("{}{n}", dir.display()).as_bytes())),
        name: name.unwrap_or_else(|| shoots::title(dir)),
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
    remember(dir);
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
    /// L'arborescence de Studio 8, même si le photographe range autrement sur ce disque.
    #[serde(default)]
    pub studio_layout: bool,
    /// (fichier de la carte, son exemplaire déjà copié) : le RAW déjà là d'un JPEG à copier.
    #[serde(default)]
    pub known: Vec<(String, String)>,
    /// Un sous-dossier par personne, à l'endroit où vont les photos (et les vidéos). Un fichier qui
    /// n'est dans aucun groupe va directement dans le projet, comme d'habitude.
    #[serde(default)]
    pub groups: Vec<Group>,
}

#[derive(Deserialize, Clone)]
pub struct Group {
    /// Nom du sous-dossier : la personne.
    pub folder: String,
    /// Noms donnés à ses fichiers (« Awa_{nnnn} ») ; rien : ceux de la carte.
    pub rename: Option<String>,
    pub files: Vec<String>,
}

/// Où va le dossier d'une séance, et pourquoi là.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub dir: PathBuf,
    /// "choisi" (à la main), "appris" (choisi une autre fois), "vu" (comme le reste du disque) ou "studio".
    pub how: &'static str,
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Places {
    pub photo: Option<Target>,
    pub video: Option<Target>,
    /// Le photographe a une habitude ici : la copie peut la suivre ou non.
    pub habit: bool,
}

/// Dossier de la séance sous `parent`, qui n'est pas une arborescence de Studio 8 : son nom tel quel,
/// daté si les autres le sont, ou si ce nom est déjà pris par une autre séance.
fn named_in(l: &drives::Layout, cat: &str, parent: &Path, base: &str, date: &str, dated: bool) -> PathBuf {
    let Some((y, m, d)) = parse_date(date) else { return parent.join(files::sanitize(base)) };
    let full = files::sanitize(&drives::project_folder_name(base, y, m, d));
    let plain = files::sanitize(base);
    // « LAPKA  » (espace à la fin), « Lapka » : le même dossier.
    let at = |n: &str| shoots::subdirs(parent).into_iter().find(|s| shoots::fold(&shoots::label(s)) == shoots::fold(n)).unwrap_or_else(|| parent.join(n));
    if dated {
        return at(&full);
    }
    let dir = at(&plain);
    let same = match load(&dir) {
        Some(p) => p.shoot_date == date,
        None => !shoots::has_media(&dir, 4) || shoot_day(&dir).as_deref() == Some(date),
    };
    // Mariages et événements : un dossier par client, même en plusieurs jours (voir `other_client`).
    if same || l.by_client(cat) { dir } else { at(&full) }
}

/// Un dossier qui range plusieurs séances (le disque, un type, un mois) : la séance y a son dossier.
fn holds_shoots(root: &Path, dir: &Path) -> bool {
    dir == root || (load(dir).is_none() && (matches!(shoots::role(dir), shoots::Role::Category(_) | shoots::Role::Container)
        || (shoots::classify(&shoots::label(dir)) == shoots::Kind::Name && shoots::direct_media(dir) == 0
            && shoots::subdirs(dir).iter().any(|s| matches!(shoots::classify(&shoots::label(s)), shoots::Kind::Category(_) | shoots::Kind::Month | shoots::Kind::Year)))))
}

/// Disque rangé par nom : la place choisie à la main est-elle un étage de ce rangement (le disque, CLIENTS,
/// CLIENTS/Awa, CLIENTS/Awa/PHOTOS) ? Rend le type et la personne qu'elle dit.
fn named_floor(root: &Path, l: &drives::Layout, c: &Path) -> Option<(Option<Category>, Option<String>)> {
    let rel: Vec<String> = c.strip_prefix(root).ok()?.iter().map(|x| x.to_string_lossy().into_owned()).collect();
    let same = |a: &str, b: &str| shoots::fold(a) == shoots::fold(b);
    let Some(top) = rel.first() else { return Some((None, None)) };
    let cat = l.categories.iter().find(|k| same(&k.folder, top))?.clone();
    let side = rel.len() == 3 && (same(&rel[2], &l.photos) || same(&rel[2], &l.videos));
    (rel.len() < 3 || side).then(|| (Some(cat), rel.get(1).cloned()))
}

fn target(root: &Path, cfg: &DriveConfig, cat: &Category, req: &ImportReq, video: bool) -> Result<Target, String> {
    let l = &cfg.layout;
    let base_name = project_name(req);
    let separate = req.video_name.as_deref().map(str::trim).filter(|n| video && !n.is_empty() && *n != base_name);
    let base = folder_base(req, separate.unwrap_or(&base_name), separate.is_some());
    let custom = if video { &req.video_dest } else { &req.photo_dest }.as_deref().map(str::trim).filter(|c| !c.is_empty());
    let named = l.tree() == drives::Tree::Nom;
    // La personne d'abord : son dossier range toutes ses séances. Un mariage porte le nom du mariage.
    let who = match separate {
        None if named && !req.client.trim().is_empty() && (matches!(cat.key.as_str(), "client" | "perso") || req.name.trim().is_empty()) => req.client.trim(),
        _ => &base,
    };
    if let Some(c) = custom {
        let c = PathBuf::from(c);
        if let Some((k, person)) = named_floor(root, l, &c).filter(|_| named) {
            let (y, m, d) = parse_date(&req.date).ok_or("date invalide")?;
            return Ok(Target { dir: drives::shoot_dir(root, l, video, &k.unwrap_or_else(|| cat.clone()), person.as_deref().unwrap_or(who), y, m, d), how: "studio" });
        }
        let dir = if holds_shoots(root, &c) { named_in(l, &cat.key, &c, &base, &req.date, false) } else { c };
        return Ok(Target { dir, how: "choisi" });
    }
    let (y, m, d) = parse_date(&req.date).ok_or("date invalide")?;
    if !req.studio_layout {
        if let Some(p) = habits::place(root, cfg, &cat.key, video, y, m) {
            return Ok(Target { dir: named_in(l, &cat.key, &p.parent, &base, &req.date, p.dated), how: if p.shown { "appris" } else { "vu" } });
        }
    }
    if named {
        return Ok(Target { dir: drives::shoot_dir(root, l, video, cat, who, y, m, d), how: "studio" });
    }
    let folder = files::sanitize(&l.folder_for(&cat.key, &base, y, m, d));
    // Une autre carte d'une séance commencée avant le rangement par modèle : au même endroit.
    let old = drives::shoot_parent(root, l, video, cat, "", y, m, d).join(&folder);
    let dir = if cat.key == "perso" && load(&old).is_some() { old } else { drives::shoot_parent(root, l, video, cat, &base, y, m, d).join(&folder) };
    Ok(Target { dir, how: "studio" })
}

/// Crée le dossier : (projet, dossier des fichiers). Chez le photographe, aucun sous-dossier vide.
fn make_target(l: &drives::Layout, cat: &Category, t: &Target, video: bool) -> Result<(PathBuf, PathBuf), String> {
    if t.how != "studio" {
        fs::create_dir_all(&t.dir).map_err(|e| e.to_string())?;
        // Une autre carte d'un projet rangé avec un 01_RAW : à côté des premières photos.
        let sub = l.media_dir(&t.dir, video);
        let dest = if load(&t.dir).is_some() && sub.is_dir() { sub } else { t.dir.clone() };
        return Ok((t.dir.clone(), dest));
    }
    let pdir = drives::project_dir(t.dir.parent().unwrap_or(&t.dir), cat, &shoots::label(&t.dir), l.subdirs(video), l.placeholders > 0)?;
    let dest = l.media_dir(&pdir, video);
    Ok((pdir, dest))
}

/// Ses retouches vont là où il les met déjà (« PHOTO RETOUCHE /decembre »), sous un nom libre.
fn usual_exports(root: &Path, l: &drives::Layout, dir: &Path, p: &mut Project) {
    if l.tree() == drives::Tree::Nom {
        return;
    }
    let Some((y, m, d)) = parse_date(&p.shoot_date) else { return };
    let Some(place) = habits::exports_place(root, l, p.media == "video", y, m) else { return };
    let name = shoots::label(dir);
    let dated = files::sanitize(&drives::project_folder_name(&name, y, m, d));
    let taken = |n: &str| shoots::subdirs(&place).iter().any(|s| shoots::fold(&shoots::label(s)) == shoots::fold(n));
    let free = [name, dated.clone()].into_iter().chain((2..1000).map(|i| format!("{dated} ({i})"))).find(|n| !taken(n));
    if let Some(r) = free.and_then(|n| place.join(n).strip_prefix(root).ok().map(Path::to_path_buf)) {
        p.exports = r.to_string_lossy().replace('\\', "/");
    }
}

/// Retient ce que le photographe vient de montrer, pour la prochaine copie du même type.
fn learn_from(root: &Path, cfg: &DriveConfig, cat: &str, req: &ImportReq, t: &Target, video: bool, when: (i32, u32)) {
    if t.how == "studio" {
        // Il avait une habitude et a préféré Studio 8.
        if req.studio_layout && habits::place(root, cfg, cat, video, when.0, when.1).is_some() {
            habits::learn(root, cat, video, "", when, false);
        }
        return;
    }
    if t.how != "choisi" {
        return;
    }
    let Some(parent) = t.dir.parent().filter(|p| *p != root) else { return };
    // Un dossier au hasard (Bureau, autre disque) n'apprend rien ; un dossier qui range des séances, oui.
    if let Ok(rel) = parent.strip_prefix(root) {
        if holds_shoots(root, parent) {
            habits::learn(root, cat, video, &rel.to_string_lossy(), when, shoots::project_date(&shoots::label(&t.dir)).is_some());
        }
    }
}

/// Où ira la copie, avant de la lancer. Rien n'est créé.
pub fn places(req: &ImportReq) -> Result<Places, String> {
    let root = PathBuf::from(&req.drive);
    let cfg = drives::read_config(&root).ok_or("disque non enregistré")?;
    let cat = cfg.layout.category(&req.category).ok_or("type de projet inconnu")?;
    let (y, m, _) = parse_date(&req.date).ok_or("date invalide")?;
    let has = |video: bool| req.files.iter().any(|f| (scan::kind_of(&Path::new(f).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default()) == Some("video")) == video);
    let one = |video: bool| if has(video) { target(&root, &cfg, &cat, req, video).map(Some) } else { Ok(None) };
    // Déjà refusé une fois : le bouton « Ranger comme moi » reste proposé.
    let free = DriveConfig { habits: cfg.habits.iter().filter(|h| !h.parent.is_empty()).cloned().collect(), ..cfg.clone() };
    let habit = [false, true].into_iter().any(|v| has(v) && habits::place(&root, &free, &cat.key, v, y, m).is_some());
    Ok(Places { photo: one(false)?, video: one(true)?, habit })
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    /// Tous les shootings remplis par cette copie (une carte, plusieurs personnes).
    pub dirs: Vec<String>,
    pub photo_dir: Option<String>,
    /// Là où sont les photos (le dossier du projet, ou son 01_RAW).
    pub raw_dir: Option<String>,
    /// Le même dossier, pour chaque personne de la carte.
    pub raw_dirs: Vec<String>,
    pub video_dir: Option<String>,
    pub report: Report,
}

pub(crate) fn parse_date(d: &str) -> Option<(i32, u32, u32)> {
    let mut it = d.split('-');
    let y = it.next()?.parse().ok()?;
    let m: u32 = it.next()?.parse().ok()?;
    let dd: u32 = it.next()?.parse().ok()?;
    ((1..=12).contains(&m) && dd >= 1 && dd <= drives::days_in_month(y, m)).then_some((y, m, dd))
}

pub fn import(app: Option<&AppHandle>, req: ImportReq) -> Result<ImportResult, String> {
    let total = req.files.len();
    let mut res = ImportResult::default();
    for r in per_person(req)? {
        let done = res.report.copied + res.report.skipped + res.report.failed.len();
        let (photo, raw, video) = (res.photo_dir.take(), res.raw_dir.take(), res.video_dir.take());
        import_one(app, r, done, total, &mut res)?;
        res.dirs.extend([&res.photo_dir, &res.video_dir].into_iter().flatten().cloned().collect::<Vec<_>>());
        res.raw_dirs.extend(res.raw_dir.clone());
        // Plusieurs personnes : on montre la première.
        res.photo_dir = photo.or(res.photo_dir);
        res.raw_dir = raw.or(res.raw_dir);
        res.video_dir = video.or(res.video_dir);
    }
    res.report.dest = res.photo_dir.clone().or(res.video_dir.clone()).unwrap_or_default();
    Ok(res)
}

/// Disque rangé par nom : chaque personne reconnue a son propre dossier (CLIENTS/Awa, CLIENTS/Lyne), pas un
/// sous-dossier dans celui d'un autre. Un mariage reste un seul dossier, avec ses personnes dedans.
fn per_person(mut req: ImportReq) -> Result<Vec<ImportReq>, String> {
    let root = PathBuf::from(&req.drive);
    let named = drives::read_config(&root).is_some_and(|c| c.layout.tree() == drives::Tree::Nom);
    let chosen = |d: &Option<String>| d.as_deref().is_some_and(|d| !d.trim().is_empty());
    if !named || !matches!(req.category.as_str(), "client" | "perso") || chosen(&req.photo_dest) || chosen(&req.video_dest) || req.groups.iter().all(|g| g.folder.trim().is_empty()) {
        return Ok(vec![req]);
    }
    crate::fsops::room(&root, req.files.iter().filter_map(|f| fs::metadata(f).ok()).map(|m| m.len()).sum())?;
    let mut out = Vec::new();
    for g in std::mem::take(&mut req.groups) {
        if g.folder.trim().is_empty() {
            req.groups.push(g);
            continue;
        }
        let theirs: std::collections::HashSet<&String> = g.files.iter().collect();
        let (mine, rest): (Vec<String>, Vec<String>) = std::mem::take(&mut req.files).into_iter().partition(|f| theirs.contains(f));
        req.files = rest;
        if !mine.is_empty() {
            out.push(ImportReq { files: mine, name: g.folder.trim().into(), client: g.folder.trim().into(), rename: g.rename, video_name: None, groups: Vec::new(), ..req.clone() });
        }
    }
    if !req.files.is_empty() || out.is_empty() {
        out.push(req);
    }
    Ok(out)
}

fn import_one(app: Option<&AppHandle>, req: ImportReq, mut done: usize, total: usize, res: &mut ImportResult) -> Result<(), String> {
    let root = PathBuf::from(&req.drive);
    // Dossiers choisis à la main : le disque n'a pas besoin d'être enregistré.
    let set = |d: &Option<String>| d.as_deref().is_some_and(|d| !d.trim().is_empty());
    let has_video = |f: &String| scan::kind_of(&Path::new(f).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default()) == Some("video");
    let all_custom = (set(&req.photo_dest) || !req.files.iter().any(|f| !has_video(f)))
        && (set(&req.video_dest) || !req.files.iter().any(|f| has_video(f)));
    let cfg: DriveConfig = match drives::read_config(&root) {
        Some(c) => c,
        None if all_custom => DriveConfig { id: String::new(), name: String::new(), role: String::new(), layout: Default::default(), created: 0, habits: Vec::new() },
        None => return Err("dites d'abord si ce disque est un baladeur ou une archive, ou choisissez le dossier à la main".into()),
    };
    let cat: Category = cfg.layout.category(&req.category).ok_or("type de projet inconnu")?;
    let (y, m, _) = parse_date(&req.date).ok_or("date invalide")?;
    let (photos, videos): (Vec<String>, Vec<String>) = req.files.iter().cloned().partition(|f| {
        let ext = Path::new(f).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        scan::kind_of(&ext) != Some("video")
    });
    let base_name = project_name(&req);
    let id = format!("{:016x}", xxhash_rust::xxh3::xxh3_64(format!("{}{}{}", base_name, req.date, now()).as_bytes()));
    let l = &cfg.layout;
    let own_name = |video: bool| req.video_name.as_deref().map(str::trim).filter(|n| video && !n.is_empty() && *n != base_name);
    let custom_dest = |video: bool| if video { &req.video_dest } else { &req.photo_dest }.as_deref().map(str::trim).filter(|c| !c.is_empty());
    // Un autre client du même nom, côté photo ou vidéo, ou pas assez de place : on le dit avant de copier
    // quoi que ce soit.
    let mut needs: Vec<(PathBuf, u64)> = Vec::new();
    for (video, list) in [(false, &photos), (true, &videos)] {
        if list.is_empty() {
            continue;
        }
        let dir = target(&root, &cfg, &cat, &req, video)?.dir;
        if custom_dest(video).is_none() {
            other_client(l, &cat.key, &dir, &req.date)?;
        }
        let bytes = list.iter().filter_map(|f| fs::metadata(f).ok()).map(|m| m.len()).sum();
        let there = dir.ancestors().find(|a| a.exists()).unwrap_or(&dir).to_path_buf();
        // Photos et vidéos sur le même disque : c'est la somme qui doit tenir.
        match needs.iter_mut().find(|(d, _)| crate::clients::same_disk(d, &there)) {
            Some((_, n)) => *n += bytes,
            None => needs.push((there, bytes)),
        }
    }
    for (dir, bytes) in &needs {
        crate::fsops::room(dir, *bytes)?;
    }
    for (video, list) in [(false, &photos), (true, &videos)] {
        if list.is_empty() {
            continue;
        }
        let separate = own_name(video);
        let name = separate.unwrap_or(&base_name).to_string();
        let pid = if separate.is_some() { format!("{id}v") } else { id.clone() };
        let t = target(&root, &cfg, &cat, &req, video)?;
        let (pdir, dest) = make_target(l, &cat, &t, video)?;
        // (sous-dossier, noms, fichiers) : une seule copie, sauf quand chaque personne a son dossier.
        let mut left: Vec<String> = list.clone();
        let mut parts: Vec<(PathBuf, Option<&str>, Vec<String>)> = Vec::new();
        for g in &req.groups {
            let theirs: std::collections::HashSet<&String> = g.files.iter().collect();
            let (mine, rest): (Vec<String>, Vec<String>) = left.into_iter().partition(|f| theirs.contains(f));
            left = rest;
            if !mine.is_empty() {
                parts.push((if g.folder.trim().is_empty() { dest.clone() } else { dest.join(files::sanitize(g.folder.trim())) }, g.rename.as_deref(), mine));
            }
        }
        if !left.is_empty() {
            parts.push((dest.clone(), req.rename.as_deref(), left));
        }
        for (dest, pattern, list) in &parts {
            files::copy_into_with(app, CopyJob { files: list, dest, pattern: *pattern, start: 1, project: &name }, &req.known, done, total, &mut res.report);
            done += list.len();
        }
        let known = load(&pdir);
        let new = known.is_none();
        let mut p = known.unwrap_or_else(|| Project {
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
        if new {
            own_exports(&pdir, &mut p);
            if t.how != "studio" {
                usual_exports(&root, l, &pdir, &mut p);
            }
        }
        save(&pdir, &p)?;
        remember(&pdir);
        // La suite d'un projet déjà là ne dit rien de la façon de ranger les prochains.
        if new || t.how != "choisi" {
            learn_from(&root, &cfg, &cat.key, &req, &t, video, (y, m));
        }
        let s = Some(pdir.to_string_lossy().into_owned());
        if video {
            res.video_dir = s;
        } else {
            res.photo_dir = s;
            res.raw_dir = Some(dest.to_string_lossy().into_owned());
        }
    }
    Ok(())
}

/// Crée (ou retrouve) le dossier d'un projet photo sans rien copier : sert au
/// shooting en connecté. Renvoie (dossier du projet, dossier où arrivent les RAW).
pub fn prepare(req: &ImportReq) -> Result<(String, String), String> {
    let root = PathBuf::from(&req.drive);
    let cfg: DriveConfig = drives::read_config(&root).ok_or("ce disque n'est pas encore enregistré dans Sixtine Studio 8")?;
    let cat: Category = cfg.layout.category(&req.category).ok_or("type de projet inconnu")?;
    let l = &cfg.layout;
    parse_date(&req.date).ok_or("date invalide")?;
    let name = project_name(req);
    let t = target(&root, &cfg, &cat, req, false)?;
    other_client(l, &cat.key, &t.dir, &req.date)?;
    let (pdir, dest) = make_target(l, &cat, &t, false)?;
    fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    if load(&pdir).is_none() {
        let n = now();
        let mut p = Project {
            id: format!("{:016x}", xxhash_rust::xxh3::xxh3_64(format!("{}{}{n}", name, req.date).as_bytes())),
            name: name.clone(),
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
        own_exports(&pdir, &mut p);
        if t.how != "studio" {
            usual_exports(&root, l, &pdir, &mut p);
        }
        save(&pdir, &p)?;
        // Hors des dossiers PHOTOS / VIDEOS : l'onglet Projets le retrouve par cette liste.
        remember(&pdir);
    }
    Ok((pdir.to_string_lossy().into_owned(), dest.to_string_lossy().into_owned()))
}

/// Place d'un projet sur l'archive : la même que sur son disque, sauf si une AUTRE séance du même nom
/// y est déjà (deux « Stella » de deux baladeurs) : alors « Stella - 12 décembre ». Rangé par nom : le
/// « Shooting 1 » d'une autre séance fait prendre le premier numéro libre.
fn archive_place(dir: &Path, p: Option<&Project>, usual: PathBuf) -> PathBuf {
    if let Some(n) = drives::shoot_number(&shoots::label(&usual)).filter(|_| shoots::numbered(&usual)) {
        let name = shoots::label(&usual);
        let word = name.split(' ').next().unwrap_or("Shooting");
        let mine = shots_in(dir);
        // Une fiche des deux côtés le dit ; sinon, les mêmes photos.
        let other = |d: &Path| match (p, load(d)) {
            (Some(p), Some(q)) if !p.id.is_empty() && !q.id.is_empty() => q.id != p.id && q.shoot_date != p.shoot_date,
            _ => { let there = shots_in(d); !there.is_empty() && there.is_disjoint(&mine) }
        };
        // Déjà archivée sous un autre numéro : elle y retourne.
        let id = p.map(|p| p.id.as_str()).filter(|i| !i.is_empty());
        let known = |d: &PathBuf| match (id, load(d)) { (Some(i), Some(q)) => q.id == i, (None, _) => !shots_in(d).is_disjoint(&mine), _ => false };
        if let Some(d) = shoots::subdirs(usual.parent().unwrap_or(&usual)).into_iter().filter(|d| shoots::numbered(d)).find(known) {
            return d;
        }
        return std::iter::once(usual.clone()).chain((n + 1..10_000).map(|i| usual.with_file_name(format!("{word} {i}")))).find(|d| !other(d)).unwrap_or(usual);
    }
    let Some(p) = p else { return usual };
    let other = |d: &Path| load(d).is_some_and(|q| q.id != p.id && !q.id.is_empty() && q.shoot_date != p.shoot_date);
    if !other(&usual) {
        return usual;
    }
    let name = shoots::label(&usual);
    let dated = parse_date(&p.shoot_date).map(|(y, m, d)| drives::project_folder_name(&name, y, m, d)).unwrap_or_else(|| format!("{name} (2)"));
    std::iter::once(dated.clone()).chain((2..1000).map(|i| format!("{dated} ({i})")))
        .map(|n| usual.with_file_name(n))
        .find(|d| *d != usual && !other(d))
        .unwrap_or(usual)
}

/// La copie déjà faite sur cette archive, même si le projet a changé de dossier depuis. Le chemin a pu être écrit
/// sur l'autre ordinateur (« E:\\… » ou « /Volumes/… ») : seule sa fin compte.
fn archived_at(p: &Project, archive_root: &Path) -> Option<PathBuf> {
    let c: Vec<&str> = p.archive_path.split(['/', '\\']).filter(|x| !x.is_empty()).collect();
    (0..c.len()).map(|i| c[i..].iter().fold(archive_root.to_path_buf(), |d, x| d.join(x)))
        .find(|d| !p.id.is_empty() && load(d).is_some_and(|q| q.id == p.id && q.media == p.media))
}

/// Photos et vidéos d'un dossier (nom, taille), pour reconnaître une séance sans fiche.
fn shots_in(dir: &Path) -> std::collections::HashSet<(String, u64)> {
    let (mut out, mut todo) = (std::collections::HashSet::new(), vec![dir.to_path_buf()]);
    while let Some(d) = todo.pop() {
        todo.extend(shoots::subdirs(&d));
        for e in fs::read_dir(&d).into_iter().flatten().flatten() {
            let n = e.file_name().to_string_lossy().to_lowercase();
            if scan::kind_of(&Path::new(&n).extension().unwrap_or_default().to_string_lossy()).is_some() {
                out.extend(e.metadata().ok().filter(|m| m.is_file()).map(|m| (n, m.len())));
            }
        }
    }
    out
}

/// Shootings numérotés rangés sous ce dossier (« CLIENTS/Awa », « CLIENTS/Awa/PHOTOS »).
fn numbered_in(dir: &Path) -> Vec<PathBuf> {
    shoots::subdirs(dir).into_iter().flat_map(|d| if shoots::numbered(&d) { vec![d] } else { shoots::subdirs(&d).into_iter().filter(|s| shoots::numbered(s)).collect() }).collect()
}

/// Copies rangées à côté des retouches d'un projet : « Awa - 12 décembre - RESEAUX SOCIAUX ».
fn beside_exports(apart: &Path) -> Vec<PathBuf> {
    let name = shoots::label(apart);
    if shoots::project_date(&name).is_none() {
        return Vec::new();
    }
    let start = format!("{name} - ");
    shoots::subdirs(apart.parent().unwrap_or(apart)).into_iter().filter(|d| shoots::label(d).starts_with(&start)).collect()
}

/// Copie (vérifiée) un projet vers le disque d'archive, au même emplacement relatif, avec ses
/// retouches ou vidéos finales (dossier à part), elles aussi au même emplacement relatif.
pub fn archive(app: Option<&AppHandle>, dir: &Path, archive_root: &Path) -> Result<Report, String> {
    let src_root = drives::drive_root_of(dir).ok_or("le projet n'est pas sur un disque Sixtine Studio 8")?;
    let rel = dir.strip_prefix(&src_root).map_err(|e| e.to_string())?;
    let sheet = load(dir);
    // Tout le dossier d'une personne : chaque shooting à sa place, jamais mêlé à un autre du même numéro.
    let shootings = if sheet.is_none() { numbered_in(dir) } else { Vec::new() };
    if !shootings.is_empty() {
        let (mut rep, dst) = (Report::default(), archive_root.join(rel));
        for s in &shootings {
            let r = archive(app, s, archive_root)?;
            rep.copied += r.copied;
            rep.skipped += r.skipped;
            rep.bytes += r.bytes;
            rep.failed.extend(r.failed);
        }
        files::copy_rest(app, dir, &dst, &shootings, &mut rep);
        rep.dest = dst.to_string_lossy().into_owned();
        return Ok(rep);
    }
    let dst = sheet.as_ref().and_then(|p| archived_at(p, archive_root)).unwrap_or_else(|| archive_place(dir, sheet.as_ref(), archive_root.join(rel)));
    let mut rep = Report::default();
    let apart = export_dir(dir);
    // L'ancien disque n'est plus là, mais les retouches sont aussi à leur place habituelle : rien ne bloque.
    if let Some(e) = sheet.as_ref().map(|p| Path::new(&p.exports)).filter(|e| e.is_absolute() && !e.is_dir() && !apart.is_dir()) {
        return Err(format!("les retouches de ce projet sont sur un autre disque ({}) : branchez-le, puis recommencez", e.display()));
    }
    // Les retouches, et ce qui est posé juste à côté (« Awa - 12 décembre - RESEAUX SOCIAUX »).
    // Dans le projet (rangé par nom) : elles partent avec lui.
    let inside = apart.starts_with(dir);
    let finished: Vec<PathBuf> = std::iter::once(apart.clone()).filter(|a| a.is_dir() && !inside).chain(beside_exports(&apart)).collect();
    // Restées sur un autre disque que le projet : même place relative à ce disque.
    let from = drives::drive_root_of(&apart).unwrap_or_else(|| src_root.clone());
    let places = finished.iter().map(|f| f.strip_prefix(&from).map(|r| archive_root.join(r))).collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    let all = |first: &Path, rest: &[PathBuf]| std::iter::once(first.to_path_buf()).chain(rest.iter().cloned()).collect::<Vec<_>>();
    let (srcs, dsts) = (all(dir, &finished), all(&dst, &places));
    crate::fsops::room_for(&srcs.iter().map(PathBuf::as_path).collect::<Vec<_>>(), &dsts.iter().map(PathBuf::as_path).collect::<Vec<_>>(), archive_root)?;
    for (f, to) in finished.iter().zip(&places) {
        files::copy_tree_beside(app, f, to, &mut rep);
    }
    files::copy_tree(app, dir, &dst, &mut rep);
    rep.dest = dst.to_string_lossy().into_owned();
    if rep.failed.is_empty() {
        if let Some(mut p) = load(dir) {
            p.archived_at = Some(now());
            p.archive_path = dst.to_string_lossy().into_owned();
            save(dir, &p)?;
            // Même séance venue d'un autre disque : la fiche déjà archivée garde ses notes.
            if load(&dst).is_none_or(|q| q.id == p.id) {
                if Path::new(&p.exports).is_absolute() {
                    p.exports = String::new();
                }
                save(&dst, &p)?;
                // Les retouches archivées ne sont pas là où l'archive les chercherait.
                if apart.is_dir() && !inside {
                    keep_exports(&dst, &[(PathBuf::new(), archive_root.join(apart.strip_prefix(&from).unwrap_or(&apart)))]);
                }
            }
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
        // Ancienne disposition par semaine, choisie explicitement : toujours suivie.
        drives::tests::register_weekly(&drive, "Baladeur 1");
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
                studio_layout: false, known: Vec::new(), groups: Vec::new(),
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
        // Les retouches, à part du projet, partent aussi sur l'archive, au même endroit.
        let apart = export_dir(&pd);
        assert_eq!(apart, drive.join("PHOTOS RETOUCHEES/2026/12 - Décembre/Mariage Kouamé & Awa - 19 décembre"));
        fs::create_dir_all(apart.join("Album")).unwrap();
        fs::write(apart.join("DSC_0001.jpg"), b"retouche").unwrap();
        fs::write(apart.join("Album/p1.jpg"), b"album").unwrap();
        // Une autre retouche du même nom y est déjà : jamais remplacée.
        let there = arch.join("PHOTOS RETOUCHEES/2026/12 - Décembre/Mariage Kouamé & Awa - 19 décembre");
        fs::create_dir_all(&there).unwrap();
        fs::write(there.join("DSC_0001.jpg"), b"autre version").unwrap();
        let rep = archive(None, &pd, &arch).unwrap();
        assert!(rep.failed.is_empty());
        assert_eq!(PathBuf::from(&rep.dest), arch.join("PHOTOS/MARIAGES/2026/12 - Décembre/Semaine 3 - 15 au 21 déc/Mariage Kouamé & Awa"));
        assert_eq!(fs::read(there.join("DSC_0001.jpg")).unwrap(), b"autre version");
        assert_eq!(fs::read(there.join("DSC_0001 (2).jpg")).unwrap(), b"retouche");
        assert!(there.join("Album/p1.jpg").exists() && apart.join("DSC_0001.jpg").exists());
        // Archivé une 2e fois : rien en double.
        archive(None, &pd, &arch).unwrap();
        assert!(!there.join("DSC_0001 (3).jpg").exists());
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
    fn perso_shoots_are_full_projects() {
        assert_eq!(default_deadline("perso"), None);
        assert_eq!(default_deadline("client"), Some(7));
        assert_eq!(default_deadline("autre"), None);
        assert_eq!(default_name("perso", " Awa "), "Awa");
        assert_eq!(default_name("perso", ""), "Shooting perso");
        assert_eq!(default_name("client", "Orange CI"), "Orange CI");
        // Import perso sans nom tapé : dossier au nom du modèle, délai et modèle gardés.
        let base = std::env::temp_dir().join(format!("s8-perso-{}", now()));
        let card = base.join("card");
        fs::create_dir_all(&card).unwrap();
        fs::write(card.join("DSC_0001.NEF"), vec![1u8; 500]).unwrap();
        let drive = base.join("baladeur");
        fs::create_dir_all(&drive).unwrap();
        drives::register(&drive, "Baladeur P", "baladeur").unwrap();
        let req = ImportReq {
            files: vec![card.join("DSC_0001.NEF").to_string_lossy().into_owned()],
            drive: drive.to_string_lossy().into_owned(),
            category: "perso".into(),
            name: "  ".into(),
            client: "Awa".into(),
            date: "2026-12-21".into(),
            deadline_days: Some(14),
            rename: None,
            notes: String::new(),
            deliver_count: Some(5),
            assignee: String::new(),
            video_name: None,
            photo_dest: None,
            video_dest: None,
            studio_layout: false, known: Vec::new(), groups: Vec::new(),
        };
        let req_clone = req.clone();
        let res = import(None, req).unwrap();
        let pd = PathBuf::from(res.photo_dir.unwrap());
        assert!(pd.ends_with("PHOTOS/PERSO/Awa/2026/Awa - 21 décembre"), "{}", pd.display());
        // Par client et date : les photos directement dans le dossier du projet, Sélection prête à
        // côté. Jamais de livraison dedans : les retouches ont leur dossier à part.
        assert!(pd.join("DSC_0001.NEF").exists());
        assert!(pd.join("02_SELECTION").is_dir() && !pd.join("04_LIVRAISON").exists());
        assert_eq!(export_dir(&pd), drive.join("PHOTOS RETOUCHEES/2026/Décembre/Awa - 21 décembre"));
        assert!(!pd.join("01_RAW").exists() && !pd.join("03_A_RETOUCHER").exists());
        // Shooting en connecté : même dossier, les photos arrivent dedans.
        let mut again = ImportReq { files: Vec::new(), ..req_clone };
        again.name = "Awa".into();
        let (pdir, dest) = prepare(&again).unwrap();
        assert_eq!((PathBuf::from(&pdir), PathBuf::from(&dest)), (pd.clone(), pd.clone()));
        let p = load(&pd).unwrap();
        assert_eq!((p.name.as_str(), p.client.as_str(), p.deadline_days, p.deliver_count), ("Awa", "Awa", Some(14), Some(5)));
        // Un dossier perso suivi sans réglage n'a pas de délai (l'appli le propose à part).
        let own = base.join("Série Awa");
        fs::create_dir_all(&own).unwrap();
        assert_eq!(track(&own, "perso", "photo", None).unwrap().deadline_days, None);
        // Un sous-dossier d'un projet ne devient pas un second projet.
        let sub = own.join("Sélection");
        fs::create_dir_all(&sub).unwrap();
        assert!(track(&sub, "perso", "photo", None).is_err());
        assert!(!sub.join(FILE).exists());
        let _ = fs::remove_dir_all(&base);
    }

    /// Une carte, deux personnes : un seul projet, un sous-dossier chacune, rien de perdu, rien à ranger ensuite.
    #[test]
    fn one_project_with_a_folder_for_each_person() {
        let b = base("personnes");
        let (card, drive) = (b.join("card"), disk(&b, "Baladeur", "baladeur"));
        let f = |n: &str| { let p = card.join(n); put(p.clone(), n); p.to_string_lossy().into_owned() };
        let (awa, koffi, vid, dos) = ([f("DSC_1.NEF"), f("DSC_1.JPG"), f("DSC_2.NEF")], [f("DSC_3.NEF"), f("DSC_4.NEF")], f("DSC_5.MOV"), f("DSC_6.NEF"));
        let group = |n: &str, rename: Option<&str>, l: Vec<String>| Group { folder: n.into(), rename: rename.map(Into::into), files: l };
        let req = ImportReq {
            files: awa.iter().chain(&koffi).chain([&vid, &dos]).cloned().collect(), drive: drive.to_string_lossy().into_owned(), category: "client".into(), name: "Awa et Koffi".into(), client: "Awa et Koffi".into(),
            date: "2026-12-12".into(), deadline_days: Some(30), rename: Some("Studio_{nnnn}".into()), notes: String::new(), deliver_count: None, assignee: String::new(), video_name: None, photo_dest: None, video_dest: None, studio_layout: false, known: Vec::new(),
            groups: vec![group("Awa", Some("Awa_{nnnn}"), awa.to_vec()), group("Koffi", Some("Koffi_{nnnn}"), koffi.iter().chain([&vid]).cloned().collect()), group("À vérifier", None, vec![dos])],
        };
        let r = import(None, req.clone()).unwrap();
        assert_eq!((r.report.copied, r.report.failed.len()), (7, 0));
        let (p, v) = (PathBuf::from(r.photo_dir.unwrap()), PathBuf::from(r.video_dir.unwrap()));
        assert!(p.ends_with("PHOTOS/CLIENTS/2026/Décembre/Awa et Koffi - 12 décembre"), "{}", p.display());
        for x in ["Awa/Awa_0001.NEF", "Awa/Awa_0001.JPG", "Awa/Awa_0002.NEF", "Koffi/Koffi_0001.NEF", "Koffi/Koffi_0002.NEF", "À vérifier/DSC_6.NEF", "02_SELECTION"] {
            assert!(p.join(x).exists(), "{x}");
        }
        assert!(v.join("Koffi/Koffi_0001.MOV").exists());
        assert_eq!(shoots::direct_media(&p), 0);
        // Une autre carte du même shooting continue la numérotation ; la même carte ne copie rien deux fois.
        let more = f("DSC_9.NEF");
        let again = ImportReq { files: vec![awa[0].clone(), more.clone()], photo_dest: Some(p.to_string_lossy().into_owned()), groups: vec![group("Awa", Some("Awa_{nnnn}"), vec![awa[0].clone(), more])], ..req };
        let r = import(None, again).unwrap();
        assert_eq!((r.report.copied, r.report.skipped), (1, 1));
        assert!(p.join("Awa/Awa_0003.NEF").exists());
        // Le reste de l'application y voit un seul projet, bien rangé.
        let mut all = Vec::new();
        find_projects(&drive, 8, &mut all);
        assert_eq!(all.len(), 2, "{all:?}");
        let q = crate::diskcheck::quick_check(&drive).unwrap();
        assert_eq!((q.misplaced_photos, q.misplaced_videos, q.loose, q.mixed_projects), (0, 0, 0, 0));
        assert_eq!(find_root(&p.join("Awa")), Some(p.clone()));
        assert!(track(&p.join("Awa"), "client", "photo", None).is_err());
        let _ = fs::remove_dir_all(&b);
    }

    /// Pas assez de place pour les photos et les vidéos réunies : refusé avant de créer quoi que ce soit.
    #[test]
    fn import_says_there_is_no_room_before_copying() {
        let base = std::env::temp_dir().join(format!("s8-place-{}", now()));
        let (card, drive) = (base.join("card"), base.join("baladeur"));
        for d in [&card, &drive] {
            fs::create_dir_all(d).unwrap();
        }
        let files = ["DSC_0001.NEF", "C0001.MP4"].map(|n| card.join(n));
        for f in &files {
            fs::write(f, vec![1u8; 600]).unwrap();
        }
        drives::register(&drive, "Baladeur", "baladeur").unwrap();
        let req = ImportReq {
            files: files.iter().map(|f| f.to_string_lossy().into_owned()).collect(), drive: drive.to_string_lossy().into_owned(), category: "client".into(), name: "Awa".into(), client: String::new(),
            date: "2026-12-12".into(), deadline_days: None, rename: None, notes: String::new(), deliver_count: None, assignee: String::new(), video_name: None, photo_dest: None, video_dest: None, studio_layout: false, known: Vec::new(), groups: Vec::new(),
        };
        crate::fsops::FREE.set(Some(1000));
        let r = import(None, req.clone());
        crate::fsops::FREE.set(None);
        let e = r.err().expect("refusé");
        assert!(e.contains("pas assez de place") && e.contains("il faut") && e.contains("il reste"), "{e}");
        assert!(!drive.join("PHOTOS").exists() && !drive.join("VIDEOS").exists());
        assert_eq!(import(None, req).unwrap().report.copied, 2);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn import_by_client_and_date() {
        let base = std::env::temp_dir().join(format!("s8-jour-{}", now()));
        let card = base.join("card");
        fs::create_dir_all(&card).unwrap();
        fs::write(card.join("DSC_0001.NEF"), vec![1u8; 500]).unwrap();
        fs::write(card.join("C0001.MP4"), vec![2u8; 500]).unwrap();
        let drive = base.join("baladeur");
        fs::create_dir_all(&drive).unwrap();
        drives::register(&drive, "Baladeur J", "baladeur").unwrap();
        let req = ImportReq {
            files: vec![card.join("DSC_0001.NEF").to_string_lossy().into_owned(), card.join("C0001.MP4").to_string_lossy().into_owned()],
            drive: drive.to_string_lossy().into_owned(),
            category: "mariage".into(),
            name: String::new(),
            client: String::new(),
            date: "2026-12-12".into(),
            deadline_days: None,
            rename: None,
            notes: String::new(),
            deliver_count: None,
            assignee: String::new(),
            video_name: None,
            photo_dest: None,
            video_dest: None,
            studio_layout: false, known: Vec::new(), groups: Vec::new(),
        };
        let res = import(None, req.clone()).unwrap();
        // Sans nom ni client : « Mariage - 12 décembre », pas « Mariage du 12-12-2026 - 12 décembre ».
        let pd = PathBuf::from(res.photo_dir.unwrap());
        assert_eq!(pd, drive.join("PHOTOS/MARIAGES/2026/Mariage - 12 décembre"));
        assert!(pd.join("DSC_0001.NEF").exists());
        let vd = PathBuf::from(res.video_dir.unwrap());
        assert_eq!(vd, drive.join("VIDEOS/MARIAGES/2026/Mariage - 12 décembre"));
        assert!(vd.join("C0001.MP4").exists() && vd.join("02_MONTAGE").is_dir() && vd.join("03_ASSETS").is_dir());
        assert!(!vd.join("01_RUSHES").exists() && !vd.join("03_EXPORT").exists());
        assert_eq!(export_dir(&vd), drive.join("VIDEOS EXPORTEES/2026/Décembre/Mariage - 12 décembre"));
        // Un mariage au nom du client : un seul dossier, sans mois ni date.
        let mut stella = ImportReq { files: Vec::new(), ..req.clone() };
        stella.name = "Stella".into();
        let (sdir, sdest) = prepare(&stella).unwrap();
        assert_eq!(PathBuf::from(&sdir), drive.join("PHOTOS/MARIAGES/2026/Stella"));
        assert_eq!(sdir, sdest);
        assert_eq!(prepare(&stella).unwrap().0, sdir);
        assert_eq!(export_dir(Path::new(&sdir)), drive.join("PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre"));
        // Client : nom tapé avec la date déjà dedans, pas doublée, même dossier repris.
        let mut again = ImportReq { files: Vec::new(), category: "client".into(), ..req };
        again.name = "Awa - 12 décembre".into();
        let (pdir, dest) = prepare(&again).unwrap();
        assert_eq!(PathBuf::from(&pdir), drive.join("PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre"));
        assert_eq!(pdir, dest);
        again.name = "Awa".into();
        assert_eq!(prepare(&again).unwrap().0, pdir);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn main_folders_cannot_become_projects() {
        let t = std::env::temp_dir().join(format!("s8-refuse-{}", now()));
        let client = t.join("CLIENT");
        let shoot = client.join("2026").join("Awa");
        fs::create_dir_all(&shoot).unwrap();
        assert!(track(&client, "client", "photo", None).is_err());
        assert!(track(&client.join("2026"), "client", "photo", None).is_err());
        assert!(track(&shoot, "client", "photo", None).is_ok());
        // Au-dessus d'un projet : refusé aussi.
        assert!(track(&t, "perso", "photo", None).is_err());
        assert!(!client.join(FILE).exists() && !t.join(FILE).exists());
        assert!(track(Path::new("/"), "perso", "photo", None).is_err());
        let _ = fs::remove_dir_all(&t);
    }

    #[test]
    fn untrack_keeps_files_and_stays_untracked() {
        let t = std::env::temp_dir().join(format!("s8-untrack-{}", now()));
        let _ = REGISTRY.set(std::env::temp_dir().join(format!("s8-reg-{}.json", now())));
        let shoot = t.join("CLIENT").join("Awa");
        fs::create_dir_all(&shoot).unwrap();
        fs::write(shoot.join("DSC_0001.NEF"), b"x").unwrap();
        let mut out = Vec::new();
        auto_projects(&t, &mut out, &mut Vec::new());
        // Galerie en ligne : refusé, la fiche reste.
        let mut p = load(&shoot).unwrap();
        p.gallery = Some(Default::default());
        save(&shoot, &p).unwrap();
        assert!(untrack(&shoot).unwrap_err().contains("galerie"));
        p.gallery = None;
        save(&shoot, &p).unwrap();
        untrack(&shoot).unwrap();
        assert!(!shoot.join(FILE).exists());
        assert!(shoot.join("DSC_0001.NEF").exists());
        // Il ne redevient pas un projet tout seul…
        let mut out = Vec::new();
        auto_projects(&t, &mut out, &mut Vec::new());
        assert!(out.is_empty() && !shoot.join(FILE).exists());
        // … mais « Suivre comme projet » marche de nouveau.
        assert!(track(&shoot, "client", "photo", None).is_ok());
        assert!(!ignored().contains(&shoot));
        let _ = fs::remove_dir_all(&t);
    }

    /// Un autre client du même nom côté vidéo : refusé avant de copier les photos. Le même mariage étalé
    /// sur trois mois (dot en septembre, église en décembre) passe.
    #[test]
    fn a_namesake_is_refused_before_anything_is_copied() {
        let base = std::env::temp_dir().join(format!("s8-autre-stella-{}", now()));
        let (card, drive) = (base.join("card"), base.join("baladeur"));
        fs::create_dir_all(&card).unwrap();
        fs::create_dir_all(&drive).unwrap();
        fs::write(card.join("DSC_0001.NEF"), b"photo").unwrap();
        fs::write(card.join("C0001.MP4"), b"rush").unwrap();
        drives::register(&drive, "B", "baladeur").unwrap();
        for (n, day) in [("Stella", "2026-03-01"), ("Lapka", "2026-09-05")] {
            let v = drive.join("VIDEOS/MARIAGES/2026").join(n);
            fs::create_dir_all(&v).unwrap();
            save(&v, &Project { id: n.into(), name: n.into(), media: "video".into(), shoot_date: day.into(), ..Default::default() }).unwrap();
        }
        let req = |name: &str| ImportReq {
            files: ["DSC_0001.NEF", "C0001.MP4"].iter().map(|f| card.join(f).to_string_lossy().into_owned()).collect(),
            drive: drive.to_string_lossy().into_owned(), category: "mariage".into(), name: name.into(), client: name.into(), date: "2026-12-12".into(),
            deadline_days: None, rename: None, notes: String::new(), deliver_count: None, assignee: String::new(), video_name: None, photo_dest: None, video_dest: None, studio_layout: false, known: Vec::new(), groups: Vec::new(),
        };
        let e = import(None, req("Stella")).err().unwrap();
        assert!(e.contains("existe déjà cette année"), "{e}");
        assert!(!drive.join("PHOTOS/MARIAGES/2026/Stella").exists(), "rien n'est copié avant le refus");
        assert_eq!(import(None, req("Lapka")).unwrap().report.copied, 2);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn import_files_like_the_photographer() {
        let base = std::env::temp_dir().join(format!("s8-comme-moi-{}", now()));
        let (card, drive) = (base.join("carte"), base.join("disque"));
        fs::create_dir_all(&card).unwrap();
        fs::write(card.join("DSC_0001.NEF"), b"photo").unwrap();
        let month = drive.join("MR K 2026/CLIENT/decembre");
        for d in ["anya", "JAMANAH"] {
            fs::create_dir_all(month.join(d)).unwrap();
            fs::write(month.join(d).join("DSC_0001.NEF"), b"autre").unwrap();
            let f = fs::File::options().write(true).open(month.join(d).join("DSC_0001.NEF")).unwrap();
            f.set_modified(UNIX_EPOCH + std::time::Duration::from_millis(day_ms("2026-12-02").unwrap())).unwrap();
        }
        for d in ["anya", "stella"] {
            fs::create_dir_all(drive.join(if cfg!(windows) { "MR K 2026/PHOTO RETOUCHE/decembre" } else { "MR K 2026/PHOTO RETOUCHE /decembre" }).join(d)).unwrap();
        }
        drives::register(&drive, "K", "archive").unwrap();
        let req = |name: &str, dest: Option<&Path>, studio: bool| ImportReq {
            files: vec![card.join("DSC_0001.NEF").to_string_lossy().into_owned()], drive: drive.to_string_lossy().into_owned(), category: "client".into(), name: name.into(),
            client: String::new(), date: "2026-12-22".into(), deadline_days: None, rename: None, notes: String::new(), deliver_count: None, assignee: String::new(), video_name: None,
            photo_dest: dest.map(|d| d.to_string_lossy().into_owned()), video_dest: None, studio_layout: studio, known: Vec::new(), groups: Vec::new(),
        };
        let goes = |r: ImportReq| { let said = places(&r).unwrap().photo.unwrap(); let done = import(None, r).unwrap(); assert_eq!(done.photo_dir.as_deref(), said.dir.to_str(), "ce qui est annoncé est ce qui est fait"); said };
        // Comme ses autres clients, sans sous-dossier vide, et la même séance reprend le même dossier.
        let t = goes(req("Maïga", None, false));
        assert_eq!((t.dir.clone(), t.how), (month.join("Maïga"), "vu"));
        assert!(shoots::subdirs(&t.dir).is_empty());
        assert_eq!(goes(req("Maïga", None, false)).dir, month.join("Maïga"));
        assert_eq!(export_dir(&t.dir), drive.join("MR K 2026/PHOTO RETOUCHE /decembre/Maïga"));
        assert!(!drive.join("PHOTOS").exists());
        // Une autre « anya » : les photos ne se mélangent pas.
        assert_eq!(goes(req("Anya", None, false)).dir, month.join("Anya - 22 décembre"));
        // Un dossier de rangement choisi à la main : la séance y a son dossier, et c'est retenu.
        let mine = drive.join("Mes clients/decembre");
        for d in ["a", "b"] {
            fs::create_dir_all(mine.join(d)).unwrap();
            fs::write(mine.join(d).join("x.jpg"), b"x").unwrap();
        }
        assert_eq!(goes(req("Lyne", Some(&mine), false)).dir, mine.join("Lyne"));
        // Une deuxième carte dans un dossier déjà copié : au même endroit, sans rien apprendre ni changer.
        fs::write(card.join("DSC_0001.NEF"), b"photo de la carte 2").unwrap();
        let first = month.join("Maïga");
        let sheet = load(&first).unwrap();
        assert_eq!(goes(ImportReq { rename: Some("Maïga_{nnnn}".into()), deadline_days: Some(3), ..req("Maïga", Some(&first), false) }).dir, first);
        assert!(first.join("DSC_0001.NEF").exists() && first.join("Maïga_0001.NEF").exists());
        assert_eq!((load(&first).unwrap().id, load(&first).unwrap().deadline_days), (sheet.id, sheet.deadline_days));
        let t = goes(req("Trecy", None, false));
        assert_eq!((t.dir, t.how), (mine.join("Trecy"), "appris"));
        // Il préfère Studio 8 : retenu aussi, et réversible.
        assert_eq!(goes(req("Nika", None, true)).how, "studio");
        assert_eq!(places(&req("Zoé", None, false)).unwrap().photo.unwrap().how, "studio");
        assert!(places(&req("Zoé", None, false)).unwrap().habit);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn archive_takes_the_copies_beside_and_forgets_a_lost_disk() {
        let base = std::env::temp_dir().join(format!("s8-archive-suite-{}", now()));
        let (drive, arch) = (base.join("baladeur"), base.join("archive"));
        for (d, role) in [(&drive, "baladeur"), (&arch, "archive")] {
            fs::create_dir_all(d).unwrap();
            drives::register(d, role, role).unwrap();
        }
        let p = drive.join("PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre");
        fs::create_dir_all(&p).unwrap();
        fs::write(p.join("DSC_1.NEF"), b"raw").unwrap();
        // Retouches restées un temps sur un disque qui n'existe plus.
        let mut sheet = Project { id: "a".into(), shoot_date: "2026-12-12".into(), exports: base.join("ancien/PHOTOS RETOUCHEES/Awa").to_string_lossy().into_owned(), ..Default::default() };
        save(&p, &sheet).unwrap();
        let month = "PHOTOS RETOUCHEES/2026/Décembre";
        let put = |n: &str| {
            fs::create_dir_all(drive.join(month).join(n)).unwrap();
            fs::write(drive.join(month).join(n).join("DSC_1.jpg"), n).unwrap();
        };
        put("Awa - 12 décembre - RESEAUX SOCIAUX");
        put("Awa - 13 décembre");
        assert!(archive(None, &p, &arch).err().unwrap().contains("autre disque"), "les retouches manquent vraiment");
        // Seulement des copies pour les réseaux : elles partent quand même.
        sheet.exports.clear();
        save(&p, &sheet).unwrap();
        archive(None, &p, &arch).unwrap();
        assert!(arch.join(month).join("Awa - 12 décembre - RESEAUX SOCIAUX/DSC_1.jpg").is_file());
        assert!(!arch.join(month).join("Awa - 13 décembre").exists(), "pas celles d'une autre séance");
        sheet.exports = base.join("ancien/PHOTOS RETOUCHEES/Awa").to_string_lossy().into_owned();
        save(&p, &sheet).unwrap();
        put("Awa - 12 décembre");
        let r = archive(None, &p, &arch).unwrap();
        assert!(r.failed.is_empty() && arch.join(month).join("Awa - 12 décembre/DSC_1.jpg").is_file());
        assert_eq!(export_dir(Path::new(&r.dest)), arch.join(month).join("Awa - 12 décembre"));
        let _ = fs::remove_dir_all(&base);
    }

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
        auto_projects(&t, &mut out, &mut Vec::new());
        out.sort();
        assert_eq!(out.len(), 2);
        let p = load(&t.join("CLIENT").join("Awa")).unwrap();
        assert_eq!(p.category, "client");
        assert_eq!(p.status, "tri");
        assert_eq!(load(&t.join("WEDDING").join("Kouame & Ama")).unwrap().category, "mariage");
        let _ = fs::remove_dir_all(&t);
    }

    /// Arborescence réelle du disque d'archive du photographe (noms exacts, fautes comprises).
    fn kobayashi_tree(base: &Path) -> PathBuf {
        let k = base.join("MR KOBAYASHY 2026");
        let old = SystemTime::now() - std::time::Duration::from_secs(120 * 86_400);
        let file = |rel: &str, old_file: bool| {
            let f = k.join(if cfg!(windows) { rel.replace(" /", "/") } else { rel.into() });
            fs::create_dir_all(f.parent().unwrap()).unwrap();
            fs::write(&f, b"x").unwrap();
            if old_file {
                fs::File::options().write(true).open(&f).unwrap().set_modified(old).unwrap();
            }
        };
        for (rel, o) in [
            ("CLIENT/aout/dalia/DSC_0001.NEF", true),
            ("CLIENT/aout/dalia/DSC_0002.ARW", true),
            ("CLIENT/aout/anta/DSC_0003.NEF", true),
            ("CLIENT/aout/SELECTIONS MARIAGE/AXELLE SANOGO/x.jpg", true),
            ("CLIENT/JUIELLET/kofi/DSC_0004.NEF", true),
            ("CLIENT/anv juillet/ama/DSC_0005.NEF", true),
            ("CLIENT/anv juillet/bintou/DSC_0006.NEF", true),
            ("CLIENT/SEPTEMBRE/ext/x.jpg", true),
            ("CLIENT/OCTOBRE/awa/DSC_0007.NEF", true),
            ("CLIENT/Novembre/Darling/DSC_0008.NEF", false),
            ("CLIENT/Novembre/Darling - Sélection 1 RAW/DSC_0008.NEF", false),
            ("CLIENT/Novembre/KENNEDY`S  EXPORT/x.jpg", false),
            ("CLIENT/Novembre/darling1/x.jpg", false),
            ("CLIENT/decembre/anya/DSC_0009.ARW", false),
            ("CLIENT/decembre/anya/CaptureOne/Cache/Proxies/DSC_0009.ARW.cop", false),
            ("CLIENT/decembre/anya/CaptureOne/Settings153/DSC_0009.ARW.cos", false),
            ("CLIENT/decembre/anya/Sélection/x.jpg", false),
            ("CLIENT/decembre/anya/ARETOUCHER3444/x.jpg", false),
            ("CLIENT/decembre/anya/Ori_Evoto/x.jpg", false),
            ("CLIENT/decembre/anya/photos sélectionnées numéro 2/x.jpg", false),
            ("CLIENT/decembre/JAMANAH/DSC_0010.NEF", false),
            ("CLIENT/decembre/SELECTIONS DUCHESSE/x.jpg", false),
            ("CLIENT/decembre/SELECTION/x.jpg", false),
            ("WEDDING/DECEMBRE/LAPKA /CIVIL/photo/DSC_0011.NEF", false),
            ("WEDDING/DECEMBRE/LAPKA /CIVIL/video/C0001.MOV", false),
            ("WEDDING/DECEMBRE/LAPKA /DOT/100SIXTN/DSCF0001.RAF", false),
            ("WEDDING/DECEMBRE/LAPKA /DOT/101SIXTN/DSCF0002.RAF", false),
            ("WEDDING/DECEMBRE/LAPKA /DOT/RAF/DSCF0003.RAF", false),
            ("WEDDING/DECEMBRE/ASSANDI MARIAGE SHOOT/CaptureOne/Capture/DSC_0012.NEF", false),
            ("PROJÀET PERSO/2025/FEFRIER/Ivorianne/DSC_0013.NEF", true),
            ("PROJÀET PERSO/2026/NOVEMBRE/Ivorianne/DSC_0014.NEF", false),
            ("PROJÀET PERSO/2026/NOVEMBRE/Ivorianne/Ori_Evoto3/x.jpg", false),
            ("PROJÀET PERSO/2026/AVRIL/VIVIANNE/DSC_0015.NEF", true),
            ("PROJÀET PERSO/2026/JUILLET/ELVIS MODEL /DSC_0016.NEF", true),
            ("PROJÀET PERSO/2026/JUILLET/16:07:2026/Awa/DSC_0017.NEF", true),
            ("PROJÀET PERSO/2026/JUILLET/16:07:2026/Binta/DSC_0018.NEF", true),
            ("PROJÀET PERSO/2026/SEMPTEMBRE/Mars/DSC_0019.NEF", true),
            ("PROJÀET PERSO/2026/Mars/zoe/DSC_0020.NEF", true),
            ("PROJÀET PERSO/2026/MAI/CaptureOne/Capture/DSC_0021.NEF", true),
            ("PROJÀET PERSO/2026/MAI/CaptureOne/CaptureOne.cosessiondb", true),
            ("PROJÀET PERSO/CaptureOne/CaptureOne.cosessiondb", true),
            ("PROJÀET PERSO/CaptureOne/DSC_0022.NEF", true),
            ("SEDJRAU/MACRO/16:07:2026/02054345/CaptureOne/DSC_0023.NEF", true),
            ("SEDJRAU/pitchou/CaptureOne/DSC_0024.NEF", true),
            ("VIDEO/MODELS/CaptureOne/C0002.MOV", true),
            ("VIDEO/NIFFA/C0003.MOV", true),
            ("PHOTO RETOUCHE /aout/dalia/x.jpg", true),
            ("LIVRAISON CLIENTS/KENNEDYS/PHOTOS /BRUT/x.jpg", true),
        ] {
            file(rel, o);
        }
        fs::write(k.join("NOTES.md"), b"#").unwrap();
        // Fiches posées par l'ancienne version sur des dossiers de rangement.
        let wrong = |rel: &str, p: Project| save(&k.join(rel), &p).unwrap();
        let base_p = |name: &str, cat: &str| Project { id: format!("w-{name}"), name: name.into(), category: cat.into(), status: "tri".into(), ..Default::default() };
        wrong("WEDDING", Project { shoot_date: "2026-12-12".into(), deadline_days: Some(14), ..base_p("WEDDING", "mariage") });
        wrong("WEDDING/DECEMBRE", base_p("DECEMBRE", "mariage"));
        wrong("PROJÀET PERSO/2025", base_p("2025", "perso"));
        wrong("PROJÀET PERSO/2026", base_p("2026", "perso"));
        wrong("PROJÀET PERSO/CaptureOne", base_p("CaptureOne", "perso"));
        wrong("CLIENT/aout", Project { deadline_days: Some(7), status: "livre".into(), delivered_at: Some(1), ..base_p("aout", "client") });
        for m in ["JUIELLET", "anv juillet", "SEPTEMBRE", "OCTOBRE", "Novembre"] {
            wrong(&format!("CLIENT/{m}"), base_p(m, "client"));
        }
        // Celle-ci a une galerie en ligne : gardée, signalée.
        let mut g = crate::online::Gallery { id: "g1".into(), ..Default::default() };
        g.files.insert("x.jpg".into(), "anya/Sélection/x.jpg".into());
        wrong("CLIENT/decembre", Project { gallery: Some(g), ..base_p("decembre", "client") });
        // Les bonnes.
        wrong("WEDDING/DECEMBRE/LAPKA ", base_p("LAPKA", "mariage"));
        wrong("WEDDING/DECEMBRE/ASSANDI MARIAGE SHOOT", base_p("ASSANDI MARIAGE SHOOT", "mariage"));
        k
    }

    fn rels(k: &Path, v: &[PathBuf]) -> Vec<String> {
        let mut r: Vec<String> = v.iter().map(|p| p.strip_prefix(k).unwrap().to_string_lossy().into_owned()).collect();
        r.sort();
        r
    }

    #[test]
    fn archive_drive_only_shoots_become_projects() {
        let _ = REGISTRY.set(std::env::temp_dir().join(format!("s8-reg-{}.json", now())));
        let base = std::env::temp_dir().join(format!("s8-koba-{}", now()));
        let k = kobayashi_tree(&base);
        let mut out = Vec::new();
        let mut flagged = Vec::new();
        auto_projects(&base, &mut out, &mut flagged);
        let mut want: Vec<String> = [
            "CLIENT/JUIELLET/kofi", "CLIENT/Novembre/Darling", "CLIENT/Novembre/Darling - Sélection 1 RAW",
            "CLIENT/Novembre/KENNEDY`S  EXPORT", "CLIENT/Novembre/darling1", "CLIENT/OCTOBRE/awa",
            "CLIENT/anv juillet/ama", "CLIENT/anv juillet/bintou", "CLIENT/aout/SELECTIONS MARIAGE", "CLIENT/aout/anta",
            "CLIENT/aout/dalia", "CLIENT/decembre/JAMANAH", "CLIENT/decembre/SELECTIONS DUCHESSE", "CLIENT/decembre/anya",
            "PROJÀET PERSO/2025/FEFRIER/Ivorianne", "PROJÀET PERSO/2026/AVRIL/VIVIANNE", "PROJÀET PERSO/2026/JUILLET/16:07:2026/Awa",
            "PROJÀET PERSO/2026/JUILLET/16:07:2026/Binta", "PROJÀET PERSO/2026/JUILLET/ELVIS MODEL ", "PROJÀET PERSO/2026/Mars/zoe",
            "PROJÀET PERSO/2026/NOVEMBRE/Ivorianne", "PROJÀET PERSO/2026/SEMPTEMBRE/Mars", "WEDDING/DECEMBRE/ASSANDI MARIAGE SHOOT",
            "WEDDING/DECEMBRE/LAPKA ",
        ].iter().map(|s| s.to_string()).collect();
        want.sort();
        assert_eq!(rels(&k, &out), want);
        // Les fiches des dossiers de rangement sont mises de côté, jamais supprimées.
        for rel in ["WEDDING", "WEDDING/DECEMBRE", "PROJÀET PERSO/2025", "PROJÀET PERSO/2026", "PROJÀET PERSO/CaptureOne", "CLIENT/aout", "CLIENT/JUIELLET", "CLIENT/anv juillet", "CLIENT/SEPTEMBRE", "CLIENT/OCTOBRE", "CLIENT/Novembre"] {
            assert!(!k.join(rel).join(FILE).exists(), "{rel}");
            assert!(k.join(rel).join(".planche.json.ancien").exists(), "{rel}");
        }
        // Jamais de fiche sur un dossier de travail ni ailleurs.
        for rel in ["CLIENT/SEPTEMBRE/ext", "CLIENT/decembre/SELECTION", "PROJÀET PERSO/2026/MAI", "PROJÀET PERSO/2026/MAI/CaptureOne", "CLIENT/decembre/anya/CaptureOne", "SEDJRAU/pitchou", "VIDEO/NIFFA", "PHOTO RETOUCHE /aout/dalia", "LIVRAISON CLIENTS/KENNEDYS", "PROJÀET PERSO/2026/JUILLET/16:07:2026", "WEDDING/DECEMBRE/LAPKA /DOT"] {
            assert!(!k.join(rel).join(FILE).exists(), "{rel}");
        }
        // Galerie en ligne : gardée et signalée, avec les séances proposées.
        assert_eq!(flagged.len(), 1);
        assert_eq!(flagged[0].0, k.join("CLIENT/decembre"));
        assert!(flagged[0].1.shoots.iter().any(|s| s.ends_with("anya")));
        assert!(k.join("CLIENT/decembre").join(FILE).exists());
        // Le résumé pour l'interface.
        let sum = take_repairs();
        let mine: Vec<&String> = sum.retired.iter().filter(|x| x.starts_with(&*k.to_string_lossy())).collect();
        assert_eq!(mine.len(), 11, "{mine:?}");
        assert!(sum.flagged.iter().any(|x| x.ends_with("CLIENT/decembre")));
        // Ancien shooting : livré, sans délai. Récent : délai client. Perso : sans délai.
        let dalia = load(&k.join("CLIENT/aout/dalia")).unwrap();
        assert_eq!((dalia.name.as_str(), dalia.category.as_str(), dalia.status.as_str(), dalia.deadline_days), ("dalia", "client", "livre", None));
        let anya = load(&k.join("CLIENT/decembre/anya")).unwrap();
        assert_eq!((anya.status.as_str(), anya.deadline_days), ("tri", Some(7)));
        let ivo = load(&k.join("PROJÀET PERSO/2026/NOVEMBRE/Ivorianne")).unwrap();
        assert_eq!((ivo.category.as_str(), ivo.deadline_days), ("perso", None));
        assert_eq!(load(&k.join("PROJÀET PERSO/2026/JUILLET/ELVIS MODEL ")).unwrap().name, "ELVIS MODEL");
        assert_eq!(load(&k.join("WEDDING/DECEMBRE/LAPKA ")).unwrap().id, "w-LAPKA");
        // Une photo de anya appartient à anya, pas au mois signalé.
        assert_eq!(find_root(&k.join("CLIENT/decembre/anya/Sélection")), Some(k.join("CLIENT/decembre/anya")));

        // Deuxième passage : rien de plus.
        let mut out2 = Vec::new();
        let mut flagged2 = Vec::new();
        auto_projects(&base, &mut out2, &mut flagged2);
        assert_eq!(rels(&k, &out2), want);
        assert_eq!(flagged2.len(), 1);
        assert!(!k.join("CLIENT/aout/.planche.json.ancien2").exists());
        assert!(take_repairs().retired.iter().all(|x| !x.starts_with(&*k.to_string_lossy())));

        // Suivre à la main un dossier de rangement ou de travail : refusé, avec les séances.
        let e = track(&k.join("CLIENT/aout"), "client", "photo", None).unwrap_err();
        assert!(e.contains("choisissez-en une") && e.contains("dalia"), "{e}");
        let e = track(&k.join("PROJÀET PERSO/2026"), "perso", "photo", None).unwrap_err();
        assert!(e.contains("range plusieurs séances"), "{e}");
        let e = track(&k.join("CLIENT/decembre/anya/CaptureOne"), "client", "photo", None).unwrap_err();
        assert!(e.contains("dossier de travail") && e.contains("anya"), "{e}");
        let e = track(&k.join("PROJÀET PERSO/2026/MAI/CaptureOne"), "perso", "photo", None).unwrap_err();
        assert!(e.contains("dossier de travail"), "{e}");
        assert!(track(&k.join("WEDDING"), "mariage", "photo", None).is_err());
        assert!(!k.join("WEDDING").join(FILE).exists());

        // « Corriger » : la galerie passe à la séance anya, la fiche du mois est mise de côté.
        assert!(fix_misplaced(&k.join("CLIENT/decembre"), None).unwrap_err().contains("galerie"));
        fix_misplaced(&k.join("CLIENT/decembre"), Some(&k.join("CLIENT/decembre/anya"))).unwrap();
        let anya = load(&k.join("CLIENT/decembre/anya")).unwrap();
        let g = anya.gallery.unwrap();
        assert_eq!((g.id.as_str(), g.files["x.jpg"].as_str()), ("g1", "Sélection/x.jpg"));
        assert!(!k.join("CLIENT/decembre").join(FILE).exists() && k.join("CLIENT/decembre/.planche.json.ancien").exists());
        let mut flagged3 = Vec::new();
        auto_projects(&base, &mut Vec::new(), &mut flagged3);
        assert!(flagged3.is_empty());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn app_layout_weeks_are_not_projects() {
        // PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 3…/projet : seul le projet compte.
        let base = std::env::temp_dir().join(format!("s8-layout-{}", now()));
        let shoot = base.join("PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 3 - 15 au 21 déc/Shooting - Awa");
        fs::create_dir_all(shoot.join("01_RAW")).unwrap();
        fs::write(shoot.join("01_RAW/DSC_0001.NEF"), b"x").unwrap();
        let mut out = Vec::new();
        auto_projects(&base, &mut out, &mut Vec::new());
        assert_eq!(out, vec![shoot.clone()]);
        assert!(!base.join("PHOTOS/CLIENTS/2026").join(FILE).exists());
        assert!(!shoot.join("01_RAW").join(FILE).exists());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn app_named_shoots_and_month_names_stay_projects() {
        let base = std::env::temp_dir().join(format!("s8-names-{}", now()));
        let week = base.join("PHOTOS/MARIAGES/2026/12 - Décembre/Semaine 3 - 15 au 21 déc");
        let names = ["Mariage", "Shooting perso", "Shooting", "Événement", "Client 2", "Mariage 1", "Mariage du 12-12-2026"];
        for n in names {
            fs::create_dir_all(week.join(n).join("01_RAW")).unwrap();
            fs::write(week.join(n).join("01_RAW/DSC_0001.NEF"), b"x").unwrap();
            save(&week.join(n), &Project { name: n.into(), category: "mariage".into(), status: "tri".into(), ..Default::default() }).unwrap();
        }
        // « Juin » rangé dans AVRIL, photos seulement dans CaptureOne / Sélection.
        let juin = base.join("PROJET PERSO/2026/AVRIL/Juin");
        fs::create_dir_all(juin.join("CaptureOne/Capture")).unwrap();
        fs::write(juin.join("CaptureOne/Capture/a.NEF"), b"x").unwrap();
        fs::create_dir_all(juin.join("Sélection")).unwrap();
        fs::write(juin.join("Sélection/a.jpg"), b"x").unwrap();
        // « Avril » rangé directement dans la catégorie, photos dedans.
        let avril = base.join("PROJET PERSO/Avril");
        fs::create_dir_all(avril.join("Sélection")).unwrap();
        fs::write(avril.join("a.NEF"), b"x").unwrap();
        // Mois marqué livré : ses séances restent livrées.
        let nov = base.join("CLIENT/Novembre");
        for c in ["Darling", "Kofi"] {
            fs::create_dir_all(nov.join(c)).unwrap();
            fs::write(nov.join(c).join("a.ARW"), b"x").unwrap();
        }
        save(&nov, &Project { name: "Novembre".into(), category: "client".into(), status: "livre".into(), delivered_at: Some(1234), ..Default::default() }).unwrap();
        // Mois avec seulement des « ._ » orphelins : un rangement.
        let dec = base.join("CLIENT/decembre");
        fs::create_dir_all(dec.join("SELECTION")).unwrap();
        fs::write(dec.join("._DSC_1.NEF"), b"x").unwrap();
        fs::write(dec.join("SELECTION/a.jpg"), b"x").unwrap();

        let mut out = Vec::new();
        auto_projects(&base, &mut out, &mut Vec::new());
        for n in names {
            assert!(out.contains(&week.join(n)), "{n}");
            assert!(week.join(n).join(FILE).exists(), "{n}");
            assert_eq!(find_root(&week.join(n).join("01_RAW")), Some(week.join(n)), "{n}");
            assert!(matches!(shoots::role(&week.join(n)), shoots::Role::Shoot), "{n}");
        }
        assert!(out.contains(&juin), "Juin");
        assert!(matches!(shoots::role(&juin), shoots::Role::Shoot));
        assert!(out.contains(&avril));
        assert_eq!(find_root(&avril.join("Sélection")), Some(avril.clone()));
        for c in ["Darling", "Kofi"] {
            let p = load(&nov.join(c)).unwrap();
            assert_eq!((p.status.as_str(), p.deadline_days, p.delivered_at), ("livre", None, Some(1234)), "{c}");
        }
        assert!(!nov.join(FILE).exists());
        assert!(!out.contains(&dec) && !dec.join(FILE).exists());
        assert_eq!(shoots::direct_media(&dec), 0);
        let _ = fs::remove_dir_all(&base);
    }

    /// Un disque vide, et de quoi importer « Stella » dessus.
    fn disk(base: &Path, name: &str, role: &str) -> PathBuf {
        let d = base.join(name);
        fs::create_dir_all(&d).unwrap();
        drives::register(&d, name, role).unwrap();
        d
    }
    fn base(tag: &str) -> PathBuf {
        let b = std::env::temp_dir().join(format!("s8-projets-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&b);
        fs::create_dir_all(&b).unwrap();
        b
    }
    fn put(p: PathBuf, data: &str) {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, data).unwrap();
    }
    fn shoot(base: &Path, drive: &Path, category: &str, name: &str, date: &str, data: &str) -> Result<PathBuf, String> {
        let f = base.join(format!("carte-{data}/DSC_1.NEF"));
        put(f.clone(), data);
        let req = ImportReq {
            files: vec![f.to_string_lossy().into_owned()], drive: drive.to_string_lossy().into_owned(), category: category.into(), name: name.into(), client: String::new(),
            date: date.into(), deadline_days: None, rename: None, notes: String::new(), deliver_count: None, assignee: String::new(), video_name: None, photo_dest: None, video_dest: None, studio_layout: false, known: Vec::new(), groups: Vec::new(),
        };
        let r = import(None, req.clone());
        if r.is_err() {
            assert_eq!(prepare(&req).unwrap_err(), r.as_ref().err().unwrap().clone(), "le shooting en connecté refuse pareil");
        }
        r.map(|r| PathBuf::from(r.photo_dir.unwrap()))
    }

    /// Deux « Stella » de deux baladeurs, archivées sur le même disque : aucune n'écrase l'autre.
    #[test]
    fn two_clients_of_the_same_name_stay_apart_on_the_archive() {
        let b = base("archive");
        let arch = disk(&b, "archive", "archive");
        let mut dirs = Vec::new();
        for (d, date) in [("un", "2026-03-07"), ("deux", "2026-12-12")] {
            let drive = disk(&b, d, "baladeur");
            let p = shoot(&b, &drive, "mariage", "Stella", date, d).unwrap();
            put(export_dir(&p).join("DSC_1.jpg"), &format!("retouche {d}"));
            dirs.push(p);
        }
        let places: Vec<PathBuf> = dirs.iter().map(|p| { let r = archive(None, p, &arch).unwrap(); assert!(r.failed.is_empty()); PathBuf::from(r.dest) }).collect();
        assert_eq!(places[0], arch.join("PHOTOS/MARIAGES/2026/Stella"));
        assert_eq!(places[1], arch.join("PHOTOS/MARIAGES/2026/Stella - 12 décembre"));
        for (i, d) in ["un", "deux"].iter().enumerate() {
            assert_eq!(fs::read_to_string(places[i].join("DSC_1.NEF")).unwrap(), *d);
            assert_eq!(load(&places[i]).unwrap().id, load(&dirs[i]).unwrap().id);
            assert_eq!(fs::read_to_string(export_dir(&places[i]).join("DSC_1.jpg")).unwrap(), format!("retouche {d}"));
        }
        // Une 2e fois : mêmes places, rien en double. Un réglage plus récent est mis à jour, une photo
        // différente n'est jamais remplacée.
        put(dirs[1].join("DSC_1.xmp"), "cinq étoiles");
        put(dirs[1].join("DSC_1.NEF"), "autre contenu");
        assert_eq!(PathBuf::from(archive(None, &dirs[1], &arch).unwrap().dest), places[1]);
        assert_eq!(fs::read_to_string(places[1].join("DSC_1.NEF")).unwrap(), "deux");
        assert_eq!(fs::read_to_string(places[1].join("DSC_1 (2).NEF")).unwrap(), "autre contenu");
        assert_eq!(fs::read_to_string(places[1].join("DSC_1.xmp")).unwrap(), "cinq étoiles");
        let _ = fs::remove_dir_all(&b);
    }

    /// Rangé par nom : même place sur l'archive, jamais mêlé au « Shooting 1 » d'une autre séance, avec ou
    /// sans fiche ; les retouches rangées dedans partent avec.
    #[test]
    fn archive_by_name_never_mixes_two_shootings() {
        let b = base("archive-noms");
        let named = |n: &str, role: &str| { let d = b.join(n); fs::create_dir_all(&d).unwrap(); drives::tests::register_named(&d, role); d };
        let (one, two, arch) = (named("un", "baladeur"), named("deux", "baladeur"), named("archive", "archive"));
        let first = shoot(&b, &one, "client", "Awa", "2026-03-07", "un").unwrap();
        assert_eq!(first, one.join("CLIENTS/Awa/PHOTOS/Shooting 1"));
        for (f, t) in [("JPEG/DSC_1.jpg", "jpeg"), ("TIF/DSC_1.tif", "tif")] {
            put(first.join(f), t);
        }
        let to = |p: &Path| { let r = archive(None, p, &arch).unwrap(); assert!(r.failed.is_empty(), "{:?}", r.failed); PathBuf::from(r.dest) };
        let at = arch.join("CLIENTS/Awa/PHOTOS");
        assert_eq!(to(&first), at.join("Shooting 1"));
        for f in ["RAW/DSC_1.NEF", "JPEG/DSC_1.jpg", "TIF/DSC_1.tif"] {
            assert!(at.join("Shooting 1").join(f).is_file(), "{f}");
        }
        assert_eq!(export_dir(&at.join("Shooting 1")), at.join("Shooting 1/JPEG"));

        // Une autre séance d'Awa, sur un autre baladeur, elle aussi « Shooting 1 ».
        let other = shoot(&b, &two, "client", "Awa", "2026-12-12", "deux !").unwrap();
        assert_eq!(other, two.join("CLIENTS/Awa/PHOTOS/Shooting 1"));
        assert_eq!((to(&other), to(&other), to(&first)), (at.join("Shooting 2"), at.join("Shooting 2"), at.join("Shooting 1")), "toujours la même place");
        assert_eq!(fs::read_to_string(at.join("Shooting 1/RAW/DSC_1.NEF")).unwrap(), "un");
        assert_eq!(fs::read_to_string(at.join("Shooting 2/RAW/DSC_1.NEF")).unwrap(), "deux !");

        // Un mariage : photos et vidéos, sous le même nom.
        let wedding = two.join("MARIAGES/Stella et Marc/VIDEOS/Tournage 1");
        put(wedding.join("RUSHES/C0001.MP4"), "film");
        assert_eq!(to(&wedding), arch.join("MARIAGES/Stella et Marc/VIDEOS/Tournage 1"));

        // Sans fiche : reconnue à ses photos.
        let bare = two.join("CLIENTS/Awa/PHOTOS/Shooting 2");
        put(bare.join("RAW/DSC_77.NEF"), "sans fiche");
        assert_eq!((to(&bare), to(&bare)), (at.join("Shooting 3"), at.join("Shooting 3")));
        assert!(!at.join("Shooting 2/RAW/DSC_77.NEF").exists() && at.join("Shooting 3/RAW/DSC_77.NEF").is_file());

        // Tout le dossier d'Awa d'un coup : mêmes places, et ce qui est posé à côté aussi.
        put(two.join("CLIENTS/Awa/contrat.pdf"), "papier");
        let before = shoots::subdirs(&at).len();
        assert_eq!(to(&two.join("CLIENTS/Awa")), arch.join("CLIENTS/Awa"));
        assert!(arch.join("CLIENTS/Awa/contrat.pdf").is_file());
        assert_eq!(shoots::subdirs(&at).len(), before);
        assert_eq!(fs::read_to_string(at.join("Shooting 1/RAW/DSC_1.NEF")).unwrap(), "un");
        let _ = fs::remove_dir_all(&b);
    }

    /// Une carte avec plusieurs personnes : chacune son dossier.
    #[test]
    fn each_person_of_a_card_gets_their_own_folder() {
        let b = base("carte-personnes");
        let drive = b.join("disque");
        fs::create_dir_all(&drive).unwrap();
        drives::tests::register_named(&drive, "baladeur");
        let card: Vec<String> = ["DSC_1.NEF", "DSC_2.NEF", "DSC_3.NEF", "C0001.MP4"].iter().map(|n| { let p = b.join("carte").join(n); put(p.clone(), n); p.to_string_lossy().into_owned() }).collect();
        let group = |f: &str, files: &[&String]| Group { folder: f.into(), rename: None, files: files.iter().map(|s| s.to_string()).collect() };
        let req = ImportReq {
            files: card.clone(), drive: drive.to_string_lossy().into_owned(), category: "perso".into(), name: "Séance de mars".into(), client: String::new(), date: "2026-03-07".into(),
            deadline_days: None, rename: None, notes: String::new(), deliver_count: None, assignee: String::new(), video_name: None, photo_dest: None, video_dest: None, studio_layout: false, known: Vec::new(),
            groups: vec![group("Awa", &[&card[0], &card[3]]), group("Lyne", &[&card[1]])],
        };
        let r = import(None, req).unwrap();
        assert_eq!((r.report.copied, r.report.failed.len(), r.dirs.len()), (4, 0, 4));
        let raws: Vec<PathBuf> = ["Awa", "Lyne", "Séance de mars"].map(|n| ["MODELES", n, "PHOTOS", "Shooting 1", "RAW"].iter().fold(drive.clone(), |p, x| p.join(x))).into();
        assert_eq!(r.raw_dirs.iter().map(PathBuf::from).collect::<Vec<_>>(), raws, "« Trier maintenant » ouvre les photos de tout le monde");
        for f in ["Awa/PHOTOS/Shooting 1/RAW/DSC_1.NEF", "Awa/VIDEOS/Tournage 1/RUSHES/C0001.MP4", "Lyne/PHOTOS/Shooting 1/RAW/DSC_2.NEF", "Séance de mars/PHOTOS/Shooting 1/RAW/DSC_3.NEF"] {
            assert!(drive.join("MODELES").join(f).is_file(), "{f}");
        }
        let _ = fs::remove_dir_all(&b);
    }

    /// Projet renommé, redaté, changé de disque, ou disque enregistré après coup : on retrouve ses
    /// retouches, et l'archive les emporte.
    #[test]
    fn retouches_stay_linked_to_their_project() {
        let b = base("lien");
        let (un, deux, arch) = (disk(&b, "un", "baladeur"), disk(&b, "deux", "baladeur"), disk(&b, "archive", "archive"));
        let p = shoot(&b, &un, "client", "Awa", "2026-12-12", "raw").unwrap();
        let e = export_dir(&p);
        assert_eq!(e, un.join("PHOTOS RETOUCHEES/2026/Décembre/Awa - 12 décembre"));
        put(e.join("DSC_1.jpg"), "fini");
        let p = PathBuf::from(crate::fsops::rename(p.to_str().unwrap(), "Awa Koné - 12 décembre").unwrap());
        assert_eq!(export_dir(&p), e, "renommé");
        let patch = serde_json::json!({ "shootDate": "2026-11-05", "notes": "n" });
        update(&p, patch.as_object().unwrap().clone()).unwrap();
        assert_eq!((export_dir(&p), load(&p).unwrap().shoot_date.as_str()), (e.clone(), "2026-11-05"), "redaté");
        // Autre disque : la fiche se souvient d'où sont les retouches (ici, déplacement simulé).
        let list = exports_under(&p);
        let q = deux.join("PHOTOS/Awa Koné");
        fs::create_dir_all(q.parent().unwrap()).unwrap();
        fs::rename(&p, &q).unwrap();
        keep_exports(&q, &list);
        assert_eq!(export_dir(&q), e, "autre disque");
        let r = archive(None, &q, &arch).unwrap();
        assert!(r.failed.is_empty());
        assert_eq!(fs::read_to_string(export_dir(Path::new(&r.dest)).join("DSC_1.jpg")).unwrap(), "fini");
        // Le disque des retouches n'est pas là : l'archive ne dit pas que tout va bien.
        fs::rename(&un, b.join("débranché")).unwrap();
        assert!(archive(None, &q, &arch).err().unwrap().contains("autre disque"));
        // Retouches posées à côté du projet, avant l'enregistrement du disque.
        let x = b.join("trois");
        put(x.join("CLIENT/Yao/DSC_1.NEF"), "raw");
        save(&x.join("CLIENT/Yao"), &Project { id: "y".into(), shoot_date: "2026-12-12".into(), ..Default::default() }).unwrap();
        let e = export_dir(&x.join("CLIENT/Yao"));
        put(e.join("DSC_1.jpg"), "fini");
        drives::register(&x, "Trois", "baladeur").unwrap();
        assert_eq!(export_dir(&x.join("CLIENT/Yao")), e);
        let _ = fs::remove_dir_all(&b);
    }

    #[test]
    fn same_name_same_day_in_two_categories_do_not_share_retouches() {
        let b = base("homonymes");
        let d = disk(&b, "un", "baladeur");
        let c = shoot(&b, &d, "client", "Awa", "2026-12-12", "c").unwrap();
        let p = shoot(&b, &d, "perso", "Awa", "2026-12-12", "p").unwrap();
        assert_eq!(export_dir(&c), d.join("PHOTOS RETOUCHEES/2026/Décembre/Awa - 12 décembre"));
        assert_eq!(export_dir(&p), d.join("PHOTOS RETOUCHEES/2026/Décembre/Awa - 12 décembre (2)"));
        // Même projet complété par une 2e carte : rien ne change.
        assert_eq!(shoot(&b, &d, "perso", "Awa", "2026-12-12", "p2").unwrap(), p);
        assert!(export_dir(&p).ends_with("Awa - 12 décembre (2)"));
        let _ = fs::remove_dir_all(&b);
    }

    #[test]
    fn two_weddings_of_the_same_name_are_not_mixed() {
        let b = base("deux-stella");
        let d = disk(&b, "un", "baladeur");
        let s = shoot(&b, &d, "mariage", "Stella", "2026-03-07", "a").unwrap();
        // L'église le lendemain, la dot un mois plus tard : le même mariage.
        assert_eq!(shoot(&b, &d, "mariage", "Stella", "2026-03-08", "b").unwrap(), s);
        assert_eq!(shoot(&b, &d, "mariage", "Stella", "2026-04-11", "c").unwrap(), s);
        let n = fs::read_dir(&s).unwrap().count();
        let e = shoot(&b, &d, "mariage", "Stella", "2026-12-12", "d").unwrap_err();
        assert!(e.contains("7 mars 2026") || e.contains("07 mars 2026"), "{e}");
        assert_eq!(fs::read_dir(&s).unwrap().count(), n, "un refus ne copie rien");
        let _ = fs::remove_dir_all(&b);
    }
}

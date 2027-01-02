//! Examen RAPIDE d'un disque au branchement, sans Claude : quelques secondes au plus, pour
//! savoir s'il vaut la peine de proposer « Ranger tout le disque avec Claude ».
//!
//! Règle de rangement attendue :
//!   <CATÉGORIE>/<Nom>/PHOTOS/Shooting N/… et <CATÉGORIE>/<Nom>/VIDEOS/Tournage N/… (rangé par nom)
//! ou, avant la version 5 des fiches :
//!   PHOTOS/<CATÉGORIE>/<année>/<Mois>/<projet>/…   (les photos, jamais de vidéos)
//!   VIDEOS/<CATÉGORIE>/<année>/<Mois>/<projet>/…   (les vidéos, jamais de photos)
//!   MARIAGES et EVENEMENTS : /<année>/<client>/…, sans mois (un ancien mois reste accepté)
//!   PHOTOS RETOUCHEES/… et VIDEOS EXPORTEES/…      (retouches et exports, à part : à leur place)
//! On compte ce qui n'y est pas. Rien n'est écrit ni déplacé : on lit seulement les dossiers.
//! L'examen s'arrête proprement au bout de `LIMIT_TIME` ou de `LIMIT_ENTRIES` entrées lues
//! (`partial` vaut alors vrai : les chiffres sont des minimums).

use crate::drives;
use crate::scan;
use crate::shoots::{self, Kind};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

pub const LIMIT_TIME: Duration = Duration::from_secs(8);
pub const LIMIT_ENTRIES: usize = 250_000;

/// Paquets de logiciels (catalogues, bibliothèques) : jamais ouverts.
const PACKAGES: &[&str] = &["lrdata", "photoslibrary", "fcpbundle", "lrlibrary", "aplibrary", "imovielibrary", "app", "tvlibrary", "musiclibrary", "dvr", "cocatalog"];
const SKIP_DIRS: &[&str] = &["$RECYCLE.BIN", "System Volume Information", "RECYCLER", "Recycled", "lost+found", "Backups.backupdb", "msdownld.tmp", "node_modules"];

#[derive(Serialize, Default, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuickCheck {
    /// Photos (RAW, JPEG, TIFF…) trouvées.
    pub photos: usize,
    /// Vidéos trouvées.
    pub videos: usize,
    /// Photos hors de la règle (hors PHOTOS/<cat>/<année>/<Mois>/<projet>, ou rangées côté vidéos).
    pub misplaced_photos: usize,
    /// Vidéos hors de la règle (hors VIDEOS/…, ou rangées dans un dossier photo).
    pub misplaced_videos: usize,
    /// Vidéos rangées dans l'arborescence PHOTOS.
    pub videos_in_photos: usize,
    /// Photos rangées dans l'arborescence VIDEOS.
    pub photos_in_videos: usize,
    /// Photos et vidéos posées en vrac (racine du disque, PHOTOS, catégorie, année, mois, dossier de rangement).
    pub loose: usize,
    /// Dossiers de projet qui mélangent photos et vidéos.
    pub mixed_projects: usize,
    /// Dossiers de projet de l'ancien rangement (semaines, jours, « 12 - Décembre », 01_RAW…).
    pub old_format: usize,
    /// Examen coupé par la limite de temps ou d'entrées : les chiffres sont des minimums.
    pub partial: bool,
    /// Disque enregistré dans Studio 8 (fiche .planche/disque.json).
    pub registered: bool,
    /// "baladeur", "archive" ou "" (pas enregistré).
    pub role: String,
    /// Nom donné au disque dans Studio 8 ("" si pas enregistré).
    pub name: String,
}

impl QuickCheck {
    /// Quelque chose à ranger ? (même règle que `quickNeedsWork` dans src/diskorg.ts)
    #[cfg(test)]
    pub fn needs_work(&self) -> bool {
        self.misplaced_photos + self.misplaced_videos + self.mixed_projects + self.old_format > 0
    }
}

/// Minuscules, sans accents, NFC (« Décembre », « DECEMBRE » et « De\u{301}cembre » sont égaux).
fn fold(s: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    shoots::fold(&s.nfc().collect::<String>()).trim().to_string()
}

fn same(a: &str, b: &str) -> bool {
    fold(a) == fold(b)
}

fn ext_of(name: &str) -> String {
    Path::new(name).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default()
}

/// Dossier de travail de l'ancien rangement (« 01_RAW », « 01_RUSHES », « 03_A_RETOUCHER »).
fn old_work_dir(name: &str) -> bool {
    let f: String = fold(name).chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    matches!(f.as_str(), "01raw" | "01rushes" | "03aretoucher")
}

/// Place d'un fichier d'après les dossiers au-dessus de lui (`c` : composants relatifs à la racine).
#[derive(Debug, PartialEq, Eq)]
enum Place {
    /// Dans un projet à sa place : (côté vidéo ?, nombre de composants du dossier projet, ancien format ?).
    Project(bool, usize, bool),
    /// Posé dans un dossier de l'arborescence (PHOTOS, catégorie, année, mois).
    TreeLoose(bool),
    /// Dans l'arborescence mais sous un ancien rangement (semaine, jour, « 12 - Décembre ») :
    /// (côté vidéo ?, nombre de composants du dossier projet ou 0 si posé en vrac).
    Old(bool, usize),
    /// Retouches ou vidéos finales, dans leur dossier à part : rien à ranger.
    Exports,
    /// Ailleurs sur le disque.
    Outside,
}

fn place(l: &drives::Layout, c: &[String]) -> Place {
    if l.tree() == drives::Tree::Nom {
        if let Some((_, video)) = l.named_shoot(c.iter().map(String::as_str)) {
            return Place::Project(video, 4, false);
        }
        // « Awa/PHOTOS/Retouches - Shooting 1 » : gardées quand le shooting a été supprimé.
        if c.len() > 3 && drives::is_export_subdir(&c[3]) && l.categories.iter().any(|k| same(&k.folder, &c[0])) {
            return Place::Exports;
        }
        // PHOTOS/CLIENTS/2026/Décembre/… : l'ancien rangement, par mois.
        return match place_by_date(&l.before_names(), c) {
            Place::Project(video, n, _) => Place::Old(video, n),
            p => p,
        };
    }
    place_by_date(l, c)
}

fn place_by_date(l: &drives::Layout, c: &[String]) -> Place {
    let Some(top) = c.first() else { return Place::Outside };
    let video = if same(top, &l.videos) {
        true
    } else if same(top, &l.photos) {
        false
    } else if same(top, &l.photo_exports) || same(top, &l.video_exports) {
        return Place::Exports;
    } else {
        return Place::Outside;
    };
    if c.len() == 1 {
        return Place::TreeLoose(video);
    }
    let Some(cat) = l.categories.iter().cloned().chain(drives::Layout::default().categories).find(|x| same(&x.folder, &c[1])) else {
        return Place::Outside;
    };
    if c.len() == 2 {
        return Place::TreeLoose(video);
    }
    let year = |s: &str| s.len() == 4 && s.chars().all(|x| x.is_ascii_digit());
    if !year(&c[2]) {
        // PERSO/Awa/2026/Awa - 12 décembre : un dossier par modèle.
        if !l.by_name(&cat.key, &c[2]) {
            return Place::Outside;
        }
        // PERSO/Awa avec ses photos : déjà au nom du modèle, le rangement n'y touche pas.
        if !c.get(3).is_some_and(|s| year(s)) {
            return Place::Project(video, 3, false);
        }
        return match c.get(4) {
            None => Place::TreeLoose(video),
            Some(n) if shoots::project_date(n).is_some() => Place::Project(video, 5, l.raw_in_root && c.get(5).is_some_and(|s| old_work_dir(s))),
            Some(_) => Place::Outside,
        };
    }
    if c.len() == 3 {
        return Place::TreeLoose(video);
    }
    let new_month = (1..=12).any(|m| same(drives::MONTHS[(m - 1) as usize], &c[3]));
    let old_month = !new_month && (1..=12).any(|m| same(&drives::month_folder(m), &c[3]));
    if !new_month && !old_month {
        // MARIAGES/2026/Stella : un dossier par client, directement sous l'année.
        let day_like = matches!(shoots::classify(&c[3]), Kind::Week | Kind::Day | Kind::Date);
        return if l.by_client(&cat.key) && !day_like { Place::Project(video, 4, l.raw_in_root && c.get(4).is_some_and(|s| old_work_dir(s))) } else { Place::Outside };
    }
    // La disposition choisie pour CE disque n'est jamais « l'ancien rangement » : par semaine ou par
    // mois, « 12 - Décembre » et les semaines sont attendus ; photos dans 01_RAW si `raw_in_root` est faux.
    let tree = l.tree();
    let by_day = tree == drives::Tree::Jour;
    let raw_old = |s: Option<&String>| l.raw_in_root && s.is_some_and(|s| old_work_dir(s));
    if c.len() == 4 {
        return if new_month || !by_day { Place::TreeLoose(video) } else { Place::Old(video, 0) };
    }
    // Sous le mois : une semaine ou un jour (« 12 décembre ») est l'ancien rangement ; le projet est en dessous.
    let k = shoots::classify(&c[4]);
    if tree == drives::Tree::Semaine && k == Kind::Week {
        return if c.len() == 5 { Place::TreeLoose(video) } else { Place::Project(video, 6, raw_old(c.get(6))) };
    }
    let day_like = k == Kind::Week || k == Kind::Day || k == Kind::Date || shoots::day_of(&c[4]).is_some();
    if day_like {
        return Place::Old(video, if c.len() >= 6 { 6 } else { 0 });
    }
    // Un modèle encore rangé par mois.
    let model = shoots::project_date(&c[4]).is_some_and(|(n, ..)| l.by_name(&cat.key, &n));
    if (old_month || model) && by_day {
        return Place::Old(video, 5);
    }
    // PHOTOS/<cat>/<année>/<Mois>/<projet>/… : à sa place. 01_RAW dedans : ancien format (sauf si le
    // disque range ses photos dans 01_RAW).
    Place::Project(video, 5, raw_old(c.get(5)))
}

/// Clé du « projet » d'un fichier hors arborescence : son dossier, sans les dossiers de travail
/// (RAW, JPG, CaptureOne, 01_RAW…) ni les « PHOTOS » / « VIDEO » au bout.
fn outside_key(c: &[String]) -> Option<String> {
    let mut n = c.len();
    while n > 0 && matches!(shoots::classify(&c[n - 1]), Kind::Work | Kind::Generic) {
        n -= 1;
    }
    if n == 0 {
        return None;
    }
    // Un dossier de rangement (catégorie, année, mois, « PHOTOS ») n'est pas un projet.
    match shoots::classify(&c[n - 1]) {
        Kind::Category(_) | Kind::Year | Kind::Month | Kind::Week => None,
        _ => Some(c[..n].join("/")),
    }
}

#[derive(Default)]
struct Acc {
    photo: bool,
    video: bool,
}

/// Examine le disque. Ne fait que lire.
pub fn quick_check(root: &Path) -> Result<QuickCheck, String> {
    quick_check_with(root, LIMIT_TIME, LIMIT_ENTRIES)
}

pub fn quick_check_with(root: &Path, limit: Duration, max_entries: usize) -> Result<QuickCheck, String> {
    if !root.is_dir() {
        return Err(format!("Disque introuvable : {}", root.display()));
    }
    let cfg = drives::read_config(root);
    let layout = cfg.as_ref().map(|c| c.layout.clone()).unwrap_or_default();
    let mut out = QuickCheck {
        registered: cfg.is_some(),
        role: cfg.as_ref().map(|c| c.role.clone()).unwrap_or_default(),
        name: cfg.as_ref().map(|c| c.name.clone()).unwrap_or_default(),
        ..Default::default()
    };
    let t0 = Instant::now();
    let mut entries = 0usize;
    let mut projects: HashMap<String, Acc> = HashMap::new();
    let mut old: HashSet<String> = HashSet::new();
    // Pile : composants relatifs du dossier.
    let mut stack: Vec<Vec<String>> = vec![Vec::new()];
    'walk: while let Some(c) = stack.pop() {
        if t0.elapsed() >= limit || entries >= max_entries {
            out.partial = true;
            break;
        }
        let dir = c.iter().fold(root.to_path_buf(), |p, x| p.join(x));
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        let pl = place(&layout, &c);
        let mut subs = Vec::new();
        for e in rd.flatten() {
            entries += 1;
            if entries >= max_entries || (entries % 512 == 0 && t0.elapsed() >= limit) {
                out.partial = true;
                break 'walk;
            }
            let name = e.file_name().to_string_lossy().into_owned();
            if scan::is_hidden(&name) {
                continue;
            }
            let Ok(t) = e.file_type() else { continue };
            if t.is_symlink() {
                continue;
            }
            if t.is_dir() {
                // CaptureOne : cache et réglages de la session, pas des photos.
                if name.eq_ignore_ascii_case("CaptureOne")
                    || drives::off_limits_name(&name)
                    || SKIP_DIRS.iter().any(|s| s.eq_ignore_ascii_case(&name))
                    || PACKAGES.contains(&ext_of(&name).as_str())
                {
                    continue;
                }
                subs.push(name);
                continue;
            }
            let video = match scan::kind_of(&ext_of(&name)) {
                Some("video") => true,
                Some("raw") | Some("image") => false,
                _ => continue,
            };
            if video {
                out.videos += 1;
            } else {
                out.photos += 1;
            }
            let mut bad = false;
            match &pl {
                Place::Project(side, n, was_old) => {
                    let key = c[..*n].join("/");
                    if *was_old {
                        old.insert(key.clone());
                    }
                    let a = projects.entry(key).or_default();
                    if video { a.video = true } else { a.photo = true }
                    if *side != video {
                        bad = true;
                        if video { out.videos_in_photos += 1 } else { out.photos_in_videos += 1 }
                    }
                }
                Place::TreeLoose(side) => {
                    bad = true;
                    out.loose += 1;
                    if *side != video {
                        if video { out.videos_in_photos += 1 } else { out.photos_in_videos += 1 }
                    }
                }
                Place::Old(side, n) => {
                    bad = true;
                    if *n > 0 && c.len() >= *n {
                        let key = c[..*n].join("/");
                        old.insert(key.clone());
                        let a = projects.entry(key).or_default();
                        if video { a.video = true } else { a.photo = true }
                    } else {
                        out.loose += 1;
                    }
                    if *side != video {
                        if video { out.videos_in_photos += 1 } else { out.photos_in_videos += 1 }
                    }
                }
                Place::Exports => {}
                Place::Outside => {
                    bad = true;
                    match outside_key(&c) {
                        Some(key) => {
                            let a = projects.entry(key).or_default();
                            if video { a.video = true } else { a.photo = true }
                        }
                        None => out.loose += 1,
                    }
                }
            }
            if bad {
                if video { out.misplaced_videos += 1 } else { out.misplaced_photos += 1 }
            }
        }
        subs.sort();
        // Ordre de lecture stable (alphabétique) : pile -> on empile à l'envers.
        for s in subs.into_iter().rev() {
            let mut k = c.clone();
            k.push(s);
            stack.push(k);
        }
    }
    out.mixed_projects = projects.values().filter(|a| a.photo && a.video).count();
    out.old_format = old.len();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("planche-diskcheck-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn touch(root: &Path, rel: &str) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, b"x").unwrap();
    }

    #[test]
    fn tidy_disk_needs_nothing() {
        let r = tmp("tidy");
        touch(&r, "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/DSC_1.NEF");
        touch(&r, "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/DSC_2.JPG");
        touch(&r, "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/02_SELECTION/DSC_1.JPG");
        touch(&r, "VIDEOS/CLIENTS/2026/Décembre/Awa - 12 décembre/C0001.MP4");
        touch(&r, "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/CaptureOne/Cache/x.jpg");
        touch(&r, "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/notes.txt");
        // Mariage par client, retouches et vidéos finales à part (même une vidéo et une photo ensemble).
        touch(&r, "PHOTOS/MARIAGES/2026/Stella/DOT/DSC_1.NEF");
        touch(&r, "PHOTOS/MARIAGES/2026/Stella/02_SELECTION/DSC_1.NEF");
        touch(&r, "VIDEOS/EVENEMENTS/2026/Stella/C0001.MP4");
        touch(&r, "PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre/DSC_1.jpg");
        touch(&r, "PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre/diapo.mp4");
        touch(&r, "VIDEOS EXPORTEES/2026/Décembre/Stella - 12 décembre/film.mp4");
        let q = quick_check(&r).unwrap();
        assert_eq!((q.photos, q.videos), (6, 4));
        assert!(!q.needs_work() && q.loose == 0, "{q:?}");
        assert!(!q.partial && !q.registered);
        let _ = fs::remove_dir_all(&r);
    }

    #[test]
    fn counts_everything_out_of_place() {
        let r = tmp("messy");
        // Vrac à la racine.
        touch(&r, "IMG_1.JPG");
        touch(&r, "clip.mov");
        // Projet hors arborescence qui mélange photos et vidéos.
        touch(&r, "Mariage Kouamé/RAW/DSC_1.NEF");
        touch(&r, "Mariage Kouamé/DSC_2.NEF");
        touch(&r, "Mariage Kouamé/VIDEO/C0001.MP4");
        // Vidéo rangée dans un projet photo à sa place.
        touch(&r, "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/DSC_1.NEF");
        touch(&r, "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/C0002.MP4");
        // Photo côté vidéos.
        touch(&r, "VIDEOS/CLIENTS/2026/Décembre/Awa - 12 décembre/still.jpg");
        // Ancien rangement : semaine, « 12 - Décembre », jour, 01_RAW.
        touch(&r, "PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 3 - 15 au 21 déc/Koffi/a.NEF");
        touch(&r, "PHOTOS/CLIENTS/2026/12 - Décembre/Ama/a.NEF");
        touch(&r, "PHOTOS/CLIENTS/2026/Décembre/12 décembre/Yao/a.NEF");
        touch(&r, "PHOTOS/MARIAGES/2026/Mai/Mariage Kouamé & Ama - 16 mai/01_RAW/a.NEF");
        // Vrac dans un mois.
        touch(&r, "PHOTOS/CLIENTS/2026/Décembre/perdu.JPG");
        let q = quick_check(&r).unwrap();
        assert_eq!(q.photos, 10, "{q:?}");
        assert_eq!(q.videos, 3, "{q:?}");
        // Placées : Awa (NEF), Mariage 01_RAW (dans un projet à sa place).
        assert_eq!(q.misplaced_photos, 8, "{q:?}");
        assert_eq!(q.misplaced_videos, 3, "{q:?}");
        assert_eq!(q.videos_in_photos, 1);
        assert_eq!(q.photos_in_videos, 1);
        assert_eq!(q.loose, 3, "{q:?}"); // IMG_1, clip.mov, perdu.JPG
        // Mariage Kouamé (RAW + VIDEO) et Awa côté photos (NEF + MP4) ; Awa côté vidéos n'a qu'une photo.
        assert_eq!(q.mixed_projects, 2, "{q:?}");
        // Semaine/Koffi, 12 - Décembre/Ama, 12 décembre/Yao, Mariage…/01_RAW.
        assert_eq!(q.old_format, 4, "{q:?}");
        assert!(q.needs_work());
        let _ = fs::remove_dir_all(&r);
    }

    #[test]
    fn registered_drive_uses_its_folders() {
        let r = tmp("reg");
        let mut c = drives::DriveConfig { id: "x".into(), name: "MRKOBAYASHI".into(), role: "archive".into(), layout: drives::Layout::default(), created: 0, habits: Vec::new() };
        c.layout.photos = "PHOTO".into();
        drives::write_config(&r, &c).unwrap();
        touch(&r, "PHOTO/CLIENTS/2026/Juin/Awa - 05 juin/a.NEF");
        touch(&r, "PHOTOS/CLIENTS/2026/Juin/Awa - 05 juin/a.NEF");
        let q = quick_check(&r).unwrap();
        assert!(q.registered);
        assert_eq!((q.role.as_str(), q.name.as_str()), ("archive", "MRKOBAYASHI"));
        assert_eq!(q.misplaced_photos, 1, "{q:?}");
        let _ = fs::remove_dir_all(&r);
    }

    #[test]
    fn stops_cleanly_at_the_limit() {
        let r = tmp("limit");
        for i in 0..50 {
            touch(&r, &format!("vrac/{i}.JPG"));
        }
        let q = quick_check_with(&r, LIMIT_TIME, 10).unwrap();
        assert!(q.partial);
        assert!(q.photos < 50);
        let q = quick_check_with(&r, Duration::ZERO, LIMIT_ENTRIES).unwrap();
        assert!(q.partial);
        assert_eq!(q.photos, 0);
        let _ = fs::remove_dir_all(&r);
    }

    /// Rangé par nom : rien à faire ; l'ancien rangement par mois est signalé ; « pas concerné » ne compte pas.
    #[test]
    fn folders_by_name() {
        let d = tmp("noms");
        drives::tests::register_named(&d, "baladeur");
        for f in ["CLIENTS/Awa/PHOTOS/Shooting 1/RAW/DSC_1.NEF", "CLIENTS/Awa/VIDEOS/Tournage 1/RUSHES/C0001.MP4", "MARIAGES/Stella et Marc/PHOTOS/Shooting 1/RAW/DOT/DSC_2.NEF", "WEDDING - pas concerné/DSC_3.NEF"] {
            touch(&d, f);
        }
        assert!(!quick_check(&d).unwrap().needs_work(), "{:?}", quick_check(&d).unwrap());
        touch(&d, "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/DSC_4.NEF");
        assert!(quick_check(&d).unwrap().needs_work());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn place_rules() {
        let l = drives::Layout::default();
        let c = |s: &str| s.split('/').map(String::from).collect::<Vec<_>>();
        assert_eq!(place(&l, &c("PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre")), Place::Project(false, 5, false));
        assert_eq!(place(&l, &c("VIDEOS/MARIAGES/2026/DECEMBRE/Awa - 12 décembre/02_MONTAGE")), Place::Project(true, 5, false));
        assert_eq!(place(&l, &c("PHOTOS/CLIENTS/2026/Décembre")), Place::TreeLoose(false));
        assert_eq!(place(&l, &c("PHOTOS/CLIENTS/2026/12 - Décembre")), Place::Old(false, 0));
        assert_eq!(place(&l, &c("PHOTOS/CLIENTS/2026/Décembre/12 décembre/Awa")), Place::Old(false, 6));
        assert_eq!(place(&l, &c("PHOTOS/CLIENTS/2026/Décembre/Awa/01_RAW")), Place::Project(false, 5, true));
        assert_eq!(place(&l, &c("PHOTOS/MARIAGES/2026/Stella/DOT")), Place::Project(false, 4, false));
        assert_eq!(place(&l, &c("PHOTOS/MARIAGES/2026/Stella/01_RAW")), Place::Project(false, 4, true));
        assert_eq!(place(&l, &c("PHOTOS/MARIAGES/2026")), Place::TreeLoose(false));
        // Un client hors de son mois : à ranger. Un mariage dans un mois : accepté, comme avant.
        assert_eq!(place(&l, &c("PHOTOS/CLIENTS/2026/Stella")), Place::Outside);
        assert_eq!(place(&l, &c("PHOTOS/MARIAGES/2026/Mai/Ama - 16 mai")), Place::Project(false, 5, false));
        assert_eq!(place(&l, &c("PHOTOS RETOUCHEES/2026/Décembre/Awa - 12 décembre")), Place::Exports);
        assert_eq!(place(&l, &c("VIDEOS EXPORTEES")), Place::Exports);
        assert_eq!(place(&l, &c("Bureau/Awa")), Place::Outside);
        assert_eq!(place(&l, &c("PHOTOS/AUTRE/2026")), Place::Outside);
    }

    #[test]
    fn chosen_layout_is_not_old() {
        // Disque réglé « par semaine (ancien) », photos dans 01_RAW : sa propre organisation n'est pas à refaire.
        let r = tmp("weekly");
        let mut c = drives::DriveConfig { id: "w".into(), name: "ARCHIVE".into(), role: "archive".into(), layout: drives::Layout::default(), created: 0, habits: Vec::new() };
        c.layout.tree = "semaine".into();
        c.layout.version = drives::LAYOUT_VERSION;
        c.layout.raw_in_root = false;
        c.layout.photo_subdirs = ["01_RAW", "02_SELECTION", "04_LIVRAISON"].map(String::from).to_vec();
        drives::write_config(&r, &c).unwrap();
        touch(&r, "PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 3 - 15 au 21 déc/Koffi/01_RAW/a.NEF");
        touch(&r, "PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 3 - 15 au 21 déc/Koffi/02_SELECTION/a.JPG");
        touch(&r, "VIDEOS/CLIENTS/2026/12 - Décembre/Semaine 3 - 15 au 21 déc/Koffi/01_RUSHES/C0001.MP4");
        touch(&r, "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/01_RAW/a.NEF");
        let q = quick_check(&r).unwrap();
        assert_eq!((q.photos, q.videos), (3, 1));
        assert!(!q.needs_work(), "{q:?}");
        // Du vrac reste compté.
        touch(&r, "PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 3 - 15 au 21 déc/perdu.JPG");
        let q = quick_check(&r).unwrap();
        assert_eq!((q.loose, q.old_format), (1, 0), "{q:?}");
        let _ = fs::remove_dir_all(&r);
        // Par mois.
        let l = drives::Layout { tree: "mois".into(), ..drives::Layout::default() };
        let p = |s: &str| place(&l, &s.split('/').map(String::from).collect::<Vec<_>>());
        assert_eq!(p("PHOTOS/CLIENTS/2026/12 - Décembre/Awa"), Place::Project(false, 5, false));
        assert_eq!(p("PHOTOS/CLIENTS/2026/12 - Décembre"), Place::TreeLoose(false));
        assert_eq!(p("PHOTOS/CLIENTS/2026/12 - Décembre/Awa/01_RAW"), Place::Project(false, 5, true));
    }
}

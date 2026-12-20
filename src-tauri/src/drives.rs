//! Disques reconnus par Studio 8 Sélection. Chaque disque porte sa fiche dans
//! `.planche/disque.json` : n'importe quel ordinateur avec Studio 8 Sélection le reconnaît.

use crate::files::sanitize;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const MARKER_DIR: &str = ".planche";
pub const MARKER: &str = "disque.json";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub key: String,
    pub folder: String,
    pub prefix: String,
}

impl Layout {
    /// Type de projet du disque ; un type ajouté après l'enregistrement du disque (Événement)
    /// prend son dossier par défaut.
    pub fn category(&self, key: &str) -> Option<Category> {
        self.categories.iter().find(|c| c.key == key).cloned()
            .or_else(|| Layout::default().categories.into_iter().find(|c| c.key == key))
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Layout {
    pub photos: String,
    pub videos: String,
    pub categories: Vec<Category>,
    pub weekly: bool,
    pub placeholders: u32,
    pub photo_subdirs: Vec<String>,
    pub video_subdirs: Vec<String>,
}

impl Default for Layout {
    fn default() -> Self {
        let cat = |k: &str, f: &str, p: &str| Category { key: k.into(), folder: f.into(), prefix: p.into() };
        Layout {
            photos: "PHOTOS".into(),
            videos: "VIDEOS".into(),
            categories: vec![
                cat("perso", "PERSO", "Projet"),
                cat("client", "CLIENTS", "Client"),
                cat("mariage", "MARIAGES", "Mariage"),
                cat("evenement", "EVENEMENTS", "Evenement"),
            ],
            weekly: true,
            placeholders: 4,
            photo_subdirs: vec![
                "01_RAW".into(),
                "02_SELECTION".into(),
                "03_A_RETOUCHER".into(),
                "04_LIVRAISON".into(),
            ],
            video_subdirs: vec!["01_RUSHES".into(), "02_MONTAGE".into(), "03_EXPORT".into()],
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DriveConfig {
    pub id: String,
    pub name: String,
    /// "baladeur" (disque de travail qui se déplace) ou "archive" (disque fixe).
    pub role: String,
    #[serde(default)]
    pub layout: Layout,
    #[serde(default)]
    pub created: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Volume {
    pub name: String,
    pub path: String,
    pub config: Option<DriveConfig>,
    /// Carte mémoire d'appareil (dossier DCIM, ou PRIVATE pour les vidéos Sony/Canon).
    pub is_card: bool,
}

pub fn marker_path(root: &Path) -> PathBuf {
    root.join(MARKER_DIR).join(MARKER)
}

pub fn read_config(root: &Path) -> Option<DriveConfig> {
    serde_json::from_str(&fs::read_to_string(marker_path(root)).ok()?).ok()
}

pub fn write_config(root: &Path, c: &DriveConfig) -> Result<(), String> {
    let d = root.join(MARKER_DIR);
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("attrib")
            .arg("+h")
            .arg(&d)
            .creation_flags(0x0800_0000)
            .status();
    }
    let s = serde_json::to_string_pretty(c).map_err(|e| e.to_string())?;
    fs::write(marker_path(root), s).map_err(|e| e.to_string())
}

/// Racine du disque Studio 8 Sélection qui contient `path`.
pub fn drive_root_of(path: &Path) -> Option<PathBuf> {
    path.ancestors().find(|a| marker_path(a).exists()).map(Path::to_path_buf)
}

#[cfg(target_os = "windows")]
fn label(letter: char) -> String {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("cmd")
        // /U : sortie en UTF-16, pour que les noms accentués restent lisibles.
        .args(["/U", "/C", &format!("vol {letter}:")])
        .creation_flags(0x0800_0000)
        .output();
    if let Ok(o) = out {
        let wide: Vec<u16> = o.stdout.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        let s = String::from_utf16_lossy(&wide);
        if let Some(line) = s.lines().next() {
            // « Le volume dans le lecteur D s'appelle XXX » / « Volume in drive D is XXX »
            for sep in [" s'appelle ", " is "] {
                if let Some(i) = line.rfind(sep) {
                    let n = line[i + sep.len()..].trim();
                    if !n.is_empty() {
                        return n.to_string();
                    }
                }
            }
        }
    }
    format!("Disque {letter}:")
}

/// Disques montés (sans lire leurs fiches).
pub fn mounted() -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    #[cfg(target_os = "macos")]
    if let Ok(rd) = fs::read_dir("/Volumes") {
        for e in rd.flatten() {
            let p = e.path();
            // Le disque système apparaît comme un lien vers « / ».
            if fs::read_link(&p).map(|l| l == Path::new("/")).unwrap_or(false) {
                continue;
            }
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name == "Macintosh HD" || name == "Recovery" {
                continue;
            }
            out.push((name, p));
        }
    }
    #[cfg(target_os = "windows")]
    {
        use std::sync::{Mutex, OnceLock};
        static LABELS: OnceLock<Mutex<std::collections::HashMap<char, String>>> = OnceLock::new();
        let labels = LABELS.get_or_init(|| Mutex::new(Default::default()));
        for l in 'C'..='Z' {
            let p = PathBuf::from(format!("{l}:\\"));
            if fs::metadata(&p).is_ok() {
                let mut m = labels.lock().unwrap();
                let name = m.entry(l).or_insert_with(|| label(l)).clone();
                out.push((name, p));
            } else {
                labels.lock().unwrap().remove(&l);
            }
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let user = std::env::var("USER").unwrap_or_default();
        for base in [format!("/media/{user}"), format!("/run/media/{user}"), "/mnt".to_string()] {
            if let Ok(rd) = fs::read_dir(&base) {
                for e in rd.flatten() {
                    if e.path().is_dir() {
                        out.push((e.file_name().to_string_lossy().into_owned(), e.path()));
                    }
                }
            }
        }
    }
    out
}

pub fn volumes() -> Vec<Volume> {
    mounted()
        .into_iter()
        // Un installeur ouvert (.dmg) n'est pas un disque de travail.
        .filter(|(_, p)| !crate::projects::is_installer_volume(p))
        .map(|(name, p)| Volume {
            is_card: ["DCIM", "PRIVATE/M4ROOT", "AVCHD", "CLIP"].iter().any(|d| p.join(d).is_dir()),
            config: read_config(&p),
            name,
            path: p.to_string_lossy().into_owned(),
        })
        .collect()
}

pub fn register(root: &Path, name: &str, role: &str) -> Result<DriveConfig, String> {
    let now = crate::projects::now();
    let c = match read_config(root) {
        Some(mut c) => {
            c.name = name.into();
            c.role = role.into();
            c
        }
        None => DriveConfig {
            id: format!("{:016x}", xxhash_rust::xxh3::xxh3_64(format!("{}{now}", root.display()).as_bytes())),
            name: name.into(),
            role: role.into(),
            layout: Layout::default(),
            created: now,
        },
    };
    write_config(root, &c)?;
    Ok(c)
}

// ---------- arborescence par mois et par semaine ----------

pub const MONTHS: [&str; 12] = [
    "Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre",
    "Novembre", "Décembre",
];
const MONTHS_SHORT: [&str; 12] = [
    "janv", "févr", "mars", "avr", "mai", "juin", "juil", "août", "sept", "oct", "nov", "déc",
];

pub fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
        _ => 28,
    }
}

/// Semaines du mois : 1-7, 8-14, 15-21, 22-28, 29-fin.
pub fn weeks(y: i32, m: u32) -> Vec<(u32, u32, u32)> {
    let dim = days_in_month(y, m);
    (0..5)
        .filter_map(|i| {
            let a = i * 7 + 1;
            (a <= dim).then(|| (i + 1, a, if i == 4 { dim } else { (a + 6).min(dim) }))
        })
        .collect()
}

pub fn month_folder(m: u32) -> String {
    format!("{m:02} - {}", MONTHS[(m - 1) as usize])
}

pub fn week_folder(m: u32, n: u32, a: u32, b: u32) -> String {
    format!("Semaine {n} - {a:02} au {b:02} {}", MONTHS_SHORT[(m - 1) as usize])
}

pub fn week_of(d: u32) -> u32 {
    ((d.max(1) - 1) / 7).min(4) + 1
}

/// Dossier de la semaine qui contient la date (créé s'il manque, sans dossiers préparés).
pub fn week_dir(root: &Path, l: &Layout, video: bool, cat: &Category, y: i32, m: u32, d: u32) -> PathBuf {
    let n = week_of(d);
    let (_, a, b) = weeks(y, m)[(n - 1) as usize];
    let base = root
        .join(if video { &l.videos } else { &l.photos })
        .join(&cat.folder)
        .join(y.to_string())
        .join(month_folder(m));
    if l.weekly {
        base.join(week_folder(m, n, a, b))
    } else {
        base
    }
}

fn placeholder_name(cat: &Category, i: u32) -> String {
    format!("{} {i}", cat.prefix)
}

fn make_project_dirs(dir: &Path, subdirs: &[String]) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    for s in subdirs {
        fs::create_dir_all(dir.join(s))?;
    }
    Ok(())
}

/// Prépare les semaines à venir du mois (et la 1re semaine du mois suivant en fin de mois).
/// Une semaine déjà créée n'est jamais modifiée : vos dossiers renommés restent intacts.
pub fn ensure_tree(root: &Path, y: i32, m: u32, d: u32) -> Result<u32, String> {
    let c = read_config(root).ok_or("disque non enregistré")?;
    let l = &c.layout;
    let mut created = 0;
    let mut targets: Vec<(i32, u32, u32, u32, u32)> = weeks(y, m)
        .into_iter()
        .filter(|(_, _, b)| *b >= d)
        .map(|(n, a, b)| (y, m, n, a, b))
        .collect();
    if d + 7 > days_in_month(y, m) {
        let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
        let (n, a, b) = weeks(ny, nm)[0];
        targets.push((ny, nm, n, a, b));
    }
    for video in [false, true] {
        let subdirs = if video { &l.video_subdirs } else { &l.photo_subdirs };
        for cat in &l.categories {
            for &(ty, tm, n, a, b) in &targets {
                let month = root
                    .join(if video { &l.videos } else { &l.photos })
                    .join(&cat.folder)
                    .join(ty.to_string())
                    .join(month_folder(tm));
                if !l.weekly {
                    fs::create_dir_all(&month).map_err(|e| e.to_string())?;
                    continue;
                }
                let week = month.join(week_folder(tm, n, a, b));
                if week.exists() {
                    continue;
                }
                for i in 1..=l.placeholders {
                    make_project_dirs(&week.join(placeholder_name(cat, i)), subdirs).map_err(|e| e.to_string())?;
                }
                fs::create_dir_all(&week).map_err(|e| e.to_string())?;
                created += 1;
            }
        }
    }
    Ok(created)
}

fn is_junk(name: &str) -> bool {
    name == ".DS_Store" || name == "Thumbs.db" || name == "desktop.ini" || name.starts_with("._")
}

/// Le dossier contient-il un vrai fichier (même plus bas) ? En cas de doute (lecture impossible,
/// disque capricieux), on répond oui : un dossier illisible n'est jamais considéré comme vide.
fn has_files(dir: &Path) -> bool {
    let Ok(rd) = fs::read_dir(dir) else { return true };
    for e in rd {
        let Ok(e) = e else { return true };
        let Ok(t) = e.file_type() else { return true };
        let name = e.file_name().to_string_lossy().into_owned();
        if t.is_dir() {
            if has_files(&e.path()) {
                return true;
            }
        } else if !is_junk(&name) {
            return true;
        }
    }
    false
}

/// Dossiers inutilisés : sous PHOTOS / VIDEOS, à l'intérieur de chaque dossier de type (CLIENTS,
/// MARIAGES…), ceux qui ne contiennent aucun fichier, même plus bas. Les dossiers de base restent.
pub fn unused_dirs(root: &Path) -> Result<Vec<String>, String> {
    let c = read_config(root).ok_or("disque non enregistré")?;
    let mut out = Vec::new();
    let mut bases = vec![c.layout.photos.clone(), c.layout.videos.clone()];
    bases.dedup();
    for b in bases.iter().filter(|b| safe_rel(b)) {
        for cat in sub_dirs(&root.join(b)) {
            for d in sub_dirs(&cat) {
                collect_unused(&d, &mut out);
            }
        }
    }
    Ok(out.into_iter().map(|p| p.to_string_lossy().into_owned()).collect())
}

fn safe_rel(p: &str) -> bool {
    let p = Path::new(p.trim());
    !p.as_os_str().is_empty() && p.components().all(|c| matches!(c, std::path::Component::Normal(_)))
}

fn sub_dirs(dir: &Path) -> Vec<PathBuf> {
    let Ok(rd) = fs::read_dir(dir) else { return Vec::new() };
    let mut v: Vec<PathBuf> = rd.flatten().filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false)).map(|e| e.path()).collect();
    v.sort();
    v
}

fn collect_unused(dir: &Path, out: &mut Vec<PathBuf>) {
    if !has_files(dir) {
        out.push(dir.to_path_buf());
        return;
    }
    for s in sub_dirs(dir) {
        collect_unused(&s, out);
    }
}

/// Retire un dossier vide de bas en haut : seuls les petits fichiers système (.DS_Store…) sont
/// effacés, et `remove_dir` refuse tout dossier qui contiendrait encore quelque chose.
fn remove_empty(dir: &Path) -> std::io::Result<()> {
    for e in fs::read_dir(dir)? {
        let e = e?;
        let t = e.file_type()?;
        if t.is_dir() {
            remove_empty(&e.path())?;
        } else if is_junk(&e.file_name().to_string_lossy()) {
            fs::remove_file(e.path())?;
        } else {
            return Err(std::io::Error::other("fichier présent"));
        }
    }
    fs::remove_dir(dir)
}

/// Supprime les dossiers listés, seulement s'ils sont sur ce disque et toujours vides.
pub fn remove_unused(root: &Path, dirs: &[String]) -> Result<usize, String> {
    let mut n = 0;
    for d in dirs {
        let p = Path::new(d);
        let inside = p.strip_prefix(root).map(|r| r.components().count() >= 3 && r.components().all(|c| matches!(c, std::path::Component::Normal(_)))).unwrap_or(false);
        if !inside || !p.is_dir() || has_files(p) {
            continue;
        }
        if remove_empty(p).is_ok() {
            n += 1;
        }
    }
    Ok(n)
}

/// Dossier du projet dans la semaine : réutilise un dossier du même nom, sinon renomme
/// le premier dossier préparé encore vide (« Client 1 »…), sinon en crée un.
pub fn project_dir(week: &Path, cat: &Category, name: &str, subdirs: &[String]) -> Result<PathBuf, String> {
    let name = sanitize(name);
    if name.is_empty() {
        return Err("nom de projet vide".into());
    }
    fs::create_dir_all(week).map_err(|e| e.to_string())?;
    let target = week.join(&name);
    if !target.exists() {
        let mut free: Vec<(u32, PathBuf)> = fs::read_dir(week)
            .map_err(|e| e.to_string())?
            .flatten()
            .filter_map(|e| {
                let n = e.file_name().to_string_lossy().into_owned();
                let num: u32 = n.strip_prefix(&format!("{} ", cat.prefix))?.trim().parse().ok()?;
                (e.path().is_dir() && !has_files(&e.path())).then(|| (num, e.path()))
            })
            .collect();
        free.sort();
        if let Some((_, p)) = free.first() {
            fs::rename(p, &target).map_err(|e| e.to_string())?;
        }
    }
    make_project_dirs(&target, subdirs).map_err(|e| e.to_string())?;
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unused_dirs_are_only_empty_ones() {
        let root = std::env::temp_dir().join("planche_unused_test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        register(&root, "B", "baladeur").unwrap();
        ensure_tree(&root, 2026, 12, 20).unwrap();
        let keep = root.join("PHOTOS/CLIENTS/2026/Projet Awa/01_RAW");
        fs::create_dir_all(&keep).unwrap();
        fs::write(keep.join("DSC_1.NEF"), b"x").unwrap();
        fs::write(root.join("PHOTOS/CLIENTS/.DS_Store"), b"x").unwrap();
        let list = unused_dirs(&root).unwrap();
        assert!(!list.is_empty());
        assert!(list.iter().all(|d| !keep.starts_with(d)), "{list:?}");
        assert_eq!(remove_unused(&root, &list).unwrap(), list.len());
        assert!(keep.join("DSC_1.NEF").exists());
        assert!(unused_dirs(&root).unwrap().is_empty());
        assert!(root.join("PHOTOS/CLIENTS/2026/Projet Awa").exists());
        assert!(root.join("PHOTOS/MARIAGES").is_dir() && root.join("VIDEOS/PERSO").is_dir(), "les dossiers de base restent");
    }

    #[test]
    fn weekly_tree_and_placeholders() {
        let root = std::env::temp_dir().join("planche_drive_test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        register(&root, "Baladeur 1", "baladeur").unwrap();
        // 20 décembre : semaines 3 (15-21), 4 (22-28), 5 (29-31), pour 4 types x photo/vidéo.
        let n = ensure_tree(&root, 2026, 12, 20).unwrap();
        assert_eq!(n, 3 * 4 * 2);
        assert!(!root.join("PHOTOS/PERSO/2027").exists());
        // En fin de mois, la 1re semaine du mois suivant est préparée.
        assert_eq!(ensure_tree(&root, 2026, 12, 26).unwrap(), 8);
        let w = root.join("PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 3 - 15 au 21 déc");
        assert!(w.join("Client 4/01_RAW").is_dir());
        assert!(!root.join("PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 1 - 01 au 07 déc").exists());
        assert!(root.join("VIDEOS/MARIAGES/2027/01 - Janvier/Semaine 1 - 01 au 07 janv/Mariage 1/01_RUSHES").is_dir());
        // Rien n'est recréé la deuxième fois.
        assert_eq!(ensure_tree(&root, 2026, 12, 21).unwrap(), 0);
        // L'import prend « Client 1 ».
        let l = Layout::default();
        let cat = &l.categories[1];
        let p = project_dir(&w, cat, "Kouamé Shooting", &l.photo_subdirs).unwrap();
        assert!(p.join("04_LIVRAISON").is_dir());
        assert!(!w.join("Client 1").exists());
        assert!(w.join("Client 2").exists());
        assert_eq!(week_dir(&root, &l, false, cat, 2026, 12, 18), w);
    }
}

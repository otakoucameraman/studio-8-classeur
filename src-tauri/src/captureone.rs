//! Coordination avec Capture One : quelles photos ont été retouchées, lesquelles
//! ont été exportées. Lecture seule, rien n'est jamais écrit dans les dossiers
//! Capture One.
//!
//! - Retouchée : le fichier de réglages `CaptureOne/Settings*/<nom>.cos` contient
//!   un réglage d'image non nul (exposition, contraste, masques, retouche…).
//! - Exportée : un JPEG/TIFF/PSD du même nom existe dans un autre dossier du
//!   projet ou de la session (Output, Export…), ou dans le dossier à part du projet
//!   (PHOTOS RETOUCHEES).
//! - Étoiles et couleurs posées dans Capture One : lues dans les mêmes fichiers `.cos`,
//!   sans que le photographe ait à activer la synchronisation XMP.
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

/// Capture One le plus récent parmi les noms d'un dossier (« Capture One 23 », « Capture One »).
/// Sans numéro : c'est le nom que prennent les versions actuelles, il passe devant.
fn newest(names: Vec<String>) -> Option<String> {
    names.into_iter()
        .filter(|n| n.trim_end_matches(".app").starts_with("Capture One"))
        .max_by_key(|n| {
            let d: String = n.chars().filter(|c| c.is_ascii_digit()).collect();
            d.parse::<u32>().unwrap_or(u32::MAX)
        })
}

fn names_in(dir: &Path) -> Vec<String> {
    fs::read_dir(dir).map(|r| r.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default()
}

/// Ouvre un dossier (ou une photo) dans Capture One.
pub fn open(path: &str) -> Result<(), String> {
    if !Path::new(path).exists() {
        return Err("ce dossier n'existe plus".into());
    }
    let absent = || "Capture One n'est pas installé sur cet ordinateur".to_string();
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var("HOME").unwrap_or_default();
        let app = [PathBuf::from("/Applications"), Path::new(&home).join("Applications")].into_iter()
            .find_map(|d| newest(names_in(&d)).map(|n| d.join(n))).ok_or_else(absent)?;
        let o = std::process::Command::new("open").arg("-a").arg(app).arg(path).output().map_err(|e| e.to_string())?;
        if o.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&o.stderr).trim().to_string()) }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let exe = ["ProgramW6432", "ProgramFiles"].iter().filter_map(std::env::var_os).map(PathBuf::from)
            .flat_map(|d| [d.join("Capture One"), d.join("Phase One"), d])
            .find_map(|d| newest(names_in(&d)).map(|n| d.join(n).join("CaptureOne.exe")).filter(|e| e.is_file())
                .or_else(|| Some(d.join("CaptureOne.exe")).filter(|e| e.is_file())))
            .ok_or_else(absent)?;
        std::process::Command::new(exe).arg(path).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
}

const ADJUST: &[&str] = &[
    "exposure", "contrast", "brightness", "saturation", "highlight", "shadow", "recovery", "clarity",
    "structure", "dehaze", "vignet", "colorbalance", "heal", "clone", "grain", "mask", "skintone",
];
const IGNORE: &[&str] = &["method", "mode", "type", "version", "orientation", "enabled", "opacity"];
const EXPORT_EXT: &[&str] = &["jpg", "jpeg", "tif", "tiff", "png", "psd", "psb", "heic", "webp"];

/// Un réglage `.cos` suffit-il à dire que l'image a été retouchée ?
fn is_edit(key: &str, val: &str) -> bool {
    let k = key.to_ascii_lowercase();
    if !ADJUST.iter().any(|a| k.contains(a)) || IGNORE.iter().any(|a| k.contains(a)) {
        return false;
    }
    let nums: Vec<f64> = val.split(|c: char| c == ';' || c == ',' || c == ' ').filter_map(|x| x.trim().parse().ok()).collect();
    if nums.is_empty() {
        // Masques, retouches : une valeur non vide et non nulle suffit.
        return (k.contains("mask") || k.contains("heal") || k.contains("clone")) && !val.trim().is_empty() && val.trim() != "0";
    }
    nums.iter().any(|n| n.abs() > 1e-6)
}

/// Paires `K="…" V="…"` d'un fichier de réglages Capture One.
fn cos_edited(text: &str) -> bool {
    let mut rest = text;
    while let Some(i) = rest.find("K=\"") {
        rest = &rest[i + 3..];
        let Some(kend) = rest.find('"') else { break };
        let key = &rest[..kend];
        rest = &rest[kend + 1..];
        let tag_end = rest.find('>').unwrap_or(rest.len());
        if let Some(v) = rest[..tag_end].find("V=\"") {
            let vs = &rest[v + 3..];
            if let Some(vend) = vs.find('"') {
                if is_edit(key, &vs[..vend]) {
                    return true;
                }
            }
        }
    }
    false
}

/// Noms de fichiers (en minuscules) retouchés dans ce dossier.
fn edited_in(dir: &Path) -> HashSet<String> {
    let mut out = HashSet::new();
    let Ok(rd) = fs::read_dir(dir.join("CaptureOne")) else { return out };
    for s in rd.flatten() {
        if !s.file_name().to_string_lossy().starts_with("Settings") {
            continue;
        }
        let Ok(files) = fs::read_dir(s.path()) else { continue };
        for f in files.flatten() {
            let n = f.file_name().to_string_lossy().into_owned();
            let Some(base) = n.strip_suffix(".cos") else { continue };
            // « DSC_0001.NEF.cos » ou variante « DSC_0001.NEF.2.cos »
            let base = match base.rsplit_once('.') {
                Some((b, v)) if v.chars().all(|c| c.is_ascii_digit()) => b,
                _ => base,
            };
            let lower = base.to_lowercase();
            if out.contains(&lower) {
                continue;
            }
            let Ok(bytes) = fs::read(f.path()) else { continue };
            if cos_edited(&String::from_utf8_lossy(&bytes)) {
                out.insert(lower);
            }
        }
    }
    out
}

/// Étoiles et couleur posées dans Capture One.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Mark {
    pub rating: i8,
    pub label: Option<String>,
    /// Dernière modification notée par Capture One (ms).
    pub at: u64,
}

impl Mark {
    /// Plusieurs variantes d'une même photo : la mieux notée compte.
    fn join(&mut self, o: Mark) {
        self.rating = self.rating.max(o.rating);
        self.label = self.label.take().or(o.label);
        self.at = self.at.max(o.at);
    }
}

fn cos_mark(text: &str) -> Mark {
    let vals = |key: &str| {
        let pat = format!("K=\"{key}\" V=\"");
        text.match_indices(&pat).filter_map(|(i, _)| text[i + pat.len()..].split('"').next()).map(str::to_string).collect::<Vec<_>>()
    };
    Mark {
        rating: vals("Basic_Rating").iter().filter_map(|v| v.parse::<i8>().ok()).max().unwrap_or(0).clamp(0, 5),
        // Orange (2) et rose (6) n'ont pas d'équivalent parmi nos cinq couleurs.
        label: vals("Color_Tag_Index")
            .iter()
            .find_map(|v| match v.as_str() {
                "1" => Some("red"),
                "3" => Some("yellow"),
                "4" => Some("green"),
                "5" => Some("blue"),
                "7" => Some("purple"),
                _ => None,
            })
            .map(str::to_string),
        at: vals("LastMetadataModificationDate").iter().filter_map(|v| v.parse::<f64>().ok()).fold(0.0, f64::max).max(0.0) as u64 * 1000,
    }
}

/// Dossiers de réglages d'un dossier de photos, celui de la version la plus récente d'abord.
fn settings_dirs(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(dir.join("CaptureOne"))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("Settings"))
        .map(|e| e.path())
        .collect();
    v.sort();
    v.reverse();
    v
}

/// Un `.cos` n'est relu que s'il a changé.
fn read_mark(p: &Path) -> Mark {
    type Seen = HashMap<PathBuf, ((u64, u64), Mark)>;
    static SEEN: std::sync::Mutex<Option<Seen>> = std::sync::Mutex::new(None);
    let Ok(md) = fs::metadata(p) else { return Mark::default() };
    let sig = (crate::scan::ms(md.modified()), md.len());
    if let Some((s, m)) = SEEN.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).get(p) {
        if *s == sig {
            return m.clone();
        }
    }
    let Ok(b) = fs::read(p) else { return Mark::default() };
    let m = cos_mark(&String::from_utf8_lossy(&b));
    SEEN.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(p.to_path_buf(), (sig, m.clone()));
    m
}

/// Étoiles et couleurs de Capture One pour les photos d'un dossier (nom en minuscules).
pub fn marks_in(dir: &Path) -> HashMap<String, Mark> {
    let mut out: HashMap<String, Mark> = HashMap::new();
    for s in settings_dirs(dir) {
        let files: Vec<(String, PathBuf)> = fs::read_dir(&s)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|f| {
                let n = f.file_name().to_string_lossy().into_owned();
                let base = n.strip_suffix(".cos").filter(|_| !n.starts_with('.'))?;
                let base = match base.rsplit_once('.') {
                    Some((b, v)) if v.chars().all(|c| c.is_ascii_digit()) => b,
                    _ => base,
                };
                Some((base.to_lowercase(), f.path()))
            })
            // Déjà lu dans les réglages d'une version plus récente.
            .filter(|(n, _)| !out.contains_key(n))
            .collect();
        let part = files.len().div_ceil(8).max(1);
        let read: Vec<(String, Mark)> = std::thread::scope(|sc| {
            let jobs: Vec<_> = files.chunks(part).map(|c| sc.spawn(move || c.iter().map(|(n, p)| (n.clone(), read_mark(p))).collect::<Vec<_>>())).collect();
            jobs.into_iter().flat_map(|j| j.join().unwrap_or_default()).collect()
        });
        for (n, m) in read {
            out.entry(n).or_default().join(m);
        }
    }
    out
}

/// Étoiles et couleur de Capture One pour une seule photo.
pub fn mark_of(path: &Path) -> Mark {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else { return Mark::default() };
    let cos = format!("{}.cos", name.to_string_lossy());
    settings_dirs(dir).into_iter().map(|s| s.join(&cos)).find(|p| p.is_file()).map(|p| read_mark(&p)).unwrap_or_default()
}

/// Étoiles et couleur d'une photo, qu'elles viennent de Studio 8 (ou de Lightroom, par le XMP) ou de Capture One.
pub fn meta(path: &Path) -> crate::xmp::Meta {
    crate::xmp::read_with(path, &mark_of(path))
}

fn stem(name: &str) -> String {
    Path::new(name).file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default()
}

/// Dossier où chercher les exports : le projet (ou la session Capture One).
fn base_of(dir: &Path) -> PathBuf {
    if dir.join(".planche.json").exists() {
        return dir.to_path_buf();
    }
    dir.parent().map(Path::to_path_buf).unwrap_or_else(|| dir.to_path_buf())
}

/// Exports du dossier à part du projet qui contient `dir` (rien s'il n'est pas suivi).
fn exported_apart(dir: &Path) -> Vec<String> {
    crate::projects::find_root(dir).map(|r| crate::projects::finished_dirs(&r).iter().flat_map(|d| exported_under(d, &[])).collect()).unwrap_or_default()
}

/// Noms (sans extension, en minuscules) des fichiers exportés sous `base`,
/// hors Sélection (des copies à travailler, pas des exports) et fichiers posés directement dans `skip` (les JPEG jumeaux des RAW).
fn exported_under(base: &Path, skip: &[&Path]) -> Vec<String> {
    let mut out = Vec::new();
    let mut stack = vec![(base.to_path_buf(), 0u8)];
    let mut seen = 0usize;
    while let Some((d, depth)) = stack.pop() {
        let Ok(rd) = fs::read_dir(&d) else { continue };
        let skip_files = skip.iter().any(|s| *s == d.as_path()) || (depth > 0 && is_selection(&d.file_name().unwrap_or_default().to_string_lossy()));
        for e in rd.flatten() {
            seen += 1;
            if seen > 30_000 {
                return out;
            }
            let n = e.file_name().to_string_lossy().into_owned();
            if n.starts_with('.') {
                continue;
            }
            let p = e.path();
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                if depth < 3 && n != "CaptureOne" && n != "Trash" && n != "Cache" {
                    stack.push((p, depth + 1));
                }
            } else if !skip_files {
                let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
                if EXPORT_EXT.contains(&ext.as_str()) {
                    out.push(stem(&n));
                }
            }
        }
    }
    out
}

/// `DSC_0001` est-il exporté sous l'un de ces noms (`DSC_0001`, `Awa - DSC_0001_v2`…) ?
fn matches(raw: &str, exports: &HashSet<String>, list: &[String]) -> bool {
    if exports.contains(raw) {
        return true;
    }
    if raw.len() < 4 || list.len() > 8000 {
        return false;
    }
    list.iter().any(|x| {
        x.match_indices(raw).any(|(i, _)| {
            let before = x[..i].chars().last();
            let after = x[i + raw.len()..].chars().next();
            !before.map(|c| c.is_ascii_alphanumeric()).unwrap_or(false) && !after.map(|c| c.is_ascii_digit()).unwrap_or(false)
        })
    })
}

/// État de chaque fichier d'un dossier : "exported", "edited" (absent = pas touché).
pub fn status(dir: &str) -> HashMap<String, &'static str> {
    let dir = Path::new(dir);
    let edited = edited_in(dir);
    let mut list = exported_under(&base_of(dir), &[dir]);
    list.extend(exported_apart(dir));
    let set: HashSet<String> = list.iter().cloned().collect();
    let mut out = HashMap::new();
    let Ok(rd) = fs::read_dir(dir) else { return out };
    for e in rd.flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        let ext = Path::new(&n).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        if !matches!(crate::scan::kind_of(&ext), Some("raw") | Some("image")) {
            continue;
        }
        let st = stem(&n);
        if matches(&st, &set, &list) {
            out.insert(n, "exported");
        } else if edited.contains(&n.to_lowercase()) {
            out.insert(n, "edited");
        }
    }
    out
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub total: usize,
    pub edited: usize,
    pub exported: usize,
    /// Photos du dossier de sélection du client (0 s'il n'y en a pas encore).
    pub selected: usize,
    pub sel_edited: usize,
    pub sel_exported: usize,
}

pub fn is_selection(name: &str) -> bool {
    let n = name.to_lowercase().replace(['é', 'è'], "e");
    n.contains("select") || n.contains("choix")
}

fn is_output(name: &str) -> bool {
    let n = name.to_lowercase();
    ["output", "export", "livraison", "final", "jpeg", "jpg", "retouch", "04_"].iter().any(|k| n.contains(k))
}

/// Bilan d'un projet : photos (noms uniques), retouchées, exportées.
pub fn summary(project: &str) -> Summary {
    let base = Path::new(project);
    let mut src_dirs = Vec::new();
    let mut stack = vec![(base.to_path_buf(), 0u8)];
    while let Some((d, depth)) = stack.pop() {
        src_dirs.push(d.clone());
        if depth >= 2 {
            continue;
        }
        if let Ok(rd) = fs::read_dir(&d) {
            for e in rd.flatten() {
                let n = e.file_name().to_string_lossy().into_owned();
                if e.file_type().map(|t| t.is_dir()).unwrap_or(false) && !n.starts_with('.') && n != "CaptureOne" && !is_output(&n) {
                    stack.push((e.path(), depth + 1));
                }
            }
        }
    }
    // Les photos sources : les RAW, ou à défaut les images hors dossiers d'export.
    let mut raws: HashMap<String, PathBuf> = HashMap::new();
    let mut imgs: HashMap<String, PathBuf> = HashMap::new();
    for d in &src_dirs {
        // La sélection est une copie : ses photos sont déjà comptées à l'origine.
        if d != base && d.file_name().map(|n| is_selection(&n.to_string_lossy())).unwrap_or(false) {
            continue;
        }
        let Ok(rd) = fs::read_dir(d) else { continue };
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if n.starts_with('.') {
                continue;
            }
            let ext = Path::new(&n).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
            match crate::scan::kind_of(&ext) {
                Some("raw") => { raws.entry(stem(&n)).or_insert_with(|| d.join(&n)); }
                Some("image") => { imgs.entry(stem(&n)).or_insert_with(|| d.join(&n)); }
                _ => {}
            }
        }
    }
    // Le dossier de sélection : les photos choisies par le client (noms uniques).
    let mut sel: HashMap<String, PathBuf> = HashMap::new();
    for d in src_dirs.iter().filter(|d| d.file_name().map(|n| is_selection(&n.to_string_lossy())).unwrap_or(false)) {
        let Ok(rd) = fs::read_dir(d) else { continue };
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            let ext = Path::new(&n).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
            if !n.starts_with('.') && matches!(crate::scan::kind_of(&ext), Some("raw") | Some("image")) {
                sel.entry(stem(&n)).or_insert_with(|| d.join(&n));
            }
        }
    }
    let sources = if raws.is_empty() { imgs } else { raws };
    let skip: Vec<&Path> = src_dirs.iter().map(|p| p.as_path()).collect();
    let mut list = exported_under(base, &skip);
    list.extend(exported_apart(base));
    let set: HashSet<String> = list.iter().cloned().collect();
    let mut edited_cache: HashMap<PathBuf, HashSet<String>> = HashMap::new();
    let mut s = Summary { total: sources.len(), selected: sel.len(), ..Default::default() };
    // Une photo de la sélection est retouchée si elle l'est là ou dans le dossier d'origine.
    for (st, path) in &sel {
        if matches(st, &set, &list) {
            s.sel_exported += 1;
            s.sel_edited += 1;
            continue;
        }
        let mut hit = false;
        for p in [Some(path), sources.get(st)].into_iter().flatten() {
            let dir = p.parent().unwrap_or(base).to_path_buf();
            let ed = edited_cache.entry(dir.clone()).or_insert_with(|| edited_in(&dir));
            if ed.contains(&p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default()) {
                hit = true;
            }
        }
        if hit {
            s.sel_edited += 1;
        }
    }
    for (st, path) in &sources {
        if matches(st, &set, &list) {
            s.exported += 1;
            s.edited += 1;
            continue;
        }
        let dir = path.parent().unwrap_or(base).to_path_buf();
        let ed = edited_cache.entry(dir.clone()).or_insert_with(|| edited_in(&dir));
        let name = path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        if ed.contains(&name) {
            s.edited += 1;
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn choisit_le_capture_one_le_plus_recent() {
        let v = |l: &[&str]| newest(l.iter().map(|x| x.to_string()).collect());
        assert_eq!(v(&["Capture One 22.app", "Safari.app", "Capture One 23.app"]).as_deref(), Some("Capture One 23.app"));
        assert_eq!(v(&["Capture One 23.app", "Capture One.app"]).as_deref(), Some("Capture One.app"));
        assert_eq!(v(&["Safari.app"]), None);
    }

    #[test]
    fn detects_edits_and_exports() {
        let d = std::env::temp_dir().join(format!("planche-c1-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        let raw = d.join("01_RAW");
        let set = raw.join("CaptureOne").join("Settings153");
        fs::create_dir_all(&set).unwrap();
        fs::create_dir_all(d.join("04_LIVRAISON")).unwrap();
        for n in ["DSC_0001.NEF", "DSC_0002.NEF", "DSC_0003.NEF", "DSC_0010.NEF", "DSC_0003.JPG"] {
            fs::write(raw.join(n), b"x").unwrap();
        }
        fs::write(set.join("DSC_0001.NEF.cos"), r#"<AD><E K="Exposure" V="0.4"/><E K="ClarityMethod" V="2"/></AD>"#).unwrap();
        fs::write(set.join("DSC_0002.NEF.cos"), r#"<AD><E K="Exposure" V="0"/><E K="Orientation" V="90"/></AD>"#).unwrap();
        fs::write(d.join("04_LIVRAISON").join("Awa - DSC_0003_v2.jpg"), b"x").unwrap();
        let st = status(raw.to_str().unwrap());
        assert_eq!(st.get("DSC_0001.NEF"), Some(&"edited"));
        assert_eq!(st.get("DSC_0002.NEF"), None);
        assert_eq!(st.get("DSC_0003.NEF"), Some(&"exported"));
        assert_eq!(st.get("DSC_0003.JPG"), Some(&"exported"));
        assert_eq!(st.get("DSC_0010.NEF"), None, "DSC_0010 n'est pas DSC_0001");
        let sel = d.join("02_SELECTION");
        fs::create_dir_all(&sel).unwrap();
        fs::write(sel.join("DSC_0001.NEF"), b"x").unwrap();
        fs::write(sel.join("DSC_0003.NEF"), b"x").unwrap();
        fs::write(sel.join("DSC_0010.NEF"), b"x").unwrap();
        let s = summary(d.to_str().unwrap());
        assert_eq!((s.total, s.edited, s.exported), (4, 2, 1));
        assert_eq!((s.selected, s.sel_edited, s.sel_exported), (3, 2, 1));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn stars_and_colors_from_capture_one() {
        use crate::xmp;
        let d = std::env::temp_dir().join(format!("planche-c1-etoiles-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        let (old, new) = (d.join("CaptureOne/Settings1670"), d.join("CaptureOne/Settings1680"));
        fs::create_dir_all(&old).unwrap();
        fs::create_dir_all(&new).unwrap();
        // Comme dans un vrai fichier : une première note à 0 (réglages par défaut), puis la vraie.
        let cos = |r: u8, c: u8, at: &str| format!("<IMG><VAR><E K=\"LastMetadataModificationDate\" V=\"{at}\" /><E K=\"Color_Tag_Index\" V=\"{c}\" /><DL><E K=\"Basic_Rating\" V=\"0\" /></DL><E K=\"Basic_Rating\" V=\"{r}\" /></VAR></IMG>");
        for n in ["A.NEF", "B.NEF", "C.NEF", "D.NEF"] {
            fs::write(d.join(n), b"x").unwrap();
        }
        fs::write(old.join("A.NEF.cos"), cos(1, 0, "1784190340.27")).unwrap();
        fs::write(new.join("A.NEF.cos"), cos(4, 4, "1784190340.27")).unwrap();
        fs::write(new.join("._A.NEF.cos"), b"double").unwrap();
        fs::write(old.join("B.NEF.cos"), cos(2, 1, "1784190340.27")).unwrap();
        fs::write(new.join("C.NEF.cos"), cos(3, 0, "99999999999.5")).unwrap();
        let see = || -> HashMap<String, (i8, Option<String>)> {
            let l = crate::scan::list(d.to_str().unwrap(), false).unwrap();
            let all = crate::scan::list_all(d.to_str().unwrap()).unwrap();
            for e in &l {
                let i = all.iter().find(|i| i.name == e.name).unwrap();
                assert_eq!((i.rating, &i.label), (e.rating, &e.label), "Trier et Bibliothèque d'accord");
                let m = meta(Path::new(&e.path));
                assert_eq!((m.rating, &m.label), (e.rating, &e.label));
            }
            l.into_iter().map(|e| (e.name, (e.rating, e.label))).collect()
        };
        let s = see();
        assert_eq!(s["A.NEF"], (4, Some("green".into())));
        assert_eq!(s["B.NEF"], (2, Some("red".into())));
        assert_eq!((&s["C.NEF"], &s["D.NEF"]), (&(3, None), &(0, None)));
        // Changé dans Studio 8 après Capture One : c'est le dernier geste qui compte.
        xmp::update(&d.join("A.NEF"), Some(5), None).unwrap();
        assert_eq!(see()["A.NEF"], (5, Some("green".into())), "la couleur de Capture One reste");
        xmp::update(&d.join("A.NEF"), Some(0), Some(None)).unwrap();
        assert_eq!(see()["A.NEF"], (0, None), "retirées ici, elles ne reviennent pas");
        // Changé dans Capture One après Studio 8.
        xmp::update(&d.join("C.NEF"), Some(1), Some(Some("blue"))).unwrap();
        assert_eq!(see()["C.NEF"], (3, Some("blue".into())));
        // Rien n'est écrit chez Capture One.
        assert_eq!(fs::read_to_string(new.join("A.NEF.cos")).unwrap(), cos(4, 4, "1784190340.27"));
        let _ = fs::remove_dir_all(&d);
    }

    /// Nouveau rangement : exports hors du projet, comptés quand même, et eux seuls.
    #[test]
    fn exports_apart_are_counted() {
        let d = std::env::temp_dir().join(format!("planche-c1-part-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        crate::drives::register(&d, "B", "baladeur").unwrap();
        let p = d.join("PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre");
        fs::create_dir_all(p.join("02_SELECTION")).unwrap();
        for n in ["DSC_0001.NEF", "DSC_0002.NEF", "DSC_0003.NEF"] {
            fs::write(p.join(n), b"x").unwrap();
            fs::write(p.join("02_SELECTION").join(n), b"x").unwrap();
        }
        // JPEG jumeau copié dans la sélection : pas un export.
        fs::write(p.join("02_SELECTION/DSC_0003.JPG"), b"x").unwrap();
        crate::projects::save(&p, &crate::projects::Project { id: "a".into(), shoot_date: "2026-12-12".into(), ..Default::default() }).unwrap();
        let out = d.join("PHOTOS RETOUCHEES/2026/Décembre");
        fs::create_dir_all(out.join("Awa - 12 décembre")).unwrap();
        fs::create_dir_all(out.join("Koffi - 12 décembre")).unwrap();
        fs::write(out.join("Awa - 12 décembre/DSC_0001.jpg"), b"x").unwrap();
        // Retouche d'un autre client : ne compte pas pour Awa.
        fs::write(out.join("Koffi - 12 décembre/DSC_0002.jpg"), b"x").unwrap();
        let s = summary(p.to_str().unwrap());
        assert_eq!((s.total, s.exported, s.sel_exported), (3, 1, 1));
        let st = status(p.to_str().unwrap());
        assert_eq!((st.get("DSC_0001.NEF"), st.get("DSC_0002.NEF"), st.get("DSC_0003.NEF")), (Some(&"exported"), None, None));
        assert_eq!(status(p.join("02_SELECTION").to_str().unwrap()).get("DSC_0001.NEF"), Some(&"exported"));
        let _ = fs::remove_dir_all(&d);
    }
}

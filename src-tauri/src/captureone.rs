//! Coordination avec Capture One : quelles photos ont été retouchées, lesquelles
//! ont été exportées. Lecture seule, rien n'est jamais écrit dans les dossiers
//! Capture One.
//!
//! - Retouchée : le fichier de réglages `CaptureOne/Settings*/<nom>.cos` contient
//!   un réglage d'image non nul (exposition, contraste, masques, retouche…).
//! - Exportée : un JPEG/TIFF/PSD du même nom existe dans un autre dossier du
//!   projet ou de la session (Output, Export…), ou dans le dossier à part du projet
//!   (PHOTOS RETOUCHEES).
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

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
    crate::projects::find_root(dir).map(|r| exported_under(&crate::projects::export_dir(&r), &[])).unwrap_or_default()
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

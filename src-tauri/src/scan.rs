//! Lecture des dossiers : fichiers médias avec leurs étoiles et couleurs.

use crate::{captureone, xmp};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

pub fn kind_of(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "nef" | "nrw" | "cr2" | "cr3" | "crw" | "arw" | "srf" | "sr2" | "raf" | "orf" | "rw2"
        | "pef" | "dng" | "3fr" | "iiq" | "rwl" | "srw" | "x3f" | "erf" | "mef" | "mos" | "kdc"
        | "fff" | "cap" | "gpr" | "mrw" | "dcr" | "rwz" | "ari" => "raw",
        "jpg" | "jpeg" | "jfif" | "png" | "tif" | "tiff" | "webp" | "heic" | "heif" | "hif" | "gif"
        | "bmp" | "avif" | "jxl" => "image",
        "psd" | "psb" => "psd",
        "mp4" | "mov" | "m4v" | "avi" | "mkv" | "mts" | "m2ts" | "mxf" | "webm" | "3gp" | "mpg"
        | "mpeg" | "wmv" | "flv" | "vob" | "dv" | "mod" | "tod" | "insv" | "360" | "braw" | "r3d"
        | "crm" | "nev" | "hevc" => "video",
        _ => return None,
    })
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    pub name: String,
    pub dir: String,
    pub ext: String,
    pub kind: &'static str,
    pub size: u64,
    pub mtime: u64,
    pub rating: i8,
    pub label: Option<String>,
    pub keywords: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct Dir {
    pub name: String,
    pub path: String,
}

pub fn is_hidden(name: &str) -> bool {
    name.starts_with('.')
        || name.starts_with('$')
        || name == "System Volume Information"
        || name == "node_modules"
}

pub fn ms(t: std::io::Result<std::time::SystemTime>) -> u64 {
    t.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Étoiles et couleur : le XMP et, s'il y en a, ce qui est noté dans Capture One.
fn meta_of(p: &Path, has_xmp: bool, c1: Option<&captureone::Mark>) -> xmp::Meta {
    match c1 {
        Some(c) => xmp::read_with(p, c),
        None if has_xmp => xmp::read(p),
        None => Default::default(),
    }
}

pub fn list(root: &str, recursive: bool) -> Result<Vec<Entry>, String> {
    let mut out = Vec::new();
    walk(Path::new(root), recursive, 0, &mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

fn walk(dir: &Path, rec: bool, depth: u32, out: &mut Vec<Entry>) -> std::io::Result<()> {
    let mut files = Vec::new();
    let mut xmps: HashMap<String, ()> = HashMap::new();
    let mut subdirs = Vec::new();
    for e in fs::read_dir(dir)?.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if is_hidden(&name) {
            continue;
        }
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_dir() {
            // Vignettes Sony (PRIVATE/M4ROOT/THMBNL) : ce ne sont pas des photos.
            if !name.eq_ignore_ascii_case("THMBNL") {
                subdirs.push(e.path());
            }
            continue;
        }
        let p = e.path();
        let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        if ext == "xmp" {
            if let Some(st) = p.file_stem() {
                xmps.insert(st.to_string_lossy().to_lowercase(), ());
            }
        } else if let Some(k) = kind_of(&ext) {
            files.push((e, name, ext, k));
        }
    }
    let dir_s = dir.to_string_lossy().into_owned();
    let c1 = if subdirs.iter().any(|d| d.file_name().is_some_and(|n| n == "CaptureOne")) && !files.is_empty() { captureone::marks_in(dir) } else { HashMap::new() };
    for (e, name, ext, kind) in files {
        let p = e.path();
        let md = e.metadata().ok();
        let stem = p.file_stem().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        let meta = meta_of(&p, xmps.contains_key(&stem), c1.get(&name.to_lowercase()));
        out.push(Entry {
            path: p.to_string_lossy().into_owned(),
            name,
            dir: dir_s.clone(),
            ext,
            kind,
            size: md.as_ref().map(|m| m.len()).unwrap_or(0),
            mtime: md.map(|m| ms(m.modified())).unwrap_or(0),
            rating: meta.rating,
            label: meta.label,
            keywords: meta.keywords,
        });
    }
    if rec && depth < 10 {
        for d in subdirs {
            let _ = walk(&d, rec, depth + 1, out);
        }
    }
    Ok(())
}

/// Tout le contenu d'un dossier pour la Bibliothèque : dossiers, médias et autres fichiers.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub ext: String,
    /// raw, image, psd, video, ou None pour un autre fichier (PDF, son, document…).
    pub kind: Option<&'static str>,
    pub size: u64,
    pub mtime: u64,
    pub rating: i8,
    pub label: Option<String>,
    pub keywords: Vec<String>,
}

/// Empreinte d'un dossier : change dès qu'un fichier arrive, part ou est modifié (étoiles et réglages
/// Capture One compris). Bien plus rapide qu'une lecture complète : sert à savoir s'il faut la refaire.
pub fn stamp(path: &str, deep: bool) -> Result<String, String> {
    use std::hash::{Hash, Hasher};
    fn one(sum: &mut u64, n: &mut u64, dir: &Path, name: &str, md: Option<fs::Metadata>, is_dir: bool) {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        dir.hash(&mut h);
        name.hash(&mut h);
        if let (false, Some(m)) = (is_dir, md) {
            m.len().hash(&mut h);
            ms(m.modified()).hash(&mut h);
        }
        // Somme : l'ordre dans lequel le disque donne les fichiers ne compte pas.
        *sum = sum.wrapping_add(h.finish());
        *n += 1;
    }
    fn walk(dir: &Path, deep: bool, depth: usize, sum: &mut u64, n: &mut u64) -> std::io::Result<()> {
        for e in fs::read_dir(dir)?.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if is_hidden(&name) || name.ends_with(".planche-part") {
                continue;
            }
            let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
            one(sum, n, dir, &name, if is_dir { None } else { e.metadata().ok() }, is_dir);
            if !is_dir {
                continue;
            }
            if name == "CaptureOne" {
                for s in fs::read_dir(e.path()).into_iter().flatten().flatten().filter(|s| s.file_name().to_string_lossy().starts_with("Settings")) {
                    for c in fs::read_dir(s.path()).into_iter().flatten().flatten() {
                        one(sum, n, &s.path(), &c.file_name().to_string_lossy(), c.metadata().ok(), false);
                    }
                }
            } else if deep && depth < 8 {
                let _ = walk(&e.path(), true, depth + 1, sum, n);
            }
        }
        Ok(())
    }
    let (mut sum, mut n) = (0, 0);
    walk(Path::new(path), deep, 0, &mut sum, &mut n).map_err(|e| e.to_string())?;
    Ok(format!("{n}-{sum:x}"))
}

#[cfg(test)]
mod stamp_tests {
    use super::*;

    #[test]
    fn stamp_follows_changes() {
        let d = std::env::temp_dir().join(format!("planche-stamp-{}", std::process::id()));
        let c1 = d.join("CaptureOne/Settings164");
        fs::create_dir_all(&c1).unwrap();
        fs::create_dir_all(d.join("Sous")).unwrap();
        let s = |deep| stamp(&d.to_string_lossy(), deep).unwrap();
        let a = s(false);
        assert_eq!(a, s(false));
        fs::write(d.join("DSC_1.NEF.planche-part"), b"x").unwrap();
        assert_eq!(a, s(false), "une copie pas terminée ne compte pas");
        fs::write(d.join("DSC_1.NEF"), b"x").unwrap();
        let b = s(false);
        assert_ne!(a, b);
        fs::write(c1.join("DSC_1.NEF.cos"), b"etoile").unwrap();
        let c = s(false);
        assert_ne!(b, c, "une étoile posée dans Capture One");
        let deep = s(true);
        fs::write(d.join("Sous/DSC_2.NEF"), b"y").unwrap();
        assert_eq!(c, s(false));
        assert_ne!(deep, s(true));
        fs::remove_file(d.join("DSC_1.NEF")).unwrap();
        assert_ne!(c, s(false));
        assert!(stamp("/nulle/part", false).is_err());
        let _ = fs::remove_dir_all(&d);
    }
}

pub fn list_all(path: &str) -> Result<Vec<Item>, String> {
    let dir = Path::new(path);
    let mut xmps = std::collections::HashSet::new();
    let mut raw = Vec::new();
    for e in fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if is_hidden(&name) || name.eq_ignore_ascii_case("desktop.ini") || name.eq_ignore_ascii_case("Thumbs.db") {
            continue;
        }
        let p = e.path();
        let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false)
            || (!e.file_type().map(|t| t.is_file()).unwrap_or(true) && p.is_dir());
        if !is_dir && ext == "xmp" {
            if let Some(st) = p.file_stem() {
                xmps.insert(st.to_string_lossy().to_lowercase());
            }
            continue;
        }
        raw.push((e, name, p, ext, is_dir));
    }
    let c1 = if raw.iter().any(|(_, n, _, _, d)| *d && n == "CaptureOne") { captureone::marks_in(dir) } else { HashMap::new() };
    let mut out: Vec<Item> = raw
        .into_iter()
        .map(|(e, name, p, ext, is_dir)| {
            let md = e.metadata().ok();
            let kind = if is_dir { None } else { kind_of(&ext) };
            let stem = p.file_stem().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
            let meta = if kind.is_some() { meta_of(&p, xmps.contains(&stem), c1.get(&name.to_lowercase())) } else { Default::default() };
            Item {
                path: p.to_string_lossy().into_owned(),
                name,
                is_dir,
                ext: if is_dir { String::new() } else { ext },
                kind,
                size: if is_dir { 0 } else { md.as_ref().map(|m| m.len()).unwrap_or(0) },
                mtime: md.map(|m| ms(m.modified())).unwrap_or(0),
                rating: meta.rating,
                label: meta.label,
                keywords: meta.keywords,
            }
        })
        .collect();
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

pub fn list_dirs(path: &str) -> Result<Vec<Dir>, String> {
    let mut v: Vec<Dir> = fs::read_dir(path)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            (!is_hidden(&name)).then(|| Dir { name, path: e.path().to_string_lossy().into_owned() })
        })
        .collect();
    v.sort_by_key(|d| d.name.to_lowercase());
    Ok(v)
}

/// Fichiers d'une source que Studio 8 Sélection ne sait pas importer, par extension
/// (sons, XML Sony…), pour prévenir avant de formater la carte.
/// Les fichiers techniques des appareils (index, bases) sont ignorés.
pub fn unsupported(root: &str) -> Vec<(String, usize)> {
    const TECH: &[&str] = &[
        "xmp", "ctg", "bdm", "cpi", "mpl", "int", "bnp", "dat", "bin", "thm", "lrf", "lrv", "ind", "ini", "db",
        "tmp", "log", "smi", "planche-part", "json", "sav", "dsc",
        // Capture One : réglages, aperçus et caches (pas des photos).
        "cos", "cof", "cot", "cop", "comask", "cosessiondb", "cocatalogdb", "codb", "cop2", "cos2",
        // Lightroom / Photoshop / Bridge : aperçus et réglages.
        "lrcat", "lrdata", "acr", "pp3", "dop", "on1", "s8dev", "s8ia",
    ];
    fn go(dir: &Path, depth: u32, acc: &mut HashMap<String, usize>) {
        let Ok(rd) = fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if is_hidden(&name) {
                continue;
            }
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                if depth < 10 && !name.eq_ignore_ascii_case("THMBNL") && !name.eq_ignore_ascii_case("CANONMSC") {
                    go(&e.path(), depth + 1, acc);
                }
                continue;
            }
            let ext = e.path().extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
            if kind_of(&ext).is_none() && !TECH.contains(&ext.as_str()) {
                *acc.entry(if ext.is_empty() { "(sans extension)".into() } else { ext.to_uppercase() }).or_default() += 1;
            }
        }
    }
    let mut acc = HashMap::new();
    go(Path::new(root), 0, &mut acc);
    let mut v: Vec<_> = acc.into_iter().collect();
    v.sort_by(|a, b| b.1.cmp(&a.1));
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_all_shows_folders_and_every_file() {
        let d = std::env::temp_dir().join(format!("planche-all-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("CLIENT")).unwrap();
        for f in ["A.NEF", "A.xmp", "b.pdf", "c.MOV", ".DS_Store"] {
            fs::write(d.join(f), b"x").unwrap();
        }
        let v = list_all(d.to_str().unwrap()).unwrap();
        let names: Vec<&str> = v.iter().map(|x| x.name.as_str()).collect();
        assert_eq!(names, ["CLIENT", "A.NEF", "b.pdf", "c.MOV"]);
        assert!(v[0].is_dir);
        assert_eq!(v[1].kind, Some("raw"));
        assert_eq!(v[2].kind, None);
        assert_eq!(v[3].kind, Some("video"));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn list_all_returns_keywords() {
        let d = std::env::temp_dir().join(format!("planche-kw-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("A.NEF"), b"x").unwrap();
        fs::write(d.join("B.NEF"), b"x").unwrap();
        let p = xmp::IptcPatch { keywords_add: vec!["mariage".into(), "Abidjan".into()], ..Default::default() };
        xmp::update_iptc(&d.join("A.NEF"), &p).unwrap();
        let v = list_all(d.to_str().unwrap()).unwrap();
        assert_eq!(v[0].keywords, ["mariage", "Abidjan"]);
        assert!(v[1].keywords.is_empty());
        let e = list(d.to_str().unwrap(), false).unwrap();
        assert_eq!(e.iter().find(|x| x.name == "A.NEF").unwrap().keywords, ["mariage", "Abidjan"]);
        let _ = fs::remove_dir_all(&d);
    }
}

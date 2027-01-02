//! Import : ce qui est sur la carte et déjà sur les disques (même renommé, même dans un autre dossier).
//!
//! Même taille, puis même contenu à huit endroits du fichier : le nom ne compte pas (les compteurs
//! DSC_0001 repartent à zéro). Lecture seule : rien n'est copié, déplacé ni supprimé.

use crate::{diskorg, scan, shoots};
use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Double {
    pub path: String,
    /// L'exemplaire déjà là.
    pub at: String,
    /// `at` est sur la carte elle-même (deux fois la même photo).
    pub on_source: bool,
}

/// Une recherche plus récente arrête la précédente.
static TURN: AtomicU64 = AtomicU64::new(0);

const WINDOW: u64 = 32 * 1024;
const WINDOWS: u64 = 8;

fn print_of(p: &Path, size: u64) -> Option<u64> {
    let mut f = File::open(p).ok()?;
    let mut h = xxhash_rust::xxh3::Xxh3::new();
    let mut buf = Vec::with_capacity(WINDOW as usize);
    if size <= WINDOW * WINDOWS {
        f.read_to_end(&mut buf).ok()?;
        return (buf.len() as u64 == size).then(|| xxhash_rust::xxh3::xxh3_64(&buf));
    }
    for i in 0..WINDOWS {
        f.seek(SeekFrom::Start((size - WINDOW) / (WINDOWS - 1) * i)).ok()?;
        buf.clear();
        // Fichier coupé (carte ou disque débranché) : pas de réponse plutôt qu'une fausse.
        if f.by_ref().take(WINDOW).read_to_end(&mut buf).ok()? as u64 != WINDOW {
            return None;
        }
        h.update(&buf);
    }
    Some(h.digest())
}

/// Photos et vidéos de `dir` dont la taille est aussi celle d'un fichier de la carte.
fn same_size(dir: &Path, skip: &Path, sizes: &HashMap<u64, Vec<usize>>, depth: u32, turn: u64, out: &mut HashMap<u64, Vec<PathBuf>>) {
    if TURN.load(Ordering::Relaxed) != turn || dir == skip {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        if scan::is_hidden(&n) || n.starts_with('$') || crate::sauvegarde::is_home(&n) {
            continue;
        }
        let ext = Path::new(&n).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        match e.file_type() {
            Ok(t) if t.is_dir() => {
                if depth > 0 && !diskorg::PACKAGES.contains(&ext.as_str()) {
                    same_size(&e.path(), skip, sizes, depth - 1, turn, out);
                }
            }
            Ok(t) if t.is_file() && scan::kind_of(&ext).is_some() => {
                if let Some(s) = e.metadata().ok().map(|m| m.len()).filter(|s| sizes.contains_key(s)) {
                    out.entry(s).or_default().push(e.path());
                }
            }
            _ => {}
        }
    }
}

/// `files` : la carte ; `roots` : les disques où chercher. `None` : une autre recherche a pris la suite.
pub fn find(source: &Path, files: &[(String, u64)], roots: &[PathBuf]) -> Option<Vec<Double>> {
    let turn = TURN.fetch_add(1, Ordering::Relaxed) + 1;
    let mut sizes: HashMap<u64, Vec<usize>> = HashMap::new();
    for (i, (_, s)) in files.iter().enumerate().filter(|(_, f)| f.1 > 0) {
        sizes.entry(*s).or_default().push(i);
    }
    // Un disque par fil : ils n'attendent pas les uns sur les autres.
    let mut there: HashMap<u64, Vec<PathBuf>> = HashMap::new();
    std::thread::scope(|sc| {
        let sizes = &sizes;
        let all: Vec<_> = roots.iter().filter(|r| !r.starts_with(source)).map(|r| sc.spawn(move || {
            let mut m = HashMap::new();
            same_size(r, source, sizes, 12, turn, &mut m);
            m
        })).collect();
        for h in all {
            for (s, v) in h.join().unwrap_or_default() {
                there.entry(s).or_default().extend(v);
            }
        }
    });
    let mut out = Vec::new();
    for (size, idx) in &sizes {
        if TURN.load(Ordering::Relaxed) != turn {
            return None;
        }
        let known = there.get(size).map(Vec::as_slice).unwrap_or_default();
        if known.is_empty() && idx.len() < 2 {
            continue;
        }
        let mut disk: HashMap<u64, &PathBuf> = HashMap::new();
        for p in known {
            let Some(k) = print_of(p, *size) else { continue };
            // La séance plutôt que sa copie dans « Sélection » : c'est elle qu'on veut montrer.
            let work = |p: &Path| p.parent().is_some_and(|d| shoots::classify(&shoots::label(d)) == shoots::Kind::Work);
            match disk.get(&k) {
                Some(old) if !work(old) || work(p) => {}
                _ => { disk.insert(k, p); }
            }
        }
        let mut card: HashMap<u64, &str> = HashMap::new();
        for i in idx {
            let path = &files[*i].0;
            let Some(k) = print_of(Path::new(path), *size) else { continue };
            if let Some(p) = disk.get(&k) {
                out.push(Double { path: path.clone(), at: p.to_string_lossy().into_owned(), on_source: false });
            } else if let Some(first) = card.get(&k) {
                out.push(Double { path: path.clone(), at: first.to_string(), on_source: true });
            } else {
                card.insert(k, path);
            }
        }
    }
    (TURN.load(Ordering::Relaxed) == turn).then(|| {
        out.sort_by(|a, b| a.path.cmp(&b.path));
        out
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_photos_already_copied_whatever_their_name() {
        let base = std::env::temp_dir().join(format!("s8-deja-{}", std::process::id()));
        let (card, disk) = (base.join("carte/DCIM"), base.join("disque"));
        for d in [&card, &disk.join("CLIENT/decembre/anya/Sélection"), &disk.join(".Trashes")] {
            fs::create_dir_all(d).unwrap();
        }
        let photo = |seed: u8| (0..600_000u32).map(|i| (i as u8).wrapping_mul(seed)).collect::<Vec<u8>>();
        for (n, s) in [("DSC_1.NEF", 1), ("DSC_2.NEF", 2), ("DSC_3.NEF", 3), ("DSC_4.NEF", 4), ("DSC_9.NEF", 4)] {
            fs::write(card.join(n), photo(s)).unwrap();
        }
        // DSC_1 renommée (et sa copie de sélection), DSC_2 : même nom et même taille mais une AUTRE photo.
        fs::write(disk.join("CLIENT/decembre/anya/Sélection/anya_001.NEF"), photo(1)).unwrap();
        fs::write(disk.join("CLIENT/decembre/anya/anya_001.NEF"), photo(1)).unwrap();
        fs::write(disk.join("CLIENT/decembre/anya/DSC_2.NEF"), photo(7)).unwrap();
        fs::write(disk.join(".Trashes/DSC_3.NEF"), photo(3)).unwrap();
        let files: Vec<(String, u64)> = ["DSC_1.NEF", "DSC_2.NEF", "DSC_3.NEF", "DSC_4.NEF", "DSC_9.NEF"].iter().map(|n| (card.join(n).to_string_lossy().into_owned(), 600_000)).collect();
        let r = find(&base.join("carte"), &files, &[disk.clone()]).unwrap();
        assert_eq!(r.len(), 2, "{r:?}");
        assert!(r[0].path.ends_with("DSC_1.NEF") && Path::new(&r[0].at) == disk.join("CLIENT/decembre/anya/anya_001.NEF") && !r[0].on_source);
        assert!(r[1].path.ends_with("DSC_9.NEF") && r[1].at.ends_with("DSC_4.NEF") && r[1].on_source);
        let _ = fs::remove_dir_all(&base);
    }
}

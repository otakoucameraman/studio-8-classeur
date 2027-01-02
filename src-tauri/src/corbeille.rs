//! Ce qu'on enlève dans « Faire de la place » est mis de côté sur le même disque, dans
//! `.planche/corbeille/<moment>/` : un simple changement de nom, immédiat même pour 300 Go. La
//! corbeille du système passe par le Finder (lent, parfois refusé), ne sait pas remettre, et
//! l'application n'a pas le droit de la vider : la place ne se libérait pas.
//!
//! `liste.jsonl` dit d'où vient chaque élément. Elle est écrite AVANT de déplacer : après une coupure,
//! tout peut encore être remis. Rien n'est effacé en dehors de ce dossier.

use crate::menage::{Skip, Trashed};
use crate::{drives::MARKER_DIR, projects};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

const LIST: &str = "liste.jsonl";

#[derive(Serialize, Deserialize, Clone)]
struct Line {
    /// Place d'origine, depuis la racine du disque (il peut changer de lettre ou de nom).
    from: PathBuf,
    /// Nom dans le dossier de côté.
    name: String,
    files: usize,
    bytes: u64,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Kept {
    pub files: usize,
    pub bytes: u64,
    /// Nombre de fois où on a enlevé quelque chose (chacune s'annule à part).
    pub times: usize,
    /// Éléments refusés par le système pendant la suppression.
    pub left: Option<String>,
}

fn home(root: &Path) -> PathBuf {
    root.join(MARKER_DIR).join("corbeille")
}

/// Les dossiers de côté, du plus ancien au plus récent. Un lien n'est jamais suivi.
fn times(root: &Path) -> Vec<PathBuf> {
    let real = |p: &Path| fs::symlink_metadata(p).is_ok_and(|m| m.is_dir());
    if !real(&root.join(MARKER_DIR)) || !real(&home(root)) {
        return vec![];
    }
    let mut v: Vec<(u64, PathBuf)> = fs::read_dir(home(root)).into_iter().flatten().flatten()
        .filter_map(|e| Some((e.file_name().to_str()?.parse().ok()?, e.path()))).filter(|x| real(&x.1)).collect();
    v.sort();
    v.into_iter().map(|x| x.1).collect()
}

/// Ce qui est encore de côté dans ce dossier.
fn lines(dir: &Path) -> Vec<Line> {
    fs::read_to_string(dir.join(LIST)).unwrap_or_default().lines().filter_map(|l| serde_json::from_str::<Line>(l).ok())
        .filter(|l| fs::symlink_metadata(dir.join(&l.name)).is_ok()).collect()
}

/// Un lot : ce qui part en une fois, et s'annule en une fois.
pub struct Bin {
    root: PathBuf,
    dir: PathBuf,
    list: fs::File,
    n: usize,
}

impl Bin {
    pub fn open(root: &Path) -> Result<Bin, String> {
        let err = |e: std::io::Error| format!("Ce disque refuse qu'on écrive dessus : {e}");
        let dir = home(root).join(projects::now().to_string());
        fs::create_dir_all(&dir).map_err(err)?;
        let list = fs::OpenOptions::new().create(true).append(true).open(dir.join(LIST)).map_err(err)?;
        Ok(Bin { root: root.to_path_buf(), dir, list, n: 0 })
    }

    /// Met ces chemins de côté ; rend ceux qui sont partis, et pourquoi les autres restent.
    pub fn put(&mut self, paths: &[PathBuf], files: usize, bytes: u64) -> (Vec<PathBuf>, Option<String>) {
        let (mut gone, mut why) = (vec![], None);
        for (i, p) in paths.iter().enumerate() {
            let Ok(from) = p.strip_prefix(&self.root) else { why = Some("hors du disque".into()); continue };
            self.n += 1;
            let name = self.n.to_string();
            // Le poids du lot est porté par les premiers fichiers : un RAW compte, son XMP non.
            let l = Line { from: from.to_path_buf(), name: name.clone(), files: if paths.len() == 1 { files } else { (i < files) as usize }, bytes: if i == 0 { bytes } else { 0 } };
            let said = serde_json::to_string(&l).map_err(|e| e.to_string()).and_then(|s| writeln!(self.list, "{s}").map_err(|e| e.to_string()));
            match said.and_then(|_| fs::rename(p, self.dir.join(&name)).map_err(|e| e.to_string())) {
                Ok(()) => gone.push(p.clone()),
                Err(e) => why = Some(e),
            }
        }
        (gone, why)
    }
}

impl Drop for Bin {
    fn drop(&mut self) {
        let _ = self.list.sync_all();
        clean(&self.root, &self.dir);
    }
}

/// Retire un dossier de côté où il ne reste que la liste.
fn clean(root: &Path, dir: &Path) {
    if fs::read_dir(dir).is_ok_and(|r| r.flatten().all(|e| e.file_name() == LIST || e.file_name() == ".DS_Store")) {
        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir(home(root));
    }
}

pub fn kept(root: &Path) -> Kept {
    let mut k = Kept::default();
    for l in times(root).iter().map(|d| lines(d)).filter(|l| !l.is_empty()) {
        k.times += 1;
        k.files += l.iter().map(|x| x.files).sum::<usize>();
        k.bytes += l.iter().map(|x| x.bytes).sum::<u64>();
    }
    k
}

/// Remet à leur place les éléments du dernier lot. Rien n'est écrasé : si la place est prise, l'élément reste de côté.
pub fn undo(root: &Path) -> Result<Trashed, String> {
    let dir = times(root).into_iter().rfind(|d| !lines(d).is_empty()).ok_or("Rien à remettre.")?;
    let mut out = Trashed::default();
    for (i, l) in lines(&dir).into_iter().enumerate() {
        let to = root.join(&l.from);
        let r = if l.from.components().any(|c| !matches!(c, std::path::Component::Normal(_))) {
            Err("chemin refusé".to_string())
        } else if fs::symlink_metadata(&to).is_ok() {
            Err("un autre élément a pris sa place entre-temps".to_string())
        } else {
            to.parent().map_or(Ok(()), fs::create_dir_all).and_then(|_| fs::rename(dir.join(&l.name), &to)).map_err(|e| e.to_string())
        };
        match r {
            Ok(()) => {
                out.done.push(i);
                out.files += l.files;
                out.bytes += l.bytes;
            }
            Err(reason) => out.skipped.push(Skip { path: to.to_string_lossy().into_owned(), reason }),
        }
    }
    clean(root, &dir);
    Ok(out)
}

/// Efface pour de bon tout ce qui est de côté. `said` : fichiers effacés, total.
pub fn empty(root: &Path, said: &mut dyn FnMut(usize, usize)) -> Result<Kept, String> {
    fn wipe(p: &Path, done: &mut dyn FnMut()) -> std::io::Result<()> {
        if !fs::symlink_metadata(p)?.is_dir() {
            done();
            return remove(p);
        }
        let mut bad = None;
        for e in fs::read_dir(p)?.flatten() {
            if let Err(e) = wipe(&e.path(), done) {
                bad = Some(e);
            }
        }
        bad.map_or_else(|| fs::remove_dir(p), Err)
    }
    /// Windows refuse d'effacer un fichier en lecture seule : on lève la protection.
    fn remove(p: &Path) -> std::io::Result<()> {
        fs::remove_file(p).or_else(|e| {
            #[cfg(windows)]
            if let Ok(m) = fs::symlink_metadata(p) {
                let mut r = m.permissions();
                #[allow(clippy::permissions_set_readonly_false)]
                r.set_readonly(false);
                let _ = fs::set_permissions(p, r);
                return fs::remove_file(p);
            }
            Err(e)
        })
    }
    let before = kept(root);
    let (mut n, mut left) = (0, None);
    for dir in times(root) {
        for l in lines(&dir) {
            if let Err(e) = wipe(&dir.join(&l.name), &mut || { n += 1; said(n, before.files.max(n)) }) {
                left = Some(e.to_string());
            }
        }
        clean(root, &dir);
    }
    let after = kept(root);
    Ok(Kept { files: before.files - after.files, bytes: before.bytes - after.bytes, times: before.times - after.times, left })
}

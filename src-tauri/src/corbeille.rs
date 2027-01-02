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
    /// Place d'origine, depuis la racine du disque (il peut changer de lettre ou de nom), avec des « / » :
    /// le disque passe d'un Mac à un PC.
    from: String,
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
    pub cancelled: bool,
}

/// Windows refuse de déplacer un dossier tant qu'un fichier est ouvert dedans, même une seconde (aperçu, antivirus) :
/// on insiste un peu, puis on le dit clairement.
pub(crate) fn rename(from: &Path, to: &Path) -> Result<(), String> {
    patient(from, to).map_err(|e| if busy(from, to, &e) { "un de ses fichiers est ouvert dans un autre logiciel : fermez-le, puis recommencez".into() } else { e.to_string() })
}

/// Windows : ouvert ailleurs (32, 33), ou « accès refusé » (5) pour un dossier où un fichier est ouvert et
/// pour un fichier à remplacer.
pub(crate) fn busy(from: &Path, to: &Path, e: &std::io::Error) -> bool {
    cfg!(windows) && match e.raw_os_error() {
        Some(32 | 33) => true,
        Some(5) => from.is_dir() || to.exists(),
        _ => false,
    }
}

/// `fs::rename` qui insiste pendant deux secondes quand Windows dit que c'est occupé.
pub(crate) fn patient(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut r = fs::rename(from, to);
    for _ in 0..12 {
        if !r.as_ref().is_err_and(|e| busy(from, to, e)) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(150));
        r = fs::rename(from, to);
    }
    r
}

/// Efface un fichier. Windows refuse s'il est en lecture seule : on lève la protection.
pub(crate) fn remove(p: &Path) -> std::io::Result<()> {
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

/// Efface un fichier ou un dossier entier ; ce qui résiste n'empêche pas le reste. `go` : appelé avant
/// chaque fichier, rend faux pour arrêter.
pub(crate) fn wipe(p: &Path, go: &mut dyn FnMut() -> bool) -> std::io::Result<()> {
    if !fs::symlink_metadata(p)?.is_dir() {
        return if go() { remove(p) } else { Err(std::io::ErrorKind::Interrupted.into()) };
    }
    let mut bad = None;
    for e in fs::read_dir(p)?.flatten() {
        if let Err(e) = wipe(&e.path(), go) {
            bad = Some(e);
        }
    }
    bad.map_or_else(|| fs::remove_dir(p), Err)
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
        .filter(|l| fs::symlink_metadata(dir.join(&l.name)).is_ok())
        // Listes déjà écrites par Windows.
        .map(|l| Line { from: l.from.replace('\\', "/"), ..l }).collect()
}

/// (fichiers sans les XMP, octets) encore là.
fn tally(p: &Path) -> (usize, u64) {
    let Ok(m) = fs::symlink_metadata(p) else { return (0, 0) };
    if !m.is_dir() {
        return (!p.extension().is_some_and(|x| x.eq_ignore_ascii_case("xmp")) as usize, m.len());
    }
    fs::read_dir(p).into_iter().flatten().flatten().map(|e| tally(&e.path())).fold((0, 0), |a, b| (a.0 + b.0, a.1 + b.1))
}

/// Suppression arrêtée ou refusée en chemin : la liste dit ce qui reste vraiment, pas ce qu'il y avait.
fn recount(dir: &Path) -> Result<(), String> {
    let s: String = lines(dir).into_iter().map(|l| {
        let (files, bytes) = tally(&dir.join(&l.name));
        serde_json::to_string(&Line { files, bytes, ..l }).unwrap_or_default() + "\n"
    }).collect();
    crate::write_safe(&dir.join("liste.s8tmp"), &dir.join(LIST), s.as_bytes())
}

/// Un lot : ce qui part en une fois, et s'annule en une fois.
pub struct Bin {
    root: PathBuf,
    dir: PathBuf,
    list: fs::File,
    n: usize,
    /// Fichiers et octets partis au dernier `put`.
    pub moved: (usize, u64),
}

impl Bin {
    pub fn open(root: &Path) -> Result<Bin, String> {
        let err = |e: std::io::Error| format!("Ce disque refuse qu'on écrive dessus : {e}");
        let dir = home(root).join(projects::now().to_string());
        fs::create_dir_all(&dir).map_err(err)?;
        let list = fs::OpenOptions::new().create(true).append(true).open(dir.join(LIST)).map_err(err)?;
        Ok(Bin { root: root.to_path_buf(), dir, list, n: 0, moved: (0, 0) })
    }

    /// Met ces chemins de côté ; rend ceux qui sont partis, et pourquoi les autres restent.
    pub fn put(&mut self, paths: &[PathBuf], files: usize, bytes: u64) -> (Vec<PathBuf>, Option<String>) {
        let (mut gone, mut why, mut ready) = (vec![], None, vec![]);
        self.moved = (0, 0);
        for (i, p) in paths.iter().enumerate() {
            let Ok(from) = p.strip_prefix(&self.root) else { why = Some("hors du disque".into()); continue };
            let Some(from) = from.components().map(|c| c.as_os_str().to_str()).collect::<Option<Vec<_>>>().map(|v| v.join("/")) else { why = Some("son nom est illisible".into()); continue };
            self.n += 1;
            let name = self.n.to_string();
            // Un RAW compte pour un fichier, son XMP non.
            let l = Line { from, name, files: if paths.len() == 1 { files } else { (i < files) as usize }, bytes: if paths.len() == 1 { bytes } else { fs::symlink_metadata(p).map_or(0, |m| m.len()) } };
            match serde_json::to_string(&l).map_err(|e| e.to_string()).and_then(|s| writeln!(self.list, "{s}").map_err(|e| e.to_string())) {
                Ok(()) => ready.push((p, l)),
                Err(e) => why = Some(e),
            }
        }
        // La liste est sur le disque avant le premier déplacement : une coupure ne perd la trace de rien.
        if let Err(e) = crate::fsops::flush(&self.list) {
            return (gone, Some(e.to_string()));
        }
        for (p, l) in ready {
            match rename(p, &self.dir.join(&l.name)) {
                Ok(()) => {
                    gone.push(p.clone());
                    self.moved = (self.moved.0 + l.files, self.moved.1 + l.bytes);
                }
                Err(e) => why = Some(e),
            }
        }
        (gone, why)
    }
}

impl Drop for Bin {
    fn drop(&mut self) {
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
/// Un lot où plus rien ne peut revenir n'empêche pas de remettre le précédent.
pub fn undo(root: &Path) -> Result<Trashed, String> {
    let mut first = None;
    for dir in times(root).into_iter().rev().filter(|d| !lines(d).is_empty()) {
        let out = put_back(root, &dir);
        if !out.done.is_empty() {
            return Ok(out);
        }
        first.get_or_insert(out);
    }
    first.ok_or_else(|| "Rien à remettre.".into())
}

fn put_back(root: &Path, dir: &Path) -> Trashed {
    let mut out = Trashed::default();
    // Du dernier parti au premier : un dossier vidé puis enlevé revient avant ses fichiers.
    for (i, l) in lines(dir).into_iter().enumerate().rev() {
        let (from, aside) = (Path::new(&l.from), dir.join(&l.name));
        let to = crate::diskorg::abs(root, &l.from);
        let r = if l.from.is_empty() || from.components().any(|c| !matches!(c, std::path::Component::Normal(_))) {
            Err("chemin refusé".to_string())
        } else if aside.is_dir() && to.is_dir() && tally(&aside) == (0, 0) {
            // Un dossier vide, déjà recréé pour ses fichiers : rien à remettre.
            wipe(&aside, &mut || true).map_err(|e| e.to_string())
        } else if fs::symlink_metadata(&to).is_ok() {
            Err("un autre élément a pris sa place entre-temps".to_string())
        } else {
            to.parent().map_or(Ok(()), fs::create_dir_all).map_err(|e| e.to_string()).and_then(|_| rename(&aside, &to))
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
    clean(root, dir);
    out
}

/// Efface pour de bon tout ce qui est de côté. `said` : fichiers effacés, total ; rend faux pour arrêter.
pub fn empty(root: &Path, said: &mut dyn FnMut(usize, usize) -> bool) -> Result<Kept, String> {
    let before = kept(root);
    let (mut n, mut left, mut cancelled) = (0, None, false);
    for dir in times(root) {
        let mut part = false;
        for l in lines(&dir) {
            if cancelled {
                break;
            }
            let r = wipe(&dir.join(&l.name), &mut || {
                cancelled = cancelled || !said(n + 1, before.files.max(n + 1));
                n += !cancelled as usize;
                !cancelled
            });
            if let Err(e) = r {
                part = true;
                if !cancelled {
                    left = Some(e.to_string());
                }
            }
        }
        if part {
            recount(&dir)?;
        }
        clean(root, &dir);
        if cancelled {
            break;
        }
    }
    let after = kept(root);
    Ok(Kept { files: before.files.saturating_sub(after.files), bytes: before.bytes.saturating_sub(after.bytes), times: before.times.saturating_sub(after.times), left, cancelled })
}

#[cfg(test)]
mod tests_lots {
    use super::*;

    fn disk(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("s8-lots-{n}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("A/B")).unwrap();
        for f in ["A/B/1.NEF", "A/B/2.NEF", "A/3.NEF"] {
            fs::write(d.join(f), b"photo").unwrap();
        }
        d
    }
    fn put(d: &Path, l: &[&str]) {
        let mut b = Bin::open(d).unwrap();
        for p in l {
            assert_eq!(b.put(&[d.join(p)], 1, 5).1, None);
        }
        drop(b);
        // Deux lots n'ont jamais le même moment.
        std::thread::sleep(std::time::Duration::from_millis(3));
    }

    #[test]
    fn an_emptied_folder_and_its_files_all_come_back() {
        let d = disk("vide");
        put(&d, &["A/B/1.NEF", "A/B/2.NEF", "A/B"]);
        let u = undo(&d).unwrap();
        assert!(u.skipped.is_empty() && d.join("A/B/1.NEF").exists() && d.join("A/B/2.NEF").exists());
        assert_eq!(kept(&d).times, 0);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_stuck_batch_does_not_hide_the_one_before() {
        let d = disk("bloque");
        put(&d, &["A/B/1.NEF"]);
        put(&d, &["A/3.NEF"]);
        fs::write(d.join("A/3.NEF"), b"une autre").unwrap();
        assert_eq!(undo(&d).unwrap().files, 1);
        assert!(d.join("A/B/1.NEF").exists());
        assert_eq!(undo(&d).unwrap().skipped.len(), 1);
        assert_eq!(fs::read(d.join("A/3.NEF")).unwrap(), b"une autre");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_list_written_by_windows_is_read_on_a_mac() {
        let d = disk("pc");
        put(&d, &["A/B/1.NEF"]);
        let l = times(&d).pop().unwrap().join(LIST);
        fs::write(&l, fs::read_to_string(&l).unwrap().replace('/', r"\\")).unwrap();
        assert!(undo(&d).unwrap().skipped.is_empty() && d.join("A/B/1.NEF").exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_stopped_erase_counts_what_is_left() {
        let d = disk("arret");
        let mut b = Bin::open(&d).unwrap();
        b.put(&[d.join("A")], 3, 15);
        drop(b);
        let k = empty(&d, &mut |n, _| n < 2).unwrap();
        assert!(k.cancelled && k.left.is_none());
        assert_eq!((k.files, k.bytes, kept(&d).files, kept(&d).bytes), (1, 5, 2, 10));
        assert_eq!(empty(&d, &mut |_, _| true).unwrap().files, 2);
        assert_eq!(kept(&d).times, 0);
        let _ = fs::remove_dir_all(&d);
    }
}

/// Sur un vrai Windows (essais-windows.yml) : les cas où « rien ne se passait ».
#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::files;

    fn dir(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("s8-{n}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("Shooting")).unwrap();
        fs::write(d.join("Shooting/A.NEF"), b"photo").unwrap();
        d
    }

    #[test]
    fn windows_folder_goes_aside_comes_back_and_is_erased() {
        let d = dir("cote");
        let mut r = fs::metadata(d.join("Shooting/A.NEF")).unwrap().permissions();
        r.set_readonly(true);
        fs::set_permissions(d.join("Shooting/A.NEF"), r).unwrap();
        let go = || Bin::open(&d).unwrap().put(&[d.join("Shooting")], 1, 5);
        // Un fichier ouvert ailleurs : rien ne part, et la raison est claire.
        let open = fs::File::open(d.join("Shooting/A.NEF")).unwrap();
        let (gone, why) = go();
        println!("fichier ouvert : {gone:?} {why:?}");
        if gone.is_empty() {
            assert!(why.unwrap().contains("ouvert dans un autre logiciel") && d.join("Shooting/A.NEF").exists());
            drop(open);
            assert_eq!(go().1, None);
        }
        assert!(!d.join("Shooting").exists());
        assert_eq!(kept(&d).bytes, 5);
        assert!(undo(&d).unwrap().skipped.is_empty() && d.join("Shooting/A.NEF").exists());
        assert_eq!(go().1, None);
        // Lecture seule : effacé quand même.
        let k = empty(&d, &mut |_, _| true).unwrap();
        assert_eq!((k.files, k.left), (1, None));
        assert!(!d.join(MARKER_DIR).join("corbeille").exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn windows_bin_says_why_it_refuses() {
        let d = dir("refus");
        let (left, why) = files::bin(&[d.join("Shooting/A.NEF")], &|_| {});
        println!("corbeille normale : {left:?} {why:?}");
        fs::write(d.join("Shooting/B.NEF"), b"photo").unwrap();
        // Un partage réseau n'a pas de corbeille, comme beaucoup de disques branchés.
        let p = d.join("Shooting/B.NEF").to_string_lossy().replacen(':', "$", 1);
        let net = PathBuf::from(format!(r"\\localhost\{p}"));
        assert!(net.exists(), "partage introuvable : {}", net.display());
        let (left, why) = files::bin(&[net.clone()], &|_| {});
        println!("disque sans corbeille : {left:?} {why:?}");
        assert_eq!(left.len(), 1);
        assert_eq!(files::wipe(&[net.to_string_lossy().into_owned()], &mut |_, _| {}), Ok(1));
        assert!(!d.join("Shooting/B.NEF").exists());
        let _ = fs::remove_dir_all(&d);
    }
}

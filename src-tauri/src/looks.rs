//! Accès aux fichiers de l'onglet « Looks » (Studio 8). Pas de commande libre : seulement
//! lire, écrire, ranger, et trois outils connus pour convertir ou retrouver un fichier.

use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

type R<T> = Result<T, String>;
fn s(e: impl ToString) -> String {
    e.to_string()
}

fn home() -> R<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).ok_or_else(|| "dossier personnel introuvable".into())
}

/// Chemin complet : « ~/ » devient le dossier personnel ; les chemins relatifs et les « .. » sont refusés.
pub fn full(p: &str) -> R<PathBuf> {
    let q = match p.strip_prefix("~/") {
        Some(r) => home()?.join(r),
        None => PathBuf::from(p),
    };
    if !q.is_absolute() || q.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err(format!("chemin refusé : {p}"));
    }
    Ok(q)
}

/// Lit le fichier entier, ou une partie (`start`, `len`).
pub fn read(p: &str, part: Option<(u64, u64)>) -> R<Vec<u8>> {
    let p = full(p)?;
    let Some((start, len)) = part else { return fs::read(p).map_err(s) };
    let mut f = fs::File::open(p).map_err(s)?;
    f.seek(SeekFrom::Start(start)).map_err(s)?;
    let mut b = Vec::new();
    f.take(len).read_to_end(&mut b).map_err(s)?;
    Ok(b)
}

pub fn write(p: &Path, append: bool, b: &[u8]) -> R<()> {
    let mut o = fs::OpenOptions::new();
    if append { o.append(true) } else { o.write(true).truncate(true) };
    o.create(true).open(p).and_then(|mut f| f.write_all(b)).map_err(s)
}

pub fn fs_op(op: &str, a: &str, b: Option<&str>) -> R<Value> {
    if op == "home" {
        return Ok(json!(home()?.to_string_lossy().replace('\\', "/")));
    }
    let p = full(a)?;
    match op {
        "exists" => Ok(json!(p.exists())),
        "mkdir" => fs::create_dir_all(p).map(|_| Value::Null).map_err(s),
        "stat" => {
            let m = fs::metadata(p).map_err(s)?;
            let t = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
            Ok(json!({ "size": m.len(), "mtimeMs": t, "isFile": m.is_file(), "isDirectory": m.is_dir(), "isSymbolicLink": false }))
        }
        "readdir" => {
            let l = fs::read_dir(p).map_err(s)?.flatten().filter_map(|e| {
                let t = e.file_type().ok()?;
                Some(json!({ "name": e.file_name().to_string_lossy(), "isFile": t.is_file(), "isDirectory": t.is_dir(), "isSymbolicLink": t.is_symlink() }))
            });
            Ok(Value::Array(l.collect()))
        }
        "rename" => fs::rename(p, full(b.unwrap_or(""))?).map(|_| Value::Null).map_err(s),
        // Seulement les restes d'une conversion ou d'un enregistrement interrompus.
        "drop" => {
            let n = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            if !n.contains(".partiel.") && !n.ends_with(".s8tmp") {
                return Err("suppression refusée".into());
            }
            fs::remove_file(p).map(|_| Value::Null).map_err(s)
        }
        _ => Err(format!("opération inconnue : {op}")),
    }
}

/// Lance l'un des trois outils connus, avec ses arguments tels quels (aucun interpréteur de commandes).
pub fn run(args: &[String]) -> R<Value> {
    let (name, rest) = args.split_first().ok_or("commande vide")?;
    let exe = match name.as_str() {
        "avconvert" if cfg!(target_os = "macos") => PathBuf::from("/usr/bin/avconvert"),
        "mdfind" if cfg!(target_os = "macos") => PathBuf::from("/usr/bin/mdfind"),
        "ffmpeg" => crate::render::ffmpeg().ok_or("ffmpeg absent")?,
        _ => return Err(format!("outil refusé : {name}")),
    };
    let mut c = Command::new(exe);
    c.args(rest).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);
    }
    let o = c.output().map_err(s)?;
    Ok(json!({ "code": o.status.code().unwrap_or(1), "stdout": String::from_utf8_lossy(&o.stdout), "stderr": String::from_utf8_lossy(&o.stderr) }))
}

/// Place gardée pour les copies de travail de Looks ; les plus anciennes partent d'abord.
const WORK_MAX: u64 = 10 << 30;

/// Dossier de travail d'une photo : la copie développée que Looks ouvre (jamais dans les dossiers des photos).
/// La même photo retrouve toujours le même dossier, donc ses réglages de look.
pub fn work_dir(base: &Path, source: &str) -> R<String> {
    prune(base, WORK_MAX);
    let mut n = 0xcbf2_9ce4_8422_2325u64;
    for b in source.bytes() {
        n = (n ^ b as u64).wrapping_mul(0x100_0000_01b3);
    }
    let d = base.join(format!("{n:016x}"));
    fs::create_dir_all(&d).map_err(s)?;
    Ok(d.to_string_lossy().replace('\\', "/"))
}

fn prune(base: &Path, max: u64) {
    let dirs = fs::read_dir(base).into_iter().flatten().flatten();
    let mut v: Vec<_> = dirs.flat_map(|d| fs::read_dir(d.path()).into_iter().flatten().flatten()).filter_map(|e| Some((e.metadata().ok()?, e.path()))).filter(|(m, _)| m.is_file()).filter_map(|(m, p)| Some((m.modified().ok()?, m.len(), p))).collect();
    let mut total: u64 = v.iter().map(|x| x.1).sum();
    v.sort_by_key(|x| x.0);
    for (_, len, p) in v {
        if total <= max {
            break;
        }
        if fs::remove_file(&p).is_ok() {
            total -= len;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn work_copies_are_stable_and_bounded() {
        let b = std::env::temp_dir().join(format!("planche-looks-w-{}", std::process::id()));
        let (x, y) = (work_dir(&b, "/a/1.NEF").unwrap(), work_dir(&b, "/a/2.NEF").unwrap());
        assert_eq!(x, work_dir(&b, "/a/1.NEF").unwrap());
        assert_ne!(x, y);
        let (old, new) = (Path::new(&x).join("1.tif"), Path::new(&y).join("2.tif"));
        fs::write(&old, [0; 80]).unwrap();
        fs::write(&new, [0; 80]).unwrap();
        fs::File::options().write(true).open(&old).unwrap().set_modified(std::time::UNIX_EPOCH).unwrap();
        prune(&b, 200);
        assert!(old.exists() && new.exists());
        prune(&b, 100);
        assert!(!old.exists() && new.exists(), "la plus ancienne part d'abord");
        fs::remove_dir_all(b).unwrap();
    }

    #[test]
    fn reads_writes_and_refuses() {
        let d = std::env::temp_dir().join(format!("planche-looks-{}", std::process::id()));
        let p = d.join("é photo.tif").to_string_lossy().to_string();
        fs_op("mkdir", &d.to_string_lossy(), None).unwrap();
        write(&full(&p).unwrap(), false, b"abcdef").unwrap();
        write(&full(&p).unwrap(), true, b"ghi").unwrap();
        assert_eq!(read(&p, None).unwrap(), b"abcdefghi");
        assert_eq!(read(&p, Some((2, 3))).unwrap(), b"cde");
        assert_eq!(read(&p, Some((7, 99))).unwrap(), b"hi");
        write(&full(&p).unwrap(), false, b"x").unwrap();
        assert_eq!(fs_op("stat", &p, None).unwrap()["size"], 1);
        assert_eq!(fs_op("readdir", &d.to_string_lossy(), None).unwrap()[0]["name"], "é photo.tif");
        assert!(fs_op("drop", &p, None).is_err(), "une vraie photo ne se supprime pas d'ici");
        let q = d.join("v.partiel.mov").to_string_lossy().to_string();
        fs_op("rename", &p, Some(&q)).unwrap();
        fs_op("drop", &q, None).unwrap();
        assert_eq!(fs_op("exists", &q, None).unwrap(), false);
        assert!(full("photo.tif").is_err() && full("~/../x").is_err());
        let t = d.join("x.tif.s8tmp").to_string_lossy().to_string();
        write(&full(&t).unwrap(), false, b"x").unwrap();
        fs_op("drop", &t, None).unwrap();
        assert!(run(&["sh".into(), "-c".into(), "true".into()]).is_err());
        fs::remove_dir_all(d).unwrap();
    }
}

//! Rotation sans perte, comme Bridge, FastStone ou Lightroom : on ne réencode
//! jamais les pixels.
//! - JPEG : on change seulement la balise Orientation de l'EXIF (2 octets).
//! - RAW, HEIC, TIFF, PNG… : l'original n'est jamais touché, l'orientation
//!   est notée dans le XMP « à côté » (tiff:Orientation), que lisent aussi
//!   Lightroom, Bridge et Capture One.

use crate::{render, scan, xmp};
use std::collections::HashSet;
use std::fs;
use std::path::Path;

/// Orientation EXIF -> (quarts de tour horaires, miroir horizontal appliqué d'abord).
const PARTS: [(u8, bool); 9] = [
    (0, false), // 0 : inconnue = normale
    (0, false), // 1 : normale
    (0, true),  // 2 : miroir horizontal
    (2, false), // 3 : 180°
    (2, true),  // 4 : miroir vertical (= miroir puis 180°)
    (3, true),  // 5 : transposée (miroir puis 270°)
    (1, false), // 6 : 90° horaire
    (1, true),  // 7 : transverse (miroir puis 90°)
    (3, false), // 8 : 270° horaire
];

/// Ajoute `quarter_turns_cw` quarts de tour (horaires, négatif = antihoraire)
/// à une orientation EXIF. Le miroir étant appliqué avant la rotation, il
/// suffit d'ajouter les quarts de tour.
pub fn compose(o: u8, quarter_turns_cw: i32) -> u8 {
    let (r, m) = PARTS[if (1..=8).contains(&o) { o as usize } else { 1 }];
    let r = (r as i32 + quarter_turns_cw).rem_euclid(4) as u8;
    (1..=8u8).find(|&x| PARTS[x as usize] == (r, m)).unwrap_or(1)
}

fn ext_of(path: &Path) -> String {
    path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

fn u16_at(b: &[u8], i: usize, le: bool) -> Option<u16> {
    let x: [u8; 2] = b.get(i..i + 2)?.try_into().ok()?;
    Some(if le { u16::from_le_bytes(x) } else { u16::from_be_bytes(x) })
}

fn u32_at(b: &[u8], i: usize, le: bool) -> Option<u32> {
    let x: [u8; 4] = b.get(i..i + 4)?.try_into().ok()?;
    Some(if le { u32::from_le_bytes(x) } else { u32::from_be_bytes(x) })
}

/// Position (dans le fichier) des 2 octets de la balise Orientation de l'IFD0,
/// avec l'ordre des octets (true = II, little endian). None si absente.
fn find_orientation(b: &[u8]) -> Option<(usize, bool)> {
    if b.get(0..2)? != [0xFF, 0xD8] {
        return None;
    }
    let mut i = 2;
    while i + 4 <= b.len() {
        if b[i] != 0xFF {
            return None;
        }
        let m = b[i + 1];
        if m == 0xFF {
            i += 1; // octets de remplissage
            continue;
        }
        if m == 0xDA || m == 0xD9 {
            return None; // début de l'image : pas d'EXIF avant
        }
        if (0xD0..=0xD7).contains(&m) || m == 0x01 {
            i += 2;
            continue;
        }
        let len = u16_at(b, i + 2, false)? as usize;
        let seg = i + 4;
        let end = i + 2 + len;
        if len < 2 || end > b.len() {
            return None;
        }
        if m == 0xE1 && b.get(seg..seg + 6) == Some(b"Exif\0\0") {
            let t = seg + 6; // en-tête TIFF
            let le = match b.get(t..t + 4)? {
                [b'I', b'I', 42, 0] => true,
                [b'M', b'M', 0, 42] => false,
                _ => return None,
            };
            let ifd = t + u32_at(b, t + 4, le)? as usize;
            let n = u16_at(b, ifd, le)? as usize;
            for k in 0..n {
                let e = ifd + 2 + k * 12;
                if e + 12 > end {
                    return None;
                }
                if u16_at(b, e, le)? == 0x0112 {
                    // SHORT, 1 valeur, rangée dans les 2 premiers octets du champ valeur.
                    return (u16_at(b, e + 2, le)? == 3 && u32_at(b, e + 4, le)? == 1).then_some((e + 8, le));
                }
            }
            return None;
        }
        i = end;
    }
    None
}

/// Orientation EXIF d'un JPEG (None si la balise manque).
pub fn jpeg_orientation(b: &[u8]) -> Option<u8> {
    let (at, le) = find_orientation(b)?;
    let o = u16_at(b, at, le)?;
    Some(if (1..=8).contains(&o) { o as u8 } else { 1 })
}

/// Change la balise Orientation directement dans le fichier : 2 octets réécrits en place,
/// la taille ne change pas. Le fichier garde ses droits, ses attributs (étiquettes Finder…),
/// sa date de création et ses liens ; un lien symbolique tourne bien l'original.
fn patch_jpeg_orientation(path: &Path, b: &[u8], o: u8) -> std::io::Result<bool> {
    use std::io::{Seek, SeekFrom, Write};
    let Some((at, le)) = find_orientation(b) else { return Ok(false) };
    let v = if le { (o as u16).to_le_bytes() } else { (o as u16).to_be_bytes() };
    if fs::metadata(path)?.permissions().readonly() {
        // Fichier protégé en écriture : on n'y touche pas.
        return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "fichier en lecture seule"));
    }
    let date = fs::metadata(path)?.modified().ok();
    let mut f = fs::OpenOptions::new().write(true).open(path)?;
    f.seek(SeekFrom::Start(at as u64))?;
    f.write_all(&v)?;
    crate::fsops::flush(&f)?;
    // Tourner n'est pas retoucher : la photo garde sa date, qui la distingue d'un export. Deux secondes
    // de plus, pour que les aperçus gardés en mémoire (chemin et date) soient refaits.
    if let Some(t) = date.and_then(|t| t.checked_add(std::time::Duration::from_secs(2))) {
        let _ = f.set_modified(t);
    }
    Ok(true)
}

/// Tourne un fichier. `done` : XMP déjà tournés dans cet appel (un RAW et son
/// JPEG partagent le même XMP : on ne le tourne qu'une fois).
fn rotate_one(path: &Path, turns: i32, done: &mut HashSet<std::path::PathBuf>) -> Result<(), String> {
    let kind = scan::kind_of(&ext_of(path));
    match kind {
        Some("video") => return Err("Les vidéos ne se tournent pas ici.".into()),
        None => return Err("Ce type de fichier ne se tourne pas.".into()),
        _ => {}
    }
    if !path.is_file() {
        return Err("Fichier introuvable.".into());
    }
    let sc = xmp::sidecar(path);
    let via_xmp = |done: &mut HashSet<std::path::PathBuf>, base: u8| -> Result<(), String> {
        if !done.insert(sc.clone()) {
            return Ok(());
        }
        render::forget(path);
        xmp::set_orientation(path, compose(base, turns)).map_err(|e| format!("Impossible d'écrire le XMP : {e}"))
    };
    let is_jpeg = matches!(ext_of(path).as_str(), "jpg" | "jpeg" | "jfif");
    // Déjà tournée par le XMP : on continue dans le XMP, c'est lui qui compte.
    if let Some(o) = xmp::orientation(path) {
        return via_xmp(done, o);
    }
    if is_jpeg {
        let b = fs::read(path).map_err(|e| format!("Lecture impossible : {e}"))?;
        if let Some(o) = jpeg_orientation(&b) {
            render::forget(path);
            patch_jpeg_orientation(path, &b, compose(o, turns)).map_err(|e| format!("Écriture impossible : {e}"))?;
            return Ok(());
        }
        // Pas de balise Orientation : pas de réencodage, on passe par le XMP.
        return via_xmp(done, 1);
    }
    via_xmp(done, render::file_orientation(path))
}

/// Tourne des photos sans perte de `quarter_turns_cw` quarts de tour
/// (1 = 90° horaire, -1 ou 3 = 90° antihoraire, 2 = 180°).
/// Renvoie les échecs : (chemin, message en français).
pub fn rotate(paths: &[String], quarter_turns_cw: i32) -> Vec<(String, String)> {
    let turns = quarter_turns_cw.rem_euclid(4);
    let mut done = HashSet::new();
    let mut fails = Vec::new();
    if turns == 0 {
        return fails;
    }
    for p in paths {
        if let Err(e) = rotate_one(Path::new(p), turns, &mut done) {
            fails.push((p.clone(), e));
        }
    }
    fails
}

#[cfg(test)]
mod tests {
    use super::*;

    /// JPEG minimal : SOI, APP1 Exif (IFD0 avec une balise avant Orientation), SOS, EOI.
    fn jpeg(le: bool, o: Option<u16>) -> Vec<u8> {
        let w16 = |v: u16| if le { v.to_le_bytes() } else { v.to_be_bytes() };
        let w32 = |v: u32| if le { v.to_le_bytes() } else { v.to_be_bytes() };
        let mut t = Vec::new();
        t.extend_from_slice(if le { b"II" } else { b"MM" });
        t.extend_from_slice(&w16(42));
        t.extend_from_slice(&w32(8));
        let entries: Vec<(u16, u16, u32, [u8; 4])> = {
            let mut v = vec![(0x010F, 2, 4, *b"Nik\0")]; // Make
            if let Some(o) = o {
                let mut val = [0u8; 4];
                val[..2].copy_from_slice(&w16(o));
                v.push((0x0112, 3, 1, val));
            }
            v
        };
        t.extend_from_slice(&w16(entries.len() as u16));
        for (tag, ty, n, val) in entries {
            t.extend_from_slice(&w16(tag));
            t.extend_from_slice(&w16(ty));
            t.extend_from_slice(&w32(n));
            t.extend_from_slice(&val);
        }
        t.extend_from_slice(&w32(0));
        let mut b = vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 0, 0]; // APP0 vide avant l'EXIF
        b.extend_from_slice(&[0xFF, 0xE1]);
        b.extend_from_slice(&((t.len() + 8) as u16).to_be_bytes());
        b.extend_from_slice(b"Exif\0\0");
        b.extend_from_slice(&t);
        b.extend_from_slice(&[0xFF, 0xDA, 0, 2, 1, 2, 3, 0xFF, 0xD9]);
        b
    }

    fn tmp_dir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("planche_rotate_{tag}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn composition_table() {
        for o in 1..=8u8 {
            // 4 x 90° = identité ; 90° puis -90° = identité ; 2 x 180° = identité.
            let mut x = o;
            for _ in 0..4 {
                x = compose(x, 1);
            }
            assert_eq!(x, o);
            assert_eq!(compose(compose(o, 1), -1), o);
            assert_eq!(compose(compose(o, 2), 2), o);
            assert_eq!(compose(o, 3), compose(o, -1));
            // Le miroir reste un miroir.
            assert_eq!(matches!(compose(o, 1), 2 | 4 | 5 | 7), matches!(o, 2 | 4 | 5 | 7));
        }
        assert_eq!(compose(1, 1), 6);
        assert_eq!(compose(6, 1), 3);
        assert_eq!(compose(3, 1), 8);
        assert_eq!(compose(8, 1), 1);
        assert_eq!(compose(1, -1), 8);
        assert_eq!(compose(2, 1), 7);
        assert_eq!(compose(7, 1), 4);
        assert_eq!(compose(4, 1), 5);
        assert_eq!(compose(5, 1), 2);
        assert_eq!(compose(0, 1), 6);
    }

    /// La table suit bien ce que fait la bibliothèque image (apply_orientation).
    #[test]
    fn composition_matches_pixels() {
        use image::{metadata::Orientation, DynamicImage, RgbImage};
        let mut src = RgbImage::new(3, 2);
        for (i, p) in src.pixels_mut().enumerate() {
            *p = image::Rgb([i as u8 * 30, 0, 0]);
        }
        let src = DynamicImage::ImageRgb8(src);
        for o in 1..=8u8 {
            let mut a = src.clone();
            a.apply_orientation(Orientation::from_exif(o).unwrap());
            a.apply_orientation(Orientation::Rotate90);
            let mut b = src.clone();
            b.apply_orientation(Orientation::from_exif(compose(o, 1)).unwrap());
            assert_eq!(a.to_rgb8(), b.to_rgb8(), "orientation {o}");
        }
    }

    #[test]
    fn jpeg_exif_both_byte_orders() {
        let d = tmp_dir("jpeg");
        for le in [true, false] {
            let p = d.join(format!("IMG_{le}.JPG"));
            let orig = jpeg(le, Some(1));
            fs::write(&p, &orig).unwrap();
            let ps = vec![p.to_string_lossy().into_owned()];
            assert!(rotate(&ps, 1).is_empty());
            let b = fs::read(&p).unwrap();
            assert_eq!(jpeg_orientation(&b), Some(6));
            assert_eq!(b.len(), orig.len());
            assert_eq!(orig.iter().zip(&b).filter(|(x, y)| x != y).count(), 1, "seul l'octet utile change");
            assert!(rotate(&ps, -1).is_empty());
            assert_eq!(fs::read(&p).unwrap(), orig);
            assert!(rotate(&ps, 2).is_empty());
            assert_eq!(jpeg_orientation(&fs::read(&p).unwrap()), Some(3));
            assert!(!xmp::sidecar(&p).exists());
        }
        let _ = fs::remove_dir_all(&d);
    }

    /// Une photo de l'appareil tournée des semaines après garde sa date : ce n'est pas une retouche.
    #[test]
    fn a_rotated_camera_jpeg_keeps_its_date() {
        use std::time::{Duration, SystemTime};
        let d = tmp_dir("date");
        let t = SystemTime::UNIX_EPOCH + Duration::from_secs(1_780_000_000);
        for (n, b) in [("DSC_0001.NEF", b"raw".to_vec()), ("DSC_0001.JPG", jpeg(true, Some(1)))] {
            fs::write(d.join(n), b).unwrap();
            fs::File::options().write(true).open(d.join(n)).unwrap().set_modified(t).unwrap();
        }
        assert!(rotate(&[d.join("DSC_0001.JPG").to_string_lossy().into_owned()], 1).is_empty());
        let after = fs::metadata(d.join("DSC_0001.JPG")).unwrap().modified().unwrap().duration_since(t).unwrap();
        assert!(after > Duration::ZERO && after < Duration::from_secs(60), "aperçus refaits, date gardée : {after:?}");
        assert_eq!(crate::clients::exports_inside(d.to_str().unwrap()).unwrap().files, 0);
        let _ = fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn jpeg_rotation_keeps_mode_and_follows_symlink() {
        use std::os::unix::fs::PermissionsExt;
        let d = tmp_dir("mode");
        let p = d.join("IMG.JPG");
        fs::write(&p, jpeg(true, Some(1))).unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(0o600)).unwrap();
        let link = d.join("lien.JPG");
        std::os::unix::fs::symlink(&p, &link).unwrap();
        assert!(rotate(&[link.to_string_lossy().into_owned()], 1).is_empty());
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "le lien reste un lien");
        assert_eq!(jpeg_orientation(&fs::read(&p).unwrap()), Some(6), "l'original est tourné");
        assert_eq!(fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn jpeg_without_orientation_uses_xmp() {
        let d = tmp_dir("noexif");
        let p = d.join("SCAN.jpg");
        let orig = jpeg(true, None);
        fs::write(&p, &orig).unwrap();
        let ps = vec![p.to_string_lossy().into_owned()];
        assert!(rotate(&ps, 1).is_empty());
        assert_eq!(fs::read(&p).unwrap(), orig, "le JPEG n'est pas touché");
        assert_eq!(xmp::orientation(&p), Some(6));
        assert!(rotate(&ps, 1).is_empty());
        assert_eq!(xmp::orientation(&p), Some(3));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn raw_and_pair_share_one_xmp() {
        let d = tmp_dir("raw");
        let raw = d.join("DSC_0001.NEF");
        let fake = b"pas un vrai RAW".to_vec();
        fs::write(&raw, &fake).unwrap();
        let png = d.join("logo.png");
        image::RgbImage::new(4, 2).save(&png).unwrap();
        let png_bytes = fs::read(&png).unwrap();
        let ps = vec![raw.to_string_lossy().into_owned(), png.to_string_lossy().into_owned()];
        assert!(rotate(&ps, -1).is_empty());
        assert_eq!(fs::read(&raw).unwrap(), fake);
        assert_eq!(fs::read(&png).unwrap(), png_bytes);
        assert_eq!(xmp::orientation(&raw), Some(8));
        assert_eq!(xmp::orientation(&png), Some(8));
        // RAW + JPEG du même nom : un seul XMP, tourné une seule fois.
        let jpg = d.join("DSC_0001.JPG");
        fs::write(&jpg, jpeg(false, Some(1))).unwrap();
        let ps = vec![raw.to_string_lossy().into_owned(), jpg.to_string_lossy().into_owned()];
        assert!(rotate(&ps, 1).is_empty());
        assert_eq!(xmp::orientation(&raw), Some(1));
        // Vidéo et fichier absent : message clair.
        let f = rotate(&[d.join("C0001.MP4").to_string_lossy().into_owned(), d.join("X.NEF").to_string_lossy().into_owned()], 1);
        assert_eq!(f.len(), 2);
        let _ = fs::remove_dir_all(&d);
    }
}

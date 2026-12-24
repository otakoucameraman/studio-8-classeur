//! Photos RAW pour Looks : décodage en pleine définition, rendu neutre, copie de travail TIFF 16 bits.
//! L'original n'est jamais modifié.

use crate::{export, render, scan, xmp};
use half::f16;
use image::{DynamicImage, ImageDecoder, ImageReader};
use rayon::prelude::*;
use std::fs;
use std::io::Cursor;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};

type R<T> = Result<T, String>;
type Px = [f16; 3];

/// Fichiers laissés à côté des photos par les onglets Développer et Retouche (retirés après la 0.1.54) :
/// plus lus, mais ils suivent toujours leur photo quand on la copie, la déplace ou la renomme.
pub fn sidecar(path: &Path) -> PathBuf {
    beside(path, ".s8dev")
}
pub fn store_path(path: &Path) -> PathBuf {
    beside(path, ".s8ia")
}
fn beside(path: &Path, end: &str) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(end);
    PathBuf::from(s)
}

/// Photo en lumière linéaire (primaires sRGB), déjà remise à l'endroit.
struct Img {
    w: usize,
    h: usize,
    px: Vec<Px>,
    /// Vrai RAW décodé ; sinon image déjà développée (JPEG, TIFF, aperçu de l'appareil).
    raw: bool,
    /// Luminosité à appliquer pour retrouver celle de l'aperçu de l'appareil.
    gain: f32,
    note: String,
}

// ---------- courbe de base ----------

const CURVE_N: f32 = 1.32;

/// Le gris moyen reste à 18 % ; le blanc du capteur (`white`) devient blanc.
fn curve(x: f32, white: f32) -> f32 {
    let (w, m) = (white.max(1.0).powf(CURVE_N), 0.18f32.powf(CURVE_N));
    let s = 0.82 * m / (0.18 - m / w);
    let a = x.max(0.0).powf(CURVE_N);
    (1.0 + s / w) * a / (a + s)
}

// ---------- décodage ----------

fn mul(a: [[f32; 3]; 3], b: [[f32; 3]; 3]) -> [[f32; 3]; 3] {
    let mut o = [[0.0; 3]; 3];
    for i in 0..3 {
        for j in 0..3 {
            o[i][j] = (0..3).map(|k| a[i][k] * b[k][j]).sum();
        }
    }
    o
}

fn inv(m: [[f32; 3]; 3]) -> [[f32; 3]; 3] {
    let c = |a: usize, b: usize, d: usize, e: usize| m[a][b] * m[d][e] - m[a][e] * m[d][b];
    let det = m[0][0] * c(1, 1, 2, 2) - m[0][1] * c(1, 0, 2, 2) + m[0][2] * c(1, 0, 2, 1);
    if det.abs() < 1e-9 {
        return [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    }
    let k = 1.0 / det;
    [
        [c(1, 1, 2, 2) * k, -c(0, 1, 2, 2) * k, c(0, 1, 1, 2) * k],
        [-c(1, 0, 2, 2) * k, c(0, 0, 2, 2) * k, -c(0, 0, 1, 2) * k],
        [c(1, 0, 2, 1) * k, -c(0, 0, 2, 1) * k, c(0, 0, 1, 1) * k],
    ]
}

const RGB2XYZ: [[f32; 3]; 3] = [[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]];

fn decode_raw(path: &Path) -> R<Img> {
    use rawler::imgop::develop::{Intermediate, ProcessingStep as S, RawDevelop};
    use rawler::imgop::xyz::Illuminant;
    // Le décodeur s'arrête net sur certains fichiers inconnus : on ne laisse pas tomber l'application.
    let (wb, mat, im) = catch_unwind(AssertUnwindSafe(|| -> R<_> {
        let mut raw = rawler::decode_file(path).map_err(|e| e.to_string())?;
        // RAW réduits (sRAW, M-RAW) : le noir est parfois déjà retiré par le décodeur. S'il y a
        // vraiment des points bien au-dessous du « noir », on ne le retire pas une deuxième fois.
        if raw.cpp == 3 {
            let black = raw.blacklevel.as_vec().into_iter().fold(0f32, f32::max);
            let low = { let v = raw.data.as_f32(); v.iter().filter(|x| **x < black * 0.6).count() * 300 > v.len() };
            if black > 0.0 && low {
                raw.blacklevel.levels.iter_mut().for_each(|x| *x = rawler::formats::tiff::Rational::new(0, 1));
            }
        }
        let im = RawDevelop::new_with(&[S::Rescale, S::Demosaic, S::FujiRotate, S::CropActiveArea, S::CropDefault])
            .develop_intermediate(&raw)
            .map_err(|e| e.to_string())?;
        let mat = [Illuminant::D65, Illuminant::Daylight, Illuminant::D55, Illuminant::D50, Illuminant::D75, Illuminant::Flash, Illuminant::A]
            .iter()
            .find_map(|i| raw.color_matrix.get(i))
            .filter(|m| m.len() == 9)
            .cloned();
        Ok((raw.wb_coeffs, mat, im))
    }))
    .map_err(|_| "RAW non reconnu".to_string())??;
    let (w, h, cam): (usize, usize, Vec<[f32; 3]>) = match im {
        Intermediate::ThreeColor(p) => (p.width, p.height, p.data),
        Intermediate::Monochrome(p) => (p.width, p.height, p.data.iter().map(|v| [*v; 3]).collect()),
        Intermediate::FourColor(_) => return Err("capteur à quatre couleurs".into()),
    };
    if w < 16 || h < 16 || cam.len() != w * h {
        return Err("RAW illisible".into());
    }
    let wb = if wb[..3].iter().all(|v| v.is_finite() && *v > 0.0) { [wb[0] / wb[1], 1.0, wb[2] / wb[1]] } else { [1.0; 3] };
    let m = match mat {
        Some(m) => {
            let mut c = mul([[m[0], m[1], m[2]], [m[3], m[4], m[5]], [m[6], m[7], m[8]]], RGB2XYZ);
            for r in c.iter_mut() {
                let t: f32 = r.iter().sum();
                r.iter_mut().for_each(|v| *v /= if t.abs() < 1e-6 { 1.0 } else { t });
            }
            inv(c)
        }
        None => [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
    };
    let ss = |a: f32, b: f32, x: f32| {
        let t = ((x - a) / (b - a)).clamp(0.0, 1.0);
        t * t * (3.0 - 2.0 * t)
    };
    let px = cam
        .par_iter()
        .map(|c| {
            let mut v = [c[0].max(0.0) * wb[0], c[1].max(0.0), c[2].max(0.0) * wb[2]];
            let (lo, hi) = (c[0].min(c[1]).min(c[2]), c[0].max(c[1]).max(c[2]));
            if hi > 0.9 {
                // Hautes lumières : le vert sature le premier ; on le reconstruit d'après les deux autres,
                // puis on va vers le blanc neutre quand tout est saturé (pas de ciel magenta).
                let g = ss(0.9, 0.99, c[1]);
                v[1] += g * ((v[0] + v[2]) * 0.5 - v[1]).max(0.0);
                let a = ss(0.8, 0.99, lo);
                let k = v[0].max(v[1]).max(v[2]);
                v.iter_mut().for_each(|x| *x += a * (k - *x));
            }
            let o = |r: [f32; 3]| f16::from_f32(r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
            [o(m[0]), o(m[1]), o(m[2])]
        })
        .collect();
    Ok(Img { w, h, px, raw: true, gain: 1.0, note: String::new() })
}

/// Profil couleur : gamma et primaires des profils courants (Capture One, Photoshop).
fn profile_of(icc: Option<Vec<u8>>) -> (Option<f32>, Option<[[f32; 3]; 3]>) {
    let Some(b) = icc else { return (None, None) };
    // Le nom est écrit en ASCII ou en UTF-16 : on compare sans les zéros.
    let t: Vec<u8> = b.into_iter().filter(|c| *c != 0).collect();
    let has = |n: &[u8]| t.windows(n.len()).any(|w| w.eq_ignore_ascii_case(n));
    if has(b"Adobe RGB") {
        (Some(2.19921875), Some([[1.3983559, -0.3983559, 0.0], [0.0, 1.0, 0.0], [0.0, -0.0429290, 1.0429290]]))
    } else if has(b"ProPhoto") {
        (Some(1.8), Some([[2.0341926, -0.7274198, -0.3067655], [-0.2288107, 1.2317292, -0.0029216], [-0.0085649, -0.1532726, 1.1618390]]))
    } else if has(b"Display P3") {
        (None, Some([[1.2249401, -0.2249404, 0.0], [-0.0420569, 1.0420571, 0.0], [-0.0196376, -0.0786361, 1.0982735]]))
    } else {
        (None, None)
    }
}

fn linear(v: f32, g: Option<f32>) -> f32 {
    match g {
        Some(g) => v.powf(g),
        None if v <= 0.04045 => v / 12.92,
        None => ((v + 0.055) / 1.055).powf(2.4),
    }
}

fn from_image(img: DynamicImage, icc: Option<Vec<u8>>) -> Img {
    let (g, m) = profile_of(icc);
    let deep = matches!(img, DynamicImage::ImageRgb16(_) | DynamicImage::ImageRgba16(_) | DynamicImage::ImageLuma16(_) | DynamicImage::ImageLumaA16(_));
    let (w, h) = (img.width() as usize, img.height() as usize);
    let conv = |p: [f32; 3]| -> Px {
        let p = match m {
            Some(m) => [0, 1, 2].map(|i| m[i][0] * p[0] + m[i][1] * p[1] + m[i][2] * p[2]),
            None => p,
        };
        p.map(f16::from_f32)
    };
    let px = if deep {
        let t: Vec<f32> = (0..65536).map(|i| linear(i as f32 / 65535.0, g)).collect();
        img.into_rgb16().into_raw().par_chunks_exact(3).map(|c| conv([t[c[0] as usize], t[c[1] as usize], t[c[2] as usize]])).collect()
    } else {
        let t: Vec<f32> = (0..256).map(|i| linear(i as f32 / 255.0, g)).collect();
        img.into_rgb8().into_raw().par_chunks_exact(3).map(|c| conv([t[c[0] as usize], t[c[1] as usize], t[c[2] as usize]])).collect()
    };
    Img { w, h, px, raw: false, gain: 1.0, note: String::new() }
}

/// Remet l'image à l'endroit (valeurs EXIF 1 à 8).
fn orient(i: Img, o: u8) -> Img {
    if !(2..=8).contains(&o) {
        return i;
    }
    let (w, h) = (i.w, i.h);
    let (nw, nh) = if o >= 5 { (h, w) } else { (w, h) };
    let mut px = vec![[f16::ZERO; 3]; nw * nh];
    px.par_chunks_exact_mut(nw).enumerate().for_each(|(y, row)| {
        for (x, d) in row.iter_mut().enumerate() {
            let (sx, sy) = match o {
                2 => (w - 1 - x, y),
                3 => (w - 1 - x, h - 1 - y),
                4 => (x, h - 1 - y),
                5 => (y, x),
                6 => (y, h - 1 - x),
                7 => (w - 1 - y, h - 1 - x),
                _ => (w - 1 - y, x),
            };
            *d = i.px[sy * w + sx];
        }
    });
    Img { w: nw, h: nh, px, ..i }
}

fn lum(p: [f32; 3]) -> f32 {
    0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
}

/// Réduit l'image (moyenne des pixels, en lumière linéaire) pour que le grand côté fasse `edge` au plus.
fn reduce(i: &Img, edge: usize) -> (usize, usize, Vec<Px>) {
    let m = i.w.max(i.h);
    if m <= edge {
        return (i.w, i.h, i.px.clone());
    }
    let (nw, nh) = ((i.w * edge / m).max(1), (i.h * edge / m).max(1));
    let mut out = vec![[f16::ZERO; 3]; nw * nh];
    let k = i.w as f32 / nw as f32;
    let kh = i.h as f32 / nh as f32;
    out.par_chunks_exact_mut(nw).enumerate().for_each(|(y, row)| {
        let (y0, y1) = (y as f32 * kh, (y + 1) as f32 * kh);
        for (x, d) in row.iter_mut().enumerate() {
            let (x0, x1) = (x as f32 * k, (x + 1) as f32 * k);
            let (mut a, mut n) = ([0f32; 3], 0f32);
            for sy in y0 as usize..(y1.ceil() as usize).min(i.h) {
                let wy = (y1.min(sy as f32 + 1.0) - y0.max(sy as f32)).max(0.0);
                for sx in x0 as usize..(x1.ceil() as usize).min(i.w) {
                    let ww = wy * (x1.min(sx as f32 + 1.0) - x0.max(sx as f32)).max(0.0);
                    let p = i.px[sy * i.w + sx];
                    for c in 0..3 {
                        a[c] += p[c].to_f32() * ww;
                    }
                    n += ww;
                }
            }
            *d = a.map(|v| f16::from_f32(v / n.max(1e-6)));
        }
    });
    (nw, nh, out)
}

/// Luminosité de départ d'un RAW : celle de l'aperçu fabriqué par l'appareil.
fn match_camera(i: &Img, path: &Path) -> f32 {
    let Ok(j) = render::load(path, 400) else { return 1.0 };
    let j = j.thumbnail(400, 400).into_rgb8();
    let target = j.pixels().map(|p| lum([0, 1, 2].map(|c| p.0[c] as f32 / 255.0))).sum::<f32>() / (j.width() * j.height()).max(1) as f32;
    let (_, _, s) = reduce(i, 400);
    let l: Vec<f32> = s.iter().map(|p| lum(p.map(f16::to_f32)).max(0.0)).collect();
    let mean = |g: f32| l.iter().map(|v| curve(v * g, g * 1.3).min(1.0).powf(1.0 / 2.2)).sum::<f32>() / l.len().max(1) as f32;
    let (mut a, mut b) = (-3.0f32, 6.0f32);
    for _ in 0..24 {
        let m = (a + b) / 2.0;
        if mean(m.exp2()) < target { a = m } else { b = m }
    }
    ((a + b) / 2.0).exp2()
}

fn decode(path: &Path) -> R<Img> {
    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    match scan::kind_of(&ext) {
        Some("raw") => match decode_raw(path) {
            Ok(i) => {
                let mut i = orient(i, xmp::orientation(path).unwrap_or_else(|| render::file_orientation(path)));
                i.gain = match_camera(&i, path);
                Ok(i)
            }
            Err(e) => {
                let mut i = from_image(render::load(path, 0)?, None);
                i.note = format!("Ce RAW n'est pas encore lisible en entier ({e}). Je travaille sur l'aperçu de l'appareil : moins de marge dans les hautes lumières et les ombres.");
                Ok(i)
            }
        },
        Some("image") => {
            let open = || -> R<Img> {
                let mut r = ImageReader::open(path).and_then(|r| r.with_guessed_format()).map_err(|e| e.to_string())?;
                r.no_limits();
                let mut d = r.into_decoder().map_err(|e| e.to_string())?;
                let o = xmp::orientation(path).unwrap_or_else(|| d.orientation().map(|o| o.to_exif()).unwrap_or(1));
                let icc = d.icc_profile().ok().flatten();
                Ok(orient(from_image(DynamicImage::from_decoder(d).map_err(|e| e.to_string())?, icc), o))
            };
            open().or_else(|e| render::load(path, 0).map(|i| from_image(i, None)).map_err(|_| e))
        }
        Some("psd") => Ok(from_image(render::load(path, 0)?, None)),
        _ => Err("Ce fichier n'est pas une photo.".into()),
    }
}

// ---------- rendu neutre ----------

/// Lumière linéaire -> valeurs d'écran sRGB (0 à 1) : la courbe de base, puis les couleurs trop vives ramenées sans virer.
fn shown(p: [f32; 3], raw: bool, gain: f32) -> [f32; 3] {
    let mut y = p.map(|v| v.max(0.0));
    if raw {
        let (c, white) = (p.map(|v| v * gain), gain * 1.3);
        // Entre une courbe par couleur (naturel) et une courbe sur la lumière seule (couleurs gardées).
        let l = lum(c).max(1e-6);
        let k = curve(l, white) / l;
        y = c.map(|v| (curve(v, white) + 0.35 * (v * k - curve(v, white))).max(0.0));
        let (mx, l) = (y[0].max(y[1]).max(y[2]), lum(y).min(1.0));
        if mx > 1.0 {
            y = y.map(|v| l + (v - l) * ((1.0 - l) / (mx - l).max(1e-5)).min(1.0));
        }
    }
    y.map(|v| {
        let v = v.clamp(0.0, 1.0);
        if v < 0.0031308 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 }
    })
}

const SRGB: &[u8] = include_bytes!("../assets/sRGB.icc");

/// Date de modification, en millisecondes.
fn stamp(p: &Path) -> Option<u64> {
    Some(fs::metadata(p).ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64)
}

/// Copie de travail de `source` pour Looks (TIFF 16 bits) dans `dest`. `replace` : copie déjà faite et sa
/// date ; réécrite sur place si personne ne l'a touchée depuis, laissée telle quelle sinon.
/// Renvoie son chemin, et une remarque quand le RAW n'a pu être lu en entier.
pub fn copy(source: &Path, dest: &Path, replace: Option<(String, u64)>) -> R<(String, String)> {
    if !source.exists() {
        return Err("La photo est introuvable : le disque est-il branché ?".into());
    }
    // Une photo décodée à la fois : la mémoire reste raisonnable.
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _g = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let i = decode(source)?;
    let mut v = vec![0u16; i.px.len() * 3];
    v.par_chunks_exact_mut(3).zip(i.px.par_iter()).for_each(|(d, p)| {
        let e = shown(p.map(f16::to_f32), i.raw, i.gain);
        (0..3).for_each(|c| d[c] = (e[c] * 65535.0).round() as u16);
    });
    let (w, h, note) = (i.w as u32, i.h as u32, i.note);
    drop(i.px);
    let img = DynamicImage::ImageRgb16(image::ImageBuffer::from_raw(w, h, v).ok_or("image incomplète")?);
    let mut buf = Cursor::new(Vec::new());
    let mut e = image::codecs::tiff::TiffEncoder::new(&mut buf);
    let _ = image::ImageEncoder::set_icc_profile(&mut e, SRGB.to_vec());
    img.write_with_encoder(e).map_err(|e| e.to_string())?;
    fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    let mine = replace.and_then(|(p, t)| {
        let p = PathBuf::from(p);
        (p.extension().is_some_and(|e| e == "tif") && p.parent() == Some(dest) && stamp(&p) == Some(t)).then_some(p)
    });
    let stem = source.file_stem().ok_or("nom de photo incorrect")?.to_string_lossy();
    let t = mine.unwrap_or_else(|| export::unique(dest.join(format!("{stem}.tif"))));
    // Écrit à côté puis échangé : une panne au milieu laisse l'ancienne copie entière.
    let part = t.with_extension("partiel.tif");
    fs::write(&part, buf.into_inner()).and_then(|_| fs::rename(&part, &t)).map_err(|e| {
        let _ = fs::remove_file(&part);
        e.to_string()
    })?;
    Ok((t.to_string_lossy().replace('\\', "/"), note))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("s8raw-{n}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// Réécrite sur place tant que personne n'y a touché, jamais sinon ; mêmes couleurs que la photo.
    #[test]
    fn copy_keeps_colors_and_is_replaced_only_when_untouched() {
        let d = tmp("copy");
        let (src, out) = (d.join("A.png"), d.join("out"));
        image::RgbImage::from_fn(40, 20, |x, _| image::Rgb(if x < 20 { [200, 30, 90] } else { [0, 255, 12] })).save(&src).unwrap();
        let a = copy(&src, &out, None).unwrap().0;
        let i = image::open(&a).unwrap();
        assert!(matches!(i, DynamicImage::ImageRgb16(_)) && (i.width(), i.height()) == (40, 20));
        for (x, want) in [(5, [200, 30, 90]), (30, [0, 255, 12])] {
            let p = i.to_rgb8().get_pixel(x, 5).0;
            assert!((0..3).all(|c| (p[c] as i32 - want[c]).abs() <= 1), "{p:?}");
        }
        let t = stamp(Path::new(&a)).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(15));
        assert_eq!(copy(&src, &out, Some((a.clone(), t))).unwrap().0, a);
        let b = copy(&src, &out, Some((a.clone(), t))).unwrap().0;
        assert!(b.ends_with("A-1.tif"), "{b}");
        assert_eq!(fs::read_dir(&out).unwrap().count(), 2);
        assert!(copy(&d.join("absente.NEF"), &out, None).is_err());
        let _ = fs::remove_dir_all(&d);
    }

    /// Rendu relevé dans l'ancien onglet Développer (réglages à zéro, luminosité 1,7) : un RAW garde le même aspect.
    #[test]
    fn raw_look_is_unchanged() {
        for (p, want) in [
            ([0.104565, 0.179898, 0.263445], [117, 152, 179]),
            ([0.0845561, 0.27072, 0.22463], [105, 180, 167]),
            ([0.207056, 0.400702, 0.145275], [160, 206, 136]),
            ([0.00384274, 0.0100372, 0.0109336], [10, 24, 26]),
            ([0.00272467, 0.00387071, 0.00226627], [6, 9, 5]),
            ([0.0304497, 0.0290833, 0.0162194], [56, 54, 37]),
            ([0.24576, 0.234782, 0.356288], [173, 170, 200]),
            ([0.0862428, -0.00153597, 0.069388], [100, 0, 89]),
            ([1.09093, 0.515517, 0.772144], [255, 219, 238]),
            ([0.0833205, 0.235934, 0.0772752], [104, 171, 100]),
            ([0.0304095, 0.0144643, 0.0190501], [54, 33, 40]),
            ([0.0448344, 0.0237891, 0.00708083], [70, 48, 20]),
            ([0.00419726, 0.000798961, 0.00224161], [9, 1, 4]),
            ([0.015037, 0.0389528, 0.0257167], [36, 65, 51]),
            ([0.714446, 0.795011, 0.159871], [234, 241, 136]),
            ([0.0338098, 0.0416269, 0.0226047], [60, 68, 47]),
            ([0.712569, 1.35643, 2.14104], [252, 253, 255]),
            ([0.00171039, 0.0017301, 0.00118891], [3, 3, 2]),
            ([0.124124, 0.270444, 0.328586], [127, 180, 194]),
            ([0.00560954, 0.00642135, 0.00789894], [14, 16, 19]),
            ([0.0715538, -0.00605803, 0.071926], [90, 0, 90]),
            ([0.313086, 0.68836, 0.261987], [183, 237, 171]),
            ([0.0222334, 0.00609076, 0.0181057], [43, 16, 38]),
            ([0.754149, 0.91632, 0.59225], [234, 246, 219]),
            ([0.00284646, 0.00738952, 0.0124038], [7, 18, 28]),
            ([0.235952, 0.183168, 0.231283], [171, 153, 170]),
            ([0.0784803, 0.201454, 0.1016], [101, 160, 116]),
            ([0.0230183, 0.0408319, 0.0247194], [47, 67, 50]),
            ([0.0056157, 0.00313596, 0.00808862], [14, 7, 19]),
            ([0.213815, 0.312377, 0.304028], [163, 190, 188]),
            ([0.0397184, 0.0180605, 0.0655282], [65, 40, 87]),
            ([-4.13893e-05, 0.00111769, 0.000510801], [0, 2, 1]),
            ([0.00441465, 0.0041288, 0.00409139], [10, 10, 10]),
            ([0.00595612, 0.0103091, -0.000191819], [15, 25, 0]),
            ([0.0295036, 0.0097635, 0.0104004], [53, 24, 26]),
            ([0.944791, 2.06535, 1.06538], [255, 255, 255]),
            ([0.0106669, 0.0138792, 0.0106866], [26, 32, 26]),
            ([-0.00565312, 0.0809291, 0.25988], [0, 101, 176]),
            ([0.0435313, 0.0365994, 0.0602492], [70, 63, 84]),
            ([0.0645219, 0.075996, 0.075963], [90, 98, 98]),
            ([0.0206208, 0.0205851, 0.0145634], [43, 43, 34]),
            ([0.515915, 0.236611, 0.679671], [225, 169, 245]),
            ([2.01858, 0.326581, 1.01414], [255, 210, 235]),
            ([0.00713344, 0.00302768, 0.00751574], [17, 7, 18]),
            ([2.47172, 1.63335, 2.16876], [255, 255, 255]),
            ([0.0170604, 0.0136821, 0.0141856], [37, 32, 32]),
            ([0.00385779, 0.00325697, 0.000637211], [9, 7, 1]),
            ([0.015462, 0.0139846, 0.0175109], [34, 32, 38]),
            ([0.437991, 0.340163, 0.466066], [212, 194, 216]),
            ([0.274316, 0.309538, 0.65955], [180, 188, 243]),
            ([0.266472, 0.108926, 0.305925], [180, 120, 190]),
            ([0.192137, -0.0102341, 0.120313], [152, 0, 122]),
            ([0.0408868, 0.0134846, 0.0301751], [66, 32, 55]),
            ([0.479054, 0.273033, 0.572265], [219, 179, 232]),
            ([0.0578847, 0.0529869, 0.0195121], [83, 79, 43]),
            ([0.0371409, -0.00094088, 0.0220751], [60, 0, 43]),
            ([0.100694, 0.0623436, 0.0210665], [113, 88, 46]),
            ([0.609403, 0.246857, 0.222576], [237, 172, 165]),
            ([0.937912, 1.04924, 1.88929], [248, 249, 255]),
            ([0.052493, 0.0426222, 0.0410527], [79, 70, 68]),
            ([0.158419, 0.148837, -0.00724297], [143, 139, 0]),
            ([0.0340069, 0.0110264, 0.0180145], [58, 27, 39]),
            ([0.499123, 0.763666, 0.638955], [212, 239, 228]),
            ([0.950882, 0.669952, -0.0167884], [254, 232, 0]),
        ] {
            let got = shown(p, true, 1.7).map(|v| (v * 255.0).round() as i32);
            assert!((0..3).all(|c| (got[c] - want[c]).abs() <= 2), "{p:?} : {got:?} au lieu de {want:?}");
        }
    }

    #[test]
    fn mid_gray_stays_mid_gray() {
        for w in [1.0, 2.6, 8.0] {
            assert!((curve(0.18, w) - 0.18).abs() < 1e-4);
            assert!((curve(w, w) - 1.0).abs() < 1e-4);
        }
    }

    #[test]
    fn matrices_invert() {
        let i = mul(inv(RGB2XYZ), RGB2XYZ);
        for a in 0..3 {
            for b in 0..3 {
                assert!((i[a][b] - if a == b { 1.0 } else { 0.0 }).abs() < 1e-4);
            }
        }
    }

    /// Vrais RAW : S8_RAW=/dossier cargo test --release raw::tests::real_raws -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_raws() {
        let dir = PathBuf::from(std::env::var("S8_RAW").unwrap());
        for p in fs::read_dir(&dir).unwrap().flatten().map(|e| e.path()) {
            if scan::kind_of(&p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()) == Some("raw") {
                let t = std::time::Instant::now();
                println!("{} {:?} {:?}", p.display(), copy(&p, &dir.join("tif"), None), t.elapsed());
            }
        }
    }
}

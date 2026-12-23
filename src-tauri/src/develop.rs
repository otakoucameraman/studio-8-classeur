//! Développer : décodage des RAW en lumière linéaire, morceaux d'image à la demande, réparations,
//! écriture des exports et réglages gardés à côté de la photo.
//!
//! Le rendu (réglages, calques, masques) est calculé par la carte graphique dans l'interface
//! (src/develop/engine.ts). Ici : tout ce qui touche au fichier et à la pleine définition.
//! L'original n'est jamais modifié.

use crate::{export, render, scan, xmp};
use half::f16;
use image::{DynamicImage, ImageDecoder, ImageReader};
use rayon::prelude::*;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Cursor;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

type R<T> = Result<T, String>;
pub(crate) type Px = [f16; 3];

/// Réglages de développement : « DSC_1.NEF » -> « DSC_1.NEF.s8dev », à côté de la photo.
pub fn sidecar(path: &Path) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(".s8dev");
    PathBuf::from(s)
}

/// Photo en lumière linéaire (primaires sRGB), déjà remise à l'endroit.
pub(crate) struct Img {
    pub(crate) w: usize,
    pub(crate) h: usize,
    pub(crate) px: Vec<Px>,
    /// Vrai RAW décodé ; sinon image déjà développée (JPEG, TIFF, aperçu de l'appareil).
    pub(crate) raw: bool,
    /// Luminosité à appliquer pour retrouver celle de l'aperçu de l'appareil.
    pub(crate) gain: f32,
    pub(crate) note: String,
}

// ---------- courbe de base (la même que dans engine.ts) ----------

pub(crate) const CURVE_N: f32 = 1.32;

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

// ---------- mémoire : les deux dernières photos ouvertes ----------

fn cache() -> &'static Mutex<Vec<(String, Arc<Img>)>> {
    static C: OnceLock<Mutex<Vec<(String, Arc<Img>)>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

pub(crate) fn get(path: &str) -> R<Arc<Img>> {
    let p = Path::new(path);
    let m = fs::metadata(p).map_err(|_| "La photo est introuvable : le disque est-il branché ?".to_string())?;
    let t = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis()).unwrap_or(0);
    let key = format!("{path}|{}|{t}|{}", m.len(), xmp::orientation(p).unwrap_or(0));
    if let Some((_, i)) = cache().lock().unwrap().iter().find(|(k, _)| *k == key) {
        return Ok(i.clone());
    }
    // Une photo décodée à la fois : la mémoire reste raisonnable.
    static ONE: Mutex<()> = Mutex::new(());
    let _g = ONE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, i)) = cache().lock().unwrap().iter().find(|(k, _)| *k == key) {
        return Ok(i.clone());
    }
    let i = Arc::new(decode(p)?);
    let mut c = cache().lock().unwrap();
    c.insert(0, (key, i.clone()));
    c.truncate(2);
    Ok(i)
}

/// En-tête JSON (longueur sur 4 octets) puis les pixels en demi-précision.
fn pack(head: Value, px: &[Px]) -> Vec<u8> {
    let mut j = head.to_string().into_bytes();
    while j.len() % 4 != 0 {
        j.push(b' ');
    }
    let mut out = Vec::with_capacity(4 + j.len() + px.len() * 6);
    out.extend_from_slice(&(j.len() as u32).to_le_bytes());
    out.extend_from_slice(&j);
    for p in px {
        for c in p {
            out.extend_from_slice(&c.to_le_bytes());
        }
    }
    out
}

/// Aperçu de la photo. `ia` : les retouches IA à poser dessus (liste `{id, on, k}` des réglages).
pub fn open(path: &str, edge: usize, ia: &Value) -> R<Vec<u8>> {
    let i = get(path)?;
    let (w, h, mut px) = reduce(&i, edge.clamp(256, 6000));
    let ia_note = crate::ia::apply_refs(path, ia, &mut px, w, h, i.w, i.h);
    Ok(pack(json!({ "w": w, "h": h, "fullW": i.w, "fullH": i.h, "raw": i.raw, "gain": i.gain, "note": i.note, "iaNote": ia_note }), &px))
}

// ---------- réparation et clonage ----------

/// Une retouche : trait (points en fraction de l'image), rayon (fraction du grand côté), décalage de la source.
/// `rim` : points du contour et correction de couleur mesurée à cet endroit (logarithme, par canal).
#[derive(Deserialize, Clone, Debug)]
pub struct Heal {
    pub pts: Vec<[f32; 2]>,
    pub r: f32,
    pub dx: f32,
    pub dy: f32,
    #[serde(default)]
    pub soft: f32,
    #[serde(default = "one")]
    pub op: f32,
    #[serde(default)]
    pub rim: Vec<[f32; 5]>,
}

fn one() -> f32 {
    1.0
}

fn seg_dist(p: [f32; 2], pts: &[[f32; 2]]) -> f32 {
    let d = |a: [f32; 2], b: [f32; 2]| {
        let (vx, vy, wx, wy) = (b[0] - a[0], b[1] - a[1], p[0] - a[0], p[1] - a[1]);
        let l = vx * vx + vy * vy;
        let t = if l > 0.0 { ((wx * vx + wy * vy) / l).clamp(0.0, 1.0) } else { 0.0 };
        ((wx - t * vx).powi(2) + (wy - t * vy).powi(2)).sqrt()
    };
    if pts.len() < 2 {
        return pts.first().map(|a| d(*a, *a)).unwrap_or(f32::MAX);
    }
    pts.windows(2).map(|w| d(w[0], w[1])).fold(f32::MAX, f32::min)
}

/// Applique les retouches (mêmes calculs que heal.ts) sur toute l'image.
fn heal(w: usize, h: usize, px: &mut [Px], list: &[Heal]) {
    let long = w.max(h) as f32;
    for q in list {
        if q.pts.is_empty() || q.r <= 0.0 {
            continue;
        }
        let r = q.r * long;
        let pts: Vec<[f32; 2]> = q.pts.iter().map(|p| [p[0] * w as f32, p[1] * h as f32]).collect();
        let rim: Vec<([f32; 2], [f32; 3])> = q.rim.iter().map(|m| ([m[0] * w as f32, m[1] * h as f32], [m[2], m[3], m[4]])).collect();
        let b = |f: fn(f32, f32) -> f32, k: usize| pts.iter().map(|p| p[k]).reduce(f).unwrap();
        let (x0, x1) = (((b(f32::min, 0) - r).floor().max(0.0)) as usize, ((b(f32::max, 0) + r).ceil().max(0.0) as usize).min(w));
        let (y0, y1) = (((b(f32::min, 1) - r).floor().max(0.0)) as usize, ((b(f32::max, 1) + r).ceil().max(0.0) as usize).min(h));
        if x0 >= x1 || y0 >= y1 {
            continue;
        }
        let (dx, dy) = ((q.dx * w as f32).round() as i64, (q.dy * h as f32).round() as i64);
        let src: &[Px] = px;
        let inner = r * (1.0 - q.soft.clamp(0.02, 1.0));
        let rows: Vec<Vec<Px>> = (y0..y1)
            .into_par_iter()
            .map(|y| {
                (x0..x1)
                    .map(|x| {
                        let old = src[y * w + x];
                        let p = [x as f32 + 0.5, y as f32 + 0.5];
                        let d = seg_dist(p, &pts);
                        if d >= r {
                            return old;
                        }
                        let t = ((r - d) / (r - inner).max(1e-3)).clamp(0.0, 1.0);
                        let a = t * t * (3.0 - 2.0 * t) * q.op;
                        let sx = (x as i64 + dx).clamp(0, w as i64 - 1) as usize;
                        let sy = (y as i64 + dy).clamp(0, h as i64 - 1) as usize;
                        let mut s = src[sy * w + sx].map(f16::to_f32);
                        if !rim.is_empty() {
                            let (mut c, mut n) = ([0f32; 3], 0f32);
                            for (m, k) in &rim {
                                let g = 1.0 / ((p[0] - m[0]).powi(2) + (p[1] - m[1]).powi(2) + 1.0);
                                (0..3).for_each(|i| c[i] += k[i] * g);
                                n += g;
                            }
                            (0..3).for_each(|i| s[i] *= (c[i] / n).exp());
                        }
                        let o = old.map(f16::to_f32);
                        [0, 1, 2].map(|i| f16::from_f32(o[i] + (s[i] - o[i]) * a))
                    })
                    .collect()
            })
            .collect();
        for (y, row) in (y0..y1).zip(rows) {
            px[y * w + x0..y * w + x1].copy_from_slice(&row);
        }
    }
}

/// Photo en pleine définition avec ses retouches IA : une seule gardée, refaite si la liste change.
pub(crate) fn patched(path: &str, ia: &Value) -> R<Arc<Img>> {
    let i = get(path)?;
    if !crate::ia::any_on(ia) {
        return Ok(i);
    }
    static LAST: Mutex<Option<(String, Arc<Img>)>> = Mutex::new(None);
    let key = format!("{path}|{:p}|{ia}|{}", Arc::as_ptr(&i), crate::ia::stamp(path));
    let mut l = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((k, v)) = l.as_ref() {
        if *k == key {
            return Ok(v.clone());
        }
    }
    *l = None;
    let mut px = i.px.clone();
    crate::ia::apply_refs(path, ia, &mut px, i.w, i.h, i.w, i.h);
    let v = Arc::new(Img { w: i.w, h: i.h, px, raw: i.raw, gain: i.gain, note: String::new() });
    *l = Some((key, v.clone()));
    Ok(v)
}

/// Photo retouchée en pleine définition (retouches IA, puis réparations) : une seule gardée, refaite si les retouches changent.
fn healed(path: &str, heals: &Value, ia: &Value) -> R<Arc<Img>> {
    let i = patched(path, ia)?;
    let list: Vec<Heal> = serde_json::from_value(heals.clone()).unwrap_or_default();
    if list.is_empty() {
        return Ok(i);
    }
    static LAST: Mutex<Option<(String, Arc<Img>)>> = Mutex::new(None);
    let key = format!("{path}|{:p}|{heals}", Arc::as_ptr(&i));
    let mut l = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((k, v)) = l.as_ref() {
        if *k == key {
            return Ok(v.clone());
        }
    }
    *l = None;
    let mut px = i.px.clone();
    heal(i.w, i.h, &mut px, &list);
    let v = Arc::new(Img { w: i.w, h: i.h, px, raw: i.raw, gain: i.gain, note: String::new() });
    *l = Some((key, v.clone()));
    Ok(v)
}

/// Morceau en pleine définition (zoom à 100 % et export).
pub fn region(path: &str, x: usize, y: usize, w: usize, h: usize, heals: &Value, ia: &Value) -> R<Vec<u8>> {
    let i = healed(path, heals, ia)?;
    let (x, y) = (x.min(i.w.saturating_sub(1)), y.min(i.h.saturating_sub(1)));
    let (w, h) = (w.min(i.w - x).max(1), h.min(i.h - y).max(1));
    let mut px = Vec::with_capacity(w * h);
    for r in y..y + h {
        px.extend_from_slice(&i.px[r * i.w + x..r * i.w + x + w]);
    }
    Ok(pack(json!({ "x": x, "y": y, "w": w, "h": h, "fullW": i.w, "fullH": i.h }), &px))
}

// ---------- réglages ----------

pub fn load(path: &str) -> Option<Value> {
    serde_json::from_slice(&fs::read(sidecar(Path::new(path))).ok()?).ok()
}

/// `None` : la photo revient à l'original, le fichier de réglages est retiré.
pub fn save(path: &str, v: Option<&Value>) -> R<()> {
    let p = sidecar(Path::new(path));
    match v {
        None if p.exists() => fs::remove_file(&p).map_err(|e| e.to_string()),
        None => Ok(()),
        Some(v) => {
            if !Path::new(path).exists() {
                return Err("La photo a été déplacée : réglages non gardés.".into());
            }
            let tmp = p.with_extension("s8dev-tmp");
            fs::write(&tmp, v.to_string()).map_err(|e| e.to_string())?;
            fs::rename(&tmp, &p).map_err(|e| e.to_string())
        }
    }
}

// ---------- export ----------

struct Sheet {
    w: usize,
    h: usize,
    deep: bool,
    /// Octets RVB, ou RVB sur 16 bits (petit-boutiste).
    data: Vec<u8>,
}

fn sheets() -> &'static Mutex<HashMap<u32, Sheet>> {
    static S: OnceLock<Mutex<HashMap<u32, Sheet>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

pub fn sheet(w: usize, h: usize, deep: bool) -> R<u32> {
    static N: AtomicU32 = AtomicU32::new(1);
    if w == 0 || h == 0 || w * h > 400_000_000 {
        return Err("taille d'export impossible".into());
    }
    let id = N.fetch_add(1, Ordering::SeqCst);
    let mut s = sheets().lock().unwrap();
    s.clear(); // un export à la fois : ce qu'un export interrompu a laissé est libéré
    s.insert(id, Sheet { w, h, deep, data: vec![0; w * h * if deep { 6 } else { 3 }] });
    Ok(id)
}

/// Pose un morceau rendu (RVB, lignes de haut en bas).
pub fn put(id: u32, x: usize, y: usize, w: usize, h: usize, b: &[u8]) -> R<()> {
    let mut all = sheets().lock().unwrap();
    let s = all.get_mut(&id).ok_or("export interrompu")?;
    let n = if s.deep { 6 } else { 3 };
    if b.len() != w * h * n || x + w > s.w || y + h > s.h {
        return Err("morceau d'image incorrect".into());
    }
    for r in 0..h {
        let d = ((y + r) * s.w + x) * n;
        s.data[d..d + w * n].copy_from_slice(&b[r * w * n..(r + 1) * w * n]);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Finish {
    pub source: String,
    pub dest: String,
    pub name: String,
    /// « jpeg » ou « tiff » (16 bits si l'export l'est).
    pub format: String,
    pub quality: u8,
    pub max_edge: Option<u32>,
    pub watermark: Option<export::Watermark>,
    /// Copie déjà faite (chemin, date en ms) : réécrite sur place si personne ne l'a touchée depuis.
    #[serde(default)]
    pub replace: Option<(String, u64)>,
}

/// Date de modification, en millisecondes.
fn stamp(p: &Path) -> Option<u64> {
    Some(fs::metadata(p).ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64)
}

/// La copie à réécrire : même dossier, même type, et exactement telle qu'on l'avait laissée.
fn mine(o: &Finish) -> Option<PathBuf> {
    let (p, t) = o.replace.as_ref()?;
    let p = PathBuf::from(p);
    (o.format == "tiff" && p.extension().is_some_and(|e| e == "tif") && p.parent() == Some(Path::new(&o.dest)) && stamp(&p) == Some(*t)).then_some(p)
}

const SRGB: &[u8] = include_bytes!("../assets/sRGB.icc");

/// Infos de prise de vue recopiées dans l'export (date, appareil, objectif, réglages, auteur).
fn shot_exif(src: &Path) -> Option<Vec<u8>> {
    use exif::{experimental::Writer, In, Tag};
    let f = fs::File::open(src).ok()?;
    let e = exif::Reader::new().read_from_container(&mut std::io::BufReader::new(f)).ok()?;
    let keep = [
        Tag::Make, Tag::Model, Tag::Artist, Tag::Copyright, Tag::DateTime, Tag::DateTimeOriginal, Tag::DateTimeDigitized, Tag::ExposureTime,
        Tag::FNumber, Tag::PhotographicSensitivity, Tag::FocalLength, Tag::FocalLengthIn35mmFilm, Tag::LensMake, Tag::LensModel,
        Tag::ExposureProgram, Tag::ExposureBiasValue, Tag::MeteringMode, Tag::Flash,
    ];
    let fields: Vec<_> = keep.iter().filter_map(|t| e.get_field(*t, In::PRIMARY)).collect();
    if fields.is_empty() {
        return None;
    }
    let mut w = Writer::new();
    fields.iter().for_each(|f| w.push_field(f));
    let mut out = Cursor::new(Vec::new());
    w.write(&mut out, true).ok()?;
    Some(out.into_inner())
}

pub fn finish(id: u32, o: &Finish) -> R<String> {
    use image::ImageEncoder;
    let s = sheets().lock().unwrap().remove(&id).ok_or("export interrompu")?;
    let err = |e: image::ImageError| e.to_string();
    let (w, h) = (s.w as u32, s.h as u32);
    let mut img = if s.deep {
        let v: Vec<u16> = s.data.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        DynamicImage::ImageRgb16(image::ImageBuffer::from_raw(w, h, v).ok_or("image incomplète")?)
    } else {
        DynamicImage::ImageRgb8(image::RgbImage::from_raw(w, h, s.data).ok_or("image incomplète")?)
    };
    if let Some(e) = o.max_edge.filter(|e| *e > 0 && w.max(h) > *e) {
        let k = e as f64 / w.max(h) as f64;
        let mut d = DynamicImage::new(((w as f64 * k).round() as u32).max(1), ((h as f64 * k).round() as u32).max(1), img.color());
        fast_image_resize::Resizer::new().resize(&img, &mut d, None).map_err(|e| e.to_string())?;
        img = d;
    }
    let tiff = o.format == "tiff";
    if let Some(wm) = o.watermark.as_ref().filter(|_| !tiff) {
        let mut rgb = img.into_rgb8();
        export::apply_watermark(&mut rgb, wm);
        img = DynamicImage::ImageRgb8(rgb);
    }
    let mut buf = Cursor::new(Vec::new());
    if tiff {
        let mut e = image::codecs::tiff::TiffEncoder::new(&mut buf);
        let _ = e.set_icc_profile(SRGB.to_vec());
        img.write_with_encoder(e).map_err(err)?;
    } else {
        let mut e = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, o.quality.clamp(1, 100));
        let _ = e.set_icc_profile(SRGB.to_vec());
        if let Some(x) = shot_exif(Path::new(&o.source)) {
            let _ = e.set_exif_metadata(x);
        }
        DynamicImage::ImageRgb8(img.into_rgb8()).write_with_encoder(e).map_err(err)?;
    }
    fs::create_dir_all(&o.dest).map_err(|e| e.to_string())?;
    let safe: String = o.name.chars().map(|c| if "/\\:*?\"<>|".contains(c) { '-' } else { c }).collect();
    if let Some(t) = mine(o) {
        // Écrit à côté puis échangé : une panne au milieu laisse l'ancienne copie entière.
        let part = t.with_extension("partiel.tif");
        fs::write(&part, buf.into_inner()).and_then(|_| fs::rename(&part, &t)).map_err(|e| { let _ = fs::remove_file(&part); e.to_string() })?;
        return Ok(t.to_string_lossy().into_owned());
    }
    let t = export::unique(Path::new(&o.dest).join(format!("{safe}.{}", if tiff { "tif" } else { "jpg" })));
    fs::write(&t, buf.into_inner()).map_err(|e| e.to_string())?;
    Ok(t.to_string_lossy().into_owned())
}

// ---------- reconnaissance (sujet, personnes, pinceau IA) ----------

/// Modèles de Google MediaPipe (licence Apache 2.0) : téléchargés une seule fois, vérifiés, gardés sur
/// l'ordinateur. Les photos ne sortent jamais de l'ordinateur.
const MODELS: [(&str, &str, &str); 3] = [
    ("personnes", "image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite", "c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0"),
    ("visage", "face_landmarker/face_landmarker/float16/latest/face_landmarker.task", "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff"),
    ("objet", "interactive_segmenter/magic_touch/float32/1/magic_touch.tflite", "e24338a717c1b7ad8d159666677ef400babb7f33b8ad60c4d96db4ecf694cd25"),
];

pub fn model(dir: &Path, name: &str) -> R<Vec<u8>> {
    let (_, url, sum) = MODELS.iter().find(|m| m.0 == name).ok_or("modèle inconnu")?;
    const NET: &str = "La première fois, l'outil de reconnaissance se télécharge (26 Mo) : vérifiez la connexion internet, puis réessayez.";
    fetch(dir, name, &[format!("https://storage.googleapis.com/mediapipe-models/{url}")], sum, NET)
}

/// Un modèle : lu sur l'ordinateur s'il est là et intact, sinon téléchargé et vérifié (adresses essayées dans l'ordre).
pub fn fetch(dir: &Path, name: &str, urls: &[String], sum: &str, offline: &str) -> R<Vec<u8>> {
    use sha2::{Digest, Sha256};
    let good = |b: &[u8]| Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect::<String>() == *sum;
    let p = dir.join(format!("{name}.bin"));
    if let Ok(b) = fs::read(&p) {
        if good(&b) {
            return Ok(b);
        }
    }
    let c = reqwest::blocking::Client::builder().timeout(std::time::Duration::from_secs(600)).build().map_err(|e| e.to_string())?;
    let get = |u: &String| c.get(u).send().and_then(|r| r.error_for_status()).and_then(|r| r.bytes()).ok().filter(|b| good(b));
    let b = urls.iter().find_map(get).ok_or(offline)?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = p.with_extension("part");
    fs::write(&tmp, &b).and_then(|_| fs::rename(&tmp, &p)).map_err(|e| e.to_string())?;
    Ok(b.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("s8dev-{n}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

/// Copie pour Looks : réécrite sur place tant que personne n'y a touché, jamais sinon.
    #[test]
    fn copy_for_looks_is_replaced_only_when_untouched() {
        let d = tmp("looks");
        let go = |v: u8, replace: Option<(String, u64)>| {
            let id = sheet(4, 4, true).unwrap();
            put(id, 0, 0, 4, 4, &[v; 96]).unwrap();
            finish(id, &Finish { source: String::new(), dest: d.to_string_lossy().into_owned(), name: "A".into(), format: "tiff".into(), quality: 90, max_edge: None, watermark: None, replace }).unwrap()
        };
        let a = go(10, None);
        let t = stamp(Path::new(&a)).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(15));
        assert_eq!(go(20, Some((a.clone(), t))), a);
        // Modifiée depuis (date différente) : on n'y touche pas, et la nouvelle reste un « .tif ».
        let b = go(30, Some((a.clone(), t)));
        assert!(b.ends_with("A-1.tif"), "{b}");
        assert_eq!(fs::read_dir(&d).unwrap().count(), 2);
        let _ = fs::remove_dir_all(&d);
    }

        fn head(b: &[u8]) -> (Value, Vec<f32>) {
        let n = u32::from_le_bytes(b[..4].try_into().unwrap()) as usize;
        let v = b[4 + n..].chunks_exact(2).map(|c| f16::from_le_bytes([c[0], c[1]]).to_f32()).collect();
        (serde_json::from_slice(&b[4..4 + n]).unwrap(), v)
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

    #[test]
    fn opens_reduces_and_cuts() {
        let d = tmp("open");
        let p = d.join("a.png");
        image::RgbImage::from_fn(1200, 800, |x, _| image::Rgb(if x < 600 { [255, 0, 0] } else { [0, 0, 255] })).save(&p).unwrap();
        let p = p.to_string_lossy().into_owned();
        let (h, v) = head(&open(&p, 600, &json!([])).unwrap());
        assert_eq!((h["w"].as_u64(), h["h"].as_u64(), h["fullW"].as_u64(), h["raw"].as_bool()), (Some(600), Some(400), Some(1200), Some(false)));
        assert_eq!(v.len(), 600 * 400 * 3);
        assert!(v[0] > 0.99 && v[2] < 0.01);
        let (h, v) = head(&region(&p, 1190, 790, 50, 50, &json!([]), &json!([])).unwrap());
        assert_eq!((h["w"].as_u64(), h["h"].as_u64()), (Some(10), Some(10)));
        assert!(v[0] < 0.01 && v[2] > 0.99);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn heal_hides_a_spot_and_keeps_the_light() {
        // Dégradé clair avec un point noir : la source est plus sombre, la correction du contour la remonte.
        let (w, h) = (200usize, 100usize);
        let base = |x: usize| 0.2 + x as f32 * 0.002;
        let mut px: Vec<Px> = (0..w * h)
            .map(|i| {
                let (x, y) = (i % w, i / w);
                let spot = (x as f32 - 150.0).powi(2) + (y as f32 - 50.0).powi(2) < 25.0;
                [f16::from_f32(if spot { 0.0 } else { base(x) }); 3]
            })
            .collect();
        let rim = (0..16)
            .map(|k| {
                let a = k as f32 * std::f32::consts::TAU / 16.0;
                let (x, y) = (150.0 + 10.0 * a.cos(), 50.0 + 10.0 * a.sin());
                let c = (base(x as usize) / base(x as usize - 80)).ln();
                [x / 200.0, y / 100.0, c, c, c]
            })
            .collect();
        heal(w, h, &mut px, &[Heal { pts: vec![[0.75, 0.5]], r: 0.05, dx: -0.4, dy: 0.0, soft: 0.3, op: 1.0, rim }]);
        let c = px[50 * w + 150][0].to_f32();
        assert!((c - base(150)).abs() < 0.02, "{c}");
        assert!((px[50 * w + 100][0].to_f32() - base(100)).abs() < 1e-3);
    }

    #[test]
    fn exports_and_keeps_settings() {
        let d = tmp("export");
        let src = d.join("a.png");
        image::RgbImage::new(40, 20).save(&src).unwrap();
        let s = src.to_string_lossy().into_owned();
        save(&s, Some(&json!({ "v": 1 }))).unwrap();
        assert_eq!(load(&s).unwrap()["v"], 1);
        assert!(d.join("a.png.s8dev").exists());
        save(&s, None).unwrap();
        assert!(load(&s).is_none());
        for (deep, format, ext) in [(false, "jpeg", "jpg"), (true, "tiff", "tif")] {
            let id = sheet(40, 20, deep).unwrap();
            let n = if deep { 6 } else { 3 };
            put(id, 0, 0, 40, 20, &vec![200u8; 40 * 20 * n]).unwrap();
            assert!(put(id, 30, 0, 40, 20, &vec![0; 40 * 20 * n]).is_err());
            let f = Finish { source: s.clone(), dest: d.join("out").to_string_lossy().into_owned(), name: "a/b".into(), format: format.into(), quality: 90, max_edge: Some(20), watermark: None, replace: None };
            let out = finish(id, &f).unwrap();
            assert!(out.ends_with(&format!("a-b.{ext}")), "{out}");
            let i = image::open(&out).unwrap();
            assert_eq!((i.width(), i.height()), (20, 10));
            assert!((i.to_rgb8().get_pixel(5, 5).0[0] as i32 - 200).abs() < 4);
        }
        let _ = fs::remove_dir_all(&d);
    }

    /// Vrais RAW : S8_RAW=/dossier cargo test --release develop::tests::real_raws -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_raws() {
        let dir = std::env::var("S8_RAW").unwrap();
        for e in fs::read_dir(&dir).unwrap().flatten() {
            let p = e.path();
            let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
            if scan::kind_of(&ext) != Some("raw") {
                continue;
            }
            let t = std::time::Instant::now();
            let b = open(&p.to_string_lossy(), 1600, &json!([])).unwrap();
            let (h, v) = head(&b);
            println!("{} {:?} {}", p.display(), t.elapsed(), h);
            let (w, hh, g) = (h["w"].as_u64().unwrap() as u32, h["h"].as_u64().unwrap() as u32, h["gain"].as_f64().unwrap() as f32);
            let raw = h["raw"].as_bool().unwrap();
            let img = image::RgbImage::from_fn(w, hh, |x, y| {
                let i = ((y * w + x) * 3) as usize;
                image::Rgb([0, 1, 2].map(|c| { let l = if raw { curve(v[i + c] * g, g * 1.3) } else { v[i + c] }; (l.clamp(0.0, 1.0).powf(1.0 / 2.2) * 255.0) as u8 }))
            });
            img.save(p.with_extension("essai.jpg")).unwrap();
            fs::write(p.with_extension("essai.bin"), &b).unwrap();
            let id = sheet(w as usize, hh as usize, true).unwrap();
            let px: Vec<u8> = img.as_raw().iter().flat_map(|v| (*v as u16 * 257).to_le_bytes()).collect();
            put(id, 0, 0, w as usize, hh as usize, &px).unwrap();
            let f = Finish { source: p.to_string_lossy().into_owned(), dest: format!("{dir}/tif"), name: e.file_name().to_string_lossy().into_owned(), format: "tiff".into(), quality: 90, max_edge: None, watermark: None, replace: None };
            finish(id, &f).unwrap();
        }
    }
}

//! Retouche IA : appels directs à Google (« Nano Banana ») avec la clé du photographe.
//!
//! La clé ne part que dans l'en-tête de la demande envoyée à Google. Elle n'est jamais écrite à
//! côté des photos, ni dans un message d'erreur, ni dans un journal.

use crate::develop::{Img, Px, CURVE_N};
use base64::Engine;
use rayon::prelude::*;
use serde_json::{json, Value};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

type R<T> = Result<T, String>;

const BASE: &str = "https://generativelanguage.googleapis.com/v1beta";

fn http(secs: u64) -> R<reqwest::blocking::Client> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(secs))
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())
}

/// Retire la clé d'un message, où qu'elle se trouve.
fn scrub(msg: &str, key: &str) -> String {
    if key.len() >= 8 {
        msg.replace(key, "***")
    } else {
        msg.to_string()
    }
}

/// Un nom de modèle ne contient que des minuscules, chiffres, points et tirets : rien qui change l'adresse appelée.
fn model_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-')
}

fn net_err(e: reqwest::Error, key: &str) -> String {
    if e.is_timeout() {
        return "Pas de réponse de Google. Vérifiez la connexion Internet.".into();
    }
    if e.is_connect() {
        return "Pas de connexion Internet (ou Google injoignable).".into();
    }
    scrub(&format!("Connexion à Google impossible : {}", e.without_url()), key)
}

/// Refus de Google, dit simplement. `body` : la réponse reçue (JSON `{"error":{"message":…}}` en général).
fn refusal(status: u16, body: &str) -> String {
    let msg = serde_json::from_str::<Value>(body).ok().and_then(|v| v["error"]["message"].as_str().map(String::from)).unwrap_or_default();
    let low = msg.to_lowercase();
    match status {
        400 if low.contains("api key") => "La clé Google n'est pas valide. Recopiez-la depuis Google AI Studio.".into(),
        401 | 403 => "Clé refusée par Google : clé fausse, désactivée, ou paiement non activé sur le compte Google.".into(),
        404 => "Google ne connaît pas ce modèle avec cette clé. Choisissez-en un autre dans la liste.".into(),
        402 | 429 => "Crédit Google épuisé ou limite atteinte. Rechargez le compte Google ou attendez une minute.".into(),
        500..=599 => "Le service de Google est surchargé. Réessayez dans un moment.".into(),
        _ => {
            let m: String = msg.chars().take(200).collect();
            format!("Google a refusé la demande (erreur {status}). {m}").trim().to_string()
        }
    }
}

/// Vérifie la clé sans envoyer de photo et sans rien dépenser : demande à Google la fiche du modèle.
/// Renvoie le nom du modèle tel que Google l'affiche.
pub fn key_test(key: &str, model: &str) -> R<String> {
    if key.trim() == "demo" {
        return Ok("Mode démonstration : rien ne sera envoyé à Google, rien ne sera payé".into());
    }
    let key = key.trim();
    if key.is_empty() {
        return Err("Collez d'abord votre clé Google.".into());
    }
    if !model_ok(model) {
        return Err("Nom de modèle invalide.".into());
    }
    let r = http(30)?.get(format!("{BASE}/models/{model}")).header("x-goog-api-key", key).send().map_err(|e| net_err(e, key))?;
    let st = r.status().as_u16();
    let body = r.text().unwrap_or_default();
    if st == 200 {
        let v: Value = serde_json::from_str(&body).unwrap_or_default();
        return Ok(v["displayName"].as_str().unwrap_or(model).to_string());
    }
    Err(scrub(&refusal(st, &body), key))
}

// ---------- de la photo à l'image envoyée, et retour ----------

const LW: [f32; 3] = [0.2126, 0.7152, 0.0722];

fn lum(c: [f32; 3]) -> f32 {
    c[0] * LW[0] + c[1] * LW[1] + c[2] * LW[2]
}

fn oetf(v: f32) -> f32 {
    let v = v.clamp(0.0, 1.0);
    if v <= 0.0031308 {
        v * 12.92
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    }
}

fn eotf(v: f32) -> f32 {
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

/// Passage de la lumière de la photo à une image affichable, et retour. Même courbe de base que
/// l'écran (engine.ts) : ce que l'IA reçoit ressemble à ce que le photographe voit sans réglage.
#[derive(Clone, Copy, Debug)]
pub struct Tone {
    raw: bool,
    /// Gain de l'appareil (RAW) multiplié par l'exposition demandée.
    k: f32,
    s: f32,
    m: f32,
}

impl Tone {
    pub fn new(raw: bool, gain: f32, ev: f32) -> Tone {
        let w = (if raw { gain * 1.3 } else { 8.0 }).max(1.0).powf(CURVE_N);
        let a = 0.18f32.powf(CURVE_N);
        let s = 0.82 * a / (0.18 - a / w);
        Tone { raw, k: (if raw { gain.max(1e-3) } else { 1.0 }) * 2f32.powf(ev.clamp(-3.0, 3.0)), s, m: 1.0 + s / w }
    }

    fn cv(&self, x: f32) -> f32 {
        let a = x.max(0.0).powf(CURVE_N);
        self.m * a / (a + self.s)
    }

    fn dcv(&self, x: f32) -> f32 {
        let x = x.max(1e-6);
        let a = x.powf(CURVE_N);
        self.m * self.s * CURVE_N * x.powf(CURVE_N - 1.0) / ((a + self.s) * (a + self.s))
    }

    fn ci(&self, y: f32) -> f32 {
        let y = y.clamp(0.0, self.m * 0.9995);
        (self.s * y.max(1e-7) / (self.m - y)).powf(1.0 / CURVE_N)
    }

    /// Pixel de la photo -> valeur affichée (linéaire, 0 à 1).
    pub fn fwd(&self, p: [f32; 3]) -> [f32; 3] {
        if !self.raw {
            // Photo déjà développée : la courbe s'annule, il ne reste que l'exposition.
            return p.map(|v| self.cv(self.ci(v.max(0.0)) * self.k).clamp(0.0, 1.0));
        }
        let c = p.map(|v| v.max(0.0) * self.k);
        let l = lum(c).max(1e-5);
        let r = self.cv(l) / l;
        c.map(|v| (0.65 * self.cv(v) + 0.35 * v * r).clamp(0.0, 1.0))
    }

    /// Valeur affichée (linéaire) -> pixel de la photo. Inverse de `fwd` tant que rien n'est écrêté.
    pub fn inv(&self, y: [f32; 3]) -> [f32; 3] {
        let y = y.map(|v| v.clamp(0.0, 0.9995));
        if !self.raw {
            return y.map(|v| self.cv(self.ci(v) / self.k));
        }
        let mut c = y.map(|v| self.ci(v));
        for _ in 0..8 {
            let l = lum(c).max(1e-5);
            let r = self.cv(l) / l;
            for i in 0..3 {
                let mut x = c[i];
                for _ in 0..3 {
                    let f = 0.65 * self.cv(x) + 0.35 * r * x - y[i];
                    x = (x - f / (0.65 * self.dcv(x) + 0.35 * r)).max(0.0);
                }
                c[i] = x;
            }
        }
        c.map(|v| v / self.k)
    }
}

/// Rectangle de la photo (pixels de la pleine définition) envoyé à l'IA.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Zone {
    pub x: usize,
    pub y: usize,
    pub w: usize,
    pub h: usize,
}

/// Plus petit côté accepté par Google, et plus grand côté envoyé.
const MIN_SIDE: usize = 512;
const MAX_SIDE: usize = 2048;

/// Place un segment de longueur `size` centré sur `center` dans [0, full].
fn fit(center: f64, size: f64, full: usize) -> (usize, usize) {
    let size = size.round().clamp(1.0, full as f64);
    let start = (center - size / 2.0).round().clamp(0.0, full as f64 - size);
    (start as usize, size as usize)
}

/// Rectangle à envoyer pour une zone peinte (`mask` : gris, `mw`×`mh`, couvrant toute la photo) :
/// la zone, une marge autour pour que l'IA comprenne le contexte, et les limites de Google.
pub fn crop_rect(mask: &[u8], mw: usize, mh: usize, fw: usize, fh: usize) -> R<Zone> {
    if fw.min(fh) < MIN_SIDE {
        return Err("Photo trop petite pour la retouche IA (il faut au moins 512 pixels de côté).".into());
    }
    if mw == 0 || mh == 0 || mask.len() != mw * mh {
        return Err("Zone illisible.".into());
    }
    let (mut x0, mut y0, mut x1, mut y1) = (mw, mh, 0usize, 0usize);
    for (i, &v) in mask.iter().enumerate() {
        if v >= 32 {
            let (x, y) = (i % mw, i / mw);
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x + 1);
            y1 = y1.max(y + 1);
        }
    }
    if x1 <= x0 {
        return Err("Aucune zone à retoucher.".into());
    }
    let (sx, sy) = (fw as f64 / mw as f64, fh as f64 / mh as f64);
    let (cx, cy) = ((x0 + x1) as f64 / 2.0 * sx, (y0 + y1) as f64 / 2.0 * sy);
    let (bw, bh) = ((x1 - x0) as f64 * sx, (y1 - y0) as f64 * sy);
    let mut w = (bw + 2.0 * (bw * 0.15).max(128.0)).max(MIN_SIDE as f64);
    let mut h = (bh + 2.0 * (bh * 0.15).max(128.0)).max(MIN_SIDE as f64);
    // Pas plus allongé que 4 pour 1 : on élargit le petit côté.
    w = w.max(h / 4.0);
    h = h.max(w / 4.0);
    let (x, w) = fit(cx, w, fw);
    let (y, h) = fit(cy, h, fh);
    if w.max(h) > 8 * w.min(h) {
        return Err("Zone trop allongée pour la retouche IA : peignez une zone plus ramassée.".into());
    }
    Ok(Zone { x, y, w, h })
}

/// Taille de l'image envoyée : la zone, réduite si son grand côté dépasse 2048 pixels. Jamais agrandie.
pub fn patch_size(z: &Zone) -> (usize, usize) {
    let s = (MAX_SIDE as f64 / z.w.max(z.h) as f64).min(1.0);
    (((z.w as f64 * s).round() as usize).max(1), ((z.h as f64 * s).round() as usize).max(1))
}

/// La zone de la photo réduite à `pw`×`ph` (moyenne des pixels, en lumière linéaire).
pub fn crop_reduce(img: &Img, z: &Zone, pw: usize, ph: usize) -> Vec<[f32; 3]> {
    let mut out = vec![[0f32; 3]; pw * ph];
    out.par_chunks_mut(pw).enumerate().for_each(|(j, row)| {
        let (ya, yb) = (z.y + j * z.h / ph, (z.y + ((j + 1) * z.h / ph).max(j * z.h / ph + 1)).min(img.h));
        for (i, o) in row.iter_mut().enumerate() {
            let (xa, xb) = (z.x + i * z.w / pw, (z.x + ((i + 1) * z.w / pw).max(i * z.w / pw + 1)).min(img.w));
            let (mut a, mut n) = ([0f32; 3], 0f32);
            for y in ya..yb {
                for p in &img.px[y * img.w + xa..y * img.w + xb] {
                    a[0] += p[0].to_f32();
                    a[1] += p[1].to_f32();
                    a[2] += p[2].to_f32();
                    n += 1.0;
                }
            }
            *o = a.map(|v| v / n.max(1.0));
        }
    });
    out
}

/// Agrandit les blancs d'un masque (0 ou 255) de `r` pixels dans toutes les directions.
fn dilate(m: &[u8], w: usize, h: usize, r: usize) -> Vec<u8> {
    let mut t = vec![0u8; w * h];
    t.par_chunks_mut(w).zip(m.par_chunks(w)).for_each(|(o, i)| {
        for x in 0..w {
            o[x] = i[x.saturating_sub(r)..(x + r + 1).min(w)].iter().copied().max().unwrap_or(0);
        }
    });
    let mut out = vec![0u8; w * h];
    out.par_chunks_mut(w).enumerate().for_each(|(y, o)| {
        for x in 0..w {
            o[x] = (y.saturating_sub(r)..(y + r + 1).min(h)).map(|yy| t[yy * w + x]).max().unwrap_or(0);
        }
    });
    out
}

/// Le masque de la zone, à la taille de l'image envoyée : blanc (255) = l'IA peut changer, noir = à garder.
pub fn mask_patch(mask: &[u8], mw: usize, mh: usize, fw: usize, fh: usize, z: &Zone, pw: usize, ph: usize) -> Vec<u8> {
    let at = |x: isize, y: isize| mask[y.clamp(0, mh as isize - 1) as usize * mw + x.clamp(0, mw as isize - 1) as usize] as f32;
    let mut m = vec![0u8; pw * ph];
    m.par_chunks_mut(pw).enumerate().for_each(|(j, row)| {
        let v = (z.y as f32 + (j as f32 + 0.5) * z.h as f32 / ph as f32) * mh as f32 / fh as f32 - 0.5;
        let (y0, fy) = (v.floor(), v - v.floor());
        for (i, o) in row.iter_mut().enumerate() {
            let u = (z.x as f32 + (i as f32 + 0.5) * z.w as f32 / pw as f32) * mw as f32 / fw as f32 - 0.5;
            let (x0, fx) = (u.floor(), u - u.floor());
            let (x, y) = (x0 as isize, y0 as isize);
            let s = (at(x, y) * (1.0 - fx) + at(x + 1, y) * fx) * (1.0 - fy) + (at(x, y + 1) * (1.0 - fx) + at(x + 1, y + 1) * fx) * fy;
            *o = if s >= 64.0 { 255 } else { 0 };
        }
    });
    dilate(&m, pw, ph, 6)
}

fn png(img: image::DynamicImage) -> R<Vec<u8>> {
    let mut out = Vec::new();
    img.write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png).map_err(|e| e.to_string())?;
    Ok(out)
}

/// L'image envoyée : la zone rendue comme à l'écran, en PNG 8 bits sRGB.
pub fn base_png(px: &[[f32; 3]], w: usize, h: usize, tone: &Tone) -> R<Vec<u8>> {
    let mut b = vec![0u8; w * h * 3];
    b.par_chunks_mut(3).zip(px.par_iter()).for_each(|(o, p)| {
        let y = tone.fwd(*p);
        for c in 0..3 {
            o[c] = (oetf(y[c]) * 255.0).round() as u8;
        }
    });
    png(image::DynamicImage::ImageRgb8(image::RgbImage::from_raw(w as u32, h as u32, b).ok_or("image")?))
}

pub fn mask_png(m: &[u8], w: usize, h: usize) -> R<Vec<u8>> {
    png(image::DynamicImage::ImageLuma8(image::GrayImage::from_raw(w as u32, h as u32, m.to_vec()).ok_or("masque")?))
}

/// L'image rendue par l'IA -> lumière de la photo, à la taille `w`×`h` attendue (essais).
#[cfg(test)]
fn decode_reply(bytes: &[u8], w: usize, h: usize, tone: &Tone) -> R<Vec<[f32; 3]>> {
    let img = image::load_from_memory(bytes).map_err(|_| "L'image rendue par l'IA est illisible.".to_string())?;
    let (gw, gh) = (img.width() as f64, img.height() as f64);
    if ((gw / gh) / (w as f64 / h as f64) - 1.0).abs() > 0.02 {
        return Err("L'IA a rendu une image d'une autre forme que la zone envoyée. Rien n'a été modifié.".into());
    }
    let img = if img.width() as usize != w || img.height() as usize != h {
        img.resize_exact(w as u32, h as u32, image::imageops::FilterType::CatmullRom)
    } else {
        img
    };
    let rgb = img.to_rgb8();
    let lut: Vec<f32> = (0..256).map(|i| eotf(i as f32 / 255.0)).collect();
    Ok(rgb.as_raw().par_chunks(3).map(|p| tone.inv([lut[p[0] as usize], lut[p[1] as usize], lut[p[2] as usize]])).collect())
}

// ---------- recoller le résultat dans la photo ----------

/// Flou moyen de rayon `r`, passé deux fois (bords doux).
fn blur(m: &[f32], w: usize, h: usize, r: usize) -> Vec<f32> {
    let pass = |src: &[f32]| -> Vec<f32> {
        let mut t = vec![0f32; w * h];
        t.par_chunks_mut(w).zip(src.par_chunks(w)).for_each(|(o, i)| {
            for x in 0..w {
                let (a, b) = (x.saturating_sub(r), (x + r + 1).min(w));
                o[x] = i[a..b].iter().sum::<f32>() / (b - a) as f32;
            }
        });
        let mut out = vec![0f32; w * h];
        out.par_chunks_mut(w).enumerate().for_each(|(y, o)| {
            let (a, b) = (y.saturating_sub(r), (y + r + 1).min(h));
            for x in 0..w {
                o[x] = (a..b).map(|yy| t[yy * w + x]).sum::<f32>() / (b - a) as f32;
            }
        });
        out
    };
    pass(&pass(m))
}

fn median(v: &mut [f32]) -> f32 {
    if v.is_empty() {
        return 0.0;
    }
    let n = v.len() / 2;
    *v.select_nth_unstable_by(n, |a, b| a.total_cmp(b)).1
}

/// Résout un système 3×3 (moindres carrés) ; `None` s'il n'a pas de solution stable.
fn solve3(a: [[f64; 3]; 3], b: [f64; 3]) -> Option<[f64; 3]> {
    let det = a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
    if det.abs() < 1e-6 {
        return None;
    }
    let col = |k: usize| {
        let mut m = a;
        for r in 0..3 {
            m[r][k] = b[r];
        }
        (m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])) / det
    };
    Some([col(0), col(1), col(2)])
}

const ID: [f32; 6] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0];

/// Retrouve le petit décalage (glissement, grossissement) de l'image rendue par rapport à l'image
/// envoyée, en comparant des pavés pris hors de la zone retouchée. `aff` : pixel envoyé (x, y) ->
/// pixel rendu (a·x + b·y + c, d·x + e·y + f). Renvoie aussi la méthode retenue.
/// Compare des pavés de `b` pixels pris hors de la zone retouchée : pour chacun, le décalage (au
/// dixième de pixel) qui fait le mieux coïncider l'image rendue, cherché à `r` pixels autour de `off`.
fn matches(ls: &[f32], lg: &[f32], ctrl: &[bool], w: usize, h: usize, b: usize, r: isize, off: (isize, isize)) -> Vec<(f64, f64, f64, f64)> {
    let blocks: Vec<(usize, usize)> = (0..h / b).flat_map(|j| (0..w / b).map(move |i| (i * b, j * b))).collect();
    blocks
        .par_iter()
        .filter_map(|&(bx, by)| {
            let (lo_x, lo_y) = (bx as isize + off.0 - r, by as isize + off.1 - r);
            if lo_x < 0 || lo_y < 0 || lo_x + (b as isize) + 2 * r > w as isize || lo_y + (b as isize) + 2 * r > h as isize {
                return None;
            }
            let (mut n, mut sum, mut sq) = (0usize, 0f64, 0f64);
            for y in by..by + b {
                for x in bx..bx + b {
                    if ctrl[y * w + x] {
                        n += 1;
                    }
                    let v = ls[y * w + x] as f64;
                    sum += v;
                    sq += v * v;
                }
            }
            let nn = (b * b) as f64;
            let (mean, var) = (sum / nn, sq / nn - (sum / nn) * (sum / nn));
            // Assez de pixels sûrs, et assez de relief pour se repérer (écart-type de 3 niveaux sur 255).
            if n * 5 < b * b * 4 || var < (3.0f64 / 255.0).powi(2) {
                return None;
            }
            let score = |dx: isize, dy: isize| -> f64 {
                let (mut sg, mut sgg, mut ssg) = (0f64, 0f64, 0f64);
                for y in by..by + b {
                    let row = (y as isize + dy) as usize * w;
                    for x in bx..bx + b {
                        let g = lg[row + (x as isize + dx) as usize] as f64;
                        sg += g;
                        sgg += g * g;
                        ssg += g * (ls[y * w + x] as f64 - mean);
                    }
                }
                let vg = sgg / nn - (sg / nn) * (sg / nn);
                if vg < 1e-9 {
                    return -1.0;
                }
                ssg / nn / (var * vg).sqrt()
            };
            let side = (2 * r + 1) as usize;
            let mut grid = vec![-1f64; side * side];
            let (mut best, mut bd) = (-1f64, (0isize, 0isize));
            for dy in -r..=r {
                for dx in -r..=r {
                    let v = score(off.0 + dx, off.1 + dy);
                    grid[(dy + r) as usize * side + (dx + r) as usize] = v;
                    if v > best {
                        best = v;
                        bd = (dx, dy);
                    }
                }
            }
            // Meilleur accord au bord de la fenêtre de recherche, ou accord faible : pavé écarté.
            if best < 0.9 || bd.0.abs() == r || bd.1.abs() == r {
                return None;
            }
            let g = |dx: isize, dy: isize| grid[(bd.1 + dy + r) as usize * side + (bd.0 + dx + r) as usize];
            let sub = |m: f64, p: f64| {
                let d = m - 2.0 * best + p;
                if d < -1e-9 {
                    (0.5 * (m - p) / d).clamp(-0.5, 0.5)
                } else {
                    0.0
                }
            };
            let (cx, cy) = (bx as f64 + b as f64 / 2.0 - 0.5, by as f64 + b as f64 / 2.0 - 0.5);
            Some((cx, cy, (off.0 + bd.0) as f64 + sub(g(-1, 0), g(1, 0)), (off.1 + bd.1) as f64 + sub(g(0, -1), g(0, 1))))
        })
        .collect()
}

/// Image quatre fois plus petite (moyenne), pour une première recherche large.
fn quarter(l: &[f32], w: usize, h: usize) -> (Vec<f32>, usize, usize) {
    let (qw, qh) = (w / 4, h / 4);
    let mut o = vec![0f32; qw * qh];
    o.par_chunks_mut(qw.max(1)).enumerate().for_each(|(j, row)| {
        for (i, v) in row.iter_mut().enumerate() {
            *v = (0..4).flat_map(|dy| (0..4).map(move |dx| (dx, dy))).map(|(dx, dy)| l[(j * 4 + dy) * w + i * 4 + dx]).sum::<f32>() / 16.0;
        }
    });
    (o, qw, qh)
}

/// Retrouve le petit décalage (glissement, grossissement) de l'image rendue par rapport à l'image
/// envoyée, en comparant des pavés pris hors de la zone retouchée. `aff` : pixel envoyé (x, y) ->
/// pixel rendu (a·x + b·y + c, d·x + e·y + f). Renvoie aussi la méthode retenue.
fn register(ls: &[f32], lg: &[f32], ctrl: &[bool], w: usize, h: usize) -> ([f32; 6], &'static str) {
    // D'abord en petit : le glissement d'ensemble, jusqu'à 20 pixels.
    let (qs, qw, qh) = quarter(ls, w, h);
    let (qg, _, _) = quarter(lg, w, h);
    let qc: Vec<bool> = (0..qw * qh).map(|i| ctrl[(i / qw * 4 + 1) * w + i % qw * 4 + 1]).collect();
    let coarse = matches(&qs, &qg, &qc, qw, qh, 16, 5, (0, 0));
    let off = if coarse.len() >= 2 {
        let (mut xs, mut ys): (Vec<f32>, Vec<f32>) = coarse.iter().map(|b| (b.2 as f32, b.3 as f32)).unzip();
        ((median(&mut xs) * 4.0).round() as isize, (median(&mut ys) * 4.0).round() as isize)
    } else {
        (0, 0)
    };
    // Puis en grand, autour de ce glissement.
    let found = matches(ls, lg, ctrl, w, h, 48, 5, off);
    if found.len() < 2 {
        return (ID, "aucun");
    }
    let shift = |f: &[(f64, f64, f64, f64)]| {
        let (mut xs, mut ys): (Vec<f32>, Vec<f32>) = f.iter().map(|b| (b.2 as f32, b.3 as f32)).unzip();
        [1.0, 0.0, median(&mut xs), 0.0, 1.0, median(&mut ys)]
    };
    let sane = |a: &[f32; 6]| (a[0] - 1.0).abs() < 0.02 && (a[4] - 1.0).abs() < 0.02 && a[1].abs() < 0.01 && a[3].abs() < 0.01 && a[2].abs() < 8.0 + 0.02 * w as f32 && a[5].abs() < 8.0 + 0.02 * h as f32;
    if found.len() < 6 {
        let t = shift(&found);
        return if sane(&t) { (t, "glissement") } else { (ID, "aucun") };
    }
    let mut keep = found.clone();
    let mut aff = None;
    for round in 0..3 {
        let (mut m, mut bx, mut by) = ([[0f64; 3]; 3], [0f64; 3], [0f64; 3]);
        for &(x, y, dx, dy) in &keep {
            let v = [x, y, 1.0];
            for r in 0..3 {
                for c in 0..3 {
                    m[r][c] += v[r] * v[c];
                }
                bx[r] += v[r] * (x + dx);
                by[r] += v[r] * (y + dy);
            }
        }
        let (Some(a), Some(b)) = (solve3(m, bx), solve3(m, by)) else { break };
        aff = Some([a[0] as f32, a[1] as f32, a[2] as f32, b[0] as f32, b[1] as f32, b[2] as f32]);
        if round == 2 {
            break;
        }
        let next: Vec<_> = found.iter().copied().filter(|&(x, y, dx, dy)| ((a[0] * x + a[1] * y + a[2] - x - dx).powi(2) + (b[0] * x + b[1] * y + b[2] - y - dy).powi(2)).sqrt() <= 1.0).collect();
        if next.len() < 6 {
            break;
        }
        keep = next;
    }
    match aff {
        Some(a) if sane(&a) => (a, "complet"),
        _ => {
            let t = shift(&found);
            if sane(&t) {
                (t, "glissement")
            } else {
                (ID, "aucun")
            }
        }
    }
}

/// Lecture entre quatre pixels voisins.
fn at3(p: &[[f32; 3]], w: usize, h: usize, x: f32, y: f32) -> [f32; 3] {
    let (x, y) = (x.clamp(0.0, w as f32 - 1.0), y.clamp(0.0, h as f32 - 1.0));
    let (x0, y0) = (x.floor() as usize, y.floor() as usize);
    let (x1, y1, fx, fy) = ((x0 + 1).min(w - 1), (y0 + 1).min(h - 1), x - x0 as f32, y - y0 as f32);
    let (a, b, c, d) = (p[y0 * w + x0], p[y0 * w + x1], p[y1 * w + x0], p[y1 * w + x1]);
    [0, 1, 2].map(|i| (a[i] * (1.0 - fx) + b[i] * fx) * (1.0 - fy) + (c[i] * (1.0 - fx) + d[i] * fx) * fy)
}

fn at1(p: &[f32], w: usize, h: usize, x: f32, y: f32) -> f32 {
    let (x, y) = (x.clamp(0.0, w as f32 - 1.0), y.clamp(0.0, h as f32 - 1.0));
    let (x0, y0) = (x.floor() as usize, y.floor() as usize);
    let (x1, y1, fx, fy) = ((x0 + 1).min(w - 1), (y0 + 1).min(h - 1), x - x0 as f32, y - y0 as f32);
    (p[y0 * w + x0] * (1.0 - fx) + p[y0 * w + x1] * fx) * (1.0 - fy) + (p[y1 * w + x0] * (1.0 - fx) + p[y1 * w + x1] * fx) * fy
}

/// Une retouche IA prête à être posée sur la photo.
pub struct Patch {
    pub zone: Zone,
    pub pw: usize,
    pub ph: usize,
    /// Taille de la photo quand la retouche a été faite : si elle a changé, la retouche ne s'applique plus.
    pub full: [usize; 2],
    /// Résultat de l'IA, recalé et remis aux couleurs de la photo (lumière de la photo).
    pub p: Vec<[f32; 3]>,
    /// Où le poser : 0 = la photo d'origine, 1 = le résultat. Nul hors de la zone et de son bord doux.
    pub alpha: Vec<f32>,
    /// Où reprendre le grain fin de la photo d'origine : 1 = l'IA a peu changé, 0 = elle a refait.
    pub keep: Vec<f32>,
}

/// Ce que le recollage a mesuré, gardé avec la retouche pour la reconstruire sans rien recalculer.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct Recipe {
    pub aff: [f32; 6],
    pub reg: String,
    /// Correction de couleur appliquée au résultat (rouge, vert, bleu).
    pub cg: [f32; 3],
    /// Écart de la zone retouchée avec l'origine : luminosité (en diaphragmes), rouge/vert, bleu/vert.
    pub shift: [f32; 3],
}

/// L'image rendue (PNG ou JPEG) en valeurs affichées linéaires, à la taille voulue.
fn decode_lin(got: &[u8], pw: usize, ph: usize) -> R<Vec<[f32; 3]>> {
    let img = image::load_from_memory(got).map_err(|_| "L'image rendue par l'IA est illisible.".to_string())?;
    if ((img.width() as f64 / img.height() as f64) / (pw as f64 / ph as f64) - 1.0).abs() > 0.02 {
        return Err("L'IA a rendu une image d'une autre forme que la zone envoyée. Rien n'a été modifié.".into());
    }
    let img = if img.width() as usize != pw || img.height() as usize != ph { img.resize_exact(pw as u32, ph as u32, image::imageops::FilterType::CatmullRom) } else { img };
    let rgb = img.to_rgb8();
    let lut: Vec<f32> = (0..256).map(|i| eotf(i as f32 / 255.0)).collect();
    Ok(rgb.as_raw().par_chunks(3).map(|p| [lut[p[0] as usize], lut[p[1] as usize], lut[p[2] as usize]]).collect())
}

/// Recale l'image rendue et la remet aux couleurs de l'envoi (valeurs affichées linéaires).
fn settle(g: Vec<[f32; 3]>, pw: usize, ph: usize, r: &Recipe) -> Vec<[f32; 3]> {
    let (a, cg) = (r.aff, r.cg);
    if r.reg == "aucun" {
        return g.par_iter().map(|p| [p[0] * cg[0], p[1] * cg[1], p[2] * cg[2]]).collect();
    }
    (0..pw * ph)
        .into_par_iter()
        .map(|i| {
            let (x, y) = ((i % pw) as f32, (i / pw) as f32);
            let p = at3(&g, pw, ph, a[0] * x + a[1] * y + a[2], a[3] * x + a[4] * y + a[5]);
            [p[0] * cg[0], p[1] * cg[1], p[2] * cg[2]]
        })
        .collect()
}

/// Transforme l'image rendue par l'IA en retouche posable. `sent` : la zone envoyée (lumière de la
/// photo), `got` : PNG ou JPEG rendu, `mask` : 255 = zone retouchable, tous à `pw`×`ph`.
pub fn process(sent: &[[f32; 3]], got: &[u8], mask: &[u8], zone: Zone, pw: usize, ph: usize, full: [usize; 2], tone: &Tone) -> R<(Patch, Recipe)> {
    let n = pw * ph;
    if sent.len() != n || mask.len() != n {
        return Err("Tailles incohérentes.".into());
    }
    let g = decode_lin(got, pw, ph)?;
    let s: Vec<[f32; 3]> = sent.par_iter().map(|p| tone.fwd(*p)).collect();
    let enc = |v: &[[f32; 3]]| -> Vec<f32> { v.par_iter().map(|c| oetf(lum(*c))).collect() };
    // Pixels sûrs : loin de la zone retouchée. S'il n'en reste presque pas, on prend tout.
    let far = dilate(mask, pw, ph, 16);
    let mut ctrl: Vec<bool> = far.iter().map(|v| *v == 0).collect();
    let few = ctrl.iter().filter(|c| **c).count() * 20 < n;
    if few {
        ctrl.iter_mut().for_each(|c| *c = true);
    }
    let (aff, reg) = register(&enc(&s), &enc(&g), &ctrl, pw, ph);
    let mut rec = Recipe { aff, reg: reg.to_string(), cg: [1.0; 3], shift: [0.0; 3] };
    let g0 = settle(g, pw, ph, &rec);
    // Couleur : sur les pixels sûrs et non écrêtés, le résultat doit égaler l'envoi.
    let ok = |v: f32| v > 0.002 && v < 0.95;
    let step = (n / 60_000).max(1);
    if !few {
        for c in 0..3 {
            let mut d: Vec<f32> = (0..n).step_by(step).filter(|&i| ctrl[i] && (0..3).all(|k| ok(s[i][k]) && ok(g0[i][k]))).map(|i| (s[i][c] + 0.004).ln() - (g0[i][c] + 0.004).ln()).collect();
            if d.len() >= 2000 {
                rec.cg[c] = median(&mut d).exp().clamp(0.8, 1.25);
            }
        }
    }
    let cg = rec.cg;
    let g: Vec<[f32; 3]> = g0.par_iter().map(|p| [p[0] * cg[0], p[1] * cg[1], p[2] * cg[2]]).collect();
    // Où poser : la zone un peu élargie, à bord doux. Là où l'envoi et le résultat sont tous deux
    // brûlés, on garde l'origine (le RAW y a plus de matière que l'image envoyée).
    let burnt: Vec<f32> = (0..n).into_par_iter().map(|i| if (0..3).any(|c| s[i][c] > 0.955 && g[i][c] > 0.955) { 1.0 } else { 0.0 }).collect();
    let burnt = blur(&burnt, pw, ph, 2);
    let alpha: Vec<f32> = blur(&dilate(mask, pw, ph, 8).iter().map(|v| *v as f32 / 255.0).collect::<Vec<_>>(), pw, ph, 8).iter().zip(&burnt).map(|(a, b)| a * (1.0 - b)).collect();
    // Où garder le grain d'origine : là où l'IA a peu changé l'image.
    let e = 0.0018f32;
    let diff: Vec<f32> = (0..n).into_par_iter().map(|i| (0..3).map(|c| ((g[i][c] + e) / (s[i][c] + e)).log2().abs()).fold(0f32, f32::max)).collect();
    let keep: Vec<f32> = blur(&diff, pw, ph, 3).iter().map(|d| { let t = ((d - 0.2) / 0.4).clamp(0.0, 1.0); 1.0 - t * t * (3.0 - 2.0 * t) }).collect();
    // Écart de teinte et de luminosité dans la zone retouchée.
    let inside: Vec<usize> = (0..n).step_by(step).filter(|&i| alpha[i] > 0.5 && (0..3).all(|k| ok(s[i][k]) && ok(g[i][k]))).collect();
    if inside.len() >= 200 {
        let m = |f: &dyn Fn(usize) -> f32| median(&mut inside.iter().map(|&i| f(i)).collect::<Vec<_>>());
        rec.shift = [m(&|i| (lum(g[i]) / lum(s[i])).log2()), m(&|i| ((g[i][0] / g[i][1]) / (s[i][0] / s[i][1])).log2()), m(&|i| ((g[i][2] / g[i][1]) / (s[i][2] / s[i][1])).log2())];
    }
    let p: Vec<[f32; 3]> = g.par_iter().map(|c| tone.inv(c.map(|v| v.min(1.0)))).collect();
    Ok((Patch { zone, pw, ph, full, p, alpha, keep }, rec))
}

/// Reconstruit une retouche rangée : l'image de l'IA telle que reçue, plus la recette mesurée à l'époque.
fn rebuild(got: &[u8], alpha: &[u8], keep: &[u8], zone: Zone, pw: usize, ph: usize, full: [usize; 2], tone: &Tone, rec: &Recipe) -> R<Patch> {
    let gray = |b: &[u8]| -> R<Vec<f32>> {
        let i = image::load_from_memory(b).map_err(|_| "Retouche IA illisible.".to_string())?.to_luma8();
        if i.width() as usize != pw || i.height() as usize != ph {
            return Err("Retouche IA illisible.".into());
        }
        Ok(i.as_raw().iter().map(|v| *v as f32 / 255.0).collect())
    };
    let g = settle(decode_lin(got, pw, ph)?, pw, ph, rec);
    Ok(Patch { zone, pw, ph, full, p: g.par_iter().map(|c| tone.inv(c.map(|v| v.min(1.0)))).collect(), alpha: gray(alpha)?, keep: gray(keep)? })
}

/// Pose la retouche sur une image de la photo à n'importe quelle taille (`tw`×`th` pour une photo
/// de `fw`×`fh`), avec l'intensité `k` (0 à 1). Hors de la zone, aucun pixel n'est touché.
pub fn apply(patch: &Patch, px: &mut [Px], tw: usize, th: usize, fw: usize, fh: usize, k: f32) {
    use half::f16;
    let (sx, sy) = (tw as f64 / fw as f64, th as f64 / fh as f64);
    let z = patch.zone;
    let (x0, y0) = ((z.x as f64 * sx).floor() as usize, (z.y as f64 * sy).floor() as usize);
    let (x1, y1) = ((((z.x + z.w) as f64 * sx).ceil() as usize).min(tw), (((z.y + z.h) as f64 * sy).ceil() as usize).min(th));
    if x1 <= x0 || y1 <= y0 || k <= 0.0 {
        return;
    }
    let (pw, ph) = (patch.pw, patch.ph);
    let big = (z.w as f64 * sx) > pw as f64 * 1.02;
    // Agrandissement (export en pleine définition) : la zone d'origine ramenée à la taille de la
    // retouche sert à retrouver le grain fin que l'image de l'IA, plus petite, n'a pas.
    let low: Vec<[f32; 3]> = if big {
        let view = Img { w: tw, h: th, px: Vec::new(), raw: false, gain: 1.0, note: String::new() };
        let zz = Zone { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
        let mut out = vec![[0f32; 3]; pw * ph];
        out.par_chunks_mut(pw).enumerate().for_each(|(j, row)| {
            let (ya, yb) = (zz.y + j * zz.h / ph, (zz.y + ((j + 1) * zz.h / ph).max(j * zz.h / ph + 1)).min(view.h));
            for (i, o) in row.iter_mut().enumerate() {
                let (xa, xb) = (zz.x + i * zz.w / pw, (zz.x + ((i + 1) * zz.w / pw).max(i * zz.w / pw + 1)).min(view.w));
                let (mut a, mut n) = ([0f32; 3], 0f32);
                for y in ya..yb {
                    for p in &px[y * tw + xa..y * tw + xb] {
                        a[0] += p[0].to_f32();
                        a[1] += p[1].to_f32();
                        a[2] += p[2].to_f32();
                        n += 1.0;
                    }
                }
                *o = a.map(|v| v / n.max(1.0));
            }
        });
        out
    } else {
        Vec::new()
    };
    let k = k.min(1.0);
    px[y0 * tw..y1 * tw].par_chunks_mut(tw).enumerate().for_each(|(j, row)| {
        let v = (((y0 + j) as f64 + 0.5) / sy - z.y as f64) / z.h as f64 * ph as f64 - 0.5;
        for x in x0..x1 {
            let u = ((x as f64 + 0.5) / sx - z.x as f64) / z.w as f64 * pw as f64 - 0.5;
            let (u, v) = (u as f32, v as f32);
            let a = at1(&patch.alpha, pw, ph, u, v) * k;
            if a <= 0.0005 {
                continue;
            }
            let o = [row[x][0].to_f32(), row[x][1].to_f32(), row[x][2].to_f32()];
            let mut d = at3(&patch.p, pw, ph, u, v);
            if big {
                let (kp, s) = (at1(&patch.keep, pw, ph, u, v), at3(&low, pw, ph, u, v));
                for c in 0..3 {
                    let e = 0.001;
                    d[c] *= 1.0 + kp * (((o[c] + e) / (s[c] + e)).clamp(0.25, 4.0) - 1.0);
                }
            }
            row[x] = [0, 1, 2].map(|c| f16::from_f32(o[c] + a * (d[c] - o[c])));
        }
    });
}

// ---------- rangement à côté de la photo ----------

/// Retouches IA d'une photo : « DSC_1.NEF » -> « DSC_1.NEF.s8ia », à côté d'elle. Ce fichier la suit
/// quand on la copie, la déplace, la renomme ou la supprime, comme ses réglages.
pub fn store_path(path: &Path) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(".s8ia");
    PathBuf::from(s)
}

const MAGIC: &[u8] = b"S8IA1\n";

/// Une retouche rangée : ce qu'il faut pour la reposer, et d'où elle vient. Les trois images
/// (résultat de l'IA tel que reçu, masque de pose, masque de grain) suivent dans le fichier.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct Entry {
    pub id: String,
    pub zone: Zone,
    pub pw: usize,
    pub ph: usize,
    pub full: [usize; 2],
    pub raw: bool,
    pub gain: f32,
    pub ev: f32,
    #[serde(flatten)]
    pub rec: Recipe,
    pub tool: String,
    pub label: String,
    pub prompt: String,
    pub model: String,
    pub size: String,
    pub usage: [u64; 3],
    /// Date de l'envoi (secondes depuis 1970).
    pub t: u64,
    /// Place de chaque image dans le fichier : début et longueur, après l'en-tête.
    img: [usize; 2],
    alpha: [usize; 2],
    keep: [usize; 2],
}

#[derive(Default)]
struct Store {
    entries: Vec<Entry>,
    blobs: Vec<u8>,
}

impl Store {
    fn blob(&self, at: [usize; 2]) -> R<&[u8]> {
        self.blobs.get(at[0]..at[0].saturating_add(at[1])).ok_or_else(|| "Fichier de retouches IA abîmé.".to_string())
    }

    fn push(&mut self, mut e: Entry, img: &[u8], alpha: &[u8], keep: &[u8]) {
        let mut add = |b: &[u8]| {
            let at = [self.blobs.len(), b.len()];
            self.blobs.extend_from_slice(b);
            at
        };
        e.img = add(img);
        e.alpha = add(alpha);
        e.keep = add(keep);
        self.entries.push(e);
    }
}

fn read_store(photo: &Path) -> R<Store> {
    let Ok(b) = fs::read(store_path(photo)) else { return Ok(Store::default()) };
    let bad = || "Fichier de retouches IA abîmé.".to_string();
    if b.len() < MAGIC.len() + 4 || &b[..MAGIC.len()] != MAGIC {
        return Err(bad());
    }
    let n = u32::from_le_bytes(b[MAGIC.len()..MAGIC.len() + 4].try_into().unwrap()) as usize;
    let head = b.get(MAGIC.len() + 4..MAGIC.len() + 4 + n).ok_or_else(bad)?;
    let entries: Vec<Entry> = serde_json::from_slice(head).map_err(|_| bad())?;
    Ok(Store { entries, blobs: b[MAGIC.len() + 4 + n..].to_vec() })
}

/// Écrit le fichier d'un coup (fichier provisoire puis renommage). Sans retouche, le fichier disparaît.
fn write_store(photo: &Path, s: &Store) -> R<()> {
    let p = store_path(photo);
    if s.entries.is_empty() {
        let _ = fs::remove_file(&p);
        return Ok(());
    }
    if !photo.is_file() {
        return Err("La photo est introuvable : le disque est-il branché ?".into());
    }
    let head = serde_json::to_vec(&s.entries).map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity(MAGIC.len() + 4 + head.len() + s.blobs.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&(head.len() as u32).to_le_bytes());
    out.extend_from_slice(&head);
    out.extend_from_slice(&s.blobs);
    let mut t = p.as_os_str().to_owned();
    t.push(".planche-part");
    let tmp = PathBuf::from(t);
    fs::write(&tmp, &out).and_then(|_| fs::rename(&tmp, &p)).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Impossible d'enregistrer la retouche IA à côté de la photo : {e}")
    })
}

/// Change quand le fichier des retouches change (pour savoir si une image gardée en mémoire est encore bonne).
pub fn stamp(path: &str) -> String {
    fs::metadata(store_path(Path::new(path))).map(|m| format!("{}-{:?}", m.len(), m.modified().ok())).unwrap_or_default()
}

/// Les retouches IA de cette photo, sans leurs images.
pub fn list(path: &str) -> R<Vec<Value>> {
    Ok(read_store(Path::new(path))?.entries.iter().map(|e| {
        let mut v = serde_json::to_value(e).unwrap_or_default();
        for k in ["img", "alpha", "keep"] {
            v.as_object_mut().map(|o| o.remove(k));
        }
        v
    }).collect())
}

/// Retire des retouches du fichier (les autres gardent leurs images).
pub fn remove(path: &str, ids: &[String]) -> R<()> {
    let photo = Path::new(path);
    let old = read_store(photo)?;
    let mut new = Store::default();
    for e in old.entries.iter().filter(|e| !ids.contains(&e.id)) {
        new.push(e.clone(), old.blob(e.img)?, old.blob(e.alpha)?, old.blob(e.keep)?);
    }
    write_store(photo, &new)
}

/// Une ligne des réglages de la photo : quelle retouche, posée ou non, à quelle intensité.
#[derive(serde::Deserialize)]
struct Ref {
    id: String,
    #[serde(default = "yes")]
    on: bool,
    #[serde(default = "one")]
    k: f32,
}

fn yes() -> bool {
    true
}

fn one() -> f32 {
    1.0
}

fn refs(v: &Value) -> Vec<Ref> {
    serde_json::from_value::<Vec<Ref>>(v.clone()).unwrap_or_default().into_iter().filter(|r| r.on && r.k > 0.0).collect()
}

/// Y a-t-il au moins une retouche IA à poser ?
pub fn any_on(v: &Value) -> bool {
    !refs(v).is_empty()
}

/// Retouches reconstruites gardées en mémoire (les dernières, dans la limite de 40 millions de pixels).
fn patch_of(path: &str, id: &str) -> R<Arc<Patch>> {
    static C: Mutex<Vec<(String, Arc<Patch>)>> = Mutex::new(Vec::new());
    let key = format!("{path}|{id}|{}", stamp(path));
    if let Some((_, p)) = C.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(k, _)| *k == key) {
        return Ok(p.clone());
    }
    let s = read_store(Path::new(path))?;
    let e = s.entries.iter().find(|e| e.id == id).ok_or_else(|| "Retouche IA introuvable à côté de la photo.".to_string())?;
    let tone = Tone::new(e.raw, e.gain, e.ev);
    let p = Arc::new(rebuild(s.blob(e.img)?, s.blob(e.alpha)?, s.blob(e.keep)?, e.zone, e.pw, e.ph, e.full, &tone, &e.rec)?);
    let mut c = C.lock().unwrap_or_else(|e| e.into_inner());
    c.insert(0, (key, p.clone()));
    let mut total = 0;
    c.retain(|(_, p)| {
        total += p.pw * p.ph;
        total <= 40_000_000 || total == p.pw * p.ph
    });
    Ok(p)
}

/// Pose sur une image de la photo (`tw`×`th`) les retouches IA listées dans ses réglages, dans l'ordre.
/// Ne fait jamais échouer l'ouverture : ce qui n'a pas pu être posé est dit dans la note rendue.
pub fn apply_refs(path: &str, list: &Value, px: &mut [Px], tw: usize, th: usize, fw: usize, fh: usize) -> String {
    let mut note = String::new();
    for r in refs(list) {
        match patch_of(path, &r.id) {
            Ok(p) if p.full == [fw, fh] => apply(&p, px, tw, th, fw, fh, r.k),
            Ok(_) => note = "La photo a été tournée ou remplacée : ses retouches IA ne sont pas appliquées.".into(),
            Err(e) => note = e,
        }
    }
    note
}

// ---------- une retouche, du clic au fichier ----------

/// Demande venue de l'interface.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunReq {
    pub path: String,
    /// Clé Google : ne sert qu'à l'envoi, n'est ni rangée ni affichée.
    pub key: String,
    /// Modèle Google, ou « demo » : aucune photo n'est envoyée, le résultat est fabriqué sur place.
    pub model: String,
    pub size: String,
    pub prompt: String,
    /// Zone peinte : PNG gris couvrant toute la photo, en base64. Absente = toute la photo.
    pub mask: Option<String>,
    /// Le modèle sait-il ne toucher que la zone peinte ?
    #[serde(default)]
    pub strict: bool,
    /// Marge ajoutée autour de la zone, en fraction du grand côté de la photo (une coiffure a besoin de place).
    #[serde(default)]
    pub grow: f32,
    #[serde(default)]
    pub ev: f32,
    /// Retouches IA déjà posées (liste des réglages) : la nouvelle part de leur résultat.
    #[serde(default)]
    pub prior: Value,
    #[serde(default)]
    pub tool: String,
    #[serde(default)]
    pub label: String,
}

#[derive(Debug, serde::Serialize)]
pub struct RunOut {
    pub id: String,
    pub reg: String,
    pub shift: [f32; 3],
    pub usage: [u64; 3],
    pub text: String,
}

/// Résultat fabriqué sur place pour la démonstration et les essais : la zone est adoucie et
/// l'image glisse d'un pixel, comme le ferait une vraie réponse.
fn demo_reply(base: &[u8], mask: &[u8], pw: usize, ph: usize) -> R<Reply> {
    let g = decode_lin(base, pw, ph)?;
    let soft = |c: usize| blur(&g.iter().map(|p| p[c]).collect::<Vec<_>>(), pw, ph, 5);
    let (r, gg, b) = (soft(0), soft(1), soft(2));
    let m = blur(&mask.iter().map(|v| *v as f32 / 255.0).collect::<Vec<_>>(), pw, ph, 3);
    let mut out = vec![0u8; pw * ph * 3];
    out.par_chunks_mut(3).enumerate().for_each(|(i, o)| {
        let (x, y) = (i % pw, i / pw);
        let j = y * pw + x.saturating_sub(1);
        let c = [g[j][0] + m[j] * (r[j] - g[j][0]), g[j][1] + m[j] * (gg[j] - g[j][1]), g[j][2] + m[j] * (b[j] - g[j][2])];
        for k in 0..3 {
            o[k] = (oetf(c[k]) * 255.0).round() as u8;
        }
    });
    Ok(Reply { image: png(image::DynamicImage::ImageRgb8(image::RgbImage::from_raw(pw as u32, ph as u32, out).ok_or("image")?))?, text: "Démonstration : rien n'a été envoyé.".into(), usage: [0; 3] })
}

fn gray_png(v: &[f32], w: usize, h: usize) -> R<Vec<u8>> {
    mask_png(&v.iter().map(|x| (x.clamp(0.0, 1.0) * 255.0).round() as u8).collect::<Vec<_>>(), w, h)
}

/// Envoie la zone à l'IA, recolle le résultat et le range à côté de la photo.
pub fn run(r: &RunReq) -> R<RunOut> {
    let photo = Path::new(&r.path);
    if r.prompt.trim().is_empty() {
        return Err("Consigne vide.".into());
    }
    let demo = r.model == "demo" || r.key.trim() == "demo";
    if !demo && r.key.trim().is_empty() {
        return Err("Ajoutez d'abord votre clé Google dans Réglages → Retouche IA.".into());
    }
    if read_store(photo)?.entries.len() >= 8 {
        return Err("Cette photo a déjà 8 retouches IA : retirez-en une avant d'en ajouter.".into());
    }
    let img = crate::develop::patched(&r.path, &r.prior)?;
    let (fw, fh) = (img.w, img.h);
    // La zone peinte, ou toute la photo.
    let (mask, mw, mh) = match &r.mask {
        Some(b) => {
            let bytes = base64::engine::general_purpose::STANDARD.decode(b.trim()).map_err(|_| "Zone illisible.".to_string())?;
            let m = image::load_from_memory(&bytes).map_err(|_| "Zone illisible.".to_string())?.to_luma8();
            let (w, h) = (m.width() as usize, m.height() as usize);
            if w.max(h) > 4096 {
                return Err("Zone illisible.".into());
            }
            let g = (r.grow.clamp(0.0, 0.2) * w.max(h) as f32).round() as usize;
            (if g > 0 { dilate(m.as_raw(), w, h, g) } else { m.into_raw() }, w, h)
        }
        None => (vec![255u8; 4], 2, 2),
    };
    let zone = if r.mask.is_some() {
        crop_rect(&mask, mw, mh, fw, fh)?
    } else if fw.min(fh) < MIN_SIDE || fw.max(fh) > 8 * fw.min(fh) {
        return Err("Photo trop petite ou trop allongée pour la retouche IA.".into());
    } else {
        Zone { x: 0, y: 0, w: fw, h: fh }
    };
    let (pw, ph) = patch_size(&zone);
    let tone = Tone::new(img.raw, img.gain, r.ev);
    let sent = crop_reduce(&img, &zone, pw, ph);
    let m = if r.mask.is_some() { mask_patch(&mask, mw, mh, fw, fh, &zone, pw, ph) } else { vec![255u8; pw * ph] };
    let base = base_png(&sent, pw, ph, &tone)?;
    let mpng = mask_png(&m, pw, ph)?;
    let strict = r.mask.is_some() && r.strict;
    // Avec une zone stricte, Google rend l'image à la taille envoyée.
    let size = if strict { if pw.max(ph) <= 1024 { "1K" } else { "2K" } } else { r.size.as_str() };
    let reply = if demo { demo_reply(&base, &m, pw, ph)? } else { google(&r.key, &Ask { model: &r.model, prompt: &r.prompt, base_png: &base, mask_png: strict.then_some(&mpng[..]), size })? };
    // L'IA a pu rendre plus grand que l'envoi (4K, 8K) : on travaille alors à sa taille, sans dépasser la photo.
    let got = image::load_from_memory(&reply.image).map_err(|_| "L'image rendue par l'IA est illisible.".to_string())?;
    let (gw, big) = (got.width() as usize, got.width() as usize > pw + pw / 20 && zone.w > pw);
    drop(got);
    let (pw, ph, sent, m) = if big {
        let w2 = gw.min(zone.w);
        let h2 = ((w2 as f64 * zone.h as f64 / zone.w as f64).round() as usize).max(1);
        let m2 = if r.mask.is_some() { mask_patch(&mask, mw, mh, fw, fh, &zone, w2, h2) } else { vec![255u8; w2 * h2] };
        (w2, h2, crop_reduce(&img, &zone, w2, h2), m2)
    } else {
        (pw, ph, sent, m)
    };
    let (patch, rec) = process(&sent, &reply.image, &m, zone, pw, ph, [fw, fh], &tone)?;
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let id = format!("{:08x}", (t ^ (t >> 32)) as u32);
    let e = Entry {
        id: id.clone(), zone, pw, ph, full: [fw, fh], raw: img.raw, gain: img.gain, ev: r.ev, rec: rec.clone(),
        tool: r.tool.clone(), label: r.label.clone(), prompt: r.prompt.clone(), model: r.model.clone(), size: size.to_string(), usage: reply.usage, t: (t / 1_000_000_000) as u64,
        img: [0; 2], alpha: [0; 2], keep: [0; 2],
    };
    let mut s = read_store(photo)?;
    s.push(e, &reply.image, &gray_png(&patch.alpha, pw, ph)?, &gray_png(&patch.keep, pw, ph)?);
    write_store(photo, &s)?;
    Ok(RunOut { id, reg: rec.reg, shift: rec.shift, usage: reply.usage, text: reply.text.chars().take(300).collect() })
}

// ---------- Google ----------

/// Une demande de retouche.
pub struct Ask<'a> {
    pub model: &'a str,
    pub prompt: &'a str,
    pub base_png: &'a [u8],
    /// Avec un masque, l'IA ne touche que le blanc (Nano Banana 3 seulement).
    pub mask_png: Option<&'a [u8]>,
    /// « 1K », « 2K », « 4K » ou « 8K ».
    pub size: &'a str,
}

/// Ce que l'IA a rendu.
#[derive(Debug)]
pub struct Reply {
    pub image: Vec<u8>,
    pub text: String,
    /// Jetons facturés : entrée, sortie, réflexion.
    pub usage: [u64; 3],
}

fn google_body(a: &Ask) -> Value {
    let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
    let mut input = vec![];
    match a.mask_png {
        Some(m) => {
            input.push(json!({ "type": "image", "mime_type": "image/png", "data": b64(a.base_png), "annotations": [{ "type": "image_metadata", "reference_type": "base_image" }] }));
            input.push(json!({ "type": "image", "mime_type": "image/png", "data": b64(m), "annotations": [{ "type": "image_metadata", "reference_type": "mask" }] }));
        }
        None => input.push(json!({ "type": "image", "mime_type": "image/png", "data": b64(a.base_png) })),
    }
    input.push(json!({ "type": "text", "text": a.prompt }));
    json!({
        "model": a.model,
        "input": input,
        "response_format": { "type": "image", "mime_type": "image/png", "image_size": a.size },
        "generation_config": { "thinking_level": "medium" },
        // La photo n'est pas gardée chez Google après la réponse.
        "store": false,
    })
}

/// Cherche l'image et le texte dans la réponse, quelle que soit sa forme exacte.
fn google_parse(v: &Value) -> R<Reply> {
    fn walk(v: &Value, img: &mut Option<String>, text: &mut String) {
        match v {
            Value::Object(o) => {
                match (o.get("type").and_then(Value::as_str), o.get("data").and_then(Value::as_str), o.get("text").and_then(Value::as_str)) {
                    (Some("image"), Some(d), _) if img.is_none() && d.len() > 100 => *img = Some(d.to_string()),
                    (Some("text"), _, Some(t)) => {
                        text.push_str(t);
                        text.push(' ');
                    }
                    _ => {}
                }
                for (k, x) in o {
                    if k != "input" && k != "usage" {
                        walk(x, img, text);
                    }
                }
            }
            Value::Array(a) => a.iter().for_each(|x| walk(x, img, text)),
            _ => {}
        }
    }
    let (mut img, mut text) = (None, String::new());
    // D'abord les étapes de réponse du modèle, puis toute la réponse (forme `output_image`).
    for s in v["steps"].as_array().into_iter().flatten().filter(|s| s["type"] == "model_output") {
        walk(s, &mut img, &mut text);
    }
    if img.is_none() {
        if let Some(d) = v["output_image"]["data"].as_str() {
            img = Some(d.to_string());
        } else {
            text.clear();
            walk(v, &mut img, &mut text);
        }
    }
    let u = |k: &str| v["usage"][k].as_u64().unwrap_or(0);
    let usage = [u("total_input_tokens"), u("total_output_tokens"), u("total_thought_tokens")];
    let text = text.trim().to_string();
    let Some(d) = img else {
        let t: String = text.chars().take(200).collect();
        return Err(format!("Google n'a pas rendu d'image (photo ou consigne refusée). Rien n'a été modifié. {t}").trim().to_string());
    };
    let image = base64::engine::general_purpose::STANDARD.decode(d.trim()).map_err(|_| "L'image rendue par Google est illisible.".to_string())?;
    Ok(Reply { image, text, usage })
}

/// Envoie la demande à Google. Un seul essai : recommencer serait un deuxième envoi payant.
pub fn google(key: &str, a: &Ask) -> R<Reply> {
    let key = key.trim();
    if key.is_empty() {
        return Err("Ajoutez d'abord votre clé Google dans Réglages → Retouche IA.".into());
    }
    if !model_ok(a.model) {
        return Err("Nom de modèle invalide.".into());
    }
    let r = http(320)?.post(format!("{BASE}/interactions")).header("x-goog-api-key", key).json(&google_body(a)).send().map_err(|e| {
        if e.is_timeout() {
            "Pas de réponse après 5 minutes. Il est possible que Google ait quand même compté cet envoi.".to_string()
        } else {
            net_err(e, key)
        }
    })?;
    let st = r.status().as_u16();
    let body = r.text().unwrap_or_default();
    if st != 200 {
        return Err(scrub(&refusal(st, &body), key));
    }
    let v: Value = serde_json::from_str(&body).map_err(|_| "Réponse de Google illisible.".to_string())?;
    google_parse(&v).map_err(|e| scrub(&e, key))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn noms_de_modeles() {
        assert!(model_ok("gemini-nano-banana-3"));
        assert!(model_ok("gemini-3.1-flash-image"));
        for bad in ["", "a/b", "a?key=1", "../x", "A", "a b", "a:generateContent"] {
            assert!(!model_ok(bad), "{bad}");
        }
    }

    #[test]
    fn la_cle_ne_sort_jamais_dans_un_message() {
        let key = "AIzaSyD-EXEMPLE-0123456789";
        let body = format!(r#"{{"error":{{"code":418,"message":"bad key {key} given"}}}}"#);
        let m = scrub(&refusal(418, &body), key);
        assert!(!m.contains(key) && m.contains("***"), "{m}");
        assert_eq!(scrub("rien", ""), "rien");
    }

    #[test]
    fn refus_dits_simplement() {
        assert!(refusal(400, r#"{"error":{"message":"API key not valid. Please pass a valid API key."}}"#).contains("n'est pas valide"));
        assert!(refusal(403, "").contains("refusée"));
        assert!(refusal(404, "pas du json").contains("modèle"));
        assert!(refusal(429, "").contains("limite"));
        assert!(refusal(503, "").contains("surchargé"));
        assert!(refusal(400, r#"{"error":{"message":"Invalid value at 'x'"}}"#).contains("Invalid value"));
        assert!(key_test("  ", "gemini-nano-banana-3").is_err());
        assert!(key_test("abc", "a/b").unwrap_err().contains("invalide"));
    }

    fn close(a: [f32; 3], b: [f32; 3], tol: f32) -> bool {
        (0..3).all(|i| (a[i] - b[i]).abs() <= tol * b[i].abs().max(0.02))
    }

    #[test]
    fn aller_retour_des_couleurs() {
        let cols = [[0.18f32, 0.18, 0.18], [0.02, 0.03, 0.05], [0.6, 0.3, 0.1], [0.05, 0.4, 0.9], [1.1, 0.9, 0.7], [0.3, 0.2, 0.15], [0.001, 0.001, 0.002]];
        for (raw, gain, ev) in [(true, 2.4f32, 0.0f32), (true, 1.0, 1.0), (true, 6.0, -1.5), (false, 1.0, 0.0), (false, 1.0, 0.7)] {
            let t = Tone::new(raw, gain, ev);
            for c in cols {
                let p = if raw { c.map(|v| v / gain) } else { c.map(|v| v.min(0.9)) };
                let y = t.fwd(p);
                if y.iter().any(|v| *v > 0.985) {
                    continue; // écrêté : pas d'inverse exact
                }
                assert!(close(t.inv(y), p, 0.004), "{raw} {gain} {ev} {p:?} -> {y:?} -> {:?}", t.inv(y));
            }
        }
        // Le gris moyen reste le gris moyen ; une photo déjà développée ne change pas sans exposition.
        let y = Tone::new(true, 2.0, 0.0).fwd([0.09; 3]);
        assert!((y[0] - 0.18).abs() < 0.003, "{y:?}");
        assert!(close(Tone::new(false, 1.0, 0.0).fwd([0.4, 0.2, 0.7]), [0.4, 0.2, 0.7], 0.002));
        assert!((oetf(eotf(0.5)) - 0.5).abs() < 1e-4 && (eotf(oetf(0.002)) - 0.002).abs() < 1e-5);
    }

    fn blob(mw: usize, mh: usize, x0: usize, y0: usize, x1: usize, y1: usize) -> Vec<u8> {
        (0..mw * mh).map(|i| if (x0..x1).contains(&(i % mw)) && (y0..y1).contains(&(i / mw)) { 255 } else { 0 }).collect()
    }

    #[test]
    fn rectangle_envoye() {
        // Masque 200×100 sur une photo 6000×3000 : zone de 600×300 pixels au centre.
        let z = crop_rect(&blob(200, 100, 90, 45, 110, 55), 200, 100, 6000, 3000).unwrap();
        assert_eq!(z, Zone { x: 2572, y: 1222, w: 856, h: 556 });
        assert_eq!(patch_size(&z), (856, 556));
        // Grande zone : réduite à 2048 au plus, sans dépasser la photo.
        let z = crop_rect(&blob(200, 100, 10, 0, 190, 100), 200, 100, 6000, 3000).unwrap();
        assert!(z.x + z.w <= 6000 && z.y + z.h <= 3000 && z.h == 3000, "{z:?}");
        let (pw, ph) = patch_size(&z);
        assert!(pw.max(ph) == 2048 && pw.min(ph) >= 512, "{pw} {ph}");
        // Zone très fine : jamais plus allongée que 4 pour 1.
        let z = crop_rect(&blob(200, 100, 20, 50, 180, 51), 200, 100, 6000, 3000).unwrap();
        assert!(z.w <= 4 * z.h + 1 && z.h >= 512, "{z:?}");
        // Dans un coin : le rectangle reste dans la photo.
        let z = crop_rect(&blob(200, 100, 0, 0, 3, 3), 200, 100, 6000, 3000).unwrap();
        assert_eq!((z.x, z.y, z.w, z.h), (0, 0, 512, 512));
        assert!(crop_rect(&vec![0; 20000], 200, 100, 6000, 3000).unwrap_err().contains("Aucune zone"));
        assert!(crop_rect(&blob(200, 100, 0, 0, 3, 3), 200, 100, 400, 3000).unwrap_err().contains("trop petite"));
        assert!(crop_rect(&[1, 2, 3], 200, 100, 6000, 3000).is_err());
    }

    #[test]
    fn image_et_masque_envoyes() {
        use half::f16;
        // Photo 1200×800 : gauche sombre, droite claire.
        let (w, h) = (1200usize, 800usize);
        let px: Vec<[f16; 3]> = (0..w * h).map(|i| [f16::from_f32(if i % w < 600 { 0.05 } else { 0.5 }); 3]).collect();
        let img = Img { w, h, px, raw: false, gain: 1.0, note: String::new() };
        let mask = blob(120, 80, 50, 30, 70, 50);
        let z = crop_rect(&mask, 120, 80, w, h).unwrap();
        let (pw, ph) = patch_size(&z);
        let s = crop_reduce(&img, &z, pw, ph);
        assert_eq!(s.len(), pw * ph);
        assert!((s[0][0] - 0.05).abs() < 1e-3 && (s[pw - 1][0] - 0.5).abs() < 1e-3, "{:?} {:?}", s[0], s[pw - 1]);
        let m = mask_patch(&mask, 120, 80, w, h, &z, pw, ph);
        let white = m.iter().filter(|v| **v == 255).count();
        // La zone peinte fait 200×200 pixels de la photo, plus 6 pixels de marge de chaque côté.
        assert!(m.iter().all(|v| *v == 0 || *v == 255) && (white as i64 - 212 * 212).abs() < 3000, "{white}");
        assert_eq!(m[0], 0);
        let tone = Tone::new(false, 1.0, 0.0);
        let b = base_png(&s, pw, ph, &tone).unwrap();
        let back = decode_reply(&b, pw, ph, &tone).unwrap();
        assert!(back.iter().zip(&s).all(|(a, b)| (a[0] - b[0]).abs() < 0.01), "aller-retour PNG");
        assert!(image::load_from_memory(&mask_png(&m, pw, ph).unwrap()).unwrap().width() as usize == pw);
        // Une réponse deux fois plus petite est ramenée à la taille ; une autre forme est refusée.
        let half = image::load_from_memory(&b).unwrap().resize_exact(pw as u32 / 2, ph as u32 / 2, image::imageops::FilterType::Triangle);
        assert_eq!(decode_reply(&png(half).unwrap(), pw, ph, &tone).unwrap().len(), pw * ph);
        let other = image::DynamicImage::new_rgb8(300, 100);
        assert!(decode_reply(&png(other).unwrap(), pw, ph, &tone).unwrap_err().contains("autre forme"));
        assert!(decode_reply(b"pas une image", pw, ph, &tone).is_err());
    }

    #[test]
    fn demande_et_reponse_google() {
        let a = Ask { model: "gemini-nano-banana-3", prompt: "Remove the sweat.", base_png: b"BASE", mask_png: Some(b"MASK"), size: "2K" };
        let b = google_body(&a);
        assert_eq!(b["store"], false);
        assert_eq!(b["input"].as_array().unwrap().len(), 3);
        assert_eq!(b["input"][0]["annotations"][0]["reference_type"], "base_image");
        assert_eq!(b["input"][1]["annotations"][0]["reference_type"], "mask");
        assert_eq!(b["input"][0]["data"], "QkFTRQ==");
        assert_eq!(b["input"][2]["text"], "Remove the sweat.");
        assert_eq!(b["response_format"], json!({ "type": "image", "mime_type": "image/png", "image_size": "2K" }));
        let b = google_body(&Ask { mask_png: None, ..a });
        assert!(b["input"].as_array().unwrap().len() == 2 && b["input"][0].get("annotations").is_none());

        let data = base64::engine::general_purpose::STANDARD.encode(vec![7u8; 300]);
        let steps = json!({ "steps": [{ "type": "thought", "content": [{ "type": "text", "text": "secret" }] },
            { "type": "model_output", "content": [{ "type": "text", "text": "Voilà." }, { "type": "image", "mime_type": "image/png", "data": data }] }],
            "usage": { "total_input_tokens": 2410, "total_output_tokens": 1680, "total_thought_tokens": 120 } });
        let r = google_parse(&steps).unwrap();
        assert_eq!((r.image.len(), r.text.as_str(), r.usage), (300, "Voilà.", [2410, 1680, 120]));
        assert_eq!(google_parse(&json!({ "output_image": { "data": data } })).unwrap().image.len(), 300);
        assert_eq!(google_parse(&json!({ "outputs": [{ "type": "image", "data": data }] })).unwrap().image.len(), 300);
        // L'image envoyée, si Google la renvoie en écho, n'est pas prise pour la réponse.
        let e = google_parse(&json!({ "input": [{ "type": "image", "data": data }], "steps": [{ "type": "model_output", "content": [{ "type": "text", "text": "I can't help with that." }] }] })).unwrap_err();
        assert!(e.contains("n'a pas rendu d'image") && e.contains("can't help"), "{e}");
        assert!(google("", &a).unwrap_err().contains("clé Google"));
    }

    fn hsh(x: u32, y: u32) -> f32 {
        let mut n = x.wrapping_mul(374_761_393).wrapping_add(y.wrapping_mul(668_265_263));
        n = (n ^ (n >> 13)).wrapping_mul(1_274_126_177);
        ((n ^ (n >> 16)) & 0xffff) as f32 / 65535.0
    }

    /// Bruit lisse, sans motif qui se répète, de maille `s` pixels.
    fn vnoise(x: f32, y: f32, s: f32) -> f32 {
        let (u, v) = (x / s, y / s);
        let (x0, y0, fx, fy) = (u.floor() as u32, v.floor() as u32, u - u.floor(), v - v.floor());
        let (fx, fy) = (fx * fx * (3.0 - 2.0 * fx), fy * fy * (3.0 - 2.0 * fy));
        (hsh(x0, y0) * (1.0 - fx) + hsh(x0 + 1, y0) * fx) * (1.0 - fy) + (hsh(x0, y0 + 1) * (1.0 - fx) + hsh(x0 + 1, y0 + 1) * fx) * fy
    }

    /// Photo d'essai : formes larges, détails moyens et grain fin d'un pixel.
    fn photo(w: usize, h: usize) -> Img {
        use half::f16;
        let px: Vec<[f16; 3]> = (0..w * h)
            .into_par_iter()
            .map(|i| {
                let (x, y) = ((i % w) as f32, (i / w) as f32);
                let t = 0.45 * vnoise(x, y, 90.0) + 0.35 * vnoise(x + 500.0, y + 300.0, 11.0) + 0.2 * hsh(x as u32, y as u32);
                let base = 0.06 + 0.34 * t;
                [f16::from_f32(base * 1.1), f16::from_f32(base), f16::from_f32(base * 0.8)]
            })
            .collect();
        Img { w, h, px, raw: false, gain: 1.0, note: String::new() }
    }

    /// Fausse réponse d'IA : l'image envoyée, glissée et grossie un peu, plus rouge, et modifiée dans la zone.
    fn fausse_reponse(base: &[u8], mask: &[u8], pw: usize, ph: usize, inside: f32) -> Vec<u8> {
        let src = image::load_from_memory(base).unwrap().to_rgb8();
        let lin: Vec<[f32; 3]> = src.as_raw().chunks(3).map(|p| [eotf(p[0] as f32 / 255.0), eotf(p[1] as f32 / 255.0), eotf(p[2] as f32 / 255.0)]).collect();
        let mut out = vec![0u8; pw * ph * 3];
        for i in 0..pw * ph {
            let (x, y) = ((i % pw) as f32, (i / pw) as f32);
            // Le pixel rendu (x, y) montre le pixel envoyé (x', y') : envoi -> rendu = 1,003·x + 1,5 ; 1,003·y − 0,75.
            let (xs, ys) = ((x - 1.5) / 1.003, (y + 0.75) / 1.003);
            let mut c = at3(&lin, pw, ph, xs, ys);
            let m = mask[(ys.round().clamp(0.0, ph as f32 - 1.0) as usize) * pw + xs.round().clamp(0.0, pw as f32 - 1.0) as usize] as f32 / 255.0;
            c = c.map(|v| v * (1.0 + m * (inside - 1.0)));
            c[0] *= 1.06;
            for k in 0..3 {
                out[i * 3 + k] = (oetf(c[k]) * 255.0).round() as u8;
            }
        }
        png(image::DynamicImage::ImageRgb8(image::RgbImage::from_raw(pw as u32, ph as u32, out).unwrap())).unwrap()
    }

    #[test]
    fn recalage_couleur_et_pose() {
        let (w, h) = (3000usize, 2000usize);
        let img = photo(w, h);
        let mask = blob(300, 200, 120, 70, 180, 130);
        let z = crop_rect(&mask, 300, 200, w, h).unwrap();
        let (pw, ph) = patch_size(&z);
        let tone = Tone::new(false, 1.0, 0.0);
        let sent = crop_reduce(&img, &z, pw, ph);
        let m = mask_patch(&mask, 300, 200, w, h, &z, pw, ph);
        let base = base_png(&sent, pw, ph, &tone).unwrap();
        let got = fausse_reponse(&base, &m, pw, ph, 0.9);
        let (p, r) = process(&sent, &got, &m, z, pw, ph, [w, h], &tone).unwrap();
        assert_eq!(r.reg, "complet");
        assert!((r.aff[0] - 1.003).abs() < 0.0007 && (r.aff[4] - 1.003).abs() < 0.0007, "{:?}", r.aff);
        assert!((r.aff[2] - 1.5).abs() < 0.25 && (r.aff[5] + 0.75).abs() < 0.25, "{:?}", r.aff);
        assert!((r.cg[0] - 1.0 / 1.06).abs() < 0.01 && (r.cg[1] - 1.0).abs() < 0.01, "{:?}", r.cg);
        // La zone a été assombrie de 10 % : c'est mesuré, sans dérive de teinte.
        assert!((r.shift[0] - 0.9f32.log2()).abs() < 0.03 && r.shift[1].abs() < 0.02 && r.shift[2].abs() < 0.02, "{:?}", r.shift);
        // Loin de la zone, la retouche recalée égale l'envoi.
        // Loin de la zone, la retouche recalée égale l'envoi (en moyenne locale : le grain d'un pixel est lissé par le recalage).
        let avg = |v: &[[f32; 3]]| { let mut a = [0f32; 3]; for y in 40..56 { for x in 40..56 { for c in 0..3 { a[c] += v[y * pw + x][c] / 256.0; } } } a };
        assert!(close(avg(&p.p), avg(&sent), 0.02), "{:?} {:?}", avg(&p.p), avg(&sent));

        // Pose en pleine définition : rien ne bouge hors de la zone, le centre s'assombrit de 10 %.
        let mut full = img.px.clone();
        apply(&p, &mut full, w, h, w, h, 1.0);
        let same = |x: usize, y: usize| full[y * w + x] == img.px[y * w + x];
        assert!(same(5, 5) && same(z.x + 2, z.y + 2) && same(w - 1, h - 1) && same(z.x + z.w - 3, z.y + z.h / 2));
        let mean = |b: &[crate::develop::Px]| (1450..1550).flat_map(|x| (950..1050).map(move |y| (x, y))).map(|(x, y)| b[y * w + x][1].to_f32()).sum::<f32>() / 10_000.0;
        let r = mean(&full) / mean(&img.px);
        assert!((r - 0.9).abs() < 0.02, "{r}");
        // Intensité à moitié : la moitié de l'effet. À zéro : rien.
        let mut half = img.px.clone();
        apply(&p, &mut half, w, h, w, h, 0.5);
        assert!((mean(&half) / mean(&img.px) - 0.95).abs() < 0.02);
        let mut none = img.px.clone();
        apply(&p, &mut none, w, h, w, h, 0.0);
        assert!(none == img.px);
        // Même retouche sur l'aperçu réduit : même effet au même endroit.
        let small = Img { w: 1500, h: 1000, px: Vec::new(), raw: false, gain: 1.0, note: String::new() };
        let mut pv: Vec<crate::develop::Px> = crop_reduce(&img, &Zone { x: 0, y: 0, w, h }, small.w, small.h).iter().map(|c| c.map(half::f16::from_f32)).collect();
        let before = pv.clone();
        apply(&p, &mut pv, 1500, 1000, w, h, 1.0);
        let ms = |b: &[crate::develop::Px]| (725..775).flat_map(|x| (475..525).map(move |y| (x, y))).map(|(x, y)| b[y * 1500 + x][1].to_f32()).sum::<f32>() / 2500.0;
        assert!((ms(&pv) / ms(&before) - 0.9).abs() < 0.02 && pv[3] == before[3]);
    }

    #[test]
    fn grain_garde_en_agrandissant() {
        // Zone de 3600 pixels de large : l'image envoyée est réduite (2048), puis reposée agrandie.
        let (w, h) = (4500usize, 3000usize);
        let img = photo(w, h);
        let mask = blob(450, 300, 60, 40, 390, 260);
        let z = crop_rect(&mask, 450, 300, w, h).unwrap();
        let (pw, ph) = patch_size(&z);
        assert!(z.w > 3000 && pw == 2048, "{z:?} {pw}");
        let tone = Tone::new(false, 1.0, 0.0);
        let sent = crop_reduce(&img, &z, pw, ph);
        let m = mask_patch(&mask, 450, 300, w, h, &z, pw, ph);
        let base = base_png(&sent, pw, ph, &tone).unwrap();
        // L'IA éclaircit un peu (+8 %) sans rien redessiner.
        let got = fausse_reponse(&base, &m, pw, ph, 1.08);
        let (p, _) = process(&sent, &got, &m, z, pw, ph, [w, h], &tone).unwrap();
        let mut full = img.px.clone();
        apply(&p, &mut full, w, h, w, h, 1.0);
        // Le relief fin (d'un pixel au suivant) est le même qu'avant, à la luminosité près.
        let rough = |b: &[crate::develop::Px]| (2000..2400).flat_map(|x| (1400..1600).map(move |y| (x, y))).map(|(x, y)| (b[y * w + x][1].to_f32() - b[y * w + x + 1][1].to_f32()).abs()).sum::<f32>();
        let r = rough(&full) / rough(&img.px);
        assert!((r - 1.08).abs() < 0.06, "grain {r}");
    }

    #[test]
    fn du_clic_au_fichier() {
        let d = std::env::temp_dir().join(format!("s8ia-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        let p = d.join("portrait.png");
        // Photo d'essai 1600×1200 enregistrée en PNG 8 bits.
        let src = photo(1600, 1200);
        let bytes: Vec<u8> = src.px.iter().flat_map(|c| c.map(|v| (oetf(v.to_f32()) * 255.0).round() as u8)).collect();
        fs::write(&p, png(image::DynamicImage::ImageRgb8(image::RgbImage::from_raw(1600, 1200, bytes).unwrap())).unwrap()).unwrap();
        let path = p.to_string_lossy().to_string();
        let mask = base64::engine::general_purpose::STANDARD.encode(mask_png(&blob(160, 120, 60, 40, 100, 80), 160, 120).unwrap());
        let req = |mask: Option<String>, prior: Value| RunReq { path: path.clone(), key: String::new(), model: "demo".into(), size: "2K".into(), prompt: "Smooth the skin.".into(), mask, strict: true, grow: 0.0, ev: 0.0, prior, tool: "peau".into(), label: "Lisser".into() };
        let out = run(&req(Some(mask.clone()), Value::Null)).unwrap();
        assert!(out.id.len() == 8 && out.reg != "aucun" && out.shift[0].abs() < 0.05, "{} {:?}", out.reg, out.shift);
        assert!(store_path(&p).exists() && !d.join("portrait.png.s8ia.planche-part").exists());
        let l = list(&path).unwrap();
        assert!(l.len() == 1 && l[0]["id"] == out.id.as_str() && l[0]["label"] == "Lisser" && l[0].get("img").is_none() && l[0]["reg"] == out.reg.as_str(), "{l:?}");
        // La clé n'est écrite nulle part ; la consigne, si.
        let raw = fs::read(store_path(&p)).unwrap();
        assert!(raw.windows(16).any(|w| w == b"Smooth the skin."));

        // Posée sur l'aperçu : la zone est adoucie, le reste est intact au bit près.
        let one = json!([{ "id": out.id, "on": true, "k": 1 }]);
        let read = |ia: &Value| -> Vec<Px> {
            let b = crate::develop::open(&path, 1600, ia).unwrap();
            let n = u32::from_le_bytes(b[..4].try_into().unwrap()) as usize;
            b[4 + n..].chunks(6).map(|c| [0, 1, 2].map(|k| half::f16::from_le_bytes([c[k * 2], c[k * 2 + 1]]))).collect()
        };
        let (plain, with) = (read(&Value::Null), read(&one));
        let rough = |b: &[Px], x0: usize, y0: usize| (x0..x0 + 100).flat_map(|x| (y0..y0 + 100).map(move |y| (x, y))).map(|(x, y)| (b[y * 1600 + x][1].to_f32() - b[y * 1600 + x + 1][1].to_f32()).abs()).sum::<f32>();
        assert!(rough(&with, 750, 550) < 0.5 * rough(&plain, 750, 550), "zone adoucie");
        assert!(with[5 * 1600 + 5] == plain[5 * 1600 + 5] && with[1190 * 1600 + 1590] == plain[1190 * 1600 + 1590]);
        // Éteinte, ou à intensité nulle : rien ne change.
        assert!(read(&json!([{ "id": out.id, "on": false, "k": 1 }])) == plain && read(&json!([{ "id": out.id, "k": 0 }])) == plain);
        // Retouche inconnue : la photo s'ouvre quand même, avec une note.
        let b = crate::develop::open(&path, 800, &json!([{ "id": "absente" }])).unwrap();
        let n = u32::from_le_bytes(b[..4].try_into().unwrap()) as usize;
        assert!(String::from_utf8_lossy(&b[4..4 + n]).contains("introuvable"));
        // En pleine définition (export) : même résultat que l'aperçu à la même taille.
        let reg = crate::develop::region(&path, 700, 500, 200, 200, &json!([]), &one).unwrap();
        let n = u32::from_le_bytes(reg[..4].try_into().unwrap()) as usize;
        let first = half::f16::from_le_bytes([reg[4 + n + 2], reg[4 + n + 3]]);
        assert_eq!(first, with[500 * 1600 + 700][1]);

        // Une deuxième retouche part du résultat de la première ; puis on retire la première.
        let out2 = run(&req(None, one.clone())).unwrap();
        assert_eq!(list(&path).unwrap().len(), 2);
        remove(&path, &[out.id.clone()]).unwrap();
        let l = list(&path).unwrap();
        assert!(l.len() == 1 && l[0]["id"] == out2.id.as_str());
        assert!(read(&json!([{ "id": out2.id }])) != plain);
        remove(&path, &[out2.id]).unwrap();
        assert!(!store_path(&p).exists());
        // Fichier abîmé : erreur claire, pas de plantage ; photo absente : rien n'est écrit.
        fs::write(store_path(&p), b"n'importe quoi").unwrap();
        assert!(list(&path).unwrap_err().contains("abîmé"));
        fs::remove_file(store_path(&p)).unwrap();
        assert!(run(&RunReq { prompt: " ".into(), ..req(None, Value::Null) }).unwrap_err().contains("vide"));
        let _ = fs::remove_dir_all(&d);
    }
}

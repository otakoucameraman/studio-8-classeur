//! « Qui est qui » et « où » : reconnaît les personnes et les décors d'un dossier.
//!
//! Tout se calcule sur l'ordinateur : aucune photo, aucun visage ne part sur internet.
//! 1. YuNet (MIT) trouve les visages ; SFace (Apache 2.0) en tire une empreinte de 128 nombres.
//! 2. MobileNetV2 (Apache 2.0) et les couleurs décrivent le décor, sans la zone de la personne.
//! 3. Les empreintes proches sont réunies ; les noms donnés par le photographe sont gardés et
//!    reconnus dans les dossiers suivants. Dans le doute on demande, on ne mélange pas.

use crate::{exifinfo, render, scan};
use base64::Engine as _;
use half::f16;
use image::{DynamicImage, RgbImage};
use rayon::prelude::*;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::fs;
use std::io::{Read, Write};
use std::collections::{BinaryHeap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};
use tract_onnx::prelude::*;

type R<T> = Result<T, String>;
type Model = Arc<TypedSimplePlan<TypedModel>>;

fn s<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

// ---------- modèles ----------

const ZOO: &str = "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models";
const HUB: &str = "https://huggingface.co/opencv";
/// Nom, adresses (la seconde sert de secours), empreinte SHA-256.
fn sources() -> [(&'static str, Vec<String>, &'static str); 2] {
    [
        ("personnes-qui", vec![format!("{ZOO}/face_recognition_sface/face_recognition_sface_2021dec.onnx"), format!("{HUB}/face_recognition_sface/resolve/main/face_recognition_sface_2021dec.onnx")],
            "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79"),
        ("decors", vec!["https://media.githubusercontent.com/media/onnx/models/main/validated/vision/classification/mobilenet/model/mobilenetv2-12.onnx".into()],
            "c0c3f76d93fa3fd6580652a45618618a220fced18babf65774ed169de0432ad5"),
    ]
}

/// Côté de l'image pour chercher les visages, et pour décrire le décor.
const FIND: usize = 1280;
const PLACE: usize = 320;

struct Brain {
    find: Model,
    who: Model,
    place: Model,
}

/// Le détecteur de visages est dans l'application : il marche sans internet.
const YUNET: &[u8] = include_bytes!("../assets/visages.onnx");

fn plan(bytes: &[u8], size: usize, output: Option<&str>) -> R<Model> {
    let onnx = tract_onnx::onnx();
    let mut file = onnx.proto_model_for_read(&mut std::io::Cursor::new(bytes)).map_err(|e| format!("{e:?}"))?;
    // Les tailles écrites dans le fichier valent pour 640 points : on les laisse se recalculer.
    if let Some(g) = &mut file.graph {
        g.value_info.clear();
    }
    let mut m = onnx
        .model_for_proto_model(&file)
        .map_err(|e| format!("{e:?}"))?
        .with_input_fact(0, f32::fact([1, 3, size, size]).into())
        .map_err(|e| format!("{e:?}"))?;
    if let Some(o) = output {
        m = m.with_output_names([o]).map_err(|e| format!("{e:?}"))?;
    }
    Ok(Arc::new(m.into_optimized().map_err(|e| format!("{e:?}"))?.into_runnable().map_err(|e| format!("{e:?}"))?))
}

/// Un modèle : lu sur l'ordinateur s'il est là et intact, sinon téléchargé et vérifié (adresses essayées dans l'ordre).
/// Un téléchargement coupé ou arrêté reprend où il en était, même avec une connexion lente.
fn fetch(dir: &Path, name: &str, urls: &[String], sum: &str, offline: &str, stop: &dyn Fn() -> bool) -> R<Vec<u8>> {
    use sha2::{Digest, Sha256};
    let good = |b: &[u8]| Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect::<String>() == *sum;
    let p = dir.join(format!("{name}.bin"));
    if let Ok(b) = fs::read(&p) {
        if good(&b) {
            return Ok(b);
        }
    }
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = p.with_extension("part");
    // Ce délai vaut pour chaque morceau reçu, pas pour tout le fichier.
    let c = reqwest::blocking::Client::builder().timeout(std::time::Duration::from_secs(60)).build().map_err(|e| e.to_string())?;
    let get = |u: &String| -> Option<Vec<u8>> {
        let had = fs::metadata(&tmp).map_or(0, |m| m.len());
        let mut q = c.get(u);
        if had > 0 {
            q = q.header("Range", format!("bytes={had}-"));
        }
        let mut r = q.send().ok()?;
        match r.status().as_u16() {
            200 | 206 => {}
            // Rien après ce qu'on a déjà : ce début ne vaut rien.
            416 => {
                let _ = fs::remove_file(&tmp);
                return None;
            }
            _ => return None,
        }
        let more = r.status().as_u16() == 206;
        let mut f = fs::OpenOptions::new().create(true).write(true).append(more).truncate(!more).open(&tmp).ok()?;
        let mut buf = vec![0u8; 64 << 10];
        loop {
            if stop() {
                return None;
            }
            match r.read(&mut buf).ok()? {
                0 => break,
                n => f.write_all(&buf[..n]).ok()?,
            }
        }
        drop(f);
        let b = fs::read(&tmp).ok()?;
        if good(&b) {
            return Some(b);
        }
        let _ = fs::remove_file(&tmp);
        None
    };
    let mut found = fs::read(&tmp).ok().filter(|b| good(b));
    for u in urls {
        if found.is_some() || stop() {
            break;
        }
        found = get(u);
    }
    let b = match found {
        Some(b) => b,
        None if stop() => return Err("Analyse arrêtée.".into()),
        None => return Err(offline.into()),
    };
    fs::rename(&tmp, &p).map_err(|e| e.to_string())?;
    Ok(b)
}

/// Modèles de Google MediaPipe (licence Apache 2.0) pour les masques de Looks. Les photos ne sortent jamais de l'ordinateur.
const MASKS: [(&str, &str, &str); 3] = [
    ("personnes", "image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite", "c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0"),
    ("visage", "face_landmarker/face_landmarker/float16/latest/face_landmarker.task", "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff"),
    ("objet", "interactive_segmenter/magic_touch/float32/1/magic_touch.tflite", "e24338a717c1b7ad8d159666677ef400babb7f33b8ad60c4d96db4ecf694cd25"),
];

#[tauri::command]
pub async fn looks_model(app: AppHandle, name: String) -> R<tauri::ipc::Response> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("reconnaissance");
    crate::blocking(move || {
        let (_, url, sum) = MASKS.iter().find(|m| m.0 == name).ok_or("modèle inconnu")?;
        const NET: &str = "La première fois, l'outil des masques se télécharge (26 Mo) : vérifiez la connexion internet, puis réessayez.";
        fetch(&dir, &name, &[format!("https://storage.googleapis.com/mediapipe-models/{url}")], sum, NET, &|| false)
    })
    .await
    .map(tauri::ipc::Response::new)
}

fn brain(dir: &Path, stop: &dyn Fn() -> bool) -> R<Arc<Brain>> {
    static B: Mutex<Option<Arc<Brain>>> = Mutex::new(None);
    let mut b = B.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(x) = &*b {
        return Ok(x.clone());
    }
    const NET: &str = "La première fois, la reconnaissance des personnes se télécharge (53 Mo) : vérifiez la connexion internet, puis réessayez. Le téléchargement reprend où il s'était arrêté.";
    let get = |i: usize| {
        let (name, urls, sum) = &sources()[i];
        fetch(dir, name, urls, sum, NET, stop)
    };
    let x = Arc::new(Brain { find: plan(YUNET, FIND, None)?, who: plan(&get(0)?, 112, None)?, place: plan(&get(1)?, PLACE, Some("463"))? });
    *b = Some(x.clone());
    Ok(x)
}

// ---------- mesures sur une photo ----------

#[derive(Clone, Debug)]
struct Face {
    /// x, y, largeur, hauteur : parts de l'image affichée (0 à 1).
    b: [f32; 4],
    score: f32,
    v: Vec<f32>,
    /// Petit portrait JPEG, pour la pastille.
    pic: Vec<u8>,
}

#[derive(Clone, Debug, Default)]
struct Seen {
    faces: Vec<Face>,
    /// Décor : forme (MobileNetV2) et couleurs, pondérées pour que le produit scalaire soit la ressemblance.
    place: Vec<f32>,
}

fn unit(v: &mut [f32]) {
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-9);
    v.iter_mut().for_each(|x| *x /= n);
}
fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

struct Hit {
    /// Boîte et cinq repères (yeux, nez, coins de la bouche), en pixels de l'image cherchée.
    b: [f32; 4],
    kps: [[f32; 2]; 5],
    score: f32,
}

/// Visages d'une image, au plus grand côté `size`.
fn find(m: &Model, img: &RgbImage, min: f32, size: usize) -> R<Vec<Hit>> {
    let (w, h) = (img.width() as usize, img.height() as usize);
    let mut t = tract_ndarray::Array4::<f32>::zeros((1, 3, size, size));
    for (x, y, p) in img.enumerate_pixels() {
        // Ce modèle attend l'ordre bleu, vert, rouge.
        for c in 0..3 {
            t[[0, 2 - c, y as usize, x as usize]] = p[c] as f32;
        }
    }
    let out = m.run(tvec!(Tensor::from(t).into())).map_err(s)?;
    let view = |i: usize| out[i].to_array_view::<f32>().map_err(s);
    let mut hits: Vec<Hit> = Vec::new();
    for (k, stride) in [8usize, 16, 32].into_iter().enumerate() {
        let (cls, obj, bb, kp) = (view(k)?, view(3 + k)?, view(6 + k)?, view(9 + k)?);
        let cols = size / stride;
        let st = stride as f32;
        for i in 0..cols * cols {
            let sc = (cls[[0, i, 0]].clamp(0.0, 1.0) * obj[[0, i, 0]].clamp(0.0, 1.0)).sqrt();
            if sc < min {
                continue;
            }
            let (c, r) = ((i % cols) as f32, (i / cols) as f32);
            let (cx, cy) = ((c + bb[[0, i, 0]]) * st, (r + bb[[0, i, 1]]) * st);
            let (bw, bh) = (bb[[0, i, 2]].exp() * st, bb[[0, i, 3]].exp() * st);
            if cx > w as f32 || cy > h as f32 {
                continue;
            }
            let kps = std::array::from_fn(|j| [(c + kp[[0, i, 2 * j]]) * st, (r + kp[[0, i, 2 * j + 1]]) * st]);
            hits.push(Hit { b: [cx - bw / 2.0, cy - bh / 2.0, bw, bh], kps, score: sc });
        }
    }
    hits.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut keep: Vec<Hit> = Vec::new();
    for x in hits {
        if keep.iter().all(|y| iou(&x.b, &y.b) < 0.3) {
            keep.push(x);
        }
    }
    Ok(keep)
}

fn iou(a: &[f32; 4], b: &[f32; 4]) -> f32 {
    let w = (a[0] + a[2]).min(b[0] + b[2]) - a[0].max(b[0]);
    let h = (a[1] + a[3]).min(b[1] + b[3]) - a[1].max(b[1]);
    let i = w.max(0.0) * h.max(0.0);
    i / (a[2] * a[3] + b[2] * b[3] - i).max(1e-6)
}

fn sample(img: &RgbImage, x: f32, y: f32) -> [f32; 3] {
    let (x0, y0) = (x.floor(), y.floor());
    let (fx, fy) = (x - x0, y - y0);
    let at = |x: f32, y: f32| {
        if x < 0.0 || y < 0.0 || x >= img.width() as f32 || y >= img.height() as f32 { [0.0; 3] } else { img.get_pixel(x as u32, y as u32).0.map(f32::from) }
    };
    let (a, b, c, d) = (at(x0, y0), at(x0 + 1.0, y0), at(x0, y0 + 1.0), at(x0 + 1.0, y0 + 1.0));
    std::array::from_fn(|i| (a[i] * (1.0 - fx) + b[i] * fx) * (1.0 - fy) + (c[i] * (1.0 - fx) + d[i] * fx) * fy)
}

/// Empreinte d'un visage, redressé sur les repères attendus par SFace.
fn who(m: &Model, img: &RgbImage, k: &[[f32; 2]; 5]) -> R<Vec<f32>> {
    const T: [[f32; 2]; 5] = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
    let mean = |p: &[[f32; 2]; 5]| [p.iter().map(|q| q[0]).sum::<f32>() / 5.0, p.iter().map(|q| q[1]).sum::<f32>() / 5.0];
    let (mt, mk) = (mean(&T), mean(k));
    // Rotation et échelle du modèle vers la photo : moindres carrés, écrits comme un nombre complexe (a + ib).
    let (mut a, mut b, mut n) = (0f32, 0f32, 0f32);
    for (t, q) in T.iter().zip(k) {
        let (tx, ty, qx, qy) = (t[0] - mt[0], t[1] - mt[1], q[0] - mk[0], q[1] - mk[1]);
        a += tx * qx + ty * qy;
        b += tx * qy - ty * qx;
        n += tx * tx + ty * ty;
    }
    let (a, b) = (a / n, b / n);
    let mut t = tract_ndarray::Array4::<f32>::zeros((1, 3, 112, 112));
    for y in 0..112 {
        for x in 0..112 {
            let (dx, dy) = (x as f32 - mt[0], y as f32 - mt[1]);
            let p = sample(img, mk[0] + a * dx - b * dy, mk[1] + b * dx + a * dy);
            for c in 0..3 {
                t[[0, c, y, x]] = p[c];
            }
        }
    }
    let out = m.run(tvec!(Tensor::from(t).into())).map_err(s)?;
    let mut v: Vec<f32> = out[0].to_array_view::<f32>().map_err(s)?.iter().copied().collect();
    unit(&mut v);
    Ok(v)
}

/// sRGB → CIE Lab, à peu près (assez pour comparer des couleurs de décor).
fn lab(p: [u8; 3]) -> [f32; 3] {
    let l = p.map(|v| { let v = v as f32 / 255.0; if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) } });
    let f = |t: f32| if t > 0.008856 { t.cbrt() } else { 7.787 * t + 16.0 / 116.0 };
    let x = f((0.4124 * l[0] + 0.3576 * l[1] + 0.1805 * l[2]) / 0.9505);
    let y = f(0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2]);
    let z = f((0.0193 * l[0] + 0.1192 * l[1] + 0.9505 * l[2]) / 1.089);
    [116.0 * y - 16.0, 500.0 * (x - y), 200.0 * (y - z)]
}

const BINS: [usize; 3] = [8, 16, 16];

/// Description du décor ; `bodies` = zones des personnes, à ignorer.
fn place(m: &Model, img: &RgbImage, bodies: &[[f32; 4]]) -> R<Vec<f32>> {
    let free = |x: f32, y: f32| !bodies.iter().any(|b| x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]);
    let sq = image::imageops::thumbnail(img, PLACE as u32, PLACE as u32);
    let mut t = tract_ndarray::Array4::<f32>::zeros((1, 3, PLACE, PLACE));
    for (x, y, p) in sq.enumerate_pixels() {
        for (c, (m, d)) in [(0.485, 0.229), (0.456, 0.224), (0.406, 0.225)].into_iter().enumerate() {
            t[[0, c, y as usize, x as usize]] = (p[c] as f32 / 255.0 - m) / d;
        }
    }
    let out = m.run(tvec!(Tensor::from(t).into())).map_err(s)?;
    let f = out[0].to_array_view::<f32>().map_err(s)?;
    let (n, fh, fw) = (f.shape()[1], f.shape()[2], f.shape()[3]);
    let mut shape = vec![0f32; n];
    for y in 0..fh {
        for x in 0..fw {
            // Un reste de poids partout : un gros plan qui couvre tout garde quand même une description.
            let mut k = 0.02;
            for j in 0..4 {
                for i in 0..4 {
                    k += free((x as f32 + (i as f32 + 0.5) / 4.0) / fw as f32, (y as f32 + (j as f32 + 0.5) / 4.0) / fh as f32) as u8 as f32 / 16.0;
                }
            }
            for (c, v) in shape.iter_mut().enumerate() {
                *v += k * f[[0, c, y, x]];
            }
        }
    }
    unit(&mut shape);
    let small = image::imageops::thumbnail(img, 64, 64);
    let mut hue = vec![0f32; BINS[0] * BINS[1] * BINS[2]];
    let mut add = |every: bool| {
        let mut n = 0;
        for (x, y, p) in small.enumerate_pixels() {
            if !every && !free((x as f32 + 0.5) / 64.0, (y as f32 + 0.5) / 64.0) {
                continue;
            }
            let q = lab(p.0);
            let b = [q[0] / 100.0 * 8.0, (q[1] + 64.0) / 8.0, (q[2] + 64.0) / 8.0];
            let i: [usize; 3] = std::array::from_fn(|k| (b[k].max(0.0) as usize).min(BINS[k] - 1));
            hue[(i[0] * 16 + i[1]) * 16 + i[2]] += 1.0;
            n += 1;
        }
        n
    };
    if add(false) < 100 {
        add(true);
    }
    // Une teinte à cheval sur deux cases compte dans les deux.
    let mut soft = vec![0f32; hue.len()];
    for l in 0..8 {
        for a in 0..16 {
            for b in 0..16 {
                let at = |a: usize, b: usize| hue[(l * 16 + a) * 16 + b];
                soft[(l * 16 + a) * 16 + b] = 2.0 * at(a, b) + at(a, b.saturating_sub(1)) + at(a, (b + 1).min(15)) + at(a.saturating_sub(1), b) + at((a + 1).min(15), b);
            }
        }
    }
    soft.iter_mut().for_each(|v| *v = v.sqrt());
    unit(&mut soft);
    shape.iter_mut().for_each(|v| *v *= SHAPE.sqrt());
    soft.iter_mut().for_each(|v| *v *= (1.0 - SHAPE).sqrt());
    shape.extend(soft);
    Ok(shape)
}
/// Part de la forme (le reste : les couleurs) dans la ressemblance de deux décors.
const SHAPE: f32 = 0.6;

/// Photo tournée de `quarter` quarts de tour.
fn turn(img: &RgbImage, quarter: u8) -> RgbImage {
    match quarter {
        0 => img.clone(),
        1 => image::imageops::rotate90(img),
        2 => image::imageops::rotate180(img),
        _ => image::imageops::rotate270(img),
    }
}

/// Boîte remise dans le sens de la photo, en parts de l'image (0 à 1).
fn upright([x0, y0, bw, bh]: [f32; 4], quarter: u8, img: &RgbImage) -> [f32; 4] {
    let (w, h) = (img.width() as f32, img.height() as f32);
    let b = match quarter {
        0 => [x0, y0, bw, bh],
        2 => [w - x0 - bw, h - y0 - bh, bw, bh],
        1 => [y0, h - x0 - bw, bh, bw],
        _ => [w - y0 - bh, x0, bh, bw],
    };
    [b[0] / w, b[1] / h, b[2] / w, b[3] / h]
}

/// Où sont les visages (x, y, largeur, hauteur, en parts de l'image), avec le front, les cheveux et un peu
/// d'air : le filigrane les évite. La grande image trouve les petits visages, la petite les très gros plans et
/// les têtes à l'envers. On préfère en voir un de trop qu'en oublier un.
pub(crate) fn face_boxes(img: &RgbImage) -> R<Vec<[f32; 4]>> {
    static P: [OnceLock<R<Model>>; 3] = [const { OnceLock::new() }; 3];
    const SIZES: [usize; 3] = [960, 320, 640];
    let mut all: [(f32, Vec<[f32; 4]>); 4] = Default::default();
    let mut pass = |i: usize, quarters: &[u8]| -> R<bool> {
        let size = SIZES[i];
        let m = P[i].get_or_init(|| plan(YUNET, size, None)).as_ref().map_err(String::clone)?;
        let k = (size as f32 / img.width().max(img.height()).max(1) as f32).min(1.0);
        let small = image::imageops::thumbnail(img, ((img.width() as f32 * k) as u32).max(1), ((img.height() as f32 * k) as u32).max(1));
        for &q in quarters {
            for x in find(m, &turn(&small, q), 0.6, size)? {
                let [x0, y0, w, h] = x.b;
                let a = &mut all[q as usize];
                a.0 = a.0.max(x.score);
                a.1.push(upright([x0 - w * 0.2, y0 - h * 0.35, w * 1.4, h * 1.5], q, &small));
            }
        }
        Ok(all.iter().any(|a| !a.1.is_empty()))
    };
    pass(0, &[0])?;
    if !pass(1, &[0, 1, 2, 3])? {
        pass(2, &[1, 2, 3])?;
    }
    // Le sens où un visage se voit le mieux est le bon.
    Ok(all.into_iter().max_by(|a, b| a.0.total_cmp(&b.0)).unwrap_or_default().1)
}

fn look(b: &Brain, img: &DynamicImage) -> R<Seen> {
    let img = img.thumbnail(FIND as u32, FIND as u32).to_rgb8();
    // Une petite image n'est pas agrandie : le détecteur n'y gagnerait rien.
    let mut turned = img.clone();
    let mut hits = find(&b.find, &img, 0.75, FIND)?;
    let mut quarter = 0u8;
    if hits.is_empty() {
        // Modèle allongé, tête en bas : on tourne la photo.
        let mut best = 0.0;
        for q in [2u8, 1, 3] {
            let t = turn(&img, q);
            let f = find(&b.find, &t, 0.85, FIND)?;
            let top = f.first().map_or(0.0, |x| x.score);
            if top > best {
                (best, hits, turned, quarter) = (top, f, t, q);
            }
        }
    }
    let mut faces = Vec::new();
    for x in hits.iter().filter(|x| x.b[2].min(x.b[3]) >= 24.0).take(60) {
        let v = who(&b.who, &turned, &x.kps)?;
        // Pastille carrée, un peu plus large que le visage.
        let side = x.b[2].max(x.b[3]) * 1.5;
        let (cx, cy) = (x.b[0] + x.b[2] / 2.0, x.b[1] + x.b[3] / 2.0);
        let small = RgbImage::from_fn(112, 112, |i, j| {
            let q = |v: u32| (v as f32 + 0.5) / 112.0 - 0.5;
            image::Rgb(sample(&turned, cx + q(i) * side, cy + q(j) * side).map(|v| v as u8))
        });
        let mut pic = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut pic, 82).encode_image(&small).map_err(s)?;
        faces.push(Face { b: upright(x.b, quarter, &img), score: x.score, v, pic });
    }
    let bodies: Vec<[f32; 4]> = faces.iter().map(|f| {
        let [x, y, w, h] = f.b;
        if quarter == 0 { [x - 1.1 * w, y - 0.5 * h, x + 2.1 * w, 1.0] } else { [x - 1.5 * w, y - 1.5 * h, x + 2.5 * w, y + 2.5 * h] }
    }).collect();
    Ok(Seen { place: place(&b.place, &img, &bodies)?, faces })
}

// ---------- mémoire ----------

/// Change quand les mesures changent : les photos sont alors relues.
const VERSION: i64 = 1;

fn db(dir: &Path) -> R<Connection> {
    std::fs::create_dir_all(dir).map_err(s)?;
    let c = Connection::open(dir.join("personnes.db")).map_err(s)?;
    c.busy_timeout(std::time::Duration::from_secs(10)).map_err(s)?;
    c.execute_batch(
        "PRAGMA journal_mode=WAL;
         CREATE TABLE IF NOT EXISTS seen(key TEXT PRIMARY KEY, v INTEGER NOT NULL, data BLOB NOT NULL);
         CREATE TABLE IF NOT EXISTS grp(id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, name TEXT);
         CREATE TABLE IF NOT EXISTS link(item TEXT NOT NULL, grp INTEGER NOT NULL, yes INTEGER NOT NULL, PRIMARY KEY(item, grp));
         CREATE TABLE IF NOT EXISTS apart(a TEXT NOT NULL, b TEXT NOT NULL, PRIMARY KEY(a, b));",
    )
    .map_err(s)?;
    Ok(c)
}

/// Reconnaît le même fichier après un déplacement ou une copie vers un autre dossier.
fn key(path: &Path) -> Option<String> {
    let m = std::fs::metadata(path).ok()?;
    let turn = crate::xmp::orientation(path).unwrap_or(0);
    Some(format!("{}|{}|{}|{turn}", path.file_name()?.to_string_lossy(), m.len(), scan::ms(m.modified())))
}

fn pack(x: &Seen) -> Vec<u8> {
    let mut o = vec![x.faces.len() as u8];
    let half = |o: &mut Vec<u8>, v: &[f32]| v.iter().for_each(|x| o.extend(f16::from_f32(*x).to_le_bytes()));
    for f in &x.faces {
        half(&mut o, &f.b);
        half(&mut o, &[f.score]);
        half(&mut o, &f.v);
        o.extend((f.pic.len() as u32).to_le_bytes());
        o.extend(&f.pic);
    }
    half(&mut o, &x.place);
    o
}
fn unpack(b: &[u8]) -> Option<Seen> {
    let mut i = 1;
    let mut take = |n: usize| { let r = b.get(i..i + n); i += n; r };
    let half = |b: &[u8]| b.chunks_exact(2).map(|c| f16::from_le_bytes([c[0], c[1]]).to_f32()).collect::<Vec<f32>>();
    let mut x = Seen::default();
    for _ in 0..*b.first()? {
        let h = half(take(2 * 133)?);
        let n = u32::from_le_bytes(take(4)?.try_into().ok()?) as usize;
        x.faces.push(Face { b: h[..4].try_into().ok()?, score: h[4], v: h[5..].to_vec(), pic: take(n)?.to_vec() });
    }
    x.place = half(b.get(i..)?);
    Some(x)
}

// ---------- regroupement ----------

/// Deux visages (en moyenne sur les groupes) au-dessus : la même personne. Entre les deux seuils, on demande.
const SAME_FACE: f32 = 0.50;
const MAYBE_FACE: f32 = 0.36;
const SAME_PLACE: f32 = 0.70;
const MAYBE_PLACE: f32 = 0.65;

struct Item {
    id: String,
    /// Numéro de la photo dans le dossier ; None : visage déjà nommé, vu ailleurs.
    photo: Option<usize>,
    /// Vide : la photo est attribuée à la main, sans visage visible.
    v: Vec<f32>,
    grp: Option<i64>,
}
#[derive(Clone)]
struct Group {
    items: Vec<usize>,
    sum: Vec<f32>,
    n: f32,
    grp: Option<i64>,
    photos: HashSet<usize>,
}
impl Group {
    fn sim(&self, o: &Group) -> f32 {
        if self.n == 0.0 || o.n == 0.0 { -1.0 } else { dot(&self.sum, &o.sum) / (self.n * o.n) }
    }
}

/// Paire candidate, la plus ressemblante d'abord.
#[derive(PartialEq)]
struct Pair(f32, usize, usize);
impl Eq for Pair {}
impl Ord for Pair {
    fn cmp(&self, o: &Self) -> std::cmp::Ordering {
        self.0.total_cmp(&o.0).then(o.1.cmp(&self.1)).then(o.2.cmp(&self.2))
    }
}
impl PartialOrd for Pair {
    fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}

/// Règles qu'aucune ressemblance ne peut contredire.
struct Rules<'a> {
    /// Deux visages d'une même photo sont deux personnes.
    alone: bool,
    /// Le photographe a dit « ce n'est pas le même ».
    apart: &'a HashSet<(usize, usize)>,
    /// … ou « ce n'est pas Awa ».
    not: &'a HashSet<(usize, i64)>,
}
impl Rules<'_> {
    fn block(&self, a: &Group, b: &Group) -> bool {
        if a.grp.is_some() && b.grp.is_some() {
            return true;
        }
        if self.alone && !a.photos.is_disjoint(&b.photos) {
            return true;
        }
        let no = |x: &Group, y: &Group| y.grp.is_some_and(|g| !self.not.is_empty() && x.items.iter().any(|i| self.not.contains(&(*i, g))));
        if no(a, b) || no(b, a) {
            return true;
        }
        !self.apart.is_empty() && a.items.iter().any(|x| b.items.iter().any(|y| self.apart.contains(&(*x.min(y), *x.max(y)))))
    }
}

/// Réunit les empreintes par ressemblance moyenne, de la paire la plus sûre à la moins sûre.
fn gather(items: &[Item], same: f32, rules: &Rules) -> Vec<Group> {
    let dim = items.iter().map(|i| i.v.len()).max().unwrap_or(0);
    let mut gs: Vec<Option<Group>> = Vec::new();
    let mut known: HashMap<i64, usize> = HashMap::new();
    for (i, it) in items.iter().enumerate() {
        let at = match it.grp.and_then(|g| known.get(&g)) {
            Some(&k) => k,
            None => {
                gs.push(Some(Group { items: vec![], sum: vec![0.0; dim], n: 0.0, grp: it.grp, photos: HashSet::new() }));
                if let Some(g) = it.grp {
                    known.insert(g, gs.len() - 1);
                }
                gs.len() - 1
            }
        };
        let g = gs[at].as_mut().unwrap();
        g.items.push(i);
        g.photos.extend(it.photo);
        if !it.v.is_empty() {
            g.sum.iter_mut().zip(&it.v).for_each(|(a, b)| *a += b);
            g.n += 1.0;
        }
    }
    let mut heap: BinaryHeap<Pair> = (0..gs.len())
        .into_par_iter()
        .flat_map_iter(|i| {
            let gs = &gs;
            (i + 1..gs.len()).filter_map(move |j| {
                let x = gs[i].as_ref()?.sim(gs[j].as_ref()?);
                (x >= same).then_some(Pair(x, i, j))
            })
        })
        .collect::<Vec<_>>()
        .into();
    while let Some(Pair(_, i, j)) = heap.pop() {
        let (Some(a), Some(b)) = (&gs[i], &gs[j]) else { continue };
        if rules.block(a, b) {
            continue;
        }
        let (mut a, b) = (gs[i].take().unwrap(), gs[j].take().unwrap());
        a.items.extend(b.items);
        a.photos.extend(b.photos);
        a.sum.iter_mut().zip(&b.sum).for_each(|(x, y)| *x += y);
        a.n += b.n;
        a.grp = a.grp.or(b.grp);
        let k = gs.len();
        let more: Vec<Pair> = gs.par_iter().enumerate().filter_map(|(q, g)| {
            let x = g.as_ref()?.sim(&a);
            (x >= same).then_some(Pair(x, q, k))
        }).collect();
        gs.push(Some(a));
        heap.extend(more);
    }
    gs.into_iter().flatten().collect()
}

// ---------- résultat pour l'interface ----------

#[derive(Serialize, Clone, Debug, Default)]
pub struct Card {
    /// « n12 » : groupe gardé en mémoire ; « c… » : groupe trouvé, pas encore nommé.
    pub id: String,
    pub name: Option<String>,
    /// Nombre de photos du dossier.
    pub count: usize,
    /// Portrait (data:image/jpeg) pour une personne.
    pub face: Option<String>,
    /// Photo qui représente le groupe.
    pub cover: String,
}
#[derive(Serialize, Clone, Debug, Default)]
pub struct Ask {
    pub kind: char,
    pub a: String,
    pub b: String,
}
#[derive(Serialize, Clone, Debug, Default)]
pub struct People {
    pub persons: Vec<Card>,
    pub places: Vec<Card>,
    /// Photo → personnes, décor.
    pub photos: HashMap<String, (Vec<String>, Option<String>)>,
    /// « Est-ce la même personne ? », les plus probables d'abord.
    pub asks: Vec<Ask>,
    pub unread: usize,
}

/// Dernier regroupement : ce que désignent les identifiants montrés à l'écran.
#[derive(Default)]
struct Shown {
    items: HashMap<String, Vec<String>>,
    /// Chemin → (clé, visages).
    photos: HashMap<String, (String, Vec<Vec<f32>>)>,
}
fn shown() -> &'static Mutex<Shown> {
    static L: OnceLock<Mutex<Shown>> = OnceLock::new();
    L.get_or_init(Default::default)
}

fn face_id(key: &str, i: usize) -> String {
    format!("p:{key}#{i}")
}
fn place_id(key: &str) -> String {
    format!("d:{key}")
}

fn kind(p: &str) -> Option<&'static str> {
    scan::kind_of(&Path::new(p).extension()?.to_string_lossy().to_lowercase())
}
/// L'image à regarder : la photo, ou une image de la vidéo.
fn picture(p: &str) -> R<DynamicImage> {
    if kind(p) == Some("video") {
        // shortcut: une seule image par vidéo, en prendre plusieurs si des personnes sont manquées
        return image::load_from_memory(&render::render(render::Kind::Thumb, Path::new(p))?.0).map_err(s);
    }
    render::working(Path::new(p), FIND as u32)
}

/// Lit les photos jamais vues (plusieurs à la fois), rend les mesures de toutes.
fn read_all(dir: &Path, paths: &[String], stop: &(dyn Fn() -> bool + Sync), progress: &(dyn Fn(usize, usize) + Sync)) -> R<Vec<(String, String, Seen)>> {
    let c = db(dir)?;
    let keys: Vec<Option<String>> = paths.par_iter().map(|p| key(Path::new(p))).collect();
    let mut have: HashMap<String, Seen> = HashMap::new();
    let mut todo: Vec<(usize, &String)> = Vec::new();
    {
        let mut q = c.prepare_cached("SELECT data FROM seen WHERE key=?1 AND v=?2").map_err(s)?;
        let mut asked = HashSet::new();
        for (i, k) in keys.iter().enumerate() {
            let Some(k) = k else { continue };
            if !asked.insert(k) {
                continue;
            }
            let b: Option<Vec<u8>> = q.query_row(params![k, VERSION], |r| r.get(0)).optional().map_err(s)?;
            match b.as_deref().and_then(unpack) {
                Some(x) => { have.insert(k.clone(), x); }
                None => todo.push((i, k)),
            }
        }
    }
    let total = paths.len();
    let before = total - todo.len();
    progress(before, total);
    if !todo.is_empty() {
        let brain = brain(dir, stop)?;
        let (next, done, broken) = (AtomicUsize::new(0), AtomicUsize::new(before), Mutex::new(None::<String>));
        let c = Mutex::new((c, &mut have));
        // La moitié des cœurs : on continue de trier pendant l'analyse.
        let threads = std::thread::available_parallelism().map_or(4, |n| n.get() / 2).clamp(1, 6);
        std::thread::scope(|sc| {
            for _ in 0..threads.min(todo.len()) {
                sc.spawn(|| loop {
                    if stop() || broken.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
                        break;
                    }
                    let Some((i, k)) = todo.get(next.fetch_add(1, Ordering::Relaxed)) else { break };
                    // Une photo illisible est sautée : elle sera relue la prochaine fois.
                    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| picture(&paths[*i]).and_then(|img| look(&brain, &img))));
                    if let Ok(Ok(x)) = r {
                        let mut g = c.lock().unwrap_or_else(|e| e.into_inner());
                        // Gardé au fur et à mesure : une analyse arrêtée reprend où elle en était.
                        if let Err(e) = g.0.execute("INSERT OR REPLACE INTO seen(key,v,data) VALUES(?1,?2,?3)", params![k, VERSION, pack(&x)]) {
                            *broken.lock().unwrap_or_else(|e| e.into_inner()) = Some(e.to_string());
                        }
                        g.1.insert((*k).clone(), x);
                    }
                    progress(done.fetch_add(1, Ordering::Relaxed) + 1, total);
                });
            }
        });
        if let Some(e) = broken.into_inner().unwrap_or_else(|e| e.into_inner()) {
            return Err(e);
        }
    }
    if stop() {
        return Err("Analyse arrêtée.".into());
    }
    Ok(paths.iter().zip(keys).filter_map(|(p, k)| { let k = k?; let x = have.get(&k)?.clone(); Some((p.clone(), k, x)) }).collect())
}

fn sort(dir: &Path, seen: &[(String, String, Seen)], unread: usize) -> R<People> {
    let c = db(dir)?;
    let mut names: HashMap<i64, (String, Option<String>)> = HashMap::new();
    for r in c.prepare("SELECT id,kind,name FROM grp").map_err(s)?.query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?)))).map_err(s)? {
        let (id, x) = r.map_err(s)?;
        names.insert(id, x);
    }
    let links: Vec<(String, i64, bool)> = c.prepare("SELECT item,grp,yes FROM link").map_err(s)?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(s)?.collect::<Result<_, _>>().map_err(s)?;
    let apart: Vec<(String, String)> = c.prepare("SELECT a,b FROM apart").map_err(s)?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(s)?.collect::<Result<_, _>>().map_err(s)?;

    let when: Vec<Option<i64>> = seen.par_iter().map(|(p, k, _)| taken(p, k)).collect();
    let mut out = People { unread, ..Default::default() };
    let mut last = Shown::default();
    // Une même photo présente deux fois dans le dossier (original et sélection) ne compte qu'une fois.
    let mut first: HashMap<&str, usize> = HashMap::new();
    let twin: Vec<usize> = seen.iter().enumerate().map(|(i, (_, k, _))| *first.entry(k).or_insert(i)).collect();

    let mut whose: [Vec<Vec<String>>; 2] = [vec![vec![]; seen.len()], vec![vec![]; seen.len()]];
    for (w, kind) in ['d', 'p'].into_iter().enumerate() {
        let prefix = format!("{kind}:");
        let person = kind == 'p';
        let mine: HashMap<&str, i64> = links.iter().filter(|l| l.2 && l.0.starts_with(&prefix)).map(|l| (l.0.as_str(), l.1)).collect();
        let mut items: Vec<Item> = Vec::new();
        for (i, (_, k, x)) in seen.iter().enumerate() {
            if twin[i] != i {
                continue;
            }
            if person {
                for (j, f) in x.faces.iter().enumerate() {
                    let id = face_id(k, j);
                    items.push(Item { grp: mine.get(id.as_str()).copied(), id, photo: Some(i), v: f.v.clone() });
                }
                // Attribuées à la main, sans visage visible.
                for g in links.iter().filter(|l| l.2).filter_map(|l| l.0.strip_prefix(&format!("p:{k}#x")).filter(|r| r.parse() == Ok(l.1)).map(|_| l.1)) {
                    items.push(Item { id: format!("p:{k}#x{g}"), photo: Some(i), v: vec![], grp: Some(g) });
                }
            } else {
                let id = place_id(k);
                items.push(Item { grp: mine.get(id.as_str()).copied(), id, photo: Some(i), v: x.place.clone() });
            }
        }
        // Ce qu'on sait déjà des groupes nommés, vu dans d'autres dossiers.
        let here: HashSet<String> = items.iter().map(|i| i.id.clone()).collect();
        let mut had: HashMap<i64, usize> = HashMap::new();
        let mut q = c.prepare_cached("SELECT data FROM seen WHERE key=?1 AND v=?2").map_err(s)?;
        for (id, g, _) in links.iter().rev().filter(|l| l.2 && l.0.starts_with(&prefix) && !here.contains(&l.0)) {
            let n = had.entry(*g).or_default();
            if *n >= 40 {
                continue;
            }
            let (k, j) = if person { id[2..].rsplit_once('#').unwrap_or((&id[2..], "")) } else { (&id[2..], "") };
            let Some(x) = q.query_row(params![k, VERSION], |r| r.get::<_, Vec<u8>>(0)).optional().map_err(s)?.as_deref().and_then(unpack) else { continue };
            let v = if person { j.parse::<usize>().ok().and_then(|j| x.faces.get(j).map(|f| f.v.clone())) } else { Some(x.place) };
            if let Some(v) = v {
                *n += 1;
                items.push(Item { id: id.clone(), photo: None, v, grp: Some(*g) });
            }
        }
        let at: HashMap<&str, usize> = items.iter().enumerate().map(|(i, x)| (x.id.as_str(), i)).collect();
        let not: HashSet<(usize, i64)> = links.iter().filter(|l| !l.2).filter_map(|l| Some((*at.get(l.0.as_str())?, l.1))).collect();
        let split: HashSet<(usize, usize)> = apart.iter().filter_map(|(a, b)| { let (a, b) = (*at.get(a.as_str())?, *at.get(b.as_str())?); Some((a.min(b), a.max(b))) }).collect();
        let rules = Rules { alone: person, apart: &split, not: &not };
        let mut gs = gather(&items, if person { SAME_FACE } else { SAME_PLACE }, &rules);
        if !person {
            close_ups(&mut gs, &when);
        }
        gs.retain(|g| !g.photos.is_empty());
        gs.sort_by_key(|g| (std::cmp::Reverse(g.photos.len()), g.items.iter().min().copied()));

        let id_of = |g: &Group| match g.grp {
            Some(n) => format!("n{n}"),
            None => format!("c{:016x}", xxhash_rust::xxh3::xxh3_64(g.items.iter().map(|i| &items[*i].id).min().unwrap().as_bytes())),
        };
        // Ce qui se ressemble sans certitude : une question, jamais un mélange.
        let maybe = if person { MAYBE_FACE } else { MAYBE_PLACE };
        let mut asks: Vec<(f32, Ask)> = Vec::new();
        for (i, a) in gs.iter().enumerate().take(400) {
            for b in gs[i + 1..].iter().take(400) {
                let x = a.sim(b);
                // Deux inconnus vus une seule fois : la question n'aiderait pas.
                if x >= maybe && a.photos.len() + b.photos.len() > 2 && !rules.block(a, b) {
                    asks.push((x, Ask { kind, a: id_of(a), b: id_of(b) }));
                }
            }
        }
        asks.sort_by(|a, b| b.0.total_cmp(&a.0));
        out.asks.extend(asks.into_iter().take(if person { 12 } else { 5 }).map(|x| x.1));

        let mut cards = Vec::new();
        for g in &gs {
            let id = id_of(g);
            for p in &g.photos {
                whose[w][*p].push(id.clone());
            }
            let mut face = None;
            let mut cover = *g.photos.iter().min().unwrap();
            if person {
                // Le portrait le plus grand et le plus sûr.
                let best = g.items.iter().filter_map(|i| {
                    let it = &items[*i];
                    let f = seen[it.photo?].2.faces.get(it.id.rsplit_once('#')?.1.parse::<usize>().ok()?)?;
                    Some((f.score * (f.b[2] * f.b[3]).sqrt().min(0.25), it.photo?, f))
                }).max_by(|a, b| a.0.total_cmp(&b.0));
                if let Some((_, p, f)) = best {
                    cover = p;
                    face = Some(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(&f.pic)));
                }
            } else if let Some(p) = g.items.iter().filter_map(|i| Some((dot(&items[*i].v, &g.sum), items[*i].photo?))).max_by(|a, b| a.0.total_cmp(&b.0)) {
                cover = p.1;
            }
            last.items.insert(id.clone(), g.items.iter().filter(|i| items[**i].photo.is_some()).map(|i| items[*i].id.clone()).collect());
            cards.push(Card { name: g.grp.and_then(|n| names.get(&n)).and_then(|x| x.1.clone()), id, count: twin.iter().filter(|t| g.photos.contains(t)).count(), face, cover: seen[cover].0.clone() });
        }
        if person { out.persons = cards } else { out.places = cards }
    }
    from_behind(&mut whose, &when, seen, &twin);
    if out.persons.iter().any(|_| true) {
        for c in &mut out.persons {
            c.count = twin.iter().filter(|t| whose[1][**t].contains(&c.id)).count();
        }
    }
    for (i, (p, k, x)) in seen.iter().enumerate() {
        let t = twin[i];
        out.photos.insert(p.clone(), (whose[1][t].clone(), whose[0][t].first().cloned()));
        last.photos.insert(p.clone(), (k.clone(), x.faces.iter().map(|f| f.v.clone()).collect()));
    }
    // L'import regarde une carte pendant que Trier montre un dossier : les deux restent utilisables.
    let mut l = shown().lock().unwrap_or_else(|e| e.into_inner());
    if l.photos.len() > 40_000 {
        *l = Shown::default();
    }
    l.items.extend(last.items);
    l.photos.extend(last.photos);
    Ok(out)
}

/// Heure de prise de vue, lue une seule fois par photo : nommer un visage retrie sans relire le disque.
fn taken(p: &str, key: &str) -> Option<i64> {
    static L: OnceLock<Mutex<HashMap<String, Option<i64>>>> = OnceLock::new();
    let l = L.get_or_init(Default::default);
    if let Some(t) = l.lock().unwrap_or_else(|e| e.into_inner()).get(key) {
        return *t;
    }
    let t = exifinfo::shot(Path::new(p)).taken.as_deref().and_then(seconds);
    l.lock().unwrap_or_else(|e| e.into_inner()).insert(key.into(), t);
    t
}

/// « 2026:12:22 14:03:07 » en secondes, pour mesurer un écart (mois de 31 jours : sans effet dans une séance).
fn seconds(t: &str) -> Option<i64> {
    let n: Vec<i64> = t.split(|c: char| !c.is_ascii_digit()).filter(|x| !x.is_empty()).take(6).map(|x| x.parse().ok()).collect::<Option<_>>()?;
    (n.len() == 6 && n[0] > 1970).then(|| (((n[0] * 12 + n[1]) * 31 + n[2]) * 24 + n[3]) * 3600 + n[4] * 60 + n[5])
}

/// Un gros plan montre trop peu du décor : s'il est pris entre deux photos d'un même décor, il en fait partie.
fn close_ups(gs: &mut Vec<Group>, when: &[Option<i64>]) {
    let mut at: Vec<Option<usize>> = vec![None; when.len()];
    for (g, x) in gs.iter().enumerate() {
        x.photos.iter().for_each(|p| at[*p] = Some(g));
    }
    let mut line: Vec<usize> = (0..when.len()).filter(|i| when[*i].is_some() && at[*i].is_some()).collect();
    line.sort_by_key(|i| when[*i]);
    let mut moves = Vec::new();
    for (k, i) in line.iter().enumerate() {
        let g = at[*i].unwrap();
        if gs[g].grp.is_some() || gs[g].photos.len() > 2 {
            continue;
        }
        let near = |q: Option<&usize>| q.filter(|q| (when[**q].unwrap() - when[*i].unwrap()).abs() <= 180).map(|q| at[*q].unwrap());
        let prev = near(line[..k].iter().rev().find(|q| at[**q] != Some(g)));
        let next = near(line[k + 1..].iter().find(|q| at[**q] != Some(g)));
        if let (Some(a), Some(b)) = (prev, next) {
            if a == b && gs[a].photos.len() > 2 && gs[a].sim(&gs[g]) >= 0.45 {
                moves.push((g, a));
            }
        }
    }
    moves.dedup();
    let mut gone = HashSet::new();
    for (g, a) in moves {
        if gone.insert(g) {
            let x = gs[g].clone();
            // Le décor garde sa description : le gros plan ne la brouille pas.
            gs[a].items.extend(x.items);
            gs[a].photos.extend(x.photos);
        }
    }
    let mut i = 0;
    gs.retain(|_| { i += 1; !gone.contains(&(i - 1)) });
}

/// De dos ou visage caché : la même personne seule juste avant et juste après, dans le même décor.
fn from_behind(whose: &mut [Vec<Vec<String>>; 2], when: &[Option<i64>], seen: &[(String, String, Seen)], twin: &[usize]) {
    let mut line: Vec<usize> = (0..seen.len()).filter(|i| when[*i].is_some() && twin[*i] == *i).collect();
    line.sort_by_key(|i| when[*i]);
    let mut add = Vec::new();
    for (k, i) in line.iter().enumerate() {
        if !seen[*i].2.faces.is_empty() || !whose[1][*i].is_empty() {
            continue;
        }
        let near = |q: Option<&usize>| {
            let q = q.filter(|q| (when[**q].unwrap() - when[*i].unwrap()).abs() <= 120 && whose[0][**q] == whose[0][*i])?;
            (whose[1][*q].len() == 1).then(|| whose[1][*q][0].clone())
        };
        let has = |q: &&usize| !whose[1][**q].is_empty();
        if let (Some(a), Some(b)) = (near(line[..k].iter().rev().find(has)), near(line[k + 1..].iter().find(has))) {
            if a == b {
                add.push((*i, a));
            }
        }
    }
    for (i, a) in add {
        whose[1][i].push(a);
    }
}

// ---------- ce que dit le photographe ----------

fn named(id: &str) -> Option<i64> {
    id.strip_prefix('n').and_then(|x| x.parse().ok())
}
fn items_of(id: &str) -> Vec<String> {
    shown().lock().unwrap_or_else(|e| e.into_inner()).items.get(id).cloned().unwrap_or_default()
}
fn tie(c: &Connection, item: &str, g: i64, yes: bool) -> R<()> {
    if yes {
        // Un visage n'a qu'un nom.
        c.execute("DELETE FROM link WHERE item=?1 AND yes=1", [item]).map_err(s)?;
    }
    c.execute("INSERT OR REPLACE INTO link(item,grp,yes) VALUES(?1,?2,?3)", params![item, g, yes]).map_err(s)?;
    Ok(())
}

/// Donne un nom à des groupes, ou les réunit (nom vide : réunis sans nom). Un nom déjà connu réunit aussi.
fn name(dir: &Path, kind: &str, ids: &[String], name: Option<&str>) -> R<String> {
    let mut c = db(dir)?;
    let c = c.transaction().map_err(s)?;
    let name = name.map(str::trim).filter(|n| !n.is_empty());
    let same: Option<i64> = match name {
        Some(n) => {
            let all: Vec<(i64, String)> = c.prepare("SELECT id,name FROM grp WHERE kind=?1 AND name IS NOT NULL").map_err(s)?
                .query_map([kind], |r| Ok((r.get(0)?, r.get(1)?))).map_err(s)?.collect::<Result<_, _>>().map_err(s)?;
            all.into_iter().find(|x| x.1.to_lowercase() == n.to_lowercase()).map(|x| x.0)
        }
        None => None,
    };
    // Réunir garde le nom qui existe déjà.
    let has_name = |g: &i64| c.query_row("SELECT name IS NOT NULL FROM grp WHERE id=?1", [g], |r| r.get::<_, bool>(0)).unwrap_or(false);
    let known: Vec<i64> = ids.iter().filter_map(|i| named(i)).collect();
    let target = match same.or_else(|| known.iter().find(|g| has_name(g)).copied()).or_else(|| known.first().copied()) {
        Some(g) => g,
        None => {
            c.execute("INSERT INTO grp(kind,name) VALUES(?1,NULL)", [kind]).map_err(s)?;
            c.last_insert_rowid()
        }
    };
    if let Some(n) = name {
        c.execute("UPDATE grp SET name=?2 WHERE id=?1", params![target, n]).map_err(s)?;
    }
    for id in ids {
        match named(id) {
            Some(g) if g != target => {
                c.execute("UPDATE OR IGNORE link SET grp=?2 WHERE grp=?1", params![g, target]).map_err(s)?;
                c.execute("DELETE FROM link WHERE grp=?1", [g]).map_err(s)?;
                c.execute("DELETE FROM grp WHERE id=?1", [g]).map_err(s)?;
            }
            Some(_) => {}
            None => {
                for it in items_of(id) {
                    tie(&c, &it, target, true)?;
                }
            }
        }
    }
    c.commit().map_err(s)?;
    Ok(format!("n{target}"))
}

/// « Non, ce n'est pas le même. »
fn differ(dir: &Path, a: &str, b: &str) -> R<()> {
    let c = db(dir)?;
    let (x, y) = (items_of(a), items_of(b));
    match (named(a), named(b)) {
        (None, Some(g)) => x.iter().try_for_each(|i| tie(&c, i, g, false)),
        (Some(g), None) => y.iter().try_for_each(|i| tie(&c, i, g, false)),
        // Deux groupes gardés en mémoire ne se mélangent jamais ; seule la question doit s'éteindre.
        _ => {
            if let (Some(p), Some(q)) = (x.iter().min(), y.iter().min()) {
                c.execute("INSERT OR IGNORE INTO apart(a,b) VALUES(?1,?2)", [p, q]).map_err(s)?;
            }
            Ok(())
        }
    }
}

/// Corrige des photos : « ce n'est pas elle » (`yes` faux) ou « c'est elle ».
fn correct(dir: &Path, kind: &str, paths: &[String], id: &str, yes: bool) -> R<String> {
    let group = items_of(id);
    let mut target = named(id);
    let c = db(dir)?;
    if target.is_none() {
        // Le groupe existe désormais vraiment : la correction doit tenir la prochaine fois.
        c.execute("INSERT INTO grp(kind,name) VALUES(?1,NULL)", [kind]).map_err(s)?;
        target = Some(c.last_insert_rowid());
        for i in &group {
            tie(&c, i, target.unwrap(), true)?;
        }
    }
    let g = target.unwrap();
    let l = shown().lock().unwrap_or_else(|e| e.into_inner());
    for p in paths {
        let Some((k, faces)) = l.photos.get(p) else { continue };
        if kind == "d" {
            let it = place_id(k);
            if !yes {
                c.execute("DELETE FROM link WHERE item=?1 AND grp=?2", params![it, g]).map_err(s)?;
            }
            tie(&c, &it, g, yes)?;
            continue;
        }
        let hand = format!("p:{k}#x{g}");
        c.execute("DELETE FROM link WHERE item=?1", [&hand]).map_err(s)?;
        let mine: Vec<String> = (0..faces.len()).map(|j| face_id(k, j)).collect();
        if !yes {
            for it in mine.iter().filter(|i| group.contains(i)) {
                c.execute("DELETE FROM link WHERE item=?1 AND grp=?2", params![it, g]).map_err(s)?;
                tie(&c, it, g, false)?;
            }
            continue;
        }
        if mine.iter().any(|i| group.contains(i)) {
            continue;
        }
        // Plusieurs visages : celui qui ressemble le plus à cette personne.
        let known: Vec<&Vec<f32>> = l.photos.values().flat_map(|(k, f)| f.iter().enumerate().filter(|(j, _)| group.contains(&face_id(k, *j))).map(|(_, v)| v).collect::<Vec<_>>()).collect();
        let near = |v: &Vec<f32>| known.iter().map(|w| dot(v, w)).sum::<f32>();
        // Personne encore inconnue : le premier visage, le plus net.
        match (0..faces.len()).rev().max_by(|a, b| near(&faces[*a]).total_cmp(&near(&faces[*b]))) {
            Some(j) => tie(&c, &mine[j], g, true)?,
            None => tie(&c, &hand, g, true)?,
        }
    }
    Ok(format!("n{g}"))
}

/// Noms des personnes connues.
fn known(dir: &Path) -> R<Vec<String>> {
    let c = db(dir)?;
    let mut q = c.prepare("SELECT name FROM grp WHERE kind='p' AND name IS NOT NULL ORDER BY id DESC").map_err(s)?;
    let l = q.query_map([], |r| r.get(0)).map_err(s)?.collect::<Result<_, _>>().map_err(s);
    l
}

fn forget(dir: &Path, id: Option<&str>) -> R<()> {
    let c = db(dir)?;
    match id {
        Some(id) => {
            let g = named(id).ok_or("Ce groupe n'est pas gardé en mémoire.")?;
            c.execute("DELETE FROM link WHERE grp=?1", [g]).map_err(s)?;
            c.execute("DELETE FROM grp WHERE id=?1", [g]).map_err(s)?;
        }
        None => c.execute_batch("DELETE FROM link; DELETE FROM grp; DELETE FROM apart; DELETE FROM seen; VACUUM;").map_err(s)?,
    }
    Ok(())
}

// ---------- commandes ----------

fn home(app: &AppHandle) -> R<PathBuf> {
    Ok(app.path().app_data_dir().map_err(s)?.join("reconnaissance"))
}
static STOP: AtomicBool = AtomicBool::new(false);

/// Analyse un dossier ; un seul à la fois, l'interface suit « people-progress ».
pub fn analyze(app: &AppHandle, paths: Vec<String>) -> R<People> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    STOP.store(false, Ordering::SeqCst);
    let dir = home(app)?;
    let paths: Vec<String> = paths.into_iter().filter(|p| kind(p).is_some()).collect();
    let step = (paths.len() / 200).max(1);
    let progress = |d: usize, n: usize| {
        if d.is_multiple_of(step) || d == n {
            let _ = app.emit("people-progress", (d, n));
        }
    };
    let seen = read_all(&dir, &paths, &|| STOP.load(Ordering::SeqCst), &progress)?;
    sort(&dir, &seen, paths.len() - seen.len())
}

async fn work<T: Send + 'static>(f: impl FnOnce() -> R<T> + Send + 'static) -> R<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(s)?
}
#[tauri::command]
pub async fn people_analyze(app: AppHandle, paths: Vec<String>) -> R<People> {
    work(move || analyze(&app, paths)).await
}
/// Quelques photos d'une carte : qui est dessus ? Sans attendre ni arrêter l'analyse en cours dans Trier.
#[tauri::command]
pub async fn people_meet(app: AppHandle, paths: Vec<String>) -> R<People> {
    work(move || {
        let dir = home(&app)?;
        let paths: Vec<String> = paths.into_iter().filter(|p| kind(p).is_some()).take(40).collect();
        let seen = read_all(&dir, &paths, &|| false, &|_, _| {})?;
        sort(&dir, &seen, paths.len() - seen.len())
    }).await
}
#[tauri::command]
pub async fn people_known(app: AppHandle) -> R<Vec<String>> {
    work(move || known(&home(&app)?)).await
}
#[tauri::command]
pub fn people_stop() {
    STOP.store(true, Ordering::SeqCst);
}
#[tauri::command]
pub async fn people_name(app: AppHandle, kind: String, ids: Vec<String>, name: Option<String>) -> R<String> {
    work(move || self::name(&home(&app)?, &kind, &ids, name.as_deref())).await
}
#[tauri::command]
pub async fn people_differ(app: AppHandle, a: String, b: String) -> R<()> {
    work(move || differ(&home(&app)?, &a, &b)).await
}
#[tauri::command]
pub async fn people_correct(app: AppHandle, kind: String, paths: Vec<String>, id: String, yes: bool) -> R<String> {
    work(move || correct(&home(&app)?, &kind, &paths, &id, yes)).await
}
#[tauri::command]
pub async fn people_forget(app: AppHandle, id: Option<String>) -> R<()> {
    work(move || forget(&home(&app)?, id.as_deref())).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("s8people-{n}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    #[test]
    fn cut_download_goes_on() {
        use sha2::{Digest, Sha256};
        let d = tmp("reprise");
        let file: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        let sum = Sha256::digest(&file).iter().map(|x| format!("{x:02x}")).collect::<String>();
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = vec![format!("http://{}/m", l.local_addr().unwrap())];
        let all = file.clone();
        // Première demande : coupée au milieu. Ensuite : la suite seulement.
        let srv = std::thread::spawn(move || {
            let mut asked = Vec::new();
            for i in 0..2 {
                let (mut c, _) = l.accept().unwrap();
                let mut b = [0u8; 4096];
                let n = c.read(&mut b).unwrap();
                let q = String::from_utf8_lossy(&b[..n]).to_lowercase();
                let from: usize = q.lines().find_map(|x| x.strip_prefix("range: bytes=")).map_or(0, |x| x.trim_end_matches('-').parse().unwrap());
                asked.push(from);
                let code = if from > 0 { "206 Partial Content" } else { "200 OK" };
                write!(c, "HTTP/1.1 {code}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", all.len() - from).unwrap();
                let to = if i == 0 { 120_000 } else { all.len() };
                c.write_all(&all[from..to]).unwrap();
            }
            asked
        });
        let get = |stop: bool| fetch(&d, "m", &url, &sum, "hors ligne", &move || stop);
        assert_eq!(get(true).unwrap_err(), "Analyse arrêtée.");
        assert_eq!(get(false).unwrap_err(), "hors ligne");
        assert!(get(false).unwrap() == file);
        assert_eq!(srv.join().unwrap(), [0, 120_000]);
        // Déjà là : plus aucun téléchargement.
        assert!(get(false).unwrap() == file && !d.join("m.part").exists());
        let _ = std::fs::remove_dir_all(&d);
    }
    /// Empreinte proche de l'axe `k`, avec un peu de bruit.
    fn near(k: usize, j: usize, dim: usize) -> Vec<f32> {
        let mut v = vec![0f32; dim];
        v[k] = 1.0;
        v[20 + (k * 7 + j) % 40] = 0.35;
        unit(&mut v);
        v
    }
    /// Dossier inventé : pour chaque photo, les personnes et le décor.
    fn shoot(d: &Path, l: &[(&str, &[usize], usize)]) -> Vec<(String, String, Seen)> {
        let c = db(d).unwrap();
        l.iter().enumerate().map(|(i, (n, who, place))| {
            let x = Seen {
                faces: who.iter().map(|k| Face { b: [0.1, 0.1, 0.2, 0.2], score: 0.9, v: near(*k, i, 128), pic: vec![1, 2, 3] }).collect(),
                place: near(*place, i, 128),
            };
            c.execute("INSERT OR REPLACE INTO seen(key,v,data) VALUES(?1,?2,?3)", params![n, VERSION, pack(&x)]).unwrap();
            (format!("/x/{n}"), n.to_string(), x)
        }).collect()
    }
    fn of<'a>(p: &'a People, n: &str) -> &'a (Vec<String>, Option<String>) {
        &p.photos[&format!("/x/{n}")]
    }

    /// Le regroupement et la mémoire partagent un état : un seul essai les déroule dans l'ordre.
    #[test]
    fn who_is_who() {
        let d = tmp("qui");
        let a = shoot(&d, &[("a1", &[1], 5), ("a2", &[1], 5), ("a3", &[2], 6), ("a4", &[1, 2], 6), ("a5", &[], 6), ("a6", &[3], 5)]);
        let p = sort(&d, &a, 0).unwrap();
        assert_eq!((p.persons.len(), p.places.len()), (3, 2), "{p:?}");
        assert_eq!(of(&p, "a1").0, of(&p, "a2").0);
        assert_eq!(of(&p, "a4").0.len(), 2);
        assert!(of(&p, "a5").0.is_empty());
        assert_eq!(p.persons[0].count + p.persons[1].count, 5);

        // Un nom reste, et suit la personne dans le dossier suivant.
        let awa = of(&p, "a1").0[0].clone();
        name(&d, "p", &[awa], Some("Awa")).unwrap();
        name(&d, "d", &[of(&p, "a3").1.clone().unwrap()], Some("Chambre bleue")).unwrap();
        let b = shoot(&d, &[("b1", &[1], 9), ("b2", &[4], 6)]);
        let p = sort(&d, &b, 0).unwrap();
        let who = |p: &People, id: &str| p.persons.iter().chain(&p.places).find(|c| c.id == id).unwrap().name.clone();
        assert_eq!(who(&p, &of(&p, "b1").0[0]).as_deref(), Some("Awa"));
        assert_eq!(who(&p, &of(&p, "b2").0[0]), None);
        assert_eq!(who(&p, of(&p, "b2").1.as_ref().unwrap()).as_deref(), Some("Chambre bleue"));

        // « Ce n'est pas elle » : retenu. « C'est elle », même de dos.
        let awa = of(&p, "b1").0[0].clone();
        correct(&d, "p", &["/x/b1".into()], &awa, false).unwrap();
        let p = sort(&d, &b, 0).unwrap();
        assert_ne!(of(&p, "b1").0[0], awa);
        let p = sort(&d, &a, 0).unwrap();
        correct(&d, "p", &["/x/a5".into()], &awa, true).unwrap();
        let q = sort(&d, &a, 0).unwrap();
        assert_eq!(of(&q, "a5").0, vec![awa.clone()]);
        assert_eq!(q.persons.len(), p.persons.len());
        correct(&d, "p", &["/x/a5".into()], &awa, false).unwrap();
        assert!(of(&sort(&d, &a, 0).unwrap(), "a5").0.is_empty());

        // Même nom donné à un autre groupe : réunis (jamais sur une même photo, donc a6).
        let p = sort(&d, &a, 0).unwrap();
        name(&d, "p", &[of(&p, "a6").0[0].clone()], Some("awa ")).unwrap();
        let p = sort(&d, &a, 0).unwrap();
        assert_eq!(of(&p, "a6").0, of(&p, "a1").0);
        assert_eq!(p.persons.len(), 2);

        // Oublier efface le nom, pas la photo.
        forget(&d, Some(&awa)).unwrap();
        assert!(sort(&d, &a, 0).unwrap().persons.iter().all(|c| c.name.is_none()));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn different_people_stay_apart() {
        let items: Vec<Item> = [near(1, 0, 128), near(1, 1, 128), near(1, 2, 128)].into_iter().enumerate().map(|(i, v)| Item { id: i.to_string(), photo: Some(i / 2), v, grp: None }).collect();
        let none = (HashSet::new(), HashSet::new());
        // Photos 0, 0 et 1 : les deux visages de la photo 0 sont deux personnes, même très ressemblants.
        assert_eq!(gather(&items, 0.5, &Rules { alone: true, apart: &none.0, not: &none.1 }).len(), 2);
        assert_eq!(gather(&items, 0.5, &Rules { alone: false, apart: &none.0, not: &none.1 }).len(), 1);
        let split = HashSet::from([(0, 1), (0, 2)]);
        assert_eq!(gather(&items, 0.5, &Rules { alone: false, apart: &split, not: &none.1 }).len(), 2);
    }

    #[test]
    fn kept_measures_are_the_same() {
        let x = Seen { faces: vec![Face { b: [0.1, 0.2, 0.3, 0.4], score: 0.9, v: near(3, 1, 128), pic: vec![9; 300] }], place: near(2, 2, 3328) };
        let y = unpack(&pack(&x)).unwrap();
        assert!(dot(&x.faces[0].v, &y.faces[0].v) > 0.999 && dot(&x.place, &y.place) > 0.999 && y.faces[0].pic.len() == 300);
        assert!(unpack(&[3, 0, 0]).is_none());
    }

    /// Vraies photos : S8_PHOTOS=dossier S8_MODELES=dossier cargo test … -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_photos() {
        let (Ok(p), Ok(m)) = (std::env::var("S8_PHOTOS"), std::env::var("S8_MODELES")) else { return };
        let mut l: Vec<String> = std::fs::read_dir(p).unwrap().flatten().map(|e| e.path().to_string_lossy().into_owned()).filter(|p| kind(p).is_some()).collect();
        l.sort();
        let t = std::time::Instant::now();
        let seen = read_all(Path::new(&m), &l, &|| false, &|_, _| {}).unwrap();
        println!("lecture {:?} pour {} photos", t.elapsed(), l.len());
        let t = std::time::Instant::now();
        let r = sort(Path::new(&m), &seen, 0).unwrap();
        println!("tri {:?}", t.elapsed());
        for (i, (p, _, x)) in seen.iter().enumerate() {
            let y = &r.photos[p];
            println!("{i:3} {} visages {:?} qui {:?} où {:?}", p.rsplit('/').next().unwrap(), x.faces.iter().map(|f| (f.score * 100.0) as i32).collect::<Vec<_>>(), y.0, y.1);
        }
        for (n, get) in [("visages", true), ("décors", false)] {
            let v: Vec<(usize, &Vec<f32>)> = seen.iter().enumerate().flat_map(|(i, x)| if get { x.2.faces.iter().map(|f| (i, &f.v)).collect::<Vec<_>>() } else { vec![(i, &x.2.place)] }).collect();
            println!("{n}\n     {}", v.iter().map(|x| format!("{:3}", x.0)).collect::<Vec<_>>().join(" "));
            for a in &v {
                println!("{:3}: {}", a.0, v.iter().map(|b| format!("{:3}", (dot(a.1, b.1) * 100.0) as i32)).collect::<Vec<_>>().join(" "));
            }
        }
        println!("questions {:?}", r.asks.iter().map(|a| (a.kind, &a.a, &a.b)).collect::<Vec<_>>());
    }
}

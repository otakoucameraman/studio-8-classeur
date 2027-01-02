//! « Qui est qui » et « où » : reconnaît les personnes et les décors d'un dossier.
//!
//! Tout se calcule sur l'ordinateur : aucune photo, aucun visage ne part sur internet.
//! 1. YuNet (MIT) trouve les visages ; SFace (Apache 2.0) en tire une empreinte de 128 nombres.
//! 2. MobileNetV2 (Apache 2.0) et les couleurs décrivent le décor, sans la zone de la personne.
//! 3. Les empreintes proches sont réunies ; les noms donnés par le photographe sont gardés et
//!    reconnus dans les dossiers suivants. Dans le doute on demande, on ne mélange pas.

use crate::{diskorg, exifinfo, files, find as search, render, scan};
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
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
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

/// Points du visage (MediaPipe, licence Apache 2.0), livré avec l'application : la tuile « Visage » marche sans internet.
const FACE: &[u8] = include_bytes!("../assets/visage.task");
/// Modèles de Google MediaPipe (licence Apache 2.0) pour les masques de Looks. Les photos ne sortent jamais de l'ordinateur.
const MASKS: [(&str, &str, &str); 2] = [
    ("personnes", "image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite", "c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0"),
    ("objet", "interactive_segmenter/magic_touch/float32/1/magic_touch.tflite", "e24338a717c1b7ad8d159666677ef400babb7f33b8ad60c4d96db4ecf694cd25"),
];

#[tauri::command]
pub async fn looks_model(app: AppHandle, name: String) -> R<tauri::ipc::Response> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("reconnaissance");
    crate::blocking(move || {
        if name == "visage" {
            return Ok(FACE.to_vec());
        }
        let (_, url, sum) = MASKS.iter().find(|m| m.0 == name).ok_or("modèle inconnu")?;
        const NET: &str = "La première fois, l'outil des masques se télécharge (23 Mo) : vérifiez la connexion internet, puis réessayez.";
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
         CREATE TABLE IF NOT EXISTS apart(a TEXT NOT NULL, b TEXT NOT NULL, PRIMARY KEY(a, b));
         CREATE TABLE IF NOT EXISTS photo(vol TEXT NOT NULL, disk TEXT NOT NULL, rel TEXT NOT NULL, key TEXT NOT NULL, v INTEGER NOT NULL, PRIMARY KEY(vol, rel));
         CREATE TABLE IF NOT EXISTS face(key TEXT NOT NULL, n INTEGER NOT NULL, q REAL NOT NULL, v BLOB NOT NULL, PRIMARY KEY(key, n)) WITHOUT ROWID;",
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
pub(crate) const SAME_FACE: f32 = 0.50;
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
    /// Sans nom : celui du dossier où c'est le visage le plus vu. Une proposition, jamais gardée sans un oui.
    pub hint: Option<String>,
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

/// Ce que le photographe a dit : les groupes nommés, qui en fait partie ou non, qui n'est pas la même personne.
struct Memo {
    names: HashMap<i64, (String, Option<String>)>,
    links: Vec<(String, i64, bool)>,
    apart: Vec<(String, String)>,
}
fn memo(c: &Connection) -> R<Memo> {
    Ok(Memo {
        names: c.prepare("SELECT id,kind,name FROM grp").map_err(s)?.query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?)))).map_err(s)?.collect::<Result<_, _>>().map_err(s)?,
        links: c.prepare("SELECT item,grp,yes FROM link").map_err(s)?.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(s)?.collect::<Result<_, _>>().map_err(s)?,
        apart: c.prepare("SELECT a,b FROM apart").map_err(s)?.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(s)?.collect::<Result<_, _>>().map_err(s)?,
    })
}
/// Ce qu'on sait déjà des groupes nommés, vu ailleurs que dans `here` : 40 exemples au plus par groupe.
fn samples(c: &Connection, links: &[(String, i64, bool)], prefix: &str, here: &HashSet<String>) -> R<Vec<Item>> {
    let person = prefix == "p:";
    let mut out = Vec::new();
    let mut had: HashMap<i64, usize> = HashMap::new();
    let mut q = c.prepare_cached("SELECT data FROM seen WHERE key=?1 AND v=?2").map_err(s)?;
    for (id, g, _) in links.iter().rev().filter(|l| l.2 && l.0.starts_with(prefix) && !here.contains(&l.0)) {
        let n = had.entry(*g).or_default();
        if *n >= 40 {
            continue;
        }
        let (k, j) = if person { id[2..].rsplit_once('#').unwrap_or((&id[2..], "")) } else { (&id[2..], "") };
        let Some(x) = q.query_row(params![k, VERSION], |r| r.get::<_, Vec<u8>>(0)).optional().map_err(s)?.as_deref().and_then(unpack) else { continue };
        let v = if person { j.parse::<usize>().ok().and_then(|j| x.faces.get(j).map(|f| f.v.clone())) } else { Some(x.place) };
        if let Some(v) = v {
            *n += 1;
            out.push(Item { id: id.clone(), photo: None, v, grp: Some(*g) });
        }
    }
    Ok(out)
}
fn unnamed<'a>(items: impl Iterator<Item = &'a String>) -> String {
    format!("c{:016x}", xxhash_rust::xxh3::xxh3_64(items.min().unwrap().as_bytes()))
}
fn data_url(pic: &[u8]) -> String {
    format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(pic))
}
/// Qualité d'un portrait : grand et sûr.
fn quality(f: &Face) -> f32 {
    f.score * (f.b[2] * f.b[3]).sqrt().min(0.25)
}

fn sort(dir: &Path, seen: &[(String, String, Seen)], unread: usize) -> R<People> {
    let c = db(dir)?;
    let Memo { names, links, apart } = memo(&c)?;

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
        let here: HashSet<String> = items.iter().map(|i| i.id.clone()).collect();
        items.extend(samples(&c, &links, &prefix, &here)?);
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
            None => unnamed(g.items.iter().map(|i| &items[*i].id)),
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
                    Some((quality(f), it.photo?, f))
                }).max_by(|a, b| a.0.total_cmp(&b.0));
                if let Some((_, p, f)) = best {
                    cover = p;
                    face = Some(data_url(&f.pic));
                }
            } else if let Some(p) = g.items.iter().filter_map(|i| Some((dot(&items[*i].v, &g.sum), items[*i].photo?))).max_by(|a, b| a.0.total_cmp(&b.0)) {
                cover = p.1;
            }
            last.items.insert(id.clone(), g.items.iter().filter(|i| items[**i].photo.is_some()).map(|i| items[*i].id.clone()).collect());
            cards.push(Card { hint: None, name: g.grp.and_then(|n| names.get(&n)).and_then(|x| x.1.clone()), id, count: twin.iter().filter(|t| g.photos.contains(t)).count(), face, cover: seen[cover].0.clone() });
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
    let here = shown().lock().unwrap_or_else(|e| e.into_inner()).items.get(id).cloned().unwrap_or_default();
    // Un visage sans nom vu sur plusieurs disques : tous ses exemples comptent.
    if id.starts_with('c') {
        if let Some((_, _, a)) = &*ALL.lock().unwrap_or_else(|e| e.into_inner()) {
            if let Some(w) = a.who.iter().find(|w| w.id == id && w.items.len() > here.len()) {
                return w.items.clone();
            }
        }
    }
    here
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
                let l = items_of(id);
                // Pendant une analyse des disques, un visage sans nom peut changer de numéro : pas de nom dans le vide.
                if l.is_empty() {
                    return Err("La liste des visages vient de changer. Réessayez.".into());
                }
                for it in l {
                    tie(&c, &it, target, true)?;
                }
            }
        }
    }
    c.commit().map_err(s)?;
    changed();
    Ok(format!("n{target}"))
}

/// « Non, ce n'est pas le même. »
fn differ(dir: &Path, a: &str, b: &str) -> R<()> {
    let c = db(dir)?;
    let (x, y) = (items_of(a), items_of(b));
    let r = match (named(a), named(b)) {
        (None, Some(g)) => x.iter().try_for_each(|i| tie(&c, i, g, false)),
        (Some(g), None) => y.iter().try_for_each(|i| tie(&c, i, g, false)),
        // Deux groupes gardés en mémoire ne se mélangent jamais ; seule la question doit s'éteindre.
        _ => {
            if let (Some(p), Some(q)) = (x.iter().min(), y.iter().min()) {
                c.execute("INSERT OR IGNORE INTO apart(a,b) VALUES(?1,?2)", [p, q]).map_err(s)?;
            }
            Ok(())
        }
    };
    changed();
    r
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
    changed();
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
        None => c.execute_batch("DELETE FROM link; DELETE FROM grp; DELETE FROM apart; DELETE FROM seen; DELETE FROM photo; DELETE FROM face; VACUUM;").map_err(s)?,
    }
    changed();
    Ok(())
}

// ---------- tous les disques ----------

/// Une photo dont on connaît la place.
struct Shot {
    vol: String,
    disk: String,
    dir: String,
    name: String,
    key: String,
}
/// Une personne, partout où on l'a vue.
struct Whole {
    id: String,
    name: Option<String>,
    shots: Vec<usize>,
    items: Vec<String>,
    /// Le meilleur portrait : clé de la photo, numéro du visage.
    best: Option<(String, usize)>,
    hint: Option<String>,
}
struct All {
    shots: Vec<Shot>,
    who: Vec<Whole>,
}
/// Dernier résultat, gardé tant que rien n'a changé.
static ALL: Mutex<Option<(PathBuf, u64, Arc<All>)>> = Mutex::new(None);
static TURN: AtomicU64 = AtomicU64::new(0);
static SCAN_STOP: AtomicBool = AtomicBool::new(false);
fn changed() {
    TURN.fetch_add(1, Ordering::SeqCst);
}

/// Note où sont ces photos et quels visages y sont. Une carte mémoire n'est pas un endroit où l'on revient.
fn index(dir: &Path, vs: &[search::Vol], seen: &[(String, String, Seen)]) -> R<()> {
    let mut c = db(dir)?;
    let c = c.transaction().map_err(s)?;
    let mut new = false;
    for (p, k, x) in seen {
        let p = Path::new(p);
        if vs.iter().any(|v| v.card && p.starts_with(&v.root)) {
            continue;
        }
        let (vol, disk, rel) = search::place(vs, p);
        let had = c.prepare_cached("SELECT 1 FROM photo WHERE vol=?1 AND rel=?2 AND key=?3 AND v=?4").map_err(s)?.exists(params![vol, rel, k, VERSION]).map_err(s)?;
        if had {
            continue;
        }
        new = true;
        c.prepare_cached("INSERT OR REPLACE INTO photo(vol,disk,rel,key,v) VALUES(?1,?2,?3,?4,?5)").map_err(s)?.execute(params![vol, disk, rel, k, VERSION]).map_err(s)?;
        c.prepare_cached("DELETE FROM face WHERE key=?1").map_err(s)?.execute([k]).map_err(s)?;
        for (n, f) in x.faces.iter().enumerate() {
            let v: Vec<u8> = f.v.iter().flat_map(|x| f16::from_f32(*x).to_le_bytes()).collect();
            c.prepare_cached("INSERT INTO face(key,n,q,v) VALUES(?1,?2,?3,?4)").map_err(s)?.execute(params![k, n as i64, quality(f), v]).map_err(s)?;
        }
    }
    c.commit().map_err(s)?;
    if new {
        changed();
    }
    Ok(())
}

fn all(dir: &Path) -> R<Arc<All>> {
    let turn = TURN.load(Ordering::SeqCst);
    let mut kept = ALL.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((d, t, a)) = &*kept {
        if d == dir && *t == turn {
            return Ok(a.clone());
        }
    }
    let a = Arc::new(gather_all(dir)?);
    *kept = Some((dir.into(), turn, a.clone()));
    Ok(a)
}

/// Visages sans nom : il en faut au moins autant dans un même dossier pour demander « qui est-ce ? ».
const OFTEN: usize = 3;

/// Chaque dossier est trié comme dans Trier, puis les inconnus sont rapprochés d'un dossier à l'autre.
fn gather_all(dir: &Path) -> R<All> {
    let c = db(dir)?;
    let Memo { names, links, apart } = memo(&c)?;
    let mut shots: Vec<Shot> = Vec::new();
    let mut folders: HashMap<(String, String), Vec<usize>> = HashMap::new();
    {
        let mut twins = HashSet::new();
        let mut q = c.prepare("SELECT vol,disk,rel,key FROM photo WHERE v=?1 ORDER BY vol,rel").map_err(s)?;
        let mut rows = q.query([VERSION]).map_err(s)?;
        while let Some(r) = rows.next().map_err(s)? {
            let (vol, rel): (String, String) = (r.get(0).map_err(s)?, r.get(2).map_err(s)?);
            let (d, name) = rel.rsplit_once('/').unwrap_or(("", &rel));
            // RAW + JPEG du même nom : une seule photo.
            if !twins.insert((vol.clone(), d.to_string(), search::stem(name))) {
                continue;
            }
            folders.entry((vol.clone(), d.into())).or_default().push(shots.len());
            shots.push(Shot { dir: d.into(), name: name.into(), vol, disk: r.get(1).map_err(s)?, key: r.get(3).map_err(s)? });
        }
    }
    let mut faces: HashMap<String, Vec<(usize, f32, Vec<f32>)>> = HashMap::new();
    {
        let mut q = c.prepare("SELECT key,n,q,v FROM face").map_err(s)?;
        let mut rows = q.query([]).map_err(s)?;
        while let Some(r) = rows.next().map_err(s)? {
            let v = r.get_ref(3).map_err(s)?.as_blob().map_err(s)?.chunks_exact(2).map(|b| f16::from_le_bytes([b[0], b[1]]).to_f32()).collect();
            faces.entry(r.get(0).map_err(s)?).or_default().push((r.get::<_, i64>(1).map_err(s)? as usize, r.get(2).map_err(s)?, v));
        }
    }
    let known = samples(&c, &links, "p:", &HashSet::new())?;
    let mut mine: HashMap<&str, i64> = HashMap::new();
    let (mut hands, mut no): (HashMap<&str, Vec<i64>>, HashMap<&str, Vec<i64>>) = Default::default();
    for (it, g, yes) in links.iter().filter(|l| l.0.starts_with("p:")) {
        match it[2..].rsplit_once("#x") {
            Some((k, _)) if *yes => hands.entry(k).or_default().push(*g),
            _ if *yes => { mine.insert(it, *g); }
            _ => no.entry(it).or_default().push(*g),
        }
    }

    struct Bit {
        grp: Option<i64>,
        shots: HashSet<usize>,
        items: Vec<String>,
        best: Option<(f32, String, usize)>,
        mean: Vec<f32>,
    }
    // Un très gros dossier est vu par parties : elles se rejoignent ensuite.
    let parts: Vec<&[usize]> = folders.values().flat_map(|l| l.chunks(1000)).collect();
    let bits: Vec<Vec<Bit>> = parts.par_iter().map(|part| {
        let mut items: Vec<Item> = Vec::new();
        let mut from: Vec<(f32, usize)> = Vec::new();
        for &i in *part {
            let k = shots[i].key.as_str();
            for (n, q, v) in faces.get(k).into_iter().flatten() {
                let id = face_id(k, *n);
                items.push(Item { grp: mine.get(id.as_str()).copied(), id, photo: Some(i), v: v.clone() });
                from.push((*q, *n));
            }
            for g in hands.get(k).into_iter().flatten() {
                items.push(Item { id: format!("p:{k}#x{g}"), photo: Some(i), v: vec![], grp: Some(*g) });
                from.push((-1.0, 0));
            }
        }
        if items.is_empty() {
            return vec![];
        }
        let here: HashSet<&str> = items.iter().map(|i| i.id.as_str()).collect();
        let more: Vec<Item> = known.iter().filter(|x| !here.contains(x.id.as_str())).map(|x| Item { id: x.id.clone(), photo: None, v: x.v.clone(), grp: x.grp }).collect();
        items.extend(more);
        let not: HashSet<(usize, i64)> = items.iter().enumerate().flat_map(|(i, x)| no.get(x.id.as_str()).into_iter().flatten().map(move |g| (i, *g))).collect();
        let split = pairs(&apart, items.iter().enumerate().map(|(i, x)| (x.id.as_str(), i)));
        gather(&items, SAME_FACE, &Rules { alone: true, apart: &split, not: &not }).into_iter().filter(|g| !g.photos.is_empty()).map(|g| {
            let seen = || g.items.iter().filter(|i| items[**i].photo.is_some());
            let best = seen().filter(|i| from[**i].0 >= 0.0).max_by(|a, b| from[**a].0.total_cmp(&from[**b].0)).map(|i| (from[*i].0, shots[items[*i].photo.unwrap()].key.clone(), from[*i].1));
            Bit { grp: g.grp, items: seen().map(|i| items[*i].id.clone()).collect(), best, mean: g.sum.iter().map(|x| x / g.n.max(1.0)).collect(), shots: g.photos }
        }).collect()
    }).collect();

    let best_of = |l: &[&Bit]| l.iter().filter_map(|b| b.best.as_ref()).max_by(|a, b| a.0.total_cmp(&b.0)).map(|b| (b.1.clone(), b.2));
    let join = |l: &[&Bit]| {
        let mut v: Vec<usize> = l.iter().flat_map(|b| b.shots.iter().copied()).collect();
        v.sort_unstable();
        v.dedup();
        (v, l.iter().flat_map(|b| b.items.iter().cloned()).collect::<Vec<_>>())
    };
    let mut who = Vec::new();
    // Un nom déjà donné reste affiché, même si ses dossiers n'ont pas encore été regardés.
    for (g, (kind, name)) in &names {
        let l: Vec<&Bit> = bits.iter().flatten().filter(|b| b.grp == Some(*g)).collect();
        if kind != "p" || (l.is_empty() && name.is_none()) {
            continue;
        }
        let best = best_of(&l).or_else(|| known.iter().find(|x| x.grp == Some(*g)).and_then(|x| { let (k, n) = x.id[2..].rsplit_once('#')?; Some((k.into(), n.parse().ok()?)) }));
        let (shots, items) = join(&l);
        who.push(Whole { id: format!("n{g}"), name: name.clone(), shots, items, best, hint: None });
    }
    // shortcut: 1500 groupes d'inconnus au plus, les plus vus ; en garder davantage si des visages manquent.
    let mut lost: Vec<(usize, &Bit)> = bits.iter().enumerate().flat_map(|(p, l)| l.iter().filter(|b| b.grp.is_none() && b.shots.len() >= OFTEN).map(move |b| (p, b))).collect();
    lost.sort_by(|a, b| b.1.shots.len().cmp(&a.1.shots.len()).then_with(|| a.1.items[0].cmp(&b.1.items[0])));
    lost.truncate(1500);
    let mut split = if apart.is_empty() { HashSet::new() } else { pairs(&apart, lost.iter().enumerate().flat_map(|(i, x)| x.1.items.iter().map(move |t| (t.as_str(), i)))) };
    // Vus ensemble sur une photo : deux personnes, même très ressemblantes.
    for (i, a) in lost.iter().enumerate() {
        split.extend(lost.iter().enumerate().skip(i + 1).filter(|(_, b)| a.0 == b.0 && !a.1.shots.is_disjoint(&b.1.shots)).map(|(j, _)| (i, j)));
    }
    let items: Vec<Item> = lost.iter().map(|(_, b)| Item { id: String::new(), photo: None, v: b.mean.clone(), grp: None }).collect();
    for g in gather(&items, SAME_FACE, &Rules { alone: false, apart: &split, not: &HashSet::new() }) {
        let l: Vec<&Bit> = g.items.iter().map(|i| lost[*i].1).collect();
        let (shots, items) = join(&l);
        who.push(Whole { id: unnamed(items.iter()), name: None, shots, items, best: best_of(&l), hint: None });
    }
    guess(&shots, &mut who);
    Ok(All { shots, who })
}
/// Le visage le plus vu d'une séance porte le plus souvent le nom du dossier. Deux visages presque autant vus, ou ce nom
/// déjà porté par quelqu'un dans la séance : rien n'est proposé.
fn guess(shots: &[Shot], who: &mut [Whole]) {
    // Séance -> nom du dossier, et pour chaque personne les photos où elle est (RAW et JPEG du même nom : une seule).
    let mut of: HashMap<(&str, &str), (String, HashMap<usize, HashSet<String>>)> = HashMap::new();
    let mut read: HashMap<&str, Option<(&str, String)>> = HashMap::new();
    for (w, x) in who.iter().enumerate() {
        for i in &x.shots {
            let t = &shots[*i];
            if let Some((d, n)) = read.entry(&t.dir).or_insert_with(|| diskorg::person_in(&t.dir).and_then(|(d, n)| Some((d, n?)))) {
                of.entry((&t.vol, d)).or_insert_with(|| (n.clone(), HashMap::new())).1.entry(w).or_default().insert(search::stem(&t.name));
            }
        }
    }
    let mut votes: HashMap<usize, HashMap<String, (usize, String)>> = HashMap::new();
    for (n, seen) in of.into_values() {
        let mut l: Vec<(usize, usize)> = seen.iter().map(|(w, p)| (p.len(), *w)).collect();
        l.sort_unstable_by(|a, b| b.cmp(a));
        let (top, w) = l[0];
        let taken = l.iter().any(|x| who[x.1].name.as_ref().is_some_and(|m| m.to_lowercase() == n.to_lowercase()));
        if who[w].name.is_none() && top >= OFTEN && !taken && l.get(1).is_none_or(|x| x.0 * 5 <= top * 4) {
            votes.entry(w).or_default().entry(n.to_lowercase()).or_insert((0, n)).0 += top;
        }
    }
    for (w, l) in votes {
        who[w].hint = l.into_values().max().map(|x| x.1);
    }
}
/// « Ce n'est pas la même personne », traduit en numéros.
fn pairs<'a>(apart: &[(String, String)], at: impl Iterator<Item = (&'a str, usize)>) -> HashSet<(usize, usize)> {
    if apart.is_empty() {
        return HashSet::new();
    }
    let at: HashMap<&str, usize> = at.collect();
    apart.iter().filter_map(|(a, b)| { let (a, b) = (*at.get(a.as_str())?, *at.get(b.as_str())?); (a != b).then_some((a.min(b), a.max(b))) }).collect()
}

#[derive(Serialize, Debug, Default)]
pub struct Everyone {
    /// Les personnes nommées, puis les visages à nommer ; les plus vus d'abord.
    pub persons: Vec<Card>,
    /// Photos déjà regardées, tous disques réunis.
    pub photos: usize,
}
const PORTRAIT: &str = "SELECT data FROM seen WHERE key=?1 AND v=?2";
/// Le meilleur visage de cette personne, prêt à afficher.
fn portrait(q: &mut rusqlite::Statement, w: &Whole) -> R<Option<String>> {
    let Some((k, i)) = &w.best else { return Ok(None) };
    Ok(q.query_row(params![k, VERSION], |r| r.get::<_, Vec<u8>>(0)).optional().map_err(s)?.as_deref().and_then(unpack).and_then(|x| x.faces.get(*i).map(|f| data_url(&f.pic))))
}
fn everyone(dir: &Path, vs: &[search::Vol]) -> R<Everyone> {
    let a = all(dir)?;
    let c = db(dir)?;
    let mut q = c.prepare(PORTRAIT).map_err(s)?;
    let mut persons: Vec<Card> = Vec::new();
    let mut l: Vec<(usize, &Whole)> = a.who.iter().map(|w| (count(&a, &w.shots), w)).collect();
    l.sort_by(|x, y| x.1.name.is_none().cmp(&y.1.name.is_none()).then(y.0.cmp(&x.0)).then_with(|| x.1.id.cmp(&y.1.id)));
    let named = l.iter().filter(|x| x.1.name.is_some()).count();
    for (n, w) in l.into_iter().take(named + 60) {
        let face = portrait(&mut q, w)?;
        let cover = w.shots.iter().find_map(|i| spot(vs, &a.shots[*i])).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        persons.push(Card { id: w.id.clone(), name: w.name.clone(), hint: w.hint.clone(), count: n, face, cover });
    }
    Ok(Everyone { persons, photos: a.shots.len() })
}
/// La même photo copiée à deux endroits ne compte qu'une fois.
fn count(a: &All, l: &[usize]) -> usize {
    l.iter().map(|i| a.shots[*i].key.as_str()).collect::<HashSet<_>>().len()
}
fn spot(vs: &[search::Vol], x: &Shot) -> Option<PathBuf> {
    Some(search::at(vs, &x.vol, &x.dir)?.join(&x.name))
}

#[derive(Serialize, Debug)]
pub struct Spot {
    /// Vide : le disque est débranché.
    pub path: String,
    pub disk: String,
    /// Chemin sur ce disque.
    pub rel: String,
    pub count: usize,
    /// Une de ses photos ici.
    pub cover: String,
    /// Noms des photos où elle est.
    pub names: Vec<String>,
}
#[derive(Serialize, Debug, Default)]
pub struct Where {
    pub id: String,
    pub name: Option<String>,
    pub folders: Vec<Spot>,
    pub photos: usize,
    /// Photos qui ne sont plus à leur place : une nouvelle analyse les retrouve.
    pub moved: usize,
}
fn whereabouts(dir: &Path, vs: &[search::Vol], id: &str) -> R<Where> {
    let a = all(dir)?;
    // Un visage sans nom change de numéro quand des photos s'ajoutent : on le reconnaît à ses photos.
    let w = a.who.iter().find(|w| w.id == id).or_else(|| {
        let mine: HashSet<String> = items_of(id).into_iter().collect();
        a.who.iter().map(|w| (w.items.iter().filter(|i| mine.contains(*i)).count(), w)).filter(|x| x.0 > 0).max_by_key(|x| x.0).map(|x| x.1)
    });
    let Some(w) = w else { return Ok(Where { id: id.into(), ..Default::default() }) };
    let mut by: HashMap<(&str, &str), Vec<usize>> = HashMap::new();
    for i in &w.shots {
        by.entry((&a.shots[*i].vol, &a.shots[*i].dir)).or_default().push(*i);
    }
    let mut out = Where { id: w.id.clone(), name: w.name.clone(), ..Default::default() };
    let (mut kept, mut last) = (Vec::new(), Vec::new());
    for ((vol, rel), mut l) in by {
        let path = search::at(vs, vol, rel);
        if let Some(p) = &path {
            // Une seule lecture par dossier : ce qui a bougé ou disparu n'est pas compté.
            let there: HashSet<String> = fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
            let n = l.len();
            l.retain(|i| there.contains(&a.shots[*i].name));
            out.moved += n - l.len();
        }
        let Some(&first) = l.first() else { continue };
        let x = &a.shots[first];
        // La date du fichier est dans la clé (nom|taille|date|sens).
        last.push(l.iter().filter_map(|i| a.shots[*i].key.rsplit('|').nth(1)?.parse::<u64>().ok()).max().unwrap_or(0));
        out.folders.push(Spot {
            disk: vs.iter().find(|v| v.id == *vol).map_or_else(|| x.disk.clone(), |v| v.disk.clone()),
            rel: rel.into(),
            count: l.len(),
            cover: path.as_ref().map(|p| p.join(&x.name).to_string_lossy().into_owned()).unwrap_or_default(),
            names: l.iter().map(|i| a.shots[*i].name.clone()).collect(),
            path: path.map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
        });
        kept.extend(l);
    }
    out.photos = count(&a, &kept);
    // Les disques branchés d'abord, puis le plus récent.
    let mut l: Vec<(u64, Spot)> = last.into_iter().zip(out.folders).collect();
    l.sort_by(|x, y| x.1.path.is_empty().cmp(&y.1.path.is_empty()).then(y.0.cmp(&x.0)).then_with(|| x.1.rel.cmp(&y.1.rel)));
    out.folders = l.into_iter().map(|x| x.1).collect();
    Ok(out)
}

/// Ses photos (RAW et JPEG), chaque photo une seule fois même si elle est copiée ailleurs.
fn photos(dir: &Path, vs: &[search::Vol], id: &str) -> R<Vec<scan::Entry>> {
    let mut once = HashSet::new();
    let mut out = Vec::new();
    for f in whereabouts(dir, vs, id)?.folders.iter().filter(|f| !f.path.is_empty()) {
        let mine: HashSet<String> = f.names.iter().map(|n| search::stem(n)).collect();
        out.extend(scan::list(&f.path, false).unwrap_or_default().into_iter().filter(|e| mine.contains(&search::stem(&e.name)) && once.insert((e.name.clone(), e.size, e.mtime))));
    }
    Ok(out)
}

#[derive(Serialize, Debug, Default)]
pub struct Scanned {
    pub photos: usize,
    /// Photos regardées cette fois ; les autres étaient déjà connues.
    pub new: usize,
    pub unread: usize,
    pub stopped: bool,
    /// Arrêt sur un problème : ce qui était fait est gardé.
    pub error: Option<String>,
}
/// Regarde toutes les photos de ces disques ou dossiers, sous-dossiers compris, par petits lots gardés aussitôt.
fn scan_all(dir: &Path, vs: &[search::Vol], roots: &[String], stop: &(dyn Fn() -> bool + Sync), progress: &(dyn Fn(usize, usize, &str) + Sync)) -> R<Scanned> {
    let roots = search::outer(roots);
    let mut list: Vec<PathBuf> = Vec::new();
    for r in &roots {
        search::walk(r, stop, &mut |d, items| list.extend(search::shots(items).into_iter().map(|n| d.join(n))));
    }
    let known: HashMap<(String, String), String> = db(dir)?.prepare("SELECT vol,rel,key FROM photo WHERE v=?1").map_err(s)?
        .query_map([VERSION], |r| Ok(((r.get(0)?, r.get(1)?), r.get(2)?))).map_err(s)?.collect::<Result<_, _>>().map_err(s)?;
    let mut out = Scanned { photos: list.len(), ..Default::default() };
    for (i, lot) in list.chunks(100).enumerate() {
        // Le dossier ouvert dans Trier passe devant.
        while !stop() && matches!(ONE.try_lock(), Err(std::sync::TryLockError::WouldBlock)) {
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        if stop() {
            break;
        }
        let todo: Vec<String> = lot.par_iter().filter(|p| {
            let (vol, _, rel) = search::place(vs, p);
            key(p).is_some_and(|k| known.get(&(vol, rel)) != Some(&k))
        }).map(|p| p.to_string_lossy().into_owned()).collect();
        let before = i * 100 + lot.len() - todo.len();
        let name = lot[0].parent().and_then(|p| p.file_name()).unwrap_or_default().to_string_lossy();
        progress(before, list.len(), &name);
        if todo.is_empty() {
            continue;
        }
        match read_all(dir, &todo, stop, &|n, _| progress(before + n, list.len(), &name)).and_then(|x| index(dir, vs, &x).map(|_| x.len())) {
            Ok(n) => { out.new += n; out.unread += todo.len() - n; }
            Err(_) if stop() => break,
            Err(e) => { out.error = Some(e); break; }
        }
    }
    out.stopped = stop();
    if !roots.iter().all(|r| r.is_dir()) {
        out.error = Some("Le disque a été débranché. Rebranchez-le puis relancez : ce qui est fait est gardé.".into());
    }
    if out.stopped || out.error.is_some() {
        return Ok(out);
    }
    // Tout a été revu : on oublie la place des photos qui n'y sont plus (leurs visages restent connus).
    let there: HashSet<&PathBuf> = list.iter().collect();
    let gone: Vec<&(String, String)> = known.keys().filter(|(vol, rel)| search::at(vs, vol, rel).is_some_and(|p| roots.iter().any(|r| p.starts_with(r)) && !there.contains(&p) && !p.exists())).collect();
    if !gone.is_empty() {
        let mut c = db(dir)?;
        let c = c.transaction().map_err(s)?;
        for (vol, rel) in gone {
            c.execute("DELETE FROM photo WHERE vol=?1 AND rel=?2", params![vol, rel]).map_err(s)?;
        }
        c.commit().map_err(s)?;
        changed();
    }
    Ok(out)
}

// ---------- import : une carte, plusieurs personnes ----------

/// Fichier d'une carte : son chemin, son heure (secondes ; prise de vue, sinon date du fichier).
pub type OnCard = (String, Option<i64>);

/// Les personnes d'une carte. Un fichier absent de `of` est « à vérifier ».
#[derive(Serialize, Clone, Debug, Default)]
pub struct Split {
    /// `count` : fichiers qui lui reviennent.
    pub persons: Vec<Card>,
    /// Fichier → la personne à qui il revient.
    pub of: HashMap<String, String>,
    /// « Est-ce la même personne ? » entre deux cartes montrées.
    pub asks: Vec<Ask>,
}

/// Une prise : le RAW et son JPEG vont toujours ensemble.
struct Take {
    at: Option<i64>,
    video: bool,
    /// Aucun visage ; une personne au point ; plusieurs, sans pouvoir choisir.
    who: Vec<String>,
}

/// Mise au point et taille d'un visage. Le portrait gardé a toujours la même taille : ses détails se
/// comparent d'un visage à l'autre, un grand visage flou en a moins qu'un visage plus petit et net.
fn sharp(f: &Face) -> f32 {
    let Ok(l) = image::load_from_memory(&f.pic).map(|i| i.to_luma8()) else { return 0.0 };
    let (w, h) = l.dimensions();
    let (x0, y0, x1, y1) = (w / 6, h / 6, w * 5 / 6, h * 5 / 6);
    let (n, sum, sq) = (y0..y1).flat_map(|y| (x0..x1).map(move |x| (x, y))).fold((0f32, 0f32, 0f32), |(n, a, b), (x, y)| {
        let v = l.get_pixel(x, y)[0] as f32;
        (n + 1.0, a + v, b + v * v)
    });
    if n == 0.0 {
        return 0.0;
    }
    // Rapporté au contraste : un visage peu éclairé n'est pas un visage flou.
    let contrast = (sq / n - (sum / n).powi(2)).max(0.0) + 25.0;
    (crate::quality::laplacian_var(&l, x0, y0, x1, y1).0 / contrast).sqrt() * (f.b[2] * f.b[3]).sqrt().sqrt()
}

/// Les personnes au point parmi (qui, netteté) : une seule si elle se détache.
fn in_focus(mut l: Vec<(String, f32)>) -> Vec<String> {
    l.sort_by(|a, b| b.1.total_cmp(&a.1));
    if l.len() > 1 && l[0].1 >= l[1].1 * 1.4 {
        l.truncate(1);
    }
    l.into_iter().map(|x| x.0).collect()
}

/// À qui revient chaque prise ; None : à vérifier. Une prise sans réponse (de dos, plusieurs personnes,
/// vidéo) suit la personne photographiée juste avant ET juste après elle, jamais une seule des deux.
fn share(takes: &[Take], known: &HashSet<String>) -> Vec<Option<String>> {
    let mut times: HashMap<&String, usize> = HashMap::new();
    for t in takes.iter().filter(|t| !t.video && t.who.len() == 1) {
        *times.entry(&t.who[0]).or_default() += 1;
    }
    // Un inconnu vu une seule fois : passant, ou visage mal lu.
    let sure = |t: &Take| (!t.video && t.who.len() == 1 && (times[&t.who[0]] > 1 || known.contains(&t.who[0]))).then(|| t.who[0].clone());
    let mut out: Vec<Option<String>> = takes.iter().map(sure).collect();
    let mut line: Vec<usize> = (0..takes.len()).filter(|i| takes[*i].at.is_some()).collect();
    line.sort_by_key(|i| takes[*i].at);
    let mut found = Vec::new();
    for (k, i) in line.iter().enumerate().filter(|(_, i)| out[**i].is_none()) {
        let t = &takes[*i];
        let near = |q: Option<&usize>| q.filter(|q| (takes[**q].at.unwrap() - t.at.unwrap()).abs() <= if t.video { 600 } else { 180 }).and_then(|q| out[*q].clone());
        let (a, b) = (near(line[..k].iter().rev().find(|q| out[**q].is_some())), near(line[k + 1..].iter().find(|q| out[**q].is_some())));
        let fits = |w: &String| t.who.is_empty() || t.who.contains(w);
        let who = match (a, b) {
            (Some(a), Some(b)) if a == b => Some(a).filter(fits),
            // Vidéo entre deux personnes : son visage doit être celui de l'une des deux.
            (a, b) if t.video && t.who.len() == 1 => [a, b].into_iter().flatten().find(|w| *w == t.who[0]),
            _ => None,
        };
        found.push((*i, who));
    }
    for (i, who) in found {
        out[i] = who;
    }
    out
}

/// Range les fichiers d'une carte par personne. Rien n'est nommé ni déplacé.
fn split(dir: &Path, files: &[OnCard], stop: &(dyn Fn() -> bool + Sync), progress: &(dyn Fn(usize, usize) + Sync)) -> R<Split> {
    let mut at: HashMap<(PathBuf, bool), usize> = HashMap::new();
    let mut takes: Vec<(Vec<usize>, bool)> = Vec::new();
    for (i, (p, _)) in files.iter().enumerate() {
        let video = kind(p) == Some("video");
        let stem = Path::new(p).with_extension("");
        let k = *at.entry((PathBuf::from(stem.to_string_lossy().to_lowercase()), video)).or_insert_with(|| { takes.push((vec![], video)); takes.len() - 1 });
        takes[k].0.push(i);
    }
    // Une image par prise suffit : deux fois moins de lecture en RAW + JPEG.
    let one = |t: &(Vec<usize>, bool)| files[t.0[0]].0.clone();
    let photos: Vec<String> = takes.iter().filter(|t| !t.1).map(one).collect();
    let mut seen = read_all(dir, &photos, stop, progress)?;
    let mut out = Split::default();
    for turn in 0..2 {
        let r = sort(dir, &seen, 0)?;
        let owner: HashMap<String, String> = r.persons.iter().flat_map(|c| items_of(&c.id).into_iter().map(move |i| (i, c.id.clone()))).collect();
        let here: HashMap<&str, (&String, &Seen)> = seen.iter().map(|(p, k, x)| (p.as_str(), (k, x))).collect();
        let list: Vec<Take> = takes.par_iter().map(|t| {
            let p = one(t);
            let who = here.get(p.as_str()).map_or(vec![], |(k, x)| {
                let l: Vec<(String, f32)> = x.faces.iter().enumerate().filter_map(|(j, f)| Some((owner.get(&face_id(k, j))?.clone(), if x.faces.len() > 1 { sharp(f) } else { 1.0 }))).collect();
                // Sans visage, mais déjà attribuée (à la main, ou de dos).
                if l.is_empty() { r.photos.get(&p).map_or(vec![], |x| x.0.clone()) } else { in_focus(l) }
            });
            Take { at: t.0.iter().find_map(|i| files[*i].1), video: t.1, who }
        }).collect();
        let known = r.persons.iter().filter(|c| c.name.is_some()).map(|c| c.id.clone()).collect();
        let whose = share(&list, &known);
        // Vidéos entre deux personnes : on regarde qui est dessus, puis on recommence une fois.
        let ask: Vec<String> = takes.iter().zip(&whose).filter(|(t, w)| t.1 && w.is_none()).map(|(t, _)| one(t)).collect();
        if turn == 0 && !ask.is_empty() && whose.iter().flatten().collect::<HashSet<_>>().len() > 1 {
            seen.extend(read_all(dir, &ask, stop, &|_, _| {})?);
            continue;
        }
        out.of = takes.iter().zip(whose).filter_map(|(t, w)| Some((t, w?))).flat_map(|(t, w)| t.0.iter().map(move |i| (files[*i].0.clone(), w.clone()))).collect();
        out.persons = r.persons.into_iter().filter_map(|mut c| { c.count = out.of.values().filter(|w| **w == c.id).count(); (c.count > 0).then_some(c) }).collect();
        out.persons.sort_by_key(|c| std::cmp::Reverse(c.count));
        let shown = |id: &String| out.persons.iter().any(|c| c.id == *id);
        out.asks = r.asks.into_iter().filter(|a| a.kind == 'p' && shown(&a.a) && shown(&a.b)).collect();
        break;
    }
    Ok(out)
}

// ---------- une personne, un dossier (diskorg/reunir.rs) ----------

pub(crate) struct Head {
    pub id: String,
    pub name: Option<String>,
    pub hint: Option<String>,
}
/// Une séance et son visage principal.
pub(crate) struct Seance {
    pub vol: String,
    /// Dossier de la séance, sur son disque.
    pub rel: String,
    /// Rang dans `Mains::heads`.
    pub who: usize,
    /// Photos où est ce visage, où est le deuxième visage le plus vu, et photos regardées.
    pub photos: usize,
    pub next: usize,
    pub seen: usize,
    /// Personnes différentes vues sur plusieurs photos de la séance.
    pub crowd: usize,
    /// Une photo où il est.
    pub cover: String,
    items: Vec<String>,
}
pub(crate) struct Mains {
    pub heads: Vec<Head>,
    pub seances: Vec<Seance>,
    /// Dossiers de photos qui ne sont dans aucune séance (disque, dossier).
    pub others: HashSet<(String, String)>,
    /// Photos déjà regardées, en tout.
    pub photos: usize,
}
/// Le visage principal de chaque séance. `seance` : dossier de la séance d'une photo (disque, dossier de la photo).
pub(crate) fn mains(dir: &Path, seance: &dyn Fn(&str, &str) -> Option<String>) -> R<Mains> {
    let a = all(dir)?;
    let mut home: HashMap<(&str, &str), Option<String>> = HashMap::new();
    let mut others = HashSet::new();
    // RAW/DSC_1.NEF et SELECTION/DSC_1.NEF : une seule photo.
    let mut seen: HashMap<(&str, &str), HashSet<String>> = HashMap::new();
    for t in &a.shots {
        if home.entry((&t.vol, &t.dir)).or_insert_with(|| seance(&t.vol, &t.dir)).is_none() {
            others.insert((t.vol.clone(), t.dir.clone()));
        }
    }
    for t in &a.shots {
        if let Some(Some(r)) = home.get(&(t.vol.as_str(), t.dir.as_str())) {
            seen.entry((&t.vol, r)).or_default().insert(search::stem(&t.name));
        }
    }
    type Takes<'a> = HashMap<usize, (HashSet<String>, &'a Shot, HashSet<&'a str>)>;
    let mut of: HashMap<(&str, &str), Takes> = HashMap::new();
    for (w, x) in a.who.iter().enumerate() {
        for t in x.shots.iter().map(|i| &a.shots[*i]) {
            if let Some(Some(r)) = home.get(&(t.vol.as_str(), t.dir.as_str())) {
                let e = of.entry((&t.vol, r)).or_default().entry(w).or_insert_with(|| (HashSet::new(), t, HashSet::new()));
                e.0.insert(search::stem(&t.name));
                e.2.insert(&t.key);
            }
        }
    }
    let mut seances = Vec::new();
    for ((vol, rel), l) in &of {
        let mut n: Vec<(usize, usize)> = l.iter().map(|(w, x)| (x.0.len(), *w)).collect();
        n.sort_unstable_by(|x, y| y.0.cmp(&x.0).then(x.1.cmp(&y.1)));
        // Deux visages presque autant vus : on montre celui qu'on voit le plus ailleurs (et on dira qu'on n'est pas sûr).
        let top = n[0].0;
        let (photos, who) = n.iter().copied().filter(|x| x.0 * 5 > top * 4).max_by_key(|x| (a.who[x.1].shots.len(), x.0, usize::MAX - x.1)).unwrap_or(n[0]);
        if photos < OFTEN {
            continue;
        }
        let (_, t, keys) = &l[&who];
        let items = a.who[who].items.iter().filter(|i| i[2..].rsplit_once('#').is_some_and(|(k, _)| keys.contains(k))).cloned().collect();
        seances.push(Seance {
            vol: vol.to_string(), rel: rel.to_string(), who, photos, next: n.iter().filter(|x| x.1 != who).map(|x| x.0).max().unwrap_or(0), crowd: n.iter().filter(|x| x.0 >= OFTEN).count(), seen: seen[&(*vol, *rel)].len(),
            cover: format!("{}/{}", t.dir, t.name), items,
        });
    }
    seances.sort_by(|x, y| (&x.vol, &x.rel).cmp(&(&y.vol, &y.rel)));
    let heads = a.who.iter().map(|w| Head { id: w.id.clone(), name: w.name.clone(), hint: w.hint.clone() }).collect();
    Ok(Mains { heads, seances, others, photos: a.shots.len() })
}

/// Ressemblance d'une séance avec les autres séances de la même personne.
pub(crate) struct Like {
    /// Moyenne des ressemblances ; None : rien à comparer.
    pub same: Option<f32>,
    /// Le photographe a donné lui-même ce nom à un visage de cette séance.
    pub told: bool,
    /// Visage sans nom : quelqu'un de déjà nommé lui ressemble, sans certitude (rang dans `heads`).
    pub maybe: Option<usize>,
}
pub(crate) fn likes(dir: &Path, m: &Mains) -> R<Vec<Like>> {
    let c = db(dir)?;
    let Memo { links, apart, .. } = memo(&c)?;
    let told: HashSet<&str> = links.iter().filter(|l| l.2).map(|l| l.0.as_str()).collect();
    // « Ce n'est pas Awa » : déjà répondu, on ne le redemande pas.
    let no: HashSet<(&str, i64)> = links.iter().filter(|l| !l.2).map(|l| (l.0.as_str(), l.1)).collect();
    let mut q = c.prepare("SELECT v FROM face WHERE key=?1 AND n=?2").map_err(s)?;
    // Somme des visages de chaque séance : leur produit donne la moyenne des ressemblances deux à deux.
    let mut sums: Vec<(Vec<f32>, f32)> = Vec::new();
    for x in &m.seances {
        let (mut sum, mut n) = (Vec::new(), 0.0);
        for i in &x.items {
            let Some((k, i)) = i[2..].rsplit_once('#').and_then(|(k, i)| Some((k, i.parse::<i64>().ok()?))) else { continue };
            let Some(b) = q.query_row(params![k, i], |r| r.get::<_, Vec<u8>>(0)).optional().map_err(s)? else { continue };
            add(&mut sum, b.chunks_exact(2).map(|b| f16::from_le_bytes([b[0], b[1]]).to_f32()));
            n += 1.0;
        }
        sums.push((sum, n));
    }
    let mut whole: HashMap<usize, (Vec<f32>, f32)> = HashMap::new();
    for (x, (v, n)) in m.seances.iter().zip(&sums) {
        let e = whole.entry(x.who).or_default();
        add(&mut e.0, v.iter().copied());
        e.1 += n;
    }
    let near = |a: &(Vec<f32>, f32), b: &(Vec<f32>, f32)| (a.1 > 0.0 && b.1 > 0.0 && a.0.len() == b.0.len()).then(|| dot(&a.0, &b.0) / (a.1 * b.1));
    Ok(m.seances.iter().zip(&sums).map(|(x, me)| {
        let all = &whole[&x.who];
        let rest = (if me.0.is_empty() { all.0.clone() } else { all.0.iter().zip(&me.0).map(|(a, b)| a - b).collect() }, all.1 - me.1);
        let differ = |y: &Seance| apart.iter().any(|(a, b)| (x.items.contains(a) && y.items.contains(b)) || (x.items.contains(b) && y.items.contains(a)));
        let maybe = m.heads[x.who].name.is_none().then(|| {
            whole.iter().filter(|(w, _)| m.heads[**w].name.is_some() && !named(&m.heads[**w].id).is_some_and(|g| x.items.iter().any(|i| no.contains(&(i.as_str(), g)))) && !m.seances.iter().any(|y| y.who == **w && differ(y)))
                .filter_map(|(w, v)| Some((near(me, v)?, *w))).filter(|l| l.0 >= MAYBE_FACE).max_by(|a, b| a.0.total_cmp(&b.0)).map(|l| l.1)
        }).flatten();
        Like { same: near(me, &rest), told: x.items.iter().any(|i| told.contains(i.as_str())), maybe }
    }).collect())
}
fn add(sum: &mut Vec<f32>, v: impl ExactSizeIterator<Item = f32>) {
    if sum.is_empty() {
        sum.resize(v.len(), 0.0);
    }
    sum.iter_mut().zip(v).for_each(|(a, b)| *a += b);
}
pub(crate) fn faces_of(dir: &Path, ids: &HashSet<&str>) -> R<HashMap<String, String>> {
    let (a, c) = (all(dir)?, db(dir)?);
    let mut q = c.prepare(PORTRAIT).map_err(s)?;
    let mut out = HashMap::new();
    for w in a.who.iter().filter(|w| ids.contains(w.id.as_str())) {
        if let Some(f) = portrait(&mut q, w)? {
            out.insert(w.id.clone(), f);
        }
    }
    Ok(out)
}

/// Des dossiers ont changé de place (ancien chemin, nouveau chemin) : les visages suivent, sans nouvelle analyse.
pub(crate) fn moved(dir: &Path, vs: &[search::Vol], moves: &[(String, String)]) -> R<()> {
    if moves.is_empty() || !dir.join("personnes.db").exists() {
        return Ok(());
    }
    let mut c = db(dir)?;
    let t = c.transaction().map_err(s)?;
    for (from, to) in moves {
        let ((vol, _, a), (v2, disk, b)) = (search::place(vs, Path::new(from)), search::place(vs, Path::new(to)));
        // « a0 » est juste après « a/… » dans l'ordre des noms : l'index sert, même avec 200 000 photos.
        t.execute("UPDATE OR REPLACE photo SET vol=?1, disk=?2, rel=?3 || substr(rel, ?4) WHERE vol=?5 AND rel>?6 AND rel<?7",
            params![v2, disk, b, a.chars().count() as i64 + 1, vol, format!("{a}/"), format!("{a}0")]).map_err(s)?;
    }
    t.commit().map_err(s)?;
    changed();
    Ok(())
}
pub(crate) fn follow(app: &AppHandle, moves: &[(String, String)]) {
    // Un échec ne perd rien : « Chercher sur mes disques » retrouve les photos à leur nouvelle place.
    let _ = home(app).and_then(|d| moved(&d, &search::vols(), moves));
}

// ---------- commandes ----------

pub(crate) fn home(app: &AppHandle) -> R<PathBuf> {
    Ok(app.path().app_data_dir().map_err(s)?.join("reconnaissance"))
}
static STOP: AtomicBool = AtomicBool::new(false);
/// L'analyse du dossier ouvert ; celle d'un disque entier lui laisse la place.
static ONE: Mutex<()> = Mutex::new(());

/// Analyse un dossier ; un seul à la fois, l'interface suit « people-progress ».
pub fn analyze(app: &AppHandle, paths: Vec<String>) -> R<People> {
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
    index(&dir, &search::vols(), &seen)?;
    let mut out = sort(&dir, &seen, paths.len() - seen.len())?;
    // Le même visage, vu sur tous les disques, a pu recevoir une proposition de nom.
    let a = all(&dir)?;
    let hints: HashMap<&str, &String> = a.who.iter().filter_map(|w| Some((w.hint.as_ref()?, w))).flat_map(|(h, w)| w.items.iter().map(move |i| (i.as_str(), h))).collect();
    for c in out.persons.iter_mut().filter(|c| c.name.is_none()) {
        c.hint = items_of(&c.id).iter().find_map(|i| hints.get(i.as_str())).map(|h| h.to_string());
    }
    Ok(out)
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
/// Le tour de la dernière demande : une nouvelle, ou « Arrêter », met fin à la précédente.
static SPLIT: AtomicU64 = AtomicU64::new(0);
/// Qui est sur la carte, fichier par fichier (suivi : « split-progress »). Ce qui est lu reste en mémoire.
#[tauri::command]
pub async fn people_split(app: AppHandle, files: Vec<OnCard>) -> R<Split> {
    let turn = SPLIT.fetch_add(1, Ordering::SeqCst) + 1;
    work(move || {
        let stop = || SPLIT.load(Ordering::SeqCst) != turn;
        let step = (files.len() / 200).max(1);
        let progress = |d: usize, n: usize| {
            if (d.is_multiple_of(step) || d == n) && !stop() {
                let _ = app.emit("split-progress", (d, n));
            }
        };
        split(&home(&app)?, &files, &stop, &progress)
    }).await
}
#[tauri::command]
pub fn people_split_stop() {
    SPLIT.fetch_add(1, Ordering::SeqCst);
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
    if id.is_none() {
        SCAN_STOP.store(true, Ordering::SeqCst);
    }
    work(move || forget(&home(&app)?, id.as_deref())).await
}
/// Tous les visages connus, tous disques réunis.
#[tauri::command]
pub async fn people_all(app: AppHandle) -> R<Everyone> {
    work(move || everyone(&home(&app)?, &search::vols())).await
}
/// Les dossiers où cette personne apparaît.
#[tauri::command]
pub async fn people_where(app: AppHandle, id: String) -> R<Where> {
    work(move || whereabouts(&home(&app)?, &search::vols(), &id)).await
}
/// Toutes ses photos, d'où qu'elles viennent.
#[tauri::command]
pub async fn people_photos(app: AppHandle, id: String) -> R<Vec<scan::Entry>> {
    work(move || photos(&home(&app)?, &search::vols(), &id)).await
}
/// Regarde des disques ou des dossiers entiers (suivi : « copy-progress »). On peut arrêter et reprendre.
#[tauri::command]
pub async fn people_scan(app: AppHandle, roots: Vec<String>, job: String) -> R<Scanned> {
    static BUSY: AtomicBool = AtomicBool::new(false);
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("Une analyse des disques est déjà en cours. Attendez la fin ou arrêtez-la.".into());
    }
    SCAN_STOP.store(false, Ordering::SeqCst);
    let r = work(move || {
        let progress = |done: usize, total: usize, name: &str| { let _ = app.emit("copy-progress", files::Progress { done, total, name: name.into(), job: job.clone() }); };
        scan_all(&home(&app)?, &search::vols(), &roots, &|| SCAN_STOP.load(Ordering::SeqCst), &progress)
    }).await;
    BUSY.store(false, Ordering::SeqCst);
    r
}
#[tauri::command]
pub fn people_scan_stop() {
    SCAN_STOP.store(true, Ordering::SeqCst);
}

/// Photos inventées (le fichier doit exister) et les visages qu'on y voit : utile aussi aux essais de reunir.rs.
#[cfg(test)]
pub(crate) fn pretend(dir: &Path, vs: &[search::Vol], photos: &[(PathBuf, Vec<Vec<f32>>)]) {
    let seen: Vec<(String, String, Seen)> = photos.iter().map(|(p, who)| {
        let faces = who.iter().map(|v| { let mut v = v.clone(); unit(&mut v); Face { b: [0.1, 0.1, 0.2, 0.2], score: 0.9, v, pic: vec![1, 2, 3] } }).collect();
        (p.to_string_lossy().into_owned(), key(p).unwrap(), Seen { faces, place: vec![0.0; 4] })
    }).collect();
    let c = db(dir).unwrap();
    for (_, k, x) in &seen {
        c.execute("INSERT OR REPLACE INTO seen(key,v,data) VALUES(?1,?2,?3)", params![k, VERSION, pack(x)]).unwrap();
    }
    index(dir, vs, &seen).unwrap();
}
/// « Ce n'est pas elle » sur ce visage de cette photo.
#[cfg(test)]
pub(crate) fn refuse(dir: &Path, photo: &Path, id: &str) {
    tie(&db(dir).unwrap(), &face_id(&key(photo).unwrap(), 0), named(id).unwrap(), false).unwrap();
    changed();
}
#[cfg(test)]
pub(crate) fn call(dir: &Path, id: &str, n: &str) -> String {
    // Un autre essai, avec sa propre base, peut prendre la mémoire commune entre les deux lignes.
    (0..50).find_map(|_| { all(dir).unwrap(); name(dir, "p", &[id.to_string()], Some(n)).ok() }).unwrap()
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

    fn take(at: i64, who: &[&str]) -> Take {
        Take { at: Some(at), video: false, who: who.iter().map(|x| x.to_string()).collect() }
    }
    #[test]
    fn every_shot_goes_to_someone_or_is_checked() {
        let film = |at, who: &[&str]| Take { video: true, ..take(at, who) };
        let l = [
            take(0, &["a"]), take(60, &[]), take(120, &["a"]), take(150, &["a", "b"]), take(180, &["a"]),
            film(400, &[]), take(600, &["a"]),
            // Entre deux personnes : ni l'une ni l'autre, sauf si la vidéo montre laquelle.
            take(700, &[]), film(710, &[]), film(720, &["b"]), film(730, &["z"]),
            take(800, &["b"]), take(810, &["a", "c"]), take(820, &["b"]),
            // De dos longtemps après, inconnu vu une seule fois, sans heure.
            take(5000, &[]), take(9000, &["b"]), take(9010, &["once"]), take(9020, &["b"]), Take { at: None, video: false, who: vec![] },
        ];
        let got = share(&l, &HashSet::new());
        let say = |x: &Option<String>| x.clone().unwrap_or("?".into());
        assert_eq!(got.iter().map(say).collect::<Vec<_>>().join(" "), "a a a a a a a ? ? b ? b ? b ? b ? b ?");
        // Un visage connu compte même vu une seule fois.
        assert_eq!(share(&l, &HashSet::from(["once".to_string()]))[16].as_deref(), Some("once"));
    }
    /// Un damier : net, ou adouci comme un visage hors de la zone de mise au point.
    fn portrait(blur: f32, size: f32) -> Face {
        let img = image::GrayImage::from_fn(112, 112, |x, y| image::Luma([if (x / 7 + y / 7) % 2 == 0 { 60 } else { 190 }]));
        let img = if blur > 0.0 { image::imageops::blur(&img, blur) } else { img };
        let mut pic = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut pic, 82).encode_image(&img).unwrap();
        Face { b: [0.1, 0.1, size, size], score: 0.9, v: near(1, 0, 128), pic }
    }
    #[test]
    fn the_face_in_focus_wins_over_the_biggest() {
        let who = |l: &[Face]| in_focus(l.iter().enumerate().map(|(i, f)| (i.to_string(), sharp(f))).collect());
        assert_eq!(who(&[portrait(3.0, 0.30), portrait(0.0, 0.12)]), ["1"], "grand et flou, petit et net");
        assert_eq!(who(&[portrait(0.0, 0.30), portrait(0.0, 0.10)]), ["0"], "nets tous les deux : le plus grand");
        assert_eq!(who(&[portrait(0.0, 0.20), portrait(0.0, 0.19)]).len(), 2, "côte à côte : on ne choisit pas");
    }
    /// Une carte inventée (vrais fichiers vides, visages inventés), du tri à la somme des groupes.
    #[test]
    fn a_card_is_split_without_losing_a_file() {
        let d = tmp("carte");
        let mut files: Vec<OnCard> = Vec::new();
        let mut put = |n: &str, at: i64, who: &[usize]| {
            let p = d.join(n);
            fs::write(&p, n).unwrap();
            let x = Seen { faces: who.iter().map(|k| Face { v: near(*k, files.len(), 128), ..portrait(0.0, 0.2) }).collect(), place: near(5, files.len(), 128) };
            db(&d).unwrap().execute("INSERT OR REPLACE INTO seen(key,v,data) VALUES(?1,?2,?3)", params![key(&p).unwrap(), VERSION, pack(&x)]).unwrap();
            files.push((p.to_string_lossy().into_owned(), Some(at)));
        };
        for i in 0..4 {
            put(&format!("A_{i}.NEF"), i * 30, &[1]);
            put(&format!("A_{i}.JPG"), i * 30, &[1]);
            put(&format!("B_{i}.NEF"), 1000 + i * 30, &[2]);
        }
        put("A_9.NEF", 45, &[]);
        put("DUO.NEF", 500, &[1, 2]);
        put("V_1.MOV", 50, &[1]);
        put("V_2.MOV", 600, &[2]);
        put("V_3.MOV", 610, &[7]);
        let r = split(&d, &files, &|| false, &|_, _| {}).unwrap();
        assert_eq!(r.persons.iter().map(|c| c.count).collect::<Vec<_>>(), [10, 5], "{:?}", r.of);
        let loose: Vec<&str> = files.iter().filter(|f| !r.of.contains_key(&f.0)).map(|f| f.0.rsplit(['/', '\\']).next().unwrap()).collect();
        assert_eq!(loose, ["DUO.NEF", "V_3.MOV"]);
        assert_eq!(r.persons.iter().map(|c| c.count).sum::<usize>() + loose.len(), files.len());
        // Nommée ici, elle garde ce nom à la carte suivante.
        let id = name(&d, "p", &[r.persons[0].id.clone()], Some("Awa")).unwrap();
        let r = split(&d, &files, &|| false, &|_, _| {}).unwrap();
        assert_eq!((r.persons[0].id.clone(), r.persons[0].name.as_deref()), (id, Some("Awa")));
        assert_eq!(split(&d, &files, &|| true, &|_, _| {}).unwrap_err(), "Analyse arrêtée.");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Le visage le plus vu d'un dossier reçoit son nom en proposition ; rien n'est gardé sans un oui.
    #[test]
    fn the_folder_names_its_main_face() {
        let d = tmp("devine");
        let vs = [search::Vol { id: "un".into(), disk: "UN".into(), root: "/x".into(), card: false }];
        let mut l = Vec::new();
        let mut put = |rel: &str, n: usize, who: &[usize]| {
            for _ in 0..n {
                let i = l.len();
                let x = Seen { faces: who.iter().map(|k| Face { b: [0.1, 0.1, 0.2, 0.2], score: 0.9, v: near(*k, i, 128), pic: vec![1] }).collect(), place: near(5, i, 128) };
                l.push((format!("/x/{rel}/I{i}.NEF"), format!("k{i}"), x));
            }
        };
        put("CLIENTS/Awa - 12 décembre", 6, &[1]);
        put("CLIENTS/Awa - 12 décembre/02_SELECTION", 3, &[1, 2]);
        put("CLIENTS/Fatou", 4, &[3]);
        put("CLIENTS/Fatou", 4, &[4]);
        put("MARIAGES/Mariage Yao & Ama", 9, &[6]);
        put("PERSO/Mireille", 5, &[7]);
        index(&d, &vs, &l).unwrap();
        let hints = || { let a = all(&d).unwrap(); let mut h: Vec<(usize, Option<String>)> = a.who.iter().map(|w| (w.shots.len(), w.hint.clone())).collect(); h.sort(); h };
        let some = |n: &str| Some(n.to_string());
        // Fatou : deux visages autant vus. Le mariage : deux noms. Personne n'est nommé d'office.
        assert_eq!(hints(), [(3, None), (4, None), (4, None), (5, some("Mireille")), (9, None), (9, some("Awa"))]);
        assert!(known(&d).unwrap().is_empty());
        // Nommée : plus rien à proposer, ni à un autre visage de sa séance.
        let awa = all(&d).unwrap().who.iter().find(|w| w.hint.as_deref() == Some("Awa")).unwrap().id.clone();
        name(&d, "p", &[awa], Some("Awa")).unwrap();
        assert_eq!(hints().iter().filter(|h| h.1.is_some()).count(), 1);
        let _ = fs::remove_dir_all(&d);
    }

    /// Vrais fichiers (vides) sur deux « disques », visages inventés : personne n'a besoin des modèles.
    #[test]
    fn a_person_is_found_on_every_disk() {
        let d = tmp("partout");
        let (one, two) = (d.join("un"), d.join("deux"));
        let vs = |l: &[(&str, &Path)]| l.iter().map(|(n, p)| search::Vol { id: n.to_string(), disk: n.to_uppercase(), root: p.to_path_buf(), card: false }).collect::<Vec<_>>();
        let both = vs(&[("un", &one), ("deux", &two)]);
        let put = |p: PathBuf, who: &[usize]| {
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(&p, p.to_string_lossy().as_bytes()).unwrap();
            let i = p.to_string_lossy().len();
            let x = Seen { faces: who.iter().map(|k| Face { b: [0.1, 0.1, 0.2, 0.2], score: 0.9, v: near(*k, i, 128), pic: vec![1, 2, 3] }).collect(), place: near(5, i, 128) };
            db(&d).unwrap().execute("INSERT OR REPLACE INTO seen(key,v,data) VALUES(?1,?2,?3)", params![key(&p).unwrap(), VERSION, pack(&x)]).unwrap();
        };
        for i in 0..4 {
            put(one.join(format!("PHOTOS/Mariage/M_{i}.JPG")), &[1, 2]);
            put(one.join(format!("PHOTOS/Mariage/M_{i}.NEF")), &[1, 2]);
            put(two.join(format!("2025/Plage/P_{i}.NEF")), &[1]);
        }
        put(two.join("2025/Studio/S_1.JPG"), &[3]);
        put(one.join("PHOTOS/Mariage/CaptureOne/Cache/c.jpg"), &[1]);
        let roots = [&one, &two].map(|p| p.to_string_lossy().into_owned());
        let go = || scan_all(&d, &both, &roots, &|| false, &|_, _, _| {}).unwrap();
        // Arrêtée : rien de perdu, la suite reprend ; ensuite, seulement les nouveautés.
        assert!(scan_all(&d, &both, &roots, &|| true, &|_, _, _| {}).unwrap().stopped);
        let r = go();
        assert_eq!((r.photos, r.new, r.stopped, r.error), (9, 9, false, None));
        assert_eq!(go().new, 0);

        // Avant tout nom : deux visages souvent vus ; la première personne est sur les deux disques.
        let all = everyone(&d, &both).unwrap();
        assert_eq!(all.persons.iter().map(|c| c.count).collect::<Vec<_>>(), [8, 4]);
        assert!(all.persons[0].face.as_ref().unwrap().starts_with("data:"));
        let at = |id: &str, v: &[search::Vol]| whereabouts(&d, v, id).unwrap();
        let rels = |w: &Where| { let mut l: Vec<_> = w.folders.iter().map(|f| (f.disk.clone(), f.rel.clone(), f.count, !f.path.is_empty())).collect(); l.sort(); l };
        let id = name(&d, "p", &[all.persons[0].id.clone()], Some("Awa")).unwrap();
        let both_folders = vec![("DEUX".to_string(), "2025/Plage".to_string(), 4, true), ("UN".into(), "PHOTOS/Mariage".into(), 4, true)];
        assert_eq!(rels(&at(&id, &both)), both_folders);
        // Renommée : le nouveau nom vaut partout, aussitôt.
        name(&d, "p", &[id.clone()], Some("Awa K.")).unwrap();
        assert_eq!(at(&id, &both).name.as_deref(), Some("Awa K."));
        assert_eq!(everyone(&d, &both).unwrap().persons[0].name.as_deref(), Some("Awa K."));
        // RAW et JPEG sont tous les deux montrés.
        assert_eq!(photos(&d, &both, &id).unwrap().len(), 12);

        assert!(name(&d, "p", &["c-disparu".into()], Some("Personne")).is_err());
        assert_eq!(known(&d).unwrap(), ["Awa K."]);

        // Disque débranché : le dossier reste indiqué, sans chemin, après les autres.
        let w = at(&id, &vs(&[("un", &one)]));
        assert_eq!(w.folders.iter().map(|f| f.path.is_empty()).collect::<Vec<_>>(), [false, true]);
        // Dossier déplacé : plus compté à l'ancienne place, retrouvé par l'analyse sans relire les photos.
        fs::rename(two.join("2025/Plage"), two.join("2025/Assinie")).unwrap();
        let w = at(&id, &both);
        assert_eq!((w.folders.len(), w.moved), (1, 4));
        go();
        let w = at(&id, &both);
        assert_eq!((w.folders.len(), w.moved, w.photos), (2, 0, 8));
        assert!(rels(&w)[0].1.ends_with("Assinie"));

        // Une carte mémoire n'est pas retenue ; « Tout oublier » efface aussi les places.
        let p = one.join("PHOTOS/Mariage/M_0.JPG");
        forget(&d, None).unwrap();
        assert_eq!(everyone(&d, &both).unwrap().photos, 0);
        let card = [search::Vol { id: "c".into(), disk: "C".into(), root: one.clone(), card: true }];
        index(&d, &card, &[(p.to_string_lossy().into_owned(), key(&p).unwrap(), Seen::default())]).unwrap();
        assert_eq!(everyone(&d, &both).unwrap().photos, 0);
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

    /// Durée et répartition d'une carte entière : S8_PHOTOS=dossier S8_MODELES=dossier (sa mémoire y est écrite).
    #[test]
    #[ignore]
    fn real_card() {
        let (Ok(p), Ok(m)) = (std::env::var("S8_PHOTOS"), std::env::var("S8_MODELES")) else { return };
        let mut l: Vec<OnCard> = std::fs::read_dir(p).unwrap().flatten().map(|e| e.path().to_string_lossy().into_owned()).filter(|p| kind(p).is_some()).map(|p| { let t = exifinfo::shot(Path::new(&p)).taken.as_deref().and_then(seconds); (p, t) }).collect();
        l.sort();
        for turn in ["première lecture", "déjà lues"] {
            let t = std::time::Instant::now();
            let r = split(Path::new(&m), &l, &|| false, &|_, _| {}).unwrap();
            println!("{turn} : {:?} pour {} fichiers ; {:?} ; à vérifier {:?}", t.elapsed(), l.len(), r.persons.iter().map(|c| c.count).collect::<Vec<_>>(), l.iter().filter(|f| !r.of.contains_key(&f.0)).map(|f| f.0.rsplit('/').next().unwrap()).collect::<Vec<_>>());
            // S8_COUPE : numéro du premier fichier de la deuxième personne ; ceux rangés du mauvais côté.
            if let Some(k) = std::env::var("S8_COUPE").ok().and_then(|k| k.parse::<usize>().ok()) {
                let who = |i: usize| r.of.get(&l[i].0);
                println!("mal rangés : {:?}", (0..l.len()).filter(|i| who(*i).is_some_and(|w| Some(w) != who(if *i < k { 0 } else { k }))).collect::<Vec<_>>());
            }
        }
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

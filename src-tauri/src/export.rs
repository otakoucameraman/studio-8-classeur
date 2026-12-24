//! Export JPEG pour le client : taille, qualité, filigrane (texte ou logo PNG).

use crate::files::{apply_pattern, Progress};
use crate::render;
use ab_glyph::{point, Font, FontRef, PxScale, ScaleFont};
use image::codecs::jpeg::JpegEncoder;
use image::{imageops, DynamicImage, RgbImage, RgbaImage};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

static FONT: &[u8] = include_bytes!("../assets/DejaVuSans-Bold.ttf");

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Watermark {
    #[serde(default)]
    pub text: String,
    /// Logo PNG (avec transparence) : prioritaire sur le texte s'il est fourni.
    pub logo: Option<String>,
    /// center | bottom-right | bottom-left | tile
    pub position: String,
    /// 0.0 – 1.0
    pub opacity: f32,
    /// Largeur du filigrane en fraction de la largeur de la photo (0.05 – 0.9).
    pub scale: f32,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExportReq {
    pub files: Vec<String>,
    pub dest: String,
    /// Grand côté maximal en pixels (None = taille d'origine).
    pub max_edge: Option<u32>,
    /// Qualité JPEG 1 – 100.
    pub quality: u8,
    pub watermark: Option<Watermark>,
    pub rename: Option<String>,
    #[serde(default)]
    pub project: String,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportReport {
    pub exported: usize,
    pub failed: Vec<(String, String)>,
    pub dest: String,
}

fn text_mask(text: &str, size: f32) -> (u32, u32, Vec<f32>) {
    let font = FontRef::try_from_slice(FONT).expect("police intégrée");
    let sf = font.as_scaled(PxScale::from(size));
    let mut x = 0.0;
    let mut glyphs = Vec::new();
    let mut prev = None;
    for c in text.chars() {
        let id = font.glyph_id(c);
        if let Some(p) = prev {
            x += sf.kern(p, id);
        }
        glyphs.push(id.with_scale_and_position(size, point(x, sf.ascent())));
        x += sf.h_advance(id);
        prev = Some(id);
    }
    let w = x.ceil().max(1.0) as u32 + 2;
    let h = (sf.ascent() - sf.descent()).ceil().max(1.0) as u32 + 2;
    let mut m = vec![0f32; (w * h) as usize];
    for g in glyphs {
        if let Some(o) = font.outline_glyph(g) {
            let b = o.px_bounds();
            o.draw(|gx, gy, c| {
                let px = b.min.x as i32 + gx as i32;
                let py = b.min.y as i32 + gy as i32;
                if px >= 0 && py >= 0 && (px as u32) < w && (py as u32) < h {
                    let i = (py as u32 * w + px as u32) as usize;
                    m[i] = m[i].max(c);
                }
            });
        }
    }
    (w, h, m)
}

/// Filigrane rendu une fois : masque RGBA à poser sur chaque photo.
fn stamp(wm: &Watermark, img_w: u32) -> Option<RgbaImage> {
    let target = (img_w as f32 * wm.scale.clamp(0.03, 0.95)).max(16.0) as u32;
    if let Some(logo) = wm.logo.as_ref().filter(|l| !l.is_empty()) {
        let l = image::open(logo).ok()?.to_rgba8();
        let h = (l.height() as f32 * target as f32 / l.width().max(1) as f32).max(1.0) as u32;
        return Some(imageops::resize(&l, target, h, imageops::FilterType::Triangle));
    }
    if wm.text.trim().is_empty() {
        return None;
    }
    let (w100, _, _) = text_mask(&wm.text, 100.0);
    let size = 100.0 * target as f32 / w100 as f32;
    let (w, h, m) = text_mask(&wm.text, size);
    let shadow = (size / 18.0).max(1.0) as u32;
    let mut out = RgbaImage::new(w + shadow, h + shadow);
    // Ombre légère pour rester lisible sur les zones claires.
    for y in 0..h {
        for x in 0..w {
            let a = m[(y * w + x) as usize];
            if a > 0.0 {
                let p = out.get_pixel_mut(x + shadow, y + shadow);
                p.0 = [0, 0, 0, (a * 110.0) as u8];
            }
        }
    }
    for y in 0..h {
        for x in 0..w {
            let a = m[(y * w + x) as usize];
            if a > 0.0 {
                let p = out.get_pixel_mut(x, y);
                let below = p.0[3] as f32 / 255.0;
                let alpha = a + below * (1.0 - a);
                let v = (255.0 * a / alpha.max(0.001)) as u8;
                p.0 = [v, v, v, (alpha * 255.0) as u8];
            }
        }
    }
    Some(out)
}

fn blend(img: &mut RgbImage, st: &RgbaImage, ox: i64, oy: i64, opacity: f32) {
    let (iw, ih) = (img.width() as i64, img.height() as i64);
    for y in 0..st.height() as i64 {
        let ty = oy + y;
        if ty < 0 || ty >= ih {
            continue;
        }
        for x in 0..st.width() as i64 {
            let tx = ox + x;
            if tx < 0 || tx >= iw {
                continue;
            }
            let s = st.get_pixel(x as u32, y as u32).0;
            let a = s[3] as f32 / 255.0 * opacity;
            if a <= 0.0 {
                continue;
            }
            let d = img.get_pixel_mut(tx as u32, ty as u32);
            for c in 0..3 {
                d.0[c] = (s[c] as f32 * a + d.0[c] as f32 * (1.0 - a)) as u8;
            }
        }
    }
}

/// Le filigrane (et le logo) ne se prépare qu'une fois par largeur de photo, pas à chaque photo.
fn cached_stamp(wm: &Watermark, img_w: u32) -> Option<std::sync::Arc<RgbaImage>> {
    use std::collections::HashMap;
    use std::sync::{Arc, OnceLock};
    static CACHE: OnceLock<Mutex<HashMap<String, Option<Arc<RgbaImage>>>>> = OnceLock::new();
    // Le logo remplacé sur le disque (même nom) est relu : sa date et sa taille font partie de la clé.
    let stamp_of = |l: &String| fs::metadata(l).ok().map(|m| (m.len(), m.modified().ok()));
    let key = format!("{}|{:?}|{:?}|{}|{img_w}", wm.text, wm.logo, wm.logo.as_ref().map(stamp_of), wm.scale);
    let cache = CACHE.get_or_init(Default::default);
    if let Some(v) = cache.lock().unwrap().get(&key) {
        return v.clone();
    }
    let v = stamp(wm, img_w).map(Arc::new);
    if v.is_none() && wm.logo.as_ref().is_some_and(|l| !l.is_empty()) {
        return None; // logo momentanément illisible : on réessaiera à la photo suivante
    }
    let mut c = cache.lock().unwrap();
    if c.len() > 32 {
        c.clear();
    }
    c.insert(key, v.clone());
    v
}

/// Gauche, haut, droite, bas, en pixels.
type Zone = [i64; 4];

/// Visages à ne pas couvrir.
fn faces(img: &RgbImage) -> Vec<Zone> {
    let (w, h) = (img.width() as f32, img.height() as f32);
    crate::people::face_boxes(img)
        .unwrap_or_default()
        .iter()
        .map(|[x, y, bw, bh]| [x * w, y * h, (x + bw) * w, (y + bh) * h].map(|v| v as i64))
        .collect()
}

fn covers(x: i64, y: i64, st: &RgbaImage, z: &Zone) -> bool {
    x < z[2] && x + st.width() as i64 > z[0] && y < z[3] && y + st.height() as i64 > z[1]
}

/// Pose le filigrane sans jamais couvrir un visage.
pub fn apply_watermark(img: &mut RgbImage, wm: &Watermark, faces: &[Zone]) {
    let op = wm.opacity.clamp(0.02, 1.0);
    // Portrait très serré : plus de place autour du visage, le filigrane rapetisse.
    for k in [1.0, 0.75, 0.55, 0.4, 0.3, 0.2] {
        let Some(st) = cached_stamp(&Watermark { scale: wm.scale * k, ..wm.clone() }, img.width()) else { return };
        let at = places(img, &st, &wm.position, faces);
        if !at.is_empty() {
            return at.into_iter().for_each(|(x, y)| blend(img, &st, x, y, op));
        }
    }
    // Le visage remplit la photo : petit, tout en bas.
    if let Some(st) = cached_stamp(&Watermark { scale: wm.scale * 0.2, ..wm.clone() }, img.width()) {
        let (x, y) = ((img.width() as i64 - st.width() as i64) / 2, img.height() as i64 - st.height() as i64);
        blend(img, &st, x, y, op);
    }
}

/// Où poser le filigrane ; vide s'il n'y a pas la place.
fn places(img: &RgbImage, st: &RgbaImage, position: &str, faces: &[Zone]) -> Vec<(i64, i64)> {
    let (iw, ih) = (img.width() as i64, img.height() as i64);
    let (sw, sh) = (st.width() as i64, st.height() as i64);
    let margin = (iw.min(ih) as f32 * 0.03) as i64;
    let free = |x: i64, y: i64| !faces.iter().any(|z| covers(x, y, st, z));
    if position == "tile" {
        let (gx, gy) = (sw + sw / 2, sh * 3);
        let mut out = Vec::new();
        for (row, y) in (-sh / 2..ih).step_by(gy.max(1) as usize).enumerate() {
            let shift = if row % 2 == 0 { 0 } else { gx / 2 };
            let (mut put, moved): (Vec<i64>, Vec<i64>) = (-shift..iw).step_by(gx.max(1) as usize).partition(|x| free(*x, y));
            // Ceux qui tombaient sur un visage se rangent juste à côté, s'il reste de la place.
            for x in moved {
                let beside = faces.iter().filter(|z| covers(x, y, st, z)).flat_map(|z| [z[0] - sw, z[2]]);
                let ok = beside.filter(|b| free(*b, y) && *b > -sw / 3 && *b < iw - sw * 2 / 3 && put.iter().all(|p| (p - b).abs() >= sw + sw / 6)).min_by_key(|b| (b - x).abs());
                put.extend(ok);
            }
            out.extend(put.into_iter().map(|x| (x, y)));
        }
        // Rien que des bouts coupés par le bord ne protège pas la photo.
        let whole = out.iter().any(|(x, y)| *x >= 0 && *y >= 0 && x + sw <= iw && y + sh <= ih);
        return if whole || faces.is_empty() { out } else { Vec::new() };
    }
    let want = match position {
        "bottom-right" => (iw - sw - margin, ih - sh - margin),
        "bottom-left" => (margin, ih - sh - margin),
        _ => ((iw - sw) / 2, (ih - sh) / 2),
    };
    if free(want.0, want.1) {
        return vec![want];
    }
    // La place libre la plus proche, en entier dans la photo.
    let steps = |want: i64, room: i64| (0..=40).map(move |i| i * room / 40).chain([want]).filter(move |v| (0..=room).contains(v));
    let (rx, ry) = (iw - sw, ih - sh);
    steps(want.1, ry).flat_map(|y| steps(want.0, rx).map(move |x| (x, y))).filter(|(x, y)| free(*x, *y)).min_by_key(|(x, y)| (x - want.0).pow(2) + (y - want.1).pow(2)).into_iter().collect()
}

pub fn unique(p: PathBuf) -> PathBuf {
    if !p.exists() {
        return p;
    }
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = p.extension().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "jpg".into());
    let dir = p.parent().map(Path::to_path_buf).unwrap_or_default();
    (1..10000)
        .map(|i| dir.join(format!("{stem}-{i}.{ext}")))
        .find(|c| !c.exists())
        .unwrap_or(p)
}

/// Prépare une photo en JPEG (taille, filigrane) : renvoie les octets et les dimensions.
pub fn render_jpeg(src: &Path, max_edge: Option<u32>, quality: u8, wm: Option<&Watermark>) -> Result<(Vec<u8>, u32, u32), String> {
    let img = sized(src, max_edge)?;
    let faces = if wm.is_some() { faces(&img) } else { Vec::new() };
    finish(src, img, quality, wm, &faces)
}

/// La même photo que `render_jpeg`, pour l'aperçu : elle reste en mémoire pendant qu'on règle le filigrane.
pub fn preview_jpeg(src: &Path, max_edge: u32, quality: u8, wm: Option<&Watermark>) -> Result<Vec<u8>, String> {
    static LAST: Mutex<Option<(String, RgbImage, Vec<Zone>)>> = Mutex::new(None);
    let key = render::key(src, &format!("apercu{max_edge}")).ok_or("photo introuvable")?;
    let kept = LAST.lock().unwrap().as_ref().filter(|l| l.0 == key).map(|(_, i, f)| (i.clone(), f.clone()));
    let (img, faces) = match kept {
        Some(x) => x,
        None => {
            let i = sized(src, Some(max_edge))?;
            let f = faces(&i);
            *LAST.lock().unwrap() = Some((key, i.clone(), f.clone()));
            (i, f)
        }
    };
    finish(src, img, quality, wm, &faces).map(|r| r.0)
}

fn sized(src: &Path, max_edge: Option<u32>) -> Result<RgbImage, String> {
    let img: DynamicImage = render::load(src, 0)?;
    Ok(match max_edge {
        Some(e) if img.width().max(img.height()) > e => fast_resize(img.into_rgb8(), e),
        _ => img.into_rgb8(),
    })
}

fn finish(src: &Path, mut rgb: RgbImage, quality: u8, wm: Option<&Watermark>, faces: &[Zone]) -> Result<(Vec<u8>, u32, u32), String> {
    if let Some(wm) = wm {
        apply_watermark(&mut rgb, wm, faces);
    }
    let mut buf = Vec::new();
    let mut e = JpegEncoder::new_with_quality(&mut buf, quality.clamp(1, 100));
    if let Some(p) = render::icc(src) {
        let _ = image::ImageEncoder::set_icc_profile(&mut e, p);
    }
    e.encode_image(&rgb).map_err(|e| e.to_string())?;
    Ok((buf, rgb.width(), rgb.height()))
}

/// Réduction Lanczos3 accélérée (instructions SIMD du processeur) : même netteté, bien plus rapide
/// que le redimensionnement de la bibliothèque image.
fn fast_resize(img: RgbImage, edge: u32) -> RgbImage {
    let (w, h) = img.dimensions();
    let k = edge as f32 / w.max(h) as f32;
    let (tw, th) = (((w as f32 * k).round() as u32).max(1), ((h as f32 * k).round() as u32).max(1));
    let mut dst = RgbImage::new(tw, th);
    let opts = fast_image_resize::ResizeOptions::new()
        .resize_alg(fast_image_resize::ResizeAlg::Convolution(fast_image_resize::FilterType::Lanczos3));
    match fast_image_resize::Resizer::new().resize(&img, &mut dst, &opts) {
        Ok(()) => dst,
        Err(_) => imageops::resize(&img, tw, th, imageops::FilterType::Lanczos3),
    }
}

fn export_one(req: &ExportReq, src: &Path, n: u32, out_lock: &Mutex<()>) -> Result<(), String> {
    let (buf, _, _) = render_jpeg(src, req.max_edge, req.quality, req.watermark.as_ref())?;
    let stem = match req.rename.as_deref().filter(|p| !p.trim().is_empty()) {
        Some(p) => apply_pattern(p, src, n, &req.project),
        None => src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
    };
    let target = {
        let _g = out_lock.lock().unwrap();
        let t = unique(Path::new(&req.dest).join(format!("{stem}.jpg")));
        fs::write(&t, &buf).map_err(|e| e.to_string())?;
        t
    };
    drop(target);
    Ok(())
}

pub fn export(app: Option<&AppHandle>, req: ExportReq) -> Result<ExportReport, String> {
    // Logo illisible (disque débranché…) : on refuse plutôt que d'exporter sans filigrane.
    if let Some(logo) = req.watermark.as_ref().and_then(|w| w.logo.as_ref()).filter(|l| !l.is_empty()) {
        image::open(logo).map_err(|e| format!("logo du filigrane illisible ({logo}) : {e}"))?;
    }
    fs::create_dir_all(&req.dest).map_err(|e| e.to_string())?;
    let total = req.files.len();
    let next = AtomicUsize::new(0);
    let done = AtomicUsize::new(0);
    let lock = Mutex::new(());
    let failed = Mutex::new(Vec::new());
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, 6);
    let job = crate::files::job();
    std::thread::scope(|sc| {
        for _ in 0..threads {
            sc.spawn(|| loop {
                crate::files::set_job(&job);
                let i = next.fetch_add(1, Ordering::SeqCst);
                if i >= total {
                    break;
                }
                let src = Path::new(&req.files[i]);
                let name = src.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
                if let Err(e) = export_one(&req, src, i as u32 + 1, &lock) {
                    failed.lock().unwrap().push((name.clone(), e));
                }
                let d = done.fetch_add(1, Ordering::SeqCst) + 1;
                if let Some(app) = app {
                    let _ = app.emit("copy-progress", Progress::new(d, total, name));
                }
            });
        }
    });
    let failed = failed.into_inner().unwrap();
    Ok(ExportReport { exported: total - failed.len(), failed, dest: req.dest })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watermark_and_export() {
        let dir = std::env::temp_dir().join("planche_export_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("photo.jpg");
        RgbImage::from_pixel(3000, 2000, image::Rgb([40, 90, 140])).save(&src).unwrap();
        let wm = Watermark { text: "© Studio".into(), logo: None, position: "tile".into(), opacity: 0.5, scale: 0.3 };
        let rep = export(
            None,
            ExportReq {
                files: vec![src.to_string_lossy().into_owned()],
                dest: dir.join("out").to_string_lossy().into_owned(),
                max_edge: Some(1600),
                quality: 60,
                watermark: Some(wm),
                rename: Some("Selection_{n}".into()),
                project: "Test".into(),
            },
        )
        .unwrap();
        assert_eq!(rep.exported, 1, "{:?}", rep.failed);
        let out = image::open(dir.join("out/Selection_001.jpg")).unwrap().to_rgb8();
        assert_eq!(out.width(), 1600);
        // Le filigrane a éclairci une partie de l'image.
        assert!(out.pixels().any(|p| p.0[0] > 120));
    }

    /// L'aperçu montre exactement le fichier que le client recevra, à chaque réglage.
    #[test]
    fn the_preview_is_the_file_sent() {
        let dir = std::env::temp_dir().join(format!("s8-apercu-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("photo.jpg");
        RgbImage::from_fn(900, 600, |x, y| image::Rgb([(x % 256) as u8, (y % 256) as u8, 90])).save(&src).unwrap();
        for (position, scale) in [("center", 0.45), ("tile", 0.2)] {
            let wm = Watermark { text: "© Studio".into(), logo: None, position: position.into(), opacity: 0.5, scale };
            assert_eq!(preview_jpeg(&src, 600, 62, Some(&wm)).unwrap(), render_jpeg(&src, Some(600), 62, Some(&wm)).unwrap().0);
        }
        assert_eq!(preview_jpeg(&src, 400, 62, None).unwrap(), render_jpeg(&src, Some(400), 62, None).unwrap().0);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Mosaïque ou filigrane seul : jamais sur un visage, et toujours au moins un filigrane sur la photo.
    #[test]
    fn the_watermark_never_covers_a_face() {
        let grey = RgbImage::from_pixel(800, 1200, image::Rgb([100; 3]));
        let one = vec![[250, 200, 550, 600]];
        let group = vec![[60, 300, 200, 480], [320, 280, 470, 470], [600, 310, 750, 490]];
        let close = vec![[60, 40, 740, 1100]];
        for faces in [&one, &group, &close] {
            for position in ["tile", "center", "bottom-right", "bottom-left"] {
                for scale in [0.1, 0.45, 0.9] {
                    let wm = Watermark { text: "© Sixtine Studio 8".into(), logo: None, position: position.into(), opacity: 1.0, scale };
                    let mut img = grey.clone();
                    apply_watermark(&mut img, &wm, faces);
                    let marked = img.enumerate_pixels().filter(|(_, _, p)| p.0 != [100; 3]).map(|(x, y, _)| (x as i64, y as i64)).collect::<Vec<_>>();
                    assert!(marked.len() > 100, "{position} {scale} : plus de filigrane");
                    assert!(!marked.iter().any(|(x, y)| faces.iter().any(|z| (z[0]..z[2]).contains(x) && (z[1]..z[3]).contains(y))), "{position} {scale} : visage couvert");
                }
            }
        }
    }

    /// Vraies photos : S8_PHOTOS=dossier S8_SORTIE=dossier cargo test … -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_photos_with_a_watermark() {
        let (Ok(from), Ok(to)) = (std::env::var("S8_PHOTOS"), std::env::var("S8_SORTIE")) else { return };
        for e in fs::read_dir(from).unwrap().flatten() {
            for position in ["tile", "center"] {
                let wm = Watermark { text: "© Sixtine Studio 8".into(), logo: None, position: position.into(), opacity: 0.6, scale: if position == "tile" { 0.25 } else { 0.45 } };
                let img = sized(&e.path(), Some(1600)).unwrap();
                let t = std::time::Instant::now();
                let f = faces(&img);
                let ms = t.elapsed().as_millis();
                fs::write(Path::new(&to).join(format!("{}-{position}.jpg", e.file_name().to_string_lossy())), finish(&e.path(), img, 80, Some(&wm), &f).unwrap().0).unwrap();
                println!("{} {position} {} visage(s) {ms} ms", e.file_name().to_string_lossy(), f.len());
            }
        }
    }

    /// TIFF en Adobe RGB (Capture One) : le JPEG garde son profil, sinon les couleurs sont ternes.
    #[test]
    fn the_color_profile_follows_the_photo() {
        use image::{ImageDecoder, ImageEncoder};
        let dir = std::env::temp_dir().join(format!("s8-icc-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let profile = |space: &[u8; 4]| { let mut p = include_bytes!("../assets/sRGB.icc").to_vec(); p[16..20].copy_from_slice(space); p };
        let out = |name: &str, icc: Option<Vec<u8>>| {
            let src = dir.join(name);
            let mut e = image::codecs::tiff::TiffEncoder::new(fs::File::create(&src).unwrap());
            if let Some(p) = icc { e.set_icc_profile(p).unwrap(); }
            e.write_image(RgbImage::from_pixel(400, 300, image::Rgb([200, 90, 60])).as_raw(), 400, 300, image::ExtendedColorType::Rgb8).unwrap();
            let (jpg, _, _) = render_jpeg(&src, Some(200), 90, None).unwrap();
            image::codecs::jpeg::JpegDecoder::new(std::io::Cursor::new(jpg)).unwrap().icc_profile().unwrap()
        };
        assert_eq!(out("adobe.tif", Some(profile(b"RGB "))), Some(profile(b"RGB ")));
        assert_eq!(out("sans.tif", None), None);
        assert_eq!(out("cmjn.tif", Some(profile(b"CMYK"))), None);
        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod bench {
    use super::*;
    use std::time::Instant;

    #[test]
    #[ignore]
    fn bench_export() {
        let dir = std::env::temp_dir().join("planche_export_bench");
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("big.jpg");
        if !src.exists() {
            let img = RgbImage::from_fn(6000, 4000, |x, y| image::Rgb([(x % 251) as u8, (y % 241) as u8, ((x * y) % 239) as u8]));
            img.save(&src).unwrap();
        }
        let wm = Watermark { text: "© Sixtine Studio 8".into(), logo: None, position: "tile".into(), opacity: 0.4, scale: 0.3 };
        let t = Instant::now();
        let img = render::load(&src, 0).unwrap();
        eprintln!("décodage {:?}", t.elapsed());
        let t = Instant::now();
        let small = DynamicImage::ImageRgb8(fast_resize(img.to_rgb8(), 2048));
        eprintln!("redimension Lanczos3 {:?}", t.elapsed());
        let mut rgb = small.to_rgb8();
        let t = Instant::now();
        apply_watermark(&mut rgb, &wm, &[]);
        eprintln!("filigrane {:?}", t.elapsed());
        let t = Instant::now();
        let _ = render_jpeg(&src, Some(2048), 85, Some(&wm)).unwrap();
        eprintln!("total {:?}", t.elapsed());
    }
}

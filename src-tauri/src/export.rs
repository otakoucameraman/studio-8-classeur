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

pub fn apply_watermark(img: &mut RgbImage, wm: &Watermark) {
    let Some(st) = cached_stamp(wm, img.width()) else { return };
    let (iw, ih) = (img.width() as i64, img.height() as i64);
    let (sw, sh) = (st.width() as i64, st.height() as i64);
    let margin = (iw.min(ih) as f32 * 0.03) as i64;
    let op = wm.opacity.clamp(0.02, 1.0);
    match wm.position.as_str() {
        "bottom-right" => blend(img, &st, iw - sw - margin, ih - sh - margin, op),
        "bottom-left" => blend(img, &st, margin, ih - sh - margin, op),
        "tile" => {
            let (gx, gy) = (sw + sw / 2, sh * 3);
            let mut row = 0;
            let mut y = -sh / 2;
            while y < ih {
                let shift = if row % 2 == 0 { 0 } else { gx / 2 };
                let mut x = -shift;
                while x < iw {
                    blend(img, &st, x, y, op);
                    x += gx;
                }
                y += gy;
                row += 1;
            }
        }
        _ => blend(img, &st, (iw - sw) / 2, (ih - sh) / 2, op),
    }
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
    finish(src, sized(src, max_edge)?, quality, wm)
}

/// La même photo que `render_jpeg`, pour l'aperçu : elle reste en mémoire pendant qu'on règle le filigrane.
pub fn preview_jpeg(src: &Path, max_edge: u32, quality: u8, wm: Option<&Watermark>) -> Result<Vec<u8>, String> {
    static LAST: Mutex<Option<(String, RgbImage)>> = Mutex::new(None);
    let key = render::key(src, &format!("apercu{max_edge}")).ok_or("photo introuvable")?;
    let kept = LAST.lock().unwrap().as_ref().filter(|(k, _)| *k == key).map(|(_, i)| i.clone());
    let img = match kept {
        Some(i) => i,
        None => {
            let i = sized(src, Some(max_edge))?;
            *LAST.lock().unwrap() = Some((key, i.clone()));
            i
        }
    };
    finish(src, img, quality, wm).map(|r| r.0)
}

fn sized(src: &Path, max_edge: Option<u32>) -> Result<RgbImage, String> {
    let img: DynamicImage = render::load(src, 0)?;
    Ok(match max_edge {
        Some(e) if img.width().max(img.height()) > e => fast_resize(img.into_rgb8(), e),
        _ => img.into_rgb8(),
    })
}

fn finish(src: &Path, mut rgb: RgbImage, quality: u8, wm: Option<&Watermark>) -> Result<(Vec<u8>, u32, u32), String> {
    if let Some(wm) = wm {
        apply_watermark(&mut rgb, wm);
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
        apply_watermark(&mut rgb, &wm);
        eprintln!("filigrane {:?}", t.elapsed());
        let t = Instant::now();
        let _ = render_jpeg(&src, Some(2048), 85, Some(&wm)).unwrap();
        eprintln!("total {:?}", t.elapsed());
    }
}

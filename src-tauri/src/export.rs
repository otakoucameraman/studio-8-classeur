//! Export JPEG pour le client : taille, qualité, filigrane (texte ou logo PNG).

use crate::files::{apply_pattern, Progress};
use crate::render;
use ab_glyph::{point, Font, FontArc, FontRef, PxScale, ScaleFont};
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
    /// Nom PostScript d'une police installée (`fonts`) ; absente de cet ordinateur : la police de l'application.
    #[serde(default)]
    pub font: Option<String>,
    /// « #rrggbb » ; blanc sinon.
    #[serde(default)]
    pub color: Option<String>,
    /// center | tile | top | bottom | left | right | top-left | top-right | bottom-left | bottom-right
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

/// Polices installées sur cet ordinateur.
fn font_db() -> &'static fontdb::Database {
    static DB: std::sync::OnceLock<fontdb::Database> = std::sync::OnceLock::new();
    DB.get_or_init(|| {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        db
    })
}

#[derive(Serialize, Debug, PartialEq)]
pub struct FontInfo {
    pub id: String,
    pub family: String,
    pub style: String,
}

/// Les polices qui savent écrire un nom, par famille puis de la plus fine à la plus grasse.
pub fn fonts() -> Vec<FontInfo> {
    let db = font_db();
    let mut l: Vec<(String, u16, bool, FontInfo)> = db
        .faces()
        .filter(|f| !f.post_script_name.is_empty() && !f.post_script_name.starts_with('.'))
        .filter(|f| {
            let has = |d: &[u8], i: u32| FontRef::try_from_slice_and_index(d, i).is_ok_and(|x| "Aeé".chars().all(|c| x.glyph_id(c).0 != 0 && x.outline(x.glyph_id(c)).is_some()));
            db.with_face_data(f.id, has).unwrap_or(false)
        })
        .filter_map(|f| {
            let family = f.families.first()?.0.clone();
            let italic = f.style != fontdb::Style::Normal;
            // « Helvetica-LightOblique », « Futura-CondensedMedium » : le style est dit après le tiret.
            let said = f.post_script_name.split_once('-').map(|(_, s)| s.to_string()).unwrap_or_default();
            let mut style = String::new();
            for c in said.chars() {
                if c.is_uppercase() && style.chars().last().is_some_and(|p| p.is_lowercase()) {
                    style.push(' ');
                }
                style.push(c);
            }
            (!family.starts_with('.')).then(|| (family.to_lowercase(), f.weight.0, italic, FontInfo { id: f.post_script_name.clone(), family, style }))
        })
        .collect();
    l.sort_by(|a, b| (&a.0, a.1, a.2, &a.3.id).cmp(&(&b.0, b.1, b.2, &b.3.id)));
    l.dedup_by(|a, b| a.3.id == b.3.id);
    l.into_iter().map(|x| x.3).collect()
}

fn own_font() -> FontArc {
    FontArc::try_from_slice(FONT).expect("police intégrée")
}

fn font(id: Option<&str>) -> FontArc {
    use std::collections::HashMap;
    static OPEN: std::sync::OnceLock<Mutex<HashMap<String, FontArc>>> = std::sync::OnceLock::new();
    let Some(id) = id.filter(|i| !i.is_empty()) else { return own_font() };
    if let Some(f) = OPEN.get_or_init(Default::default).lock().unwrap().get(id) {
        return f.clone();
    }
    let db = font_db();
    let read = |f: &fontdb::FaceInfo| db.with_face_data(f.id, |d, i| ab_glyph::FontVec::try_from_vec_and_index(d.to_vec(), i).ok()).flatten();
    let Some(f) = db.faces().find(|f| f.post_script_name == id).and_then(read).map(FontArc::from) else { return own_font() };
    let mut open = OPEN.get_or_init(Default::default).lock().unwrap();
    if open.len() > 24 {
        open.clear();
    }
    open.insert(id.to_string(), f.clone());
    f
}

fn text_mask(text: &str, font: &FontArc, size: f32) -> (u32, u32, Vec<f32>) {
    let own = own_font();
    let sf = font.as_scaled(PxScale::from(size));
    let mut x = 0.0;
    let mut outlines = Vec::new();
    let mut prev = None;
    for c in text.chars() {
        let id = font.glyph_id(c);
        // Signe absent de la police choisie (« © » d'une écriture à la main) : celui de l'application.
        if id.0 == 0 && !c.is_whitespace() {
            let of = own.as_scaled(PxScale::from(size * 0.8));
            let g = own.glyph_id(c);
            outlines.extend(own.outline_glyph(g.with_scale_and_position(size * 0.8, point(x, sf.ascent()))));
            x += of.h_advance(g);
            prev = None;
            continue;
        }
        if let Some(p) = prev {
            x += sf.kern(p, id);
        }
        outlines.extend(font.outline_glyph(id.with_scale_and_position(size, point(x, sf.ascent()))));
        x += sf.h_advance(id);
        prev = Some(id);
    }
    // Les boucles d'une écriture débordent souvent de la ligne : tout doit tenir.
    let (mut x0, mut y0, mut x1, mut y1) = (0f32, 0f32, x.max(1.0), (sf.ascent() - sf.descent()).max(1.0));
    for o in &outlines {
        let b = o.px_bounds();
        (x0, y0, x1, y1) = (x0.min(b.min.x), y0.min(b.min.y), x1.max(b.max.x), y1.max(b.max.y));
    }
    let (x0, y0) = (x0.floor(), y0.floor());
    let (w, h) = ((x1 - x0).ceil() as u32 + 2, (y1 - y0).ceil() as u32 + 2);
    let mut m = vec![0f32; (w * h) as usize];
    for o in outlines {
        let b = o.px_bounds();
        o.draw(|gx, gy, c| {
            let (px, py) = ((b.min.x - x0) as u32 + gx, (b.min.y - y0) as u32 + gy);
            if px < w && py < h {
                let i = (py * w + px) as usize;
                m[i] = m[i].max(c);
            }
        });
    }
    (w, h, m)
}

fn rgb_of(c: Option<&str>) -> [u8; 3] {
    let v = c.and_then(|c| c.strip_prefix('#')).filter(|c| c.len() == 6).and_then(|c| u32::from_str_radix(c, 16).ok()).unwrap_or(0xffffff);
    [(v >> 16) as u8, (v >> 8) as u8, v as u8]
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
    let font = font(wm.font.as_deref());
    let (w100, _, _) = text_mask(&wm.text, &font, 100.0);
    let size = 100.0 * target as f32 / w100 as f32;
    let (w, h, m) = text_mask(&wm.text, &font, size);
    let color = rgb_of(wm.color.as_deref());
    let shadow = (size / 18.0).max(1.0) as u32;
    let mut out = RgbaImage::new(w + shadow, h + shadow);
    // Ombre légère (claire sous un texte sombre) pour rester lisible partout.
    let dark = 0.3 * color[0] as f32 + 0.59 * color[1] as f32 + 0.11 * (color[2] as f32) < 110.0;
    let under = if dark { 255 } else { 0u8 };
    for y in 0..h {
        for x in 0..w {
            let a = m[(y * w + x) as usize];
            if a > 0.0 {
                let p = out.get_pixel_mut(x + shadow, y + shadow);
                p.0 = [under, under, under, (a * 110.0) as u8];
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
                let v = |c: u8| ((c as f32 * a + under as f32 * below * (1.0 - a)) / alpha.max(0.001)) as u8;
                p.0 = [v(color[0]), v(color[1]), v(color[2]), (alpha * 255.0) as u8];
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
    let key = format!("{}|{:?}|{:?}|{:?}|{:?}|{}|{img_w}", wm.text, wm.font, wm.color, wm.logo, wm.logo.as_ref().map(stamp_of), wm.scale);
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
    let want = (
        if position.contains("left") { margin } else if position.contains("right") { iw - sw - margin } else { (iw - sw) / 2 },
        if position.contains("top") { margin } else if position.contains("bottom") { ih - sh - margin } else { (ih - sh) / 2 },
    );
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

fn finish(src: &Path, rgb: RgbImage, quality: u8, wm: Option<&Watermark>, faces: &[Zone]) -> Result<(Vec<u8>, u32, u32), String> {
    encode(rgb, quality, wm, faces, render::icc(src), None)
}

/// Une photo rendue par Looks (JPEG), réduite et signée. Rien à faire : les mêmes octets, prises de vue comprises.
/// Cadre d'une destination (Instagram, story…) : taille finale, et ce qu'on fait de l'image qui n'a pas ces proportions.
#[derive(Deserialize, Clone, Debug)]
pub struct Frame {
    pub w: u32,
    pub h: u32,
    /// « fill » (recadrée), « blur » (entière sur fond flou), « white » ou « black » (entière avec marges).
    pub fit: String,
    /// Position du cadrage, de 0 à 1 ; absente : centrée sur les visages.
    pub pos: Option<f32>,
}

fn frame(img: RgbImage, f: &Frame) -> RgbImage {
    let (w, h) = img.dimensions();
    let (fw, fh) = (f.w.clamp(16, 8192), f.h.clamp(16, 8192));
    // Au moins aussi large que haut, comparé au cadre : c'est la largeur qui dépasse.
    let wide = w as u64 * fh as u64 >= h as u64 * fw as u64;
    if f.fit == "fill" {
        let (cw, ch) = if wide {
            (((h as f64 * fw as f64 / fh as f64).round() as u32).clamp(1, w), h)
        } else {
            (w, ((w as f64 * fh as f64 / fw as f64).round() as u32).clamp(1, h))
        };
        let (free, len, side) = if wide { (w - cw, cw, 0) } else { (h - ch, ch, 1) };
        let at = match f.pos {
            Some(p) => free as f32 * p.clamp(0.0, 1.0),
            // Visages au milieu en largeur, un peu au-dessus du milieu en hauteur.
            None if free > 0 => {
                let z = faces(&img);
                match (z.iter().map(|z| z[side]).min(), z.iter().map(|z| z[side + 2]).max()) {
                    (Some(a), Some(b)) => (a + b) as f32 / 2.0 - len as f32 * if wide { 0.5 } else { 0.42 },
                    _ => free as f32 / 2.0,
                }
            }
            None => 0.0,
        };
        let at = at.round().clamp(0.0, free as f32) as u32;
        let cut = if free == 0 { img } else { imageops::crop_imm(&img, if wide { at } else { 0 }, if wide { 0 } else { at }, cw, ch).to_image() };
        return if cw > fw { resize_to(cut, fw, fh) } else { cut };
    }
    let k = (fw as f64 / w as f64).min(fh as f64 / h as f64);
    let (tw, th) = (((w as f64 * k).round() as u32).clamp(1, fw), ((h as f64 * k).round() as u32).clamp(1, fh));
    let mut out = if f.fit == "blur" {
        // La même image, agrandie, floutée et assombrie.
        let small = frame(resize_to(img.clone(), (w / 8).max(1), (h / 8).max(1)), &Frame { w: (fw / 16).max(16), h: (fh / 16).max(16), fit: "fill".into(), pos: Some(0.5) });
        let mut b = resize_to(imageops::blur(&small, 3.5), fw, fh);
        b.iter_mut().for_each(|v| *v = (*v as f32 * 0.6) as u8);
        b
    } else {
        RgbImage::from_pixel(fw, fh, image::Rgb([if f.fit == "white" { 255 } else { 0 }; 3]))
    };
    imageops::replace(&mut out, &resize_to(img, tw, th), ((fw - tw) / 2) as i64, ((fh - th) / 2) as i64);
    out
}

pub fn finish_look(bytes: &[u8], fr: Option<&Frame>, max_edge: Option<u32>, quality: u8, wm: Option<&Watermark>) -> Result<Vec<u8>, String> {
    use image::ImageDecoder;
    if let Some(logo) = wm.and_then(|w| w.logo.as_ref()).filter(|l| !l.is_empty()) {
        image::open(logo).map_err(|e| format!("logo du filigrane illisible ({logo}) : {e}"))?;
    }
    let mut d = image::codecs::jpeg::JpegDecoder::new(std::io::Cursor::new(bytes)).map_err(|e| e.to_string())?;
    let (w, h) = d.dimensions();
    if wm.is_none() && fr.is_none() && max_edge.is_none_or(|e| w.max(h) <= e) {
        return Ok(bytes.to_vec());
    }
    let (icc, exif) = (d.icc_profile().ok().flatten(), d.exif_metadata().ok().flatten());
    let img = DynamicImage::from_decoder(d).map_err(|e| e.to_string())?.into_rgb8();
    let img = match (fr, max_edge) {
        (Some(f), _) => frame(img, f),
        (_, Some(e)) if w.max(h) > e => fast_resize(img, e),
        _ => img,
    };
    let faces = if wm.is_some() { faces(&img) } else { Vec::new() };
    encode(img, quality, wm, &faces, icc, exif).map(|r| r.0)
}

fn encode(mut rgb: RgbImage, quality: u8, wm: Option<&Watermark>, faces: &[Zone], icc: Option<Vec<u8>>, exif: Option<Vec<u8>>) -> Result<(Vec<u8>, u32, u32), String> {
    if let Some(wm) = wm {
        apply_watermark(&mut rgb, wm, faces);
    }
    let mut buf = Vec::new();
    let mut e = JpegEncoder::new_with_quality(&mut buf, quality.clamp(1, 100));
    if let Some(p) = icc {
        let _ = image::ImageEncoder::set_icc_profile(&mut e, p);
    }
    if let Some(x) = exif {
        let _ = image::ImageEncoder::set_exif_metadata(&mut e, x);
    }
    e.encode_image(&rgb).map_err(|e| e.to_string())?;
    Ok((buf, rgb.width(), rgb.height()))
}

/// Réduction Lanczos3 accélérée (instructions SIMD du processeur) : même netteté, bien plus rapide
/// que le redimensionnement de la bibliothèque image.
fn fast_resize(img: RgbImage, edge: u32) -> RgbImage {
    let (w, h) = img.dimensions();
    let k = edge as f32 / w.max(h) as f32;
    resize_to(img, ((w as f32 * k).round() as u32).max(1), ((h as f32 * k).round() as u32).max(1))
}

fn resize_to(img: RgbImage, tw: u32, th: u32) -> RgbImage {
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
        let wm = Watermark { text: "© Studio".into(), logo: None, font: None, color: None, position: "tile".into(), opacity: 0.5, scale: 0.3 };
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
            let wm = Watermark { text: "© Studio".into(), logo: None, font: None, color: None, position: position.into(), opacity: 0.5, scale };
            assert_eq!(preview_jpeg(&src, 600, 62, Some(&wm)).unwrap(), render_jpeg(&src, Some(600), 62, Some(&wm)).unwrap().0);
        }
        assert_eq!(preview_jpeg(&src, 400, 62, None).unwrap(), render_jpeg(&src, Some(400), 62, None).unwrap().0);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Une photo de Looks : réduite, signée, avec son profil et sa prise de vue ; sans réglage, elle ne bouge pas.
    #[test]
    fn a_look_is_signed_and_keeps_its_profile() {
        let mut src = Vec::new();
        let mut e = JpegEncoder::new_with_quality(&mut src, 100);
        image::ImageEncoder::set_icc_profile(&mut e, vec![7; 300]).unwrap();
        e.encode_image(&RgbImage::from_pixel(1200, 800, image::Rgb([60; 3]))).unwrap();
        assert_eq!(finish_look(&src, None, None, 90, None).unwrap(), src);
        assert_eq!(finish_look(&src, None, Some(2000), 90, None).unwrap(), src);
        let wm = Watermark { text: "© Aïda".into(), logo: None, font: Some("absente".into()), color: Some("#ff0000".into()), position: "top-left".into(), opacity: 1.0, scale: 0.4 };
        let out = finish_look(&src, None, Some(600), 95, Some(&wm)).unwrap();
        let mut d = image::codecs::jpeg::JpegDecoder::new(std::io::Cursor::new(&out)).unwrap();
        assert_eq!(image::ImageDecoder::icc_profile(&mut d).unwrap().unwrap(), vec![7; 300]);
        let img = image::load_from_memory(&out).unwrap().to_rgb8();
        assert_eq!(img.dimensions(), (600, 400));
        let red: Vec<_> = img.enumerate_pixels().filter(|(_, _, p)| p.0[0] > 200 && p.0[1] < 90).collect();
        assert!(red.len() > 100 && red.iter().all(|(x, y, _)| *x < 300 && *y < 200), "rouge, en haut à gauche");
        assert!(finish_look(&src, None, None, 90, Some(&Watermark { logo: Some("/absent.png".into()), ..wm })).is_err());
    }

    /// Destinations : la taille annoncée au pixel près, le bon morceau gardé, l'image entière avec des marges.
    #[test]
    fn a_frame_has_the_exact_size() {
        // Rouge de plus en plus fort de gauche à droite, vert de haut en bas.
        let img = |w: u32, h: u32| RgbImage::from_fn(w, h, |x, y| image::Rgb([(x * 255 / w) as u8, (y * 255 / h) as u8, 0]));
        let fr = |w, h, fit: &str, pos| Frame { w, h, fit: fit.into(), pos };
        for (w, h) in [(750, 500), (500, 750), (600, 600), (1000, 550)] {
            for (fw, fh) in [(270, 338), (270, 360), (270, 270), (270, 480), (270, 142)] {
                for fit in ["fill", "blur", "white", "black"] {
                    assert_eq!(frame(img(w, h), &fr(fw, fh, fit, Some(0.5))).dimensions(), (fw, fh), "{w}x{h} {fit}");
                }
            }
        }
        let (a, b) = (frame(img(750, 500), &fr(270, 338, "fill", Some(0.0))), frame(img(750, 500), &fr(270, 338, "fill", Some(1.0))));
        assert!(a.get_pixel(1, 150).0[0] < 4 && b.get_pixel(268, 150).0[0] > 250, "tout à gauche, tout à droite");
        assert!(frame(img(500, 750), &fr(270, 142, "fill", Some(1.0))).get_pixel(120, 140).0[1] > 250, "tout en bas");
        let m = frame(img(750, 500), &fr(270, 270, "white", None));
        assert_eq!(m.get_pixel(120, 20).0, [255; 3]);
        assert!(m.get_pixel(268, 135).0[0] > 240 && m.get_pixel(268, 135).0[2] < 30, "rien n'est coupé");
        assert_eq!(frame(img(600, 400), &fr(1080, 1080, "fill", Some(0.5))).dimensions(), (400, 400), "jamais agrandie");
    }

    /// Toutes les polices proposées écrivent vraiment, chacune à sa façon.
    #[test]
    fn every_listed_font_writes() {
        let l = fonts();
        let own = text_mask("Studio Éa", &font(None), 60.0);
        for f in &l {
            let m = text_mask("Studio Éa", &font(Some(&f.id)), 60.0);
            assert!(m.2.iter().sum::<f32>() > 50.0, "{f:?}");
        }
        assert!(l.is_empty() || l.iter().any(|f| text_mask("Studio Éa", &font(Some(&f.id)), 60.0).2 != own.2));
    }

    /// Mosaïque ou filigrane seul : jamais sur un visage, et toujours au moins un filigrane sur la photo.
    #[test]
    fn the_watermark_never_covers_a_face() {
        let grey = RgbImage::from_pixel(800, 1200, image::Rgb([100; 3]));
        let one = vec![[250, 200, 550, 600]];
        let group = vec![[60, 300, 200, 480], [320, 280, 470, 470], [600, 310, 750, 490]];
        let close = vec![[60, 40, 740, 1100]];
        for faces in [&one, &group, &close] {
            for position in ["tile", "center", "top", "left", "top-right", "bottom-right", "bottom-left"] {
                for scale in [0.1, 0.45, 0.9] {
                    let wm = Watermark { text: "© Sixtine Studio 8".into(), logo: None, font: None, color: None, position: position.into(), opacity: 1.0, scale };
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
                let wm = Watermark { text: "© Sixtine Studio 8".into(), logo: None, font: None, color: None, position: position.into(), opacity: 0.6, scale: if position == "tile" { 0.25 } else { 0.45 } };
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
        let wm = Watermark { text: "© Sixtine Studio 8".into(), logo: None, font: None, color: None, position: "tile".into(), opacity: 0.4, scale: 0.3 };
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

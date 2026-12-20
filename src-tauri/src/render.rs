//! Vignettes, aperçus et lecture des médias, servis à l'interface par des
//! protocoles internes (thumb://, preview://, full://, media://).

use crate::{pool, preview, scan};
use image::codecs::jpeg::JpegEncoder;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use std::collections::VecDeque;
use std::fs;
use std::io::{Cursor, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::UNIX_EPOCH;
use tauri::http::{header, Request, Response};
use tauri::UriSchemeResponder;

pub static CACHE_DIR: OnceLock<PathBuf> = OnceLock::new();

pub const THUMB_EDGE: u32 = 512;
const PREVIEW_EDGE: u32 = 2560;

type R<T> = Result<T, String>;

fn s<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[derive(Clone, Copy)]
pub enum Kind {
    Thumb,
    Preview,
    Full,
}

/// Chemin du fichier demandé, encodé dans l'URL par convertFileSrc.
fn decode_path(req: &Request<Vec<u8>>) -> String {
    let p = req.uri().path();
    let p = p.strip_prefix('/').unwrap_or(p);
    percent_encoding::percent_decode_str(p)
        .decode_utf8_lossy()
        .into_owned()
}

fn ok(body: Vec<u8>, mime: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(200)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "max-age=31536000")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(body)
        .unwrap()
}

fn not_found(msg: String) -> Response<Vec<u8>> {
    Response::builder()
        .status(404)
        .header(header::CONTENT_TYPE, "text/plain")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(msg.into_bytes())
        .unwrap()
}

pub fn handle(kind: Kind, req: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let path = decode_path(&req);
    let p = match kind {
        Kind::Thumb => pool::thumbs(),
        _ => pool::previews(),
    };
    p.spawn(move || {
        let resp = match render(kind, Path::new(&path)) {
            Ok((b, m)) => ok(b, m),
            Err(e) => not_found(e),
        };
        responder.respond(resp);
    });
}

// ---------- cache ----------

fn key(path: &Path, tag: &str) -> Option<String> {
    let m = fs::metadata(path).ok()?;
    let mt = m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis();
    let h = xxhash_rust::xxh3::xxh3_64(format!("{}|{}|{}|{}", path.display(), m.len(), mt, tag).as_bytes());
    Some(format!("{h:016x}"))
}

pub fn thumb_cache_path(path: &Path) -> Option<PathBuf> {
    Some(CACHE_DIR.get()?.join("thumbs").join(format!("{}.jpg", key(path, "t1")?)))
}

/// Petit cache mémoire pour les grands aperçus (les derniers consultés).
fn mem() -> &'static Mutex<VecDeque<(String, Arc<Vec<u8>>, &'static str)>> {
    static M: OnceLock<Mutex<VecDeque<(String, Arc<Vec<u8>>, &'static str)>>> = OnceLock::new();
    M.get_or_init(|| Mutex::new(VecDeque::new()))
}

fn mem_get(k: &str) -> Option<(Vec<u8>, &'static str)> {
    let m = mem().lock().unwrap();
    m.iter().find(|(kk, _, _)| kk == k).map(|(_, b, mi)| ((**b).clone(), *mi))
}

fn mem_put(k: String, b: &[u8], mime: &'static str) {
    let mut m = mem().lock().unwrap();
    m.retain(|(kk, _, _)| *kk != k);
    m.push_back((k, Arc::new(b.to_vec()), mime));
    while m.len() > 30 {
        m.pop_front();
    }
}

pub fn cache_size() -> u64 {
    let Some(d) = CACHE_DIR.get() else { return 0 };
    fs::read_dir(d.join("thumbs"))
        .map(|rd| rd.flatten().filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum())
        .unwrap_or(0)
}

pub fn clear_cache() -> R<()> {
    let d = CACHE_DIR.get().ok_or("cache indisponible")?.join("thumbs");
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).map_err(s)?;
    mem().lock().unwrap().clear();
    Ok(())
}

// ---------- décodage ----------

fn ext_of(path: &Path) -> String {
    path.extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn orient(mut img: DynamicImage, o: u8) -> DynamicImage {
    if let Some(or) = Orientation::from_exif(o) {
        img.apply_orientation(or);
    }
    img
}

fn jpeg_exif_orientation(bytes: &[u8]) -> u8 {
    exif::Reader::new()
        .read_from_container(&mut Cursor::new(bytes))
        .ok()
        .and_then(|x| {
            x.get_field(exif::Tag::Orientation, exif::In::PRIMARY)
                .and_then(|f| f.value.get_uint(0))
        })
        .map(|v| v as u8)
        .unwrap_or(1)
}

/// Aperçu JPEG intégré (RAW, PSD) : octets + orientation à appliquer.
pub fn embedded(path: &Path, min_edge: u32) -> R<(Vec<u8>, u8, u32)> {
    let (mut src, e) = preview::analyze(path).map_err(s)?;
    let j = e.pick(min_edge).ok_or("aucun aperçu intégré")?;
    let b = preview::read_jpeg(&mut src, &j).map_err(s)?;
    let o = if (1..=8).contains(&e.orientation) {
        e.orientation
    } else {
        jpeg_exif_orientation(&b)
    };
    Ok((b, o, j.w.max(j.h)))
}

fn decode_file(path: &Path) -> R<DynamicImage> {
    let mut r = ImageReader::open(path).map_err(s)?.with_guessed_format().map_err(s)?;
    r.no_limits();
    let mut d = r.into_decoder().map_err(s)?;
    let o = d.orientation().unwrap_or(Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(d).map_err(s)?;
    img.apply_orientation(o);
    Ok(img)
}

pub fn load(path: &Path, edge: u32) -> R<DynamicImage> {
    match scan::kind_of(&ext_of(path)) {
        Some("raw") | Some("psd") => {
            let (b, o, _) = embedded(path, edge)?;
            let img = image::load_from_memory_with_format(&b, ImageFormat::Jpeg).map_err(s)?;
            Ok(orient(img, o))
        }
        Some("image") => decode_file(path).or_else(|e| {
            embedded(path, edge)
                .and_then(|(b, o, _)| {
                    image::load_from_memory_with_format(&b, ImageFormat::Jpeg)
                        .map(|i| orient(i, o))
                        .map_err(s)
                })
                .map_err(|_| e)
        }),
        _ => Err("format non affichable".into()),
    }
}

fn encode(img: &DynamicImage, q: u8) -> R<Vec<u8>> {
    let rgb = img.to_rgb8();
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, q)
        .encode_image(&rgb)
        .map_err(s)?;
    Ok(out)
}

fn shrink(img: DynamicImage, edge: u32) -> DynamicImage {
    if img.width().max(img.height()) > edge {
        img.thumbnail(edge, edge)
    } else {
        img
    }
}

pub fn render(kind: Kind, path: &Path) -> R<(Vec<u8>, &'static str)> {
    let ext = ext_of(path);
    let k = scan::kind_of(&ext);
    match kind {
        Kind::Thumb => {
            let cp = thumb_cache_path(path);
            if let Some(cp) = &cp {
                if let Ok(b) = fs::read(cp) {
                    return Ok((b, "image/jpeg"));
                }
            }
            if k == Some("video") {
                // Les vignettes vidéo sont fabriquées par l'interface puis enregistrées.
                return Err("video".into());
            }
            let img = shrink(load(path, THUMB_EDGE)?, THUMB_EDGE);
            let b = encode(&img, 82)?;
            if let Some(cp) = cp {
                let _ = fs::write(cp, &b);
            }
            Ok((b, "image/jpeg"))
        }
        Kind::Preview => {
            let mk = key(path, "p").unwrap_or_default();
            if let Some(hit) = mem_get(&mk) {
                return Ok(hit);
            }
            let b = if matches!(k, Some("raw") | Some("psd")) {
                let (b, o, edge) = embedded(path, PREVIEW_EDGE)?;
                if o <= 1 && edge <= 3200 {
                    b
                } else {
                    let img = orient(image::load_from_memory_with_format(&b, ImageFormat::Jpeg).map_err(s)?, o);
                    encode(&shrink(img, PREVIEW_EDGE), 88)?
                }
            } else {
                encode(&shrink(load(path, PREVIEW_EDGE)?, PREVIEW_EDGE), 88)?
            };
            mem_put(mk, &b, "image/jpeg");
            Ok((b, "image/jpeg"))
        }
        Kind::Full => {
            let mk = key(path, "f").unwrap_or_default();
            if let Some(hit) = mem_get(&mk) {
                return Ok(hit);
            }
            let (b, mime): (Vec<u8>, &'static str) = match ext.as_str() {
                "jpg" | "jpeg" => (fs::read(path).map_err(s)?, "image/jpeg"),
                "png" => (fs::read(path).map_err(s)?, "image/png"),
                "webp" => (fs::read(path).map_err(s)?, "image/webp"),
                _ if matches!(k, Some("raw") | Some("psd")) => {
                    let (b, o, _) = embedded(path, 0)?;
                    if o <= 1 {
                        (b, "image/jpeg")
                    } else {
                        let img = orient(image::load_from_memory_with_format(&b, ImageFormat::Jpeg).map_err(s)?, o);
                        (encode(&img, 92)?, "image/jpeg")
                    }
                }
                _ => (encode(&load(path, 0)?, 92)?, "image/jpeg"),
            };
            mem_put(mk, &b, mime);
            Ok((b, mime))
        }
    }
}

pub fn save_video_thumb(path: &Path, data: &[u8]) -> R<()> {
    let cp = thumb_cache_path(path).ok_or("cache indisponible")?;
    fs::write(cp, data).map_err(s)
}

// ---------- vidéo (lecture par plages) ----------

fn video_mime(ext: &str) -> &'static str {
    match ext {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        _ => "application/octet-stream",
    }
}

pub fn handle_media(req: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let path = decode_path(&req);
    let range = req
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    pool::media().spawn(move || {
        let resp = media(Path::new(&path), range).unwrap_or_else(not_found);
        responder.respond(resp);
    });
}

fn media(path: &Path, range: Option<String>) -> R<Response<Vec<u8>>> {
    const MAX: u64 = 4 << 20;
    let mut f = fs::File::open(path).map_err(s)?;
    let len = f.metadata().map_err(s)?.len();
    let mime = video_mime(&ext_of(path));
    let (start, end) = match range.as_deref().and_then(|r| r.strip_prefix("bytes=")) {
        Some(r) => {
            let (a, b) = r.split_once('-').unwrap_or((r, ""));
            let start: u64 = a.trim().parse().unwrap_or(0);
            let end: u64 = b.trim().parse().unwrap_or(len.saturating_sub(1));
            (start, end.min(len.saturating_sub(1)).min(start + MAX - 1))
        }
        None => (0, len.saturating_sub(1).min(MAX - 1)),
    };
    if start >= len {
        return Ok(Response::builder()
            .status(416)
            .header(header::CONTENT_RANGE, format!("bytes */{len}"))
            .body(Vec::new())
            .unwrap());
    }
    let mut buf = vec![0; (end - start + 1) as usize];
    f.seek(SeekFrom::Start(start)).map_err(s)?;
    f.read_exact(&mut buf).map_err(s)?;
    Ok(Response::builder()
        .status(206)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
        .header(header::CONTENT_LENGTH, buf.len().to_string())
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(buf)
        .unwrap())
}

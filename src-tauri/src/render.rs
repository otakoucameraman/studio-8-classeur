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

pub(crate) fn key(path: &Path, tag: &str) -> Option<String> {
    let m = fs::metadata(path).ok()?;
    let mt = m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis();
    // L'orientation du XMP (rotation sans perte) change l'image sans changer le fichier.
    let xo = crate::xmp::orientation(path).unwrap_or(0);
    let h = xxhash_rust::xxh3::xxh3_64(format!("{}|{}|{}|{}|{}", path.display(), m.len(), mt, tag, xo).as_bytes());
    Some(format!("{h:016x}"))
}

/// Oublie vignette et aperçus d'un fichier (à appeler avant de le tourner).
pub fn forget(path: &Path) {
    for c in [thumb_cache_path(path), preview_cache_path(path)].into_iter().flatten() {
        let _ = fs::remove_file(c);
    }
    let ks: Vec<String> = ["p", "f"].iter().filter_map(|t| key(path, t)).collect();
    mem().lock().unwrap().retain(|(k, _, _)| !ks.contains(k));
}

pub fn thumb_cache_path(path: &Path) -> Option<PathBuf> {
    Some(CACHE_DIR.get()?.join("thumbs").join(format!("{}.jpg", key(path, "t1")?)))
}

/// Les grands aperçus sont gardés sur le disque de l'ordinateur, comme le fait
/// Capture One : rouvrir un dossier d'un disque externe lent devient instantané.
fn preview_cache_path(path: &Path) -> Option<PathBuf> {
    Some(CACHE_DIR.get()?.join("previews").join(format!("{}.jpg", key(path, "p2")?)))
}

/// Taille maximale du cache des aperçus.
const PREVIEW_CACHE_MAX: u64 = 12 << 30;

/// Supprime les aperçus les plus anciens au-delà de la limite.
pub fn prune_previews() {
    let Some(d) = CACHE_DIR.get().map(|d| d.join("previews")) else { return };
    let Ok(rd) = fs::read_dir(&d) else { return };
    let mut v: Vec<(std::time::SystemTime, u64, PathBuf)> = rd
        .flatten()
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            Some((m.accessed().or_else(|_| m.modified()).ok()?, m.len(), e.path()))
        })
        .collect();
    let mut total: u64 = v.iter().map(|x| x.1).sum();
    if total <= PREVIEW_CACHE_MAX {
        return;
    }
    v.sort_by_key(|x| x.0);
    for (_, len, p) in v {
        if total <= PREVIEW_CACHE_MAX * 8 / 10 {
            break;
        }
        if fs::remove_file(&p).is_ok() {
            total -= len;
        }
    }
}

static WARM_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Prépare en arrière-plan vignettes et grands aperçus d'une liste de fichiers
/// (dossier ouvert, photos importées, photos reçues en connecté). Une nouvelle
/// demande remplace la précédente : on travaille toujours pour ce qui est à l'écran.
/// `keep` : ne pas annuler les demandes précédentes (photos reçues une à une).
pub fn warm(paths: Vec<String>, previews: bool, keep: bool) {
    use std::sync::atomic::Ordering;
    let gen = if keep { WARM_GEN.load(Ordering::SeqCst) } else { WARM_GEN.fetch_add(1, Ordering::SeqCst) + 1 };
    for p in paths {
        pool::background().spawn(move || {
            if WARM_GEN.load(Ordering::SeqCst) != gen {
                return;
            }
            let path = Path::new(&p);
            if scan::kind_of(&ext_of(path)) == Some("video") {
                return;
            }
            if thumb_cache_path(path).is_some_and(|c| !c.exists()) {
                let _ = render(Kind::Thumb, path);
            }
            if previews {
                if let Some(c) = preview_cache_path(path) {
                    if !c.exists() {
                        if let Ok(b) = make_preview(path) {
                            let _ = fs::create_dir_all(c.parent().unwrap_or(Path::new(".")));
                            let _ = fs::write(&c, &b);
                        }
                    }
                }
            }
        });
    }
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
    ["thumbs", "previews"]
        .iter()
        .map(|sub| {
            fs::read_dir(d.join(sub))
                .map(|rd| rd.flatten().filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum::<u64>())
                .unwrap_or(0)
        })
        .sum()
}

pub fn clear_cache() -> R<()> {
    let base = CACHE_DIR.get().ok_or("cache indisponible")?;
    for sub in ["thumbs", "previews"] {
        let d = base.join(sub);
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).map_err(s)?;
    }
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

/// Aperçu JPEG intégré (RAW, PSD) : octets + orientation à appliquer
/// (celle du XMP si la photo a été tournée, sinon celle de l'appareil).
pub fn embedded(path: &Path, min_edge: u32) -> R<(Vec<u8>, u8, u32)> {
    let (b, o, e) = embedded_native(path, min_edge)?;
    Ok((b, crate::xmp::orientation(path).unwrap_or(o), e))
}

/// Orientation propre au fichier, sans tenir compte du XMP.
pub fn file_orientation(path: &Path) -> u8 {
    let k = scan::kind_of(&ext_of(path));
    if !matches!(k, Some("raw") | Some("psd")) {
        let o = ImageReader::open(path)
            .ok()
            .and_then(|r| r.with_guessed_format().ok())
            .and_then(|r| r.into_decoder().ok())
            .and_then(|mut d| d.orientation().ok());
        if let Some(o) = o {
            return o.to_exif();
        }
    }
    embedded_native(path, 1).map(|(_, o, _)| o).unwrap_or(1)
}

fn embedded_native(path: &Path, min_edge: u32) -> R<(Vec<u8>, u8, u32)> {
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
    let o = crate::xmp::orientation(path)
        .and_then(Orientation::from_exif)
        .unwrap_or_else(|| d.orientation().unwrap_or(Orientation::NoTransforms));
    let mut img = DynamicImage::from_decoder(d).map_err(s)?;
    img.apply_orientation(o);
    Ok(img)
}

/// Profil de couleur d'une photo (Adobe RGB, ProPhoto…), à remettre dans le JPEG qu'on en tire : sans lui, elle
/// paraît terne. Un profil CMJN ou gris n'irait pas sur nos pixels, toujours en RVB.
pub fn icc(path: &Path) -> Option<Vec<u8>> {
    if scan::kind_of(&ext_of(path)) != Some("image") {
        return None;
    }
    let mut r = ImageReader::open(path).ok()?.with_guessed_format().ok()?;
    r.no_limits();
    let mut d = r.into_decoder().ok()?;
    d.icc_profile().ok()?.filter(|p| p.get(16..20) == Some(b"RGB "))
}

/// Image pour l'analyse : l'aperçu déjà préparé s'il existe (disque externe épargné), sinon la photo.
pub fn working(path: &Path, edge: u32) -> R<DynamicImage> {
    if let Some(img) = preview_cache_path(path).and_then(|p| fs::read(p).ok()).and_then(|b| image::load_from_memory(&b).ok()) {
        return Ok(img);
    }
    load(path, edge)
}

pub fn load(path: &Path, edge: u32) -> R<DynamicImage> {
    match scan::kind_of(&ext_of(path)) {
        Some("raw") | Some("psd") => {
            let (b, o, _) = embedded(path, edge)?;
            let img = image::load_from_memory_with_format(&b, ImageFormat::Jpeg).map_err(s)?;
            Ok(orient(img, o))
        }
        Some("image") => decode_file(path).or_else(|e| {
            let r = embedded(path, edge).and_then(|(b, o, _)| {
                image::load_from_memory_with_format(&b, ImageFormat::Jpeg)
                    .map(|i| orient(i, o))
                    .map_err(s)
            });
            // Photos d'iPhone (.heic) : ce que l'Explorateur de Windows sait montrer.
            #[cfg(windows)]
            let r = r.or_else(|_| shell_thumb(path, edge as i32));
            r.map_err(|_| e)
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

fn make_preview(path: &Path) -> R<Vec<u8>> {
    let k = scan::kind_of(&ext_of(path));
    if matches!(k, Some("raw") | Some("psd")) {
        let (b, o, edge) = embedded(path, PREVIEW_EDGE)?;
        if o <= 1 && edge <= 3200 {
            Ok(b)
        } else {
            let img = orient(image::load_from_memory_with_format(&b, ImageFormat::Jpeg).map_err(s)?, o);
            encode(&shrink(img, PREVIEW_EDGE), 88)
        }
    } else {
        encode(&shrink(load(path, PREVIEW_EDGE)?, PREVIEW_EDGE), 88)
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
                // Vignette fabriquée par le moteur (appareil, Coup d'œil, ffmpeg) ;
                // à défaut l'interface prend le relais avec le lecteur vidéo.
                let b = video_thumb(path)?;
                if let Some(cp) = cp {
                    let _ = fs::write(cp, &b);
                }
                return Ok((b, "image/jpeg"));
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
            let cp = preview_cache_path(path);
            if let Some(b) = cp.as_ref().and_then(|c| fs::read(c).ok()) {
                mem_put(mk, &b, "image/jpeg");
                return Ok((b, "image/jpeg"));
            }
            let b = make_preview(path)?;
            if let Some(c) = cp {
                let _ = fs::create_dir_all(c.parent().unwrap_or(Path::new(".")));
                let _ = fs::write(c, &b);
            }
            mem_put(mk, &b, "image/jpeg");
            Ok((b, "image/jpeg"))
        }
        Kind::Full => {
            let mk = key(path, "f").unwrap_or_default();
            if let Some(hit) = mem_get(&mk) {
                return Ok(hit);
            }
            // Tournée par le XMP : le fichier tel quel serait affiché de travers.
            let as_is = crate::xmp::orientation(path).is_none();
            let (b, mime): (Vec<u8>, &'static str) = match ext.as_str() {
                "jpg" | "jpeg" if as_is => (fs::read(path).map_err(s)?, "image/jpeg"),
                "png" if as_is => (fs::read(path).map_err(s)?, "image/png"),
                "webp" if as_is => (fs::read(path).map_err(s)?, "image/webp"),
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

pub static RESOURCES: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Une image de la vidéo, sans passer par le lecteur de l'interface.
fn video_thumb(path: &Path) -> R<Vec<u8>> {
    // 1. Vignette écrite par l'appareil (Sony : M4ROOT/THMBNL/C0001T01.JPG).
    if let (Some(dir), Some(stem)) = (path.parent(), path.file_stem()) {
        let stem = stem.to_string_lossy();
        for d in [dir.join("THMBNL"), dir.parent().map(|p| p.join("THMBNL")).unwrap_or_default()] {
            for n in [format!("{stem}T01.JPG"), format!("{stem}T01.jpg"), format!("{stem}.JPG"), format!("{stem}.THM")] {
                if let Ok(img) = fs::read(d.join(&n)).map_err(s).and_then(|b| image::load_from_memory(&b).map_err(s)) {
                    return encode(&shrink(img, THUMB_EDGE), 82);
                }
            }
        }
        // Canon : C0001.THM à côté du fichier.
        if let Ok(img) = fs::read(dir.join(format!("{stem}.THM"))).map_err(s).and_then(|b| image::load_from_memory(&b).map_err(s)) {
            return encode(&shrink(img, THUMB_EDGE), 82);
        }
    }
    let tmp = std::env::temp_dir().join(format!("planche-vt-{}-{}", std::process::id(), key(path, "v").unwrap_or_default().replace(['/', '\\', ':'], "_")));
    let _ = fs::create_dir_all(&tmp);
    let out = (|| -> R<Vec<u8>> {
        // 2. ffmpeg livré avec Sixtine Studio 8 (ou installé) : une image à 1 s.
        if let Some(ff) = ffmpeg() {
            let jpg = tmp.join("t.jpg");
            let mut c = std::process::Command::new(&ff);
            c.args(["-v", "error", "-y", "-ss", "1", "-i"]).arg(path)
                .args(["-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "5"]).arg(&jpg)
                .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
            no_window(&mut c);
            if finishes(&mut c) {
                if let Ok(img) = fs::read(&jpg).map_err(s).and_then(|b| image::load_from_memory(&b).map_err(s)) {
                    return encode(&shrink(img, THUMB_EDGE), 82);
                }
            }
        }
        // 3. Windows : la vignette que l'Explorateur sait déjà faire.
        #[cfg(windows)]
        if let Ok(img) = shell_thumb(path, 480) {
            return encode(&shrink(img, THUMB_EDGE), 82);
        }
        // 4. Mac : Coup d'œil, qui lit tout ce que le système sait lire.
        #[cfg(target_os = "macos")]
        {
            let mut c = std::process::Command::new("/usr/bin/qlmanage");
            c.args(["-t", "-s", "480", "-o"]).arg(&tmp).arg(path)
                .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
            if finishes(&mut c) {
                if let Some(png) = fs::read_dir(&tmp).ok().and_then(|rd| rd.flatten().map(|e| e.path()).find(|p| p.extension().map(|x| x == "png").unwrap_or(false))) {
                    if let Ok(img) = image::open(&png) {
                        return encode(&shrink(img, THUMB_EDGE), 82);
                    }
                }
            }
        }
        Err("video".into())
    })();
    let _ = fs::remove_dir_all(&tmp);
    out
}

/// Lance un outil de vignette et l'attend, 30 s au plus : Coup d'œil reste parfois bloqué sur une vidéo
/// qu'il ne sait pas lire, et plus aucune vignette ne se faisait.
fn finishes(c: &mut std::process::Command) -> bool {
    let Ok(mut p) = c.spawn() else { return false };
    let start = std::time::Instant::now();
    loop {
        match p.try_wait() {
            Ok(Some(st)) => return st.success(),
            Ok(None) if start.elapsed() < std::time::Duration::from_secs(30) => std::thread::sleep(std::time::Duration::from_millis(15)),
            _ => {
                let _ = p.kill();
                let _ = p.wait();
                return false;
            }
        }
    }
}

#[cfg(windows)]
fn shell_thumb(path: &Path, edge: i32) -> R<DynamicImage> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::*;
    use windows::Win32::System::Com::*;
    use windows::Win32::UI::Shell::*;
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let item: IShellItemImageFactory = SHCreateItemFromParsingName(&HSTRING::from(path), None).map_err(s)?;
        let hbm = item.GetImage(SIZE { cx: edge, cy: edge }, SIIGBF_THUMBNAILONLY | SIIGBF_BIGGERSIZEOK).map_err(s)?;
        let mut bm = BITMAP::default();
        GetObjectW(hbm.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _));
        let (w, hgt) = (bm.bmWidth, bm.bmHeight);
        let mut info = BITMAPINFO::default();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -hgt,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        };
        let mut buf = vec![0u8; (w.max(0) * hgt.max(0) * 4) as usize];
        let dc = CreateCompatibleDC(None);
        let n = GetDIBits(dc, hbm, 0, hgt as u32, Some(buf.as_mut_ptr() as *mut _), &mut info, DIB_RGB_COLORS);
        let _ = DeleteDC(dc);
        let _ = DeleteObject(hbm.into());
        if n == 0 || buf.is_empty() {
            return Err("vignette Windows indisponible".into());
        }
        for px in buf.chunks_exact_mut(4) {
            px.swap(0, 2);
            px[3] = 255;
        }
        let img = image::RgbaImage::from_raw(w as u32, hgt as u32, buf).ok_or("vignette")?;
        Ok(DynamicImage::ImageRgba8(img))
    }
}

fn no_window(_c: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        _c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
}

pub fn ffmpeg() -> Option<PathBuf> {
    let exe = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    if let Some(p) = RESOURCES.get().map(|r| r.join("ffmpeg").join(exe)).filter(|p| p.is_file()) {
        return Some(p);
    }
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    dirs.into_iter().map(|d| d.join(exe)).find(|p| p.is_file())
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
        "mpg" | "mpeg" => "video/mpeg",
        "avi" => "video/x-msvideo",
        "3gp" => "video/3gpp",
        "mts" | "m2ts" => "video/mp2t",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "heic" | "heif" | "hif" => "image/heic",
        "jpg" | "jpeg" | "jfif" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "jxl" => "image/jxl",
        "pdf" => "application/pdf",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" | "aac" => "audio/mp4",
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

#[cfg(test)]
mod video_tests {
    use super::*;

    #[test]
    fn video_thumbnail_without_player() {
        if ffmpeg().is_none() {
            return;
        }
        let d = std::env::temp_dir().join(format!("planche-vid-{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        let v = d.join("C0001.MP4");
        let ok = std::process::Command::new(ffmpeg().unwrap())
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=duration=2:size=640x360:rate=25"]).arg(&v)
            .status().unwrap().success();
        assert!(ok);
        let b = video_thumb(&v).unwrap();
        let img = image::load_from_memory(&b).unwrap();
        assert!(img.width() >= 300);
        let _ = fs::remove_dir_all(&d);
    }
}
